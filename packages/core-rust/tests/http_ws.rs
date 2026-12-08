use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use acid_cat_core::http::{EventTransport, HttpClient, HttpOptions, HttpSurface};
use acid_cat_core::remote::{self, Refusal};
use acid_cat_core::{App, Emitted, Event, Kind, Subscription};
use futures::StreamExt;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::broadcast;

#[derive(Default)]
struct Bus {
    sender: Option<broadcast::Sender<(String, String)>>,
    listeners: Arc<AtomicUsize>,
}

struct WatchGuard(Arc<AtomicUsize>);

impl Drop for WatchGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

#[derive(Deserialize, JsonSchema)]
struct WatchInput {
    room: Option<String>,
}

#[derive(Serialize, JsonSchema)]
struct Reading {
    room: String,
    value: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    cursor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max_age_ms: Option<u64>,
}

struct BusFixture {
    app: Arc<acid_cat_core::Application<Bus>>,
    bus: Arc<Bus>,
    sender: broadcast::Sender<(String, String)>,
}

fn bus_app() -> BusFixture {
    let (sender, _) = broadcast::channel(32);
    let bus = Arc::new(Bus {
        sender: Some(sender.clone()),
        listeners: Arc::new(AtomicUsize::new(0)),
    });
    let app = App::<Bus>::new()
        .target("api", ["http"])
        .target("other", ["http"])
        .event(
            Event::new("bus.reading", "Emit each reading for the room.")
                .audience(["api"])
                .input::<WatchInput>()
                .payload::<Reading>()
                .subscribe(|input, sub: Subscription<Bus>| {
                    let bus = sub.context_arc();
                    let cursor = sub.cursor().map(str::to_owned);
                    let max_age_ms = sub.max_age_ms();
                    let mut rx = bus.sender.as_ref().unwrap().subscribe();
                    bus.listeners.fetch_add(1, Ordering::SeqCst);
                    let guard = WatchGuard(bus.listeners.clone());
                    async_stream::stream! {
                        let _guard = guard;
                        if cursor.is_some() || max_age_ms.is_some() {
                            yield Ok(Emitted::new(Reading {
                                room: input.room.clone().unwrap_or_else(|| "resumed".into()),
                                value: "resumed".into(),
                                cursor: cursor.clone(),
                                max_age_ms,
                            }).cursor("c1"));
                        }
                        while let Ok((room, value)) = rx.recv().await {
                            if input.room.as_deref().is_none_or(|wanted| wanted == room) {
                                yield Ok(Emitted::new(Reading {
                                    room,
                                    value,
                                    cursor: None,
                                    max_age_ms: None,
                                }));
                            }
                        }
                    }
                }),
        )
        .event(
            Event::new("bus.secret", "Only for another target.")
                .audience(["other"])
                .payload::<Reading>()
                .subscribe(|(), _| futures::stream::empty()),
        )
        .build()
        .expect("app builds");
    BusFixture { app, bus, sender }
}

