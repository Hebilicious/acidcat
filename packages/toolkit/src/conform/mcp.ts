import { randomUUID } from "node:crypto";

import { bundle, encodeMcpHeaderValue, isMcpToolName, KEEPALIVE_MS, MCP_CORS_ALLOW_METHODS, MCP_CORS_DEFAULT_ALLOW_HEADERS, MCP_EVENT_ERRORS, MCP_EVENTS_EXTENSION, MCP_HEADER_MISMATCH, MCP_HEARTBEAT_MAX_MS, MCP_HEARTBEAT_MIN_MS, MCP_PROTOCOL_VERSION_KEY, MCP_SKILLS_EXTENSION, MCP_SUBSCRIPTION_ID, mcpCapabilityId, mcpNameParam, mcpParamHeaders, mcpToolName, targetCatalog } from "@acid-cat/spec-ts";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { Transport } from "@modelcontextprotocol/client";

import { isArrayOf, isObject, isStringArray, memberOf, parseJson, parseJsonOrUndefined, readJson } from "../json.ts";
import type { JsonObject } from "../json.ts";
import { Checks, checkCases, EVEN_FILTER, eventIdsOf, expect, expectEqual, expectOccurrence, expectToolHints, fixture, FORBIDDEN_ORIGIN, FRACTION_PAGES, idsOf, isEven, isFour, isThreeOrFive, NOTE_FILTER, NULL_NOTE_FILTER, pageItems, postChunked, sorted, startsOf, TAGS_FILTER, until, WHOLE_DECIMAL_PAGES, WHOLE_NUMBER_CHECK, WHOLE_NUMBER_PAGE, WHOLE_NUMBER_RULE } from "./check.ts";
import { checkCors } from "./cors.ts";
import { callFailureKind, Sessions } from "./lifecycle.ts";
import type { CallTrace, Session, WatchTrace } from "./lifecycle.ts";
import { checkPoll } from "./poll.ts";
import type { PollSettings } from "./poll.ts";
import { sseReader } from "./sse.ts";
import { checkServerCard, signingKeysOf } from "./server-card.ts";
import { checkWebhook } from "./webhook.ts";
import type { WebhookSettings } from "./webhook.ts";

const RULE = "spec/surfaces/mcp.md";

/** Runtimes measure the idle time of a stream with timers of 1 ms resolution, so a heartbeat can come 1 ms early. */
const TIMER_RESOLUTION_MS = 1;

type ToolResult = Awaited<ReturnType<Client["callTool"]>>;

export const requestTrace = (sessions: Sessions) => new McpTrace(() => sessions.open("a request"));

export async function mcpClient(url: string, signal?: AbortSignal, handshake = false, sessions?: Sessions): Promise<Client> {
  const client = new Client({ name: "acid-cat-conform", version: "0.1.0" }, handshake ? { versionNegotiation: { mode: "legacy" } } : { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const transport = new StreamableHTTPClientTransport(new URL(url));
  await client.connect(transport, signal ? { signal } : undefined);
  if (sessions !== undefined) recordTransport(transport, requestTrace(sessions));
  return client;
}

const textOf = (result: ToolResult): unknown => {
  const first = result.content[0];
  return parseJson(first?.type === "text" ? first.text : "null");
};

export interface McpCheckOptions {
  readonly maximumBytes: number;
  readonly deadline: number;
  readonly signal?: AbortSignal | undefined;
  readonly allowedOrigin?: string | undefined;
  readonly handshake: boolean;
  readonly poll: PollSettings;
  readonly webhook: WebhookSettings | undefined;
  readonly heartbeatMs?: number | undefined;
}

export async function checkMcp(url: string, options: McpCheckOptions): Promise<Checks> {
  const checks = new Checks("mcp", options.deadline, options.signal);
  const sessions = new Sessions();
  let client: Client | undefined;

  await checks.run("an MCP client connects with revision 2026-07-28", `${RULE}#http`, async (signal) => {
    client = await mcpClient(url, signal, false, sessions);
  });
  if (client === undefined) return checks;
  const mcp = client;
  await checkTools(checks, mcp);
  await mcp.close();

  const post = (signal: AbortSignal, { headers = {}, body }: { readonly headers?: Record<string, string>; readonly body: BodyInit }) =>
    fetch(url, { method: "POST", body, headers: { "Content-Type": "application/json", ...headers }, signal });
  const rejection = async (response: Response, status: number, code?: number) => {
    expectEqual(response.status, status, "status");
    expectEqual(response.headers.get("Cache-Control"), "no-store", "Cache-Control");
    if (code !== undefined) expectEqual(memberOf(memberOf(await readJson(response), "error"), "code"), code, "JSON-RPC error code");
  };

  await checks.run("a method other than POST is rejected with 405", `${RULE}#http`, async (signal) => {
    const response = await fetch(url, { signal });
    await rejection(response, 405);
    expectEqual(response.headers.get("Allow"), "POST", "Allow");
  });
  await checks.run("an origin that is not allowed is rejected with 403", `${RULE}#http`, async (signal) => {
    const response = await post(signal, { headers: { Origin: FORBIDDEN_ORIGIN }, body: "{}" });
    await rejection(response, 403);
    expectEqual(response.headers.get("Access-Control-Allow-Origin"), null, "Access-Control-Allow-Origin");
  });
  await checks.run("a media type other than JSON is rejected with 415", `${RULE}#http`, async (signal) => {
    await rejection(await post(signal, { headers: { "Content-Type": "text/plain" }, body: "{}" }), 415);
  });
  await checks.run("a body over the limit is rejected with 413 and -32600", `${RULE}#http`, async (signal) => {
    await rejection(await post(signal, { body: " ".repeat(options.maximumBytes + 1) }), 413, -32600);
  });
  await checks.run("a streamed body with no Content-Length over the limit is rejected with 413 and -32600", "spec/surfaces/README.md#remote-surfaces", async (signal) => {
    const response = await postChunked(url, options.maximumBytes + 1, {}, signal);
    expectEqual(response.status, 413, "status");
    expectEqual(response.headers.get("Cache-Control"), "no-store", "Cache-Control");
    expectEqual(memberOf(memberOf(parseJson(response.text), "error"), "code"), -32600, "JSON-RPC error code");
  });
  await checks.run("a body that is not JSON is rejected with 400 and -32700", `${RULE}#http`, async (signal) => {
    await rejection(await post(signal, { body: "{" }), 400, -32700);
  });
  await checks.run("a body that is not UTF-8 is rejected with 400", `${RULE}#http`, async (signal) => {
    await rejection(await post(signal, { body: new Uint8Array([0x7b, 0xff, 0x7d]) }), 400);
  });

  const callWithArguments = async (signal: AbortSignal, name: string, args: string) => memberOf(await httpChannel(url).callTool(name, args, signal), "result");
  await checks.run(WHOLE_NUMBER_CHECK, WHOLE_NUMBER_RULE, async (signal) => {
    expectEqual(memberOf(await callWithArguments(signal, "fixture_pages", WHOLE_DECIMAL_PAGES), "structuredContent"), WHOLE_NUMBER_PAGE, "structuredContent with decimals");
    const fraction = await callWithArguments(signal, "fixture_pages", FRACTION_PAGES);
    expect(memberOf(fraction, "isError") === true, `2.5 must give an error result, got ${JSON.stringify(fraction)}`);
  });

  await checkCors(checks, {
    rule: `${RULE}#http`,
    preflightUrl: url,
    allowMethods: MCP_CORS_ALLOW_METHODS,
    defaultAllowHeaders: MCP_CORS_DEFAULT_ALLOW_HEADERS,
    requestedHeaders: "Authorization, X-API-Key, MCP-Protocol-Version, Mcp-Method, Mcp-Name, Mcp-Param-On, x-d1-bookmark, Content-Type",
    allowedOrigin: options.allowedOrigin,
    normalWithoutOrigin: (signal) =>
      post(signal, {
        headers: { Accept: "application/json, text/event-stream", "MCP-Protocol-Version": EVENTS_REVISION, "Mcp-Method": "server/discover" },
        body: JSON.stringify({ jsonrpc: "2.0", id: "cors-no-origin", method: "server/discover", params: { _meta: META } }),
      }),
    actualRequests: [
      {
        name: "POST server/discover",
        status: 200,
        send: (signal, headers) =>
          post(signal, {
            headers: { Accept: "application/json, text/event-stream", "MCP-Protocol-Version": EVENTS_REVISION, "Mcp-Method": "server/discover", ...headers },
            body: JSON.stringify({ jsonrpc: "2.0", id: "cors-discover", method: "server/discover", params: { _meta: META } }),
          }),
      },
      {
        name: "POST header mismatch (400)",
        status: 400,
        send: (signal, headers) =>
          post(signal, {
            headers: { Accept: "application/json, text/event-stream", "MCP-Protocol-Version": EVENTS_REVISION, "Mcp-Method": "tools/list", ...headers },
            body: JSON.stringify({ jsonrpc: "2.0", id: "cors-mismatch", method: "server/discover", params: { _meta: META } }),
          }),
      },
      {
        name: "POST events/stream (SSE)",
        status: 200,
        send: (signal, headers) =>
          post(signal, {
            headers: {
              Accept: "application/json, text/event-stream",
              "MCP-Protocol-Version": EVENTS_REVISION,
              "Mcp-Method": "events/stream",
              "Mcp-Name": "fixture.ticks",
              ...headers,
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: "cors-stream", method: "events/stream", params: { name: "fixture.ticks", arguments: { count: 1 }, _meta: META } }),
          }),
      },
      ...(options.handshake
        ? [
            {
              name: "POST initialize (2025-11-25)",
              status: 200,
              send: (signal: AbortSignal, headers: Record<string, string>) =>
                post(signal, {
                  headers,
                  body: JSON.stringify({
                    jsonrpc: "2.0",
                    id: "cors-init",
                    method: "initialize",
                    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "acid-cat-conform", version: "0.1.0" } },
                  }),
                }),
            },
            {
              name: "POST notifications/initialized (2025-11-25)",
              status: 202,
              send: (signal: AbortSignal, headers: Record<string, string>) =>
                post(signal, {
                  headers: { "MCP-Protocol-Version": "2025-11-25", ...headers },
                  body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
                }),
            },
          ]
        : []),
    ],
  });

  await checkHeaders(checks, url);
  const card = await checkServerCard(checks, url, httpChannel(url));
  await checkMcpAttachments(checks, httpChannel(url, {}, requestTrace(sessions)));
  await checkEvents(checks, httpChannel(url, {}, requestTrace(sessions)), { transport: "http", poll: options.poll, webhook: options.webhook !== undefined, heartbeatMs: options.heartbeatMs, sessions });
  if (options.webhook !== undefined) await checkWebhook(checks, url, options.webhook, card === undefined ? [] : signingKeysOf(card));
  if (options.handshake) await checkHandshake(checks, url, options.deadline, sessions);
  await sessions.check(checks);
  return checks;
}

