import assert from "node:assert/strict";
import { describe, test } from "node:test";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { AVAILABLE, CallFailureError, isJsonObject, unavailable } from "@acid-cat/spec-ts";
import type { Availability, Outcome, Result } from "@acid-cat/spec-ts";
import { Cause, Console, Deferred, Effect, Exit, Fiber, Layer, Option, Queue, Schema, Scope, Sink, Stdio, Stream, SubscriptionRef } from "effect";

import { App, Capability, Cli, Event, Handles, Http, Mcp, Provider, Session, WebMcp } from "../src/index.ts";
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
    const params = { name: "pump_start", arguments: {}, _meta: META };
    const answer = await mcp(
      new Request("https://pump.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "pump_start" },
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
      const run = await cli(pump, Layer.empty, ["watchEvent", "pump.levels", ...(input.refuse === true ? ["--refuse"] : [])]);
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
    assert.partialDeepStrictEqual(await outcome(["callCapability", "fixture.switch.set", '{"on":"yes"}']), { code: 3, out: [], err: [{ kind: "invalid-input" }] });
    assert.deepEqual(await outcome(["callCapability", "fixture.switch.set", '{"on":false}']), { code: 0, out: [], err: [] });
    assert.deepEqual(await outcome(["fixture", "toggle"]), { code: 4, out: [], err: [{ kind: "unavailable", message: "The switch is off." }] });

    const [listed] = (await outcome(["listCatalog"])).out;
    assert.ok(Array.isArray(listed));
    const entry = (id: string): unknown => listed.find((item: unknown) => isJsonObject(item) && item.id === id);
    assert.partialDeepStrictEqual(entry("fixture.echo"), { available: true });
    assert.partialDeepStrictEqual(entry("fixture.toggle"), { available: false, reason: "The switch is off." });
    assert.partialDeepStrictEqual(entry("fixture.hidden"), { available: false, reason: "The server does not serve this capability." });
  });

  test("gives the occurrences of the server with their cursors, and resumes after a cursor", async (context) => {
    const layer = through(Http.client(await server(context)));
    const all = await cli(forwarding, layer, ["watchEvent", "fixture.ticks", "--count", "3"]);
    assert.equal(all.code, 0);
    assert.partialDeepStrictEqual(
      all.stdout.map(parse),
      [1, 2, 3].map((n) => ({ eventId: String(n), name: "fixture.ticks", data: { n }, cursor: String(n) })),
    );
    const resumed = await cli(forwarding, layer, ["watchEvent", "fixture.ticks", "--count", "3", "--cursor", "1"]);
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
    await cli(forwarding, through(shouting), ["callCapability", "fixture.refuse", '{"x":42}']);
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
          yield* Queue.offer(stdin, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fixture_echo", arguments: { text: "hi" }, _meta: META } }));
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
  assert.partialDeepStrictEqual((await cli(app, layer, ["watchEvent", "fixture.ticks", "--count", "1"])).stdout.map(parse), [{ name: "fixture.ticks", cursor: "1" }]);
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
    const instead = (call: Provider.Call) =>
      call.operation === "capabilities"
        ? "list"
        : call.operation === "invoke"
          ? `call ${call.id} with ${JSON.stringify(call.input)}`
          : call.operation === "state"
            ? `state ${call.id}`
            : call.operation === "observe"
              ? "observe"
              : `watch ${call.id}`;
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

describe("typed Session and Handles operations on forwarded sessions", () => {
  const Refused = Schema.TaggedStruct("Refused", { reason: Schema.String });
  const echoDecl = {
    id: "fixture.echo",
    description: "Return the text.",
    audience: ["cli"],
    input: Schema.Struct({ text: Schema.String }),
    output: Schema.Struct({ text: Schema.String }),
  } as const;
  const refuseDecl = {
    id: "fixture.refuse",
    description: "Return a failure.",
    audience: ["cli"],
    failures: [Refused],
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
    input: Schema.Struct({ on: Schema.Boolean }),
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
    input: Schema.Struct({ count: Schema.optionalKey(Schema.Int) }),
    payload: Schema.Struct({ n: Schema.Number }),
  } as const;

  const failureKind = (promise: Promise<unknown>) =>
    promise.then(
      () => assert.fail("expected CallFailureError"),
      (error: unknown) => {
        assert.ok(error instanceof CallFailureError);
        return error.kind;
      },
    );

  test("Session.execute/call/outcome/follow and Handles.handle/call/event accept generated declarations and forwarded definitions over HTTP", async (context) => {
    const client = Http.client(await server(context));
    const forwardedEcho = Capability.forward(echoDecl);
    const forwardedTicks = Event.forward(ticksDecl);
    const app = App.forwardRest(
      App.make({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [forwardedEcho], events: [forwardedTicks] }),
      { capabilities: [echoDecl, refuseDecl, crashDecl, switchSetDecl, toggleDecl, hiddenDecl], events: [ticksDecl] },
    );
    const layer = through(client);

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const session = yield* Session.make(app, { target: "cli" });
          const echoed: { readonly text: string } = yield* session.execute(echoDecl, { text: "hi" });
          assert.deepEqual(echoed, { text: "hi" });
          assert.deepEqual(yield* session.execute(forwardedEcho, { text: "again" }), { text: "again" });
          assert.deepEqual(yield* session.call(echoDecl, { text: "untrusted" }), { text: "untrusted" });
          const badInput = yield* Effect.flip(session.call(echoDecl, { text: 123 }));
          assert.equal("kind" in badInput && badInput.kind, "invalid-input");

          const refused = yield* Effect.flip(session.execute(refuseDecl, {}));
          assert.deepEqual(refused, { _tag: "Refused", reason: "No." });
          const refusedOutcome: Outcome<null, typeof Refused.Type> = yield* session.outcome(refuseDecl, {});
          assert.deepEqual(refusedOutcome, { ok: false, error: { _tag: "Refused", reason: "No." } });
          assert.deepEqual(yield* Effect.flip(session.call(refuseDecl, {})), { _tag: "Refused", reason: "No." });

          const off: null = yield* session.execute(switchSetDecl, { on: false });
          assert.equal(off, null);
          const unavail = yield* Effect.flip(session.execute(toggleDecl, {}));
          assert.equal(unavail.kind, "unavailable");
          const crashed = yield* Effect.flip(session.execute(crashDecl, {}));
          assert.equal(crashed.kind, "internal");

          const outside = yield* Effect.flip(session.execute(hiddenDecl, {}));
          assert.equal(outside.kind, "unknown-capability");
          const unrelated = { ...echoDecl };
          const wrong = yield* Effect.flip(session.execute(unrelated, { text: "x" }));
          assert.equal(wrong.kind, "unknown-capability");

          const stream = yield* session.follow(ticksDecl, { count: 3 });
          const ticks = yield* Stream.runCollect(stream);
          assert.deepEqual(ticks.map((item) => item.data.n), [1, 2, 3]);

          const resumed = yield* session.follow(forwardedTicks, { count: 3 }, { cursor: "1" });
          const resumedItems = yield* Stream.runCollect(resumed);
          assert.deepEqual(resumedItems.map((item) => item.cursor), ["2", "3"]);

          const wrongEvent = yield* Effect.flip(session.follow({ ...ticksDecl }, { count: 1 }));
          assert.equal(wrongEvent.kind, "unknown-capability");
        }),
      ).pipe(Effect.provide(layer)),
    );

    await using promiseSession = await Handles.open(app, layer, { target: "cli" });
    const echoed: Result<{ readonly text: string }, never> = await promiseSession.handle(echoDecl).execute({ text: "promise" });
    assert.deepEqual(echoed, { ok: true, value: { text: "promise" } });
    assert.deepEqual(await promiseSession.handle(forwardedEcho).execute({ text: "fwd" }), { ok: true, value: { text: "fwd" } });
    assert.deepEqual(await promiseSession.call(echoDecl, { text: "called" }), { ok: true, value: { text: "called" } });
    assert.equal(await failureKind(promiseSession.call(echoDecl, { text: 123 })), "invalid-input");
    assert.deepEqual(await promiseSession.handle(refuseDecl).execute({}), { ok: false, error: { _tag: "Refused", reason: "No." } });
    assert.equal(await failureKind(promiseSession.handle(toggleDecl).execute({})), "unavailable");
    assert.equal(await failureKind(promiseSession.handle(hiddenDecl).execute({})), "unknown-capability");
    assert.equal(await failureKind(promiseSession.handle({ ...echoDecl }).execute({ text: "x" })), "unknown-capability");

    const seen: number[] = [];
    for await (const occurrence of await promiseSession.event(ticksDecl).subscribe({ count: 2 })) {
      seen.push(occurrence.data.n);
    }
    assert.deepEqual(seen, [1, 2]);
    assert.equal(await failureKind(promiseSession.event({ ...ticksDecl }).subscribe({ count: 1 })), "unknown-capability");
  });

  test("typed forwarded calls encode inputs and decode outputs, failures and event payloads with Effect Schema", async () => {
    const seenInputs: unknown[] = [];
    const seenEventInputs: unknown[] = [];
    const stamp = "2026-01-02T03:04:05.000Z";
    const provider: Provider.Shape = {
      capabilities: Effect.succeed([]),
      invoke: (id, input) => {
        seenInputs.push([id, input]);
        if (id === "probe.schedule") return Effect.succeed({ ok: true, value: { scheduledAt: stamp } });
        if (id === "probe.fail") return Effect.succeed({ ok: false, error: { _tag: "Expired", at: stamp } });
        if (id === "probe.bad.output") return Effect.succeed({ ok: true, value: { count: "nope" } });
        if (id === "probe.bad.null") return Effect.succeed({ ok: true, value: { extra: 1 } });
        if (id === "probe.bad.failure") return Effect.succeed({ ok: false, error: { _tag: "Other" } });
        return Effect.succeed({ ok: true, value: null });
      },
      subscribe: (id, input) => {
        seenEventInputs.push([id, input]);
        if (id === "probe.ticks") return Effect.succeed(Stream.make({ eventId: "1", name: id, timestamp: stamp, data: { at: stamp } }));
        if (id === "probe.bad.event") return Effect.succeed(Stream.make({ eventId: "2", name: id, timestamp: stamp, data: { n: "wrong" } }));
        return Effect.succeed(Stream.make({ eventId: "3", name: id, timestamp: stamp, data: {} }));
      },
    };
    const Expired = Schema.TaggedStruct("Expired", { at: Schema.DateFromString });
    const scheduleDecl = {
      id: "probe.schedule",
      description: "Schedule work.",
      audience: ["app"],
      input: Schema.Struct({ when: Schema.DateFromString }),
      output: Schema.Struct({ scheduledAt: Schema.DateFromString }),
    } as const;
    const failDecl = {
      id: "probe.fail",
      description: "Fail with decoded date.",
      audience: ["app"],
      failures: [Expired],
    } as const;
    const badOutput = { id: "probe.bad.output", description: "Bad output.", audience: ["app"], output: Schema.Struct({ count: Schema.Number }) } as const;
    const badNull = { id: "probe.bad.null", description: "Omitted output.", audience: ["app"] } as const;
    const badFailure = { id: "probe.bad.failure", description: "Bad failure.", audience: ["app"], failures: [Expired] } as const;
    const ticksDecl = {
      id: "probe.ticks",
      description: "Emit timestamps.",
      audience: ["app"],
      input: Schema.Struct({ since: Schema.DateFromString }),
      payload: Schema.Struct({ at: Schema.DateFromString }),
    } as const;
    const badEvent = { id: "probe.bad.event", description: "Bad payload.", audience: ["app"], payload: Schema.Struct({ n: Schema.Number }) } as const;
    const emptyEvent = { id: "probe.empty.event", description: "Empty payload.", audience: ["app"] } as const;

    const app = App.forwardRest(
      App.make({ targets: { app: { surfaces: ["typescript"] } }, capabilities: [] }),
      { capabilities: [scheduleDecl, failDecl, badOutput, badNull, badFailure], events: [ticksDecl, badEvent, emptyEvent] },
    );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const session = yield* Session.make(app, { target: "app" });
          const when = new Date(stamp);
          const result = yield* session.execute(scheduleDecl, { when });
          assert.ok(result.scheduledAt instanceof Date);
          assert.equal(result.scheduledAt.toISOString(), stamp);
          assert.deepEqual(seenInputs.at(-1), ["probe.schedule", { when: stamp }]);

          const called = yield* session.call(scheduleDecl, { when: stamp });
          assert.ok(called.scheduledAt instanceof Date);
          assert.equal(called.scheduledAt.toISOString(), stamp);

          const failed = yield* Effect.flip(session.execute(failDecl, {}));
          assert.ok("_tag" in failed && failed._tag === "Expired" && failed.at instanceof Date);
          assert.equal(failed.at.toISOString(), stamp);

          assert.equal((yield* Effect.flip(session.execute(badOutput, {}))).kind, "internal");
          assert.equal((yield* Effect.flip(session.call(badOutput, {}))).kind, "internal");
          assert.equal((yield* Effect.flip(session.execute(badNull, {}))).kind, "internal");
          const badFail = yield* Effect.flip(session.execute(badFailure, {}));
          assert.equal("kind" in badFail && badFail.kind, "internal");

          // External invoke passes remote outcomes unchanged per spec/invocation.md#forwarding.
          assert.deepEqual(yield* session.invoke("probe.bad.output", {}), { ok: true, value: { count: "nope" } });

          const occurrences = yield* Stream.runCollect(yield* session.follow(ticksDecl, { since: when }));
          assert.equal(occurrences.length, 1);
          assert.ok(occurrences[0]?.data.at instanceof Date);
          assert.equal(occurrences[0]?.data.at.toISOString(), stamp);
          assert.deepEqual(seenEventInputs.at(-1), ["probe.ticks", { since: stamp }]);

          const badStream = yield* session.follow(badEvent, {});
          const badEnd = yield* Effect.flip(Stream.runCollect(badStream));
          assert.equal(badEnd.kind, "internal");

          const emptyItems = yield* Stream.runCollect(yield* session.follow(emptyEvent, {}));
          assert.deepEqual(emptyItems.map((item) => item.data), [{}]);
        }),
      ).pipe(Effect.provide(through(provider))),
    );
  });
});

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition.");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const SwitchState = Schema.Struct({ on: Schema.Boolean });

