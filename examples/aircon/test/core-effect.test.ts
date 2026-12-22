import { assertMcpAccess, mcpCaller } from "./mcp-access.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { test } from "node:test";

import airconBindings from "../acidcatgen/aircon.bindings.json" with { type: "json" };

import { checkMcpSkills } from "@acid-cat/toolkit";
import { App, Cli, Handles, Http, Mcp, Session } from "@acid-cat/core-effect";
import * as NodeCapnp from "@acid-cat/core-effect/NodeCapnp";
import * as NodeServer from "@acid-cat/core-effect/NodeServer";
import { CallFailureError, unavailable } from "@acid-cat/spec-ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect, Fiber, Layer, Stdio, Stream, SubscriptionRef } from "effect";

import { resolveScopes, aircon, requestAuthLayer, makeUnitLayer, Files, forwardedTo, statusChanged, Unit, unitLayer } from "../core-effect/aircon.ts";
import * as catalog from "../core-effect/acidcatgen/catalog.ts";
import { output } from "../core-effect/output.ts";
import { bundledProgram } from "./bundled-program.ts";
import { assertHelp } from "./help.ts";
import { OFFLINE, REPORT_ON, SCHEDULE_LAYOUT, STATUS_OFF, STATUS_ON } from "./human.ts";
import { assertDashExport, endsWith, run } from "./run.ts";
import { probeAccess, assertDeniedTypedSession, assertAttachments, assertCapabilityStream, assertHttp2StatusPower, assertMixedVisibilityAuthAndRateLimit, assertReadingsFilters, assertReadingsPages, assertServeAndMcpAreCapabilitiesThatRunInTheProgram, assertTheFirstForwardedCallChecksTheServer, assertStatusRestoredFromStandardInput, assertUnixSocketCli, assertWebSocketEvents, firstLine, startServer, subscriptionProxy, testTlsCertificate } from "./server.ts";
import type { Run } from "./run.ts";
import { writtenText } from "./catalog-file.ts";

const cliPath = bundledProgram("core-effect/cli.ts");

const OFF = { fan: "auto", mode: "cool", power: false, roomCelsius: 25, targetCelsius: 22 };

test("the code writes a catalog that agrees with the Pkl catalog", () => {
  assert.equal(App.render(aircon), writtenText);
});

test("the MCP server serves the skill aircon, and passes the skill checks of acid-cat conform", async (t) => {
  const results = await Effect.runPromise(
    Effect.gen(function* () {
      const handler = yield* Effect.acquireRelease(
        Effect.sync(() => Mcp.toWebHandler(aircon, Layer.merge(makeUnitLayer({ adminToken: "admin-secret" }), requestAuthLayer), { services: "per-request", name: "aircon", version: "0.1.0" })),
        (handler) => Effect.promise(handler.dispose),
      );
      const { url } = yield* NodeServer.serve({ "/mcp": handler }, { port: 0 });
      yield* Effect.promise(() => assertMcpAccess(mcpCaller(`${url}/mcp`)));
      return yield* Effect.promise(() => checkMcpSkills(`${url}/mcp`, App.document(aircon), "mcp", { signal: t.signal }));
    }).pipe(Effect.scoped),
  );
  assert.deepEqual(results.filter((result) => !result.passed), []);
  assert.ok(results.some((result) => result.name.startsWith("the size and the digest")));
});

test("the unit works through a session", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const session = yield* Session.make(aircon, { target: "mcp" });
        assert.deepEqual(yield* session.invoke("aircon.mode.set", { mode: "heat" }), { ok: false, error: { _tag: "PoweredOff" } });
        assert.deepEqual(yield* session.invoke("aircon.power.set", { on: true }), { ok: true, value: null });
        assert.deepEqual(yield* session.invoke("aircon.mode.set", { mode: "heat" }), { ok: true, value: null });
        const invalid = yield* session.invoke("aircon.temperature.set", { celsius: 40 });
        assert.equal("kind" in invalid && invalid.kind, "invalid-input");
        assert.deepEqual(yield* session.invoke("aircon.schedule.set", { days: ["sat"] }), { ok: true, value: { days: ["sat"], hours: [7] } }, "the default hour is 7");
        for (const input of [{ days: ["noon"] }, { days: ["mon"], hours: [24] }]) {
          const outside = yield* session.invoke("aircon.schedule.set", input);
          assert.equal("kind" in outside && outside.kind, "invalid-input", JSON.stringify(input));
        }
      }),
    ).pipe(Effect.provide(Layer.fresh(unitLayer))),
  ));

