import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { z } from "zod";

import { defineApp, capabilitiesFor, eventsFor, httpClient, httpHandler, mcpHandler, ok, refuse } from "../src/index.ts";
import { serve, serveUntilCancelled, unixSocketFetch } from "../src/node.ts";
import { serveCapnp, serveCapnpConnectionSocket, serveTlsAlpn } from "../src/node-capnp.ts";
import { checkClose, idleConnection } from "../../../test-support/idle-connection.ts";
import { checkSubscriptionsWhenTheServerCloses, providerReaches } from "../../../test-support/server-close.ts";
import { checkTls13AndCustomListener, checkTlsAlpnMux } from "../../../test-support/tls-server.ts";
import { until } from "../../../test-support/until.ts";
import { queueOf, sensorOptions, Sensors, sensorsApp } from "./sensors.ts";
import { testCertificate } from "./webhook-receiver.ts";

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

test("the default address is 127.0.0.1, and the URL has the port", async () => {
  await using served = await serve(() => new Response("ok"), { port: 0 });
  assert.match(served.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(served.url, `http://127.0.0.1:${served.port}`);
});

test("routes go to the longest prefix that matches, other paths get 404, and the prefix / matches the paths that no other prefix matches", async () => {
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

  await using rooted = await serve({ "/": () => new Response("root"), "/mcp": () => new Response("mcp") }, { port: 0 });
  assert.equal(await (await fetch(`${rooted.url}/anything`)).text(), "root");
  assert.equal(await (await fetch(`${rooted.url}/mcp`)).text(), "mcp");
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

test("when the client closes the connection before the handler answers, the signal of the request aborts", async () => {
  const entered = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  await using served = await serve(
    (request) => {
      entered.resolve();
      return new Promise<Response>((resolve) => {
        request.signal.addEventListener("abort", () => {
          aborted.resolve();
          resolve(new Response("too late"));
        });
      });
    },
    { port: 0 },
  );
  const client = httpRequest(served.url);
  client.on("error", () => undefined);
  client.end();
  await entered.promise;
  client.destroy();
  await aborted.promise;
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

test("serve rejects when the port is in use", async () => {
  await using first = await serve(() => new Response("first"), { port: 0 });
  await assert.rejects(serve(() => new Response("second"), { port: first.port }), { code: "EADDRINUSE" });
});

test("serveUntilCancelled tells a port in use, serves until the signal aborts, then closes", async () => {
  await using taken = await serve(() => new Response("first"), { port: 0 });
  const stop = new AbortController();
  const listening = () => assert.fail("a server on a port in use does not listen");
  assert.deepEqual(await serveUntilCancelled(() => new Response("second"), { port: taken.port, signal: stop.signal, listening }), {
    kind: "unavailable",
    message: `The port ${taken.port} is in use.`,
  });
  const { promise: url, resolve } = Promise.withResolvers<string>();
  const serving = serveUntilCancelled(() => new Response("ok"), { port: 0, signal: stop.signal, listening: (served) => resolve(served.url) });
  const answer = await fetch(await url);
  assert.equal(await answer.text(), "ok");
  stop.abort();
  assert.deepEqual(await serving, { ok: true, value: null });
  await assert.rejects(fetch(await url));

  let listened = "";
  const broken = new Error("listening failed");
  const failing = (served: { readonly url: string }) => {
    listened = served.url;
    throw broken;
  };
  await assert.rejects(serveUntilCancelled(() => new Response("ok"), { port: 0, signal: new AbortController().signal, listening: failing }), broken);
  assert.equal(await connection(listened), "ECONNREFUSED");
});

function connection(url: string): Promise<string> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve) => {
    const socket = connect(Number(port), hostname);
    socket.on("connect", () => {
      socket.destroy();
      resolve("connected");
    });
    socket.on("error", (error) => resolve("code" in error ? String(error.code) : error.message));
  });
}

test("close stops the server", async () => {
  const served = await serve(() => new Response("ok"), { port: 0 });
  await served.close();
  await assert.rejects(fetch(served.url));
});

test("a request on an idle connection at the moment when the server closes it gets no answer", async () => {
  const server = createServer({ keepAliveTimeout: 1, keepAliveTimeoutBuffer: 0 }, (_incoming, outgoing) => outgoing.end("ok"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const client = connect(port, "127.0.0.1");
  const request = "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n";
  // Node.js closes an idle connection when its socket times out. A listener before that of Node.js sends the second
  // request at that moment, as a client does that reuses the connection then.
  server.on("connection", (socket: Socket) => socket.prependListener("timeout", () => client.write(request)));
  let answers = "";
  client.setEncoding("utf-8").on("data", (chunk: string) => (answers += chunk));
  const ended = new Promise<string>((resolve) => {
    client.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? "error"));
    client.on("close", () => resolve("closed"));
  });
  client.write(request);
  const outcome = await ended;
  server.close();
  assert.equal(answers.match(/HTTP\/1\.1 200/g)?.length, 1, "only the first request gets an answer");
  assert.ok(["ECONNRESET", "closed"].includes(outcome), outcome);
});

test("serve closes no idle connection and sends no Keep-Alive header, so a client never sends a request while the server closes the connection", async () => {
  await using served = await serve(() => new Response("ok"), { port: 0 });
  assert.deepEqual(await idleConnection(served.url), { idleTimeoutMs: undefined, keepAlive: null });
});

test("close of serve resolves when each connection has ended, and cuts no request that the server accepted", async (t) => {
  await checkClose(t, (handler) => serve(handler, { port: 0 }));
});

test("close of serve ends the subscriptions that started as complete, and the ones that did not start as cancelled", async () => {
  const reaches = providerReaches();
  const event = eventsFor<undefined>();
  const audience = ["api", "mcp"];
  const app = defineApp<undefined>({
    title: "Closing",
    description: "Events for a server that closes.",
    targets: { api: { surfaces: ["http"] }, mcp: { surfaces: ["mcp"] } },
    capabilities: [],
    events: [
      event({ id: "test.quiet", description: "Never give an occurrence.", audience, subscribe: (_, { signal }) => queueOf(signal, () => () => {}) }),
      event({
        id: "test.opening",
        description: "Wait until the subscription is cancelled, and never start.",
        audience,
        async subscribe(_, { signal }) {
          reaches.reach();
          await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
          return queueOf(signal, () => () => {});
        },
      }),
    ],
  });
  const served = await serve(
    {
      "/api": httpHandler(app, { allowedOrigins: [], target: "api", base: "/api", context: undefined }),
      "/mcp": mcpHandler(app, { name: "closing", version: "0.0.0", allowedOrigins: [], context: undefined }),
    },
    { port: 0 },
  );
  await checkSubscriptionsWhenTheServerCloses(served, { quietEvent: "test.quiet", neverStartingEvent: "test.opening", reaches });
});

test("a client with unixSocketFetch reaches a server on a Unix socket: capabilities, a call and a subscription that an abort closes", async (context) => {
  const folder = await mkdtemp(join(tmpdir(), "acid-cat-"));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "server.sock");
  const sensors = new Sensors();
  sensors.emit("kitchen", 21);
  const handler = httpHandler(sensorsApp, { allowedOrigins: [], target: "api", base: "/api", ...sensorOptions(sensors) });
  await using served = await serve({ "/api": handler }, { path });
  assert.deepEqual([served.url, served.path], ["http://localhost", path]);
  const client = httpClient(`${served.url}/api`, { fetch: unixSocketFetch(path) });

  const capabilities = await client.capabilities();
  assert.ok(capabilities instanceof Map);
  assert.deepEqual(capabilities.get("sensor.read"), { available: true });
  assert.deepEqual(await client.invoke("sensor.read", {}), { ok: true, value: { room: "kitchen", celsius: 21 } });

  const abort = new AbortController();
  const occurrences = await client.subscribe("sensor.reading.changed", {}, { signal: abort.signal });
  assert.ok(Symbol.asyncIterator in occurrences);
  await until(context, () => sensors.listeners === 1);
  sensors.emit("hall", 19);
  for await (const occurrence of occurrences) {
    assert.deepEqual(occurrence.data, { room: "hall", celsius: 19 });
    abort.abort();
  }
  await until(context, () => sensors.listeners === 0);

  const missing = httpClient("http://localhost/api", { fetch: unixSocketFetch(join(folder, "missing.sock")) });
  assert.deepEqual(await missing.capabilities(), { kind: "unavailable", message: "The server at http://localhost/api does not answer." });
});

test("serve supports TLS 1.3 and a custom pre-bound listener", async () => {
  await checkTls13AndCustomListener(
    testCertificate(),
    (handler, tls) => serve(handler, { port: 0, tls }),
    (handler, listener, tls) => serve(handler, { listener, tls }),
  );
});

test("serveTlsAlpn multiplexes Cap'n Proto and HTTP/2 + SSE on one TLS 1.3 port", async () => {
  const listeners = new Set<(message: string) => void>();
  const capability = capabilitiesFor<Record<string, never>>();
  const event = eventsFor<Record<string, never>>();
  const app = defineApp({
    title: "ALPN Mux",
    targets: { api: { surfaces: ["http", "capnp"] } },
    capabilities: [
      capability({
        id: "mux.ping",
        description: "Ping over TLS ALPN.",
        audience: ["api"],
        output: z.object({ ok: z.boolean() }),
        run: () => ok({ ok: true }),
      }),
    ],
    events: [
      event({
        id: "mux.ticks",
        description: "Emit ticks.",
        audience: ["api"],
        payload: z.object({ message: z.string() }),
        subscribe: async function* () {
          const queue: string[] = [];
          let wake: (() => void) | undefined;
          const push = (message: string) => {
            queue.push(message);
            wake?.();
            wake = undefined;
          };
          listeners.add(push);
          try {
            for (;;) {
              while (queue.length > 0) {
                const message = queue.shift();
                if (message !== undefined) yield { data: { message } };
              }
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
            }
          } finally {
            listeners.delete(push);
          }
        },
      }),
    ],
  });

  const authContext = (request: Request) =>
    request.headers.get("authorization") === "Bearer secret-token" ? {} : refuse(401, "Unauthorized.");
  const http = httpHandler(app, { target: "api", context: {}, allowedOrigins: [], base: "/acidcat" });

  await checkTlsAlpnMux(testCertificate(), {
    startMux: ({ tls, handshakeTimeoutMs }) =>
      serveTlsAlpn(app, { "/acidcat": http }, { target: "api", mode: "gate", createContext: authContext, tls, handshakeTimeoutMs }),
    startCapnpListener: (listener, tls) =>
      serveCapnp(app, { target: "api", mode: "gate", createContext: authContext, listener, tls }),
    serveSocket: (socket) =>
      serveCapnpConnectionSocket(app, socket, { target: "api", mode: "gate", createContext: authContext }),
    emitTick: (message) => {
      for (const listener of listeners) listener(message);
    },
    capabilityId: "mux.ping",
    eventId: "mux.ticks",
  });
});
