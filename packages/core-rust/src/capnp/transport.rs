use std::collections::VecDeque;
use std::io;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use futures::{AsyncRead, AsyncWrite, SinkExt, StreamExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::tungstenite::handshake::server::{
    ErrorResponse as WsErrorResponse, Request as WsRequest, Response as WsResponse,
};
use tokio_tungstenite::tungstenite::http::{HeaderValue, StatusCode};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, WebSocketConfig};
use tokio_util::compat::{TokioAsyncReadCompatExt, TokioAsyncWriteCompatExt};

use crate::facts_generated::capnp_facts;

use super::client::Client;
use super::server::Server;
use super::{CapnpLimits, CapnpMode, Header};

pub(crate) type BoxedRead = Pin<Box<dyn AsyncRead + Send>>;
pub(crate) type BoxedWrite = Pin<Box<dyn AsyncWrite + Send>>;

pub type OriginFilter = Arc<dyn Fn(&str) -> bool + Send + Sync>;

pub struct ServeOptions {
    pub address: String,
    pub unix_path: Option<PathBuf>,
    pub tls: Option<Arc<rustls::ServerConfig>>,
    pub websocket: bool,
    pub websocket_path: String,
    pub allowed_origins: Option<OriginFilter>,
}

impl Default for ServeOptions {
    fn default() -> Self {
        Self {
            address: "127.0.0.1:0".to_string(),
            unix_path: None,
            tls: None,
            websocket: false,
            websocket_path: "/capnp".to_string(),
            allowed_origins: None,
        }
    }
}

pub struct Served {
    pub address: String,
    pub port: u16,
    pub unix_path: Option<PathBuf>,
    pub url: Option<String>,
    shutdown_tx: Option<oneshot::Sender<()>>,
    done_rx: Option<oneshot::Receiver<()>>,
}

impl Served {
    pub async fn close(mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(());
        }
        if let Some(rx) = self.done_rx.take() {
            let _ = rx.await;
        }
        if let Some(path) = self.unix_path.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[derive(Clone)]
pub struct DialOptions {
    pub address: Option<String>,
    pub unix_path: Option<PathBuf>,
    pub tls: Option<Arc<rustls::ClientConfig>>,
    pub tls_server_name: Option<String>,
    pub websocket_url: Option<String>,
    pub mode: CapnpMode,
    pub bearer_token: String,
    pub metadata: Vec<Header>,
    pub limits: CapnpLimits,
    pub chunk_bytes: usize,
}

impl Default for DialOptions {
    fn default() -> Self {
        Self {
            address: None,
            unix_path: None,
            tls: None,
            tls_server_name: None,
            websocket_url: None,
            mode: CapnpMode::Gate,
            bearer_token: String::new(),
            metadata: Vec::new(),
            limits: CapnpLimits::default(),
            chunk_bytes: capnp_facts::ATTACHMENT_CHUNK_BYTES_DEFAULT,
        }
    }
}

struct BoundedCapnpReader<R> {
    inner: R,
    max_message_bytes: usize,
    state: FrameReadState,
}

enum FrameReadState {
    Count {
        buf: [u8; 4],
        filled: usize,
    },
    Table {
        seg_count: usize,
        buf: Vec<u8>,
        filled: usize,
    },
    Payload {
        remaining: usize,
    },
}

impl<R: AsyncRead + Unpin> BoundedCapnpReader<R> {
    fn new(inner: R, max_message_bytes: usize) -> Self {
        Self {
            inner,
            max_message_bytes,
            state: FrameReadState::Count {
                buf: [0; 4],
                filled: 0,
            },
        }
    }

