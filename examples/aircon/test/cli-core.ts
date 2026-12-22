import assert from "node:assert/strict";
import { type ChildProcessByStdio, spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { test } from "node:test";

import { REPORT_ON, SCHEDULE_LAYOUT, STATUS_OFF, STATUS_ON } from "./human.ts";
import { assertHelp } from "./help.ts";
import type { Run } from "./run.ts";
import { assertDashExport, endsWith } from "./run.ts";
import type { Stoppable } from "./run.ts";
import {
  assertAttachments,
  assertReadingsFilters,
  assertReadingsPages,
  assertServeAndMcpAreCapabilitiesThatRunInTheProgram,
  assertStatusRestoredFromStandardInput,
  assertTheFirstForwardedCallChecksTheServer,
  assertUnixSocketCli,
  assertCapabilityStream,
  assertMixedVisibilityAuthAndRateLimit,
  assertWebSocketEvents,
  firstLine,
  startServer,
  subscriptionProxy,
} from "./server.ts";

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

export function testCompiledCliCore(name: string, aircon: string): void {
  const run = (t: Stoppable, ...args: string[]): Promise<Run> =>
    finish(spawn(aircon, args, { stdio: ["ignore", "pipe", "pipe"], ...endsWith(t) }));

  test(`the ${name} command line runs a capability, writes JSON on one line when standard output is not a terminal, and a flag follows a $ref to its type`, async (t) => {
    const [status, poweredOff] = await Promise.all([run(t, "aircon", "status", "get"), run(t, "aircon", "mode", "set", "--mode", "heat")]);
    assert.equal(status.code, 0);
    assert.match(status.stdout, /^[^\n]+\n$/);
    assert.deepEqual(JSON.parse(status.stdout), { power: false, mode: "cool", fan: "auto", targetCelsius: 22, roomCelsius: 25 });
    assert.equal(poweredOff.code, 1);
    assert.equal(poweredOff.stdout, `${JSON.stringify({ _tag: "PoweredOff" })}\n`);
  });

  test(`the ${name} command line writes the human form with its output flags`, async (t) => {
    const [status, schedule, list, unknown] = await Promise.all([
      run(t, "status", "--output", "human"),
      run(t, "aircon", "schedule", "set", "--days", "mon", "--days", "fri", "--hours", "7", "--hours", "18", "--output=human"),
      run(t, "listCatalog", "-o", "human"),
      run(t, "callCapability", "nope", "-o", "human"),
    ]);
    assert.deepEqual([status.code, status.stdout], [0, `${STATUS_OFF}\n`]);
    assert.deepEqual([schedule.code, schedule.stdout], [0, `${SCHEDULE_LAYOUT}\n`]);
    assert.equal(list.code, 0);
    assert.ok(list.stdout.startsWith("Capabilities\n  aircon status get "), list.stdout);
    assert.ok(list.stdout.includes("\nEvents\n  watchEvent aircon.status.changed"), list.stdout);
    assert.equal(unknown.code, 2);
    assert.ok(unknown.stderr.startsWith("error (unknown-capability): "), unknown.stderr);
  });

  test(`the ${name} command line controls the unit of a server, and watch and follow write its changes`, async (context) => {
    const { url } = await startServer(context, [aircon]);
    const client = (target: string) => (...args: string[]) =>
      spawn(aircon, args, { env: { ...process.env, AIRCON_URL: target }, stdio: ["ignore", "pipe", "pipe"], ...endsWith(context) });
    const remote = client(url);

    const powered = await finish(remote("aircon", "power", "set", "--on"));
    assert.deepEqual([powered.code, powered.stdout], [0, ""]);
    const status = await finish(remote("aircon", "status", "get"));
    assert.equal(status.code, 0);
    assert.partialDeepStrictEqual(JSON.parse(status.stdout), { power: true });
    assert.partialDeepStrictEqual(JSON.parse((await run(context, "aircon", "status", "get")).stdout), { power: false });
    assert.equal((await finish(remote("--output", "human", "aircon", "status", "get"))).stdout, `${STATUS_ON}\n`);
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

  test(`the ${name} command line reaches a server on a Unix socket`, async (context) => {
    await assertUnixSocketCli(context, [aircon]);
  });

  test(`with AIRCON_URL, the ${name} command line checks the server once, on the first forwarded call`, async (context) => {
    await assertTheFirstForwardedCallChecksTheServer(context, [aircon]);
  });

  test(`the ${name} command line prints every reading of aircon.readings.list, and --limit forwards only the pages that it needs`, async (context) => {
    await assertReadingsPages(context, [aircon]);
  });

  test(`the ${name} command line filters the readings with --where`, async (context) => {
    await assertReadingsFilters(context, [aircon]);
  });

  test(`aircon.status.export writes a file through the ${name} command line, and through its alias export with the path as a positional argument`, async (context) => {
    const folder = await mkdtemp(join(tmpdir(), "aircon-"));
    context.after(() => rm(folder, { recursive: true, force: true }));
    const [file, aliased] = [join(folder, "status.json"), join(folder, "aliased.json")];
    assert.equal((await run(context, "aircon", "status", "export", "--path", file)).code, 0);
    assert.partialDeepStrictEqual(JSON.parse(await readFile(file, "utf-8")), { power: false });
    assert.equal((await run(context, "export", aliased)).code, 0);
    assert.partialDeepStrictEqual(JSON.parse(await readFile(aliased, "utf-8")), { power: false });
    await assertDashExport(context, folder, aircon);
  });

  test(`the ${name} command line writes the command list of a shared prefix`, async (t) => {
    await assertHelp((...args) => run(t, ...args));
  });

  test(`aircon serve and aircon mcp are capabilities of the ${name} command line, and run in the program with AIRCON_URL`, async (context) => {
    await assertServeAndMcpAreCapabilitiesThatRunInTheProgram(context, [aircon]);
  });

  test(`the ${name} command line of a server restores the status that it reads from standard input`, async (context) => {
    await assertStatusRestoredFromStandardInput(context, [aircon]);
  });

  test(`aircon serve streams aircon.status.changed over HTTP WebSockets on ${name}`, async (context) => {
    await assertWebSocketEvents(context, [aircon]);
  });

  test(`aircon serve streams capability availability and state over HTTP on ${name}`, async (context) => {
    await assertCapabilityStream(context, [aircon]);
  });

  test(`aircon serve enforces per-capability auth (401/403) and rate-limit (429) without blocking public endpoints on ${name}`, async (context) => {
    await assertMixedVisibilityAuthAndRateLimit(context, [aircon]);
  });

  test(`aircon.diagnostics.attach and aircon.diagnostics.capture handle binary attachments locally and over HTTP on ${name}`, async (context) => {
    await assertAttachments(context, [aircon]);
  });
}