test("aircon.status.changed gives the new status after each change, and nothing for a change to the same status", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const session = yield* Session.make(aircon, { target: "app" });
        const changes = yield* session.follow(statusChanged, {});
        const occurrences = yield* changes.pipe(Stream.take(2), Stream.runCollect, Effect.forkScoped({ startImmediately: true }));
        yield* session.invoke("aircon.power.set", { on: true });
        yield* session.invoke("aircon.power.set", { on: true });
        yield* session.invoke("aircon.fan.set", { speed: "high" });
        const [power, fan] = yield* Fiber.join(occurrences);
        assert.equal(power?.name, "aircon.status.changed");
        assert.deepEqual(power?.data, { power: true, mode: "cool", fan: "auto", targetCelsius: 22, roomCelsius: 25 });
        assert.deepEqual(fan?.data, { power: true, mode: "cool", fan: "high", targetCelsius: 22, roomCelsius: 25 });
      }),
    ).pipe(Effect.provide(Layer.fresh(unitLayer))),
  ));

test("the command line runs a capability, writes JSON on one line when standard output is not a terminal, and a flag follows a $ref to its type", async (t) => {
  const [status, poweredOff] = await Promise.all([run(t, cliPath, "aircon", "status", "get"), run(t, cliPath, "aircon", "mode", "set", "--mode", "heat")]);
  assert.equal(status.code, 0);
  assert.equal(status.stdout, `${JSON.stringify(OFF)}\n`);
  assert.equal(poweredOff.code, 1);
  assert.equal(poweredOff.stdout, `${JSON.stringify({ _tag: "PoweredOff" })}\n`);
});

test("the state gives the current value, then each change", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const session = yield* Session.make(aircon, { target: "app" });
        const values = yield* session.state("aircon.status.get").pipe(Stream.take(2), Stream.runCollect, Effect.forkScoped({ startImmediately: true }));
        yield* session.invoke("aircon.power.set", { on: true });
        const [first, second] = yield* Fiber.join(values);
        assert.deepEqual([first, second], [OFF, { ...OFF, power: true }]);
        assert.deepEqual(yield* session.state("aircon.power.set").pipe(Stream.runCollect), []);
      }),
    ).pipe(Effect.provide(Layer.fresh(unitLayer))),
  ));

const withArgs = (args: readonly string[]) => Layer.effect(Stdio.Stdio, Effect.map(Effect.service(Stdio.Stdio), (stdio) => ({ ...stdio, args: Effect.succeed(args) })));

const inProcess = (args: readonly string[], stdoutIsTerminal = false) =>
  Effect.gen(function* () {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const captured = { ...console, log: (text: string) => stdout.push(text), error: (text: string) => stderr.push(text) };
    const before = process.exitCode;
    process.exitCode = 0;
    yield* Cli.run(aircon, { name: "aircon", version: "0.1.0", output }).pipe(
      Effect.provideService(Console.Console, captured),
      Effect.provideService(Cli.Terminal, { stdoutIsTerminal, environment: { NO_COLOR: "1" } }),
      Effect.provide(Layer.provideMerge(withArgs(args), NodeServices.layer)),
    );
    const code = process.exitCode;
    process.exitCode = before;
    return { code, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
  });

const freshUnit = Layer.merge(Layer.fresh(unitLayer), Layer.succeed(Files, { writeFile: async () => undefined }));

test("each alias of the command line calls its capability with its fixed input", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const unit = yield* Unit;
      const status = () => SubscriptionRef.get(unit.status);
      assert.equal((yield* inProcess(["--on"])).code, 0);
      assert.equal((yield* status()).power, true);
      assert.partialDeepStrictEqual(JSON.parse((yield* inProcess(["status"])).stdout), { power: true });
      assert.equal((yield* inProcess(["--off"])).code, 0);
      assert.equal((yield* status()).power, false);
      assert.partialDeepStrictEqual(JSON.parse((yield* inProcess([])).stdout), { power: false }, "the default alias is status");
      assert.equal((yield* inProcess(["fan", "high"])).code, 0);
      assert.equal((yield* status()).fan, "high");
      assert.equal((yield* inProcess(["fan", "auto"])).code, 0);
      assert.equal((yield* status()).fan, "auto");
      assert.equal((yield* inProcess(["fan", "--speed", "low"])).code, 0);
      assert.equal((yield* status()).fan, "low");
      assert.equal((yield* inProcess(["aircon", "power", "--on"])).code, 0);
      assert.equal((yield* status()).power, true);
    }).pipe(Effect.provide(freshUnit)),
  ));

