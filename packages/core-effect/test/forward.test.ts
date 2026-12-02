import assert from "node:assert/strict";
import { describe, test } from "node:test";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { isJsonObject, unavailable } from "@acid-cat/spec-ts";
import { Cause, Console, Deferred, Effect, Exit, Fiber, Layer, Queue, Schema, Scope, Sink, Stdio, Stream, SubscriptionRef } from "effect";

import { App, Capability, Cli, Event, Http, Mcp, Provider, Session } from "../src/index.ts";
import * as NodeServer from "../src/NodeServer.ts";
import { fixture, fixtureLayer } from "./fixture.ts";

const cli = <R>(app: App.App<R>, layer: Layer.Layer<R>, args: readonly string[]) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const stdout: string[] = [];
      const stderr: string[] = [];
      const captured = { ...console, log: (text: string) => stdout.push(text), error: (text: string) => stderr.push(text) };
      const before = process.exitCode;
      process.exitCode = 0;
      yield* Cli.run(app, { name: "program", version: "0.0.0" }).pipe(
        Effect.provide(layer),
        Effect.provideService(Console.Console, captured),
        Effect.provide(Layer.provideMerge(Layer.effect(Stdio.Stdio, Effect.map(Effect.service(Stdio.Stdio), (stdio) => ({ ...stdio, args: Effect.succeed(args) }))), NodeServices.layer)),
      );
      const code = process.exitCode;
      process.exitCode = before;
      return { code, stdout, stderr };
    }),
  );

const pump = App.make({
  targets: { cli: { surfaces: ["cli", "mcp", "http"] } },
  capabilities: [
    Capability.make({
      id: "pump.start",
      description: "Start the pump.",
      audience: ["cli"],
      run: () => Effect.fail(new Session.CallFailed({ kind: "unavailable", message: "The pump is starting." })),
    }),
  ],
  events: [
    Event.make({
      id: "pump.levels",
      description: "The level of the pump changed.",
      audience: ["cli"],
      input: Schema.Struct({ refuse: Schema.optionalKey(Schema.Boolean) }),
      payload: Schema.Struct({ level: Schema.Number }),
      subscribe: ({ refuse }) => {
        const failure = new Session.CallFailed({ kind: "unavailable", message: "The pump is off." });
        return refuse === true ? Effect.fail(failure) : Stream.fail(failure);
      },
    }),
  ],
});

const parse = (text: string): unknown => JSON.parse(text);

const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };

describe("a handler that ends with a call failure", () => {
  test("gives its kind and its message to the command line, MCP and HTTP", async () => {
    const run = await cli(pump, Layer.empty, ["pump", "start"]);
    assert.equal(run.code, 4);
    assert.deepEqual(run.stderr.map(parse), [{ kind: "unavailable", message: "The pump is starting." }]);

    const mcp = Mcp.toWebHandler(pump, Layer.empty, { name: "pump", version: "0.0.0", allowedOrigins: [], target: "cli" });
    const params = { name: "pump.start", arguments: {}, _meta: META };
    const answer = await mcp(
      new Request("https://pump.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "pump.start" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }),
      }),
    );
    assert.partialDeepStrictEqual(await answer.json(), { result: { isError: true, content: [{ type: "text", text: JSON.stringify({ kind: "unavailable", message: "The pump is starting." }) }] } });

    const http = Http.toWebHandler(pump, Layer.empty, { allowedOrigins: [], target: "cli" });
    const called = await http(new Request("https://pump.example/capabilities/pump.start", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }));
    assert.equal(called.status, 503);
    assert.deepEqual(await called.json(), { kind: "unavailable", message: "The pump is starting." });
  });

  test("refuses a subscription at its start with its kind, and ends a stream that fails with internal", async () => {
    const http = Http.toWebHandler(pump, Layer.empty, { allowedOrigins: [], target: "cli" });
    const watch = async (input: { readonly refuse?: true }) => {
      const run = await cli(pump, Layer.empty, ["watch", "pump.levels", ...(input.refuse === true ? ["--refuse"] : [])]);
      const answer = await http(new Request("https://pump.example/events/pump.levels", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }));
      return [run.code, run.stderr, answer.status, await answer.text()];
    };
    const refused = JSON.stringify({ kind: "unavailable", message: "The pump is off." });
    const failed = JSON.stringify({ kind: "internal", message: "The pump is off." });
    assert.deepEqual(await watch({ refuse: true }), [4, [refused], 503, refused]);
    assert.deepEqual(await watch({}), [5, [failed], 200, `event: error\ndata: ${failed}\n\n`]);

    const mcp = Mcp.toWebHandler(pump, Layer.empty, { name: "pump", version: "0.0.0", allowedOrigins: [], target: "cli" });
    const answer = await mcp(
      new Request("https://pump.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "events/stream", "Mcp-Name": "pump.levels" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "events/stream", params: { name: "pump.levels", arguments: { refuse: true }, _meta: META } }),
      }),
    );
    assert.deepEqual(await answer.json(), { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "The pump is off.", data: { kind: "unavailable" } } });
  });
});

