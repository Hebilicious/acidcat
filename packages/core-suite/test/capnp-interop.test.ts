import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { CapnpClient } from "@acid-cat/shared-ts/capnp/client";
import { connectCapnpTransportNode } from "@acid-cat/shared-ts/capnp/node-transport";
import { isCallFailure } from "@acid-cat/spec-ts";
import { Effect, Exit, Layer, Scope } from "effect";

import * as CoreEffect from "../../core-effect/src/index.ts";
import * as NodeCapnp from "../../core-effect/src/NodeCapnp.ts";
import { fixture as effectFixture } from "../../core-effect/test/fixture-skills.ts";
import { fixtureLayer as effectFixtureLayer } from "../../core-effect/test/fixture.ts";
import { memoryAttachmentStore, refuse } from "../../core-ts/src/index.ts";
import { serveCapnp } from "../../core-ts/src/node.ts";
import { options as tsFixtureOptions } from "../../core-ts/test/fixture.ts";
import { fixture as tsFixture } from "../../core-ts/test/fixture-skills.ts";

const execFileAsync = promisify(execFile);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

async function runBinary(bin: string, args: readonly string[], cwd?: string): Promise<string> {
  const { stdout } = await execFileAsync(bin, [...args], { cwd, timeout: 60_000 });
  return stdout.trim();
}