function makeStatefulEffectApp() {
  const availability = Effect.runSync(SubscriptionRef.make<Availability>(AVAILABLE));
  const state = Effect.runSync(SubscriptionRef.make({ on: true }));
  const set = (on: boolean) =>
    Effect.gen(function* () {
      yield* SubscriptionRef.set(availability, on ? AVAILABLE : unavailable("The switch is off."));
      yield* SubscriptionRef.set(state, { on });
    });
  const app = App.make({
    targets: { api: { surfaces: ["http", "webmcp"] } },
    capabilities: [
      Capability.make({
        id: "switch.set",
        description: "Set the switch.",
        audience: ["api"],
        input: SwitchState,
        state: { schema: SwitchState, value: Effect.succeed(state) },
        run: ({ on }) => set(on),
      }),
      Capability.make({
        id: "switch.action",
        description: "Run while the switch is on.",
        audience: ["api"],
        availability: Effect.succeed(availability),
        state: { schema: SwitchState, value: Effect.succeed(state) },
        run: () => Effect.succeed({ ok: true }),
      }),
      Capability.make({
        id: "switch.ping",
        description: "Stateless capability.",
        audience: ["api"],
        run: () => Effect.succeed({}),
      }),
    ],
  });
  return { app, set };
}

describe("HTTP availability and capability state stream", () => {
  test("serves state snapshots, live stream updates, keepalive, forbidden origin, and complete on close", async (context) => {
    const { app, set } = makeStatefulEffectApp();
    const serverScope = Effect.runSync(Scope.make());
    const served = await Effect.runPromise(
      NodeServer.serve(Http.toWebHandler(app, { allowedOrigins: ["https://allowed.example"], target: "api", keepaliveMs: 40 }), { port: 0 }).pipe(
        Scope.provide(serverScope),
      ),
    );
    let closed = false;
    const closeOnce = async () => {
      if (closed) return;
      closed = true;
      await Effect.runPromise(Scope.close(serverScope, Exit.void));
    };
    context.after(closeOnce);

    const forbidden = await fetch(`${served.url}/capabilities/stream`, { headers: { Origin: "https://evil.example" } });
    assert.equal(forbidden.status, 403);

    const client = Http.client(served.url);
    assert.deepEqual(await Effect.runPromise(client.readState?.("switch.set") ?? Effect.void), { on: true });
    const stateless = await Effect.runPromise(Effect.flip(client.readState?.("switch.ping") ?? Effect.fail(new Session.CallFailed({ kind: "internal", message: "missing" }))));
    assert.equal(stateless.kind, "unknown-capability");

    const raw = await fetch(`${served.url}/capabilities/stream`);
    assert.equal(raw.status, 200);
    assert.equal(raw.headers.get("content-type"), "text/event-stream");
    assert.equal(raw.headers.get("cache-control"), "no-store");
    const reader = raw.body?.getReader();
    assert.ok(reader !== undefined);
    const decoder = new TextDecoder();
    let wire = "";
    const readUntil = async (predicate: (text: string) => boolean) => {
      while (!predicate(wire)) {
        const chunk = await reader.read();
        if (chunk.done) break;
        wire += decoder.decode(chunk.value, { stream: true });
      }
    };
    await readUntil((text) => text.includes("\n:\n\n"));
    assert.ok(wire.includes('"type":"availability"'));
    assert.ok(wire.includes('"type":"state"'));

    await Effect.runPromise(set(false));
    await Effect.runPromise(set(false));
    await readUntil((text) => text.includes('"available":false'));
    assert.deepEqual(await Effect.runPromise(client.readState?.("switch.action") ?? Effect.void), { on: false });
    const unavailableFrames = wire.split("event: next\n").filter((part) => part.includes('"available":false'));
    assert.equal(unavailableFrames.length, 1);

    const closing = closeOnce();
    await readUntil((text) => text.includes("event: complete\ndata:\n\n"));
    await reader.cancel();
    await closing;
    assert.ok(wire.includes("event: complete\ndata:\n\n"));
  });

  test("forwarded session reflects live availability in WebMCP and live state in Handles and session.state without eager connect", async (context) => {
    const { app } = makeStatefulEffectApp();
    const serverScope = Effect.runSync(Scope.make());
    const served = await Effect.runPromise(
      NodeServer.serve(Http.toWebHandler(app, { allowedOrigins: [], target: "api" }), { port: 0 }).pipe(Scope.provide(serverScope)),
    );
    context.after(() => Effect.runPromise(Scope.close(serverScope, Exit.void)));

    let connects = 0;
    const provider = await Effect.runPromise(
      Provider.lazy(
        Effect.sync(() => {
          connects += 1;
          return Http.client(served.url);
        }),
      ),
    );
    const forwarded = App.make({
      targets: { api: { surfaces: ["webmcp"] } },
      capabilities: [
        Capability.forward(
          { id: "switch.set", description: "Set the switch.", audience: ["api"], input: SwitchState, state: { schema: SwitchState } },
          Effect.succeed(provider),
        ),
        Capability.forward(
          { id: "switch.action", description: "Run while the switch is on.", audience: ["api"], state: { schema: SwitchState } },
          Effect.succeed(provider),
        ),
      ],
    });

    const scope = Effect.runSync(Scope.make());
    context.after(() => Effect.runPromise(Scope.close(scope, Exit.void)));

    const session = await Effect.runPromise(Session.make(forwarded, { target: "api" }).pipe(Scope.provide(scope)));
    const handles = await Effect.runPromise(Handles.make(forwarded, session).pipe(Scope.provide(scope)));
    assert.equal(connects, 0);

    const registered = new Map<string, WebMcp.ModelContextTool>();
    const host: WebMcp.ModelContext = {
      registerTool(tool, { signal }) {
        registered.set(tool.name, tool);
        signal.addEventListener("abort", () => {
          if (registered.get(tool.name) === tool) registered.delete(tool.name);
        });
      },
    };
    const installed = await Effect.runPromise(WebMcp.install(session, { host }).pipe(Scope.provide(scope)));
    assert.ok(Option.isSome(installed));

    const seenStates: unknown[] = [];
    const snapshot = handles.get("switch.set")?.snapshot;
    assert.ok(snapshot !== undefined);
    const sub = snapshot.subscribe((value) => seenStates.push(value));
    context.after(() => sub.unsubscribe());

    const streamedStates: unknown[] = [];
    const stateFiber = await Effect.runPromise(
      session.state("switch.set").pipe(
        Stream.runForEach((value) => Effect.sync(() => { streamedStates.push(value); })),
        Effect.forkIn(scope),
      ),
    );
    context.after(() => Effect.runPromise(Fiber.interrupt(stateFiber)));

    await waitFor(() => registered.has("switch.action") && seenStates.length > 0 && streamedStates.length > 0);
    assert.equal(connects, 1);
    const first = snapshot.getSnapshot();
    assert.deepEqual(first, { on: true });
    if (isJsonObject(first)) {
      const mutable: Record<string, unknown> = first;
      mutable.on = false;
    }
    assert.deepEqual(snapshot.getSnapshot(), { on: true });

    await Effect.runPromise(session.invoke("switch.set", { on: false }));
    await waitFor(() => !registered.has("switch.action"));
    assert.deepEqual(await Effect.runPromise(session.availability("switch.action")), unavailable("The switch is off."));
    assert.deepEqual(snapshot.getSnapshot(), { on: false });
    assert.deepEqual(streamedStates.at(-1), { on: false });

    await Effect.runPromise(session.invoke("switch.set", { on: true }));
    await waitFor(() => registered.has("switch.action"));
    assert.deepEqual(await Effect.runPromise(session.availability("switch.action")), AVAILABLE);
    assert.deepEqual(snapshot.getSnapshot(), { on: true });
    assert.deepEqual(streamedStates.at(-1), { on: true });
  });
});