const mcpCatalog = targetCatalog(fixture, "mcp");

function inputSchemaOf(method: string, name: unknown): JsonObject | undefined {
  if (typeof name !== "string") return undefined;
  if (method === "tools/call") {
    const id = mcpCapabilityId(mcpCatalog.capabilities, name);
    const input = id === undefined ? undefined : mcpCatalog.capabilities[id]?.input;
    return input === undefined ? undefined : bundle(input, mcpCatalog.$defs ?? {});
  }
  const entries = method.startsWith("events/") ? (mcpCatalog.events ?? {}) : {};
  const input = Object.hasOwn(entries, name) ? entries[name]?.input : undefined;
  return input === undefined ? undefined : bundle(input, mcpCatalog.$defs ?? {});
}

export function mcpRequestHeaders(method: string, params: JsonObject): Record<string, string> {
  const name = mcpNameParam(method) === "uri" ? params.uri : params.name;
  return {
    "Mcp-Method": method,
    ...(typeof name === "string" ? { "Mcp-Name": encodeMcpHeaderValue(name) } : {}),
    ...mcpParamHeaders(inputSchemaOf(method, params.name), params.arguments),
  };
}

async function checkHeaders(checks: Checks, url: string): Promise<void> {
  const send = (signal: AbortSignal, method: string, params: JsonObject, headers: Record<string, string>) =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": EVENTS_REVISION, ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: `conform-${randomUUID()}`, method, params: { ...params, _meta: META } }),
      signal,
    });
  const rejected = async (response: Response, what: string) => {
    expectEqual(response.status, 400, `the status of ${what}`);
    expectEqual(memberOf(memberOf(await readJson(response), "error"), "code"), MCP_HEADER_MISMATCH, `the JSON-RPC error code of ${what}`);
  };
  const accepted = async (response: Response, what: string) => {
    expectEqual(response.status, 200, `the status of ${what}`);
    if (response.headers.get("Content-Type")?.startsWith("text/event-stream") === true) {
      const reader = sseReader(response);
      try {
        const first = await reader.next();
        expectEqual(memberOf(parseJson(first?.data ?? "null"), "method"), "notifications/events/active", `the first message of ${what}`);
      } finally {
        await reader.cancel();
      }
      return;
    }
    const code = memberOf(memberOf(await readJson(response), "error"), "code");
    expect(code !== MCP_HEADER_MISMATCH, `${what} must not be a header mismatch`);
  };
  const named = (method: string, name: string, headers: Record<string, string> = {}) => ({ "Mcp-Method": method, "Mcp-Name": name, ...headers });
  const echo = { name: "fixture_echo", arguments: { text: "x" } };
  const ticks = { name: "fixture.ticks", arguments: { count: 1, key: "k" } };

  await checks.run("a request whose Mcp-Method header is not its method gets 400 and HeaderMismatch", `${RULE}#http`, async (signal) => {
    await rejected(await send(signal, "tools/call", echo, named("tools/list", "fixture_echo")), "tools/call with Mcp-Method: tools/list");
    await rejected(await send(signal, "events/stream", ticks, named("events/poll", "fixture.ticks", { "Mcp-Param-Key": "k" })), "events/stream with Mcp-Method: events/poll");
  });
  await checks.run("tools/call and events/stream with no Mcp-Name header, or another name, get 400 and HeaderMismatch", `${RULE}#http`, async (signal) => {
    await rejected(await send(signal, "tools/call", echo, { "Mcp-Method": "tools/call" }), "tools/call with no Mcp-Name");
    await rejected(await send(signal, "tools/call", echo, named("tools/call", "fixture_refuse")), "tools/call with another Mcp-Name");
    await rejected(await send(signal, "events/stream", ticks, { "Mcp-Method": "events/stream", "Mcp-Param-Key": "k" }), "events/stream with no Mcp-Name");
    await rejected(await send(signal, "events/stream", ticks, named("events/stream", "fixture.watch", { "Mcp-Param-Key": "k" })), "events/stream with another Mcp-Name");
  });
  await checks.run("events/poll with no Mcp-Name header, or another name, gets 400 and HeaderMismatch", `${RULE}#headers`, async (signal) => {
    await rejected(await send(signal, "events/poll", ticks, { "Mcp-Method": "events/poll", "Mcp-Param-Key": "k" }), "events/poll with no Mcp-Name");
    await rejected(await send(signal, "events/poll", ticks, named("events/poll", "fixture.watch", { "Mcp-Param-Key": "k" })), "events/poll with another Mcp-Name");
  });
  await checks.run("an Mcp-Name header in the base64 form is decoded before the comparison", `${RULE}#http`, async (signal) => {
    const base64 = (text: string) => `=?base64?${Buffer.from(text).toString("base64")}?=`;
    await accepted(await send(signal, "tools/call", echo, named("tools/call", base64("fixture_echo"))), "tools/call with Mcp-Name in the base64 form");
    await accepted(await send(signal, "events/stream", ticks, named("events/stream", base64("fixture.ticks"), { "Mcp-Param-Key": "k" })), "events/stream with Mcp-Name in the base64 form");
  });
  for (const { kind, method, name, args, absent, header, value, other, base64 } of [
    { kind: "a tool", method: "tools/call", name: "fixture_switch_set", args: { on: true }, absent: {}, header: "Mcp-Param-On", value: "true", other: "false", base64: "=?base64?dHJ1ZQ==?=" },
    { kind: "an event", method: "events/stream", name: "fixture.ticks", args: { count: 1, key: "k" }, absent: { count: 1 }, header: "Mcp-Param-Key", value: "k", other: "j", base64: "=?base64?aw==?=" },
  ]) {
    await checks.run(`the Mcp-Param header of an annotated argument of ${kind} must agree with the argument, and is not expected for an absent argument`, `${RULE}#http`, async (signal) => {
      const params = { name, arguments: args };
      await rejected(await send(signal, method, params, named(method, name)), `${method} with no ${header}`);
      await rejected(await send(signal, method, params, named(method, name, { [header]: other })), `${method} with another ${header}`);
      await accepted(await send(signal, method, params, named(method, name, { [header]: value })), `${method} with ${header}: ${value}`);
      await accepted(await send(signal, method, params, named(method, name, { [header]: base64 })), `${method} with ${header} in the base64 form`);
      await accepted(await send(signal, method, { name, arguments: absent }, named(method, name)), `${method} with no argument and no ${header}`);
    });
  }
  await checks.run("the Mcp-Param header of an annotated integer argument must agree with its decimal text", `${RULE}#headers`, async (signal) => {
    const pages = { name: "fixture_pages", arguments: { count: 2 } };
    await accepted(await send(signal, "tools/call", pages, named("tools/call", "fixture_pages", { "Mcp-Param-Count": "2" })), "tools/call with Mcp-Param-Count: 2");
    await accepted(await send(signal, "tools/call", pages, named("tools/call", "fixture_pages", { "Mcp-Param-Count": "=?base64?Mg==?=" })), "tools/call with Mcp-Param-Count in the base64 form");
    await rejected(await send(signal, "tools/call", pages, named("tools/call", "fixture_pages", { "Mcp-Param-Count": "3" })), "tools/call with mismatched Mcp-Param-Count: 3");
    await rejected(await send(signal, "tools/call", pages, named("tools/call", "fixture_pages", { "Mcp-Param-Count": "2.5" })), "tools/call with non-integer Mcp-Param-Count: 2.5");
    await rejected(await send(signal, "tools/call", pages, named("tools/call", "fixture_pages", { "Mcp-Param-Count": "two" })), "tools/call with non-numeric Mcp-Param-Count: two");
    await rejected(await send(signal, "tools/call", pages, named("tools/call", "fixture_pages")), "tools/call with missing Mcp-Param-Count");
    const fractional = { name: "fixture_pages", arguments: { count: 2.5 } };
    await rejected(await send(signal, "tools/call", fractional, named("tools/call", "fixture_pages", { "Mcp-Param-Count": "2.5" })), "tools/call with non-integer count argument and Mcp-Param-Count: 2.5");
    await rejected(await send(signal, "tools/call", fractional, named("tools/call", "fixture_pages")), "tools/call with non-integer count argument and no Mcp-Param-Count");
  });
  await checks.run("a header value in the base64 form keeps a leading U+FEFF", `${RULE}#headers`, async (signal) => {
    const header = { "Mcp-Param-Key": "=?base64?77u/aw==?=" };
    await accepted(await send(signal, "events/stream", { name: "fixture.ticks", arguments: { count: 1, key: "\uFEFFk" } }, named("events/stream", "fixture.ticks", header)), "events/stream with key U+FEFF k");
    await rejected(await send(signal, "events/stream", ticks, named("events/stream", "fixture.ticks", header)), "events/stream with key k and the base64 of U+FEFF k");
  });
}

