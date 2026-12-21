import assert from "node:assert/strict";
import { test } from "node:test";

import { check, fixture as conformanceFixture } from "@acid-cat/toolkit";
import { isJsonObject } from "@acid-cat/spec-ts";
import { z } from "zod";

import { AVAILABLE, catalogOf, cliAlias, cliAliasDefault, cliFailureFormat, cliFormat, createSession, defineApp, defineCapability, fail, httpHandler, installWebMcp, mcpHandler, ok, renderCatalog, runCli } from "../src/index.ts";
import type { App, CliAlias, CliOptions, ModelContextTool } from "../src/index.ts";
import { Holds, options, readJson, Starts, Switch, toJsonSchema, Watchers } from "./fixture.ts";
import { fixture } from "./fixture-skills.ts";
import type { Context } from "./fixture.ts";
import { until } from "../../../test-support/until.ts";

const SCHEMA_MEMBERS = new Set(["input", "output", "failures", "state", "payload"]);

function withoutSchemas(catalog: unknown): unknown {
  if (!isJsonObject(catalog)) return catalog;
  const items = (member: unknown) =>
    isJsonObject(member) ? Object.fromEntries(Object.entries(member).map(([id, item]) => [id, isJsonObject(item) ? Object.fromEntries(Object.entries(item).filter(([key]) => !SCHEMA_MEMBERS.has(key))) : item])) : member;
  return { ...catalog, $defs: Object.keys(isJsonObject(catalog["$defs"]) ? catalog["$defs"] : {}), capabilities: items(catalog["capabilities"]), events: items(catalog["events"]) };
}

test("the application writes a catalog that conforms, with the members of the conformance fixture", () => {
  const text = renderCatalog(fixture, { toJsonSchema });
  const catalog: unknown = JSON.parse(text);
  assert.deepEqual(check(catalog, text), { errors: [], warnings: [] });
  assert.deepEqual(withoutSchemas(catalog), withoutSchemas(conformanceFixture));
  assert.deepEqual(catalogOf(fixture, { toJsonSchema }).capabilities["fixture.note"]?.input, { description: "The note.", $ref: "#/$defs/Note" });
});

test("an input that is a union of objects is an object schema, and the catalog conforms", () => {
  const ById = z.object({ id: z.number().int() }).meta({ id: "ById" });
  const app = defineApp({
    targets: { mcp: { surfaces: ["mcp"] } },
    capabilities: [
      defineCapability({
        id: "probe.find",
        description: "Find a record by name or by id.",
        audience: ["mcp"],
        input: z.union([z.object({ name: z.string() }), ById]),
        run: () => ok(null),
      }),
    ],
  });
  const text = renderCatalog(app, { toJsonSchema });
  assert.deepEqual(check(JSON.parse(text), text), { errors: [], warnings: [] });
  assert.equal(catalogOf(app, { toJsonSchema }).capabilities["probe.find"]?.input?.type, "object");
});

test("a call of a capability that finishes after a cancellation, cancelled through a handle, ends with the outcome of the capability", async () => {
  let serving = () => {};
  const serve = defineCapability({
    id: "probe.serve",
    description: "Serve until the call is cancelled, then close.",
    audience: ["typescript"],
    finishAfterCancel: true,
    output: z.object({ closed: z.boolean() }),
    run: async (_input, { signal }) => {
      serving();
      if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve));
      return ok({ closed: true });
    },
  });
  await using session = createSession(defineApp({ targets: { typescript: { surfaces: ["typescript"] } }, capabilities: [serve] }), { target: "typescript", toJsonSchema, context: {} });
  const cancelled = async (call: (signal: AbortSignal) => Promise<unknown>) => {
    const started = new Promise<void>((resolve) => (serving = resolve));
    const controller = new AbortController();
    const result = call(controller.signal);
    await started;
    controller.abort();
    return result;
  };
  assert.deepEqual(await cancelled((signal) => session.handle(serve).execute({}, { signal })), { ok: true, value: { closed: true } });
  assert.deepEqual(await cancelled((signal) => session.handles.get(serve.id)?.invokeExternal({}, { signal }) ?? assert.fail("there is a handle")), { ok: true, value: { closed: true } });
});

