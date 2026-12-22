import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { connect as http2Connect } from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import type { TestContext } from "node:test";
import { TLSSocket } from "node:tls";

import { httpClient } from "@acid-cat/core-ts";
import { httpCapnpCodec, parseCapnpBindings } from "@acid-cat/core-ts/capnp";
import { connectCapnp } from "@acid-cat/core-ts/node-capnp";

import airconBindingsJson from "../acidcatgen/aircon.bindings.json" with { type: "json" };
import { selfSignedCertificate } from "../../../test-support/tls-server.ts";
import { withId } from "../../../test-support/with-id.ts";
import { runCommand } from "./run.ts";

export function probeAccess<C>(admin: (context: C) => import("@acid-cat/spec-ts").CallFailure | undefined) {
  let resolutions = 0;
  let reached = 0;
  const probe = () => { reached += 1; return undefined; };
  return {
    resolveScopes: { admin: (context: C) => { resolutions += 1; return admin(context); } },
    guards: { "aircon.schedule.set": [probe], "aircon.status.changed": [probe] },
    check: (expected: number) => {
      assert.equal(resolutions, expected);
      assert.equal(reached, 0);
    },
  };
}

export async function assertDeniedTypedSession(client: Awaited<ReturnType<typeof connectCapnp>>) {
  assert.partialDeepStrictEqual(await client.invoke("aircon.schedule.set", { days: [] }), { kind: "unauthenticated" });
  assert.partialDeepStrictEqual(await client.subscribe("aircon.status.changed"), { ok: false, failure: { kind: "unauthenticated" } });
}

export interface Serving {
  readonly url: string;
  readonly capnp?: string | undefined;
  readonly interrupt: () => Promise<number | null>;
}

export async function startServer(
  context: TestContext,
  program: readonly [string, ...string[]],
  { capnp, admin, ...options }: SpawnOptions & { capnp?: number; admin?: { readonly token: string; readonly powerLimit?: number } } = {},
): Promise<Serving> {
  const [command, ...args] = program;
  const adminArgs =
    admin === undefined
      ? []
      : ["--admin", admin.token, ...(admin.powerLimit === undefined ? [] : ["--admin-powerLimit", String(admin.powerLimit)])];
  const server = spawn(
    command,
    [...args, "serve", ...adminArgs, ...(capnp === undefined ? [] : ["--capnp", String(capnp)])],
    { ...options, stdio: ["ignore", "ignore", "pipe"] },
  );
  const exited = new Promise<number | null>((resolve) => server.on("close", resolve));
  const [url, rpc] = await firstLines(server, server.stderr, context, capnp === undefined ? 1 : 2);
  assert.ok(url);
  return {
    url: url.trim(),
    capnp: rpc,
    interrupt: () => {
      server.kill("SIGINT");
      return exited;
    },
  };
}

export async function assertUnixSocketCli(context: TestContext, program: readonly [string, ...string[]]): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "aircon-"));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const { url } = await startServer(context, program, { cwd: folder, env: { ...process.env, AIRCON_SOCKET: "aircon.sock" } });
  assert.equal(url, "http://localhost/api");
  const env = { ...process.env, AIRCON_SOCKET: join(folder, "aircon.sock"), AIRCON_URL: url };
  const remote = (...args: string[]) => runCommand(context, program[0], [...program.slice(1), ...args], env);
  assert.equal((await remote("aircon", "power", "set", "--on")).code, 0);
  const status = await remote("aircon", "status", "get");
  assert.equal(status.code, 0);
  assert.partialDeepStrictEqual(JSON.parse(status.stdout), { power: true });
}

export async function assertStatusRestoredFromStandardInput(context: TestContext, program: readonly [string, ...string[]]): Promise<void> {
  const { url } = await startServer(context, program);
  const remote = (input: string | undefined, ...args: string[]) => runCommand(context, program[0], [...program.slice(1), ...args], { ...process.env, AIRCON_URL: url }, input);
  const saved = { power: true, mode: "heat", fan: "low", targetCelsius: 24, roomCelsius: 30 };
  assert.deepEqual(await remote(JSON.stringify(saved), "restore", "--status", "-"), { code: 0, stdout: "", stderr: "" });
  const status = await remote(undefined, "status");
  assert.deepEqual([status.code, JSON.parse(status.stdout)], [0, { ...saved, roomCelsius: 25 }]);
}

