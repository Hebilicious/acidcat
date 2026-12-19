use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

use bytes::Bytes;
use futures::future::BoxFuture;
use futures::stream::{BoxStream, StreamExt};
use futures::{FutureExt, SinkExt};
use http::{HeaderMap, HeaderName, HeaderValue, Method, Request, StatusCode, Uri, header};
use http_body::Frame;
use http_body_util::{BodyExt, Full, StreamBody};
use hyper::body::Incoming;
use serde_json::{Map, Value, json};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

use crate::attachments::{
    Attachment, AttachmentError, AttachmentMeta, AttachmentRegistry, AttachmentStore,
    AttachmentStream, SessionAttachments, StorePutInput, normalize_attachment_media_type,
    parse_content_disposition_filename, sanitize_attachment_name,
};
use crate::facts_generated::{
    ATTACHMENT_NAME_HEADER, ATTACHMENT_SHA256_HEADER, HTTP_CAPABILITIES_STREAM_PATH,
    HTTP_CAPABILITY_STATE_SUFFIX, HTTP_CAPABILITY_UPDATE_TYPES, HTTP_WS_SUBPROTOCOL,
    SSE_MEDIA_TYPE, http_ws_close_codes,
};
#[cfg(feature = "capnp")]
use crate::facts_generated::{HTTP_CAPNP_MEDIA_TYPE, HTTP_VERDICT_HEADER};
use crate::http_ws::{self, ServerMessage};
use crate::outcome::{Availability, CallFailure, Kind, Outcome};
use crate::provider::{CapabilityUpdate, CapabilityUpdateStream};
use crate::remote::OnDrop;
use crate::subscription::Occurrence;

const MAXIMUM_ANSWER: usize = 64 * 1024 * 1024;

/// How [`HttpClient::subscribe`] connects to events on the HTTP surface.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum EventTransport {
    /// Server-sent events (`POST {base}/events/{id}`).
    #[default]
    Sse,
    /// Multiplexed WebSocket (`GET {base}/events` with `Upgrade: websocket`).
    WebSocket,
}

type DynamicHeadersFn = Arc<dyn Fn() -> Vec<(String, String)> + Send + Sync>;
type UnauthorizedHook = Arc<dyn Fn(String) -> BoxFuture<'static, bool> + Send + Sync>;
type ClientResponseHook = Arc<dyn Fn(StatusCode, &HeaderMap) + Send + Sync>;

/// A client of an HTTP surface at a base URL, for example `http://pi.local:8080/api`. Clones share the settings and
/// any multiplexed WebSocket connection.
#[derive(Clone)]
pub struct HttpClient {
    base: String,
    headers: Vec<(HeaderName, HeaderValue)>,
    dynamic_headers: Option<DynamicHeadersFn>,
    on_response: Option<ClientResponseHook>,
    on_unauthorized: Option<UnauthorizedHook>,
    trusted_certificates: Vec<String>,
    tls: Arc<rustls::ClientConfig>,
    unix_socket: Option<std::path::PathBuf>,
    events: EventTransport,
    ws_pool: Arc<WsPool>,
    #[cfg(feature = "capnp")]
    capnp_bindings: Option<crate::capnp::Bindings>,
    #[cfg(feature = "capnp")]
    capnp_limits: crate::capnp::CapnpLimits,
}

impl std::fmt::Debug for HttpClient {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("HttpClient")
            .field("base", &self.base)
            .finish_non_exhaustive()
    }
}

fn reject_credentials(base: &str) -> Result<(), String> {
    let authority = base
        .split_once("://")
        .map_or(base, |(_, rest)| rest)
        .split('/')
        .next()
        .unwrap_or_default();
    if authority.contains('@') {
        return Err(
            "The URL has a user name or a password. Give a token in a header instead.".into(),
        );
    }
    Ok(())
}

impl HttpClient {
    /// A client of the HTTP surface at `base`, an `http` or `https` URL. The error tells what is wrong with the URL.
    pub fn new(base: &str) -> Result<Self, String> {
        let base = base.trim_end_matches('/').to_owned();
        reject_credentials(&base)?;
        if base.contains(['?', '#']) {
            return Err(format!("{base} has a query or a fragment."));
        }
        let uri: Uri = base.parse().map_err(|_| format!("{base} is not a URL."))?;
        if !matches!(uri.scheme_str(), Some("http" | "https"))
            || uri.host().is_none_or(str::is_empty)
        {
            return Err(format!("{base} is not an http or https URL."));
        }
        Ok(HttpClient {
            base,
            headers: Vec::new(),
            dynamic_headers: None,
            on_response: None,
            on_unauthorized: None,
            trusted_certificates: Vec::new(),
            tls: Arc::new(crate::client::tls_config(&[])),
            unix_socket: None,
            events: EventTransport::Sse,
            ws_pool: Arc::new(WsPool::default()),
            #[cfg(feature = "capnp")]
            capnp_bindings: None,
            #[cfg(feature = "capnp")]
            capnp_limits: crate::capnp::CapnpLimits::default(),
        })
    }

    /// Choose how `subscribe` connects to events: [`EventTransport::Sse`] (default) or
    /// [`EventTransport::WebSocket`] (multiplexed over one WebSocket connection).
    pub fn events(mut self, transport: EventTransport) -> Self {
        self.events = transport;
        self
    }

    /// Send a header with each request, for example `Authorization`. The error tells which part is not valid.
    pub fn header(mut self, name: &str, value: &str) -> Result<Self, String> {
        let name =
            HeaderName::try_from(name).map_err(|_| format!("{name} is not a header name."))?;
        let mut value = HeaderValue::try_from(value)
            .map_err(|_| format!("The value of the header {name} is not valid."))?;
        value.set_sensitive(true);
        self.headers.push((name, value));
        Ok(self)
    }

    /// Supply dynamic headers before each request and WebSocket connection, for example a rotating token or bookmark.
    pub fn dynamic_headers<F>(mut self, headers: F) -> Self
    where
        F: Fn() -> Vec<(String, String)> + Send + Sync + 'static,
    {
        self.dynamic_headers = Some(Arc::new(headers));
        self
    }

    pub fn on_unauthorized<F, Fut>(mut self, hook: F) -> Self
    where
        F: Fn(String) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = bool> + Send + 'static,
    {
        self.on_unauthorized = Some(Arc::new(move |id| hook(id).boxed()));
        self
    }