test("an input schema that throws is internal, with no internal data, and the call does not reject", async () => {
  const defects: string[] = [];
  const app = defineApp({
    targets: { mcp: { surfaces: ["mcp"] } },
    capabilities: [
      defineCapability({
        id: "probe.throws",
        description: "The input schema throws.",
        audience: ["mcp"],
        input: z.object({ n: z.number() }).refine(() => {
          throw new Error("secret");
        }),
        run: () => ok(null),
      }),
    ],
  });
  await using session = createSession(app, { target: "mcp", toJsonSchema, context: {}, onDefect: (id) => defects.push(id) });
  assert.deepEqual(await session.invoke("probe.throws", { n: 1 }), { kind: "internal", message: "The capability failed." });
  assert.deepEqual(defects, ["probe.throws"]);
});

test("an abort during input validation cancels the call, and the provider does not run", async () => {
  let runs = 0;
  let validationStarted = () => {};
  const started = new Promise<void>((resolve) => (validationStarted = resolve));
  let finishValidation = () => {};
  const finished = new Promise<void>((resolve) => (finishValidation = resolve));
  const app = defineApp({
    targets: { mcp: { surfaces: ["mcp"] } },
    capabilities: [
      defineCapability({
        id: "probe.slow",
        description: "The input schema waits.",
        audience: ["mcp"],
        input: z.object({}).refine(async () => {
          validationStarted();
          await finished;
          return true;
        }),
        run: () => {
          runs += 1;
          return ok(null);
        },
      }),
    ],
  });
  await using session = createSession(app, { target: "mcp", toJsonSchema, context: {} });
  const controller = new AbortController();
  const call = session.invoke("probe.slow", {}, { signal: controller.signal });
  await started;
  controller.abort();
  finishValidation();
  assert.deepEqual(await call, { kind: "cancelled", message: "The call was cancelled." });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(runs, 0);
});

test("an abort while the session reads the availability cancels the call", async () => {
  const controller = new AbortController();
  let abortedInRun: boolean | undefined;
  const app = defineApp({
    targets: { mcp: { surfaces: ["mcp"] } },
    capabilities: [
      defineCapability({
        id: "probe.aborts",
        description: "Reading the availability aborts the call.",
        audience: ["mcp"],
        availability: () => ({
          getSnapshot: () => {
            controller.abort();
            return AVAILABLE;
          },
          subscribe: () => ({ unsubscribe() {} }),
        }),
        run: (_input, { signal }) => {
          abortedInRun = signal.aborted;
          return ok(null);
        },
      }),
    ],
  });
  await using session = createSession(app, { target: "mcp", toJsonSchema, context: {} });
  assert.deepEqual(await session.invoke("probe.aborts", {}, { signal: controller.signal }), { kind: "cancelled", message: "The call was cancelled." });
  assert.notEqual(abortedInRun, false);
});

test("a session subscribes to the availabilities only while it has listeners", async () => {
  const context = options();
  const switcher = context.context.switch;
  const session = createSession(fixture, { target: "app", ...context });
  assert.equal(switcher.subscribers, 0);

  let changes = 0;
  const first = session.onChange(() => (changes += 1));
  const second = session.onChange(() => undefined);
  assert.equal(switcher.subscribers, 1);
  switcher.set(false);
  assert.equal(changes, 1);
  first.unsubscribe();
  assert.equal(switcher.subscribers, 1);
  second.unsubscribe();
  assert.equal(switcher.subscribers, 0);

  const toggle = session.handles.get("fixture.toggle");
  assert.ok(toggle !== undefined);
  const handle = toggle.availability.subscribe(() => undefined);
  assert.equal(switcher.subscribers, 1);
  handle.unsubscribe();
  assert.equal(switcher.subscribers, 0);

  session.onChange(() => undefined);
  assert.equal(switcher.subscribers, 1);
  await session.dispose();
  assert.equal(switcher.subscribers, 0);
  session.onChange(() => undefined);
  assert.equal(switcher.subscribers, 0);
});

