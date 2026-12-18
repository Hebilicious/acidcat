use std::io;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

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

pub fn tls_server_config_tls13(
    cert_pem: impl AsRef<[u8]>,
    key_pem: impl AsRef<[u8]>,
) -> io::Result<Arc<rustls::ServerConfig>> {
    let mut cert_reader = io::Cursor::new(cert_pem.as_ref());
    let certs: Vec<_> = rustls_pemfile::certs(&mut cert_reader)
        .collect::<Result<_, _>>()
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err))?;
    if certs.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "no PEM certificates found",
        ));
    }
    let mut key_reader = io::Cursor::new(key_pem.as_ref());
    let key = rustls_pemfile::private_key(&mut key_reader)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err))?
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "no PEM private key found"))?;
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut config = rustls::ServerConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err))?
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err))?;
    config.alpn_protocols = vec![capnp_facts::TLS_ALPN.as_bytes().to_vec()];
    Ok(Arc::new(config))
}

pub fn tls_client_config_tls13(extra_roots_pem: &[&[u8]]) -> io::Result<Arc<rustls::ClientConfig>> {
    let mut roots = rustls::RootCertStore::empty();
    for pem in extra_roots_pem {
        let mut reader = io::Cursor::new(*pem);
        for cert in rustls_pemfile::certs(&mut reader) {
            let cert = cert.map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err))?;
            roots
                .add(cert)
                .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err))?;
        }
    }
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut config = rustls::ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    config.alpn_protocols = vec![capnp_facts::TLS_ALPN.as_bytes().to_vec()];
    Ok(Arc::new(config))
}

#[derive(Clone, Copy, Debug, Default)]
pub struct StreamOptions {
    pub packed: bool,
    pub zstd: bool,
    pub zstd_stream: bool,
}

pub struct MuxOptions {
    pub address: String,
    pub listener: Option<TcpListener>,
    pub tls: Arc<rustls::ServerConfig>,
    pub handshake_timeout: Duration,
    pub packed: bool,
    pub zstd: bool,
    pub zstd_stream: bool,
}

impl MuxOptions {
    pub fn new(address: impl Into<String>, tls: Arc<rustls::ServerConfig>) -> Self {
        Self {
            address: address.into(),
            listener: None,
            tls,
            handshake_timeout: super::DEFAULT_TLS_HANDSHAKE_TIMEOUT,
            packed: false,
            zstd: false,
            zstd_stream: false,
        }
    }
}

pub struct ServeOptions {
    pub address: String,
    pub unix_path: Option<PathBuf>,
    pub tls: Option<Arc<rustls::ServerConfig>>,
    pub websocket: bool,
    pub websocket_path: String,
    pub allowed_origins: Option<OriginFilter>,
    pub packed: bool,
    pub zstd: bool,
    pub zstd_stream: bool,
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
            packed: false,
            zstd: false,
            zstd_stream: false,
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
    pub bindings: Option<super::Bindings>,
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
    pub packed: bool,
    pub zstd: bool,
    pub zstd_stream: bool,
}

