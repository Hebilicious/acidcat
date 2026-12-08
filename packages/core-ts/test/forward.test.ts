import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { isJsonObject } from "@acid-cat/spec-ts";
import { z } from "zod";

import {
  CallFailureError,
  callFailure,
  createSession,
  defineApp,
  defineCapability,
  defineEvent,
  fail,
  forwardCapability,
  forwardEvent,
  forwardRest,
  httpClient,
  httpHandler,
  lazyProvider,
  lazyProviderWith,
  mcpHandler,
  ok,
  runCli,
  runMcpStdio,
  unavailable,
} from "../src/index.ts";
import type { AnyCapability, AnyEventDefinition, App, CallFailure, Provider, ProviderCall, Result } from "../src/index.ts";
import { serve } from "../src/node.ts";
import { fixture, options, toJsonSchema } from "./fixture.ts";
import { mcpHeaders } from "./mcp-headers.ts";

const parse = (text: string): unknown => JSON.parse(text);

const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };

async function cli(app: App, args: readonly string[]) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(app, { name: "program", version: "0.0.0", context: {}, toJsonSchema }, args, { stdout: (text) => stdout.push(text), stderr: (text) => stderr.push(text) });
  return { code, stdout, stderr };
}

async function mcpStdioCall(app: App, name: string, args: object): Promise<unknown> {
  const { promise: answer, resolve } = Promise.withResolvers<unknown>();
  async function* input() {
    yield `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: META } })}\n`;
    await answer;
  }
  await runMcpStdio(app, { name: "program", version: "0.0.0", target: "cli", context: {}, toJsonSchema }, { input: input(), write: (text) => resolve(JSON.parse(text)) });
  return answer;
}

const pump = defineApp({
  targets: { cli: { surfaces: ["cli", "mcp", "http"] } },
  capabilities: [defineCapability({ id: "pump.start", description: "Start the pump.", audience: ["cli"], run: () => callFailure("unavailable", "The pump is starting.") })],
  events: [
    defineEvent({
      id: "pump.levels",
      description: "The level of the pump changed.",
      audience: ["cli"],
      input: z.object({ refuse: z.boolean().optional() }),
      payload: z.object({ level: z.number() }),
      subscribe({ refuse }) {
        if (refuse === true) return callFailure("unavailable", "The pump is off.");
        return (async function* () {
          yield* [];
          throw new CallFailureError(callFailure("unavailable", "The pump is off."));
        })();
      },
    }),
  ],
});

describe("a handler that ends with a call failure", () => {
  test("gives its kind and its message to the command line, MCP and HTTP", async () => {
    const run = await cli(pump, ["pump", "start"]);
    assert.equal(run.code, 4);
    assert.deepEqual(run.stderr.map(parse), [{ kind: "unavailable", message: "The pump is starting." }]);

    const mcp = mcpHandler(pump, { name: "pump", version: "0.0.0", allowedOrigins: [], target: "cli", context: {}, toJsonSchema });
    const params = { name: "pump.start", arguments: {}, _meta: META };
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params });
    const answer = await mcp(new Request("https://pump.example/mcp", { method: "POST", headers: { "Content-Type": "application/json", "MCP-Protocol-Version": "2026-07-28", ...mcpHeaders("tools/call", params) }, body }));
    assert.partialDeepStrictEqual(await answer.json(), { result: { isError: true, content: [{ type: "text", text: JSON.stringify({ kind: "unavailable", message: "The pump is starting." }) }] } });

    const http = httpHandler(pump, { allowedOrigins: [], target: "cli", context: {}, toJsonSchema });
    const called = await http(new Request("https://pump.example/capabilities/pump.start", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }));
    assert.equal(called.status, 503);
    assert.deepEqual(await called.json(), { kind: "unavailable", message: "The pump is starting." });
  });

  test("refuses a subscription at its start with its kind, and ends a stream that fails with internal", async () => {
    const http = httpHandler(pump, { allowedOrigins: [], target: "cli", context: {}, toJsonSchema });
    const watch = async (input: { readonly refuse?: true }) => {
      const run = await cli(pump, ["watch", "pump.levels", ...(input.refuse === true ? ["--refuse"] : [])]);
      const answer = await http(new Request("https://pump.example/events/pump.levels", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }));
      return [run.code, run.stderr, answer.status, await answer.text()];
    };
    const refused = JSON.stringify({ kind: "unavailable", message: "The pump is off." });
    const failed = JSON.stringify({ kind: "internal", message: "The pump is off." });
    assert.deepEqual(await watch({ refuse: true }), [4, [refused], 503, refused]);
    assert.deepEqual(await watch({}), [5, [failed], 200, `event: error\ndata: ${failed}\n\n`]);

    const mcp = mcpHandler(pump, { name: "pump", version: "0.0.0", allowedOrigins: [], target: "cli", context: {}, toJsonSchema });
    const params = { name: "pump.levels", arguments: { refuse: true }, _meta: META };
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "events/stream", params });
    const answer = await mcp(new Request("https://pump.example/mcp", { method: "POST", headers: { "Content-Type": "application/json", "MCP-Protocol-Version": "2026-07-28", ...mcpHeaders("events/stream", params) }, body }));
    assert.deepEqual(await answer.json(), { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "The pump is off.", data: { kind: "unavailable" } } });
  });
});

