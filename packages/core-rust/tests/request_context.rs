use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use acid_cat_core::http::{HttpOptions, HttpSurface};
use acid_cat_core::mcp::{McpOptions, McpSurface, PROTOCOL_VERSION};
use acid_cat_core::remote::{Refusal, request_body};
use acid_cat_core::{App, CapabilityDefinition, NoInput};
use http::Request;
use http_body_util::{BodyExt, Full};
use serde_json::{Value, json};

struct Caller {
    name: String,
    alive: Arc<AtomicUsize>,
}

impl Drop for Caller {
    fn drop(&mut self) {
        self.alive.fetch_sub(1, Ordering::SeqCst);
    }
}

type Capability = acid_cat_core::Capability<Caller>;
type Event = acid_cat_core::Event<Caller>;

#[derive(serde::Serialize, serde::Deserialize, schemars::JsonSchema)]
struct Who {
    caller: String,
    target: String,
}

fn who_get() -> CapabilityDefinition<Caller, NoInput, Who> {
    Capability::new("who.get", "Give the caller and the target of the call.")
        .audience(["api", "mcp"])
        .read_only()
        .output::<Who>()
        .run(|(), call| async move {
            Ok(Who {
                caller: call.context().name.clone(),
                target: call.target().to_owned(),
            })
        })
}

fn app() -> Arc<acid_cat_core::Application<Caller>> {
    App::new()
        .target("api", ["http"])
        .target("mcp", ["mcp"])
        .capability(who_get())
        .event(
            Event::new(
                "who.seen",
                "Give the caller and the target of the subscription once.",
            )
            .audience(["api"])
            .payload::<Who>()
            .subscribe(|(), subscription| {
                let who = Who {
                    caller: subscription.context().name.clone(),
                    target: subscription.target().to_owned(),
                };
                futures::stream::iter([Ok(acid_cat_core::Emitted::new(who))])
            }),
        )
        .build()
        .expect("the application conforms")
}

fn caller(
    alive: &Arc<AtomicUsize>,
) -> impl Fn(&http::request::Parts) -> std::future::Ready<Result<Caller, Refusal>> + Send + Sync + 'static
{
    let alive = alive.clone();
    move |parts| {
        let name = parts
            .headers
            .get("authorization")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.strip_prefix("Bearer "))
            .map(str::to_owned);
        std::future::ready(match name {
            Some(name) => {
                alive.fetch_add(1, Ordering::SeqCst);
                Ok(Caller {
                    name,
                    alive: alive.clone(),
                })
            }
            None => Err(Refusal::new(401, "Give a token.")
                .header("WWW-Authenticate", "Bearer")
                .header("Content-Type", "text/plain")),
        })
    }
}

