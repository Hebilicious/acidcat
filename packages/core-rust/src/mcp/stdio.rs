//! The MCP surface through standard input and standard output (spec/surfaces/mcp.md#stdio). The process is one
//! session. The server serves revision 2026-07-28, and the `initialize` handshake of revisions 2025-11-25 and
//! 2025-06-18.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Map, Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use super::poll::{PollLeases, PollOptions};
use super::skills;
use super::{
    EventStream, HANDSHAKE_VERSIONS, McpAttachments, OpenSession, PROTOCOL_VERSION,
    PROTOCOL_VERSION_KEY, RpcError, SUBSCRIPTION_ID_KEY, call_tool, capabilities, codes,
    is_attachment_uri, list_events, list_tools, read_attachment_resource, response, server_info,
    serves_events,
};
use crate::app::Application;
use crate::remote::KEEPALIVE;
use crate::session::{DEFAULT_BUFFER_LIMIT, Session};
use crate::skill::ServedSkill;

const OUTPUT_QUEUE: usize = 64;

#[derive(Clone, Debug)]
pub struct McpStdioOptions {
    pub name: String,
    pub version: String,
    /// Guidance for a model about the whole server. The default is the description of the application.
    pub instructions: Option<String>,
    /// Serve the tools as text only (spec/surfaces/mcp.md#tools): no tool has `outputSchema`, and a tool result gives
    /// a value only as its text content, with no `structuredContent`. The default is `false`.
    pub text_only: bool,
    /// The target that the server serves. The default is `mcp`.
    pub target: String,
    /// The time with nothing sent on an `events/stream` request after which the server sends a heartbeat.
    pub heartbeat: Duration,
    /// The number of occurrences that each subscription keeps for a client that reads slowly. The default is 256.
    pub buffer_limit: usize,
    /// The settings of poll delivery. Each lease has a session of its own. The leases have no identity, because the
    /// process serves one client.
    pub poll: PollOptions,
    /// Serve attachment handles in tool calls and `attachment://` URIs via `resources/read`.
    pub attachments: Option<McpAttachments>,
    /// Stops the server before the input ends, for example the token of the call of a capability that serves MCP. The
    /// default is a token that nothing cancels.
    pub cancel: CancellationToken,
}

impl McpStdioOptions {
    pub fn new(name: impl Into<String>, version: impl Into<String>) -> Self {
        McpStdioOptions {
            name: name.into(),
            version: version.into(),
            instructions: None,
            text_only: false,
            target: "mcp".into(),
            heartbeat: KEEPALIVE,
            buffer_limit: DEFAULT_BUFFER_LIMIT,
            poll: PollOptions::default(),
            attachments: None,
            cancel: CancellationToken::new(),
        }
    }
}

/// Serve the MCP server on the standard input and output of the process, until standard input ends or
/// [`McpStdioOptions::cancel`] is cancelled. The logs go to standard error. A read of standard input that is in progress
/// after a cancellation holds back the shutdown of the Tokio runtime, but not [`std::process::exit`].
///
/// # Panics
///
/// If a skill of `options.target` has no files or breaks the rules of `spec/surfaces/mcp.md#skills`.
pub async fn serve_stdio<C: Send + Sync + 'static>(
    app: Arc<Application<C>>,
    context: Arc<C>,
    options: McpStdioOptions,
) {
    run_stdio(
        app,
        context,
        options,
        tokio::io::stdin(),
        tokio::io::stdout(),
    )
    .await;
}

