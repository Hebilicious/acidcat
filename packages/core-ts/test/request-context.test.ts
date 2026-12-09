import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { callFailure, capabilitiesFor, createSession, defineApp, eventsFor, httpClient, httpHandler, isRefusal, mcpHandler, mcpHandshake, ok, refuse } from "../src/index.ts";
import type { Application, Refusal } from "../src/index.ts";
import { serve, webhookDelivery } from "../src/node.ts";
import { readJson, toJsonSchema } from "./fixture.ts";
import { ManualClock } from "./manual-clock.ts";
import { sseReader } from "../../../test-support/sse.ts";
import { startReceiver, testCertificate } from "./webhook-receiver.ts";
import { until } from "../../../test-support/until.ts";
import { mcpHeaders } from "./mcp-headers.ts";

interface Services {
  readonly caller: string;
}

const capability = capabilitiesFor<Services>();
const event = eventsFor<Services>();

const Who = z.object({ caller: z.string(), target: z.string() });

const callerGet = capability({
  id: "caller.get",
  description: "Give the caller of the request and the target of the session.",
  audience: ["api", "mcp"],
  readOnly: true,
  output: Who,
  run: (_input, { context, target }) => ok({ caller: context.caller, target }),
});

const askCaller = (handler: ReturnType<typeof httpHandler>, headers: Record<string, string> = {}) =>
  handler(new Request("https://who.example/capabilities/caller.get", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{}" }));

const app = defineApp({
  description: "Tell who calls, and through which target.",
  targets: { app: { surfaces: ["typescript"] }, api: { surfaces: ["http"] }, mcp: { surfaces: ["mcp"] } },
  capabilities: [callerGet],
  events: [
    event({
      id: "caller.greeted",
      description: "Give one occurrence with the caller and the target of the session, then end.",
      audience: ["app", "api"],
      payload: Who,
      async *subscribe(_input, { context, target }) {
        yield { data: { caller: context.caller, target } };
      },
    }),
    event({
      id: "caller.watched",
      description: "Give one occurrence with the caller and the target of the session, then wait until the subscription ends.",
      audience: ["mcp"],
      payload: Who,
      async *subscribe(_input, { context, target, signal }) {
        yield { data: { caller: context.caller, target } };
        await new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    }),
  ],
});

function bearerContexts() {
  const counts = { created: 0, released: 0 };
  const createContext = (request: Request): (Services & AsyncDisposable) | Refusal => {
    const caller = /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];
    if (caller === undefined) return refuse(401, "Give a valid token.", { "WWW-Authenticate": "Bearer" });
    counts.created += 1;
    return { caller, [Symbol.asyncDispose]: async () => void (counts.released += 1) };
  };
  return { counts, createContext };
}

const Message = z.object({ message: z.string() }).strict();

test("through HTTP, a capability reads the caller from the context of the request and the target from the call", async () => {
  const { counts, createContext } = bearerContexts();
  const handler = httpHandler(app, { allowedOrigins: [], toJsonSchema, createContext });
  const call = (headers: Record<string, string>) => askCaller(handler, headers);

  const answer = await call({ Authorization: "Bearer ada" });
  assert.equal(answer.status, 200);
  assert.deepEqual(await readJson(answer, z.object({ ok: z.literal(true), value: Who })), { ok: true, value: { caller: "ada", target: "api" } });
  assert.deepEqual(counts, { created: 1, released: 1 });

  const refused = await call({});
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("WWW-Authenticate"), "Bearer");
  assert.equal(refused.headers.get("Content-Type"), "application/json");
  assert.deepEqual(await readJson(refused, Message), { message: "Give a valid token." });
  assert.deepEqual(counts, { created: 1, released: 1 });

  const appWithUse = { ...app, use: null };
  const served = await askCaller(httpHandler(appWithUse, { toJsonSchema, context: { caller: "use" } }));
  assert.deepEqual(await readJson(served, z.object({ ok: z.literal(true), value: Who })), { ok: true, value: { caller: "use", target: "api" } });
});

test("through HTTP, the provider of an event reads the caller and the target, and the stream releases the context when it ends", async (t) => {
  const { counts, createContext } = bearerContexts();
  const handler = httpHandler(app, { allowedOrigins: [], toJsonSchema, createContext });
  const subscribe = (headers: Record<string, string>) =>
    handler(new Request("https://who.example/events/caller.greeted", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{}" }));

  const stream = await subscribe({ Authorization: "Bearer grace" });
  assert.equal(stream.status, 200);
  const reader = sseReader(stream);
  const first = await reader.next();
  assert.equal(first?.event, "next");
  assert.deepEqual(z.object({ data: Who }).parse(JSON.parse(first?.data ?? "")).data, { caller: "grace", target: "api" });
  assert.equal((await reader.next())?.event, "complete");
  assert.equal(await reader.next(), undefined);
  await until(t, () => counts.released, (released) => released === 1);
  assert.deepEqual(counts, { created: 1, released: 1 });

  const refused = await subscribe({});
  assert.equal(refused.status, 401);
  assert.deepEqual(await readJson(refused, Message), { message: "Give a valid token." });
  assert.deepEqual(counts, { created: 1, released: 1 });
});

test("through MCP, a tool reads the caller from the context of the request and the target from the call", async () => {
  const { counts, createContext } = bearerContexts();
  const handler = mcpHandler(app, { name: "who", version: "0.0.0", allowedOrigins: [], toJsonSchema, createContext });
  const call = (headers: Record<string, string>) =>
    handler(
      new Request("https://who.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", "mcp-method": "tools/call", "mcp-name": "caller.get", "mcp-protocol-version": "2026-07-28", ...headers },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "caller.get", arguments: {}, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
        }),
      }),
    );

  const answer = await call({ Authorization: "Bearer ada" });
  assert.equal(answer.status, 200);
  const { result } = await readJson(answer, z.object({ result: z.object({ structuredContent: Who }) }));
  assert.deepEqual(result.structuredContent, { caller: "ada", target: "mcp" });
  assert.deepEqual(counts, { created: 1, released: 1 });

  const refused = await call({});
  assert.equal(refused.status, 401);
  assert.equal(refused.headers.get("WWW-Authenticate"), "Bearer");
  assert.equal(refused.headers.get("Content-Type"), "application/json");
  assert.deepEqual(await readJson(refused, Message), { message: "Give a valid token." });
  assert.deepEqual(counts, { created: 1, released: 1 });
});