const ANCHOR = `${RULE}#earlier-revisions-through-http`;

async function checkHandshake(checks: Checks, url: string, deadline: number, sessions: Sessions): Promise<void> {
  const handshakeChecks = new Checks("mcp 2025-11-25", deadline, checks.signal);
  let client: Client | undefined;
  await handshakeChecks.run("an MCP client connects with the initialize handshake of revision 2025-11-25", ANCHOR, async (signal) => {
    client = await mcpClient(url, signal, true, sessions);
    expectEqual(client.getNegotiatedProtocolVersion(), "2025-11-25", "the revision of the session");
  });
  if (client !== undefined) {
    await checkTools(handshakeChecks, client);
    await client.close();
  }

  const rpc = (signal: AbortSignal, message: object, version?: string) =>
    fetch(url, {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
      headers: { "Content-Type": "application/json", ...(version === undefined ? {} : { "MCP-Protocol-Version": version }) },
      signal,
    });
  await handshakeChecks.run("initialize gives the revision of the client, and the server keeps no session", ANCHOR, async (signal) => {
    const response = await rpc(signal, { id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "acid-cat-conform", version: "0.1.0" } } });
    expectEqual(response.status, 200, "status");
    expectEqual(response.headers.get("Mcp-Session-Id"), null, "Mcp-Session-Id");
    const result = memberOf(await readJson(response), "result");
    expectEqual(memberOf(result, "protocolVersion"), "2025-11-25", "protocolVersion");
    const extensions = memberOf(memberOf(result, "capabilities"), "extensions");
    expect(memberOf(extensions, MCP_EVENTS_EXTENSION) === undefined, `the capabilities of initialize must not have the events extension, got ${JSON.stringify(extensions)}`);
    expect(memberOf(extensions, MCP_SKILLS_EXTENSION) === undefined && memberOf(memberOf(result, "capabilities"), "resources") === undefined, `the capabilities of initialize must have no skills, got ${JSON.stringify(memberOf(result, "capabilities"))}`);
  });
  await handshakeChecks.run("a notification of a revision with a handshake gets 202", ANCHOR, async (signal) => {
    expectEqual((await rpc(signal, { method: "notifications/initialized" }, "2025-11-25")).status, 202, "status");
  });
  checks.results.push(...handshakeChecks.results);
}

