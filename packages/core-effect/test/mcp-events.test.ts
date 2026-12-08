import assert from "node:assert/strict";
import { test } from "node:test";

import { Cause, Effect, Fiber, Layer, Queue, Schema, Sink, Stdio, Stream } from "effect";

import { Mcp } from "../src/index.ts";
import { sseReader } from "../../../test-support/sse.ts";
import { events, feedForPromises, feedLayer } from "./events-fixture.ts";
import { recordingApp } from "./fixture.ts";
import { testClock } from "./test-clock.ts";

const ORIGIN = "https://fixture.example";
const SUBSCRIPTION_ID = "io.modelcontextprotocol/subscriptionId";
const EXTENSION = "io.modelcontextprotocol/events";

const Message = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Null])),
  method: Schema.optional(Schema.String),
  params: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  result: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  error: Schema.optional(Schema.Struct({ code: Schema.Number, message: Schema.String, data: Schema.optional(Schema.Unknown) })),
});
type Message = typeof Message.Type;
const decodeMessage = (text: string): Message => Schema.decodeUnknownSync(Schema.fromJsonString(Message))(text);

const Discovery = Schema.Struct({ capabilities: Schema.Struct({ extensions: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)) }) });
const EventList = Schema.Struct({
  resultType: Schema.Literal("complete"),
  events: Schema.Array(
    Schema.Struct({ name: Schema.String, description: Schema.String, delivery: Schema.Array(Schema.String), inputSchema: Schema.Unknown, payloadSchema: Schema.Unknown }),
  ),
});

const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };

