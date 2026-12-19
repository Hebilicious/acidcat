//! The parts that the remote surfaces share (spec/surfaces/README.md#remote-surfaces): the body types, the screening
//! of a request, the bounded read of a body, and a server that serves handlers by path prefix.

use std::convert::Infallible;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::Bytes;
use futures::future::BoxFuture;
use futures::stream::{BoxStream, StreamExt};
pub use http::{HeaderMap, HeaderName, HeaderValue, StatusCode};
use http::{Method, Request, Response, header};
use http_body::Frame;
use http_body_util::combinators::UnsyncBoxBody;
use http_body_util::{BodyExt, Empty, Full, StreamBody};
use serde_json::Value;

pub type BoxError = Box<dyn std::error::Error + Send + Sync>;

pub type RequestBody = UnsyncBoxBody<Bytes, BoxError>;

pub type ResponseBody = UnsyncBoxBody<Bytes, Infallible>;

/// The time with nothing sent on a stream after which a surface sends a keepalive or a heartbeat.
pub const KEEPALIVE: Duration = Duration::from_millis(crate::facts_generated::KEEPALIVE_MS);

pub const DEFAULT_MAXIMUM_BYTES: usize = 1_048_576;

pub trait Handler: Send + Sync + 'static {
    fn handle(&self, request: Request<RequestBody>) -> BoxFuture<'static, Response<ResponseBody>>;
}

/// When a handler drops the body before its end, the rest of the body is read and discarded, so that the connection
/// ends only when the request is complete.
pub fn request_body<B>(request: Request<B>) -> Request<RequestBody>
where
    B: http_body::Body<Data = Bytes> + Send + 'static,
    B::Error: Into<BoxError>,
{
    request.map(|body| Discarded(Some(body.map_err(Into::into).boxed_unsync())).boxed_unsync())
}

struct Discarded(Option<RequestBody>);

impl http_body::Body for Discarded {
    type Data = Bytes;
    type Error = BoxError;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        context: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, BoxError>>> {
        match self.0.as_mut() {
            Some(body) => Pin::new(body).poll_frame(context),
            None => Poll::Ready(None),
        }
    }

    fn is_end_stream(&self) -> bool {
        self.0.as_ref().is_none_or(http_body::Body::is_end_stream)
    }
}

#[cfg(feature = "native")]
impl Drop for Discarded {
    fn drop(&mut self) {
        if let Some(mut body) = self
            .0
            .take()
            .filter(|body| !http_body::Body::is_end_stream(body))
            && let Ok(runtime) = tokio::runtime::Handle::try_current()
        {
            runtime.spawn(async move { while let Some(Ok(_)) = body.frame().await {} });
        }
    }
}

/// The first rule of a remote surface that a request breaks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Rejection {
    Method,
    Origin,
    MediaType,
    TooLarge,
    NotUtf8,
}

pub(crate) struct Rules<'a> {
    pub(crate) methods: &'a [Method],
    pub(crate) allowed_origins: &'a [String],
    pub(crate) maximum_bytes: usize,
}

pub(crate) enum RequestOrigin {
    Absent,
    Single(HeaderValue),
    Multiple,
}

pub(crate) fn request_origin(headers: &HeaderMap) -> RequestOrigin {
    let mut values = headers.get_all(header::ORIGIN).iter();
    let Some(first) = values.next() else {
        return RequestOrigin::Absent;
    };
    if values.next().is_some() {
        RequestOrigin::Multiple
    } else {
        RequestOrigin::Single(first.clone())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum HttpPayloadFormat {
    Json,
    Capnp,
}

pub(crate) fn parse_media_type(header_value: Option<&str>) -> String {
    header_value
        .unwrap_or_default()
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
}

fn parse_q_value(raw: &str) -> Option<f64> {
    let s = raw.trim();
    let bytes = s.as_bytes();
    if bytes.is_empty() || (bytes[0] != b'0' && bytes[0] != b'1') {
        return None;
    }
    if bytes.len() > 1 {
        if bytes[1] != b'.' || bytes.len() > 5 {
            return None;
        }
        for &b in &bytes[2..] {
            if !b.is_ascii_digit() {
                return None;
            }
            if bytes[0] == b'1' && b != b'0' {
                return None;
            }
        }
    }
    let q: f64 = s.parse().ok()?;
    (0.0..=1.0).contains(&q).then_some(q)
}

pub(crate) fn negotiate_http_capability_accept(
    accept: Option<&str>,
    allow_capnp: bool,
) -> Option<HttpPayloadFormat> {
    let Some(header_val) = accept.map(str::trim).filter(|s| !s.is_empty()) else {
        return Some(HttpPayloadFormat::Json);
    };
    let mut json_spec = 0u8;
    let mut json_q = -1.0f64;
    let mut capnp_spec = 0u8;
    let mut capnp_q = -1.0f64;

    let mut consider = |fmt: HttpPayloadFormat, spec: u8, q: f64| match fmt {
        HttpPayloadFormat::Json => {
            if spec > json_spec || (spec == json_spec && q > json_q) {
                json_spec = spec;
                json_q = q;
            }
        }
        HttpPayloadFormat::Capnp => {
            if spec > capnp_spec || (spec == capnp_spec && q > capnp_q) {
                capnp_spec = spec;
                capnp_q = q;
            }
        }
    };

    for part in header_val.split(',') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut segments = trimmed.split(';');
        let range = segments
            .next()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        let Some(slash) = range.find('/') else {
            continue;
        };
        if slash == 0 || slash == range.len() - 1 {
            continue;
        }
        let mut q = 1.0f64;
        let mut valid = true;
        for raw_param in segments {
            let param = raw_param.trim();
            if param.is_empty() {
                continue;
            }
            let Some((key, val)) = param.split_once('=') else {
                continue;
            };
            if key.trim().eq_ignore_ascii_case("q") {
                match parse_q_value(val) {
                    Some(parsed) => q = parsed,
                    None => {
                        valid = false;
                        break;
                    }
                }
            }
        }
        if !valid {
            continue;
        }
        if range == "application/json" {
            consider(HttpPayloadFormat::Json, 3, q);
        } else if range == crate::facts_generated::HTTP_CAPNP_MEDIA_TYPE {
            if allow_capnp {
                consider(HttpPayloadFormat::Capnp, 3, q);
            }
        } else if range == "application/*" {
            consider(HttpPayloadFormat::Json, 2, q);
            if allow_capnp {
                consider(HttpPayloadFormat::Capnp, 2, q);
            }
        } else if range == "*/*" {
            consider(HttpPayloadFormat::Json, 1, q);
            if allow_capnp {
                consider(HttpPayloadFormat::Capnp, 1, q);
            }
        }
    }

    let json_ok = json_q > 0.0;
    let capnp_ok = allow_capnp && capnp_q > 0.0;
    match (json_ok, capnp_ok) {
        (false, false) => None,
        (true, false) => Some(HttpPayloadFormat::Json),
        (false, true) => Some(HttpPayloadFormat::Capnp),
        (true, true) => {
            if capnp_q > json_q {
                Some(HttpPayloadFormat::Capnp)
            } else if json_q > capnp_q {
                Some(HttpPayloadFormat::Json)
            } else if capnp_spec > json_spec {
                Some(HttpPayloadFormat::Capnp)
            } else {
                Some(HttpPayloadFormat::Json)
            }
        }
    }
}

pub(crate) fn screen_media_types<B>(
    request: &Request<B>,
    rules: &Rules<'_>,
    allowed_media_types: &[&str],
    check_content_length: bool,
) -> Option<Rejection> {
    if !rules.methods.contains(request.method()) {
        return Some(Rejection::Method);
    }
    match request_origin(request.headers()) {
        RequestOrigin::Absent => {}
        RequestOrigin::Multiple => return Some(Rejection::Origin),
        RequestOrigin::Single(origin) => {
            if !rules
                .allowed_origins
                .iter()
                .any(|allowed| allowed.as_bytes() == origin.as_bytes())
            {
                return Some(Rejection::Origin);
            }
        }
    }
    if request.method() == Method::GET || request.method() == Method::HEAD {
        return None;
    }
    let media_type = parse_media_type(header_text(
        request.headers(),
        header::CONTENT_TYPE.as_str(),
    ));
    if !allowed_media_types.iter().any(|m| *m == media_type) {
        return Some(Rejection::MediaType);
    }
    if check_content_length {
        let declared = header_text(request.headers(), header::CONTENT_LENGTH.as_str())
            .and_then(|text| text.trim().parse::<u64>().ok());
        if declared.is_some_and(|length| length > rules.maximum_bytes as u64) {
            return Some(Rejection::TooLarge);
        }
    }
    None
}

pub(crate) fn screen<B>(request: &Request<B>, rules: &Rules<'_>) -> Option<Rejection> {
    screen_media_types(request, rules, &["application/json"], true)
}

#[cfg(feature = "native")]
pub(crate) async fn read_request(
    request: Request<RequestBody>,
    rules: &Rules<'_>,
) -> Result<(http::request::Parts, String), Rejection> {
    if let Some(rejection) = screen(&request, rules) {
        return Err(rejection);
    }
    let (parts, mut body) = request.into_parts();
    let bytes = read_bounded_bytes(&mut body, rules.maximum_bytes).await?;
    let text = String::from_utf8(bytes).map_err(|_| Rejection::NotUtf8)?;
    Ok((parts, text))
}

pub(crate) async fn read_bounded_bytes(
    body: &mut RequestBody,
    maximum_bytes: usize,
) -> Result<Vec<u8>, Rejection> {
    let mut bytes = Vec::new();
    while let Some(frame) = body.frame().await {
        let Ok(frame) = frame else {
            return Err(Rejection::NotUtf8);
        };
        if let Ok(data) = frame.into_data() {
            if bytes.len() + data.len() > maximum_bytes {
                return Err(Rejection::TooLarge);
            }
            bytes.extend_from_slice(&data);
        }
    }
    Ok(bytes)
}

pub(crate) fn header_text<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}