export async function checkTools(checks: Checks, mcp: Client): Promise<void> {
  const call = (signal: AbortSignal, name: string, args: Record<string, unknown>) =>
    mcp.callTool({ name, arguments: args }, { signal });

  await checks.run("the instructions are the description of the catalog", `${RULE}#server`, () => {
    expectEqual(mcp.getInstructions(), fixture.description, "instructions");
  });

  await checks.run("tools/list gives each available capability of the target", `${RULE}#tools`, async (signal) => {
    const { tools } = await mcp.listTools(undefined, { signal });
    const names = tools.map((tool) => tool.name);
    expectEqual(sorted(names), sorted(idsOf("mcp").map(mcpToolName)), "tools");
    for (const name of names) {
      expect(isMcpToolName(name), `tool name ${JSON.stringify(name)} must match ^[a-zA-Z0-9_-]{1,64}$`);
    }
  });

  await checks.run("tools have their hints and output schemas", `${RULE}#tools`, async (signal) => {
    const { tools } = await mcp.listTools(undefined, { signal });
    expectToolHints(tools, "mcp", { toolName: mcpToolName });
    const echo = tools.find((tool) => tool.name === "fixture_echo");
    const refuse = tools.find((tool) => tool.name === "fixture_refuse");
    const inspect = tools.find((tool) => tool.name === "fixture_attachment_inspect");
    expect(echo?.outputSchema?.type === "object", "fixture_echo must have an object outputSchema");
    expect(refuse?.outputSchema === undefined, "fixture_refuse has no object output, so it must have no outputSchema");
    expect(echo?.inputSchema.type === "object", "an inputSchema must be an object");
    expectEqual(memberOf(memberOf(memberOf(inspect?.inputSchema, "properties"), "file"), "format"), "acidcat-attachment", "attachment format in tools/list");
  });

  await checks.run("a CLI-only input property is absent and rejected on MCP", "spec/catalog.md#input-property-audience", async (signal) => {
    const { tools } = await mcp.listTools(undefined, { signal });
    const note = tools.find((tool) => tool.name === "fixture_note");
    expectEqual(Object.keys(note?.inputSchema.properties ?? {}), ["text"], "note input properties");
    expectEqual((await call(signal, "fixture_note", { text: "hi" })).structuredContent, { text: "hi" }, "shared field");
    const hidden = await call(signal, "fixture_note", { text: "hi", loud: false });
    expectEqual(memberOf(textOf(hidden), "kind"), "invalid-input", "hidden field");
  });

  await checks.run("a verdict preserves the validated report in both content forms", `${RULE}#tools`, async (signal) => {
    for (const { report, negative } of checkCases) {
      const result = await call(signal, "fixture_check", { path: report.path });
      expectEqual(result.isError ?? false, negative, "isError");
      expectEqual(result.structuredContent, report, "report");
      expectEqual(textOf(result), report, "JSON text");
    }
    const invalid = await call(signal, "fixture_check", { path: "invalid" });
    expectEqual(memberOf(textOf(invalid), "kind"), "internal", "invalid report");
    expectEqual(invalid.structuredContent, undefined, "no invalid report");
  });

  await checks.run("a value is a tool result with structured content", `${RULE}#tools`, async (signal) => {
    const result = await call(signal, "fixture_echo", { text: "hello" });
    expect(result.isError !== true, "a value must not be an error result");
    expectEqual(result.structuredContent, { text: "hello" }, "structuredContent");
    expectEqual(textOf(result), { text: "hello" }, "text content");
  });

  await checks.run("output views keep the entire tool result", `${RULE}#tools`, async (signal) => {
    const result = await call(signal, "fixture_format", { text: "\t" });
    const report = { changed: ["-"], text: "  " };
    expectEqual(result.structuredContent, report, "structuredContent");
    expectEqual(textOf(result), report, "text content");
  });
  await checks.run("a page output answers one page with its next cursor", "spec/extensions/pagination.md", async (signal) => {
    const result = await call(signal, "fixture_pages", { count: 25 });
    expectEqual(result.structuredContent, { items: pageItems(1, 10), nextCursor: "10" }, "structuredContent");
  });

  await checks.run("a page output with filters answers one page of the items that match", "spec/extensions/filters.md", async (signal) => {
    const result = await call(signal, "fixture_pages", { count: 25, where: EVEN_FILTER });
    expectEqual(result.structuredContent, { items: pageItems(1, 20, isEven), nextCursor: "20" }, "structuredContent");
    const tagged = await call(signal, "fixture_pages", { count: 25, where: TAGS_FILTER });
    expectEqual(tagged.structuredContent, { items: pageItems(1, 21, isThreeOrFive), nextCursor: "21" }, "structuredContent with list filter");
    const noted = await call(signal, "fixture_pages", { count: 25, where: NOTE_FILTER });
    expectEqual(noted.structuredContent, { items: pageItems(1, 25, isFour), nextCursor: null }, "structuredContent with nullable scalar filter");
    const unnoted = await call(signal, "fixture_pages", { count: 25, where: NULL_NOTE_FILTER });
    expectEqual(unnoted.structuredContent, { items: pageItems(1, 13, (n) => !isFour(n)), nextCursor: "13" }, "structuredContent with null filter");
  });

  await checks.run("a failure is an error result with ok: false", `${RULE}#tools`, async (signal) => {
    const result = await call(signal, "fixture_refuse", {});
    expect(result.isError === true, "a failure must be an error result");
    const body = textOf(result);
    expect(memberOf(body, "ok") === false && memberOf(memberOf(body, "error"), "_tag") === "Refused", `expected { ok: false, error: { _tag: "Refused" } }, got ${JSON.stringify(body)}`);
  });

  await checks.run("a defect is an internal call failure with no internal details", `${RULE}#tools`, async (signal) => {
    const result = await call(signal, "fixture_crash", {});
    const body = textOf(result);
    expect(isObject(body), `expected an object, got ${JSON.stringify(body)}`);
    expect(result.isError === true && body.kind === "internal" && !("ok" in body), `expected { kind: "internal" }, got ${JSON.stringify(body)}`);
    const message = typeof body.message === "string" ? body.message : "";
    expect(!/\n\s+at /.test(message), "the message must not contain a stack trace");
  });

  await checks.run("an input that does not agree with its schema is invalid-input", `${RULE}#tools`, async (signal) => {
    const result = await call(signal, "fixture_echo", { text: 1 });
    expectEqual(memberOf(textOf(result), "kind"), "invalid-input", "kind");
  });

  for (const kind of ["unauthenticated", "forbidden", "rate-limited"] as const) {
    await checks.run(`a ${kind} capability call is an error tool result with kind ${kind}`, `${RULE}#tools`, async (signal) => {
      const result = await call(signal, "fixture_guard", { kind });
      const body = textOf(result);
      expect(isObject(body), `expected an object, got ${JSON.stringify(body)}`);
      expect(result.isError === true && body.kind === kind && !("ok" in body) && typeof body.message === "string", `expected { kind: "${kind}", message }, got ${JSON.stringify(body)}`);
    });
  }

  await checks.run("a rate-limited capability call with retryAfterSeconds includes retryAfterSeconds in the tool result", `${RULE}#tools`, async (signal) => {
    const result = await call(signal, "fixture_guard", { kind: "rate-limited", retryAfterSeconds: 60 });
    const body = textOf(result);
    expect(isObject(body), `expected an object, got ${JSON.stringify(body)}`);
    expect(result.isError === true && body.kind === "rate-limited" && body.retryAfterSeconds === 60, `expected retryAfterSeconds: 60, got ${JSON.stringify(body)}`);
  });

  await checks.run("input is validated before a capability starts", "spec/invocation.md#call-failures", async (signal) => {
    const readStarts = async () => {
      const response = await call(signal, "fixture_starts", {});
      return startsOf(response.structuredContent ?? textOf(response));
    };
    const before = await readStarts();
    const invalid = await call(signal, "fixture_echo", { text: 0 });
    expect(invalid.isError === true, "invalid input must be an error result");
    expectEqual(memberOf(textOf(invalid), "kind"), "invalid-input", "kind");
    expectEqual((await readStarts()).echo, before.echo, "fixture.echo start count after invalid input");
  });

  await checks.run("a capability outside the target is an unknown tool", `${RULE}#tools`, async (signal) => {
    const error = await call(signal, "fixture_hidden", {}).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(memberOf(error, "code") === -32602, `expected the JSON-RPC error -32602, got ${JSON.stringify(error)}`);
  });

  await checks.run("a dotted capability id is rejected as an unknown tool", `${RULE}#tools`, async (signal) => {
    const error = await call(signal, "fixture.echo", { text: "hello" }).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(memberOf(error, "code") === -32602, `expected the JSON-RPC error -32602, got ${JSON.stringify(error)}`);
  });

  await checks.run("an unavailable capability is not listed", `${RULE}#tools`, async (signal) => {
    await call(signal, "fixture_switch_set", { on: false });
    try {
      const { tools } = await mcp.listTools(undefined, { signal });
      expect(!tools.some((tool) => tool.name === "fixture_toggle"), "fixture_toggle must not be listed while it is unavailable");
    } finally {
      await call(AbortSignal.timeout(checks.deadline), "fixture_switch_set", { on: true });
    }
  });
}