impl Default for DialOptions {
    fn default() -> Self {
        Self {
            address: None,
            bindings: None,
            unix_path: None,
            tls: None,
            tls_server_name: None,
            websocket_url: None,
            mode: CapnpMode::Gate,
            bearer_token: String::new(),
            metadata: Vec::new(),
            limits: CapnpLimits::default(),
            chunk_bytes: capnp_facts::ATTACHMENT_CHUNK_BYTES_DEFAULT,
            packed: false,
            zstd: false,
            zstd_stream: false,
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

fn pack_capnp_frame(unpacked: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(unpacked.len());
    let mut i = 0;
    while i + 8 <= unpacked.len() {
        let mut tag: u8 = 0;
        let mut nz = [0u8; 8];
        let mut nz_len = 0usize;
        for b in 0..8 {
            let v = unpacked[i + b];
            if v != 0 {
                tag |= 1 << b;
                nz[nz_len] = v;
                nz_len += 1;
            }
        }
        out.push(tag);
        out.extend_from_slice(&nz[..nz_len]);
        i += 8;
        if tag == 0x00 {
            let mut zeros: u8 = 0;
            while i + 8 <= unpacked.len()
                && zeros < 255
                && unpacked[i..i + 8].iter().all(|&b| b == 0)
            {
                zeros += 1;
                i += 8;
            }
            out.push(zeros);
        } else if tag == 0xff {
            let mut lits: u8 = 0;
            let start = i;
            while i + 8 <= unpacked.len()
                && lits < 255
                && unpacked[i..i + 8].iter().filter(|&&b| b != 0).count() >= 7
            {
                lits += 1;
                i += 8;
            }
            out.push(lits);
            out.extend_from_slice(&unpacked[start..i]);
        }
    }
    out
}

struct PackedStreamUnpacker {
    max_message_bytes: usize,
    max_words: usize,
    buf: Vec<u8>,
    read_pos: usize,
    header_words: Option<usize>,
    expected_words: Option<usize>,
    header_bytes: Vec<u8>,
    frame_bytes: Option<Vec<u8>>,
    unpacked_words: usize,
}

impl PackedStreamUnpacker {
    fn new(max_message_bytes: usize) -> Self {
        Self {
            max_message_bytes,
            max_words: max_message_bytes / 8,
            buf: Vec::new(),
            read_pos: 0,
            header_words: None,
            expected_words: None,
            header_bytes: Vec::new(),
            frame_bytes: None,
            unpacked_words: 0,
        }
    }

    fn has_pending(&self) -> bool {
        self.read_pos < self.buf.len() || self.unpacked_words > 0
    }

    fn push(&mut self, chunk: &[u8]) -> io::Result<Vec<Vec<u8>>> {
        if !chunk.is_empty() {
            if self.read_pos > 0 {
                self.buf.drain(..self.read_pos);
                self.read_pos = 0;
            }
            self.buf.extend_from_slice(chunk);
        }
        let mut frames = Vec::new();
        loop {
            if self.read_pos >= self.buf.len() {
                break;
            }
            let start = self.read_pos;
            let tag = self.buf[start];
            if tag == 0x00 {
                if start + 2 > self.buf.len() {
                    break;
                }
                let zero_words = self.buf[start + 1] as usize + 1;
                self.read_pos = start + 2;
                self.append_zero_words(zero_words, &mut frames)?;
                continue;
            }
            if tag == 0xff {
                if start + 10 > self.buf.len() {
                    break;
                }
                let extra_words = self.buf[start + 9] as usize;
                let needed = 10 + extra_words * 8;
                if start + needed > self.buf.len() {
                    break;
                }
                let mut words = Vec::with_capacity((1 + extra_words) * 8);
                words.extend_from_slice(&self.buf[start + 1..start + 9]);
                words.extend_from_slice(&self.buf[start + 10..start + needed]);
                self.read_pos = start + needed;
                for w in words.chunks_exact(8) {
                    self.append_literal_word(w, &mut frames)?;
                }
                continue;
            }
            let count = tag.count_ones() as usize;
            if start + 1 + count > self.buf.len() {
                break;
            }
            let mut word = [0u8; 8];
            let mut src = start + 1;
            for (b, slot) in word.iter_mut().enumerate() {
                if (tag & (1 << b)) != 0 {
                    *slot = self.buf[src];
                    src += 1;
                }
            }
            self.read_pos = src;
            self.append_literal_word(&word, &mut frames)?;
        }
        if self.read_pos == self.buf.len() {
            self.buf.clear();
            self.read_pos = 0;
        }
        Ok(frames)
    }

    fn append_zero_words(&mut self, count: usize, frames: &mut Vec<Vec<u8>>) -> io::Result<()> {
        let limit = self.expected_words.unwrap_or(self.max_words);
        if self.unpacked_words.saturating_add(count) > limit {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Packed Cap'n Proto message exceeds limit or boundary.",
            ));
        }
        if self.frame_bytes.is_some() {
            self.unpacked_words += count;
            self.maybe_emit(frames);
            return Ok(());
        }
        let zero = [0u8; 8];
        for _ in 0..count {
            self.append_literal_word(&zero, frames)?;
        }
        Ok(())
    }

    fn append_literal_word(&mut self, word: &[u8], frames: &mut Vec<Vec<u8>>) -> io::Result<()> {
        let limit = self.expected_words.unwrap_or(self.max_words);
        if self.unpacked_words.saturating_add(1) > limit {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Packed Cap'n Proto message exceeds limit or boundary.",
            ));
        }
        if let Some(ref mut frame) = self.frame_bytes {
            let off = self.unpacked_words * 8;
            frame[off..off + 8].copy_from_slice(word);
            self.unpacked_words += 1;
            self.maybe_emit(frames);
            return Ok(());
        }
        if self.header_words.is_none() {
            let count_minus_1 = u32::from_le_bytes([word[0], word[1], word[2], word[3]]) as usize;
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
                    "Cap'n Proto header exceeds max_message_bytes.",
                ));
            }
            self.header_words = Some(header_words);
            self.header_bytes = vec![0u8; header_bytes];
        }
        let off = self.unpacked_words * 8;
        self.header_bytes[off..off + 8].copy_from_slice(word);
        self.unpacked_words += 1;
        if Some(self.unpacked_words) == self.header_words {
            let seg_count = u32::from_le_bytes([
                self.header_bytes[0],
                self.header_bytes[1],
                self.header_bytes[2],
                self.header_bytes[3],
            ]) as usize
                + 1;
            let mut payload_words: usize = 0;
            for i in 0..seg_count {
                let soff = 4 + i * 4;
                let w = u32::from_le_bytes([
                    self.header_bytes[soff],
                    self.header_bytes[soff + 1],
                    self.header_bytes[soff + 2],
                    self.header_bytes[soff + 3],
                ]) as usize;
                payload_words = payload_words.saturating_add(w);
            }
            let total_bytes = self
                .header_bytes
                .len()
                .saturating_add(payload_words.saturating_mul(8));
            if total_bytes > self.max_message_bytes {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!(
                        "Cap'n Proto message ({total_bytes} bytes) exceeds limit ({}).",
                        self.max_message_bytes
                    ),
                ));
            }
            self.expected_words = Some(total_bytes / 8);
            let mut frame = vec![0u8; total_bytes];
            frame[..self.header_bytes.len()].copy_from_slice(&self.header_bytes);
            self.frame_bytes = Some(frame);
            self.maybe_emit(frames);
        }
        Ok(())
    }

    fn maybe_emit(&mut self, frames: &mut Vec<Vec<u8>>) {
        if self.expected_words == Some(self.unpacked_words) {
            if let Some(frame) = self.frame_bytes.take() {
                frames.push(frame);
            }
            self.header_words = None;
            self.expected_words = None;
            self.header_bytes.clear();
            self.unpacked_words = 0;
        }
    }
}