test("MCP gives the instructions of the options", async () => {
  const discover = async (instructions: string) => {
    const handler = mcpHandler(fixture, { name: "fixture", version: "0.0.0", allowedOrigins: [], instructions, ...options() });
    const response = await handler(
      new Request("https://fixture.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", "mcp-method": "server/discover", "mcp-protocol-version": "2026-07-28" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } }),
      }),
    );
    return (await readJson(response, z.object({ result: z.object({ instructions: z.string().optional() }) }))).result.instructions;
  };
  assert.equal(await discover("Use fixture.echo to test the server."), "Use fixture.echo to test the server.");
});

test("HTTP: a body that is not JSON is invalid-input only after cancelled, unknown-capability and unavailable", async () => {
  const context = options();
  const handler = httpHandler(fixture, { allowedOrigins: [], base: "/api", ...context });
  const post = (id: string, signal?: AbortSignal) =>
    handler(new Request(`https://fixture.example/api/capabilities/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{not json", ...(signal === undefined ? {} : { signal }) }));
  const kind = async (response: Response) => (await readJson(response, z.object({ kind: z.string() }))).kind;
  const invalid = await post("fixture.echo");
  assert.equal(invalid.status, 422);
  assert.equal(await kind(invalid), "invalid-input");
  const unknown = await post("fixture.hidden");
  assert.equal(unknown.status, 404);
  assert.equal(await kind(unknown), "unknown-capability");
  assert.equal(await kind(await post("%E0")), "unknown-capability");
  context.context.switch.set(false);
  const unavailable = await post("fixture.toggle");
  assert.equal(unavailable.status, 503);
  assert.equal(await kind(unavailable), "unavailable");
  assert.equal(await kind(await post("fixture.hidden", AbortSignal.abort())), "cancelled");
});

test("HTTP: a path that is not under base is an unknown route", async () => {
  const handler = httpHandler(fixture, { allowedOrigins: [], base: "/api", ...options() });
  assert.equal((await handler(new Request("https://fixture.example/api/capabilities"))).status, 200);
  for (const path of ["/zzz/capabilities", "/apix/capabilities", "/zzz/catalog", "/zzz/events"]) {
    assert.equal((await handler(new Request(`https://fixture.example${path}`))).status, 404, path);
  }
  const call = await handler(new Request("https://fixture.example/zzz/capabilities/fixture.echo", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }));
  assert.equal(call.status, 404);
});

function countedContexts() {
  const counts = { created: 0, released: 0 };
  const createContext = (): Context & AsyncDisposable => {
    counts.created += 1;
    return { switch: new Switch(), holds: new Holds(), watchers: new Watchers(), starts: new Starts(), [Symbol.asyncDispose]: async () => void (counts.released += 1) };
  };
  return { counts, createContext };
}

test("with createContext, each MCP request that passes the screening has its own context", async () => {
  const { counts, createContext } = countedContexts();
  const handler = mcpHandler(fixture, { name: "fixture", version: "0.0.0", allowedOrigins: [], toJsonSchema, createContext });
  const rpc = (method: string, params: Record<string, unknown> = {}, extra: Record<string, string> = {}) =>
    handler(
      new Request("https://fixture.example/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "mcp-method": method,
          "mcp-protocol-version": "2026-07-28",
          ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
          ...extra,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } }),
      }),
    );
  await rpc("tools/call", { name: "fixture_switch_set", arguments: { on: false } }, { "mcp-param-on": "false" });
  const { result } = await readJson(await rpc("tools/list"), z.object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) }));
  assert.ok(result.tools.some((tool) => tool.name === "fixture_toggle"));
  assert.deepEqual(counts, { created: 2, released: 2 });

  assert.equal((await handler(new Request("https://fixture.example/mcp"))).status, 405);
  const tooLarge = new Request("https://fixture.example/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: "x".repeat(1_048_577) });
  assert.equal((await handler(tooLarge)).status, 413);
  assert.deepEqual(counts, { created: 2, released: 2 });
});

