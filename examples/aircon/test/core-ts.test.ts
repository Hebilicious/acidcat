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

import { check, checkMcpSkills } from "@acid-cat/toolkit";
import type { Catalog } from "@acid-cat/toolkit";

import { resolveScopes, aircon, bearerToken, fanSet, forwardedTo, output, powerSet, statusChanged, statusGet, Unit } from "../core-ts/aircon.ts";
import * as catalog from "../core-ts/acidcatgen/catalog.ts";
import type { Status } from "../core-ts/acidcatgen/catalog.ts";
import { CallFailureError, createSession, httpClient, httpHandler, mcpHandler, renderCatalog, runCli } from "@acid-cat/core-ts";
import type { HandleOf, Result } from "@acid-cat/core-ts";
import { serve } from "@acid-cat/core-ts/node";
import { connectCapnp, serveCapnp, serveTlsAlpn } from "@acid-cat/core-ts/node-capnp";
import { OFFLINE, REPORT_ON, SCHEDULE_LAYOUT, STATUS_OFF, STATUS_ON } from "./human.ts";
import { bundledProgram } from "./bundled-program.ts";
import { assertDashExport, endsWith, run } from "./run.ts";
import { probeAccess, assertDeniedTypedSession, assertAttachments, assertCapabilityStream, assertHttp2StatusPower, assertMixedVisibilityAuthAndRateLimit, assertReadingsFilters, assertReadingsPages, assertServeAndMcpAreCapabilitiesThatRunInTheProgram, assertTheFirstForwardedCallChecksTheServer, assertStatusRestoredFromStandardInput, assertUnixSocketCli, assertWebSocketEvents, firstLine, startServer, subscriptionProxy, testTlsCertificate } from "./server.ts";
import { assertHelp } from "./help.ts";
import { writtenText } from "./catalog-file.ts";

const OFF: Status = { power: false, mode: "cool", fan: "auto", targetCelsius: 22, roomCelsius: 25 };

test("the code writes a catalog that agrees with the Pkl catalog", () => {
  assert.equal(renderCatalog(aircon), writtenText);
});

test("the MCP server serves the skill aircon, and passes the skill checks of acid-cat conform", async (t) => {
  const catalog: unknown = JSON.parse(writtenText);
  const isCatalog = (value: unknown): value is Catalog => check(value).errors.length === 0;
  assert.ok(isCatalog(catalog));
  const unit = new Unit();
  unit.adminToken = "admin-secret";
  await using served = await serve({ "/mcp": mcpHandler(aircon, { name: "aircon", version: "0.1.0", createContext: (request) => ({ unit, role: bearerToken(request) }) }) }, { port: 0 });
  await assertMcpAccess(mcpCaller(`${served.url}/mcp`));
  const results = await checkMcpSkills(`${served.url}/mcp`, catalog, "mcp", { signal: t.signal });
  assert.deepEqual(results.filter((result) => !result.passed), []);
  assert.ok(results.some((result) => result.name.startsWith("the size and the digest")));
});

test("aircon.status.changed gives the new status after each change, and nothing for a change to the same status", async () => {
  const unit = new Unit();
  await using session = createSession(aircon, { target: "app", context: { unit } });
  const before = unit.statusListeners;
  const occurrences = await session.eventHandle(statusChanged).subscribe({});
  await session.call(powerSet, { on: true });
  await session.call(powerSet, { on: true });
  await session.call(fanSet, { speed: "high" });
  const power = await occurrences.next();
  const fan = await occurrences.next();
  assert.equal(power.done, false);
  assert.equal(power.value?.name, "aircon.status.changed");
  assert.deepEqual(power.value?.data, { power: true, mode: "cool", fan: "auto", targetCelsius: 22, roomCelsius: 25 });
  assert.deepEqual(fan.value?.data, { power: true, mode: "cool", fan: "high", targetCelsius: 22, roomCelsius: 25 });
  await occurrences.return();
  assert.equal(unit.statusListeners, before, "the subscription stops listening when it ends");
});

