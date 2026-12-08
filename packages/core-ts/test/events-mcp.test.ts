import assert from "node:assert/strict";
import { test } from "node:test";

import { isJsonObject } from "@acid-cat/spec-ts";
import type { JsonObject } from "@acid-cat/spec-ts";

import { defineApp, mcpHandler, mcpHandshake, ok, defineCapability, runMcpStdio } from "../src/index.ts";
import { sensorOptions, Sensors, sensorsApp, toJsonSchema } from "./sensors.ts";
import { mcpHeaders } from "./mcp-headers.ts";
import { sseReader } from "../../../test-support/sse.ts";
import type { SseMessage } from "../../../test-support/sse.ts";
import { until } from "../../../test-support/until.ts";
import { ManualClock } from "./manual-clock.ts";

const VERSION = "2026-07-28";
const META = { "io.modelcontextprotocol/protocolVersion": VERSION };
const SERVER_INFO = { "io.modelcontextprotocol/serverInfo": { name: "sensors", version: "0.0.0" } };
const sub = (id: number | string) => ({ "io.modelcontextprotocol/subscriptionId": id });

function objectOf(text: string): JsonObject {
  const value: unknown = JSON.parse(text);
  if (!isJsonObject(value)) throw new Error("The message is not an object.");
  return value;
}

function member(value: unknown, key: string): JsonObject {
  const inner = isJsonObject(value) ? value[key] : undefined;
  if (!isJsonObject(inner)) throw new Error(`The member ${key} is not an object.`);
  return inner;
}

function httpServer(sensors = new Sensors(), heartbeatMs?: number, clock?: ManualClock) {
  const handler = mcpHandler(sensorsApp, { name: "sensors", version: "0.0.0", allowedOrigins: [], ...sensorOptions(sensors), ...(heartbeatMs === undefined ? {} : { heartbeatMs }), ...(clock === undefined ? {} : { clock }) });
  const request = (method: string, params: object = {}, signal?: AbortSignal, id: number | string = 1) =>
    new Request("https://sensors.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...mcpHeaders(method, params), "MCP-Protocol-Version": VERSION },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: META } }),
      ...(signal === undefined ? {} : { signal }),
    });
  const rpc = async (method: string, params: object = {}) => objectOf(await (await handler(request(method, params))).text());
  return { handler, request, rpc, sensors };
}

test("MCP through HTTP: events/list bundles the payload schema of a $ref, and an event with no payload schema has an object schema", async () => {
  const { rpc } = httpServer();
  const listed = member(await rpc("events/list"), "result");
  const events = Array.isArray(listed["events"]) ? listed["events"] : [];
  const payloadOf = (name: string) => member(events.find((entry) => isJsonObject(entry) && entry["name"] === name), "payloadSchema");
  assert.deepEqual(payloadOf("sensor.reading.changed"), { type: "object", properties: { room: { type: "string" }, celsius: { type: "number" } }, required: ["room", "celsius"], additionalProperties: false });
  assert.deepEqual(payloadOf("sensor.ticks"), { type: "object" });
});

test("MCP through HTTP: events/subscribe and events/unsubscribe are Unsupported when webhook delivery is off", async () => {
  const { rpc } = httpServer();
  assert.deepEqual((await rpc("events/subscribe", { name: "sensor.ticks" }))["error"], { code: -32026, message: "Unsupported", data: { feature: "deliveryMode", value: "webhook" } });
  assert.deepEqual((await rpc("events/unsubscribe", { name: "sensor.ticks" }))["error"], { code: -32026, message: "Unsupported", data: { feature: "deliveryMode", value: "webhook" } });
});

test("MCP through HTTP: a server whose target has no events serves no events methods and no extension", async () => {
  const app = defineApp({
    targets: { mcp: { surfaces: ["mcp"] } },
    capabilities: [defineCapability({ id: "probe.ping", description: "Ping.", audience: ["mcp"], run: () => ok(null) })],
  });
  const handler = mcpHandler(app, { name: "probe", version: "0.0.0", allowedOrigins: [], toJsonSchema, context: undefined });
  const rpc = async (method: string) =>
    objectOf(
      await (
        await handler(
          new Request("https://probe.example/mcp", {
            method: "POST",
            headers: { "Content-Type": "application/json", ...mcpHeaders(method, { name: "probe.x" }), "MCP-Protocol-Version": VERSION },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { name: "probe.x", _meta: META } }),
          }),
        )
      ).text(),
    );
  assert.deepEqual(member(member(await rpc("server/discover"), "result"), "capabilities"), { tools: { listChanged: false } });
  for (const method of ["events/list", "events/stream", "events/poll"]) assert.equal(member(await rpc(method), "error")["code"], -32601);
});