    /// Inspect each HTTP response status and headers before the call returns.
    pub fn on_response<F>(mut self, hook: F) -> Self
    where
        F: Fn(StatusCode, &HeaderMap) + Send + Sync + 'static,
    {
        self.on_response = Some(Arc::new(hook));
        self
    }

    /// Trust a certificate in PEM form, also a self-signed one, for an `https` URL.
    pub fn trust_certificate(mut self, pem: impl Into<String>) -> Self {
        self.trusted_certificates.push(pem.into());
        self.tls = Arc::new(crate::client::tls_config(&self.trusted_certificates));
        self
    }

    /// Connect to the server through the Unix socket at `path`, with plain HTTP/1.1, in place of the host and the port of
    /// the base URL. The base URL still gives the path and the `Host` header of each request, for example
    /// `http://localhost/cli`. On a system that is not Unix, each call gives the call failure `unavailable`.
    pub fn unix_socket(mut self, path: impl Into<std::path::PathBuf>) -> Self {
        self.unix_socket = Some(path.into());
        self
    }

    #[cfg(feature = "capnp")]
    pub fn capnp_bindings(mut self, bindings: crate::capnp::Bindings) -> Self {
        self.capnp_bindings = Some(bindings);
        self
    }

    #[cfg(feature = "capnp")]
    pub fn capnp_limits(mut self, limits: crate::capnp::CapnpLimits) -> Self {
        self.capnp_limits = limits;
        self
    }

    pub fn base(&self) -> &str {
        &self.base
    }

    pub fn attachment_store(&self) -> Arc<dyn AttachmentStore> {
        Arc::new(HttpClientAttachmentStore {
            client: self.clone(),
        })
    }

    pub fn attachments(&self) -> SessionAttachments {
        AttachmentRegistry::new(self.attachment_store(), "default".to_owned(), false).session_view()
    }

    /// The capabilities of the target of the server, with their availability: `GET {base}/capabilities`.
    pub async fn capabilities(&self) -> Result<Vec<(String, Availability)>, CallFailure> {
        let answer = self.send(Method::GET, "/capabilities", None, None).await?;
        let (status, retry_after, body) = read(answer).await?;
        if status != 200 {
            return Err(call_failure(&body, retry_after.as_deref()));
        }
        parse_capability_list(&body)
    }

    /// Read the current state of a capability in its JSON form: `GET {base}/capabilities/{id}/state`.
    pub async fn state(&self, id: &str) -> Result<Value, CallFailure> {
        let path = format!(
            "/capabilities/{}{HTTP_CAPABILITY_STATE_SUFFIX}",
            path_segment(id)
        );
        let answer = self.send(Method::GET, &path, None, None).await?;
        let (status, retry_after, body) = read(answer).await?;
        if status != 200 {
            return Err(call_failure(&body, retry_after.as_deref()));
        }
        Ok(body)
    }

    /// Follow live capability availability and state updates: `GET {base}/capabilities/stream`.
    pub async fn observe(&self) -> Result<CapabilityUpdateStream, CallFailure> {
        let body = self
            .open_sse(Method::GET, HTTP_CAPABILITIES_STREAM_PATH, None, None)
            .await?;
        Ok(sse_stream(body, parse_capability_update))
    }

