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
use http::{HeaderMap, HeaderValue, Method, Request, Response, StatusCode, header};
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

pub(crate) fn screen<B>(request: &Request<B>, rules: &Rules<'_>) -> Option<Rejection> {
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
    let media_type = header_text(request.headers(), header::CONTENT_TYPE.as_str())
        .unwrap_or_default()
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if media_type != "application/json" {
        return Some(Rejection::MediaType);
    }
    let declared = header_text(request.headers(), header::CONTENT_LENGTH.as_str())
        .and_then(|text| text.parse::<u64>().ok());
    if declared.is_some_and(|length| length > rules.maximum_bytes as u64) {
        return Some(Rejection::TooLarge);
    }
    None
}

pub(crate) async fn read_request(
    request: Request<RequestBody>,
    rules: &Rules<'_>,
) -> Result<(http::request::Parts, String), Rejection> {
    if let Some(rejection) = screen(&request, rules) {
        return Err(rejection);
    }
    let (parts, mut body) = request.into_parts();
    let text = read_bounded(&mut body, rules.maximum_bytes).await?;
    Ok((parts, text))
}

async fn read_bounded(body: &mut RequestBody, maximum_bytes: usize) -> Result<String, Rejection> {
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
    String::from_utf8(bytes).map_err(|_| Rejection::NotUtf8)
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

pub(crate) fn cors_preflight<B>(
    request: &Request<B>,
    allowed_origins: &[String],
    allow_methods: &'static str,
    default_allow_headers: &'static str,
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
    headers.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static(crate::facts_generated::CORS_EXPOSE_HEADERS),
    );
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
            headers.insert(
                header::ACCESS_CONTROL_EXPOSE_HEADERS,
                HeaderValue::from_static(crate::facts_generated::CORS_EXPOSE_HEADERS),
            );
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

    /// A server that serves handlers. `close` stops it.
    pub struct Served {
        /// The address of the server, for example `127.0.0.1:40123`.
        pub address: SocketAddr,
        running: Running,
    }

    impl Served {
        /// The base URL of the server, for example `http://127.0.0.1:40123`.
        pub fn url(&self) -> String {
            format!("http://{}", self.address)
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
        let address = listener.local_addr()?;
        Ok(Served {
            address,
            running: run(listener, routes),
        })
    }

    /// Serve handlers by path prefix on a new Unix socket at `path`. It fails when a file is at `path`. Give the client
    /// the path and the base URL `http://localhost`. On a system that is not Unix, it fails with an error of kind
    /// `Unsupported`.
    pub async fn serve_unix(
        path: impl Into<std::path::PathBuf>,
        routes: Routes,
    ) -> std::io::Result<UnixServed> {
        let path = path.into();
        let running = run_unix(&path, routes)?;
        Ok(UnixServed { path, running })
    }

    /// Where [`serve_until_cancelled`] listens: an address, or a new Unix socket at a path.
    pub enum Listen {
        Address(SocketAddr),
        UnixSocket(std::path::PathBuf),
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
            Listen::UnixSocket(path) => {
                let served = serve_unix(path, routes).await?;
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
    fn run_unix(path: &std::path::Path, routes: Routes) -> std::io::Result<Running> {
        Ok(run(tokio::net::UnixListener::bind(path)?, routes))
    }

    #[cfg(not(unix))]
    fn run_unix(_path: &std::path::Path, _routes: Routes) -> std::io::Result<Running> {
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "Unix sockets are not available on this system.",
        ))
    }

    trait Listener: Send + 'static {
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

    fn run(listener: impl Listener, routes: Routes) -> Running {
        let mut routes = routes;
        routes.sort_by_key(|(prefix, _)| std::cmp::Reverse(prefix.len()));
        let routes = Arc::new(routes);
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
                connections.spawn(serve_connection(
                    stream,
                    routes.clone(),
                    stopped.clone(),
                    connections.clone(),
                ));
            }
            drop(listener);
            connections.close();
            connections.wait().await;
        });
        Running { stop, task }
    }

    async fn serve_connection(
        stream: impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin + 'static,
        routes: Arc<Routes>,
        stopped: CancellationToken,
        tasks: TaskTracker,
    ) {
        let (opened, mut open_responses) = watch::channel(0_usize);
        let closing = ServerClosing(stopped.clone());
        let server_tasks = ServerTasks(tasks);
        let service =
            hyper::service::service_fn(move |mut request: Request<hyper::body::Incoming>| {
                request.extensions_mut().insert(closing.clone());
                request.extensions_mut().insert(server_tasks.clone());
                let routes = routes.clone();
                opened.send_modify(|open| *open += 1);
                let opened = opened.clone();
                let complete = OnDrop(move || opened.send_modify(|open| *open -= 1));
                async move {
                    let response = route(&routes, request_body(request)).await;
                    Ok::<_, Infallible>(response.map(|body| until_dropped(body, complete)))
                }
            });
        let connection = hyper::server::conn::http1::Builder::new()
            .serve_connection(hyper_util::rt::TokioIo::new(stream), service)
            .with_upgrades();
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
pub use server::{Listen, Routes, Served, UnixServed, serve, serve_unix, serve_until_cancelled};
#[cfg(feature = "native")]
pub(crate) use server::{close_with_server, server_closing, server_tasks};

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
}
