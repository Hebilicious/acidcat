import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import tls from "node:tls";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..", "..", "..");
const INTERRUPT_DEADLINE_MS = 10_000;
const ALLOWED_ORIGIN = "https://allowed.acid-cat.invalid";

let tempRoot = "";
let fixtureBin = "";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "unknown error";
}

function parseJsonUnknown(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

function extractStdOutput(err: unknown): { readonly stdout: string; readonly stderr: string } {
  if (!isRecord(err)) {
    return { stdout: "", stderr: "" };
  }
  return {
    stdout: typeof err["stdout"] === "string" ? err["stdout"] : "",
    stderr: typeof err["stderr"] === "string" ? err["stderr"] : "",
  };
}

before(() => {
  tempRoot = mkdtempSync(join(tmpdir(), "acid-cat-core-blood-fixture-"));
  fixtureBin = join(tempRoot, "fixture");
  execFileSync("blood", ["--db", ".blood", "build", "acidcat.core.fixture.main", "-o", fixtureBin], {
    cwd: REPO_ROOT,
    stdio: "pipe",
  });
});

after(() => {
  if (tempRoot !== "") {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

function runJsonTool(
  prefix: readonly string[],
  label: string,
  args: readonly string[],
  minimum: number,
): Record<string, unknown> {
  const fullArgs = [...prefix, "--output", "json", ...args];
  let stdout = "";
  let stderr = "";
  let exitErr: unknown = null;
  try {
    stdout = execFileSync("pnpm", fullArgs, {
      cwd: REPO_ROOT,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err: unknown) {
    exitErr = err;
    const out = extractStdOutput(err);
    stdout = out.stdout;
    stderr = out.stderr;
  }

  let reportRaw: unknown;
  try {
    reportRaw = parseJsonUnknown(stdout);
  } catch (parseErr: unknown) {
    assert.fail(`${label} wrote no JSON report (${errorMessage(parseErr)}):\nstdout:\n${stdout}\nstderr:\n${stderr}`);
  }
  if (!isRecord(reportRaw)) {
    assert.fail(`${label} report is not an object:\n${stdout}`);
  }
  const checks = Array.isArray(reportRaw["checks"]) ? reportRaw["checks"] : [];
  const problems = checks.filter((c): boolean => {
    if (!isRecord(c)) return true;
    return c["passed"] !== true || c["warning"] === true;
  });
  if (problems.length > 0) {
    assert.fail(`${label} reported ${String(problems.length)} problems:\n${JSON.stringify(problems, null, 2)}`);
  }
  if (exitErr !== null) {
    assert.fail(`${label} exited non-zero (${errorMessage(exitErr)}):\nstdout:\n${stdout}\nstderr:\n${stderr}`);
  }
  const passed = reportRaw["passed"];
  assert.ok(
    typeof passed === "number" && passed >= minimum,
    `${label}: ${String(passed)} checks passed, expected at least ${String(minimum)}`,
  );
  return reportRaw;
}

function markEntries(raw: unknown, schemas: readonly string[]): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [id, item] of Object.entries(raw)) {
    if (!isRecord(item)) continue;
    const members: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(item)) {
      if (schemas.includes(k)) {
        members[k] = true;
      } else if (k === "failures" && isRecord(v)) {
        const marked: Record<string, boolean> = {};
        for (const tag of Object.keys(v)) {
          marked[tag] = true;
        }
        members[k] = marked;
      } else {
        members[k] = v;
      }
    }
    out[id] = members;
  }
  return out;
}

function catalogShape(catalog: Record<string, unknown>): Record<string, unknown> {
  return {
    acidcat: catalog["acidcat"],
    description: catalog["description"],
    targets: catalog["targets"],
    capabilities: markEntries(catalog["capabilities"], ["input", "output", "state"]),
    events: markEntries(catalog["events"], ["input", "payload"]),
  };
}

async function waitForFile(path: string, what: string): Promise<void> {
  const deadline = Date.now() + INTERRUPT_DEADLINE_MS;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      return;
    }
    await new Promise<void>((r) => {
      setTimeout(r, 10);
    });
  }
  assert.fail(`timed out: ${what} (${path})`);
}

interface InterruptedResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly afterInterruptMs: number;
}