fn is_http_token(text: &str) -> bool {
    !text.is_empty()
        && text.bytes().all(|byte| {
            byte.is_ascii_alphanumeric()
                || matches!(
                    byte,
                    b'!' | b'#'
                        | b'$'
                        | b'%'
                        | b'&'
                        | b'\''
                        | b'*'
                        | b'+'
                        | b'-'
                        | b'.'
                        | b'^'
                        | b'_'
                        | b'`'
                        | b'|'
                        | b'~'
                )
        })
}

fn cors_allow_headers(headers: &HeaderMap, fallback: &'static str) -> String {
    let tokens: Vec<&str> = headers
        .get_all(header::ACCESS_CONTROL_REQUEST_HEADERS)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .filter(|token| is_http_token(token))
        .collect();
    if tokens.is_empty() {
        fallback.to_owned()
    } else {
        tokens.join(", ")
    }
}

fn merge_vary(headers: &mut HeaderMap, additions: &[&str]) {
    let mut values: Vec<String> = headers
        .get_all(header::VARY)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .map(str::to_owned)
        .collect();
    for addition in additions {
        if !values
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(addition))
        {
            values.push((*addition).to_owned());
        }
    }
    if let Ok(value) = HeaderValue::from_str(&values.join(", ")) {
        headers.insert(header::VARY, value);
    }
}

#[derive(Clone, Debug, Default)]
pub struct Cors {
    pub credentials: bool,
    pub expose_headers: Vec<String>,
}

impl Cors {
    fn apply(&self, headers: &mut HeaderMap) {
        let fallback = if self.credentials {
            headers.insert(
                header::ACCESS_CONTROL_ALLOW_CREDENTIALS,
                HeaderValue::from_static("true"),
            );
            crate::facts_generated::CORS_CREDENTIAL_HEADERS
        } else {
            crate::facts_generated::CORS_EXPOSE_HEADERS
        };
        let names = self
            .expose_headers
            .iter()
            .map(String::as_str)
            .filter(|name| *name != "*" && is_http_token(name))
            .collect::<Vec<_>>();
        let value = if names.is_empty() {
            HeaderValue::from_static(fallback)
        } else {
            HeaderValue::from_str(&names.join(", ")).expect("header name tokens")
        };
        headers.insert(header::ACCESS_CONTROL_EXPOSE_HEADERS, value);
    }
}

pub(crate) fn cors_preflight<B>(
    request: &Request<B>,
    allowed_origins: &[String],
    allow_methods: &'static str,
    default_allow_headers: &'static str,
    cors: &Cors,
) -> Option<Response<ResponseBody>> {
    if request.method() != Method::OPTIONS {
        return None;
    }
    let origin = match request_origin(request.headers()) {
        RequestOrigin::Absent => return None,
        RequestOrigin::Multiple => {
            let mut response = empty_response(403);
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            return Some(response);
        }
        RequestOrigin::Single(origin) => origin,
    };
    if !allowed_origins
        .iter()
        .any(|allowed| allowed.as_bytes() == origin.as_bytes())
    {
        let mut response = empty_response(403);
        response
            .headers_mut()
            .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        return Some(response);
    }
    let mut response = empty_response(204);
    let headers = response.headers_mut();
    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin);
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static(allow_methods),
    );
    let allow_headers = cors_allow_headers(request.headers(), default_allow_headers);
    if let Ok(value) = HeaderValue::from_str(&allow_headers) {
        headers.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, value);
    }
    cors.apply(headers);
    headers.insert(
        header::VARY,
        HeaderValue::from_static("Origin, Access-Control-Request-Headers"),
    );
    Some(response)
}

