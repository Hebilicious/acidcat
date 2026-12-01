import assert from "node:assert/strict";

import type { Closable } from "./idle-connection.ts";

const MCP_VERSION = "2026-07-28";

async function streamOf(response: Response) {
  if (response.status !== 200 || response.body === null) assert.fail(`The subscription did not start: ${response.status} ${await response.text()}`);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let text = "";
  return {
    async until(part: string) {
      while (!text.includes(part)) {
        const chunk = await reader.read();
        assert.equal(chunk.done, false, `the stream ended before ${part}: ${text}`);
        text += chunk.value ?? "";
      }
    },
    async rest() {
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) text += chunk.value;
      return text;
    },
  };
}

export async function checkSubscriptionsCompleteWhenTheServerCloses(served: Closable, quietEvent: string): Promise<void> {
  const http = await streamOf(await fetch(`${served.url}/api/events/${encodeURIComponent(quietEvent)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }));
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 7,
    method: "events/stream",
    params: { name: quietEvent, arguments: {}, _meta: { "io.modelcontextprotocol/protocolVersion": MCP_VERSION, "io.modelcontextprotocol/clientCapabilities": {} } },
  });
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": MCP_VERSION, "Mcp-Method": "events/stream", "Mcp-Name": quietEvent };
  const mcp = await streamOf(await fetch(`${served.url}/mcp`, { method: "POST", headers, body }));
  await mcp.until("notifications/events/active");

  const closed = served.close();
  assert.match(await http.rest(), /event: complete\ndata:\n\n$/);
  const last = (await mcp.rest()).trim().split("\n\n").at(-1) ?? "";
  assert.partialDeepStrictEqual(JSON.parse(last.replace(/^data: /, "")), { id: 7, result: { resultType: "complete" } });
  await closed;
}
