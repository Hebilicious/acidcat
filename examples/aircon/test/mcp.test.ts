import { assertMcpAccess, mcpCaller } from "./mcp-access.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { checkMcpSkills, serve } from "@acid-cat/toolkit";
import { App } from "@acid-cat/core-effect";
import type { Served } from "@acid-cat/toolkit";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";

import { mcpApi } from "../apis/mcp.ts";
import { aircon } from "../core-effect/aircon.ts";
import { assertCredentialHeaders, assertForeignOriginRejected, cors } from "./origin.ts";
import { READINGS } from "./server.ts";
import { until } from "../../../test-support/until.ts";

let served: Served;
let api: ReturnType<typeof mcpApi>;
before(async () => {
  api = mcpApi();
  served = await serve({ "/mcp": api.handler, "/capabilities": api.handler });
});
after(async () => {
  await served.close();
  await api.dispose();
});

async function connect(path: string): Promise<Client> {
  const client = new Client({ name: "example-test", version: "0.0.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${served.url}${path}`)));
  return client;
}

test("the API routes OAuth discovery to the capability surface", async () => {
  const oauth = { resource: "https://aircon.example.org/capabilities/mcp", authorizationServers: ["https://auth.example.org"] };
  const protectedApi = mcpApi({ oauth });
  try {
    const response = await protectedApi.handler(new Request("https://aircon.example.org/.well-known/oauth-protected-resource/capabilities/mcp"));
    assert.deepEqual(await response.json(), { resource: oauth.resource, authorization_servers: oauth.authorizationServers, scopes_supported: ["admin"] });
  } finally {
    await protectedApi.dispose();
  }
});

test("the server of the application has its own tools", async () => {
  const client = await connect("/mcp");
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ["attach_diagnostics", "capture_diagnostics", "get_status", "list_readings", "set_controls"]);
  assert.equal(tools.find((tool) => tool.name === "get_status")?.annotations?.readOnlyHint, true);
  const setControls = tools.find((tool) => tool.name === "set_controls");
  assert.equal(setControls?.annotations?.destructiveHint, true);
  assert.equal(setControls?.annotations?.idempotentHint, true);

  const poweredOff = await client.callTool({ name: "set_controls", arguments: { mode: "heat" } });
  assert.equal(poweredOff.isError, true);
  assert.match(JSON.stringify(poweredOff), /PoweredOff/);

  const changed = await client.callTool({ name: "set_controls", arguments: { power: true, mode: "heat", targetCelsius: 24 } });
  assert.equal(changed.isError ?? false, false);
  assert.deepEqual(changed.structuredContent, { power: true, mode: "heat", fan: "auto", targetCelsius: 24, roomCelsius: 25 });

  const invalid = await client.callTool({ name: "set_controls", arguments: { targetCelsius: 40 } }).then(
    (result) => result.isError === true,
    () => true,
  );
  assert.ok(invalid, "a temperature outside 16 to 31 must be refused");
});

test("list_readings gives one page of readings, with the limit and the cursor of its arguments", async () => {
  const client = await connect("/mcp");
  const first = await client.callTool({ name: "list_readings", arguments: { limit: 3 } });
  assert.deepEqual(first.structuredContent, { items: READINGS.slice(0, 3), nextCursor: "3" });
  const last = await client.callTool({ name: "list_readings", arguments: { cursor: "21" } });
  assert.deepEqual(last.structuredContent, { items: READINGS.slice(21), nextCursor: null });
});

test("list_readings keeps the readings that match the filters of where", async () => {
  const client = await connect("/mcp");
  const where = [{ field: "mode", op: "=", values: ["cool"] }];
  const result = await client.callTool({ name: "list_readings", arguments: { where } });
  assert.deepEqual(result.structuredContent, { items: READINGS.filter(({ mode }) => mode === "cool"), nextCursor: null });
  const alerted = await client.callTool({ name: "list_readings", arguments: { where: [{ field: "alerts", op: "=", values: ["filter"] }] } });
  assert.deepEqual(alerted.structuredContent, { items: READINGS.filter(({ alerts }) => alerts.includes("filter")), nextCursor: null });
  const noted = await client.callTool({ name: "list_readings", arguments: { where: [{ field: "note", op: "=", values: ["defrost"] }] } });
  assert.deepEqual(noted.structuredContent, { items: READINGS.filter(({ note }) => note === "defrost"), nextCursor: null });
});

test("the MCP surface serves one tool for each capability, on the same unit", async () => {
  const application = await connect("/mcp");
  await application.callTool({ name: "set_controls", arguments: { power: true, mode: "heat", fan: "high", targetCelsius: 24 } });

  const surface = await connect("/capabilities/mcp");
  const { tools } = await surface.listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [
    "aircon_diagnostics_attach",
    "aircon_diagnostics_capture",
    "aircon_fan_set",
    "aircon_mode_set",
    "aircon_power_set",
    "aircon_readings_list",
    "aircon_schedule_set",
    "aircon_status_get",
    "aircon_temperature_check",
    "aircon_temperature_set",
  ]);
  const status = await surface.callTool({ name: "aircon_status_get", arguments: {} });
  assert.deepEqual(status.structuredContent, { power: true, mode: "heat", fan: "high", targetCelsius: 24, roomCelsius: 25 });
  const captured = await surface.callTool({ name: "aircon_diagnostics_capture", arguments: {} });
  const file = z.object({ file: z.string() }).parse(captured.structuredContent).file;
  const resource = await surface.readResource({ uri: `attachment://${file}` });
  const content = resource.contents[0];
  assert.ok(content !== undefined && "text" in content && content.text.startsWith("power: on\n"));
  const attached = await application.callTool({ name: "attach_diagnostics", arguments: { file } });
  assert.equal(attached.isError ?? false, false);
  assert.equal(z.object({ name: z.string() }).parse(attached.structuredContent).name, "diagnostics.txt");
});

