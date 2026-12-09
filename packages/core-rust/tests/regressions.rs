use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use acid_cat_core::cli::{CliIo, CliOptions, exit, run_cli};
use acid_cat_core::mcp::{McpStdioOptions, PROTOCOL_VERSION, run_stdio};
use acid_cat_core::{
    App, Application, Availability, Defect, Emitted, Kind, NoFailure, Outcome, Session,
    SubscribeOptions,
};
use futures::StreamExt;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, DuplexStream, Lines};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

type Capability = acid_cat_core::Capability<Services>;
type Event = acid_cat_core::Event<Services>;

struct Services {
    switch: watch::Sender<Availability>,
    holding: AtomicUsize,
    slow_ticks: watch::Sender<i64>,
}

impl Default for Services {
    fn default() -> Self {
        Services {
            switch: watch::Sender::new(Availability::unavailable("The switch is off.")),
            holding: AtomicUsize::new(0),
            slow_ticks: watch::Sender::new(0),
        }
    }
}

struct OnDrop<F: FnMut()>(F);

impl<F: FnMut()> Drop for OnDrop<F> {
    fn drop(&mut self) {
        (self.0)();
    }
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct Text {
    text: String,
}

#[derive(Serialize, JsonSchema)]
struct Tick {
    n: i64,
}

const SLOW_TICKS: i64 = 300;

fn echo<C>() -> acid_cat_core::Capability<C, Text, Text, NoFailure, Text> {
    acid_cat_core::Capability::new("test.echo", "Return the input text.")
        .audience(["cli", "mcp"])
        .input::<Text>()
        .output::<Text>()
}

fn slow<C>() -> acid_cat_core::Event<C, (), Tick> {
    acid_cat_core::Event::new("test.slow", "Give the occurrences n = 1 to 300.")
        .audience(["cli", "mcp"])
        .payload::<Tick>()
}

fn application() -> Arc<Application<Services>> {
    App::new()
        .title("Test")
        .target("cli", ["cli"])
        .target("mcp", ["mcp"])
        .capability(echo().run(|input, _| async move { Ok(input) }))
        .capability(
            Capability::new("test.off", "Never available.")
                .audience(["cli", "mcp"])
                .input::<Text>()
                .availability(|context: &Services| context.switch.subscribe())
                .run(|_: Text, _| async move { Ok(()) }),
        )
        .capability(
            Capability::new("test.hold", "Hold until the call is cancelled.")
                .audience(["mcp"])
                .run(|(), call| async move {
                    let context = call.context_arc();
                    context.holding.fetch_add(1, Ordering::SeqCst);
                    let _released = OnDrop(move || {
                        context.holding.fetch_sub(1, Ordering::SeqCst);
                    });
                    std::future::pending::<()>().await;
                    Ok(())
                }),
        )
        .event(slow::<Services>().subscribe(|(), subscription| {
            let context = subscription.context_arc();
            futures::stream::iter(1..=SLOW_TICKS).map(move |n| {
                context.slow_ticks.send_replace(n);
                Ok(Emitted::new(Tick { n }))
            })
        }))
        .build()
        .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"))
}

async fn cli(args: &[&str]) -> (i32, String) {
    cli_for(&application(), Arc::new(Services::default()), args).await
}

async fn cli_for<C: Send + Sync + 'static>(
    app: &Arc<Application<C>>,
    context: Arc<C>,
    args: &[&str],
) -> (i32, String) {
    let written = Arc::new(Mutex::new(String::new()));
    let (stdout, stderr, document) = (written.clone(), written.clone(), written.clone());
    let mut io = CliIo {
        stdout: Box::new(move |text| stdout.lock().unwrap().push_str(text)),
        stderr: Box::new(move |text| stderr.lock().unwrap().push_str(text)),
        write: Box::new(move |text| document.lock().unwrap().push_str(text)),
        stdin: Box::new(|| Ok(Vec::new())),
        cancel: CancellationToken::new(),
    };
    let args: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
    let code = run_cli(
        app,
        context,
        &CliOptions::new("test", "0.0.0"),
        &args,
        &mut io,
    )
    .await
    .expect("the commands follow the rules");
    let text = written.lock().unwrap().clone();
    (code, text)
}

#[tokio::test]
async fn the_command_line_checks_the_id_and_the_availability_before_the_json_text() {
    let (code, text) = cli(&["call", "no.such", "{bad"]).await;
    assert_eq!(code, exit::UNKNOWN_CAPABILITY, "{text}");
    assert!(text.contains("unknown-capability"), "{text}");

    let (code, text) = cli(&["call", "test.off", "{bad"]).await;
    assert_eq!(code, exit::UNAVAILABLE, "{text}");
    assert!(text.contains("unavailable"), "{text}");

    let (code, text) = cli(&["call", "test.echo", "{bad"]).await;
    assert_eq!(code, exit::INVALID_INPUT, "{text}");
    assert!(text.contains("invalid-input"), "{text}");
}

struct Client {
    input: DuplexStream,
    output: Lines<BufReader<DuplexStream>>,
    server: tokio::task::JoinHandle<()>,
}

impl Client {
    fn start(context: Arc<Services>, output_bytes: usize) -> Client {
        Self::with_app(application(), context, output_bytes)
    }