    /// Call a capability: `POST {base}/capabilities/{id}`. Drop the future to cancel the call: the client closes the
    /// request, and the server cancels the call.
    pub async fn invoke(&self, id: &str, input: &Value) -> Outcome {
        let path = format!("/capabilities/{}", path_segment(id));
        #[cfg(feature = "capnp")]
        let use_capnp = self
            .capnp_bindings
            .as_ref()
            .is_some_and(|b| b.has_capability(id));
        #[cfg(not(feature = "capnp"))]
        let use_capnp = false;

        let (body, content_type, accept): (Bytes, &'static str, Option<String>) = if use_capnp {
            #[cfg(feature = "capnp")]
            {
                let accept = format!("{HTTP_CAPNP_MEDIA_TYPE}, application/json;q=0.5");
                match self
                    .capnp_bindings
                    .as_ref()
                    .and_then(|b| b.encode_http_input(id, input).ok())
                {
                    Some(encoded) => (Bytes::from(encoded), HTTP_CAPNP_MEDIA_TYPE, Some(accept)),
                    None => (
                        Bytes::from(input.to_string()),
                        "application/json",
                        Some(accept),
                    ),
                }
            }
            #[cfg(not(feature = "capnp"))]
            {
                (Bytes::from(input.to_string()), "application/json", None)
            }
        } else {
            (Bytes::from(input.to_string()), "application/json", None)
        };

        let attempt = || {
            self.send_with_media(
                Method::POST,
                &path,
                Some(body.clone()),
                content_type,
                accept.as_deref(),
                None,
            )
        };
        let mut answer = attempt().await;
        if let Ok(response) = &answer
            && response.status() == StatusCode::UNAUTHORIZED
            && let Some(refresh) = &self.on_unauthorized
            && refresh(id.to_owned()).await
        {
            drop(answer);
            answer = attempt().await;
        }
        let answer = match answer {
            Ok(answer) => answer,
            Err(failure) => return Outcome::CallFailure(failure),
        };
        #[cfg(feature = "capnp")]
        if use_capnp
            && let Some(bindings) = &self.capnp_bindings
            && crate::remote::parse_media_type(
                answer
                    .headers()
                    .get(header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok()),
            ) == HTTP_CAPNP_MEDIA_TYPE
        {
            let status = answer.status().as_u16();
            let retry_after = answer
                .headers()
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned);
            let negative = answer
                .headers()
                .get(HTTP_VERDICT_HEADER)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.trim().eq_ignore_ascii_case("negative"));
            let limit = MAXIMUM_ANSWER.min(self.capnp_limits.max_message_bytes);
            let raw = match read_bytes(answer.into_body(), limit).await {
                Ok(bytes) => bytes,
                Err(failure) => return Outcome::CallFailure(failure),
            };
            if status != 200 {
                let mut decoded =
                    match crate::capnp::Bindings::decode_http_call_failure(&raw, self.capnp_limits)
                    {
                        Ok(cf) => cf,
                        Err(_) => return Outcome::CallFailure(not_an_answer()),
                    };
                if decoded.retry_after_seconds.is_none()
                    && let Some(seconds) = parse_retry_after_header(retry_after.as_deref())
                {
                    decoded = decoded.with_retry_after_seconds(seconds);
                }
                return Outcome::CallFailure(decoded);
            }
            return bindings.decode_http_outcome(id, &raw, negative, self.capnp_limits);
        }
        let (status, retry_after, body) = match read(answer).await {
            Ok(read) => read,
            Err(failure) => return Outcome::CallFailure(failure),
        };
        if status != 200 {
            return Outcome::CallFailure(call_failure(&body, retry_after.as_deref()));
        }
        match (
            body.get("ok"),
            body.get("value"),
            body.get("error"),
            body.get("verdict"),
        ) {
            (Some(Value::Bool(true)), Some(value), _, None) => Outcome::Value(value.clone()),
            (Some(Value::Bool(true)), Some(value), _, Some(verdict)) if verdict == "negative" => {
                Outcome::Negative(value.clone())
            }
            (Some(Value::Bool(false)), _, Some(error), None) => Outcome::Failure(error.clone()),
            _ => Outcome::CallFailure(not_an_answer()),
        }
    }

    /// Subscribe to an event: `POST {base}/events/{id}` (SSE) or multiplexed over `GET {base}/events` (WebSocket).
    /// The result is the occurrences, then a call failure if the subscription ends with one, or the call failure before
    /// the first occurrence. Drop the stream to cancel the subscription.
    pub async fn subscribe(
        &self,
        id: &str,
        input: &Value,
        cursor: Option<&str>,
        max_age_ms: Option<u64>,
    ) -> Result<BoxStream<'static, Result<Occurrence, CallFailure>>, CallFailure> {
        if self.events == EventTransport::WebSocket {
            return self.subscribe_ws(id, input, cursor, max_age_ms).await;
        }
        let path = match max_age_ms {
            Some(age) => format!("/events/{}?maxAgeMs={age}", path_segment(id)),
            None => format!("/events/{}", path_segment(id)),
        };
        let body = self
            .open_sse(
                Method::POST,
                &path,
                Some(Bytes::from(input.to_string())),
                cursor,
            )
            .await?;
        Ok(server_sent_events(body))
    }

    async fn open_sse(
        &self,
        method: Method,
        path: &str,
        body: Option<Bytes>,
        last_event_id: Option<&str>,
    ) -> Result<Incoming, CallFailure> {
        let answer = self.send(method, path, body, last_event_id).await?;
        if answer.status() != 200 {
            let (_, retry_after, body) = read(answer).await?;
            return Err(call_failure(&body, retry_after.as_deref()));
        }
        let media_type = answer
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        if !media_type.starts_with(SSE_MEDIA_TYPE) {
            return Err(not_an_answer());
        }
        Ok(answer.into_body())
    }

    async fn connect_streaming<B>(
        &self,
        url: &Uri,
    ) -> Result<hyper::client::conn::http1::SendRequest<B>, &'static str>
    where
        B: http_body::Body + Send + 'static,
        B::Data: Send,
        B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
    {
        if let Some(path) = &self.unix_socket {
            return crate::client::connect_unix_with_body(path).await;
        }
        crate::client::connect_with_body(url, &self.tls, &|_| true).await
    }

    async fn connect(
        &self,
        url: &Uri,
    ) -> Result<hyper::client::conn::http1::SendRequest<Full<Bytes>>, &'static str> {
        if let Some(path) = &self.unix_socket {
            return crate::client::connect_unix(path).await;
        }
        crate::client::connect(url, &self.tls, &|_| true).await
    }

    fn resolved_headers(&self) -> Result<Vec<(HeaderName, HeaderValue)>, CallFailure> {
        let mut all = self.headers.clone();
        if let Some(dynamic) = &self.dynamic_headers {
            for (raw_name, raw_value) in dynamic() {
                let name = HeaderName::try_from(raw_name.as_str()).map_err(|_| {
                    CallFailure::new(Kind::InvalidInput, "The header name is not valid.")
                })?;
                let mut value = HeaderValue::try_from(raw_value.as_str()).map_err(|_| {
                    CallFailure::new(
                        Kind::InvalidInput,
                        format!("The value of the header {name} is not valid."),
                    )
                })?;
                value.set_sensitive(true);
                all.push((name, value));
            }
        }
        Ok(all)
    }

    async fn send_with_media(
        &self,
        method: Method,
        path: &str,
        body: Option<Bytes>,
        content_type: &str,
        accept: Option<&str>,
        last_event_id: Option<&str>,
    ) -> Result<http::Response<Incoming>, CallFailure> {
        let unreachable = || {
            CallFailure::new(
                Kind::Unavailable,
                format!("The server at {} does not answer.", self.base),
            )
        };
        let extra_headers = self.resolved_headers()?;
        if let Some(cursor) = last_event_id
            && !cursor
                .bytes()
                .all(|b| b == b'\t' || (0x20..=0x7e).contains(&b))
        {
            return Err(CallFailure::new(
                Kind::InvalidInput,
                "The cursor must contain only visible ASCII characters, spaces and tabs.",
            ));
        }
        let url: Uri = format!("{}{path}", self.base)
            .parse()
            .map_err(|_| CallFailure::new(Kind::InvalidInput, format!("{path} is not a path.")))?;
        let mut sender = self.connect(&url).await.map_err(|_| unreachable())?;
        let default_accept = format!("application/json, {SSE_MEDIA_TYPE}");
        let mut request = Request::builder()
            .method(method)
            .uri(url.path_and_query().map_or("/", |path| path.as_str()))
            .header(
                header::HOST,
                url.authority().map_or("", |authority| authority.as_str()),
            )
            .header(header::ACCEPT, accept.unwrap_or(&default_accept));
        if body.is_some() {
            request = request.header(header::CONTENT_TYPE, content_type);
        }
        if let Some(cursor) = last_event_id {
            request = request.header("Last-Event-ID", cursor);
        }
        for (name, value) in &extra_headers {
            request = request.header(name, value);
        }
        let request = request
            .body(Full::new(body.unwrap_or_default()))
            .map_err(|_| CallFailure::new(Kind::InvalidInput, "The request is not valid."))?;
        let answer = sender
            .send_request(request)
            .await
            .map_err(|_| unreachable())?;
        if let Some(hook) = &self.on_response {
            hook(answer.status(), answer.headers());
        }
        Ok(answer)
    }

    async fn send(
        &self,
        method: Method,
        path: &str,
        body: Option<Bytes>,
        last_event_id: Option<&str>,
    ) -> Result<http::Response<Incoming>, CallFailure> {
        self.send_with_media(method, path, body, "application/json", None, last_event_id)
            .await
    }

    async fn subscribe_ws(
        &self,
        event: &str,
        input: &Value,
        cursor: Option<&str>,
        max_age_ms: Option<u64>,
    ) -> Result<BoxStream<'static, Result<Occurrence, CallFailure>>, CallFailure> {
        let conn = self.acquire_ws().await?;
        let (sub_id, start_rx, items_rx) = {
            let mut state = conn.state.lock().unwrap();
            state.pending_opens = state.pending_opens.saturating_sub(1);
            if state.closed {
                return Err(broken());
            }
            state.next_id += 1;
            let sub_id = state.next_id.to_string();
            let (start_tx, start_rx) = oneshot::channel();
            let (items_tx, items_rx) = mpsc::unbounded_channel();
            state.subscribers.insert(
                sub_id.clone(),
                WsSubscriber {
                    start: Some(start_tx),
                    items: items_tx,
                },
            );
            (sub_id, start_rx, items_rx)
        };

        let mut map = Map::from_iter([
            ("type".into(), json!("subscribe")),
            ("id".into(), json!(sub_id)),
            ("event".into(), json!(event)),
            ("input".into(), input.clone()),
        ]);
        if let Some(cursor) = cursor {
            map.insert("cursor".into(), json!(cursor));
        }
        if let Some(max_age) = max_age_ms {
            map.insert("maxAgeMs".into(), json!(max_age));
        }

        let (cancel_pool, cancel_conn, cancel_id) =
            (self.ws_pool.clone(), conn.clone(), sub_id.clone());
        let guard = OnDrop(move || {
            if cancel_conn
                .state
                .lock()
                .unwrap()
                .subscribers
                .remove(&cancel_id)
                .is_some()
            {
                let _ = cancel_conn
                    .out_tx
                    .send(Message::Text(http_ws::complete_frame(&cancel_id).into()));
                cancel_pool.close_if_idle(&cancel_conn);
            }
        });

        conn.out_tx
            .send(Message::Text(Value::Object(map).to_string().into()))
            .map_err(|_| broken())?;
        start_rx.await.map_err(|_| broken())??;

        Ok(
            futures::stream::unfold((items_rx, guard), |(mut rx, guard)| async move {
                rx.recv().await.map(|item| (item, (rx, guard)))
            })
            .boxed(),
        )
    }

    async fn acquire_ws(&self) -> Result<Arc<WsConnection>, CallFailure> {
        let _connect_guard = self.ws_pool.connecting.lock().await;
        if let Some(existing) = self.ws_pool.current.lock().unwrap().as_ref() {
            let mut state = existing.state.lock().unwrap();
            if !state.closed {
                state.pending_opens += 1;
                return Ok(existing.clone());
            }
        }

        let unreachable = || {
            CallFailure::new(
                Kind::Unavailable,
                format!("The server at {} does not answer.", self.base),
            )
        };
        let ws_url = self
            .base
            .strip_prefix("https://")
            .map(|rest| format!("wss://{rest}/events"))
            .or_else(|| {
                self.base
                    .strip_prefix("http://")
                    .map(|rest| format!("ws://{rest}/events"))
            })
            .ok_or_else(unreachable)?;
        let uri: Uri = ws_url.parse().map_err(|_| unreachable())?;
        let stream = match &self.unix_socket {
            Some(path) => crate::client::connect_unix_stream(path).await,
            None => crate::client::connect_stream(&uri, &self.tls, &|_| true).await,
        }
        .map_err(|_| unreachable())?;

        let all_headers = self.resolved_headers()?;
        let mut request = ws_url
            .as_str()
            .into_client_request()
            .map_err(|_| unreachable())?;
        request.headers_mut().insert(
            "sec-websocket-protocol",
            HeaderValue::from_static(HTTP_WS_SUBPROTOCOL),
        );
        for (name, value) in &all_headers {
            request.headers_mut().insert(name, value.clone());
        }

        let (ws, _) = tokio_tungstenite::client_async(request, stream)
            .await
            .map_err(|_| unreachable())?;
        let (mut ws_sink, mut ws_stream) = ws.split();

        let init_headers: Map<String, Value> = all_headers
            .iter()
            .filter_map(|(k, v)| v.to_str().ok().map(|s| (k.as_str().to_owned(), json!(s))))
            .collect();
        let init_text = if init_headers.is_empty() {
            r#"{"type":"connection_init"}"#.to_owned()
        } else {
            json!({ "type": "connection_init", "headers": init_headers }).to_string()
        };
        ws_sink
            .send(Message::Text(init_text.into()))
            .await
            .map_err(|_| broken())?;

        loop {
            match ws_stream.next().await {
                Some(Ok(Message::Text(text))) => match http_ws::parse_server_message(&text) {
                    Some(ServerMessage::ConnectionAck) => break,
                    Some(ServerMessage::Ping) => {
                        ws_sink
                            .send(Message::Text(http_ws::PONG.into()))
                            .await
                            .map_err(|_| broken())?;
                    }
                    Some(ServerMessage::Pong) => {}
                    _ => return Err(not_an_answer()),
                },
                Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Frame(_))) => {}
                Some(Ok(Message::Close(frame))) => return Err(close_refusal(frame.as_ref())),
                Some(Ok(Message::Binary(_))) => return Err(not_an_answer()),
                Some(Err(_)) | None => return Err(broken()),
            }
        }

        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Message>();
        let conn = Arc::new(WsConnection {
            out_tx: out_tx.clone(),
            state: Arc::new(Mutex::new(WsConnectionState {
                pending_opens: 1,
                ..WsConnectionState::default()
            })),
        });
        *self.ws_pool.current.lock().unwrap() = Some(conn.clone());

        let writer = tokio::spawn(async move {
            while let Some(msg) = out_rx.recv().await {
                let closing = matches!(msg, Message::Close(_));
                if ws_sink.send(msg).await.is_err() || closing {
                    break;
                }
            }
            let _ = ws_sink.close().await;
        });

        let (reader_pool, reader_conn) = (self.ws_pool.clone(), conn.clone());
        tokio::spawn(async move {
            let mut fail_all = broken();
            while let Some(frame) = ws_stream.next().await {
                match frame {
                    Ok(Message::Text(text)) => {
                        let Some(message) = http_ws::parse_server_message(&text) else {
                            fail_all = not_an_answer();
                            break;
                        };
                        match message {
                            ServerMessage::Ping => {
                                let _ =
                                    reader_conn.out_tx.send(Message::Text(http_ws::PONG.into()));
                            }
                            ServerMessage::Pong | ServerMessage::ConnectionAck => {}
                            ServerMessage::Subscribed { id } => {
                                if let Some(sub) =
                                    reader_conn.state.lock().unwrap().subscribers.get_mut(&id)
                                {
                                    sub.mark_started();
                                }
                            }
                            ServerMessage::Next { id, payload } => {
                                if let Some(sub) =
                                    reader_conn.state.lock().unwrap().subscribers.get_mut(&id)
                                {
                                    sub.mark_started();
                                    let _ = sub.items.send(Ok(payload));
                                }
                            }
                            ServerMessage::Complete { id } => {
                                if let Some(mut sub) =
                                    reader_conn.state.lock().unwrap().subscribers.remove(&id)
                                {
                                    sub.mark_started();
                                }
                                if reader_pool.close_if_idle(&reader_conn) {
                                    break;
                                }
                            }
                            ServerMessage::Error { id, payload } => {
                                if let Some(sub) =
                                    reader_conn.state.lock().unwrap().subscribers.remove(&id)
                                {
                                    sub.fail(payload);
                                }
                                if reader_pool.close_if_idle(&reader_conn) {
                                    break;
                                }
                            }
                        }
                    }
                    Ok(Message::Ping(_) | Message::Pong(_) | Message::Frame(_)) => {}
                    Ok(Message::Binary(_)) => {
                        fail_all = not_an_answer();
                        break;
                    }
                    Ok(Message::Close(_)) | Err(_) => break,
                }
            }

            {
                let mut locked = reader_conn.state.lock().unwrap();
                locked.closed = true;
                for (_, sub) in locked.subscribers.drain() {
                    sub.fail(fail_all.clone());
                }
            }
            reader_pool.detach(&reader_conn);
            let _ = reader_conn.out_tx.send(normal_close());
            let _ = writer.await;
        });

        Ok(conn)
    }
}