const capabilityOf = (id: string) => {
  const found = fixture.capabilities.find((capability) => capability.id === id);
  if (found === undefined) throw new Error(`The fixture has no capability ${id}.`);
  const { description, audience, input, output, failures } = found;
  return { id, description, audience, input, output, failures };
};

const ticks = () => {
  const found = fixture.events?.find((event) => event.id === "fixture.ticks");
  if (found === undefined) throw new Error("The fixture has no event fixture.ticks.");
  const { id, description, audience, input, payload } = found;
  return { id, description, audience, input, payload };
};

const forwarding = App.make({
  targets: { cli: { surfaces: ["cli", "mcp"] } },
  capabilities: [
    Capability.forward({ ...capabilityOf("fixture.echo"), availability: SubscriptionRef.make(unavailable("local gate")) }),
    Capability.forward(capabilityOf("fixture.refuse")),
    Capability.forward(capabilityOf("fixture.crash")),
    Capability.forward(capabilityOf("fixture.toggle")),
    Capability.forward({ ...capabilityOf("fixture.switch.set"), input: Schema.Record(Schema.String, Schema.Json) }),
    Capability.forward({ ...capabilityOf("fixture.hidden"), audience: ["cli"] }),
  ],
  events: [Event.forward({ ...ticks(), payload: Schema.Struct({ n: Schema.String }) })],
});

