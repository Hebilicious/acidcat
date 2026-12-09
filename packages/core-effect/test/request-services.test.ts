import assert from "node:assert/strict";
import { test } from "node:test";

import { callFailure } from "@acid-cat/spec-ts";
import { Context, Effect, Exit, Layer, Ref, Schema, Scope, Stream } from "effect";

import { App, Capability, Event, Http, Mcp, Remote, Session } from "../src/index.ts";
import * as NodeServer from "../src/NodeServer.ts";
import { decodeBody } from "./decode.ts";
import { json, mcpRequest, ORIGIN } from "./mcp-client.ts";

class Caller extends Context.Service<Caller, { readonly name: string }>()("request-services/Caller") {}

const Who = Schema.Struct({ caller: Schema.String, target: Schema.String });

const who = Capability.make({
  id: "who.get",
  description: "Give the caller and the target of the call.",
  audience: ["api", "mcp"],
  readOnly: true,
  output: Who,
  run: () => Effect.all({ caller: Caller.use((caller) => Effect.succeed(caller.name)), target: Session.Target }),
});

const targeted = Event.make({
  id: "who.targeted",
  description: "Give one occurrence with the target of the subscription, then end.",
  audience: ["app", "api"],
  payload: Schema.Struct({ target: Schema.String }),
  subscribe: () => Stream.fromEffect(Effect.map(Session.Target, (target) => ({ data: { target } }))),
});

const app = App.make({
  title: "Who",
  description: "Tell the caller and the target of each call.",
  targets: { app: { surfaces: ["typescript"] }, api: { surfaces: ["http"] }, mcp: { surfaces: ["mcp"] } },
  capabilities: [who],
  events: [targeted],
});

function callerLayer() {
  const counts = { built: 0, released: 0 };
  const layer = Layer.effect(
    Caller,
    Effect.gen(function* () {
      const request = yield* Remote.IncomingRequest;
      const name = request.headers.get("Authorization")?.match(/^Bearer (.+)$/)?.[1];
      if (name === undefined) return yield* Remote.refuse(401, "Give a token.", { "WWW-Authenticate": "Bearer" });
      return yield* Effect.acquireRelease(
        Effect.sync(() => {
          counts.built += 1;
          return { name };
        }),
        () => Effect.sync(() => (counts.released += 1)),
      );
    }),
  );
  return { counts, layer };
}

const Refused = Schema.Struct({ message: Schema.String });

test("through HTTP, the capability gets the caller of the request and the target", async () => {
  const { counts, layer } = callerLayer();
  const handler = Http.toWebHandler(app, layer, { allowedOrigins: [ORIGIN], services: "per-request" });
  const post = (headers: Record<string, string>) =>
    handler(new Request(`${ORIGIN}/capabilities/who.get`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{}" }));

  const answer = await post({ Authorization: "Bearer dashboard" });
  assert.equal(answer.status, 200);
  assert.deepEqual(await answer.json(), { ok: true, value: { caller: "dashboard", target: "api" } });
  assert.deepEqual(counts, { built: 1, released: 1 }, "the services are released after the answer");

  const refused = await post({});
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("WWW-Authenticate"), "Bearer");
  assert.equal(refused.headers.get("Content-Type"), "application/json");
  assert.deepEqual(await decodeBody(Refused, refused), { message: "Give a token." });
  assert.deepEqual(counts, { built: 1, released: 1 });
});

test("through MCP, the capability gets the caller of the request and the target", async () => {
  const { counts, layer } = callerLayer();
  const handler = Mcp.toWebHandler(app, layer, { name: "who", version: "0.0.0", allowedOrigins: [ORIGIN], services: "per-request" });
  const call = (headers: Record<string, string>) => handler(mcpRequest("tools/call", { name: "who.get", arguments: {} }, { headers }));

  const answer = await call({ Authorization: "Bearer bank-agent" });
  assert.equal(answer.status, 200);
  const result = Schema.decodeUnknownSync(Schema.Struct({ structuredContent: Who }))((await json(answer)).result);
  assert.deepEqual(result.structuredContent, { caller: "bank-agent", target: "mcp" });
  assert.deepEqual(counts, { built: 1, released: 1 }, "the services are released after the answer");

  const refused = await call({});
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("WWW-Authenticate"), "Bearer");
  assert.deepEqual(await decodeBody(Refused, refused), { message: "Give a token." });
  assert.deepEqual(counts, { built: 1, released: 1 });
  await handler.dispose();
});

