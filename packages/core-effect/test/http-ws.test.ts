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
import type { HttpWsServerMessage } from "@acid-cat/spec-ts";
import { Context, Effect, Exit, Fiber, Layer, Schema, Scope, Stream } from "effect";

import { App, Event, Http, Remote } from "../src/index.ts";
import * as NodeServer from "../src/NodeServer.ts";
import { events, feedForPromises } from "./events-fixture.ts";
import { WsTestClient } from "../../../test-support/ws.ts";

test("Http.client with events: 'websocket' multiplexes subscriptions, resumes with cursor and maxAgeMs, and works over Unix sockets", async (t) => {
  const feed = feedForPromises();
  const handler = Http.toWebHandler(events, feed.layer, { allowedOrigins: [], base: "/api" });
  const scope = Effect.runSync(Scope.make());
  try {
    const served = await Effect.runPromise(NodeServer.serve({ "/api": handler }, { port: 0 }).pipe(Scope.provide(scope)));
    const client = Http.client(`${served.url}/api`, { events: "websocket" });

    const resumed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const stream = yield* client.subscribe("feed.resumed", {}, { cursor: "c0", maxAgeMs: 60000 });
          return yield* Stream.runCollect(Stream.take(stream, 1));
        }),
      ),
    );
    assert.deepEqual(resumed[0]?.data, { cursor: "c0", maxAgeMs: 60000 });

    const sub1Scope = Effect.runSync(Scope.make());
    const sub2Scope = Effect.runSync(Scope.make());
    const stream1 = await Effect.runPromise(client.subscribe("feed.ticked", { room: "a" }).pipe(Scope.provide(sub1Scope)));
    const stream2 = await Effect.runPromise(client.subscribe("feed.ticked", { room: "b" }).pipe(Scope.provide(sub2Scope)));
    await feed.following(2);

    const fiber1 = Effect.runFork(Stream.runCollect(Stream.take(stream1, 1)));
    const fiber2 = Effect.runFork(Stream.runCollect(Stream.take(stream2, 2)));
    await feed.publish({ room: "a", count: 1 });
    await feed.publish({ room: "b", count: 2 });
    const got1 = await Effect.runPromise(Fiber.join(fiber1));
    assert.deepEqual(got1[0]?.data, { room: "a", count: 1 });
    await Effect.runPromise(Scope.close(sub1Scope, Exit.void));
    await feed.following(1);

    await feed.publish({ room: "b", count: 3 });
    const got2 = await Effect.runPromise(Fiber.join(fiber2));
    assert.deepEqual(got2.map((o) => o.data), [{ room: "b", count: 2 }, { room: "b", count: 3 }]);
    await Effect.runPromise(Scope.close(sub2Scope, Exit.void));
    await feed.following(0);

    const unknown = await Effect.runPromiseExit(Effect.scoped(client.subscribe("feed.hidden", {})));
    assert.equal(Exit.isFailure(unknown), true);

    const dir = await mkdtemp(join(tmpdir(), "acidcat-effect-ws-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const socketPath = join(dir, "api.sock");
    const unixServed = await Effect.runPromise(NodeServer.serve({ "/api": handler }, { path: socketPath }).pipe(Scope.provide(scope)));
    const unixClient = Http.client(`${unixServed.url}/api`, { events: "websocket", webSocket: NodeServer.unixSocketWebSocket(socketPath) });
    const unixResumed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const stream = yield* unixClient.subscribe("feed.resumed", {}, { cursor: "u1" });
          return yield* Stream.runCollect(Stream.take(stream, 1));
        }),
      ),
    );
    assert.deepEqual(unixResumed[0]?.data, { cursor: "u1" });
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});