    fn advance_bytes(&mut self, bytes: &[u8]) -> io::Result<()> {
        let mut idx = 0;
        while idx < bytes.len() {
            match &mut self.state {
                FrameReadState::Count { buf, filled } => {
                    let take = (4 - *filled).min(bytes.len() - idx);
                    buf[*filled..*filled + take].copy_from_slice(&bytes[idx..idx + take]);
                    *filled += take;
                    idx += take;
                    if *filled == 4 {
                        let count_minus_1 = u32::from_le_bytes(*buf) as usize;
                        let seg_count = count_minus_1.saturating_add(1);
                        if seg_count == 0 || seg_count > 512 {
                            return Err(io::Error::new(
                                io::ErrorKind::InvalidData,
                                "Invalid Cap'n Proto segment count.",
                            ));
                        }
                        let header_words = (seg_count / 2) + 1;
                        let header_bytes = header_words * 8;
                        if header_bytes > self.max_message_bytes {
                            return Err(io::Error::new(
                                io::ErrorKind::InvalidData,
                                "Cap'n Proto message exceeds max_message_bytes.",
                            ));
                        }
                        let table_bytes = header_bytes - 4;
                        self.state = FrameReadState::Table {
                            seg_count,
                            buf: vec![0u8; table_bytes],
                            filled: 0,
                        };
                    }
                }
                FrameReadState::Table {
                    seg_count,
                    buf,
                    filled,
                } => {
                    let take = (buf.len() - *filled).min(bytes.len() - idx);
                    buf[*filled..*filled + take].copy_from_slice(&bytes[idx..idx + take]);
                    *filled += take;
                    idx += take;
                    if *filled == buf.len() {
                        let mut total_words: usize = 0;
                        for s in 0..*seg_count {
                            let off = s * 4;
                            let w = u32::from_le_bytes([
                                buf[off],
                                buf[off + 1],
                                buf[off + 2],
                                buf[off + 3],
                            ]) as usize;
                            total_words = total_words.saturating_add(w);
                        }
                        let header_bytes = 4 + buf.len();
                        let payload_bytes = total_words.saturating_mul(8);
                        let total_bytes = header_bytes.saturating_add(payload_bytes);
                        if total_bytes > self.max_message_bytes {
                            return Err(io::Error::new(
                                io::ErrorKind::InvalidData,
                                format!(
                                    "Cap'n Proto message ({total_bytes} bytes) exceeds limit ({}).",
                                    self.max_message_bytes
                                ),
                            ));
                        }
                        if payload_bytes == 0 {
                            self.state = FrameReadState::Count {
                                buf: [0; 4],
                                filled: 0,
                            };
                        } else {
                            self.state = FrameReadState::Payload {
                                remaining: payload_bytes,
                            };
                        }
                    }
                }
                FrameReadState::Payload { remaining } => {
                    let take = (*remaining).min(bytes.len() - idx);
                    *remaining -= take;
                    idx += take;
                    if *remaining == 0 {
                        self.state = FrameReadState::Count {
                            buf: [0; 4],
                            filled: 0,
                        };
                    }
                }
            }
        }
        Ok(())
    }
}

impl<R: AsyncRead + Unpin> AsyncRead for BoundedCapnpReader<R> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut [u8],
    ) -> Poll<io::Result<usize>> {
        match Pin::new(&mut self.inner).poll_read(cx, buf) {
            Poll::Ready(Ok(n)) => {
                if n > 0 {
                    if let Err(err) = self.advance_bytes(&buf[..n]) {
                        return Poll::Ready(Err(err));
                    }
                }
                Poll::Ready(Ok(n))
            }
            other => other,
        }
    }
}

pub(crate) fn split_stream_transport<S>(stream: S, limits: CapnpLimits) -> (BoxedRead, BoxedWrite)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + 'static,
{
    let (rh, wh) = tokio::io::split(stream);
    let reader = BoundedCapnpReader::new(rh.compat(), limits.max_message_bytes);
    let writer = wh.compat_write();
    (Box::pin(reader), Box::pin(writer))
}

