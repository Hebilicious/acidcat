//! The HTTP surface (spec/surfaces/http.md): JSON through HTTP, and events as server-sent events.

use std::sync::Arc;
use std::time::Duration;

use futures::future::BoxFuture;
use futures::stream::StreamExt;
use http::{HeaderValue, Method, Request, Response, header};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::app::Application;
use crate::facts_generated::{HTTP_CORS_ALLOW_METHODS, HTTP_CORS_DEFAULT_ALLOW_HEADERS};
use crate::http_ws;
use crate::outcome::{CallFailure, Kind, Outcome};
#[cfg(feature = "native")]
use crate::remote::close_with_server;
use crate::remote::{
    Contexts, DEFAULT_MAXIMUM_BYTES, Handler, KEEPALIVE, OnDrop, Refusal, Rejection, RequestBody,
    ResponseBody, Rules, apply_cors_headers, cors_preflight, empty_response, header_text,
    json_response, read_request, request_origin, screen, sse_message, sse_response,
};
use crate::session::{DEFAULT_BUFFER_LIMIT, Session, SubscribeOptions};
use crate::subscription::Occurrence;

#[cfg(feature = "native")]
pub use crate::http_client::{EventTransport, HttpClient};

/// Transport-agnostic WebSocket event framing (`spec/surfaces/http.md#websocket-events`).
pub mod ws {
    pub use crate::http_ws::{
        ACK, CLOSE_REASON_MAX_BYTES, ClientMessage, DEFAULT_INIT_TIMEOUT, PING, PONG,
        REFUSAL_CODE_OFFSET, SUBPROTOCOL, ServerMessage, SubscribeRequest, close_codes,
        close_reason, complete_frame, error_frame, is_protected_header, is_ws_upgrade,
        merge_init_headers, next_frame, parse_client_message, parse_server_message,
        selected_subprotocol, subscribed_frame,
    };
}

#[derive(Clone, Debug)]
pub struct HttpOptions {
    /// The origins that can call the API. A request with no `Origin` header is accepted.
    pub allowed_origins: Vec<String>,
    /// The target that the API serves. The default is `api`.
    pub target: String,
    /// The path before `/capabilities`, for example `/api`. The default is empty.
    pub base: String,
    /// Serve `GET {base}/catalog`. The default is `true`.
    pub serve_catalog: bool,
    /// The maximum size of a request body, in bytes. The default is 1 MiB.
    pub maximum_bytes: usize,
    /// The time with nothing sent on a stream or WebSocket after which the surface sends a keepalive. The default is
    /// 15 seconds. Set to `Duration::ZERO` on a WebSocket to send no unsolicited pings.
    pub keepalive: Duration,
    /// The time to wait for `connection_init` after a WebSocket upgrades. The default is 5 seconds. Set to
    /// `Duration::ZERO` to disable the timeout.
    pub connection_init_timeout: Duration,
    /// The number of occurrences that each subscription keeps for a client that reads slowly. The default is 256.
    pub buffer_limit: usize,
}

impl Default for HttpOptions {
    fn default() -> Self {
        HttpOptions {
            allowed_origins: Vec::new(),
            target: "api".into(),
            base: String::new(),
            serve_catalog: true,
            maximum_bytes: DEFAULT_MAXIMUM_BYTES,
            keepalive: KEEPALIVE,
            connection_init_timeout: http_ws::DEFAULT_INIT_TIMEOUT,
            buffer_limit: DEFAULT_BUFFER_LIMIT,
        }
    }
}

/// The HTTP surface of an application. Each request has its own session.
pub struct HttpSurface<C> {
    app: Arc<Application<C>>,
    context: Contexts<C>,
    options: Arc<HttpOptions>,
}

impl<C> Clone for HttpSurface<C> {
    fn clone(&self) -> Self {
        HttpSurface {
            app: self.app.clone(),
            context: self.context.clone(),
            options: self.options.clone(),
        }
    }
}