const declared = ({ id, description, audience, input, output, failures }: AnyCapability<never>) => ({ id, description, audience, input, output, failures });

const fixtureCapability = (id: string): AnyCapability<never> => {
  const found = fixture.capabilities.find((capability) => capability.id === id);
  if (found === undefined) throw new Error(`The fixture has no capability ${id}.`);
  return found;
};

const ticks = (): AnyEventDefinition<never> => {
  const found = fixture.events?.find((event) => event.id === "fixture.ticks");
  if (found === undefined) throw new Error("The fixture has no event fixture.ticks.");
  return found;
};

const localGate = () => ({ getSnapshot: () => unavailable("local gate"), subscribe: () => ({ unsubscribe: () => undefined }) });

function forwarding(provider: Provider): App {
  const to = () => provider;
  const { id, description, audience, input } = ticks();
  return defineApp({
    targets: { cli: { surfaces: ["cli", "mcp"] } },
    capabilities: [
      forwardCapability({ ...declared(fixtureCapability("fixture.echo")), availability: localGate }, to),
      forwardCapability(declared(fixtureCapability("fixture.refuse")), to),
      forwardCapability(declared(fixtureCapability("fixture.crash")), to),
      forwardCapability(declared(fixtureCapability("fixture.toggle")), to),
      forwardCapability({ ...declared(fixtureCapability("fixture.switch.set")), input: z.record(z.string(), z.unknown()) }, to),
      forwardCapability({ ...declared(fixtureCapability("fixture.hidden")), audience: ["cli"] }, to),
    ],
    events: [forwardEvent({ id, description, audience, input, payload: z.object({ n: z.string() }) }, to)],
  });
}

async function server(context: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const served = await serve(httpHandler(fixture, { allowedOrigins: [], target: "cli", ...options() }), { port: 0 });
  context.after(() => served.close());
  return served.url;
}