pub(crate) fn split_ws_transport<S>(
    ws: tokio_tungstenite::WebSocketStream<S>,
    limits: CapnpLimits,
) -> (BoxedRead, BoxedWrite)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (mut ws_sink, mut ws_stream) = ws.split();
    let (in_tx, in_rx) = mpsc::channel::<io::Result<Vec<u8>>>(64);
    let (out_tx, mut out_rx) = mpsc::channel::<Vec<u8>>(64);
    let (close_tx, mut close_rx) = mpsc::channel::<(CloseCode, String)>(4);

    let max_bytes = limits.max_message_bytes;
    let close_tx_reader = close_tx.clone();
    tokio::spawn(async move {
        while let Some(item) = ws_stream.next().await {
            match item {
                Ok(WsMessage::Binary(data)) => {
                    if data.len() > max_bytes {
                        let _ = close_tx_reader
                            .send((
                                CloseCode::from(capnp_facts::ws_close_codes::MESSAGE_TOO_BIG),
                                "message exceeds limit".to_string(),
                            ))
                            .await;
                        let _ = in_tx
                            .send(Err(io::Error::new(
                                io::ErrorKind::InvalidData,
                                "WebSocket frame exceeds max_message_bytes.",
                            )))
                            .await;
                        break;
                    }
                    if in_tx.send(Ok(data.to_vec())).await.is_err() {
                        break;
                    }
                }
                Ok(WsMessage::Text(_)) => {
                    let _ = close_tx_reader
                        .send((
                            CloseCode::from(capnp_facts::ws_close_codes::UNSUPPORTED_DATA),
                            "text frames are not allowed".to_string(),
                        ))
                        .await;
                    let _ = in_tx
                        .send(Err(io::Error::new(
                            io::ErrorKind::InvalidData,
                            "Text frames are not allowed on Cap'n Proto WebSocket.",
                        )))
                        .await;
                    break;
                }
                Ok(WsMessage::Close(_)) => break,
                Ok(WsMessage::Ping(_)) | Ok(WsMessage::Pong(_)) | Ok(WsMessage::Frame(_)) => {}
                Err(err) => {
                    let _ = in_tx.send(Err(io::Error::other(err.to_string()))).await;
                    break;
                }
            }
        }
    });

    tokio::spawn(async move {
        loop {
            tokio::select! {
                biased;
                Some((code, reason)) = close_rx.recv() => {
                    let _ = ws_sink.send(WsMessage::Close(Some(CloseFrame {
                        code,
                        reason: reason.into(),
                    }))).await;
                    let _ = ws_sink.close().await;
                    break;
                }
                msg = out_rx.recv() => {
                    match msg {
                        Some(frame) => {
                            if ws_sink.send(WsMessage::Binary(frame.into())).await.is_err() {
                                break;
                            }
                        }
                        None => {
                            let _ = ws_sink.send(WsMessage::Close(Some(CloseFrame {
                                code: CloseCode::Normal,
                                reason: "".into(),
                            }))).await;
                            let _ = ws_sink.close().await;
                            break;
                        }
                    }
                }
            }
        }
    });

    (
        Box::pin(ChannelAsyncRead {
            rx: in_rx,
            buf: VecDeque::new(),
        }),
        Box::pin(CapnpFrameWsWriter {
            tx: out_tx,
            buf: Vec::new(),
            pending_send: None,
        }),
    )
}

struct ChannelAsyncRead {
    rx: mpsc::Receiver<io::Result<Vec<u8>>>,
    buf: VecDeque<u8>,
}

impl AsyncRead for ChannelAsyncRead {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        out: &mut [u8],
    ) -> Poll<io::Result<usize>> {
        if !self.buf.is_empty() {
            let n = self.buf.len().min(out.len());
            for slot in out.iter_mut().take(n) {
                if let Some(b) = self.buf.pop_front() {
                    *slot = b;
                }
            }
            return Poll::Ready(Ok(n));
        }
        match self.rx.poll_recv(cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(None) => Poll::Ready(Ok(0)),
            Poll::Ready(Some(Err(err))) => Poll::Ready(Err(err)),
            Poll::Ready(Some(Ok(bytes))) => {
                if bytes.is_empty() {
                    cx.waker().wake_by_ref();
                    return Poll::Pending;
                }
                let n = bytes.len().min(out.len());
                out[..n].copy_from_slice(&bytes[..n]);
                if n < bytes.len() {
                    self.buf.extend(&bytes[n..]);
                }
                Poll::Ready(Ok(n))
            }
        }
    }
}

