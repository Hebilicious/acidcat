import { randomUUID } from "node:crypto";

import {
  Checks,
  EVENTS_REVISION,
  expect,
  expectEqual,
  httpChannel,
  isObject,
  mcpRequestHeaders,
  memberOf,
  META,
  openWs,
  parseJson,
  readJson,
  sseReader,
  until,
} from "@acid-cat/toolkit/conform-primitives";
import { httpWebSocketUrl } from "@acid-cat/shared-ts/http-ws";
import { httpWsClientMessage, isOccurrence } from "@acid-cat/spec-ts";

const REMOTE_RULE = "spec/surfaces/README.md#remote-surfaces";
const WS_RULE = "spec/surfaces/http.md#websocket-events";

export interface RequestContextOptions {
  readonly http?: string | undefined;
  readonly mcp?: string | undefined;
  readonly token: string;
  readonly caller: string;
}

interface ContextCounts {
  readonly acquired: number;
  readonly released: number;
}

function readContextCounts(value: unknown, expectedCaller: string, expectedTarget: string): ContextCounts {
  expect(isObject(value), `fixture.context must return an object, got ${JSON.stringify(value)}`);
  expectEqual(value.caller, expectedCaller, "caller");
  expectEqual(value.target, expectedTarget, "target");
  const { acquired, released } = value;
  expect(
    typeof acquired === "number" && Number.isSafeInteger(acquired) && acquired >= 0,
    `acquired must be a non-negative integer, got ${JSON.stringify(acquired)}`,
  );
  expect(
    typeof released === "number" && Number.isSafeInteger(released) && released >= 0,
    `released must be a non-negative integer, got ${JSON.stringify(released)}`,
  );
  return { acquired, released };
}

function expectContextOccurrence(value: unknown, expectedCaller: string, expectedTarget: string, what: string): void {
  expect(isOccurrence(value), `expected an occurrence, got ${JSON.stringify(value)}`);
  expectEqual(value.name, "fixture.context.stream", "the name of the occurrence");
  expectEqual(value.data, { caller: expectedCaller, target: expectedTarget }, what);
}

async function expectRefusal(response: Response, what: string): Promise<void> {
  expectEqual(response.status, 401, `status of ${what}`);
  expectEqual(response.headers.get("WWW-Authenticate"), "Bearer", `WWW-Authenticate of ${what}`);
  expectEqual(response.headers.get("Content-Type"), "application/json", `Content-Type of ${what}`);
  const body = await readJson(response);
  const message = memberOf(body, "message");
  expect(typeof message === "string" && message.length > 0, `${what} must return a non-empty message, got ${JSON.stringify(body)}`);
}

async function waitForRelease(
  what: string,
  before: ContextCounts,
  read: () => Promise<ContextCounts>,
  signal: AbortSignal,
): Promise<void> {
  const first = await read();
  expect(
    first.acquired >= before.acquired + 2,
    `${what}: expected a per-request context to be acquired (before=${before.acquired}, after=${first.acquired})`,
  );
  if (first.acquired - first.released === 1) return;
  await until(what, read, (counts) => counts.acquired - counts.released === 1, signal);
}