struct HttpClientAttachmentStore {
    client: HttpClient,
}

impl HttpClientAttachmentStore {
    async fn send_empty(
        &self,
        method: Method,
        path: &str,
    ) -> Result<http::Response<Incoming>, AttachmentError> {
        let url: Uri = format!("{}{path}", self.client.base)
            .parse()
            .map_err(|_| AttachmentError::store_error(format!("{path} is not a path.")))?;
        let mut sender = self
            .client
            .connect(&url)
            .await
            .map_err(|_| AttachmentError::store_error("The server does not answer."))?;
        let mut request = Request::builder()
            .method(method)
            .uri(url.path_and_query().map_or("/", |path| path.as_str()))
            .header(
                header::HOST,
                url.authority().map_or("", |authority| authority.as_str()),
            );
        for (name, value) in &self.client.headers {
            request = request.header(name, value);
        }
        let request = request
            .body(Full::new(Bytes::new()))
            .map_err(|_| AttachmentError::store_error("The request is not valid."))?;
        sender
            .send_request(request)
            .await
            .map_err(|_| AttachmentError::store_error("The server does not answer."))
    }
}

impl AttachmentStore for HttpClientAttachmentStore {
    fn put<'a>(
        &'a self,
        input: StorePutInput,
    ) -> BoxFuture<'a, Result<AttachmentMeta, AttachmentError>> {
        async move {
            let url: Uri = format!("{}/attachments", self.client.base)
                .parse()
                .map_err(|_| AttachmentError::store_error("Invalid attachment URL."))?;
            let stream = input.body.map(|chunk| {
                chunk
                    .map(Frame::data)
                    .map_err(Into::<crate::remote::BoxError>::into)
            });
            let body = StreamBody::new(stream);
            let mut sender = self
                .client
                .connect_streaming(&url)
                .await
                .map_err(|_| AttachmentError::store_error("The server does not answer."))?;
            let mut request = Request::builder()
                .method(Method::POST)
                .uri(url.path_and_query().map_or("/", |path| path.as_str()))
                .header(
                    header::HOST,
                    url.authority().map_or("", |authority| authority.as_str()),
                )
                .header(header::CONTENT_TYPE, &input.media_type)
                .header(
                    ATTACHMENT_NAME_HEADER,
                    sanitize_attachment_name(Some(&input.name)),
                );
            if let Some(sha256) = &input.expected_sha256 {
                request = request.header(ATTACHMENT_SHA256_HEADER, sha256);
            }
            if let Some(size) = input.size {
                request = request.header(header::CONTENT_LENGTH, size.to_string());
            }
            for (name, value) in &self.client.headers {
                request = request.header(name, value);
            }
            let request = request
                .body(body)
                .map_err(|_| AttachmentError::store_error("The upload request is not valid."))?;
            let answer = sender
                .send_request(request)
                .await
                .map_err(|_| AttachmentError::store_error("The server does not answer."))?;
            let status = answer.status().as_u16();
            if status == 413 {
                return Err(AttachmentError::too_large(
                    "Attachment exceeds server size limit.",
                ));
            }
            if status == 400 {
                return Err(AttachmentError::sha256_mismatch(
                    "Attachment upload rejected by server.",
                ));
            }
            let (_, _, body) = read(answer)
                .await
                .map_err(|failure| AttachmentError::store_error(failure.message))?;
            if status != 201 {
                return Err(AttachmentError::store_error(format!(
                    "Attachment upload failed with status {status}."
                )));
            }
            serde_json::from_value::<AttachmentMeta>(body)
                .map_err(|_| AttachmentError::store_error("Invalid attachment upload response."))
        }
        .boxed()
    }

    fn get<'a>(
        &'a self,
        handle: &'a str,
        _owner: &'a str,
    ) -> BoxFuture<'a, Result<Option<Attachment>, AttachmentError>> {
        let path = format!("/attachments/{}", path_segment(handle));
        let handle = handle.to_owned();
        async move {
            let answer = self.send_empty(Method::GET, &path).await?;
            let status = answer.status().as_u16();
            if status == 404 {
                return Ok(None);
            }
            if status != 200 {
                return Err(AttachmentError::store_error(format!(
                    "Attachment download failed with status {status}."
                )));
            }
            let meta = meta_from_headers(&handle, answer.headers());
            let stream: AttachmentStream =
                futures::stream::unfold(answer.into_body(), |mut body| async move {
                    loop {
                        match body.frame().await {
                            None => return None,
                            Some(Ok(frame)) => {
                                if let Ok(data) = frame.into_data()
                                    && !data.is_empty()
                                {
                                    return Some((Ok(data), body));
                                }
                            }
                            Some(Err(error)) => {
                                return Some((
                                    Err(AttachmentError::store_error(error.to_string())),
                                    body,
                                ));
                            }
                        }
                    }
                })
                .boxed();
            Ok(Some(Attachment { meta, body: stream }))
        }
        .boxed()
    }

    fn head<'a>(
        &'a self,
        handle: &'a str,
        _owner: &'a str,
    ) -> BoxFuture<'a, Result<Option<AttachmentMeta>, AttachmentError>> {
        let path = format!("/attachments/{}", path_segment(handle));
        let handle = handle.to_owned();
        async move {
            let answer = self.send_empty(Method::HEAD, &path).await?;
            let status = answer.status().as_u16();
            if status == 404 {
                return Ok(None);
            }
            if status != 200 {
                return Err(AttachmentError::store_error(format!(
                    "Attachment head failed with status {status}."
                )));
            }
            Ok(Some(meta_from_headers(&handle, answer.headers())))
        }
        .boxed()
    }

    fn keep<'a>(
        &'a self,
        _handle: &'a str,
        _owner: &'a str,
    ) -> BoxFuture<'a, Result<bool, AttachmentError>> {
        async { Ok(false) }.boxed()
    }

    fn delete<'a>(
        &'a self,
        handle: &'a str,
        _owner: &'a str,
        _force: bool,
    ) -> BoxFuture<'a, Result<(), AttachmentError>> {
        let path = format!("/attachments/{}", path_segment(handle));
        async move {
            let _ = self.send_empty(Method::DELETE, &path).await?;
            Ok(())
        }
        .boxed()
    }
}

