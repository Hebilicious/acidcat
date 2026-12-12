//! The MCP surface through HTTP (spec/surfaces/mcp.md#http), revision 2026-07-28, and the `initialize` handshake of
//! earlier revisions (spec/surfaces/mcp.md#earlier-revisions-through-http). The server keeps no state between
//! requests, except poll leases and webhook subscriptions.

use std::sync::Arc;
use std::time::Duration;

use futures::future::BoxFuture;
use http::{HeaderMap, HeaderValue, Method, Request, Response, header};
use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;

use super::card::{Card, CardServer, ServerCard};
use super::headers::header_mismatch;
use super::oauth::{Discovery, OAuth};
use super::poll::{PollLeases, PollOptions};
use super::skills;
use super::webhook::{WebhookOptions, Webhooks};
use super::{
    EventStream, HANDSHAKE_VERSIONS, McpAttachments, OpenSession, PROTOCOL_VERSION,
    PROTOCOL_VERSION_KEY, RpcError, call_tool, capabilities, codes, input_schema,
    is_attachment_uri, list_events, list_tools, read_attachment_resource, response, server_info,
    serves_events,
};
use crate::app::Application;
use crate::facts_generated::{MCP_CORS_ALLOW_METHODS, MCP_CORS_DEFAULT_ALLOW_HEADERS};
use crate::http::async_stream;
use crate::remote::{
    Contexts, DEFAULT_MAXIMUM_BYTES, Handler, KEEPALIVE, OnDrop, Refusal, Rejection, RequestBody,
    ResponseBody, ResponseHook, Rules, apply_cors_headers, apply_response_hook, close_with_server,
    cors_preflight, empty_response, header_text, json_response, read_request, request_origin,
    sse_message, sse_response,
};
use crate::session::{DEFAULT_BUFFER_LIMIT, Session};
use crate::skill::ServedSkill;

/// The identity of the client of a request, from its headers: the principal (spec/surfaces/mcp.md#webhook).
pub type Principal = Arc<dyn Fn(&HeaderMap) -> Option<String> + Send + Sync>;

#[derive(Clone)]
pub struct McpOptions {
    pub name: String,
    pub version: String,
    /// Guidance for a model about the whole server. The default is the description of the application.
    pub instructions: Option<String>,
    /// Serve the tools as text only (spec/surfaces/mcp.md#tools): no tool has `outputSchema`, and a tool result gives
    /// a value only as its text content, with no `structuredContent`. The default is `false`.
    pub text_only: bool,
    /// The origins that can call the server. A request with no `Origin` header is accepted.
    pub allowed_origins: Vec<String>,
    pub cors: crate::remote::Cors,
    /// The target that the server serves. The default is `mcp`.
    pub target: String,
    /// The maximum size of a request body, in bytes. The default is 1 MiB.
    pub maximum_bytes: usize,
    /// The time with nothing sent on an `events/stream` response after which the server sends a heartbeat.
    pub heartbeat: Duration,
    /// The number of occurrences that each subscription keeps for a client that reads slowly. The default is 256.
    pub buffer_limit: usize,
    /// Serve the `initialize` handshake of revisions 2025-11-25 and 2025-06-18. The default is `true`.
    pub handshake: bool,
    pub poll: PollOptions,
    /// The identity of the client of a request. It is part of the key of a poll lease and of a webhook subscription.
    /// With no function, no request has an identity.
    pub principal: Option<Principal>,
    /// Webhook delivery. It is off when this member is `None`.
    pub webhooks: Option<WebhookOptions>,
    /// The Server Card at the URL of the server and `/server-card`. The default is `Some(ServerCard::default())`, a
    /// card with the default name and description. With `None`, the server serves no card, and a `GET` request to that
    /// URL gets 404.
    pub server_card: Option<ServerCard>,
    pub oauth: Option<OAuth>,
    /// Serve attachment handles in tool calls and `attachment://` URIs via `resources/read`.
    pub attachments: Option<McpAttachments>,
}