fn unpack_capnp_frame(packed: &[u8], max_message_bytes: usize) -> io::Result<Vec<u8>> {
    let mut unpacker = PackedStreamUnpacker::new(max_message_bytes);
    let mut frames = unpacker.push(packed)?;
    if frames.len() != 1 || unpacker.has_pending() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Malformed packed Cap'n Proto frame.",
        ));
    }
    Ok(frames.remove(0))
}

#[derive(Clone, Copy)]
enum StreamFraming {
    Unpacked,
    Packed,
    Zstd,
    ZstdStream,
}

impl StreamFraming {
    fn resolve(packed: bool, zstd: bool, streaming: bool, websocket: bool) -> io::Result<Self> {
        match (packed, zstd, streaming, websocket) {
            (false, false, true, false) => Ok(Self::ZstdStream),
            (false, true, false, false) => Ok(Self::Zstd),
            (_, true, _, _) | (_, _, true, _) => Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Select one Zstandard mode on an unpacked TCP or Unix stream.",
            )),
            (true, false, false, _) => Ok(Self::Packed),
            (false, false, false, _) => Ok(Self::Unpacked),
        }
    }
}

fn word_deltas(source: Option<&[u8]>, output: &mut [u8]) {
    let word = |bytes: &[u8], at: usize| u64::from_le_bytes(bytes[at..at + 8].try_into().unwrap());
    let mut last = [None; 1 << capnp_facts::ZSTD_DELTA_BITS];
    let mut stride = 0;
    for i in (0..output.len()).step_by(8) {
        let original = source.unwrap_or(output);
        let prediction = if stride == 0 {
            0
        } else {
            word(original, i - stride)
        };
        let (value, result) = if source.is_some() {
            let value = word(original, i);
            (value, value.wrapping_sub(prediction))
        } else {
            let value = word(output, i).wrapping_add(prediction);
            (value, value)
        };
        let hash = ((value ^ (value >> 32)) as u32).wrapping_mul(capnp_facts::ZSTD_DELTA_HASH)
            >> (32 - capnp_facts::ZSTD_DELTA_BITS);
        if let Some(previous) = last[hash as usize].replace(i) {
            if value != 0 && word(original, previous) == value {
                stride = i - previous;
            }
        }
        output[i..i + 8].copy_from_slice(&result.to_le_bytes());
    }
}

