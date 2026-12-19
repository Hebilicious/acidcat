//! The HTTP surface (spec/surfaces/http.md): JSON through HTTP, and events as server-sent events.

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use futures::future::BoxFuture;
use futures::stream::StreamExt;
use http::{HeaderMap, HeaderName, HeaderValue, Method, Request, Response, header};
use http_body::Frame;
use http_body_util::{BodyExt, StreamBody};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::app::Application;
use crate::attachments::{
    AttachmentError, AttachmentErrorKind, AttachmentMeta, AttachmentStore, AttachmentStream,
    StorePutInput, attachment_content_disposition, is_attachment_handle, is_sha256_hex,
    normalize_attachment_media_type, parse_content_disposition_filename, percent_decode,
    sanitize_attachment_name,
};
#[cfg(feature = "capnp")]
use crate::facts_generated::HTTP_VERDICT_HEADER;
use crate::facts_generated::{
    ATTACHMENT_DEFAULT_NAME, ATTACHMENT_MAX_BYTES_DEFAULT, ATTACHMENT_NAME_HEADER,
    ATTACHMENT_SHA256_HEADER, HTTP_ATTACHMENTS_CORS_ALLOW_METHODS,
    HTTP_ATTACHMENTS_CORS_DEFAULT_ALLOW_HEADERS, HTTP_CAPABILITIES_STREAM_PATH,
    HTTP_CAPABILITY_STATE_SUFFIX, HTTP_CAPABILITY_UPDATE_TYPES, HTTP_CAPNP_MEDIA_TYPE,
    HTTP_CORS_ALLOW_METHODS, HTTP_CORS_DEFAULT_ALLOW_HEADERS,
};
use crate::http_ws;
use crate::outcome::{Availability, CallFailure, Kind, Outcome};
use crate::provider::CapabilityUpdate;
#[cfg(feature = "native")]
use crate::remote::close_with_server;
use crate::remote::{
    Contexts, DEFAULT_MAXIMUM_BYTES, Handler, HttpPayloadFormat, KEEPALIVE, OnDrop, Refusal,
    Rejection, RequestBody, ResponseBody, ResponseHook, Rules, apply_cors_headers,
    apply_response_hook, cors_preflight, empty_response, header_text, json_response,
    negotiate_http_capability_accept, parse_media_type, read_bounded_bytes, request_origin, screen,
    screen_media_types, sse_message, sse_response,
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

pub type AttachmentOwner = Arc<dyn Fn(&HeaderMap) -> Option<String> + Send + Sync>;

/// Settings for the HTTP attachment routes (`spec/surfaces/http.md#attachments`).
#[derive(Clone)]
pub struct HttpAttachments {
    pub store: Arc<dyn AttachmentStore>,
    /// Maximum upload size in bytes. Defaults to 100 MiB.
    pub maximum_bytes: u64,
    /// Resolves the caller identity (owner) from request headers. Defaults to `"default"`.
    pub owner: Option<AttachmentOwner>,
}

impl HttpAttachments {
    pub fn new(store: Arc<dyn AttachmentStore>) -> Self {
        Self {
            store,
            maximum_bytes: ATTACHMENT_MAX_BYTES_DEFAULT,
            owner: None,
        }
    }

    pub fn maximum_bytes(mut self, maximum_bytes: u64) -> Self {
        self.maximum_bytes = maximum_bytes;
        self
    }

    pub fn owner(mut self, owner: AttachmentOwner) -> Self {
        self.owner = Some(owner);
        self
    }

    fn resolve_owner(&self, headers: &HeaderMap) -> String {
        self.owner
            .as_ref()
            .and_then(|resolve| resolve(headers))
            .unwrap_or_else(|| "default".to_owned())
    }
}

impl std::fmt::Debug for HttpAttachments {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("HttpAttachments")
            .field("maximum_bytes", &self.maximum_bytes)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Debug)]
pub struct HttpOptions {
    /// The origins that can call the API. A request with no `Origin` header is accepted.
    pub allowed_origins: Vec<String>,
    pub cors: crate::remote::Cors,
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
    /// Serve `/attachments` and `/attachments/{handle}` backed by an [`AttachmentStore`].
    pub attachments: Option<HttpAttachments>,
    /// Optional Cap'n Proto codec bindings for stateless binary `application/capnp` capability payloads.
    #[cfg(feature = "capnp")]
    pub capnp_bindings: Option<crate::capnp::Bindings>,
    #[cfg(feature = "capnp")]
    pub capnp_limits: crate::capnp::CapnpLimits,
}

