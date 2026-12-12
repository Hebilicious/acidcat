import assert from "node:assert/strict";
import { z } from "zod";

export function mcpCaller(url: string, send: (request: Request) => Promise<Response> = fetch) {
  return (method: string, params: Record<string, unknown>, extraHeaders: Record<string, string> = {}) =>
    send(
      new Request(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2026-07-28",
          "Mcp-Method": method,
          ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : typeof params.uri === "string" ? { "Mcp-Name": params.uri } : {}),
          ...extraHeaders,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            ...params,
            _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} },
          },
        }),
      }),
    );
}

export async function assertMcpAccess(call: ReturnType<typeof mcpCaller>) {
  const admin = { Authorization: "Bearer admin-secret" };
  const name = "aircon.schedule.set";
  const listed = async (headers?: Record<string, string>) => {
    const response = await call("tools/list", {}, headers);
    const tools = z.object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) });
    return tools.parse(await response.json()).result.tools.some((tool) => tool.name === name);
  };
  assert.equal(await listed(), false);
  assert.equal(await listed(admin), true);
  const schedule = { name, arguments: { days: [] } };
  const error = async (tool: string) => {
    const response = await call("tools/call", { ...schedule, name: tool });
    return z.object({ error: z.object({ code: z.number() }) }).parse(await response.json()).error.code;
  };
  assert.equal(await error(name), await error("aircon.unknown"));
  const response = await call("tools/call", schedule, admin);
  const { result } = z.object({ result: z.object({ isError: z.boolean().optional() }) }).parse(await response.json());
  assert.equal(result.isError ?? false, false);
  const hidden = await call("tools/call", { name, arguments: { days: [], hours: [9] } }, admin);
  const rejected = z.object({ result: z.object({ isError: z.literal(true), content: z.array(z.object({ text: z.string() })) }) }).parse(await hidden.json());
  assert.match(rejected.result.content[0]?.text ?? "", /invalid-input/u);
}