fn meta_from_headers(handle: &str, headers: &HeaderMap) -> AttachmentMeta {
    let header_str = |name: &str| headers.get(name).and_then(|value| value.to_str().ok());
    let name = sanitize_attachment_name(
        parse_content_disposition_filename(header_str(header::CONTENT_DISPOSITION.as_str()))
            .as_deref(),
    );
    let media_type = normalize_attachment_media_type(header_str(header::CONTENT_TYPE.as_str()));
    let size = header_str(header::CONTENT_LENGTH.as_str())
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or(0);
    let etag = header_str(header::ETAG.as_str()).map(str::to_owned);
    let sha256 = header_str(ATTACHMENT_SHA256_HEADER).map(str::to_owned);
    AttachmentMeta {
        handle: handle.to_owned(),
        name,
        media_type,
        size,
        etag,
        sha256,
    }
}

fn normal_close() -> Message {
    Message::Close(Some(CloseFrame {
        code: CloseCode::from(http_ws_close_codes::NORMAL),
        reason: "".into(),
    }))
}

fn close_refusal(frame: Option<&CloseFrame>) -> CallFailure {
    frame
        .filter(|f| (4400..=4599).contains(&u16::from(f.code)))
        .map(|f| {
            let reason = f.reason.as_str();
            CallFailure::new(
                Kind::Internal,
                if reason.is_empty() {
                    "The server refused the WebSocket connection."
                } else {
                    reason
                },
            )
        })
        .unwrap_or_else(broken)
}