struct CapnpFrameWsWriter {
    tx: mpsc::Sender<Vec<u8>>,
    buf: Vec<u8>,
    pending_send: Option<Pin<Box<dyn std::future::Future<Output = Result<(), ()>> + Send>>>,
}

fn complete_capnp_frame_len(buf: &[u8]) -> Option<usize> {
    if buf.len() < 8 {
        return None;
    }
    let seg_count = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize + 1;
    let header_words = (seg_count / 2) + 1;
    let header_bytes = header_words * 8;
    if buf.len() < header_bytes {
        return None;
    }
    let mut payload_words: usize = 0;
    for i in 0..seg_count {
        let off = 4 + i * 4;
        payload_words +=
            u32::from_le_bytes([buf[off], buf[off + 1], buf[off + 2], buf[off + 3]]) as usize;
    }
    let total = header_bytes + payload_words * 8;
    if buf.len() >= total {
        Some(total)
    } else {
        None
    }
}

impl CapnpFrameWsWriter {
    fn poll_drain_pending(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        if let Some(mut fut) = self.pending_send.take() {
            match fut.as_mut().poll(cx) {
                Poll::Pending => {
                    self.pending_send = Some(fut);
                    return Poll::Pending;
                }
                Poll::Ready(Ok(())) => {}
                Poll::Ready(Err(())) => {
                    return Poll::Ready(Err(io::Error::new(
                        io::ErrorKind::BrokenPipe,
                        "WebSocket sink closed.",
                    )));
                }
            }
        }
        while let Some(frame_len) = complete_capnp_frame_len(&self.buf) {
            let frame: Vec<u8> = self.buf.drain(..frame_len).collect();
            let tx = self.tx.clone();
            let mut fut: Pin<Box<dyn std::future::Future<Output = Result<(), ()>> + Send>> =
                Box::pin(async move { tx.send(frame).await.map_err(|_| ()) });
            match fut.as_mut().poll(cx) {
                Poll::Pending => {
                    self.pending_send = Some(fut);
                    return Poll::Pending;
                }
                Poll::Ready(Ok(())) => {}
                Poll::Ready(Err(())) => {
                    return Poll::Ready(Err(io::Error::new(
                        io::ErrorKind::BrokenPipe,
                        "WebSocket sink closed.",
                    )));
                }
            }
        }
        Poll::Ready(Ok(()))
    }
}

impl AsyncWrite for CapnpFrameWsWriter {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        data: &[u8],
    ) -> Poll<io::Result<usize>> {
        match self.poll_drain_pending(cx) {
            Poll::Pending => return Poll::Pending,
            Poll::Ready(Err(err)) => return Poll::Ready(Err(err)),
            Poll::Ready(Ok(())) => {}
        }
        self.buf.extend_from_slice(data);
        let _ = self.poll_drain_pending(cx);
        Poll::Ready(Ok(data.len()))
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.poll_drain_pending(cx)
    }

    fn poll_close(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.poll_drain_pending(cx)
    }
}

async fn accept_ws<S>(
    stream: S,
    expected_path: String,
    allowed_origins: Option<OriginFilter>,
    limits: CapnpLimits,
) -> io::Result<tokio_tungstenite::WebSocketStream<S>>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let mut cfg = WebSocketConfig::default();
    cfg.max_message_size = Some(limits.max_message_bytes);
    cfg.max_frame_size = Some(limits.max_message_bytes);

    let ws = tokio_tungstenite::accept_hdr_async_with_config(
        stream,
        move |req: &WsRequest, mut resp: WsResponse| {
            if req.uri().path() != expected_path {
                let mut err_resp = WsErrorResponse::new(None);
                *err_resp.status_mut() = StatusCode::NOT_FOUND;
                return Err(err_resp);
            }
            if let Some(origin) = req.headers().get("origin").and_then(|v| v.to_str().ok()) {
                if let Some(ref filter) = allowed_origins {
                    if !filter(origin) {
                        let mut err_resp = WsErrorResponse::new(None);
                        *err_resp.status_mut() = StatusCode::FORBIDDEN;
                        return Err(err_resp);
                    }
                }
            }
            if let Some(proto_hdr) = req
                .headers()
                .get("sec-websocket-protocol")
                .and_then(|v| v.to_str().ok())
            {
                let has_sub = proto_hdr
                    .split(',')
                    .any(|p| p.trim() == capnp_facts::WS_SUBPROTOCOL);
                if has_sub {
                    resp.headers_mut().insert(
                        "sec-websocket-protocol",
                        HeaderValue::from_static(capnp_facts::WS_SUBPROTOCOL),
                    );
                }
            }
            Ok(resp)
        },
        Some(cfg),
    )
    .await
    .map_err(|err| io::Error::other(err.to_string()))?;
    Ok(ws)
}

