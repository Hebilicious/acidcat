import assert from "node:assert/strict";

import type { Closable } from "./idle-connection.ts";
import { sseReader } from "./sse.ts";

const MCP_VERSION = "2026-07-28";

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

export async function checkSubscriptionsCompleteWhenTheServerCloses(served: Closable, quietEvent: string): Promise<void> {
  const quiet = subscriptionRequests(quietEvent, 7);
  const http = await streamOf(await post(served, quiet.http));
  const mcp = await streamOf(await post(served, quiet.mcp));
  await mcp.until("notifications/events/active");

  const closed = served.close();
  assert.equal((await http.last())?.event, "complete");
  assert.partialDeepStrictEqual(JSON.parse((await mcp.last())?.data ?? ""), { id: 7, result: { resultType: "complete" } });
  await closed;
}