async function checkHttpRequestContext(
  url: string,
  token: string,
  caller: string,
  options: { readonly deadline: number; readonly signal?: AbortSignal | undefined },
): Promise<Checks> {
  const checks = new Checks("http request-context", options.deadline, options.signal);
  const auth = { Authorization: `Bearer ${token}` };

  const post = (path: string, headers: Readonly<Record<string, string>>, signal: AbortSignal) =>
    fetch(`${url}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: "{}",
      signal,
    });

  const callContext = async (signal: AbortSignal): Promise<ContextCounts> => {
    const response = await post("/capabilities/fixture.context", auth, signal);
    expectEqual(response.status, 200, "status of fixture.context");
    const body = await readJson(response);
    expectEqual(memberOf(body, "ok"), true, "ok of fixture.context");
    return readContextCounts(memberOf(body, "value"), caller, "api");
  };

  await checks.run("a capability reads the per-request caller and target, refuses missing credentials, and releases its context", REMOTE_RULE, async (signal) => {
    const first = await callContext(signal);
    expectEqual(first.acquired - first.released, 1, "active contexts during first call");

    await expectRefusal(await post("/capabilities/fixture.context", {}, signal), "unauthenticated capability call");

    const second = await callContext(signal);
    expectEqual(second.acquired, first.acquired + 1, "acquired after second call (refusal acquired none)");
    expectEqual(second.released, first.released + 1, "released after second call (first call released)");
  });

  await checks.run("an SSE subscription reads the per-request caller and target, refuses missing credentials, and releases its context when it ends", REMOTE_RULE, async (signal) => {
    await expectRefusal(await post("/events/fixture.context.stream", {}, signal), "unauthenticated SSE subscription");

    const before = await callContext(signal);
    const response = await post("/events/fixture.context.stream", auth, signal);
    expectEqual(response.status, 200, "status of authenticated SSE subscription");
    const reader = sseReader(response);
    try {
      const next = await reader.next();
      expectEqual(next?.event, "next", "first SSE event");
      expectContextOccurrence(parseJson(next?.data ?? "null"), caller, "api", "SSE occurrence data");
      expectEqual((await reader.next())?.event, "complete", "complete SSE event");
      expectEqual(await reader.next(), undefined, "EOF after complete");
    } finally {
      await reader.cancel();
    }

    await waitForRelease("the SSE subscription releases its context", before, () => callContext(signal), signal);
  });

  await checks.run("a WebSocket connection reads the per-request caller and target, refuses missing credentials with 4401, and releases its context when closed", WS_RULE, async (signal) => {
    const wsUrl = httpWebSocketUrl(url);
    const unauth = await openWs(wsUrl, signal);
    try {
      unauth.send(httpWsClientMessage.connectionInit());
      const closed = await unauth.closed(signal);
      expectEqual(closed.code, 4401, "close code for unauthenticated WebSocket");
    } finally {
      unauth.close();
    }

    const before = await callContext(signal);
    const ws = await openWs(wsUrl, signal);
    try {
      ws.send(httpWsClientMessage.connectionInit(auth));
      expectEqual((await ws.next(signal)).type, "connection_ack", "connection_ack");
      ws.send(httpWsClientMessage.subscribe("ctx", "fixture.context.stream", {}));
      const sub = await ws.next(signal);
      expectEqual(sub.type, "subscribed", "subscribed");
      const next = await ws.next(signal);
      expect(next.type === "next", `expected next message, got ${JSON.stringify(next)}`);
      expectContextOccurrence(next.payload, caller, "api", "WebSocket occurrence data");
      expectEqual((await ws.next(signal)).type, "complete", "complete");
    } finally {
      ws.close();
    }
    await ws.closed(signal).catch(() => undefined);

    await waitForRelease("the WebSocket connection releases its context", before, () => callContext(signal), signal);
  });

  return checks;
}

async function checkMcpRequestContext(
  url: string,
  token: string,
  caller: string,
  options: { readonly deadline: number; readonly signal?: AbortSignal | undefined },
): Promise<Checks> {
  const checks = new Checks("mcp request-context", options.deadline, options.signal);
  const auth = { Authorization: `Bearer ${token}` };
  const channel = httpChannel(url, auth);

  const postUnauth = (method: string, params: Record<string, unknown>, signal: AbortSignal) =>
    fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": EVENTS_REVISION,
        ...mcpRequestHeaders(method, params),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: `conform-${randomUUID()}`, method, params: { ...params, _meta: META } }),
      signal,
    });

  const callContext = async (signal: AbortSignal): Promise<ContextCounts> => {
    const message = await channel.request("tools/call", { name: "fixture_context", arguments: {} }, signal);
    const structured = memberOf(memberOf(message, "result"), "structuredContent");
    return readContextCounts(structured, caller, "mcp");
  };

  await checks.run("a tool reads the per-request caller and target, refuses missing credentials, and releases its context", REMOTE_RULE, async (signal) => {
    const first = await callContext(signal);
    expectEqual(first.acquired - first.released, 1, "active contexts during first tool call");

    await expectRefusal(
      await postUnauth("tools/call", { name: "fixture_context", arguments: {} }, signal),
      "unauthenticated MCP tool call",
    );

    const second = await callContext(signal);
    expectEqual(second.acquired, first.acquired + 1, "acquired after second tool call (refusal acquired none)");
    expectEqual(second.released, first.released + 1, "released after second tool call (first call released)");
  });

  await checks.run("events/stream reads the per-request caller and target, refuses missing credentials, and releases its context when it ends", REMOTE_RULE, async (signal) => {
    await expectRefusal(
      await postUnauth("events/stream", { name: "fixture.context.stream", arguments: {} }, signal),
      "unauthenticated MCP events/stream",
    );

    const before = await callContext(signal);
    const id = `conform-${randomUUID()}`;
    const stream = await channel.stream(id, { name: "fixture.context.stream", arguments: {} }, signal);
    try {
      const active = await stream.next();
      expectEqual(memberOf(active, "method"), "notifications/events/active", "active notification");
      const event = await stream.next();
      expectEqual(memberOf(event, "method"), "notifications/events/event", "event notification");
      const params = memberOf(event, "params");
      expect(isObject(params), `expected notification params, got ${JSON.stringify(event)}`);
      const { _meta: _, ...occurrenceData } = params;
      expectContextOccurrence(occurrenceData, caller, "mcp", "MCP stream occurrence data");
      const complete = await stream.next();
      expectEqual(memberOf(complete, "id"), id, "result id");
      expectEqual(memberOf(memberOf(complete, "result"), "resultType"), "complete", "resultType");
      expectEqual(await stream.next(), undefined, "EOF after complete");
    } finally {
      await stream.cancel();
    }

    await waitForRelease("the MCP stream releases its context", before, () => callContext(signal), signal);
  });

  return checks;
}

export async function checkRequestContext(
  context: RequestContextOptions,
  options: { readonly deadline: number; readonly signal?: AbortSignal | undefined },
): Promise<readonly Checks[]> {
  const results: Checks[] = [];
  if (context.http !== undefined) results.push(await checkHttpRequestContext(context.http, context.token, context.caller, options));
  if (context.mcp !== undefined) results.push(await checkMcpRequestContext(context.mcp, context.token, context.caller, options));
  return results;
}