test("the MCP surface gives the x-mcp-header annotation of aircon.power.set, and rejects a call whose Mcp-Param-On header does not agree with on", async () => {
  const client = await connect("/capabilities/mcp");
  const { tools } = await client.listTools();
  const inputSchema = z.object({ properties: z.object({ on: z.looseObject({ "x-mcp-header": z.string() }) }) }).parse(tools.find((tool) => tool.name === "aircon_power_set")?.inputSchema);
  assert.equal(inputSchema.properties.on["x-mcp-header"], "On");
  const mirrored = await client.callTool({ name: "aircon_power_set", arguments: { on: true } });
  assert.equal(mirrored.isError ?? false, false);
  await client.close();

  const call = (headers: Record<string, string>) =>
    fetch(`${served.url}/capabilities/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "aircon_power_set", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "aircon_power_set", arguments: { on: false }, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } } }),
    });
  for (const headers of [{}, { "Mcp-Param-On": "true" }]) {
    const rejected = await call(headers);
    assert.equal(rejected.status, 400);
    assert.equal(Message.parse(await rejected.json()).error?.code, -32020);
  }
  const okResponse = await call({ "Mcp-Param-On": "false", "X-Request-Id": "mcp-1" });
  assert.equal(okResponse.status, 200);
  assert.equal(okResponse.headers.get("X-Request-Id"), "mcp-1");
});

test("the text-only MCP surface lists no outputSchema, and gives each value only as JSON text", async () => {
  const surface = await connect("/capabilities/mcp");
  const textOnly = await connect("/capabilities/mcp-text");
  const outputSchemas = async (client: Client) => (await client.listTools()).tools.flatMap((tool) => (tool.outputSchema === undefined ? [] : [tool.name]));
  assert.ok((await outputSchemas(surface)).includes("aircon_status_get"));
  assert.deepEqual(await outputSchemas(textOnly), []);
  const status = await surface.callTool({ name: "aircon_status_get", arguments: {} });
  const text = await textOnly.callTool({ name: "aircon_status_get", arguments: {} });
  assert.equal("structuredContent" in text, false);
  const [part, ...others] = text.content;
  assert.ok(part?.type === "text" && others.length === 0);
  assert.deepEqual(JSON.parse(part.text), status.structuredContent);
  await surface.close();
  await textOnly.close();
});

test("the MCP surface serves revision 2026-07-28 only, and the wrapped surface serves the initialize handshake too", async () => {
  // The default of the official client is the initialize handshake of revision 2025-11-25. When this default becomes
  // revision 2026-07-28, this test fails: see the roadmap of spec/surfaces/mcp.md.
  const legacy = () => new Client({ name: "example-test", version: "0.0.0" });
  await assert.rejects(legacy().connect(new StreamableHTTPClientTransport(new URL(`${served.url}/capabilities/mcp`))));

  const client = legacy();
  await client.connect(new StreamableHTTPClientTransport(new URL(`${served.url}/capabilities/mcp-legacy`)));
  assert.equal(client.getNegotiatedProtocolVersion(), "2025-11-25");
  const { tools } = await client.listTools();
  assert.ok(tools.some((tool) => tool.name === "aircon_status_get"));
  const status = await client.callTool({ name: "aircon_status_get", arguments: {} });
  assert.equal(status.isError ?? false, false);
  assert.equal(typeof status.structuredContent, "object");
  const powered = await client.callTool({ name: "aircon_power_set", arguments: { on: true } });
  assert.equal(powered.isError ?? false, false, "the wrapper mirrors the argument on into the header Mcp-Param-On");
  await client.close();

  const current = await connect("/capabilities/mcp-legacy");
  assert.equal(current.getNegotiatedProtocolVersion(), "2026-07-28");
  await current.close();
});


const Message = z.looseObject({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.looseObject({ code: z.number() }).optional(),
});

function eventsRequest(id: string, method: string, params: Record<string, unknown>, signal?: AbortSignal) {
  return fetch(`${served.url}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "Mcp-Method": method,
      "MCP-Protocol-Version": "2026-07-28",
      ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } } }),
    ...(signal === undefined ? {} : { signal }),
  });
}