impl McpOptions {
    pub fn new(name: impl Into<String>, version: impl Into<String>) -> Self {
        McpOptions {
            name: name.into(),
            version: version.into(),
            instructions: None,
            text_only: false,
            allowed_origins: Vec::new(),
            cors: Default::default(),
            target: "mcp".into(),
            maximum_bytes: DEFAULT_MAXIMUM_BYTES,
            heartbeat: KEEPALIVE,
            buffer_limit: DEFAULT_BUFFER_LIMIT,
            handshake: true,
            poll: PollOptions::default(),
            principal: None,
            webhooks: None,
            server_card: Some(ServerCard::default()),
            oauth: None,
            attachments: None,
        }
    }
}

struct Inner<C> {
    app: Arc<Application<C>>,
    context: Contexts<C>,
    options: McpOptions,
    instructions: Option<String>,
    skills: Vec<Arc<ServedSkill>>,
    leases: Arc<PollLeases>,
    webhooks: Option<Arc<Webhooks>>,
    card: Option<Card>,
    oauth: Option<Discovery>,
}

/// The MCP server of an application through HTTP. Each request has its own session. [`McpSurface::close`] ends the
/// poll leases and the webhook subscriptions.
pub struct McpSurface<C> {
    inner: Arc<Inner<C>>,
    principal: Option<crate::remote::ContextIdentity<C>>,
    on_response: Option<ResponseHook<C>>,
}

impl<C> Clone for McpSurface<C> {
    fn clone(&self) -> Self {
        McpSurface {
            inner: self.inner.clone(),
            principal: self.principal.clone(),
            on_response: self.on_response.clone(),
        }
    }
}

struct Message {
    id: Option<Value>,
    method: Option<String>,
    params: Map<String, Value>,
    meta_version: Option<Value>,
}

fn read_message(body: &Value) -> Message {
    let params = body
        .get("params")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let meta_version = params
        .get("_meta")
        .and_then(|meta| meta.get(PROTOCOL_VERSION_KEY))
        .cloned();
    Message {
        id: body
            .as_object()
            .and_then(|object| object.get("id"))
            .map(|id| {
                if id.is_string() || id.is_number() {
                    id.clone()
                } else {
                    Value::Null
                }
            }),
        method: body
            .get("method")
            .and_then(Value::as_str)
            .map(str::to_owned),
        params,
        meta_version,
    }
}