fn encode_zstd_frame(
    encoder: &mut zstd::bulk::Compressor<'_>,
    frame: &[u8],
    wire: &mut Vec<u8>,
    deltas: &mut Vec<u8>,
) -> io::Result<()> {
    let mut plain = u32::try_from(frame.len()).map_err(io::Error::other)?;
    let delta = frame.len() >= capnp_facts::ZSTD_DELTA_MIN_BYTES;
    wire.clear();
    let header = capnp_facts::ZSTD_HEADER_BYTES;
    if frame.len() >= 512 {
        wire.reserve(header + zstd::compress_bound(frame.len()));
        let mut body = io::Cursor::new(&mut *wire);
        body.set_position(header as u64);
        let input = if delta {
            deltas.resize(frame.len(), 0);
            word_deltas(Some(frame), deltas);
            deltas.as_slice()
        } else {
            frame
        };
        encoder.compress_to_buffer(input, &mut body)?;
    }
    if wire.is_empty() || wire.len() >= header + frame.len() {
        wire.resize(header, 0);
        wire.extend_from_slice(frame);
    } else if delta {
        plain |= capnp_facts::ZSTD_DELTA_FLAG as u32;
    }
    let stored = (wire.len() - header) as u32;
    wire[..4].copy_from_slice(&stored.to_le_bytes());
    wire[4..header].copy_from_slice(&plain.to_le_bytes());
    Ok(())
}

async fn read_zstd_stream<R: tokio::io::AsyncRead + Unpin>(
    reader: &mut R,
    max_bytes: usize,
    output: &mpsc::Sender<io::Result<Vec<u8>>>,
) -> io::Result<()> {
    use tokio::io::AsyncReadExt;
    use zstd::zstd_safe::{FrameHeaderStatus, find_frame_compressed_size, get_frame_header};

    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "Invalid Zstandard RPC frame.");
    let mut decoder = zstd::bulk::Decompressor::new()?;
    let mut header = [0u8; capnp_facts::ZSTD_HEADER_BYTES];
    let mut body = Vec::new();
    loop {
        let n = reader.read(&mut header).await?;
        if n == 0 {
            return Ok(());
        }
        reader.read_exact(&mut header[n..]).await?;
        let stored = u32::from_le_bytes(header[..4].try_into().unwrap()) as usize;
        let tagged = u32::from_le_bytes(header[4..].try_into().unwrap()) as usize;
        let delta = tagged & capnp_facts::ZSTD_DELTA_FLAG != 0;
        let plain = tagged & !capnp_facts::ZSTD_DELTA_FLAG;
        if !(16..=max_bytes).contains(&plain)
            || plain % 8 != 0
            || !(1..=plain).contains(&stored)
            || (delta && stored == plain)
        {
            return Err(invalid());
        }
        body.resize(stored, 0);
        reader.read_exact(&mut body).await?;
        let mut frame = if stored == plain {
            std::mem::take(&mut body)
        } else {
            let Ok(FrameHeaderStatus::Complete(h)) = get_frame_header(&body) else {
                return Err(invalid());
            };
            if h.windowSize > max_bytes.max(1024) as u64
                || h.dictID != 0
                || find_frame_compressed_size(&body) != Ok(stored)
            {
                return Err(invalid());
            }
            decoder.decompress(&body, plain)?
        };
        if frame.len() != plain {
            return Err(invalid());
        }
        if delta {
            word_deltas(None, &mut frame);
        }
        if complete_capnp_frame_len(&frame) != Some(plain) {
            return Err(invalid());
        }
        if output.send(Ok(frame)).await.is_err() {
            return Ok(());
        }
    }
}

const WINDOW_LOG: u32 = capnp_facts::ZSTD_STREAM_WINDOW_BYTES.ilog2();

