use std::collections::HashMap;
use std::ops::ControlFlow;
use std::sync::{Arc, Mutex};
use std::time::Duration;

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
use uuid::Uuid;

use crate::fixture::{Fixture, fixture_app};
use crate::workers::everystate_check;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Transport {
    Http,
    Mcp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EventMode {
    Sse,
    WebSocket,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ScheduleAction {
    Echo { text: String },
    Refuse,
    Crash,
    InvalidEcho,
    Hold { slot: u8 },
    Release { slot: u8 },
    CancelCall { slot: u8 },
    Watch { slot: u8, mode: EventMode },
    Signal { slot: u8, value: String },
    CancelSub { slot: u8 },
    Ticks { count: u8, mode: EventMode },
    Broken { mode: EventMode },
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
        ScheduleAction::Close => 4,
        ScheduleAction::Echo { text } => 5 + text.len() as u64,
        ScheduleAction::Hold { slot } => 6 + u64::from(*slot),
        ScheduleAction::Release { slot } => 6 + u64::from(*slot),
        ScheduleAction::CancelCall { slot } => 6 + u64::from(*slot),
        ScheduleAction::Watch { slot, mode } => {
            8 + u64::from(*slot) + u64::from(*mode == EventMode::WebSocket)
        }
        ScheduleAction::Signal { slot, value } => 8 + u64::from(*slot) + value.len() as u64,
        ScheduleAction::CancelSub { slot } => 7 + u64::from(*slot),
        ScheduleAction::Ticks { count, mode } => {
            7 + u64::from(*count) + u64::from(*mode == EventMode::WebSocket)
        }
        ScheduleAction::Broken { mode } => 7 + u64::from(*mode == EventMode::WebSocket),
    }
}

pub fn schedule_size(schedule: &Schedule) -> u64 {
    schedule.actions.iter().map(|a| 2 + action_size(a)).sum()
}

pub fn is_valid_schedule(schedule: &Schedule) -> bool {
    if schedule.actions.is_empty() || schedule.actions.len() > 10 {
        return false;
    }
    schedule.actions.iter().all(|action| match action {
        ScheduleAction::Echo { text } => text.len() <= 24,
        ScheduleAction::Signal { slot, value } => *slot < 4 && value.len() <= 24,
        ScheduleAction::Hold { slot }
        | ScheduleAction::Release { slot }
        | ScheduleAction::CancelCall { slot }
        | ScheduleAction::Watch { slot, .. }
        | ScheduleAction::CancelSub { slot } => *slot < 4,
        ScheduleAction::Ticks { count, .. } => *count <= 5,
        ScheduleAction::Refuse
        | ScheduleAction::Crash
        | ScheduleAction::InvalidEcho
        | ScheduleAction::Broken { .. }
        | ScheduleAction::Close => true,
    })
}

const TEXTS: &[&str] = &["alpha", "beta", "hello", "", "x-1", "café"];

fn gen_mode(g: &mut Source) -> EventMode {
    if g.bool_with(0.45) {
        EventMode::WebSocket
    } else {
        EventMode::Sse
    }
}

fn gen_action(g: &mut Source) -> ScheduleAction {
    match g.int(0u8..=99) {
        0..=11 => ScheduleAction::Echo {
            text: TEXTS[g.index(TEXTS.len())].to_owned(),
        },
        12..=17 => ScheduleAction::Refuse,
        18..=22 => ScheduleAction::Crash,
        23..=29 => ScheduleAction::InvalidEcho,
        30..=45 => ScheduleAction::Hold {
            slot: g.int(0u8..=3),
        },
        46..=55 => ScheduleAction::Release {
            slot: g.int(0u8..=3),
        },
        56..=65 => ScheduleAction::CancelCall {
            slot: g.int(0u8..=3),
        },
        66..=74 => ScheduleAction::Watch {
            slot: g.int(0u8..=2),
            mode: gen_mode(g),
        },
        75..=81 => ScheduleAction::Signal {
            slot: g.int(0u8..=2),
            value: TEXTS[g.index(TEXTS.len())].to_owned(),
        },
        82..=87 => ScheduleAction::CancelSub {
            slot: g.int(0u8..=2),
        },
        88..=93 => ScheduleAction::Ticks {
            count: g.int(0u8..=3),
            mode: gen_mode(g),
        },
        94..=96 => ScheduleAction::Broken { mode: gen_mode(g) },
        _ => ScheduleAction::Close,
    }
}

fn generate_schedule(g: &mut Source) -> Schedule {
    let len = g.int(1usize..=8);
    let mut actions = Vec::with_capacity(len);
    for _ in 0..len {
        actions.push(gen_action(g));
    }
    Schedule { actions }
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
    mcp: McpSurface<Fixture>,
    pub http_url: String,
    pub mcp_url: String,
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
        let mcp = McpSurface::new(app, context, McpOptions::new("fixture", "0.0.0"));
        let mcp_handler: Arc<dyn Handler> = Arc::new(mcp.clone());
        let served = serve(
            "127.0.0.1:0".parse().expect("loopback socket addr"),
            vec![("/api".into(), http), ("/mcp".into(), mcp_handler)],
        )
        .await
        .expect("start in-process rust server");
        let base = served.url();
        InProcessRustServer {
            served: Some(served),
            mcp,
            http_url: format!("{base}/api"),
            mcp_url: format!("{base}/mcp"),
        }
    }

    pub async fn close(mut self) {
        if let Some(served) = self.served.take() {
            served.close().await;
        }
        self.mcp.close().await;
    }
}