function mcpRequest(method: string, params: Record<string, unknown> = {}, init: { readonly id?: string | number; readonly signal?: AbortSignal } = {}) {
  const headers = new Headers({
    Accept: "application/json, text/event-stream",
    "Content-Type": "application/json",
    "Mcp-Method": method,
    "MCP-Protocol-Version": "2026-07-28",
  });
  if (typeof params.name === "string") headers.set("Mcp-Name", params.name);
  return new Request(`${ORIGIN}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: init.id ?? 1, method, params: { ...params, _meta: meta } }),
    ...(init.signal === undefined ? {} : { signal: init.signal }),
  });
}

function sseMessages(response: Response) {
  const reader = sseReader(response);
  return async (): Promise<Message | undefined> => {
    for (let message = await reader.next(); message !== undefined; message = await reader.next()) {
      if (message.event !== "comment" && message.data !== "") return decodeMessage(message.data);
    }
    return undefined;
  };
}

const json = async (response: Response) => decodeMessage(await response.text());

test("through HTTP, a target with no events declares no extension, and events/list is an unknown method", async () => {
  const without = Mcp.toWebHandler(recordingApp().app, Layer.empty, { name: "fixture", version: "0.0.0", allowedOrigins: [ORIGIN] });
  const plain = Schema.decodeUnknownSync(Discovery)((await json(await without(mcpRequest("server/discover")))).result);
  assert.equal(plain.capabilities.extensions?.[EXTENSION], undefined);
  assert.equal((await json(await without(mcpRequest("events/list")))).error?.code, -32601);
});

test("through HTTP, events/list gives { type: object } for an event with no payload schema, and Mcp.handle, which keeps no state, does not deliver with poll", async () => {
  const handler = Mcp.toWebHandler(events, feedLayer, { name: "feed", version: "0.0.0", allowedOrigins: [ORIGIN] });
  const list = Schema.decodeUnknownSync(EventList)((await json(await handler(mcpRequest("events/list")))).result);
  assert.deepEqual(list.events.find((each) => each.name === "feed.crashing")?.payloadSchema, { type: "object" });

  const stateless = (request: Request) => Effect.runPromise(Mcp.handle(events, request, { name: "feed", version: "0.0.0", allowedOrigins: [ORIGIN] }).pipe(Effect.provide(feedLayer)));
  const statelessList = Schema.decodeUnknownSync(EventList)((await json(await stateless(mcpRequest("events/list")))).result);
  assert.deepEqual(statelessList.events[0]?.delivery, ["push"]);
  const poll = await json(await stateless(mcpRequest("events/poll", { name: "feed.ticked" })));
  assert.deepEqual(poll.error?.data, { feature: "deliveryMode", value: "poll" });
  assert.equal(poll.error?.code, -32026);
});

test("withEvents answers the requests of the events extension beside an MCP server of your own, and gives it each other request", async () => {
  const seen: string[] = [];
  const server = async (request: Request) => {
    const body = decodeMessage(await request.text());
    seen.push(body.method ?? "");
    return Response.json({ jsonrpc: "2.0", id: body.id ?? null, result: { tools: [] } });
  };
  const feed = feedForPromises();
  const handler = Mcp.withEvents(events, feed.layer, server, { allowedOrigins: [ORIGIN] });
  try {
    assert.deepEqual((await json(await handler(mcpRequest("tools/list")))).result, { tools: [] });
    const list = Schema.decodeUnknownSync(EventList)((await json(await handler(mcpRequest("events/list")))).result);
    assert.deepEqual(list.events.find((each) => each.name === "feed.ticked")?.delivery, ["push", "poll"]);
    assert.deepEqual(seen, ["tools/list"]);
    assert.equal((await handler(new Request(`${ORIGIN}/mcp`, { method: "GET" }))).status, 405);
    assert.deepEqual(Mcp.eventsExtensions, { [EXTENSION]: {} });

    const controller = new AbortController();
    const response = await handler(mcpRequest("events/stream", { name: "feed.ticked", arguments: { room: "hall" } }, { id: 3, signal: controller.signal }));
    const next = sseMessages(response);
    assert.equal((await next())?.method, "notifications/events/active");
    await feed.following(1);
    await feed.publish({ room: "hall", count: 1 });
    const event = await next();
    assert.deepEqual(event?.params?.data, { room: "hall", count: 1 });
    controller.abort();
    await feed.following(0);

    const started = await json(await handler(mcpRequest("events/poll", { name: "feed.ticked", arguments: { room: "hall" } })));
    assert.deepEqual(started.result?.events, []);
    assert.deepEqual(seen, ["tools/list"]);
  } finally {
    await handler.dispose();
  }
});

test("through HTTP, events/stream with no name in the body is a header mismatch", async () => {
  const handler = Mcp.toWebHandler(events, feedLayer, { name: "feed", version: "0.0.0", allowedOrigins: [ORIGIN] });
  const noName = await handler(mcpRequest("events/stream", {}));
  assert.equal(noName.status, 400);
  assert.equal((await json(noName)).error?.code, -32020);
});

test("through HTTP, a stream with nothing to send gets heartbeats with the last cursor", async () => {
  const feed = feedForPromises();
  const handler = Mcp.toWebHandler(events, feed.layer, { name: "feed", version: "0.0.0", allowedOrigins: [ORIGIN], heartbeatMs: 30 });
  const controller = new AbortController();
  const next = sseMessages(await handler(mcpRequest("events/stream", { name: "feed.ticked" }, { signal: controller.signal })));
  assert.equal((await next())?.method, "notifications/events/active");
  await feed.following(1);
  await feed.publish({ room: "a", count: 4 });
  assert.equal((await next())?.params?.cursor, "4");
  const heartbeat = await next();
  assert.equal(heartbeat?.method, "notifications/events/heartbeat");
  assert.deepEqual(heartbeat?.params, { cursor: "4", _meta: { [SUBSCRIPTION_ID]: 1 } });
  controller.abort();
  await feed.following(0);
});

async function isPending(promise: Promise<unknown>): Promise<boolean> {
  const pending = Symbol("pending");
  return (await Promise.race([promise, new Promise((resolve) => setImmediate(() => resolve(pending)))])) === pending;
}

test("through HTTP, the heartbeat comes when the stream has sent nothing for heartbeatMs on the clock of the server, counted from the last message", async () => {
  const feed = feedForPromises();
  const clock = testClock();
  const handler = Mcp.toWebHandler(events, Layer.merge(feed.layer, clock.layer), { name: "feed", version: "0.0.0", allowedOrigins: [ORIGIN] });
  const controller = new AbortController();
  try {
    const next = sseMessages(await handler(mcpRequest("events/stream", { name: "feed.ticked", heartbeatMs: 1000 }, { signal: controller.signal })));
    assert.equal((await next())?.method, "notifications/events/active");
    const first = next();
    await clock.adjust(999);
    assert.equal(await isPending(first), true);
    await clock.adjust(1);
    assert.equal((await first)?.method, "notifications/events/heartbeat");
    await feed.following(1);
    await clock.adjust(400);
    await feed.publish({ room: "a", count: 1 });
    assert.equal((await next())?.method, "notifications/events/event");
    const second = next();
    await clock.adjust(999);
    assert.equal(await isPending(second), true);
    await clock.adjust(1);
    assert.equal((await second)?.method, "notifications/events/heartbeat");
  } finally {
    controller.abort();
    await handler.dispose();
    await clock.close();
  }
});

test("through HTTP, notifications/events/active grants the heartbeatMs of the deployment when the request suggests none, and an invalid suggestion is the error -32602", async () => {
  const handler = Mcp.toWebHandler(events, feedLayer, { name: "feed", version: "0.0.0", allowedOrigins: [ORIGIN], heartbeatMs: 7000 });
  const active = async (heartbeatMs?: unknown) => {
    const controller = new AbortController();
    const response = await handler(mcpRequest("events/stream", { name: "feed.ticked", ...(heartbeatMs === undefined ? {} : { heartbeatMs }) }, { signal: controller.signal }));
    try {
      return response.headers.get("Content-Type")?.startsWith("text/event-stream") === true ? await sseMessages(response)() : await json(response);
    } finally {
      controller.abort();
    }
  };
  try {
    assert.deepEqual(await active(), { method: "notifications/events/active", params: { truncated: false, heartbeatMs: 7000, _meta: { [SUBSCRIPTION_ID]: 1 } } });
    for (const heartbeatMs of [-1, 1.5, "x"]) assert.equal((await active(heartbeatMs))?.error?.code, -32602, String(heartbeatMs));
  } finally {
    await handler.dispose();
  }
});

test("through stdio, a client of the initialize handshake gets no events", async () => {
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
    const next = Effect.map(Queue.take(stdout), (line) => decodeMessage(line.trim()));
    const served = yield* Mcp.serveStdio(events, { name: "feed", version: "0.0.0" }).pipe(Effect.provide(stdio), Effect.forkChild({ startImmediately: true }));
    yield* send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
    const initialized = yield* next;
    yield* send({ jsonrpc: "2.0", method: "notifications/initialized" });
    yield* send({ jsonrpc: "2.0", id: 2, method: "events/list" });
    const listed = yield* next;
    yield* Queue.end(stdin);
    yield* Fiber.join(served);
    return { initialized, listed };
  }).pipe(Effect.scoped, Effect.provide(feedLayer));
  const { initialized, listed } = await Effect.runPromise(program);
  const capabilities = Schema.decodeUnknownSync(Discovery)(initialized.result).capabilities;
  assert.equal(capabilities.extensions?.[EXTENSION], undefined);
  assert.equal(listed.error?.code, -32601);
});

test("through HTTP, closing ends an active events/stream as complete", async () => {
  const feed = feedForPromises();
  const closing = new AbortController();
  await using handler = Mcp.toWebHandler(events, feed.layer, {
    name: "feed",
    version: "0.0.0",
    allowedOrigins: (origin, request) => origin === new URL(request.url).origin,
    closing: closing.signal,
  });

  const denied = mcpRequest("events/list");
  denied.headers.set("Origin", "https://evil.example");
  assert.equal((await handler(denied)).status, 403);

  const allowed = mcpRequest("events/stream", { name: "feed.ticked" });
  allowed.headers.set("Origin", ORIGIN);
  const response = await handler(allowed);
  assert.equal(response.status, 200);
  const next = sseMessages(response);
  assert.equal((await next())?.method, "notifications/events/active");
  await feed.following(1);

  closing.abort();
  const done = await next();
  assert.equal(done?.id, 1);
  assert.equal(done?.result?.resultType, "complete");
  assert.equal(await next(), undefined);
  await feed.following(0);
});
