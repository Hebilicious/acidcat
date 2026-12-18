import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { test } from "node:test";

import { Deferred, Effect, Exit, Fiber, Layer, Queue, Schema, Scope, Stream } from "effect";

import * as App from "../src/App.ts";
import * as Event from "../src/Event.ts";
import { Capability, Http, Mcp, Remote, Session } from "../src/index.ts";
import * as NodeCapnp from "../src/NodeCapnp.ts";
import * as NodeServer from "../src/NodeServer.ts";
import { checkClose, idleConnection } from "../../../test-support/idle-connection.ts";
import { checkSubscriptionsWhenTheServerCloses, providerReaches } from "../../../test-support/server-close.ts";
import { checkTls13AndCustomListener, checkTlsAlpnMux } from "../../../test-support/tls-server.ts";
import { until } from "../../../test-support/until.ts";
import { testCertificate } from "./webhook-receiver.ts";

async function serve(handler: NodeServer.WebHandler | NodeServer.Routes, options: NodeServer.ServeOptions | NodeServer.ListenerServeOptions) {
  const scope = Effect.runSync(Scope.make());
  const address = await Effect.runPromise(NodeServer.serve(handler, options).pipe(Scope.provide(scope)));
  return { ...address, close: () => Effect.runPromise(Scope.close(scope, Exit.void)), [Symbol.asyncDispose]: () => Effect.runPromise(Scope.close(scope, Exit.void)) };
}

test("NodeServer.serve serves on 127.0.0.1 while its scope is open, and closes the server with the scope", async () => {
  const url = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const served = yield* NodeServer.serve({ "/hello": () => new Response("hello") }, { port: 0 });
        assert.equal(served.url, `http://127.0.0.1:${served.port}`);
        const response = yield* Effect.promise(() => fetch(`${served.url}/hello`));
        assert.equal(yield* Effect.promise(() => response.text()), "hello");
        const missing = yield* Effect.promise(() => fetch(`${served.url}/other`));
        assert.equal(missing.status, 404);
        return served.url;
      }),
    ),
  );
  await assert.rejects(fetch(`${url}/hello`));
});

test("NodeServer.serve fails with ServeError when the port is in use", async () => {
  const exit = await Effect.runPromiseExit(
    Effect.scoped(
      Effect.gen(function* () {
        const first = yield* NodeServer.serve(() => new Response("first"), { port: 0 });
        yield* NodeServer.serve(() => new Response("second"), { port: first.port });
      }),
    ),
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit.cause), /ServeError/);
});

test("NodeServer.serveUntilCancelled serves the application of the session until the call is cancelled, and tells a port in use", async () => {
  const listened = Effect.runSync(Deferred.make<string>());
  const serving = Capability.make({
    id: "test.serve",
    description: "Serve the application until the call is cancelled.",
    audience: ["app"],
    input: Schema.Struct({ port: Schema.Number }),
    finishAfterCancel: true,
    run: ({ port }) =>
      Effect.flatMap(Session.Application, (application) =>
        NodeServer.serveUntilCancelled({ "/api": Http.toWebHandler(application, { target: "app", base: "/api" }) }, { port, listening: ({ url }) => Effect.asVoid(Deferred.succeed(listened, url)) }),
      ),
  });
  const app = App.make({ targets: { app: { surfaces: ["typescript", "http"] } }, capabilities: [serving] });
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const session = yield* Session.make(app, { target: "app" });
        const taken = yield* NodeServer.serve(() => new Response("taken"), { port: 0 });
        assert.deepEqual(yield* session.invoke(serving.id, { port: taken.port }), { kind: "unavailable", message: `The port ${taken.port} is in use.` });
        const call = yield* Effect.forkChild(session.invoke(serving.id, { port: 0 }), { startImmediately: true });
        const url = yield* Deferred.await(listened);
        const listed = yield* Effect.promise(async (): Promise<unknown> => (await fetch(`${url}/api/capabilities`)).json());
        assert.deepEqual(listed, [{ id: "test.serve", available: true }]);
        yield* Fiber.interrupt(call);
        yield* Effect.promise(() => assert.rejects(fetch(`${url}/api/capabilities`)));
      }),
    ),
  );
});

test("NodeServer.layer serves until the program that launches it is interrupted", async (t) => {
  const port = await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const probe = yield* NodeServer.serve(() => new Response("probe"), { port: 0 });
        return probe.port;
      }),
    ),
  );
  const fiber = Effect.runFork(Layer.launch(NodeServer.layer(() => new Response("launched"), { port })));
  const url = `http://127.0.0.1:${port}`;
  const answer = await until(
    t,
    async () => fiber.pollUnsafe() ?? (await fetch(url, { signal: t.signal }).then((response) => response.text(), () => undefined)),
    (seen) => seen !== undefined,
  );
  assert.equal(answer, "launched");
  await Effect.runPromise(Fiber.interrupt(fiber));
  await assert.rejects(fetch(url));
});