type HttpClient = Client<hyper_util::client::legacy::connect::HttpConnector, Full<Bytes>>;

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

    fn push(&self, step: Value) {
        self.steps.lock().unwrap().push(step);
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

async fn invoke_http(
    client: &HttpClient,
    base: &str,
    id: &str,
    input: &Value,
) -> Result<Value, String> {
    let url = format!("{base}/capabilities/{id}");
    let body = serde_json::to_vec(input).expect("serialize input");
    let req = Request::builder()
        .method(Method::POST)
        .uri(&url)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Full::new(Bytes::from(body)))
        .map_err(|err| format!("build request: {err}"))?;
    let resp = client
        .request(req)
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
    let rpc_id = Uuid::new_v4().to_string();
    let payload = json!({
        "jsonrpc": "2.0",
        "id": rpc_id,
        "method": "tools/call",
        "params": {
            "name": id,
            "arguments": input,
            "_meta": {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {}
            }
        }
    });
    let body = serde_json::to_vec(&payload).expect("serialize mcp request");
    let req = Request::builder()
        .method(Method::POST)
        .uri(url)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json, text/event-stream")
        .header("MCP-Protocol-Version", "2026-07-28")
        .header("Mcp-Method", "tools/call")
        .header("Mcp-Name", id)
        .body(Full::new(Bytes::from(body)))
        .map_err(|err| format!("build mcp request: {err}"))?;
    let resp = client
        .request(req)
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
        let parsed: Value = serde_json::from_str(text).unwrap_or(json!({ "kind": "internal" }));
        return Ok(parsed);
    }
    if let Some(err) = rpc.get("error") {
        let code = err.get("code").and_then(Value::as_i64).unwrap_or(0);
        if code == -32602 {
            return Ok(json!({ "kind": "unknown-capability", "message": err["message"] }));
        }
        return Ok(json!({ "kind": "internal", "message": err["message"] }));
    }
    Err(format!("unexpected MCP response: {rpc}"))
}