/// Serve the MCP server on the lines of `input` until the input ends or [`McpStdioOptions::cancel`] is cancelled. Then
/// the session closes: the calls in progress are cancelled, and the function returns when the last messages are written.
///
/// # Panics
///
/// If a skill of `options.target` has no files or breaks the rules of `spec/surfaces/mcp.md#skills`.
pub async fn run_stdio<C, R, W>(
    app: Arc<Application<C>>,
    context: Arc<C>,
    options: McpStdioOptions,
    input: R,
    mut output: W,
) where
    C: Send + Sync + 'static,
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin + Send + 'static,
{
    let skills = app
        .resolve_skills(&options.target)
        .unwrap_or_else(|error| panic!("{error}"));
    let (sender, mut lines) = mpsc::channel::<String>(OUTPUT_QUEUE);
    let writer = tokio::spawn(async move {
        while let Some(line) = lines.recv().await {
            if output.write_all(line.as_bytes()).await.is_err() || output.flush().await.is_err() {
                return;
            }
        }
    });
    let session = match &options.attachments {
        Some(attachments) => Session::open_internal(
            &app,
            &options.target,
            context.clone(),
            options.buffer_limit,
            attachments.store.clone(),
            None,
            true,
        ),
        None => {
            Session::with_buffer_limit(&app, &options.target, context.clone(), options.buffer_limit)
        }
    };
    let open: OpenSession<C> = {
        let (app, context, target, limit, attachments, owner) = (
            app.clone(),
            context.clone(),
            options.target.clone(),
            options.buffer_limit,
            options.attachments.clone(),
            session.attachment_owner().to_owned(),
        );
        Arc::new(move || match &attachments {
            Some(attachments) => Session::open_internal(
                &app,
                &target,
                context.clone(),
                limit,
                attachments.store.clone(),
                Some(owner.clone()),
                false,
            ),
            None => Session::with_buffer_limit(&app, &target, context.clone(), limit),
        })
    };
    let instructions = options
        .instructions
        .clone()
        .or_else(|| app.description().map(str::to_owned));
    let server = Arc::new(Server {
        listed: Mutex::new(available_ids(&session)),
        session,
        open,
        skills,
        leases: PollLeases::new(options.poll.clone()),
        instructions,
        options,
        sender,
        calls: Mutex::new(HashMap::new()),
        streams: Mutex::new(HashMap::new()),
        listens: Mutex::new(HashSet::new()),
        initialized: AtomicBool::new(false),
        tasks: TaskTracker::new(),
    });
    let mut changes = server.session.availability_changes();
    let announcing = server.clone();
    let announcer = tokio::spawn(async move {
        while changes.recv().await.is_some() {
            announcing.announce().await;
        }
    });

    let mut reader = BufReader::new(input);
    let mut line = Vec::new();
    loop {
        line.clear();
        let read = reader.read_until(b'\n', &mut line);
        match server.options.cancel.run_until_cancelled(read).await {
            None | Some(Ok(0) | Err(_)) => break,
            Some(Ok(_)) => server.receive(&String::from_utf8_lossy(&line)),
        }
    }

    server.leases.close();
    server
        .listens
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clear();
    for token in server
        .calls
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .values()
    {
        token.cancel();
    }
    server.session.close();
    server.session.close_attachments().await;
    announcer.abort();
    server.tasks.close();
    server.tasks.wait().await;
    drop(server);
    let _ = writer.await;
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn available_ids<C: Send + Sync + 'static>(session: &Session<C>) -> String {
    session
        .capability_ids()
        .iter()
        .filter(|id| {
            session
                .availability(id)
                .is_some_and(|availability| availability.is_available())
        })
        .cloned()
        .collect::<Vec<_>>()
        .join("\n")
}

struct Server<C> {
    session: Session<C>,
    open: OpenSession<C>,
    skills: Vec<Arc<ServedSkill>>,
    leases: Arc<PollLeases>,
    instructions: Option<String>,
    options: McpStdioOptions,
    sender: mpsc::Sender<String>,
    calls: Mutex<HashMap<String, CancellationToken>>,
    streams: Mutex<HashMap<String, CancellationToken>>,
    listens: Mutex<HashSet<String>>,
    initialized: AtomicBool,
    listed: Mutex<String>,
    tasks: TaskTracker,
}