async function runInterruptedAfterMarker(
  args: readonly string[],
  env: Readonly<Record<string, string>>,
  marker: string,
): Promise<InterruptedResult> {
  const child = spawn(fixtureBin, args, {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });

  const exitedPromise = new Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>(
    (resolveExit) => {
      child.once("exit", (code, signal) => {
        resolveExit({ code, signal });
      });
    },
  );

  await waitForFile(marker, "process did not write marker");
  const interruptedAt = Date.now();
  child.kill("SIGINT");

  const result = await Promise.race([
    exitedPromise,
    new Promise<never>((_, reject) => {
      setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("process did not exit after interrupt"));
      }, INTERRUPT_DEADLINE_MS);
    }),
  ]);
  return {
    code: result.code,
    signal: result.signal,
    stdout,
    stderr,
    afterInterruptMs: Date.now() - interruptedAt,
  };
}

interface HostSignalResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;
}

async function runHostSignalMode(mode: string): Promise<HostSignalResult> {
  const child = spawn(fixtureBin, [mode, "fixture", "echo", "--text", "hi"], {
    cwd: REPO_ROOT,
    stdio: ["pipe", "ignore", "pipe"],
  });
  let stderr = "";
  let lineBuffer = "";
  const lines: string[] = [];
  const waiters: {
    readonly expected: string;
    readonly resolve: (found: boolean) => void;
    readonly timer: NodeJS.Timeout;
  }[] = [];

  const notify = (line: string): void => {
    lines.push(line);
    for (let i = waiters.length - 1; i >= 0; i--) {
      const waiter = waiters[i];
      if (waiter !== undefined && waiter.expected === line) {
        waiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(true);
      }
    }
  };

  child.stderr.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8");
    stderr += text;
    lineBuffer += text;
    let idx = lineBuffer.indexOf("\n");
    while (idx !== -1) {
      const line = lineBuffer.slice(0, idx).replace(/\r$/u, "");
      lineBuffer = lineBuffer.slice(idx + 1);
      notify(line);
      idx = lineBuffer.indexOf("\n");
    }
  });

  const waitLine = (expected: string): Promise<boolean> => {
    if (lines.includes(expected)) {
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolveWait) => {
      const timer = setTimeout(() => {
        resolveWait(false);
      }, INTERRUPT_DEADLINE_MS);
      waiters.push({ expected, resolve: resolveWait, timer });
    });
  };

  const exitPromise = new Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>(
    (resolveExit) => {
      child.once("exit", (code, signal) => {
        resolveExit({ code, signal });
      });
    },
  );

  let ended = false;
  if (await waitLine("returned")) {
    child.kill("SIGINT");
    if (mode === "cli-then-host-with-no-handler") {
      await Promise.race([
        exitPromise.then(() => {
          ended = true;
        }),
        new Promise<void>((r) => {
          setTimeout(r, INTERRUPT_DEADLINE_MS);
        }),
      ]);
    } else if (await waitLine("interrupt 1")) {
      child.kill("SIGINT");
      if (await waitLine("interrupt 2")) {
        child.stdin.end();
        ended = await waitLine("still running");
      }
    }
  }
  if (!ended) {
    child.kill("SIGKILL");
  }
  const { code, signal } = await exitPromise;
  return { code, signal, stderr };
}

interface FixtureServer {
  readonly url: string;
  readonly stop: () => Promise<void>;
}

async function startFixtureCommand(cmd: string, extraArgs: readonly string[] = []): Promise<FixtureServer> {
  const child = spawn(fixtureBin, [cmd, ...extraArgs], {
    cwd: REPO_ROOT,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });

  const url = await new Promise<string>((resolveUrl, rejectUrl) => {
    let buf = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectUrl(new Error(`timed out waiting for fixture ${cmd} address\nstderr:\n${stderr}`));
    }, INTERRUPT_DEADLINE_MS);
    child.once("exit", (code, sig) => {
      clearTimeout(timer);
      rejectUrl(new Error(`fixture ${cmd} exited (${String(code ?? sig)}) before printing address\nstderr:\n${stderr}`));
    });
    child.stdout.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const nl = buf.indexOf("\n");
      if (nl !== -1) {
        clearTimeout(timer);
        resolveUrl(buf.slice(0, nl).trim());
      }
    });
  });

  const stop = async (): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    const exited = new Promise<void>((resolveExit) => {
      child.once("exit", () => {
        resolveExit();
      });
    });
    child.kill("SIGTERM");
    await Promise.race([
      exited,
      new Promise<void>((r) => {
        setTimeout(() => {
          child.kill("SIGKILL");
          r();
        }, 5000);
      }),
    ]);
  };

  return { url, stop };
}