impl<C: Send + Sync + 'static> HttpSurface<C> {
    /// A surface whose requests share one context.
    pub fn new(app: Arc<Application<C>>, context: Arc<C>, options: HttpOptions) -> Self {
        HttpSurface {
            app,
            context: Contexts::Shared(context),
            options: Arc::new(options),
        }
    }

    /// A surface that makes a context for each request that passes the screening, from the head of the request: for
    /// example the caller, from a token in a header. A [`Refusal`] answers the request instead. The context is
    /// dropped when the session of the request ends: after the answer, or after the stream of a subscription.
    pub fn with_request_context<Make, Made>(
        app: Arc<Application<C>>,
        make: Make,
        options: HttpOptions,
    ) -> Self
    where
        Make: Fn(&http::request::Parts) -> Made + Send + Sync + 'static,
        Made: std::future::Future<Output = Result<C, Refusal>> + Send + 'static,
    {
        HttpSurface {
            app,
            context: Contexts::per_request(make),
            options: Arc::new(options),
        }
    }

    pub async fn handle(&self, request: Request<RequestBody>) -> Response<ResponseBody> {
        let options = &self.options;
        let rules = Rules {
            methods: &[Method::GET, Method::POST],
            allowed_origins: &options.allowed_origins,
            maximum_bytes: options.maximum_bytes,
        };
        if http_ws::is_ws_upgrade(&request) {
            if let Some(rejection) = screen(&request, &rules) {
                return rejected(rejection);
            }
            let path = request
                .uri()
                .path()
                .strip_prefix(options.base.as_str())
                .unwrap_or("");
            if path != "/events" {
                return no_route();
            }
            #[cfg(feature = "native")]
            return http_ws::handle_upgrade(
                self.app.clone(),
                self.context.clone(),
                self.options.clone(),
                request,
            );
            #[cfg(not(feature = "native"))]
            {
                let mut response = empty_response(501);
                response
                    .headers_mut()
                    .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
                return response;
            }
        }
        if let Some(preflight) = cors_preflight(
            &request,
            &options.allowed_origins,
            HTTP_CORS_ALLOW_METHODS,
            HTTP_CORS_DEFAULT_ALLOW_HEADERS,
        ) {
            return preflight;
        }
        let origin = request_origin(request.headers());
        let mut response = self.handle_http(request, &rules).await;
        apply_cors_headers(&mut response, &origin, &options.allowed_origins);
        response
    }

    async fn handle_http(
        &self,
        request: Request<RequestBody>,
        rules: &Rules<'_>,
    ) -> Response<ResponseBody> {
        let options = &self.options;
        let (parts, text) = match read_request(request, rules).await {
            Ok(read) => read,
            Err(rejection) => return rejected(rejection),
        };
        let path = parts
            .uri
            .path()
            .strip_prefix(options.base.as_str())
            .unwrap_or("")
            .to_owned();
        let context = match self.context.open(&parts).await {
            Ok(context) => context,
            Err(refusal) => return refusal.response(),
        };
        let session =
            Session::with_buffer_limit(&self.app, &options.target, context, options.buffer_limit);
        let close = session.clone();
        let guard = OnDrop(move || close.close());

        if parts.method == Method::GET {
            return match path.as_str() {
                "/capabilities" => {
                    let entries: Vec<Value> = session
                        .capability_ids()
                        .iter()
                        .map(|id| {
                            let mut entry = serde_json::Map::new();
                            entry.insert("id".into(), json!(id));
                            entry.extend(
                                session
                                    .availability(id)
                                    .map(|availability| availability.members())
                                    .unwrap_or_default(),
                            );
                            Value::Object(entry)
                        })
                        .collect();
                    json_response(200, &Value::Array(entries))
                }
                "/events" => json_response(
                    200,
                    &Value::Array(
                        session
                            .event_ids()
                            .iter()
                            .map(|id| json!({ "id": id }))
                            .collect(),
                    ),
                ),
                "/catalog" if options.serve_catalog => json_response(200, session.catalog()),
                _ => no_route(),
            };
        }
        let (kind, encoded) = if let Some(id) = path.strip_prefix("/capabilities/") {
            (Route::Capability, id)
        } else if let Some(id) = path.strip_prefix("/events/") {
            (Route::Event, id)
        } else {
            return no_route();
        };
        let Some(id) = percent_decode(encoded) else {
            return no_route();
        };
        let input: Value = if text.is_empty() {
            json!({})
        } else {
            match serde_json::from_str(&text) {
                Ok(input) => input,
                Err(_) => return failure_response(&not_json(&session, kind, &id)),
            }
        };
        match kind {
            Route::Capability => {
                // When the client closes the request, the server drops this future, and the call is cancelled.
                let outcome = session.invoke(&id, input, &CancellationToken::new()).await;
                match outcome {
                    Outcome::CallFailure(failure) => failure_response(&failure),
                    outcome => json_response(200, &outcome.to_json()),
                }
            }
            Route::Event => {
                let max_age_ms = parts.uri.query().and_then(|query| {
                    query
                        .split('&')
                        .find_map(|pair| pair.strip_prefix("maxAgeMs="))
                        .map(|text| {
                            if !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()) {
                                text.parse::<f64>().unwrap_or(f64::NAN)
                            } else {
                                f64::NAN
                            }
                        })
                });
                let cursor = header_text(&parts.headers, "last-event-id").map(str::to_owned);
                #[cfg(feature = "native")]
                close_with_server(&parts, &session);
                let occurrences = match session
                    .open_subscription(
                        &id,
                        input,
                        SubscribeOptions {
                            cursor,
                            max_age_ms,
                            cancel: CancellationToken::new(),
                        },
                    )
                    .await
                {
                    Ok(occurrences) => occurrences,
                    Err(failure) => return failure_response(&failure),
                };
                #[cfg(feature = "native")]
                let stream = {
                    let mut occurrences = occurrences;
                    let keepalive = options.keepalive;
                    async_stream(move |sender| async move {
                        let _guard = guard;
                        loop {
                            let next =
                                match tokio::time::timeout(keepalive, occurrences.next()).await {
                                    Err(_) => {
                                        if sender.send(":\n\n".to_owned()).await.is_err() {
                                            return;
                                        }
                                        continue;
                                    }
                                    Ok(next) => next,
                                };
                            let (message, last) = sse_event_message(next);
                            if sender.send(message).await.is_err() || last {
                                return;
                            }
                        }
                    })
                };
                #[cfg(not(feature = "native"))]
                let stream = futures::stream::unfold(
                    (occurrences, guard, false),
                    |(mut occurrences, guard, done)| async move {
                        if done {
                            return None;
                        }
                        let (message, last) = sse_event_message(occurrences.next().await);
                        Some((message, (occurrences, guard, last)))
                    },
                )
                .boxed();
                sse_response(stream)
            }
        }
    }
}