pub(crate) fn apply_cors_headers(
    response: &mut Response<ResponseBody>,
    origin: &RequestOrigin,
    allowed_origins: &[String],
    cors: &Cors,
) {
    if allowed_origins.is_empty() {
        return;
    }
    match origin {
        RequestOrigin::Absent => {}
        RequestOrigin::Multiple => return,
        RequestOrigin::Single(origin) => {
            if !allowed_origins
                .iter()
                .any(|allowed| allowed.as_bytes() == origin.as_bytes())
            {
                return;
            }
            let headers = response.headers_mut();
            headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone());
            cors.apply(headers);
        }
    }
    merge_vary(response.headers_mut(), &["Origin"]);
}

pub(crate) fn json_response(status: u16, body: &Value) -> Response<ResponseBody> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json")
        .body(
            Full::new(Bytes::from(body.to_string()))
                .map_err(|never| match never {})
                .boxed_unsync(),
        )
        .unwrap_or_else(|_| empty_response(500))
}

pub(crate) fn empty_response(status: u16) -> Response<ResponseBody> {
    let mut response = Response::new(Empty::new().map_err(|never| match never {}).boxed_unsync());
    *response.status_mut() =
        StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    response
}

pub(crate) fn sse_response(stream: BoxStream<'static, String>) -> Response<ResponseBody> {
    let body =
        StreamBody::new(stream.map(|text| Ok::<_, Infallible>(Frame::data(Bytes::from(text)))));
    let mut response = Response::new(BodyExt::boxed_unsync(body));
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(crate::facts_generated::SSE_MEDIA_TYPE),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

pub fn sse_message(event: Option<&str>, id: Option<&str>, data: &str) -> String {
    let mut lines = Vec::new();
    if let Some(event) = event {
        lines.push(format!("event: {event}"));
    }
    if let Some(id) = id {
        lines.push(format!("id: {id}"));
    }
    for line in data.split('\n') {
        lines.push(if line.is_empty() {
            "data:".to_owned()
        } else {
            format!("data: {line}")
        });
    }
    format!("{}\n\n", lines.join("\n"))
}

pub(crate) struct OnDrop<F: FnMut()>(pub(crate) F);

impl<F: FnMut()> Drop for OnDrop<F> {
    fn drop(&mut self) {
        (self.0)();
    }
}

/// The answer that refuses a request, for example `401` when the request has no valid token.
#[derive(Clone, Debug)]
pub struct Refusal {
    pub status: u16,
    /// The text of the answer, in its JSON body `{ "message" }`. Show no internal data.
    pub message: String,
    pub headers: Vec<(String, String)>,
}

impl Refusal {
    /// A refusal with a status from 400 to 599.
    ///
    /// # Panics
    ///
    /// When `status` is not from 400 to 599, as `refuse` of the TypeScript cores throws.
    pub fn new(status: u16, message: impl Into<String>) -> Self {
        assert!(
            (400..=599).contains(&status),
            "the status of a refusal is from 400 to 599, not {status}"
        );
        Refusal {
            status,
            message: message.into(),
            headers: Vec::new(),
        }
    }

    /// Add a header to the answer, for example `WWW-Authenticate`.
    pub fn header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.push((name.into(), value.into()));
        self
    }

    pub(crate) fn response(&self) -> Response<ResponseBody> {
        let mut response =
            json_response(self.status, &serde_json::json!({ "message": self.message }));
        for (name, value) in &self.headers {
            if let (Ok(name), Ok(value)) = (
                http::HeaderName::try_from(name.as_str()),
                http::HeaderValue::try_from(value.as_str()),
            ) {
                if name != header::CONTENT_TYPE {
                    response.headers_mut().append(name, value);
                }
            }
        }
        response
    }
}

pub(crate) type ContextIdentity<C> = Arc<dyn Fn(&C) -> Option<String> + Send + Sync>;

/// Decorates response headers after request execution and before the per-request context drops.
pub type ResponseHook<C> =
    Arc<dyn Fn(&http::request::Parts, StatusCode, &C, &mut HeaderMap) + Send + Sync>;

pub(crate) fn apply_response_hook<C>(
    hook: Option<&ResponseHook<C>>,
    parts: &http::request::Parts,
    context: &C,
    response: &mut Response<ResponseBody>,
) {
    let Some(hook) = hook else {
        return;
    };
    let content_type = response.headers().get(header::CONTENT_TYPE).cloned();
    let status = response.status();
    hook(parts, status, context, response.headers_mut());
    if let Some(content_type) = content_type {
        response
            .headers_mut()
            .insert(header::CONTENT_TYPE, content_type);
    }
}

/// Makes the context of one request from its head (the method, the URI and the headers), or refuses the request.
pub type RequestContext<C> =
    Arc<dyn Fn(&http::request::Parts) -> BoxFuture<'static, Result<Arc<C>, Refusal>> + Send + Sync>;

pub(crate) enum Contexts<C> {
    Shared(Arc<C>),
    PerRequest(RequestContext<C>),
}

impl<C> Clone for Contexts<C> {
    fn clone(&self) -> Self {
        match self {
            Contexts::Shared(context) => Contexts::Shared(context.clone()),
            Contexts::PerRequest(make) => Contexts::PerRequest(make.clone()),
        }
    }
}

impl<C: Send + Sync + 'static> Contexts<C> {
    pub(crate) fn per_request<Make, Made>(make: Make) -> Self
    where
        Make: Fn(&http::request::Parts) -> Made + Send + Sync + 'static,
        Made: std::future::Future<Output = Result<C, Refusal>> + Send + 'static,
    {
        Contexts::PerRequest(Arc::new(move |parts| {
            let made = make(parts);
            Box::pin(async move { made.await.map(Arc::new) })
        }))
    }

    pub(crate) async fn open(&self, parts: &http::request::Parts) -> Result<Arc<C>, Refusal> {
        match self {
            Contexts::Shared(context) => Ok(context.clone()),
            Contexts::PerRequest(make) => make(parts).await,
        }
    }
}

#[cfg(feature = "native")]
mod server {
    use std::convert::Infallible;
    use std::future::Future;
    use std::net::SocketAddr;
    use std::pin::Pin;
    use std::sync::Arc;

    use http::{Request, Response};
    use http_body_util::BodyExt;
    use tokio::net::TcpListener;
    use tokio::sync::watch;
    use tokio_util::sync::CancellationToken;
    use tokio_util::task::TaskTracker;

    use super::{Handler, OnDrop, RequestBody, ResponseBody, empty_response, request_body};
    use crate::outcome::{CallFailure, Kind, RunError, RunResult};

    #[derive(Clone)]
    struct ServerClosing(CancellationToken);

    #[derive(Clone)]
    struct ServerTasks(TaskTracker);

