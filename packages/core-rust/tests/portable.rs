use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use acid_cat_core::http::ws::{
    self, ACK, CLOSE_REASON_MAX_BYTES, ClientMessage, PING, PONG, REFUSAL_CODE_OFFSET, SUBPROTOCOL,
    ServerMessage, close_codes,
};
use acid_cat_core::http::{HttpOptions, HttpSurface};
use acid_cat_core::remote::{Handler, Refusal, ResponseBody, request_body};
use acid_cat_core::{
    App, Application, Availability, CallFailure, Capability, Declarations, Defect, Emitted, Event,
    FilterOp, Kind, NoFailure, Occurrence, Outcome, Provider, ProviderCall, Session, Skill,
    SubscribeOptions, Target, fail, fail_call, lazy_provider_with,
};
use bytes::Bytes;
#[cfg(not(feature = "native"))]
use futures::executor::block_on;
use futures::stream;
use http::{HeaderMap, HeaderValue, Request, header};
use http_body_util::{BodyExt, Empty, Full};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

async fn json_body(response: http::Response<ResponseBody>) -> Value {
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    serde_json::from_slice(&bytes).unwrap()
}

fn run_async<F: std::future::Future>(future: F) -> F::Output {
    #[cfg(not(feature = "native"))]
    {
        block_on(future)
    }
    #[cfg(feature = "native")]
    {
        tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .expect("current-thread runtime builds")
            .block_on(future)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Cool,
    Heat,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Status {
    power: bool,
    mode: Mode,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
struct PowerInput {
    on: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "_tag")]
enum PowerFailure {
    Offline {},
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
struct FilterInput {
    #[serde(default)]
    r#where: Option<Vec<ModeFilter>>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(tag = "field")]
enum ModeFilter {
    #[serde(rename = "mode")]
    Mode { op: FilterOp, values: Vec<Mode> },
}

struct Services {
    online: watch::Sender<Availability>,
    status: watch::Sender<Status>,
    defects: Arc<AtomicBool>,
    events_to_emit: Vec<Result<Emitted<Status>, Defect>>,
}

impl Services {
    fn new() -> Arc<Self> {
        let (online, _) = watch::channel(Availability::Available);
        let (status, _) = watch::channel(Status {
            power: false,
            mode: Mode::Cool,
        });
        Arc::new(Self {
            online,
            status,
            defects: Arc::new(AtomicBool::new(false)),
            events_to_emit: vec![
                Ok(Emitted::new(Status {
                    power: true,
                    mode: Mode::Cool,
                })
                .cursor("c-1")),
                Ok(Emitted::new(Status {
                    power: true,
                    mode: Mode::Heat,
                })
                .event_id("evt-2")
                .timestamp("2026-01-01T00:00:00.000Z")
                .cursor("c-2")),
            ],
        })
    }
}

fn mode_schema() -> Value {
    json!({ "enum": ["cool", "heat"] })
}

fn status_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "power": { "type": "boolean" },
            "mode": { "$ref": "#/$defs/Mode" }
        },
        "required": ["power", "mode"]
    })
}

fn power_set_decl<C>() -> Capability<C, PowerInput, Status, PowerFailure, PowerInput> {
    Capability::new("unit.power.set", "Turn the unit on or off.")
        .audience(["api", "app"])
        .destructive(true)
        .idempotent(true)
        .input_schema::<PowerInput>(json!({
            "type": "object",
            "properties": { "on": { "type": "boolean" } },
            "required": ["on"]
        }))
        .output_schema::<Status>(json!({ "$ref": "#/$defs/Status" }))
        .failure_schemas::<PowerFailure, _>([(
            "Offline",
            json!({
                "type": "object",
                "properties": { "_tag": { "const": "Offline" } },
                "required": ["_tag"]
            }),
        )])
}

fn status_get_decl<C>() -> Capability<C, (), Status, NoFailure> {
    Capability::new("unit.status.get", "Read the current status.")
        .audience(["api", "app"])
        .read_only()
        .output_schema::<Status>(json!({ "$ref": "#/$defs/Status" }))
        .declared_state(json!({ "$ref": "#/$defs/Status" }))
}