impl<C: Send + Sync + 'static> Handler for HttpSurface<C> {
    fn handle(&self, request: Request<RequestBody>) -> BoxFuture<'static, Response<ResponseBody>> {
        let surface = self.clone();
        Box::pin(async move { HttpSurface::handle(&surface, request).await })
    }
}

fn sse_event_message(next: Option<Result<Occurrence, CallFailure>>) -> (String, bool) {
    match next {
        None => (sse_message(Some("complete"), None, ""), true),
        Some(Err(failure)) => (
            sse_message(Some("error"), None, &failure.to_json().to_string()),
            true,
        ),
        Some(Ok(occurrence)) => (
            sse_message(
                Some("next"),
                occurrence.cursor.as_deref(),
                &occurrence.to_json().to_string(),
            ),
            false,
        ),
    }
}

#[cfg(feature = "native")]
pub(crate) fn async_stream<F, Fut>(produce: F) -> futures::stream::BoxStream<'static, String>
where
    F: FnOnce(tokio::sync::mpsc::Sender<String>) -> Fut,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let (sender, receiver) = tokio::sync::mpsc::channel(1);
    let task = tokio::spawn(produce(sender));
    let abort = OnDrop(move || task.abort());
    futures::stream::unfold((receiver, abort), |(mut receiver, abort)| async move {
        receiver
            .recv()
            .await
            .map(|message| (message, (receiver, abort)))
    })
    .boxed()
}

#[derive(Clone, Copy)]
enum Route {
    Capability,
    Event,
}

fn not_json<C: Send + Sync + 'static>(session: &Session<C>, route: Route, id: &str) -> CallFailure {
    match route {
        Route::Event if !session.has_event(id) => {
            CallFailure::new(Kind::UnknownCapability, format!("There is no event {id}."))
        }
        Route::Capability => match session.availability(id) {
            None => CallFailure::new(
                Kind::UnknownCapability,
                format!("There is no capability {id}."),
            ),
            Some(crate::outcome::Availability::Unavailable { reason }) => {
                CallFailure::new(Kind::Unavailable, reason)
            }
            Some(_) => CallFailure::new(Kind::InvalidInput, "The request body is not JSON."),
        },
        Route::Event => CallFailure::new(Kind::InvalidInput, "The request body is not JSON."),
    }
}

fn failure_response(failure: &CallFailure) -> Response<ResponseBody> {
    json_response(failure.kind.http_status(), &failure.to_json())
}

fn no_route() -> Response<ResponseBody> {
    failure_response(&CallFailure::new(
        Kind::UnknownCapability,
        "There is no such route.",
    ))
}

fn rejected(rejection: Rejection) -> Response<ResponseBody> {
    let mut response = empty_response(rejection.status());
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if rejection == Rejection::Method {
        response
            .headers_mut()
            .insert(header::ALLOW, HeaderValue::from_static("GET, POST"));
    }
    response
}

fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = std::str::from_utf8(bytes.get(index + 1..index + 3)?).ok()?;
            decoded.push(u8::from_str_radix(hex, 16).ok()?);
            index += 3;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(decoded).ok()
}