async function server(context: { after: (fn: () => Promise<void>) => void }): Promise<string> {
  const scope = Effect.runSync(Scope.make());
  const handler = Http.toWebHandler(fixture, Layer.fresh(fixtureLayer), { allowedOrigins: [], target: "cli", base: "/cli" });
  const { url } = await Effect.runPromise(NodeServer.serve(handler, { port: 0 }).pipe(Scope.provide(scope)));
  context.after(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  return `${url}/cli`;
}

const through = (provider: Provider.Shape) => Layer.succeed(Provider.Provider, provider);

describe("a forwarded declaration", () => {
  test("gives the outcome of the server unchanged, and list shows the availability that the server gives", async (context) => {
    const layer = through(Http.client(await server(context)));
    const outcome = async (args: readonly string[]) => {
      const run = await cli(forwarding, layer, args);
      return { code: run.code, out: run.stdout.map(parse), err: run.stderr.map(parse) };
    };
    assert.deepEqual(await outcome(["fixture", "echo", "--text", "hi"]), { code: 0, out: [{ text: "hi" }], err: [] });
    assert.deepEqual(await outcome(["fixture", "refuse"]), { code: 1, out: [{ _tag: "Refused", reason: "No." }], err: [] });
    assert.deepEqual(await outcome(["fixture", "crash"]), { code: 5, out: [], err: [{ kind: "internal", message: "The capability failed." }] });
    assert.deepEqual(await outcome(["fixture", "hidden"]), { code: 2, out: [], err: [{ kind: "unknown-capability", message: "There is no capability fixture.hidden." }] });
    assert.partialDeepStrictEqual(await outcome(["call", "fixture.switch.set", '{"on":"yes"}']), { code: 3, out: [], err: [{ kind: "invalid-input" }] });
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
    const layer = through(Http.client(await server(context)));
    const all = await cli(forwarding, layer, ["watch", "fixture.ticks", "--count", "3"]);
    assert.equal(all.code, 0);
    assert.partialDeepStrictEqual(
      all.stdout.map(parse),
      [1, 2, 3].map((n) => ({ eventId: String(n), name: "fixture.ticks", data: { n }, cursor: String(n) })),
    );
    const resumed = await cli(forwarding, layer, ["watch", "fixture.ticks", "--count", "3", "--cursor", "1"]);
    assert.deepEqual(
      resumed.stdout.map(parse).map((item) => isJsonObject(item) ? item.cursor : undefined),
      ["2", "3"],
    );
  });

  test("goes to a provider of the program that changes the input of one capability, through the command line and MCP through stdio", async (context) => {
    const client = Http.client(await server(context));
    const inputs: unknown[] = [];
    const shouting: Provider.Shape = {
      capabilities: client.capabilities,
      invoke: (id, input) => {
        inputs.push(input);
        return client.invoke(id, id === "fixture.echo" && isJsonObject(input) && typeof input.text === "string" ? { ...input, text: input.text.toUpperCase() } : input);
      },
      subscribe: client.subscribe,
    };
    const run = await cli(forwarding, through(shouting), ["fixture", "echo", "--text", "hi"]);
    assert.deepEqual([run.code, run.stdout], [0, [JSON.stringify({ text: "HI" })]]);
    await cli(forwarding, through(shouting), ["call", "fixture.refuse", '{"x":42}']);
    assert.deepEqual(inputs.at(-1), {});

    const answer = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const stdin = yield* Queue.unbounded<string, Cause.Done>();
          const stdout = yield* Queue.unbounded<string>();
          const stdio = Stdio.layerTest({
            stdin: Stream.fromQueue(stdin).pipe(Stream.map((line) => new TextEncoder().encode(`${line}\n`))),
            stdout: () => Sink.forEach((chunk: string | Uint8Array) => Queue.offer(stdout, typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk))),
          });
          const served = yield* Mcp.serveStdio(forwarding, { name: "program", version: "0.0.0", target: "cli" }).pipe(
            Effect.provide(through(shouting)),
            Effect.provide(stdio),
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Queue.offer(stdin, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fixture.echo", arguments: { text: "hi" }, _meta: META } }));
          const line = yield* Queue.take(stdout);
          yield* Queue.end(stdin);
          yield* Fiber.join(served);
          return parse(line.trim());
        }),
      ),
    );
    assert.partialDeepStrictEqual(answer, { id: 1, result: { structuredContent: { text: "HI" } } });
  });

  test("ends as cancelled when the session closes while the provider opens the subscription", async () => {
    const exit = await Effect.runPromise(
      Effect.gen(function* () {
        const opening = yield* Deferred.make<void>();
        const waiting: Provider.Shape = {
          capabilities: Effect.succeed([]),
          invoke: () => Effect.never,
          subscribe: () => Effect.andThen(Deferred.succeed(opening, undefined), Effect.never),
        };
        const app = App.make({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [], events: [Event.forward(ticks(), Effect.succeed(waiting))] });
        const sessionScope = yield* Scope.make();
        const session = yield* Session.make(app, { target: "cli" }).pipe(Scope.provide(sessionScope));
        const subscriber = yield* Effect.scoped(session.subscribe("fixture.ticks", { count: 1 })).pipe(Effect.forkChild({ startImmediately: true }));
        yield* Deferred.await(opening);
        yield* Scope.close(sessionScope, Exit.void);
        return yield* Fiber.await(subscriber);
      }),
    );
    const failure = Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : undefined;
    assert.equal(failure?._tag === "Some" ? failure.value.kind : undefined, "cancelled");
  });
});

test("App.forwardRest forwards each declaration that has no handler, and keeps the handler of the program", async (context) => {
  const echo = Capability.make({
    id: "fixture.echo",
    description: "Answer here.",
    audience: ["cli"],
    input: Schema.Struct({ text: Schema.String }),
    run: () => Effect.fail(new Session.CallFailed({ kind: "unavailable", message: "local" })),
  });
  const declarations = { capabilities: [capabilityOf("fixture.echo"), capabilityOf("fixture.refuse")], events: [ticks()] };
  const app = App.forwardRest(App.make({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [echo] }), declarations);
  assert.deepEqual(
    [app.capabilities.map((capability) => capability.id), app.events?.map((event) => event.id)],
    [["fixture.echo", "fixture.refuse"], ["fixture.ticks"]],
  );
  const layer = through(Http.client(await server(context)));
  assert.deepEqual((await cli(app, layer, ["fixture", "echo", "--text", "hi"])).stderr.map(parse), [{ kind: "unavailable", message: "local" }]);
  assert.deepEqual((await cli(app, layer, ["fixture", "refuse"])).stdout.map(parse), [{ _tag: "Refused", reason: "No." }]);
  assert.partialDeepStrictEqual((await cli(app, layer, ["watch", "fixture.ticks", "--count", "1"])).stdout.map(parse), [{ name: "fixture.ticks", cursor: "1" }]);
});