#[derive(Default)]
struct WsPool {
    connecting: tokio::sync::Mutex<()>,
    current: Mutex<Option<Arc<WsConnection>>>,
}

impl WsPool {
    fn detach(&self, conn: &Arc<WsConnection>) {
        let mut current = self.current.lock().unwrap();
        if current
            .as_ref()
            .is_some_and(|active| Arc::ptr_eq(active, conn))
        {
            *current = None;
        }
    }

    fn close_if_idle(&self, conn: &Arc<WsConnection>) -> bool {
        let idle = {
            let mut locked = conn.state.lock().unwrap();
            if !locked.closed && locked.subscribers.is_empty() && locked.pending_opens == 0 {
                locked.closed = true;
                true
            } else {
                false
            }
        };
        if idle {
            self.detach(conn);
            let _ = conn.out_tx.send(normal_close());
        }
        idle
    }
}

struct WsSubscriber {
    start: Option<oneshot::Sender<Result<(), CallFailure>>>,
    items: mpsc::UnboundedSender<Result<Occurrence, CallFailure>>,
}

impl WsSubscriber {
    fn mark_started(&mut self) {
        if let Some(start) = self.start.take() {
            let _ = start.send(Ok(()));
        }
    }

    fn fail(mut self, failure: CallFailure) {
        match self.start.take() {
            Some(start) => {
                let _ = start.send(Err(failure));
            }
            None => {
                let _ = self.items.send(Err(failure));
            }
        }
    }
}

#[derive(Default)]
struct WsConnectionState {
    next_id: u64,
    pending_opens: usize,
    closed: bool,
    subscribers: HashMap<String, WsSubscriber>,
}

struct WsConnection {
    out_tx: mpsc::UnboundedSender<Message>,
    state: Arc<Mutex<WsConnectionState>>,
}

/// An id as one segment of a path: each byte that is not unreserved (RFC 3986) is percent-encoded.
fn path_segment(id: &str) -> String {
    id.bytes()
        .map(|byte| match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                (byte as char).to_string()
            }
            _ => format!("%{byte:02X}"),
        })
        .collect()
}

async fn read_bytes(mut body: Incoming, limit: usize) -> Result<Vec<u8>, CallFailure> {
    let mut bytes = Vec::new();
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|_| broken())?;
        if let Ok(data) = frame.into_data() {
            if bytes.len() + data.len() > limit {
                return Err(not_an_answer());
            }
            bytes.extend_from_slice(&data);
        }
    }
    Ok(bytes)
}

async fn read(
    answer: http::Response<Incoming>,
) -> Result<(u16, Option<String>, Value), CallFailure> {
    let status = answer.status().as_u16();
    let retry_after = answer
        .headers()
        .get(header::RETRY_AFTER)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let bytes = read_bytes(answer.into_body(), MAXIMUM_ANSWER).await?;
    let json = serde_json::from_slice(&bytes).map_err(|_| not_an_answer())?;
    Ok((status, retry_after, json))
}

fn parse_retry_after_header(value: Option<&str>) -> Option<u64> {
    let trimmed = value?.trim();
    if trimmed.is_empty() || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    trimmed.parse::<u64>().ok()
}

fn call_failure(body: &Value, retry_after_header: Option<&str>) -> CallFailure {
    let Ok(mut failure) = serde_json::from_value::<CallFailure>(body.clone()) else {
        return not_an_answer();
    };
    failure.retry_after_seconds = failure.effective_retry_after_seconds().or_else(|| {
        failure
            .kind
            .supports_retry_after()
            .then(|| parse_retry_after_header(retry_after_header))
            .flatten()
    });
    failure
}

fn not_an_answer() -> CallFailure {
    CallFailure::new(
        Kind::Internal,
        "The server gave an answer that the HTTP surface does not give.",
    )
}

