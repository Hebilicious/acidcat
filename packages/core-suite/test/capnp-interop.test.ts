import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { constants, zstdCompressSync } from "node:zlib";

import { parseCapnpBindings } from "@acid-cat/shared-ts/capnp/bindings";
import type { CapnpBindings } from "@acid-cat/shared-ts/capnp/bindings";
import { CapnpClient } from "@acid-cat/shared-ts/capnp/client";
import { connectCapnpTransportNode, streamCapnpTransport } from "@acid-cat/shared-ts/capnp/node-transport";
import { CAPNP_MAX_MESSAGE_BYTES_DEFAULT, CAPNP_ZSTD_DELTA_FLAG, CAPNP_ZSTD_HEADER_BYTES, CAPNP_ZSTD_STREAM_WINDOW_BYTES, isCallFailure, isJsonObject } from "@acid-cat/spec-ts";
import { Effect, Exit, Layer, Scope } from "effect";

import { EVEN_FILTER, isEven, pageItems, until } from "../../cli/src/conform/check.ts";
import * as CoreEffect from "../../core-effect/src/index.ts";
import * as NodeCapnp from "../../core-effect/src/NodeCapnp.ts";
import { fixture as effectFixture } from "../../core-effect/test/fixture-skills.ts";
import { fixtureLayer as effectFixtureLayer } from "../../core-effect/test/fixture.ts";
import { memoryAttachmentStore, refuse } from "../../core-ts/src/index.ts";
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
  readonly queueBurst?: boolean;
}

async function probeZstdFrames(target: Target, bindings: CapnpBindings): Promise<void> {
  const url = new URL(target.endpoint);
  const address = { host: url.hostname, port: Number(url.port) };
  async function rejectWire(name: string, bytes: Buffer) {
    await new Promise<void>((resolveClose, reject) => {
      const peer = connect(address);
      peer.once("error", (err) => {
        if (!("code" in err && err.code === "ECONNRESET")) reject(err);
      });
      peer.once("close", () => resolveClose());
      peer.setTimeout(2000, () => peer.destroy(new Error(`${target.label} accepted ${name}`)));
      peer.resume();
      peer.write(bytes);
    });
  }
  if (target.zstdStream) {
    const magic = Buffer.of(0x28, 0xb5, 0x2f, 0xfd);
    const empty = zstdCompressSync(Buffer.alloc(0));
    const header = Buffer.alloc(8);
    header.writeUInt32LE(CAPNP_MAX_MESSAGE_BYTES_DEFAULT / 8, 4);
    const bomb = Buffer.alloc(CAPNP_MAX_MESSAGE_BYTES_DEFAULT + 8);
    header.copy(bomb);
    const params = { [constants.ZSTD_c_windowLog]: Math.log2(CAPNP_ZSTD_STREAM_WINDOW_BYTES) };
    await rejectWire("large window", Buffer.concat([magic, Buffer.of(0, 0x31)]));
    await rejectWire("large single segment", Buffer.concat([magic, Buffer.of(0xa0, 1, 0, 1, 0)]));
    await rejectWire("dictionary", Buffer.concat([magic, Buffer.of(1, 0x30, 1)]));
    await rejectWire("skippable frame", Buffer.of(0x50, 0x2a, 0x4d, 0x18, 0, 0, 0, 0));
    await rejectWire("second frame", Buffer.concat([empty, empty]));
    await rejectWire("trailing bytes", Buffer.concat([empty, Buffer.of(1)]));
    await rejectWire("oversized segment", zstdCompressSync(header));
    await rejectWire("compressed oversized message", zstdCompressSync(bomb, { params }));
  }
  const socket = connect(address);
  const transport = streamCapnpTransport(socket, undefined, false, target.zstd, target.zstdStream);
  const setup: Buffer[] = [];
  const client = new CapnpClient({
    ...transport,
    send(frame) {
      if (setup.length < 2) setup.push(Buffer.from(frame));
      transport.send(frame);
    },
  }, { bindings, bearerToken: target.token });
  try {
    assert.deepEqual(await client.authenticate(), { refused: false });
    const text = Array.from({ length: 512 }, (_, i) => `AcidCat 港 ${i} ${i * i} `).join("");
    const { bytesRead, bytesWritten } = socket;
    assert.deepEqual(await client.invoke("fixture.echo", { text }), { ok: true, value: { text } });
    assert.ok(socket.bytesWritten - bytesWritten < text.length, "Zstandard request must shrink");
    assert.ok(socket.bytesRead - bytesRead < text.length, `${target.label} response must shrink`);
  } finally {
    await client.close();
  }

  if (target.zstdStream) return;
  const [bootstrap, auth] = setup;
  assert.ok(bootstrap && auth);
  const compressed = zstdCompressSync(bootstrap);
  const concatenated = Buffer.concat([compressed, zstdCompressSync(Buffer.alloc(0))]);
  assert.ok(concatenated.length < bootstrap.length);
  const pair = Buffer.concat([bootstrap, auth]);
  const oversized = CAPNP_MAX_MESSAGE_BYTES_DEFAULT + 8;
  const malformed = [
    { name: "empty body", body: Buffer.alloc(0), plain: 16 },
    { name: "oversized frame", body: Buffer.alloc(0), length: oversized, plain: oversized },
    { name: "oversized output", body: compressed, plain: oversized },
    { name: "unaligned output", body: compressed, plain: bootstrap.length + 2 },
    { name: "delta flag on raw message", body: bootstrap, plain: bootstrap.length + CAPNP_ZSTD_DELTA_FLAG },
    { name: "body exceeds output", body: bootstrap, plain: bootstrap.length - 8 },
    { name: "wrong output length", body: compressed, plain: bootstrap.length + 8 },
    { name: "truncated compressed body", body: compressed.subarray(0, -1), plain: bootstrap.length },
    { name: "trailing bytes", body: Buffer.concat([compressed, Buffer.of(1)]), plain: bootstrap.length },
    { name: "two Zstandard frames", body: concatenated, plain: bootstrap.length },
    { name: "two messages", body: pair, plain: pair.length },
  ];
  for (const { name, body, plain, length = body.length } of malformed) {
    const header = Buffer.alloc(CAPNP_ZSTD_HEADER_BYTES);
    header.writeUInt32LE(length);
    header.writeUInt32LE(plain, 4);
    await rejectWire(name, Buffer.concat([header, body]));
  }
}