const countedLazyProvider = (connected: Session.CallFailed | undefined) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const gate = yield* Deferred.make<void>();
    const echoing: Provider.Shape = { capabilities: Effect.succeed([]), invoke: (_, input) => Effect.succeed({ ok: true, value: input }), subscribe: () => Effect.succeed(Stream.empty) };
    const counter = { connects: 0 };
    const connect = Effect.gen(function* () {
      counter.connects += 1;
      yield* Deferred.succeed(started, undefined);
      yield* Deferred.await(gate);
      return connected === undefined ? echoing : yield* connected;
    });
    const provider = yield* Provider.lazy(connect);
    return { provider, counter, started, open: Deferred.succeed(gate, undefined) };
  });

describe("Provider.lazy", () => {
  test("connects one time, on the first call that reaches it, and an interrupted first call does not connect again", async () => {
    const { provider, counter, started, open } = await Effect.runPromise(countedLazyProvider(undefined));
    const text = Schema.Struct({ text: Schema.String });
    const echo = Capability.make({ id: "fixture.echo", description: "Answer here.", audience: ["cli"], input: text, output: text, run: Effect.succeed });
    const app = App.forwardRest(App.make({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [echo] }), { capabilities: [capabilityOf("fixture.echo"), capabilityOf("fixture.refuse")] });
    assert.equal((await cli(app, through(provider), ["--help"])).code, 0);
    assert.equal((await cli(app, through(provider), ["fixture", "echo", "--text", "hi"])).code, 0);
    assert.equal(counter.connects, 0);

    const outcomes = await Effect.runPromise(
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(provider.invoke("fixture.echo", { text: "first" }), { startImmediately: true });
        yield* Deferred.await(started);
        yield* Fiber.interrupt(first);
        const concurrent = yield* Effect.forkChild(Effect.all([provider.invoke("fixture.echo", { text: "second" }), provider.invoke("fixture.echo", { text: "third" })], { concurrency: "unbounded" }), { startImmediately: true });
        yield* open;
        return [...(yield* Fiber.join(concurrent)), yield* provider.invoke("fixture.echo", { text: "later" })];
      }),
    );
    assert.deepEqual(outcomes, ["second", "third", "later"].map((text) => ({ ok: true, value: { text } })));
    assert.equal(counter.connects, 1);
  });

  test("that fails to connect ends each call with that call failure", async () => {
    const failure = { kind: "unavailable", message: "The server does not answer." } as const;
    const [invoked, listed, refused, connects] = await Effect.runPromise(
      Effect.gen(function* () {
        const { provider, counter, open } = yield* countedLazyProvider(new Session.CallFailed(failure));
        yield* open;
        const invoked = yield* provider.invoke("fixture.echo", {});
        const listed = yield* Effect.flip(provider.capabilities);
        const refused = yield* Effect.flip(Effect.scoped(provider.subscribe("fixture.ticks", {})));
        return [invoked, listed, refused, counter.connects] as const;
      }),
    );
    assert.deepEqual([invoked, { kind: listed.kind, message: listed.message }, { kind: refused.kind, message: refused.message }, connects], [failure, failure, failure, 1]);
  });

  test("with refuse gives each operation the call failure for that operation", async () => {
    const instead = (call: Provider.Call) => (call.operation === "capabilities" ? "list" : call.operation === "invoke" ? `call ${call.id} with ${JSON.stringify(call.input)}` : `watch ${call.id}`);
    const failures = await Effect.runPromise(
      Effect.gen(function* () {
        const counter = { connects: 0 };
        const provider = yield* Provider.lazyWith(
          Effect.suspend(() => {
            counter.connects += 1;
            return Effect.fail("the server does not answer");
          }),
          (reason, call) => new Session.CallFailed({ kind: "unavailable", message: `${reason}: ${instead(call)}` }),
        );
        const invoked = yield* Effect.all([provider.invoke("fixture.echo", { text: "hi" }), provider.invoke("fixture.refuse", {})], { concurrency: "unbounded" });
        const listed = yield* Effect.flip(provider.capabilities);
        const refused = yield* Effect.flip(Effect.scoped(provider.subscribe("fixture.ticks", {})));
        return [...invoked, { kind: listed.kind, message: listed.message }, { kind: refused.kind, message: refused.message }, counter.connects];
      }),
    );
    assert.deepEqual(failures, [
      ...['call fixture.echo with {"text":"hi"}', "call fixture.refuse with {}", "list", "watch fixture.ticks"].map((what) => ({ kind: "unavailable", message: `the server does not answer: ${what}` })),
      1,
    ]);
  });
});