async fn decompress_stream<R: tokio::io::AsyncRead + Unpin>(
    reader: &mut R,
    output: &mpsc::Sender<io::Result<Vec<u8>>>,
) -> io::Result<()> {
    use tokio::io::AsyncReadExt;
    use zstd::stream::raw::{DParameter, Decoder, Operation};
    use zstd::zstd_safe::{FrameHeaderStatus, get_frame_header};

    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "Invalid Zstandard stream.");
    let mut input = [0u8; 8192];
    let mut n = 0;
    loop {
        match get_frame_header(&input[..n]).map_err(|_| invalid())? {
            FrameHeaderStatus::Incomplete { src_size } => {
                reader.read_exact(&mut input[n..src_size]).await?;
                n = src_size;
            }
            FrameHeaderStatus::Complete(h) => {
                if input[..4] != [0x28, 0xb5, 0x2f, 0xfd]
                    || h.dictID != 0
                    || h.windowSize > capnp_facts::ZSTD_STREAM_WINDOW_BYTES as u64
                {
                    return Err(invalid());
                }
                break;
            }
        }
    }
    let mut decoder = Decoder::new()?;
    decoder.set_parameter(DParameter::WindowLogMax(WINDOW_LOG))?;
    let mut plain = [0u8; 8192];
    loop {
        let mut offset = 0;
        loop {
            let status = decoder.run_on_buffers(&input[offset..n], &mut plain)?;
            offset += status.bytes_read;
            if status.remaining == 0 && offset != n {
                return Err(invalid());
            }
            if status.bytes_written != 0
                && output
                    .send(Ok(plain[..status.bytes_written].to_vec()))
                    .await
                    .is_err()
            {
                return Ok(());
            }
            if status.remaining == 0 {
                return if reader.read(&mut input).await? == 0 {
                    Ok(())
                } else {
                    Err(invalid())
                };
            }
            if offset == n && status.bytes_written < plain.len() {
                break;
            }
        }
        n = reader.read(&mut input).await?;
        if n == 0 {
            return Ok(());
        }
    }
}

async fn compress_stream<W: tokio::io::AsyncWrite + Unpin>(
    writer: &mut W,
    frames: &mut mpsc::Receiver<Vec<u8>>,
    max_bytes: usize,
) -> io::Result<()> {
    use std::io::Write;
    use tokio::io::AsyncWriteExt;
    use zstd::stream::raw::{CParameter, Encoder};

    let mut encoder = Encoder::new(1)?;
    encoder.set_parameter(CParameter::WindowLog(WINDOW_LOG))?;
    let mut stream = zstd::stream::zio::Writer::new(Vec::new(), encoder);
    while let Some(frame) = frames.recv().await {
        if frame.len() > max_bytes {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Cap'n Proto message exceeds limit.",
            ));
        }
        stream.write_all(&frame)?;
        stream.flush()?;
        writer.write_all(stream.writer()).await?;
        writer.flush().await?;
        stream.writer_mut().clear();
    }
    stream.finish()?;
    writer.write_all(stream.writer()).await?;
    writer.shutdown().await
}

fn split_stream_transport<S>(
    stream: S,
    limits: CapnpLimits,
    framing: StreamFraming,
) -> (BoxedRead, BoxedWrite)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + 'static,
{
    let (mut rh, mut wh) = tokio::io::split(stream);
    if matches!(framing, StreamFraming::Unpacked) {
        let reader = BoundedCapnpReader::new(rh.compat(), limits.max_message_bytes);
        let writer = wh.compat_write();
        return (Box::pin(reader), Box::pin(writer));
    }

    let streaming = matches!(framing, StreamFraming::ZstdStream);
    let capacity = if streaming || matches!(framing, StreamFraming::Zstd) {
        1
    } else {
        64
    };
    let (in_tx, in_rx) = mpsc::channel::<io::Result<Vec<u8>>>(capacity);
    let (out_tx, mut out_rx) = mpsc::channel::<Vec<u8>>(capacity);
    let max_bytes = limits.max_message_bytes;

    tokio::spawn(async move {
        use tokio::io::AsyncReadExt;
        if streaming || matches!(framing, StreamFraming::Zstd) {
            tokio::select! {
                _ = in_tx.closed() => {}
                result = async {
                    if streaming {
                        decompress_stream(&mut rh, &in_tx).await
                    } else {
                        read_zstd_stream(&mut rh, max_bytes, &in_tx).await
                    }
                } => {
                    if let Err(err) = result {
                        let _ = in_tx.send(Err(err)).await;
                    }
                }
            }
            return;
        }
        let mut unpacker = PackedStreamUnpacker::new(max_bytes);
        let mut buf = [0u8; 8192];
        loop {
            match rh.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => match unpacker.push(&buf[..n]) {
                    Ok(frames) => {
                        for frame in frames {
                            if in_tx.send(Ok(frame)).await.is_err() {
                                return;
                            }
                        }
                    }
                    Err(err) => {
                        let _ = in_tx.send(Err(err)).await;
                        return;
                    }
                },
                Err(err) => {
                    let _ = in_tx.send(Err(err)).await;
                    return;
                }
            }
        }
    });

    tokio::spawn(async move {
        use tokio::io::AsyncWriteExt;
        if streaming {
            let _ = compress_stream(&mut wh, &mut out_rx, max_bytes).await;
            return;
        }
        let mut compressor = if matches!(framing, StreamFraming::Zstd) {
            let Ok(compressor) = zstd::bulk::Compressor::new(1) else {
                return;
            };
            Some(compressor)
        } else {
            None
        };
        let mut wire = Vec::new();
        let mut deltas = Vec::new();
        while let Some(frame) = out_rx.recv().await {
            if let Some(encoder) = &mut compressor {
                if frame.len() > max_bytes
                    || encode_zstd_frame(encoder, &frame, &mut wire, &mut deltas).is_err()
                {
                    break;
                }
            } else {
                wire = pack_capnp_frame(&frame);
            }
            if wh.write_all(&wire).await.is_err() {
                break;
            }
            if wh.flush().await.is_err() {
                break;
            }
        }
        let _ = wh.shutdown().await;
    });

    let reader = ChannelAsyncRead {
        rx: in_rx,
        buf: io::Cursor::default(),
    };
    let reader: BoxedRead = if streaming {
        Box::pin(BoundedCapnpReader::new(reader, max_bytes))
    } else {
        Box::pin(reader)
    };
    (
        reader,
        Box::pin(CapnpFrameWsWriter {
            tx: out_tx,
            buf: Vec::new(),
            pending_send: None,
        }),
    )
}