export async function checkMcpAttachments(checks: Checks, channel: Channel): Promise<void> {
  await checks.run("tools/call passes attachment handles and resources/read serves attachment:// URIs", `${RULE}#attachments`, async (signal) => {
    const produced = await channel.request("tools/call", { name: "fixture_attachment_produce", arguments: { text: "mcp-attachment-data", mediaType: "text/plain" } }, signal);
    const handle = memberOf(memberOf(memberOf(produced, "result"), "structuredContent"), "file");
    expect(typeof handle === "string" && handle.length >= 1, `expected attachment handle, got ${JSON.stringify(produced)}`);

    const inspected = await channel.request("tools/call", { name: "fixture_attachment_inspect", arguments: { file: handle } }, signal);
    expectEqual(memberOf(memberOf(memberOf(inspected, "result"), "structuredContent"), "size"), 19, "inspected attachment size");

    const readText = await channel.request("resources/read", { uri: `attachment://${handle}` }, signal);
    const contents = memberOf(memberOf(readText, "result"), "contents");
    expect(Array.isArray(contents) && contents.length === 1, `expected 1 content item, got ${JSON.stringify(readText)}`);
    expectEqual(memberOf(contents[0], "text"), "mcp-attachment-data", "attachment:// text content");
    expectEqual(memberOf(contents[0], "mimeType"), "text/plain", "attachment:// mimeType");

    const producedBin = await channel.request("tools/call", { name: "fixture_attachment_produce", arguments: { text: "bin!", mediaType: "application/octet-stream" } }, signal);
    const binHandle = memberOf(memberOf(memberOf(producedBin, "result"), "structuredContent"), "file");
    expect(typeof binHandle === "string", `expected binary attachment handle, got ${JSON.stringify(producedBin)}`);
    const readBlob = await channel.request("resources/read", { uri: `attachment://${binHandle}` }, signal);
    const binContents = memberOf(memberOf(readBlob, "result"), "contents");
    expect(Array.isArray(binContents) && binContents.length === 1, `expected 1 blob content item, got ${JSON.stringify(readBlob)}`);
    expectEqual(memberOf(binContents[0], "blob"), Buffer.from("bin!").toString("base64"), "attachment:// blob content");

    const missingRes = await channel.request("resources/read", { uri: "attachment://missing-handle" }, signal);
    expectEqual(memberOf(memberOf(missingRes, "error"), "code"), -32602, "missing attachment:// error code");

    const missingTool = await channel.request("tools/call", { name: "fixture_attachment_inspect", arguments: { file: "missing-handle" } }, signal);
    expectEqual(memberOf(memberOf(missingTool, "result"), "isError"), true, "unknown handle isError");
  });
}

export const EVENTS_REVISION = "2026-07-28";

export const META = { [MCP_PROTOCOL_VERSION_KEY]: EVENTS_REVISION, "io.modelcontextprotocol/clientCapabilities": {} };

export type Message = JsonObject;

export interface EventStream {
  next(): Promise<Message | undefined>;
  cancel(): Promise<void>;
}

export interface Channel {
  request(method: string, params: JsonObject, signal: AbortSignal): Promise<Message>;
  stream(id: string, params: JsonObject, signal: AbortSignal, session?: Session): Promise<EventStream>;
}

function messagesOf(response: Response, close: () => void, onMessage?: (message: Message) => void): EventStream {
  const receive = (message: Message): Message => {
    onMessage?.(message);
    return message;
  };
  if (response.headers.get("Content-Type")?.startsWith("text/event-stream") !== true) {
    let read = false;
    return {
      next: async () => {
        if (read) return undefined;
        read = true;
        const message = await readJson(response);
        expect(isObject(message), `expected a JSON-RPC message, got ${JSON.stringify(message)}`);
        return receive(message);
      },
      cancel: async () => close(),
    };
  }
  const reader = sseReader(response);
  return {
    next: async () => {
      const event = await reader.next();
      if (event === undefined) return undefined;
      const message = parseJson(event.data);
      expect(isObject(message), `each server-sent event must hold one JSON-RPC message, got ${JSON.stringify(event.data)}`);
      return receive(message);
    },
    cancel: async () => close(),
  };
}

export interface HttpChannel extends Channel {
  /** Calls a tool with its arguments as JSON text, because `JSON.stringify` writes `2.0` as `2`. */
  callTool(name: string, argumentsJson: string, signal: AbortSignal): Promise<Message>;
}

export function httpChannel(url: string, headers: Readonly<Record<string, string>> = {}, trace?: McpTrace): HttpChannel {
  const post = (id: string, method: string, params: JsonObject, signal: AbortSignal, argumentsJson?: string, session?: Session) => {
    const headerParams = argumentsJson === undefined ? params : { ...params, arguments: parseJson(argumentsJson) };
    const message = { jsonrpc: "2.0", id, method, params: { ...params, _meta: META } };
    trace?.sent(message, session);
    const envelope = JSON.stringify(message);
    return fetch(url, {
      method: "POST",
      headers: {
        ...headers,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": EVENTS_REVISION,
        ...mcpRequestHeaders(method, headerParams),
      },
      body: argumentsJson === undefined ? envelope : `${envelope.slice(0, -"}}".length)},"arguments":${argumentsJson}}}`,
      signal,
    });
  };
  let next = 0;
  const onMessage = trace === undefined ? undefined : (message: Message) => trace.received(message);
  const request = async (method: string, params: JsonObject, signal: AbortSignal, argumentsJson?: string) => {
    const response = await post(`conform-${(next += 1)}`, method, params, signal, argumentsJson);
    const message = await messagesOf(response, () => undefined, onMessage).next();
    if (message === undefined) throw new Error(`the response to ${method} has no message`);
    return message;
  };
  return {
    request: (method, params, signal) => request(method, params, signal),
    callTool: (name, argumentsJson, signal) => request("tools/call", { name }, signal, argumentsJson),
    async stream(id, params, signal, session) {
      const controller = new AbortController();
      const response = await post(id, "events/stream", params, AbortSignal.any([signal, controller.signal]), undefined, session);
      return messagesOf(
        response,
        () => {
          trace?.cancel(id);
          controller.abort();
        },
        onMessage,
      );
    },
  };
}

function subscriptionFailure(error: unknown): string | undefined {
  const code = Number(memberOf(error, "code"));
  const dataKind = callFailureKind(memberOf(memberOf(error, "data"), "kind"));
  if (code === MCP_EVENT_ERRORS.notFound) return "unknown-capability";
  if (code === MCP_EVENT_ERRORS.invalidParams) return "invalid-input";
  if (code === MCP_EVENT_ERRORS.forbidden || code === MCP_EVENT_ERRORS.resourceExhausted) return dataKind;
  if (code === MCP_EVENT_ERRORS.internal) return dataKind ?? "internal";
  return undefined;
}

function toolOutcome(message: Message): string | undefined {
  const error = memberOf(message, "error");
  if (error !== undefined) return memberOf(error, "code") === -32602 ? "unknown-capability" : undefined;
  const result = memberOf(message, "result");
  if (memberOf(result, "isError") !== true) return "value";
  const content = memberOf(result, "content");
  const first = Array.isArray(content) ? memberOf(content[0], "text") : undefined;
  const body = typeof first === "string" ? parseJsonOrUndefined(first) : undefined;
  if (memberOf(body, "ok") === false) return "failure";
  return callFailureKind(memberOf(body, "kind"));
}