export async function assertWebSocketEvents(context: TestContext, program: readonly [string, ...string[]]): Promise<void> {
  const server = await startServer(context, program);
  let requestIndex = 0;
  const echoed: (string | null)[] = [];
  const client = httpClient(server.url, {
    events: "websocket",
    headers: () => ({ "X-Request-Id": `aircon-${++requestIndex}` }),
    onResponse: ({ headers }) => void echoed.push(headers.get("X-Request-Id")),
  });
  const firstStream = await client.subscribe("aircon.status.changed", {});
  assert.ok(!("kind" in firstStream));
  const secondStream = await client.subscribe("aircon.status.changed", {});
  assert.ok(!("kind" in secondStream));
  const first = firstStream[Symbol.asyncIterator]();
  const second = secondStream[Symbol.asyncIterator]();

  assert.deepEqual(await client.invoke("aircon.power.set", { on: true }), { ok: true, value: null });
  const [one, two] = await Promise.all([first.next(), second.next()]);
  assert.equal(one.done, false);
  assert.equal(two.done, false);
  if (one.done || two.done) assert.fail("expected occurrences");
  assert.partialDeepStrictEqual(one.value, { name: "aircon.status.changed", data: { power: true } });
  assert.partialDeepStrictEqual(two.value, { name: "aircon.status.changed", data: { power: true } });

  await first.return?.();
  assert.deepEqual(await client.invoke("aircon.fan.set", { speed: "high" }), { ok: true, value: null });
  assert.deepEqual(echoed, ["aircon-2", "aircon-3"]);
  const after = await second.next();
  assert.equal(after.done, false);
  if (after.done) assert.fail("expected occurrence on remaining subscription");
  assert.partialDeepStrictEqual(after.value, { name: "aircon.status.changed", data: { power: true, fan: "high" } });

  assert.equal(await server.interrupt(), 0);
  const ended = await second.next();
  assert.equal(ended.done, true);
}

export async function assertCapabilityStream(context: TestContext, program: readonly [string, ...string[]]): Promise<void> {
  const server = await startServer(context, program);
  const client = httpClient(server.url);
  assert.partialDeepStrictEqual(await client.state?.("aircon.status.get"), {
    ok: true,
    value: { power: false, mode: "cool", fan: "auto", targetCelsius: 22, roomCelsius: 25 },
  });
  const stream = await client.observe?.();
  assert.ok(stream !== undefined && !("kind" in stream));
  const iterator = stream[Symbol.asyncIterator]();

  const first = await iterator.next();
  assert.equal(first.done, false);
  if (first.done) assert.fail("expected initial availability update");
  assert.equal(first.value.type, "availability");

  const second = await iterator.next();
  assert.equal(second.done, false);
  if (second.done) assert.fail("expected initial state update");
  assert.partialDeepStrictEqual(second.value, {
    type: "state",
    id: "aircon.status.get",
    value: { power: false, mode: "cool", fan: "auto", targetCelsius: 22, roomCelsius: 25 },
  });

  assert.deepEqual(await client.invoke("aircon.power.set", { on: true }), { ok: true, value: null });
  const third = await iterator.next();
  assert.equal(third.done, false);
  if (third.done) assert.fail("expected live state update");
  assert.partialDeepStrictEqual(third.value, {
    type: "state",
    id: "aircon.status.get",
    value: { power: true },
  });
  assert.partialDeepStrictEqual(await client.state?.("aircon.status.get"), { ok: true, value: { power: true } });

  assert.equal(await server.interrupt(), 0);
  const ended = await iterator.next();
  assert.equal(ended.done, true);
}

