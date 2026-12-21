//! The MCP surface (spec/surfaces/mcp.md): tools, events through the MCP events extension, and skills through the MCP
//! Skills extension. The HTTP and the stdio transports share this module.

mod card;
mod headers;
mod http;
mod oauth;
mod poll;
mod skills;
mod stdio;
mod webhook;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;

use crate::attachments::{
    AttachmentStore, is_text_attachment_media_type, parse_attachment_uri, read_all_bytes,
};
use crate::facts_generated::{
    MCP_ATTACHMENT_MAX_READ_BYTES, MCP_ATTACHMENT_SCHEME, MCP_RESOURCE_NOT_FOUND,
};
use crate::outcome::{CallFailure, Kind, Outcome};
use crate::schema::bundle;
use crate::session::{Session, SubscribeOptions, is_max_age_ms};
use crate::subscription::Occurrences;

/// Settings for MCP attachment support (`spec/surfaces/mcp.md#attachments`).
#[derive(Clone)]
pub struct McpAttachments {
    pub store: Arc<dyn AttachmentStore>,
    /// Maximum byte size served inline by `resources/read` for `attachment://` URIs. Defaults to 16 MiB.
    pub maximum_read_bytes: u64,
}

impl McpAttachments {
    pub fn new(store: Arc<dyn AttachmentStore>) -> Self {
        Self {
            store,
            maximum_read_bytes: MCP_ATTACHMENT_MAX_READ_BYTES,
        }
    }

    pub fn maximum_read_bytes(mut self, maximum_read_bytes: u64) -> Self {
        self.maximum_read_bytes = maximum_read_bytes;
        self
    }
}

impl std::fmt::Debug for McpAttachments {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("McpAttachments")
            .field("maximum_read_bytes", &self.maximum_read_bytes)
            .finish_non_exhaustive()
    }
}

pub(crate) fn is_attachment_uri(uri: &str) -> bool {
    uri.starts_with(&format!("{MCP_ATTACHMENT_SCHEME}://"))
}

pub(crate) async fn read_attachment_resource(
    uri: &str,
    store: &Arc<dyn AttachmentStore>,
    owner: &str,
    max_read_bytes: u64,
) -> RpcAnswer {
    let not_found = || RpcError::invalid_params(MCP_RESOURCE_NOT_FOUND.replace("{uri}", uri));
    let Some(handle) = parse_attachment_uri(uri) else {
        return Err(not_found());
    };
    let meta = store
        .head(handle, owner)
        .await
        .map_err(|error| RpcError::new(codes::INTERNAL, error.message))?
        .ok_or_else(not_found)?;
    if meta.size > max_read_bytes {
        return Err(RpcError::new(
            codes::RESOURCE_EXHAUSTED,
            format!(
                "Attachment size {} exceeds MCP inline read limit of {max_read_bytes} bytes.",
                meta.size
            ),
        )
        .with_data(json!({
            "limit": "attachmentBytes",
            "max": max_read_bytes,
            "size": meta.size,
        })));
    }
    let attachment = store
        .get(handle, owner)
        .await
        .map_err(|error| RpcError::new(codes::INTERNAL, error.message))?
        .ok_or_else(not_found)?;
    let bytes = read_all_bytes(attachment.body)
        .await
        .map_err(|error| RpcError::new(codes::INTERNAL, error.message))?;
    let actual_size = bytes.len() as u64;
    if actual_size > max_read_bytes {
        return Err(RpcError::new(
            codes::RESOURCE_EXHAUSTED,
            format!(
                "Attachment size {actual_size} exceeds MCP inline read limit of {max_read_bytes} bytes."
            ),
        )
        .with_data(json!({
            "limit": "attachmentBytes",
            "max": max_read_bytes,
            "size": actual_size,
        })));
    }
    let content = if is_text_attachment_media_type(&attachment.meta.media_type)
        && let Ok(text) = std::str::from_utf8(&bytes)
    {
        json!({ "uri": uri, "mimeType": attachment.meta.media_type, "text": text })
    } else {
        json!({ "uri": uri, "mimeType": attachment.meta.media_type, "blob": STANDARD.encode(&bytes) })
    };
    Ok(Map::from_iter([("contents".to_owned(), json!([content]))]))
}