const keyOf = (id: unknown): string | undefined => (typeof id === "string" || typeof id === "number" ? String(id) : undefined);

type TrackedMcpWork =
  | { readonly kind: "call"; readonly call: CallTrace }
  | { readonly kind: "watch"; readonly watch: WatchTrace; terminated: boolean };

export class McpTrace {
  readonly #sessionOf: () => Session | undefined;
  readonly #work = new Map<string, TrackedMcpWork>();

  constructor(sessionOf: () => Session | undefined) {
    this.#sessionOf = sessionOf;
  }

  sent(message: unknown, sessionOverride?: Session): void {
    const params = memberOf(message, "params");
    const method = memberOf(message, "method");
    if (method === "notifications/cancelled") {
      this.cancel(memberOf(params, "requestId"));
      return;
    }
    const key = keyOf(memberOf(message, "id"));
    if (key === undefined || (method !== "tools/call" && method !== "events/stream")) return;
    const session = sessionOverride ?? this.#sessionOf();
    if (session === undefined) return;
    const label = `${method} ${String(memberOf(params, "name"))} with the id ${key}`;
    if (method === "tools/call") this.#work.set(key, { kind: "call", call: session.startCall(label) });
    else this.#work.set(key, { kind: "watch", watch: session.watch(label), terminated: false });
  }

  received(message: unknown): void {
    if (!isObject(message)) return;
    const response = "id" in message && message.id !== null;
    const key = keyOf(response ? message.id : subscriptionOf(message));
    const work = key === undefined ? undefined : this.#work.get(key);
    if (key === undefined || work === undefined) return;
    if (work.kind === "call") {
      if (response) work.call.ended(toolOutcome(message));
      return;
    }
    if (message.method === "notifications/events/active") {
      if (work.watch.isEnded || !work.watch.hasStarted) work.watch.started();
    } else if (message.method === "notifications/events/event") {
      work.watch.occurrence();
    } else if (message.method === "notifications/events/terminated") {
      work.terminated = true;
    } else if (response) {
      const error = memberOf(message, "error");
      if (error === undefined) work.watch.ended(work.terminated ? "internal" : "complete");
      else work.watch.failed(subscriptionFailure(error));
    }
  }

  cancel(id: unknown): void {
    const key = keyOf(id);
    const work = key === undefined ? undefined : this.#work.get(key);
    if (work === undefined) return;
    if (work.kind === "call") work.call.cancel();
    else work.watch.cancel();
  }
}

export function recordTransport(transport: Transport, trace: McpTrace): void {
  const { onmessage } = transport;
  const send = transport.send.bind(transport);
  transport.onmessage = (message, extra) => {
    trace.received(message);
    onmessage?.(message, extra);
  };
  transport.send = async (message, options) => {
    trace.sent(message);
    const id = memberOf(message, "id");
    options?.requestSignal?.addEventListener("abort", () => trace.cancel(id), { once: true });
    await send(message, options);
  };
}

function expectHeartbeatGrant(granted: unknown, expected?: number): void {
  if (expected !== undefined) expectEqual(granted, expected, "the heartbeatMs of notifications/events/active");
  else expect(typeof granted === "number" && Number.isSafeInteger(granted) && granted >= 1, `notifications/events/active must grant a heartbeatMs that is a positive integer, got ${JSON.stringify(granted)}`);
}

export const subscriptionOf = (message: Message): unknown => memberOf(memberOf(memberOf(message, "params") ?? memberOf(message, "result"), "_meta"), MCP_SUBSCRIPTION_ID);

const paramsOf = (message: Message): JsonObject => {
  const params = memberOf(message, "params");
  expect(isObject(params), `expected a notification with params, got ${JSON.stringify(message)}`);
  const { _meta: _, ...rest } = params;
  return rest;
};

export interface EventsOptions {
  readonly transport: "http" | "stdio";
  readonly poll: PollSettings;
  readonly webhook: boolean;
  readonly heartbeatMs?: number | undefined;
  readonly sessions?: Sessions | undefined;
}

const DELIVERY_ORDER = ["push", "poll", "webhook"];

export function eventRequests(channel: Channel) {
  const resultOf = async (method: string, params: JsonObject, signal: AbortSignal) => {
    const message = await channel.request(method, params, signal);
    const result = memberOf(message, "result");
    expect(isObject(result), `${method} must give a result, got ${JSON.stringify(message)}`);
    return result;
  };
  const errorOf = (message: Message | undefined) => {
    const error = memberOf(message, "error");
    expect(isObject(error), `expected a JSON-RPC error, got ${JSON.stringify(message)}`);
    return error;
  };
  const tool = async (id: string, args: JsonObject, signal: AbortSignal) => memberOf(await resultOf("tools/call", { name: mcpToolName(id), arguments: args }, signal), "structuredContent");
  const watching = async (signal: AbortSignal) => {
    const keys = memberOf(await tool("fixture.watching", {}, signal), "keys");
    expect(isStringArray(keys), `fixture.watching must give a list of keys, got ${JSON.stringify(keys)}`);
    return keys;
  };
  const signalKey = async (key: string, value: string, signal: AbortSignal) => memberOf(await tool("fixture.signal", { key, value }, signal), "delivered");
  return { resultOf, errorOf, tool, watching, signalKey };
}

export const count = (keys: readonly string[], key: string) => keys.filter((each) => each === key).length;