impl<C: Send + Sync + 'static> Server<C> {
    async fn send(&self, message: &Value) {
        let _ = self.sender.send(format!("{message}\n")).await;
    }

    async fn answer(&self, id: &Value, answer: Result<Value, RpcError>) {
        self.send(&response(id, answer)).await;
    }

    fn reject(self: &Arc<Self>, error: RpcError) {
        let server = self.clone();
        self.tasks
            .spawn(async move { server.answer(&Value::Null, Err(error)).await });
    }

    fn receive(self: &Arc<Self>, line: &str) {
        if line.trim().is_empty() {
            return;
        }
        let Ok(body) = serde_json::from_str::<Value>(line) else {
            return self.reject(RpcError::new(-32700, "The line is not JSON."));
        };
        let Some(object) = body.as_object() else {
            let message = if body.is_array() {
                "JSON-RPC batches are not supported."
            } else {
                "A message must be a JSON object."
            };
            return self.reject(RpcError::new(-32600, message));
        };
        let id = object.get("id").map(|id| {
            if id.is_string() || id.is_number() {
                id.clone()
            } else {
                Value::Null
            }
        });
        let params = object
            .get("params")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let Some(method) = object
            .get("method")
            .and_then(Value::as_str)
            .map(str::to_owned)
        else {
            // A JSON-RPC response of the client. The server sends no requests, so it reads none.
            if id.is_none() {
                self.reject(RpcError::new(-32600, "A message must have a method."));
            }
            return;
        };
        let Some(id) = id else {
            return self.notification(&method, &params);
        };
        let token = CancellationToken::new();
        let registry = self.registry(&method).filter(|_| !id.is_null());
        if let Some(registry) = registry {
            lock(registry).insert(id.to_string(), token.clone());
        }
        let server = self.clone();
        self.tasks.spawn(async move {
            let key = id.to_string();
            server.request(id, &method, params, token).await;
            if let Some(registry) = server.registry(&method) {
                lock(registry).remove(&key);
            }
        });
    }

    fn registry(&self, method: &str) -> Option<&Mutex<HashMap<String, CancellationToken>>> {
        match method {
            "tools/call" => Some(&self.calls),
            "events/stream" => Some(&self.streams),
            _ => None,
        }
    }

    fn notification(&self, method: &str, params: &Map<String, Value>) {
        if method != "notifications/cancelled" {
            return;
        }
        let Some(request) = params
            .get("requestId")
            .filter(|id| id.is_string() || id.is_number())
        else {
            return;
        };
        let key = request.to_string();
        if let Some(token) = self
            .calls
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(&key)
        {
            token.cancel();
        }
        if let Some(token) = self
            .streams
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .get(&key)
        {
            token.cancel();
        }
        self.listens
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&key);
    }

    async fn request(
        self: &Arc<Self>,
        id: Value,
        method: &str,
        params: Map<String, Value>,
        token: CancellationToken,
    ) {
        let meta_version = params
            .get("_meta")
            .and_then(|meta| meta.get(PROTOCOL_VERSION_KEY))
            .cloned();
        let supported = json!([
            PROTOCOL_VERSION,
            HANDSHAKE_VERSIONS[0],
            HANDSHAKE_VERSIONS[1]
        ]);
        match method {
            "initialize" => return self.initialize(&id, &params).await,
            "ping" => return self.answer(&id, Ok(json!({}))).await,
            _ => {}
        }
        let modern = meta_version.is_some();
        if let Some(version) = &meta_version
            && version.as_str() != Some(PROTOCOL_VERSION)
        {
            let error = RpcError::new(-32022, format!("Unsupported protocol version {version}"))
                .with_data(json!({ "supported": supported }));
            return self.answer(&id, Err(error)).await;
        }
        let meta = server_info(&self.options.name, &self.options.version);
        let complete = |result: Value, list: bool| -> Value {
            if !modern {
                return result;
            }
            let mut answer = json!({ "_meta": meta, "resultType": "complete" });
            if list {
                answer["ttlMs"] = json!(0);
                answer["cacheScope"] = json!("private");
            }
            if let (Some(answer), Value::Object(result)) = (answer.as_object_mut(), result) {
                answer.extend(result);
            }
            answer
        };
        let session = &self.session;
        match method {
            "server/discover" => {
                let mut result = json!({
                    "supportedVersions": supported,
                    "capabilities": capabilities(
                        session,
                        &self.skills,
                        true,
                        self.options.attachments.is_some(),
                    ),
                });
                if let Some(instructions) = &self.instructions {
                    result["instructions"] = json!(instructions);
                }
                return self.answer(&id, Ok(complete(result, true))).await;
            }
            "subscriptions/listen" => return self.listen(&id, &params).await,
            "tools/list" => {
                return self
                    .answer(
                        &id,
                        Ok(complete(
                            json!({ "tools": list_tools(session, self.options.text_only) }),
                            true,
                        )),
                    )
                    .await;
            }
            "tools/call" => {
                let answer = call_tool(session, &params, &token, self.options.text_only).await;
                // The server does not answer a cancelled request.
                if !token.is_cancelled() {
                    self.answer(&id, answer.map(|result| complete(result, false)))
                        .await;
                }
                return;
            }
            _ => {}
        }
        // The events extension is only for revision 2026-07-28, and only when the target has events.
        if modern && serves_events(session) {
            match method {
                "events/list" => {
                    let events = json!({ "events": list_events(session, false) });
                    return self.answer(&id, Ok(complete(events, true))).await;
                }
                "events/poll" => {
                    let answer = self.leases.poll(None, &params, &self.open);
                    let answer = answer
                        .await
                        .map(|result| complete(Value::Object(result), false));
                    return self.answer(&id, answer).await;
                }
                "events/subscribe" | "events/unsubscribe" => {
                    return self.answer(&id, Err(RpcError::unsupported_webhook())).await;
                }
                "events/stream" if !id.is_null() => {
                    return self.stream(id, &params, meta.clone(), token).await;
                }
                _ => {}
            }
        }
        if method == "resources/read"
            && let Some(attachments) = &self.options.attachments
            && let Some(uri) = params.get("uri").and_then(Value::as_str)
            && is_attachment_uri(uri)
        {
            let answer = read_attachment_resource(
                uri,
                &attachments.store,
                session.attachment_owner(),
                attachments.maximum_read_bytes,
            )
            .await
            .map(|result| complete(Value::Object(result), false));
            return self.answer(&id, answer).await;
        }
        if modern && let Some(answer) = skills::answer(&self.skills, method, &params) {
            let answer = answer.map(|result| complete(Value::Object(result), true));
            return self.answer(&id, answer).await;
        }
        if method == "resources/list" && self.options.attachments.is_some() {
            return self
                .answer(&id, Ok(complete(json!({ "resources": [] }), true)))
                .await;
        }
        let error = RpcError::new(
            codes::METHOD_NOT_FOUND,
            format!("Method not found: {method}"),
        );
        self.answer(&id, Err(error)).await;
    }

    async fn stream(
        &self,
        id: Value,
        params: &Map<String, Value>,
        meta: Value,
        token: CancellationToken,
    ) {
        if token.is_cancelled() {
            return;
        }
        let started = EventStream::start(
            &self.session,
            id.clone(),
            params,
            meta,
            self.options.heartbeat,
        )
        .await;
        let mut stream = match started {
            Ok(stream) => stream,
            Err(error) => return self.answer(&id, Err(error)).await,
        };
        loop {
            let messages = tokio::select! {
                () = token.cancelled() => return,
                messages = stream.next() => messages,
            };
            let Some(messages) = messages else { return };
            for message in &messages {
                tokio::select! {
                    () = token.cancelled() => return,
                    () = self.send(message) => {}
                }
            }
        }
    }

    async fn initialize(&self, id: &Value, params: &Map<String, Value>) {
        let offered = params.get("protocolVersion").and_then(Value::as_str);
        let version = HANDSHAKE_VERSIONS
            .iter()
            .find(|each| Some(**each) == offered)
            .unwrap_or(&HANDSHAKE_VERSIONS[0]);
        let mut result = json!({
            "protocolVersion": version,
            "capabilities": { "tools": { "listChanged": true } },
            "serverInfo": { "name": self.options.name, "version": self.options.version },
        });
        if let Some(instructions) = &self.instructions {
            result["instructions"] = json!(instructions);
        }
        self.answer(id, Ok(result)).await;
        self.initialized.store(true, Ordering::SeqCst);
    }

    /// A `subscriptions/listen` request of MCP revision 2026-07-28 stays open until the client cancels it or standard
    /// input ends, so the server never answers it.
    async fn listen(&self, id: &Value, params: &Map<String, Value>) {
        let tools = params
            .get("notifications")
            .and_then(|wanted| wanted.get("toolsListChanged"))
            == Some(&json!(true))
            && !id.is_null();
        self.send(&json!({
            "jsonrpc": "2.0",
            "method": "notifications/subscriptions/acknowledged",
            "params": { "_meta": { SUBSCRIPTION_ID_KEY: id }, "notifications": if tools { json!({ "toolsListChanged": true }) } else { json!({}) } },
        }))
        .await;
        if tools {
            self.listens
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .insert(id.to_string());
        }
    }

    async fn announce(&self) {
        let next = available_ids(&self.session);
        {
            let mut listed = self
                .listed
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if *listed == next {
                return;
            }
            *listed = next;
        }
        if self.initialized.load(Ordering::SeqCst) {
            self.send(&json!({ "jsonrpc": "2.0", "method": "notifications/tools/list_changed", "params": {} }))
                .await;
        }
        let listens: Vec<String> = self
            .listens
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .iter()
            .cloned()
            .collect();
        for id in listens {
            let id: Value = serde_json::from_str(&id).unwrap_or(Value::Null);
            self.send(&json!({ "jsonrpc": "2.0", "method": "notifications/tools/list_changed", "params": { "_meta": { SUBSCRIPTION_ID_KEY: id } } }))
                .await;
        }
    }
}