pub use card::ServerCard;
pub use http::{McpOptions, McpSurface, Principal};
pub use oauth::OAuth;
pub use poll::PollOptions;
pub use stdio::{McpStdioOptions, run_stdio, serve_stdio};
pub use webhook::{Allow, WebhookOptions};

/// The revision of MCP that the surface serves.
pub const PROTOCOL_VERSION: &str = crate::facts_generated::MCP_PROTOCOL_VERSION;

/// The revisions with an `initialize` handshake that the surface serves, the latest first.
pub const HANDSHAKE_VERSIONS: [&str; 2] = ["2025-11-25", "2025-06-18"];

pub(crate) const PROTOCOL_VERSION_KEY: &str = crate::facts_generated::MCP_PROTOCOL_VERSION_KEY;
pub(crate) const SUBSCRIPTION_ID_KEY: &str = crate::facts_generated::MCP_SUBSCRIPTION_ID;
pub(crate) const SERVER_INFO_KEY: &str = "io.modelcontextprotocol/serverInfo";
pub(crate) const EVENTS_EXTENSION: &str = crate::facts_generated::MCP_EVENTS_EXTENSION;

pub(crate) mod codes {
    pub use crate::facts_generated::event_errors::*;
    pub const HEADER_MISMATCH: i64 = crate::facts_generated::MCP_HEADER_MISMATCH;
    pub const METHOD_NOT_FOUND: i64 = -32601;
    pub const UNKNOWN_TOOL: i64 = crate::facts_generated::MCP_UNKNOWN_TOOL;
}

#[derive(Clone, Debug)]
pub(crate) struct RpcError {
    pub(crate) code: i64,
    pub(crate) message: String,
    pub(crate) data: Option<Value>,
}

impl RpcError {
    pub(crate) fn new(code: i64, message: impl Into<String>) -> Self {
        RpcError {
            code,
            message: message.into(),
            data: None,
        }
    }

    pub(crate) fn with_data(mut self, data: Value) -> Self {
        self.data = Some(data);
        self
    }

    pub(crate) fn invalid_params(message: impl Into<String>) -> Self {
        RpcError::new(codes::INVALID_PARAMS, message)
    }

    pub(crate) fn to_json(&self) -> Value {
        let mut error = json!({ "code": self.code, "message": self.message });
        if let Some(data) = &self.data {
            error["data"] = data.clone();
        }
        error
    }

    pub(crate) fn unsupported_webhook() -> Self {
        RpcError::new(codes::UNSUPPORTED, "Unsupported")
            .with_data(json!({ "feature": "deliveryMode", "value": "webhook" }))
    }
}

pub(crate) type RpcAnswer = Result<Map<String, Value>, RpcError>;

pub(crate) fn response(id: &Value, answer: Result<Value, RpcError>) -> Value {
    match answer {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err(error) => json!({ "jsonrpc": "2.0", "id": id, "error": error.to_json() }),
    }
}

pub(crate) fn server_info(name: &str, version: &str) -> Value {
    json!({ SERVER_INFO_KEY: { "name": name, "version": version } })
}

pub(crate) type OpenSession<C> = Arc<dyn Fn() -> Session<C> + Send + Sync>;

pub(crate) type KeyGates<L> = Mutex<HashMap<String, Gate<L>>>;

pub(crate) struct Gate<L> {
    lock: Arc<L>,
    holders: usize,
}

pub(crate) struct KeyGate<'a, L> {
    gates: &'a KeyGates<L>,
    key: String,
    pub(crate) lock: Arc<L>,
}