test("per-request services authenticate connection_init, protect upgrade headers, refuse with 4000+status, and close gracefully on server stop", async () => {
  class Caller extends Context.Service<Caller, { readonly name: string; readonly proxy: string | null }>()("Caller") {}
  const whoChecked = Event.make({
    id: "who.checked",
    description: "Emit caller and proxy header then complete.",
    audience: ["api"],
    payload: Schema.Struct({ name: Schema.String, proxy: Schema.NullOr(Schema.String) }),
    subscribe: () =>
      Effect.map(Effect.service(Caller), (caller) => Stream.make({ data: caller })),
  });
  const app = App.make({
    targets: { api: { surfaces: ["http"] } },
    capabilities: [],
    events: [whoChecked],
  });
  let created = 0;
  let released = 0;
  const layer = Layer.effect(
    Caller,
    Effect.gen(function* () {
      const request = yield* Remote.IncomingRequest;
      const name = /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];
      if (name === undefined) return yield* Remote.refuse(401, "Give a valid token.");
      created += 1;
      yield* Effect.addFinalizer(() => Effect.sync(() => void (released += 1)));
      return { name, proxy: request.headers.get("X-Proxy") };
    }),
  );

  const handler = Http.toWebHandler(app, layer, { allowedOrigins: [], services: "per-request", keepaliveMs: 0 });
  const scope = Effect.runSync(Scope.make());
  try {
    const served = await Effect.runPromise(NodeServer.serve(handler, { port: 0 }).pipe(Scope.provide(scope)));
    const wsUrl = `${served.url.replace("http://", "ws://")}/events`;

    const denied = new WsTestClient(wsUrl);
    await denied.open();
    denied.send(httpWsClientMessage.connectionInit());
    assert.deepEqual(await denied.closed, { code: HTTP_WS_CLOSE_CODES.unauthorized, reason: "Give a valid token." });
    assert.equal(created, 0);

    const ok = new WsTestClient(wsUrl, HTTP_WS_SUBPROTOCOL, { "X-Proxy": "trusted" });
    await ok.open();
    ok.send(HTTP_WS_PING);
    assert.deepEqual(await ok.next(), { type: "pong" });
    ok.send(httpWsClientMessage.connectionInit({ Authorization: "Bearer grace", "X-Proxy": "spoofed" }));
    assert.deepEqual(await ok.next(), { type: "connection_ack" });
    ok.send(httpWsClientMessage.subscribe("1", "who.checked", {}));
    assert.deepEqual(await ok.next(), { type: "subscribed", id: "1" });
    const next = await ok.next();
    if (next.type !== "next") assert.fail(`expected next frame, got ${next.type}`);
    assert.deepEqual(next.payload.data, { name: "grace", proxy: "trusted" });
    assert.deepEqual(await ok.next(), { type: "complete", id: "1" });
    ok.close();
    await ok.closed;
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual({ created, released }, { created: 1, released: 1 });
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }

  const feed = feedForPromises();
  const liveHandler = Http.toWebHandler(events, feed.layer, { allowedOrigins: [], base: "/api", keepaliveMs: 25 });
  const liveScope = Effect.runSync(Scope.make());
  const liveServed = await Effect.runPromise(NodeServer.serve({ "/api": liveHandler }, { port: 0 }).pipe(Scope.provide(liveScope)));
  const live = new WsTestClient(`${liveServed.url.replace("http://", "ws://")}/api/events`);
  await live.open();
  live.send(httpWsClientMessage.connectionInit());
  assert.deepEqual(await live.next(), { type: "connection_ack" });
  live.send(httpWsClientMessage.subscribe("s1", "feed.ticked", {}));
  assert.deepEqual(await live.next(), { type: "subscribed", id: "s1" });
  assert.deepEqual(await live.next(), { type: "ping" });
  live.send(HTTP_WS_PONG);

  const closing = Effect.runPromise(Scope.close(liveScope, Exit.void));
  let ended: HttpWsServerMessage;
  do {
    ended = await live.next();
  } while (ended.type === "ping");
  assert.deepEqual(ended, { type: "complete", id: "s1" });
  assert.equal((await live.closed).code, HTTP_WS_CLOSE_CODES.normal);
  await closing;
});