test("with createContext, each HTTP request that passes the screening has its own context", async () => {
  const { counts, createContext } = countedContexts();
  const handler = httpHandler(fixture, { allowedOrigins: [], base: "/api", toJsonSchema, createContext });
  const set = await handler(
    new Request("https://fixture.example/api/capabilities/fixture.switch.set", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on: false }) }),
  );
  assert.equal(set.status, 200);
  const list = await readJson(await handler(new Request("https://fixture.example/api/capabilities")), z.array(z.object({ id: z.string(), available: z.boolean() })));
  assert.equal(list.find((entry) => entry.id === "fixture.toggle")?.available, true);
  assert.deepEqual(counts, { created: 2, released: 2 });

  assert.equal((await handler(new Request("https://fixture.example/api/capabilities", { method: "PUT" }))).status, 405);
  const tooLarge = new Request("https://fixture.example/api/capabilities/fixture.echo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "x".repeat(1_048_577),
  });
  assert.equal((await handler(tooLarge)).status, 413);
  assert.deepEqual(counts, { created: 2, released: 2 });
});

async function commandLine<C>(app: App<C>, cliOptions: CliOptions<C>, ...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(app, cliOptions, args, { stdout: (text) => out.push(text), stderr: (text) => err.push(text) });
  return { code, stdout: out.join("\n"), stderr: err.join("\n") };
}

test("the command line calls a page output once for each page that --limit needs, and a failure on a page is the outcome", async () => {
  const limits: unknown[] = [];
  const app = defineApp({
    targets: { cli: { surfaces: ["cli"] } },
    capabilities: [
      defineCapability({
        id: "probe.numbers",
        description: "List the numbers from 1, with no end.",
        audience: ["cli"],
        input: z.object({ limit: z.number().int().min(1).max(10).optional(), cursor: z.string().optional(), refuse: z.string().optional() }),
        output: z.object({ items: z.array(z.number()), nextCursor: z.string().nullable() }),
        failures: { Busy: z.object({ _tag: z.literal("Busy") }) },
        run: ({ limit = 10, cursor = "0", refuse }) => {
          limits.push(limit);
          if (cursor === refuse) return fail({ _tag: "Busy" });
          const last = Number(cursor) + limit;
          return ok({ items: Array.from({ length: limit }, (_, index) => last - limit + index + 1), nextCursor: String(last) });
        },
      }),
    ],
  });
  const run = (...args: string[]) => commandLine(app, { name: "numbers", version: "0.0.0", context: undefined, toJsonSchema }, "probe", "numbers", ...args);
  const capped = await run("--limit", "25");
  assert.deepEqual(limits, [10, 10, 5]);
  assert.deepEqual(JSON.parse(capped.stdout), { items: Array.from({ length: 25 }, (_, index) => index + 1), nextCursor: "25" });
  const refused = await run("--limit", "25", "--refuse", "10");
  assert.deepEqual({ code: refused.code, stdout: refused.stdout }, { code: 1, stdout: JSON.stringify({ _tag: "Busy" }) });
});

test("_call with input that is not JSON gives unavailable before invalid-input", async () => {
  const context = options();
  context.context.switch.set(false);
  const run = (...args: string[]) => commandLine(fixture, { name: "fixture", version: "0.0.0", ...context }, ...args);
  assert.equal((await run("_call", "fixture.toggle", "{bad")).code, 4);
  assert.equal((await run("_call", "fixture.echo", "{bad")).code, 3);
});

test("a repeated flag with a $ref enum item parses its value and shows the enum in usage", async () => {
  const Day = z.enum(["mon", "tue"]).meta({ id: "Day" });
  const app = defineApp({
    targets: { cli: { surfaces: ["cli"] } },
    capabilities: [
      defineCapability({
        id: "probe.plan",
        description: "Return the days and the hours.",
        audience: ["cli"],
        input: z.object({ days: z.array(Day), hours: z.array(z.number().int()).optional() }),
        output: z.object({ days: z.array(Day), hours: z.array(z.number().int()).optional() }),
        run: (input) => ok(input),
      }),
    ],
  });
  const run = (...args: string[]) => commandLine(app, { name: "probe", version: "0.0.0", context: undefined, toJsonSchema }, ...args);
  assert.deepEqual(JSON.parse((await run("probe", "plan", "--days", "mon")).stdout), { days: ["mon"] });
  assert.match((await run("_list")).stdout, /"usage":"probe probe plan --days <mon\|tue>\.\.\. \[--hours <integer>\.\.\.\]"/);
});