test("MCP through HTTP: a cursor that is not a string, or a maxAgeMs that is not an integer of 0 or more, is -32602, after an unknown event", async () => {
  const { rpc, sensors } = httpServer();
  assert.equal(member(await rpc("events/stream", { name: "sensor.ticks", cursor: 5 }), "error")["code"], -32602);
  for (const maxAgeMs of [1.5, -1, "soon"]) {
    assert.equal(member(await rpc("events/stream", { name: "sensor.reading.changed", maxAgeMs }), "error")["code"], -32602, String(maxAgeMs));
    assert.equal(member(await rpc("events/stream", { name: "sensor.hidden", maxAgeMs }), "error")["code"], -32023, String(maxAgeMs));
  }
  assert.equal(sensors.listeners, 0);
});

test("MCP through HTTP: maxAgeMs reaches the provider, and an idle stream gets heartbeats", async () => {
  const sensors = new Sensors();
  const old = sensors.ago(60_000);
  sensors.emit("hall", 1, old);
  sensors.emit("hall", 2, old);
  sensors.emit("hall", 3);
  const { handler, request } = httpServer(sensors, 20);
  const reader = sseReader(await handler(request("events/stream", { name: "sensor.reading.changed", cursor: "0", maxAgeMs: 1000 })));
  const read = async () => objectOf((await reader.next())?.data ?? "null");
  assert.equal(member(await read(), "params")["truncated"], false);
  assert.deepEqual(await read(), { jsonrpc: "2.0", method: "notifications/events/active", params: { truncated: true, cursor: "2", heartbeatMs: 20, _meta: sub(1) } });
  await read();
  assert.deepEqual(await read(), { jsonrpc: "2.0", method: "notifications/events/heartbeat", params: { cursor: "2", _meta: sub(1) } });
  await reader.cancel();
});

async function isPending(promise: Promise<unknown>): Promise<boolean> {
  const pending = Symbol("pending");
  return (await Promise.race([promise, new Promise((resolve) => setImmediate(() => resolve(pending)))])) === pending;
}

test("MCP through HTTP: the heartbeat comes when the stream has sent nothing for heartbeatMs on the clock of the server, counted from the last message", async (t) => {
  const clock = new ManualClock();
  const { handler, request, sensors } = httpServer(new Sensors(), undefined, clock);
  const reader = sseReader(await handler(request("events/stream", { name: "sensor.reading.changed", heartbeatMs: 1000 })));
  const method = async (read: Promise<SseMessage | undefined>) => objectOf((await read)?.data ?? "null")["method"];
  const timerStarted = () => until(t, () => clock.pending, (pending) => pending === 1);
  try {
    assert.equal(await method(reader.next()), "notifications/events/active");
    const first = reader.next();
    await timerStarted();
    clock.advance(999);
    assert.equal(await isPending(first), true);
    clock.advance(1);
    assert.equal(await method(first), "notifications/events/heartbeat");
    const event = reader.next();
    await timerStarted();
    clock.advance(400);
    sensors.emit("hall", 20);
    assert.equal(await method(event), "notifications/events/event");
    const second = reader.next();
    await timerStarted();
    clock.advance(999);
    assert.equal(await isPending(second), true);
    clock.advance(1);
    assert.equal(await method(second), "notifications/events/heartbeat");
  } finally {
    await reader.cancel();
  }
});

test("MCP through HTTP: notifications/events/active grants the heartbeatMs of the deployment when the request suggests none, and an invalid suggestion is the error -32602", async () => {
  const { handler, request, rpc } = httpServer(new Sensors(), 7000);
  const reader = sseReader(await handler(request("events/stream", { name: "sensor.reading.changed" })));
  try {
    assert.deepEqual(objectOf((await reader.next())?.data ?? "null"), { jsonrpc: "2.0", method: "notifications/events/active", params: { truncated: false, heartbeatMs: 7000, _meta: sub(1) } });
  } finally {
    await reader.cancel();
  }
  for (const heartbeatMs of [-1, 1.5, "x"]) {
    assert.equal(member(await rpc("events/stream", { name: "sensor.reading.changed", heartbeatMs }), "error")["code"], -32602, String(heartbeatMs));
  }
});

test("MCP through HTTP: a client with the initialize handshake gets no events", async () => {
  const { handler } = httpServer();
  const wrapped = mcpHandshake(handler);
  const post = async (body: object) =>
    objectOf(await (await wrapped(new Request("https://sensors.example/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", ...body }) }))).text());
  await post({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } });
  assert.equal(member(await post({ id: 2, method: "events/list", params: {} }), "error")["code"], -32601);
});