test("one handler gets all paths, with the full URL, the method, the headers and the body", async () => {
  await using served = await serve(
    async (request) =>
      Response.json({ url: request.url, method: request.method, header: request.headers.get("x-test"), body: await request.text() }),
    { port: 0 },
  );
  const response = await fetch(`${served.url}/a/b?c=1`, { method: "POST", headers: { "x-test": "yes" }, body: "hello" });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { url: `${served.url}/a/b?c=1`, method: "POST", header: "yes", body: "hello" });
});

test("routes go to the longest prefix that matches, and other paths get 404", async () => {
  await using served = await serve(
    {
      "/api": () => new Response("api"),
      "/api/admin": () => new Response("admin"),
      "/mcp": () => new Response("mcp"),
    },
    { port: 0 },
  );
  const text = async (path: string) => {
    const response = await fetch(`${served.url}${path}`);
    return `${response.status} ${await response.text()}`;
  };
  assert.equal(await text("/api"), "200 api");
  assert.equal(await text("/api/status"), "200 api");
  assert.equal(await text("/api/admin/users"), "200 admin");
  assert.equal(await text("/mcp"), "200 mcp");
  assert.equal(await text("/apis"), "404 ");
  assert.equal(await text("/"), "404 ");
});

test("the prefix / matches all paths that no other prefix matches", async () => {
  await using served = await serve({ "/": () => new Response("root"), "/mcp": () => new Response("mcp") }, { port: 0 });
  assert.equal(await (await fetch(`${served.url}/anything`)).text(), "root");
  assert.equal(await (await fetch(`${served.url}/mcp`)).text(), "mcp");
});

test("a handler that throws gets 500", async () => {
  await using served = await serve(
    {
      "/throws": () => {
        throw new Error("broken");
      },
      "/rejects": () => Promise.reject(new Error("broken")),
    },
    { port: 0 },
  );
  assert.equal((await fetch(`${served.url}/throws`)).status, 500);
  assert.equal((await fetch(`${served.url}/rejects`)).status, 500);
});

test("the status, the status text and each set-cookie header reach the client", async () => {
  const headers = new Headers({ "content-type": "text/plain" });
  headers.append("set-cookie", "a=1");
  headers.append("set-cookie", "b=2");
  await using served = await serve(() => new Response("made", { status: 201, statusText: "Made", headers }), { port: 0 });
  const response = await fetch(served.url);
  assert.equal(response.status, 201);
  assert.equal(response.statusText, "Made");
  assert.deepEqual(response.headers.getSetCookie(), ["a=1", "b=2"]);
  assert.equal(await response.text(), "made");
});

test("when the client closes the connection, the signal of the request aborts and the body is cancelled", async () => {
  const aborted = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  await using served = await serve(
    (request) => {
      request.signal.addEventListener("abort", () => aborted.resolve());
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("first"));
            started.resolve();
          },
          cancel() {
            cancelled.resolve();
          },
        }),
      );
    },
    { port: 0 },
  );
  const responded = Promise.withResolvers<number | undefined>();
  const client = httpRequest(served.url, (response) => responded.resolve(response.statusCode));
  client.end();
  assert.equal(await responded.promise, 200);
  await started.promise;
  client.destroy();
  await aborted.promise;
  await cancelled.promise;
});

test("the signal does not abort after a complete response", async () => {
  const signals: AbortSignal[] = [];
  await using served = await serve(
    (request) => {
      signals.push(request.signal);
      return new Response("done");
    },
    { port: 0 },
  );
  assert.equal(await (await fetch(served.url)).text(), "done");
  assert.equal(signals.length, 1);
  assert.equal(signals[0]?.aborted, false);
});

test("NodeServer.serve closes no idle connection and sends no Keep-Alive header, so a client never sends a request while the server closes the connection", async () => {
  await using served = await serve(() => new Response("ok"), { port: 0 });
  assert.deepEqual(await idleConnection(served.url), { idleTimeoutMs: undefined, keepAlive: null });
});

test("when its scope closes, NodeServer.serve ends each connection, and cuts no request that the server accepted", async (t) => {
  await checkClose(t, async (handler) => {
    const served = await serve(handler, { port: 0 });
    return { url: served.url, close: served[Symbol.asyncDispose] };
  });
});