function sseMessages(response: Response) {
  assert.ok(response.body);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = "";
  return async () => {
    for (;;) {
      const end = buffered.indexOf("\n\n");
      if (end >= 0) {
        const data = buffered
          .slice(0, end)
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        buffered = buffered.slice(end + 2);
        if (data !== "") return Message.parse(JSON.parse(data));
        continue;
      }
      const chunk = await reader.read();
      if (chunk.done) return undefined;
      buffered += chunk.value;
    }
  };
}

test("the server of the application, behind Mcp.withEvents, serves the skill aircon, and passes the skill checks of acid-cat conform", async (t) => {
  const results = await checkMcpSkills(`${served.url}/mcp`, App.document(aircon), "mcp", { signal: t.signal });
  assert.deepEqual(results.filter((result) => !result.passed), []);
  assert.ok(results.some((result) => result.name.startsWith("the size and the digest")));
});

test("the server of the application declares the events extension, and lists aircon.status.changed", async () => {
  const discovered = Message.parse(await (await eventsRequest("d", "server/discover", {})).json());
  assert.deepEqual(z.looseObject({ capabilities: z.looseObject({ extensions: z.record(z.string(), z.unknown()) }) }).parse(discovered.result).capabilities.extensions, {
    "io.modelcontextprotocol/events": {},
    "io.modelcontextprotocol/skills": {},
  });
  const listed = Message.parse(await (await eventsRequest("l", "events/list", {})).json());
  const events = z.object({ events: z.array(z.looseObject({ name: z.string(), delivery: z.array(z.string()) })) }).parse(listed.result).events;
  assert.deepEqual(events.map((each) => [each.name, each.delivery]), [["aircon.status.changed", ["push", "poll"]]]);
});

test("events/stream on the server of the application grants the suggested heartbeatMs, follows aircon.status.changed, and cancelling it stops listening to the unit", async (t) => {
  const client = await connect("/mcp");
  const before = api.statusListeners();
  const controller = new AbortController();
  const next = sseMessages(await eventsRequest("s", "events/stream", { name: "aircon.status.changed", arguments: {}, heartbeatMs: 30_000 }, controller.signal));
  const active = await next();
  assert.equal(active?.method, "notifications/events/active");
  assert.equal(active?.params?.heartbeatMs, 30_000);
  await until(t, () => api.statusListeners() === before + 1, Boolean, { what: "the subscription listens to the unit" });
  await client.callTool({ name: "set_controls", arguments: { power: true, fan: "low" } });
  const event = await next();
  assert.equal(event?.method, "notifications/events/event");
  assert.equal(event?.params?.name, "aircon.status.changed");
  assert.equal(z.looseObject({ fan: z.string() }).parse(event?.params?.data).fan, "low");
  controller.abort();
  await until(t, () => api.statusListeners() === before, Boolean, { what: "the subscription stops listening to the unit" });
  await client.close();
});

