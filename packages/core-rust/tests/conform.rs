use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

mod fixture_program;
mod fixture_settings;

use acid_cat_core::cli::exit;
use serde_json::{Map, Value, json};

use fixture_program::fixture;
use fixture_settings::{POLL_BUFFER, POLL_LEASE_MS, WEBHOOK_MAX_SUBSCRIPTIONS, WEBHOOK_MIN_TTL_MS};

fn poll_flags() -> Vec<String> {
    vec!["--poll-buffer".into(), POLL_BUFFER.to_string()]
}

fn webhook_limit_flags() -> Vec<String> {
    vec![
        "--webhook-min-ttl-ms".into(),
        WEBHOOK_MIN_TTL_MS.to_string(),
        "--webhook-max-subscriptions".into(),
        WEBHOOK_MAX_SUBSCRIPTIONS.to_string(),
    ]
}

const DEADLINE: Duration = Duration::from_secs(10);

fn repository() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

struct Server {
    child: Child,
    url: String,
}

impl Server {
    fn start(args: &[&str]) -> Server {
        let mut child = Command::new(fixture())
            .arg("serve")
            .args(args)
            .stdout(Stdio::piped())
            .spawn()
            .expect("the fixture starts");
        let mut line = String::new();
        BufReader::new(child.stdout.take().expect("the output of the fixture"))
            .read_line(&mut line)
            .expect("the fixture writes its URL");
        Server {
            child,
            url: line.trim().to_owned(),
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn assert_runner(prefix: &[&str], label: &str, args: &[&str], minimum: usize) -> Value {
    let output = Command::new("pnpm")
        .args(prefix)
        .args(["--output", "json"])
        .args(args)
        .current_dir(repository())
        .output()
        .unwrap_or_else(|error| panic!("pnpm runs {label}: {error}"));
    let report: Value = serde_json::from_slice(&output.stdout).unwrap_or_else(|error| {
        panic!(
            "{label} writes no JSON report ({error}):\n{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        )
    });
    let problems: Vec<&Value> = report["checks"]
        .as_array()
        .expect("the report has checks")
        .iter()
        .filter(|check| check["passed"] == false || check["warning"] == true)
        .collect();
    assert!(
        problems.is_empty(),
        "{label} reports problems: {problems:#?}"
    );
    assert!(
        output.status.success(),
        "{label} failed:\n{report:#}\n{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let passed = report["passed"]
        .as_u64()
        .expect("the report counts the checks that pass");
    assert!(
        passed >= minimum as u64,
        "{passed} checks passed, expected {minimum} or more"
    );
    report
}

fn assert_conforms(args: &[&str], minimum: usize) -> Value {
    assert_runner(&["exec", "acid-cat", "conform"], "conform", args, minimum)
}

fn assert_core_suite(args: &[&str], minimum: usize) -> Value {
    assert_runner(&["exec", "core-suite"], "core-suite", args, minimum)
}

struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let directory =
            std::env::temp_dir().join(format!("acid-cat-core-rust-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&directory).expect("the directory is made");
        Scratch(directory)
    }

    fn join(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Certificate {
    directory: Scratch,
}

impl Certificate {
    fn new() -> Certificate {
        let directory = Scratch::new("certificate");
        let status = Command::new("openssl")
            .args([
                "req",
                "-x509",
                "-newkey",
                "ec",
                "-pkeyopt",
                "ec_paramgen_curve:prime256v1",
                "-nodes",
                "-days",
                "1",
                "-subj",
                "/CN=localhost",
            ])
            .args([
                "-addext",
                "subjectAltName=DNS:localhost,IP:127.0.0.1",
                "-keyout",
            ])
            .arg(directory.join("key.pem"))
            .arg("-out")
            .arg(directory.join("cert.pem"))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .expect("openssl runs");
        assert!(status.success(), "openssl makes the certificate");
        Certificate { directory }
    }

    fn file(&self, name: &str) -> String {
        self.directory.join(name).to_string_lossy().into_owned()
    }
}

const ALLOWED_ORIGIN: &str = "https://allowed.acid-cat.invalid";

#[test]
fn through_mcp_over_http_with_the_handshake_poll_and_webhook_delivery() {
    let certificate = Certificate::new();
    let (cert, key) = (certificate.file("cert.pem"), certificate.file("key.pem"));
    let server = Server::start(&["--webhook-ca", &cert, "--allowed-origin", ALLOWED_ORIGIN]);
    let mcp = format!("{}/mcp", server.url);
    let mcp_lease = format!("{}/mcp-lease", server.url);
    let oauth = format!("{}/oauth-mcp", server.url);
    let mcp_text_only = format!("{}/mcp-text-only", server.url);
    let lease_ms = POLL_LEASE_MS.to_string();
    let (poll, webhook_limits) = (poll_flags(), webhook_limit_flags());
    let mut args = vec![
        "--mcp",
        &mcp,
        "--mcp-handshake",
        "--allowed-origin",
        ALLOWED_ORIGIN,
        "--mcp-oauth",
        &oauth,
        "--mcp-text-only",
        &mcp_text_only,
    ];
    args.extend(poll.iter().map(String::as_str));
    args.extend(["--poll-lease-mcp", &mcp_lease, "--poll-lease-ms", &lease_ms]);
    args.extend([
        "--webhook-principal",
        "conform",
        "--webhook-other-principal",
        "conform-other",
        "--webhook-cert",
        &cert,
        "--webhook-key",
        &key,
    ]);
    args.extend(webhook_limits.iter().map(String::as_str));
    let report = assert_conforms(&args, 60);
    let checks = report["checks"].as_array().expect("the report has checks");
    assert!(
        checks
            .iter()
            .any(|check| check["rule"] == "spec/surfaces/mcp.md#server-card"),
        "the default Server Card is checked"
    );
}

#[test]
fn through_mcp_over_stdio() {
    let command = format!("{} mcp-stdio", fixture().display());
    let text_only = format!("{} mcp-stdio --text-only", fixture().display());
    let poll = poll_flags();
    let mut args = vec!["--mcp-stdio", &command, "--mcp-stdio-text-only", &text_only];
    args.extend(poll.iter().map(String::as_str));
    assert_conforms(&args, 50);
}

#[test]
fn through_http() {
    let server = Server::start(&["--allowed-origin", ALLOWED_ORIGIN]);
    let api = format!("{}/api", server.url);
    let context_http = format!("{}/context-api", server.url);
    let context_mcp = format!("{}/context-mcp", server.url);
    assert_conforms(
        &[
            "--cors-credentials",
            &server.url,
            "--allowed-origin",
            ALLOWED_ORIGIN,
        ],
        2,
    );
    assert_conforms(&["--http", &api, "--allowed-origin", ALLOWED_ORIGIN], 20);
    assert_core_suite(
        &[
            "--context-http",
            &context_http,
            "--context-mcp",
            &context_mcp,
            "--context-token",
            "conform-token",
            "--context-caller",
            "conform-caller",
        ],
        5,
    );
}

#[cfg(feature = "capnp")]
#[test]
fn through_capnp() {
    let cases: &[(&[&str], &[&str], usize)] = &[
        (&["serve-capnp", "--buffer-limit", "4"], &[], 19),
        (
            &["serve-capnp", "--buffer-limit", "4", "--zstd"],
            &["--capnp-compression", "zstd"],
            21,
        ),
        (
            &["serve-capnp", "--buffer-limit", "4", "--zstd-stream"],
            &["--capnp-compression", "zstd-stream"],
            21,
        ),
    ];
    for (server_args, extra_flags, minimum) in cases {
        let mut child = Command::new(fixture())
            .args(*server_args)
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("start fixture serve-capnp");
        let stdout = child.stdout.take().expect("capnp stdout");
        let mut line = String::new();
        BufReader::new(stdout)
            .read_line(&mut line)
            .expect("read capnp address");
        let addr = line.trim().to_string();
        let result = std::panic::catch_unwind(|| {
            let mut args = vec![
                "--capnp",
                &addr,
                "--capnp-mode",
                "gate",
                "--capnp-token",
                "conform-token",
                "--capnp-buffer-limit",
                "4",
            ];
            args.extend_from_slice(extra_flags);
            let report = assert_conforms(&args, *minimum);
            let checks = report["checks"].as_array().expect("the report has checks");
            assert!(
                checks
                    .iter()
                    .any(|check| check["rule"] == "spec/invocation.md#sessions"),
                "Cap'n Proto lifecycle traces are checked"
            );
        });
        let _ = child.kill();
        let _ = child.wait();
        if let Err(payload) = result {
            std::panic::resume_unwind(payload);
        }
    }
}

#[test]
fn through_the_command_line() {
    let command = format!("{} cli", fixture().display());
    let blocking = format!("{} cli-blocking", fixture().display());
    assert_conforms(&["--cli", &command], 20);
    assert_core_suite(&["--cli-blocking", &blocking], 2);
}

#[test]
fn through_the_command_lines_that_rename_hide_or_remove_the_generic_commands() {
    let command = format!("{} cli-target", fixture().display());
    assert_conforms(&["--cli-targets", &command], 4);
}

#[test]
fn through_the_language_surface() {
    let command = format!("{} language", fixture().display());
    assert_core_suite(&["--language", &command], 9);
}

#[test]
fn server_stop_ends_open_subscriptions_as_complete() {
    let command = format!("{} serve-stop", fixture().display());
    assert_conforms(&["--stop-server", &command], 3);
}

#[cfg(unix)]
fn wait_for(path: &Path, what: &str) {
    let start = Instant::now();
    while !path.exists() {
        assert!(start.elapsed() < DEADLINE, "the call {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[cfg(unix)]
fn start_the_clock_and_interrupt(child: &Child) -> Instant {
    let sent = Instant::now();
    Command::new("kill")
        .args(["-INT", &child.id().to_string()])
        .status()
        .expect("kill runs");
    sent
}

#[cfg(unix)]
struct Exited {
    code: Option<i32>,
    stdout: String,
    stderr: String,
    after_interrupt: Duration,
}

#[cfg(unix)]
fn interrupted_after_marker(
    fixture: &mut Command,
    marker: &Path,
    start_the_clock_and_interrupt: impl FnOnce(&Child) -> Instant,
) -> Exited {
    let mut child = fixture
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("the fixture starts");
    wait_for(marker, "did not write its marker file");
    let interrupted = start_the_clock_and_interrupt(&child);
    let status = loop {
        if let Some(status) = child.try_wait().expect("the status of the fixture") {
            break Some(status);
        }
        if interrupted.elapsed() > DEADLINE {
            child.kill().expect("the fixture stops");
            break None;
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    let after_interrupt = interrupted.elapsed();
    let (mut stdout, mut stderr) = (String::new(), String::new());
    if status.is_some() {
        use std::io::Read;
        let mut out = child.stdout.take().expect("standard output");
        out.read_to_string(&mut stdout)
            .expect("standard output is text");
        let mut err = child.stderr.take().expect("standard error");
        err.read_to_string(&mut stderr)
            .expect("standard error is text");
    }
    Exited {
        code: status.and_then(|status| status.code()),
        stdout,
        stderr,
        after_interrupt,
    }
}

#[cfg(unix)]
#[derive(Debug, PartialEq)]
struct Served {
    code: Option<i32>,
    stdout: String,
    stderr: String,
    closed: bool,
}

#[cfg(unix)]
fn interrupted_while_serving(grace: Duration, stuck: bool) -> (Served, Duration) {
    let directory = Scratch::new(&format!("serving-{stuck}"));
    let marker = directory.join("serving");
    let mut fixture = Command::new(fixture());
    fixture
        .args(["cli-finishing", "fixture", "serve", "--marker"])
        .arg(&marker)
        .env("FIXTURE_INTERRUPT_GRACE_MS", grace.as_millis().to_string());
    if stuck {
        fixture.arg("--stuck");
    }
    let exited = interrupted_after_marker(&mut fixture, &marker, start_the_clock_and_interrupt);
    let served = Served {
        code: exited.code,
        stdout: exited.stdout,
        stderr: exited.stderr,
        closed: directory.join("serving.closed").exists(),
    };
    (served, exited.after_interrupt)
}

#[cfg(unix)]
#[test]
fn a_capability_that_finishes_after_a_cancellation_closes_and_exits_with_the_code_of_its_value() {
    let (served, _) = interrupted_while_serving(Duration::from_secs(60), false);
    assert_eq!(
        served,
        Served {
            code: Some(exit::VALUE),
            stdout: "{\"closed\":true}\n".to_owned(),
            stderr: String::new(),
            closed: true,
        }
    );
}

#[cfg(unix)]
#[test]
fn a_capability_that_never_finishes_after_a_cancellation_exits_with_130_at_the_end_of_the_grace_period_of_the_program()
 {
    let grace = Duration::from_millis(200);
    let (served, elapsed) = interrupted_while_serving(grace, true);
    assert_eq!(
        served,
        Served {
            code: Some(exit::CANCELLED),
            stdout: String::new(),
            stderr: String::new(),
            closed: false,
        }
    );
    assert!(
        elapsed >= grace,
        "exited {elapsed:?} after the interrupt, before the grace period"
    );
}

#[cfg(unix)]
#[derive(Debug, PartialEq)]
struct HostExit {
    code: Option<i32>,
    signal: Option<i32>,
    stderr: String,
}

#[cfg(unix)]
fn interrupted_after_the_call(mode: &str) -> HostExit {
    use std::os::unix::process::ExitStatusExt;
    let mut child = Command::new(fixture())
        .args([mode, "fixture", "echo", "--text", "hi"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .expect("the fixture starts");
    let (lines, line) = std::sync::mpsc::channel();
    let stderr = BufReader::new(child.stderr.take().expect("standard error"));
    std::thread::spawn(move || {
        for text in stderr.lines().map_while(Result::ok) {
            let _ = lines.send(text);
        }
    });
    let mut written = String::new();
    let mut wait_for = |expected: &str| loop {
        let Ok(text) = line.recv_timeout(DEADLINE) else {
            return false;
        };
        written.push_str(&text);
        written.push('\n');
        if text == expected {
            return true;
        }
    };
    let interrupt = || {
        Command::new("kill")
            .args(["-INT", &child.id().to_string()])
            .status()
            .expect("kill runs");
    };
    let mut ended = false;
    if wait_for("returned") {
        interrupt();
        if mode == "cli-then-host-with-no-handler" {
            drop(child.stdin.take());
            ended = true;
        } else if wait_for("interrupt 1") {
            interrupt();
            if wait_for("interrupt 2") {
                drop(child.stdin.take());
                ended = wait_for("still running");
            }
        }
    }
    if !ended {
        let _ = child.kill();
    }
    let status = child.wait().expect("the status of the fixture");
    while let Ok(text) = line.try_recv() {
        written.push_str(&text);
        written.push('\n');
    }
    HostExit {
        code: status.code(),
        signal: status.signal(),
        stderr: written,
    }
}

#[cfg(unix)]
const HOST_STILL_RUNNING: &str = "returned\ninterrupt 1\ninterrupt 2\nstill running\n";

#[cfg(unix)]
#[test]
fn after_run_cli_process_returns_an_interrupt_does_not_exit_the_process() {
    assert_eq!(
        interrupted_after_the_call("cli-then-host"),
        HostExit {
            code: Some(0),
            signal: None,
            stderr: HOST_STILL_RUNNING.to_owned()
        }
    );
}

#[cfg(unix)]
#[test]
fn after_run_cli_process_returns_an_interrupt_reaches_the_handler_that_the_host_had_before_the_call()
 {
    assert_eq!(
        interrupted_after_the_call("host-then-cli"),
        HostExit {
            code: Some(0),
            signal: None,
            stderr: HOST_STILL_RUNNING.to_owned()
        }
    );
}

#[cfg(unix)]
#[test]
fn after_run_cli_process_returns_an_interrupt_ends_a_host_with_no_handler() {
    assert_eq!(
        interrupted_after_the_call("cli-then-host-with-no-handler"),
        HostExit {
            code: None,
            signal: Some(libc::SIGINT),
            stderr: "returned\n".to_owned()
        }
    );
}

#[test]
fn through_the_command_line_that_forwards_each_capability_and_event_to_a_server() {
    let server = Server::start(&[]);
    let command = format!("{} cli-forwarded {}/cli", fixture().display(), server.url);
    let forwarded = format!("{} cli-forwarded", fixture().display());
    assert_conforms(&["--cli", &command], 20);
    assert_core_suite(&["--forwarded-cli", &forwarded], 5);
}

fn shape(catalog: &Value) -> Value {
    let mark = |items: &Value, schemas: &[&str]| -> Value {
        let items = items.as_object().expect("a map of items");
        items
            .iter()
            .map(|(id, item)| {
                let members = item.as_object().expect("an item is an object");
                let members: Map<String, Value> = members
                    .iter()
                    .map(|(key, value)| {
                        let value = if schemas.contains(&key.as_str()) {
                            Value::Bool(true)
                        } else if key == "failures" {
                            let tags = value.as_object().expect("a map of failures");
                            tags.keys()
                                .map(|tag| (tag.clone(), Value::Bool(true)))
                                .collect()
                        } else {
                            value.clone()
                        };
                        (key.clone(), value)
                    })
                    .collect();
                (id.clone(), Value::Object(members))
            })
            .collect()
    };
    json!({
        "acidcat": catalog["acidcat"],
        "description": catalog["description"],
        "targets": catalog["targets"],
        "capabilities": mark(&catalog["capabilities"], &["input", "output", "state"]),
        "events": mark(&catalog["events"], &["input", "payload"]),
    })
}

#[test]
fn the_fixture_writes_a_catalog_that_conforms_and_agrees_with_the_catalog_of_conform() {
    let output = Command::new(fixture())
        .arg("catalog")
        .output()
        .expect("the fixture writes its catalog");
    let file = std::env::temp_dir().join(format!(
        "acid-cat-core-rust-fixture-{}.acidcat.json",
        std::process::id()
    ));
    std::fs::write(&file, &output.stdout).expect("the catalog is written");
    let check = Command::new("pnpm")
        .args(["exec", "acid-cat", "check", "--strict", "--output", "json"])
        .arg(&file)
        .current_dir(repository())
        .output()
        .expect("pnpm runs acid-cat check");
    let _ = std::fs::remove_file(&file);
    let report: Value =
        serde_json::from_slice(&check.stdout).expect("acid-cat check writes a JSON report");
    assert!(check.status.success(), "acid-cat check: {report:#}");
    assert_eq!(report["conforms"], true, "acid-cat check: {report:#}");

    let catalog: Value = serde_json::from_slice(&output.stdout).expect("the catalog is JSON");
    let conform_catalog: Value = serde_json::from_str(
        &std::fs::read_to_string(
            repository().join("packages/cli/conformance/acidcatgen/fixture.acidcat.json"),
        )
        .expect("the catalog of conform"),
    )
    .expect("the catalog of conform is JSON");
    assert_eq!(shape(&catalog), shape(&conform_catalog));
    let input = &catalog["capabilities"]["fixture.note"]["input"];
    assert_eq!(input["$ref"], json!("#/$defs/Note"));
    assert_eq!(input["description"], json!("The note."));
}