test("the provider of an event reads the target of its session", async () => {
  const data = await Effect.runPromise(
    Effect.gen(function* () {
      const session = yield* Session.make(app, { target: "app" });
      const subscription = yield* session.subscribe("who.targeted", {});
      return Array.from(yield* Stream.runCollect(subscription), (occurrence) => occurrence.data);
    }).pipe(Effect.scoped, Effect.provideService(Caller, { name: "nobody" })),
  );
  assert.deepEqual(data, [{ target: "app" }]);

  const { layer } = callerLayer();
  const handler = Http.toWebHandler(app, layer, { allowedOrigins: [ORIGIN], services: "per-request" });
  const stream = await handler(
    new Request(`${ORIGIN}/events/who.targeted`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer reader" }, body: "{}" }),
  );
  assert.equal(stream.status, 200);
  assert.match(await stream.text(), /"target":"api"/);
});

test("a capability and the provider of an event serve another target of the application of their session, with the services of the session or other services", async () => {
  const Answer = Schema.Struct({ ok: Schema.Literal(true), value: Who });
  const askApi = (application: App.App) =>
    Effect.suspend(() => {
      const request = new Request(`${ORIGIN}/capabilities/who.get`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      return Effect.flatMap(Http.handle(application, request, { allowedOrigins: [ORIGIN] }), (answer) => Effect.promise(async () => (await decodeBody(Answer, answer)).value));
    });
  const where = Capability.make({ id: "where.get", description: "Give the target of the call.", audience: ["app"], output: Schema.String, run: () => Session.Target });
  const relay = Capability.make({
    id: "who.relay",
    description: "Ask the HTTP surface of the application who calls, with the services of the session and with other services.",
    audience: ["app"],
    output: Schema.Struct({ own: Who, other: Who, declared: Schema.Struct({ target: Schema.String, followed: Schema.String }) }),
    run: () =>
      Effect.gen(function* () {
        const application = yield* Session.Application;
        const declared = yield* Effect.scoped(
          Effect.gen(function* () {
            const session = yield* Session.make(application, { target: "app" });
            const target = yield* session.execute(where, {});
            const [occurrence] = yield* Stream.runCollect(yield* session.follow(targeted, {}));
            return { target, followed: occurrence?.data.target ?? "" };
          }),
        );
        return {
          own: yield* askApi(application),
          other: yield* askApi(application).pipe(Effect.provideService(Caller, { name: "grace" })),
          declared,
        };
      }),
  });
  const relayed = Event.make({
    id: "who.relayed",
    description: "Give one occurrence with the answer of the HTTP surface of the application to who calls, then end.",
    audience: ["app"],
    payload: Who,
    subscribe: () => Stream.fromEffect(Effect.map(Effect.flatMap(Session.Application, askApi), (data) => ({ data }))),
  });
  const relaying = App.make({ targets: { app: { surfaces: ["typescript"] }, api: { surfaces: ["http"] } }, capabilities: [who, where, relay], events: [targeted, relayed] });

  const [called, followed] = await Effect.runPromise(
    Effect.gen(function* () {
      const session = yield* Session.make(relaying, { target: "app" });
      const occurrences = yield* Stream.runCollect(yield* session.follow(relayed, {}));
      return [yield* session.execute(relay, {}), Array.from(occurrences, (occurrence) => occurrence.data)] as const;
    }).pipe(Effect.scoped, Effect.provideService(Caller, { name: "ada" })),
  );
  assert.deepEqual(called, { own: { caller: "ada", target: "api" }, other: { caller: "grace", target: "api" }, declared: { target: "app", followed: "app" } });
  assert.deepEqual(followed, [{ caller: "ada", target: "api" }]);
});

test("only per-request services can read the request", () => {
  const shared = () =>
    // @ts-expect-error A layer that reads the request needs `services: "per-request"`.
    Http.toWebHandler(app, callerLayer().layer, { allowedOrigins: [ORIGIN] });
  assert.equal(typeof shared, "function");
});

test("a refusal needs a status from 400 to 599", () => {
  assert.throws(() => Remote.refuse(200, "Not a refusal."), RangeError);
  assert.throws(() => Remote.refuse(600, "Not a status."), RangeError);
  assert.doesNotThrow(() => Remote.refuse(403, "No."));
});

test("CORS preflight skips per-request layers, refusals keep CORS headers with merged Vary, and handle/withEvents emit CORS headers", async () => {
  let built = 0;
  const refusingLayer = Layer.effect(
    Caller,
    Effect.suspend(() => {
      built += 1;
      return Remote.refuse(401, "Give a token.", { "WWW-Authenticate": "Bearer", Vary: "Accept-Encoding" });
    }),
  );
  const http = Http.toWebHandler(app, refusingLayer, { allowedOrigins: [ORIGIN], services: "per-request" });
  const mcp = Mcp.toWebHandler(app, refusingLayer, { name: "who", version: "0.0.0", allowedOrigins: [ORIGIN], services: "per-request" });
  const withEvents = Mcp.withEvents(
    app,
    Layer.succeed(Caller, { name: "ada" }),
    async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: {} }), { status: 200, headers: { "Content-Type": "application/json", Vary: "Accept" } }),
    { allowedOrigins: [ORIGIN] },
  );
  try {
    const httpPreflight = await http(
      new Request("https://who.example/capabilities", {
        method: "OPTIONS",
        headers: { Origin: ORIGIN, "Access-Control-Request-Headers": "Authorization, x-d1-bookmark, bad header" },
      }),
    );
    assert.equal(httpPreflight.status, 204);
    assert.equal(httpPreflight.headers.get("Access-Control-Allow-Headers"), "Authorization, x-d1-bookmark");
    assert.equal(httpPreflight.headers.get("Access-Control-Expose-Headers"), "*");

    const mcpPreflight = await mcp(new Request("https://who.example/mcp", { method: "OPTIONS", headers: { Origin: ORIGIN } }));
    assert.equal(mcpPreflight.status, 204);
    assert.equal(mcpPreflight.headers.get("Access-Control-Allow-Methods"), "POST");
    assert.equal(built, 0);

    const httpRefused = await http(new Request("https://who.example/capabilities", { headers: { Origin: ORIGIN } }));
    assert.equal(httpRefused.status, 401);
    assert.equal(httpRefused.headers.get("Access-Control-Allow-Origin"), ORIGIN);
    assert.equal(httpRefused.headers.get("Access-Control-Expose-Headers"), "*");
    assert.equal(httpRefused.headers.get("Vary"), "Accept-Encoding, Origin");

    const mcpRefused = await mcp(
      new Request("https://who.example/mcp", { method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json" }, body: "{}" }),
    );
    assert.equal(mcpRefused.status, 401);
    assert.equal(mcpRefused.headers.get("Access-Control-Allow-Origin"), ORIGIN);
    assert.equal(mcpRefused.headers.get("Vary"), "Accept-Encoding, Origin");

    const handledHttp = await Effect.runPromise(
      Http.handle(app, new Request("https://who.example/capabilities", { headers: { Origin: ORIGIN } }), { allowedOrigins: [ORIGIN] }).pipe(
        Effect.provideService(Caller, { name: "ada" }),
      ),
    );
    assert.equal(handledHttp.headers.get("Access-Control-Allow-Origin"), ORIGIN);
    assert.equal(handledHttp.headers.get("Vary"), "Origin");

    const handledMcpPreflight = await Effect.runPromise(
      Mcp.handle(app, new Request("https://who.example/mcp", { method: "OPTIONS", headers: { Origin: ORIGIN } }), { name: "who", version: "0.0.0", allowedOrigins: [ORIGIN] }).pipe(
        Effect.provideService(Caller, { name: "ada" }),
      ),
    );
    assert.equal(handledMcpPreflight.status, 204);
    assert.equal(handledMcpPreflight.headers.get("Access-Control-Allow-Origin"), ORIGIN);

    const eventsPreflight = await withEvents(new Request("https://who.example/mcp", { method: "OPTIONS", headers: { Origin: ORIGIN } }));
    assert.equal(eventsPreflight.status, 204);
    assert.equal(eventsPreflight.headers.get("Access-Control-Allow-Origin"), ORIGIN);

    const eventsAnswer = await withEvents(mcpRequest("tools/list", {}, { headers: { Origin: ORIGIN } }));
    assert.equal(eventsAnswer.status, 200);
    assert.equal(eventsAnswer.headers.get("Access-Control-Allow-Origin"), ORIGIN);
    assert.equal(eventsAnswer.headers.get("Vary"), "Accept, Origin");
  } finally {
    await mcp.dispose();
    await withEvents.dispose();
  }
});

test("HTTP and MCP onResponse decorates headers from per-request services before scope release, and Http.client propagates dynamic headers", async (t) => {
  class Bookmark extends Context.Service<Bookmark, { readonly get: () => string; readonly advance: () => string; readonly isDisposed: () => boolean }>()(
    "request-services/Bookmark",
  ) {}

  const advance = Capability.make({
    id: "bookmark.advance",
    description: "Advance the request bookmark.",
    audience: ["api", "mcp"],
    output: Schema.Struct({ seen: Schema.String, next: Schema.String }),
    run: () =>
      Bookmark.use((bookmark) =>
        Effect.sync(() => {
          const seen = bookmark.get();
          const next = bookmark.advance();
          return { seen, next };
        }),
      ),
  });
  const ping = Event.make({
    id: "bookmark.ping",
    description: "Emit the bookmark once.",
    audience: ["api", "mcp"],
    payload: Schema.Struct({ bookmark: Schema.String }),
    subscribe: () => Stream.fromEffect(Bookmark.use((bookmark) => Effect.sync(() => ({ data: { bookmark: bookmark.get() } })))),
  });
  const bookmarkApp = App.make({
    title: "Bookmark",
    targets: { api: { surfaces: ["http"] }, mcp: { surfaces: ["mcp"] } },
    capabilities: [advance],
    events: [ping],
  });

  let released = 0;
  let hookCalls = 0;
  const layer = Layer.effect(
    Bookmark,
    Effect.gen(function* () {
      const request = yield* Remote.IncomingRequest;
      if (request.headers.get("X-Deny") === "1") return yield* Remote.refuse(429, "Slow down.", { "Retry-After": "7" });
      return yield* Effect.acquireRelease(
        Effect.sync(() => {
          let current = request.headers.get("x-d1-bookmark") ?? "e0";
          let disposed = false;
          return {
            get: () => current,
            advance: () => {
              current = `${current}-next`;
              return current;
            },
            isDisposed: () => disposed,
            dispose: () => {
              disposed = true;
              released += 1;
            },
          };
        }),
        (state) => Effect.sync(() => state.dispose()),
      );
    }),
  );

  const onResponse = ({ request, status, headers }: Remote.ResponseDecoration) =>
    Bookmark.use((bookmark) =>
      Effect.sync(() => {
        hookCalls += 1;
        assert.equal(bookmark.isDisposed(), false, "onResponse runs before scope closes");
        headers.set("x-d1-bookmark", bookmark.get());
        headers.set("X-Status-Seen", String(status));
        headers.set("Content-Type", "text/plain");
        headers.set("Vary", "X-Tenant");
        const reqId = request.headers.get("X-Request-Id");
        if (reqId !== null) headers.set("X-Request-Id", reqId);
      }),
    );

  const http = Http.toWebHandler(bookmarkApp, layer, { allowedOrigins: [ORIGIN], base: "/api", services: "per-request", onResponse });
  const mcp = Mcp.toWebHandler(bookmarkApp, layer, { name: "bm", version: "0.0.0", allowedOrigins: [ORIGIN], services: "per-request", onResponse });
  const legacyMcp = Mcp.withHandshake(mcp);
  t.after(() => mcp.dispose());

  const serverScope = Effect.runSync(Scope.make());
  const served = await Effect.runPromise(NodeServer.serve({ "/api": http, "/mcp": legacyMcp }, { port: 0 }).pipe(Scope.provide(serverScope)));
  t.after(() => Effect.runPromise(Scope.close(serverScope, Exit.void)));

  const preflight = await http(new Request("https://bm.example/api/capabilities", { method: "OPTIONS", headers: { Origin: ORIGIN } }));
  assert.equal(preflight.status, 204);
  const refused = await http(new Request("https://bm.example/api/capabilities", { headers: { Origin: ORIGIN, "X-Deny": "1" } }));
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get("Retry-After"), "7");
  assert.equal(hookCalls, 0);

  const bookmarkRef = Ref.makeUnsafe("e1");
  let denyNext = false;
  const seenResponses: { readonly status: number; readonly bookmark: string | null; readonly retryAfter: string | null }[] = [];
  const client = Http.client(`${served.url}/api`, {
    headers: () =>
      Ref.get(bookmarkRef).pipe(
        Effect.map((bm) => ({
          "x-d1-bookmark": bm,
          "X-Request-Id": `req-${seenResponses.length + 1}`,
          ...(denyNext ? { "X-Deny": "1" } : {}),
        })),
      ),
    onResponse: ({ status, headers }) =>
      Effect.gen(function* () {
        seenResponses.push({ status, bookmark: headers.get("x-d1-bookmark"), retryAfter: headers.get("Retry-After") });
        const next = headers.get("x-d1-bookmark");
        if (next !== null) yield* Ref.set(bookmarkRef, next);
      }),
  });

  assert.deepEqual(await Effect.runPromise(client.invoke("bookmark.advance", {})), { ok: true, value: { seen: "e1", next: "e1-next" } });
  assert.equal(Ref.getUnsafe(bookmarkRef), "e1-next");
  assert.equal(released, 1);

  assert.deepEqual(await Effect.runPromise(client.invoke("bookmark.advance", {})), { ok: true, value: { seen: "e1-next", next: "e1-next-next" } });
  assert.equal(Ref.getUnsafe(bookmarkRef), "e1-next-next");
  assert.equal(released, 2);

  denyNext = true;
  const limited = await Effect.runPromise(client.invoke("bookmark.advance", {}));
  assert.equal("kind" in limited, true);
  assert.equal(seenResponses.at(-1)?.status, 429);
  assert.equal(seenResponses.at(-1)?.retryAfter, "7");
  denyNext = false;

  const sseItems = await Effect.runPromise(
    Effect.scoped(Effect.flatMap(client.subscribe("bookmark.ping", {}), (stream) => Stream.runCollect(stream))),
  );
  assert.deepEqual(Array.from(sseItems, (item) => item.data), [{ bookmark: "e1-next-next" }]);
  assert.equal(seenResponses.at(-1)?.bookmark, "e1-next-next");

  const wsClient = Http.client(`${served.url}/api`, {
    events: "websocket",
    headers: () => Effect.succeed({ "x-d1-bookmark": "ws-e9" }),
  });
  const wsItems = await Effect.runPromise(
    Effect.scoped(Effect.flatMap(wsClient.subscribe("bookmark.ping", {}), (stream) => Stream.runCollect(stream))),
  );
  assert.deepEqual(Array.from(wsItems, (item) => item.data), [{ bookmark: "ws-e9" }]);

  const mcpAnswer = await mcp(mcpRequest("tools/call", { name: "bookmark.advance", arguments: {} }, { headers: { "x-d1-bookmark": "m1", "X-Request-Id": "r-mcp" } }));
  assert.equal(mcpAnswer.status, 200);
  assert.equal(mcpAnswer.headers.get("Content-Type"), "application/json");
  assert.equal(mcpAnswer.headers.get("x-d1-bookmark"), "m1-next");
  assert.equal(mcpAnswer.headers.get("X-Request-Id"), "r-mcp");
  assert.equal(mcpAnswer.headers.get("Vary"), "X-Tenant, Origin");

  const handshakeAnswer = await legacyMcp(
    new Request("https://bm.example/mcp", {
      method: "POST",
      headers: { Origin: ORIGIN, "Content-Type": "application/json", "MCP-Protocol-Version": "2025-11-25", "x-d1-bookmark": "h1", "X-Request-Id": "r-hs" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "bookmark.advance", arguments: {} } }),
    }),
  );
  assert.equal(handshakeAnswer.status, 200);
  assert.equal(handshakeAnswer.headers.get("Content-Type"), "application/json");
  assert.equal(handshakeAnswer.headers.get("x-d1-bookmark"), "h1-next");
  assert.equal(handshakeAnswer.headers.get("X-Request-Id"), "r-hs");
  assert.equal(handshakeAnswer.headers.get("Mcp-Session-Id"), null);
});