export async function checkEvents(checks: Checks, channel: Channel, options: EventsOptions): Promise<void> {
  const RULE_EVENTS = `${RULE}#events`;
  const { resultOf, errorOf, tool, watching, signalKey } = eventRequests(channel);
  const notification = async (stream: EventStream, id: string, method: string) => {
    const message = await stream.next();
    expect(message !== undefined && message.method === method, `expected ${method}, got ${JSON.stringify(message)}`);
    expectEqual(subscriptionOf(message), id, `the subscription id of ${method}`);
    return message;
  };
  const occurrence = async (stream: EventStream, id: string, name: string) =>
    expectOccurrence(paramsOf(await notification(stream, id, "notifications/events/event")), name);
  const active = async (stream: EventStream, id: string, heartbeatMs?: number) => {
    const { heartbeatMs: granted, ...rest } = paramsOf(await notification(stream, id, "notifications/events/active"));
    expectEqual(rest, { truncated: false }, "the params of notifications/events/active, without heartbeatMs");
    expectHeartbeatGrant(granted, heartbeatMs);
  };
  const complete = async (stream: EventStream, id: string) => {
    const message = await stream.next();
    expect(message !== undefined && message.id === id, `expected the result of events/stream, got ${JSON.stringify(message)}`);
    expectEqual(memberOf(memberOf(message, "result"), "resultType"), "complete", "resultType");
    expectEqual(subscriptionOf(message), id, "the subscription id of the result");
    expectEqual(await stream.next(), undefined, "the stream after the result");
  };
  const streamId = () => `conform-${randomUUID()}`;

  await checks.run("server/discover declares the events extension", RULE_EVENTS, async (signal) => {
    const result = await resultOf("server/discover", {}, signal);
    const extensions = memberOf(memberOf(result, "capabilities"), "extensions");
    expect(isObject(memberOf(extensions, MCP_EVENTS_EXTENSION)), `the capabilities must have the extension ${MCP_EVENTS_EXTENSION}, got ${JSON.stringify(result)}`);
  });
  let delivery: readonly string[] = [];
  await checks.run("events/list gives each event of the target, with the delivery modes of the server and its schemas", RULE_EVENTS, async (signal) => {
    const result = await resultOf("events/list", {}, signal);
    const entries = result.events;
    if (!isArrayOf(entries, isObject)) throw new Error(`events/list must give a list of events, got ${JSON.stringify(result)}`);
    expectEqual(sorted(entries.map((entry) => String(entry.name))), eventIdsOf("mcp"), "names");
    const first = entries[0]?.delivery;
    expect(isStringArray(first), `the delivery of each event must be a list of modes, got ${JSON.stringify(first)}`);
    expectEqual(first, DELIVERY_ORDER.filter((mode) => first.includes(mode)), "the delivery modes, in the order push, poll, webhook, each once");
    expect(first.includes("push"), `the server must serve push delivery, got ${JSON.stringify(first)}`);
    if (options.transport === "stdio") expect(!first.includes("webhook"), "through stdio, the server must not serve webhook delivery");
    if (options.webhook) expect(first.includes("webhook"), `webhook delivery is on, so the delivery must have webhook, got ${JSON.stringify(first)}`);
    delivery = first;
    for (const entry of entries) {
      const name = String(entry.name);
      expectEqual(entry.description, fixture.events?.[name]?.description, `description of ${name}`);
      expectEqual(entry.delivery, first, `delivery of ${name}`);
      expectEqual(memberOf(entry.inputSchema, "type"), "object", `the type of the inputSchema of ${name}`);
      expectEqual(memberOf(entry.payloadSchema, "type"), "object", `the type of the payloadSchema of ${name}`);
    }
    expectEqual(result.resultType, "complete", "resultType");
    expect(!("nextCursor" in result), "the result must have no nextCursor");
  });
  for (const [name, params, code, kind] of [
    ["events/stream of an event outside the target is NotFound, with the kind event", { name: "fixture.secret", arguments: {} }, -32023, "event"],
    ["events/stream of the id of a capability is NotFound", { name: "fixture.echo", arguments: { text: "x" } }, -32023, "event"],
    ["events/stream with invalid input is the error -32602", { name: "fixture.ticks", arguments: { count: 101 } }, -32602, undefined],
    ["events/stream with a maxAgeMs that is not valid is the error -32602", { name: "fixture.ticks", arguments: { count: 1 }, maxAgeMs: -1 }, -32602, undefined],
    ["events/stream failing with unauthenticated is Forbidden (-32024) with kind unauthenticated", { name: "fixture.guarded", arguments: { kind: "unauthenticated" } }, -32024, "unauthenticated"],
    ["events/stream failing with forbidden is Forbidden (-32024) with kind forbidden", { name: "fixture.guarded", arguments: { kind: "forbidden" } }, -32024, "forbidden"],
    ["events/stream failing with rate-limited is ResourceExhausted (-32025) with kind rate-limited", { name: "fixture.guarded", arguments: { kind: "rate-limited" } }, -32025, "rate-limited"],
  ] as const) {
    await checks.run(name, RULE_EVENTS, async (signal) => {
      const stream = await channel.stream(streamId(), params, signal);
      try {
        const error = errorOf(await stream.next());
        expectEqual(error.code, code, "the JSON-RPC error code");
        if (kind !== undefined) expectEqual(memberOf(error.data, "kind"), kind, "data.kind");
      } finally {
        await stream.cancel();
      }
    });
  }
  await checks.run("events/stream failing with rate-limited and retryAfterSeconds includes retryAfterSeconds in error.data", RULE_EVENTS, async (signal) => {
    const stream = await channel.stream(streamId(), { name: "fixture.guarded", arguments: { kind: "rate-limited", retryAfterSeconds: 60 } }, signal);
    try {
      const error = errorOf(await stream.next());
      expectEqual(error.code, -32025, "the JSON-RPC error code");
      expectEqual(memberOf(error.data, "kind"), "rate-limited", "data.kind");
      expectEqual(memberOf(error.data, "retryAfterSeconds"), 60, "data.retryAfterSeconds");
    } finally {
      await stream.cancel();
    }
  });
  await checks.run("events/stream with an invalid heartbeatMs is the error -32602 and opens no stream", `${RULE}#push`, async (signal) => {
    const before = startsOf(await tool("fixture.starts", {}, signal));
    for (const heartbeatMs of [0, -1, 1.5, "x"]) {
      const stream = await channel.stream(streamId(), { name: "fixture.ticks", arguments: { count: 1 }, heartbeatMs }, signal);
      try {
        const error = errorOf(await stream.next());
        expectEqual(error.code, -32602, `the JSON-RPC error code for heartbeatMs=${JSON.stringify(heartbeatMs)}`);
        expectEqual(await stream.next(), undefined, `no further messages for heartbeatMs=${JSON.stringify(heartbeatMs)}`);
      } finally {
        await stream.cancel();
      }
    }
    expectEqual(startsOf(await tool("fixture.starts", {}, signal)).ticks, before.ticks, "fixture.ticks start count after invalid heartbeatMs");
  });
  await checks.run("input is validated before a subscription starts", "spec/events.md#subscribing", async (signal) => {
    const before = startsOf(await tool("fixture.starts", {}, signal));
    const stream = await channel.stream(streamId(), { name: "fixture.ticks", arguments: { count: 101 } }, signal);
    try {
      expectEqual(errorOf(await stream.next()).code, -32602, "the JSON-RPC error code of events/stream");
    } finally {
      await stream.cancel();
    }
    if (delivery.includes("poll")) {
      expectEqual(errorOf(await channel.request("events/poll", { name: "fixture.ticks", arguments: { count: 101 } }, signal)).code, -32602, "the JSON-RPC error code of events/poll");
    }
    expectEqual(startsOf(await tool("fixture.starts", {}, signal)).ticks, before.ticks, "fixture.ticks start count after invalid input");
  });
  await checks.run("events/stream gives active, each occurrence in order, then the result", RULE_EVENTS, async (signal) => {
    const id = streamId();
    const stream = await channel.stream(id, { name: "fixture.ticks", arguments: { count: 3 } }, signal);
    try {
      await active(stream, id);
      for (const n of [1, 2, 3]) {
        const each = await occurrence(stream, id, "fixture.ticks");
        expectEqual(each.data, { n }, "data");
        expectEqual([each.eventId, each.cursor], [String(n), String(n)], "the eventId and the cursor");
      }
      await complete(stream, id);
    } finally {
      await stream.cancel();
    }
  });
  await checks.run("before an occurrence after a gap, notifications/events/active has truncated: true and its cursor", RULE_EVENTS, async (signal) => {
    const id = streamId();
    const stream = await channel.stream(id, { name: "fixture.ticks", arguments: { count: 3, gap: 2 } }, signal);
    try {
      await active(stream, id);
      expectEqual((await occurrence(stream, id, "fixture.ticks")).data, { n: 1 }, "data");
      const { heartbeatMs, ...gap } = paramsOf(await notification(stream, id, "notifications/events/active"));
      expectEqual(gap, { truncated: true, cursor: "2" }, "the params of notifications/events/active before the gap, without heartbeatMs");
      expectHeartbeatGrant(heartbeatMs);
      const after = paramsOf(await notification(stream, id, "notifications/events/event"));
      expect(!("truncated" in after), `the params of notifications/events/event must have no truncated, got ${JSON.stringify(after)}`);
      expectEqual(expectOccurrence(after, "fixture.ticks").data, { n: 2 }, "data");
      expectEqual((await occurrence(stream, id, "fixture.ticks")).data, { n: 3 }, "data");
      await complete(stream, id);
    } finally {
      await stream.cancel();
    }
  });
  const expectedHeartbeatMs = options.heartbeatMs ?? KEEPALIVE_MS;
  await checks.run("events/stream with absent or null heartbeatMs grants the default heartbeatMs of the deployment", `${RULE}#push`, async (signal) => {
    for (const extra of [{}, { heartbeatMs: null }] as const) {
      const id = streamId();
      const stream = await channel.stream(id, { name: "fixture.watch", arguments: { key: randomUUID() }, ...extra }, signal);
      try {
        await active(stream, id, expectedHeartbeatMs);
      } finally {
        await stream.cancel();
      }
    }
  });
  for (const [suggested, granted] of [
    [5, MCP_HEARTBEAT_MIN_MS],
    [999_999, MCP_HEARTBEAT_MAX_MS],
    [2500, 2500],
  ] as const) {
    const name = `events/stream with heartbeatMs: ${suggested} grants heartbeatMs: ${granted} on notifications/events/active${granted === MCP_HEARTBEAT_MIN_MS ? ", then sends heartbeats at that interval" : ""}`;
    await checks.run(name, `${RULE}#push`, async (signal) => {
      const id = streamId();
      const requested = performance.now();
      const stream = await channel.stream(id, { name: "fixture.watch", arguments: { key: randomUUID() }, heartbeatMs: suggested }, signal);
      try {
        await active(stream, id, granted);
        if (granted !== MCP_HEARTBEAT_MIN_MS) return;
        expectEqual(paramsOf(await notification(stream, id, "notifications/events/heartbeat")), { cursor: null }, "the params of notifications/events/heartbeat");
        const waited = Math.round(performance.now() - requested);
        expect(waited >= granted - TIMER_RESOLUTION_MS, `the heartbeat must come when the stream was idle for ${granted} ms, but it came ${waited} ms after the request`);
      } finally {
        await stream.cancel();
      }
    });
  }
  await checks.run("events/stream with a cursor starts after it", RULE_EVENTS, async (signal) => {
    const id = streamId();
    const stream = await channel.stream(id, { name: "fixture.ticks", arguments: { count: 3 }, cursor: "1" }, signal);
    try {
      await active(stream, id);
      for (const n of [2, 3]) expectEqual((await occurrence(stream, id, "fixture.ticks")).data, { n }, "data");
      await complete(stream, id);
    } finally {
      await stream.cancel();
    }
  });
  await checks.run("a defect after an occurrence sends notifications/events/terminated, then the result", RULE_EVENTS, async (signal) => {
    const id = streamId();
    const stream = await channel.stream(id, { name: "fixture.broken", arguments: {} }, signal);
    try {
      await active(stream, id);
      expectEqual((await occurrence(stream, id, "fixture.broken")).data, { n: 1 }, "data");
      const terminated = paramsOf(await notification(stream, id, "notifications/events/terminated"));
      expectEqual(memberOf(terminated.error, "code"), -32603, "the error code of notifications/events/terminated");
      expect(!/\n\s+at /.test(String(memberOf(terminated.error, "message"))), "the message must not contain a stack trace");
      await complete(stream, id);
    } finally {
      await stream.cancel();
    }
  });
  await checks.run("two subscriptions at the same time each get their own messages, and cancelling one leaves the other", RULE_EVENTS, async (signal) => {
    const session = options.sessions?.open("two concurrent MCP subscriptions");
    const key = randomUUID();
    const [firstId, secondId] = [streamId(), streamId()];
    const first = await channel.stream(firstId, { name: "fixture.watch", arguments: { key } }, signal, session);
    const second = await channel.stream(secondId, { name: "fixture.watch", arguments: { key } }, signal, session);
    try {
      await active(first, firstId);
      await active(second, secondId);
      await until("fixture.watching gives the key of both subscriptions", () => watching(signal), (keys) => count(keys, key) === 2, signal);
      expectEqual(await signalKey(key, "both", signal), 2, "the subscriptions that fixture.signal reached");
      expectEqual((await occurrence(first, firstId, "fixture.watch")).data, { key, value: "both" }, "data of the first subscription");
      expectEqual((await occurrence(second, secondId, "fixture.watch")).data, { key, value: "both" }, "data of the second subscription");
      await first.cancel();
      await until("the cancelled subscription leaves fixture.watching", () => watching(signal), (keys) => count(keys, key) === 1, signal);
      expectEqual(await signalKey(key, "after", signal), 1, "the subscriptions that fixture.signal reached");
      expectEqual((await occurrence(second, secondId, "fixture.watch")).data, { key, value: "after" }, "data of the second subscription");
    } finally {
      await first.cancel();
      await second.cancel();
    }
  });
  if (delivery.includes("poll")) {
    await checkPoll(checks, channel, options.poll);
  } else {
    await checks.should("the server serves poll delivery", `${RULE}#events`, () => {
      throw new Error("events/list gives no poll delivery. A server that keeps no state between requests serves push only.");
    });
    await checks.run("events/poll is Unsupported, with the delivery mode poll", RULE_EVENTS, async (signal) => {
      const error = errorOf(await channel.request("events/poll", { name: "fixture.ticks", arguments: { count: 1 } }, signal));
      expectEqual(error.code, -32026, "the JSON-RPC error code");
      expectEqual(error.data, { feature: "deliveryMode", value: "poll" }, "data");
    });
  }
  if (!delivery.includes("webhook")) {
    await checks.run("events/subscribe and events/unsubscribe are Unsupported, with the delivery mode webhook", `${RULE}#webhook`, async (signal) => {
      const url = "https://webhook.acid-cat.invalid/hook";
      const subscribe = { name: "fixture.ticks", arguments: { count: 1 }, delivery: { mode: "webhook", url, secret: `whsec_${"A".repeat(32)}` } };
      for (const [method, params] of [["events/subscribe", subscribe], ["events/unsubscribe", { name: "fixture.ticks", arguments: { count: 1 }, delivery: { url } }]] as const) {
        const error = errorOf(await channel.request(method, params, signal));
        expectEqual(error.code, -32026, `the JSON-RPC error code of ${method}`);
        expectEqual(error.data, { feature: "deliveryMode", value: "webhook" }, `the data of ${method}`);
      }
    });
  }
}