impl<'a, L: Default> KeyGate<'a, L> {
    pub(crate) fn enter(gates: &'a KeyGates<L>, key: &str) -> Self {
        let mut gates_by_key = lock_gates(gates);
        let gate = gates_by_key.entry(key.to_owned()).or_insert_with(|| Gate {
            lock: Arc::default(),
            holders: 0,
        });
        gate.holders += 1;
        KeyGate {
            gates,
            key: key.to_owned(),
            lock: gate.lock.clone(),
        }
    }
}

impl<L> Drop for KeyGate<'_, L> {
    fn drop(&mut self) {
        let mut gates = lock_gates(self.gates);
        if let Some(gate) = gates.get_mut(&self.key) {
            gate.holders -= 1;
            if gate.holders == 0 {
                gates.remove(&self.key);
            }
        }
    }
}

fn lock_gates<L>(gates: &KeyGates<L>) -> std::sync::MutexGuard<'_, HashMap<String, Gate<L>>> {
    gates
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The MCP tool name of a capability id: each `.` becomes `_` (spec/surfaces/mcp.md#tools).
pub fn tool_name(id: &str) -> String {
    id.replace('.', "_")
}

fn capability_id_by_tool_name<C: Send + Sync + 'static>(
    session: &Session<C>,
    name: &str,
) -> Option<String> {
    if name.contains('.') || !name.contains('_') {
        return None;
    }
    let id = name.replace('_', ".");
    session.availability(&id).map(|_| id)
}

pub(crate) fn list_tools<C: Send + Sync + 'static>(
    session: &Session<C>,
    text_only: bool,
) -> Vec<Value> {
    let empty = Map::new();
    let catalog = session.catalog();
    let types = catalog
        .get("$defs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    session
        .capability_ids()
        .iter()
        .filter(|id| {
            session
                .availability(id)
                .is_some_and(|availability| availability.is_available())
        })
        .filter_map(|id| {
            let capability = catalog.get("capabilities")?.get(id.as_str())?;
            let mut tool = json!({
                "name": tool_name(id),
                "description": capability.get("description").cloned().unwrap_or(Value::Null),
                "inputSchema": tool_input_schema(capability, types),
            });
            if !text_only
                && let Some(output) = capability.get("output").map(|output| bundle(output, types))
                && output.get("type") == Some(&json!("object"))
            {
                tool["outputSchema"] = output;
            }
            let mut annotations =
                json!({ "readOnlyHint": capability.get("readOnly") == Some(&json!(true)) });
            for (member, hint) in [
                ("destructive", "destructiveHint"),
                ("idempotent", "idempotentHint"),
            ] {
                if let Some(value) = capability.get(member) {
                    annotations[hint] = value.clone();
                }
            }
            tool["annotations"] = annotations;
            Some(tool)
        })
        .collect()
}

fn tool_input_schema(capability: &Value, types: &Map<String, Value>) -> Value {
    let object = json!({ "type": "object" });
    bundle(capability.get("input").unwrap_or(&object), types)
}

pub(crate) fn input_schema<C: Send + Sync + 'static>(
    session: &Session<C>,
    method: &str,
    params: &Map<String, Value>,
) -> Option<Value> {
    let name = params.get("name").and_then(Value::as_str)?;
    let catalog = session.catalog();
    let empty = Map::new();
    let types = catalog
        .get("$defs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    if method == "tools/call" {
        let id = capability_id_by_tool_name(session, name)?;
        if !session
            .availability(&id)
            .is_some_and(|availability| availability.is_available())
        {
            return None;
        }
        let capability = catalog.get("capabilities")?.get(&id)?;
        return Some(tool_input_schema(capability, types));
    }
    if !method.starts_with("events/") || !serves_events(session) {
        return None;
    }
    let input = catalog.get("events")?.get(name)?.get("input")?;
    Some(bundle(input, types))
}