test("the help gives the description of the options, else the description of the application, else its title", async () => {
  const firstLine = async (app: App<Context>, description?: string) =>
    (await commandLine(app, { name: "fixture", version: "0.0.0", ...options(), description }, "--help")).stdout.split("\n")[0];
  assert.equal(await firstLine(fixture, "Own."), "Own.");
  assert.equal(await firstLine(fixture), fixture.description);
  assert.equal(await firstLine({ ...fixture, description: undefined }), fixture.title);
});

test("the path of a capability can start with the word of a generic command without its _", async () => {
  const watchCapability = defineApp({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [defineCapability({ id: "watch.start", description: "Start.", audience: ["cli"], run: () => ok(null) })] });
  assert.equal((await commandLine(watchCapability, { name: "probe", version: "0.0.0", ...options() }, "watch", "start")).code, 0);
});

test("the help lists the aliases concisely, and only the name of a flag alias selects it", async () => {
  const run = (...args: string[]) => commandLine(fixture, { name: "fixture", version: "0.0.0", ...options() }, ...args);
  assert.match((await run("--help")).stdout, /\nAliases:\n {2}--hello\n {2}broken-ticks \[flags\]\n {2}check <path> \[flags\]\n {2}echoes '<json>' \[--cursor <string>\] \[--max-age-ms <integer>\]\n {2}fixed-note \[flags\]\n {2}fixture \[flags\]\n {2}flagsets --endpoint <string> \[flags\]\n {2}flagsets-fixed \[flags\]\n {2}fmt <items>\.\.\.\n {2}format <text> \[flags\]\n {2}held-keys\n {2}list --count <integer> \[flags\]\n {2}notes '<json>'\n {2}notes add --text <string> \[flags\]\n {2}notes loud --text <string>\n {2}page <text>\n {2}pages --count <integer> \[flags\]\n {2}pick <fast\|slow> \[<label>\] \[flags\]\n {2}quick \[flags\]\n {2}raw '<json>'\n {2}read <text> \[flags\]\n {2}release --key <string>\n {2}review \[<label>\] \[flags\]\n {2}review record <text>\n {2}say --text <string>\n {2}shout hello\n {2}steps \[<steps>\.\.\.\] \[flags\]\n {2}ticks \[flags\]\n {2}ticks-to <count> \[flags\]$/);
  assert.equal((await run("alias --hello")).code, 2);
  assert.equal((await run("--hello", "--text", "x")).code, 3);
});

test("a flag is a property of the input itself, not a name that every object inherits", async () => {
  const calls: unknown[] = [];
  const Name = z.object({ constructor: z.string(), text: z.string().optional() });
  const app = defineApp<Context>({
    targets: { cli: { surfaces: ["cli"], options: { cli: { aliases: { go: { capability: "probe.name", input: { constructor: "fixed" } } } } } } },
    capabilities: [
      defineCapability({
        id: "probe.name",
        description: "Echo.",
        audience: ["cli"],
        input: Name,
        output: Name,
        run: (input) => {
          calls.push(input);
          return ok(input);
        },
      }),
    ],
  });
  const run = (...args: string[]) => commandLine(app, { name: "probe", version: "0.0.0", ...options() }, ...args);
  assert.deepEqual(JSON.parse((await run("go")).stdout), { constructor: "fixed" });
  assert.equal((await run("go", "--constructor", '"changed"')).code, 3);
  assert.equal((await run("go", "--toString", "x")).code, 3);
  assert.equal((await run("probe", "name", "--constructor", "own", "--toString", "x")).code, 3);
  assert.equal((await run("probe", "name", "--text", "no constructor")).code, 3);
  assert.deepEqual(calls, [{ constructor: "fixed" }]);
});

test("the command line stops when it starts if an alias breaks a rule", async () => {
  const app = (aliases: { readonly [name: string]: unknown }) =>
    defineApp<Context>({
      targets: { cli: { surfaces: ["cli"], options: { cli: { aliases } } } },
      capabilities: [defineCapability({ id: "probe.ping", description: "Ping.", audience: ["cli"], run: () => ok(null) })],
    });
  const run = (aliases: { readonly [name: string]: unknown }) => commandLine(app(aliases), { name: "probe", version: "0.0.0", ...options() }, "_list");
  await assert.rejects(run({ "--help": { capability: "probe.ping" } }), /the alias --help has the name of a flag/);
  await assert.rejects(run({ "probe ping": { capability: "probe.ping" } }), /the alias probe ping has the path of the command of a capability/);
  await assert.rejects(run({ gone: { capability: "probe.gone" } }), /the alias gone refers to probe.gone/);
  assert.equal((await run({ ping: { capability: "probe.ping" } })).code, 0);
  assert.equal((await run({ probe: { capability: "probe.ping" } })).code, 0);
});