export async function checkMcpOAuth(url: string, deadline: number, stop?: AbortSignal): Promise<Checks> {
  const checks = new Checks("mcp", deadline, stop);
  const rule = `${RULE}#oauth-discovery`;
  const resource = "https://mcp.example.org/oauth-mcp";
  const path = "/.well-known/oauth-protected-resource";
  await checks.run("OAuth discovery is public at both well-known paths and agrees with the Server Card", rule, async (signal) => {
    for (const suffix of ["", "/oauth-mcp"]) {
      const metadata = new URL(path + suffix, url);
      for (const method of ["OPTIONS", "GET"]) {
        const response = await fetch(metadata, { method, headers: { Origin: FORBIDDEN_ORIGIN }, signal });
        expectEqual(response.status, method === "GET" ? 200 : 204, method);
        expectEqual(response.headers.get("Access-Control-Allow-Origin"), "*", "metadata CORS");
        expectEqual(response.headers.get("Access-Control-Allow-Methods"), "GET", "metadata methods");
        if (method === "GET") {
          expectEqual(await readJson(response), { resource, authorization_servers: ["https://auth.example.org"], scopes_supported: ["context:read"] }, "protected resource metadata");
        }
      }
    }
    const remotes = memberOf(await readJson(await fetch(`${url}/server-card`, { signal })), "remotes");
    expect(Array.isArray(remotes) && memberOf(remotes[0], "url") === resource, "the Server Card must give the OAuth resource URL");
  });
  await checks.run("a 401 advertises the resource metadata and only the requested tool's catalog scope", rule, async (signal) => {
    for (const method of ["tools/list", "tools/call"]) {
      const params = method === "tools/list" ? {} : { name: "fixture_context", arguments: {} };
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": EVENTS_REVISION, ...mcpRequestHeaders(method, params) },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
        signal,
      });
      await response.body?.cancel();
      expectEqual(response.status, 401, method);
      const scope = method === "tools/call" ? ', scope="context:read"' : "";
      expectEqual(response.headers.get("WWW-Authenticate"), `Bearer resource_metadata="https://mcp.example.org${path}/oauth-mcp"${scope}`, method);
    }
  });
  return checks;
}
