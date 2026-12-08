import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { capabilitiesFor, createSession, defineApp, eventsFor, httpHandler, isRefusal, mcpHandler, ok, refuse } from "../src/index.ts";
import type { Application, Refusal } from "../src/index.ts";
import { webhookDelivery } from "../src/node.ts";
import { readJson, toJsonSchema } from "./fixture.ts";
import { ManualClock } from "./manual-clock.ts";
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

test("an app with a non-function use property is still served as an App with its given context", async () => {
  const appWithUse = { ...app, use: null };
  const served = await askCaller(httpHandler(appWithUse, { toJsonSchema, context: { caller: "use" } }));
  assert.deepEqual(await readJson(served, z.object({ ok: z.literal(true), value: Who })), { ok: true, value: { caller: "use", target: "api" } });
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