async fn answer(response: http::Response<acid_cat_core::remote::ResponseBody>) -> (u16, Value) {
    let status = response.status().as_u16();
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("the body")
        .to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

fn post(path: &str, token: Option<&str>) -> http::request::Builder {
    let mut request = Request::post(path).header("content-type", "application/json");
    if let Some(token) = token {
        request = request.header("authorization", format!("Bearer {token}"));
    }
    request
}

fn call_who(token: Option<&str>) -> Request<acid_cat_core::remote::RequestBody> {
    request_body(
        post("/capabilities/who.get", token)
            .body(Full::new(bytes::Bytes::from("{}")))
            .expect("a request"),
    )
}

#[tokio::test]
async fn through_http_the_capability_gets_the_caller_of_the_request_and_the_target() {
    let alive = Arc::new(AtomicUsize::new(0));
    let surface = HttpSurface::with_request_context(app(), caller(&alive), HttpOptions::default());

    let (status, body) = answer(surface.handle(call_who(Some("dashboard"))).await).await;
    assert_eq!(status, 200);
    assert_eq!(
        body,
        json!({ "ok": true, "value": { "caller": "dashboard", "target": "api" } })
    );
    assert_eq!(
        alive.load(Ordering::SeqCst),
        0,
        "the context is dropped after the answer"
    );

    let refused = surface.handle(call_who(None)).await;
    assert_eq!(refused.headers()["www-authenticate"], "Bearer");
    let types: Vec<_> = refused.headers().get_all("content-type").iter().collect();
    assert_eq!(types, ["application/json"]);
    let (status, body) = answer(refused).await;
    assert_eq!(status, 401);
    assert_eq!(body, json!({ "message": "Give a token." }));
}

#[tokio::test]
async fn through_mcp_the_capability_gets_the_caller_of_the_request_and_the_target() {
    let alive = Arc::new(AtomicUsize::new(0));
    let surface =
        McpSurface::with_request_context(app(), caller(&alive), McpOptions::new("who", "0.0.0"));
    let call = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": "who.get",
            "arguments": {},
            "_meta": { "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION },
        },
    });
    let request = |token: Option<&str>| {
        request_body(
            post("/", token)
                .header("accept", "application/json, text/event-stream")
                .header("mcp-protocol-version", PROTOCOL_VERSION)
                .header("mcp-method", "tools/call")
                .header("mcp-name", "who.get")
                .body(Full::new(bytes::Bytes::from(call.to_string())))
                .expect("a request"),
        )
    };

    let (status, body) = answer(surface.handle(request(Some("bank-agent"))).await).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(
        body["result"]["structuredContent"],
        json!({ "caller": "bank-agent", "target": "mcp" })
    );
    assert_eq!(
        alive.load(Ordering::SeqCst),
        0,
        "the context is dropped after the answer"
    );

    let refused = surface.handle(request(None)).await;
    assert_eq!(refused.headers()["www-authenticate"], "Bearer");
    let types: Vec<_> = refused.headers().get_all("content-type").iter().collect();
    assert_eq!(types, ["application/json"]);
    let (status, body) = answer(refused).await;
    assert_eq!(status, 401);
    assert_eq!(body, json!({ "message": "Give a token." }));
}

#[test]
#[should_panic(expected = "from 400 to 599")]
fn a_refusal_needs_a_status_from_400_to_599() {
    let _ = Refusal::new(200, "Not a refusal.");
}