test("the provider of an event receives the target of the session", async () => {
  await using session = createSession(app, { target: "app", context: { caller: "local" }, toJsonSchema });
  const occurrences = await session.subscribe("caller.greeted", {});
  assert.ok(!("kind" in occurrences));
  const step = await occurrences.next();
  assert.ok(step.done !== true);
  assert.deepEqual(step.value.data, { caller: "local", target: "app" });
});

test("a capability and the provider of an event serve another target of the application of their session, with the context of the session", async () => {
  const askApi = async (application: Application) => {
    const answer = await askCaller(httpHandler(application, { toJsonSchema }));
    return (await readJson(answer, z.object({ ok: z.literal(true), value: Who }))).value;
  };
  const relaying = defineApp({
    targets: { app: { surfaces: ["typescript"] }, api: { surfaces: ["http"] } },
    capabilities: [
      callerGet,
      capability({
        id: "caller.relay",
        description: "Ask the HTTP surface of the application who calls.",
        audience: ["app"],
        output: Who,
        run: async (_input, { application }) => ok(await askApi(application)),
      }),
    ],
    events: [
      event({
        id: "caller.relayed",
        description: "Give one occurrence with the answer of the HTTP surface of the application to who calls, then end.",
        audience: ["app"],
        payload: Who,
        async *subscribe(_input, { application }) {
          yield { data: await askApi(application) };
        },
      }),
    ],
  });

  await using session = createSession(relaying, { target: "app", context: { caller: "ada" }, toJsonSchema });
  assert.deepEqual(await session.invoke("caller.relay", {}), { ok: true, value: { caller: "ada", target: "api" } });
  const occurrences = await session.subscribe("caller.relayed", {});
  assert.ok(!("kind" in occurrences));
  const step = await occurrences.next();
  assert.ok(step.done !== true);
  assert.deepEqual(step.value.data, { caller: "ada", target: "api" });
});