function stdio(sensors = new Sensors(), heartbeatMs?: number) {
  const queue: string[] = [];
  let ended = false;
  let wake = () => {};
  async function* input(): AsyncGenerator<string> {
    for (;;) {
      const line = queue.shift();
      if (line !== undefined) {
        yield `${line}\n`;
        continue;
      }
      if (ended) return;
      await new Promise<void>((resolve) => (wake = resolve));
    }
  }
  const written: JsonObject[] = [];
  const served = runMcpStdio(sensorsApp, { name: "sensors", version: "0.0.0", ...sensorOptions(sensors), ...(heartbeatMs === undefined ? {} : { heartbeatMs }) }, {
    input: input(),
    write: (text) => written.push(objectOf(text)),
  });
  return {
    written,
    served,
    send: (message: object) => {
      queue.push(JSON.stringify({ jsonrpc: "2.0", ...message }));
      wake();
    },
    end: () => {
      ended = true;
      wake();
    },
    of: (id: number | string) =>
      written.filter((message) => message["id"] === id || (isJsonObject(message["params"]) && isJsonObject(message["params"]["_meta"]) && message["params"]["_meta"]["io.modelcontextprotocol/subscriptionId"] === id)),
  };
}

test("MCP through stdio: the end of standard input completes each open stream, and its provider stops", async (t) => {
  const sensors = new Sensors();
  const io = stdio(sensors);
  io.send({ id: 1, method: "events/stream", params: { name: "sensor.reading.changed", _meta: META } });
  await until(t, () => sensors.listeners, (listeners) => listeners === 1);
  io.end();
  await io.served;
  assert.deepEqual(io.of(1).at(-1), { jsonrpc: "2.0", id: 1, result: { resultType: "complete", _meta: { ...SERVER_INFO, ...sub(1) } } });
  assert.equal(sensors.listeners, 0);
});

test("MCP through stdio: an idle stream gets heartbeats", async (t) => {
  const io = stdio(new Sensors(), 20);
  io.send({ id: 1, method: "events/stream", params: { name: "sensor.reading.changed", _meta: META } });
  const heartbeat = () => io.of(1).find((message) => message["method"] === "notifications/events/heartbeat");
  try {
    await until(t, () => heartbeat() !== undefined);
    assert.deepEqual(io.of(1)[0], { jsonrpc: "2.0", method: "notifications/events/active", params: { truncated: false, heartbeatMs: 20, _meta: sub(1) } });
    assert.deepEqual(heartbeat(), { jsonrpc: "2.0", method: "notifications/events/heartbeat", params: { cursor: null, _meta: sub(1) } });
  } finally {
    io.end();
    await io.served;
  }
});

test("MCP through stdio: a request with no _meta is -32601, and initialize gives no events extension", async (t) => {
  const io = stdio();
  io.send({ id: 1, method: "events/stream", params: { name: "sensor.reading.changed" } });
  io.send({ id: 2, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } });
  await until(t, () => io.of(1).length === 1 && io.of(2).length === 1);
  assert.equal(member(io.of(1)[0], "error")["code"], -32601);
  assert.deepEqual(member(member(io.of(2)[0], "result"), "capabilities"), { tools: { listChanged: true } });
  io.end();
  await io.served;
});

test("MCP through HTTP: closing ends an active events/stream as complete, and allowedOrigins accepts a predicate", async (t) => {
  const sensors = new Sensors();
  const closing = new AbortController();
  const handler = mcpHandler(sensorsApp, {
    name: "sensors",
    version: "0.0.0",
    allowedOrigins: (origin, request) => origin === new URL(request.url).origin,
    closing: closing.signal,
    ...sensorOptions(sensors),
  });
  await using _ = handler;
  const requestFor = (method: string, params: object, origin?: string) =>
    new Request("https://sensors.example/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...mcpHeaders(method, params),
        "MCP-Protocol-Version": VERSION,
        ...(origin === undefined ? {} : { Origin: origin }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
    });

  assert.equal((await handler(requestFor("events/list", {}, "https://evil.example"))).status, 403);
  assert.equal((await handler(requestFor("events/list", {}, "https://sensors.example"))).status, 200);

  const response = await handler(requestFor("events/stream", { name: "sensor.reading.changed" }, "https://sensors.example"));
  assert.equal(response.status, 200);
  const reader = sseReader(response);
  const first = await reader.next();
  assert.equal(objectOf(first?.data ?? "")["method"], "notifications/events/active");
  await until(t, () => sensors.listeners, (listeners) => listeners === 1);

  closing.abort();
  const last = await reader.next();
  assert.deepEqual(objectOf(last?.data ?? ""), { jsonrpc: "2.0", id: 1, result: { resultType: "complete", _meta: { ...SERVER_INFO, ...sub(1) } } });
  assert.equal(await reader.next(), undefined);
  await until(t, () => sensors.listeners, (listeners) => listeners === 0);
});

