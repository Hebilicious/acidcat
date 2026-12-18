import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";

import {
  callFailure,
  HTTP_WS_CLOSE_CODES,
  HTTP_WS_SUBPROTOCOL,
  httpWsClientMessage,
  httpWsServerMessage,
  parseHttpWsClientMessage,
  parseHttpWsServerMessage,
} from "@acid-cat/spec-ts";
import type { CallFailure, Occurrence } from "@acid-cat/spec-ts";
import { assertTestCoverage, createSut, propertyTest, testPaths } from "@xstate/test";
import * as fc from "fast-check";
import { WebSocket as NodeWebSocket } from "ws";

import { httpWebSocketUrl, screenHttpWsUpgrade, serveHttpWebSocket, textFrameOf } from "../src/http-ws.ts";
import type { HttpWebSocket, WsServerSink, WsSession, WsSessionBackend } from "../src/http-ws.ts";
import { HttpWsPool } from "../src/http-ws-client.ts";
import type { HttpClientWebSocket } from "../src/http-ws-client.ts";
import { nodeServer, router } from "../src/node-server.ts";
import { attachNodeWebSockets } from "../src/node-ws.ts";
import { servedUntil } from "../src/server-closing.ts";
import { wsPoolModel, wsServerModel } from "./http-ws.model.ts";
import type { WsPoolContext, WsServerContext } from "./http-ws.model.ts";