test("mixed-visibility target returns 401/403/429 per capability without blocking public capabilities or tools/list", async (t) => {
  class RequestAuth extends Context.Service<RequestAuth, { readonly role: string | undefined }>()("request-services/MixedAuth") {}

  const Ok = Schema.Struct({ ok: Schema.Boolean });
  const mixedApp = App.make({
    description: "Mixed visibility target.",
    targets: { api: { surfaces: ["http"] }, mcp: { surfaces: ["mcp"] } },
    capabilities: [
      Capability.make({
        id: "mixed.public",
        description: "Public capability.",
        audience: ["api", "mcp"],
        readOnly: true,
        output: Ok,
        run: () => Effect.succeed({ ok: true }),
      }),
      Capability.make({
        id: "mixed.me",
        description: "Authenticated capability.",
        audience: ["api", "mcp"],
        output: Ok,
        run: () =>
          RequestAuth.use((auth) =>
            auth.role === undefined ? Effect.fail(new Session.CallFailed(callFailure("unauthenticated", "Authentication required."))) : Effect.succeed({ ok: true }),
          ),
      }),
      Capability.make({
        id: "mixed.admin",
        description: "Admin-only capability.",
        audience: ["api", "mcp"],
        output: Ok,
        run: () =>
          RequestAuth.use((auth) => {
            if (auth.role === undefined) return Effect.fail(new Session.CallFailed(callFailure("unauthenticated", "Authentication required.")));
            if (auth.role !== "admin") return Effect.fail(new Session.CallFailed(callFailure("forbidden", "Admin role required.")));
            return Effect.succeed({ ok: true });
          }),
      }),
      Capability.make({
        id: "mixed.limited",
        description: "Rate-limited capability.",
        audience: ["api", "mcp"],
        output: Ok,
        run: () => Effect.fail(new Session.CallFailed(callFailure("rate-limited", "Too many requests.", { retryAfterSeconds: 30 }))),
      }),
    ],
  });

  const layer = Layer.effect(
    RequestAuth,
    Remote.IncomingRequest.use((request) =>
      Effect.sync(() => {
        const auth = request.headers.get("Authorization") ?? "";
        return { role: auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : undefined };
      }),
    ),
  );

  const onResponse = ({ status, headers }: Remote.ResponseDecoration) =>
    Effect.sync(() => {
      if (status === 401) headers.set("WWW-Authenticate", 'Bearer realm="api"');
    });

  const http = Http.toWebHandler(mixedApp, layer, { base: "/api", services: "per-request", onResponse });
  const mcp = Mcp.toWebHandler(mixedApp, layer, { name: "mixed", version: "0.0.0", services: "per-request", onResponse });
  t.after(() => mcp.dispose());

  const serverScope = Effect.runSync(Scope.make());
  const served = await Effect.runPromise(NodeServer.serve({ "/api": http, "/mcp": mcp }, { port: 0 }).pipe(Scope.provide(serverScope)));
  t.after(() => Effect.runPromise(Scope.close(serverScope, Exit.void)));

  let token: string | undefined;
  let lastStatus = 0;
  let lastHeaders = new Headers();
  const client = Http.client(`${served.url}/api`, {
    headers: () => Effect.sync(() => (token === undefined ? {} : { Authorization: `Bearer ${token}` })),
    onResponse: ({ status, headers }) =>
      Effect.sync(() => {
        lastStatus = status;
        lastHeaders = headers;
      }),
  });

  assert.equal((await Effect.runPromise(client.capabilities)).length, 4);
  assert.deepEqual(await Effect.runPromise(client.invoke("mixed.public", {})), { ok: true, value: { ok: true } });

  const unauth = await Effect.runPromise(client.invoke("mixed.me", {}));
  assert.equal("kind" in unauth && unauth.kind, "unauthenticated");
  assert.equal(lastStatus, 401);
  assert.equal(lastHeaders.get("WWW-Authenticate"), 'Bearer realm="api"');

  token = "user";
  assert.deepEqual(await Effect.runPromise(client.invoke("mixed.me", {})), { ok: true, value: { ok: true } });
  const forb = await Effect.runPromise(client.invoke("mixed.admin", {}));
  assert.equal("kind" in forb && forb.kind, "forbidden");
  assert.equal(lastStatus, 403);

  token = "admin";
  assert.deepEqual(await Effect.runPromise(client.invoke("mixed.admin", {})), { ok: true, value: { ok: true } });

  const limited = await Effect.runPromise(client.invoke("mixed.limited", {}));
  assert.equal("kind" in limited && limited.kind, "rate-limited");
  assert.equal("kind" in limited && limited.retryAfterSeconds, 30);
  assert.equal(lastStatus, 429);
  assert.equal(lastHeaders.get("Retry-After"), "30");

  const mcpList = await mcp(mcpRequest("tools/list", {}));
  assert.equal(mcpList.status, 200);
  const mcpLimited = await mcp(mcpRequest("tools/call", { name: "mixed.limited", arguments: {} }));
  assert.equal(mcpLimited.status, 200);
  const mcpBody = await json(mcpLimited);
  const ToolError = Schema.Struct({
    result: Schema.Struct({
      isError: Schema.Literal(true),
      content: Schema.Array(Schema.Struct({ text: Schema.String })),
    }),
  });
  const parsedMcp = Schema.decodeUnknownSync(ToolError)(mcpBody);
  assert.partialDeepStrictEqual(JSON.parse(parsedMcp.result.content[0]?.text ?? "{}"), { kind: "rate-limited", retryAfterSeconds: 30 });
});
