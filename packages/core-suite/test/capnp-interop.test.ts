import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { conform } from "@acid-cat/toolkit";
import { parseCapnpBindings } from "@acid-cat/shared-ts/capnp/bindings";
import type { CapnpBindings } from "@acid-cat/shared-ts/capnp/bindings";
import { CapnpClient } from "@acid-cat/shared-ts/capnp/client";
import { connectCapnpTransportNode } from "@acid-cat/shared-ts/capnp/node-transport";
import { HTTP_CAPNP_MEDIA_TYPE, isCallFailure, isJsonObject } from "@acid-cat/spec-ts";
import { Effect, Exit, Layer, Scope } from "effect";

import { EVEN_FILTER, isEven, negativeReport, pageItems, until } from "../../toolkit/src/conform/check.ts";
import * as CoreEffect from "../../core-effect/src/index.ts";
import * as EffectCapnp from "../../core-effect/src/Capnp.ts";
import * as NodeCapnp from "../../core-effect/src/NodeCapnp.ts";
import * as NodeServer from "../../core-effect/src/NodeServer.ts";
import { fixture as effectFixture } from "../../core-effect/test/fixture-skills.ts";
import { fixtureLayer as effectFixtureLayer } from "../../core-effect/test/fixture.ts";
import { httpClient, httpHandler, memoryAttachmentStore, refuse } from "../../core-ts/src/index.ts";
import { httpCapnpCodec } from "../../core-ts/src/capnp.ts";
import { serve } from "../../core-ts/src/node.ts";
import { serveCapnp } from "../../core-ts/src/node-capnp.ts";
import { options as tsFixtureOptions } from "../../core-ts/test/fixture.ts";
import { fixture as tsFixture } from "../../core-ts/test/fixture-skills.ts";

const execFileAsync = promisify(execFile);
const UNIX_BATCH_LIMIT = 17;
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

interface Target {
  readonly label: string;
  readonly endpoint: string;
  readonly mode: "gate" | "direct";
  readonly token: string;
  readonly packed?: boolean;
  readonly zstd?: boolean;
  readonly zstdStream?: boolean;
  readonly typed?: boolean;
  readonly conformOwned?: boolean;
}