pub(crate) fn split_ws_transport<S>(
    ws: tokio_tungstenite::WebSocketStream<S>,
    limits: CapnpLimits,
    packed: bool,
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
                    let frame = if packed {
                        match unpack_capnp_frame(&data, max_bytes) {
                            Ok(unpacked) => unpacked,
                            Err(err) => {
                                let _ = close_tx_reader
                                    .send((
                                        CloseCode::from(
                                            capnp_facts::ws_close_codes::PROTOCOL_ERROR,
                                        ),
                                        "malformed Cap'n Proto frame".to_string(),
                                    ))
                                    .await;
                                let _ = in_tx.send(Err(err)).await;
                                break;
                            }
                        }
                    } else {
                        data.to_vec()
                    };
                    if in_tx.send(Ok(frame)).await.is_err() {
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
                            let wire = if packed { pack_capnp_frame(&frame) } else { frame };
                            if ws_sink.send(WsMessage::Binary(wire.into())).await.is_err() {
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
            buf: io::Cursor::default(),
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
    buf: io::Cursor<Vec<u8>>,
}

impl AsyncRead for ChannelAsyncRead {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        out: &mut [u8],
    ) -> Poll<io::Result<usize>> {
        while self.buf.position() == self.buf.get_ref().len() as u64 {
            let Some(frame) = std::task::ready!(self.rx.poll_recv(cx)) else {
                return Poll::Ready(Ok(0));
            };
            self.buf = io::Cursor::new(frame?);
        }
        Poll::Ready(io::Read::read(&mut self.buf, out))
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
    let count_minus_one = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]);
    let seg_count = (count_minus_one as usize).checked_add(1)?;
    let header_words = (seg_count / 2) + 1;
    let header_bytes = header_words.checked_mul(8)?;
    if buf.len() < header_bytes {
        return None;
    }
    let mut payload_words: usize = 0;
    for i in 0..seg_count {
        let off = 4 + i * 4;
        payload_words = payload_words.checked_add(u32::from_le_bytes([
            buf[off],
            buf[off + 1],
            buf[off + 2],
            buf[off + 3],
        ]) as usize)?;
    }
    let total = header_bytes.checked_add(payload_words.checked_mul(8)?)?;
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

impl<C: Send + Sync + 'static> Server<C> {
    pub fn serve_stream<S>(&self, stream: S, opts: StreamOptions) -> io::Result<()>
    where
        S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin + 'static,
    {
        if !self.valid_bindings {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Generated services require a matching target.",
            ));
        }
        let framing = StreamFraming::resolve(opts.packed, opts.zstd, opts.zstd_stream, false)?;
        let (r, w) = split_stream_transport(stream, self.limits(), framing);
        self.serve_transport(r, w);
        Ok(())
    }
}

fn ensure_capnp_alpn(config: &Arc<rustls::ServerConfig>) -> Arc<rustls::ServerConfig> {
    if !config.alpn_protocols.is_empty() {
        return config.clone();
    }
    let mut cloned = (**config).clone();
    cloned.alpn_protocols = vec![capnp_facts::TLS_ALPN.as_bytes().to_vec()];
    Arc::new(cloned)
}