async function probeWithTsClient({ endpoint, mode, token, packed = false, zstd = false, zstdStream = false, queueBurst = false }: Target, bindings?: CapnpBindings): Promise<void> {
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
  const api = bindings?.services.api;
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
        const release = queueBurst ? Promise.withResolvers<void>() : undefined;
        const watch = await client.subscribe("fixture.watch", { key }, {}, undefined, {
          beforeAck: (_, size) => {
            largest = Math.max(largest, size);
            return release?.promise;
          },
        });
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
        const queued = zstdStream && !endpoint.startsWith("unix://") ? 160 : 0;
        try {
          for (let i = 0; i < queued; i++) {
            assert.deepEqual(await client.invoke("fixture.signal", { key, value: String(i) }), { ok: true, value: { delivered: 1 } });
          }
        } finally {
          release?.resolve();
        }
        for (let i = 0; i < queued; i++) {
          const item = await iterator.next();
          assert.ok(!item.done);
          assert.deepEqual(item.value.data, { key, value: String(i) });
          assert.equal(item.value.truncated ?? false, false);
        }
        if (queueBurst) assert.equal(largest, 128);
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

test("cross-language Cap'n Proto interop matrix: TS, Go, and Rust clients against all four cores over TCP, Unix, and WebSocket", { timeout: 120_000 }, async () => {
  const workDir = mkdtempSync(join(tmpdir(), "acidcat-capnp-interop-"));
  const goBin = join(ROOT, "packages/core-suite/.out/go-fixture");

  try {
    const rustBin = join(ROOT, "packages/core-rust/target/debug/examples/fixture");

    const bindingPath = join(ROOT, "packages/core-suite/.out/fixture.bindings.json");
    const bindings = parseCapnpBindings(readFileSync(bindingPath, "utf8"));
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
    for (const binary of [goBin, rustBin]) {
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
    const goStreamUnix = await startFixtureServer(goBin, [...streamArgs, "--batch-limit", String(UNIX_BATCH_LIMIT), "--unix", join(workDir, "go-stream.sock")]);
    const rustStreamUnix = await startFixtureServer(rustBin, [...streamArgs, "--batch-limit", String(UNIX_BATCH_LIMIT), "--unix", join(workDir, "rust-stream.sock")]);
    const goZstd = await startFixtureServer(goBin, zstdArgs);
    const rustZstd = await startFixtureServer(rustBin, zstdArgs);
    const goTyped = await startFixtureServer(goBin, typedArgs);
    const rustTyped = await startFixtureServer(rustBin, typedArgs);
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

    try {
      const compressed = { mode: "gate", token: "conform-token", typed: true, zstd: true } as const;
      const streaming = { mode: "gate", token: "conform-token", typed: true, zstdStream: true } as const;
      const directStream = { ...streaming, mode: "direct", token: "" } as const;
      const targets: readonly Target[] = [
        { label: "core-ts TCP+Gate+ZstdStream", endpoint: tsStream.address, queueBurst: true, ...streaming },
        { label: "core-ts Unix+Gate+ZstdStream", endpoint: tsStreamUnix.address, ...streaming },
        { label: "core-effect TCP+Gate+ZstdStream", endpoint: effectStream.address, queueBurst: true, ...streaming },
        { label: "core-effect Unix+Gate+ZstdStream", endpoint: effectStreamUnix.address, ...streaming },
        { label: "core-go TCP+Gate+ZstdStream", endpoint: goStream.endpoint, ...streaming },
        { label: "core-go Unix+Direct+ZstdStream", endpoint: goStreamUnix.endpoint, ...directStream },
        { label: "core-rust TCP+Gate+ZstdStream", endpoint: rustStream.endpoint, ...streaming },
        { label: "core-rust Unix+Direct+ZstdStream", endpoint: rustStreamUnix.endpoint, ...directStream },
        { label: "core-ts TCP+Gate+Zstd", endpoint: tsZstd.address, ...compressed },
        { label: "core-ts Unix+Gate+Zstd", endpoint: tsUnixZstd.address, ...compressed },
        { label: "core-effect TCP+Gate+Zstd", endpoint: effectZstd.address, ...compressed },
        { label: "core-go TCP+Gate+Zstd", endpoint: goZstd.endpoint, ...compressed },
        { label: "core-rust TCP+Gate+Zstd", endpoint: rustZstd.endpoint, ...compressed },
        { label: "core-ts typed", endpoint: tsTyped.address, mode: "direct", token: "", typed: true },
        { label: "core-effect typed", endpoint: effectTyped.address, mode: "direct", token: "", typed: true },
        { label: "core-go typed", endpoint: goTyped.endpoint, mode: "direct", token: "", typed: true },
        { label: "core-rust typed", endpoint: rustTyped.endpoint, mode: "direct", token: "", typed: true },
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
      ];

      const gates = targets.filter((target) => target.mode === "gate" && !target.packed && !target.typed);
      for (const target of [...targets, ...gates.map((gate) => ({ ...gate, typed: true }))]) {
        const extra = target.typed ? ["--bindings", bindingPath] : target.packed === true ? ["--packed"] : [];
        if (target.zstd || target.zstdStream) {
          extra.push(target.zstdStream ? "--zstd-stream" : "--zstd");
          if (target.endpoint.startsWith("capnp://")) await probeZstdFrames(target, bindings);
        }
        await probeWithTsClient(target, target.typed ? bindings : undefined);
        const goOut = await runBinary(goBin, ["capnp-probe", target.endpoint, target.mode, target.token, ...extra]);
        assert.equal(goOut, "OK", `Go client failed against ${target.label}`);
        const rustOut = await runBinary(rustBin, ["capnp-probe", target.endpoint, target.mode, target.token, ...extra]);
        assert.equal(rustOut, "OK", `Rust client failed against ${target.label}`);
      }
    } finally {
      await Promise.all([
        tsStream.close(),
        tsStreamUnix.close(),
        goStream.stop(),
        goStreamUnix.stop(),
        rustStream.stop(),
        rustStreamUnix.stop(),
        tsTyped.close(),
        goTyped.stop(),
        rustTyped.stop(),
        tsTcp.close(),
        tsZstd.close(),
        tsUnixZstd.close(),
        goZstd.stop(),
        rustZstd.stop(),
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
      ]);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