impl Default for HttpOptions {
    fn default() -> Self {
        HttpOptions {
            allowed_origins: Vec::new(),
            cors: Default::default(),
            target: "api".into(),
            base: String::new(),
            serve_catalog: true,
            maximum_bytes: DEFAULT_MAXIMUM_BYTES,
            keepalive: KEEPALIVE,
            connection_init_timeout: http_ws::DEFAULT_INIT_TIMEOUT,
            buffer_limit: DEFAULT_BUFFER_LIMIT,
            attachments: None,
            #[cfg(feature = "capnp")]
            capnp_bindings: None,
            #[cfg(feature = "capnp")]
            capnp_limits: crate::capnp::CapnpLimits::default(),
        }
    }
}

/// The HTTP surface of an application. Each request has its own session.
pub struct HttpSurface<C> {
    app: Arc<Application<C>>,
    context: Contexts<C>,
    options: Arc<HttpOptions>,
    attachment_owner: Option<crate::remote::ContextIdentity<C>>,
    on_response: Option<ResponseHook<C>>,
}

impl<C> Clone for HttpSurface<C> {
    fn clone(&self) -> Self {
        HttpSurface {
            app: self.app.clone(),
            context: self.context.clone(),
            options: self.options.clone(),
            attachment_owner: self.attachment_owner.clone(),
            on_response: self.on_response.clone(),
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
            attachment_owner: None,
            on_response: None,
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
            attachment_owner: None,
            on_response: None,
        }
    }

    fn resolve_owner(
        &self,
        attachments: &HttpAttachments,
        headers: &HeaderMap,
        context: &C,
    ) -> String {
        match &self.attachment_owner {
            Some(resolve) => resolve(context).unwrap_or_else(|| "default".to_owned()),
            None => attachments.resolve_owner(headers),
        }
    }

    pub fn attachment_owner_from_context(
        mut self,
        resolve: impl Fn(&C) -> Option<String> + Send + Sync + 'static,
    ) -> Self {
        self.attachment_owner = Some(Arc::new(resolve));
        self
    }

    /// Decorate response headers after execution and before the context drops.
    pub fn on_response<F>(mut self, hook: F) -> Self
    where
        F: Fn(&http::request::Parts, http::StatusCode, &C, &mut http::HeaderMap)
            + Send
            + Sync
            + 'static,
    {
        self.on_response = Some(Arc::new(hook));
        self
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
        let (allow_methods, default_allow_headers) = if options.attachments.is_some() {
            (
                HTTP_ATTACHMENTS_CORS_ALLOW_METHODS,
                HTTP_ATTACHMENTS_CORS_DEFAULT_ALLOW_HEADERS,
            )
        } else {
            (HTTP_CORS_ALLOW_METHODS, HTTP_CORS_DEFAULT_ALLOW_HEADERS)
        };
        if let Some(preflight) = cors_preflight(
            &request,
            &options.allowed_origins,
            allow_methods,
            default_allow_headers,
            &options.cors,
        ) {
            return preflight;
        }
        let origin = request_origin(request.headers());
        let mut response = if let Some(attachments) = &options.attachments
            && let Some(route) = match_attachment_route(request.uri().path(), &options.base)
        {
            self.handle_attachment(request, route, attachments).await
        } else {
            self.handle_http(request, &rules).await
        };
        apply_cors_headers(
            &mut response,
            &origin,
            &options.allowed_origins,
            &options.cors,
        );
        response
    }