function mcpRequest(caller: string, method: string, params: object): Request {
  return new Request("https://who.example/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...mcpHeaders(method, params), "MCP-Protocol-Version": "2026-07-28", Authorization: `Bearer ${caller}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } }),
  });
}

const Poll = z.object({ result: z.object({ events: z.array(z.object({ data: Who })), cursor: z.string() }) });

test("through MCP, a poll lease uses the context of the request that started it, and releases it when the lease ends", async (t) => {
  const { counts, createContext } = bearerContexts();
  const clock = new ManualClock();
  await using handler = mcpHandler(app, { name: "who", version: "0.0.0", allowedOrigins: [], toJsonSchema, createContext, clock, poll: { leaseMs: 1000 } });

  const started = await readJson(await handler(mcpRequest("ada", "events/poll", { name: "caller.watched" })), Poll);
  assert.deepEqual(counts, { created: 1, released: 0 });

  const read = async () => (await readJson(await handler(mcpRequest("ada", "events/poll", { name: "caller.watched", cursor: started.result.cursor })), Poll)).result.events;
  let events = await read();
  while (events.length === 0) events = await read();
  assert.deepEqual(events.map((each) => each.data), [{ caller: "ada", target: "mcp" }]);
  assert.equal(counts.created - counts.released, 1);

  clock.advance(1000);
  await until(t, () => ({ ...counts }), (seen) => seen.released === seen.created);
});

test("through MCP, a webhook subscription uses the context of the request that started it, and releases it when the subscription ends", async (t) => {
  const certificate = testCertificate();
  const receiver = await startReceiver(certificate);
  try {
    const { counts, createContext } = bearerContexts();
    const webhooks = webhookDelivery({ allowPrivateNetworks: true, ca: certificate.cert, retryDelayMs: () => 5 });
    await using handler = mcpHandler(app, {
      name: "who",
      version: "0.0.0",
      allowedOrigins: [],
      toJsonSchema,
      createContext,
      principal: (request) => request.headers.get("Authorization") ?? undefined,
      webhooks,
    });
    const delivery = { mode: "webhook", url: receiver.url, secret: `whsec_${Buffer.alloc(32, 7).toString("base64")}` };

    const subscribed = await handler(mcpRequest("grace", "events/subscribe", { name: "caller.watched", delivery }));
    assert.equal(subscribed.status, 200);
    await readJson(subscribed, z.object({ result: z.object({ id: z.string() }) }));
    assert.deepEqual(counts, { created: 1, released: 0 });

    const [delivered] = await receiver.waitForDeliveries(t, 1);
    assert.deepEqual(z.object({ data: Who }).parse(delivered?.body).data, { caller: "grace", target: "mcp" });
    assert.deepEqual(counts, { created: 1, released: 0 });

    const ended = await handler(mcpRequest("grace", "events/unsubscribe", { name: "caller.watched", delivery: { url: receiver.url } }));
    assert.equal(ended.status, 200);
    await until(t, () => ({ ...counts }), (seen) => seen.released === seen.created);
    assert.deepEqual(counts, { created: 2, released: 2 });
  } finally {
    await receiver.close();
  }
});