describe("a forwarded declaration", () => {
  test("gives the outcome of the server unchanged, and list shows the availability that the server gives", async (context) => {
    const app = forwarding(httpClient(await server(context)));
    const outcome = async (args: readonly string[]) => {
      const run = await cli(app, args);
      return { code: run.code, out: run.stdout.map(parse), err: run.stderr.map(parse) };
    };
    assert.deepEqual(await outcome(["fixture", "echo", "--text", "hi"]), { code: 0, out: [{ text: "hi" }], err: [] });
    assert.deepEqual(await outcome(["fixture", "refuse"]), { code: 1, out: [{ _tag: "Refused", reason: "No." }], err: [] });
    assert.deepEqual(await outcome(["fixture", "crash"]), { code: 5, out: [], err: [{ kind: "internal", message: "The capability failed." }] });
    assert.deepEqual(await outcome(["fixture", "hidden"]), { code: 2, out: [], err: [{ kind: "unknown-capability", message: "There is no capability fixture.hidden." }] });
    const invalid = await outcome(["call", "fixture.switch.set", '{"on":"yes"}']);
    assert.partialDeepStrictEqual(invalid, { code: 3, out: [], err: [{ kind: "invalid-input" }] });
    assert.deepEqual(await outcome(["call", "fixture.switch.set", '{"on":false}']), { code: 0, out: [], err: [] });
    assert.deepEqual(await outcome(["fixture", "toggle"]), { code: 4, out: [], err: [{ kind: "unavailable", message: "The switch is off." }] });

    const [listed] = (await outcome(["list"])).out;
    assert.ok(Array.isArray(listed));
    const entry = (id: string): unknown => listed.find((item: unknown) => isJsonObject(item) && item.id === id);
    assert.partialDeepStrictEqual(entry("fixture.echo"), { available: true });
    assert.partialDeepStrictEqual(entry("fixture.toggle"), { available: false, reason: "The switch is off." });
    assert.partialDeepStrictEqual(entry("fixture.hidden"), { available: false, reason: "The server does not serve this capability." });
  });

  test("gives the occurrences of the server with their cursors, and resumes after a cursor", async (context) => {
    const app = forwarding(httpClient(await server(context)));
    const all = await cli(app, ["watch", "fixture.ticks", "--count", "3"]);
    assert.equal(all.code, 0);
    assert.partialDeepStrictEqual(
      all.stdout.map(parse),
      [1, 2, 3].map((n) => ({ eventId: String(n), name: "fixture.ticks", data: { n }, cursor: String(n) })),
    );
    const resumed = await cli(app, ["watch", "fixture.ticks", "--count", "3", "--cursor", "1"]);
    assert.deepEqual(
      resumed.stdout.map(parse).map((item) => isJsonObject(item) ? item.cursor : undefined),
      ["2", "3"],
    );
  });

  test("goes to a provider of the program that changes the input of one capability, through the command line and MCP through stdio", async (context) => {
    const client = httpClient(await server(context));
    const inputs: unknown[] = [];
    const shouting: Provider = {
      capabilities: (callOptions) => client.capabilities(callOptions),
      invoke: (id, input, callOptions) => {
        inputs.push(input);
        return client.invoke(id, id === "fixture.echo" && isJsonObject(input) && typeof input.text === "string" ? { ...input, text: input.text.toUpperCase() } : input, callOptions);
      },
      subscribe: (id, input, subscribeOptions) => client.subscribe(id, input, subscribeOptions),
    };
    const app = forwarding(shouting);
    const run = await cli(app, ["fixture", "echo", "--text", "hi"]);
    assert.deepEqual([run.code, run.stdout], [0, [JSON.stringify({ text: "HI" })]]);
    await cli(app, ["call", "fixture.refuse", '{"x":42}']);
    assert.deepEqual(inputs.at(-1), {});
    assert.partialDeepStrictEqual(await mcpStdioCall(app, "fixture.echo", { text: "hi" }), { id: 1, result: { structuredContent: { text: "HI" } } });
  });
});

test("forwardRest forwards each declaration that has no handler, and keeps the handler of the program", async (context) => {
  const { id, description, audience, input } = ticks();
  const declarations = {
    capabilities: ["fixture.echo", "fixture.refuse"].map((each) => declared(fixtureCapability(each))),
    events: [{ id, description, audience, input }],
  };
  const echo = defineCapability({ id: "fixture.echo", description: "Answer here.", audience: ["cli"], input: z.object({ text: z.string() }), run: () => callFailure("unavailable", "local") });
  const client = httpClient(await server(context));
  const app = forwardRest(defineApp({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [echo] }), declarations, () => client);
  assert.deepEqual(
    [app.capabilities.map((capability) => capability.id), app.events?.map((event) => event.id)],
    [["fixture.echo", "fixture.refuse"], ["fixture.ticks"]],
  );
  assert.deepEqual((await cli(app, ["fixture", "echo", "--text", "hi"])).stderr.map(parse), [{ kind: "unavailable", message: "local" }]);
  assert.deepEqual((await cli(app, ["fixture", "refuse"])).stdout.map(parse), [{ _tag: "Refused", reason: "No." }]);
  assert.partialDeepStrictEqual((await cli(app, ["watch", "fixture.ticks", "--count", "1"])).stdout.map(parse), [{ name: "fixture.ticks", cursor: "1" }]);
});