    async fn handle_attachment(
        &self,
        request: Request<RequestBody>,
        route: AttachmentRoute,
        attachments: &HttpAttachments,
    ) -> Response<ResponseBody> {
        let options = &self.options;
        let allowed_methods: &[Method] = match route {
            AttachmentRoute::Upload => &[Method::POST],
            AttachmentRoute::Item(_) => &[Method::GET, Method::HEAD, Method::DELETE],
        };
        if !allowed_methods.contains(request.method()) {
            let allow = match route {
                AttachmentRoute::Upload => "POST",
                AttachmentRoute::Item(_) => "GET, HEAD, DELETE",
            };
            let mut response = no_store(empty_response(405));
            response
                .headers_mut()
                .insert(header::ALLOW, HeaderValue::from_static(allow));
            return response;
        }
        let origin_allowed = match request_origin(request.headers()) {
            crate::remote::RequestOrigin::Absent => true,
            crate::remote::RequestOrigin::Multiple => false,
            crate::remote::RequestOrigin::Single(origin) => options
                .allowed_origins
                .iter()
                .any(|allowed| allowed.as_bytes() == origin.as_bytes()),
        };
        if !origin_allowed {
            return no_store(empty_response(403));
        }
        let size_hint = header_text(request.headers(), header::CONTENT_LENGTH.as_str())
            .and_then(|text| text.trim().parse::<u64>().ok());
        if matches!(route, AttachmentRoute::Upload)
            && size_hint.is_some_and(|length| length > attachments.maximum_bytes)
        {
            return no_store(empty_response(413));
        }
        let (parts, body) = request.into_parts();
        let context = match self.context.open(&parts).await {
            Ok(context) => context,
            Err(refusal) => return refusal.response(),
        };
        let owner = self.resolve_owner(attachments, &parts.headers, &context);
        match route {
            AttachmentRoute::Upload => {
                let expected_sha256 = match header_text(&parts.headers, ATTACHMENT_SHA256_HEADER)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    Some(raw) if is_sha256_hex(raw) => Some(raw.to_ascii_lowercase()),
                    Some(_) => {
                        return attachment_failure(
                            400,
                            Kind::InvalidInput,
                            format!("{ATTACHMENT_SHA256_HEADER} must be 64 hexadecimal digits."),
                        );
                    }
                    None => None,
                };
                let raw_name = header_text(&parts.headers, ATTACHMENT_NAME_HEADER)
                    .map(str::to_owned)
                    .or_else(|| {
                        parse_content_disposition_filename(header_text(
                            &parts.headers,
                            header::CONTENT_DISPOSITION.as_str(),
                        ))
                    })
                    .unwrap_or_else(|| ATTACHMENT_DEFAULT_NAME.to_owned());
                let name = sanitize_attachment_name(Some(&raw_name));
                let media_type = normalize_attachment_media_type(header_text(
                    &parts.headers,
                    header::CONTENT_TYPE.as_str(),
                ));
                let stream: AttachmentStream =
                    futures::stream::unfold(body, |mut body| async move {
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
                match attachments
                    .store
                    .put(StorePutInput {
                        owner,
                        retained: false,
                        name,
                        media_type,
                        body: stream,
                        size: size_hint,
                        max_bytes: Some(attachments.maximum_bytes),
                        expected_sha256,
                    })
                    .await
                {
                    Ok(meta) => {
                        let value = serde_json::to_value(&meta).unwrap_or(Value::Null);
                        no_store(json_response(201, &value))
                    }
                    Err(error) => match error.kind {
                        AttachmentErrorKind::TooLarge => no_store(empty_response(413)),
                        AttachmentErrorKind::Sha256Mismatch => {
                            attachment_failure(400, Kind::InvalidInput, error.message)
                        }
                        AttachmentErrorKind::StoreError => {
                            attachment_failure(500, Kind::Internal, "Failed to store attachment.")
                        }
                    },
                }
            }
            AttachmentRoute::Item(handle) => match parts.method {
                Method::DELETE => {
                    if let Some(handle) = handle {
                        let _ = attachments.store.delete(&handle, &owner, false).await;
                    }
                    no_store(empty_response(204))
                }
                Method::HEAD => {
                    let Some(handle) = handle else {
                        return attachment_not_found(true);
                    };
                    match attachments.store.head(&handle, &owner).await {
                        Ok(Some(meta)) => {
                            let mut response = empty_response(200);
                            write_attachment_headers(response.headers_mut(), &meta);
                            response
                        }
                        Ok(None) => attachment_not_found(true),
                        Err(_) => empty_response(500),
                    }
                }
                Method::GET => {
                    let Some(handle) = handle else {
                        return attachment_not_found(false);
                    };
                    match attachments.store.get(&handle, &owner).await {
                        Ok(Some(attachment)) => {
                            let stream =
                                futures::stream::unfold(attachment.body, |mut stream| async move {
                                    match stream.next().await {
                                        Some(Ok(bytes)) => {
                                            Some((Ok::<_, Infallible>(Frame::data(bytes)), stream))
                                        }
                                        _ => None,
                                    }
                                });
                            let mut response =
                                Response::new(BodyExt::boxed_unsync(StreamBody::new(stream)));
                            write_attachment_headers(response.headers_mut(), &attachment.meta);
                            response
                        }
                        Ok(None) => attachment_not_found(false),
                        Err(_) => json_response(
                            500,
                            &CallFailure::new(Kind::Internal, "Failed to read attachment.")
                                .to_json(),
                        ),
                    }
                }
                _ => empty_response(405),
            },
        }
    }

    async fn handle_http(
        &self,
        request: Request<RequestBody>,
        rules: &Rules<'_>,
    ) -> Response<ResponseBody> {
        let options = &self.options;
        let path = request
            .uri()
            .path()
            .strip_prefix(options.base.as_str())
            .unwrap_or("")
            .to_owned();
        let is_cap_post = request.method() == Method::POST && path.starts_with("/capabilities/");
        #[cfg(feature = "capnp")]
        let has_capnp = if is_cap_post
            && let Some(bindings) = &options.capnp_bindings
            && let Some(encoded) = path.strip_prefix("/capabilities/")
            && !encoded.contains('/')
            && let Some(cap_id) = percent_decode(encoded)
        {
            !self.app.has_target_capability(&options.target, &cap_id)
                || bindings.has_capability(&cap_id)
        } else {
            false
        };
        #[cfg(not(feature = "capnp"))]
        let has_capnp = false;

        let allowed_media: &[&str] = if is_cap_post && has_capnp {
            &["application/json", HTTP_CAPNP_MEDIA_TYPE]
        } else {
            &["application/json"]
        };
        if let Some(rejection) = screen_media_types(&request, rules, allowed_media, false) {
            return rejected(rejection);
        }
        let response_format = if is_cap_post {
            match negotiate_http_capability_accept(
                header_text(request.headers(), header::ACCEPT.as_str()),
                has_capnp,
            ) {
                Some(fmt) => fmt,
                None => return no_store(empty_response(406)),
            }
        } else {
            HttpPayloadFormat::Json
        };
        let is_capnp_req = is_cap_post
            && has_capnp
            && parse_media_type(header_text(
                request.headers(),
                header::CONTENT_TYPE.as_str(),
            )) == HTTP_CAPNP_MEDIA_TYPE;
        #[cfg(feature = "capnp")]
        let effective_max_bytes = if is_capnp_req {
            options
                .maximum_bytes
                .min(options.capnp_limits.max_message_bytes)
        } else {
            options.maximum_bytes
        };
        #[cfg(not(feature = "capnp"))]
        let effective_max_bytes = options.maximum_bytes;

        if request.method() != Method::GET && request.method() != Method::HEAD {
            let declared = header_text(request.headers(), header::CONTENT_LENGTH.as_str())
                .and_then(|text| text.trim().parse::<u64>().ok());
            if declared.is_some_and(|length| length > effective_max_bytes as u64) {
                return rejected(Rejection::TooLarge);
            }
        }
        let (parts, mut body) = request.into_parts();
        let raw_bytes = match read_bounded_bytes(&mut body, effective_max_bytes).await {
            Ok(bytes) => bytes,
            Err(rejection) => return rejected(rejection),
        };
        let payload = if is_capnp_req {
            HttpRequestPayload::Capnp(raw_bytes)
        } else {
            match String::from_utf8(raw_bytes) {
                Ok(text) => HttpRequestPayload::Json(text),
                Err(_) => return rejected(Rejection::NotUtf8),
            }
        };
        let context = match self.context.open(&parts).await {
            Ok(context) => context,
            Err(refusal) => return refusal.response(),
        };
        let mut response = self
            .handle_with_context(&parts, &path, payload, response_format, &context)
            .await;
        apply_response_hook(self.on_response.as_ref(), &parts, &context, &mut response);
        response
    }

    async fn handle_with_context(
        &self,
        parts: &http::request::Parts,
        path: &str,
        payload: HttpRequestPayload,
        response_format: HttpPayloadFormat,
        context: &Arc<C>,
    ) -> Response<ResponseBody> {
        let options = &self.options;
        let session = match &options.attachments {
            Some(attachments) => Session::open_internal(
                &self.app,
                &options.target,
                context.clone(),
                options.buffer_limit,
                attachments.store.clone(),
                Some(self.resolve_owner(attachments, &parts.headers, context)),
                false,
            ),
            None => Session::with_buffer_limit(
                &self.app,
                &options.target,
                context.clone(),
                options.buffer_limit,
            ),
        };
        let close = session.clone();
        let guard = OnDrop(move || close.close());

        if parts.method == Method::GET {
            if path == "/capabilities" {
                let listed = session.capabilities(&CancellationToken::new()).await;
                return json_response(200, &listed_capabilities_json(&listed));
            }
            if path == HTTP_CAPABILITIES_STREAM_PATH {
                #[cfg(feature = "native")]
                close_with_server(parts, &session);
                let updates = match session.observe(&CancellationToken::new()).await {
                    Ok(updates) => updates,
                    Err(failure) => return failure_response(&failure),
                };
                return sse_body(updates, guard, options.keepalive, sse_capability_message);
            }
            if let Some(rest) = path.strip_prefix("/capabilities/")
                && let Some(encoded) = rest.strip_suffix(HTTP_CAPABILITY_STATE_SUFFIX)
            {
                let Some(id) = percent_decode(encoded) else {
                    return no_route();
                };
                return match session.state_value(&id, &CancellationToken::new()).await {
                    Ok(value) => json_response(200, &value),
                    Err(failure) => failure_response(&failure),
                };
            }
            return match path {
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
        match kind {
            Route::Capability => {
                let answer_failure = |failure: &CallFailure, fmt: HttpPayloadFormat| {
                    #[cfg(feature = "capnp")]
                    if fmt == HttpPayloadFormat::Capnp && options.capnp_bindings.is_some() {
                        return capnp_failure_response(failure);
                    }
                    let _ = fmt;
                    failure_response(failure)
                };
                let input: Value = match payload {
                    HttpRequestPayload::Json(ref text) => {
                        if text.is_empty() {
                            json!({})
                        } else {
                            match serde_json::from_str(text) {
                                Ok(input) => input,
                                Err(_) => {
                                    return answer_failure(
                                        &not_json(&session, Route::Capability, &id),
                                        response_format,
                                    );
                                }
                            }
                        }
                    }
                    HttpRequestPayload::Capnp(ref bytes) => {
                        if let Some(failure) = before_body_decode(&session, Route::Capability, &id)
                        {
                            return answer_failure(&failure, response_format);
                        }
                        #[cfg(feature = "capnp")]
                        match options
                            .capnp_bindings
                            .as_ref()
                            .map(|b| b.decode_http_input(&id, bytes, options.capnp_limits))
                        {
                            Some(Ok(input)) => input,
                            Some(Err(failure)) => return answer_failure(&failure, response_format),
                            None => return no_store(empty_response(415)),
                        }
                        #[cfg(not(feature = "capnp"))]
                        {
                            let _ = bytes;
                            return no_store(empty_response(415));
                        }
                    }
                };
                // When the client closes the request, the server drops this future, and the call is cancelled.
                let outcome = session.invoke(&id, input, &CancellationToken::new()).await;
                match outcome {
                    Outcome::CallFailure(failure) => answer_failure(&failure, response_format),
                    outcome => {
                        #[cfg(feature = "capnp")]
                        if response_format == HttpPayloadFormat::Capnp
                            && let Some(bindings) = &options.capnp_bindings
                        {
                            return match bindings.encode_http_outcome(&id, &outcome) {
                                Ok((encoded, negative)) => {
                                    capnp_outcome_response(encoded, negative)
                                }
                                Err(_) => capnp_failure_response(&CallFailure::new(
                                    Kind::Internal,
                                    "Failed to encode Cap'n Proto outcome.",
                                )),
                            };
                        }
                        json_response(200, &outcome.to_json())
                    }
                }
            }
            Route::Event => {
                let HttpRequestPayload::Json(ref text) = payload else {
                    return no_store(empty_response(415));
                };
                let input: Value = if text.is_empty() {
                    json!({})
                } else {
                    match serde_json::from_str(text) {
                        Ok(input) => input,
                        Err(_) => return failure_response(&not_json(&session, Route::Event, &id)),
                    }
                };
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
                close_with_server(parts, &session);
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
                let updates = futures::stream::unfold(occurrences, |mut occurrences| async move {
                    occurrences.next().await.map(|item| (item, occurrences))
                })
                .boxed();
                sse_body(updates, guard, options.keepalive, sse_event_message)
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

fn listed_capabilities_json(items: &[(String, Availability)]) -> Value {
    Value::Array(
        items
            .iter()
            .map(|(id, availability)| {
                let mut entry = serde_json::Map::new();
                entry.insert("id".into(), json!(id));
                entry.extend(availability.members());
                Value::Object(entry)
            })
            .collect(),
    )
}

fn sse_frame<T>(next: Option<Result<T, CallFailure>>, format: fn(T) -> String) -> (String, bool) {
    match next {
        None => (sse_message(Some("complete"), None, ""), true),
        Some(Err(failure)) => (
            sse_message(Some("error"), None, &failure.to_json().to_string()),
            true,
        ),
        Some(Ok(item)) => (format(item), false),
    }
}

fn sse_body<T: Send + 'static>(
    items: futures::stream::BoxStream<'static, Result<T, CallFailure>>,
    guard: OnDrop<impl FnMut() + Send + 'static>,
    #[cfg_attr(not(feature = "native"), allow(unused_variables))] keepalive: Duration,
    format: fn(T) -> String,
) -> Response<ResponseBody> {
    #[cfg(feature = "native")]
    let stream = {
        let mut items = items;
        async_stream(move |sender| async move {
            let _guard = guard;
            loop {
                let next = match tokio::time::timeout(keepalive, items.next()).await {
                    Err(_) => {
                        if sender.send(":\n\n".to_owned()).await.is_err() {
                            return;
                        }
                        continue;
                    }
                    Ok(next) => next,
                };
                let (message, last) = sse_frame(next, format);
                if sender.send(message).await.is_err() || last {
                    return;
                }
            }
        })
    };
    #[cfg(not(feature = "native"))]
    let stream = futures::stream::unfold(
        (items, guard, false),
        move |(mut items, guard, done)| async move {
            if done {
                return None;
            }
            let (message, last) = sse_frame(items.next().await, format);
            Some((message, (items, guard, last)))
        },
    )
    .boxed();
    sse_response(stream)
}

fn sse_capability_message(update: CapabilityUpdate) -> String {
    match update {
        CapabilityUpdate::Availability(capabilities) => sse_message(
            Some("next"),
            None,
            &json!({
                "type": HTTP_CAPABILITY_UPDATE_TYPES[0],
                "capabilities": listed_capabilities_json(&capabilities),
            })
            .to_string(),
        ),
        CapabilityUpdate::State { id, value } => sse_message(
            Some("next"),
            None,
            &json!({
                "type": HTTP_CAPABILITY_UPDATE_TYPES[1],
                "id": id,
                "value": value,
            })
            .to_string(),
        ),
    }
}

fn sse_event_message(occurrence: Occurrence) -> String {
    sse_message(
        Some("next"),
        occurrence.cursor.as_deref(),
        &occurrence.to_json().to_string(),
    )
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

enum HttpRequestPayload {
    Json(String),
    Capnp(Vec<u8>),
}

#[derive(Clone, Copy)]
enum Route {
    Capability,
    Event,
}

fn before_body_decode<C: Send + Sync + 'static>(
    session: &Session<C>,
    route: Route,
    id: &str,
) -> Option<CallFailure> {
    match route {
        Route::Event if !session.has_event(id) => Some(CallFailure::new(
            Kind::UnknownCapability,
            format!("There is no event {id}."),
        )),
        Route::Capability => match session.availability(id) {
            None => Some(CallFailure::new(
                Kind::UnknownCapability,
                format!("There is no capability {id}."),
            )),
            Some(crate::outcome::Availability::Unavailable { reason }) => {
                Some(CallFailure::new(Kind::Unavailable, reason))
            }
            Some(_) => None,
        },
        Route::Event => None,
    }
}

fn not_json<C: Send + Sync + 'static>(session: &Session<C>, route: Route, id: &str) -> CallFailure {
    before_body_decode(session, route, id)
        .unwrap_or_else(|| CallFailure::new(Kind::InvalidInput, "The request body is not JSON."))
}

#[cfg(feature = "capnp")]
fn capnp_outcome_response(bytes: Vec<u8>, negative: bool) -> Response<ResponseBody> {
    let mut response = Response::builder()
        .status(200)
        .header(header::CONTENT_TYPE, HTTP_CAPNP_MEDIA_TYPE)
        .body(
            http_body_util::Full::new(bytes::Bytes::from(bytes))
                .map_err(|never| match never {})
                .boxed_unsync(),
        )
        .expect("valid HTTP response");
    if negative && let Ok(name) = HeaderName::try_from(HTTP_VERDICT_HEADER) {
        response
            .headers_mut()
            .insert(name, HeaderValue::from_static("negative"));
    }
    response
}

#[cfg(feature = "capnp")]
fn capnp_failure_response(failure: &CallFailure) -> Response<ResponseBody> {
    let Ok(bytes) = crate::capnp::Bindings::encode_http_call_failure(failure) else {
        return empty_response(500);
    };
    let mut response = Response::builder()
        .status(failure.kind.http_status())
        .header(header::CONTENT_TYPE, HTTP_CAPNP_MEDIA_TYPE)
        .body(
            http_body_util::Full::new(bytes::Bytes::from(bytes))
                .map_err(|never| match never {})
                .boxed_unsync(),
        )
        .expect("valid HTTP response");
    if let Some(seconds) = failure.effective_retry_after_seconds()
        && let Ok(value) = HeaderValue::from_str(&seconds.to_string())
    {
        response.headers_mut().insert(header::RETRY_AFTER, value);
    }
    response
}

fn failure_response(failure: &CallFailure) -> Response<ResponseBody> {
    let mut response = json_response(failure.kind.http_status(), &failure.to_json());
    if let Some(seconds) = failure.effective_retry_after_seconds()
        && let Ok(value) = HeaderValue::from_str(&seconds.to_string())
    {
        response.headers_mut().insert(header::RETRY_AFTER, value);
    }
    response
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

enum AttachmentRoute {
    Upload,
    Item(Option<String>),
}

fn match_attachment_route(full_path: &str, base: &str) -> Option<AttachmentRoute> {
    let path = full_path.strip_prefix(base)?;
    if path == "/attachments" {
        return Some(AttachmentRoute::Upload);
    }
    if let Some(raw) = path.strip_prefix("/attachments/") {
        let handle = percent_decode(raw)
            .filter(|decoded| is_attachment_handle(decoded) && !decoded.contains('/'));
        return Some(AttachmentRoute::Item(handle));
    }
    None
}

fn no_store(mut response: Response<ResponseBody>) -> Response<ResponseBody> {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn attachment_failure(
    status: u16,
    kind: Kind,
    message: impl Into<String>,
) -> Response<ResponseBody> {
    no_store(json_response(
        status,
        &CallFailure::new(kind, message).to_json(),
    ))
}

fn attachment_not_found(head: bool) -> Response<ResponseBody> {
    if head {
        let mut response = empty_response(404);
        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        );
        no_store(response)
    } else {
        attachment_failure(404, Kind::UnknownCapability, "Attachment not found.")
    }
}

fn write_attachment_headers(headers: &mut HeaderMap, meta: &AttachmentMeta) {
    if let Ok(value) = HeaderValue::from_str(&meta.media_type) {
        headers.insert(header::CONTENT_TYPE, value);
    }
    if let Ok(value) = HeaderValue::from_str(&meta.size.to_string()) {
        headers.insert(header::CONTENT_LENGTH, value);
    }
    if let Ok(value) = HeaderValue::from_str(&attachment_content_disposition(&meta.name)) {
        headers.insert(header::CONTENT_DISPOSITION, value);
    }
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Some(etag) = &meta.etag
        && let Ok(value) = HeaderValue::from_str(etag)
    {
        headers.insert(header::ETAG, value);
    }
    if let Some(sha256) = &meta.sha256
        && let (Ok(name), Ok(value)) = (
            HeaderName::try_from(ATTACHMENT_SHA256_HEADER),
            HeaderValue::from_str(sha256),
        )
    {
        headers.insert(name, value);
    }
}