fn tool_result(outcome: &Outcome, structured: bool) -> Value {
    let text = |value: &Value| json!([{ "type": "text", "text": value.to_string() }]);
    match outcome {
        Outcome::CallFailure(failure) => {
            json!({ "content": text(&failure.to_json()), "isError": true })
        }
        Outcome::Failure(error) => {
            json!({ "content": text(&json!({ "ok": false, "error": error })), "isError": true })
        }
        Outcome::Value(value) | Outcome::Negative(value) => {
            let mut result = json!({ "content": text(value) });
            if structured {
                result["structuredContent"] = value.clone();
            }
            if outcome.is_negative() {
                result["isError"] = Value::Bool(true);
            }
            result
        }
    }
}

#[test]
fn verdict_cases() {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Case {
        negative: bool,
        exit_code: i32,
        is_error: bool,
    }
    let cases: Vec<Case> =
        serde_json::from_str(include_str!("../../../../test-support/verdict.json")).unwrap();
    for case in cases {
        let outcome = Outcome::reported(json!({"errors": 1}), case.negative);
        assert_eq!(crate::cli::value_exit_code(&outcome), case.exit_code);
        assert_eq!(
            tool_result(&outcome, false)["isError"] == true,
            case.is_error
        );
    }
}

pub(crate) async fn call_tool<C: Send + Sync + 'static>(
    session: &Session<C>,
    params: &Map<String, Value>,
    cancel: &CancellationToken,
    text_only: bool,
) -> Result<Value, RpcError> {
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let Some(id) = capability_id_by_tool_name(session, name) else {
        return Err(RpcError::new(
            codes::UNKNOWN_TOOL,
            format!("Tool '{name}' not found"),
        ));
    };
    if !session
        .availability(&id)
        .is_some_and(|availability| availability.is_available())
    {
        return Err(RpcError::new(
            codes::UNKNOWN_TOOL,
            format!("Tool '{name}' not found"),
        ));
    }
    let input = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let outcome = session.invoke(&id, input, cancel).await;
    let catalog = session.catalog();
    let empty = Map::new();
    let types = catalog["$defs"].as_object().unwrap_or(&empty);
    let output = &catalog["capabilities"][&id]["output"];
    let structured = !text_only && bundle(output, types)["type"] == "object";
    Ok(tool_result(&outcome, structured))
}

pub(crate) fn serves_events<C: Send + Sync + 'static>(session: &Session<C>) -> bool {
    !session.event_ids().is_empty()
}

pub(crate) fn capabilities<C: Send + Sync + 'static>(
    session: &Session<C>,
    skills: &[Arc<crate::skill::ServedSkill>],
    list_changed: bool,
    attachments: bool,
) -> Value {
    let mut capabilities = json!({ "tools": { "listChanged": list_changed } });
    if serves_events(session) {
        capabilities["extensions"] = json!({ EVENTS_EXTENSION: {} });
    }
    if skills::serves_skills(skills) {
        skills::add_capabilities(&mut capabilities);
    }
    if attachments {
        capabilities["resources"] = json!({});
    }
    capabilities
}