export async function assertMixedVisibilityHttpSurface(send: (request: Request) => Promise<Response>): Promise<void> {
  const listed = await send(new Request("http://localhost/api/capabilities"));
  assert.equal(listed.status, 200);
  const status = await send(new Request("http://localhost/api/capabilities/aircon.status.get", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }));
  assert.equal(status.status, 200);

  const headers = { Authorization: "Bearer admin-secret", "Content-Type": "application/json" };
  const captured = await send(new Request("http://localhost/api/capabilities/aircon.diagnostics.capture", { method: "POST", headers, body: "{}" }));
  const result: unknown = await captured.json();
  assert.ok(typeof result === "object" && result !== null && "value" in result);
  const value = result.value;
  assert.ok(typeof value === "object" && value !== null && "file" in value && typeof value.file === "string");
  const url = "http://localhost/api/attachments/" + encodeURIComponent(value.file);
  assert.equal((await send(new Request(url))).status, 404);
  assert.equal((await send(new Request(url, { headers }))).status, 200);

  const schedule = (token?: string) => send(new Request("http://localhost/api/capabilities/aircon.schedule.set", {
    method: "POST", headers: { "Content-Type": "application/json", ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }) }, body: JSON.stringify({ days: [] }),
  }));
  assert.equal((await schedule()).status, 401);
  assert.equal((await schedule("guest")).status, 403);
  assert.equal((await schedule("admin-secret")).status, 200);

  let authenticated = false;
  const attempts: number[] = [];
  const client = httpClient("http://localhost/api", {
    fetch: (url, init) => send(new Request(url, init)),
    headers: () => authenticated ? { Authorization: headers.Authorization } : {},
    onUnauthorized: (id) => {
      authenticated = id === "aircon.schedule.set";
      return authenticated;
    },
    onResponse: ({ status }) => void attempts.push(status),
  });
  assert.partialDeepStrictEqual(await client.invoke("aircon.schedule.set", { days: [] }), { ok: true });
  assert.deepEqual(attempts, [401, 200]);
  assert.deepEqual(await client.invoke("aircon.temperature.check", { celsius: 40 }), { ok: true, value: { celsius: 40, passed: false }, verdict: "negative" });
  assert.deepEqual(await client.invoke("aircon.schedule.set", { days: ["mon"], hours: [9] }), { ok: true, value: { days: ["mon"], hours: [9] } });

  const postPower = (token?: string) =>
    send(
      new Request("http://localhost/api/capabilities/aircon.power.set", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }) },
        body: JSON.stringify({ on: true }),
      }),
    );

  const unauth = await postPower();
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get("WWW-Authenticate"), 'Bearer realm="aircon"');
  assert.partialDeepStrictEqual(await unauth.json(), { kind: "unauthenticated" });

  const forb = await postPower("guest");
  assert.equal(forb.status, 403);
  assert.partialDeepStrictEqual(await forb.json(), { kind: "forbidden" });

  const okResp = await postPower("admin-secret");
  assert.equal(okResp.status, 200);
  assert.deepEqual(await okResp.json(), { ok: true, value: null });

  const limited = await postPower("admin-secret");
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("Retry-After"), "60");
  assert.partialDeepStrictEqual(await limited.json(), { kind: "rate-limited", retryAfterSeconds: 60 });
}