test("refuse gives a refusal that isRefusal tells from a context, and throws a RangeError for a status that is not an integer from 400 to 599", () => {
  const refusal = refuse(403, "No.");
  assert.equal(isRefusal(refusal), true);
  assert.equal(refusal.status, 403);
  assert.equal(refusal.message, "No.");
  assert.equal(isRefusal({ status: 403, message: "No.", headers: new Headers() }), false);
  assert.equal(isRefusal(null), false);
  for (const status of [200, 399, 600, 401.5, Number.NaN]) assert.throws(() => refuse(status, "No."), RangeError, String(status));
  assert.equal(refuse(400, "No.").status, 400);
  assert.equal(refuse(599, "No.").status, 599);
});

test("CORS preflight skips createContext and a refusal from an allowed origin keeps CORS headers and merges Vary", async () => {
  const origin = "https://app.example.com";
  let called = 0;
  const createContext = () => {
    called += 1;
    return refuse(401, "Give a token.", { "WWW-Authenticate": "Bearer", Vary: "Accept-Encoding" });
  };
  const http = httpHandler(app, { allowedOrigins: [origin], toJsonSchema, createContext });
  await using mcp = mcpHandler(app, { name: "who", version: "0.0.0", allowedOrigins: [origin], toJsonSchema, createContext });

  for (const [handler, url, methods] of [
    [http, "https://who.example/capabilities/caller.get", "GET, POST"],
    [mcp, "https://who.example/mcp", "POST"],
  ] as const) {
    const preflight = await handler(
      new Request(url, {
        method: "OPTIONS",
        headers: { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "Authorization, X-API-Key, bad header" },
      }),
    );
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), origin);
    assert.equal(preflight.headers.get("Access-Control-Allow-Methods"), methods);
    assert.equal(preflight.headers.get("Access-Control-Allow-Headers"), "Authorization, X-API-Key");
    assert.equal(preflight.headers.get("Access-Control-Expose-Headers"), "*");
    assert.equal(called, 0);
  }

  const httpRefused = await http(new Request("https://who.example/capabilities", { headers: { Origin: origin } }));
  assert.equal(httpRefused.status, 401);
  assert.equal(httpRefused.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(httpRefused.headers.get("Access-Control-Expose-Headers"), "*");
  assert.equal(httpRefused.headers.get("Vary"), "Accept-Encoding, Origin");

  const mcpRefused = await mcp(
    new Request("https://who.example/mcp", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: "{}",
    }),
  );
  assert.equal(mcpRefused.status, 401);
  assert.equal(mcpRefused.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(mcpRefused.headers.get("Access-Control-Expose-Headers"), "*");
  assert.equal(mcpRefused.headers.get("Vary"), "Accept-Encoding, Origin");
  assert.equal(called, 2);
});

