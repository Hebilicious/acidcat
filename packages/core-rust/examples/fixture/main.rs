#[path = "../../tests/fixture_settings/mod.rs"]
mod fixture_settings;

mod app;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use acid_cat_core::{App, Application, Availability, Emitted, MemoryAttachmentStore};
use app::{Fixture, fixture, fixture_forwarded_to};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

#[derive(Default)]
struct ContextCounts {
    acquired: AtomicU64,
    released: AtomicU64,
}

struct ContextGuard(Arc<ContextCounts>);

impl Drop for ContextGuard {
    fn drop(&mut self) {
        self.0.released.fetch_add(1, Ordering::SeqCst);
    }
}

struct RequestContext {
    caller: String,
    context_counts: Arc<ContextCounts>,
    _context_guard: ContextGuard,
}

#[derive(Serialize, JsonSchema)]
struct ContextOutput {
    caller: String,
    target: String,
    acquired: u64,
    released: u64,
}

#[derive(Serialize, JsonSchema)]
struct ContextPayload {
    caller: String,
    target: String,
}

fn skills_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../cli/conformance/mcp-skills")
}

fn context_fixture() -> Arc<Application<RequestContext>> {
    App::new()
        .title("AcidCat per-request context fixture")
        .scopes(["context:read", "unused"])
        .scope("context:read", |_| Ok(()))
        .target("mcp", ["mcp"])
        .target("api", ["http", "capnp"])
        .capability(
            acid_cat_core::Capability::<RequestContext>::new(
                "fixture.context",
                "Return the caller, target, and per-request context counts.",
            )
            .audience(["mcp", "api"])
            .access(json!({"all":["public","context:read"]}))
            .read_only()
            .output::<ContextOutput>()
            .run(|(), call| async move {
                let ctx = call.context();
                Ok(ContextOutput {
                    caller: ctx.caller.clone(),
                    target: call.target().to_owned(),
                    acquired: ctx.context_counts.acquired.load(Ordering::SeqCst),
                    released: ctx.context_counts.released.load(Ordering::SeqCst),
                })
            }),
        )
        .event(
            acid_cat_core::Event::<RequestContext>::new(
                "fixture.context.stream",
                "Give one occurrence with the caller and the target of the subscription, then end.",
            )
            .audience(["mcp", "api"])
            .access("public")
            .payload::<ContextPayload>()
            .subscribe(|(), subscription| {
                let payload = ContextPayload {
                    caller: subscription.context().caller.clone(),
                    target: subscription.target().to_owned(),
                };
                futures::stream::iter([Ok(Emitted::new(payload))])
            }),
        )
        .build()
        .unwrap_or_else(|problems| panic!("the context fixture does not conform: {problems:?}"))
}

#[derive(Deserialize, JsonSchema)]
struct Serve {
    marker: String,
    #[serde(default)]
    stuck: bool,
}

#[derive(Serialize, JsonSchema)]
struct Closed {
    closed: bool,
}