impl<C: Send + Sync + 'static> McpSurface<C> {
    /// A surface whose requests share one context.
    ///
    /// # Panics
    ///
    /// If the options are not valid: a given Server Card name that does not have the reverse-DNS form, a given
    /// description that does not have 1 to 100 characters, a given URL that is not an absolute `http` or `https` URL
    /// with a host, a version that is a range or is longer than 255 characters with the Server Card on, a webhook
    /// signing key that is not a private Ed25519 JWK, two signing keys with the same `kid`, an egress range that is not
    /// CIDR text, signing keys or egress ranges with the Server Card off, or a skill of `options.target` that has no
    /// files or breaks the rules of `spec/surfaces/mcp.md#skills`.
    pub fn new(app: Arc<Application<C>>, context: Arc<C>, options: McpOptions) -> Self {
        Self::with_contexts(app, Contexts::Shared(context), options)
    }

    /// A surface that makes a context for each request that passes the screening, from the head of the request: for
    /// example the caller, from a token in a header. A [`Refusal`] answers the request instead. A poll lease or a
    /// webhook subscription keeps the context of the request that started it, until it ends.
    ///
    /// # Panics
    ///
    /// If the options are not valid, as for [`McpSurface::new`].
    pub fn with_request_context<Make, Made>(
        app: Arc<Application<C>>,
        make: Make,
        options: McpOptions,
    ) -> Self
    where
        Make: Fn(&http::request::Parts) -> Made + Send + Sync + 'static,
        Made: std::future::Future<Output = Result<C, Refusal>> + Send + 'static,
    {
        Self::with_contexts(app, Contexts::per_request(make), options)
    }

    fn with_contexts(
        app: Arc<Application<C>>,
        context: Contexts<C>,
        mut options: McpOptions,
    ) -> Self {
        let oauth = options.oauth.as_ref().map(|config| {
            if let Some(card) = options.server_card.as_mut() {
                assert!(
                    card.url.as_ref().is_none_or(|url| url == &config.resource),
                    "the Server Card URL must match the OAuth resource"
                );
                card.url = Some(config.resource.clone());
            }
            Discovery::new(config, &app.target_catalog(&options.target))
        });
        let skills = app
            .resolve_skills(&options.target)
            .unwrap_or_else(|error| panic!("{error}"));
        let instructions = options
            .instructions
            .clone()
            .or_else(|| app.description().map(str::to_owned));
        let leases = PollLeases::new(options.poll.clone());
        let publishes = options.webhooks.as_ref().is_some_and(|webhooks| {
            !webhooks.signing_keys.is_empty() || !webhooks.egress_ip_ranges.is_empty()
        });
        assert!(
            options.server_card.is_some() || !publishes,
            "webhook signing keys and egress ranges need a Server Card, because a receiver gets them only from the card: turn the Server Card on, or remove the signing keys and the egress ranges"
        );
        let webhooks = options.webhooks.clone().map(Webhooks::new);
        let card = options.server_card.as_ref().map(|card| {
            let server = CardServer {
                name: &options.name,
                version: &options.version,
                descriptions: [
                    app.description(),
                    options.instructions.as_deref(),
                    Some(&options.name),
                ],
                handshake: options.handshake,
            };
            Card::new(card, &server, webhooks.as_deref())
        });
        McpSurface {
            inner: Arc::new(Inner {
                app,
                context,
                options,
                instructions,
                skills,
                leases,
                webhooks,
                card,
                oauth,
            }),
            principal: None,
            on_response: None,
        }
    }

    pub fn principal_from_context(
        mut self,
        resolve: impl Fn(&C) -> Option<String> + Send + Sync + 'static,
    ) -> Self {
        self.principal = Some(Arc::new(resolve));
        self
    }

    /// Decorate response headers after execution and before the context drops.
    pub fn on_response<F>(mut self, hook: F) -> Self
    where
        F: Fn(&http::request::Parts, http::StatusCode, &C, &mut HeaderMap) + Send + Sync + 'static,
    {
        self.on_response = Some(Arc::new(hook));
        self
    }

    /// End the poll leases and the webhook subscriptions.
    pub async fn close(&self) {
        self.inner.leases.close();
        if let Some(webhooks) = &self.inner.webhooks {
            webhooks.close().await;
        }
    }

    fn open(&self, context: &Arc<C>, owner: Option<String>) -> OpenSession<C> {
        let inner = self.inner.clone();
        let context = context.clone();
        Arc::new(move || match &inner.options.attachments {
            Some(attachments) => Session::open_internal(
                &inner.app,
                &inner.options.target,
                context.clone(),
                inner.options.buffer_limit,
                attachments.store.clone(),
                Some(owner.clone().unwrap_or_else(|| "default".to_owned())),
                false,
            ),
            None => Session::with_buffer_limit(
                &inner.app,
                &inner.options.target,
                context.clone(),
                inner.options.buffer_limit,
            ),
        })
    }

    fn meta(&self) -> Value {
        server_info(&self.inner.options.name, &self.inner.options.version)
    }

    pub async fn handle(&self, request: Request<RequestBody>) -> Response<ResponseBody> {
        let options = &self.inner.options;
        if let Some(response) = self
            .inner
            .oauth
            .as_ref()
            .and_then(|oauth| oauth.serve(&request))
        {
            return response;
        }
        if Card::is_card_request(&request) {
            match &self.inner.card {
                Some(card) => return card.respond(&request),
                None if request.method() == Method::GET => return empty_response(404),
                None => {}
            }
        }
        if let Some(preflight) = cors_preflight(
            &request,
            &options.allowed_origins,
            MCP_CORS_ALLOW_METHODS,
            MCP_CORS_DEFAULT_ALLOW_HEADERS,
            &options.cors,
        ) {
            return preflight;
        }
        let origin = request_origin(request.headers());
        let mut response = self.handle_mcp(request).await;
        apply_cors_headers(
            &mut response,
            &origin,
            &options.allowed_origins,
            &options.cors,
        );
        response
    }

    async fn handle_mcp(&self, request: Request<RequestBody>) -> Response<ResponseBody> {
        let options = &self.inner.options;
        let rules = Rules {
            methods: &[Method::POST],
            allowed_origins: &options.allowed_origins,
            maximum_bytes: options.maximum_bytes,
        };
        let (parts, text) = match read_request(request, &rules).await {
            Ok(read) => read,
            Err(rejection) => return rejected(rejection),
        };
        let Ok(body) = serde_json::from_str::<Value>(&text) else {
            return rejected(Rejection::NotUtf8);
        };
        let context = match self.inner.context.open(&parts).await {
            Ok(context) => context,
            Err(refusal) => {
                let mut response = refusal.response();
                if response.status() == 401 {
                    if let Some(oauth) = &self.inner.oauth {
                        response.headers_mut().insert(
                            header::WWW_AUTHENTICATE,
                            oauth.challenge(header_text(&parts.headers, "mcp-name")),
                        );
                    }
                }
                return response;
            }
        };
        let mut response = self.handle_mcp_with_context(&parts, &body, &context).await;
        apply_response_hook(self.on_response.as_ref(), &parts, &context, &mut response);
        response
    }

    async fn handle_mcp_with_context(
        &self,
        parts: &http::request::Parts,
        body: &Value,
        context: &Arc<C>,
    ) -> Response<ResponseBody> {
        let options = &self.inner.options;
        let message = read_message(body);
        let header = header_text(&parts.headers, "mcp-protocol-version");
        let handshake = match header {
            None => message.meta_version.as_ref().and_then(Value::as_str) != Some(PROTOCOL_VERSION),
            Some(version) => HANDSHAKE_VERSIONS.contains(&version),
        };
        let principal = match &self.principal {
            Some(resolve) => resolve(context),
            None => options
                .principal
                .as_ref()
                .and_then(|principal| principal(&parts.headers)),
        };
        let owner = principal.clone().unwrap_or_else(|| "default".to_owned());
        if options.handshake && handshake {
            return self.handshake(message, context, &owner).await;
        }

        // Revision 2026-07-28: each request names its revision in a header, and repeats it in `_meta`.
        let id = message.id.clone().unwrap_or(Value::Null);
        let Some(version) = header else {
            return rpc(
                400,
                &id,
                Err(RpcError::new(
                    codes::HEADER_MISMATCH,
                    "MCP-Protocol-Version header is required",
                )),
            );
        };
        if version != PROTOCOL_VERSION {
            return rpc(
                400,
                &id,
                Err(
                    RpcError::new(-32022, format!("Unsupported protocol version {version}"))
                        .with_data(json!({ "supported": [PROTOCOL_VERSION] })),
                ),
            );
        }
        if message.id.is_none() {
            let mut answer = empty_response(200);
            answer.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            );
            return answer;
        }
        match &message.meta_version {
            None => {
                return rpc(
                    400,
                    &id,
                    Err(RpcError::invalid_params(
                        "Required request metadata is missing",
                    )),
                );
            }
            Some(meta) if meta.as_str() != Some(version) => {
                return rpc(
                    400,
                    &id,
                    Err(RpcError::new(
                        codes::HEADER_MISMATCH,
                        "MCP-Protocol-Version header does not match request metadata",
                    )),
                );
            }
            Some(_) => {}
        }

        let open = self.open(context, Some(owner.clone()));
        let session = open();
        let close = session.clone();
        let guard = OnDrop(move || close.close());
        let method = message.method.as_deref().unwrap_or_default();
        let schema = input_schema(&session, method, &message.params);
        if let Some(reason) =
            header_mismatch(&parts.headers, method, &message.params, schema.as_ref())
        {
            return rpc(400, &id, Err(RpcError::new(codes::HEADER_MISMATCH, reason)));
        }
        let complete = |result: Map<String, Value>, list: bool| {
            let mut answer = json!({ "_meta": self.meta(), "resultType": "complete" });
            if list {
                answer["ttlMs"] = json!(0);
                answer["cacheScope"] = json!("private");
            }
            answer
                .as_object_mut()
                .into_iter()
                .for_each(|object| object.extend(result.clone()));
            rpc(200, &id, Ok(answer))
        };
        let events = serves_events(&session);
        match method {
            "server/discover" => {
                let mut result = Map::new();
                result.insert("supportedVersions".into(), json!([PROTOCOL_VERSION]));
                result.insert(
                    "capabilities".into(),
                    capabilities(
                        &session,
                        &self.inner.skills,
                        false,
                        options.attachments.is_some(),
                    ),
                );
                if let Some(instructions) = &self.inner.instructions {
                    result.insert("instructions".into(), json!(instructions));
                }
                complete(result, true)
            }
            "tools/list" => complete(
                Map::from_iter([(
                    "tools".into(),
                    Value::Array(list_tools(&session, self.inner.options.text_only)),
                )]),
                true,
            ),
            "tools/call" => {
                match call_tool(
                    &session,
                    &message.params,
                    &CancellationToken::new(),
                    self.inner.options.text_only,
                )
                .await
                {
                    Ok(Value::Object(result)) => complete(result, false),
                    Ok(_) => rpc(
                        200,
                        &id,
                        Err(RpcError::new(codes::INTERNAL, "The server gave no result.")),
                    ),
                    Err(error) => rpc(200, &id, Err(error)),
                }
            }
            "events/list" if events => complete(
                Map::from_iter([(
                    "events".into(),
                    Value::Array(list_events(&session, self.inner.webhooks.is_some())),
                )]),
                true,
            ),
            "events/stream" if events && !id.is_null() => {
                close_with_server(parts, &session);
                let mut stream = match EventStream::start(
                    &session,
                    id.clone(),
                    &message.params,
                    self.meta(),
                    options.heartbeat,
                )
                .await
                {
                    Ok(stream) => stream,
                    Err(error) => return rpc(200, &id, Err(error)),
                };
                sse_response(async_stream(move |sender| async move {
                    let _guard = guard;
                    while let Some(messages) = stream.next().await {
                        let text: String = messages
                            .iter()
                            .map(|message| sse_message(None, None, &message.to_string()))
                            .collect();
                        if sender.send(text).await.is_err() {
                            return;
                        }
                    }
                }))
            }
            "events/poll" | "events/subscribe" | "events/unsubscribe" if events => {
                let open = self.open(&context, Some(owner.clone()));
                let answer = match (method, &self.inner.webhooks, &principal) {
                    ("events/poll", _, _) => {
                        self.inner
                            .leases
                            .poll(principal.as_deref(), &message.params, &open)
                            .await
                    }
                    (_, None, _) => Err(RpcError::unsupported_webhook()),
                    (_, Some(_), None) => Err(RpcError::new(codes::FORBIDDEN, "Forbidden")),
                    ("events/subscribe", Some(webhooks), Some(principal)) => {
                        webhooks.subscribe(principal, &message.params, &open).await
                    }
                    (_, Some(webhooks), Some(principal)) => {
                        webhooks.unsubscribe(principal, &message.params)
                    }
                };
                match answer {
                    Ok(result) => complete(result, false),
                    Err(error) => rpc(200, &id, Err(error)),
                }
            }
            "resources/read"
                if options.attachments.is_some()
                    && message
                        .params
                        .get("uri")
                        .and_then(Value::as_str)
                        .is_some_and(is_attachment_uri) =>
            {
                let uri = message
                    .params
                    .get("uri")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let attachments = options.attachments.as_ref().unwrap();
                match read_attachment_resource(
                    uri,
                    &attachments.store,
                    &owner,
                    attachments.maximum_read_bytes,
                )
                .await
                {
                    Ok(result) => complete(result, false),
                    Err(error) => rpc(200, &id, Err(error)),
                }
            }
            _ => match skills::answer(&self.inner.skills, method, &message.params) {
                Some(Ok(result)) => complete(result, true),
                Some(Err(error)) => rpc(200, &id, Err(error)),
                None if method == "resources/list" && options.attachments.is_some() => {
                    complete(Map::from_iter([("resources".into(), json!([]))]), true)
                }
                None => rpc(
                    404,
                    &id,
                    Err(RpcError::new(
                        codes::METHOD_NOT_FOUND,
                        format!("Method not found: {method}"),
                    )),
                ),
            },
        }
    }

    async fn handshake(
        &self,
        message: Message,
        context: &Arc<C>,
        owner: &str,
    ) -> Response<ResponseBody> {
        let Some(id) = message.id else {
            return empty_response(202);
        };
        let session = (self.open(context, Some(owner.to_owned())))();
        let _guard = OnDrop({
            let session = session.clone();
            move || session.close()
        });
        let answer = match message.method.as_deref().unwrap_or_default() {
            "initialize" => {
                let offered = message
                    .params
                    .get("protocolVersion")
                    .and_then(Value::as_str);
                let version = HANDSHAKE_VERSIONS
                    .iter()
                    .find(|each| Some(**each) == offered)
                    .unwrap_or(&HANDSHAKE_VERSIONS[0]);
                let mut result = json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": { "name": self.inner.options.name, "version": self.inner.options.version },
                });
                if let Some(instructions) = &self.inner.instructions {
                    result["instructions"] = json!(instructions);
                }
                Ok(result)
            }
            "ping" => Ok(json!({})),
            "tools/list" => {
                Ok(json!({ "tools": list_tools(&session, self.inner.options.text_only) }))
            }
            "tools/call" => {
                call_tool(
                    &session,
                    &message.params,
                    &CancellationToken::new(),
                    self.inner.options.text_only,
                )
                .await
            }
            "resources/list" if self.inner.options.attachments.is_some() => {
                Ok(json!({ "resources": [] }))
            }
            "resources/read"
                if self.inner.options.attachments.is_some()
                    && message
                        .params
                        .get("uri")
                        .and_then(Value::as_str)
                        .is_some_and(is_attachment_uri) =>
            {
                let uri = message
                    .params
                    .get("uri")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let attachments = self.inner.options.attachments.as_ref().unwrap();
                read_attachment_resource(
                    uri,
                    &attachments.store,
                    owner,
                    attachments.maximum_read_bytes,
                )
                .await
                .map(Value::Object)
            }
            method => Err(RpcError::new(
                codes::METHOD_NOT_FOUND,
                format!("Method not found: {method}"),
            )),
        };
        rpc(200, &id, answer)
    }
}

impl<C: Send + Sync + 'static> Handler for McpSurface<C> {
    fn handle(&self, request: Request<RequestBody>) -> BoxFuture<'static, Response<ResponseBody>> {
        let surface = self.clone();
        Box::pin(async move { McpSurface::handle(&surface, request).await })
    }
}

fn rpc(status: u16, id: &Value, answer: Result<Value, RpcError>) -> Response<ResponseBody> {
    json_response(status, &response(id, answer))
}

fn rejected(rejection: Rejection) -> Response<ResponseBody> {
    let status = rejection.status();
    let message = match rejection {
        Rejection::TooLarge => "The request body is too large.",
        _ => "The request body is not UTF-8 JSON.",
    };
    let mut answer = match rejection.rpc_code() {
        Some(code) => json_response(
            status,
            &response(&Value::Null, Err(RpcError::new(code, message))),
        ),
        None => empty_response(status),
    };
    answer
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if rejection == Rejection::Method {
        answer
            .headers_mut()
            .insert(header::ALLOW, HeaderValue::from_static("POST"));
    }
    answer
}
