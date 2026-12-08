import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";

import { callFailure, HTTP_WS_CLOSE_CODES, HTTP_WS_SUBPROTOCOL, httpWsServerMessage, parseHttpWsClientMessage } from "@acid-cat/spec-ts";
import type { CallFailure, Occurrence } from "@acid-cat/spec-ts";
import { WebSocket as NodeWebSocket } from "ws";

import { httpWebSocketUrl, screenHttpWsUpgrade, textFrameOf } from "../src/http-ws.ts";
import type { HttpWebSocket } from "../src/http-ws.ts";
import { HttpWsPool } from "../src/http-ws-client.ts";
import { nodeServer, router } from "../src/node-server.ts";
import { attachNodeWebSockets } from "../src/node-ws.ts";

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