fn mux_alpn_config(config: &Arc<rustls::ServerConfig>) -> Arc<rustls::ServerConfig> {
    let mut cloned = (**config).clone();
    let existing = cloned.alpn_protocols;
    let mut merged: Vec<Vec<u8>> = Vec::with_capacity(existing.len() + 3);
    for proto in [
        capnp_facts::TLS_ALPN.as_bytes(),
        b"h2".as_slice(),
        b"http/1.1".as_slice(),
    ] {
        if !existing.iter().any(|p| p.as_slice() == proto) {
            merged.push(proto.to_vec());
        }
    }
    for proto in existing {
        if !merged.iter().any(|p| p == &proto) {
            merged.push(proto);
        }
    }
    cloned.alpn_protocols = merged;
    Arc::new(cloned)
}

pub fn serve_tcp_listener<C: Send + Sync + 'static>(
    server: Arc<Server<C>>,
    listener: TcpListener,
    opts: ServeOptions,
) -> io::Result<Served> {
    if !server.valid_bindings {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Generated services require a matching target.",
        ));
    }
    let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
    let (done_tx, done_rx) = oneshot::channel::<()>();
    let limits = server.limits();
    let ws_mode = opts.websocket;
    let packed = opts.packed;
    let framing = StreamFraming::resolve(packed, opts.zstd, opts.zstd_stream, ws_mode)?;
    let ws_path = opts.websocket_path.clone();
    let allowed_origins = opts.allowed_origins.clone();
    let tls_acceptor = opts.tls.as_ref().map(|cfg| {
        let resolved = if ws_mode {
            cfg.clone()
        } else {
            ensure_capnp_alpn(cfg)
        };
        tokio_rustls::TlsAcceptor::from(resolved)
    });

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
                                    let (r, w) = split_ws_transport(ws, limits, packed);
                                    srv.serve_transport(r, w);
                                }
                            } else {
                                let (r, w) = split_stream_transport(tls_stream, limits, framing);
                                srv.serve_transport(r, w);
                            }
                        } else if ws_mode {
                            if let Ok(ws) = accept_ws(stream, path, origins, limits).await {
                                let (r, w) = split_ws_transport(ws, limits, packed);
                                srv.serve_transport(r, w);
                            }
                        } else {
                            let (r, w) = split_stream_transport(stream, limits, framing);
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

pub async fn serve_tls_alpn<C: Send + Sync + 'static>(
    server: Arc<Server<C>>,
    mut routes: crate::remote::Routes,
    opts: MuxOptions,
) -> io::Result<Served> {
    if !server.valid_bindings {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Generated services require a matching target.",
        ));
    }
    let framing = StreamFraming::resolve(opts.packed, opts.zstd, opts.zstd_stream, false)?;
    let limits = server.limits();
    let listener = match opts.listener {
        Some(ln) => ln,
        None => {
            let addr = if opts.address.is_empty() {
                "127.0.0.1:0"
            } else {
                opts.address.as_str()
            };
            TcpListener::bind(addr).await?
        }
    };
    let local_addr: SocketAddr = listener.local_addr()?;
    let port = local_addr.port();
    let address = local_addr.to_string();
    let url = Some(format!("https://{address}"));

    routes.sort_by_key(|(prefix, _)| std::cmp::Reverse(prefix.len()));
    let routes = Arc::new(routes);
    let acceptor = tokio_rustls::TlsAcceptor::from(mux_alpn_config(&opts.tls));
    let handshake_timeout = if opts.handshake_timeout.is_zero() {
        super::DEFAULT_TLS_HANDSHAKE_TIMEOUT
    } else {
        opts.handshake_timeout
    };

    let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
    let (done_tx, done_rx) = oneshot::channel::<()>();
    let stop = tokio_util::sync::CancellationToken::new();
    let stopped = stop.clone();
    let connections = tokio_util::task::TaskTracker::new();
    let server_clone = server.clone();

    tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = &mut shutdown_rx => break,
                res = listener.accept() => {
                    let Ok((stream, _)) = res else { break };
                    let _ = stream.set_nodelay(true);
                    let acceptor = acceptor.clone();
                    let srv = server_clone.clone();
                    let routes = routes.clone();
                    let stopped = stopped.clone();
                    let tasks = connections.clone();
                    connections.spawn(async move {
                        let accepted = tokio::select! {
                            () = stopped.cancelled() => return,
                            res = tokio::time::timeout(handshake_timeout, acceptor.accept(stream)) => res,
                        };
                        let Ok(Ok(tls_stream)) = accepted else { return };
                        let proto = tls_stream.get_ref().1.alpn_protocol().map(|p| p.to_vec());
                        match proto.as_deref() {
                            Some(p) if p == capnp_facts::TLS_ALPN.as_bytes() => {
                                let (r, w) = split_stream_transport(tls_stream, limits, framing);
                                srv.serve_transport(r, w);
                            }
                            Some(b"h2") | Some(b"http/1.1") | None => {
                                crate::remote::serve_connection(tls_stream, "https", routes, stopped, tasks).await;
                            }
                            Some(_) => {}
                        }
                    });
                }
            }
        }
        drop(listener);
        stop.cancel();
        connections.close();
        tokio::join!(server_clone.close_gracefully(), connections.wait());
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

