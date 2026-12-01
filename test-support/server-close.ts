import assert from "node:assert/strict";
import { connect } from "node:net";

import type { Closable } from "./idle-connection.ts";
import { sseReader } from "./sse.ts";

const MCP_VERSION = "2026-07-28";
const JSON_RPC_INTERNAL_ERROR = -32603;

function subscriptionRequests(event: string, mcpId: number) {
  const mcpBody = JSON.stringify({
    jsonrpc: "2.0",
    id: mcpId,
    method: "events/stream",
    params: { name: event, arguments: {}, _meta: { "io.modelcontextprotocol/protocolVersion": MCP_VERSION, "io.modelcontextprotocol/clientCapabilities": {} } },
  });
  const mcpHeaders = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": MCP_VERSION, "Mcp-Method": "events/stream", "Mcp-Name": event };
  return {
    http: { path: `/api/events/${encodeURIComponent(event)}`, headers: { "Content-Type": "application/json" }, body: "{}" },
    mcp: { path: "/mcp", headers: mcpHeaders, body: mcpBody },
  };
}

type Subscription = ReturnType<typeof subscriptionRequests>["http"];

const post = (served: Closable, { path, headers, body }: Subscription) => fetch(`${served.url}${path}`, { method: "POST", headers, body });

async function streamOf(response: Response) {
  if (response.status !== 200 || response.body === null) assert.fail(`The subscription did not start: ${response.status} ${await response.text()}`);
  const reader = sseReader(response);
  return {
    async until(part: string) {
      for (let message = await reader.next(); !(message?.raw.includes(part) ?? false); message = await reader.next()) {
        assert.ok(message !== undefined, `the stream ended before ${part}`);
      }
    },
    async last() {
      let last;
      for (let message = await reader.next(); message !== undefined; message = await reader.next()) last = message;
      return last;
    },
  };
}

/** The providers of an event whose subscriptions do not start: each one tells the test that a subscription reached it. */
export function pendingOpeners() {
  let reached = 0;
  let next = Promise.withResolvers<void>();
  return {
    reach() {
      reached += 1;
      next.resolve();
      next = Promise.withResolvers<void>();
    },
    get reached() {
      return reached;
    },
    async until(count: number) {
      while (reached < count) await next.promise;
    },
  };
}

/**
 * A request whose head reaches the server with `Expect: 100-continue`. It resolves when the server answers
 * `100 Continue`, so the server handles the request and waits for its body. `send` sends the body, and resolves with
 * the text of the connection when the server ends it.
 */
async function heldRequest(served: Closable, { path, headers, body }: Subscription) {
  const url = new URL(served.url);
  const socket = connect(Number(url.port), url.hostname);
  let text = "";
  let read = Promise.withResolvers<void>();
  socket.setEncoding("utf8").on("data", (chunk: string) => {
    text += chunk;
    read.resolve();
    read = Promise.withResolvers<void>();
  });
  const closed = new Promise<void>((resolve, reject) => socket.on("close", () => resolve()).on("error", reject));
  const head = Object.entries({ ...headers, Host: url.host, Expect: "100-continue", "Content-Length": String(Buffer.byteLength(body)) })
    .map(([name, value]) => `${name}: ${value}\r\n`)
    .join("");
  socket.write(`POST ${path} HTTP/1.1\r\n${head}\r\n`);
  while (!text.includes("100 Continue")) await read.promise;
  return {
    async send() {
      socket.write(body);
      await closed;
      return text;
    },
  };
}

function jsonOf(response: string): unknown {
  return JSON.parse(response.slice(response.indexOf("{"), response.lastIndexOf("}") + 1));
}

/**
 * Checks what the server does with each subscription when it starts to close, through the HTTP surface and through
 * `events/stream` of the MCP surface. A subscription that started ends as complete. A subscription that has not started
 * fails as `cancelled` (`409`, or a JSON-RPC error): one whose provider has not started yet, and one whose request body
 * reaches the server after the server started to close. `quietEvent` is an event that gives no occurrence.
 * `pendingEvent` is an event whose provider calls `openers.reach` and then waits until its subscription is cancelled.
 */
export async function checkSubscriptionsWhenTheServerCloses(
  served: Closable,
  { quietEvent, pendingEvent, openers }: { readonly quietEvent: string; readonly pendingEvent: string; readonly openers: ReturnType<typeof pendingOpeners> },
): Promise<void> {
  const pending = subscriptionRequests(pendingEvent, 8);
  const late = { http: await heldRequest(served, pending.http), mcp: await heldRequest(served, pending.mcp) };
  const quiet = subscriptionRequests(quietEvent, 7);
  const started = { http: await streamOf(await post(served, quiet.http)), mcp: await streamOf(await post(served, quiet.mcp)) };
  await started.mcp.until("notifications/events/active");
  const opening = { http: post(served, pending.http), mcp: post(served, pending.mcp) };
  await openers.until(2);

  const closed = served.close();
  assert.equal((await started.http.last())?.event, "complete");
  assert.partialDeepStrictEqual(JSON.parse((await started.mcp.last())?.data ?? ""), { id: 7, result: { resultType: "complete" } });
  const http = await opening.http;
  assert.equal(http.status, 409);
  assert.partialDeepStrictEqual(await http.json(), { kind: "cancelled" });
  assert.partialDeepStrictEqual(await (await opening.mcp).json(), { id: 8, error: { code: JSON_RPC_INTERNAL_ERROR } });

  const lateHttp = await late.http.send();
  assert.match(lateHttp, /^HTTP\/1\.1 100 Continue\r\n\r\nHTTP\/1\.1 409 /);
  assert.partialDeepStrictEqual(jsonOf(lateHttp), { kind: "cancelled" });
  const lateMcp = await late.mcp.send();
  assert.match(lateMcp, /^HTTP\/1\.1 100 Continue\r\n\r\nHTTP\/1\.1 200 /);
  assert.partialDeepStrictEqual(jsonOf(lateMcp), { id: 8, error: { code: JSON_RPC_INTERNAL_ERROR } });
  assert.equal(openers.reached, 2, "no provider is reached after the server starts to close");
  await closed;
}