test("HTTP and MCP onResponse decorates headers after execution and before context disposal, and HTTP client propagates dynamic headers", async (t) => {
  interface BookmarkContext {
    bookmark: string;
    disposed: boolean;
  }
  const cap = capabilitiesFor<BookmarkContext>();
  const ev = eventsFor<BookmarkContext>();
  const bookmarkApp = defineApp({
    description: "Bookmark session test.",
    targets: { api: { surfaces: ["http"] }, mcp: { surfaces: ["mcp"] } },
    capabilities: [
      cap({
        id: "bookmark.advance",
        description: "Advance the request bookmark.",
        audience: ["api", "mcp"],
        output: z.object({ seen: z.string(), next: z.string() }),
        run: (_input, { context }) => {
          const seen = context.bookmark;
          context.bookmark = `${seen}-next`;
          return ok({ seen, next: context.bookmark });
        },
      }),
    ],
    events: [
      ev({
        id: "bookmark.ping",
        description: "Emit the current bookmark once.",
        audience: ["api", "mcp"],
        payload: z.object({ bookmark: z.string() }),
        async *subscribe(_input, { context }) {
          yield { data: { bookmark: context.bookmark } };
        },
      }),
    ],
  });

  const origin = "https://app.example.com";
  let released = 0;
  let hookCalls = 0;
  const createContext = (request: Request): (BookmarkContext & AsyncDisposable) | Refusal => {
    if (request.headers.get("X-Deny") === "1") return refuse(429, "Slow down.", { "Retry-After": "5" });
    const ctx: BookmarkContext & AsyncDisposable = {
      bookmark: request.headers.get("x-d1-bookmark") ?? "b0",
      disposed: false,
      [Symbol.asyncDispose]: async () => {
        ctx.disposed = true;
        released += 1;
      },
    };
    return ctx;
  };
  const onResponse = ({ request, status, headers, context }: { readonly request: Request; readonly status: number; readonly headers: Headers; readonly context: BookmarkContext }) => {
    hookCalls += 1;
    assert.equal(context.disposed, false, "onResponse runs before context disposal");
    headers.set("x-d1-bookmark", context.bookmark);
    headers.set("X-Status-Seen", String(status));
    headers.set("Content-Type", "text/plain");
    headers.set("Vary", "X-Tenant");
    const reqId = request.headers.get("X-Request-Id");
    if (reqId !== null) headers.set("X-Request-Id", reqId);
  };

  const http = httpHandler(bookmarkApp, { allowedOrigins: [origin], base: "/api", toJsonSchema, createContext, onResponse });
  await using mcp = mcpHandler(bookmarkApp, { name: "bm", version: "0.0.0", allowedOrigins: [origin], toJsonSchema, createContext, onResponse });
  const legacyMcp = mcpHandshake(mcp);

  const server = await serve({ "/api": http, "/mcp": legacyMcp }, { port: 0 });
  t.after(() => server.close());

  const preflight = await http(new Request("https://bm.example/api/capabilities", { method: "OPTIONS", headers: { Origin: origin } }));
  assert.equal(preflight.status, 204);
  const refused = await http(new Request("https://bm.example/api/capabilities", { headers: { Origin: origin, "X-Deny": "1" } }));
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get("Retry-After"), "5");
  assert.equal(hookCalls, 0);

  let clientBookmark = "b1";
  const observedStatuses: { readonly status: number; readonly bookmark: string | null; readonly retryAfter: string | null }[] = [];
  let denyNext = false;
  const client = httpClient(`${server.url}/api`, {
    headers: async () => ({
      "x-d1-bookmark": clientBookmark,
      "X-Request-Id": `req-${observedStatuses.length + 1}`,
      ...(denyNext ? { "X-Deny": "1" } : {}),
    }),
    onResponse: ({ status, headers }) => {
      observedStatuses.push({ status, bookmark: headers.get("x-d1-bookmark"), retryAfter: headers.get("Retry-After") });
      const next = headers.get("x-d1-bookmark");
      if (next !== null) clientBookmark = next;
    },
  });

  const first = await client.invoke("bookmark.advance", {});
  assert.deepEqual(first, { ok: true, value: { seen: "b1", next: "b1-next" } });
  assert.equal(clientBookmark, "b1-next");
  assert.equal(released, 1);

  const second = await client.invoke("bookmark.advance", {});
  assert.deepEqual(second, { ok: true, value: { seen: "b1-next", next: "b1-next-next" } });
  assert.equal(clientBookmark, "b1-next-next");
  assert.equal(released, 2);

  denyNext = true;
  const limited = await client.invoke("bookmark.advance", {});
  assert.equal("kind" in limited, true);
  assert.equal(observedStatuses.at(-1)?.status, 429);
  assert.equal(observedStatuses.at(-1)?.retryAfter, "5");
  denyNext = false;

  const stream = await client.subscribe("bookmark.ping", {});
  assert.ok(!("kind" in stream));
  const received: unknown[] = [];
  for await (const occ of stream) received.push(occ.data);
  assert.deepEqual(received, [{ bookmark: "b1-next-next" }]);
  assert.equal(observedStatuses.at(-1)?.bookmark, "b1-next-next");

  const wsClient = httpClient(`${server.url}/api`, {
    events: "websocket",
    headers: () => ({ "x-d1-bookmark": "ws-b9" }),
  });
  const wsStream = await wsClient.subscribe("bookmark.ping", {});
  assert.ok(!("kind" in wsStream));
  const wsReceived: unknown[] = [];
  for await (const occ of wsStream) wsReceived.push(occ.data);
  assert.deepEqual(wsReceived, [{ bookmark: "ws-b9" }]);

  const corsAnswer = await http(
    new Request("https://bm.example/api/capabilities/bookmark.advance", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", "x-d1-bookmark": "c1", "X-Request-Id": "r-cors" },
      body: "{}",
    }),
  );
  assert.equal(corsAnswer.headers.get("Content-Type"), "application/json");
  assert.equal(corsAnswer.headers.get("x-d1-bookmark"), "c1-next");
  assert.equal(corsAnswer.headers.get("X-Request-Id"), "r-cors");
  assert.equal(corsAnswer.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(corsAnswer.headers.get("Vary"), "X-Tenant, Origin");

  const mcpAnswer = await mcp(
    new Request("https://bm.example/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2026-07-28",
        ...mcpHeaders("tools/call", { name: "bookmark.advance" }),
        Origin: origin,
        "x-d1-bookmark": "m1",
        "X-Request-Id": "r-mcp",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "bookmark.advance", arguments: {}, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
      }),
    }),
  );
  assert.equal(mcpAnswer.status, 200);
  assert.equal(mcpAnswer.headers.get("Content-Type"), "application/json");
  assert.equal(mcpAnswer.headers.get("x-d1-bookmark"), "m1-next");
  assert.equal(mcpAnswer.headers.get("X-Request-Id"), "r-mcp");
  assert.equal(mcpAnswer.headers.get("Vary"), "X-Tenant, Origin");

  const handshakeAnswer = await legacyMcp(
    new Request("https://bm.example/mcp", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", "MCP-Protocol-Version": "2025-11-25", "x-d1-bookmark": "h1", "X-Request-Id": "r-hs" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "bookmark.advance", arguments: {} } }),
    }),
  );
  assert.equal(handshakeAnswer.status, 200);
  assert.equal(handshakeAnswer.headers.get("Content-Type"), "application/json");
  assert.equal(handshakeAnswer.headers.get("x-d1-bookmark"), "h1-next");
  assert.equal(handshakeAnswer.headers.get("X-Request-Id"), "r-hs");
  assert.equal(handshakeAnswer.headers.get("Mcp-Session-Id"), null);

  const badHeaderClient = httpClient(`${server.url}/api`, { headers: () => ({ Authorization: "Bearer secret\nnewline" }) });
  const badOutcome = await badHeaderClient.invoke("bookmark.advance", {});
  assert.equal("kind" in badOutcome && badOutcome.kind, "invalid-input");
  assert.ok("message" in badOutcome && !badOutcome.message.includes("secret"));
});