async function startFixtureServer(bin: string, args: readonly string[]): Promise<{ readonly endpoint: string; readonly stop: () => Promise<void> }> {
  const child: ChildProcess = spawn(bin, [...args], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const endpoint = await new Promise<string>((resolveLine, rejectLine) => {
    if (child.stdout === null) {
      rejectLine(new Error("Missing stdout"));
      return;
    }
    const rl = createInterface({ input: child.stdout });
    rl.once("line", (line) => {
      rl.close();
      resolveLine(line.trim());
    });
    child.once("exit", (code) => {
      rl.close();
      rejectLine(new Error(`${bin} ${args.join(" ")} exited early (${code}): ${stderr}`));
    });
  });
  return {
    endpoint,
    stop: async () => {
      if (!child.killed) child.kill("SIGKILL");
      await new Promise<void>((done) => {
        child.once("exit", () => done());
        setTimeout(done, 1000);
      });
    },
  };
}

async function probeWithTsClient(endpoint: string, mode: "gate" | "direct", token: string): Promise<void> {
  const connectOpts = endpoint.startsWith("ws://") || endpoint.startsWith("wss://")
    ? { websocketUrl: endpoint }
    : endpoint.startsWith("unix://")
      ? { unixPath: endpoint.slice("unix://".length) }
      : (() => {
          const bare = endpoint.replace(/^capnp:\/\//u, "");
          const idx = bare.lastIndexOf(":");
          return { host: bare.slice(0, idx), port: Number(bare.slice(idx + 1)) };
        })();

  const transport = await connectCapnpTransportNode(connectOpts);
  const client = new CapnpClient(transport, { mode, bearerToken: token });
  try {
    const out = await client.invoke("fixture.echo", { text: "from-ts" });
    assert.ok(!isCallFailure(out) && out.ok, `TS client echo failed: ${JSON.stringify(out)}`);
    assert.deepEqual(out.value, { text: "from-ts" });

    const sub = await client.subscribe("fixture.ticks", { count: 3 }, {});
    assert.ok(sub.ok, "TS client subscribe failed");
    let count = 0;
    for await (const _occ of sub.stream) count += 1;
    assert.equal(count, 3);
  } finally {
    await client.close();
  }
}

test("cross-language Cap'n Proto interop matrix: TS, Go, and Rust clients against all four cores over TCP, Unix, and WebSocket", { timeout: 120_000 }, async () => {
  const workDir = mkdtempSync(join(tmpdir(), "acidcat-capnp-interop-"));
  const goBin = join(workDir, "go-fixture");

  try {
    await execFileAsync("go", ["-C", join(ROOT, "packages/core-go"), "build", "-o", goBin, "./cmd/fixture"], { timeout: 60_000 });
    await execFileAsync("cargo", ["build", "--locked", "--manifest-path", join(ROOT, "packages/core-rust/Cargo.toml"), "--example", "fixture"], { timeout: 120_000 });
    const rustBin = join(ROOT, "packages/core-rust/target/debug/examples/fixture");

    const tsCtx = tsFixtureOptions();
    const tsTcp = await serveCapnp(tsFixture, {
      toJsonSchema: tsCtx.toJsonSchema,
      target: "api",
      mode: "gate",
      createContext: (req) => (req.headers.get("authorization") === "Bearer conform-token" ? tsCtx.context : refuse(401, "Invalid token.")),
      attachments: { store: memoryAttachmentStore() },
      hostname: "127.0.0.1",
      port: 0,
    });
    const tsWs = await serveCapnp(tsFixture, {
      ...tsFixtureOptions(),
      target: "api",
      mode: "direct",
      attachments: { store: memoryAttachmentStore() },
      hostname: "127.0.0.1",
      port: 0,
      websocket: true,
      websocketPath: "/capnp",
    });
    const tsUnixPath = join(workDir, "ts.sock");
    const tsUnix = await serveCapnp(tsFixture, {
      ...tsFixtureOptions(),
      target: "api",
      mode: "direct",
      attachments: { store: memoryAttachmentStore() },
      unixPath: tsUnixPath,
    });

    const effectScope = Effect.runSync(Scope.make());
    const sharedEffectLayer = Layer.fresh(effectFixtureLayer);
    const gateEffectLayer = Layer.unwrap(
      Effect.gen(function* () {
        const req = yield* CoreEffect.Remote.IncomingRequest;
        if (req.headers.get("authorization") !== "Bearer conform-token") {
          return yield* CoreEffect.Remote.refuse(401, "Invalid token.");
        }
        return sharedEffectLayer;
      }),
    );
    const effectTcp = await Effect.runPromise(
      NodeCapnp.serve(effectFixture, gateEffectLayer, {
        target: "api",
        mode: "gate",
        services: "per-request",
        attachments: { store: CoreEffect.Session.memoryAttachmentStore() },
        hostname: "127.0.0.1",
        port: 0,
      }).pipe(Scope.provide(effectScope)),
    );

    const goTcp = await startFixtureServer(goBin, ["serve-capnp"]);
    const goWs = await startFixtureServer(goBin, ["serve-capnp", "--ws"]);
    const goUnix = await startFixtureServer(goBin, ["serve-capnp", "--unix", join(workDir, "go.sock")]);

    const rustTcp = await startFixtureServer(rustBin, ["serve-capnp"]);
    const rustWs = await startFixtureServer(rustBin, ["serve-capnp", "--ws"]);
    const rustUnix = await startFixtureServer(rustBin, ["serve-capnp", "--unix", join(workDir, "rust.sock")]);

    try {
      const targets: ReadonlyArray<{ readonly label: string; readonly endpoint: string; readonly mode: "gate" | "direct"; readonly token: string }> = [
        { label: "core-ts TCP+Gate", endpoint: tsTcp.address, mode: "gate", token: "conform-token" },
        { label: "core-ts WS+Direct", endpoint: tsWs.url ?? "", mode: "direct", token: "" },
        { label: "core-ts Unix+Direct", endpoint: `unix://${tsUnixPath}`, mode: "direct", token: "" },
        { label: "core-effect TCP+Gate", endpoint: effectTcp.address, mode: "gate", token: "conform-token" },
        { label: "core-go TCP+Gate", endpoint: goTcp.endpoint, mode: "gate", token: "conform-token" },
        { label: "core-go WS+Direct", endpoint: goWs.endpoint, mode: "direct", token: "" },
        { label: "core-go Unix+Direct", endpoint: goUnix.endpoint, mode: "direct", token: "" },
        { label: "core-rust TCP+Gate", endpoint: rustTcp.endpoint, mode: "gate", token: "conform-token" },
        { label: "core-rust WS+Direct", endpoint: rustWs.endpoint, mode: "direct", token: "" },
        { label: "core-rust Unix+Direct", endpoint: rustUnix.endpoint, mode: "direct", token: "" },
      ];

      for (const target of targets) {
        await probeWithTsClient(target.endpoint, target.mode, target.token);
        const goOut = await runBinary(goBin, ["capnp-probe", target.endpoint, target.mode, target.token]);
        assert.equal(goOut, "OK", `Go client failed against ${target.label}`);
        const rustOut = await runBinary(rustBin, ["capnp-probe", target.endpoint, target.mode, target.token]);
        assert.equal(rustOut, "OK", `Rust client failed against ${target.label}`);
      }
    } finally {
      await Promise.all([
        tsTcp.close(),
        tsWs.close(),
        tsUnix.close(),
        Effect.runPromise(Scope.close(effectScope, Exit.void)),
        goTcp.stop(),
        goWs.stop(),
        goUnix.stop(),
        rustTcp.stop(),
        rustWs.stop(),
        rustUnix.stop(),
      ]);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