test("the unit works through a session, and a handle gives the state as copies, and each change", async () => {
  const unit = new Unit();
  await using session = createSession(aircon, { target: "mcp", context: { unit } });
  const { snapshot } = session.handle(statusGet);
  assert.ok(snapshot, "aircon.status.get has state");
  assert.deepEqual(snapshot.getSnapshot(), OFF);
  const seen: Status[] = [];
  snapshot.subscribe((value) => seen.push(value));
  assert.deepEqual(await session.invoke("aircon.mode.set", { mode: "heat" }), { ok: false, error: { _tag: "PoweredOff" } });
  assert.deepEqual(await session.invoke("aircon.power.set", { on: true }), { ok: true, value: null });
  assert.deepEqual(seen, [{ ...OFF, power: true }]);
  const copy: { power: boolean } = snapshot.getSnapshot();
  copy.power = false;
  assert.equal(unit.state.power, true);
  assert.equal(session.handle(powerSet).snapshot, undefined);
  const invalid = await session.invoke("aircon.temperature.set", { celsius: 40 });
  assert.ok("kind" in invalid, "a temperature outside 16 to 31 is a call failure");
  assert.equal(invalid.kind, "invalid-input");
  assert.deepEqual(await session.invoke("aircon.schedule.set", { days: ["sat"] }), { ok: true, value: { days: ["sat"], hours: [7] } }, "the default hour is 7");
  for (const input of [{ days: ["noon"] }, { days: ["mon"], hours: [24] }]) {
    const outside = await session.invoke("aircon.schedule.set", input);
    assert.equal("kind" in outside && outside.kind, "invalid-input", JSON.stringify(input));
  }
});

async function cli(unit: Unit, ...args: string[]): Promise<{ readonly code: number; readonly stdout: string }> {
  const out: string[] = [];
  const code = await runCli(aircon, { name: "aircon", version: "0.1.0", context: { unit } }, args, { stdout: (text) => out.push(text), stderr: () => undefined });
  return { code, stdout: out.join("\n") };
}

test("each alias of the command line calls its capability with its fixed input", async () => {
  const unit = new Unit();
  assert.equal((await cli(unit, "--on")).code, 0);
  assert.equal(unit.state.power, true);
  assert.partialDeepStrictEqual(JSON.parse((await cli(unit, "status")).stdout), { power: true });
  assert.equal((await cli(unit, "--off")).code, 0);
  assert.equal(unit.state.power, false);
  assert.partialDeepStrictEqual(JSON.parse((await cli(unit)).stdout), { power: false }, "the default alias is status");
  assert.equal((await cli(unit, "fan", "high")).code, 0);
  assert.equal(unit.state.fan, "high");
  assert.equal((await cli(unit, "fan", "auto")).code, 0);
  assert.equal(unit.state.fan, "auto");
  assert.equal((await cli(unit, "fan", "--speed", "low")).code, 0);
  assert.equal(unit.state.fan, "low");
  assert.equal((await cli(unit, "aircon", "power", "--on")).code, 0);
  assert.equal(unit.state.power, true);
});

test("the alias follow of the command line writes each change of the status", async () => {
  const unit = new Unit();
  const before = unit.statusListeners;
  const interrupt = new AbortController();
  const lines: string[] = [];
  const followed = runCli(aircon, { name: "aircon", version: "0.1.0", context: { unit } }, ["follow"], {
    stdout: (text) => {
      lines.push(text);
      interrupt.abort();
    },
    stderr: () => undefined,
    signal: interrupt.signal,
  });
  while (unit.statusListeners === before) await new Promise(setImmediate);
  await using session = createSession(aircon, { target: "cli", context: { unit } });
  await session.invoke("aircon.power.set", { on: true });
  assert.equal(await followed, 130);
  const [first = ""] = lines;
  assert.partialDeepStrictEqual(JSON.parse(first), { name: "aircon.status.changed" });
});

