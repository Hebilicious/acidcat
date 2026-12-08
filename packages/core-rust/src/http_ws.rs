use std::time::Duration;

use http::{HeaderMap, HeaderName, HeaderValue, Method, Request, header};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;

use crate::facts_generated::{
    HTTP_WS_CLOSE_REASON_MAX_BYTES, HTTP_WS_INIT_TIMEOUT_MS, HTTP_WS_PING, HTTP_WS_PONG,
    HTTP_WS_PROTECTED_HEADER_PREFIX, HTTP_WS_PROTECTED_HEADERS, HTTP_WS_REFUSAL_CODE_OFFSET,
    HTTP_WS_SUBPROTOCOL,
};
use crate::outcome::{CallFailure, Kind};
use crate::remote::header_text;
use crate::session::{Session, SubscribeOptions};
use crate::subscription::Occurrence;

pub const SUBPROTOCOL: &str = HTTP_WS_SUBPROTOCOL;
pub const ACK: &str = r#"{"type":"connection_ack"}"#;
pub const PING: &str = HTTP_WS_PING;
pub const PONG: &str = HTTP_WS_PONG;
pub const DEFAULT_INIT_TIMEOUT: Duration = Duration::from_millis(HTTP_WS_INIT_TIMEOUT_MS);
pub const REFUSAL_CODE_OFFSET: u16 = HTTP_WS_REFUSAL_CODE_OFFSET;
pub const CLOSE_REASON_MAX_BYTES: usize = HTTP_WS_CLOSE_REASON_MAX_BYTES;

/// WebSocket close codes defined by `spec/surfaces/http.md#websocket-events`.
pub mod close_codes {
    use crate::facts_generated::http_ws_close_codes;

    pub const NORMAL: u16 = http_ws_close_codes::NORMAL;
    pub const MESSAGE_TOO_BIG: u16 = http_ws_close_codes::MESSAGE_TOO_BIG;
    pub const BAD_REQUEST: u16 = http_ws_close_codes::BAD_REQUEST;
    pub const UNAUTHORIZED: u16 = http_ws_close_codes::UNAUTHORIZED;
    pub const INIT_TIMEOUT: u16 = http_ws_close_codes::INIT_TIMEOUT;
    pub const SUBSCRIBER_ALREADY_EXISTS: u16 = http_ws_close_codes::SUBSCRIBER_ALREADY_EXISTS;
    pub const TOO_MANY_INITS: u16 = http_ws_close_codes::TOO_MANY_INITS;
}

pub fn is_ws_upgrade<B>(request: &Request<B>) -> bool {
    request.method() == Method::GET
        && header_text(request.headers(), header::UPGRADE.as_str())
            .is_some_and(|value| value.trim().eq_ignore_ascii_case("websocket"))
}

pub fn is_protected_header(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    HTTP_WS_PROTECTED_HEADERS.contains(&lower.as_str())
        || lower.starts_with(HTTP_WS_PROTECTED_HEADER_PREFIX)
}

fn is_valid_header_value(value: &str) -> bool {
    value
        .bytes()
        .all(|byte| byte == b'\t' || (0x20..=0x7e).contains(&byte))
}

pub fn merge_init_headers(
    upgrade_headers: &HeaderMap,
    init_headers: Option<&Map<String, Value>>,
) -> Result<HeaderMap, ()> {
    let mut merged = upgrade_headers.clone();
    for (name, raw_value) in init_headers.into_iter().flatten() {
        let header_name = HeaderName::try_from(name.as_str()).map_err(|_| ())?;
        let text = raw_value
            .as_str()
            .filter(|v| is_valid_header_value(v))
            .ok_or(())?;
        let header_value = HeaderValue::try_from(text).map_err(|_| ())?;
        if !is_protected_header(name) && !merged.contains_key(&header_name) {
            merged.insert(header_name, header_value);
        }
    }
    Ok(merged)
}