function countedLazyProvider(connected: CallFailure | undefined) {
  const gate = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const echoing: Provider = {
    capabilities: async () => new Map(),
    invoke: async (_, input) => ok(input),
    subscribe: async () => (async function* () {})(),
  };
  let connects = 0;
  const provider = lazyProvider(async () => {
    connects += 1;
    started.resolve();
    await gate.promise;
    return connected ?? echoing;
  });
  return { provider, connects: () => connects, started: started.promise, open: gate.resolve };
}

describe("a lazy provider", () => {
  test("connects one time, on the first call that reaches it, and a cancelled first call does not connect again", async () => {
    const { provider, connects, started, open } = countedLazyProvider(undefined);
    const text = z.object({ text: z.string() });
    const echo = defineCapability({ id: "fixture.echo", description: "Answer here.", audience: ["cli"], input: text, output: text, run: ok });
    const app = forwardRest(defineApp({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [echo] }), { capabilities: ["fixture.echo", "fixture.refuse"].map((each) => declared(fixtureCapability(each))) }, () => provider);
    assert.equal((await cli(app, ["--help"])).code, 0);
    assert.equal((await cli(app, ["fixture", "echo", "--text", "hi"])).code, 0);
    assert.equal(connects(), 0);

    const cancel = new AbortController();
    const first = provider.invoke("fixture.echo", { text: "first" }, { signal: cancel.signal });
    await started;
    cancel.abort();
    assert.deepEqual(await first, callFailure("cancelled", "The call was cancelled."));

    const concurrent = Promise.all([provider.invoke("fixture.echo", { text: "second" }), provider.invoke("fixture.echo", { text: "third" })]);
    open();
    assert.deepEqual([...(await concurrent), await provider.invoke("fixture.echo", { text: "later" })], ["second", "third", "later"].map((text) => ok({ text })));
    assert.equal(connects(), 1);
  });

  test("that fails to connect ends each call with that call failure", async () => {
    const failure = callFailure("unavailable", "The server does not answer.");
    const { provider, connects, open } = countedLazyProvider(failure);
    open();
    assert.deepEqual([await provider.invoke("fixture.echo", {}), await provider.capabilities(), await provider.subscribe("fixture.ticks", {})], [failure, failure, failure]);
    assert.equal(connects(), 1);
  });

  test("with refuse gives each call the call failure for that call", async () => {
    let connects = 0;
    const instead = (call: ProviderCall) => (call.operation === "capabilities" ? "list" : call.operation === "invoke" ? `call ${call.id} with ${JSON.stringify(call.input)}` : `watch ${call.id}`);
    const provider = lazyProviderWith(
      async () => {
        connects += 1;
        return { ok: false, error: "the server does not answer" };
      },
      (reason, call) => callFailure("unavailable", `${reason}: ${instead(call)}`),
    );
    assert.deepEqual(
      [...(await Promise.all([provider.invoke("fixture.echo", { text: "hi" }), provider.invoke("fixture.refuse", {})])), await provider.capabilities(), await provider.subscribe("fixture.ticks", {})],
      ['call fixture.echo with {"text":"hi"}', "call fixture.refuse with {}", "list", "watch fixture.ticks"].map((what) => callFailure("unavailable", `the server does not answer: ${what}`)),
    );
    assert.equal(connects, 1);
  });
});