test("screenHttpWsUpgrade checks method, origin, path and upgrade headers", () => {
  const base = "http://localhost/api/events";
  const headers = { Upgrade: "websocket", Connection: "Upgrade", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13" };
  const statusOf = (result: ReturnType<typeof screenHttpWsUpgrade>) => (result instanceof Response ? result.status : undefined);
  assert.equal(statusOf(screenHttpWsUpgrade(new Request(base, { method: "POST", headers }), { base: "/api" })), 405);
  assert.equal(statusOf(screenHttpWsUpgrade(new Request(base, { headers: { ...headers, Origin: "https://evil.example" } }), { base: "/api", allowedOrigins: [] })), 403);
  assert.equal(
    statusOf(
      screenHttpWsUpgrade(new Request(base, { headers: { ...headers, Origin: "http://localhost" } }), {
        base: "/api",
        allowedOrigins: (origin, request) => origin === new URL(request.url).origin,
      }),
    ),
    undefined,
  );
  assert.equal(
    statusOf(
      screenHttpWsUpgrade(new Request(base, { headers: { ...headers, Origin: "https://evil.example" } }), {
        base: "/api",
        allowedOrigins: (origin, request) => origin === new URL(request.url).origin,
      }),
    ),
    403,
  );
  assert.equal(statusOf(screenHttpWsUpgrade(new Request("http://localhost/api/other", { headers }), { base: "/api" })), 404);
  assert.equal(statusOf(screenHttpWsUpgrade(new Request(base, { headers: { Upgrade: "websocket" } }), { base: "/api" })), 400);
  assert.deepEqual(
    screenHttpWsUpgrade(new Request(base, { headers: { ...headers, "Sec-WebSocket-Protocol": HTTP_WS_SUBPROTOCOL } }), { base: "/api", maximumBytes: 512 }),
    { subprotocol: HTTP_WS_SUBPROTOCOL, maximumBytes: 512 },
  );
  assert.equal(httpWebSocketUrl("http://127.0.0.1:8080/api"), "ws://127.0.0.1:8080/api/events");
  assert.equal(httpWebSocketUrl("https://example.com/api"), "wss://example.com/api/events");
  assert.deepEqual(textFrameOf("hi"), { text: "hi", bytes: 2 });
  assert.equal(textFrameOf(new Uint8Array([1, 2])), undefined);
});

test("attachNodeWebSockets routes upgrades, multiplexes via HttpWsPool, and closes cleanly when the last subscription ends", async () => {
  let connections = 0;
  const activeSubs = new Map<string, HttpWebSocket>();
  const handler = Object.assign(() => new Response(null, { status: 200 }), {
    screenWebSocket: (request: Request) => screenHttpWsUpgrade(request, { base: "/api", allowedOrigins: [] }),
    webSocket: (_request: Request, socket: HttpWebSocket) =>
      new Promise<void>((resolve) => {
        connections += 1;
        socket.addEventListener("message", (event) => {
          const frame = textFrameOf(event.data);
          if (frame === undefined) return;
          const message = parseHttpWsClientMessage(frame.text);
          if (message?.type === "connection_init") {
            socket.send(httpWsServerMessage.connectionAck());
          } else if (message?.type === "subscribe") {
            activeSubs.set(message.id, socket);
            socket.send(httpWsServerMessage.subscribed(message.id));
            socket.send(
              httpWsServerMessage.next(message.id, {
                eventId: message.id,
                name: message.event,
                timestamp: "2026-01-01T00:00:00.000Z",
                data: { id: message.id },
              }),
            );
          } else if (message?.type === "complete") {
            activeSubs.delete(message.id);
          }
        });
        socket.addEventListener("close", () => resolve());
      }),
  });

  const closing = new AbortController();
  const server = nodeServer((_req, res) => res.writeHead(404).end());
  const ws = attachNodeWebSockets(server, router({ "/api": handler }), closing.signal);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;

  try {
    const pool = new HttpWsPool({ base: `http://127.0.0.1:${port}/api`, headers: { Authorization: "Bearer secret" } });
    const received1: Occurrence[] = [];
    const received2: Occurrence[] = [];
    const sub1 = await pool.subscribe(
      "a.b",
      {},
      {},
      { onNext: (o) => received1.push(o), onComplete: () => undefined, onError: () => undefined },
    );
    const sub2 = await pool.subscribe(
      "a.b",
      {},
      {},
      { onNext: (o) => received2.push(o), onComplete: () => undefined, onError: () => undefined },
    );
    assert.ok(!("kind" in sub1));
    assert.ok(!("kind" in sub2));
    assert.equal(connections, 1, "concurrent subscriptions share one WebSocket");
    sub1.cancel();
    sub2.cancel();
    await ws.waitForClose();

    const rejected = new NodeWebSocket(`ws://127.0.0.1:${port}/api/events`, HTTP_WS_SUBPROTOCOL, { origin: "https://evil.example" });
    const status = await new Promise<number | undefined>((resolve) => {
      rejected.on("unexpected-response", (req, res) => {
        req.destroy();
        resolve(res.statusCode);
      });
    });
    assert.equal(status, 403);
  } finally {
    closing.abort();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await ws.waitForClose();
  }
});

test("HttpWsPool reports pre-start errors, refusal without leaking secrets, and unavailable when unreachable", async () => {
  const handler = Object.assign(() => new Response(null, { status: 200 }), {
    screenWebSocket: (request: Request) => screenHttpWsUpgrade(request, { base: "/api" }),
    webSocket: (_request: Request, socket: HttpWebSocket) =>
      new Promise<void>((resolve) => {
        socket.addEventListener("message", (event) => {
          const frame = textFrameOf(event.data);
          if (frame === undefined) return;
          const message = parseHttpWsClientMessage(frame.text);
          if (message?.type === "connection_init") {
            if (message.headers?.Authorization === "Bearer ok") socket.send(httpWsServerMessage.connectionAck());
            else socket.close(HTTP_WS_CLOSE_CODES.unauthorized, "Give a valid token.");
          } else if (message?.type === "subscribe") {
            socket.send(httpWsServerMessage.error(message.id, callFailure("unknown-capability", "No such event.")));
          }
        });
        socket.addEventListener("close", () => resolve());
      }),
  });

  const closing = new AbortController();
  const server = nodeServer((_req, res) => res.writeHead(404).end());
  const ws = attachNodeWebSockets(server, router({ "/api": handler }), closing.signal);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;

  try {
    const refusedPool = new HttpWsPool({ base: `http://127.0.0.1:${port}/api`, headers: { Authorization: "Bearer s3cr3t" } });
    const refused = await refusedPool.subscribe("a.b", {}, {}, { onNext: () => undefined, onComplete: () => undefined, onError: () => undefined });
    assert.ok("kind" in refused);
    assert.equal(refused.kind, "internal");
    assert.ok(!refused.message.includes("s3cr3t"));

    const okPool = new HttpWsPool({ base: `http://127.0.0.1:${port}/api`, headers: { Authorization: "Bearer ok" } });
    const unknown = await okPool.subscribe("a.missing", {}, {}, { onNext: () => undefined, onComplete: () => undefined, onError: () => undefined });
    assert.deepEqual<CallFailure | { cancel(): void }>(unknown, callFailure("unknown-capability", "No such event."));
  } finally {
    closing.abort();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await ws.waitForClose();
  }

  const downPool = new HttpWsPool({ base: `http://127.0.0.1:${port}/api`, headers: { Authorization: "Bearer s3cr3t" } });
  const down = await downPool.subscribe("a.b", {}, {}, { onNext: () => undefined, onComplete: () => undefined, onError: () => undefined });
  assert.ok("kind" in down);
  assert.equal(down.kind, "unavailable");
  assert.ok(!down.message.includes("s3cr3t"));
});

const flushMicrotasks = async (turns = 6): Promise<void> => {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
};

const modelOccurrence = (id: string, seq: number): Occurrence => ({
  eventId: `${id}-${seq}`,
  name: "ws.tick",
  timestamp: "2026-01-01T00:00:00.000Z",
  data: { seq },
  cursor: String(seq),
});

interface MockSub {
  readonly id: string;
  readonly sink: WsServerSink;
  readonly finish: () => void;
  ended: boolean;
}

function createServerHarness() {
  const serverClosing = new AbortController();
  const handlerClosing = new AbortController();
  const request = servedUntil(new Request("https://app.example/events"), serverClosing.signal);

  type ServerSocketEvent = { readonly data: unknown; readonly code: number; readonly reason: string };
  const messageListeners: ((event: ServerSocketEvent) => void)[] = [];
  const closeListeners: ((event: ServerSocketEvent) => void)[] = [];

  let phase: "waitingInit" | "ready" | "closed" = "waitingInit";
  let closeCode: number | null = null;
  let pongs = 0;
  let deliveredA = 0;
  const completedByServer: string[] = [];
  let sessionClosedCount = 0;
  let sessionReleasedCount = 0;
  let seq = 0;
  const subs = new Map<string, MockSub>();

  const socket: HttpWebSocket = {
    send(data) {
      const parsed = parseHttpWsServerMessage(data);
      assert.ok(parsed !== undefined, `server sent invalid frame: ${data}`);
      if (parsed.type === "pong") pongs += 1;
      else if (parsed.type === "connection_ack") phase = "ready";
      else if (parsed.type === "next" && parsed.id === "s1") deliveredA += 1;
      else if (parsed.type === "complete") completedByServer.push(parsed.id);
    },
    close(code) {
      phase = "closed";
      closeCode = code ?? HTTP_WS_CLOSE_CODES.normal;
    },
    addEventListener(type: "message" | "close" | "error", listener: (event: ServerSocketEvent) => void) {
      if (type === "message") messageListeners.push(listener);
      else if (type === "close") closeListeners.push(listener);
    },
  };

  const backend: WsSessionBackend = {
    async open(initRequest) {
      if (initRequest.headers.get("Authorization") === "Bearer deny") {
        return { refusal: { status: 403, message: "Forbidden." } };
      }
      const session: WsSession = {
        async subscribe(event, _input, _resume, sink, signal) {
          const id = event;
          const { promise, resolve } = Promise.withResolvers<void>();
          const sub: MockSub = {
            id,
            sink,
            ended: false,
            finish: () => {
              if (sub.ended) return;
              sub.ended = true;
              subs.delete(id);
              resolve();
            },
          };
          subs.set(id, sub);
          signal.addEventListener("abort", () => sub.finish(), { once: true });
          return {
            start: () => promise,
            cancel: () => sub.finish(),
          };
        },
        async close() {
          sessionClosedCount += 1;
          for (const sub of subs.values()) {
            if (!sub.ended) {
              sub.sink.onComplete();
              sub.finish();
            }
          }
        },
        async release() {
          sessionReleasedCount += 1;
        },
      };
      return { session };
    },
  };

  const served = serveHttpWebSocket(request, socket, backend, {
    keepaliveMs: 0,
    connectionInitTimeoutMs: 0,
    closing: handlerClosing.signal,
  });

  const deliverClientFrame = async (data: string) => {
    for (const listener of messageListeners) listener({ data, code: 0, reason: "" });
    await flushMicrotasks();
  };

  const clientClose = async () => {
    phase = "closed";
    for (const listener of closeListeners) listener({ data: undefined, code: 1000, reason: "" });
    await served;
  };

  return {
    sendInitAccept: () => deliverClientFrame(httpWsClientMessage.connectionInit({ Authorization: "Bearer ok" })),
    sendInitRefuse: () => deliverClientFrame(httpWsClientMessage.connectionInit({ Authorization: "Bearer deny" })),
    sendPing: () => deliverClientFrame(httpWsClientMessage.ping()),
    sendSubscribe: (id: string) => deliverClientFrame(httpWsClientMessage.subscribe(id, id, {})),
    sendComplete: (id: string) => deliverClientFrame(httpWsClientMessage.complete(id)),
    emitA: async () => {
      const sub = subs.get("s1");
      if (sub === undefined || sub.ended) return;
      seq += 1;
      sub.sink.onNext(modelOccurrence("s1", seq));
      await flushMicrotasks();
    },
    providerCompleteA: async () => {
      const sub = subs.get("s1");
      if (sub === undefined || sub.ended) return;
      sub.sink.onComplete();
      sub.finish();
      await flushMicrotasks();
    },
    serverClose: async () => {
      serverClosing.abort();
      await served;
    },
    clientClose,
    read: () => {
      assert.ok(sessionReleasedCount <= 1, `session released ${sessionReleasedCount} times`);
      return {
        phase,
        activeSubs: [...subs.keys()].sort(),
        closeCode,
        pongs,
        deliveredA,
        completedByServer: [...completedByServer].sort(),
        sessionClosed: sessionClosedCount >= 1,
        sessionReleased: sessionReleasedCount === 1,
      };
    },
    dispose: async () => {
      if (phase !== "closed") {
        serverClosing.abort();
        await served;
      } else {
        await served;
      }
    },
  };
}

const wsServerSut = createSut(wsServerModel, {
  create() {
    const harness = createServerHarness();
    return {
      events: {
        PING: () => harness.sendPing(),
        INIT_ACCEPT: () => harness.sendInitAccept(),
        INIT_REFUSE: () => harness.sendInitRefuse(),
        SUBSCRIBE_A: () => harness.sendSubscribe("s1"),
        SUBSCRIBE_B: () => harness.sendSubscribe("s2"),
        EMIT_A: () => harness.emitA(),
        COMPLETE_SUB_A: () => harness.sendComplete("s1"),
        COMPLETE_UNKNOWN: () => harness.sendComplete("ghost"),
        PROVIDER_COMPLETE_A: () => harness.providerCompleteA(),
        SERVER_CLOSE: () => harness.serverClose(),
        CLIENT_CLOSE: () => harness.clientClose(),
      },
      read: () => harness.read(),
      dispose: () => harness.dispose(),
    };
  },
  projectModel: (snapshot) => ({
    phase: snapshot.value,
    activeSubs: snapshot.context.activeSubs,
    closeCode: snapshot.context.closeCode,
    pongs: snapshot.context.pongs,
    deliveredA: snapshot.context.deliveredA,
    completedByServer: snapshot.context.completedByServer,
    sessionClosed: snapshot.context.sessionClosed,
    sessionReleased: snapshot.context.sessionReleased,
  }),
});

test("serveHttpWebSocket + closingSignal follows the WebSocket lifecycle model across paths, unhandled events, and random schedules", async () => {
  const serializeServerState = (snapshot: { readonly value: unknown; readonly context: WsServerContext }) =>
    JSON.stringify({
      v: snapshot.value,
      a: snapshot.context.activeSubs,
      c: snapshot.context.closeCode,
      p: snapshot.context.pongs > 0 ? 1 : 0,
      d: snapshot.context.deliveredA > 0 ? 1 : 0,
      k: snapshot.context.completedByServer.length > 0,
    });

  const { coverage } = await testPaths(wsServerModel, {
    pathGenerator: "edges",
    serializeState: serializeServerState,
    sut: wsServerSut,
  });
  assertTestCoverage(coverage, { transitions: 1 });

  await testPaths(wsServerModel, {
    serializeState: serializeServerState,
    cover: {
      requirements: {
        "emit and client complete while second subscription stays active until graceful close": [
          ({ event }) => event.type === "INIT_ACCEPT",
          ({ event }) => event.type === "SUBSCRIBE_A",
          ({ event }) => event.type === "SUBSCRIBE_B",
          ({ event }) => event.type === "EMIT_A",
          ({ event }) => event.type === "COMPLETE_SUB_A",
          ({ event }) => event.type === "COMPLETE_UNKNOWN",
          ({ event }) => event.type === "SERVER_CLOSE",
        ],
        "provider complete finishes subscription cleanly before client close": [
          ({ event }) => event.type === "INIT_ACCEPT",
          ({ event }) => event.type === "SUBSCRIBE_A",
          ({ event }) => event.type === "EMIT_A",
          ({ event }) => event.type === "PROVIDER_COMPLETE_A",
          ({ event }) => event.type === "CLIENT_CLOSE",
        ],
      },
    },
    sut: wsServerSut,
  });

  await testPaths(wsServerModel, {
    serializeState: serializeServerState,
    checkUnhandled: {
      PING: ({ snapshot }) => snapshot.matches("closed"),
      SUBSCRIBE_A: ({ snapshot }) => snapshot.matches("closed"),
      COMPLETE_SUB_A: ({ snapshot }) => snapshot.matches("closed"),
      SERVER_CLOSE: ({ snapshot }) => snapshot.matches("closed"),
      INIT_ACCEPT: ({ snapshot }) => snapshot.matches("closed"),
    },
    sut: wsServerSut,
  });

  await propertyTest(wsServerModel, {
    seed: 11,
    numRuns: 40,
    maxCommands: 14,
    events: {
      PING: fc.constant({}),
      INIT_ACCEPT: fc.constant({}),
      INIT_REFUSE: fc.constant({}),
      SUBSCRIBE_A: fc.constant({}),
      SUBSCRIBE_B: fc.constant({}),
      EMIT_A: fc.constant({}),
      COMPLETE_SUB_A: fc.constant({}),
      COMPLETE_UNKNOWN: fc.constant({}),
      PROVIDER_COMPLETE_A: fc.constant({}),
      SERVER_CLOSE: fc.constant({}),
      CLIENT_CLOSE: fc.constant({}),
    },
    sut: wsServerSut,
  });
});

function createPairedSockets() {
  type PairedEvent = { readonly data: unknown; readonly code: number; readonly reason: string };
  const clientOpen: ((event: PairedEvent) => void)[] = [];
  const clientMessage: ((event: PairedEvent) => void)[] = [];
  const clientClose: ((event: PairedEvent) => void)[] = [];
  const serverMessage: ((event: PairedEvent) => void)[] = [];
  const serverClose: ((event: PairedEvent) => void)[] = [];
  let closed = false;

  const fireClose = (code: number, reason: string) => {
    if (closed) return;
    closed = true;
    for (const fn of clientClose) fn({ data: undefined, code, reason });
    for (const fn of serverClose) fn({ data: undefined, code, reason });
  };

  const client: HttpClientWebSocket = {
    send(data) {
      if (closed) throw new Error("socket closed");
      queueMicrotask(() => {
        if (!closed) for (const fn of serverMessage) fn({ data, code: 0, reason: "" });
      });
    },
    close(code = HTTP_WS_CLOSE_CODES.normal, reason = "") {
      fireClose(code, reason);
    },
    addEventListener(type: "open" | "message" | "close" | "error", listener: (event: PairedEvent) => void) {
      if (type === "open") clientOpen.push(listener);
      else if (type === "message") clientMessage.push(listener);
      else if (type === "close") clientClose.push(listener);
    },
  };

  const server: HttpWebSocket = {
    send(data) {
      if (closed) throw new Error("socket closed");
      queueMicrotask(() => {
        if (!closed) for (const fn of clientMessage) fn({ data, code: 0, reason: "" });
      });
    },
    close(code = HTTP_WS_CLOSE_CODES.normal, reason = "") {
      fireClose(code, reason);
    },
    addEventListener(type: "message" | "close" | "error", listener: (event: PairedEvent) => void) {
      if (type === "message") serverMessage.push(listener);
      else if (type === "close") serverClose.push(listener);
    },
  };

  return {
    client,
    server,
    open: () => queueMicrotask(() => {
      if (!closed) for (const fn of clientOpen) fn({ data: undefined, code: 0, reason: "" });
    }),
    drop: () => fireClose(1006, "Abnormal Closure"),
    isClosed: () => closed,
  };
}

function createPoolHarness() {
  let totalConnections = 0;
  let receivedA = 0;
  let receivedB = 0;
  let failedDrops = 0;
  let seq = 0;
  let currentPair: ReturnType<typeof createPairedSockets> | undefined;
  const servedPromises: Promise<void>[] = [];
  const serverSubs = new Map<string, MockSub>();
  const clientCancels = new Map<string, () => void>();

  const backend: WsSessionBackend = {
    async open() {
      const session: WsSession = {
        async subscribe(event, _input, _resume, sink, signal) {
          const { promise, resolve } = Promise.withResolvers<void>();
          const sub: MockSub = {
            id: event,
            sink,
            ended: false,
            finish: () => {
              if (sub.ended) return;
              sub.ended = true;
              if (serverSubs.get(event) === sub) serverSubs.delete(event);
              resolve();
            },
          };
          serverSubs.set(event, sub);
          signal.addEventListener("abort", () => sub.finish(), { once: true });
          return {
            start: () => promise,
            cancel: () => sub.finish(),
          };
        },
        async close() {
          for (const sub of serverSubs.values()) sub.finish();
        },
        async release() {},
      };
      return { session };
    },
  };

  const pool = new HttpWsPool({
    base: "https://app.example",
    webSocket: () => {
      totalConnections += 1;
      const pair = createPairedSockets();
      currentPair = pair;
      servedPromises.push(
        serveHttpWebSocket(new Request("https://app.example/events"), pair.server, backend, {
          keepaliveMs: 0,
          connectionInitTimeoutMs: 0,
        }),
      );
      pair.open();
      return pair.client;
    },
  });

  const subscribe = async (name: "a" | "b") => {
    if (clientCancels.has(name)) return;
    const result = await pool.subscribe(name, {}, {}, {
      onNext: () => {
        if (name === "a") receivedA += 1;
        else receivedB += 1;
      },
      onComplete: () => {
        clientCancels.delete(name);
      },
      onError: (failure: CallFailure) => {
        assert.equal(failure.kind, "internal");
        failedDrops += 1;
        clientCancels.delete(name);
      },
    });
    assert.ok(!("kind" in result), `unexpected subscribe failure: ${JSON.stringify(result)}`);
    clientCancels.set(name, result.cancel);
    await flushMicrotasks();
  };

  const emit = async (name: "a" | "b") => {
    const sub = serverSubs.get(name);
    if (sub === undefined || sub.ended) return;
    seq += 1;
    sub.sink.onNext(modelOccurrence(name, seq));
    await flushMicrotasks();
  };

  const cancel = async (name: "a" | "b") => {
    const stop = clientCancels.get(name);
    if (stop === undefined) return;
    clientCancels.delete(name);
    stop();
    await flushMicrotasks();
  };

  const dropSocket = async () => {
    currentPair?.drop();
    await flushMicrotasks(10);
  };

  return {
    subscribe,
    emit,
    cancel,
    dropSocket,
    read: () => ({
      phase: currentPair !== undefined && !currentPair.isClosed() ? "connected" : "idle",
      activeSubs: [...clientCancels.keys()].sort(),
      totalConnections,
      receivedA,
      receivedB,
      failedDrops,
    }),
    dispose: async () => {
      for (const stop of clientCancels.values()) stop();
      clientCancels.clear();
      currentPair?.drop();
      await Promise.allSettled(servedPromises);
    },
  };
}

const wsPoolSut = createSut(wsPoolModel, {
  create() {
    const harness = createPoolHarness();
    return {
      events: {
        SUBSCRIBE_A: () => harness.subscribe("a"),
        SUBSCRIBE_B: () => harness.subscribe("b"),
        EMIT_A: () => harness.emit("a"),
        EMIT_B: () => harness.emit("b"),
        CANCEL_A: () => harness.cancel("a"),
        CANCEL_B: () => harness.cancel("b"),
        DROP_SOCKET: () => harness.dropSocket(),
      },
      read: () => harness.read(),
      dispose: () => harness.dispose(),
    };
  },
  projectModel: (snapshot) => ({
    phase: snapshot.value,
    activeSubs: snapshot.context.activeSubs,
    totalConnections: snapshot.context.totalConnections,
    receivedA: snapshot.context.receivedA,
    receivedB: snapshot.context.receivedB,
    failedDrops: snapshot.context.failedDrops,
  }),
});

test("HttpWsPool follows the pool model across multiplexing, idle teardown, and reconnects", async () => {
  const serializePoolState = (snapshot: { readonly value: unknown; readonly context: WsPoolContext }) =>
    JSON.stringify({
      v: snapshot.value,
      a: snapshot.context.activeSubs,
      c: Math.min(snapshot.context.totalConnections, 2),
      ra: Math.min(snapshot.context.receivedA, 1),
      rb: Math.min(snapshot.context.receivedB, 1),
      d: Math.min(snapshot.context.failedDrops, 1),
    });

  const { coverage } = await testPaths(wsPoolModel, {
    serializeState: serializePoolState,
    cover: {
      requirements: {
        "multiplex two subscriptions on one connection then idle close and reconnect": [
          ({ event }) => event.type === "SUBSCRIBE_A",
          ({ event }) => event.type === "SUBSCRIBE_B",
          ({ event }) => event.type === "EMIT_A",
          ({ event }) => event.type === "EMIT_B",
          ({ event }) => event.type === "CANCEL_A",
          ({ event }) => event.type === "CANCEL_B",
          ({ event }) => event.type === "SUBSCRIBE_B",
          ({ event }) => event.type === "SUBSCRIBE_A",
        ],
        "reconnect cleanly after abrupt socket drop": [
          ({ event }) => event.type === "SUBSCRIBE_A",
          ({ event }) => event.type === "SUBSCRIBE_B",
          ({ event }) => event.type === "DROP_SOCKET",
          ({ event }) => event.type === "SUBSCRIBE_A",
        ],
      },
    },
    sut: wsPoolSut,
  });
  assertTestCoverage(coverage, { transitions: 1 });

  await testPaths(wsPoolModel, {
    serializeState: serializePoolState,
    checkUnhandled: {
      EMIT_A: ({ snapshot }) => snapshot.matches("idle"),
      CANCEL_A: ({ snapshot }) => snapshot.matches("idle"),
      DROP_SOCKET: ({ snapshot }) => snapshot.matches("idle"),
    },
    sut: wsPoolSut,
  });

  await propertyTest(wsPoolModel, {
    seed: 19,
    numRuns: 40,
    maxCommands: 14,
    events: {
      SUBSCRIBE_A: fc.constant({}),
      SUBSCRIBE_B: fc.constant({}),
      EMIT_A: fc.constant({}),
      EMIT_B: fc.constant({}),
      CANCEL_A: fc.constant({}),
      CANCEL_B: fc.constant({}),
      DROP_SOCKET: fc.constant({}),
    },
    sut: wsPoolSut,
  });
});