    #[derive(Clone, Copy)]
    struct ServerScheme(&'static str);

    pub(crate) fn server_closing(parts: &http::request::Parts) -> Option<CancellationToken> {
        parts
            .extensions
            .get::<ServerClosing>()
            .map(|closing| closing.0.clone())
    }

    pub(crate) fn server_tasks(parts: &http::request::Parts) -> Option<TaskTracker> {
        parts
            .extensions
            .get::<ServerTasks>()
            .map(|tasks| tasks.0.clone())
    }

    pub(crate) fn request_scheme<B>(request: &Request<B>) -> &'static str {
        request
            .extensions()
            .get::<ServerScheme>()
            .map_or("http", |scheme| scheme.0)
    }

    /// Close the session of a subscription request when its server starts to close, so that its subscriptions end as
    /// complete (spec/surfaces/README.md#remote-surfaces).
    pub(crate) fn close_with_server<C: Send + Sync + 'static>(
        parts: &http::request::Parts,
        session: &crate::Session<C>,
    ) {
        let Some(ServerClosing(server)) = parts.extensions.get::<ServerClosing>().cloned() else {
            return;
        };
        if server.is_cancelled() {
            session.close();
            return;
        }
        let session = session.clone();
        tokio::spawn(async move {
            tokio::select! {
                () = server.cancelled() => session.close(),
                () = session.closing().cancelled() => {}
            }
        });
    }

    /// TLS configuration for a native server ([`serve_tls`], [`serve_listener`], [`serve_tcp_listener`], or
    /// [`Listen::Tls`]). Supports TLS 1.3 and HTTP/2 (`h2`) alongside HTTP/1.1.
    #[derive(Clone)]
    pub struct TlsConfig {
        config: Arc<rustls::ServerConfig>,
    }

    impl TlsConfig {
        /// Build a TLS configuration from PEM-encoded certificate chain and private key bytes, accepting TLS 1.2 and
        /// TLS 1.3 with `h2` and `http/1.1` ALPN protocols.
        pub fn from_pem(
            cert_pem: impl AsRef<[u8]>,
            key_pem: impl AsRef<[u8]>,
        ) -> std::io::Result<Self> {
            build_tls_config(
                cert_pem.as_ref(),
                key_pem.as_ref(),
                &[&rustls::version::TLS13, &rustls::version::TLS12],
            )
        }

        /// Build a TLS 1.3-only configuration from PEM-encoded certificate chain and private key bytes, advertising
        /// `h2` and `http/1.1` ALPN protocols.
        pub fn from_pem_tls13(
            cert_pem: impl AsRef<[u8]>,
            key_pem: impl AsRef<[u8]>,
        ) -> std::io::Result<Self> {
            build_tls_config(
                cert_pem.as_ref(),
                key_pem.as_ref(),
                &[&rustls::version::TLS13],
            )
        }

        pub fn from_server_config(config: Arc<rustls::ServerConfig>) -> Self {
            TlsConfig { config }
        }
    }

    fn build_tls_config(
        cert_pem: &[u8],
        key_pem: &[u8],
        versions: &[&'static rustls::SupportedProtocolVersion],
    ) -> std::io::Result<TlsConfig> {
        let mut cert_reader = std::io::Cursor::new(cert_pem);
        let certs: Vec<_> = rustls_pemfile::certs(&mut cert_reader)
            .collect::<Result<_, _>>()
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidInput, error))?;
        if certs.is_empty() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "no PEM certificates found",
            ));
        }
        let mut key_reader = std::io::Cursor::new(key_pem);
        let key = rustls_pemfile::private_key(&mut key_reader)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidInput, error))?
            .ok_or_else(|| {
                std::io::Error::new(std::io::ErrorKind::InvalidInput, "no PEM private key found")
            })?;
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut config = rustls::ServerConfig::builder_with_provider(provider)
            .with_protocol_versions(versions)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidInput, error))?
            .with_no_client_auth()
            .with_single_cert(certs, key)
            .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidInput, error))?;
        config.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
        Ok(TlsConfig {
            config: Arc::new(config),
        })
    }

    /// A server that serves handlers. `close` stops it.
    pub struct Served {
        /// The address of the server, for example `127.0.0.1:40123`.
        pub address: SocketAddr,
        tls: bool,
        running: Running,
    }

    impl Served {
        /// The base URL of the server, for example `http://127.0.0.1:40123` or `https://127.0.0.1:40123`.
        pub fn url(&self) -> String {
            let scheme = if self.tls { "https" } else { "http" };
            format!("{scheme}://{}", self.address)
        }

        pub async fn close(self) {
            self.running.close().await;
        }
    }

    pub struct ListenerServed {
        url: String,
        running: Running,
    }

    impl ListenerServed {
        pub fn url(&self) -> &str {
            &self.url
        }

        pub async fn close(self) {
            self.running.close().await;
        }
    }

    /// A server that serves handlers on a Unix socket. `close` stops it and removes the socket file.
    pub struct UnixServed {
        pub path: std::path::PathBuf,
        running: Running,
    }

    impl UnixServed {
        /// The base URL to give with the path of the socket, `http://localhost`. Each request uses it for its path and its
        /// `Host` header.
        pub fn url(&self) -> String {
            "http://localhost".to_owned()
        }

        pub async fn close(self) {
            self.running.close().await;
            let _ = std::fs::remove_file(&self.path);
        }
    }

    struct Running {
        stop: CancellationToken,
        task: tokio::task::JoinHandle<()>,
    }

    impl Running {
        async fn close(self) {
            self.stop.cancel();
            let _ = self.task.await;
        }
    }

    /// Handlers by path prefix, for example `[("/mcp", mcp), ("/api", http)]`. The longest prefix that matches gets the
    /// request.
    pub type Routes = Vec<(String, Arc<dyn Handler>)>;

    /// Serve handlers by path prefix on an address, for example `127.0.0.1:0` for a free port.
    pub async fn serve(address: SocketAddr, routes: Routes) -> std::io::Result<Served> {
        let listener = TcpListener::bind(address).await?;
        serve_tcp_listener(listener, None, routes)
    }

    /// Serve handlers by path prefix over TLS (including TLS 1.3 and HTTP/2) on an address.
    pub async fn serve_tls(
        address: SocketAddr,
        tls: TlsConfig,
        routes: Routes,
    ) -> std::io::Result<Served> {
        let listener = TcpListener::bind(address).await?;
        serve_tcp_listener(listener, Some(tls), routes)
    }

    pub fn serve_tcp_listener(
        listener: TcpListener,
        tls: Option<TlsConfig>,
        routes: Routes,
    ) -> std::io::Result<Served> {
        let address = listener.local_addr()?;
        let is_tls = tls.is_some();
        Ok(Served {
            address,
            tls: is_tls,
            running: run(listener, tls, routes),
        })
    }

    pub fn serve_listener<L: Listener>(
        listener: L,
        url: impl Into<String>,
        tls: Option<TlsConfig>,
        routes: Routes,
    ) -> ListenerServed {
        ListenerServed {
            url: url.into(),
            running: run(listener, tls, routes),
        }
    }

    /// Serve handlers by path prefix on a new Unix socket at `path`. It fails when a file is at `path`. Give the client
    /// the path and the base URL `http://localhost`. On a system that is not Unix, it fails with an error of kind
    /// `Unsupported`.
    pub async fn serve_unix(
        path: impl Into<std::path::PathBuf>,
        routes: Routes,
    ) -> std::io::Result<UnixServed> {
        let path = path.into();
        let running = run_unix(&path, None, routes)?;
        Ok(UnixServed { path, running })
    }

    /// Where [`serve_until_cancelled`] listens: a plain TCP address, a TLS address, a new Unix socket, or a pre-bound
    /// [`TcpListener`] with optional [`TlsConfig`].
    pub enum Listen {
        Address(SocketAddr),
        Tls {
            address: SocketAddr,
            tls: TlsConfig,
        },
        UnixSocket(std::path::PathBuf),
        TcpListener {
            listener: TcpListener,
            tls: Option<TlsConfig>,
        },
    }

    impl From<SocketAddr> for Listen {
        fn from(address: SocketAddr) -> Self {
            Listen::Address(address)
        }
    }

    /// The work of a capability that serves handlers until its call is cancelled, for example `aircon serve`. It listens,
    /// gives the base URL to `listening`, waits for `cancel`, and closes the server. A port in use ends the call with the
    /// call failure `unavailable` and the message "The port <port> is in use.". Each other error of the listen is a defect.
    /// If `listening` panics, the server closes before the panic goes on. Give the capability
    /// [`crate::Capability::finish_after_cancel`], so that the call ends when the server is closed.
    pub async fn serve_until_cancelled<F>(
        listen: Listen,
        routes: Routes,
        cancel: &CancellationToken,
        listening: impl FnOnce(&str),
    ) -> RunResult<(), F> {
        let in_use = |error: std::io::Error, port: u16| -> RunError<F> {
            if error.kind() == std::io::ErrorKind::AddrInUse {
                RunError::CallFailure(CallFailure::new(
                    Kind::Unavailable,
                    format!("The port {port} is in use."),
                ))
            } else {
                error.into()
            }
        };
        match listen {
            Listen::Address(address) => {
                let served = serve(address, routes)
                    .await
                    .map_err(|error| in_use(error, address.port()))?;
                until_cancelled(served.url(), cancel, listening, served.close()).await;
            }
            Listen::Tls { address, tls } => {
                let served = serve_tls(address, tls, routes)
                    .await
                    .map_err(|error| in_use(error, address.port()))?;
                until_cancelled(served.url(), cancel, listening, served.close()).await;
            }
            Listen::UnixSocket(path) => {
                let served = serve_unix(path, routes).await?;
                until_cancelled(served.url(), cancel, listening, served.close()).await;
            }
            Listen::TcpListener { listener, tls } => {
                let served = serve_tcp_listener(listener, tls, routes)?;
                until_cancelled(served.url(), cancel, listening, served.close()).await;
            }
        }
        Ok(())
    }

    async fn until_cancelled(
        url: String,
        cancel: &CancellationToken,
        listening: impl FnOnce(&str),
        close: impl Future<Output = ()>,
    ) {
        let listened = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| listening(&url)));
        if listened.is_ok() {
            cancel.cancelled().await;
        }
        close.await;
        if let Err(panic) = listened {
            std::panic::resume_unwind(panic);
        }
    }

    #[cfg(unix)]
    fn run_unix(
        path: &std::path::Path,
        tls: Option<TlsConfig>,
        routes: Routes,
    ) -> std::io::Result<Running> {
        Ok(run(tokio::net::UnixListener::bind(path)?, tls, routes))
    }

    #[cfg(not(unix))]
    fn run_unix(
        _path: &std::path::Path,
        _tls: Option<TlsConfig>,
        _routes: Routes,
    ) -> std::io::Result<Running> {
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "Unix sockets are not available on this system.",
        ))
    }

    pub trait Listener: Send + 'static {
        type Stream: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin + 'static;

        fn accept(&self) -> impl Future<Output = std::io::Result<Self::Stream>> + Send;
    }

    impl Listener for TcpListener {
        type Stream = tokio::net::TcpStream;

        async fn accept(&self) -> std::io::Result<Self::Stream> {
            let (stream, _) = TcpListener::accept(self).await?;
            // With Nagle's algorithm, the kernel holds a small message of a stream, such as an MCP notification, until
            // the client acknowledges the last one, which can take 40 ms.
            let _ = stream.set_nodelay(true);
            Ok(stream)
        }
    }

    #[cfg(unix)]
    impl Listener for tokio::net::UnixListener {
        type Stream = tokio::net::UnixStream;

        async fn accept(&self) -> std::io::Result<Self::Stream> {
            tokio::net::UnixListener::accept(self)
                .await
                .map(|(stream, _)| stream)
        }
    }

    fn run(listener: impl Listener, tls: Option<TlsConfig>, routes: Routes) -> Running {
        let mut routes = routes;
        routes.sort_by_key(|(prefix, _)| std::cmp::Reverse(prefix.len()));
        let routes = Arc::new(routes);
        let acceptor = tls.map(|tls| tokio_rustls::TlsAcceptor::from(tls.config));
        let stop = CancellationToken::new();
        let stopped = stop.clone();
        let connections = TaskTracker::new();
        let task = tokio::spawn(async move {
            loop {
                let accepted = tokio::select! {
                    () = stopped.cancelled() => break,
                    accepted = listener.accept() => accepted,
                };
                let Ok(stream) = accepted else { continue };
                let routes = routes.clone();
                let stopped = stopped.clone();
                let tasks = connections.clone();
                let acceptor = acceptor.clone();
                connections.spawn(async move {
                    if let Some(acceptor) = acceptor {
                        let accepted = tokio::select! {
                            () = stopped.cancelled() => return,
                            accepted = acceptor.accept(stream) => accepted,
                        };
                        let Ok(tls_stream) = accepted else { return };
                        serve_connection(tls_stream, "https", routes, stopped, tasks).await;
                    } else {
                        serve_connection(stream, "http", routes, stopped, tasks).await;
                    }
                });
            }
            drop(listener);
            connections.close();
            connections.wait().await;
        });
        Running { stop, task }
    }

    pub(crate) async fn serve_connection(
        stream: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin + 'static,
        scheme: &'static str,
        routes: Arc<Routes>,
        stopped: CancellationToken,
        tasks: TaskTracker,
    ) {
        let (opened, mut open_responses) = watch::channel(0_usize);
        let closing = ServerClosing(stopped.clone());
        let server_tasks = ServerTasks(tasks);
        let server_scheme = ServerScheme(scheme);
        let service =
            hyper::service::service_fn(move |mut request: Request<hyper::body::Incoming>| {
                request.extensions_mut().insert(closing.clone());
                request.extensions_mut().insert(server_tasks.clone());
                request.extensions_mut().insert(server_scheme);
                let routes = routes.clone();
                opened.send_modify(|open| *open += 1);
                let opened = opened.clone();
                let complete = OnDrop(move || opened.send_modify(|open| *open -= 1));
                async move {
                    let response = route(&routes, request_body(request)).await;
                    Ok::<_, Infallible>(response.map(|body| until_dropped(body, complete)))
                }
            });
        let builder =
            hyper_util::server::conn::auto::Builder::new(hyper_util::rt::TokioExecutor::new());
        let connection =
            builder.serve_connection_with_upgrades(hyper_util::rt::TokioIo::new(stream), service);
        tokio::pin!(connection);
        let closed_with_no_open_response = async {
            stopped.cancelled().await;
            let _ = open_responses.wait_for(|open| *open == 0).await;
        };
        tokio::select! {
            _ = connection.as_mut() => return,
            () = closed_with_no_open_response => {}
        }
        connection.as_mut().graceful_shutdown();
        let _ = connection.await;
    }

    fn until_dropped(body: ResponseBody, guard: impl Send + 'static) -> ResponseBody {
        body.map_frame(move |frame| {
            let _ = &guard;
            frame
        })
        .boxed_unsync()
    }

    fn route(
        routes: &Routes,
        request: Request<RequestBody>,
    ) -> Pin<Box<dyn Future<Output = Response<ResponseBody>> + Send>> {
        let path = request.uri().path().to_owned();
        let found = routes.iter().find(|(prefix, _)| {
            prefix == "/" || path == *prefix || path.starts_with(&format!("{prefix}/"))
        });
        match found {
            Some((_, handler)) => handler.handle(request),
            None => Box::pin(async { empty_response(404) }),
        }
    }
}