fn filter_list_decl<C>() -> Capability<C, FilterInput, Vec<Mode>, NoFailure, FilterInput> {
    Capability::new("unit.modes.list", "List matching modes.")
        .audience(["api", "app"])
        .read_only()
        .input_schema::<FilterInput>(json!({
            "type": "object",
            "properties": {
                "where": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "field": { "const": "mode" },
                            "op": { "enum": ["=", "!="] },
                            "values": {
                                "type": "array",
                                "items": { "$ref": "#/$defs/Mode" },
                                "minItems": 1
                            }
                        },
                        "required": ["field", "op", "values"]
                    }
                }
            }
        }))
        .output_schema::<Vec<Mode>>(json!({
            "type": "array",
            "items": { "$ref": "#/$defs/Mode" }
        }))
}

fn status_changed_decl<C>() -> Event<C, (), Status> {
    Event::new("unit.status.changed", "The unit status changed.")
        .audience(["api", "app"])
        .payload_schema::<Status>(json!({ "$ref": "#/$defs/Status" }))
}

fn build_app(defects: Arc<AtomicBool>) -> Arc<Application<Services>> {
    let skill = Skill::new("guide").file(
        "SKILL.md",
        b"---\nname: guide\ndescription: Use the unit.\n---\n# Guide\n".to_vec(),
    );
    App::new()
        .title("Portable unit")
        .description("Exercises core-rust with default-features = false.")
        .target_with(
            "api",
            Target {
                surfaces: vec!["http".into()],
                description: Some("HTTP clients.".into()),
                options: None,
            },
        )
        .target_with(
            "app",
            Target {
                surfaces: vec!["rust".into()],
                description: None,
                options: None,
            },
        )
        .target_with(
            "mcp",
            Target {
                surfaces: vec!["mcp".into()],
                description: None,
                options: Some(json!({ "mcp": { "skills": ["guide"] } })),
            },
        )
        .r#type("Mode", mode_schema())
        .r#type("Status", status_schema())
        .skill(skill)
        .capability(
            power_set_decl::<Services>()
                .availability(|services: &Services| services.online.subscribe())
                .run(|PowerInput { on }, call| async move {
                    if !call.context().online.borrow().is_available() {
                        return fail(PowerFailure::Offline {});
                    }
                    let mut next = call.context().status.borrow().clone();
                    next.power = on;
                    let _ = call.context().status.send(next.clone());
                    Ok(next)
                }),
        )
        .capability(
            status_get_decl::<Services>()
                .state_source(|services: &Services| services.status.subscribe())
                .run(|(), call| async move { Ok(call.context().status.borrow().clone()) }),
        )
        .capability(filter_list_decl::<Services>().run(
            |FilterInput { r#where }, _call| async move {
                let all = [Mode::Cool, Mode::Heat];
                let filters = r#where.unwrap_or_default();
                let kept: Vec<Mode> = all
                    .into_iter()
                    .filter(|mode| {
                        filters.iter().all(|filter| match filter {
                            ModeFilter::Mode { op, values } => op.keeps(values, mode),
                        })
                    })
                    .collect();
                Ok(kept)
            },
        ))
        .capability(
            Capability::new("unit.drain", "Finish cleanly after cancel.")
                .audience(["app"])
                .finish_after_cancel()
                .output_schema::<Value>(json!({ "type": "boolean" }))
                .run(|(), call| async move {
                    call.cancel_token().cancelled().await;
                    Ok(json!(true))
                }),
        )
        .capability(
            Capability::new("unit.refuse", "Return a call failure.")
                .audience(["api", "app"])
                .run(|(), _call| async move {
                    fail_call::<(), NoFailure>(CallFailure::new(Kind::Unavailable, "Warming up."))
                }),
        )
        .event(status_changed_decl::<Services>().subscribe(|(), sub| {
            let items: Vec<Result<Emitted<Status>, Defect>> = sub
                .context()
                .events_to_emit
                .iter()
                .map(|item| match item {
                    Ok(emitted) => Ok(emitted.clone()),
                    Err(defect) => Err(Defect::new(defect.to_string())),
                })
                .collect();
            stream::iter(items)
        }))
        .event(
            Event::new("unit.refused.event", "Refuse subscription before start.")
                .audience(["api", "app"])
                .try_subscribe(|(), _sub| {
                    Err::<stream::Empty<Result<Emitted<acid_cat_core::NoPayload>, Defect>>, _>(
                        CallFailure::new(Kind::Unavailable, "Event bus offline."),
                    )
                }),
        )
        .on_defect(move |_, _| {
            defects.store(true, Ordering::SeqCst);
        })
        .build()
        .unwrap_or_else(|problems| panic!("app conforms: {problems:?}"))
}