fn serving_until_cancelled() -> Arc<Application<()>> {
    App::new()
        .target("cli", ["cli"])
        .capability(
            acid_cat_core::Capability::new(
                "fixture.serve",
                "Write a file at the marker path, and serve until the call is cancelled. Then write a file at the marker path with .closed after it, and return closed. With stuck, never end.",
            )
            .audience(["cli"])
            .finish_after_cancel()
            .input::<Serve>()
            .output::<Closed>()
            .run(|Serve { marker, stuck }, call| async move {
                let _ = std::fs::write(&marker, "");
                call.cancel_token().cancelled().await;
                if stuck {
                    std::future::pending::<()>().await;
                }
                let _ = std::fs::write(format!("{marker}.closed"), "");
                Ok(Closed { closed: true })
            }),
        )
        .build()
        .unwrap_or_else(|problems| panic!("the fixture does not conform: {problems:?}"))
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let skills = skills_dir();
    let app = fixture(&skills);
    let context = Arc::new(Fixture::default());
    match args.first().map(String::as_str) {
        Some("catalog") => print!("{}", app.render_catalog()),
        Some("serve") => {
            use acid_cat_core::http::{HttpAttachments, HttpOptions, HttpSurface};
            use acid_cat_core::mcp::{
                McpAttachments, McpOptions, McpSurface, Principal, WebhookOptions,
            };
            let allowed_origins: Vec<String> = args
                .windows(2)
                .filter(|pair| pair[0] == "--allowed-origin")
                .map(|pair| pair[1].clone())
                .collect();
            #[cfg(feature = "capnp")]
            let capnp_limits = {
                let mut limits = acid_cat_core::capnp::CapnpLimits::default();
                for pair in args.windows(2) {
                    if pair[0] == "--capnp-max-bytes"
                        && let Ok(n) = pair[1].parse::<usize>()
                    {
                        limits.max_message_bytes = n;
                    } else if pair[0] == "--capnp-traversal-words"
                        && let Ok(n) = pair[1].parse::<usize>()
                    {
                        limits.traversal_limit_words = n;
                    }
                }
                limits
            };
            let http = HttpSurface::new(
                app.clone(),
                context.clone(),
                HttpOptions {
                    allowed_origins: allowed_origins.clone(),
                    base: "/api".into(),
                    attachments: Some(
                        HttpAttachments::new(Arc::new(MemoryAttachmentStore::new()))
                            .maximum_bytes(1_048_576),
                    ),
                    #[cfg(feature = "capnp")]
                    capnp_bindings: fixture_bindings(&args),
                    #[cfg(feature = "capnp")]
                    capnp_limits,
                    ..HttpOptions::default()
                },
            );
            let webhooks = args
                .iter()
                .position(|arg| arg == "--webhook-ca")
                .and_then(|index| args.get(index + 1))
                .map(|file| WebhookOptions {
                    allow_private_networks: true,
                    trusted_certificates: vec![
                        std::fs::read_to_string(file).expect("the certificate file can be read"),
                    ],
                    retry_delay: Arc::new(|_| std::time::Duration::from_millis(50)),
                    min_ttl: std::time::Duration::from_millis(fixture_settings::WEBHOOK_MIN_TTL_MS),
                    max_subscriptions: fixture_settings::WEBHOOK_MAX_SUBSCRIPTIONS,
                    signing_keys: vec![signing_key("fixture-1"), signing_key("fixture-2")],
                    egress_ip_ranges: vec!["203.0.113.0/24".into(), "2001:db8::/32".into()],
                    ..WebhookOptions::default()
                });
            let principal: Principal = Arc::new(|headers| {
                headers
                    .get("authorization")?
                    .to_str()
                    .ok()?
                    .strip_prefix("Bearer ")
                    .map(str::to_owned)
            });
            let mcp = McpSurface::new(
                app.clone(),
                context.clone(),
                McpOptions {
                    allowed_origins: allowed_origins.clone(),
                    poll: poll(),
                    principal: Some(principal),
                    webhooks,
                    attachments: Some(McpAttachments::new(Arc::new(MemoryAttachmentStore::new()))),
                    ..McpOptions::new("fixture", "0.0.0")
                },
            );
            let mcp_lease = McpSurface::new(
                app.clone(),
                Arc::new(Fixture::default()),
                McpOptions {
                    poll: acid_cat_core::mcp::PollOptions {
                        lease: std::time::Duration::from_millis(fixture_settings::POLL_LEASE_MS),
                        ..Default::default()
                    },
                    ..McpOptions::new("fixture", "0.0.0")
                },
            );
            let mcp_text_only = McpSurface::new(
                app.clone(),
                context.clone(),
                McpOptions {
                    text_only: true,
                    ..McpOptions::new("fixture", "0.0.0")
                },
            );
            let context_app = context_fixture();
            let context_api = HttpSurface::with_request_context(
                context_app.clone(),
                request_context_factory(),
                HttpOptions {
                    base: "/context-api".into(),
                    allowed_origins: allowed_origins.clone(),
                    cors: acid_cat_core::remote::Cors {
                        credentials: true,
                        ..Default::default()
                    },
                    ..HttpOptions::default()
                },
            );
            let oauth_mcp = Arc::new(McpSurface::with_request_context(
                context_app.clone(),
                request_context_factory(),
                McpOptions {
                    oauth: Some(acid_cat_core::mcp::OAuth {
                        resource: "https://mcp.example.org/oauth-mcp".into(),
                        authorization_servers: vec!["https://auth.example.org".into()],
                    }),
                    ..McpOptions::new("fixture", "0.0.0")
                },
            ));
            let context_mcp = McpSurface::with_request_context(
                context_app,
                request_context_factory(),
                McpOptions {
                    allowed_origins,
                    cors: acid_cat_core::remote::Cors {
                        credentials: true,
                        expose_headers: vec!["WWW-Authenticate".into(), "X-Request-Id".into()],
                    },
                    ..McpOptions::new("fixture", "0.0.0")
                },
            );
            let cli = HttpSurface::new(
                app.clone(),
                context.clone(),
                HttpOptions {
                    target: "cli".into(),
                    base: "/cli".into(),
                    attachments: Some(HttpAttachments::new(Arc::new(MemoryAttachmentStore::new()))),
                    ..HttpOptions::default()
                },
            );
            let routes: acid_cat_core::remote::Routes = vec![
                ("/api".into(), Arc::new(http)),
                ("/cli".into(), Arc::new(cli)),
                ("/context-api".into(), Arc::new(context_api)),
                ("/context-mcp".into(), Arc::new(context_mcp)),
                ("/oauth-mcp".into(), oauth_mcp.clone()),
                ("/.well-known/oauth-protected-resource".into(), oauth_mcp),
                ("/mcp".into(), Arc::new(mcp)),
                ("/mcp-lease".into(), Arc::new(mcp_lease)),
                ("/mcp-text-only".into(), Arc::new(mcp_text_only)),
            ];
            let served = acid_cat_core::remote::serve("127.0.0.1:0".parse().unwrap(), routes)
                .await
                .expect("the server starts");
            println!("{}", served.url());
            std::future::pending::<()>().await;
        }
        #[cfg(feature = "capnp")]
        Some("serve-capnp") => {
            use acid_cat_core::capnp::{
                AttachmentsOptions, AuthRefusal, AuthRequest, CapnpMode, ServeOptions, Server,
                ServerOptions, serve,
            };
            let mut unix_path: Option<std::path::PathBuf> = None;
            let mut ws_mode = false;
            let mut packed = false;
            let mut buffer_limit: Option<usize> = None;
            let mut batch_limit = None;
            let mut idx = 1;
            while idx < args.len() {
                if args[idx] == "--unix" && idx + 1 < args.len() {
                    unix_path = Some(std::path::PathBuf::from(&args[idx + 1]));
                    idx += 2;
                } else if args[idx] == "--batch-limit" && idx + 1 < args.len() {
                    batch_limit = Some(args[idx + 1].parse().expect("batch-limit"));
                    idx += 2;
                } else if args[idx] == "--buffer-limit" && idx + 1 < args.len() {
                    buffer_limit = Some(args[idx + 1].parse().expect("buffer-limit"));
                    idx += 2;
                } else if args[idx] == "--ws" {
                    ws_mode = true;
                    idx += 1;
                } else if args[idx] == "--packed" {
                    packed = true;
                    idx += 1;
                } else {
                    idx += 1;
                }
            }
            let bindings = fixture_bindings(&args);
            let mode = if args.iter().any(|arg| arg == "--direct") || unix_path.is_some() || ws_mode
            {
                CapnpMode::Direct
            } else {
                CapnpMode::Gate
            };
            let ctx = context.clone();
            let mut srv_opts = ServerOptions {
                bindings,
                target: "api".to_string(),
                mode,
                context: Some(context.clone()),
                authenticate: Some(Arc::new(move |req: AuthRequest| {
                    let c = ctx.clone();
                    Box::pin(async move {
                        if req.bearer_token != "conform-token" {
                            Err(AuthRefusal {
                                status: 401,
                                message: "Invalid token.".to_string(),
                            })
                        } else {
                            Ok(c)
                        }
                    })
                })),
                attachments: Some(AttachmentsOptions {
                    store: Some(Arc::new(MemoryAttachmentStore::new())),
                    ..Default::default()
                }),
                ..Default::default()
            };
            if let Some(limit) = batch_limit {
                srv_opts.batch_limit = limit;
            }
            if let Some(limit) = buffer_limit {
                srv_opts.buffer_limit = limit;
            }
            let capnp_srv = Server::new(app.clone(), srv_opts);
            let served = serve(
                capnp_srv,
                ServeOptions {
                    unix_path: unix_path.clone(),
                    websocket: ws_mode,
                    packed,
                    zstd: args.iter().any(|arg| arg == "--zstd"),
                    zstd_stream: args.iter().any(|arg| arg == "--zstd-stream"),
                    ..Default::default()
                },
            )
            .await
            .expect("the capnp server starts");
            if let Some(ref p) = unix_path {
                println!("unix://{}", p.display());
            } else if let Some(ref url) = served.url {
                println!("{url}");
            } else {
                println!("capnp://{}", served.address);
            }
            std::future::pending::<()>().await;
        }
        #[cfg(feature = "capnp")]
        Some("http-capnp-probe") => {
            use acid_cat_core::http::HttpClient;
            use acid_cat_core::{Kind, Outcome};
            let base = args.get(1).expect("base url");
            let bindings = fixture_bindings(&args).expect("--bindings required");
            let client = HttpClient::new(base)
                .expect("valid http client url")
                .capnp_bindings(bindings);
            let echo = client
                .invoke("fixture.echo", &json!({ "text": "from-rust-http" }))
                .await;
            assert_eq!(echo, Outcome::Value(json!({ "text": "from-rust-http" })));
            let neg = client
                .invoke("fixture.check", &json!({ "path": "bad" }))
                .await;
            assert!(
                matches!(neg, Outcome::Negative(_)),
                "expected negative verdict, got {neg:?}"
            );
            let refused = client.invoke("fixture.refuse", &json!({})).await;
            match refused {
                Outcome::Failure(val) => assert_eq!(val["_tag"], "Refused"),
                other => panic!("expected Refused failure, got {other:?}"),
            }
            let rl = client
                .invoke(
                    "fixture.guard",
                    &json!({ "kind": "rate-limited", "retryAfterSeconds": 60 }),
                )
                .await;
            match rl {
                Outcome::CallFailure(cf) => {
                    assert_eq!(cf.kind, Kind::RateLimited);
                    assert_eq!(cf.retry_after_seconds, Some(60));
                }
                other => panic!("expected rate-limited call failure, got {other:?}"),
            }
            let hidden = client.invoke("fixture.hidden", &json!({})).await;
            match hidden {
                Outcome::CallFailure(cf) => assert_eq!(cf.kind, Kind::UnknownCapability),
                other => panic!("expected unknown-capability, got {other:?}"),
            }
            println!("OK");
        }
        #[cfg(feature = "capnp")]
        Some("capnp-probe") => {
            use acid_cat_core::capnp::{CapnpMode, DialOptions, dial};
            use acid_cat_core::{Outcome, SubscribeOptions, bytes_stream, read_all_bytes};
            use tokio_util::sync::CancellationToken;
            let endpoint = args.get(1).cloned().expect("endpoint");
            let mode = match args.get(2).map(String::as_str) {
                Some("gate") => CapnpMode::Gate,
                _ => CapnpMode::Direct,
            };
            let token = args.get(3).cloned().unwrap_or_default();
            let packed = args.iter().any(|arg| arg == "--packed");
            let zstd_stream = args.iter().any(|arg| arg == "--zstd-stream");
            let zstd = args.iter().any(|arg| arg == "--zstd");
            let bindings = fixture_bindings(&args);
            let typed = bindings.is_some();
            let mut opts = DialOptions {
                bindings,
                mode,
                bearer_token: token,
                packed,
                zstd,
                zstd_stream,
                ..Default::default()
            };
            if endpoint.starts_with("ws://") || endpoint.starts_with("wss://") {
                opts.websocket_url = Some(endpoint.clone());
            } else if let Some(p) = endpoint.strip_prefix("unix://") {
                opts.unix_path = Some(std::path::PathBuf::from(p));
            } else {
                opts.address = Some(endpoint.trim_start_matches("capnp://").to_string());
            }
            let client = dial(opts).await.expect("dial");
            let cancel = CancellationToken::new();
            let text = "from-rust".repeat(if zstd || zstd_stream { 512 } else { 1 });
            let out = client
                .invoke("fixture.echo", json!({"text": text}), &cancel)
                .await;
            assert_eq!(out, Outcome::Value(json!({"text": text})));
            if mode == CapnpMode::Gate && !packed && endpoint.starts_with("capnp://") {
                let input = json!({"key":"rust-client-finish"});
                let wait_held = || async {
                    loop {
                        let held = client.invoke("fixture.held", json!({}), &cancel).await;
                        let Outcome::Value(keys) = held else {
                            panic!("fixture.held failed")
                        };
                        if keys["keys"]
                            .as_array()
                            .expect("held keys")
                            .contains(&input["key"])
                        {
                            break;
                        }
                    }
                };
                let timeout = std::time::Duration::from_secs(5);
                if typed {
                    let stop = CancellationToken::new();
                    let invoke = client.invoke("fixture.finish", input.clone(), &stop);
                    let cancel_when_held = async {
                        wait_held().await;
                        stop.cancel();
                    };
                    let (out, ()) = tokio::time::timeout(timeout, async {
                        tokio::join!(invoke, cancel_when_held)
                    })
                    .await
                    .expect("finish after cancellation");
                    assert_eq!(out, Outcome::Value(input.clone()));
                }
                let mut call = client
                    .start_call("fixture.finish", input.clone())
                    .expect("start");
                tokio::time::timeout(timeout, wait_held())
                    .await
                    .expect("call started");
                call.cancel();
                assert_eq!(call.wait().await, Outcome::Value(input));
            }
            let ticks = if zstd_stream { 100 } else { 3 };
            let mut sub = client
                .subscribe(
                    "fixture.ticks",
                    json!({"count": ticks}),
                    SubscribeOptions::default(),
                )
                .await
                .expect("subscribe");
            let mut count = 0;
            while let Some(item) = sub.next().await {
                item.expect("occ");
                count += 1;
            }
            assert_eq!(count, ticks);
            if !typed {
                let payload = b"rust-client-interop-attachment-payload".to_vec();
                let meta = client
                    .register_attachment(
                        "probe.txt",
                        "text/plain",
                        None,
                        bytes_stream(payload.clone()),
                    )
                    .await
                    .expect("register");
                let opened = client.open_attachment(&meta.handle).await.expect("open");
                let got = read_all_bytes(opened.body).await.expect("read");
                assert_eq!(got.as_ref(), payload.as_slice());
                client
                    .release_attachment(&meta.handle)
                    .await
                    .expect("release");
            }
            client.close().await;
            println!("OK");
        }
        Some("serve-stop") => {
            use acid_cat_core::http::{HttpOptions, HttpSurface};
            use acid_cat_core::mcp::{McpOptions, McpSurface};
            let http = HttpSurface::new(
                app.clone(),
                context.clone(),
                HttpOptions {
                    base: "/api".into(),
                    ..HttpOptions::default()
                },
            );
            let mcp = McpSurface::new(
                app.clone(),
                context.clone(),
                McpOptions {
                    poll: poll(),
                    ..McpOptions::new("fixture", "0.0.0")
                },
            );
            let routes: acid_cat_core::remote::Routes = vec![
                ("/api".into(), Arc::new(http)),
                ("/mcp".into(), Arc::new(mcp)),
            ];
            let served = acid_cat_core::remote::serve("127.0.0.1:0".parse().unwrap(), routes)
                .await
                .expect("the server starts");
            println!(
                "{}",
                json!({
                    "http": format!("{}/api", served.url()),
                    "mcp": format!("{}/mcp", served.url()),
                })
            );
            wait_for_shutdown_signal().await;
            served.close().await;
        }
        Some("mcp-stdio") => {
            use acid_cat_core::mcp::{McpAttachments, McpStdioOptions, serve_stdio};
            let text_only = args.iter().skip(1).any(|arg| arg == "--text-only");
            serve_stdio(
                app,
                context,
                McpStdioOptions {
                    poll: poll(),
                    attachments: Some(McpAttachments::new(Arc::new(MemoryAttachmentStore::new()))),
                    text_only,
                    ..McpStdioOptions::new("fixture", "0.0.0")
                },
            )
            .await;
        }
        Some("language") => {
            run_language_adapter(app, context).await;
        }
        Some("cli") => {
            use acid_cat_core::cli::{CliOptions, run_cli_process};
            let code = run_cli_process(
                app,
                context,
                CliOptions::new("fixture", "0.0.0"),
                args[1..].to_vec(),
            )
            .await;
            std::process::exit(code);
        }
        Some("cli-target") => {
            use acid_cat_core::cli::{CliOptions, run_cli_process};
            let mut options = CliOptions::new("fixture", "0.0.0");
            options.target = args[1].clone();
            let code = run_cli_process(app, context, options, args[2..].to_vec()).await;
            std::process::exit(code);
        }
        Some(mode @ ("cli-then-host" | "host-then-cli" | "cli-then-host-with-no-handler")) => {
            use acid_cat_core::cli::{CliOptions, run_cli_process};
            #[cfg(unix)]
            if mode == "host-then-cli" {
                app::count_interrupts();
            }
            run_cli_process(
                app,
                context,
                CliOptions::new("fixture", "0.0.0"),
                args[1..].to_vec(),
            )
            .await;
            if mode == "cli-then-host-with-no-handler" {
                eprintln!("returned");
                let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
                eprintln!("still running");
                std::process::exit(0);
            }
            go_on_as_a_host();
        }
        Some("cli-forwarded") => {
            use acid_cat_core::cli::{CliOptions, run_cli_process};
            use acid_cat_core::http::HttpClient;
            let url = args.get(1).expect("the URL of the server");
            let mut client = HttpClient::new(url).expect("an http URL");
            if let Ok(auth) = std::env::var("FIXTURE_AUTHORIZATION")
                && !auth.is_empty()
            {
                client = client
                    .header("Authorization", &auth)
                    .expect("a valid Authorization header");
            }
            let code = run_cli_process(
                fixture_forwarded_to(&skills, Some(Arc::new(client))),
                context,
                CliOptions::new("fixture", "0.0.0"),
                args[2..].to_vec(),
            )
            .await;
            std::process::exit(code);
        }
        Some("cli-blocking") => {
            use acid_cat_core::cli::{CliOptions, run_cli_process};
            let context = Fixture::blocking();
            let mut options = CliOptions::new("fixture", "0.0.0");
            if let Ok(text) = std::env::var("FIXTURE_INTERRUPT_GRACE_MS")
                && !text.is_empty()
            {
                let grace: u64 = text.parse().expect("a number of milliseconds");
                options = options.interrupt_grace(std::time::Duration::from_millis(grace));
            }
            let code = run_cli_process(app, Arc::new(context), options, args[1..].to_vec()).await;
            std::process::exit(code);
        }
        Some("cli-finishing") => {
            use acid_cat_core::cli::{CliOptions, run_cli_process};
            let grace = std::env::var("FIXTURE_INTERRUPT_GRACE_MS")
                .expect("the grace period in FIXTURE_INTERRUPT_GRACE_MS")
                .parse()
                .expect("a number of milliseconds");
            let code = run_cli_process(
                serving_until_cancelled(),
                Arc::new(()),
                CliOptions::new("fixture", "0.0.0")
                    .interrupt_grace(std::time::Duration::from_millis(grace)),
                args[1..].to_vec(),
            )
            .await;
            std::process::exit(code);
        }
        _ => {
            eprintln!(
                "Usage: fixture <catalog|serve|mcp-stdio|language|cli|cli-blocking|cli-finishing|cli-then-host|cli-forwarded> [args]"
            );
            std::process::exit(2);
        }
    }
}