export async function assertMixedVisibilityAuthAndRateLimit(context: TestContext, program: readonly [string, ...string[]]): Promise<void> {
  const server = await startServer(context, program, { capnp: 0, admin: { token: "admin-secret", powerLimit: 1 } });
  const base = server.url.replace(/\/api$/, "");
  await assertMixedVisibilityHttpSurface((request) => {
    const url = new URL(request.url);
    return fetch(`${base}${url.pathname}${url.search}`, {
      method: request.method,
      headers: request.headers,
      ...(request.method === "POST" ? { body: request.body, duplex: "half" } : {}),
    });
  });
  assert.ok(server.capnp);
  const rpc = new URL(server.capnp);
  assert.equal(rpc.hostname, "127.0.0.1");
  const address = { host: rpc.hostname, port: Number(rpc.port) };
  await using anonymous = await connectCapnp(address);
  await using client = await connectCapnp({ ...address, bearerToken: "admin-secret" });
  const schedule = "aircon.schedule.set";
  const event = "aircon.status.changed";
  const available = async (session: typeof client) => (await session.listCapabilities()).find(({ id }) => id === schedule)?.availability.available;
  assert.equal(await available(anonymous), false);
  assert.equal(await available(client), true);
  assert.partialDeepStrictEqual(await anonymous.invoke(schedule, { days: [] }), { kind: "unauthenticated" });
  assert.partialDeepStrictEqual(await anonymous.subscribe(event), { ok: false, failure: { kind: "unauthenticated" } });
  assert.partialDeepStrictEqual(await client.invoke(schedule, { days: [] }), { ok: true });
  const subscribed = await client.subscribe(event);
  assert.ok(subscribed.ok);
  await subscribed.cancel();
  assert.equal(await available(anonymous), false);
  assert.partialDeepStrictEqual(await client.invoke("aircon.status.get", {}), { ok: true, value: { power: true } });
  assert.partialDeepStrictEqual(await client.invoke("aircon.power.set", { on: false }), { kind: "rate-limited" });

  const httpCapnp = httpCapnpCodec(parseCapnpBindings(JSON.stringify(airconBindingsJson)), { target: "api" });
  const binaryClient = httpClient(server.url, { headers: { Authorization: "Bearer admin-secret" }, capnp: httpCapnp });
  assert.partialDeepStrictEqual(await binaryClient.invoke("aircon.status.get", {}), { ok: true, value: { power: true } });
  assert.deepEqual(await binaryClient.invoke("aircon.temperature.check", { celsius: 35 }), { ok: true, value: { celsius: 35, passed: false }, verdict: "negative" });
  assert.partialDeepStrictEqual(await binaryClient.invoke("aircon.power.set", { on: false }), { kind: "rate-limited", retryAfterSeconds: 60 });

  assert.equal(await server.interrupt(), 0);
}

export async function assertAttachments(context: TestContext, program: readonly [string, ...string[]]): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), "aircon-att-"));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const bytes = new Uint8Array([0x00, 0x41, 0x43, 0xff, 0x0a]);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const sample = join(folder, "dump.bin");
  await writeFile(sample, bytes);

  const local = await runCommand(context, program[0], [...program.slice(1), "aircon", "diagnostics", "attach", "--file", sample], process.env);
  assert.equal(local.code, 0, local.stderr);
  assert.deepEqual(JSON.parse(local.stdout), { name: "dump.bin", mediaType: "application/octet-stream", size: bytes.byteLength, sha256: digest });

  const server = await startServer(context, program);
  const forwarded = await runCommand(
    context,
    program[0],
    [...program.slice(1), "aircon", "diagnostics", "attach", "--file", sample],
    { ...process.env, AIRCON_URL: server.url },
  );
  assert.equal(forwarded.code, 0, forwarded.stderr);
  assert.deepEqual(JSON.parse(forwarded.stdout), { name: "dump.bin", mediaType: "application/octet-stream", size: bytes.byteLength, sha256: digest });

  const captured = await fetch(`${server.url}/capabilities/aircon.diagnostics.capture`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(captured.status, 200);
  const outcome: unknown = await captured.json();
  assert.ok(typeof outcome === "object" && outcome !== null && "ok" in outcome && outcome.ok === true && "value" in outcome);
  const value = outcome.value;
  assert.ok(typeof value === "object" && value !== null && "file" in value && typeof value.file === "string");
  const downloaded = await fetch(`${server.url}/attachments/${encodeURIComponent(value.file)}`);
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers.get("Content-Type"), "text/plain");
  assert.match(await downloaded.text(), /^power: off\n/);
  assert.equal(await server.interrupt(), 0);
}

const SERVE_HELP = [
  "Usage: aircon serve [flags]",
  "Serve the unit to the command lines of other machines, until the program stops.",
  "Flags:\n  [--capnp <integer>]\n  [--port <integer>]",
  "Admin (requires --admin when set):\n  [--admin <string>]\n      Bearer token required for admin capabilities.\n  [--admin-powerLimit <integer>]\n      Maximum power changes per session.",
].join("\n\n") + "\n";