async fn invoke(
    client: &HttpClient,
    transport: Transport,
    endpoint: &str,
    id: &str,
    input: &Value,
) -> Result<Value, String> {
    match transport {
        Transport::Http => invoke_http(client, endpoint, id, input).await,
        Transport::Mcp => invoke_mcp(client, endpoint, id, input).await,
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
            buffer = buffer.replace("\r\n", "\n");
            while let Some(idx) = buffer.find("\n\n") {
                let raw = buffer[..idx].to_owned();
                buffer = buffer[idx + 2..].to_owned();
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
    }
    Ok(())
}

async fn run_http_sse_finite(
    client: &HttpClient,
    base: &str,
    event: &str,
    input: &Value,
    sub_id: &str,
    trace: &Trace,
) -> Result<Vec<Value>, String> {
    trace.push(json!({ "action": "Subscribe", "id": sub_id }));
    let url = format!("{base}/events/{event}");
    let body = serde_json::to_vec(input).expect("serialize event input");
    let req = Request::builder()
        .method(Method::POST)
        .uri(&url)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Full::new(Bytes::from(body)))
        .map_err(|err| format!("build sse request: {err}"))?;
    let resp = client
        .request(req)
        .await
        .map_err(|err| format!("sse request {url}: {err}"))?;
    let status = resp.status().as_u16();
    let is_sse = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/event-stream"));
    if status != 200 || !is_sse {
        let bytes = resp
            .into_body()
            .collect()
            .await
            .map_err(|err| format!("read error body: {err}"))?
            .to_bytes();
        let parsed: Value = serde_json::from_slice(&bytes).unwrap_or(json!({ "kind": "internal" }));
        trace.push(
            json!({ "action": "SubscriptionFails", "id": sub_id, "value": outcome_name(&parsed) }),
        );
        return Err(format!(
            "subscription failed with status {status}: {parsed}"
        ));
    }
    trace.push(json!({ "action": "SubscriptionStarts", "id": sub_id }));
    let mut payloads = Vec::new();
    read_sse_stream(resp, |event_name, data| match event_name {
        "next" => {
            trace.push(json!({ "action": "Occurrence", "id": sub_id }));
            if let Ok(occ) = serde_json::from_str::<Value>(data) {
                payloads.push(occ["data"].clone());
            }
        }
        "complete" => {
            trace.push(json!({ "action": "SubscriptionEnds", "id": sub_id, "value": "complete" }));
        }
        "error" => {
            trace.push(json!({ "action": "SubscriptionEnds", "id": sub_id, "value": "internal" }));
        }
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
    trace.push(json!({ "action": "Subscribe", "id": sub_id }));
    let rpc_id = Uuid::new_v4().to_string();
    let payload = json!({
        "jsonrpc": "2.0",
        "id": rpc_id,
        "method": "events/stream",
        "params": {
            "name": event,
            "arguments": input,
            "_meta": {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {}
            }
        }
    });
    let body = serde_json::to_vec(&payload).expect("serialize mcp sse request");
    let req = Request::builder()
        .method(Method::POST)
        .uri(url)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json, text/event-stream")
        .header("MCP-Protocol-Version", "2026-07-28")
        .header("Mcp-Method", "events/stream")
        .header("Mcp-Name", event)
        .body(Full::new(Bytes::from(body)))
        .map_err(|err| format!("build mcp sse request: {err}"))?;
    let resp = client
        .request(req)
        .await
        .map_err(|err| format!("mcp sse request {event}: {err}"))?;
    let is_sse = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/event-stream"));
    if !is_sse {
        let bytes = resp
            .into_body()
            .collect()
            .await
            .map_err(|err| format!("read mcp error body: {err}"))?
            .to_bytes();
        trace.push(json!({ "action": "SubscriptionFails", "id": sub_id, "value": "internal" }));
        return Err(format!(
            "mcp events/stream did not return SSE: {}",
            String::from_utf8_lossy(&bytes)
        ));
    }
    let mut payloads = Vec::new();
    let mut started = false;
    read_sse_stream(resp, |_event_name, data| {
        let Ok(msg) = serde_json::from_str::<Value>(data) else {
            return;
        };
        if let Some(method) = msg.get("method").and_then(Value::as_str) {
            if method == "notifications/events/active" {
                started = true;
                trace.push(json!({ "action": "SubscriptionStarts", "id": sub_id }));
            } else if method == "notifications/events/event" {
                trace.push(json!({ "action": "Occurrence", "id": sub_id }));
                payloads.push(msg["params"]["data"].clone());
            }
        } else if msg.get("id").is_some() {
            if msg.get("error").is_some() {
                if started {
                    trace.push(
                        json!({ "action": "SubscriptionEnds", "id": sub_id, "value": "internal" }),
                    );
                } else {
                    trace.push(
                        json!({ "action": "SubscriptionFails", "id": sub_id, "value": "internal" }),
                    );
                }
            } else {
                trace.push(
                    json!({ "action": "SubscriptionEnds", "id": sub_id, "value": "complete" }),
                );
            }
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
    ws.send(WsMessage::Text(
        json!({ "type": "connection_init" }).to_string().into(),
    ))
    .await
    .map_err(|err| format!("ws init send: {err}"))?;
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

    trace.push(json!({ "action": "Subscribe", "id": sub_id }));
    ws.send(WsMessage::Text(
        json!({
            "type": "subscribe",
            "id": sub_id,
            "event": event,
            "input": input
        })
        .to_string()
        .into(),
    ))
    .await
    .map_err(|err| format!("ws subscribe send: {err}"))?;

    let mut payloads = Vec::new();
    let mut started = false;
    while let Some(msg) = ws.next().await {
        let msg = msg.map_err(|err| format!("ws read: {err}"))?;
        let WsMessage::Text(text) = msg else {
            continue;
        };
        let parsed: Value = serde_json::from_str(&text)
            .map_err(|err| format!("ws message parse: {err}: {text}"))?;
        match parsed["type"].as_str() {
            Some("ping") => {
                let _ = ws
                    .send(WsMessage::Text(
                        json!({ "type": "pong" }).to_string().into(),
                    ))
                    .await;
            }
            Some("subscribed") => {
                started = true;
                trace.push(json!({ "action": "SubscriptionStarts", "id": sub_id }));
            }
            Some("next") => {
                trace.push(json!({ "action": "Occurrence", "id": sub_id }));
                payloads.push(parsed["payload"]["data"].clone());
            }
            Some("complete") => {
                trace.push(
                    json!({ "action": "SubscriptionEnds", "id": sub_id, "value": "complete" }),
                );
                break;
            }
            Some("error") => {
                if started {
                    trace.push(
                        json!({ "action": "SubscriptionEnds", "id": sub_id, "value": "internal" }),
                    );
                } else {
                    let kind = outcome_name(&parsed["payload"]);
                    trace.push(
                        json!({ "action": "SubscriptionFails", "id": sub_id, "value": kind }),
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

pub async fn run_schedule(
    schedule: &Schedule,
    transport: Transport,
    endpoint: &str,
) -> Result<(), String> {
    let client = make_client();
    let run_id = Uuid::new_v4().simple().to_string();
    let hold_trace = Trace::new();
    let session_trace = Trace::new();
    let mut call_seq: u32 = 0;
    let mut sub_seq: u32 = 0;
    let mut active_holds: HashMap<u8, ActiveHold> = HashMap::new();
    let mut active_watches: HashMap<u8, ActiveWatch> = HashMap::new();

    let execute_result: Result<(), String> = async {
        for action in &schedule.actions {
            match action {
                ScheduleAction::Echo { text } => {
                    call_seq += 1;
                    let cid = format!("e{call_seq}");
                    session_trace.push(json!({ "action": "Call", "id": cid }));
                    let outcome = invoke(&client, transport, endpoint, "fixture.echo", &json!({ "text": text })).await?;
                    session_trace.push(json!({ "action": "CallEnds", "id": cid, "value": outcome_name(&outcome) }));
                    if outcome != json!({ "ok": true, "value": { "text": text } }) {
                        return Err(format!("fixture.echo({text:?}) returned {outcome}"));
                    }
                }
                ScheduleAction::Refuse => {
                    call_seq += 1;
                    let cid = format!("r{call_seq}");
                    session_trace.push(json!({ "action": "Call", "id": cid }));
                    let outcome = invoke(&client, transport, endpoint, "fixture.refuse", &json!({})).await?;
                    session_trace.push(json!({ "action": "CallEnds", "id": cid, "value": outcome_name(&outcome) }));
                    if outcome.get("ok") != Some(&json!(false))
                        || outcome["error"]["_tag"] != json!("Refused")
                    {
                        return Err(format!("fixture.refuse returned {outcome}"));
                    }
                }
                ScheduleAction::Crash => {
                    call_seq += 1;
                    let cid = format!("x{call_seq}");
                    session_trace.push(json!({ "action": "Call", "id": cid }));
                    let outcome = invoke(&client, transport, endpoint, "fixture.crash", &json!({})).await?;
                    session_trace.push(json!({ "action": "CallEnds", "id": cid, "value": outcome_name(&outcome) }));
                    if outcome["kind"] != json!("internal") {
                        return Err(format!("fixture.crash returned {outcome}"));
                    }
                }
                ScheduleAction::InvalidEcho => {
                    let before = invoke(&client, transport, endpoint, "fixture.starts", &json!({})).await?;
                    let before_echo = before["value"]["echo"]
                        .as_u64()
                        .ok_or_else(|| format!("fixture.starts missing echo count: {before}"))?;
                    call_seq += 1;
                    let cid = format!("i{call_seq}");
                    session_trace.push(json!({ "action": "Call", "id": cid }));
                    let outcome = invoke(&client, transport, endpoint, "fixture.echo", &json!({ "text": 0 })).await?;
                    session_trace.push(json!({ "action": "CallEnds", "id": cid, "value": outcome_name(&outcome) }));
                    if outcome["kind"] != json!("invalid-input") {
                        return Err(format!("invalid fixture.echo returned {outcome}"));
                    }
                    let after = invoke(&client, transport, endpoint, "fixture.starts", &json!({})).await?;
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
                    hold_trace.push(json!({ "action": "Call", "id": cid }));
                    let (cancel_tx, cancel_rx) = oneshot::channel::<()>();
                    let client_clone = make_client();
                    let endpoint_clone = endpoint.to_owned();
                    let key_clone = key.clone();
                    let cid_clone = cid.clone();
                    let trace_clone = hold_trace.clone();
                    let join = tokio::spawn(async move {
                        let hold_input = json!({ "key": key_clone });
                        tokio::select! {
                            biased;
                            _ = cancel_rx => {
                                trace_clone.push(json!({ "action": "CallEnds", "id": cid_clone, "value": "cancelled" }));
                                Ok(None)
                            }
                            res = invoke(&client_clone, transport, &endpoint_clone, "fixture.hold", &hold_input) => {
                                match res {
                                    Ok(outcome) => {
                                        trace_clone.push(json!({ "action": "CallEnds", "id": cid_clone, "value": outcome_name(&outcome) }));
                                        Ok(Some(outcome))
                                    }
                                    Err(err) => Err(err),
                                }
                            }
                        }
                    });
                    let key_wait = key.clone();
                    wait_until("fixture.hold key appears in fixture.held", || async {
                        let held = invoke(&client, transport, endpoint, "fixture.held", &json!({})).await?;
                        Ok(held["value"]["keys"]
                            .as_array()
                            .is_some_and(|arr| arr.iter().any(|v| v.as_str() == Some(key_wait.as_str()))))
                    })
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
                    hold_trace.push(json!({ "action": "Release", "id": hold.call_id }));
                    let _ = invoke(
                        &client,
                        transport,
                        endpoint,
                        "fixture.release",
                        &json!({ "key": hold.key }),
                    )
                    .await?;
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
                    hold_trace.push(json!({ "action": "CancelCall", "id": hold.call_id }));
                    if let Some(tx) = hold.cancel_tx.take() {
                        let _ = tx.send(());
                    }
                    let _ = tokio::time::timeout(Duration::from_secs(5), hold.join)
                        .await
                        .map_err(|_| format!("cancelled hold {} did not stop", hold.key))?;
                    let key_wait = hold.key.clone();
                    wait_until("cancelled hold key disappears from fixture.held", || async {
                        let held = invoke(&client, transport, endpoint, "fixture.held", &json!({})).await?;
                        Ok(held["value"]["keys"]
                            .as_array()
                            .is_some_and(|arr| !arr.iter().any(|v| v.as_str() == Some(key_wait.as_str()))))
                    })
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
                    let received_clone = received.clone();
                    let endpoint_clone = endpoint.to_owned();
                    let key_clone = key.clone();
                    let sid_clone = sid.clone();
                    let trace_clone = session_trace.clone();
                    let use_ws = transport == Transport::Http && *mode == EventMode::WebSocket;
                    trace_clone.push(json!({ "action": "Subscribe", "id": sid }));
                    let join = tokio::spawn(async move {
                        let mut started_tx = Some(started_tx);
                        let mut started = false;
                        if use_ws {
                            let ws_url = format!("{}/events", endpoint_clone.replacen("http://", "ws://", 1));
                            let Ok(mut req) = ws_url.into_client_request() else { return };
                            req.headers_mut().insert(
                                "Sec-WebSocket-Protocol",
                                HeaderValue::from_static("acidcat.events.v1"),
                            );
                            let Ok((mut ws, _)) = tokio_tungstenite::connect_async(req).await else { return };
                            let _ = ws.send(WsMessage::Text(json!({ "type": "connection_init" }).to_string().into())).await;
                            let _ = ws.next().await;
                            let _ = ws.send(WsMessage::Text(
                                json!({ "type": "subscribe", "id": sid_clone, "event": "fixture.watch", "input": { "key": key_clone } })
                                    .to_string()
                                    .into(),
                            )).await;
                            let mut cancel_rx = cancel_rx;
                            loop {
                                tokio::select! {
                                    biased;
                                    _ = &mut cancel_rx => {
                                        let _ = ws.send(WsMessage::Text(json!({ "type": "complete", "id": sid_clone }).to_string().into())).await;
                                        let _ = ws.close(None).await;
                                        let action = if started { "SubscriptionEnds" } else { "SubscriptionFails" };
                                        trace_clone.push(json!({ "action": action, "id": sid_clone, "value": "cancelled" }));
                                        break;
                                    }
                                    msg = ws.next() => {
                                        let Some(Ok(WsMessage::Text(text))) = msg else { break };
                                        let Ok(parsed) = serde_json::from_str::<Value>(&text) else { continue };
                                        match parsed["type"].as_str() {
                                            Some("ping") => {
                                                let _ = ws.send(WsMessage::Text(json!({ "type": "pong" }).to_string().into())).await;
                                            }
                                            Some("subscribed") => {
                                                started = true;
                                                trace_clone.push(json!({ "action": "SubscriptionStarts", "id": sid_clone }));
                                                if let Some(tx) = started_tx.take() {
                                                    let _ = tx.send(());
                                                }
                                            }
                                            Some("next") => {
                                                trace_clone.push(json!({ "action": "Occurrence", "id": sid_clone }));
                                                if let Some(val) = parsed["payload"]["data"]["value"].as_str() {
                                                    received_clone.lock().unwrap().push(val.to_owned());
                                                }
                                            }
                                            Some("complete") => {
                                                trace_clone.push(json!({ "action": "SubscriptionEnds", "id": sid_clone, "value": "complete" }));
                                                break;
                                            }
                                            _ => {}
                                        }
                                    }
                                }
                            }
                        } else {
                            let client_clone = make_client();
                            let req = match transport {
                                Transport::Http => Request::builder()
                                    .method(Method::POST)
                                    .uri(format!("{endpoint_clone}/events/fixture.watch"))
                                    .header(header::CONTENT_TYPE, "application/json")
                                    .body(Full::new(Bytes::from(
                                        serde_json::to_vec(&json!({ "key": key_clone })).unwrap(),
                                    )))
                                    .unwrap(),
                                Transport::Mcp => {
                                    let rpc_id = Uuid::new_v4().to_string();
                                    Request::builder()
                                        .method(Method::POST)
                                        .uri(&endpoint_clone)
                                        .header(header::CONTENT_TYPE, "application/json")
                                        .header(header::ACCEPT, "application/json, text/event-stream")
                                        .header("MCP-Protocol-Version", "2026-07-28")
                                        .header("Mcp-Method", "events/stream")
                                        .header("Mcp-Name", "fixture.watch")
                                        .body(Full::new(Bytes::from(
                                            serde_json::to_vec(&json!({
                                                "jsonrpc": "2.0",
                                                "id": rpc_id,
                                                "method": "events/stream",
                                                "params": {
                                                    "name": "fixture.watch",
                                                    "arguments": { "key": key_clone },
                                                    "_meta": {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {}
            }
                                                }
                                            }))
                                            .unwrap(),
                                        )))
                                        .unwrap()
                                }
                            };
                            let Ok(resp) = client_clone.request(req).await else { return };
                            if transport == Transport::Http {
                                started = true;
                                trace_clone.push(json!({ "action": "SubscriptionStarts", "id": sid_clone }));
                                if let Some(tx) = started_tx.take() {
                                    let _ = tx.send(());
                                }
                            }
                            let mut cancel_rx = cancel_rx;
                            let mut body = resp.into_body();
                            let mut buffer = String::new();
                            loop {
                                tokio::select! {
                                    biased;
                                    _ = &mut cancel_rx => {
                                        drop(body);
                                        let action = if started { "SubscriptionEnds" } else { "SubscriptionFails" };
                                        trace_clone.push(json!({ "action": action, "id": sid_clone, "value": "cancelled" }));
                                        break;
                                    }
                                    frame = body.frame() => {
                                        let Some(Ok(frame)) = frame else { break };
                                        let Some(data) = frame.data_ref() else { continue };
                                        buffer.push_str(&String::from_utf8_lossy(data));
                                        buffer = buffer.replace("\r\n", "\n");
                                        while let Some(idx) = buffer.find("\n\n") {
                                            let raw = buffer[..idx].to_owned();
                                            buffer = buffer[idx + 2..].to_owned();
                                            let mut ev = String::new();
                                            let mut dl = Vec::new();
                                            for line in raw.lines() {
                                                if let Some(rest) = line.strip_prefix("event:") {
                                                    ev = rest.trim().to_owned();
                                                } else if let Some(rest) = line.strip_prefix("data:") {
                                                    dl.push(rest.strip_prefix(' ').unwrap_or(rest).to_owned());
                                                }
                                            }
                                            let text = dl.join("\n");
                                            if transport == Transport::Http && ev == "next" {
                                                trace_clone.push(json!({ "action": "Occurrence", "id": sid_clone }));
                                                if let Ok(occ) = serde_json::from_str::<Value>(&text)
                                                    && let Some(val) = occ["data"]["value"].as_str()
                                                {
                                                    received_clone.lock().unwrap().push(val.to_owned());
                                                }
                                            } else if transport == Transport::Mcp
                                                && let Ok(msg) = serde_json::from_str::<Value>(&text)
                                            {
                                                if msg["method"] == "notifications/events/active" {
                                                    started = true;
                                                    trace_clone.push(json!({ "action": "SubscriptionStarts", "id": sid_clone }));
                                                    if let Some(tx) = started_tx.take() {
                                                        let _ = tx.send(());
                                                    }
                                                } else if msg["method"] == "notifications/events/event" {
                                                    trace_clone.push(json!({ "action": "Occurrence", "id": sid_clone }));
                                                    if let Some(val) = msg["params"]["data"]["value"].as_str() {
                                                        received_clone.lock().unwrap().push(val.to_owned());
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    });
                    let _ = tokio::time::timeout(Duration::from_secs(5), started_rx)
                        .await
                        .map_err(|_| format!("watch {key} did not start"))?;
                    let key_wait = key.clone();
                    wait_until("watch key appears in fixture.watching", || async {
                        let watching = invoke(&client, transport, endpoint, "fixture.watching", &json!({})).await?;
                        Ok(watching["value"]["keys"]
                            .as_array()
                            .is_some_and(|arr| arr.iter().any(|v| v.as_str() == Some(key_wait.as_str()))))
                    })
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
                        &client,
                        transport,
                        endpoint,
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
                        Ok(guard.len() > before_len && guard.last().map(String::as_str) == Some(expected.as_str()))
                    })
                    .await?;
                }
                ScheduleAction::CancelSub { slot } => {
                    let Some(mut watch) = active_watches.remove(slot) else {
                        continue;
                    };
                    session_trace.push(json!({ "action": "CancelSub", "id": watch.sub_id }));
                    if let Some(tx) = watch.cancel_tx.take() {
                        let _ = tx.send(());
                    }
                    let _ = tokio::time::timeout(Duration::from_secs(5), watch.join).await;
                    let key_wait = watch.key.clone();
                    wait_until("cancelled watch key disappears from fixture.watching", || async {
                        let watching = invoke(&client, transport, endpoint, "fixture.watching", &json!({})).await?;
                        Ok(watching["value"]["keys"]
                            .as_array()
                            .is_some_and(|arr| !arr.iter().any(|v| v.as_str() == Some(key_wait.as_str()))))
                    })
                    .await?;
                }
                ScheduleAction::Ticks { count, mode } => {
                    sub_seq += 1;
                    let sid = format!("t{sub_seq}");
                    let input = json!({ "count": count });
                    let payloads = match (transport, mode) {
                        (Transport::Http, EventMode::Sse) => {
                            run_http_sse_finite(&client, endpoint, "fixture.ticks", &input, &sid, &session_trace).await?
                        }
                        (Transport::Http, EventMode::WebSocket) => {
                            run_ws_finite(endpoint, "fixture.ticks", &input, &sid, &session_trace).await?
                        }
                        (Transport::Mcp, _) => {
                            run_mcp_sse_finite(&client, endpoint, "fixture.ticks", &input, &sid, &session_trace).await?
                        }
                    };
                    let expected: Vec<Value> = (1..=i64::from(*count)).map(|n| json!({ "n": n })).collect();
                    if payloads != expected {
                        return Err(format!("fixture.ticks({count}) payloads={payloads:?}, expected={expected:?}"));
                    }
                }
                ScheduleAction::Broken { mode } => {
                    sub_seq += 1;
                    let sid = format!("b{sub_seq}");
                    let payloads = match (transport, mode) {
                        (Transport::Http, EventMode::Sse) => {
                            run_http_sse_finite(&client, endpoint, "fixture.broken", &json!({}), &sid, &session_trace).await?
                        }
                        (Transport::Http, EventMode::WebSocket) => {
                            run_ws_finite(endpoint, "fixture.broken", &json!({}), &sid, &session_trace).await?
                        }
                        (Transport::Mcp, _) => {
                            run_mcp_sse_finite(&client, endpoint, "fixture.broken", &json!({}), &sid, &session_trace).await?
                        }
                    };
                    if payloads != vec![json!({ "n": 1 })] {
                        return Err(format!("fixture.broken payloads={payloads:?}, expected [{{n:1}}]"));
                    }
                }
                ScheduleAction::Close => {
                    break;
                }
            }
        }
        Ok(())
    }
    .await;

    for (_, hold) in active_holds.drain() {
        hold_trace.push(json!({ "action": "Release", "id": hold.call_id }));
        let _ = invoke(
            &client,
            transport,
            endpoint,
            "fixture.release",
            &json!({ "key": hold.key }),
        )
        .await;
        let _ = tokio::time::timeout(Duration::from_secs(3), hold.join).await;
    }
    for (_, mut watch) in active_watches.drain() {
        session_trace.push(json!({ "action": "CancelSub", "id": watch.sub_id }));
        if let Some(tx) = watch.cancel_tx.take() {
            let _ = tx.send(());
        }
        let _ = tokio::time::timeout(Duration::from_secs(3), watch.join).await;
    }

    let hold_steps = hold_trace.snapshot();
    if !hold_steps.is_empty() {
        everystate_check("fixture", "schedule held calls", 0, &hold_steps)?;
    }
    let session_steps = session_trace.snapshot();
    if !session_steps.is_empty() {
        everystate_check("session", "schedule session", 0, &session_steps)?;
    }

    execute_result
}