async function startFixtureServer(extraArgs: readonly string[] = []): Promise<FixtureServer> {
  return startFixtureCommand("serve", extraArgs);
}

function generateCapnpBindingsFile(dir: string): string {
  const catalogPath = join(REPO_ROOT, "packages/cli/conformance/acidcatgen/fixture.acidcat.json");
  const capnpPath = join(dir, "fixture.capnp");
  const lockPath = join(dir, "fixture.capnp.lock.json");
  const bindingsPath = join(dir, "fixture.bindings.json");
  execFileSync(
    "pnpm",
    [
      "exec",
      "acid-cat",
      "generate",
      "capnp",
      catalogPath,
      "--target",
      "api",
      "--out",
      capnpPath,
      "--lock",
      lockPath,
      "--bindings",
      bindingsPath,
    ],
    { cwd: REPO_ROOT, stdio: "pipe" },
  );
  return bindingsPath;
}

function httpsPostJson(
  host: string,
  port: number,
  path: string,
  caPem: string,
  body: string,
): Promise<{ readonly status: number; readonly body: string; readonly alpn: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const req = https.request(
      {
        host,
        port,
        path,
        method: "POST",
        createConnection: () =>
          tls.connect({
            host,
            port,
            ca: caPem,
            servername: "localhost",
            minVersion: "TLSv1.3",
            ALPNProtocols: ["http/1.1"],
          }),
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          Connection: "close",
        },
      },
      (res) => {
        let data = "";
        res.on("data", (chunk: Buffer) => {
          data += chunk.toString("utf8");
        });
        res.on("end", () => {
          const sock = res.socket;
          const alpn = sock instanceof tls.TLSSocket && typeof sock.alpnProtocol === "string" ? sock.alpnProtocol : "";
          resolveReq({ status: res.statusCode ?? 0, body: data, alpn });
        });
      },
    );
    req.on("error", rejectReq);
    req.write(body);
    req.end();
  });
}

function generateTestCert(dir: string): { readonly certPath: string; readonly keyPath: string } {
  const certPath = join(dir, "cert.pem");
  const keyPath = join(dir, "key.pem");
  const cfgPath = join(dir, "openssl.cnf");
  writeFileSync(
    cfgPath,
    [
      "[req]",
      "distinguished_name = dn",
      "x509_extensions = ext",
      "prompt = no",
      "[dn]",
      "CN = localhost",
      "[ext]",
      "basicConstraints = CA:FALSE",
      "keyUsage = digitalSignature, keyEncipherment",
      "extendedKeyUsage = serverAuth",
      "subjectAltName = DNS:localhost,IP:127.0.0.1",
      "",
    ].join("\n"),
    "utf8",
  );
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-config",
      cfgPath,
    ],
    { cwd: dir, stdio: "pipe" },
  );
  return { certPath, keyPath };
}

