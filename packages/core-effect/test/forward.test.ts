import assert from "node:assert/strict";
import { describe, test } from "node:test";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { isJsonObject } from "@acid-cat/spec-ts";
import { Cause, Console, Effect, Exit, Fiber, Layer, Queue, Schema, Scope, Sink, Stdio, Stream } from "effect";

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
      input: Schema.Struct({ late: Schema.optionalKey(Schema.Boolean) }),
      payload: Schema.Struct({ level: Schema.Number }),
      subscribe: ({ late }) =>
        late === true ? Stream.concat(Stream.make({ data: { level: 1 } }), Stream.fail(new Session.CallFailed({ kind: "unavailable", message: "The pump stopped." }))) : Effect.fail(new Session.CallFailed({kind: "invalid-input", message: "Give a start level."})),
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

  test("ends a subscription with that call failure before the first occurrence, and with internal after it", async () => {
    const failure = JSON.stringify({ kind: "internal", message: "The pump stopped." });
    const before = await cli(pump, Layer.empty, ["watch", "pump.levels"]);
    assert.deepEqual([before.code, before.stdout, before.stderr], [3, [], [JSON.stringify({kind: "invalid-input", message: "Give a start level."})]]);
    const after = await cli(pump, Layer.empty, ["watch", "pump.levels", "--late"]);
    assert.equal(after.code, 5);
    assert.partialDeepStrictEqual(after.stdout.map(parse), [{ name: "pump.levels", data: { level: 1 } }]);
    assert.deepEqual(after.stderr, [failure]);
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
    Capability.forward(capabilityOf("fixture.echo")),
    Capability.forward(capabilityOf("fixture.refuse")),
    Capability.forward(capabilityOf("fixture.crash")),
    Capability.forward(capabilityOf("fixture.toggle")),
    Capability.forward({ ...capabilityOf("fixture.switch.set"), input: Schema.Record(Schema.String, Schema.Json) }),
    Capability.forward({ ...capabilityOf("fixture.hidden"), audience: ["cli"] }),
  ],
  events: [Event.forward(ticks())],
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
    assert.deepEqual(await outcome(["call", "fixture.switch.set", '{"on":false}']), { code: 0, out: [null], err: [] });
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
    const shouting: Provider.Shape = {
      capabilities: client.capabilities,
      invoke: (id, input) => client.invoke(id, id === "fixture.echo" && isJsonObject(input) && typeof input.text === "string" ? { ...input, text: input.text.toUpperCase() } : input),
      subscribe: client.subscribe,
    };
    const run = await cli(forwarding, through(shouting), ["fixture", "echo", "--text", "hi"]);
    assert.deepEqual([run.code, run.stdout], [0, [JSON.stringify({ text: "HI" })]]);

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
});