const program = bundledProgram("core-ts/cli.ts");

test("the command line runs a capability, writes JSON on one line when standard output is not a terminal, and a flag follows a $ref to its type", async (t) => {
  const [status, poweredOff] = await Promise.all([run(t, program, "aircon", "status", "get"), run(t, program, "aircon", "mode", "set", "--mode", "heat")]);
  assert.equal(status.code, 0);
  assert.equal(status.stdout, `${JSON.stringify(OFF)}\n`);
  assert.equal(poweredOff.code, 1);
  assert.equal(poweredOff.stdout, `${JSON.stringify({ _tag: "PoweredOff" })}\n`);
});

test("the command line writes the human form with its output flags, and on a terminal by default", async (t) => {
  const [status, schedule, list, unknown] = await Promise.all([
    run(t, program, "status", "--output", "human"),
    run(t, program, "aircon", "schedule", "set", "--days", "mon", "--days", "fri", "--hours", "7", "--hours", "18", "--output=human"),
    run(t, program, "listCatalog", "-o", "human"),
    run(t, program, "callCapability", "nope", "-o", "human"),
  ]);
  assert.deepEqual([status.code, status.stdout], [0, `${STATUS_OFF}\n`]);
  assert.deepEqual([schedule.code, schedule.stdout], [0, `${SCHEDULE_LAYOUT}\n`]);
  assert.equal(list.code, 0);
  assert.ok(list.stdout.startsWith("Capabilities\n  aircon status get "));
  assert.ok(list.stdout.includes("\nEvents\n  watchEvent aircon.status.changed"));
  assert.equal(unknown.code, 2);
  assert.ok(unknown.stderr.startsWith("error (unknown-capability): "));

  const onTerminal = async (unit: Unit, ...args: string[]) => {
    const out: string[] = [];
    const code = await runCli(aircon, { name: "aircon", version: "0.1.0", context: { unit }, output }, args, {
      stdout: (text) => out.push(text),
      stderr: () => undefined,
      output: "human",
    });
    return { code, stdout: out.join("\n") };
  };
  assert.deepEqual(await onTerminal(new Unit(), "status"), { code: 0, stdout: STATUS_OFF });
  const json = await onTerminal(new Unit(), "status", "--json");
  assert.deepEqual([json.code, JSON.parse(json.stdout)], [0, OFF]);
  assert.deepEqual(await onTerminal(new Unit(), "--json"), json, "the default alias with an output flag");
  const offline = new Unit();
  offline.change({ online: false });
  assert.deepEqual(await onTerminal(offline, "aircon", "status", "get"), { code: 1, stdout: OFFLINE });
});

function finish(child: ChildProcessByStdio<null, Readable, Readable>): Promise<{ readonly code: number | null; readonly stdout: string }> {
  let stdout = "";
  child.stdout.setEncoding("utf-8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr.resume();
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout }));
  });
}