pub(crate) fn list_events<C: Send + Sync + 'static>(
    session: &Session<C>,
    webhook: bool,
) -> Vec<Value> {
    let empty = Map::new();
    let catalog = session.catalog();
    let types = catalog
        .get("$defs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let object = json!({ "type": "object" });
    session
        .event_ids()
        .iter()
        .filter_map(|id| {
            let event = catalog.get("events")?.get(id.as_str())?;
            Some(json!({
                "name": id,
                "description": event.get("description").cloned().unwrap_or(Value::Null),
                "delivery": if webhook { json!(["push", "poll", "webhook"]) } else { json!(["push", "poll"]) },
                "inputSchema": event.get("input").map_or_else(|| object.clone(), |input| bundle(input, types)),
                "payloadSchema": event.get("payload").map_or_else(|| object.clone(), |payload| bundle(payload, types)),
            }))
        })
        .collect()
}

pub(crate) struct SubscriptionParams {
    pub(crate) name: String,
    pub(crate) input: Value,
    pub(crate) cursor: Option<String>,
    pub(crate) max_age_ms: MaxAge,
}

pub(crate) enum MaxAge {
    Absent,
    Valid(u64),
    Invalid,
}

impl MaxAge {
    fn read(value: Option<&Value>) -> Self {
        match value {
            None | Some(Value::Null) => MaxAge::Absent,
            Some(Value::Number(number)) => match number.as_f64() {
                Some(ms) if is_max_age_ms(ms) => MaxAge::Valid(ms as u64),
                _ => MaxAge::Invalid,
            },
            Some(_) => MaxAge::Invalid,
        }
    }

    pub(crate) fn is_invalid(&self) -> bool {
        matches!(self, MaxAge::Invalid)
    }

    pub(crate) fn subscribe_option(&self) -> Option<f64> {
        match self {
            MaxAge::Absent => None,
            MaxAge::Valid(ms) => Some(*ms as f64),
            MaxAge::Invalid => Some(f64::NAN),
        }
    }
}

pub(crate) fn subscription_params(
    params: &Map<String, Value>,
) -> Result<SubscriptionParams, RpcError> {
    let cursor = match params.get("cursor") {
        None | Some(Value::Null) => None,
        Some(Value::String(cursor)) => Some(cursor.clone()),
        Some(_) => return Err(RpcError::invalid_params("cursor must be a string or null.")),
    };
    let max_age_ms = MaxAge::read(params.get("maxAgeMs"));
    Ok(SubscriptionParams {
        name: params
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        input: params
            .get("arguments")
            .cloned()
            .unwrap_or_else(|| json!({})),
        cursor,
        max_age_ms,
    })
}

pub(crate) fn heartbeat_grant(
    params: &Map<String, Value>,
    deployment: Duration,
) -> Result<Duration, RpcError> {
    use crate::facts_generated::{MCP_HEARTBEAT_MAX_MS, MCP_HEARTBEAT_MIN_MS};
    const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
    match params.get("heartbeatMs") {
        None | Some(Value::Null) => Ok(deployment),
        Some(Value::Number(number)) => match number.as_f64() {
            Some(ms) if ms >= 1.0 && ms.fract() == 0.0 && ms <= MAX_SAFE_INTEGER => {
                Ok(Duration::from_millis(
                    (ms as u64).clamp(MCP_HEARTBEAT_MIN_MS, MCP_HEARTBEAT_MAX_MS),
                ))
            }
            _ => Err(RpcError::invalid_params(
                "heartbeatMs must be a positive integer or null.",
            )),
        },
        Some(_) => Err(RpcError::invalid_params(
            "heartbeatMs must be a positive integer or null.",
        )),
    }
}

pub(crate) fn subscribe_error(failure: &CallFailure) -> RpcError {
    let retry_data = |kind: &str| match failure.effective_retry_after_seconds() {
        Some(seconds) => json!({ "kind": kind, "retryAfterSeconds": seconds }),
        None => json!({ "kind": kind }),
    };
    match failure.kind {
        Kind::UnknownCapability => RpcError::new(codes::NOT_FOUND, failure.message.clone())
            .with_data(json!({ "kind": "event" })),
        Kind::Unauthenticated => RpcError::new(codes::FORBIDDEN, failure.message.clone())
            .with_data(json!({ "kind": "unauthenticated" })),
        Kind::Forbidden => RpcError::new(codes::FORBIDDEN, failure.message.clone())
            .with_data(json!({ "kind": "forbidden" })),
        Kind::RateLimited => RpcError::new(codes::RESOURCE_EXHAUSTED, failure.message.clone())
            .with_data(retry_data("rate-limited")),
        Kind::Unavailable => RpcError::new(codes::INTERNAL, failure.message.clone())
            .with_data(retry_data("unavailable")),
        Kind::InvalidInput => RpcError::invalid_params(failure.message.clone()),
        _ => RpcError::new(codes::INTERNAL, failure.message.clone()),
    }
}

pub(crate) struct EventStream {
    occurrences: Occurrences,
    id: Value,
    result_meta: Value,
    heartbeat: Duration,
    state: StreamState,
    last_cursor: Option<String>,
}

enum StreamState {
    Start,
    Open,
    Ended,
}

impl EventStream {
    pub(crate) async fn start<C: Send + Sync + 'static>(
        session: &Session<C>,
        id: Value,
        params: &Map<String, Value>,
        result_meta: Value,
        default_heartbeat: Duration,
    ) -> Result<Self, RpcError> {
        let read = subscription_params(params)?;
        let heartbeat = heartbeat_grant(params, default_heartbeat)?;
        let occurrences = session
            .open_subscription(
                &read.name,
                read.input,
                SubscribeOptions {
                    cursor: read.cursor,
                    max_age_ms: read.max_age_ms.subscribe_option(),
                    cancel: CancellationToken::new(),
                },
            )
            .await
            .map_err(|failure| subscribe_error(&failure))?;
        Ok(EventStream {
            occurrences,
            id,
            result_meta,
            heartbeat,
            state: StreamState::Start,
            last_cursor: None,
        })
    }

    fn heartbeat_ms(&self) -> u64 {
        u64::try_from(self.heartbeat.as_millis()).unwrap_or(u64::MAX)
    }

    fn notification(&self, method: &str, mut members: Value) -> Value {
        members["_meta"] = json!({ SUBSCRIPTION_ID_KEY: self.id });
        json!({ "jsonrpc": "2.0", "method": format!("notifications/events/{method}"), "params": members })
    }

    fn result(&self) -> Value {
        let mut meta = self.result_meta.clone();
        meta[SUBSCRIPTION_ID_KEY] = self.id.clone();
        json!({ "jsonrpc": "2.0", "id": self.id, "result": { "resultType": "complete", "_meta": meta } })
    }

    pub(crate) async fn next(&mut self) -> Option<Vec<Value>> {
        match self.state {
            StreamState::Ended => return None,
            StreamState::Start => {
                self.state = StreamState::Open;
                let active = json!({ "truncated": false, "heartbeatMs": self.heartbeat_ms() });
                return Some(vec![self.notification("active", active)]);
            }
            StreamState::Open => {}
        }
        let next = match tokio::time::timeout(self.heartbeat, self.occurrences.next()).await {
            Err(_) => {
                return Some(vec![
                    self.notification("heartbeat", json!({ "cursor": self.last_cursor })),
                ]);
            }
            Ok(next) => next,
        };
        match next {
            None => {
                self.state = StreamState::Ended;
                Some(vec![self.result()])
            }
            Some(Err(failure)) => {
                self.state = StreamState::Ended;
                let terminated = self.notification(
                    "terminated",
                    json!({ "error": { "code": codes::INTERNAL, "message": failure.message } }),
                );
                Some(vec![terminated, self.result()])
            }
            Some(Ok(occurrence)) => {
                if let Some(cursor) = &occurrence.cursor {
                    self.last_cursor = Some(cursor.clone());
                }
                let mut params = occurrence.to_json_without_truncated();
                params["_meta"] = json!({ SUBSCRIPTION_ID_KEY: self.id });
                let event = json!({ "jsonrpc": "2.0", "method": "notifications/events/event", "params": params });
                if !occurrence.truncated {
                    return Some(vec![event]);
                }
                let mut active = json!({ "truncated": true, "heartbeatMs": self.heartbeat_ms() });
                if let Some(cursor) = &occurrence.cursor {
                    active["cursor"] = json!(cursor);
                }
                Some(vec![self.notification("active", active), event])
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn max_age_ms_is_absent_valid_or_invalid() {
        let read = |value: Value| MaxAge::read(Some(&value)).subscribe_option();
        assert_eq!(MaxAge::read(None).subscribe_option(), None);
        assert_eq!(read(Value::Null), None);
        assert_eq!(read(json!(5000)), Some(5000.0));
        for invalid in [json!(-1), json!(1.5), json!(1e300), json!("5000")] {
            assert!(
                MaxAge::read(Some(&invalid)).is_invalid(),
                "{invalid} is invalid"
            );
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_heartbeat_comes_when_the_stream_sent_nothing_for_the_interval_counted_from_the_last_message()
     {
        use crate::app::{App, Emitted, Event, NoPayload};
        use tokio::time::{Instant, advance};

        let (sender, receiver) = tokio::sync::mpsc::unbounded_channel::<()>();
        let receiver = Arc::new(Mutex::new(Some(receiver)));
        let app = App::new()
            .title("Test")
            .target("mcp", ["mcp"])
            .event(
                Event::new(
                    "test.signal",
                    "Give an occurrence for each signal of the test.",
                )
                .audience(["mcp"])
                .subscribe(move |(), _| {
                    let receiver = receiver.lock().ok().and_then(|mut taken| taken.take());
                    futures::stream::unfold(receiver, |receiver| async move {
                        let mut receiver = receiver?;
                        receiver.recv().await?;
                        Some((Ok(Emitted::new(NoPayload {})), Some(receiver)))
                    })
                }),
            )
            .build()
            .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"));
        let session = Session::open(&app, "mcp", Arc::new(()));
        let params = Map::from_iter([
            ("name".to_owned(), json!("test.signal")),
            ("heartbeatMs".to_owned(), json!(1000)),
        ]);
        let mut stream = EventStream::start(
            &session,
            json!(1),
            &params,
            json!({}),
            Duration::from_secs(15),
        )
        .await
        .unwrap_or_else(|error| panic!("the stream starts: {}", error.message));
        let method = |messages: Option<Vec<Value>>| {
            messages
                .and_then(|messages| messages.last().cloned())
                .and_then(|message| message.get("method").cloned())
        };

        assert_eq!(
            method(stream.next().await),
            Some(json!("notifications/events/active"))
        );
        let active = Instant::now();
        assert_eq!(
            method(stream.next().await),
            Some(json!("notifications/events/heartbeat"))
        );
        assert_eq!(active.elapsed(), Duration::from_millis(1000));

        let next = tokio::spawn(async move {
            let event = method(stream.next().await);
            let sent = Instant::now();
            let heartbeat = method(stream.next().await);
            (event, heartbeat, sent.elapsed())
        });
        tokio::task::yield_now().await;
        advance(Duration::from_millis(400)).await;
        let _ = sender.send(());
        let (event, heartbeat, silence) = next.await.unwrap_or_default();
        assert_eq!(event, Some(json!("notifications/events/event")));
        assert_eq!(heartbeat, Some(json!("notifications/events/heartbeat")));
        assert_eq!(silence, Duration::from_millis(1000));
    }

    #[test]
    fn heartbeat_grant_defaults_to_the_deployment_and_rejects_an_invalid_suggestion() {
        let deployment = Duration::from_millis(7_000);
        let grant = |value: Value| {
            let params = Map::from_iter([("heartbeatMs".to_owned(), value)]);
            heartbeat_grant(&params, deployment).map(|grant| grant.as_millis())
        };
        assert_eq!(
            heartbeat_grant(&Map::new(), deployment)
                .map(|grant| grant.as_millis())
                .ok(),
            Some(7_000)
        );
        assert_eq!(grant(Value::Null).ok(), Some(7_000));
        for invalid in [json!(-1), json!(1.5), json!("x")] {
            assert_eq!(
                grant(invalid.clone()).err().map(|error| error.code),
                Some(codes::INVALID_PARAMS),
                "{invalid} is invalid"
            );
        }
    }
}
