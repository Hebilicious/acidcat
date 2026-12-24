use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Mutex, OnceLock};

use serde_json::Value;

use crate::repo_root;

pub struct JsonLineWorker {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

impl JsonLineWorker {
    pub fn spawn(program: &str, args: &[&str], cwd: &Path) -> Self {
        let mut child = Command::new(program)
            .args(args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap_or_else(|err| panic!("failed to spawn {program} {args:?}: {err}"));
        let stdin = child.stdin.take().expect("worker stdin");
        let stdout = BufReader::new(child.stdout.take().expect("worker stdout"));
        JsonLineWorker {
            child,
            stdin,
            stdout,
        }
    }

    pub fn call(&mut self, request: &Value) -> Value {
        let line = serde_json::to_string(request).expect("serialize worker request");
        writeln!(self.stdin, "{line}").expect("write worker request");
        self.stdin.flush().expect("flush worker stdin");
        let mut response = String::new();
        let n = self
            .stdout
            .read_line(&mut response)
            .expect("read worker response");
        assert!(n > 0, "worker exited before answering request {line}");
        serde_json::from_str(&response)
            .unwrap_or_else(|err| panic!("invalid JSON from worker: {err}: {response}"))
    }
}

impl Drop for JsonLineWorker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub struct ServerProcess {
    child: Child,
    capnp_child: Option<Child>,
    pub http_url: String,
    pub mcp_url: String,
    pub capnp_addr: String,
}

impl ServerProcess {
    pub fn spawn_json_ready(program: &str, args: &[&str], cwd: &Path) -> Self {
        let mut child = Command::new(program)
            .args(args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap_or_else(|err| panic!("failed to spawn server {program} {args:?}: {err}"));
        let stdout = child.stdout.take().expect("server stdout");
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let n = reader.read_line(&mut line).expect("read server ready line");
        assert!(n > 0, "server exited before printing ready line");
        std::thread::spawn(move || {
            let mut sink = String::new();
            while reader.read_line(&mut sink).is_ok_and(|bytes| bytes > 0) {
                sink.clear();
            }
        });
        let info: Value = serde_json::from_str(&line)
            .unwrap_or_else(|err| panic!("invalid server ready JSON: {err}: {line}"));
        let http_url = info["http"]
            .as_str()
            .expect("server ready JSON missing http")
            .to_owned();
        let mcp_url = info["mcp"]
            .as_str()
            .expect("server ready JSON missing mcp")
            .to_owned();
        let capnp_addr = info["capnp"].as_str().unwrap_or("").to_owned();
        ServerProcess {
            child,
            capnp_child: None,
            http_url,
            mcp_url,
            capnp_addr,
        }
    }

    pub fn spawn_go_fixture() -> Self {
        Self::spawn_native_fixture(core_go_fixture_binary(), "core-go")
    }

    pub fn spawn_blood_fixture() -> Self {
        Self::spawn_native_fixture(core_blood_fixture_binary(), "core-blood")
    }

    fn spawn_native_fixture(bin: PathBuf, label: &str) -> Self {
        let mut child = Command::new(&bin)
            .arg("serve")
            .current_dir(repo_root())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap_or_else(|err| panic!("failed to spawn {label} fixture server: {err}"));
        let stdout = child.stdout.take().expect("server stdout");
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let n = reader.read_line(&mut line).expect("read server URL");
        assert!(n > 0, "{label} fixture server exited before printing URL");
        std::thread::spawn(move || {
            let mut sink = String::new();
            while reader.read_line(&mut sink).is_ok_and(|bytes| bytes > 0) {
                sink.clear();
            }
        });
        let base = line.trim().to_owned();

        let mut capnp_child = Command::new(&bin)
            .args(["serve-capnp", "--direct"])
            .current_dir(repo_root())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap_or_else(|err| panic!("failed to spawn {label} capnp fixture server: {err}"));
        let capnp_stdout = capnp_child.stdout.take().expect("capnp server stdout");
        let mut capnp_reader = BufReader::new(capnp_stdout);
        let mut capnp_line = String::new();
        let cn = capnp_reader
            .read_line(&mut capnp_line)
            .expect("read capnp address");
        assert!(
            cn > 0,
            "{label} capnp fixture server exited before printing address"
        );
        std::thread::spawn(move || {
            let mut sink = String::new();
            while capnp_reader
                .read_line(&mut sink)
                .is_ok_and(|bytes| bytes > 0)
            {
                sink.clear();
            }
        });
        let capnp_addr = capnp_line.trim().to_owned();

        ServerProcess {
            child,
            capnp_child: Some(capnp_child),
            http_url: format!("{base}/api"),
            mcp_url: format!("{base}/mcp"),
            capnp_addr,
        }
    }
}

impl Drop for ServerProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(mut capnp) = self.capnp_child.take() {
            let _ = capnp.kill();
            let _ = capnp.wait();
        }
    }
}

fn helpers_bin_dir() -> PathBuf {
    let dir = repo_root().join("explore/target/explore-helpers");
    std::fs::create_dir_all(&dir).expect("create explore-helpers dir");
    dir
}

pub fn core_go_fixture_binary() -> PathBuf {
    static BIN: OnceLock<PathBuf> = OnceLock::new();
    BIN.get_or_init(|| {
        let bin = helpers_bin_dir().join("core-go-fixture");
        let status = Command::new("go")
            .args(["build", "-o"])
            .arg(&bin)
            .arg("./cmd/fixture")
            .current_dir(repo_root().join("packages/core-go"))
            .status()
            .expect("run go build ./cmd/fixture");
        assert!(status.success(), "go build ./cmd/fixture failed");
        bin
    })
    .clone()
}

pub fn catalog_go_worker_binary() -> PathBuf {
    static BIN: OnceLock<PathBuf> = OnceLock::new();
    BIN.get_or_init(|| {
        let bin = helpers_bin_dir().join("catalog-go-worker");
        let status = Command::new("go")
            .args(["build", "-o"])
            .arg(&bin)
            .arg(".")
            .current_dir(repo_root().join("explore/helpers/catalog-go"))
            .status()
            .expect("run go build catalog-go-worker");
        assert!(status.success(), "go build catalog-go-worker failed");
        bin
    })
    .clone()
}

pub fn core_blood_fixture_binary() -> PathBuf {
    static BIN: OnceLock<PathBuf> = OnceLock::new();
    BIN.get_or_init(|| {
        let bin = helpers_bin_dir().join("core-blood-fixture");
        let status = Command::new("blood")
            .args(["--db", ".blood", "build", "acidcat.core.fixture.main", "-o"])
            .arg(&bin)
            .current_dir(repo_root())
            .status()
            .expect("run blood build acidcat.core.fixture.main");
        assert!(
            status.success(),
            "blood build acidcat.core.fixture.main failed"
        );
        bin
    })
    .clone()
}

pub fn catalog_blood_worker_binary() -> PathBuf {
    static BIN: OnceLock<PathBuf> = OnceLock::new();
    BIN.get_or_init(|| {
        let bin = helpers_bin_dir().join("catalog-blood-worker");
        let status = Command::new("blood")
            .args([
                "--db",
                ".blood",
                "build",
                "acidcat.explore.catalog.main",
                "-o",
            ])
            .arg(&bin)
            .current_dir(repo_root())
            .status()
            .expect("run blood build acidcat.explore.catalog.main");
        assert!(
            status.success(),
            "blood build acidcat.explore.catalog.main failed"
        );
        bin
    })
    .clone()
}

pub fn spawn_node_worker(args: &[&str]) -> JsonLineWorker {
    let script = repo_root().join("explore/helpers/node-worker.ts");
    let script_str = script.to_str().expect("utf-8 script path");
    let mut full = vec![script_str];
    full.extend_from_slice(args);
    JsonLineWorker::spawn("node", &full, &repo_root())
}

pub fn spawn_effect_cli_worker() -> JsonLineWorker {
    let script = repo_root().join("packages/core-effect/test/fixture-cli-worker.ts");
    let script_str = script.to_str().expect("utf-8 script path");
    JsonLineWorker::spawn("node", &[script_str, "cli"], &repo_root())
}

pub fn spawn_effect_server() -> ServerProcess {
    let script = repo_root().join("packages/core-effect/test/fixture-cli-worker.ts");
    let script_str = script.to_str().expect("utf-8 script path");
    ServerProcess::spawn_json_ready("node", &[script_str, "serve"], &repo_root())
}

pub fn spawn_ts_server() -> ServerProcess {
    let script = repo_root().join("explore/helpers/node-worker.ts");
    let script_str = script.to_str().expect("utf-8 script path");
    ServerProcess::spawn_json_ready("node", &[script_str, "serve-ts"], &repo_root())
}

pub fn spawn_broken_server(fault: &str) -> ServerProcess {
    let script = repo_root().join("explore/helpers/node-worker.ts");
    let script_str = script.to_str().expect("utf-8 script path");
    ServerProcess::spawn_json_ready("node", &[script_str, "serve-broken", fault], &repo_root())
}

pub fn spawn_catalog_python_worker() -> JsonLineWorker {
    let script = repo_root().join("explore/helpers/catalog-python-worker.py");
    let script_str = script.to_str().expect("utf-8 script path");
    JsonLineWorker::spawn("python3", &[script_str], &repo_root())
}

pub fn spawn_catalog_go_worker() -> JsonLineWorker {
    let bin = catalog_go_worker_binary();
    let bin_str = bin.to_str().expect("utf-8 binary path");
    JsonLineWorker::spawn(bin_str, &[], &repo_root())
}

pub fn spawn_catalog_blood_worker() -> JsonLineWorker {
    let bin = catalog_blood_worker_binary();
    let bin_str = bin.to_str().expect("utf-8 binary path");
    JsonLineWorker::spawn(bin_str, &[], &repo_root())
}

pub fn everystate_check(
    mode: &str,
    name: &str,
    hidden: u32,
    steps: &[Value],
) -> Result<(), String> {
    static WORKER: OnceLock<Mutex<JsonLineWorker>> = OnceLock::new();
    let worker = WORKER.get_or_init(|| Mutex::new(spawn_node_worker(&["everystate"])));
    let mut guard = worker.lock().unwrap();
    let reply = guard.call(&serde_json::json!({
        "mode": mode,
        "name": name,
        "hidden": hidden,
        "steps": steps,
    }));
    if reply["ok"].as_bool() == Some(true) {
        Ok(())
    } else {
        Err(reply["detail"]
            .as_str()
            .unwrap_or("everystate trace mismatch")
            .to_owned())
    }
}