test("cliAlias writes options.cli, with one default command alias at most", () => {
  const ping = defineCapability({ id: "probe.ping", description: "Ping.", audience: ["cli"], run: () => ok(null) });
  const write = (aliases: Record<string, CliAlias>) =>
    catalogOf(defineApp({ targets: { cli: { surfaces: ["cli"], cli: { aliases } } }, capabilities: [ping] }), { toJsonSchema }).targets.cli?.options;
  assert.deepEqual(write({ ping: cliAliasDefault(ping), "--ping": cliAlias(ping) }), {
    cli: { aliases: { ping: { capability: "probe.ping" }, "--ping": { capability: "probe.ping" } }, default: "ping" },
  });
  assert.throws(() => write({ ping: cliAliasDefault(ping), pong: cliAliasDefault(ping) }), /the aliases ping, pong are all default aliases/);
  assert.throws(() => write({ "--ping": cliAliasDefault(ping) }), /the default alias --ping is a flag alias/);
});

test("the command line stops when it starts if the path of a capability is the start of the path of another", async () => {
  const probe = (id: string) => defineCapability({ id, description: "A probe.", audience: ["cli"], run: () => ok(null) });
  const app = (...ids: string[]) => defineApp<Context>({ targets: { cli: { surfaces: ["cli"] } }, capabilities: ids.map(probe) });
  const run = (...ids: string[]) => commandLine(app(...ids), { name: "probe", version: "0.0.0", ...options() }, "_list");
  await assert.rejects(run("aircon.status", "aircon.status.get"), {
    message: "The command aircon status is also the start of the command aircon status get. A shared prefix only contains other commands.",
  });
  await assert.rejects(run("aircon.status.get", "aircon.status"), /The command aircon status is also the start of the command aircon status get\./);
  assert.equal((await run("aircon.status.get", "aircon.statuses", "aircon.power.set")).code, 0);
});

test("the command line stops when it starts if a flag set is invalid or collides with an output flag", async () => {
  const cap = defineCapability({
    id: "probe.run",
    description: "Run.",
    audience: ["cli"],
    input: z.object({ webhook: z.object({ cert: z.string() }).optional() }),
    run: () => ok(null),
  });
  const makeApp = (flagSets: Record<string, Record<string, { readonly primary?: string }>>) =>
    defineApp<Context>({ targets: { cli: { surfaces: ["cli"], cli: { flagSets } } }, capabilities: [cap] });
  await assert.rejects(
    commandLine(makeApp({ "probe.missing": { webhook: {} } }), { name: "probe", version: "0.0.0", ...options() }, "_list"),
    /not a capability/,
  );
  await assert.rejects(
    commandLine(makeApp({ "probe.run": { webhook: {} } }), { name: "probe", version: "0.0.0", ...options(), output: { flags: [{ names: ["--webhook-cert"], form: "json" }] } }, "_list"),
    /--webhook-cert/,
  );
});

test("WebMCP: a failed update keeps the last tools, and retry registers them again", async (t) => {
  const tools = new Map<string, ModelContextTool>();
  const refuse = new Set<string>();
  const host = {
    registerTool(tool: ModelContextTool, { signal }: { signal: AbortSignal }) {
      if (refuse.has(tool.name)) return Promise.reject(new Error(`refused ${tool.name}`));
      tools.set(tool.name, tool);
      signal.addEventListener("abort", () => tools.delete(tool.name));
      return undefined;
    },
  };
  const context = options();
  const session = createSession(fixture, { target: "app", ...context });
  const installed = installWebMcp(session, { host });
  assert.ok(installed !== undefined);
  const phase = () => installed.status.getSnapshot().phase;
  await until(t, phase, (seen) => seen === "ready");
  assert.ok(tools.has("fixture.hidden"));

  context.context.switch.set(false);
  await until(t, () => !tools.has("fixture.toggle"));

  refuse.add("fixture.toggle");
  context.context.switch.set(true);
  await until(t, phase, (seen) => seen === "failed");
  assert.ok(tools.has("fixture.echo"));

  refuse.clear();
  installed.retry();
  await until(t, () => tools.has("fixture.toggle"));
  assert.equal(phase(), "ready");

  const toggle = tools.get("fixture.toggle");
  const hold = tools.get("fixture.hold");
  assert.ok(toggle !== undefined && hold !== undefined);
  context.context.switch.set(false);
  assert.deepEqual(await toggle.execute({}), { kind: "unavailable", message: "The switch is off." });
  const closing = hold.execute({ key: "closing" });
  await installed.dispose();
  assert.deepEqual(await closing, { kind: "cancelled", message: "The call was cancelled." });
  assert.equal(tools.size, 0);
  assert.equal(installed.status.getSnapshot().phase, "disposed");
  assert.equal(installWebMcp(session), undefined);
});