#[tokio::test]
async fn through_http_an_event_gets_the_target_and_the_context_lives_until_the_stream_ends() {
    let alive = Arc::new(AtomicUsize::new(0));
    let surface = HttpSurface::with_request_context(app(), caller(&alive), HttpOptions::default());
    let response = surface
        .handle(request_body(
            post("/events/who.seen", Some("dashboard"))
                .body(Full::new(bytes::Bytes::from("{}")))
                .expect("a request"),
        ))
        .await;
    assert_eq!(response.status(), 200);
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("the stream")
        .to_bytes();
    let text = String::from_utf8_lossy(&bytes);
    assert!(
        text.contains(r#""caller":"dashboard""#) && text.contains(r#""target":"api""#),
        "{text}"
    );
    assert!(text.contains("event: complete"), "{text}");
    assert_eq!(
        alive.load(Ordering::SeqCst),
        0,
        "the context is dropped when the stream ends"
    );
}

#[tokio::test]
async fn through_http_a_path_that_is_not_under_base_is_an_unknown_route() {
    let alive = Arc::new(AtomicUsize::new(0));
    let options = HttpOptions {
        base: "/api".into(),
        ..HttpOptions::default()
    };
    let surface = HttpSurface::with_request_context(app(), caller(&alive), options);
    let get = |path: &str| {
        request_body(
            Request::get(path)
                .header("authorization", "Bearer dashboard")
                .body(Full::new(bytes::Bytes::new()))
                .expect("a request"),
        )
    };

    assert_eq!(surface.handle(get("/api/capabilities")).await.status(), 200);
    for path in [
        "/zzz/capabilities",
        "/apix/capabilities",
        "/zzz/catalog",
        "/zzz/events",
    ] {
        let (status, body) = answer(surface.handle(get(path)).await).await;
        assert_eq!(
            (status, &body["kind"]),
            (404, &json!("unknown-capability")),
            "{path}"
        );
    }
    let call = surface
        .handle(request_body(
            post("/zzz/capabilities/who.get", Some("dashboard"))
                .body(Full::new(bytes::Bytes::from("{}")))
                .expect("a request"),
        ))
        .await;
    assert_eq!(call.status(), 404);
}

#[tokio::test]
async fn a_capability_and_the_provider_of_an_event_serve_another_target_of_the_application_of_their_session()
 {
    async fn ask(surface: HttpSurface<Caller>) -> Value {
        answer(surface.handle(call_who(None)).await).await.1["value"].take()
    }
    let relaying = App::new()
        .target("app", ["rust"])
        .target("api", ["http"])
        .target("mcp", ["mcp"])
        .capability(who_get())
        .capability(
            Capability::new(
                "who.relay",
                "Ask the HTTP surface of the application who calls, with the context of the call and with another context.",
            )
            .audience(["app"])
            .output::<Value>()
            .run(|(), call| async move {
                let options = HttpOptions::default;
                let own = HttpSurface::new(call.application(), call.context_arc(), options());
                let alive = call.context().alive.clone();
                alive.fetch_add(1, Ordering::SeqCst);
                let grace = Arc::new(Caller {
                    name: "grace".into(),
                    alive,
                });
                let other = HttpSurface::new(call.application(), grace, options());
                Ok(json!({ "own": ask(own).await, "other": ask(other).await }))
            }),
        )
        .event(
            Event::new(
                "who.relayed",
                "Give the answer of the HTTP surface of the application to who calls once.",
            )
            .audience(["app"])
            .payload::<Who>()
            .subscribe(|(), subscription| {
                let surface = HttpSurface::new(
                    subscription.application(),
                    subscription.context_arc(),
                    HttpOptions::default(),
                );
                futures::stream::once(async move {
                    let who: Who = serde_json::from_value(ask(surface).await).expect("an answer of who.get");
                    Ok(acid_cat_core::Emitted::new(who))
                })
            }),
        )
        .build()
        .expect("the application conforms");

    let alive = Arc::new(AtomicUsize::new(1));
    let ada = Arc::new(Caller {
        name: "ada".into(),
        alive,
    });
    let session = acid_cat_core::Session::open(&relaying, "app", ada);
    let outcome = session
        .invoke(
            "who.relay",
            json!({}),
            &tokio_util::sync::CancellationToken::new(),
        )
        .await;
    assert_eq!(
        outcome,
        acid_cat_core::Outcome::Value(json!({
            "own": { "caller": "ada", "target": "api" },
            "other": { "caller": "grace", "target": "api" },
        }))
    );

    let mut occurrences = session
        .subscribe(
            "who.relayed",
            json!({}),
            acid_cat_core::SubscribeOptions::default(),
        )
        .expect("the subscription starts");
    let relayed = occurrences
        .next()
        .await
        .expect("an occurrence")
        .expect("no call failure");
    assert_eq!(relayed.data, json!({ "caller": "ada", "target": "api" }));
}

#[tokio::test]
async fn cors_preflight_skips_request_context_and_refusal_merges_vary() {
    let origin = "https://app.example.com";
    let calls = Arc::new(AtomicUsize::new(0));
    let make = |calls: &Arc<AtomicUsize>| {
        let calls = calls.clone();
        move |_parts: &http::request::Parts| {
            calls.fetch_add(1, Ordering::SeqCst);
            std::future::ready(Err(Refusal::new(401, "Give a token.")
                .header("WWW-Authenticate", "Bearer")
                .header("Vary", "Accept-Encoding")))
        }
    };
    let http = HttpSurface::with_request_context(
        app(),
        make(&calls),
        HttpOptions {
            allowed_origins: vec![origin.into()],
            ..HttpOptions::default()
        },
    );
    let mcp = McpSurface::with_request_context(
        app(),
        make(&calls),
        McpOptions {
            allowed_origins: vec![origin.into()],
            ..McpOptions::new("who", "0.0.0")
        },
    );

    let preflight = http
        .handle(request_body(
            Request::builder()
                .method("OPTIONS")
                .uri("/capabilities")
                .header("origin", origin)
                .header(
                    "access-control-request-headers",
                    "Authorization, bad header, x-d1-bookmark",
                )
                .body(Full::new(bytes::Bytes::new()))
                .expect("a request"),
        ))
        .await;
    assert_eq!(preflight.status(), 204);
    assert_eq!(preflight.headers()["access-control-allow-origin"], origin);
    assert_eq!(
        preflight.headers()["access-control-allow-headers"],
        "Authorization, x-d1-bookmark"
    );
    assert_eq!(preflight.headers()["access-control-expose-headers"], "*");

    let mcp_preflight = mcp
        .handle(request_body(
            Request::builder()
                .method("OPTIONS")
                .uri("/mcp")
                .header("origin", origin)
                .body(Full::new(bytes::Bytes::new()))
                .expect("a request"),
        ))
        .await;
    assert_eq!(mcp_preflight.status(), 204);
    assert_eq!(calls.load(Ordering::SeqCst), 0);

    let http_refused = http
        .handle(request_body(
            Request::get("/capabilities")
                .header("origin", origin)
                .body(Full::new(bytes::Bytes::new()))
                .expect("a request"),
        ))
        .await;
    assert_eq!(http_refused.status(), 401);
    assert_eq!(
        http_refused.headers()["access-control-allow-origin"],
        origin
    );
    assert_eq!(http_refused.headers()["access-control-expose-headers"], "*");
    assert_eq!(http_refused.headers()["vary"], "Accept-Encoding, Origin");

    let mcp_refused = mcp
        .handle(request_body(
            Request::post("/mcp")
                .header("origin", origin)
                .header("content-type", "application/json")
                .body(Full::new(bytes::Bytes::from("{}")))
                .expect("a request"),
        ))
        .await;
    assert_eq!(mcp_refused.status(), 401);
    assert_eq!(mcp_refused.headers()["access-control-allow-origin"], origin);
    assert_eq!(mcp_refused.headers()["vary"], "Accept-Encoding, Origin");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn http_and_mcp_on_response_and_dynamic_client_headers_propagate_bookmarks() {
    use std::sync::Mutex;

    use acid_cat_core::http::{EventTransport, HttpClient};
    use acid_cat_core::remote::serve;
    use futures::StreamExt;
    use http::{HeaderName, HeaderValue};

    struct BookmarkContext {
        bookmark: Mutex<String>,
        alive: Arc<AtomicUsize>,
    }

    impl Drop for BookmarkContext {
        fn drop(&mut self) {
            self.alive.fetch_sub(1, Ordering::SeqCst);
        }
    }

    #[derive(serde::Serialize, serde::Deserialize, schemars::JsonSchema)]
    struct AdvanceOut {
        seen: String,
        next: String,
    }

    #[derive(serde::Serialize, serde::Deserialize, schemars::JsonSchema)]
    struct PingPayload {
        bookmark: String,
    }

    let bm_app = App::<BookmarkContext>::new()
        .target("api", ["http"])
        .target("mcp", ["mcp"])
        .capability(
            acid_cat_core::Capability::<BookmarkContext>::new(
                "bookmark.advance",
                "Advance the request bookmark.",
            )
            .audience(["api", "mcp"])
            .output::<AdvanceOut>()
            .run(|(), call| async move {
                let mut guard = call.context().bookmark.lock().unwrap();
                let seen = guard.clone();
                let next = format!("{seen}-next");
                *guard = next.clone();
                Ok(AdvanceOut { seen, next })
            }),
        )
        .event(
            acid_cat_core::Event::<BookmarkContext>::new(
                "bookmark.ping",
                "Emit the current bookmark once.",
            )
            .audience(["api", "mcp"])
            .payload::<PingPayload>()
            .subscribe(|(), sub| {
                let bookmark = sub.context().bookmark.lock().unwrap().clone();
                futures::stream::iter([Ok(acid_cat_core::Emitted::new(PingPayload { bookmark }))])
            }),
        )
        .build()
        .expect("bookmark app conforms");

    let origin = "https://app.example.com";
    let alive = Arc::new(AtomicUsize::new(0));
    let hook_calls = Arc::new(AtomicUsize::new(0));

    let make_context = {
        let alive = alive.clone();
        move |parts: &http::request::Parts| {
            let alive = alive.clone();
            let deny = parts.headers.get("x-deny").and_then(|v| v.to_str().ok()) == Some("1");
            let initial = parts
                .headers
                .get("x-d1-bookmark")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("r0")
                .to_owned();
            std::future::ready(if deny {
                Err(Refusal::new(429, "Slow down.").header("Retry-After", "9"))
            } else {
                alive.fetch_add(1, Ordering::SeqCst);
                Ok(BookmarkContext {
                    bookmark: Mutex::new(initial),
                    alive,
                })
            })
        }
    };

    let make_hook = |hook_calls: Arc<AtomicUsize>, alive: Arc<AtomicUsize>| {
        move |parts: &http::request::Parts,
              status: http::StatusCode,
              ctx: &BookmarkContext,
              headers: &mut http::HeaderMap| {
            hook_calls.fetch_add(1, Ordering::SeqCst);
            assert!(
                alive.load(Ordering::SeqCst) > 0,
                "on_response runs before context drops"
            );
            let bm = ctx.bookmark.lock().unwrap().clone();
            headers.insert(
                HeaderName::from_static("x-d1-bookmark"),
                HeaderValue::from_str(&bm).unwrap(),
            );
            headers.insert(
                HeaderName::from_static("x-status-seen"),
                HeaderValue::from_str(status.as_str()).unwrap(),
            );
            headers.insert(
                http::header::CONTENT_TYPE,
                HeaderValue::from_static("text/plain"),
            );
            headers.insert(http::header::VARY, HeaderValue::from_static("X-Tenant"));
            if let Some(req_id) = parts.headers.get("x-request-id") {
                headers.insert(HeaderName::from_static("x-request-id"), req_id.clone());
            }
        }
    };

    let http = HttpSurface::with_request_context(
        bm_app.clone(),
        make_context.clone(),
        HttpOptions {
            allowed_origins: vec![origin.into()],
            base: "/api".into(),
            ..HttpOptions::default()
        },
    )
    .on_response(make_hook(hook_calls.clone(), alive.clone()));

    let mut mcp_opts = McpOptions::new("bm", "0.0.0");
    mcp_opts.allowed_origins = vec![origin.into()];
    let mcp = McpSurface::with_request_context(bm_app, make_context, mcp_opts)
        .on_response(make_hook(hook_calls.clone(), alive.clone()));

    let preflight = http
        .handle(request_body(
            Request::builder()
                .method("OPTIONS")
                .uri("/api/capabilities")
                .header("origin", origin)
                .body(Full::new(bytes::Bytes::new()))
                .unwrap(),
        ))
        .await;
    assert_eq!(preflight.status(), 204);
    let refused = http
        .handle(request_body(
            Request::get("/api/capabilities")
                .header("origin", origin)
                .header("x-deny", "1")
                .body(Full::new(bytes::Bytes::new()))
                .unwrap(),
        ))
        .await;
    assert_eq!(refused.status(), 429);
    assert_eq!(refused.headers()["retry-after"], "9");
    assert_eq!(hook_calls.load(Ordering::SeqCst), 0);

    let served = serve(
        "127.0.0.1:0".parse().unwrap(),
        vec![
            ("/api".into(), Arc::new(http.clone())),
            ("/mcp".into(), Arc::new(mcp.clone())),
        ],
    )
    .await
    .unwrap();

    let client_bookmark = Arc::new(Mutex::new("r1".to_owned()));
    let deny_next = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let last_status = Arc::new(Mutex::new((0_u16, None::<String>)));

    let client = HttpClient::new(&format!("{}/api", served.url()))
        .unwrap()
        .dynamic_headers({
            let bm = client_bookmark.clone();
            let deny = deny_next.clone();
            move || {
                let mut hdrs = vec![("x-d1-bookmark".into(), bm.lock().unwrap().clone())];
                if deny.load(Ordering::SeqCst) {
                    hdrs.push(("x-deny".into(), "1".into()));
                }
                hdrs
            }
        })
        .on_response({
            let bm = client_bookmark.clone();
            let last_status = last_status.clone();
            move |status, headers| {
                let retry = headers
                    .get("retry-after")
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_owned);
                *last_status.lock().unwrap() = (status.as_u16(), retry);
                if let Some(next) = headers.get("x-d1-bookmark").and_then(|v| v.to_str().ok()) {
                    *bm.lock().unwrap() = next.to_owned();
                }
            }
        });

    assert_eq!(
        client.invoke("bookmark.advance", &json!({})).await,
        acid_cat_core::Outcome::Value(json!({ "seen": "r1", "next": "r1-next" }))
    );
    assert_eq!(*client_bookmark.lock().unwrap(), "r1-next");
    assert_eq!(alive.load(Ordering::SeqCst), 0);

    assert_eq!(
        client.invoke("bookmark.advance", &json!({})).await,
        acid_cat_core::Outcome::Value(json!({ "seen": "r1-next", "next": "r1-next-next" }))
    );
    assert_eq!(*client_bookmark.lock().unwrap(), "r1-next-next");

    deny_next.store(true, Ordering::SeqCst);
    assert!(matches!(
        client.invoke("bookmark.advance", &json!({})).await,
        acid_cat_core::Outcome::CallFailure(_)
    ));
    assert_eq!(*last_status.lock().unwrap(), (429, Some("9".into())));
    deny_next.store(false, Ordering::SeqCst);

    let mut sse = client
        .subscribe("bookmark.ping", &json!({}), None, None)
        .await
        .unwrap();
    let first_sse = sse.next().await.unwrap().unwrap();
    assert_eq!(first_sse.data, json!({ "bookmark": "r1-next-next" }));

    let ws_client = HttpClient::new(&format!("{}/api", served.url()))
        .unwrap()
        .events(EventTransport::WebSocket)
        .dynamic_headers(|| vec![("x-d1-bookmark".into(), "ws-r9".into())]);
    let mut ws = ws_client
        .subscribe("bookmark.ping", &json!({}), None, None)
        .await
        .unwrap();
    let first_ws = ws.next().await.unwrap().unwrap();
    assert_eq!(first_ws.data, json!({ "bookmark": "ws-r9" }));

    let cors_answer = http
        .handle(request_body(
            Request::post("/api/capabilities/bookmark.advance")
                .header("origin", origin)
                .header("content-type", "application/json")
                .header("x-d1-bookmark", "c1")
                .header("x-request-id", "req-rust")
                .body(Full::new(bytes::Bytes::from("{}")))
                .unwrap(),
        ))
        .await;
    assert_eq!(cors_answer.headers()["content-type"], "application/json");
    assert_eq!(cors_answer.headers()["x-d1-bookmark"], "c1-next");
    assert_eq!(cors_answer.headers()["x-request-id"], "req-rust");
    assert_eq!(cors_answer.headers()["vary"], "X-Tenant, Origin");

    let mcp_answer = mcp
        .handle(request_body(
            Request::post("/mcp")
                .header("origin", origin)
                .header("content-type", "application/json")
                .header("mcp-protocol-version", PROTOCOL_VERSION)
                .header("mcp-method", "tools/call")
                .header("mcp-name", "bookmark.advance")
                .header("x-d1-bookmark", "m1")
                .header("x-request-id", "req-mcp")
                .body(Full::new(bytes::Bytes::from(
                    json!({
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "tools/call",
                        "params": {
                            "name": "bookmark.advance",
                            "arguments": {},
                            "_meta": { "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION }
                        }
                    })
                    .to_string(),
                )))
                .unwrap(),
        ))
        .await;
    assert_eq!(mcp_answer.status(), 200);
    assert_eq!(mcp_answer.headers()["content-type"], "application/json");
    assert_eq!(mcp_answer.headers()["x-d1-bookmark"], "m1-next");
    assert_eq!(mcp_answer.headers()["x-request-id"], "req-mcp");
    assert_eq!(mcp_answer.headers()["vary"], "X-Tenant, Origin");

    let hs_answer = mcp
        .handle(request_body(
            Request::post("/mcp")
                .header("origin", origin)
                .header("content-type", "application/json")
                .header("mcp-protocol-version", "2025-11-25")
                .header("x-d1-bookmark", "h1")
                .header("x-request-id", "req-hs")
                .body(Full::new(bytes::Bytes::from(
                    json!({
                        "jsonrpc": "2.0",
                        "id": 2,
                        "method": "tools/call",
                        "params": { "name": "bookmark.advance", "arguments": {} }
                    })
                    .to_string(),
                )))
                .unwrap(),
        ))
        .await;
    assert_eq!(hs_answer.status(), 200);
    assert_eq!(hs_answer.headers()["x-d1-bookmark"], "h1-next");
    assert_eq!(hs_answer.headers()["x-request-id"], "req-hs");

    let bad_client = HttpClient::new(&format!("{}/api", served.url()))
        .unwrap()
        .dynamic_headers(|| vec![("Authorization".into(), "Bearer secret\nnewline".into())]);
    match bad_client.invoke("bookmark.advance", &json!({})).await {
        acid_cat_core::Outcome::CallFailure(cf) => {
            assert_eq!(cf.kind, acid_cat_core::Kind::InvalidInput);
            assert!(!cf.message.contains("secret"));
        }
        other => panic!("expected invalid-input, got {other:?}"),
    }

    served.close().await;
}

#[tokio::test]
async fn mixed_visibility_target_returns_401_403_429_per_capability_without_blocking_public_or_tools_list()
 {
    use std::sync::Mutex;

    use acid_cat_core::http::HttpClient;
    use acid_cat_core::remote::{HeaderValue, serve};

    struct RequestAuth {
        role: Option<String>,
    }

    #[derive(serde::Serialize, schemars::JsonSchema)]
    struct Pong {
        ok: bool,
    }

    let mixed_app = App::new()
        .description("Mixed visibility target.")
        .target("api", ["http"])
        .target("mcp", ["mcp"])
        .capability(
            acid_cat_core::Capability::<RequestAuth>::new("mixed.public", "Public capability.")
                .audience(["api", "mcp"])
                .read_only()
                .output::<Pong>()
                .run(|(), _| async move { Ok(Pong { ok: true }) }),
        )
        .capability(
            acid_cat_core::Capability::<RequestAuth>::new("mixed.me", "Authenticated capability.")
                .audience(["api", "mcp"])
                .output::<Pong>()
                .run(|(), call| async move {
                    if call.context().role.is_none() {
                        return acid_cat_core::fail_call(acid_cat_core::CallFailure::new(
                            acid_cat_core::Kind::Unauthenticated,
                            "Authentication required.",
                        ));
                    }
                    Ok(Pong { ok: true })
                }),
        )
        .capability(
            acid_cat_core::Capability::<RequestAuth>::new("mixed.admin", "Admin-only capability.")
                .audience(["api", "mcp"])
                .output::<Pong>()
                .run(|(), call| async move {
                    match call.context().role.as_deref() {
                        None => acid_cat_core::fail_call(acid_cat_core::CallFailure::new(
                            acid_cat_core::Kind::Unauthenticated,
                            "Authentication required.",
                        )),
                        Some("admin") => Ok(Pong { ok: true }),
                        Some(_) => acid_cat_core::fail_call(acid_cat_core::CallFailure::new(
                            acid_cat_core::Kind::Forbidden,
                            "Admin role required.",
                        )),
                    }
                }),
        )
        .capability(
            acid_cat_core::Capability::<RequestAuth>::new(
                "mixed.limited",
                "Rate-limited capability.",
            )
            .audience(["api", "mcp"])
            .output::<Pong>()
            .run(|(), _| async move {
                acid_cat_core::fail_call(
                    acid_cat_core::CallFailure::new(
                        acid_cat_core::Kind::RateLimited,
                        "Too many requests.",
                    )
                    .with_retry_after_seconds(30),
                )
            }),
        )
        .build()
        .expect("mixed app conforms");

    let make_context = |parts: &http::request::Parts| {
        let role = parts
            .headers
            .get(http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .map(str::to_owned);
        std::future::ready(Ok::<_, Refusal>(RequestAuth { role }))
    };

    let hook = |_parts: &http::request::Parts,
                status: http::StatusCode,
                _ctx: &RequestAuth,
                headers: &mut http::HeaderMap| {
        if status == http::StatusCode::UNAUTHORIZED {
            headers.insert(
                http::header::WWW_AUTHENTICATE,
                HeaderValue::from_static("Bearer realm=\"api\""),
            );
        }
    };

    let http = HttpSurface::with_request_context(
        mixed_app.clone(),
        make_context,
        HttpOptions {
            base: "/api".into(),
            ..HttpOptions::default()
        },
    )
    .on_response(hook);
    let mcp = McpSurface::with_request_context(
        mixed_app,
        make_context,
        McpOptions::new("mixed", "0.0.0"),
    )
    .on_response(hook);

    let served = serve(
        "127.0.0.1:0".parse().unwrap(),
        vec![
            ("/api".into(), Arc::new(http)),
            ("/mcp".into(), Arc::new(mcp.clone())),
        ],
    )
    .await
    .unwrap();

    let last_headers = Arc::new(Mutex::new((http::StatusCode::OK, http::HeaderMap::new())));
    let captured = last_headers.clone();
    let token = Arc::new(Mutex::new(Option::<String>::None));
    let token_read = token.clone();
    let client = HttpClient::new(&format!("{}/api", served.url()))
        .unwrap()
        .dynamic_headers(move || {
            token_read
                .lock()
                .unwrap()
                .as_ref()
                .map(|t| vec![("Authorization".into(), format!("Bearer {t}"))])
                .unwrap_or_default()
        })
        .on_response(move |status, headers| {
            *captured.lock().unwrap() = (status, headers.clone());
        });

    assert_eq!(client.capabilities().await.unwrap().len(), 4);
    assert_eq!(
        client.invoke("mixed.public", &json!({})).await,
        acid_cat_core::Outcome::Value(json!({ "ok": true }))
    );

    match client.invoke("mixed.me", &json!({})).await {
        acid_cat_core::Outcome::CallFailure(cf) => {
            assert_eq!(cf.kind, acid_cat_core::Kind::Unauthenticated)
        }
        other => panic!("expected unauthenticated, got {other:?}"),
    }
    assert_eq!(
        last_headers.lock().unwrap().0,
        http::StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        last_headers.lock().unwrap().1[http::header::WWW_AUTHENTICATE],
        "Bearer realm=\"api\""
    );

    *token.lock().unwrap() = Some("user".into());
    assert_eq!(
        client.invoke("mixed.me", &json!({})).await,
        acid_cat_core::Outcome::Value(json!({ "ok": true }))
    );
    match client.invoke("mixed.admin", &json!({})).await {
        acid_cat_core::Outcome::CallFailure(cf) => {
            assert_eq!(cf.kind, acid_cat_core::Kind::Forbidden)
        }
        other => panic!("expected forbidden, got {other:?}"),
    }
    assert_eq!(last_headers.lock().unwrap().0, http::StatusCode::FORBIDDEN);

    *token.lock().unwrap() = Some("admin".into());
    assert_eq!(
        client.invoke("mixed.admin", &json!({})).await,
        acid_cat_core::Outcome::Value(json!({ "ok": true }))
    );

    match client.invoke("mixed.limited", &json!({})).await {
        acid_cat_core::Outcome::CallFailure(cf) => {
            assert_eq!(cf.kind, acid_cat_core::Kind::RateLimited);
            assert_eq!(cf.retry_after_seconds, Some(30));
        }
        other => panic!("expected rate-limited, got {other:?}"),
    }
    assert_eq!(
        last_headers.lock().unwrap().0,
        http::StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(
        last_headers.lock().unwrap().1[http::header::RETRY_AFTER],
        "30"
    );

    let list_response = mcp
        .handle(request_body(
            Request::post("/mcp")
                .header("content-type", "application/json")
                .header("mcp-protocol-version", "2026-07-28")
                .header("mcp-method", "tools/list")
                .body(Full::new(bytes::Bytes::from(
                    json!({
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "tools/list",
                        "params": { "_meta": { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } }
                    })
                    .to_string(),
                )))
                .unwrap(),
        ))
        .await;
    assert_eq!(list_response.status(), 200);
    let listed: Value = serde_json::from_slice(
        &list_response
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes(),
    )
    .unwrap();
    assert_eq!(listed["result"]["tools"].as_array().unwrap().len(), 4);

    let limited_mcp = mcp
        .handle(request_body(
            Request::post("/mcp")
                .header("content-type", "application/json")
                .header("mcp-protocol-version", "2026-07-28")
                .header("mcp-method", "tools/call")
                .header("mcp-name", "mixed.limited")
                .body(Full::new(bytes::Bytes::from(
                    json!({
                        "jsonrpc": "2.0",
                        "id": 2,
                        "method": "tools/call",
                        "params": {
                            "name": "mixed.limited",
                            "arguments": {},
                            "_meta": { "io.modelcontextprotocol/protocolVersion": "2026-07-28" }
                        }
                    })
                    .to_string(),
                )))
                .unwrap(),
        ))
        .await;
    assert_eq!(limited_mcp.status(), 200);
    let mcp_body: Value =
        serde_json::from_slice(&limited_mcp.into_body().collect().await.unwrap().to_bytes())
            .unwrap();
    assert_eq!(mcp_body["result"]["isError"], true);
    let tool_err: Value =
        serde_json::from_str(mcp_body["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(tool_err["kind"], "rate-limited");
    assert_eq!(tool_err["retryAfterSeconds"], 30);

    served.close().await;
}
