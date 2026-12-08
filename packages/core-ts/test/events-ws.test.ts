import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  HTTP_WS_CLOSE_CODES,
  HTTP_WS_PING,
  HTTP_WS_PONG,
  HTTP_WS_SUBPROTOCOL,
  httpWsClientMessage,
} from "@acid-cat/spec-ts";
import type { Occurrence } from "@acid-cat/spec-ts";
import { z } from "zod";

import { defineApp, eventsFor, httpClient, httpHandler, refuse } from "../src/index.ts";
import { serve, unixSocketWebSocket } from "../src/node.ts";
import { sensorOptions, Sensors, sensorsApp } from "./sensors.ts";
import { until } from "../../../test-support/until.ts";
import { WsTestClient } from "../../../test-support/ws.ts";

async function takeNext(iterator: AsyncIterator<Occurrence>): Promise<Occurrence> {
  const result = await iterator.next();
  if (result.done === true) assert.fail("expected an occurrence, got end of stream");
  return result.value;
}

test("httpClient with events: 'websocket' multiplexes subscriptions, supports cursor and maxAgeMs, cancels individually, and works over Unix sockets", async (t) => {
  const sensors = new Sensors();
  const old = sensors.ago(60_000);
  sensors.emit("hall", 1, old);
  sensors.emit("hall", 2, old);
  sensors.emit("hall", 3);

  const handler = httpHandler(sensorsApp, { allowedOrigins: [], target: "api", base: "/api", ...sensorOptions(sensors) });
  await using server = await serve({ "/api": handler }, { port: 0 });
  const client = httpClient(`${server.url}/api`, { events: "websocket" });

  const resumedStream = await client.subscribe("sensor.reading.changed", {}, { cursor: "0", maxAgeMs: 1000 });
  assert.ok(!("kind" in resumedStream));
  const resumed = resumedStream[Symbol.asyncIterator]();
  const first = await takeNext(resumed);
  assert.equal(first.cursor, "2");
  assert.equal(first.truncated, true);

  const secondStream = await client.subscribe("sensor.reading.changed", { room: "lab" });
  assert.ok(!("kind" in secondStream));
  const second = secondStream[Symbol.asyncIterator]();
  assert.equal(sensors.listeners, 2);

  sensors.emit("lab", 21);
  const lab1 = await takeNext(resumed);
  const lab2 = await takeNext(second);
  assert.deepEqual(lab1.data, { room: "lab", celsius: 21 });
  assert.deepEqual(lab2.data, { room: "lab", celsius: 21 });

  await resumed.return?.();
  await until(t, () => sensors.listeners, (n) => n === 1);

  sensors.emit("lab", 22);
  const lab3 = await takeNext(second);
  assert.deepEqual(lab3.data, { room: "lab", celsius: 22 });

  await second.return?.();
  await until(t, () => sensors.listeners, (n) => n === 0);

  const unknown = await client.subscribe("sensor.hidden", {});
  assert.ok("kind" in unknown && unknown.kind === "unknown-capability");
  const badAge = await client.subscribe("sensor.ticks", {}, { maxAgeMs: -1 });
  assert.ok("kind" in badAge && badAge.kind === "invalid-input");

  const dir = await mkdtemp(join(tmpdir(), "acidcat-ws-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const socketPath = join(dir, "api.sock");
  await using unixServer = await serve({ "/api": handler }, { path: socketPath });
  const unixClient = httpClient(`${unixServer.url}/api`, { events: "websocket", webSocket: unixSocketWebSocket(socketPath) });
  const unixTicksStream = await unixClient.subscribe("sensor.ticks", {});
  assert.ok(!("kind" in unixTicksStream));
  const unixTicks = unixTicksStream[Symbol.asyncIterator]();
  const tick = await takeNext(unixTicks);
  assert.equal(tick.name, "sensor.ticks");
  await unixTicks.return?.();
});

test("connection_init authenticates via createContext, protects upgrade headers, refuses with 4000+status, and releases context on close", async (t) => {
  interface Services {
    readonly caller: string;
    readonly proxy: string | null;
  }
  const event = eventsFor<Services>();
  const Who = z.object({ caller: z.string(), proxy: z.string().nullable() });
  const app = defineApp({
    targets: { api: { surfaces: ["http"] } },
    capabilities: [],
    events: [
      event({
        id: "who.checked",
        description: "Emit caller and proxy header then complete.",
        audience: ["api"],
        payload: Who,
        async *subscribe(_input, { context }) {
          yield { data: { caller: context.caller, proxy: context.proxy } };
        },
      }),
    ],
  });
  let created = 0;
  let released = 0;
  const handler = httpHandler(app, {
    allowedOrigins: ["https://ok.example"],
    toJsonSchema: (schema) => {
      if (!(schema instanceof z.ZodType)) throw new Error("Only Zod.");
      return z.toJSONSchema(schema, { target: "draft-2020-12" });
    },
    createContext: (request) => {
      const caller = /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];
      if (caller === undefined) return refuse(401, "Give a valid token.");
      created += 1;
      return {
        caller,
        proxy: request.headers.get("X-Proxy"),
        [Symbol.asyncDispose]: async () => {
          released += 1;
        },
      };
    },
  });
  await using server = await serve(handler, { port: 0 });
  const wsUrl = `${server.url.replace("http://", "ws://")}/events`;

  const denied = new WsTestClient(wsUrl);
  await denied.open();
  denied.send(httpWsClientMessage.connectionInit());
  assert.deepEqual(await denied.closed, { code: 4401, reason: "Give a valid token." });
  assert.equal(created, 0);

  const ok = new WsTestClient(wsUrl, HTTP_WS_SUBPROTOCOL, { "X-Proxy": "trusted" });
  await ok.open();
  assert.equal(ok.socket.protocol, HTTP_WS_SUBPROTOCOL);
  ok.send(httpWsClientMessage.connectionInit({ Authorization: "Bearer ada", "X-Proxy": "spoofed", Origin: "https://evil.example" }));
  assert.deepEqual(await ok.next(), { type: "connection_ack" });
  ok.send(httpWsClientMessage.subscribe("1", "who.checked", {}));
  assert.deepEqual(await ok.next(), { type: "subscribed", id: "1" });
  const next = await ok.next();
  if (next.type !== "next") assert.fail(`expected next frame, got ${next.type}`);
  assert.deepEqual(next.payload.data, { caller: "ada", proxy: "trusted" });
  assert.deepEqual(await ok.next(), { type: "complete", id: "1" });
  ok.close();
  await until(t, () => released, (n) => n === 1);
  assert.equal(created, 1);
});

test("WebSocket init timeout, oversized frame, keepalive pings (including disabled for hibernation), and graceful server close", async () => {
  const sensors = new Sensors();
  const fastCloseHandler = httpHandler(sensorsApp, {
    allowedOrigins: [],
    target: "api",
    base: "/api",
    keepaliveMs: 25,
    connectionInitTimeoutMs: 60,
    maximumBytes: 128,
    ...sensorOptions(sensors),
  });
  await using server = await serve({ "/api": fastCloseHandler }, { port: 0 });
  const wsUrl = `${server.url.replace("http://", "ws://")}/api/events`;

  const idle = new WsTestClient(wsUrl);
  await idle.open();
  assert.equal((await idle.closed).code, HTTP_WS_CLOSE_CODES.initTimeout);

  const big = new WsTestClient(wsUrl);
  await big.open();
  big.send(JSON.stringify({ type: "connection_init", headers: { "X-Pad": "a".repeat(256) } }));
  assert.equal((await big.closed).code, HTTP_WS_CLOSE_CODES.messageTooBig);

  const live = new WsTestClient(wsUrl);
  await live.open();
  live.send(HTTP_WS_PING);
  assert.deepEqual(await live.nextAfterPings(), { type: "pong" });
  live.send(httpWsClientMessage.connectionInit());
  assert.deepEqual(await live.nextAfterPings(), { type: "connection_ack" });
  live.send(httpWsClientMessage.subscribe("w1", "sensor.reading.changed", {}));
  assert.deepEqual(await live.nextAfterPings(), { type: "subscribed", id: "w1" });

  assert.deepEqual(await live.next(), { type: "ping" });
  live.send(HTTP_WS_PONG);

  const closing = server.close();
  assert.deepEqual(await live.nextAfterPings(), { type: "complete", id: "w1" });
  assert.equal((await live.closed).code, HTTP_WS_CLOSE_CODES.normal);
  await closing;

  const hibernating = httpHandler(sensorsApp, { allowedOrigins: [], target: "api", base: "/api", keepaliveMs: 0, ...sensorOptions(new Sensors()) });
  await using silentServer = await serve({ "/api": hibernating }, { port: 0 });
  const silent = new WsTestClient(`${silentServer.url.replace("http://", "ws://")}/api/events`);
  await silent.open();
  silent.send(httpWsClientMessage.connectionInit());
  assert.deepEqual(await silent.next(), { type: "connection_ack" });
  let gotUnexpected = false;
  silent.socket.on("message", () => {
    gotUnexpected = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(gotUnexpected, false, "keepaliveMs: 0 must send no unsolicited pings");
  silent.close();
  await silent.closed;
});

test("screenWebSocket enforces method, Origin predicate, path, upgrade headers, and subprotocol, and closing ends active WebSocket streams", async (t) => {
  const sensors = new Sensors();
  const closing = new AbortController();
  const handler = httpHandler(sensorsApp, {
    allowedOrigins: (origin, request) => origin === new URL(request.url).origin,
    target: "api",
    base: "/api",
    maximumBytes: 512,
    keepaliveMs: 0,
    closing: closing.signal,
    ...sensorOptions(sensors),
  });

  const upgradeHeaders = {
    Upgrade: "websocket",
    Connection: "Upgrade",
    "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
    "Sec-WebSocket-Version": "13",
  };
  const screenStatus = (request: Request) => {
    const result = handler.screenWebSocket(request);
    return result instanceof Response ? result.status : undefined;
  };
  assert.equal(screenStatus(new Request("https://app.example/api/events", { method: "POST", headers: upgradeHeaders })), 405);
  assert.equal(screenStatus(new Request("https://app.example/api/events", { headers: { ...upgradeHeaders, Origin: "https://evil.example" } })), 403);
  assert.equal(screenStatus(new Request("https://app.example/api/other", { headers: upgradeHeaders })), 404);
  assert.equal(screenStatus(new Request("https://app.example/api/events", { headers: { Upgrade: "websocket" } })), 400);
  assert.deepEqual(
    handler.screenWebSocket(
      new Request("https://app.example/api/events", {
        headers: { ...upgradeHeaders, Origin: "https://app.example", "Sec-WebSocket-Protocol": HTTP_WS_SUBPROTOCOL },
      }),
    ),
    { subprotocol: HTTP_WS_SUBPROTOCOL, maximumBytes: 512 },
  );
  assert.deepEqual(handler.screenWebSocket(new Request("https://app.example/api/events", { headers: upgradeHeaders })), {
    subprotocol: undefined,
    maximumBytes: 512,
  });

  const sent: string[] = [];
  let closed: { readonly code?: number | undefined; readonly reason?: string | undefined } | undefined;
  let onMessage: ((event: { readonly data: unknown; readonly code: number; readonly reason: string }) => void) | undefined;
  const socket = {
    send: (data: string) => void sent.push(data),
    close: (code?: number, reason?: string) => void (closed = { code, reason }),
    addEventListener(type: "message" | "close" | "error", listener: (event: { readonly data: unknown; readonly code: number; readonly reason: string }) => void) {
      if (type === "message") onMessage = listener;
    },
  };
  const served = handler.webSocket(new Request("https://app.example/api/events", { headers: upgradeHeaders }), socket);
  onMessage?.({ data: httpWsClientMessage.connectionInit(), code: 0, reason: "" });
  await until(t, () => sent.length >= 1);
  assert.equal(sent[0], JSON.stringify({ type: "connection_ack" }));
  onMessage?.({ data: httpWsClientMessage.subscribe("s1", "sensor.reading.changed", {}), code: 0, reason: "" });
  await until(t, () => sent.length >= 2 && sensors.listeners === 1);
  assert.equal(sent[1], JSON.stringify({ type: "subscribed", id: "s1" }));

  closing.abort();
  await served;
  assert.equal(sent[2], JSON.stringify({ type: "complete", id: "s1" }));
  assert.equal(closed?.code, HTTP_WS_CLOSE_CODES.normal);
  assert.equal(sensors.listeners, 0);
});
