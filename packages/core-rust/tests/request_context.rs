use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use acid_cat_core::http::{HttpOptions, HttpSurface};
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

#[test]
#[should_panic(expected = "from 400 to 599")]
fn a_refusal_needs_a_status_from_400_to_599() {
    let _ = Refusal::new(200, "Not a refusal.");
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