    fn with_app<C: Send + Sync + 'static>(
        app: Arc<Application<C>>,
        context: Arc<C>,
        output_bytes: usize,
    ) -> Client {
        let (input, server_input) = tokio::io::duplex(64 * 1024);
        let (server_output, output) = tokio::io::duplex(output_bytes);
        let options = McpStdioOptions {
            buffer_limit: 4,
            ..McpStdioOptions::new("test", "0.0.0")
        };
        let server = tokio::spawn(run_stdio(
            app,
            context,
            options,
            server_input,
            server_output,
        ));
        Client {
            input,
            output: BufReader::new(output).lines(),
            server,
        }
    }

    async fn write(&mut self, messages: &[Value]) {
        let text: String = messages
            .iter()
            .map(|message| format!("{message}\n"))
            .collect();
        self.input
            .write_all(text.as_bytes())
            .await
            .expect("the server reads");
    }

    async fn read(&mut self) -> Value {
        let line = tokio::time::timeout(Duration::from_secs(10), self.output.next_line())
            .await
            .expect("the server writes in time")
            .expect("standard output can be read")
            .expect("standard output is open");
        serde_json::from_str(&line).expect("each line is JSON")
    }

    async fn read_until_responses(&mut self, ids: &[i64]) -> Vec<Value> {
        let mut messages = Vec::new();
        let mut waiting: Vec<i64> = ids.to_vec();
        while !waiting.is_empty() {
            let message = self.read().await;
            if message.get("method").is_none() {
                waiting.retain(|id| message.get("id") != Some(&json!(id)));
            }
            messages.push(message);
        }
        messages
    }

    async fn close(self) {
        drop(self.input);
        let Client { output, server, .. } = self;
        let reading = tokio::spawn(async move {
            let mut output = output;
            while let Ok(Some(_)) = output.next_line().await {}
        });
        tokio::time::timeout(Duration::from_secs(10), server)
            .await
            .expect("the server ends")
            .expect("the server does not panic");
        let _ = reading.await;
    }
}

