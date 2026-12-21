use std::collections::HashMap;
use std::ops::ControlFlow;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use acid_cat_core::SubscribeOptions;
use acid_cat_core::capnp::{
    CapnpMode, Client as CapnpClient, DialOptions, ServeOptions as CapnpServeOptions,
    Served as CapnpServed, Server as CapnpServer, ServerOptions as CapnpServerOptions,
    dial as dial_capnp, serve as serve_capnp,
};
use acid_cat_core::http::{HttpOptions, HttpSurface};
use acid_cat_core::mcp::{McpOptions, McpSurface};
use acid_cat_core::remote::{Handler, Served, serve};
use bytes::Bytes;
use ephyra::{BoxGen, GenExt, Source};
use futures::{SinkExt, StreamExt};
use http::{HeaderValue, Method, Request, header};
use http_body_util::{BodyExt, Full};
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use serde_json::{Value, json};
use tokio::sync::oneshot;
use tokio_tungstenite::tungstenite::Message as WsMessage;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::workers::everystate_check;
use crate::{fixture::Fixture, fixture_app};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Transport {
    Http,
    Mcp,
    Capnp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventMode {
    Sse,
    WebSocket,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GuardKind {
    Unauthenticated,
    Forbidden,
    RateLimited,
}

impl GuardKind {
    fn as_str(self) -> &'static str {
        match self {
            GuardKind::Unauthenticated => "unauthenticated",
            GuardKind::Forbidden => "forbidden",
            GuardKind::RateLimited => "rate-limited",
        }
    }

    fn input(self) -> Value {
        match self {
            GuardKind::RateLimited => json!({ "kind": self.as_str(), "retryAfterSeconds": 42 }),
            _ => json!({ "kind": self.as_str() }),
        }
    }

    fn rank(self) -> u64 {
        match self {
            GuardKind::Unauthenticated => 0,
            GuardKind::Forbidden => 1,
            GuardKind::RateLimited => 2,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ScheduleAction {
    Echo { text: String },
    Refuse,
    Crash,
    Guard { kind: GuardKind },
    State,
    InvalidEcho,
    Hold { slot: u8 },
    Release { slot: u8 },
    CancelCall { slot: u8 },
    Watch { slot: u8, mode: EventMode },
    Signal { slot: u8, value: String },
    CancelSub { slot: u8 },
    Ticks { count: u8, mode: EventMode },
    Broken { mode: EventMode },
    GuardedSub { kind: GuardKind, mode: EventMode },
    PollOpen { slot: u8 },
    PollSignal { slot: u8, value: String },
    PollRead { slot: u8 },
    PollTicks { count: u8 },
    PollBroken,
    PollFailStart { kind: GuardKind },
    Close,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Schedule {
    pub actions: Vec<ScheduleAction>,
}

pub fn action_size(action: &ScheduleAction) -> u64 {
    match action {
        ScheduleAction::Refuse => 1,
        ScheduleAction::Crash => 2,
        ScheduleAction::InvalidEcho => 3,
        ScheduleAction::State => 3,
        ScheduleAction::Close => 4,
        ScheduleAction::Guard { kind } => 4 + kind.rank(),
        ScheduleAction::Echo { text } => 5 + text.len() as u64,
        ScheduleAction::Hold { slot }
        | ScheduleAction::Release { slot }
        | ScheduleAction::CancelCall { slot } => 6 + u64::from(*slot),
        ScheduleAction::Watch { slot, mode } => {
            8 + u64::from(*slot) + u64::from(*mode == EventMode::WebSocket)
        }
        ScheduleAction::Signal { slot, value } => 8 + u64::from(*slot) + value.len() as u64,
        ScheduleAction::CancelSub { slot } => 7 + u64::from(*slot),
        ScheduleAction::Ticks { count, mode } => {
            7 + u64::from(*count) + u64::from(*mode == EventMode::WebSocket)
        }
        ScheduleAction::Broken { mode } => 7 + u64::from(*mode == EventMode::WebSocket),
        ScheduleAction::GuardedSub { kind, mode } => {
            7 + kind.rank() + u64::from(*mode == EventMode::WebSocket)
        }
        ScheduleAction::PollOpen { slot } | ScheduleAction::PollRead { slot } => {
            6 + u64::from(*slot)
        }
        ScheduleAction::PollSignal { slot, value } => 8 + u64::from(*slot) + value.len() as u64,
        ScheduleAction::PollTicks { count } => 7 + u64::from(*count),
        ScheduleAction::PollBroken => 5,
        ScheduleAction::PollFailStart { kind } => 5 + kind.rank(),
    }
}

pub fn schedule_size(schedule: &Schedule) -> u64 {
    schedule.actions.iter().map(|a| 2 + action_size(a)).sum()
}

pub fn is_valid_schedule(schedule: &Schedule) -> bool {
    !schedule.actions.is_empty()
        && schedule.actions.len() <= 10
        && schedule.actions.iter().all(|action| match action {
            ScheduleAction::Echo { text } => text.len() <= 24,
            ScheduleAction::Signal { slot, value } | ScheduleAction::PollSignal { slot, value } => {
                *slot < 4 && value.len() <= 24
            }
            ScheduleAction::Hold { slot }
            | ScheduleAction::Release { slot }
            | ScheduleAction::CancelCall { slot }
            | ScheduleAction::Watch { slot, .. }
            | ScheduleAction::CancelSub { slot }
            | ScheduleAction::PollOpen { slot }
            | ScheduleAction::PollRead { slot } => *slot < 4,
            ScheduleAction::Ticks { count, .. } | ScheduleAction::PollTicks { count } => {
                *count <= 5
            }
            ScheduleAction::Refuse
            | ScheduleAction::Crash
            | ScheduleAction::Guard { .. }
            | ScheduleAction::State
            | ScheduleAction::InvalidEcho
            | ScheduleAction::Broken { .. }
            | ScheduleAction::GuardedSub { .. }
            | ScheduleAction::PollBroken
            | ScheduleAction::PollFailStart { .. }
            | ScheduleAction::Close => true,
        })
}

const TEXTS: &[&str] = &["alpha", "beta", "hello", "", "x-1", "café"];

fn gen_guard_kind(g: &mut Source) -> GuardKind {
    match g.int(0u8..=2) {
        0 => GuardKind::Unauthenticated,
        1 => GuardKind::Forbidden,
        _ => GuardKind::RateLimited,
    }
}

fn gen_mode(g: &mut Source) -> EventMode {
    if g.bool_with(0.45) {
        EventMode::WebSocket
    } else {
        EventMode::Sse
    }
}

fn gen_action(g: &mut Source) -> ScheduleAction {
    match g.int(0u8..=99) {
        0..=7 => ScheduleAction::Echo {
            text: TEXTS[g.index(TEXTS.len())].to_owned(),
        },
        8..=10 => ScheduleAction::Refuse,
        11..=13 => ScheduleAction::Crash,
        14..=17 => ScheduleAction::Guard {
            kind: gen_guard_kind(g),
        },
        18..=20 => ScheduleAction::State,
        21..=26 => ScheduleAction::InvalidEcho,
        27..=44 => ScheduleAction::Hold {
            slot: g.int(0u8..=2),
        },
        45..=54 => ScheduleAction::Release {
            slot: g.int(0u8..=2),
        },
        55..=66 => ScheduleAction::CancelCall {
            slot: g.int(0u8..=2),
        },
        67..=74 => ScheduleAction::Watch {
            slot: g.int(0u8..=2),
            mode: gen_mode(g),
        },
        75..=80 => ScheduleAction::Signal {
            slot: g.int(0u8..=2),
            value: TEXTS[g.index(TEXTS.len())].to_owned(),
        },
        81..=86 => ScheduleAction::CancelSub {
            slot: g.int(0u8..=2),
        },
        87..=89 => ScheduleAction::Ticks {
            count: g.int(0u8..=3),
            mode: gen_mode(g),
        },
        90..=91 => ScheduleAction::Broken { mode: gen_mode(g) },
        92..=93 => ScheduleAction::GuardedSub {
            kind: gen_guard_kind(g),
            mode: gen_mode(g),
        },
        94 => ScheduleAction::PollOpen {
            slot: g.int(0u8..=1),
        },
        95 => ScheduleAction::PollSignal {
            slot: g.int(0u8..=1),
            value: TEXTS[g.index(TEXTS.len())].to_owned(),
        },
        96 => ScheduleAction::PollRead {
            slot: g.int(0u8..=1),
        },
        97 => ScheduleAction::PollTicks {
            count: g.int(1u8..=3),
        },
        98 => {
            if g.bool() {
                ScheduleAction::PollBroken
            } else {
                ScheduleAction::PollFailStart {
                    kind: gen_guard_kind(g),
                }
            }
        }
        _ => ScheduleAction::Close,
    }
}

fn generate_schedule(g: &mut Source) -> Schedule {
    let len = g.int(1usize..=8);
    Schedule {
        actions: (0..len).map(|_| gen_action(g)).collect(),
    }
}

fn shrink_schedule(
    schedule: &Schedule,
    visit: &mut dyn FnMut(Schedule) -> ControlFlow<()>,
) -> ControlFlow<()> {
    let orig_size = schedule_size(schedule);
    let mut emit = |cand: Schedule| -> ControlFlow<()> {
        if is_valid_schedule(&cand) && schedule_size(&cand) < orig_size {
            visit(cand)?;
        }
        ControlFlow::Continue(())
    };

    if schedule.actions.len() > 1 {
        let half = schedule.actions.len() / 2;
        emit(Schedule {
            actions: schedule.actions[..half].to_vec(),
        })?;
        emit(Schedule {
            actions: schedule.actions[half..].to_vec(),
        })?;
        for i in 0..schedule.actions.len() {
            let mut next = schedule.actions.clone();
            next.remove(i);
            emit(Schedule { actions: next })?;
        }
    }

    for i in 0..schedule.actions.len() {
        let mut simplified = Vec::new();
        match &schedule.actions[i] {
            ScheduleAction::Echo { text } if !text.is_empty() => {
                simplified.push(ScheduleAction::Echo {
                    text: String::new(),
                });
            }
            ScheduleAction::Signal { slot, value } if !value.is_empty() => {
                simplified.push(ScheduleAction::Signal {
                    slot: *slot,
                    value: String::new(),
                });
            }
            ScheduleAction::Ticks { count, mode } => {
                if *mode == EventMode::WebSocket {
                    simplified.push(ScheduleAction::Ticks {
                        count: *count,
                        mode: EventMode::Sse,
                    });
                }
                if *count > 0 {
                    simplified.push(ScheduleAction::Ticks {
                        count: count - 1,
                        mode: *mode,
                    });
                }
            }
            ScheduleAction::Watch { slot, mode } if *mode == EventMode::WebSocket => {
                simplified.push(ScheduleAction::Watch {
                    slot: *slot,
                    mode: EventMode::Sse,
                });
            }
            ScheduleAction::Broken { mode } if *mode == EventMode::WebSocket => {
                simplified.push(ScheduleAction::Broken {
                    mode: EventMode::Sse,
                });
            }
            ScheduleAction::Guard { kind } if *kind != GuardKind::Unauthenticated => {
                simplified.push(ScheduleAction::Guard {
                    kind: GuardKind::Unauthenticated,
                });
            }
            ScheduleAction::GuardedSub { kind, mode } => {
                if *mode == EventMode::WebSocket {
                    simplified.push(ScheduleAction::GuardedSub {
                        kind: *kind,
                        mode: EventMode::Sse,
                    });
                }
                if *kind != GuardKind::Unauthenticated {
                    simplified.push(ScheduleAction::GuardedSub {
                        kind: GuardKind::Unauthenticated,
                        mode: *mode,
                    });
                }
            }
            ScheduleAction::PollSignal { slot, value } if !value.is_empty() => {
                simplified.push(ScheduleAction::PollSignal {
                    slot: *slot,
                    value: String::new(),
                });
            }
            ScheduleAction::PollTicks { count } if *count > 0 => {
                simplified.push(ScheduleAction::PollTicks { count: count - 1 });
            }
            ScheduleAction::PollFailStart { kind } if *kind != GuardKind::Unauthenticated => {
                simplified.push(ScheduleAction::PollFailStart {
                    kind: GuardKind::Unauthenticated,
                });
            }
            _ => {}
        }
        for replacement in simplified {
            let mut next = schedule.actions.clone();
            next[i] = replacement;
            emit(Schedule { actions: next })?;
        }
    }

    ControlFlow::Continue(())
}

fn mutate_schedule(schedule: &Schedule, g: &mut Source) -> Schedule {
    let mut actions = schedule.actions.clone();
    match g.int(0u8..=3) {
        0 if actions.len() < 10 => {
            let pos = g.index(actions.len() + 1);
            actions.insert(pos, gen_action(g));
        }
        1 if actions.len() > 1 => {
            let pos = g.index(actions.len());
            actions.remove(pos);
        }
        2 if !actions.is_empty() => {
            let pos = g.index(actions.len());
            actions[pos] = gen_action(g);
        }
        _ => return generate_schedule(g),
    }
    let next = Schedule { actions };
    if is_valid_schedule(&next) {
        next
    } else {
        generate_schedule(g)
    }
}

pub fn schedule_gen() -> BoxGen<Schedule> {
    generate_schedule
        .with_shrink(shrink_schedule)
        .with_mutate(mutate_schedule)
        .boxed()
}

pub struct InProcessRustServer {
    served: Option<Served>,
    capnp_served: Option<CapnpServed>,
    mcp: McpSurface<Fixture>,
    pub http_url: String,
    pub mcp_url: String,
    pub capnp_addr: String,
}

impl InProcessRustServer {
    pub async fn start() -> Self {
        let app = fixture_app();
        let context = Arc::new(Fixture::default());
        let http: Arc<dyn Handler> = Arc::new(HttpSurface::new(
            app.clone(),
            context.clone(),
            HttpOptions {
                base: "/api".into(),
                ..HttpOptions::default()
            },
        ));
        let mcp = McpSurface::new(
            app.clone(),
            context.clone(),
            McpOptions::new("fixture", "0.0.0"),
        );
        let mcp_handler: Arc<dyn Handler> = Arc::new(mcp.clone());
        let served = serve(
            "127.0.0.1:0".parse().expect("loopback socket addr"),
            vec![("/api".into(), http), ("/mcp".into(), mcp_handler)],
        )
        .await
        .expect("start in-process rust server");
        let base = served.url();

        let capnp_server = CapnpServer::new(
            app,
            CapnpServerOptions {
                target: "api".to_owned(),
                mode: CapnpMode::Direct,
                context: Some(context),
                ..Default::default()
            },
        );
        let capnp_served = serve_capnp(capnp_server, CapnpServeOptions::default())
            .await
            .expect("start in-process rust capnp server");
        let capnp_addr = format!("capnp://{}", capnp_served.address);

        InProcessRustServer {
            served: Some(served),
            capnp_served: Some(capnp_served),
            mcp,
            http_url: format!("{base}/api"),
            mcp_url: format!("{base}/mcp"),
            capnp_addr,
        }
    }

    pub async fn close(mut self) {
        if let Some(capnp) = self.capnp_served.take() {
            capnp.close().await;
        }
        if let Some(served) = self.served.take() {
            served.close().await;
        }
        self.mcp.close().await;
    }
}

type HttpClient = Client<hyper_util::client::legacy::connect::HttpConnector, Full<Bytes>>;
type WsStream =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

fn make_client() -> HttpClient {
    Client::builder(TokioExecutor::new()).build_http()
}

#[derive(Clone, Debug)]
struct Trace {
    steps: Arc<Mutex<Vec<Value>>>,
}

impl Trace {
    fn new() -> Self {
        Trace {
            steps: Arc::new(Mutex::new(Vec::new())),
        }
    }

    fn step(&self, action: &str, id: &str) {
        self.steps
            .lock()
            .unwrap()
            .push(json!({ "action": action, "id": id }));
    }

    fn step_val(&self, action: &str, id: &str, value: &str) {
        self.steps
            .lock()
            .unwrap()
            .push(json!({ "action": action, "id": id, "value": value }));
    }

    fn snapshot(&self) -> Vec<Value> {
        self.steps.lock().unwrap().clone()
    }
}

fn outcome_name(outcome: &Value) -> String {
    if let Some(ok) = outcome.get("ok").and_then(Value::as_bool) {
        return if ok { "value" } else { "failure" }.to_owned();
    }
    outcome
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("internal")
        .to_owned()
}

fn json_post(url: &str, body: &Value) -> Result<Request<Full<Bytes>>, String> {
    let bytes = serde_json::to_vec(body).expect("serialize request JSON");
    Request::builder()
        .method(Method::POST)
        .uri(url)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Full::new(Bytes::from(bytes)))
        .map_err(|err| format!("build request: {err}"))
}

fn mcp_post(
    url: &str,
    method: &str,
    name: &str,
    arguments: &Value,
) -> Result<Request<Full<Bytes>>, String> {
    let payload = json!({
        "jsonrpc": "2.0",
        "id": Uuid::new_v4().to_string(),
        "method": method,
        "params": {
            "name": name,
            "arguments": arguments,
            "_meta": {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {}
            }
        }
    });
    let bytes = serde_json::to_vec(&payload).expect("serialize mcp request");
    Request::builder()
        .method(Method::POST)
        .uri(url)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json, text/event-stream")
        .header("MCP-Protocol-Version", "2026-07-28")
        .header("Mcp-Method", method)
        .header("Mcp-Name", name)
        .body(Full::new(Bytes::from(bytes)))
        .map_err(|err| format!("build mcp request: {err}"))
}

fn response_is_sse(resp: &hyper::Response<hyper::body::Incoming>) -> bool {
    resp.headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/event-stream"))
}

fn drain_sse_frames(buffer: &mut String, mut on_frame: impl FnMut(&str, &str)) {
    *buffer = buffer.replace("\r\n", "\n");
    while let Some(idx) = buffer.find("\n\n") {
        let raw = buffer[..idx].to_owned();
        *buffer = buffer[idx + 2..].to_owned();
        let mut event_name = String::new();
        let mut data_lines = Vec::new();
        for line in raw.lines() {
            if line.starts_with(':') || line.is_empty() {
                continue;
            }
            if let Some(rest) = line.strip_prefix("event:") {
                event_name = rest.trim().to_owned();
            } else if let Some(rest) = line.strip_prefix("data:") {
                data_lines.push(rest.strip_prefix(' ').unwrap_or(rest).to_owned());
            }
        }
        if !event_name.is_empty() || !data_lines.is_empty() {
            on_frame(&event_name, &data_lines.join("\n"));
        }
    }
}

async fn read_sse_stream(
    resp: hyper::Response<hyper::body::Incoming>,
    mut on_frame: impl FnMut(&str, &str),
) -> Result<(), String> {
    let mut body = resp.into_body();
    let mut buffer = String::new();
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|err| format!("sse frame error: {err}"))?;
        if let Some(data) = frame.data_ref() {
            buffer.push_str(&String::from_utf8_lossy(data));
            drain_sse_frames(&mut buffer, &mut on_frame);
        }
    }
    Ok(())
}

async fn ws_send_json(ws: &mut WsStream, msg: &Value) -> Result<(), String> {
    ws.send(WsMessage::Text(msg.to_string().into()))
        .await
        .map_err(|err| format!("ws send: {err}"))
}

async fn connect_ws(http_base: &str) -> Result<WsStream, String> {
    let ws_url = format!("{}/events", http_base.replacen("http://", "ws://", 1));
    let mut req = ws_url
        .into_client_request()
        .map_err(|err| format!("ws request: {err}"))?;
    req.headers_mut().insert(
        "Sec-WebSocket-Protocol",
        HeaderValue::from_static("acidcat.events.v1"),
    );
    let (mut ws, _) = tokio_tungstenite::connect_async(req)
        .await
        .map_err(|err| format!("ws connect: {err}"))?;
    ws_send_json(&mut ws, &json!({ "type": "connection_init" })).await?;
    let ack = ws
        .next()
        .await
        .ok_or("ws closed before connection_ack")?
        .map_err(|err| format!("ws ack read: {err}"))?;
    let ack_json: Value = serde_json::from_str(ack.to_text().map_err(|e| format!("{e}"))?)
        .map_err(|err| format!("ws ack parse: {err}"))?;
    if ack_json["type"] != "connection_ack" {
        return Err(format!("expected connection_ack, got {ack_json}"));
    }
    Ok(ws)
}

async fn invoke_http(
    client: &HttpClient,
    base: &str,
    id: &str,
    input: &Value,
) -> Result<Value, String> {
    let url = format!("{base}/capabilities/{id}");
    let resp = client
        .request(json_post(&url, input)?)
        .await
        .map_err(|err| format!("http request {url}: {err}"))?;
    let bytes = resp
        .into_body()
        .collect()
        .await
        .map_err(|err| format!("read body {url}: {err}"))?
        .to_bytes();
    serde_json::from_slice(&bytes).map_err(|err| {
        format!(
            "parse JSON from {url}: {err}: {}",
            String::from_utf8_lossy(&bytes)
        )
    })
}

async fn invoke_mcp(
    client: &HttpClient,
    url: &str,
    id: &str,
    input: &Value,
) -> Result<Value, String> {
    let tool = acid_cat_core::mcp::tool_name(id);
    let resp = client
        .request(mcp_post(url, "tools/call", &tool, input)?)
        .await
        .map_err(|err| format!("mcp request {id}: {err}"))?;
    let bytes = resp
        .into_body()
        .collect()
        .await
        .map_err(|err| format!("read mcp body {id}: {err}"))?
        .to_bytes();
    let rpc: Value = serde_json::from_slice(&bytes).map_err(|err| {
        format!(
            "parse MCP JSON for {id}: {err}: {}",
            String::from_utf8_lossy(&bytes)
        )
    })?;
    if let Some(result) = rpc.get("result") {
        let is_error = result
            .get("isError")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !is_error {
            if let Some(structured) = result.get("structuredContent") {
                return Ok(json!({ "ok": true, "value": structured }));
            }
            let text = result["content"][0]["text"].as_str().unwrap_or("null");
            let val: Value = serde_json::from_str(text).unwrap_or(Value::Null);
            return Ok(json!({ "ok": true, "value": val }));
        }
        let text = result["content"][0]["text"].as_str().unwrap_or("{}");
        return Ok(serde_json::from_str(text).unwrap_or(json!({ "kind": "internal" })));
    }
    if let Some(err) = rpc.get("error") {
        let code = err.get("code").and_then(Value::as_i64).unwrap_or(0);
        let kind = if code == -32602 {
            "unknown-capability"
        } else {
            "internal"
        };
        return Ok(json!({ "kind": kind, "message": err["message"] }));
    }
    Err(format!("unexpected MCP response: {rpc}"))
}

fn mcp_poll_post(
    url: &str,
    name: &str,
    arguments: &Value,
    cursor: Option<&str>,
    max_events: Option<u64>,
) -> Result<Request<Full<Bytes>>, String> {
    let mut params = serde_json::Map::new();
    params.insert("name".into(), json!(name));
    params.insert("arguments".into(), arguments.clone());
    if let Some(cur) = cursor {
        params.insert("cursor".into(), json!(cur));
    }
    if let Some(limit) = max_events {
        params.insert("maxEvents".into(), json!(limit));
    }
    params.insert(
        "_meta".into(),
        json!({
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {}
        }),
    );
    let payload = json!({
        "jsonrpc": "2.0",
        "id": Uuid::new_v4().to_string(),
        "method": "events/poll",
        "params": Value::Object(params),
    });
    let bytes = serde_json::to_vec(&payload).expect("serialize mcp poll request");
    let mut builder = Request::builder()
        .method(Method::POST)
        .uri(url)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json, text/event-stream")
        .header("MCP-Protocol-Version", "2026-07-28")
        .header("Mcp-Method", "events/poll")
        .header("Mcp-Name", name);
    if name == "fixture.ticks"
        && let Some(key) = arguments.get("key").and_then(Value::as_str)
    {
        builder = builder.header("Mcp-Param-Key", key);
    }
    builder
        .body(Full::new(Bytes::from(bytes)))
        .map_err(|err| format!("build mcp poll request: {err}"))
}

async fn send_mcp_poll(
    client: &HttpClient,
    url: &str,
    name: &str,
    arguments: &Value,
    cursor: Option<&str>,
    max_events: Option<u64>,
) -> Result<Value, String> {
    let resp = client
        .request(mcp_poll_post(url, name, arguments, cursor, max_events)?)
        .await
        .map_err(|err| format!("mcp poll request {name}: {err}"))?;
    let bytes = resp
        .into_body()
        .collect()
        .await
        .map_err(|err| format!("read mcp poll body {name}: {err}"))?
        .to_bytes();
    serde_json::from_slice(&bytes).map_err(|err| {
        format!(
            "parse MCP poll JSON for {name}: {err}: {}",
            String::from_utf8_lossy(&bytes)
        )
    })
}

#[derive(Clone, Copy)]
struct Target<'a> {
    client: &'a HttpClient,
    capnp: Option<&'a CapnpClient>,
    transport: Transport,
    endpoint: &'a str,
}

async fn invoke(target: Target<'_>, id: &str, input: &Value) -> Result<Value, String> {
    match target.transport {
        Transport::Http => invoke_http(target.client, target.endpoint, id, input).await,
        Transport::Mcp => invoke_mcp(target.client, target.endpoint, id, input).await,
        Transport::Capnp => {
            let client = target
                .capnp
                .ok_or_else(|| "missing Cap'n Proto client".to_owned())?;
            let cancel = CancellationToken::new();
            Ok(client.invoke(id, input.clone(), &cancel).await.to_json())
        }
    }
}

async fn run_capnp_finite(
    capnp: &CapnpClient,
    event: &str,
    input: &Value,
    sub_id: &str,
    trace: &Trace,
) -> Result<Vec<Value>, String> {
    trace.step("Subscribe", sub_id);
    let mut sub = match capnp
        .subscribe(event, input.clone(), SubscribeOptions::default())
        .await
    {
        Ok(sub) => {
            trace.step("SubscriptionStarts", sub_id);
            sub
        }
        Err(cf) => {
            trace.step_val("SubscriptionFails", sub_id, cf.kind.as_str());
            return Err(format!("capnp subscribe {event} failed: {cf}"));
        }
    };
    let mut payloads = Vec::new();
    let mut ended = false;
    while let Some(item) = sub.next().await {
        match item {
            Ok(occ) => {
                trace.step("Occurrence", sub_id);
                payloads.push(occ.data);
            }
            Err(cf) => {
                trace.step_val("SubscriptionEnds", sub_id, cf.kind.as_str());
                ended = true;
                break;
            }
        }
    }
    if !ended {
        trace.step_val("SubscriptionEnds", sub_id, "complete");
    }
    Ok(payloads)
}

async fn run_http_sse_finite(
    client: &HttpClient,
    base: &str,
    event: &str,
    input: &Value,
    sub_id: &str,
    trace: &Trace,
) -> Result<Vec<Value>, String> {
    trace.step("Subscribe", sub_id);
    let url = format!("{base}/events/{event}");
    let resp = client
        .request(json_post(&url, input)?)
        .await
        .map_err(|err| format!("sse request {url}: {err}"))?;
    let status = resp.status().as_u16();
    if status != 200 || !response_is_sse(&resp) {
        let bytes = resp
            .into_body()
            .collect()
            .await
            .map_err(|err| format!("read error body: {err}"))?
            .to_bytes();
        let parsed: Value = serde_json::from_slice(&bytes).unwrap_or(json!({ "kind": "internal" }));
        trace.step_val("SubscriptionFails", sub_id, &outcome_name(&parsed));
        return Err(format!(
            "subscription failed with status {status}: {parsed}"
        ));
    }
    trace.step("SubscriptionStarts", sub_id);
    let mut payloads = Vec::new();
    read_sse_stream(resp, |event_name, data| match event_name {
        "next" => {
            trace.step("Occurrence", sub_id);
            if let Ok(occ) = serde_json::from_str::<Value>(data) {
                payloads.push(occ["data"].clone());
            }
        }
        "complete" => trace.step_val("SubscriptionEnds", sub_id, "complete"),
        "error" => trace.step_val("SubscriptionEnds", sub_id, "internal"),
        _ => {}
    })
    .await?;
    Ok(payloads)
}

async fn run_mcp_sse_finite(
    client: &HttpClient,
    url: &str,
    event: &str,
    input: &Value,
    sub_id: &str,
    trace: &Trace,
) -> Result<Vec<Value>, String> {
    trace.step("Subscribe", sub_id);
    let resp = client
        .request(mcp_post(url, "events/stream", event, input)?)
        .await
        .map_err(|err| format!("mcp sse request {event}: {err}"))?;
    if !response_is_sse(&resp) {
        let bytes = resp
            .into_body()
            .collect()
            .await
            .map_err(|err| format!("read mcp error body: {err}"))?
            .to_bytes();
        trace.step_val("SubscriptionFails", sub_id, "internal");
        return Err(format!(
            "mcp events/stream did not return SSE: {}",
            String::from_utf8_lossy(&bytes)
        ));
    }
    let mut payloads = Vec::new();
    let mut started = false;
    read_sse_stream(resp, |_, data| {
        let Ok(msg) = serde_json::from_str::<Value>(data) else {
            return;
        };
        if let Some(method) = msg.get("method").and_then(Value::as_str) {
            if method == "notifications/events/active" {
                started = true;
                trace.step("SubscriptionStarts", sub_id);
            } else if method == "notifications/events/event" {
                trace.step("Occurrence", sub_id);
                payloads.push(msg["params"]["data"].clone());
            }
        } else if msg.get("id").is_some() {
            let (action, val) = if msg.get("error").is_some() {
                (
                    if started {
                        "SubscriptionEnds"
                    } else {
                        "SubscriptionFails"
                    },
                    "internal",
                )
            } else {
                ("SubscriptionEnds", "complete")
            };
            trace.step_val(action, sub_id, val);
        }
    })
    .await?;
    Ok(payloads)
}

async fn run_ws_finite(
    http_base: &str,
    event: &str,
    input: &Value,
    sub_id: &str,
    trace: &Trace,
) -> Result<Vec<Value>, String> {
    let mut ws = connect_ws(http_base).await?;
    trace.step("Subscribe", sub_id);
    ws_send_json(
        &mut ws,
        &json!({ "type": "subscribe", "id": sub_id, "event": event, "input": input }),
    )
    .await?;

    let mut payloads = Vec::new();
    let mut started = false;
    while let Some(msg) = ws.next().await {
        let WsMessage::Text(text) = msg.map_err(|err| format!("ws read: {err}"))? else {
            continue;
        };
        let parsed: Value = serde_json::from_str(&text)
            .map_err(|err| format!("ws message parse: {err}: {text}"))?;
        match parsed["type"].as_str() {
            Some("ping") => {
                let _ = ws_send_json(&mut ws, &json!({ "type": "pong" })).await;
            }
            Some("subscribed") => {
                started = true;
                trace.step("SubscriptionStarts", sub_id);
            }
            Some("next") => {
                trace.step("Occurrence", sub_id);
                payloads.push(parsed["payload"]["data"].clone());
            }
            Some("complete") => {
                trace.step_val("SubscriptionEnds", sub_id, "complete");
                break;
            }
            Some("error") => {
                if started {
                    trace.step_val("SubscriptionEnds", sub_id, "internal");
                } else {
                    trace.step_val(
                        "SubscriptionFails",
                        sub_id,
                        &outcome_name(&parsed["payload"]),
                    );
                }
                break;
            }
            _ => {}
        }
    }
    let _ = ws.close(None).await;
    Ok(payloads)
}

async fn run_guarded_sub(
    target: Target<'_>,
    mode: EventMode,
    kind: GuardKind,
    sub_id: &str,
    trace: &Trace,
) -> Result<(), String> {
    let Target {
        client,
        capnp,
        transport,
        endpoint,
    } = target;
    let input = kind.input();
    let expected = kind.as_str();
    match (transport, mode) {
        (Transport::Http, EventMode::Sse) => {
            trace.step("Subscribe", sub_id);
            let url = format!("{endpoint}/events/fixture.guarded");
            let resp = client
                .request(json_post(&url, &input)?)
                .await
                .map_err(|err| format!("guarded sse request {url}: {err}"))?;
            let status = resp.status().as_u16();
            let bytes = resp
                .into_body()
                .collect()
                .await
                .map_err(|err| format!("read guarded error body: {err}"))?
                .to_bytes();
            let parsed: Value = serde_json::from_slice(&bytes)
                .map_err(|err| format!("parse guarded error JSON: {err}"))?;
            let got = outcome_name(&parsed);
            trace.step_val("SubscriptionFails", sub_id, &got);
            let expected_status = match kind {
                GuardKind::Unauthenticated => 401,
                GuardKind::Forbidden => 403,
                GuardKind::RateLimited => 429,
            };
            if status != expected_status || got != expected {
                return Err(format!(
                    "fixture.guarded({expected}) HTTP SSE gave status={status} body={parsed}"
                ));
            }
            Ok(())
        }
        (Transport::Http, EventMode::WebSocket) => {
            let mut ws = connect_ws(endpoint).await?;
            trace.step("Subscribe", sub_id);
            ws_send_json(
                &mut ws,
                &json!({ "type": "subscribe", "id": sub_id, "event": "fixture.guarded", "input": input }),
            )
            .await?;
            let mut failed_kind: Option<String> = None;
            while let Some(msg) = ws.next().await {
                let WsMessage::Text(text) = msg.map_err(|err| format!("ws read: {err}"))? else {
                    continue;
                };
                let parsed: Value = serde_json::from_str(&text)
                    .map_err(|err| format!("ws message parse: {err}: {text}"))?;
                match parsed["type"].as_str() {
                    Some("ping") => {
                        let _ = ws_send_json(&mut ws, &json!({ "type": "pong" })).await;
                    }
                    Some("error") => {
                        let got = outcome_name(&parsed["payload"]);
                        trace.step_val("SubscriptionFails", sub_id, &got);
                        failed_kind = Some(got);
                        break;
                    }
                    other => {
                        return Err(format!(
                            "fixture.guarded({expected}) WS gave unexpected message {other:?}: {parsed}"
                        ));
                    }
                }
            }
            let _ = ws.close(None).await;
            if failed_kind.as_deref() != Some(expected) {
                return Err(format!(
                    "fixture.guarded({expected}) WS failed with {failed_kind:?}"
                ));
            }
            Ok(())
        }
        (Transport::Mcp, _) => {
            trace.step("Subscribe", sub_id);
            let resp = client
                .request(mcp_post(
                    endpoint,
                    "events/stream",
                    "fixture.guarded",
                    &input,
                )?)
                .await
                .map_err(|err| format!("guarded mcp request: {err}"))?;
            let mut err_obj: Option<Value> = None;
            if !response_is_sse(&resp) {
                let bytes = resp
                    .into_body()
                    .collect()
                    .await
                    .map_err(|err| format!("read guarded mcp body: {err}"))?
                    .to_bytes();
                let rpc: Value = serde_json::from_slice(&bytes)
                    .map_err(|err| format!("parse guarded mcp JSON: {err}"))?;
                err_obj = rpc.get("error").cloned();
            } else {
                read_sse_stream(resp, |_, data| {
                    if let Ok(msg) = serde_json::from_str::<Value>(data)
                        && let Some(err) = msg.get("error")
                    {
                        err_obj = Some(err.clone());
                    }
                })
                .await?;
            }
            let err = err_obj.ok_or_else(|| {
                format!("fixture.guarded({expected}) MCP returned no JSON-RPC error")
            })?;
            let got = err["data"]["kind"]
                .as_str()
                .unwrap_or("internal")
                .to_owned();
            trace.step_val("SubscriptionFails", sub_id, &got);
            let expected_code = match kind {
                GuardKind::Unauthenticated | GuardKind::Forbidden => -32024,
                GuardKind::RateLimited => -32025,
            };
            if err["code"].as_i64() != Some(expected_code) || got != expected {
                return Err(format!("fixture.guarded({expected}) MCP gave error={err}"));
            }
            Ok(())
        }
        (Transport::Capnp, _) => {
            let capnp = capnp.ok_or_else(|| "missing Cap'n Proto client".to_owned())?;
            trace.step("Subscribe", sub_id);
            match capnp
                .subscribe("fixture.guarded", input, SubscribeOptions::default())
                .await
            {
                Ok(_) => Err(format!(
                    "fixture.guarded({expected}) Cap'n Proto unexpectedly started"
                )),
                Err(cf) => {
                    let got = cf.kind.as_str();
                    trace.step_val("SubscriptionFails", sub_id, got);
                    if got != expected {
                        return Err(format!(
                            "fixture.guarded({expected}) Cap'n Proto gave kind={got}"
                        ));
                    }
                    if kind == GuardKind::RateLimited && cf.retry_after_seconds != Some(42) {
                        return Err(format!(
                            "fixture.guarded(rate-limited) Cap'n Proto missing retryAfterSeconds=42: {cf:?}"
                        ));
                    }
                    Ok(())
                }
            }
        }
    }
}

async fn run_finite_event(
    target: Target<'_>,
    mode: EventMode,
    event: &str,
    input: &Value,
    sub_id: &str,
    trace: &Trace,
) -> Result<Vec<Value>, String> {
    match (target.transport, mode) {
        (Transport::Http, EventMode::Sse) => {
            run_http_sse_finite(target.client, target.endpoint, event, input, sub_id, trace).await
        }
        (Transport::Http, EventMode::WebSocket) => {
            run_ws_finite(target.endpoint, event, input, sub_id, trace).await
        }
        (Transport::Mcp, _) => {
            run_mcp_sse_finite(target.client, target.endpoint, event, input, sub_id, trace).await
        }
        (Transport::Capnp, _) => {
            let capnp = target
                .capnp
                .ok_or_else(|| "missing Cap'n Proto client".to_owned())?;
            run_capnp_finite(capnp, event, input, sub_id, trace).await
        }
    }
}

async fn wait_until<F, Fut>(what: &str, mut check: F) -> Result<(), String>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<bool, String>>,
{
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        if check().await? {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(format!("timed out waiting for {what}"));
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

async fn wait_for_key(
    target: Target<'_>,
    capability: &str,
    key: &str,
    present: bool,
    what: &str,
) -> Result<(), String> {
    wait_until(what, || async {
        let res = invoke(target, capability, &json!({})).await?;
        Ok(res["value"]["keys"]
            .as_array()
            .is_some_and(|arr| arr.iter().any(|v| v.as_str() == Some(key)) == present))
    })
    .await
}

struct ActivePoll {
    label: String,
    key: String,
    cursor: String,
    pending: Vec<String>,
}

struct ActiveHold {
    call_id: String,
    key: String,
    cancel_tx: Option<oneshot::Sender<()>>,
    join: tokio::task::JoinHandle<Result<Option<Value>, String>>,
}

struct ActiveWatch {
    sub_id: String,
    key: String,
    cancel_tx: Option<oneshot::Sender<()>>,
    received: Arc<Mutex<Vec<String>>>,
    join: tokio::task::JoinHandle<()>,
}

struct WatchTask {
    transport: Transport,
    use_ws: bool,
    capnp: Option<CapnpClient>,
    endpoint: String,
    key: String,
    sid: String,
    trace: Trace,
    received: Arc<Mutex<Vec<String>>>,
    started_tx: Option<oneshot::Sender<()>>,
    cancel_rx: oneshot::Receiver<()>,
}

async fn run_watch_task(task: WatchTask) {
    let WatchTask {
        transport,
        use_ws,
        capnp,
        endpoint,
        key,
        sid,
        trace,
        received,
        mut started_tx,
        mut cancel_rx,
    } = task;
    let mut started = false;
    let mark_started = |started: &mut bool, started_tx: &mut Option<oneshot::Sender<()>>| {
        *started = true;
        trace.step("SubscriptionStarts", &sid);
        if let Some(tx) = started_tx.take() {
            let _ = tx.send(());
        }
    };

    if transport == Transport::Capnp {
        let Some(capnp) = capnp else { return };
        let Ok(mut sub) = capnp
            .subscribe(
                "fixture.watch",
                json!({ "key": key }),
                SubscribeOptions::default(),
            )
            .await
        else {
            return;
        };
        mark_started(&mut started, &mut started_tx);
        loop {
            tokio::select! {
                biased;
                _ = &mut cancel_rx => {
                    sub.cancel();
                    trace.step_val("SubscriptionEnds", &sid, "cancelled");
                    break;
                }
                item = sub.next() => {
                    match item {
                        Some(Ok(occ)) => {
                            trace.step("Occurrence", &sid);
                            if let Some(val) = occ.data["value"].as_str() {
                                received.lock().unwrap().push(val.to_owned());
                            }
                        }
                        Some(Err(cf)) => {
                            trace.step_val("SubscriptionEnds", &sid, cf.kind.as_str());
                            break;
                        }
                        None => {
                            trace.step_val("SubscriptionEnds", &sid, "complete");
                            break;
                        }
                    }
                }
            }
        }
        return;
    }

    if use_ws {
        let Ok(mut ws) = connect_ws(&endpoint).await else {
            return;
        };
        let _ = ws_send_json(
            &mut ws,
            &json!({ "type": "subscribe", "id": sid, "event": "fixture.watch", "input": { "key": key } }),
        )
        .await;
        loop {
            tokio::select! {
                biased;
                _ = &mut cancel_rx => {
                    let _ = ws_send_json(&mut ws, &json!({ "type": "complete", "id": sid })).await;
                    let _ = ws.close(None).await;
                    let action = if started { "SubscriptionEnds" } else { "SubscriptionFails" };
                    trace.step_val(action, &sid, "cancelled");
                    break;
                }
                msg = ws.next() => {
                    let Some(Ok(WsMessage::Text(text))) = msg else { break };
                    let Ok(parsed) = serde_json::from_str::<Value>(&text) else { continue };
                    match parsed["type"].as_str() {
                        Some("ping") => {
                            let _ = ws_send_json(&mut ws, &json!({ "type": "pong" })).await;
                        }
                        Some("subscribed") => mark_started(&mut started, &mut started_tx),
                        Some("next") => {
                            trace.step("Occurrence", &sid);
                            if let Some(val) = parsed["payload"]["data"]["value"].as_str() {
                                received.lock().unwrap().push(val.to_owned());
                            }
                        }
                        Some("complete") => {
                            trace.step_val("SubscriptionEnds", &sid, "complete");
                            break;
                        }
                        _ => {}
                    }
                }
            }
        }
        return;
    }

    let client = make_client();
    let req = match transport {
        Transport::Http => json_post(
            &format!("{endpoint}/events/fixture.watch"),
            &json!({ "key": key }),
        ),
        Transport::Mcp => mcp_post(
            &endpoint,
            "events/stream",
            "fixture.watch",
            &json!({ "key": key }),
        ),
        Transport::Capnp => unreachable!("Cap'n Proto watch handled above"),
    };
    let Ok(req) = req else { return };
    let Ok(resp) = client.request(req).await else {
        return;
    };
    if transport == Transport::Http {
        mark_started(&mut started, &mut started_tx);
    }
    let mut body = resp.into_body();
    let mut buffer = String::new();
    loop {
        tokio::select! {
            biased;
            _ = &mut cancel_rx => {
                drop(body);
                let action = if started { "SubscriptionEnds" } else { "SubscriptionFails" };
                trace.step_val(action, &sid, "cancelled");
                break;
            }
            frame = body.frame() => {
                let Some(Ok(frame)) = frame else { break };
                let Some(data) = frame.data_ref() else { continue };
                buffer.push_str(&String::from_utf8_lossy(data));
                drain_sse_frames(&mut buffer, |ev, text| {
                    if transport == Transport::Http && ev == "next" {
                        trace.step("Occurrence", &sid);
                        if let Ok(occ) = serde_json::from_str::<Value>(text)
                            && let Some(val) = occ["data"]["value"].as_str()
                        {
                            received.lock().unwrap().push(val.to_owned());
                        }
                    } else if transport == Transport::Mcp
                        && let Ok(msg) = serde_json::from_str::<Value>(text)
                    {
                        if msg["method"] == "notifications/events/active" {
                            mark_started(&mut started, &mut started_tx);
                        } else if msg["method"] == "notifications/events/event" {
                            trace.step("Occurrence", &sid);
                            if let Some(val) = msg["params"]["data"]["value"].as_str() {
                                received.lock().unwrap().push(val.to_owned());
                            }
                        }
                    }
                });
            }
        }
    }
}

pub async fn run_schedule(
    schedule: &Schedule,
    transport: Transport,
    endpoint: &str,
) -> Result<(), String> {
    let client = make_client();
    let capnp_client = if transport == Transport::Capnp {
        let addr = endpoint.trim_start_matches("capnp://").to_owned();
        let dialed = dial_capnp(DialOptions {
            address: Some(addr),
            mode: CapnpMode::Direct,
            ..Default::default()
        })
        .await
        .map_err(|err| format!("dial capnp {endpoint}: {err}"))?;
        Some(dialed)
    } else {
        None
    };
    let capnp_ref = capnp_client.as_ref();
    let target = Target {
        client: &client,
        capnp: capnp_ref,
        transport,
        endpoint,
    };
    let run_id = Uuid::new_v4().simple().to_string();
    let hold_trace = Trace::new();
    let session_trace = Trace::new();
    let poll_trace = Trace::new();
    let mut call_seq: u32 = 0;
    let mut sub_seq: u32 = 0;
    let mut poll_seq: u32 = 0;
    let mut active_holds: HashMap<u8, ActiveHold> = HashMap::new();
    let mut active_watches: HashMap<u8, ActiveWatch> = HashMap::new();
    let mut active_polls: HashMap<u8, ActivePoll> = HashMap::new();

    let execute_result: Result<(), String> = async {
        for action in &schedule.actions {
            match action {
                ScheduleAction::Echo { text } => {
                    call_seq += 1;
                    let cid = format!("e{call_seq}");
                    session_trace.step("Call", &cid);
                    let outcome = invoke(target, "fixture.echo", &json!({ "text": text })).await?;
                    session_trace.step_val("CallEnds", &cid, &outcome_name(&outcome));
                    if outcome != json!({ "ok": true, "value": { "text": text } }) {
                        return Err(format!("fixture.echo({text:?}) returned {outcome}"));
                    }
                }
                ScheduleAction::Refuse => {
                    call_seq += 1;
                    let cid = format!("r{call_seq}");
                    session_trace.step("Call", &cid);
                    let outcome = invoke(target, "fixture.refuse", &json!({})).await?;
                    session_trace.step_val("CallEnds", &cid, &outcome_name(&outcome));
                    if outcome.get("ok") != Some(&json!(false))
                        || outcome["error"]["_tag"] != json!("Refused")
                    {
                        return Err(format!("fixture.refuse returned {outcome}"));
                    }
                }
                ScheduleAction::Crash => {
                    call_seq += 1;
                    let cid = format!("x{call_seq}");
                    session_trace.step("Call", &cid);
                    let outcome = invoke(target, "fixture.crash", &json!({})).await?;
                    session_trace.step_val("CallEnds", &cid, &outcome_name(&outcome));
                    if outcome["kind"] != json!("internal") {
                        return Err(format!("fixture.crash returned {outcome}"));
                    }
                }
                ScheduleAction::Guard { kind } => {
                    call_seq += 1;
                    let cid = format!("g{call_seq}");
                    session_trace.step("Call", &cid);
                    let outcome = invoke(target, "fixture.guard", &kind.input()).await?;
                    session_trace.step_val("CallEnds", &cid, &outcome_name(&outcome));
                    if outcome["kind"] != json!(kind.as_str()) {
                        return Err(format!(
                            "fixture.guard({}) returned {outcome}",
                            kind.as_str()
                        ));
                    }
                    if *kind == GuardKind::RateLimited && outcome["retryAfterSeconds"] != json!(42)
                    {
                        return Err(format!(
                            "fixture.guard(rate-limited) missing retryAfterSeconds=42: {outcome}"
                        ));
                    }
                }
                ScheduleAction::State => {
                    if transport == Transport::Http {
                        let url = format!("{endpoint}/capabilities/fixture.switch.set/state");
                        let req = Request::builder()
                            .method(Method::GET)
                            .uri(&url)
                            .body(Full::new(Bytes::new()))
                            .map_err(|err| format!("build state request: {err}"))?;
                        let resp = client
                            .request(req)
                            .await
                            .map_err(|err| format!("state request {url}: {err}"))?;
                        let status = resp.status().as_u16();
                        let bytes = resp
                            .into_body()
                            .collect()
                            .await
                            .map_err(|err| format!("read state body: {err}"))?
                            .to_bytes();
                        let body: Value = serde_json::from_slice(&bytes)
                            .map_err(|err| format!("parse state JSON: {err}"))?;
                        if status != 200 || !body["on"].is_boolean() {
                            return Err(format!(
                                "GET /capabilities/fixture.switch.set/state gave status={status} body={body}"
                            ));
                        }
                    } else if transport == Transport::Capnp {
                        let capnp =
                            capnp_ref.ok_or_else(|| "missing Cap'n Proto client".to_owned())?;
                        let body = capnp
                            .state_value("fixture.switch.set")
                            .await
                            .map_err(|cf| format!("capnp state_value failed: {cf}"))?;
                        if !body["on"].is_boolean() {
                            return Err(format!(
                                "capnp getState(fixture.switch.set) gave unexpected body={body}"
                            ));
                        }
                    }
                }
                ScheduleAction::InvalidEcho => {
                    let before = invoke(target, "fixture.starts", &json!({})).await?;
                    let before_echo = before["value"]["echo"]
                        .as_u64()
                        .ok_or_else(|| format!("fixture.starts missing echo count: {before}"))?;
                    call_seq += 1;
                    let cid = format!("i{call_seq}");
                    session_trace.step("Call", &cid);
                    let outcome = invoke(target, "fixture.echo", &json!({ "text": 0 })).await?;
                    session_trace.step_val("CallEnds", &cid, &outcome_name(&outcome));
                    if outcome["kind"] != json!("invalid-input") {
                        return Err(format!("invalid fixture.echo returned {outcome}"));
                    }
                    let after = invoke(target, "fixture.starts", &json!({})).await?;
                    let after_echo = after["value"]["echo"]
                        .as_u64()
                        .ok_or_else(|| format!("fixture.starts missing echo count: {after}"))?;
                    if after_echo != before_echo {
                        return Err(format!(
                            "fixture.echo started on invalid input: before={before_echo}, after={after_echo}"
                        ));
                    }
                }
                ScheduleAction::Hold { slot } => {
                    if active_holds.contains_key(slot) {
                        continue;
                    }
                    call_seq += 1;
                    let cid = format!("h{call_seq}");
                    let key = format!("hold-{run_id}-{slot}-{call_seq}");
                    hold_trace.step("Call", &cid);
                    let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
                    let (endpoint_clone, key_clone, cid_clone, trace_clone, capnp_clone) = (
                        endpoint.to_owned(),
                        key.clone(),
                        cid.clone(),
                        hold_trace.clone(),
                        capnp_client.clone(),
                    );
                    let join = tokio::spawn(async move {
                        let hold_input = json!({ "key": key_clone });
                        if transport == Transport::Capnp {
                            let capnp = capnp_clone
                                .ok_or_else(|| "missing Cap'n Proto client".to_owned())?;
                            let token = CancellationToken::new();
                            let cancel_tok = token.clone();
                            tokio::spawn(async move {
                                if cancel_rx.await.is_ok() {
                                    cancel_tok.cancel();
                                }
                            });
                            let outcome = capnp
                                .invoke("fixture.hold", hold_input, &token)
                                .await
                                .to_json();
                            trace_clone.step_val("CallEnds", &cid_clone, &outcome_name(&outcome));
                            return Ok(Some(outcome));
                        }
                        let client_clone = make_client();
                        let spawned_target = Target {
                            client: &client_clone,
                            capnp: None,
                            transport,
                            endpoint: &endpoint_clone,
                        };
                        tokio::select! {
                            biased;
                            _ = cancel_rx => {
                                trace_clone.step_val("CallEnds", &cid_clone, "cancelled");
                                Ok(None)
                            }
                            res = invoke(spawned_target, "fixture.hold", &hold_input) => {
                                res.map(|outcome| {
                                    trace_clone.step_val("CallEnds", &cid_clone, &outcome_name(&outcome));
                                    Some(outcome)
                                })
                            }
                        }
                    });
                    wait_for_key(
                        target,
                        "fixture.held",
                        &key,
                        true,
                        "fixture.hold key appears in fixture.held",
                    )
                    .await?;
                    active_holds.insert(
                        *slot,
                        ActiveHold {
                            call_id: cid,
                            key,
                            cancel_tx: Some(cancel_tx),
                            join,
                        },
                    );
                }
                ScheduleAction::Release { slot } => {
                    let Some(hold) = active_holds.remove(slot) else {
                        continue;
                    };
                    hold_trace.step("Release", &hold.call_id);
                    let _ = invoke(target, "fixture.release", &json!({ "key": hold.key })).await?;
                    let res = tokio::time::timeout(Duration::from_secs(5), hold.join)
                        .await
                        .map_err(|_| format!("held call {} did not end after release", hold.key))?
                        .map_err(|err| format!("hold join error: {err}"))??;
                    let expected = json!({ "ok": true, "value": { "key": hold.key } });
                    if res.as_ref() != Some(&expected) {
                        return Err(format!(
                            "released fixture.hold({}) returned {res:?}, expected {expected}",
                            hold.key
                        ));
                    }
                }
                ScheduleAction::CancelCall { slot } => {
                    let Some(mut hold) = active_holds.remove(slot) else {
                        continue;
                    };
                    hold_trace.step("CancelCall", &hold.call_id);
                    if let Some(tx) = hold.cancel_tx.take() {
                        let _ = tx.send(());
                    }
                    let outcome = tokio::time::timeout(Duration::from_secs(5), hold.join)
                        .await
                        .map_err(|_| format!("cancelled hold {} did not stop", hold.key))?
                        .map_err(|err| format!("cancelled hold join error: {err}"))??;
                    if let Some(out) = outcome
                        && out["kind"] != json!("cancelled")
                    {
                        return Err(format!(
                            "cancelled fixture.hold({}) returned {out}, expected cancelled",
                            hold.key
                        ));
                    }
                    wait_for_key(
                        target,
                        "fixture.held",
                        &hold.key,
                        false,
                        "cancelled hold key disappears from fixture.held",
                    )
                    .await?;
                }
                ScheduleAction::Watch { slot, mode } => {
                    if active_watches.contains_key(slot) {
                        continue;
                    }
                    sub_seq += 1;
                    let sid = format!("w{sub_seq}");
                    let key = format!("watch-{run_id}-{slot}-{sub_seq}");
                    let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
                    let (started_tx, started_rx) = oneshot::channel::<()>();
                    let received = Arc::new(Mutex::new(Vec::<String>::new()));
                    let use_ws = transport == Transport::Http && *mode == EventMode::WebSocket;
                    session_trace.step("Subscribe", &sid);
                    let join = tokio::spawn(run_watch_task(WatchTask {
                        transport,
                        use_ws,
                        capnp: capnp_client.clone(),
                        endpoint: endpoint.to_owned(),
                        key: key.clone(),
                        sid: sid.clone(),
                        trace: session_trace.clone(),
                        received: received.clone(),
                        started_tx: Some(started_tx),
                        cancel_rx,
                    }));
                    let _ = tokio::time::timeout(Duration::from_secs(5), started_rx)
                        .await
                        .map_err(|_| format!("watch {key} did not start"))?;
                    wait_for_key(
                        target,
                        "fixture.watching",
                        &key,
                        true,
                        "watch key appears in fixture.watching",
                    )
                    .await?;
                    active_watches.insert(
                        *slot,
                        ActiveWatch {
                            sub_id: sid,
                            key,
                            cancel_tx: Some(cancel_tx),
                            received,
                            join,
                        },
                    );
                }
                ScheduleAction::Signal { slot, value } => {
                    let Some(watch) = active_watches.get(slot) else {
                        continue;
                    };
                    let before_len = watch.received.lock().unwrap().len();
                    let delivered = invoke(
                        target,
                        "fixture.signal",
                        &json!({ "key": watch.key, "value": value }),
                    )
                    .await?;
                    if delivered["ok"] != json!(true)
                        || delivered["value"]["delivered"].as_u64().unwrap_or(0) < 1
                    {
                        return Err(format!("fixture.signal({}) gave {delivered}", watch.key));
                    }
                    let recv = watch.received.clone();
                    let expected = value.clone();
                    wait_until("signalled occurrence received by watcher", || async {
                        let guard = recv.lock().unwrap();
                        Ok(guard.len() > before_len
                            && guard.last().map(String::as_str) == Some(expected.as_str()))
                    })
                    .await?;
                }
                ScheduleAction::CancelSub { slot } => {
                    let Some(mut watch) = active_watches.remove(slot) else {
                        continue;
                    };
                    session_trace.step("CancelSub", &watch.sub_id);
                    if let Some(tx) = watch.cancel_tx.take() {
                        let _ = tx.send(());
                    }
                    let _ = tokio::time::timeout(Duration::from_secs(5), watch.join).await;
                    wait_for_key(
                        target,
                        "fixture.watching",
                        &watch.key,
                        false,
                        "cancelled watch key disappears from fixture.watching",
                    )
                    .await?;
                }
                ScheduleAction::Ticks { count, mode } => {
                    sub_seq += 1;
                    let sid = format!("t{sub_seq}");
                    let payloads = run_finite_event(
                        target,
                        *mode,
                        "fixture.ticks",
                        &json!({ "count": count }),
                        &sid,
                        &session_trace,
                    )
                    .await?;
                    let expected: Vec<Value> =
                        (1..=i64::from(*count)).map(|n| json!({ "n": n })).collect();
                    if payloads != expected {
                        return Err(format!(
                            "fixture.ticks({count}) payloads={payloads:?}, expected={expected:?}"
                        ));
                    }
                }
                ScheduleAction::Broken { mode } => {
                    sub_seq += 1;
                    let sid = format!("b{sub_seq}");
                    let payloads = run_finite_event(
                        target,
                        *mode,
                        "fixture.broken",
                        &json!({}),
                        &sid,
                        &session_trace,
                    )
                    .await?;
                    if payloads != vec![json!({ "n": 1 })] {
                        return Err(format!(
                            "fixture.broken payloads={payloads:?}, expected [{{n:1}}]"
                        ));
                    }
                }
                ScheduleAction::GuardedSub { kind, mode } => {
                    sub_seq += 1;
                    let sid = format!("u{sub_seq}");
                    run_guarded_sub(target, *mode, *kind, &sid, &session_trace).await?;
                }
                ScheduleAction::PollOpen { slot } => {
                    if transport != Transport::Mcp || active_polls.contains_key(slot) {
                        continue;
                    }
                    poll_seq += 1;
                    let key = format!("poll-{run_id}-{slot}-{poll_seq}");
                    let label = format!("fixture.watch ({key})");
                    let rpc = send_mcp_poll(
                        &client,
                        endpoint,
                        "fixture.watch",
                        &json!({ "key": key }),
                        None,
                        None,
                    )
                    .await?;
                    let result = rpc
                        .get("result")
                        .ok_or_else(|| format!("events/poll open failed: {rpc}"))?;
                    if result["resultType"] != json!("complete")
                        || result["events"] != json!([])
                        || result["truncated"] != json!(false)
                        || result["hasMore"] != json!(false)
                    {
                        return Err(format!("unexpected events/poll open result: {result}"));
                    }
                    let cursor = result["cursor"]
                        .as_str()
                        .ok_or_else(|| format!("events/poll open missing cursor: {result}"))?
                        .to_owned();
                    poll_trace.step("PollOpen", &label);
                    wait_for_key(
                        target,
                        "fixture.watching",
                        &key,
                        true,
                        "poll lease watch key appears in fixture.watching",
                    )
                    .await?;
                    active_polls.insert(
                        *slot,
                        ActivePoll {
                            label,
                            key,
                            cursor,
                            pending: Vec::new(),
                        },
                    );
                }
                ScheduleAction::PollSignal { slot, value } => {
                    if transport != Transport::Mcp {
                        continue;
                    }
                    let Some(poll) = active_polls.get_mut(slot) else {
                        continue;
                    };
                    let delivered = invoke(
                        target,
                        "fixture.signal",
                        &json!({ "key": poll.key, "value": value }),
                    )
                    .await?;
                    if delivered["ok"] != json!(true)
                        || delivered["value"]["delivered"].as_u64().unwrap_or(0) < 1
                    {
                        return Err(format!(
                            "fixture.signal({}) for poll lease gave {delivered}",
                            poll.key
                        ));
                    }
                    poll.pending.push(value.clone());
                }
                ScheduleAction::PollRead { slot } => {
                    if transport != Transport::Mcp {
                        continue;
                    }
                    let Some(poll) = active_polls.get_mut(slot) else {
                        continue;
                    };
                    let mut collected = Vec::new();
                    let expected_len = poll.pending.len();
                    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
                    loop {
                        let rpc = send_mcp_poll(
                            &client,
                            endpoint,
                            "fixture.watch",
                            &json!({ "key": poll.key }),
                            Some(&poll.cursor),
                            None,
                        )
                        .await?;
                        let result = rpc
                            .get("result")
                            .ok_or_else(|| format!("events/poll read failed: {rpc}"))?;
                        poll_trace.step("PollRenew", &poll.label);
                        if let Some(cur) = result["cursor"].as_str() {
                            poll.cursor = cur.to_owned();
                        }
                        if let Some(events) = result["events"].as_array() {
                            for ev in events {
                                if let Some(val) = ev["data"]["value"].as_str() {
                                    collected.push(val.to_owned());
                                }
                            }
                        }
                        if collected.len() >= expected_len {
                            break;
                        }
                        if tokio::time::Instant::now() >= deadline {
                            return Err(format!(
                                "poll lease {} timed out waiting for {:?}, got {:?}",
                                poll.key, poll.pending, collected
                            ));
                        }
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                    if collected != poll.pending {
                        return Err(format!(
                            "poll lease {} returned {:?}, expected {:?}",
                            poll.key, collected, poll.pending
                        ));
                    }
                    poll.pending.clear();
                }
                ScheduleAction::PollTicks { count } => {
                    if transport != Transport::Mcp {
                        continue;
                    }
                    poll_seq += 1;
                    let key = format!("poll-ticks-{run_id}-{poll_seq}");
                    let input = json!({ "count": count, "key": key });
                    let label = format!("fixture.ticks ({key})");
                    let start = send_mcp_poll(&client, endpoint, "fixture.ticks", &input, None, None)
                        .await?;
                    let start_res = start
                        .get("result")
                        .ok_or_else(|| format!("events/poll ticks open failed: {start}"))?;
                    let mut cursor = start_res["cursor"]
                        .as_str()
                        .ok_or_else(|| format!("events/poll ticks missing cursor: {start_res}"))?
                        .to_owned();
                    poll_trace.step("PollOpen", &label);
                    let mut got = Vec::new();
                    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
                    while got.len() < usize::from(*count) {
                        let rpc = send_mcp_poll(
                            &client,
                            endpoint,
                            "fixture.ticks",
                            &input,
                            Some(&cursor),
                            None,
                        )
                        .await?;
                        let res = rpc
                            .get("result")
                            .ok_or_else(|| format!("events/poll ticks read failed: {rpc}"))?;
                        poll_trace.step("PollRenew", &label);
                        if let Some(cur) = res["cursor"].as_str() {
                            cursor = cur.to_owned();
                        }
                        if let Some(events) = res["events"].as_array() {
                            for ev in events {
                                got.push(ev["data"].clone());
                            }
                        }
                        if got.len() >= usize::from(*count) {
                            break;
                        }
                        if tokio::time::Instant::now() >= deadline {
                            return Err(format!(
                                "poll ticks({count}) timed out with {:?}",
                                got
                            ));
                        }
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                    poll_trace.step("SubCompletes", &label);
                    let expected: Vec<Value> =
                        (1..=i64::from(*count)).map(|n| json!({ "n": n })).collect();
                    if got != expected {
                        return Err(format!(
                            "events/poll fixture.ticks({count}) gave {got:?}, expected {expected:?}"
                        ));
                    }
                }
                ScheduleAction::PollBroken => {
                    if transport != Transport::Mcp {
                        continue;
                    }
                    let label = "fixture.broken {}".to_owned();
                    let first = send_mcp_poll(&client, endpoint, "fixture.broken", &json!({}), None, None).await?;
                    let open_rpc = if first.get("error").is_some() {
                        send_mcp_poll(&client, endpoint, "fixture.broken", &json!({}), None, None).await?
                    } else {
                        first
                    };
                    let open_res = open_rpc
                        .get("result")
                        .ok_or_else(|| format!("events/poll broken open failed: {open_rpc}"))?;
                    let mut cursor = open_res["cursor"]
                        .as_str()
                        .ok_or_else(|| format!("events/poll broken missing cursor: {open_res}"))?
                        .to_owned();
                    poll_trace.step("PollOpen", &label);
                    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
                    loop {
                        let rpc = send_mcp_poll(
                            &client,
                            endpoint,
                            "fixture.broken",
                            &json!({}),
                            Some(&cursor),
                            None,
                        )
                        .await?;
                        if let Some(err) = rpc.get("error") {
                            poll_trace.step("SubFailsInternal", &label);
                            poll_trace.step("PollReportsInternal", &label);
                            if err["code"].as_i64() != Some(-32603) {
                                return Err(format!(
                                    "events/poll fixture.broken expected -32603, got {err}"
                                ));
                            }
                            break;
                        }
                        if let Some(cur) = rpc["result"]["cursor"].as_str() {
                            cursor = cur.to_owned();
                        }
                        poll_trace.step("PollRenew", &label);
                        if tokio::time::Instant::now() >= deadline {
                            return Err("events/poll fixture.broken timed out waiting for -32603".to_owned());
                        }
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                }
                ScheduleAction::PollFailStart { kind } => {
                    if transport != Transport::Mcp {
                        continue;
                    }
                    let input = kind.input();
                    let label = format!("fixture.guarded ({})", kind.as_str());
                    let rpc = send_mcp_poll(
                        &client,
                        endpoint,
                        "fixture.guarded",
                        &input,
                        None,
                        None,
                    )
                    .await?;
                    let err = rpc
                        .get("error")
                        .ok_or_else(|| format!("events/poll fixture.guarded expected error: {rpc}"))?;
                    poll_trace.step("PollFailStart", &label);
                    let expected_code = match kind {
                        GuardKind::Unauthenticated | GuardKind::Forbidden => -32024,
                        GuardKind::RateLimited => -32025,
                    };
                    if err["code"].as_i64() != Some(expected_code)
                        || err["data"]["kind"].as_str() != Some(kind.as_str())
                    {
                        return Err(format!(
                            "events/poll fixture.guarded({}) gave unexpected error: {err}",
                            kind.as_str()
                        ));
                    }
                }
                ScheduleAction::Close => break,
            }
        }
        Ok(())
    }
    .await;

    for (_, hold) in active_holds.drain() {
        hold_trace.step("Release", &hold.call_id);
        let _ = invoke(target, "fixture.release", &json!({ "key": hold.key })).await;
        let _ = tokio::time::timeout(Duration::from_secs(3), hold.join).await;
    }
    for (_, mut watch) in active_watches.drain() {
        session_trace.step("CancelSub", &watch.sub_id);
        if let Some(tx) = watch.cancel_tx.take() {
            let _ = tx.send(());
        }
        let _ = tokio::time::timeout(Duration::from_secs(3), watch.join).await;
    }
    if let Some(capnp) = capnp_client {
        capnp.close().await;
    }

    let hold_steps = hold_trace.snapshot();
    if !hold_steps.is_empty() {
        everystate_check("fixture", "schedule held calls", 0, &hold_steps)?;
    }
    let session_steps = session_trace.snapshot();
    if !session_steps.is_empty() {
        everystate_check("session", "schedule session", 0, &session_steps)?;
    }
    let poll_steps = poll_trace.snapshot();
    if !poll_steps.is_empty() {
        everystate_check("poll", "schedule poll leases", 0, &poll_steps)?;
    }

    execute_result
}