#[tokio::test]
async fn websocket_client_multiplexes_resumes_cancels_and_receives_complete_on_server_close() {
    let BusFixture { app, bus, sender } = bus_app();
    let surface = Arc::new(HttpSurface::new(
        app,
        bus.clone(),
        HttpOptions {
            base: "/api".into(),
            keepalive: Duration::from_millis(30),
            ..HttpOptions::default()
        },
    ));
    let served = remote::serve(
        "127.0.0.1:0".parse().unwrap(),
        vec![("/api".into(), surface)],
    )
    .await
    .expect("server starts");

    let client = HttpClient::new(&format!("{}/api", served.url()))
        .unwrap()
        .events(EventTransport::WebSocket);

    let unknown = client
        .subscribe("bus.secret", &json!({}), None, None)
        .await
        .err()
        .expect("unknown event fails");
    assert_eq!(unknown.kind, Kind::UnknownCapability);

    let mut sub1 = client
        .subscribe(
            "bus.reading",
            &json!({ "room": "a" }),
            Some("c0"),
            Some(5000),
        )
        .await
        .expect("sub1 starts");
    let first = sub1.next().await.unwrap().expect("resumed occurrence");
    assert_eq!(first.cursor.as_deref(), Some("c1"));
    assert_eq!(first.data["cursor"], json!("c0"));
    assert_eq!(first.data["max_age_ms"], json!(5000));

    let mut sub2 = client
        .subscribe("bus.reading", &json!({ "room": "b" }), None, None)
        .await
        .expect("sub2 starts");
    assert_eq!(bus.listeners.load(Ordering::SeqCst), 2);

    let _ = sender.send(("a".into(), "one".into()));
    let _ = sender.send(("b".into(), "two".into()));
    assert_eq!(
        sub1.next().await.unwrap().unwrap().data["value"],
        json!("one")
    );
    assert_eq!(
        sub2.next().await.unwrap().unwrap().data["value"],
        json!("two")
    );

    drop(sub1);
    for _ in 0..50 {
        if bus.listeners.load(Ordering::SeqCst) == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(bus.listeners.load(Ordering::SeqCst), 1);

    let _ = sender.send(("b".into(), "three".into()));
    assert_eq!(
        sub2.next().await.unwrap().unwrap().data["value"],
        json!("three")
    );

    let closing = tokio::spawn(served.close());
    assert!(sub2.next().await.is_none());
    closing.await.expect("server closes cleanly");
}

#[derive(Serialize, JsonSchema)]
struct Who {
    caller: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    proxy: Option<String>,
}

struct CallerCtx {
    caller: String,
    proxy: Option<String>,
}

#[tokio::test]
async fn connection_init_authenticates_with_request_context_and_protects_upgrade_headers() {
    let app = App::<CallerCtx>::new()
        .target("api", ["http"])
        .event(
            Event::new("who.checked", "Emit caller once.")
                .audience(["api"])
                .payload::<Who>()
                .subscribe(|(), sub: Subscription<CallerCtx>| {
                    let ctx = sub.context_arc();
                    futures::stream::iter([Ok(Emitted::new(Who {
                        caller: ctx.caller.clone(),
                        proxy: ctx.proxy.clone(),
                    }))])
                }),
        )
        .build()
        .expect("app builds");

    let surface = Arc::new(HttpSurface::with_request_context(
        app,
        |parts| {
            let auth = parts
                .headers
                .get("authorization")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.strip_prefix("Bearer "))
                .map(str::to_owned);
            let proxy = parts
                .headers
                .get("x-proxy")
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned);
            async move {
                match auth {
                    Some(caller) => Ok(CallerCtx { caller, proxy }),
                    None => Err(Refusal::new(401, "Give a valid token.")),
                }
            }
        },
        HttpOptions {
            keepalive: Duration::ZERO,
            ..HttpOptions::default()
        },
    ));
    let served = remote::serve("127.0.0.1:0".parse().unwrap(), vec![("/".into(), surface)])
        .await
        .expect("server starts");

    let denied = HttpClient::new(&served.url())
        .unwrap()
        .events(EventTransport::WebSocket)
        .subscribe("who.checked", &json!({}), None, None)
        .await
        .err()
        .expect("unauthenticated client refused");
    assert_eq!(denied.kind, Kind::Internal);
    assert_eq!(denied.message, "Give a valid token.");

    let mut authed = HttpClient::new(&served.url())
        .unwrap()
        .header("Authorization", "Bearer ada")
        .unwrap()
        .header("X-Proxy", "trusted")
        .unwrap()
        .events(EventTransport::WebSocket)
        .subscribe("who.checked", &json!({}), None, None)
        .await
        .expect("authenticated client subscribes");
    let first = authed.next().await.unwrap().expect("occurrence");
    assert_eq!(first.data, json!({ "caller": "ada", "proxy": "trusted" }));
    assert!(authed.next().await.is_none());

    served.close().await;
}

#[cfg(unix)]
#[tokio::test]
async fn websocket_client_works_over_unix_socket() {
    let BusFixture { app, bus, .. } = bus_app();
    let surface = Arc::new(HttpSurface::new(
        app,
        bus,
        HttpOptions {
            base: "/api".into(),
            keepalive: Duration::ZERO,
            ..HttpOptions::default()
        },
    ));
    let socket_path =
        std::env::temp_dir().join(format!("acid-cat-ws-unix-{}.sock", std::process::id()));
    let _ = std::fs::remove_file(&socket_path);
    let served = remote::serve_unix(&socket_path, vec![("/api".into(), surface)])
        .await
        .expect("unix server starts");

    let mut stream = HttpClient::new(&format!("{}/api", served.url()))
        .unwrap()
        .unix_socket(&socket_path)
        .events(EventTransport::WebSocket)
        .subscribe("bus.reading", &json!({}), Some("u0"), None)
        .await
        .expect("unix ws subscribes");
    let first = stream.next().await.unwrap().expect("occurrence");
    assert_eq!(first.data["cursor"], json!("u0"));
    drop(stream);
    served.close().await;
}

#[tokio::test]
async fn websocket_client_reports_unavailable_without_leaking_headers_when_server_is_down() {
    let served = remote::serve("127.0.0.1:0".parse().unwrap(), Vec::new())
        .await
        .unwrap();
    let url = served.url();
    served.close().await;

    let err = HttpClient::new(&url)
        .unwrap()
        .header("Authorization", "Bearer s3cr3t-token")
        .unwrap()
        .events(EventTransport::WebSocket)
        .subscribe("a.b", &json!({}), None, None)
        .await
        .err()
        .expect("down server fails");
    assert_eq!(err.kind, Kind::Unavailable);
    assert!(!err.message.contains("s3cr3t"));
}