fn request(id: i64, method: &str, params: Value) -> Value {
    let mut params = params.as_object().cloned().unwrap_or_else(Map::new);
    params.insert(
        "_meta".into(),
        json!({ "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION }),
    );
    json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cancellation_on_the_line_after_its_request_cancels_the_call() {
    for _ in 0..20 {
        let context = Arc::new(Services::default());
        let mut client = Client::start(context.clone(), 64 * 1024);
        client
            .write(&[
                request(1, "tools/call", json!({ "name": "test.hold" })),
                json!({ "jsonrpc": "2.0", "method": "notifications/cancelled", "params": { "requestId": 1 } }),
                request(2, "ping", json!({})),
            ])
            .await;
        // The server does not answer a cancelled request: the next answer is the one to the ping.
        let answer = client.read().await;
        assert_eq!(answer.get("id"), Some(&json!(2)), "{answer}");
        let ended = tokio::time::timeout(Duration::from_secs(5), async {
            while context.holding.load(Ordering::SeqCst) > 0 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await;
        assert!(ended.is_ok(), "the cancellation ends the call");
        client.close().await;
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_client_that_stops_reading_gets_truncated_occurrences_and_still_gets_answers() {
    let context = Arc::new(Services::default());
    let mut ticks = context.slow_ticks.subscribe();
    let mut client = Client::start(context, 1024);
    client
        .write(&[request(1, "events/stream", json!({ "name": "test.slow" }))])
        .await;
    tokio::time::timeout(
        Duration::from_secs(10),
        ticks.wait_for(|n| *n == SLOW_TICKS),
    )
    .await
    .expect("the provider gives every occurrence")
    .expect("the provider is alive");
    client.write(&[request(2, "ping", json!({}))]).await;

    let messages = client.read_until_responses(&[1, 2]).await;
    let response = |id: i64| {
        messages
            .iter()
            .find(|message| {
                message.get("id") == Some(&json!(id)) && message.get("method").is_none()
            })
            .cloned()
            .unwrap_or_default()
    };
    assert!(response(1).get("result").is_some(), "the stream ends");
    assert_eq!(
        response(2).get("result"),
        Some(&json!({})),
        "the ping gets its answer"
    );
    let events = messages
        .iter()
        .filter(|message| message["method"] == "notifications/events/event")
        .count();
    let truncated = messages.iter().any(|message| {
        message["method"] == "notifications/events/active" && message["params"]["truncated"] == true
    });
    assert!(
        truncated,
        "the buffer of the subscription dropped occurrences"
    );
    assert!(
        events < usize::try_from(SLOW_TICKS).unwrap_or(0),
        "{events} occurrences were kept for a client that did not read"
    );
    client.close().await;
}

fn forwarding() -> Arc<Application<Arc<dyn acid_cat_core::Provider>>> {
    let to = |context: &Arc<dyn acid_cat_core::Provider>| context.clone();
    App::new()
        .target("cli", ["cli"])
        .target("mcp", ["mcp"])
        .capability(echo().forward(to))
        .event(slow().forward(to))
        .build()
        .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"))
}

#[tokio::test]
async fn an_interrupt_ends_list_of_a_server_that_does_not_answer_with_exit_code_130() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let cancel = CancellationToken::new();
    let interrupt = cancel.clone();
    tokio::spawn(async move {
        let mut open = Vec::new();
        while let Ok((stream, _)) = listener.accept().await {
            interrupt.cancel();
            open.push(stream);
        }
    });
    let client = acid_cat_core::http::HttpClient::new(&format!("http://{address}/cli")).unwrap();
    let mut io = CliIo {
        stdout: Box::new(|_| {}),
        stderr: Box::new(|_| {}),
        write: Box::new(|_| {}),
        stdin: Box::new(|| Ok(Vec::new())),
        cancel,
    };
    let code = tokio::time::timeout(
        Duration::from_secs(5),
        run_cli(
            &forwarding(),
            Arc::new(Arc::new(client)),
            &CliOptions::new("test", "0.0.0"),
            &["list".to_owned()],
            &mut io,
        ),
    )
    .await
    .expect("the interrupt ends list")
    .expect("the commands follow the rules");
    assert_eq!(code, exit::CANCELLED);
}

#[tokio::test]
async fn an_interrupt_before_the_answer_to_watch_exits_with_130_and_writes_nothing() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let cancel = CancellationToken::new();
    let interrupt = cancel.clone();
    tokio::spawn(async move {
        let mut open = Vec::new();
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut request = [0_u8; 1024];
            let _ = stream.read(&mut request).await;
            interrupt.cancel();
            open.push(stream);
        }
    });
    let client = acid_cat_core::http::HttpClient::new(&format!("http://{address}/cli")).unwrap();
    let written = Arc::new(Mutex::new(String::new()));
    let (stdout, stderr, document) = (written.clone(), written.clone(), written.clone());
    let mut io = CliIo {
        stdout: Box::new(move |text| stdout.lock().unwrap().push_str(text)),
        stderr: Box::new(move |text| stderr.lock().unwrap().push_str(text)),
        write: Box::new(move |text| document.lock().unwrap().push_str(text)),
        stdin: Box::new(|| Ok(Vec::new())),
        cancel,
    };
    let code = tokio::time::timeout(
        Duration::from_secs(5),
        run_cli(
            &forwarding(),
            Arc::new(Arc::new(client)),
            &CliOptions::new("test", "0.0.0"),
            &["watch".to_owned(), "test.slow".to_owned()],
            &mut io,
        ),
    )
    .await
    .expect("the interrupt ends watch")
    .expect("the commands follow the rules");
    assert_eq!(code, exit::CANCELLED);
    assert_eq!(written.lock().unwrap().as_str(), "");
}

#[tokio::test]
async fn a_provider_that_panics_before_it_gives_its_work_fails_as_internal() {
    let defects = Arc::new(Mutex::new(Vec::new()));
    let reported = defects.clone();
    let app = App::new()
        .title("Test")
        .target("app", ["rust"])
        .on_defect(move |id, _| reported.lock().unwrap().push(id.to_owned()))
        .capability(
            Capability::new("test.panics", "Panic before the work starts.")
                .audience(["app"])
                .input::<Text>()
                .run(|input: Text, _| {
                    assert_ne!(input.text, "panic", "the work does not start");
                    async move { Ok(()) }
                }),
        )
        .event(
            Event::new("test.broken", "Panic before the stream starts.")
                .audience(["app"])
                .input::<Text>()
                .payload::<Tick>()
                .subscribe(|input: Text, _| {
                    assert_ne!(input.text, "panic", "the stream does not start");
                    futures::stream::empty::<Result<Emitted<Tick>, Defect>>()
                }),
        )
        .build()
        .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"));
    let session = Session::open(&app, "app", Arc::new(Services::default()));

    let outcome = session
        .invoke(
            "test.panics",
            json!({ "text": "panic" }),
            &CancellationToken::new(),
        )
        .await;
    let Outcome::CallFailure(failure) = outcome else {
        panic!("the call gives a call failure");
    };
    assert_eq!(failure.kind, Kind::Internal);

    let Err(failure) = session.subscribe(
        "test.broken",
        json!({ "text": "panic" }),
        SubscribeOptions::default(),
    ) else {
        panic!("the subscription gives a call failure");
    };
    assert_eq!(failure.kind, Kind::Internal);
    assert_eq!(*defects.lock().unwrap(), ["test.panics", "test.broken"]);
}

#[cfg(unix)]
#[tokio::test]
async fn a_client_reaches_a_server_on_a_unix_socket_and_a_missing_socket_is_unavailable() {
    use acid_cat_core::http::{HttpClient, HttpOptions, HttpSurface};
    let folder = std::env::temp_dir().join(format!("acid-cat-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&folder).unwrap();
    let socket = folder.join("server.sock");
    let surface = HttpSurface::new(
        application(),
        Arc::new(Services::default()),
        HttpOptions {
            target: "mcp".into(),
            base: "/mcp".into(),
            ..HttpOptions::default()
        },
    );
    let served =
        acid_cat_core::remote::serve_unix(&socket, vec![("/mcp".into(), Arc::new(surface))])
            .await
            .unwrap();
    let client = HttpClient::new(&format!("{}/mcp", served.url()))
        .unwrap()
        .unix_socket(&socket);

    let listed = client.capabilities().await.unwrap();
    assert!(listed.iter().any(|(id, _)| id == "test.echo"), "{listed:?}");
    assert_eq!(
        client.invoke("test.echo", &json!({ "text": "hi" })).await,
        Outcome::Value(json!({ "text": "hi" }))
    );
    let first = client
        .subscribe("test.slow", &json!({}), None, None)
        .await
        .unwrap()
        .next()
        .await
        .unwrap()
        .unwrap();
    assert_eq!(first.name, "test.slow");

    let missing = HttpClient::new("http://localhost/mcp")
        .unwrap()
        .unix_socket(folder.join("missing.sock"));
    assert_eq!(
        missing.capabilities().await.unwrap_err().kind,
        Kind::Unavailable
    );

    served.close().await;
    assert!(!socket.exists(), "close removes the socket file");
    std::fs::remove_dir_all(&folder).unwrap();
}

struct Loud(acid_cat_core::http::HttpClient, Mutex<Vec<Value>>);

impl acid_cat_core::Provider for Loud {
    fn capabilities<'a>(
        &'a self,
        cancel: &'a CancellationToken,
    ) -> futures::future::BoxFuture<
        'a,
        Result<Vec<(String, Availability)>, acid_cat_core::CallFailure>,
    > {
        acid_cat_core::Provider::capabilities(&self.0, cancel)
    }

    fn invoke<'a>(
        &'a self,
        id: &'a str,
        mut input: Value,
        cancel: &'a CancellationToken,
    ) -> futures::future::BoxFuture<'a, Outcome> {
        if id == "test.echo"
            && let Some(text) = input["text"].as_str()
        {
            input["text"] = json!(text.to_uppercase());
        }
        self.1.lock().unwrap().push(input.clone());
        acid_cat_core::Provider::invoke(&self.0, id, input, cancel)
    }

    fn subscribe<'a>(
        &'a self,
        id: &'a str,
        input: Value,
        options: SubscribeOptions,
    ) -> futures::future::BoxFuture<
        'a,
        Result<acid_cat_core::OccurrenceStream, acid_cat_core::CallFailure>,
    > {
        acid_cat_core::Provider::subscribe(&self.0, id, input, options)
    }
}

#[tokio::test]
async fn a_program_forwards_calls_and_events_through_its_own_provider() {
    use acid_cat_core::http::{HttpClient, HttpOptions, HttpSurface};
    use acid_cat_core::{CallFailure, Provider, fail_call};

    let echo = || {
        Capability::new("test.echo", "Return the input.")
            .audience(["cli"])
            .input::<Text>()
            .output::<Text>()
            .failure_schemas::<Value, _>([("Refused", json!({"type":"object"}))])
    };
    let server_app = App::new()
        .target("cli", ["http"])
        .capability(echo().run(|input, _| async move {
            match input.text.as_str() {
                "OFF" => fail_call(CallFailure::new(Kind::Unavailable, "The pump is off.")),
                "INVALID" => fail_call(CallFailure::new(Kind::InvalidInput, "Invalid request.")),
                "INTERNAL" => fail_call(CallFailure::new(Kind::Internal, "The pump failed.")),
                "REFUSE" => acid_cat_core::fail(json!({"_tag":"Refused"})),
                _ => Ok(input),
            }
        }))
        .capability(
            Capability::new("test.off", "An offline pump.")
                .audience(["cli"])
                .availability(|ctx: &Services| ctx.switch.subscribe())
                .run(|(), _| async { Ok(()) }),
        )
        .event(
            Event::new("test.ticks", "A tick occurs.")
                .audience(["cli"])
                .payload::<Tick>()
                .try_subscribe(|(), sub| {
                    match sub.cursor() {
                        Some("bad") => {
                            return Err(CallFailure::new(Kind::InvalidInput, "Bad cursor."));
                        }
                        Some("late") => {
                            return Ok(futures::stream::iter([
                                Ok(Emitted::new(Tick { n: 1 })),
                                Err(Defect::from(CallFailure::new(
                                    Kind::Unavailable,
                                    "The pump stopped.",
                                ))),
                            ])
                            .boxed());
                        }
                        _ => {}
                    }
                    let from = sub
                        .cursor()
                        .and_then(|s| s.parse::<i64>().ok())
                        .unwrap_or(0)
                        + 1;
                    Ok(futures::stream::iter(
                        (from..=3).map(|n| Ok(Emitted::new(Tick { n }).cursor(n.to_string()))),
                    )
                    .boxed())
                }),
        )
        .build()
        .unwrap();
    let surface = HttpSurface::new(
        server_app,
        Arc::new(Services::default()),
        HttpOptions {
            target: "cli".into(),
            base: "/api".into(),
            ..HttpOptions::default()
        },
    );
    let server = acid_cat_core::remote::serve(
        "127.0.0.1:0".parse().unwrap(),
        vec![("/api".into(), Arc::new(surface))],
    )
    .await
    .unwrap();
    let client = HttpClient::new(&format!("{}/api", server.url())).unwrap();
    let loud = Arc::new(Loud(client, Mutex::new(Vec::new())));
    let provider: Arc<dyn Provider> = loud.clone();
    let to = |context: &Arc<dyn Provider>| context.clone();
    let app = App::new()
        .target("cli", ["cli"])
        .target("mcp", ["mcp"])
        .capability(
            acid_cat_core::Capability::new("test.echo", "Return the input.")
                .audience(["cli", "mcp"])
                .input::<Text>()
                .output::<Text>()
                .failure_schemas::<Value, _>([("Refused", json!({"type":"object"}))])
                .forward(to),
        )
        .capability(
            acid_cat_core::Capability::new("test.off", "An offline pump.")
                .audience(["cli"])
                .forward(to),
        )
        .capability(
            acid_cat_core::Capability::new("test.missing", "A missing pump.")
                .audience(["cli"])
                .forward(to),
        )
        .event(
            acid_cat_core::Event::new("test.ticks", "A tick occurs.")
                .audience(["cli"])
                .payload::<Text>()
                .forward(to),
        )
        .build()
        .unwrap();
    let context = Arc::new(provider);
    let (code, text) = cli_for(&app, context.clone(), &["test", "echo", "--text", "hi"]).await;
    assert_eq!(
        (code, serde_json::from_str::<Value>(&text).unwrap()),
        (0, json!({"text":"HI"}))
    );
    let (code, text) = cli_for(&app, context.clone(), &["test", "echo", "--text", "off"]).await;
    let failure = json!({"kind":"unavailable","message":"The pump is off."});
    assert_eq!(
        (code, serde_json::from_str::<Value>(&text).unwrap()),
        (4, failure.clone())
    );

    for (text, code, outcome) in [
        (
            "invalid",
            3,
            json!({"kind":"invalid-input","message":"Invalid request."}),
        ),
        (
            "internal",
            5,
            json!({"kind":"internal","message":"The pump failed."}),
        ),
        ("refuse", 1, json!({"_tag":"Refused"})),
    ] {
        let (actual, body) =
            cli_for(&app, context.clone(), &["test", "echo", "--text", text]).await;
        assert_eq!(
            (actual, serde_json::from_str::<Value>(&body).unwrap()),
            (code, outcome)
        );
    }
    let (code, body) = cli_for(&app, context.clone(), &["test", "missing"]).await;
    assert_eq!(
        (code, serde_json::from_str::<Value>(&body).unwrap()),
        (
            2,
            json!({"kind":"unknown-capability","message":"There is no capability test.missing."})
        )
    );
    let (code, _) = cli_for(&app, context.clone(), &["call", "test.off", r#"{"x":42}"#]).await;
    assert_eq!(
        (code, loud.1.lock().unwrap().last().cloned()),
        (4, Some(json!({})))
    );
    let (code, body) = cli_for(&app, context.clone(), &["list"]).await;
    assert_eq!(code, 0);
    let list: Vec<Value> = serde_json::from_str(&body).unwrap();
    let off = list.iter().find(|item| item["id"] == "test.off").unwrap();
    assert_eq!(off["available"], false);
    assert_eq!(off["reason"], "The switch is off.");

    let mut mcp = Client::with_app(app.clone(), context.clone(), 65536);
    for (input, expected) in [("hi", json!({"text":"HI"})), ("off", failure)] {
        mcp.write(&[request(
            1,
            "tools/call",
            json!({"name":"test.echo","arguments":{"text":input}}),
        )])
        .await;
        let answer = mcp.read().await;
        let text = answer["result"]["content"][0]["text"].as_str().unwrap();
        assert_eq!(serde_json::from_str::<Value>(text).unwrap(), expected);
    }
    mcp.close().await;
    let (code, text) = cli_for(
        &app,
        context.clone(),
        &["watch", "test.ticks", "--cursor", "2"],
    )
    .await;
    assert_eq!(code, 0);
    let occurrence: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(occurrence["cursor"], "3");
    assert_eq!(occurrence["data"], json!({"n":3}));
    let (code, text) = cli_for(
        &app,
        context.clone(),
        &["watch", "test.ticks", "--cursor", "bad"],
    )
    .await;
    assert_eq!(code, 3);
    assert_eq!(
        serde_json::from_str::<Value>(&text).unwrap(),
        json!({"kind":"invalid-input","message":"Bad cursor."})
    );
    let (code, text) = cli_for(&app, context, &["watch", "test.ticks", "--cursor", "late"]).await;
    let lines: Vec<Value> = serde_json::Deserializer::from_str(&text)
        .into_iter()
        .map(Result::unwrap)
        .collect();
    assert_eq!(code, 5);
    assert_eq!(lines[0]["data"], json!({"n":1}));
    assert_eq!(
        lines[1],
        json!({"kind":"internal","message":"The pump stopped."})
    );
    server.close().await;
}

#[tokio::test]
async fn a_refusal_at_the_start_keeps_its_kind_and_a_failure_of_the_stream_is_internal() {
    use acid_cat_core::CallFailure;
    use acid_cat_core::http::{HttpOptions, HttpSurface};
    use acid_cat_core::remote::request_body;
    use http_body_util::{BodyExt, Full};

    let app = App::new()
        .target("cli", ["cli", "http"])
        .target("mcp", ["mcp"])
        .event(
            Event::new("test.pump", "The pump changed.")
                .audience(["cli", "mcp"])
                .input::<Text>()
                .payload::<Tick>()
                .try_subscribe(|input, _| {
                    let failure = CallFailure::new(Kind::Unavailable, "The pump is off.");
                    match input.text.as_str() {
                        "refuse" => Err(failure),
                        _ => Ok(futures::stream::iter([Err::<Emitted<Tick>, _>(
                            Defect::from(failure),
                        )])),
                    }
                }),
        )
        .build()
        .unwrap();
    let context = Arc::new(Services::default());
    let options = HttpOptions {
        target: "cli".into(),
        ..HttpOptions::default()
    };
    let surface = HttpSurface::new(app.clone(), context.clone(), options);
    for (text, code, status, body) in [
        (
            "refuse",
            4,
            503,
            r#"{"kind":"unavailable","message":"The pump is off."}"#,
        ),
        (
            "fail",
            5,
            200,
            "event: error\ndata: {\"kind\":\"internal\",\"message\":\"The pump is off.\"}\n\n",
        ),
    ] {
        let (exit, _) = cli_for(
            &app,
            context.clone(),
            &["watch", "test.pump", "--text", text],
        )
        .await;
        let request = http::Request::post("/events/test.pump")
            .header("content-type", "application/json")
            .body(Full::new(json!({ "text": text }).to_string().into()))
            .unwrap();
        let answer = surface.handle(request_body(request)).await;
        let answered = answer.status().as_u16();
        let bytes = answer.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(
            (exit, answered, String::from_utf8_lossy(&bytes).into_owned()),
            (code, status, body.to_owned())
        );
    }
    let mut mcp = Client::with_app(app, context, 65536);
    mcp.write(&[request(
        1,
        "events/stream",
        json!({"name":"test.pump","arguments":{"text":"refuse"}}),
    )])
    .await;
    assert_eq!(
        mcp.read().await["error"],
        json!({"code":-32603,"message":"The pump is off.","data":{"kind":"unavailable"}})
    );
    mcp.close().await;
}

#[tokio::test]
async fn a_call_of_a_capability_that_finishes_after_a_cancellation_ends_with_the_outcome_of_its_work()
 {
    let serving = Arc::new(tokio::sync::Notify::new());
    let started = serving.clone();
    let app = App::new()
        .title("Test")
        .target("app", ["rust"])
        .capability(
            Capability::new(
                "test.serve",
                "Serve until the call is cancelled, then close.",
            )
            .audience(["app"])
            .output::<Text>()
            .finish_after_cancel()
            .run(move |(), call| {
                let started = started.clone();
                async move {
                    started.notify_one();
                    call.cancel_token().cancelled().await;
                    Ok(Text {
                        text: "closed".to_owned(),
                    })
                }
            }),
        )
        .build()
        .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"));
    let session = Session::open(&app, "app", Arc::new(Services::default()));
    let cancel = CancellationToken::new();
    let call = session.invoke("test.serve", json!({}), &cancel);
    let cancel_when_serving = async {
        serving.notified().await;
        cancel.cancel();
    };
    let (outcome, ()) = tokio::join!(call, cancel_when_serving);
    assert_eq!(outcome, Outcome::Value(json!({ "text": "closed" })));
}

#[tokio::test]
async fn forward_rest_forwards_each_declaration_that_has_no_work_and_keeps_its_state_schema() {
    use acid_cat_core::{Declarations, Provider};

    let level = || {
        Capability::new("test.level", "Read the level.")
            .audience(["mcp"])
            .declared_state(json!({ "type": "integer" }))
    };
    let declarations = Declarations::new()
        .capability(echo())
        .capability(level())
        .event(slow());
    let server: Arc<dyn Provider> = Arc::new(Session::open(
        &application(),
        "mcp",
        Arc::new(Services::default()),
    ));
    let app = App::new()
        .target("cli", ["cli"])
        .target("mcp", ["mcp"])
        .capability(echo().run(|_, _| async move {
            Ok(Text {
                text: "local".into(),
            })
        }))
        .forward_rest(declarations, move |_: &Services| server.clone())
        .build()
        .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"));
    assert_eq!(
        app.catalog()["capabilities"]["test.level"]["state"],
        json!({ "type": "integer" })
    );
    let session = Session::open(&app, "mcp", Arc::new(Services::default()));
    let cancel = CancellationToken::new();
    assert_eq!(
        session
            .invoke("test.echo", json!({ "text": "hi" }), &cancel)
            .await,
        Outcome::Value(json!({ "text": "local" }))
    );
    let Outcome::CallFailure(missing) = session.invoke("test.level", json!({}), &cancel).await
    else {
        panic!("the server has no test.level");
    };
    assert_eq!(missing.kind, Kind::UnknownCapability);
    assert!(session.state("test.level").is_none());
    let first = session
        .subscribe("test.slow", json!({}), SubscribeOptions::default())
        .expect("the subscription starts")
        .next()
        .await
        .expect("an occurrence")
        .expect("no call failure");
    assert_eq!(first.name, "test.slow");
}

#[tokio::test]
async fn serve_until_cancelled_tells_a_port_in_use_serves_until_the_cancellation_then_closes() {
    use acid_cat_core::http::{HttpClient, HttpOptions, HttpSurface};
    use acid_cat_core::remote::{Listen, Routes, serve_until_cancelled};
    use acid_cat_core::{NoFailure, RunError};

    let routes = || -> Routes {
        let surface = HttpSurface::new(
            application(),
            Arc::new(Services::default()),
            HttpOptions {
                target: "mcp".into(),
                ..HttpOptions::default()
            },
        );
        vec![("/".into(), Arc::new(surface))]
    };
    let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = taken.local_addr().unwrap();
    let cancel = CancellationToken::new();
    let in_use = serve_until_cancelled::<NoFailure>(address.into(), routes(), &cancel, |_| {
        panic!("a server on a port in use does not listen")
    })
    .await;
    let Err(RunError::CallFailure(failure)) = in_use else {
        panic!("a port in use is a call failure: {in_use:?}");
    };
    assert_eq!(
        (failure.kind, failure.message),
        (
            Kind::Unavailable,
            format!("The port {} is in use.", address.port())
        )
    );

    let (listened, url) = tokio::sync::oneshot::channel();
    let free = Listen::Address("127.0.0.1:0".parse().unwrap());
    let serving = serve_until_cancelled::<NoFailure>(free, routes(), &cancel, move |url| {
        let _ = listened.send(url.to_owned());
    });
    let client = async {
        let client = HttpClient::new(&url.await.expect("the server listens")).unwrap();
        assert!(client.capabilities().await.is_ok());
        cancel.cancel();
        client
    };
    let (served, client) = tokio::join!(serving, client);
    assert!(served.is_ok(), "{served:?}");
    assert_eq!(
        client.capabilities().await.unwrap_err().kind,
        Kind::Unavailable,
        "the server is closed"
    );

    let listened = Arc::new(std::sync::Mutex::new(None));
    let failing = {
        let listened = listened.clone();
        let free = Listen::Address("127.0.0.1:0".parse().unwrap());
        let cancel = CancellationToken::new();
        tokio::spawn(async move {
            serve_until_cancelled::<NoFailure>(free, routes(), &cancel, |url| {
                *listened.lock().unwrap() = Some(url.to_owned());
                panic!("listening failed")
            })
            .await
        })
    };
    assert!(failing.await.unwrap_err().is_panic());
    let url = listened.lock().unwrap().take().expect("the server listens");
    let refused = std::net::TcpStream::connect(url.trim_start_matches("http://")).unwrap_err();
    assert_eq!(refused.kind(), std::io::ErrorKind::ConnectionRefused);
}

fn counted_lazy_provider(
    connected: Result<(), acid_cat_core::CallFailure>,
) -> (
    Arc<dyn acid_cat_core::Provider>,
    Arc<AtomicUsize>,
    Arc<tokio::sync::Notify>,
    watch::Sender<bool>,
) {
    let connects = Arc::new(AtomicUsize::new(0));
    let started = Arc::new(tokio::sync::Notify::new());
    let (open, mut opened) = watch::channel(false);
    let (counted, starting) = (connects.clone(), started.clone());
    let provider = acid_cat_core::lazy_provider(move || async move {
        counted.fetch_add(1, Ordering::SeqCst);
        starting.notify_one();
        let _ = opened.wait_for(|open| *open).await;
        connected?;
        let session: Arc<dyn acid_cat_core::Provider> = Arc::new(Session::open(
            &application(),
            "mcp",
            Arc::new(Services::default()),
        ));
        Ok(session)
    });
    (provider, connects, started, open)
}

#[tokio::test]
async fn a_lazy_provider_connects_one_time_on_the_first_call_that_reaches_it() {
    use acid_cat_core::Declarations;

    let (provider, connects, started, open) = counted_lazy_provider(Ok(()));
    let to = provider.clone();
    let app = App::new()
        .target("cli", ["cli"])
        .target("mcp", ["mcp"])
        .capability(echo().run(|input, _| async move { Ok(input) }))
        .forward_rest(
            Declarations::new().capability(echo()).event(slow()),
            move |_: &Services| to.clone(),
        )
        .build()
        .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"));
    let context = Arc::new(Services::default());
    assert_eq!(cli_for(&app, context.clone(), &["--help"]).await.0, 0);
    assert_eq!(
        cli_for(&app, context, &["test", "echo", "--text", "hi"])
            .await
            .0,
        0
    );
    assert_eq!(connects.load(Ordering::SeqCst), 0);

    let cancel = CancellationToken::new();
    let (cancelled, ()) = tokio::join!(
        provider.invoke("test.echo", json!({ "text": "first" }), &cancel),
        async {
            started.notified().await;
            cancel.cancel();
        }
    );
    assert_eq!(
        cancelled,
        Outcome::CallFailure(acid_cat_core::CallFailure::new(
            Kind::Cancelled,
            "The call was cancelled."
        ))
    );

    let cancel = CancellationToken::new();
    let (second, third, ()) = tokio::join!(
        provider.invoke("test.echo", json!({ "text": "second" }), &cancel),
        provider.invoke("test.echo", json!({ "text": "third" }), &cancel),
        async {
            open.send_replace(true);
        }
    );
    let later = provider
        .invoke("test.echo", json!({ "text": "later" }), &cancel)
        .await;
    assert_eq!(
        [second, third, later],
        ["second", "third", "later"].map(|text| Outcome::Value(json!({ "text": text })))
    );
    assert_eq!(connects.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_lazy_provider_that_fails_to_connect_ends_each_call_with_that_call_failure() {
    let failure = acid_cat_core::CallFailure::new(Kind::Unavailable, "The server does not answer.");
    let (provider, connects, _, open) = counted_lazy_provider(Err(failure.clone()));
    open.send_replace(true);
    let cancel = CancellationToken::new();
    assert_eq!(
        provider.invoke("test.echo", json!({}), &cancel).await,
        Outcome::CallFailure(failure.clone())
    );
    assert_eq!(provider.capabilities(&cancel).await, Err(failure.clone()));
    let Err(refused) = provider
        .subscribe("test.slow", json!({}), SubscribeOptions::default())
        .await
    else {
        panic!("the subscription is refused");
    };
    assert_eq!(refused, failure);
    assert_eq!(connects.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_lazy_provider_with_refuse_gives_each_call_the_call_failure_for_that_call() {
    use acid_cat_core::{CallFailure, ProviderCall};

    let connects = Arc::new(AtomicUsize::new(0));
    let counted = connects.clone();
    let provider = acid_cat_core::lazy_provider_with(
        move || async move {
            counted.fetch_add(1, Ordering::SeqCst);
            Err("the server does not answer")
        },
        |reason: &&str, call| {
            let instead = match call {
                ProviderCall::Invoke { id, input } => format!("call {id} with {input}"),
                ProviderCall::Subscribe { id, .. } => format!("watch {id}"),
                ProviderCall::Capabilities => "list".to_owned(),
                ProviderCall::State { id } => format!("state {id}"),
                ProviderCall::Observe => "observe".to_owned(),
            };
            CallFailure::new(Kind::Unavailable, format!("{reason}: {instead}"))
        },
    );
    let cancel = CancellationToken::new();
    let (echo, refuse) = tokio::join!(
        provider.invoke("test.echo", json!({ "text": "hi" }), &cancel),
        provider.invoke("test.refuse", json!({}), &cancel),
    );
    let refused = |message: &str| CallFailure::new(Kind::Unavailable, message);
    assert_eq!(
        [echo, refuse],
        [
            r#"the server does not answer: call test.echo with {"text":"hi"}"#,
            "the server does not answer: call test.refuse with {}",
        ]
        .map(|message| Outcome::CallFailure(refused(message)))
    );
    assert_eq!(
        provider.capabilities(&cancel).await,
        Err(refused("the server does not answer: list"))
    );
    let Err(watched) = provider
        .subscribe("test.slow", json!({}), SubscribeOptions::default())
        .await
    else {
        panic!("the subscription is refused");
    };
    assert_eq!(
        watched,
        refused("the server does not answer: watch test.slow")
    );
    assert_eq!(connects.load(Ordering::SeqCst), 1);
}

#[derive(Deserialize, JsonSchema)]
struct Numbers {
    #[schemars(range(min = 1, max = 10))]
    limit: Option<i64>,
    cursor: Option<String>,
    refuse: Option<String>,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct NumbersPage {
    items: Vec<i64>,
    #[schemars(required, extend("type" = ["string", "null"]))]
    next_cursor: Option<String>,
}

#[derive(Serialize, JsonSchema)]
#[serde(tag = "_tag")]
enum Busy {
    Busy,
}

#[tokio::test]
async fn the_command_line_calls_a_page_output_once_for_each_page_that_the_limit_needs_and_a_failure_on_a_page_is_the_outcome()
 {
    let limits = Arc::new(Mutex::new(Vec::new()));
    let seen = limits.clone();
    let app: Arc<Application<()>> = App::new()
        .target("cli", ["cli"])
        .capability(
            acid_cat_core::Capability::new(
                "probe.numbers",
                "List the numbers from 1, with no end.",
            )
            .audience(["cli"])
            .input::<Numbers>()
            .output::<NumbersPage>()
            .failures::<Busy>()
            .run(
                move |Numbers {
                          limit,
                          cursor,
                          refuse,
                      },
                      _| {
                    let seen = seen.clone();
                    async move {
                        let limit = limit.unwrap_or(10);
                        seen.lock().unwrap().push(limit);
                        let cursor = cursor.unwrap_or_else(|| "0".into());
                        if Some(&cursor) == refuse.as_ref() {
                            return acid_cat_core::fail(Busy::Busy);
                        }
                        let first: i64 = cursor.parse().unwrap_or_default();
                        Ok(NumbersPage {
                            items: (first + 1..=first + limit).collect(),
                            next_cursor: Some((first + limit).to_string()),
                        })
                    }
                },
            ),
        )
        .build()
        .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"));
    let (code, stdout) = cli_for(&app, Arc::new(()), &["probe", "numbers", "--limit", "25"]).await;
    assert_eq!(*limits.lock().unwrap(), vec![10, 10, 5]);
    assert_eq!(code, exit::VALUE);
    let items: Vec<i64> = (1..=25).collect();
    assert_eq!(
        serde_json::from_str::<Value>(&stdout).expect("the value is JSON"),
        json!({ "items": items, "nextCursor": "25" })
    );
    let refused = cli_for(
        &app,
        Arc::new(()),
        &["probe", "numbers", "--limit", "25", "--refuse", "10"],
    )
    .await;
    assert_eq!(
        refused,
        (exit::FAILURE, json!({ "_tag": "Busy" }).to_string())
    );
}