describe("core-blood conformance", () => {
  test("catalog passes acid-cat check --strict and matches fixture.acidcat.json shape", () => {
    const out = execFileSync(fixtureBin, ["catalog"], { cwd: REPO_ROOT, encoding: "utf8" });
    const file = join(tempRoot, "fixture.acidcat.json");
    writeFileSync(file, out, "utf8");
    const checkOut = execFileSync("pnpm", ["exec", "acid-cat", "check", "--strict", "--output", "json", file], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    const report = parseJsonUnknown(checkOut);
    assert.ok(isRecord(report) && report["conforms"] === true, checkOut);

    const generated = parseJsonUnknown(out);
    const canonical = parseJsonUnknown(
      readFileSync(join(REPO_ROOT, "packages/cli/conformance/acidcatgen/fixture.acidcat.json"), "utf8"),
    );
    assert.ok(isRecord(generated) && isRecord(canonical));
    assert.deepEqual(catalogShape(generated), catalogShape(canonical));
    const caps = generated["capabilities"];
    assert.ok(isRecord(caps));
    const note = caps["fixture.note"];
    assert.ok(isRecord(note));
    const noteInput = note["input"];
    assert.ok(isRecord(noteInput));
    assert.equal(noteInput["$ref"], "#/$defs/Note");
    assert.equal(noteInput["description"], "The note.");
  });

  test("CLI surface passes acid-cat conform --cli and core-suite --cli-blocking", () => {
    runJsonTool(["exec", "acid-cat", "conform"], "conform --cli", ["--cli", `${fixtureBin} cli`], 20);
    runJsonTool(["exec", "core-suite"], "core-suite --cli-blocking", ["--cli-blocking", `${fixtureBin} cli-blocking`], 2);
  });

  test("CLI generic targets pass acid-cat conform --cli-targets", () => {
    runJsonTool(["exec", "acid-cat", "conform"], "conform --cli-targets", ["--cli-targets", `${fixtureBin} cli-target`], 4);
  });

  test("language surface passes core-suite --language", () => {
    runJsonTool(["exec", "core-suite"], "core-suite --language", ["--language", `${fixtureBin} language`], 9);
  });

  test("CLI finish-after-cancel finishes cleanly and exits 130 after grace when stuck", async () => {
    const cleanDir = mkdtempSync(join(tempRoot, "fin-clean-"));
    const cleanMarker = join(cleanDir, "serving");
    const clean = await runInterruptedAfterMarker(
      ["cli-finishing", "fixture", "serve", "--marker", cleanMarker],
      { FIXTURE_INTERRUPT_GRACE_MS: "60000" },
      cleanMarker,
    );
    assert.equal(clean.code, 0, JSON.stringify(clean));
    assert.equal(clean.signal, null);
    assert.equal(clean.stdout, '{"closed":true}\n');
    assert.equal(clean.stderr, "");
    assert.equal(existsSync(`${cleanMarker}.closed`), true, "expected .closed marker file");

    const stuckDir = mkdtempSync(join(tempRoot, "fin-stuck-"));
    const stuckMarker = join(stuckDir, "serving");
    const stuck = await runInterruptedAfterMarker(
      ["cli-finishing", "fixture", "serve", "--marker", stuckMarker, "--stuck"],
      { FIXTURE_INTERRUPT_GRACE_MS: "200" },
      stuckMarker,
    );
    assert.equal(stuck.code, 130, JSON.stringify(stuck));
    assert.equal(stuck.signal, null);
    assert.equal(stuck.stdout, "");
    assert.equal(stuck.stderr, "");
    assert.ok(stuck.afterInterruptMs >= 180, `exited too fast (${String(stuck.afterInterruptMs)}ms)`);
  });

  test("CLI host signal restoration preserves and restores SIGINT handling", async () => {
    const expected = "returned\ninterrupt 1\ninterrupt 2\nstill running\n";

    const r1 = await runHostSignalMode("cli-then-host");
    assert.equal(r1.code, 0, JSON.stringify(r1));
    assert.equal(r1.signal, null);
    assert.equal(r1.stderr, expected);

    const r2 = await runHostSignalMode("host-then-cli");
    assert.equal(r2.code, 0, JSON.stringify(r2));
    assert.equal(r2.signal, null);
    assert.equal(r2.stderr, expected);

    const r3 = await runHostSignalMode("cli-then-host-with-no-handler");
    assert.equal(r3.code, null, JSON.stringify(r3));
    assert.equal(r3.signal, "SIGINT");
    assert.equal(r3.stderr, "returned\n");
  });

  test("HTTP surface passes acid-cat conform --cors-credentials, --http, and core-suite --context-http --context-mcp", async () => {
    const server = await startFixtureServer(["--allowed-origin", ALLOWED_ORIGIN]);
    try {
      runJsonTool(
        ["exec", "acid-cat", "conform"],
        "conform --cors-credentials",
        ["--cors-credentials", server.url, "--allowed-origin", ALLOWED_ORIGIN],
        2,
      );
      runJsonTool(
        ["exec", "acid-cat", "conform"],
        "conform --http",
        ["--http", `${server.url}/api`, "--allowed-origin", ALLOWED_ORIGIN],
        20,
      );
      runJsonTool(
        ["exec", "core-suite"],
        "core-suite --context-http --context-mcp",
        [
          "--context-http",
          `${server.url}/context-api`,
          "--context-mcp",
          `${server.url}/context-mcp`,
          "--context-token",
          "conform-token",
          "--context-caller",
          "conform-caller",
        ],
        5,
      );
      const decorated = await fetch(`${server.url}/context-api/capabilities/fixture.context`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer conform-token",
          Origin: ALLOWED_ORIGIN,
        },
        body: "{}",
      });
      assert.equal(decorated.status, 200);
      assert.match(decorated.headers.get("X-Request-Id") ?? "", /^req-\d+$/u);
      assert.equal(decorated.headers.get("Access-Control-Allow-Credentials"), "true");
      await decorated.body?.cancel();

      const decoratedMcp = await fetch(`${server.url}/context-mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer conform-token",
          Origin: ALLOWED_ORIGIN,
          "MCP-Protocol-Version": "2026-07-28",
          "Mcp-Method": "tools/list",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
        }),
      });
      assert.equal(decoratedMcp.status, 200);
      assert.match(decoratedMcp.headers.get("X-Request-Id") ?? "", /^req-\d+$/u);
      assert.equal(decoratedMcp.headers.get("Access-Control-Allow-Credentials"), "true");
      assert.equal(decoratedMcp.headers.get("Access-Control-Expose-Headers"), "WWW-Authenticate, X-Request-Id");
      await decoratedMcp.body?.cancel();
    } finally {
      await server.stop();
    }
  });

  test("MCP over HTTP passes acid-cat conform with handshake, poll, webhooks, OAuth, skills, attachments, and Server Card", async () => {
    const certDir = mkdtempSync(join(tempRoot, "webhook-tls-"));
    const { certPath, keyPath } = generateTestCert(certDir);
    const server = await startFixtureServer(["--webhook-ca", certPath, "--allowed-origin", ALLOWED_ORIGIN]);
    try {
      const report = runJsonTool(
        ["exec", "acid-cat", "conform"],
        "conform --mcp",
        [
          "--mcp",
          `${server.url}/mcp`,
          "--mcp-handshake",
          "--allowed-origin",
          ALLOWED_ORIGIN,
          "--mcp-text-only",
          `${server.url}/mcp-text-only`,
          "--mcp-oauth",
          `${server.url}/oauth-mcp`,
          "--poll-buffer",
          "5",
          "--poll-lease-mcp",
          `${server.url}/mcp-lease`,
          "--poll-lease-ms",
          "1000",
          "--webhook-principal",
          "conform",
          "--webhook-other-principal",
          "conform-other",
          "--webhook-cert",
          certPath,
          "--webhook-key",
          keyPath,
          "--webhook-min-ttl-ms",
          "1000",
          "--webhook-max-subscriptions",
          "3",
        ],
        60,
      );
      const checks = Array.isArray(report["checks"]) ? report["checks"] : [];
      const foundCard = checks.some(
        (raw) => isRecord(raw) && raw["rule"] === "spec/surfaces/mcp.md#server-card",
      );
      assert.equal(foundCard, true, "default Server Card was not checked");
    } finally {
      await server.stop();
    }
  });

  test("MCP over stdio passes acid-cat conform --mcp-stdio", () => {
    runJsonTool(
      ["exec", "acid-cat", "conform"],
      "conform --mcp-stdio",
      [
        "--mcp-stdio",
        `${fixtureBin} mcp-stdio`,
        "--mcp-stdio-text-only",
        `${fixtureBin} mcp-stdio --text-only`,
        "--poll-buffer",
        "5",
      ],
      50,
    );
  });

  test("forwarded CLI passes acid-cat conform --cli and core-suite --forwarded-cli", async () => {
    const server = await startFixtureServer();
    try {
      runJsonTool(
        ["exec", "acid-cat", "conform"],
        "conform --cli (forwarded)",
        ["--cli", `${fixtureBin} cli-forwarded ${server.url}/cli`],
        20,
      );
      runJsonTool(
        ["exec", "core-suite"],
        "core-suite --forwarded-cli",
        ["--forwarded-cli", `${fixtureBin} cli-forwarded`],
        5,
      );
    } finally {
      await server.stop();
    }
  });

  test("HTTP server stop passes acid-cat conform --stop-server", () => {
    runJsonTool(
      ["exec", "acid-cat", "conform"],
      "conform --stop-server",
      ["--stop-server", `${fixtureBin} serve-stop`],
      3,
    );
  });

  test("Cap'n Proto surface passes acid-cat conform across plain, zstd, zstd-stream, unix, and WebSocket", async () => {
    const unixDir = mkdtempSync(join(tempRoot, "capnp-unix-"));
    const unixPath = join(unixDir, "acidcat.sock");
    const cases: readonly {
      readonly name: string;
      readonly serverArgs: readonly string[];
      readonly conformFlags: readonly string[];
      readonly minimum: number;
    }[] = [
      {
        name: "plain (gate)",
        serverArgs: ["--buffer-limit", "4"],
        conformFlags: ["--capnp-mode", "gate", "--capnp-token", "conform-token", "--capnp-buffer-limit", "4"],
        minimum: 19,
      },
      {
        name: "zstd (gate)",
        serverArgs: ["--buffer-limit", "4", "--zstd"],
        conformFlags: [
          "--capnp-mode",
          "gate",
          "--capnp-token",
          "conform-token",
          "--capnp-buffer-limit",
          "4",
          "--capnp-compression",
          "zstd",
        ],
        minimum: 21,
      },
      {
        name: "zstd-stream (gate)",
        serverArgs: ["--buffer-limit", "4", "--zstd-stream"],
        conformFlags: [
          "--capnp-mode",
          "gate",
          "--capnp-token",
          "conform-token",
          "--capnp-buffer-limit",
          "4",
          "--capnp-compression",
          "zstd-stream",
        ],
        minimum: 21,
      },
      {
        name: "unix (direct)",
        serverArgs: ["--unix", unixPath, "--buffer-limit", "4"],
        conformFlags: ["--capnp-mode", "direct", "--capnp-buffer-limit", "4"],
        minimum: 17,
      },
      {
        name: "websocket (direct)",
        serverArgs: ["--ws", "--buffer-limit", "4"],
        conformFlags: ["--capnp-mode", "direct", "--capnp-buffer-limit", "4"],
        minimum: 17,
      },
    ];

    for (const tc of cases) {
      const server = await startFixtureCommand("serve-capnp", tc.serverArgs);
      try {
        const report = runJsonTool(
          ["exec", "acid-cat", "conform"],
          `conform --capnp ${tc.name}`,
          ["--capnp", server.url, ...tc.conformFlags],
          tc.minimum,
        );
        const checks = Array.isArray(report["checks"]) ? report["checks"] : [];
        const hasLifecycle = checks.some(
          (raw) => isRecord(raw) && raw["rule"] === "spec/invocation.md#sessions",
        );
        assert.equal(hasLifecycle, true, `Cap'n Proto lifecycle traces were not checked for ${tc.name}`);
      } finally {
        await server.stop();
      }
    }
  });

  test("Cap'n Proto Layer 2 typed bindings and HTTP binary application/capnp pass acid-cat conform", async () => {
    const genDir = mkdtempSync(join(tempRoot, "capnp-bindings-"));
    const bindingsPath = generateCapnpBindingsFile(genDir);

    const capnpServer = await startFixtureCommand("serve-capnp", ["--bindings", bindingsPath]);
    try {
      const report = runJsonTool(
        ["exec", "acid-cat", "conform"],
        "conform --capnp --capnp-bindings",
        [
          "--capnp",
          capnpServer.url,
          "--capnp-mode",
          "gate",
          "--capnp-token",
          "conform-token",
          "--capnp-bindings",
          bindingsPath,
        ],
        23,
      );
      const checks = Array.isArray(report["checks"]) ? report["checks"] : [];
      const hasLifecycle = checks.some(
        (raw) => isRecord(raw) && raw["rule"] === "spec/invocation.md#sessions",
      );
      assert.equal(hasLifecycle, true, "Cap'n Proto Layer 2 lifecycle traces were not checked");
    } finally {
      await capnpServer.stop();
    }

    const httpServer = await startFixtureServer(["--allowed-origin", ALLOWED_ORIGIN, "--capnp-bindings", bindingsPath]);
    try {
      runJsonTool(
        ["exec", "acid-cat", "conform"],
        "conform --http --capnp-bindings",
        ["--http", `${httpServer.url}/api`, "--allowed-origin", ALLOWED_ORIGIN, "--capnp-bindings", bindingsPath],
        24,
      );
    } finally {
      await httpServer.stop();
    }
  });

  test("single-port TLS 1.3 ALPN mux, TLS 1.3 Cap'n Proto, packed framing, and WebSocket close codes", async () => {
    const genDir = mkdtempSync(join(tempRoot, "capnp-probe-bindings-"));
    const bindingsPath = generateCapnpBindingsFile(genDir);

    const packedServer = await startFixtureCommand("serve-capnp", ["--packed", "--bindings", bindingsPath]);
    try {
      execFileSync(
        fixtureBin,
        ["capnp-probe", "--addr", packedServer.url, "--packed", "--bindings", bindingsPath],
        { cwd: REPO_ROOT, stdio: "pipe" },
      );
    } finally {
      await packedServer.stop();
    }

    const certDir = mkdtempSync(join(tempRoot, "capnp-mux-tls-"));
    const { certPath, keyPath } = generateTestCert(certDir);
    const caPem = readFileSync(certPath, "utf8");
    const tlsCapnpServer = await startFixtureCommand("serve-capnp", [
      "--tls-cert",
      certPath,
      "--tls-key",
      keyPath,
      "--bindings",
      bindingsPath,
    ]);
    try {
      execFileSync(
        fixtureBin,
        ["capnp-probe", "--addr", tlsCapnpServer.url, "--tls-ca", certPath, "--bindings", bindingsPath],
        { cwd: REPO_ROOT, stdio: "pipe" },
      );
    } finally {
      await tlsCapnpServer.stop();
    }

    const muxServer = await startFixtureCommand("serve-capnp", [
      "--mux-http",
      "--tls-cert",
      certPath,
      "--tls-key",
      keyPath,
      "--bindings",
      bindingsPath,
    ]);
    try {
      const idx = muxServer.url.lastIndexOf(":");
      assert.ok(idx > 0, `expected host:port from --mux-http, got ${muxServer.url}`);
      const host = muxServer.url.slice(0, idx);
      const port = Number(muxServer.url.slice(idx + 1));

      const stalledHandshakeSocket = net.createConnection({ host, port });
      await new Promise<void>((resolveConn, rejectConn) => {
        stalledHandshakeSocket.once("connect", resolveConn);
        stalledHandshakeSocket.once("error", rejectConn);
      });

      try {
        const httpsRes = await httpsPostJson(
          host,
          port,
          "/api/capabilities/fixture.echo",
          caPem,
          JSON.stringify({ text: "over-alpn-https" }),
        );
        assert.equal(httpsRes.status, 200);
        assert.equal(httpsRes.alpn, "http/1.1");
        assert.deepEqual(parseJsonUnknown(httpsRes.body), { ok: true, value: { text: "over-alpn-https" } });

        execFileSync(
          fixtureBin,
          ["capnp-probe", "--addr", muxServer.url, "--tls-ca", certPath, "--bindings", bindingsPath],
          { cwd: REPO_ROOT, stdio: "pipe" },
        );
      } finally {
        stalledHandshakeSocket.destroy();
      }
    } finally {
      await muxServer.stop();
    }

    const wsServer = await startFixtureCommand("serve-capnp", ["--ws"]);
    try {
      const textCloseCode = await new Promise<number>((resolveCode, rejectCode) => {
        const ws = new WebSocket(wsServer.url, ["acidcat.capnp.v1"]);
        ws.addEventListener("open", () => {
          ws.send("not-binary");
        });
        ws.addEventListener("close", (ev) => {
          resolveCode(ev.code);
        });
        ws.addEventListener("error", () => {
          rejectCode(new Error("unexpected WebSocket error on text frame test"));
        });
      });
      assert.equal(textCloseCode, 1003, "expected close code 1003 for text frame");

      const badBinaryCloseCode = await new Promise<number>((resolveCode, rejectCode) => {
        const ws = new WebSocket(wsServer.url, ["acidcat.capnp.v1"]);
        ws.addEventListener("open", () => {
          ws.send(new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
        });
        ws.addEventListener("close", (ev) => {
          resolveCode(ev.code);
        });
        ws.addEventListener("error", () => {
          rejectCode(new Error("unexpected WebSocket error on malformed binary test"));
        });
      });
      assert.equal(badBinaryCloseCode, 1002, "expected close code 1002 for malformed Cap'n Proto binary frame");
    } finally {
      await wsServer.stop();
    }
  });
});