#[cfg(feature = "native")]
pub use server::{
    Listen, Listener, ListenerServed, Routes, Served, TlsConfig, UnixServed, serve, serve_listener,
    serve_tcp_listener, serve_tls, serve_unix, serve_until_cancelled,
};
#[cfg(feature = "native")]
pub(crate) use server::{
    close_with_server, request_scheme, serve_connection, server_closing, server_tasks,
};

#[cfg(all(test, feature = "native"))]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use futures::future::BoxFuture;
    use http::{Request, Response};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;
    use tokio::sync::{mpsc, watch};

    use super::{Handler, RequestBody, ResponseBody, Served};

    async fn exchange(stream: &mut TcpStream) -> String {
        stream
            .write_all(b"GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
            .await
            .expect("the request is sent");
        let mut answer = Vec::new();
        while !answer.ends_with(b"\r\n\r\n") {
            let mut byte = [0];
            let read = stream.read(&mut byte).await.expect("the answer is read");
            assert_eq!(read, 1, "the server closed the connection: {answer:?}");
            answer.push(byte[0]);
        }
        String::from_utf8(answer).expect("the head of the answer is text")
    }

    #[tokio::test(start_paused = true)]
    async fn serve_closes_no_idle_connection_and_sends_no_keep_alive_header() {
        let served = super::serve(
            "127.0.0.1:0".parse().expect("the address parses"),
            Vec::new(),
        )
        .await
        .expect("the server listens");
        let mut stream = TcpStream::connect(served.address)
            .await
            .expect("the client connects");
        let first = exchange(&mut stream).await;
        tokio::time::advance(Duration::from_secs(24 * 60 * 60)).await;
        let second = exchange(&mut stream).await;
        for answer in [first, second] {
            assert!(answer.starts_with("HTTP/1.1 404"), "{answer}");
            assert!(
                !answer.to_ascii_lowercase().contains("keep-alive"),
                "{answer}"
            );
        }
        served.close().await;
    }

    struct Held {
        received: mpsc::UnboundedSender<()>,
        released: watch::Receiver<bool>,
    }

    impl Handler for Held {
        fn handle(
            &self,
            _request: Request<RequestBody>,
        ) -> BoxFuture<'static, Response<ResponseBody>> {
            let _ = self.received.send(());
            let mut released = self.released.clone();
            Box::pin(async move {
                let _ = released.wait_for(|released| *released).await;
                super::empty_response(204)
            })
        }
    }

    struct HeldServer {
        served: Served,
        received: mpsc::UnboundedReceiver<()>,
        release: watch::Sender<bool>,
    }

    async fn held_server() -> HeldServer {
        let (received, receiver) = mpsc::unbounded_channel();
        let (release, released) = watch::channel(false);
        let served = super::serve(
            "127.0.0.1:0".parse().expect("the address parses"),
            vec![("/".into(), Arc::new(Held { received, released }))],
        )
        .await
        .expect("the server listens");
        HeldServer {
            served,
            received: receiver,
            release,
        }
    }

    async fn start_close(served: Served) -> impl Future<Output = ()> {
        let mut closed = Box::pin(served.close());
        assert!(
            futures::poll!(&mut closed).is_pending(),
            "close waits for the connection"
        );
        // On a runtime of one thread, `yield_now` lets the tasks of the server act on the close first.
        tokio::task::yield_now().await;
        closed
    }

    struct Client {
        stream: TcpStream,
        text: String,
    }

    #[derive(Debug, PartialEq)]
    struct Closed {
        answers: usize,
        error: Option<String>,
    }

    impl Client {
        async fn connect(served: &Served) -> Self {
            let stream = TcpStream::connect(served.address)
                .await
                .expect("the client connects");
            Client {
                stream,
                text: String::new(),
            }
        }

        async fn write(&mut self, data: &str) {
            self.stream
                .write_all(data.as_bytes())
                .await
                .expect("the client writes");
        }

        fn answers(&self) -> usize {
            self.text.matches("HTTP/1.1 204").count()
        }

        async fn read(&mut self) -> std::io::Result<usize> {
            let mut buffer = [0; 1024];
            let read = self.stream.read(&mut buffer).await?;
            self.text
                .push_str(&String::from_utf8_lossy(&buffer[..read]));
            Ok(read)
        }

        async fn until(&mut self, part: &str) {
            while !self.text.contains(part) {
                let read = self.read().await.expect("the client reads");
                assert_ne!(
                    read, 0,
                    "the server ended the connection before {part}: {}",
                    self.text
                );
            }
        }

        async fn rest(mut self) -> String {
            while self
                .read()
                .await
                .expect("the server ends the connection with no error")
                != 0
            {}
            self.text
        }

        async fn until_answers(&mut self, count: usize) {
            while self.answers() < count {
                let read = self.read().await.expect("the client reads");
                assert_ne!(read, 0, "the server ended the connection: {}", self.text);
            }
        }

        fn ended(&self) -> bool {
            let mut buffer = [0; 1];
            !matches!(self.stream.try_read(&mut buffer), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
        }

        async fn closed(mut self) -> Closed {
            let error = loop {
                match self.read().await {
                    Ok(0) => break None,
                    Ok(_) => {}
                    Err(error) => break Some(error.to_string()),
                }
            };
            Closed {
                answers: self.answers(),
                error,
            }
        }
    }

    const GET: &str = "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";

    #[tokio::test]
    async fn close_ends_an_idle_connection() {
        let server = held_server().await;
        let _ = server.release.send(true);
        let mut client = Client::connect(&server.served).await;
        client.write(GET).await;
        client.until_answers(1).await;
        server.served.close().await;
        assert_eq!(
            client.closed().await,
            Closed {
                answers: 1,
                error: None
            }
        );
    }

    #[tokio::test]
    async fn close_ends_a_connection_after_the_response_that_runs_when_the_server_closes() {
        let mut server = held_server().await;
        let mut client = Client::connect(&server.served).await;
        client.write(GET).await;
        server.received.recv().await;
        let closed = start_close(server.served).await;
        let _ = server.release.send(true);
        closed.await;
        assert_eq!(
            client.closed().await,
            Closed {
                answers: 1,
                error: None
            }
        );
    }

    #[tokio::test]
    async fn close_ends_a_connection_after_the_end_of_a_request_body_that_still_arrives_when_the_response_is_complete()
     {
        let mut server = held_server().await;
        let mut client = Client::connect(&server.served).await;
        client
            .write("POST / HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 2\r\n\r\na")
            .await;
        server.received.recv().await;
        let closed = start_close(server.served).await;
        let _ = server.release.send(true);
        client.until_answers(1).await;
        assert!(
            !client.ended(),
            "the server waits for the rest of the request"
        );
        client.write("b").await;
        closed.await;
        assert_eq!(
            client.closed().await,
            Closed {
                answers: 1,
                error: None
            }
        );
    }

    #[tokio::test]
    async fn close_ends_a_connection_after_the_answer_to_a_second_request_that_the_client_sent_before_the_first_answer()
     {
        let mut server = held_server().await;
        let mut client = Client::connect(&server.served).await;
        client.write(&format!("{GET}{GET}")).await;
        server.received.recv().await;
        let closed = start_close(server.served).await;
        let _ = server.release.send(true);
        closed.await;
        assert_eq!(
            client.closed().await,
            Closed {
                answers: 2,
                error: None
            }
        );
    }

    struct Pending(mpsc::UnboundedSender<()>);

    impl crate::Provider for Pending {
        fn capabilities<'a>(
            &'a self,
            _cancel: &'a tokio_util::sync::CancellationToken,
        ) -> BoxFuture<'a, Result<Vec<(String, crate::Availability)>, crate::CallFailure>> {
            Box::pin(async { Ok(Vec::new()) })
        }

        fn invoke<'a>(
            &'a self,
            _id: &'a str,
            _input: serde_json::Value,
            _cancel: &'a tokio_util::sync::CancellationToken,
        ) -> BoxFuture<'a, crate::Outcome> {
            Box::pin(futures::future::pending())
        }

        fn subscribe<'a>(
            &'a self,
            _id: &'a str,
            _input: serde_json::Value,
            _options: crate::SubscribeOptions,
        ) -> BoxFuture<'a, Result<crate::OccurrenceStream, crate::CallFailure>> {
            let _ = self.0.send(());
            Box::pin(futures::future::pending())
        }
    }

    const EXPECT: &str = "Expect: 100-continue\r\n";

    fn head(path: &str, headers: &str, body: &str) -> String {
        format!(
            "POST {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n{headers}Content-Length: {}\r\n\r\n",
            body.len()
        )
    }

    fn post(path: &str, headers: &str, body: &str) -> String {
        format!("{}{body}", head(path, headers, body))
    }

    fn mcp_headers(event: &str) -> String {
        format!(
            "Accept: application/json, text/event-stream\r\nMCP-Protocol-Version: {}\r\nMcp-Method: events/stream\r\nMcp-Name: {event}\r\n",
            crate::mcp::PROTOCOL_VERSION
        )
    }

    fn events_stream(id: u32, event: &str) -> String {
        serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "events/stream",
            "params": {
                "name": event,
                "arguments": {},
                "_meta": { "io.modelcontextprotocol/protocolVersion": crate::mcp::PROTOCOL_VERSION },
            },
        })
        .to_string()
    }

    #[tokio::test]
    async fn close_ends_the_subscriptions_that_started_as_complete_and_the_ones_that_did_not_start_as_cancelled()
     {
        use crate::http::{HttpOptions, HttpSurface};
        use crate::mcp::{McpOptions, McpSurface};
        use crate::{App, Event};

        struct Services(Arc<dyn crate::Provider>);

        let (reached, mut openers) = mpsc::unbounded_channel();
        let app = App::new()
            .target("api", ["http"])
            .target("mcp", ["mcp"])
            .event(
                Event::new("test.quiet", "Never give an occurrence.")
                    .audience(["api", "mcp"])
                    .subscribe(|(), _| futures::stream::pending()),
            )
            .event(
                Event::new(
                    "test.opening",
                    "Wait until the subscription is cancelled, and never start.",
                )
                .audience(["api", "mcp"])
                .forward(|services: &Services| services.0.clone()),
            )
            .build()
            .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"));
        let services = Arc::new(Services(Arc::new(Pending(reached))));
        let http = HttpSurface::new(
            app.clone(),
            services.clone(),
            HttpOptions {
                base: "/api".into(),
                ..HttpOptions::default()
            },
        );
        let mcp = McpSurface::new(app, services, McpOptions::new("closing", "0.0.0"));
        let served = super::serve(
            "127.0.0.1:0".parse().expect("the address parses"),
            vec![
                ("/api".into(), Arc::new(http)),
                ("/mcp".into(), Arc::new(mcp)),
            ],
        )
        .await
        .expect("the server listens");

        let quiet_mcp = events_stream(7, "test.quiet");
        let opening_mcp = events_stream(8, "test.opening");
        let quiet_mcp_headers = mcp_headers("test.quiet");
        let opening_mcp_headers = mcp_headers("test.opening");

        let mut late_http = Client::connect(&served).await;
        late_http
            .write(&head("/api/events/test.opening", EXPECT, "{}"))
            .await;
        late_http.until("100 Continue").await;
        let mut late_mcp = Client::connect(&served).await;
        late_mcp
            .write(&head(
                "/mcp",
                &format!("{opening_mcp_headers}{EXPECT}"),
                &opening_mcp,
            ))
            .await;
        late_mcp.until("100 Continue").await;

        let mut quiet_http = Client::connect(&served).await;
        quiet_http
            .write(&post("/api/events/test.quiet", "", "{}"))
            .await;
        quiet_http.until("HTTP/1.1 200").await;
        let mut quiet_mcp_client = Client::connect(&served).await;
        quiet_mcp_client
            .write(&post("/mcp", &quiet_mcp_headers, &quiet_mcp))
            .await;
        quiet_mcp_client.until("notifications/events/active").await;

        let mut opening_http = Client::connect(&served).await;
        opening_http
            .write(&post("/api/events/test.opening", "", "{}"))
            .await;
        let mut opening_mcp_client = Client::connect(&served).await;
        opening_mcp_client
            .write(&post("/mcp", &opening_mcp_headers, &opening_mcp))
            .await;
        openers.recv().await;
        openers.recv().await;

        let closed = start_close(served).await;
        late_http.write("{}").await;
        late_mcp.write(&opening_mcp).await;

        let quiet_http = quiet_http.rest().await;
        assert!(
            quiet_http.contains("event: complete\ndata:\n\n"),
            "{quiet_http}"
        );
        let quiet_mcp = quiet_mcp_client.rest().await;
        assert!(
            quiet_mcp.contains(r#""id":7"#) && quiet_mcp.contains(r#""resultType":"complete""#),
            "{quiet_mcp}"
        );
        for (http, mcp) in [(opening_http, opening_mcp_client), (late_http, late_mcp)] {
            let http = http.rest().await;
            assert!(
                http.contains("HTTP/1.1 409") && http.contains(r#""kind":"cancelled""#),
                "{http}"
            );
            let mcp = mcp.rest().await;
            assert!(
                mcp.contains("HTTP/1.1 200")
                    && mcp.contains(r#""id":8"#)
                    && mcp.contains(r#""code":-32603"#),
                "{mcp}"
            );
        }
        assert!(
            openers.try_recv().is_err(),
            "no provider is reached after the server starts to close"
        );
        closed.await;
    }

    fn self_signed_pem() -> (String, String) {
        let dir = std::env::temp_dir().join(format!("acid-cat-tls-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        let key_path = dir.join("key.pem");
        let cert_path = dir.join("cert.pem");
        let status = std::process::Command::new("openssl")
            .args([
                "req",
                "-x509",
                "-newkey",
                "ec",
                "-pkeyopt",
                "ec_paramgen_curve:prime256v1",
                "-nodes",
                "-days",
                "1",
                "-subj",
                "/CN=localhost",
                "-addext",
                "subjectAltName=DNS:localhost,IP:127.0.0.1",
                "-keyout",
            ])
            .arg(&key_path)
            .arg("-out")
            .arg(&cert_path)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .expect("openssl runs");
        assert!(status.success(), "openssl generates certificate");
        let cert = std::fs::read_to_string(&cert_path).expect("cert PEM");
        let key = std::fs::read_to_string(&key_path).expect("key PEM");
        let _ = std::fs::remove_dir_all(&dir);
        (cert, key)
    }

    #[tokio::test]
    async fn serve_tls_supports_tls13_alpn_and_custom_listener() {
        use crate::http::{HttpClient, HttpOptions, HttpSurface};
        use crate::{App, Capability, Outcome};
        use tokio::net::TcpListener;
        use tokio_util::sync::CancellationToken;

        let (cert_pem, key_pem) = self_signed_pem();
        let tls = super::TlsConfig::from_pem_tls13(&cert_pem, &key_pem).expect("TLS 1.3 config");
        let app = App::new()
            .target("api", ["http"])
            .capability(
                Capability::new("test.ping", "Ping.")
                    .audience(["api"])
                    .run(|(): (), _| async move { Ok(()) }),
            )
            .build()
            .expect("app builds");
        let surface = Arc::new(HttpSurface::new(
            app,
            Arc::new(()),
            HttpOptions {
                target: "api".into(),
                base: "/api".into(),
                ..HttpOptions::default()
            },
        ));

        let served = super::serve_tls(
            "127.0.0.1:0".parse().expect("addr"),
            tls.clone(),
            vec![("/api".into(), surface.clone())],
        )
        .await
        .expect("serve_tls starts");
        assert!(served.url().starts_with("https://"), "{}", served.url());

        let client = HttpClient::new(&format!("{}/api", served.url()))
            .expect("client")
            .trust_certificate(&cert_pem);
        let outcome = client.invoke("test.ping", &serde_json::json!({})).await;
        assert!(matches!(outcome, Outcome::Value(_)), "{outcome:?}");

        let mut h2_client_cfg = crate::client::tls_config(&[cert_pem.clone()]);
        h2_client_cfg.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
        let connector = tokio_rustls::TlsConnector::from(Arc::new(h2_client_cfg));
        let tcp = TcpStream::connect(served.address)
            .await
            .expect("tcp connect");
        let server_name = rustls::pki_types::ServerName::try_from("localhost").expect("sni");
        let tls_stream = connector
            .connect(server_name.clone(), tcp)
            .await
            .expect("TLS 1.3 handshake");
        let (_, conn) = tls_stream.get_ref();
        assert_eq!(
            conn.protocol_version(),
            Some(rustls::ProtocolVersion::TLSv1_3)
        );
        assert_eq!(conn.alpn_protocol(), Some(b"h2".as_slice()));

        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut roots = rustls::RootCertStore::empty();
        for cert in rustls_pemfile::certs(&mut cert_pem.as_bytes()).flatten() {
            let _ = roots.add(cert);
        }
        let tls12_cfg = rustls::ClientConfig::builder_with_provider(provider)
            .with_protocol_versions(&[&rustls::version::TLS12])
            .expect("tls12")
            .with_root_certificates(roots)
            .with_no_client_auth();
        let tls12_connector = tokio_rustls::TlsConnector::from(Arc::new(tls12_cfg));
        let tcp = TcpStream::connect(served.address)
            .await
            .expect("tcp connect");
        assert!(
            tls12_connector.connect(server_name, tcp).await.is_err(),
            "TLS 1.2 client must be rejected by TLS 1.3 server"
        );
        let _stalled_handshake = TcpStream::connect(served.address)
            .await
            .expect("stalled tcp connect");
        served.close().await;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let cancel = CancellationToken::new();
        let (url_tx, url_rx) = tokio::sync::oneshot::channel();
        let stop = cancel.clone();
        let task = tokio::spawn(async move {
            super::serve_until_cancelled::<()>(
                super::Listen::TcpListener {
                    listener,
                    tls: Some(tls),
                },
                vec![("/api".into(), surface)],
                &stop,
                move |url| {
                    let _ = url_tx.send(url.to_owned());
                },
            )
            .await
        });
        let custom_url = url_rx.await.expect("listening url");
        assert!(custom_url.starts_with("https://"), "{custom_url}");
        let custom_client = HttpClient::new(&format!("{custom_url}/api"))
            .expect("client")
            .trust_certificate(&cert_pem);
        let custom_outcome = custom_client
            .invoke("test.ping", &serde_json::json!({}))
            .await;
        assert!(
            matches!(custom_outcome, Outcome::Value(_)),
            "{custom_outcome:?}"
        );
        cancel.cancel();
        task.await.expect("join").expect("serve_until_cancelled ok");
    }
}
