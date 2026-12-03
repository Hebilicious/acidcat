import assert from "node:assert/strict";
import { test } from "node:test";

import { Cause, Effect, Fiber, Queue, Schema, Sink, Stdio, Stream } from "effect";

import { Mcp } from "../src/index.ts";
import { fixtureLayer } from "./fixture.ts";
import { fixture } from "./fixture-skills.ts";
import { meta } from "./mcp-client.ts";

test("serveStdio tells each change of the tools, also when the availability changes back before the server reads the change", async (t) => {
  const program = Effect.gen(function* () {
    const stdin = yield* Queue.unbounded<string, Cause.Done>();
    const stdout = yield* Queue.unbounded<string>();
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const stdio = Stdio.layerTest({
      stdin: Stream.fromQueue(stdin).pipe(Stream.map((line) => encoder.encode(`${line}\n`))),
      stdout: () => Sink.forEach((chunk: string | Uint8Array) => Queue.offer(stdout, typeof chunk === "string" ? chunk : decoder.decode(chunk))),
    });
    const send = (message: object) => Queue.offer(stdin, JSON.stringify(message));
    const Message = Schema.Struct({ id: Schema.optional(Schema.Unknown), method: Schema.optional(Schema.String) });
    const message = Effect.map(Queue.take(stdout), (line) => Schema.decodeUnknownSync(Schema.fromJsonString(Message))(line.trim()));

    const served = yield* Mcp.serveStdio(fixture, { name: "fixture", version: "0.0.0" }).pipe(
      Effect.provide(fixtureLayer),
      Effect.provide(stdio),
      Effect.forkChild({ startImmediately: true }),
    );
    yield* send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
    yield* message;
    yield* send({ jsonrpc: "2.0", method: "notifications/initialized" });
    const until = Effect.fnUntraced(function* (answers: number, changes: number) {
      let answered = 0;
      let changed = 0;
      while (answered < answers || changed < changes) {
        const next = yield* message;
        if (next.method === "notifications/tools/list_changed") changed += 1;
        else answered += 1;
      }
    });
    const set = (id: number, on: boolean) =>
      send({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "fixture.switch.set", arguments: { on } } });
    yield* set(2, false);
    yield* until(1, 1);
    yield* set(3, true);
    yield* set(4, false);
    yield* until(2, 1);
    yield* Queue.end(stdin);
    yield* Fiber.join(served);
  });
  await Effect.runPromise(Effect.scoped(program), { signal: t.signal });
});

test("serveStdio with textOnly lists no outputSchema, and gives the value only as JSON text", async (t) => {
  const program = Effect.gen(function* () {
    const stdin = yield* Queue.unbounded<string, Cause.Done>();
    const stdout = yield* Queue.unbounded<string>();
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const stdio = Stdio.layerTest({
      stdin: Stream.fromQueue(stdin).pipe(Stream.map((line) => encoder.encode(`${line}\n`))),
      stdout: () => Sink.forEach((chunk: string | Uint8Array) => Queue.offer(stdout, typeof chunk === "string" ? chunk : decoder.decode(chunk))),
    });
    const Answer = Schema.Struct({ result: Schema.Record(Schema.String, Schema.Unknown) });
    const answer = (message: object) =>
      Effect.andThen(Queue.offer(stdin, JSON.stringify(message)), Effect.map(Queue.take(stdout), (line) => Schema.decodeUnknownSync(Schema.fromJsonString(Answer))(line.trim()).result));

    const served = yield* Mcp.serveStdio(fixture, { name: "fixture", version: "0.0.0", textOnly: true }).pipe(
      Effect.provide(fixtureLayer),
      Effect.provide(stdio),
      Effect.forkChild({ startImmediately: true }),
    );
    const listed = yield* answer({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: meta } });
    const { tools } = Schema.decodeUnknownSync(Schema.Struct({ tools: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)) }))(listed);
    const called = yield* answer({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "fixture.echo", arguments: { text: "hi" }, _meta: meta } });
    yield* Queue.end(stdin);
    yield* Fiber.join(served);
    return { tools, called };
  });
  const { tools, called } = await Effect.runPromise(Effect.scoped(program), { signal: t.signal });
  assert.deepEqual(tools.filter((tool) => "outputSchema" in tool), []);
  assert.equal("structuredContent" in called, false);
  assert.deepEqual(called["content"], [{ type: "text", text: '{"text":"hi"}' }]);
});