test("the TypeScript command line controls the unit of a server, and watch follows its changes", async (context) => {
  const { url } = await startServer(context, [process.execPath, program]);
  const client = (target: string) => (...args: string[]) => spawn(process.execPath, [program, ...args], { env: { ...process.env, AIRCON_URL: target }, stdio: ["ignore", "pipe", "pipe"] , ...endsWith(context) });
  const remote = client(url);

  const powered = await finish(remote("aircon", "power", "set", "--on"));
  assert.deepEqual([powered.code, powered.stdout], [0, ""]);
  const status = await finish(remote("aircon", "status", "get"));
  assert.equal(status.code, 0);
  assert.partialDeepStrictEqual(JSON.parse(status.stdout), { power: true });
  assert.partialDeepStrictEqual(JSON.parse((await run(context, program, "aircon", "status", "get")).stdout), { power: false });
  assert.equal((await finish(remote("--output", "human", "aircon", "status", "get"))).stdout, `${STATUS_ON}\n`);
  const exported = await finish(remote("export", "report"));
  assert.deepEqual([exported.code, exported.stdout], [0, REPORT_ON]);
  const report = await finish(remote("report"));
  assert.deepEqual([report.code, report.stdout], [0, REPORT_ON]);

  const proxy = await subscriptionProxy(context, url);
  const watcher = client(proxy.url);
  const watch = watcher("watchEvent", "aircon.status.changed");
  const human = watcher("--output", "human", "watchEvent", "aircon.status.changed");
  const lines = Promise.all([firstLine(watch, watch.stdout, context), firstLine(human, human.stdout, context)]);
  await proxy.started(2);
  assert.equal((await finish(remote("aircon", "fan", "set", "--speed", "high"))).code, 0);
  const [line, humanLine] = await lines;
  assert.partialDeepStrictEqual(JSON.parse(line), { name: "aircon.status.changed", data: { power: true, fan: "high" } });
  assert.equal(humanLine, "on · cool · fan high · target 22°C · room 25°C");
  const exited = new Promise<number | null>((resolve) => watch.on("close", resolve));
  watch.kill("SIGINT");
  assert.equal(await exited, 130);
});

test("the TypeScript command line reaches a server on a Unix socket", async (context) => {
  await assertUnixSocketCli(context, [process.execPath, program]);
});

test("with AIRCON_URL, the TypeScript command line checks the server once, on the first forwarded call", async (context) => {
  await assertTheFirstForwardedCallChecksTheServer(context, [process.execPath, program]);
});

test("the core-ts command line prints every reading of aircon.readings.list, and --limit forwards only the pages that it needs", async (context) => {
  await assertReadingsPages(context, [process.execPath, program]);
});

test("the core-ts command line filters the readings with --where", async (context) => {
  await assertReadingsFilters(context, [process.execPath, program]);
});

test("aircon.status.export writes a file through the command line, and through its alias export with the path as a positional argument", async (context) => {
  const folder = await mkdtemp(join(tmpdir(), "aircon-"));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const [file, aliased] = [join(folder, "status.json"), join(folder, "aliased.json")];
  assert.equal((await run(context, program, "aircon", "status", "export", "--path", file)).code, 0);
  assert.partialDeepStrictEqual(JSON.parse(await readFile(file, "utf-8")), { power: false });
  assert.equal((await run(context, program, "export", aliased)).code, 0);
  assert.partialDeepStrictEqual(JSON.parse(await readFile(aliased, "utf-8")), { power: false });
  await assertDashExport(context, folder, process.execPath, program);
});

test("the command line writes the command list of a shared prefix", async (t) => {
  await assertHelp((...args) => run(t, program, ...args));
});

test("aircon serve and aircon mcp are capabilities of the TypeScript command line, and run in the program with AIRCON_URL", async (context) => {
  await assertServeAndMcpAreCapabilitiesThatRunInTheProgram(context, [process.execPath, program]);
});

test("the command line of a server restores the status that it reads from standard input", async (context) => {
  await assertStatusRestoredFromStandardInput(context, [process.execPath, program]);
});

test("aircon serve streams aircon.status.changed over HTTP WebSockets", async (context) => {
  await assertWebSocketEvents(context, [process.execPath, program]);
});

test("aircon.diagnostics.attach and aircon.diagnostics.capture handle binary attachments locally and over HTTP", async (context) => {
  await assertAttachments(context, [process.execPath, program]);
});