fn request_context_factory() -> impl Fn(
    &http::request::Parts,
) -> std::future::Ready<
    Result<RequestContext, acid_cat_core::remote::Refusal>,
> + Send
+ Sync
+ 'static {
    let counts = Arc::new(ContextCounts::default());
    move |parts| {
        let valid = parts
            .headers
            .get("authorization")
            .and_then(|value| value.to_str().ok())
            == Some("Bearer conform-token");
        std::future::ready(if valid {
            counts.acquired.fetch_add(1, Ordering::SeqCst);
            Ok(RequestContext {
                caller: "conform-caller".into(),
                context_counts: counts.clone(),
                _context_guard: ContextGuard(counts.clone()),
            })
        } else {
            Err(
                acid_cat_core::remote::Refusal::new(401, "Give a valid token.")
                    .header("WWW-Authenticate", "Bearer"),
            )
        })
    }
}

fn signing_key(kid: &str) -> Value {
    use base64::Engine;
    let seed: [u8; 32] = rand::random();
    json!({
        "kty": "OKP",
        "crv": "Ed25519",
        "kid": kid,
        "d": base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(seed),
    })
}

fn poll() -> acid_cat_core::mcp::PollOptions {
    acid_cat_core::mcp::PollOptions {
        buffer_limit: fixture_settings::POLL_BUFFER,
        ..Default::default()
    }
}