test("flagCase exact keeps verbatim names while kebab converts camelCase/snake_case and rejects non-canonical spellings", async () => {
  const Input = z.object({ retryAfterSeconds: z.number().int().optional(), snake_case: z.string().optional() });
  const cap = defineCapability({ id: "probe.ping", description: "Ping.", audience: ["cli"], input: Input, output: Input, run: (input) => ok(input) });
  const exactApp = defineApp({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [cap] });
  const exactRes = await commandLine(exactApp, { name: "probe", version: "0.0.0", context: undefined, toJsonSchema }, "probe", "ping", "--retryAfterSeconds", "5", "--snake_case", "ok");
  assert.deepEqual([exactRes.code, JSON.parse(exactRes.stdout)], [0, { retryAfterSeconds: 5, snake_case: "ok" }]);

  const kebabApp = defineApp({ targets: { cli: { surfaces: ["cli"], cli: { flagCase: "kebab" } } }, capabilities: [cap] });
  const kebabRes = await commandLine(kebabApp, { name: "probe", version: "0.0.0", context: undefined, toJsonSchema }, "probe", "ping", "--retry-after-seconds", "5", "--snake-case", "ok");
  assert.deepEqual([kebabRes.code, JSON.parse(kebabRes.stdout)], [0, { retryAfterSeconds: 5, snake_case: "ok" }]);
  const rejected = await commandLine(kebabApp, { name: "probe", version: "0.0.0", context: undefined, toJsonSchema }, "probe", "ping", "--retryAfterSeconds", "5");
  assert.deepEqual([rejected.code, rejected.stdout], [3, ""]);
});

test("cliFailureFormat shares failure formatting across capabilities, respects overrides, and validates startup errors", async () => {
  const Offline = z.object({ since: z.string().optional() });
  const first = defineCapability({ id: "probe.first", description: "First.", audience: ["cli"], failures: { Offline }, run: () => fail({ _tag: "Offline", since: "10:00" }) });
  const second = defineCapability({ id: "probe.second", description: "Second.", audience: ["cli"], failures: { Offline }, run: () => fail({ _tag: "Offline", since: "11:00" }) });
  const app = defineApp({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [first, second] });
  const shared = cliFailureFormat("Offline", Offline, ({ since }) => `shared-offline ${since ?? ""}`);
  const runHuman = (formats: NonNullable<CliOptions<undefined>["output"]>["formats"], ...args: string[]) =>
    commandLine(app, { name: "probe", version: "0.0.0", context: undefined, toJsonSchema, output: { flags: [{ names: ["--human"], form: "human" }], formats } }, "--human", ...args);

  const formats = [shared, cliFormat(second, { failures: { Offline: ({ since }) => `override-offline ${since ?? ""}` } })];
  const r1 = await runHuman(formats, "probe", "first");
  assert.deepEqual([r1.code, r1.stdout], [1, "shared-offline 10:00"]);
  const r2 = await runHuman(formats, "probe", "second");
  assert.deepEqual([r2.code, r2.stdout], [1, "override-offline 11:00"]);

  await assert.rejects(runHuman([shared, shared], "probe", "first"), /Two failure formats are for Offline/);
  await assert.rejects(runHuman([cliFailureFormat("Unused", () => "unused")], "probe", "first"), /failure Unused.*not in the target/);
});