fn broken() -> CallFailure {
    CallFailure::new(Kind::Internal, "The connection to the server broke.")
}

fn parse_capability_list(body: &Value) -> Result<Vec<(String, Availability)>, CallFailure> {
    let items = body.as_array().ok_or_else(not_an_answer)?;
    items
        .iter()
        .map(|item| {
            let id = item.get("id").and_then(Value::as_str);
            let available = item.get("available").and_then(Value::as_bool);
            let reason = item.get("reason").and_then(Value::as_str);
            match (id, available, reason) {
                (Some(id), Some(true), _) => Ok((id.to_owned(), Availability::Available)),
                (Some(id), Some(false), Some(reason)) => {
                    Ok((id.to_owned(), Availability::unavailable(reason)))
                }
                _ => Err(not_an_answer()),
            }
        })
        .collect()
}

fn parse_capability_update(data: &str) -> Result<CapabilityUpdate, CallFailure> {
    let body: Value = serde_json::from_str(data).map_err(|_| not_an_answer())?;
    let update_type = body.get("type").and_then(Value::as_str);
    if update_type == Some(HTTP_CAPABILITY_UPDATE_TYPES[0]) {
        let capabilities = body
            .get("capabilities")
            .ok_or_else(not_an_answer)
            .and_then(parse_capability_list)?;
        return Ok(CapabilityUpdate::Availability(capabilities));
    }
    if update_type == Some(HTTP_CAPABILITY_UPDATE_TYPES[1]) {
        let id = body
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(not_an_answer)?;
        let value = body.get("value").ok_or_else(not_an_answer)?.clone();
        return Ok(CapabilityUpdate::State {
            id: id.to_owned(),
            value,
        });
    }
    Err(not_an_answer())
}

struct Reader<T, F> {
    body: Incoming,
    buffer: Vec<u8>,
    ready: VecDeque<Result<T, CallFailure>>,
    event: String,
    data: Vec<String>,
    ended: bool,
    parse: F,
}

impl<T, F: Fn(&str) -> Result<T, CallFailure>> Reader<T, F> {
    fn lines(&mut self) {
        // A line ends with CR LF, LF or CR. A CR at the end of the buffer waits for the next bytes, which can be its LF.
        while let Some(end) = self
            .buffer
            .iter()
            .position(|byte| *byte == b'\n' || *byte == b'\r')
        {
            let terminator = if self.buffer[end] == b'\r' {
                match self.buffer.get(end + 1) {
                    None => return,
                    Some(b'\n') => 2,
                    Some(_) => 1,
                }
            } else {
                1
            };
            let line: Vec<u8> = self.buffer.drain(..end + terminator).collect();
            let line = String::from_utf8_lossy(&line);
            let line = line.trim_end_matches(['\n', '\r']);
            if line.is_empty() {
                self.dispatch();
            } else if line.starts_with(':') {
                // A comment line keeps the connection open.
            } else {
                let (field, value) = line.split_once(':').unwrap_or((line, ""));
                let value = value.strip_prefix(' ').unwrap_or(value);
                match field {
                    "event" => self.event = value.to_owned(),
                    "data" => self.data.push(value.to_owned()),
                    _ => {}
                }
            }
            if self.ended {
                return;
            }
        }
    }

    fn dispatch(&mut self) {
        let event = std::mem::take(&mut self.event);
        let data = std::mem::take(&mut self.data).join("\n");
        match event.as_str() {
            "next" => self.ready.push_back((self.parse)(&data)),
            "complete" => self.ended = true,
            "error" => {
                let failure = serde_json::from_str::<Value>(&data)
                    .map(|body| call_failure(&body, None))
                    .unwrap_or_else(|_| not_an_answer());
                self.ready.push_back(Err(failure));
                self.ended = true;
            }
            _ => {}
        }
    }
}

fn sse_stream<T: Send + 'static, F: Fn(&str) -> Result<T, CallFailure> + Send + 'static>(
    body: Incoming,
    parse: F,
) -> BoxStream<'static, Result<T, CallFailure>> {
    let reader = Reader {
        body,
        buffer: Vec::new(),
        ready: VecDeque::new(),
        event: String::new(),
        data: Vec::new(),
        ended: false,
        parse,
    };
    futures::stream::unfold(reader, |mut reader| async move {
        loop {
            if let Some(item) = reader.ready.pop_front() {
                return Some((item, reader));
            }
            if reader.ended {
                return None;
            }
            match reader.body.frame().await {
                Some(Ok(frame)) => {
                    if let Ok(data) = frame.into_data() {
                        reader.buffer.extend_from_slice(&data);
                        reader.lines();
                    }
                }
                // The body ended. A CR at its end ends a line.
                _ if reader.buffer.last() == Some(&b'\r') => {
                    reader.buffer.push(b'\n');
                    reader.lines();
                    if !reader.ended {
                        reader.ready.push_back(Err(broken()));
                        reader.ended = true;
                    }
                }
                _ => {
                    reader.ready.push_back(Err(broken()));
                    reader.ended = true;
                }
            }
        }
    })
    .boxed()
}