pub async fn serve<C: Send + Sync + 'static>(
    server: Arc<Server<C>>,
    opts: ServeOptions,
) -> io::Result<Served> {
    let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
    let (done_tx, done_rx) = oneshot::channel::<()>();
    let limits = server.limits();
    let ws_mode = opts.websocket;
    let ws_path = opts.websocket_path.clone();
    let allowed_origins = opts.allowed_origins.clone();
    let tls_acceptor = opts.tls.clone().map(tokio_rustls::TlsAcceptor::from);

    #[cfg(unix)]
    if let Some(unix_path) = opts.unix_path.clone() {
        let _ = std::fs::remove_file(&unix_path);
        let listener = tokio::net::UnixListener::bind(&unix_path)?;
        let addr_str = unix_path.display().to_string();
        let server_clone = server.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut shutdown_rx => break,
                    res = listener.accept() => {
                        let Ok((stream, _)) = res else { break };
                        let srv = server_clone.clone();
                        let tls = tls_acceptor.clone();
                        let path = ws_path.clone();
                        let origins = allowed_origins.clone();
                        tokio::spawn(async move {
                            if let Some(acceptor) = tls {
                                let Ok(tls_stream) = acceptor.accept(stream).await else { return };
                                if ws_mode {
                                    if let Ok(ws) = accept_ws(tls_stream, path, origins, limits).await {
                                        let (r, w) = split_ws_transport(ws, limits);
                                        srv.serve_transport(r, w);
                                    }
                                } else {
                                    let (r, w) = split_stream_transport(tls_stream, limits);
                                    srv.serve_transport(r, w);
                                }
                            } else if ws_mode {
                                if let Ok(ws) = accept_ws(stream, path, origins, limits).await {
                                    let (r, w) = split_ws_transport(ws, limits);
                                    srv.serve_transport(r, w);
                                }
                            } else {
                                let (r, w) = split_stream_transport(stream, limits);
                                srv.serve_transport(r, w);
                            }
                        });
                    }
                }
            }
            server_clone.close_gracefully().await;
            let _ = done_tx.send(());
        });
        return Ok(Served {
            address: addr_str,
            port: 0,
            unix_path: Some(unix_path),
            url: None,
            shutdown_tx: Some(shutdown_tx),
            done_rx: Some(done_rx),
        });
    }

    let listener = TcpListener::bind(&opts.address).await?;
    let local_addr: SocketAddr = listener.local_addr()?;
    let port = local_addr.port();
    let address = local_addr.to_string();
    let url = if ws_mode {
        let scheme = if opts.tls.is_some() { "wss" } else { "ws" };
        Some(format!("{scheme}://{address}{ws_path}"))
    } else {
        None
    };

    let server_clone = server.clone();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut shutdown_rx => break,
                res = listener.accept() => {
                    let Ok((stream, _)) = res else { break };
                    let _ = stream.set_nodelay(true);
                    let srv = server_clone.clone();
                    let tls = tls_acceptor.clone();
                    let path = ws_path.clone();
                    let origins = allowed_origins.clone();
                    tokio::spawn(async move {
                        if let Some(acceptor) = tls {
                            let Ok(tls_stream) = acceptor.accept(stream).await else { return };
                            if ws_mode {
                                if let Ok(ws) = accept_ws(tls_stream, path, origins, limits).await {
                                    let (r, w) = split_ws_transport(ws, limits);
                                    srv.serve_transport(r, w);
                                }
                            } else {
                                let (r, w) = split_stream_transport(tls_stream, limits);
                                srv.serve_transport(r, w);
                            }
                        } else if ws_mode {
                            if let Ok(ws) = accept_ws(stream, path, origins, limits).await {
                                let (r, w) = split_ws_transport(ws, limits);
                                srv.serve_transport(r, w);
                            }
                        } else {
                            let (r, w) = split_stream_transport(stream, limits);
                            srv.serve_transport(r, w);
                        }
                    });
                }
            }
        }
        server_clone.close_gracefully().await;
        let _ = done_tx.send(());
    });

    Ok(Served {
        address,
        port,
        unix_path: None,
        url,
        shutdown_tx: Some(shutdown_tx),
        done_rx: Some(done_rx),
    })
}