test("mixed-visibility target returns 401/403/429 per capability without blocking public capabilities or tools/list", async (t) => {
  interface RequestAuth {
    readonly role: string | undefined;
  }
  const cap = capabilitiesFor<RequestAuth>();
  const Ok = z.object({ ok: z.boolean() });
  const mixedApp = defineApp({
    description: "Mixed visibility target.",
    targets: { api: { surfaces: ["http"] }, mcp: { surfaces: ["mcp"] } },
    capabilities: [
      cap({
        id: "mixed.public",
        description: "Public capability.",
        audience: ["api", "mcp"],
        readOnly: true,
        output: Ok,
        run: () => ok({ ok: true }),
      }),
      cap({
        id: "mixed.me",
        description: "Authenticated capability.",
        audience: ["api", "mcp"],
        output: Ok,
        run: (_input, { context }) => (context.role === undefined ? callFailure("unauthenticated", "Authentication required.") : ok({ ok: true })),
      }),
      cap({
        id: "mixed.admin",
        description: "Admin-only capability.",
        audience: ["api", "mcp"],
        output: Ok,
        run: (_input, { context }) => {
          if (context.role === undefined) return callFailure("unauthenticated", "Authentication required.");
          if (context.role !== "admin") return callFailure("forbidden", "Admin role required.");
          return ok({ ok: true });
        },
      }),
      cap({
        id: "mixed.limited",
        description: "Rate-limited capability.",
        audience: ["api", "mcp"],
        output: Ok,
        run: () => callFailure("rate-limited", "Too many requests.", { retryAfterSeconds: 30 }),
      }),
    ],
  });

  const createContext = (request: Request): RequestAuth => {
    const auth = request.headers.get("Authorization") ?? "";
    return { role: auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : undefined };
  };
  const onResponse = ({ status, headers }: { readonly status: number; readonly headers: Headers }) => {
    if (status === 401) headers.set("WWW-Authenticate", 'Bearer realm="api"');
  };

  const http = httpHandler(mixedApp, { base: "/api", toJsonSchema, createContext, onResponse });
  await using mcp = mcpHandler(mixedApp, { name: "mixed", version: "0.0.0", toJsonSchema, createContext, onResponse });
  const server = await serve({ "/api": http, "/mcp": mcp }, { port: 0 });
  t.after(() => server.close());

  let token: string | undefined;
  let lastStatus = 0;
  let lastHeaders = new Headers();
  const client = httpClient(`${server.url}/api`, {
    headers: () => (token === undefined ? {} : { Authorization: `Bearer ${token}` }),
    onResponse: ({ status, headers }) => {
      lastStatus = status;
      lastHeaders = headers;
    },
  });

  const listed = await client.capabilities();
  assert.ok(listed instanceof Map && listed.size === 4);
  assert.deepEqual(await client.invoke("mixed.public", {}), { ok: true, value: { ok: true } });

  const unauth = await client.invoke("mixed.me", {});
  assert.equal("kind" in unauth && unauth.kind, "unauthenticated");
  assert.equal(lastStatus, 401);
  assert.equal(lastHeaders.get("WWW-Authenticate"), 'Bearer realm="api"');

  token = "user";
  assert.deepEqual(await client.invoke("mixed.me", {}), { ok: true, value: { ok: true } });
  const forb = await client.invoke("mixed.admin", {});
  assert.equal("kind" in forb && forb.kind, "forbidden");
  assert.equal(lastStatus, 403);

  token = "admin";
  assert.deepEqual(await client.invoke("mixed.admin", {}), { ok: true, value: { ok: true } });

  const limited = await client.invoke("mixed.limited", {});
  assert.equal("kind" in limited && limited.kind, "rate-limited");
  assert.equal("kind" in limited && limited.retryAfterSeconds, 30);
  assert.equal(lastStatus, 429);
  assert.equal(lastHeaders.get("Retry-After"), "30");

  const mcpList = await mcp(
    new Request("https://mixed.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "MCP-Protocol-Version": "2026-07-28", ...mcpHeaders("tools/list", {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } }),
    }),
  );
  assert.equal(mcpList.status, 200);
  const listedTools = await readJson(mcpList, z.object({ result: z.object({ tools: z.array(z.unknown()) }) }));
  assert.equal(listedTools.result.tools.length, 4);

  const mcpLimited = await mcp(
    new Request("https://mixed.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "MCP-Protocol-Version": "2026-07-28", ...mcpHeaders("tools/call", { name: "mixed.limited" }) },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "mixed.limited", arguments: {}, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
      }),
    }),
  );
  assert.equal(mcpLimited.status, 200);
  const mcpBody = await readJson(mcpLimited, z.object({ result: z.object({ isError: z.literal(true), content: z.array(z.object({ text: z.string() })) }) }));
  assert.deepEqual(
    z.object({ kind: z.string(), retryAfterSeconds: z.number() }).parse(JSON.parse(mcpBody.result.content[0]?.text ?? "{}")),
    { kind: "rate-limited", retryAfterSeconds: 30 },
  );
});