fn server_sent_events(body: Incoming) -> BoxStream<'static, Result<Occurrence, CallFailure>> {
    sse_stream(body, |data| {
        serde_json::from_str::<Occurrence>(data).map_err(|_| not_an_answer())
    })
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    use super::*;

    async fn server(answer: &'static str) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut request = [0; 4096];
                let _ = stream.read(&mut request).await;
                let _ = stream.write_all(answer.as_bytes()).await;
            }
        });
        format!("http://{address}/cli")
    }

    fn json_answer(body: &str) -> String {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    #[test]
    fn a_base_url_with_credentials_a_query_or_a_fragment_is_refused_without_its_credentials() {
        let error = HttpClient::new("http://user:secret-token@host/cli").unwrap_err();
        assert!(!error.contains("secret-token"), "{error}");
        assert!(HttpClient::new("http://host/cli?k=v").is_err());
        assert!(HttpClient::new("http://host/cli#top").is_err());
        assert!(HttpClient::new("ftp://host/cli").is_err());
        assert!(HttpClient::new("http://host/cli/").is_ok());
    }

    #[test]
    fn an_id_is_one_percent_encoded_segment_of_the_path() {
        assert_eq!(path_segment("aircon.power.set"), "aircon.power.set");
        assert_eq!(path_segment("a b?c/d"), "a%20b%3Fc%2Fd");
        assert_eq!(path_segment("é"), "%C3%A9");
    }

    #[tokio::test]
    async fn an_item_of_capabilities_that_the_surface_does_not_give_is_internal() {
        for body in [
            r#"[{"id":"a","available":"false"}]"#,
            r#"[{"id":"a","available":false}]"#,
            r#"[{"available":true}]"#,
        ] {
            let base = server(Box::leak(json_answer(body).into_boxed_str())).await;
            let failure = HttpClient::new(&base)
                .unwrap()
                .capabilities()
                .await
                .unwrap_err();
            assert_eq!(failure.kind, Kind::Internal, "{body}");
        }
        let base = server(Box::leak(
            json_answer(
                r#"[{"id":"a","available":true},{"id":"b","available":false,"reason":"off"}]"#,
            )
            .into_boxed_str(),
        ))
        .await;
        assert_eq!(
            HttpClient::new(&base)
                .unwrap()
                .capabilities()
                .await
                .unwrap(),
            [
                ("a".to_owned(), Availability::Available),
                ("b".to_owned(), Availability::unavailable("off"))
            ]
        );
    }

    #[tokio::test]
    async fn a_stream_that_is_not_text_event_stream_is_internal_at_once() {
        let base = server(Box::leak(json_answer("{}").into_boxed_str())).await;
        let Err(failure) = HttpClient::new(&base)
            .unwrap()
            .subscribe("e", &serde_json::json!({}), None, None)
            .await
        else {
            panic!("a stream that is not text/event-stream is not a subscription");
        };
        assert_eq!(failure.kind, Kind::Internal);
    }

    #[tokio::test]
    async fn the_reader_takes_lines_that_end_with_cr_lf_lf_or_cr() {
        for body in [
            "event: next\r\ndata: {\"eventId\":\"1\",\"name\":\"e\",\"timestamp\":\"t\",\"data\":{}}\r\n\r\nevent: complete\r\ndata:\r\n\r\n",
            "event: next\ndata: {\"eventId\":\"1\",\"name\":\"e\",\"timestamp\":\"t\",\"data\":{}}\n\nevent: complete\ndata:\n\n",
            "event: next\rdata: {\"eventId\":\"1\",\"name\":\"e\",\"timestamp\":\"t\",\"data\":{}}\r\revent: complete\rdata:\r\r",
        ] {
            let answer = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let base = server(Box::leak(answer.into_boxed_str())).await;
            let stream = HttpClient::new(&base)
                .unwrap()
                .subscribe("e", &serde_json::json!({}), None, None)
                .await
                .expect("the stream starts");
            let items: Vec<_> = stream.collect().await;
            assert_eq!(items.len(), 1, "{body:?}: {items:?}");
            assert_eq!(items[0].as_ref().unwrap().event_id, "1");
        }
    }

    #[tokio::test]
    async fn state_and_observe_parse_capability_state_and_stream_updates() {
        let state_base = server(Box::leak(json_answer(r#"{"on":true}"#).into_boxed_str())).await;
        assert_eq!(
            HttpClient::new(&state_base)
                .unwrap()
                .state("switch.set")
                .await
                .unwrap(),
            json!({ "on": true })
        );

        let stream_body = concat!(
            "event: next\ndata: {\"type\":\"availability\",\"capabilities\":[{\"id\":\"a\",\"available\":true},{\"id\":\"b\",\"available\":false,\"reason\":\"off\"}]}\n\n",
            ":\n\n",
            "event: next\ndata: {\"type\":\"state\",\"id\":\"a\",\"value\":{\"on\":true}}\n\n",
            "event: complete\ndata:\n\n"
        );
        let answer = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{stream_body}",
            stream_body.len()
        );
        let stream_base = server(Box::leak(answer.into_boxed_str())).await;
        let stream = HttpClient::new(&stream_base)
            .unwrap()
            .observe()
            .await
            .expect("observe starts");
        let updates: Vec<_> = stream.map(Result::unwrap).collect().await;
        assert_eq!(
            updates,
            vec![
                CapabilityUpdate::Availability(vec![
                    ("a".to_owned(), Availability::Available),
                    ("b".to_owned(), Availability::unavailable("off")),
                ]),
                CapabilityUpdate::State {
                    id: "a".to_owned(),
                    value: json!({ "on": true }),
                },
            ]
        );
    }

    #[tokio::test]
    async fn https_client_rejects_untrusted_and_invalid_pem_and_accepts_trusted_ca() {
        let (cert_pem, server_config) = crate::client::test_tls_identity();
        let acceptor = tokio_rustls::TlsAcceptor::from(server_config);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("TLS listener binds");
        let port = listener.local_addr().expect("listener address").port();
        let body = r#"{"ok":true,"value":{"pong":true}}"#;
        let server = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let acceptor = acceptor.clone();
                tokio::spawn(async move {
                    let Ok(tls_stream) = acceptor.accept(stream).await else {
                        return;
                    };
                    let service = hyper::service::service_fn(
                        move |_request: Request<hyper::body::Incoming>| async move {
                            Ok::<_, hyper::Error>(
                                http::Response::builder()
                                    .status(200)
                                    .header("Content-Type", "application/json")
                                    .body(Full::new(Bytes::from_static(body.as_bytes())))
                                    .expect("valid HTTP response"),
                            )
                        },
                    );
                    let _ = hyper::server::conn::http1::Builder::new()
                        .serve_connection(hyper_util::rt::TokioIo::new(tls_stream), service)
                        .await;
                });
            }
        });

        let base = format!("https://127.0.0.1:{port}/api");
        let untrusted = HttpClient::new(&base)
            .expect("valid HTTPS URL")
            .invoke("test.ping", &json!({}))
            .await;
        match untrusted {
            Outcome::CallFailure(failure) => assert_eq!(failure.kind, Kind::Unavailable),
            other => panic!("expected unavailable without trusted CA, got {other:?}"),
        }

        let invalid_pem = HttpClient::new(&base)
            .expect("valid HTTPS URL")
            .trust_certificate("not a valid pem")
            .invoke("test.ping", &json!({}))
            .await;
        match invalid_pem {
            Outcome::CallFailure(failure) => assert_eq!(failure.kind, Kind::Unavailable),
            other => panic!("expected unavailable with invalid PEM, got {other:?}"),
        }

        let trusted = HttpClient::new(&base)
            .expect("valid HTTPS URL")
            .trust_certificate(cert_pem)
            .invoke("test.ping", &json!({}))
            .await;
        assert_eq!(trusted, Outcome::Value(json!({ "pong": true })));

        server.abort();
    }
}