test("events/poll on the server of the application reads aircon.status.changed from a lease", async (t) => {
  const client = await connect("/mcp");
  const poll = async (cursor?: string, signal?: AbortSignal) => {
    const message = Message.parse(await (await eventsRequest("p", "events/poll", { name: "aircon.status.changed", arguments: {}, ...(cursor === undefined ? {} : { cursor }) }, signal)).json());
    return z.object({ events: z.array(z.looseObject({ data: z.looseObject({ fan: z.string() }) })), cursor: z.string() }).parse(message.result);
  };
  const before = api.statusListeners();
  const started = await poll();
  assert.deepEqual(started.events, []);
  assert.equal(api.statusListeners(), before + 1, "the lease listens to the unit");
  await client.callTool({ name: "set_controls", arguments: { power: true, fan: "medium" } });
  const polled = await until(t, (signal) => poll(started.cursor, signal), (seen) => seen.events.length > 0);
  assert.deepEqual(polled.events.map((each) => each.data.fan), ["medium"]);
  await client.close();
});

test("the MCP surface serves a Server Card, and the wrapped surface adds the revisions of the handshake", async () => {
  const Card = z.object({ name: z.string(), version: z.string(), remotes: z.array(z.object({ url: z.string(), supportedProtocolVersions: z.array(z.string()) })) });
  const response = await fetch(`${served.url}/capabilities/mcp/server-card`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "application/mcp-server-card+json");
  const card = Card.parse(await response.json());
  assert.deepEqual([card.name, card.version], ["dev.acid-cat/aircon", "0.1.0"]);
  assert.deepEqual(card.remotes, [{ url: `${served.url}/capabilities/mcp`, supportedProtocolVersions: ["2026-07-28"] }]);
  const legacy = Card.parse(await (await fetch(`${served.url}/capabilities/mcp-legacy/server-card`)).json());
  assert.deepEqual(legacy.remotes, [{ url: `${served.url}/capabilities/mcp-legacy`, supportedProtocolVersions: ["2026-07-28", "2025-11-25", "2025-06-18"] }]);
});

test("the server of the application, behind Mcp.withEvents, serves a Server Card with the version of its server/discover", async () => {
  const Card = z.object({ name: z.string(), version: z.string(), description: z.string(), remotes: z.array(z.object({ url: z.string(), supportedProtocolVersions: z.array(z.string()) })) });
  const response = await fetch(`${served.url}/mcp/server-card`);
  assert.equal(response.status, 200);
  const card = Card.parse(await response.json());
  const client = await connect("/mcp");
  assert.deepEqual([card.name, card.version], ["dev.acid-cat/aircon", client.getServerVersion()?.version]);
  assert.equal(card.version, "0.1.0");
  assert.deepEqual(card.remotes, [{ url: `${served.url}/mcp`, supportedProtocolVersions: ["2026-07-28"] }]);
  await client.close();
});

test("the MCP API accepts credentialed CORS calls", async () => {
  const origin = "https://app.example.com";
  const api = mcpApi({ allowedOrigins: [origin], cors });
  try {
    const response = await mcpCaller("http://localhost/capabilities/mcp", api.handler)("tools/list", {}, { Origin: origin });
    assert.equal(response.status, 200);
    assertCredentialHeaders(response);
  } finally {
    await api.dispose();
  }
});