#[test]
fn session_invoke_state_events_and_forwarding_work_without_tokio_runtime() {
    run_async(async {
        let services = Services::new();
        let app = build_app(services.defects.clone());
        assert!(app.render_catalog().contains("\"Portable unit\""));

        let session = Session::open(&app, "app", services.clone());
        let cancel = CancellationToken::new();

        let state = session.state("unit.status.get").expect("has state");
        assert_eq!(state.snapshot(), json!({ "power": false, "mode": "cool" }));

        let outcome = session
            .invoke("unit.power.set", json!({ "on": true }), &cancel)
            .await;
        assert_eq!(
            outcome,
            Outcome::Value(json!({ "power": true, "mode": "cool" }))
        );
        assert_eq!(state.snapshot(), json!({ "power": true, "mode": "cool" }));

        let filtered = session
            .invoke(
                "unit.modes.list",
                json!({ "where": [{ "field": "mode", "op": "!=", "values": ["cool"] }] }),
                &cancel,
            )
            .await;
        assert_eq!(filtered, Outcome::Value(json!(["heat"])));

        let invalid = session
            .invoke("unit.power.set", json!({ "on": "yes" }), &cancel)
            .await;
        assert!(matches!(
            invalid,
            Outcome::CallFailure(CallFailure {
                kind: Kind::InvalidInput,
                ..
            })
        ));

        let _ = services
            .online
            .send(Availability::unavailable("Maintenance."));
        let unavailable = session
            .invoke("unit.power.set", json!({ "on": false }), &cancel)
            .await;
        assert_eq!(
            unavailable,
            Outcome::CallFailure(CallFailure::new(Kind::Unavailable, "Maintenance."))
        );
        let _ = services.online.send(Availability::Available);

        let drain_cancel = CancellationToken::new();
        let drain_fut = session.invoke("unit.drain", json!({}), &drain_cancel);
        let trigger = async {
            drain_cancel.cancel();
        };
        let (drain_outcome, ()) = futures::join!(drain_fut, trigger);
        assert_eq!(drain_outcome, Outcome::Value(json!(true)));

        let mut occurrences = session
            .open_subscription(
                "unit.status.changed",
                json!({}),
                SubscribeOptions::default(),
            )
            .await
            .expect("subscription opens");
        let first = occurrences
            .next()
            .await
            .expect("first item")
            .expect("first ok");
        assert_eq!(first.name, "unit.status.changed");
        assert!(!first.event_id.is_empty());
        assert!(first.timestamp.ends_with('Z'));
        assert_eq!(first.cursor.as_deref(), Some("c-1"));
        assert_eq!(first.data, json!({ "power": true, "mode": "cool" }));

        let second = occurrences
            .next()
            .await
            .expect("second item")
            .expect("second ok");
        assert_eq!(second.event_id, "evt-2");
        assert_eq!(second.timestamp, "2026-01-01T00:00:00.000Z");
        assert_eq!(second.cursor.as_deref(), Some("c-2"));
        assert!(occurrences.next().await.is_none());

        let refused = session
            .open_subscription("unit.refused.event", json!({}), SubscribeOptions::default())
            .await
            .err()
            .expect("refused before start");
        assert_eq!(
            refused,
            CallFailure::new(Kind::Unavailable, "Event bus offline.")
        );

        let backing: Arc<dyn Provider> = Arc::new(session.clone());
        let lazy = lazy_provider_with(
            move || async move { Ok::<Arc<dyn Provider>, String>(backing) },
            |reason, call| {
                let kind = match call {
                    ProviderCall::Invoke { .. } => Kind::Unavailable,
                    _ => Kind::Internal,
                };
                CallFailure::new(kind, reason.clone())
            },
        );
        let declarations = Declarations::new()
            .capability(power_set_decl::<()>())
            .capability(status_get_decl::<()>())
            .event(status_changed_decl::<()>());
        let proxy = App::new()
            .title("Proxy")
            .target("api", ["http"])
            .target("app", ["rust"])
            .r#type("Mode", mode_schema())
            .r#type("Status", status_schema())
            .forward_rest(declarations, move |_| lazy.clone())
            .build()
            .expect("proxy conforms");
        let proxy_session = Session::open(&proxy, "app", Arc::new(()));
        assert_eq!(
            proxy_session
                .invoke("unit.status.get", json!({}), &cancel)
                .await,
            Outcome::Value(json!({ "power": true, "mode": "cool" }))
        );
        let mut forwarded_sub = proxy_session
            .open_subscription(
                "unit.status.changed",
                json!({}),
                SubscribeOptions::default(),
            )
            .await
            .expect("forwarded subscription opens");
        let forwarded_first = forwarded_sub
            .next()
            .await
            .expect("forwarded item")
            .expect("forwarded ok");
        assert_eq!(forwarded_first.cursor.as_deref(), Some("c-1"));
        forwarded_sub.cancel();
        assert!(forwarded_sub.next().await.is_none());
    });
}