pub fn close_reason(message: &str) -> String {
    if message.len() <= CLOSE_REASON_MAX_BYTES {
        return message.to_owned();
    }
    let end = message
        .char_indices()
        .map(|(i, c)| i + c.len_utf8())
        .take_while(|&next| next <= CLOSE_REASON_MAX_BYTES)
        .last()
        .unwrap_or(0);
    message[..end].to_owned()
}

pub fn selected_subprotocol(headers: &HeaderMap) -> Option<&'static str> {
    header_text(headers, "sec-websocket-protocol")?
        .split(',')
        .map(str::trim)
        .any(|token| token == SUBPROTOCOL)
        .then_some(SUBPROTOCOL)
}

fn default_input() -> Value {
    json!({})
}

fn present_value<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(d).map(Some)
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct SubscribeRequest {
    pub id: String,
    pub event: String,
    #[serde(default = "default_input")]
    pub input: Value,
    #[serde(default, deserialize_with = "present_value")]
    pub cursor: Option<Value>,
    #[serde(default, rename = "maxAgeMs", deserialize_with = "present_value")]
    pub max_age_ms: Option<Value>,
}

impl SubscribeRequest {
    pub fn subscribe_options<C: Send + Sync + 'static>(
        &self,
        session: &Session<C>,
        cancel: CancellationToken,
    ) -> Result<SubscribeOptions, CallFailure> {
        let cursor = match &self.cursor {
            None => None,
            Some(Value::String(text)) => Some(text.clone()),
            Some(_) => {
                let failure = if session.closing().is_cancelled() {
                    CallFailure::new(Kind::Cancelled, "The subscription was cancelled.")
                } else if !session.has_event(&self.event) {
                    CallFailure::new(
                        Kind::UnknownCapability,
                        format!("There is no event {}.", self.event),
                    )
                } else {
                    CallFailure::new(Kind::InvalidInput, "cursor must be a string.")
                };
                return Err(failure);
            }
        };
        let max_age_ms = self
            .max_age_ms
            .as_ref()
            .map(|v| v.as_f64().unwrap_or(f64::NAN));
        Ok(SubscribeOptions {
            cursor,
            max_age_ms,
            cancel,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "type")]
pub enum ClientMessage {
    #[serde(rename = "connection_init")]
    ConnectionInit {
        #[serde(default, deserialize_with = "present_value")]
        headers: Option<Value>,
    },
    #[serde(rename = "ping")]
    Ping,
    #[serde(rename = "pong")]
    Pong,
    #[serde(rename = "subscribe")]
    Subscribe(Box<SubscribeRequest>),
    #[serde(rename = "complete")]
    Complete { id: String },
}

pub fn parse_client_message(text: &str) -> Option<ClientMessage> {
    let message: ClientMessage = serde_json::from_str(text).ok()?;
    match &message {
        ClientMessage::ConnectionInit { headers: Some(raw) } => {
            let map = raw.as_object()?;
            for (name, value) in map {
                HeaderName::try_from(name.as_str()).ok()?;
                if !value.as_str().is_some_and(is_valid_header_value) {
                    return None;
                }
            }
        }
        ClientMessage::Subscribe(req) if req.id.is_empty() => return None,
        ClientMessage::Complete { id } if id.is_empty() => return None,
        _ => {}
    }
    Some(message)
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "type")]
pub enum ServerMessage {
    #[serde(rename = "connection_ack")]
    ConnectionAck,
    #[serde(rename = "ping")]
    Ping,
    #[serde(rename = "pong")]
    Pong,
    #[serde(rename = "subscribed")]
    Subscribed { id: String },
    #[serde(rename = "next")]
    Next { id: String, payload: Occurrence },
    #[serde(rename = "complete")]
    Complete { id: String },
    #[serde(rename = "error")]
    Error { id: String, payload: CallFailure },
}

pub fn parse_server_message(text: &str) -> Option<ServerMessage> {
    let mut message: ServerMessage = serde_json::from_str(text).ok()?;
    match &mut message {
        ServerMessage::Subscribed { id }
        | ServerMessage::Next { id, .. }
        | ServerMessage::Complete { id }
        | ServerMessage::Error { id, .. }
            if id.is_empty() =>
        {
            return None;
        }
        ServerMessage::Error { payload, .. } => {
            payload.retry_after_seconds = payload.effective_retry_after_seconds();
        }
        _ => {}
    }
    Some(message)
}