function finish(child: ChildProcessByStdio<null, Readable, Readable>): Promise<Run> {
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf-8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding("utf-8").on("data", (chunk: string) => (stderr += chunk));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("the command line controls the unit of a server, and watch and follow write its changes", async (context) => {
  const { url } = await startServer(context, [process.execPath, cliPath]);
  const client = (target: string) => (...args: string[]) =>
    spawn(process.execPath, [cliPath, ...args], { env: { ...process.env, AIRCON_URL: target }, stdio: ["ignore", "pipe", "pipe"] , ...endsWith(context) });
  const remote = client(url);

  const powered = await finish(remote("aircon", "power", "set", "--on"));
  assert.deepEqual([powered.code, powered.stdout], [0, ""]);
  const status = await finish(remote("aircon", "status", "get"));
  assert.equal(status.code, 0);
  assert.partialDeepStrictEqual(JSON.parse(status.stdout), { power: true });
  assert.partialDeepStrictEqual(JSON.parse((await run(context, cliPath, "aircon", "status", "get")).stdout), { power: false });
  assert.equal((await finish(remote("--output", "human", "aircon", "status", "get"))).stdout, `${STATUS_ON}\n`);
  const exported = await finish(remote("export", "report"));
  assert.deepEqual([exported.code, exported.stdout], [0, REPORT_ON]);
  const report = await finish(remote("report"));
  assert.deepEqual([report.code, report.stdout], [0, REPORT_ON]);

  const proxy = await subscriptionProxy(context, url);
  const watcher = client(proxy.url);
  const watch = watcher("watchEvent", "aircon.status.changed");
  const [human, follow] = [watcher("--output", "human", "watchEvent", "aircon.status.changed"), watcher("follow")];
  const lines = Promise.all([firstLine(watch, watch.stdout, context), firstLine(human, human.stdout, context), firstLine(follow, follow.stdout, context)]);
  await proxy.started(3);
  assert.equal((await finish(remote("aircon", "fan", "set", "--speed", "high"))).code, 0);
  const [line, humanLine, followed] = await lines;
  assert.partialDeepStrictEqual(JSON.parse(line), { name: "aircon.status.changed", data: { power: true, fan: "high" } });
  assert.equal(humanLine, "on · cool · fan high · target 22°C · room 25°C");
  assert.partialDeepStrictEqual(JSON.parse(followed), { name: "aircon.status.changed", data: { fan: "high" } });
  const exited = new Promise<number | null>((resolve) => watch.on("close", resolve));
  watch.kill("SIGINT");
  assert.equal(await exited, 130);
});

test("the command line reaches a server on a Unix socket", async (context) => {
  await assertUnixSocketCli(context, [process.execPath, cliPath]);
});

test("with AIRCON_URL, the Effect command line checks the server once, on the first forwarded call", async (context) => {
  await assertTheFirstForwardedCallChecksTheServer(context, [process.execPath, cliPath]);
});

test("the Effect command line prints every reading of aircon.readings.list, and --limit forwards only the pages that it needs", async (context) => {
  await assertReadingsPages(context, [process.execPath, cliPath]);
});

test("the Effect command line filters the readings with --where", async (context) => {
  await assertReadingsFilters(context, [process.execPath, cliPath]);
});

test("aircon.status.export writes a file through the command line, and through its alias export with the path as a positional argument", async (context) => {
  const folder = await mkdtemp(join(tmpdir(), "aircon-"));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const [file, aliased] = [join(folder, "status.json"), join(folder, "aliased.json")];
  assert.equal((await run(context, cliPath, "aircon", "status", "export", "--path", file)).code, 0);
  assert.partialDeepStrictEqual(JSON.parse(await readFile(file, "utf-8")), { power: false });
  assert.equal((await run(context, cliPath, "export", aliased)).code, 0);
  assert.partialDeepStrictEqual(JSON.parse(await readFile(aliased, "utf-8")), { power: false });
  await assertDashExport(context, folder, process.execPath, cliPath);
});

const offline = Layer.effectDiscard(Effect.flatMap(Effect.service(Unit), (unit) => SubscriptionRef.set(unit.connection, unavailable("The unit is offline."))));

test("the command line writes the human form with its output flags, and on a terminal by default", async (t) => {
  const [status, schedule, list, unknown] = await Promise.all([
    run(t, cliPath, "status", "--output", "human"),
    run(t, cliPath, "aircon", "schedule", "set", "--days", "mon", "--days", "fri", "--hours", "7", "--hours", "18", "--output=human"),
    run(t, cliPath, "listCatalog", "-o", "human"),
    run(t, cliPath, "callCapability", "nope", "-o", "human"),
  ]);
  assert.deepEqual([status.code, status.stdout], [0, `${STATUS_OFF}\n`]);
  assert.deepEqual([schedule.code, schedule.stdout], [0, `${SCHEDULE_LAYOUT}\n`]);
  assert.equal(list.code, 0);
  assert.ok(list.stdout.startsWith("Capabilities\n  aircon status get "));
  assert.ok(list.stdout.includes("\nEvents\n  watchEvent aircon.status.changed"));
  assert.equal(unknown.code, 2);
  assert.ok(unknown.stderr.startsWith("error (unknown-capability): "));

  const onTerminal = (...args: string[]) => Effect.runPromise(inProcess(args, true).pipe(Effect.provide(freshUnit)));
  assert.deepEqual(await onTerminal("status"), { code: 0, stdout: STATUS_OFF, stderr: "" });
  const json = await onTerminal("status", "--json");
  assert.deepEqual([json.code, JSON.parse(json.stdout)], [0, OFF]);
  assert.deepEqual(await onTerminal("--json"), json, "the default alias with an output flag");
  const unreachable = await Effect.runPromise(inProcess(["aircon", "status", "get"], true).pipe(Effect.provide(Layer.provideMerge(offline, freshUnit))));
  assert.deepEqual(unreachable, { code: 1, stdout: OFFLINE, stderr: "" });
});

test("the command line writes the command list of a shared prefix", async (t) => {
  await assertHelp((...args) => run(t, cliPath, ...args));
});

test("aircon serve and aircon mcp are capabilities of the Effect command line, and run in the program with AIRCON_URL", async (context) => {
  await assertServeAndMcpAreCapabilitiesThatRunInTheProgram(context, [process.execPath, cliPath]);
});

test("the command line of a server restores the status that it reads from standard input", async (context) => {
  await assertStatusRestoredFromStandardInput(context, [process.execPath, cliPath]);
});

test("aircon.diagnostics.attach and aircon.diagnostics.capture handle binary attachments locally and over HTTP on Effect", async (context) => {
  await assertAttachments(context, [process.execPath, cliPath]);
});

test("aircon serve streams aircon.status.changed over HTTP WebSockets", async (context) => {
  await assertWebSocketEvents(context, [process.execPath, cliPath]);
});

test("forwarded core-effect Session and Handles run typed calls, omitted input/output declarations, failures and events over HTTP", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const handler = Http.toWebHandler(aircon, Layer.fresh(unitLayer), { allowedOrigins: [], target: "app", base: "/app" });
      const served = yield* NodeServer.serve({ "/app": handler }, { port: 0 });
      const app = forwardedTo(Http.client(`${served.url}/app`));

      const session = yield* Session.make(app, { target: "app" });
      const firmwareError = yield* Effect.flip(session.execute(catalog.airconFirmwareUpdate, {}));
      assert.deepEqual(firmwareError, { _tag: "UpToDate", version: "1.0.0" });

      const status: catalog.Status = yield* session.execute(catalog.airconStatusGet, {});
      assert.deepEqual(status, OFF);

      const modeError = yield* Effect.flip(session.execute(catalog.airconModeSet, { mode: "heat" }));
      assert.deepEqual(modeError, { _tag: "PoweredOff" });

      const changes = yield* session.follow(catalog.airconStatusChanged, {});
      const first = yield* changes.pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped({ startImmediately: true }));
      const powered: null = yield* session.call(catalog.airconPowerSet, { on: true });
      assert.equal(powered, null);
      const [occurrence] = yield* Fiber.join(first);
      assert.deepEqual(occurrence?.data, { ...OFF, power: true });

      const invalid = yield* Effect.flip(session.call(catalog.airconTemperatureSet, { celsius: 99 }));
      assert.equal("kind" in invalid && invalid.kind, "invalid-input");

      yield* Effect.promise(async () => {
        await using handles = await Handles.open(app, Layer.empty, { target: "app" });
        const firmwareHandle: Handles.HandleOf<typeof catalog.airconFirmwareUpdate> = handles.handle(catalog.airconFirmwareUpdate);
        assert.deepEqual(await firmwareHandle.execute({}), { ok: false, error: { _tag: "UpToDate", version: "1.0.0" } });
        assert.deepEqual(await handles.handle(catalog.airconStatusGet).execute({}), { ok: true, value: { ...OFF, power: true } });
        const stream = await handles.event(catalog.airconStatusChanged).subscribe({});
        const iterator = stream[Symbol.asyncIterator]();
        assert.deepEqual(await handles.call(catalog.airconPowerSet, { on: false }), { ok: true, value: null });
        const next = await iterator.next();
        assert.equal(next.done, false);
        assert.deepEqual(next.value?.data, OFF);
        await iterator.return?.();
        const bad = await handles.call(catalog.airconTemperatureSet, { celsius: 99 }).catch((error: unknown) => error);
        assert.ok(bad instanceof CallFailureError && bad.kind === "invalid-input");
      });
    }).pipe(Effect.scoped),
  );
});