pub async fn serve<C: Send + Sync + 'static>(
    server: Arc<Server<C>>,
    opts: ServeOptions,
) -> io::Result<Served> {
    if !server.valid_bindings {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Generated services require a matching target.",
        ));
    }
    let limits = server.limits();
    let ws_mode = opts.websocket;
    let packed = opts.packed;
    let framing = StreamFraming::resolve(packed, opts.zstd, opts.zstd_stream, ws_mode)?;
    let ws_path = opts.websocket_path.clone();
    let allowed_origins = opts.allowed_origins.clone();
    let tls_acceptor = opts.tls.as_ref().map(|cfg| {
        let resolved = if ws_mode {
            cfg.clone()
        } else {
            ensure_capnp_alpn(cfg)
        };
        tokio_rustls::TlsAcceptor::from(resolved)
    });

    #[cfg(unix)]
    if let Some(unix_path) = opts.unix_path.clone() {
        let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();
        let (done_tx, done_rx) = oneshot::channel::<()>();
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
                                        let (r, w) = split_ws_transport(ws, limits, packed);
                                        srv.serve_transport(r, w);
                                    }
                                } else {
                                    let (r, w) = split_stream_transport(tls_stream, limits, framing);
                                    srv.serve_transport(r, w);
                                }
                            } else if ws_mode {
                                if let Ok(ws) = accept_ws(stream, path, origins, limits).await {
                                    let (r, w) = split_ws_transport(ws, limits, packed);
                                    srv.serve_transport(r, w);
                                }
                            } else {
                                let (r, w) = split_stream_transport(stream, limits, framing);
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
    serve_tcp_listener(server, listener, opts)
}

impl Client {
    pub fn from_stream<S>(stream: S, opts: DialOptions) -> io::Result<Self>
    where
        S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin + 'static,
    {
        let framing = StreamFraming::resolve(opts.packed, opts.zstd, opts.zstd_stream, false)?;
        let (r, w) = split_stream_transport(stream, opts.limits, framing);
        Ok(Client::from_transport(r, w, opts))
    }
}

pub async fn dial(opts: DialOptions) -> io::Result<Client> {
    let framing = StreamFraming::resolve(
        opts.packed,
        opts.zstd,
        opts.zstd_stream,
        opts.websocket_url.is_some(),
    )?;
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
            let (r, w) = split_ws_transport(ws, opts.limits, opts.packed);
            return Ok(Client::from_transport(r, w, opts));
        }

        let (ws, _) = tokio_tungstenite::client_async_with_config(req, tcp, Some(cfg))
            .await
            .map_err(|err| io::Error::other(err.to_string()))?;
        let (r, w) = split_ws_transport(ws, opts.limits, opts.packed);
        return Ok(Client::from_transport(r, w, opts));
    }

    #[cfg(unix)]
    if let Some(ref unix_path) = opts.unix_path {
        let stream = tokio::net::UnixStream::connect(unix_path).await?;
        let (r, w) = split_stream_transport(stream, opts.limits, framing);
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
        let tls_cfg = if tls_cfg.alpn_protocols.is_empty() {
            let mut cloned = (**tls_cfg).clone();
            cloned.alpn_protocols = vec![capnp_facts::TLS_ALPN.as_bytes().to_vec()];
            Arc::new(cloned)
        } else {
            tls_cfg.clone()
        };
        let host = opts
            .tls_server_name
            .clone()
            .unwrap_or_else(|| addr.split(':').next().unwrap_or("localhost").to_string());
        let sni = rustls::pki_types::ServerName::try_from(host)
            .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err.to_string()))?;
        let tls_stream = tokio_rustls::TlsConnector::from(tls_cfg)
            .connect(sni, tcp)
            .await?;
        let (r, w) = split_stream_transport(tls_stream, opts.limits, framing);
        return Ok(Client::from_transport(r, w, opts));
    }

    let (r, w) = split_stream_transport(tcp, opts.limits, framing);
    Ok(Client::from_transport(r, w, opts))
}