pub async fn dial(opts: DialOptions) -> io::Result<Client> {
    if let Some(ref ws_url) = opts.websocket_url {
        let parsed = url::Url::parse(ws_url)
            .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err.to_string()))?;
        let host = parsed
            .host_str()
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Missing WebSocket host."))?
            .to_string();
        let port = parsed.port_or_known_default().ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidInput, "Missing WebSocket port.")
        })?;
        let tcp = TcpStream::connect((host.as_str(), port)).await?;
        let _ = tcp.set_nodelay(true);

        let mut req =
            tokio_tungstenite::tungstenite::client::IntoClientRequest::into_client_request(
                ws_url.as_str(),
            )
            .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err.to_string()))?;
        req.headers_mut().insert(
            "sec-websocket-protocol",
            HeaderValue::from_static(capnp_facts::WS_SUBPROTOCOL),
        );

        let mut cfg = WebSocketConfig::default();
        cfg.max_message_size = Some(opts.limits.max_message_bytes);
        cfg.max_frame_size = Some(opts.limits.max_message_bytes);

        if parsed.scheme() == "wss" {
            let tls_cfg = opts.tls.clone().ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Missing TLS config for wss://.",
                )
            })?;
            let server_name = opts.tls_server_name.clone().unwrap_or(host);
            let sni = rustls::pki_types::ServerName::try_from(server_name)
                .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err.to_string()))?;
            let tls_stream = tokio_rustls::TlsConnector::from(tls_cfg)
                .connect(sni, tcp)
                .await?;
            let (ws, _) = tokio_tungstenite::client_async_with_config(req, tls_stream, Some(cfg))
                .await
                .map_err(|err| io::Error::other(err.to_string()))?;
            let (r, w) = split_ws_transport(ws, opts.limits);
            return Ok(Client::from_transport(r, w, opts));
        }

        let (ws, _) = tokio_tungstenite::client_async_with_config(req, tcp, Some(cfg))
            .await
            .map_err(|err| io::Error::other(err.to_string()))?;
        let (r, w) = split_ws_transport(ws, opts.limits);
        return Ok(Client::from_transport(r, w, opts));
    }

    #[cfg(unix)]
    if let Some(ref unix_path) = opts.unix_path {
        let stream = tokio::net::UnixStream::connect(unix_path).await?;
        let (r, w) = split_stream_transport(stream, opts.limits);
        return Ok(Client::from_transport(r, w, opts));
    }

    let addr = opts.address.clone().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "Missing address, unix_path, or websocket_url.",
        )
    })?;
    let tcp = TcpStream::connect(&addr).await?;
    let _ = tcp.set_nodelay(true);

    if let Some(ref tls_cfg) = opts.tls {
        let host = opts
            .tls_server_name
            .clone()
            .unwrap_or_else(|| addr.split(':').next().unwrap_or("localhost").to_string());
        let sni = rustls::pki_types::ServerName::try_from(host)
            .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err.to_string()))?;
        let tls_stream = tokio_rustls::TlsConnector::from(tls_cfg.clone())
            .connect(sni, tcp)
            .await?;
        let (r, w) = split_stream_transport(tls_stream, opts.limits);
        return Ok(Client::from_transport(r, w, opts));
    }

    let (r, w) = split_stream_transport(tcp, opts.limits);
    Ok(Client::from_transport(r, w, opts))
}