test("when its scope closes, NodeServer.serve ends the subscriptions that started as complete, and the ones that did not start as cancelled", async () => {
  const reaches = providerReaches();
  const audience = ["api", "mcp"];
  const app = App.make({
    title: "Closing",
    description: "Events for a server that closes.",
    targets: { api: { surfaces: ["http"] }, mcp: { surfaces: ["mcp"] } },
    capabilities: [],
    events: [
      Event.make({ id: "test.quiet", description: "Never give an occurrence.", audience, subscribe: () => Stream.never }),
      Event.make({
        id: "test.opening",
        description: "Wait until the subscription is cancelled, and never start.",
        audience,
        subscribe: () => Effect.andThen(Effect.sync(() => reaches.reach()), Effect.never),
      }),
    ],
  });
  const served = await serve(
    {
      "/api": Http.toWebHandler(app, Layer.empty, { allowedOrigins: [], base: "/api" }),
      "/mcp": Mcp.toWebHandler(app, Layer.empty, { name: "closing", version: "0.0.0", allowedOrigins: [] }),
    },
    { port: 0 },
  );
  await checkSubscriptionsWhenTheServerCloses({ url: served.url, close: served[Symbol.asyncDispose] }, { quietEvent: "test.quiet", neverStartingEvent: "test.opening", reaches });
});

test("NodeServer.serve supports TLS 1.3 and a custom pre-bound listener", async () => {
  await checkTls13AndCustomListener(
    testCertificate(),
    (handler, tls) => serve(handler, { port: 0, tls }),
    (handler, listener, tls) => serve(handler, { listener, tls }),
  );
});

test("NodeCapnp.serveTlsAlpn multiplexes Cap'n Proto and HTTP/2 + SSE on one TLS 1.3 port", async () => {
  const listeners = new Set<(message: string) => void>();
  const app = App.make({
    title: "ALPN Mux",
    targets: { api: { surfaces: ["http", "capnp"] } },
    capabilities: [
      Capability.make({
        id: "mux.ping",
        description: "Ping over TLS ALPN.",
        audience: ["api"],
        output: Schema.Struct({ ok: Schema.Boolean }),
        run: () => Effect.succeed({ ok: true }),
      }),
    ],
    events: [
      Event.make({
        id: "mux.ticks",
        description: "Emit ticks.",
        audience: ["api"],
        payload: Schema.Struct({ message: Schema.String }),
        subscribe: () =>
          Stream.callback<{ readonly data: { readonly message: string } }>((queue) =>
            Effect.acquireRelease(
              Effect.sync(() => {
                const push = (message: string) => {
                  Queue.offerUnsafe(queue, { data: { message } });
                };
                listeners.add(push);
                return push;
              }),
              (push) => Effect.sync(() => { listeners.delete(push); }),
            ),
          ),
      }),
    ],
  });

  const authLayer = Layer.effectDiscard(
    Effect.gen(function* () {
      const req = yield* Remote.IncomingRequest;
      if (req.headers.get("authorization") !== "Bearer secret-token") {
        return yield* Effect.fail(Remote.refuse(401, "Unauthorized."));
      }
    }),
  );
  const http = Http.toWebHandler(app, Layer.empty, { target: "api", allowedOrigins: [], base: "/acidcat" });

  await checkTlsAlpnMux(testCertificate(), {
    startMux: async ({ tls, handshakeTimeoutMs }) => {
      const scope = Effect.runSync(Scope.make());
      const served = await Effect.runPromise(
        NodeCapnp.serveTlsAlpn(
          app,
          authLayer,
          { "/acidcat": http },
          { target: "api", mode: "gate", services: "per-request", tls, handshakeTimeoutMs },
        ).pipe(Scope.provide(scope)),
      );
      return {
        address: served.address,
        port: served.port,
        url: served.url,
        close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
      };
    },
    startCapnpListener: async (listener, tls) => {
      const scope = Effect.runSync(Scope.make());
      const served = await Effect.runPromise(
        NodeCapnp.serve(app, authLayer, { target: "api", mode: "gate", services: "per-request", listener, tls }).pipe(Scope.provide(scope)),
      );
      return {
        port: served.port,
        close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
      };
    },
    serveSocket: (socket) =>
      NodeCapnp.serveSocket(app, authLayer, socket, { target: "api", mode: "gate", services: "per-request" }),
    emitTick: (message) => {
      for (const listener of listeners) listener(message);
    },
    capabilityId: "mux.ping",
    eventId: "mux.ticks",
  });
});