describe("typed calls, handles and event subscriptions on forwarded sessions", () => {
  const Refused = z.object({ _tag: z.literal("Refused"), reason: z.string() });
  const echoDecl = {
    id: "fixture.echo",
    description: "Return the text.",
    audience: ["cli"],
    input: z.object({ text: z.string() }),
    output: z.object({ text: z.string() }),
  } as const;
  const refuseDecl = {
    id: "fixture.refuse",
    description: "Return a failure.",
    audience: ["cli"],
    failures: { Refused },
  } as const;
  const crashDecl = {
    id: "fixture.crash",
    description: "Crash.",
    audience: ["cli"],
  } as const;
  const switchSetDecl = {
    id: "fixture.switch.set",
    description: "Set the switch.",
    audience: ["cli"],
    input: z.object({ on: z.boolean() }),
  } as const;
  const toggleDecl = {
    id: "fixture.toggle",
    description: "Toggle.",
    audience: ["cli"],
  } as const;
  const hiddenDecl = {
    id: "fixture.hidden",
    description: "Hidden.",
    audience: ["app"],
  } as const;
  const ticksDecl = {
    id: "fixture.ticks",
    description: "Emit numbered ticks.",
    audience: ["cli"],
    input: z.object({ count: z.number().int().optional() }),
    payload: z.object({ n: z.number() }),
  } as const;

  const failureKind = (promise: Promise<unknown>) =>
    promise.then(
      () => assert.fail("expected CallFailureError"),
      (error: unknown) => {
        assert.ok(error instanceof CallFailureError);
        return error.kind;
      },
    );

  test("session.handle, session.call and session.eventHandle accept generated declarations and forwarded definitions over HTTP", async (context) => {
    const client = httpClient(await server(context));
    const forwardedEcho = forwardCapability(echoDecl, () => client);
    const forwardedTicks = forwardEvent(ticksDecl, () => client);
    const app = forwardRest(
      defineApp({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [forwardedEcho], events: [forwardedTicks] }),
      { capabilities: [echoDecl, refuseDecl, crashDecl, switchSetDecl, toggleDecl, hiddenDecl], events: [ticksDecl] },
      () => client,
    );
    await using session = createSession(app, { target: "cli", context: {}, toJsonSchema });

    const echoedFromDecl: Result<{ text: string }, never> = await session.handle(echoDecl).execute({ text: "hi" });
    assert.deepEqual(echoedFromDecl, { ok: true, value: { text: "hi" } });
    const echoedFromForwarded: Result<{ text: string }, never> = await session.handle(forwardedEcho).execute({ text: "again" });
    assert.deepEqual(echoedFromForwarded, { ok: true, value: { text: "again" } });
    const called: Result<{ text: string }, never> = await session.call(echoDecl, { text: "untrusted" });
    assert.deepEqual(called, { ok: true, value: { text: "untrusted" } });
    assert.equal(await failureKind(session.call(echoDecl, { text: 123 })), "invalid-input");

    const refused: Result<null, { readonly _tag: "Refused"; reason: string }> = await session.handle(refuseDecl).execute({});
    assert.deepEqual(refused, { ok: false, error: { _tag: "Refused", reason: "No." } });
    assert.deepEqual(await session.call(refuseDecl, {}), { ok: false, error: { _tag: "Refused", reason: "No." } });

    const setOff: Result<null, never> = await session.handle(switchSetDecl).execute({ on: false });
    assert.deepEqual(setOff, { ok: true, value: null });
    assert.equal(await failureKind(session.handle(toggleDecl).execute({})), "unavailable");
    assert.equal(await failureKind(session.handle(crashDecl).execute({})), "internal");

    const outside = session.handle(hiddenDecl);
    assert.equal(outside.availability.getSnapshot().available, false);
    assert.equal(await failureKind(outside.execute({})), "unknown-capability");
    const unrelated = { ...echoDecl };
    assert.equal(session.handle(unrelated).availability.getSnapshot().available, false);
    assert.equal(await failureKind(session.handle(unrelated).execute({ text: "x" })), "unknown-capability");
    assert.equal(await failureKind(session.call(unrelated, { text: "x" })), "unknown-capability");

    const seen: number[] = [];
    for await (const occurrence of await session.eventHandle(ticksDecl).subscribe({ count: 3 })) {
      const n: number = occurrence.data.n;
      seen.push(n);
    }
    assert.deepEqual(seen, [1, 2, 3]);

    const resumedCursors: (string | undefined)[] = [];
    for await (const occurrence of await session.eventHandle(forwardedTicks).subscribe({ count: 3 }, { cursor: "1" })) {
      resumedCursors.push(occurrence.cursor);
    }
    assert.deepEqual(resumedCursors, ["2", "3"]);

    const unrelatedEvent = { ...ticksDecl };
    assert.equal(await failureKind(session.eventHandle(unrelatedEvent).subscribe({ count: 1 })), "unknown-capability");
  });

  test("typed forwarded calls validate output, failures and payloads against Standard Schema, turning mismatches into internal", async () => {
    const mismatchedProvider: Provider = {
      capabilities: async () => new Map(),
      invoke: async (id) => {
        if (id === "probe.bad.output") return ok({ count: "not-a-number" });
        if (id === "probe.bad.null") return ok({ unexpected: true });
        if (id === "probe.bad.failure") return fail({ _tag: "Unknown" });
        if (id === "probe.transformed") return ok({ at: "2026-01-02T03:04:05.000Z" });
        return ok(null);
      },
      subscribe: async (id) =>
        (async function* () {
          if (id === "probe.bad.event") yield { eventId: "1", name: id, timestamp: "2026-01-02T03:04:05.000Z", data: { n: "wrong" } };
          if (id === "probe.empty.event") yield { eventId: "2", name: id, timestamp: "2026-01-02T03:04:05.000Z", data: {} };
        })(),
    };
    const badOutput = { id: "probe.bad.output", description: "Bad output.", audience: ["app"], output: z.object({ count: z.number() }) } as const;
    const badNull = { id: "probe.bad.null", description: "Expects null.", audience: ["app"] } as const;
    const badFailure = { id: "probe.bad.failure", description: "Bad failure.", audience: ["app"], failures: { Known: z.object({ _tag: z.literal("Known") }) } } as const;
    const transformed = {
      id: "probe.transformed",
      description: "Decodes output.",
      audience: ["app"],
      output: z.object({ at: z.string().transform((text) => new Date(text)) }),
    } as const;
    const badEvent = { id: "probe.bad.event", description: "Bad payload.", audience: ["app"], payload: z.object({ n: z.number() }) } as const;
    const emptyEvent = { id: "probe.empty.event", description: "Empty payload.", audience: ["app"] } as const;

    const app = forwardRest(
      defineApp({ targets: { app: { surfaces: ["typescript"] } }, capabilities: [] }),
      { capabilities: [badOutput, badNull, badFailure, transformed], events: [badEvent, emptyEvent] },
      () => mismatchedProvider,
    );
    const defects: string[] = [];
    await using session = createSession(app, { target: "app", context: {}, toJsonSchema, onDefect: (id) => defects.push(id) });

    assert.equal(await failureKind(session.handle(badOutput).execute({})), "internal");
    assert.equal(await failureKind(session.call(badOutput, {})), "internal");
    assert.equal(await failureKind(session.handle(badNull).execute({})), "internal");
    assert.equal(await failureKind(session.handle(badFailure).execute({})), "internal");

    const decoded = await session.handle(transformed).execute({});
    assert.equal(decoded.ok, true);
    if (decoded.ok) assert.ok(decoded.value.at instanceof Date);

    // External invoke passes remote outcomes unchanged per spec/invocation.md#forwarding.
    assert.deepEqual(await session.invoke("probe.bad.output", {}), ok({ count: "not-a-number" }));

    const badStream = await session.eventHandle(badEvent).subscribe({});
    assert.equal(await failureKind(badStream.next()), "internal");

    const emptyOccurrences = [];
    for await (const occurrence of await session.eventHandle(emptyEvent).subscribe({})) emptyOccurrences.push(occurrence.data);
    assert.deepEqual(emptyOccurrences, [{}]);
    assert.ok(defects.includes("probe.bad.output"));
    assert.ok(defects.includes("probe.bad.event"));
  });
});