test("forwarded core-ts session runs typed calls, omitted input/output declarations, failures and events over HTTP", async () => {
  const unit = new Unit();
  await using served = await serve({ "/app": httpHandler(aircon, { allowedOrigins: [], target: "app", base: "/app", context: { unit } }) }, { port: 0 });
  await using session = createSession(forwardedTo(httpClient(`${served.url}/app`)), { target: "app", context: { unit: new Unit() } });

  const firmware: HandleOf<typeof catalog.airconFirmwareUpdate> = session.handle(catalog.airconFirmwareUpdate);
  assert.deepEqual(await firmware.execute({}), { ok: false, error: { _tag: "UpToDate", version: "1.0.0" } });

  const initial: Result<Status, { readonly _tag: "Offline"; readonly since?: string }> = await session.handle(catalog.airconStatusGet).execute({});
  assert.deepEqual(initial, { ok: true, value: OFF });

  const poweredOff = await session.handle(catalog.airconModeSet).execute({ mode: "heat" });
  assert.deepEqual(poweredOff, { ok: false, error: { _tag: "PoweredOff" } });

  const occurrences = await session.eventHandle(catalog.airconStatusChanged).subscribe({});
  const powered: Result<null, { readonly _tag: "Offline"; readonly since?: string }> = await session.call(catalog.airconPowerSet, { on: true });
  assert.deepEqual(powered, { ok: true, value: null });
  const next = await occurrences.next();
  assert.equal(next.done, false);
  assert.deepEqual(next.value?.data, { ...OFF, power: true });
  await occurrences.return();

  const bad = await session.call(catalog.airconTemperatureSet, { celsius: 99 }).catch((error: unknown) => error);
  assert.ok(bad instanceof CallFailureError && bad.kind === "invalid-input");
});

test("aircon serve streams capability availability and state over HTTP", async (context) => {
  await assertCapabilityStream(context, [process.execPath, program]);
});

test("aircon serve enforces per-capability auth (401/403) and rate-limit (429) without blocking public endpoints", async (context) => {
  await assertMixedVisibilityAuthAndRateLimit(context, [process.execPath, program]);
});

for (const [bindings, denied, zstd, zstdStream] of [[undefined, false, false], [airconBindings, false, false], [airconBindings, true, false], [airconBindings, false, true], [airconBindings, false, false, true]] as const) {
  test(`aircon serves the api target over ${bindings ? "typed" : "generic"}${denied ? " denied" : ""}${zstd ? " Zstandard" : zstdStream ? " streaming Zstandard" : ""} Cap'n Proto with state and status.changed events`, async () => {
    const unit = new Unit();
    unit.adminToken = "admin";
    const probe = probeAccess(resolveScopes.admin);
    const app = { ...aircon, resolveScopes: probe.resolveScopes, guards: { ...aircon.guards, ...probe.guards } };
    const served = await serveCapnp(app, {
      target: "api",
      bindings, zstd, zstdStream, mode: "gate",
      createContext: (request) => ({ unit, role: bearerToken(request) }),
      hostname: "127.0.0.1",
      port: 0,
    });
    try {
      const client = await connectCapnp({ host: "127.0.0.1", port: served.port ?? 0, bindings, zstd, zstdStream, mode: "gate", bearerToken: denied ? "" : "admin" });
      try {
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
      } finally {
        await client.close();
      }
    } finally {
      await served.close();
    }
  });
}

test("aircon serves HTTP/2 and typed Cap'n Proto on one TLS 1.3 port with ALPN", async () => {
  const unit = new Unit();
  const tls = testTlsCertificate();
  const http = httpHandler(aircon, { target: "api", context: { unit }, allowedOrigins: [], base: "/api" });
  await using served = await serveTlsAlpn(
    aircon,
    { "/api": http },
    { target: "api", bindings: airconBindings, mode: "gate", context: { unit }, tls: { ...tls, minVersion: "TLSv1.3" } },
  );
  await using client = await connectCapnp({
    host: "127.0.0.1",
    port: served.port,
    bindings: airconBindings,
    mode: "gate",
    tls: { ca: tls.cert, servername: "localhost" },
  });
  assert.deepEqual(await client.invoke("aircon.power.set", { on: true }), { ok: true, value: null });
  await assertHttp2StatusPower(served.url, tls.cert, true);
});