export async function assertServeAndMcpAreCapabilitiesThatRunInTheProgram(context: TestContext, program: readonly [string, ...string[]]): Promise<void> {
  const aircon = (env: NodeJS.ProcessEnv, ...args: string[]) => runCommand(context, program[0], [...program.slice(1), ...args], env);
  assert.deepEqual(await aircon(process.env, "serve", "--help"), { code: 0, stdout: SERVE_HELP, stderr: "" });
  const port = await aircon(process.env, "serve", "--port", "nope");
  assert.deepEqual([port.code, port.stdout], [3, ""]);
  const missingAdmin = await aircon(process.env, "serve", "--admin-powerLimit", "1");
  assert.deepEqual([missingAdmin.code, missingAdmin.stdout], [3, ""]);
  assert.match(missingAdmin.stderr, /(?:^|[^A-Za-z0-9-])--admin(?![A-Za-z0-9-])/u);
  const listed: unknown = JSON.parse((await aircon(process.env, "listCatalog")).stdout);
  assert.partialDeepStrictEqual(withId(listed, "aircon.server.run"), {
    usage: "aircon aircon server run [--admin <string>] [--admin-powerLimit <integer>] [--capnp <integer>] [--port <integer>]",
    aliases: ["aircon serve [--admin <string>] [--admin-powerLimit <integer>] [--capnp <integer>] [--port <integer>]"],
  });
  assert.partialDeepStrictEqual(withId(listed, "aircon.mcp.serve"), { usage: "aircon aircon mcp serve [--textOnly]", aliases: ["aircon mcp [--textOnly]"] });

  const server = await startServer(context, program);
  const taken = new URL(server.url).port;
  assert.deepEqual(await aircon(process.env, "serve", "--port", taken), {
    code: 4,
    stdout: "",
    stderr: `${JSON.stringify({ kind: "unavailable", message: `The port ${taken} is in use.` })}\n`,
  });
  const remote = { ...process.env, AIRCON_URL: server.url };
  assert.equal((await aircon(remote, "--on")).code, 0);
  for (const id of ["aircon.server.run", "aircon.mcp.serve"]) {
    const answer = await fetch(`${server.url}/capabilities/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.partialDeepStrictEqual(await answer.json(), { kind: "unknown-capability" });
  }

  const folder = await mkdtemp(join(tmpdir(), "aircon-"));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, "status.json");
  assert.equal((await aircon(remote, "aircon", "status", "export", "--path", file)).code, 0);
  assert.partialDeepStrictEqual(JSON.parse(await readFile(file, "utf-8")), { power: true });

  const relay = await startServer(context, program, { env: remote });
  const status = await aircon({ ...process.env, AIRCON_URL: relay.url }, "status");
  assert.partialDeepStrictEqual(JSON.parse(status.stdout), { power: true });
  assert.equal(await relay.interrupt(), 0);

  const proxy = await subscriptionProxy(context, server.url);
  const follower = spawn(program[0], [...program.slice(1), "follow"], { env: { ...process.env, AIRCON_URL: proxy.url }, stdio: ["ignore", "pipe", "inherit"] });
  const followed = new Promise<number | null>((resolve) => follower.on("close", resolve));
  const occurrence = firstLine(follower, follower.stdout, context);
  await proxy.started(1);
  assert.equal((await aircon(remote, "--off")).code, 0);
  assert.partialDeepStrictEqual(JSON.parse(await occurrence), { name: "aircon.status.changed", data: { power: false } });
  assert.equal(await server.interrupt(), 0);
  assert.equal(await followed, 0);
}

export async function assertTheFirstForwardedCallChecksTheServer(context: TestContext, program: readonly [string, ...string[]]): Promise<void> {
  const server = await startServer(context, program);
  const proxy = await subscriptionProxy(context, server.url);
  const aircon = (...args: string[]) => runCommand(context, program[0], [...program.slice(1), ...args], { ...process.env, AIRCON_URL: proxy.url });
  assert.equal((await aircon("--help")).code, 0);
  assert.deepEqual(proxy.requests, []);
  assert.equal((await aircon("aircon", "power", "set", "--on")).code, 0);
  assert.deepEqual(proxy.requests, ["GET /api/capabilities", "POST /api/capabilities/aircon.power.set"]);
  const power = await aircon("status", "--view", "power");
  assert.deepEqual([power.code, JSON.parse(power.stdout)], [0, true]);
  assert.equal(proxy.requests.filter((request) => request === "POST /api/capabilities/aircon.status.get").length, 1);
  const report = await aircon("report");
  const json = await aircon("report", "--json");
  assert.equal(report.code, 0);
  assert.deepEqual([json.code, JSON.parse(json.stdout)], [0, report.stdout]);
}

const MODES = ["cool", "heat", "dry", "fan", "auto"];
const FAN_SPEEDS = ["auto", "low", "medium", "high"];

export const READINGS = Array.from({ length: 24 }, (_, hour) => ({
  at: `2026-01-01T${String(hour).padStart(2, "0")}:00:00Z`,
  celsius: 20 + (hour % 6) / 2,
  mode: MODES[hour % MODES.length],
  fan: FAN_SPEEDS[hour % FAN_SPEEDS.length],
  alerts: [...(hour % 6 === 0 ? ["filter"] : []), ...(hour % 4 === 0 ? ["frost"] : [])],
  note: hour % 8 === 0 ? "defrost" : null,
}));

export async function assertReadingsPages(context: TestContext, program: readonly [string, ...string[]]): Promise<void> {
  const every = await runCommand(context, program[0], [...program.slice(1), "readings"]);
  assert.deepEqual([every.code, JSON.parse(every.stdout)], [0, { items: READINGS, nextCursor: null }]);
  const server = await startServer(context, program);
  const proxy = await subscriptionProxy(context, server.url);
  const capped = await runCommand(context, program[0], [...program.slice(1), "aircon", "readings", "list", "--limit", "13"], { ...process.env, AIRCON_URL: proxy.url });
  assert.deepEqual([capped.code, JSON.parse(capped.stdout)], [0, { items: READINGS.slice(0, 13), nextCursor: "13" }]);
  const page = "POST /api/capabilities/aircon.readings.list";
  assert.deepEqual(proxy.requests, ["GET /api/capabilities", page, page]);
}

export async function assertReadingsFilters(context: TestContext, program: readonly [string, ...string[]]): Promise<void> {
  const [cool, notAuto, eitherAlert, bothAlerts, noAlerts, defrost, noNote] = await Promise.all([
    runCommand(context, program[0], [...program.slice(1), "readings", "--where", "mode=cool"]),
    runCommand(context, program[0], [...program.slice(1), "readings", "--where", "fan!=auto"]),
    runCommand(context, program[0], [...program.slice(1), "readings", "--where", "alerts=filter,frost"]),
    runCommand(context, program[0], [...program.slice(1), "readings", "--where", "alerts=filter", "--where", "alerts=frost"]),
    runCommand(context, program[0], [...program.slice(1), "readings", "--where", "alerts!=filter,frost"]),
    runCommand(context, program[0], [...program.slice(1), "readings", "--where", "note=defrost"]),
    runCommand(context, program[0], [...program.slice(1), "readings", "--where", JSON.stringify([{ field: "note", op: "=", values: [null] }])]),
  ]);
  assert.deepEqual([cool.code, JSON.parse(cool.stdout)], [0, { items: READINGS.filter(({ mode }) => mode === "cool"), nextCursor: null }]);
  assert.deepEqual([notAuto.code, JSON.parse(notAuto.stdout)], [0, { items: READINGS.filter(({ fan }) => fan !== "auto"), nextCursor: null }]);
  assert.deepEqual([eitherAlert.code, JSON.parse(eitherAlert.stdout)], [0, { items: READINGS.filter(({ alerts }) => alerts.includes("filter") || alerts.includes("frost")), nextCursor: null }]);
  assert.deepEqual([bothAlerts.code, JSON.parse(bothAlerts.stdout)], [0, { items: READINGS.filter(({ alerts }) => alerts.includes("filter") && alerts.includes("frost")), nextCursor: null }]);
  assert.deepEqual([noAlerts.code, JSON.parse(noAlerts.stdout)], [0, { items: READINGS.filter(({ alerts }) => alerts.length === 0), nextCursor: null }]);
  assert.deepEqual([defrost.code, JSON.parse(defrost.stdout)], [0, { items: READINGS.filter(({ note }) => note === "defrost"), nextCursor: null }]);
  assert.deepEqual([noNote.code, JSON.parse(noNote.stdout)], [0, { items: READINGS.filter(({ note }) => note === null), nextCursor: null }]);
}

export function firstLine(child: ChildProcess, output: Readable, context: TestContext): Promise<string> {
  return firstLines(child, output, context, 1).then((lines) => lines.join(""));
}

export function firstLines(child: ChildProcess, output: Readable, context: TestContext, count: number): Promise<string[]> {
  context.after(() => child.kill());
  return new Promise((resolve, reject) => {
    let text = "";
    child.on("error", reject);
    child.on("close", (code) => reject(new Error(`The process ended with the code ${code} before it wrote a line: ${text}`)));
    output.setEncoding("utf-8").on("data", (chunk: string) => {
      text += chunk;
      const lines = text.split("\n", count + 1);
      if (lines.length > count) resolve(lines.slice(0, count));
    });
  });
}

/**
 * A proxy in front of the server at `url`, which records each request and counts the subscriptions that have started. The HTTP surface answers a
 * subscription with the status 200 only when it has started (spec/surfaces/http.md).
 */
export async function subscriptionProxy(
  context: TestContext,
  url: string,
): Promise<{ readonly url: string; readonly requests: readonly string[]; readonly started: (count: number) => Promise<void> }> {
  const target = new URL(url);
  const requests: string[] = [];
  let started = 0;
  const waiting = new Set<() => void>();
  const proxy = createServer((incoming, outgoing) => {
    requests.push(`${incoming.method} ${incoming.url}`);
    const forwarded = request(
      { host: target.hostname, port: target.port, method: incoming.method, path: incoming.url, headers: { ...incoming.headers, host: target.host } },
      (answer) => {
        outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
        outgoing.flushHeaders();
        if (incoming.method === "POST" && incoming.url?.includes("/events/") === true && answer.statusCode === 200) {
          started += 1;
          waiting.forEach((check) => check());
        }
        answer.pipe(outgoing);
        answer.on("error", () => outgoing.destroy());
      },
    );
    forwarded.on("error", () => outgoing.destroy());
    outgoing.on("close", () => forwarded.destroy());
    incoming.pipe(forwarded);
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  context.after(() => {
    proxy.closeAllConnections();
    proxy.close();
  });
  const address = proxy.address();
  if (address === null || typeof address === "string") throw new Error("The proxy has no port.");
  return {
    url: `http://127.0.0.1:${address.port}${target.pathname}`,
    requests,
    started: (count) =>
      new Promise((resolve) => {
        const check = () => {
          if (started < count) return;
          waiting.delete(check);
          resolve();
        };
        waiting.add(check);
        check();
      }),
  };
}

export function testTlsCertificate(): { readonly cert: string; readonly key: string } {
  return selfSignedCertificate("aircon-tls-");
}

export async function assertHttp2StatusPower(url: string, cert: string, expectedPower: boolean): Promise<void> {
  const client = http2Connect(url, { ca: cert, servername: "localhost", minVersion: "TLSv1.3" });
  try {
    const res = await new Promise<{ readonly status: number; readonly alpn: string | false | null; readonly body: string }>((resolve, reject) => {
      client.once("error", reject);
      const req = client.request({ ":method": "POST", ":path": "/api/capabilities/aircon.status.get", "content-type": "application/json" });
      let status = 0;
      const chunks: Buffer[] = [];
      req.on("response", (headers) => { status = Number(headers[":status"] ?? 0); });
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("error", reject);
      req.on("end", () => {
        const alpn = client.socket instanceof TLSSocket ? client.socket.alpnProtocol : null;
        resolve({ status, alpn, body: Buffer.concat(chunks).toString("utf8") });
      });
      req.end("{}");
    });
    assert.equal(res.status, 200);
    assert.equal(res.alpn, "h2");
    assert.partialDeepStrictEqual(JSON.parse(res.body), { value: { power: expectedPower } });
  } finally {
    client.close();
  }
}