#[test]
fn http_surface_handles_requests_refusals_and_sse_without_tokio_runtime() {
    run_async(async {
        let services = Services::new();
        let app = build_app(services.defects.clone());
        let options = HttpOptions {
            target: "api".into(),
            base: "/api".into(),
            allowed_origins: vec!["https://app.example".into()],
            ..HttpOptions::default()
        };
        let surface = HttpSurface::with_request_context(
            app.clone(),
            move |parts| {
                let allowed = parts
                    .headers
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    == Some("Bearer secret");
                let services = services.clone();
                async move {
                    if allowed {
                        Ok(Services {
                            online: services.online.clone(),
                            status: services.status.clone(),
                            defects: services.defects.clone(),
                            events_to_emit: vec![Ok(Emitted::new(Status {
                                power: true,
                                mode: Mode::Heat,
                            })
                            .event_id("sse-1")
                            .timestamp("2026-01-01T00:00:00.000Z")
                            .cursor("cur-1"))],
                        })
                    } else {
                        Err(Refusal::new(401, "Missing token.")
                            .header("WWW-Authenticate", "Bearer"))
                    }
                }
            },
            options,
        );

        let unauth = request_body(
            Request::builder()
                .method("GET")
                .uri("/api/capabilities")
                .body(Empty::<Bytes>::new())
                .unwrap(),
        );
        let response = surface.handle(unauth).await;
        assert_eq!(response.status(), 401);
        assert_eq!(
            response.headers().get("www-authenticate").unwrap(),
            "Bearer"
        );
        assert_eq!(
            json_body(response).await,
            json!({ "message": "Missing token." })
        );

        let bad_origin = request_body(
            Request::builder()
                .method("GET")
                .uri("/api/capabilities")
                .header(header::ORIGIN, "https://evil.example")
                .body(Empty::<Bytes>::new())
                .unwrap(),
        );
        assert_eq!(surface.handle(bad_origin).await.status(), 403);

        let invoke_req = request_body(
            Request::builder()
                .method("POST")
                .uri("/api/capabilities/unit.power.set")
                .header(header::AUTHORIZATION, "Bearer secret")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Full::new(Bytes::from(r#"{"on":true}"#)))
                .unwrap(),
        );
        let invoke_res = Handler::handle(&surface, invoke_req).await;
        assert_eq!(invoke_res.status(), 200);
        assert_eq!(
            json_body(invoke_res).await,
            json!({ "ok": true, "value": { "power": true, "mode": "cool" } })
        );

        let sse_req = request_body(
            Request::builder()
                .method("POST")
                .uri("/api/events/unit.status.changed")
                .header(header::AUTHORIZATION, "Bearer secret")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Full::new(Bytes::from("{}")))
                .unwrap(),
        );
        let sse_res = surface.handle(sse_req).await;
        assert_eq!(sse_res.status(), 200);
        assert_eq!(
            sse_res.headers().get(header::CONTENT_TYPE).unwrap(),
            "text/event-stream"
        );
        let sse_bytes = sse_res.into_body().collect().await.unwrap().to_bytes();
        let sse_text = std::str::from_utf8(&sse_bytes).unwrap();
        assert!(sse_text.contains("event: next\nid: cur-1\ndata: "));
        assert!(sse_text.contains("\"eventId\":\"sse-1\""));
        assert!(sse_text.ends_with("event: complete\ndata:\n\n"));

        let catalog_req = request_body(
            Request::builder()
                .method("GET")
                .uri("/api/catalog")
                .header(header::AUTHORIZATION, "Bearer secret")
                .body(Empty::<Bytes>::new())
                .unwrap(),
        );
        let catalog_res = surface.handle(catalog_req).await;
        assert_eq!(catalog_res.status(), 200);
        let catalog_json = json_body(catalog_res).await;
        assert!(catalog_json["capabilities"]["unit.power.set"].is_object());
        assert!(catalog_json["capabilities"]["unit.drain"].is_null());

        let state_req = request_body(
            Request::builder()
                .method("GET")
                .uri("/api/capabilities/unit.status.get/state")
                .header(header::AUTHORIZATION, "Bearer secret")
                .body(Empty::<Bytes>::new())
                .unwrap(),
        );
        let state_res = surface.handle(state_req).await;
        assert_eq!(state_res.status(), 200);
        assert_eq!(
            json_body(state_res).await,
            json!({ "power": false, "mode": "cool" })
        );

        let stateless_req = request_body(
            Request::builder()
                .method("GET")
                .uri("/api/capabilities/unit.power.set/state")
                .header(header::AUTHORIZATION, "Bearer secret")
                .body(Empty::<Bytes>::new())
                .unwrap(),
        );
        let stateless_res = surface.handle(stateless_req).await;
        assert_eq!(stateless_res.status(), 404);
        assert_eq!(json_body(stateless_res).await["kind"], "unknown-capability");

        let bad_stream_origin = request_body(
            Request::builder()
                .method("GET")
                .uri("/api/capabilities/stream")
                .header(header::ORIGIN, "https://evil.example")
                .body(Empty::<Bytes>::new())
                .unwrap(),
        );
        assert_eq!(surface.handle(bad_stream_origin).await.status(), 403);

        let (avail_tx, _) = watch::channel(Availability::Available);
        let (state_tx, _) = watch::channel(Status {
            power: true,
            mode: Mode::Cool,
        });
        let shared_surface = HttpSurface::new(
            app,
            Arc::new(Services {
                online: avail_tx.clone(),
                status: state_tx.clone(),
                defects: Arc::new(AtomicBool::new(false)),
                events_to_emit: vec![],
            }),
            HttpOptions {
                target: "api".into(),
                base: "/api".into(),
                ..HttpOptions::default()
            },
        );
        let stream_req = request_body(
            Request::builder()
                .method("GET")
                .uri("/api/capabilities/stream")
                .body(Empty::<Bytes>::new())
                .unwrap(),
        );
        let stream_res = shared_surface.handle(stream_req).await;
        assert_eq!(stream_res.status(), 200);
        assert_eq!(
            stream_res.headers().get(header::CONTENT_TYPE).unwrap(),
            "text/event-stream"
        );
        let mut body = stream_res.into_body();
        async fn next_frame(body: &mut acid_cat_core::remote::ResponseBody) -> String {
            String::from_utf8(
                body.frame()
                    .await
                    .unwrap()
                    .unwrap()
                    .into_data()
                    .unwrap()
                    .to_vec(),
            )
            .unwrap()
        }
        let first = next_frame(&mut body).await;
        assert!(first.contains("\"type\":\"availability\""), "{first}");
        let second = next_frame(&mut body).await;
        assert!(second.contains("\"type\":\"state\""), "{second}");
        assert!(second.contains("\"id\":\"unit.status.get\""), "{second}");

        let _ = avail_tx.send(Availability::unavailable("Standby."));
        let _ = avail_tx.send(Availability::unavailable("Standby."));
        let third = next_frame(&mut body).await;
        assert!(third.contains("\"available\":false"), "{third}");
        let _ = state_tx.send(Status {
            power: false,
            mode: Mode::Heat,
        });
        let fourth = next_frame(&mut body).await;
        assert!(fourth.contains("\"mode\":\"heat\""), "{fourth}");

        #[cfg(not(feature = "native"))]
        {
            let ws_bad_origin = request_body(
                Request::builder()
                    .method("GET")
                    .uri("/api/events")
                    .header(header::UPGRADE, "websocket")
                    .header(header::ORIGIN, "https://evil.example")
                    .body(Empty::<Bytes>::new())
                    .unwrap(),
            );
            assert_eq!(surface.handle(ws_bad_origin).await.status(), 403);

            let ws_wrong_path = request_body(
                Request::builder()
                    .method("GET")
                    .uri("/api/other")
                    .header(header::UPGRADE, "websocket")
                    .body(Empty::<Bytes>::new())
                    .unwrap(),
            );
            assert_eq!(surface.handle(ws_wrong_path).await.status(), 404);

            let ws_events = request_body(
                Request::builder()
                    .method("GET")
                    .uri("/api/events")
                    .header(header::UPGRADE, "websocket")
                    .body(Empty::<Bytes>::new())
                    .unwrap(),
            );
            assert_eq!(surface.handle(ws_events).await.status(), 501);
        }
    });
}

#[test]
fn websocket_protocol_framing_and_header_merging_are_transport_agnostic() {
    let services = Services::new();
    let app = build_app(services.defects.clone());
    let session = Session::open(&app, "api", services);

    let upgrade_req = Request::builder()
        .method("GET")
        .uri("/api/events")
        .header(header::UPGRADE, "WebSocket")
        .header("sec-websocket-protocol", format!("other, {SUBPROTOCOL}"))
        .header(header::HOST, "api.example")
        .header("x-existing", "from-upgrade")
        .body(())
        .unwrap();
    assert!(ws::is_ws_upgrade(&upgrade_req));
    assert_eq!(
        ws::selected_subprotocol(upgrade_req.headers()),
        Some(SUBPROTOCOL)
    );

    assert_eq!(ws::parse_client_message(PING), Some(ClientMessage::Ping));
    assert_eq!(ws::parse_client_message(PONG), Some(ClientMessage::Pong));
    assert_eq!(
        ws::parse_server_message(ACK),
        Some(ServerMessage::ConnectionAck)
    );

    let init = ws::parse_client_message(
        r#"{"type":"connection_init","headers":{"Authorization":"Bearer tok","Host":"spoofed","Sec-WebSocket-Key":"spoofed","x-existing":"ignored"}}"#,
    )
    .expect("valid init");
    let ClientMessage::ConnectionInit {
        headers: Some(raw_headers),
    } = init
    else {
        panic!("expected connection_init with headers");
    };
    assert!(ws::is_protected_header("Host"));
    assert!(ws::is_protected_header("Sec-WebSocket-Extensions"));
    assert!(!ws::is_protected_header("Authorization"));

    let merged = ws::merge_init_headers(upgrade_req.headers(), raw_headers.as_object())
        .expect("headers merge");
    assert_eq!(merged.get(header::HOST).unwrap(), "api.example");
    assert_eq!(merged.get("x-existing").unwrap(), "from-upgrade");
    assert_eq!(merged.get(header::AUTHORIZATION).unwrap(), "Bearer tok");
    assert!(merged.get("sec-websocket-key").is_none());

    let sub_msg = ws::parse_client_message(
        r#"{"type":"subscribe","id":"sub-1","event":"unit.status.changed","cursor":"c-1","maxAgeMs":5000}"#,
    )
    .expect("valid subscribe");
    let ClientMessage::Subscribe(req) = sub_msg else {
        panic!("expected subscribe");
    };
    let opts = req
        .subscribe_options(&session, CancellationToken::new())
        .expect("valid options");
    assert_eq!(opts.cursor.as_deref(), Some("c-1"));
    assert_eq!(opts.max_age_ms, Some(5000.0));

    let bad_cursor = ws::parse_client_message(
        r#"{"type":"subscribe","id":"sub-2","event":"unit.status.changed","cursor":42}"#,
    )
    .expect("parses wire message");
    let ClientMessage::Subscribe(bad_req) = bad_cursor else {
        panic!("expected subscribe");
    };
    assert_eq!(
        bad_req
            .subscribe_options(&session, CancellationToken::new())
            .unwrap_err()
            .kind,
        Kind::InvalidInput
    );

    assert!(ws::parse_client_message(r#"{"type":"subscribe","id":"","event":"x"}"#).is_none());
    assert!(ws::parse_client_message(r#"{"type":"complete","id":""}"#).is_none());

    let subscribed = ws::subscribed_frame("sub-1");
    assert_eq!(
        ws::parse_server_message(&subscribed),
        Some(ServerMessage::Subscribed { id: "sub-1".into() })
    );

    let occ = Occurrence {
        event_id: "e-1".into(),
        name: "unit.status.changed".into(),
        timestamp: "2026-01-01T00:00:00.000Z".into(),
        data: json!({ "power": true, "mode": "cool" }),
        cursor: Some("c-1".into()),
        truncated: false,
    };
    let next = ws::next_frame("sub-1", &occ);
    assert_eq!(
        ws::parse_server_message(&next),
        Some(ServerMessage::Next {
            id: "sub-1".into(),
            payload: occ
        })
    );

    let failure = CallFailure::new(Kind::Unavailable, "Offline.");
    let err_frame = ws::error_frame("sub-1", &failure);
    assert_eq!(
        ws::parse_server_message(&err_frame),
        Some(ServerMessage::Error {
            id: "sub-1".into(),
            payload: failure
        })
    );

    let complete = ws::complete_frame("sub-1");
    assert_eq!(
        ws::parse_server_message(&complete),
        Some(ServerMessage::Complete { id: "sub-1".into() })
    );

    let long_utf8 = "é".repeat(100);
    let truncated = ws::close_reason(&long_utf8);
    assert!(truncated.len() <= CLOSE_REASON_MAX_BYTES);
    assert_eq!(truncated.len(), 122);
    assert_eq!(REFUSAL_CODE_OFFSET + 401, close_codes::UNAUTHORIZED);

    let mut headers = HeaderMap::new();
    headers.insert("sec-websocket-protocol", HeaderValue::from_static("other"));
    assert_eq!(ws::selected_subprotocol(&headers), None);
}

#[test]
fn input_property_audience() {
    #[derive(Deserialize)]
    struct Case {
        restricted: bool,
        listed: bool,
        visible: bool,
    }
    let cases: Vec<Case> = serde_json::from_str(include_str!(
        "../../../test-support/input-property-audience.json"
    ))
    .unwrap();
    run_async(async {
        for case in cases {
            let mut check = Capability::new("project.check", "Check a project.")
                .audience(["cli", "app"])
                .input_schema::<Value>(json!({"$ref": "#/$defs/Request"}));
            if case.restricted {
                check = check
                    .input_property_audience("strict", if case.listed { ["app"] } else { ["cli"] });
            }
            let app = App::new()
                .target("cli", ["cli"])
                .target("app", ["rust"])
                .r#type(
                    "Request",
                    json!({"type": "object", "properties": {"strict": {"type": "boolean"}}}),
                )
                .capability(check.run(|_, _| async { Ok(()) }))
                .build()
                .unwrap();
            let session = Session::open(&app, "app", Arc::new(()));
            let catalog = session.catalog();
            let input = &catalog["capabilities"]["project.check"]["input"];
            let schema = if input.get("$ref").is_some() {
                &catalog["$defs"]["Request"]
            } else {
                input
            };
            assert_eq!(schema["properties"].get("strict").is_some(), case.visible);
            let outcome = session
                .invoke(
                    "project.check",
                    json!({"strict": false}),
                    &CancellationToken::new(),
                )
                .await;
            if case.visible {
                assert_eq!(outcome, Outcome::Value(Value::Null));
            } else {
                assert!(matches!(outcome, Outcome::CallFailure(f) if f.kind == Kind::InvalidInput));
            }
        }
    });
}

#[test]
fn portable_http_surface_rejects_capnp_media_type_without_bindings() {
    let services = Services::new();
    let app = build_app(services.defects.clone());
    let surface = HttpSurface::new(
        app,
        services,
        HttpOptions {
            base: "/api".into(),
            ..HttpOptions::default()
        },
    );
    run_async(async {
        let req_415 = request_body(
            Request::builder()
                .method("POST")
                .uri("/api/capabilities/unit.power.set")
                .header(header::CONTENT_TYPE, "application/capnp")
                .body(Full::new(Bytes::from_static(&[0u8; 8])))
                .unwrap(),
        );
        let res_415 = surface.handle(req_415).await;
        assert_eq!(res_415.status(), 415);

        let req_406 = request_body(
            Request::builder()
                .method("POST")
                .uri("/api/capabilities/unit.power.set")
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::ACCEPT, "application/capnp")
                .body(Full::new(Bytes::from_static(b"{\"on\":true}")))
                .unwrap(),
        );
        let res_406 = surface.handle(req_406).await;
        assert_eq!(res_406.status(), 406);
    });
}