async fn wait_for_shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut terminate = signal(SignalKind::terminate()).expect("SIGTERM listener");
        let mut interrupt = signal(SignalKind::interrupt()).expect("SIGINT listener");
        tokio::select! {
            _ = terminate.recv() => {}
            _ = interrupt.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

fn go_on_as_a_host() -> ! {
    #[cfg(unix)]
    {
        if !app::has_interrupt_counter() {
            app::count_interrupts();
        }
        eprintln!("returned");
        app::wait_for_interrupts(1);
        eprintln!("interrupt 1");
        app::wait_for_interrupts(2);
        eprintln!("interrupt 2");
    }
    let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
    eprintln!("still running");
    std::process::exit(0);
}

fn availability_json(availability: &Availability) -> Value {
    match availability {
        Availability::Available => json!({ "available": true }),
        Availability::Unavailable { reason } => json!({ "available": false, "reason": reason }),
    }
}

enum SubCmd {
    Next { req: String },
    Cancel,
}

async fn run_language_adapter(app: Arc<Application<Fixture>>, context: Arc<Fixture>) {
    use acid_cat_core::{Session, SubscribeOptions};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Value>();
    let writer = tokio::spawn(async move {
        let mut stdout = tokio::io::stdout();
        while let Some(value) = out_rx.recv().await {
            if let Ok(text) = serde_json::to_string(&value) {
                if stdout.write_all(text.as_bytes()).await.is_err()
                    || stdout.write_all(b"\n").await.is_err()
                    || stdout.flush().await.is_err()
                {
                    break;
                }
            }
        }
    });

    let mut sessions: HashMap<String, Session<Fixture>> = HashMap::new();
    let calls: Arc<Mutex<HashMap<String, CancellationToken>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let mut subscriptions: HashMap<String, mpsc::UnboundedSender<SubCmd>> = HashMap::new();
    let mut watches: HashMap<String, CancellationToken> = HashMap::new();
    let mut next_session: u64 = 0;

    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(id) = msg.get("id").and_then(Value::as_i64) else {
            continue;
        };
        let Some(op) = msg.get("op").and_then(Value::as_str) else {
            continue;
        };

        match op {
            "hello" => {
                let _ = out_tx.send(json!({ "id": id, "language": "rust" }));
            }
            "open" => {
                let target = msg.get("target").and_then(Value::as_str).unwrap_or("");
                let buffer_limit = msg
                    .get("bufferLimit")
                    .and_then(Value::as_u64)
                    .and_then(|n| usize::try_from(n).ok());
                let session = match buffer_limit {
                    Some(limit) => Session::with_buffer_limit(&app, target, context.clone(), limit),
                    None => Session::open(&app, target, context.clone()),
                };
                next_session += 1;
                let sid = format!("s{next_session}");
                let closing = session.closing().clone();
                let closing_out = out_tx.clone();
                let closing_sid = sid.clone();
                tokio::spawn(async move {
                    closing.cancelled().await;
                    let _ = closing_out
                        .send(json!({ "event": "session_closing", "session": closing_sid }));
                });
                let reply = json!({
                    "id": id,
                    "session": sid,
                    "catalog": session.catalog(),
                    "capabilities": session.capability_ids(),
                    "events": session.event_ids(),
                    "closing": session.closing().is_cancelled(),
                });
                sessions.insert(sid, session);
                let _ = out_tx.send(reply);
            }
            "close" => {
                let sid = msg.get("session").and_then(Value::as_str).unwrap_or("");
                let closing = if let Some(session) = sessions.get(sid) {
                    session.close();
                    session.closing().is_cancelled()
                } else {
                    true
                };
                let _ = out_tx.send(json!({ "id": id, "closing": closing }));
            }
            "call" => {
                let sid = msg.get("session").and_then(Value::as_str).unwrap_or("");
                let capability = msg
                    .get("capability")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let work = msg
                    .get("work")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let input = msg.get("input").cloned().unwrap_or(Value::Null);
                let pre_cancelled = msg
                    .get("preCancelled")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let token = CancellationToken::new();
                if pre_cancelled {
                    token.cancel();
                }
                calls.lock().unwrap().insert(work.clone(), token.clone());
                let session = sessions.get(sid).cloned();
                let _ = out_tx.send(json!({ "id": id, "started": true }));
                let out = out_tx.clone();
                let calls_ref = calls.clone();
                tokio::spawn(async move {
                    let outcome = match session {
                        Some(session) => session.invoke(&capability, input, &token).await.to_json(),
                        None => json!({ "kind": "cancelled", "message": "Unknown session." }),
                    };
                    calls_ref.lock().unwrap().remove(&work);
                    let _ =
                        out.send(json!({ "event": "call_end", "work": work, "outcome": outcome }));
                });
            }
            "cancel" => {
                let work = msg.get("work").and_then(Value::as_str).unwrap_or("");
                if let Some(token) = calls.lock().unwrap().get(work).cloned() {
                    token.cancel();
                } else if let Some(sub_tx) = subscriptions.get(work) {
                    let _ = sub_tx.send(SubCmd::Cancel);
                }
                let _ = out_tx.send(json!({ "id": id, "ok": true }));
            }
            "availability" => {
                let sid = msg.get("session").and_then(Value::as_str).unwrap_or("");
                let capability = msg.get("capability").and_then(Value::as_str).unwrap_or("");
                let avail = sessions
                    .get(sid)
                    .and_then(|s| s.availability(capability))
                    .map(|a| availability_json(&a))
                    .unwrap_or(Value::Null);
                let _ = out_tx.send(json!({ "id": id, "availability": avail }));
            }
            "watch_availability" => {
                let sid = msg.get("session").and_then(Value::as_str).unwrap_or("");
                let watch = msg
                    .get("watch")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let capability = msg
                    .get("capability")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                let session = sessions.get(sid).cloned();
                let stop = CancellationToken::new();
                watches.insert(watch.clone(), stop.clone());
                let _ = out_tx.send(json!({ "id": id, "ok": true }));
                if let Some(session) = session {
                    let mut rx = session.availability_changes();
                    let out = out_tx.clone();
                    tokio::spawn(async move {
                        loop {
                            tokio::select! {
                                () = stop.cancelled() => break,
                                item = rx.recv() => match item {
                                    Some(()) => {
                                        let mut event = json!({ "event": "availability_changed", "watch": watch });
                                        if let Some(cap) = capability.as_deref()
                                            && let Some(avail) = session.availability(cap)
                                        {
                                            event["availability"] = availability_json(&avail);
                                        }
                                        let _ = out.send(event);
                                    }
                                    None => {
                                        let _ = out.send(json!({ "event": "watch_end", "watch": watch }));
                                        break;
                                    }
                                }
                            }
                        }
                    });
                }
            }
            "state" => {
                let sid = msg.get("session").and_then(Value::as_str).unwrap_or("");
                let capability = msg.get("capability").and_then(Value::as_str).unwrap_or("");
                match sessions.get(sid).and_then(|s| s.state(capability)) {
                    Some(sw) => {
                        let _ = out_tx
                            .send(json!({ "id": id, "hasState": true, "snapshot": sw.snapshot() }));
                    }
                    None => {
                        let _ = out_tx.send(json!({ "id": id, "hasState": false }));
                    }
                }
            }
            "watch_state" => {
                let sid = msg.get("session").and_then(Value::as_str).unwrap_or("");
                let capability = msg.get("capability").and_then(Value::as_str).unwrap_or("");
                let watch = msg
                    .get("watch")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let sw = sessions.get(sid).and_then(|s| s.state(capability));
                let stop = CancellationToken::new();
                watches.insert(watch.clone(), stop.clone());
                let _ = out_tx.send(json!({ "id": id, "ok": true }));
                if let Some(mut sw) = sw {
                    let out = out_tx.clone();
                    tokio::spawn(async move {
                        loop {
                            tokio::select! {
                                () = stop.cancelled() => break,
                                changed = sw.changed() => {
                                    if changed {
                                        let _ = out.send(json!({ "event": "state_changed", "watch": watch, "snapshot": sw.snapshot() }));
                                    } else {
                                        let _ = out.send(json!({ "event": "watch_end", "watch": watch }));
                                        break;
                                    }
                                }
                            }
                        }
                    });
                }
            }
            "unwatch" => {
                let watch = msg.get("watch").and_then(Value::as_str).unwrap_or("");
                if let Some(stop) = watches.remove(watch) {
                    stop.cancel();
                }
                let _ = out_tx.send(json!({ "id": id, "ok": true }));
            }
            "subscribe" => {
                let sid = msg.get("session").and_then(Value::as_str).unwrap_or("");
                let event = msg.get("event").and_then(Value::as_str).unwrap_or("");
                let work = msg
                    .get("work")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let input = msg.get("input").cloned().unwrap_or(Value::Null);
                let cursor = msg.get("cursor").and_then(Value::as_str).map(str::to_owned);
                let max_age_ms = msg.get("maxAgeMs").and_then(Value::as_f64);
                let pre_cancelled = msg
                    .get("preCancelled")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let cancel = CancellationToken::new();
                if pre_cancelled {
                    cancel.cancel();
                }
                let Some(session) = sessions.get(sid) else {
                    let _ = out_tx.send(json!({
                        "id": id,
                        "started": false,
                        "failure": { "kind": "cancelled", "message": "Unknown session." },
                    }));
                    continue;
                };
                match session.subscribe(
                    event,
                    input,
                    SubscribeOptions {
                        cursor,
                        max_age_ms,
                        cancel,
                    },
                ) {
                    Ok(mut occ) => {
                        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<SubCmd>();
                        subscriptions.insert(work.clone(), cmd_tx);
                        let _ = out_tx.send(json!({ "id": id, "started": true }));
                        let out = out_tx.clone();
                        tokio::spawn(async move {
                            while let Some(cmd) = cmd_rx.recv().await {
                                match cmd {
                                    SubCmd::Cancel => {
                                        occ.cancel();
                                        break;
                                    }
                                    SubCmd::Next { req } => {
                                        tokio::select! {
                                            biased;
                                            res = occ.next() => {
                                                match res {
                                                    Some(Ok(occurrence)) => {
                                                        let _ = out.send(json!({
                                                            "event": "next_result",
                                                            "work": work,
                                                            "req": req,
                                                            "status": "value",
                                                            "occurrence": occurrence.to_json(),
                                                        }));
                                                    }
                                                    Some(Err(failure)) => {
                                                        let _ = out.send(json!({
                                                            "event": "next_result",
                                                            "work": work,
                                                            "req": req,
                                                            "status": "error",
                                                            "failure": failure.to_json(),
                                                        }));
                                                    }
                                                    None => {
                                                        let _ = out.send(json!({
                                                            "event": "next_result",
                                                            "work": work,
                                                            "req": req,
                                                            "status": "done",
                                                        }));
                                                    }
                                                }
                                            }
                                            next_cmd = cmd_rx.recv() => {
                                                if matches!(next_cmd, Some(SubCmd::Cancel) | None) {
                                                    occ.cancel();
                                                    let _ = out.send(json!({
                                                        "event": "next_result",
                                                        "work": work,
                                                        "req": req,
                                                        "status": "abandoned",
                                                    }));
                                                    break;
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        });
                    }
                    Err(failure) => {
                        let _ = out_tx.send(json!({
                            "id": id,
                            "started": false,
                            "failure": failure.to_json(),
                        }));
                    }
                }
            }
            "next" => {
                let work = msg
                    .get("work")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let req = msg
                    .get("req")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let _ = out_tx.send(json!({ "id": id, "pending": true }));
                if let Some(sub_tx) = subscriptions.get(&work) {
                    if sub_tx.send(SubCmd::Next { req: req.clone() }).is_err() {
                        let _ = out_tx.send(json!({
                            "event": "next_result",
                            "work": work,
                            "req": req,
                            "status": "done",
                        }));
                    }
                } else {
                    let _ = out_tx.send(json!({
                        "event": "next_result",
                        "work": work,
                        "req": req,
                        "status": "done",
                    }));
                }
            }
            _ => {}
        }
    }

    for stop in watches.values() {
        stop.cancel();
    }
    for session in sessions.values() {
        session.close();
    }
    drop(out_tx);
    let _ = writer.await;
}

#[cfg(feature = "capnp")]
fn fixture_bindings(args: &[String]) -> Option<acid_cat_core::capnp::Bindings> {
    args.windows(2)
        .find(|pair| pair[0] == "--bindings")
        .map(|pair| {
            acid_cat_core::capnp::Bindings::parse(
                &std::fs::read_to_string(&pair[1]).expect("read bindings"),
                "api",
            )
            .expect("generated bindings")
        })
}