pub fn subscribed_frame(id: &str) -> String {
    json!({ "type": "subscribed", "id": id }).to_string()
}

pub fn next_frame(id: &str, occurrence: &Occurrence) -> String {
    json!({ "type": "next", "id": id, "payload": occurrence.to_json() }).to_string()
}

pub fn complete_frame(id: &str) -> String {
    json!({ "type": "complete", "id": id }).to_string()
}

pub fn error_frame(id: &str, failure: &CallFailure) -> String {
    json!({ "type": "error", "id": id, "payload": failure.to_json() }).to_string()
}

#[cfg(feature = "native")]
mod server {
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    use futures::{SinkExt, StreamExt};
    use http::{HeaderValue, Request, Response, StatusCode, header};
    use hyper_util::rt::TokioIo;
    use tokio::sync::mpsc;
    use tokio::time::Instant;
    use tokio_tungstenite::WebSocketStream;
    use tokio_tungstenite::tungstenite::Message;
    use tokio_tungstenite::tungstenite::error::{CapacityError, Error as WsError};
    use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
    use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
    use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role, WebSocketConfig};
    use tokio_util::sync::CancellationToken;
    use tokio_util::task::TaskTracker;

    use super::{
        ACK, ClientMessage, PING, PONG, REFUSAL_CODE_OFFSET, SubscribeRequest, close_codes,
        close_reason, complete_frame, error_frame, merge_init_headers, next_frame,
        parse_client_message, selected_subprotocol, subscribed_frame,
    };
    use crate::app::Application;
    use crate::http::HttpOptions;
    use crate::remote::{
        Contexts, RequestBody, ResponseBody, empty_response, header_text, server_closing,
        server_tasks,
    };
    use crate::session::Session;

    pub(crate) fn handle_upgrade<C: Send + Sync + 'static>(
        app: Arc<Application<C>>,
        context: Contexts<C>,
        options: Arc<HttpOptions>,
        mut request: Request<RequestBody>,
    ) -> Response<ResponseBody> {
        let key = header_text(request.headers(), "sec-websocket-key")
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_owned);
        let version = header_text(request.headers(), "sec-websocket-version").map(str::trim);
        let Some(key) = key.filter(|_| version == Some("13")) else {
            let mut response = empty_response(400);
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            return response;
        };
        let accept = derive_accept_key(key.as_bytes());
        let subprotocol = selected_subprotocol(request.headers());
        let on_upgrade = hyper::upgrade::on(&mut request);
        let (parts, _body) = request.into_parts();
        let closing = server_closing(&parts);
        let tasks = server_tasks(&parts);

        let mut response = empty_response(StatusCode::SWITCHING_PROTOCOLS.as_u16());
        let headers = response.headers_mut();
        headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
        headers.insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
        if let Ok(value) = HeaderValue::from_str(&accept) {
            headers.insert("sec-websocket-accept", value);
        }
        if let Some(protocol) = subprotocol {
            headers.insert("sec-websocket-protocol", HeaderValue::from_static(protocol));
        }

        let task = async move {
            let Ok(upgraded) = on_upgrade.await else {
                return;
            };
            let mut config = WebSocketConfig::default();
            config.max_message_size = Some(options.maximum_bytes);
            config.max_frame_size = Some(options.maximum_bytes);
            let ws = WebSocketStream::from_raw_socket(
                TokioIo::new(upgraded),
                Role::Server,
                Some(config),
            )
            .await;
            serve_ws(app, context, options, parts, closing, ws).await;
        };
        match tasks {
            Some(tasks) => {
                tasks.spawn(task);
            }
            None => {
                tokio::spawn(task);
            }
        }
        response
    }

    enum Outbound {
        Text(String),
        Close(u16, String),
    }

    enum Step {
        Message(ClientMessage),
        Continue,
        Stop(Option<(u16, String)>),
    }

    fn decode_incoming(
        incoming: Option<Result<Message, WsError>>,
        maximum_bytes: usize,
        out_tx: &mpsc::UnboundedSender<Outbound>,
    ) -> Step {
        let message = match incoming {
            Some(Ok(Message::Text(text))) if text.len() > maximum_bytes => {
                return Step::Stop(Some((
                    close_codes::MESSAGE_TOO_BIG,
                    "The message is too large.".into(),
                )));
            }
            Some(Ok(Message::Text(text))) => match parse_client_message(&text) {
                Some(message) => message,
                None => {
                    return Step::Stop(Some((close_codes::BAD_REQUEST, "Invalid message.".into())));
                }
            },
            Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Frame(_))) => {
                return Step::Continue;
            }
            Some(Ok(Message::Binary(_))) => {
                return Step::Stop(Some((
                    close_codes::BAD_REQUEST,
                    "Expected a text frame.".into(),
                )));
            }
            Some(Err(WsError::Capacity(CapacityError::MessageTooLong { .. }))) => {
                return Step::Stop(Some((
                    close_codes::MESSAGE_TOO_BIG,
                    "The message is too large.".into(),
                )));
            }
            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return Step::Stop(None),
        };
        match message {
            ClientMessage::Ping => {
                let _ = out_tx.send(Outbound::Text(PONG.to_owned()));
                Step::Continue
            }
            ClientMessage::Pong => Step::Continue,
            other => Step::Message(other),
        }
    }

    async fn wait_cancelled(token: Option<&CancellationToken>) {
        match token {
            Some(token) => token.cancelled().await,
            None => std::future::pending().await,
        }
    }

    async fn wait_deadline(deadline: Option<Instant>) {
        match deadline {
            Some(deadline) => tokio::time::sleep_until(deadline).await,
            None => std::future::pending().await,
        }
    }

    async fn serve_ws<C: Send + Sync + 'static>(
        app: Arc<Application<C>>,
        context: Contexts<C>,
        options: Arc<HttpOptions>,
        upgrade_parts: http::request::Parts,
        server_closing: Option<CancellationToken>,
        ws: WebSocketStream<TokioIo<hyper::upgrade::Upgraded>>,
    ) {
        let (ws_sink, ws_stream) = ws.split();
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Outbound>();
        let keepalive = options.keepalive;

        let writer = tokio::spawn(async move {
            let mut ws_sink = ws_sink;
            loop {
                let next = if keepalive.is_zero() {
                    out_rx.recv().await
                } else {
                    match tokio::time::timeout(keepalive, out_rx.recv()).await {
                        Err(_) => {
                            if ws_sink.send(Message::Text(PING.into())).await.is_err() {
                                return ws_sink;
                            }
                            continue;
                        }
                        Ok(item) => item,
                    }
                };
                match next {
                    Some(Outbound::Text(text)) => {
                        if ws_sink.send(Message::Text(text.into())).await.is_err() {
                            return ws_sink;
                        }
                    }
                    Some(Outbound::Close(code, reason)) => {
                        let frame = CloseFrame {
                            code: CloseCode::from(code),
                            reason: close_reason(&reason).into(),
                        };
                        let _ = ws_sink.send(Message::Close(Some(frame))).await;
                        break;
                    }
                    None => break,
                }
            }
            let _ = ws_sink.close().await;
            ws_sink
        });

        let (close, ws_stream) = run_ws_connection(
            app,
            context,
            options,
            upgrade_parts,
            server_closing,
            ws_stream,
            out_tx.clone(),
        )
        .await;
        if let Some((code, reason)) = close {
            let _ = out_tx.send(Outbound::Close(code, reason));
        }
        drop(out_tx);
        if let Ok(ws_sink) = writer.await
            && let Ok(ws) = ws_sink.reunite(ws_stream)
        {
            let mut io = ws.into_inner();
            let _ = tokio::io::AsyncWriteExt::shutdown(&mut io).await;
            let _ = tokio::time::timeout(std::time::Duration::from_secs(1), async {
                let mut discard = [0_u8; 4096];
                while matches!(
                    tokio::io::AsyncReadExt::read(&mut io, &mut discard).await,
                    Ok(n) if n > 0
                ) {}
            })
            .await;
        }
    }

    async fn run_ws_connection<C: Send + Sync + 'static>(
        app: Arc<Application<C>>,
        context: Contexts<C>,
        options: Arc<HttpOptions>,
        mut parts: http::request::Parts,
        server_closing: Option<CancellationToken>,
        mut ws_stream: futures::stream::SplitStream<
            WebSocketStream<TokioIo<hyper::upgrade::Upgraded>>,
        >,
        out_tx: mpsc::UnboundedSender<Outbound>,
    ) -> (
        Option<(u16, String)>,
        futures::stream::SplitStream<WebSocketStream<TokioIo<hyper::upgrade::Upgraded>>>,
    ) {
        let normal = || Some((close_codes::NORMAL, String::new()));
        if server_closing
            .as_ref()
            .is_some_and(CancellationToken::is_cancelled)
        {
            return (normal(), ws_stream);
        }

        let shutdown = wait_cancelled(server_closing.as_ref());
        tokio::pin!(shutdown);
        let init_deadline = wait_deadline(
            (!options.connection_init_timeout.is_zero())
                .then(|| Instant::now() + options.connection_init_timeout),
        );
        tokio::pin!(init_deadline);

        let init_headers = loop {
            tokio::select! {
                () = &mut shutdown => return (normal(), ws_stream),
                () = &mut init_deadline => {
                    return (
                        Some((close_codes::INIT_TIMEOUT, "Connection initialisation timeout.".into())),
                        ws_stream,
                    );
                }
                incoming = ws_stream.next() => match decode_incoming(incoming, options.maximum_bytes, &out_tx) {
                    Step::Continue => {}
                    Step::Stop(close) => return (close, ws_stream),
                    Step::Message(ClientMessage::ConnectionInit { headers }) => {
                        break headers.and_then(|v| v.as_object().cloned());
                    }
                    Step::Message(_) => {
                        return (Some((close_codes::UNAUTHORIZED, "Unauthorized.".into())), ws_stream);
                    }
                }
            }
        };

        let Ok(merged) = merge_init_headers(&parts.headers, init_headers.as_ref()) else {
            return (
                Some((close_codes::BAD_REQUEST, "Invalid headers.".into())),
                ws_stream,
            );
        };
        parts.headers = merged;

        let open_fut = context.open(&parts);
        tokio::pin!(open_fut);
        let ctx = loop {
            tokio::select! {
                () = &mut shutdown => return (normal(), ws_stream),
                opened = &mut open_fut => match opened {
                    Ok(ctx) => break ctx,
                    Err(refusal) => return (Some((REFUSAL_CODE_OFFSET + refusal.status, refusal.message)), ws_stream),
                },
                incoming = ws_stream.next() => match decode_incoming(incoming, options.maximum_bytes, &out_tx) {
                    Step::Continue => {}
                    Step::Stop(close) => return (close, ws_stream),
                    Step::Message(ClientMessage::ConnectionInit { .. }) => {
                        return (
                            Some((close_codes::TOO_MANY_INITS, "Too many initialisation requests.".into())),
                            ws_stream,
                        );
                    }
                    Step::Message(_) => {
                        return (Some((close_codes::UNAUTHORIZED, "Unauthorized.".into())), ws_stream);
                    }
                }
            }
        };

        let session = Session::with_buffer_limit(&app, &options.target, ctx, options.buffer_limit);
        if server_closing
            .as_ref()
            .is_some_and(CancellationToken::is_cancelled)
        {
            session.close();
            return (normal(), ws_stream);
        }
        let _ = out_tx.send(Outbound::Text(ACK.to_owned()));

        let active: Arc<Mutex<HashMap<String, (u64, CancellationToken)>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let sub_tasks = TaskTracker::new();
        let mut next_generation = 0_u64;

        let (graceful, close) = loop {
            tokio::select! {
                () = &mut shutdown => break (true, normal()),
                incoming = ws_stream.next() => match decode_incoming(incoming, options.maximum_bytes, &out_tx) {
                    Step::Continue => {}
                    Step::Stop(close) => break (false, close),
                    Step::Message(ClientMessage::ConnectionInit { .. }) => {
                        break (false, Some((close_codes::TOO_MANY_INITS, "Too many initialisation requests.".into())));
                    }
                    Step::Message(ClientMessage::Complete { id }) => {
                        if let Some((_, token)) = active.lock().unwrap().remove(&id) {
                            token.cancel();
                        }
                    }
                    Step::Message(ClientMessage::Subscribe(request)) => {
                        next_generation += 1;
                        let generation = next_generation;
                        let cancel = CancellationToken::new();
                        {
                            let mut map = active.lock().unwrap();
                            if map.contains_key(&request.id) {
                                break (
                                    false,
                                    Some((
                                        close_codes::SUBSCRIBER_ALREADY_EXISTS,
                                        format!("Subscriber for {} already exists.", request.id),
                                    )),
                                );
                            }
                            map.insert(request.id.clone(), (generation, cancel.clone()));
                        }
                        let handle = SubscriptionHandle {
                            id: request.id.clone(),
                            generation,
                            cancel,
                            active: active.clone(),
                            out_tx: out_tx.clone(),
                        };
                        let task_session = session.clone();
                        sub_tasks.spawn(async move { run_subscription(task_session, *request, handle).await });
                    }
                    Step::Message(ClientMessage::Ping | ClientMessage::Pong) => {}
                }
            }
        };

        sub_tasks.close();
        if !graceful {
            for (_, (_, token)) in active.lock().unwrap().drain() {
                token.cancel();
            }
        }
        session.close();
        sub_tasks.wait().await;
        (close, ws_stream)
    }

    struct SubscriptionHandle {
        id: String,
        generation: u64,
        cancel: CancellationToken,
        active: Arc<Mutex<HashMap<String, (u64, CancellationToken)>>>,
        out_tx: mpsc::UnboundedSender<Outbound>,
    }

    impl SubscriptionHandle {
        fn finish_with(&self, frame: Option<String>) {
            let mut map = self.active.lock().unwrap();
            if map
                .get(&self.id)
                .is_some_and(|(current, _)| *current == self.generation)
            {
                map.remove(&self.id);
                if let Some(frame) = frame {
                    let _ = self.out_tx.send(Outbound::Text(frame));
                }
            }
        }
    }

    impl Drop for SubscriptionHandle {
        fn drop(&mut self) {
            self.finish_with(None);
        }
    }

    async fn run_subscription<C: Send + Sync + 'static>(
        session: Session<C>,
        request: SubscribeRequest,
        handle: SubscriptionHandle,
    ) {
        let options = match request.subscribe_options(&session, handle.cancel.clone()) {
            Ok(options) => options,
            Err(failure) => {
                if !handle.cancel.is_cancelled() {
                    handle.finish_with(Some(error_frame(&request.id, &failure)));
                }
                return;
            }
        };
        let mut occurrences = match session
            .open_subscription(&request.event, request.input, options)
            .await
        {
            Ok(occurrences) => occurrences,
            Err(failure) => {
                if !handle.cancel.is_cancelled() {
                    handle.finish_with(Some(error_frame(&request.id, &failure)));
                }
                return;
            }
        };
        if handle.cancel.is_cancelled()
            || handle
                .out_tx
                .send(Outbound::Text(subscribed_frame(&request.id)))
                .is_err()
        {
            return;
        }
        loop {
            let next = tokio::select! {
                biased;
                () = handle.cancel.cancelled() => return,
                next = occurrences.next() => next,
            };
            match next {
                Some(Ok(occurrence)) => {
                    if handle
                        .out_tx
                        .send(Outbound::Text(next_frame(&request.id, &occurrence)))
                        .is_err()
                    {
                        return;
                    }
                }
                Some(Err(failure)) => {
                    handle.finish_with(Some(error_frame(&request.id, &failure)));
                    return;
                }
                None => {
                    handle.finish_with(Some(complete_frame(&request.id)));
                    return;
                }
            }
        }
    }
}

#[cfg(feature = "native")]
pub(crate) use server::handle_upgrade;