test("the MCP endpoints answer CORS preflight and echo Access-Control-Allow-Origin for an allowed origin", async () => {
  const origin = "https://app.example.com";
  const corsApi = mcpApi({ allowedOrigins: [origin] });
  try {
    for (const path of ["/mcp", "/capabilities/mcp", "/capabilities/mcp-legacy"]) {
      const preflight = await corsApi.handler(
        new Request(`http://localhost${path}`, {
          method: "OPTIONS",
          headers: {
            Origin: origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Param-On",
          },
        }),
      );
      assert.equal(preflight.status, 204, path);
      assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), origin, path);
      assert.equal(preflight.headers.get("Access-Control-Allow-Methods"), "POST", path);
      assert.equal(preflight.headers.get("Access-Control-Allow-Headers"), "Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Param-On", path);
      assert.equal(preflight.headers.get("Access-Control-Expose-Headers"), "*", path);
    }
    const init = await corsApi.handler(
      new Request("http://localhost/capabilities/mcp-legacy", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "browser", version: "1.0.0" } } }),
      }),
    );
    assert.equal(init.status, 200);
    assert.equal(init.headers.get("Access-Control-Allow-Origin"), origin);
    assert.equal(init.headers.get("Vary"), "Origin");
  } finally {
    await corsApi.dispose();
  }
});

test("the MCP surface supports mixed-visibility per-capability auth and rate-limiting without blocking tools/list", async () => {
  const guarded = mcpApi({ adminToken: "admin-secret", powerLimit: 1 });
  const ToolCallResponse = z.object({
    result: z.object({
      isError: z.boolean().optional(),
      content: z.array(z.object({ text: z.string() })),
    }),
  });
  const callMcp = mcpCaller("http://localhost/capabilities/mcp", guarded.handler);
  try {
    const listed = await callMcp("tools/list", {});
    assert.equal(listed.status, 200);
    const status = await callMcp("tools/call", { name: "aircon_status_get", arguments: {} });
    assert.equal(status.status, 200);
    assert.equal(ToolCallResponse.parse(await status.json()).result.isError, undefined);

    const admin = { Authorization: "Bearer admin-secret" };
    await assertMcpAccess(callMcp);
    const captured = await callMcp("tools/call", { name: "aircon_diagnostics_capture", arguments: {} }, admin);
    const { file } = z.object({ result: z.object({ structuredContent: z.object({ file: z.string() }) }) }).parse(await captured.json()).result.structuredContent;
    const params = { uri: `attachment://${file}` };
    assert.partialDeepStrictEqual(await (await callMcp("resources/read", params)).json(), { error: { code: -32602 } });
    assert.partialDeepStrictEqual(await (await callMcp("resources/read", params, admin)).json(), { result: { contents: [{ uri: params.uri }] } });

    const callPower = (token?: string) =>
      callMcp(
        "tools/call",
        { name: "aircon_power_set", arguments: { on: true } },
        { "Mcp-Param-On": "true", ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }) },
      );

    const unauth = await callPower();
    const unauthRes = ToolCallResponse.parse(await unauth.json()).result;
    assert.equal(unauthRes.isError, true);
    assert.partialDeepStrictEqual(JSON.parse(unauthRes.content[0]?.text ?? "{}"), { kind: "unauthenticated" });

    const forb = await callPower("guest");
    const forbRes = ToolCallResponse.parse(await forb.json()).result;
    assert.equal(forbRes.isError, true);
    assert.partialDeepStrictEqual(JSON.parse(forbRes.content[0]?.text ?? "{}"), { kind: "forbidden" });

    const allowed = await callPower("admin-secret");
    assert.equal(ToolCallResponse.parse(await allowed.json()).result.isError, undefined);

    const limited = await callPower("admin-secret");
    const limitedRes = ToolCallResponse.parse(await limited.json()).result;
    assert.equal(limitedRes.isError, true);
    assert.partialDeepStrictEqual(JSON.parse(limitedRes.content[0]?.text ?? "{}"), { kind: "rate-limited", retryAfterSeconds: 60 });
  } finally {
    await guarded.dispose();
  }
});

test("a foreign origin is rejected on the MCP endpoints", async () => {
  for (const path of ["/mcp", "/capabilities/mcp"]) {
    await assertForeignOriginRejected(
      api.handler,
      new Request(`http://localhost${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "Mcp-Method": "server/discover", "MCP-Protocol-Version": "2026-07-28" },
        body: JSON.stringify({ jsonrpc: "2.0", id: "o", method: "server/discover", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } } }),
      }),
    );
  }
});