test("aircon serve streams capability availability and state over HTTP", async (context) => {
  await assertCapabilityStream(context, [process.execPath, cliPath]);
});

test("aircon serve enforces per-capability auth (401/403) and rate-limit (429) without blocking public endpoints", async (context) => {
  await assertMixedVisibilityAuthAndRateLimit(context, [process.execPath, cliPath]);
});

for (const [bindings, denied, zstd, zstdStream] of [[undefined, false, false], [airconBindings, false, false], [airconBindings, true, false], [airconBindings, false, true], [airconBindings, false, false, true]] as const) {
  test(`aircon serves the api target over ${bindings ? "typed" : "generic"}${denied ? " denied" : ""}${zstd ? " Zstandard" : zstdStream ? " streaming Zstandard" : ""} Cap'n Proto with state and status.changed events`, async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const probe = probeAccess(resolveScopes.admin);
        const app = { ...aircon, resolveScopes: probe.resolveScopes, guards: { ...aircon.guards, ...probe.guards } };
        const served = yield* NodeCapnp.serve(app, Layer.merge(makeUnitLayer({ adminToken: "admin" }), requestAuthLayer), {
          target: "api",
          bindings, zstd, zstdStream, mode: "gate", services: "per-request",
          hostname: "127.0.0.1",
          port: 0,
        });
        const client = yield* NodeCapnp.connect({
          host: "127.0.0.1",
          port: served.port ?? 0,
          bindings, zstd, zstdStream, mode: "gate", bearerToken: denied ? "" : "admin",
        });
        yield* Effect.promise(async () => {
          probe.check(0);
          if (denied) {
            await assertDeniedTypedSession(client);
            return probe.check(1);
          }
          const initial = await client.invoke("aircon.status.get", {});
          assert.deepEqual(initial, { ok: true, value: OFF });

          const sub = await client.subscribe("aircon.status.changed", {}, {});
          assert.equal(sub.ok, true);
          if (!sub.ok) return;
          const iter = sub.stream[Symbol.asyncIterator]();
          assert.deepEqual(await client.invoke("aircon.power.set", { on: true }), { ok: true, value: null });
          const next = await iter.next();
          assert.equal(next.done, false);
          assert.deepEqual(next.value.data, { ...OFF, power: true });
          await sub.cancel();

          const state = await client.getState("aircon.status.get");
          assert.equal(state.ok, true);
          if (state.ok) assert.deepEqual(state.value, { ...OFF, power: true });
        });
      }).pipe(Effect.scoped),
    );
  });
}

test("aircon serves HTTP/2 and typed Cap'n Proto on one TLS 1.3 port with ALPN", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const tls = testTlsCertificate();
      const unit = yield* Effect.service(Unit).pipe(Effect.provide(makeUnitLayer()));
      const sharedUnit = Layer.succeed(Unit, unit);
      const http = Http.toWebHandler(aircon, sharedUnit, { target: "api", allowedOrigins: [], base: "/api" });
      const served = yield* NodeCapnp.serveTlsAlpn(
        aircon,
        sharedUnit,
        { "/api": http },
        { target: "api", bindings: airconBindings, mode: "gate", tls: { ...tls, minVersion: "TLSv1.3" } },
      );
      const client = yield* NodeCapnp.connect({
        host: "127.0.0.1",
        port: served.port,
        bindings: airconBindings,
        mode: "gate",
        tls: { ca: tls.cert, servername: "localhost" },
      });
      yield* Effect.promise(async () => {
        assert.deepEqual(await client.invoke("aircon.power.set", { on: true }), { ok: true, value: null });
        await assertHttp2StatusPower(served.url, tls.cert, true);
      });
    }).pipe(Effect.scoped),
  );
});