async function probeWithTsClient({ endpoint, mode, token, packed = false, zstd = false, zstdStream = false }: Target, bindings?: CapnpBindings): Promise<void> {
  const connectOpts = endpoint.startsWith("ws://") || endpoint.startsWith("wss://")
    ? { websocketUrl: endpoint, packed }
    : endpoint.startsWith("unix://")
      ? { unixPath: endpoint.slice("unix://".length), packed, zstd, zstdStream }
      : (() => {
          const bare = endpoint.replace(/^capnp:\/\//u, "");
          const idx = bare.lastIndexOf(":");
          return { host: bare.slice(0, idx), port: Number(bare.slice(idx + 1)), packed, zstd, zstdStream };
        })();

  if (bindings && mode === "gate") {
    for (const bearerToken of ["", "invalid"]) {
      const denied = new CapnpClient(await connectCapnpTransportNode(connectOpts), { bindings, bearerToken });
      try {
        assert.partialDeepStrictEqual(await denied.authenticate(), { refused: true, refusal: { status: 401 } });
        assert.ok(isCallFailure(await denied.invoke("fixture.echo", { text: "denied" })));
        await assert.rejects(denied.subscribe("fixture.ticks", { count: 1 }), /null capability/iu);
      } finally {
        await denied.close();
      }
    }
  }
  const transport = await connectCapnpTransportNode(connectOpts);
  const api = bindings?.services?.api;
  const invokeOnly = api && mode === "gate" && bindings ? {
    ...bindings,
    services: { api: { ...api, methods: api.methods.filter((m) => m.id !== "fixture.hold" || m.kind !== "call") } },
  } : bindings;
  const client = new CapnpClient(transport, { mode, bearerToken: token, bindings: invokeOnly });
  try {
    const out = await client.invoke("fixture.echo", { text: "from-ts" });
    assert.ok(!isCallFailure(out) && out.ok, `TS client echo failed: ${JSON.stringify(out)}`);
    assert.deepEqual(out.value, { text: "from-ts" });
    assert.deepEqual(await client.invoke("fixture.check", { path: "bad" }), {
      ok: true, verdict: "negative", value: { passed: false, path: "bad", line: 1 },
    });

    const ticks = bindings ? { count: 100, gap: 33 } : { count: 3 };
    let largest = 0;
    const sub = await client.subscribe("fixture.ticks", ticks, {}, undefined, {
      beforeAck: (_, size) => { largest = Math.max(largest, size); },
    });
    assert.ok(sub.ok, "TS client subscribe failed");
    let count = 0;
    for await (const occ of sub.stream) {
      count += 1;
      assert.deepEqual(occ.data, { n: count });
      assert.equal(occ.cursor, String(count));
      assert.equal(occ.eventId, String(count));
      assert.equal(occ.name, "fixture.ticks");
      assert.equal(occ.timestamp, new Date(occ.timestamp).toISOString());
      assert.equal(occ.truncated ?? false, count === ticks.gap);
    }
    assert.equal(count, ticks.count);
    if (zstdStream && endpoint.startsWith("unix://")) assert.ok(largest > 0 && largest <= UNIX_BATCH_LIMIT, `received ${largest} items with batchLimit ${UNIX_BATCH_LIMIT}`);
    if (bindings !== undefined) {
      assert.partialDeepStrictEqual(await client.invoke("fixture.refuse", {}), { ok: false, error: { _tag: "Refused" } });
      assert.partialDeepStrictEqual(await client.invoke("fixture.pages", { count: 25, limit: 0 }), { kind: "invalid-input" });
      assert.deepEqual(await client.invoke("fixture.pages", { count: 6, where: EVEN_FILTER }), {
        ok: true, value: { items: pageItems(1, 6, isEven), nextCursor: null },
      });
      assert.deepEqual(await client.invoke("fixture.switch.set", { on: true }), { ok: true, value: null });
      assert.deepEqual(await client.getState("fixture.switch.set"), { ok: true, value: { on: true } });
      const key = crypto.randomUUID();
      if (mode === "gate") {
        assert.deepEqual(await client.authenticate(), { refused: false });
        assert.partialDeepStrictEqual(await client.invoke("fixture.hold", { key }, AbortSignal.timeout(100)), { kind: "cancelled" });
        const watch = await client.subscribe("fixture.watch", { key }, {});
        assert.ok(watch.ok);
        const watching = (present: boolean) => until(
          "typed subscription registration", () => client.invoke("fixture.watching", {}),
          (result) => !isCallFailure(result) && result.ok && isJsonObject(result.value)
            && Array.isArray(result.value.keys) && result.value.keys.includes(key) === present,
          AbortSignal.timeout(5000),
        );
        await watching(true);
        assert.deepEqual(await client.invoke("fixture.signal", { key, value: "ready" }), { ok: true, value: { delivered: 1 } });
        const iterator = watch.stream[Symbol.asyncIterator]();
        const next = await iterator.next();
        assert.ok(!next.done);
        assert.equal(next.value.name, "fixture.watch");
        assert.equal(next.value.cursor, undefined);
        await watch.cancel();
        await watching(false);
      }
      const active = client.startCall("fixture.finish", { key });
      await until(
        "typed call entered handler", () => client.invoke("fixture.held", {}),
        (outcome) => !isCallFailure(outcome) && outcome.ok && isJsonObject(outcome.value)
          && Array.isArray(outcome.value.keys) && outcome.value.keys.includes(key),
        AbortSignal.timeout(5000),
      );
      await active.cancel();
      assert.deepEqual(await active.wait(), { ok: true, value: { key } });
      if (mode === "gate") {
        const open = await client.subscribe("fixture.watch", { key });
        assert.ok(open.ok);
        const end = open.stream[Symbol.asyncIterator]().next();
        await client.close();
        assert.equal((await end).done, true);
      }
    }
  } finally {
    await client.close();
  }
}

test("cross-language Cap'n Proto interop matrix: TS, Go, Rust, and Blood clients against all five cores over TCP, Unix, and WebSocket", { timeout: 180_000 }, async () => {
  const workDir = mkdtempSync(join(tmpdir(), "acidcat-capnp-interop-"));
  const goBin = join(ROOT, "packages/core-suite/.out/go-fixture");
  const bloodBin = join(ROOT, "packages/core-suite/.out/blood-fixture");

  try {
    const rustBin = join(ROOT, "packages/core-rust/target/debug/examples/fixture");

    const bindingPath = join(ROOT, "packages/core-suite/.out/fixture.bindings.json");
    const bindingText = readFileSync(bindingPath, "utf8");
    const bindings = parseCapnpBindings(bindingText);
    const typedOptions = { mode: "direct", target: "api", hostname: "127.0.0.1", port: 0, bindings } as const;
    const tsTyped = await serveCapnp(tsFixture, { ...tsFixtureOptions(), ...typedOptions });
    const tsCtx = tsFixtureOptions();
    const serveTsGate = (zstd: boolean, unixPath?: string, zstdStream = false) => serveCapnp(tsFixture, {
      zstd, unixPath, zstdStream, batchLimit: zstdStream && unixPath ? UNIX_BATCH_LIMIT : undefined,
      toJsonSchema: tsCtx.toJsonSchema,
      target: "api",
      mode: "gate", bindings,
      createContext: (req) => (req.headers.get("authorization") === "Bearer conform-token" ? tsCtx.context : refuse(401, "Invalid token.")),
      attachments: { store: memoryAttachmentStore() },
      hostname: "127.0.0.1",
      port: 0,
    });
    const tsTcp = await serveTsGate(false);
    const tsZstd = await serveTsGate(true);
    const tsUnixZstd = await serveTsGate(true, join(workDir, "ts-zstd.sock"));
    const tsTcpPacked = await serveCapnp(tsFixture, {
      ...tsFixtureOptions(),
      target: "api",
      mode: "direct",
      attachments: { store: memoryAttachmentStore() },
      hostname: "127.0.0.1",
      port: 0,
      packed: true,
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
    const serveEffectGate = (zstd: boolean, unixPath?: string, zstdStream = false) => Effect.runPromise(
      NodeCapnp.serve(effectFixture, gateEffectLayer, {
        zstd, unixPath, zstdStream, batchLimit: zstdStream && unixPath ? UNIX_BATCH_LIMIT : undefined,
        target: "api",
        mode: "gate", bindings,
        services: "per-request",
        attachments: { store: CoreEffect.Session.memoryAttachmentStore() },
        hostname: "127.0.0.1",
        port: 0,
      }).pipe(Scope.provide(effectScope)),
    );
    const effectTcp = await serveEffectGate(false);
    const effectZstd = await serveEffectGate(true);
    const effectTcpPacked = await Effect.runPromise(
      NodeCapnp.serve(effectFixture, sharedEffectLayer, {
        target: "api",
        mode: "direct",
        attachments: { store: CoreEffect.Session.memoryAttachmentStore() },
        hostname: "127.0.0.1",
        port: 0,
        packed: true,
      }).pipe(Scope.provide(effectScope)),
    );

    const effectTyped = await Effect.runPromise(
      NodeCapnp.serve(effectFixture, sharedEffectLayer, typedOptions).pipe(Scope.provide(effectScope)),
    );
    const typedArgs = ["serve-capnp", "--direct", "--bindings", bindingPath];
    const zstdArgs = ["serve-capnp", "--bindings", bindingPath, "--zstd"];
    for (const binary of [goBin, rustBin, bloodBin]) {
      for (const flag of ["--zstd", "--packed", "--ws"]) {
        await assert.rejects(startFixtureServer(binary, ["serve-capnp", "--zstd-stream", flag]), /Zstandard/u);
        const endpoint = flag === "--ws" ? "ws://localhost" : "capnp://localhost:0";
        await assert.rejects(runBinary(binary, ["capnp-probe", endpoint, "gate", "", "--zstd-stream", flag]), /Zstandard/u);
      }
    }
    const streamArgs = ["serve-capnp", "--bindings", bindingPath, "--zstd-stream"];
    const tsStream = await serveTsGate(false, undefined, true);
    const tsStreamUnix = await serveTsGate(false, join(workDir, "ts-stream.sock"), true);
    const effectStream = await serveEffectGate(false, undefined, true);
    const effectStreamUnix = await serveEffectGate(false, join(workDir, "effect-stream.sock"), true);
    const goStream = await startFixtureServer(goBin, streamArgs);
    const rustStream = await startFixtureServer(rustBin, streamArgs);
    const bloodStream = await startFixtureServer(bloodBin, streamArgs);
    const goStreamUnix = await startFixtureServer(goBin, [...streamArgs, "--batch-limit", String(UNIX_BATCH_LIMIT), "--unix", join(workDir, "go-stream.sock")]);
    const rustStreamUnix = await startFixtureServer(rustBin, [...streamArgs, "--batch-limit", String(UNIX_BATCH_LIMIT), "--unix", join(workDir, "rust-stream.sock")]);
    const bloodStreamUnix = await startFixtureServer(bloodBin, [...streamArgs, "--batch-limit", String(UNIX_BATCH_LIMIT), "--unix", join(workDir, "blood-stream.sock")]);
    const goZstd = await startFixtureServer(goBin, zstdArgs);
    const rustZstd = await startFixtureServer(rustBin, zstdArgs);
    const bloodZstd = await startFixtureServer(bloodBin, zstdArgs);
    const goTyped = await startFixtureServer(goBin, typedArgs);
    const rustTyped = await startFixtureServer(rustBin, typedArgs);
    const bloodTyped = await startFixtureServer(bloodBin, typedArgs);
    const goTcp = await startFixtureServer(goBin, ["serve-capnp", "--bindings", bindingPath]);
    const goTcpPacked = await startFixtureServer(goBin, ["serve-capnp", "--packed"]);
    const goWs = await startFixtureServer(goBin, ["serve-capnp", "--ws"]);
    const goWsPacked = await startFixtureServer(goBin, ["serve-capnp", "--ws", "--packed"]);
    const goUnix = await startFixtureServer(goBin, ["serve-capnp", "--unix", join(workDir, "go.sock")]);

    const rustTcp = await startFixtureServer(rustBin, ["serve-capnp", "--bindings", bindingPath]);
    const rustTcpPacked = await startFixtureServer(rustBin, ["serve-capnp", "--packed"]);
    const rustWs = await startFixtureServer(rustBin, ["serve-capnp", "--ws"]);
    const rustWsPacked = await startFixtureServer(rustBin, ["serve-capnp", "--ws", "--packed"]);
    const rustUnix = await startFixtureServer(rustBin, ["serve-capnp", "--unix", join(workDir, "rust.sock")]);

    const bloodTcp = await startFixtureServer(bloodBin, ["serve-capnp", "--bindings", bindingPath]);
    const bloodTcpPacked = await startFixtureServer(bloodBin, ["serve-capnp", "--packed"]);
    const bloodWs = await startFixtureServer(bloodBin, ["serve-capnp", "--ws"]);
    const bloodWsPacked = await startFixtureServer(bloodBin, ["serve-capnp", "--ws", "--packed"]);
    const bloodUnix = await startFixtureServer(bloodBin, ["serve-capnp", "--unix", join(workDir, "blood.sock")]);

    try {
      const compressed = { mode: "gate", token: "conform-token", typed: true, zstd: true } as const;
      const streaming = { mode: "gate", token: "conform-token", typed: true, zstdStream: true } as const;
      const directStream = { ...streaming, mode: "direct", token: "" } as const;
      const targets: readonly Target[] = [
        { label: "core-ts TCP+Gate+ZstdStream", endpoint: tsStream.address, conformOwned: true, ...streaming },
        { label: "core-ts Unix+Gate+ZstdStream", endpoint: tsStreamUnix.address, ...streaming },
        { label: "core-effect TCP+Gate+ZstdStream", endpoint: effectStream.address, conformOwned: true, ...streaming },
        { label: "core-effect Unix+Gate+ZstdStream", endpoint: effectStreamUnix.address, ...streaming },
        { label: "core-go TCP+Gate+ZstdStream", endpoint: goStream.endpoint, conformOwned: true, ...streaming },
        { label: "core-go Unix+Direct+ZstdStream", endpoint: goStreamUnix.endpoint, ...directStream },
        { label: "core-rust TCP+Gate+ZstdStream", endpoint: rustStream.endpoint, conformOwned: true, ...streaming },
        { label: "core-rust Unix+Direct+ZstdStream", endpoint: rustStreamUnix.endpoint, ...directStream },
        { label: "core-blood TCP+Gate+ZstdStream", endpoint: bloodStream.endpoint, conformOwned: true, ...streaming },
        { label: "core-blood Unix+Direct+ZstdStream", endpoint: bloodStreamUnix.endpoint, ...directStream },
        { label: "core-ts TCP+Gate+Zstd", endpoint: tsZstd.address, conformOwned: true, ...compressed },
        { label: "core-ts Unix+Gate+Zstd", endpoint: tsUnixZstd.address, ...compressed },
        { label: "core-effect TCP+Gate+Zstd", endpoint: effectZstd.address, conformOwned: true, ...compressed },
        { label: "core-go TCP+Gate+Zstd", endpoint: goZstd.endpoint, conformOwned: true, ...compressed },
        { label: "core-rust TCP+Gate+Zstd", endpoint: rustZstd.endpoint, conformOwned: true, ...compressed },
        { label: "core-blood TCP+Gate+Zstd", endpoint: bloodZstd.endpoint, conformOwned: true, ...compressed },
        { label: "core-ts typed", endpoint: tsTyped.address, mode: "direct", token: "", typed: true },
        { label: "core-effect typed", endpoint: effectTyped.address, mode: "direct", token: "", typed: true },
        { label: "core-go typed", endpoint: goTyped.endpoint, mode: "direct", token: "", typed: true },
        { label: "core-rust typed", endpoint: rustTyped.endpoint, mode: "direct", token: "", typed: true },
        { label: "core-blood typed", endpoint: bloodTyped.endpoint, mode: "direct", token: "", typed: true },
        { label: "core-ts TCP+Gate", endpoint: tsTcp.address, mode: "gate", token: "conform-token" },
        { label: "core-ts TCP+Direct+Packed", endpoint: tsTcpPacked.address, mode: "direct", token: "", packed: true },
        { label: "core-ts WS+Direct", endpoint: tsWs.url ?? "", mode: "direct", token: "" },
        { label: "core-ts Unix+Direct", endpoint: `unix://${tsUnixPath}`, mode: "direct", token: "" },
        { label: "core-effect TCP+Gate", endpoint: effectTcp.address, mode: "gate", token: "conform-token" },
        { label: "core-effect TCP+Direct+Packed", endpoint: effectTcpPacked.address, mode: "direct", token: "", packed: true },
        { label: "core-go TCP+Gate", endpoint: goTcp.endpoint, mode: "gate", token: "conform-token" },
        { label: "core-go TCP+Gate+Packed", endpoint: goTcpPacked.endpoint, mode: "gate", token: "conform-token", packed: true },
        { label: "core-go WS+Direct", endpoint: goWs.endpoint, mode: "direct", token: "" },
        { label: "core-go WS+Direct+Packed", endpoint: goWsPacked.endpoint, mode: "direct", token: "", packed: true },
        { label: "core-go Unix+Direct", endpoint: goUnix.endpoint, mode: "direct", token: "" },
        { label: "core-rust TCP+Gate", endpoint: rustTcp.endpoint, mode: "gate", token: "conform-token" },
        { label: "core-rust TCP+Gate+Packed", endpoint: rustTcpPacked.endpoint, mode: "gate", token: "conform-token", packed: true },
        { label: "core-rust WS+Direct", endpoint: rustWs.endpoint, mode: "direct", token: "" },
        { label: "core-rust WS+Direct+Packed", endpoint: rustWsPacked.endpoint, mode: "direct", token: "", packed: true },
        { label: "core-rust Unix+Direct", endpoint: rustUnix.endpoint, mode: "direct", token: "" },
        { label: "core-blood TCP+Gate", endpoint: bloodTcp.endpoint, mode: "gate", token: "conform-token" },
        { label: "core-blood TCP+Gate+Packed", endpoint: bloodTcpPacked.endpoint, mode: "gate", token: "conform-token", packed: true },
        { label: "core-blood WS+Direct", endpoint: bloodWs.endpoint, mode: "direct", token: "" },
        { label: "core-blood WS+Direct+Packed", endpoint: bloodWsPacked.endpoint, mode: "direct", token: "", packed: true },
        { label: "core-blood Unix+Direct", endpoint: bloodUnix.endpoint, mode: "direct", token: "" },
      ];

      for (const target of targets.filter((entry) => entry.conformOwned === true)) {
        const results = await conform({
          capnp: {
            address: target.endpoint,
            mode: target.mode,
            token: target.token,
            compression: target.zstd ? "zstd" : target.zstdStream ? "zstd-stream" : undefined,
          },
          capnpBindings: bindingText,
        });
        const failed = results.filter((check) => !check.passed);
        assert.deepEqual(
          failed,
          [],
          `${target.label} conform failed:\n${failed.map((c) => `${c.name}: ${c.detail}`).join("\n")}`,
        );
        assert.ok(results.length >= 24, `${target.label}: expected at least 24 checks, got ${results.length}`);
      }

      const gates = targets.filter((target) => target.mode === "gate" && !target.packed && !target.typed);
      for (const target of [...targets, ...gates.map((gate) => ({ ...gate, typed: true }))]) {
        const extra = target.typed ? ["--bindings", bindingPath] : target.packed === true ? ["--packed"] : [];
        if (target.zstd || target.zstdStream) {
          extra.push(target.zstdStream ? "--zstd-stream" : "--zstd");
        }
        if (target.conformOwned !== true) {
          await probeWithTsClient(target, target.typed ? bindings : undefined);
        }
        const goOut = await runBinary(goBin, ["capnp-probe", target.endpoint, target.mode, target.token, ...extra]);
        assert.equal(goOut, "OK", `Go client failed against ${target.label}`);
        const rustOut = await runBinary(rustBin, ["capnp-probe", target.endpoint, target.mode, target.token, ...extra]);
        assert.equal(rustOut, "OK", `Rust client failed against ${target.label}`);
        const bloodOut = await runBinary(bloodBin, ["capnp-probe", target.endpoint, target.mode, target.token, ...extra]);
        assert.equal(bloodOut, "OK", `Blood client failed against ${target.label}`);
      }
    } finally {
      await Promise.all([
        tsStream.close(),
        tsStreamUnix.close(),
        goStream.stop(),
        goStreamUnix.stop(),
        rustStream.stop(),
        rustStreamUnix.stop(),
        bloodStream.stop(),
        bloodStreamUnix.stop(),
        tsTyped.close(),
        goTyped.stop(),
        rustTyped.stop(),
        bloodTyped.stop(),
        tsTcp.close(),
        tsZstd.close(),
        tsUnixZstd.close(),
        goZstd.stop(),
        rustZstd.stop(),
        bloodZstd.stop(),
        tsTcpPacked.close(),
        tsWs.close(),
        tsUnix.close(),
        Effect.runPromise(Scope.close(effectScope, Exit.void)),
        goTcp.stop(),
        goTcpPacked.stop(),
        goWs.stop(),
        goWsPacked.stop(),
        goUnix.stop(),
        rustTcp.stop(),
        rustTcpPacked.stop(),
        rustWs.stop(),
        rustWsPacked.stop(),
        rustUnix.stop(),
        bloodTcp.stop(),
        bloodTcpPacked.stop(),
        bloodWs.stop(),
        bloodWsPacked.stop(),
        bloodUnix.stop(),
      ]);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("HTTP/1.1 binary application/capnp conformance, --messages-only bindings, partial bindings, and cross-language client interop across all five cores", { timeout: 180_000 }, async () => {
  const workDir = mkdtempSync(join(tmpdir(), "acidcat-http-capnp-interop-"));
  const goBin = join(ROOT, "packages/core-suite/.out/go-fixture");
  const rustBin = join(ROOT, "packages/core-rust/target/debug/examples/fixture");
  const bloodBin = join(ROOT, "packages/core-suite/.out/blood-fixture");
  const bindingPath = join(ROOT, "packages/core-suite/.out/fixture.bindings.json");
  const msgBindingPath = join(ROOT, "packages/core-suite/.out/fixture-messages.bindings.json");
  const bindingText = readFileSync(bindingPath, "utf8");
  const msgBindingText = readFileSync(msgBindingPath, "utf8");
  const bindings = parseCapnpBindings(bindingText);
  const msgBindings = parseCapnpBindings(msgBindingText);

  const partialData = parseCapnpBindings(msgBindingText);
  const partialCaps = (partialData.capabilities?.api ?? []).filter((entry) => entry.id !== "fixture.echo");
  const partialBindings: CapnpBindings = {
    capabilities: { api: partialCaps },
    types: partialData.types,
    enums: partialData.enums,
  };
  const partialPath = join(workDir, "partial.bindings.json");
  writeFileSync(partialPath, JSON.stringify(partialBindings));

  const effectScope = Effect.runSync(Scope.make());
  let partialContextOpens = 0;
  const tsServed = await serve(
    {
      "/api": httpHandler(tsFixture, {
        base: "/api",
        ...tsFixtureOptions(),
        attachments: { store: memoryAttachmentStore(), maximumBytes: 1_048_576 },
        capnp: httpCapnpCodec(bindings, { target: "api" }),
      }),
      "/api-msg": httpHandler(tsFixture, {
        base: "/api-msg",
        ...tsFixtureOptions(),
        capnp: httpCapnpCodec(msgBindings, { target: "api" }),
      }),
      "/api-partial": httpHandler(tsFixture, {
        base: "/api-partial",
        toJsonSchema: tsFixtureOptions().toJsonSchema,
        createContext: () => {
          partialContextOpens += 1;
          return tsFixtureOptions().context;
        },
        capnp: httpCapnpCodec(partialBindings, { target: "api", limits: { maxMessageBytes: 96 } }),
      }),
      "/api-limited": httpHandler(tsFixture, {
        base: "/api-limited",
        ...tsFixtureOptions(),
        capnp: httpCapnpCodec(msgBindings, { target: "api", limits: { maxMessageBytes: 96, traversalLimitWords: 3 } }),
      }),
    },
    { port: 0 },
  );
  const effectServed = await Effect.runPromise(
    NodeServer.serve(
      {
        "/api": CoreEffect.Http.toWebHandler(effectFixture, Layer.fresh(effectFixtureLayer), {
          base: "/api",
          attachments: { store: CoreEffect.Session.memoryAttachmentStore(), maximumBytes: 1_048_576 },
          capnp: EffectCapnp.httpCodec(bindings, { target: "api" }),
        }),
        "/api-msg": CoreEffect.Http.toWebHandler(effectFixture, Layer.fresh(effectFixtureLayer), {
          base: "/api-msg",
          capnp: EffectCapnp.httpCodec(msgBindings, { target: "api" }),
        }),
        "/api-partial": CoreEffect.Http.toWebHandler(effectFixture, Layer.fresh(effectFixtureLayer), {
          base: "/api-partial",
          capnp: EffectCapnp.httpCodec(partialBindings, { target: "api", limits: { maxMessageBytes: 96 } }),
        }),
        "/api-limited": CoreEffect.Http.toWebHandler(effectFixture, Layer.fresh(effectFixtureLayer), {
          base: "/api-limited",
          capnp: EffectCapnp.httpCodec(msgBindings, { target: "api", limits: { maxMessageBytes: 96, traversalLimitWords: 3 } }),
        }),
      },
      { port: 0 },
    ).pipe(Scope.provide(effectScope)),
  );
  const goServed = await startFixtureServer(goBin, ["serve", "--bindings", bindingPath]);
  const goMsgServed = await startFixtureServer(goBin, ["serve", "--bindings", msgBindingPath]);
  const goPartialServed = await startFixtureServer(goBin, ["serve", "--bindings", partialPath, "--capnp-max-bytes", "96"]);
  const goLimitedServed = await startFixtureServer(goBin, ["serve", "--bindings", msgBindingPath, "--capnp-max-bytes", "96", "--capnp-traversal-words", "3"]);
  const rustServed = await startFixtureServer(rustBin, ["serve", "--bindings", bindingPath]);
  const rustMsgServed = await startFixtureServer(rustBin, ["serve", "--bindings", msgBindingPath]);
  const rustPartialServed = await startFixtureServer(rustBin, ["serve", "--bindings", partialPath, "--capnp-max-bytes", "96"]);
  const rustLimitedServed = await startFixtureServer(rustBin, ["serve", "--bindings", msgBindingPath, "--capnp-max-bytes", "96", "--capnp-traversal-words", "3"]);
  const bloodServed = await startFixtureServer(bloodBin, ["serve", "--bindings", bindingPath]);
  const bloodMsgServed = await startFixtureServer(bloodBin, ["serve", "--bindings", msgBindingPath]);
  const bloodPartialServed = await startFixtureServer(bloodBin, ["serve", "--bindings", partialPath, "--capnp-max-bytes", "96"]);
  const bloodLimitedServed = await startFixtureServer(bloodBin, ["serve", "--bindings", msgBindingPath, "--capnp-max-bytes", "96", "--capnp-traversal-words", "3"]);

  try {
    const fullServers = [
      { label: "core-ts", url: `${tsServed.url}/api` },
      { label: "core-effect", url: `${effectServed.url}/api` },
      { label: "core-go", url: `${goServed.endpoint}/api` },
      { label: "core-rust", url: `${rustServed.endpoint}/api` },
      { label: "core-blood", url: `${bloodServed.endpoint}/api` },
    ];
    for (const server of fullServers) {
      const results = await conform({ http: server.url, capnpBindings: bindingText });
      const failed = results.filter((c) => !c.passed);
      assert.deepEqual(failed, [], `${server.label} HTTP Cap'n Proto conform failed:\n${failed.map((c) => `${c.name}: ${c.detail}`).join("\n")}`);
      assert.ok(results.some((c) => c.rule === "spec/surfaces/http.md#binary-capn-proto-payloads"), `${server.label}: binary HTTP checks ran`);

      const tsCli = httpClient(server.url, { capnp: httpCapnpCodec(bindings, { target: "api" }) });
      assert.deepEqual(await tsCli.invoke("fixture.echo", { text: "ts-client" }), { ok: true, value: { text: "ts-client" } });
      assert.deepEqual(await tsCli.invoke("fixture.check", { path: "bad" }), { ok: true, value: negativeReport, verdict: "negative" });
      const tsRefused = await tsCli.invoke("fixture.refuse", {});
      assert.ok(!isCallFailure(tsRefused) && !tsRefused.ok && isJsonObject(tsRefused.error) && tsRefused.error._tag === "Refused");
      const tsRl = await tsCli.invoke("fixture.guard", { kind: "rate-limited", retryAfterSeconds: 60 });
      assert.ok(isCallFailure(tsRl) && tsRl.kind === "rate-limited" && tsRl.retryAfterSeconds === 60);

      const effectCli = CoreEffect.Http.client(server.url, { capnp: EffectCapnp.httpCodec(bindings, { target: "api" }) });
      assert.deepEqual(await Effect.runPromise(effectCli.invoke("fixture.echo", { text: "effect-client" })), { ok: true, value: { text: "effect-client" } });
      assert.deepEqual(await Effect.runPromise(effectCli.invoke("fixture.check", { path: "bad" })), { ok: true, value: negativeReport, verdict: "negative" });

      assert.equal(await runBinary(goBin, ["http-capnp-probe", server.url, "--bindings", bindingPath]), "OK", `Go HTTP client failed against ${server.label}`);
      assert.equal(await runBinary(rustBin, ["http-capnp-probe", server.url, "--bindings", bindingPath]), "OK", `Rust HTTP client failed against ${server.label}`);
      assert.equal(await runBinary(bloodBin, ["http-capnp-probe", server.url, "--bindings", bindingPath]), "OK", `Blood HTTP client failed against ${server.label}`);
    }

    const msgServers = [
      { label: "core-ts (--messages-only)", url: `${tsServed.url}/api-msg` },
      { label: "core-effect (--messages-only)", url: `${effectServed.url}/api-msg` },
      { label: "core-go (--messages-only)", url: `${goMsgServed.endpoint}/api` },
      { label: "core-rust (--messages-only)", url: `${rustMsgServed.endpoint}/api` },
      { label: "core-blood (--messages-only)", url: `${bloodMsgServed.endpoint}/api` },
    ];
    const msgCodec = httpCapnpCodec(msgBindings, { target: "api" });
    for (const server of msgServers) {
      const cli = httpClient(server.url, { capnp: msgCodec });
      assert.deepEqual(await cli.invoke("fixture.echo", { text: "msg-only" }), { ok: true, value: { text: "msg-only" } }, server.label);
      assert.equal(await runBinary(goBin, ["http-capnp-probe", server.url, "--bindings", msgBindingPath]), "OK", `Go client (--messages-only) against ${server.label}`);
      assert.equal(await runBinary(rustBin, ["http-capnp-probe", server.url, "--bindings", msgBindingPath]), "OK", `Rust client (--messages-only) against ${server.label}`);
      assert.equal(await runBinary(bloodBin, ["http-capnp-probe", server.url, "--bindings", msgBindingPath]), "OK", `Blood client (--messages-only) against ${server.label}`);
    }

    const partialServers = [
      { label: "core-ts (partial)", url: `${tsServed.url}/api-partial` },
      { label: "core-effect (partial)", url: `${effectServed.url}/api-partial` },
      { label: "core-go (partial)", url: `${goPartialServed.endpoint}/api` },
      { label: "core-rust (partial)", url: `${rustPartialServed.endpoint}/api` },
      { label: "core-blood (partial)", url: `${bloodPartialServed.endpoint}/api` },
    ];
    const echoBytes = msgCodec.encodeInput("fixture.echo", { text: "unbound" });
    const bigEchoBytes = msgCodec.encodeInput("fixture.echo", { text: "x".repeat(120) });
    for (const server of partialServers) {
      const res415 = await fetch(`${server.url}/capabilities/fixture.echo`, {
        method: "POST",
        headers: { "Content-Type": HTTP_CAPNP_MEDIA_TYPE, Accept: HTTP_CAPNP_MEDIA_TYPE },
        body: new Blob([new Uint8Array(echoBytes)]),
      });
      assert.equal(res415.status, 415, `${server.label}: unbound capability with Content-Type: application/capnp -> 415`);

      const res415Precedence = await fetch(`${server.url}/capabilities/fixture.echo`, {
        method: "POST",
        headers: { "Content-Type": HTTP_CAPNP_MEDIA_TYPE, Accept: "text/plain" },
        body: new Blob([new Uint8Array(bigEchoBytes)]),
      });
      assert.equal(res415Precedence.status, 415, `${server.label}: unbound capability rejects Content-Type: application/capnp with 415 before Accept 406 and body limit 413`);

      const res406 = await fetch(`${server.url}/capabilities/fixture.echo`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: HTTP_CAPNP_MEDIA_TYPE },
        body: JSON.stringify({ text: "unbound" }),
      });
      assert.equal(res406.status, 406, `${server.label}: unbound capability with Accept: application/capnp -> 406`);

      if (server.label === "core-ts (partial)") {
        assert.equal(partialContextOpens, 0, "core-ts (partial): rejected unbound requests never open per-request context");
      }

      const resFallback = await fetch(`${server.url}/capabilities/fixture.echo`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: `${HTTP_CAPNP_MEDIA_TYPE}, application/json;q=0.5` },
        body: JSON.stringify({ text: "unbound-fallback" }),
      });
      assert.equal(resFallback.status, 200, `${server.label}: unbound capability falls back to JSON when Accept allows it`);
      assert.deepEqual(await resFallback.json(), { ok: true, value: { text: "unbound-fallback" } });
    }

    const limitedServers = [
      { label: "core-ts (limits)", url: `${tsServed.url}/api-limited` },
      { label: "core-effect (limits)", url: `${effectServed.url}/api-limited` },
      { label: "core-go (limits)", url: `${goLimitedServed.endpoint}/api` },
      { label: "core-rust (limits)", url: `${rustLimitedServed.endpoint}/api` },
      { label: "core-blood (limits)", url: `${bloodLimitedServed.endpoint}/api` },
    ];
    const bigCapnp = msgCodec.encodeInput("fixture.echo", { text: "x".repeat(120) });
    assert.ok(bigCapnp.byteLength > 96, "oversized Cap'n Proto body exceeds maxMessageBytes");
    const overTraversalCapnp = msgCodec.encodeInput("fixture.echo", { text: "y".repeat(40) });
    assert.ok(overTraversalCapnp.byteLength <= 96, "traversal-limit test body fits inside maxMessageBytes");
    const bigJson = JSON.stringify({ text: "z".repeat(120) });
    for (const server of limitedServers) {
      const res413 = await fetch(`${server.url}/capabilities/fixture.echo`, {
        method: "POST",
        headers: { "Content-Type": HTTP_CAPNP_MEDIA_TYPE, Accept: HTTP_CAPNP_MEDIA_TYPE },
        body: new Blob([new Uint8Array(bigCapnp)]),
      });
      assert.equal(res413.status, 413, `${server.label}: Cap'n Proto body over CapnpLimits.maxMessageBytes -> 413`);

      const res422 = await fetch(`${server.url}/capabilities/fixture.echo`, {
        method: "POST",
        headers: { "Content-Type": HTTP_CAPNP_MEDIA_TYPE, Accept: HTTP_CAPNP_MEDIA_TYPE },
        body: new Blob([new Uint8Array(overTraversalCapnp)]),
      });
      assert.equal(res422.status, 422, `${server.label}: Cap'n Proto body over CapnpLimits.traversalLimitWords -> 422`);

      const resJson = await fetch(`${server.url}/capabilities/fixture.echo`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: bigJson,
      });
      assert.equal(resJson.status, 200, `${server.label}: JSON body stays bounded by HTTP maximumBytes, not CapnpLimits.maxMessageBytes`);
    }
  } finally {
    await Promise.all([
      tsServed.close(),
      Effect.runPromise(Scope.close(effectScope, Exit.void)),
      goServed.stop(),
      goMsgServed.stop(),
      goPartialServed.stop(),
      goLimitedServed.stop(),
      rustServed.stop(),
      rustMsgServed.stop(),
      rustPartialServed.stop(),
      rustLimitedServed.stop(),
      bloodServed.stop(),
      bloodMsgServed.stop(),
      bloodPartialServed.stop(),
      bloodLimitedServed.stop(),
    ]);
    rmSync(workDir, { recursive: true, force: true });
  }
});
