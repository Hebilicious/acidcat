/** The `initialize` handshake of earlier MCP revisions through HTTP (spec/surfaces/mcp.md#earlier-revisions-through-http). */
import { readBounded } from "@acid-cat/shared-ts/request-body";
import { isJsonObject, MCP_EVENTS_EXTENSION, MCP_PROTOCOL_VERSION, MCP_SKILLS_EXTENSION, MCP_PROTOCOL_VERSION_KEY, MCP_SERVER_CARD_MEDIA_TYPE, mcpDiscovered, mcpParamHeaders, mcpServerCardResponse, mcpServerUrlOfCardRequest, mcpWrappedRequest } from "@acid-cat/spec-ts";
import type { JsonObject } from "@acid-cat/spec-ts";

export type WebHandler = (request: Request) => Promise<Response>;

export interface McpHandshakeOptions {
  /** The maximum size of a request body, in bytes. Give the limit of the wrapped handler. The default is 1 MiB. */
  readonly maximumBytes?: number | undefined;
}

const HANDSHAKE_VERSIONS = ["2025-11-25", "2025-06-18"] as const;
const [LATEST_HANDSHAKE_VERSION] = HANDSHAKE_VERSIONS;

const CURRENT_ONLY_MEMBERS = new Set(["_meta", "resultType", "ttlMs", "cacheScope"]);

/**
 * A web handler that serves the `initialize` handshake of revisions 2025-11-25 and 2025-06-18, and gives all other
 * requests to `handler`. It adds these revisions to the `supportedProtocolVersions` of the Server Card of `handler`
 * (spec/surfaces/mcp.md#server-card).
 */
export function mcpHandshake(handler: WebHandler, options: McpHandshakeOptions = {}): WebHandler {
  const maximumBytes = options.maximumBytes ?? 1_048_576;
  return async (request) => {
    if (request.method === "GET" && mcpServerUrlOfCardRequest(request) !== undefined) return cardWithHandshake(handler, request);
    const header = request.headers.get("MCP-Protocol-Version");
    if (request.method !== "POST" || header === MCP_PROTOCOL_VERSION) return handler(request);
    const message = await readMessage(request.clone(), maximumBytes);
    if (message === undefined || !isHandshakeRequest(header, metaOf(message)[MCP_PROTOCOL_VERSION_KEY])) return handler(request);
    return answer(handler, request, message);
  };
}

async function answer(handler: WebHandler, request: Request, message: JsonObject): Promise<Response> {
  const method = typeof message["method"] === "string" ? message["method"] : "";
  const params = isJsonObject(message["params"]) ? message["params"] : {};
  const ownMethod = method === "tools/list" || method === "tools/call" ? method : "server/discover";
  const paramHeaders = ownMethod === "tools/call" ? mcpParamHeaders(await inputSchemaOf(handler, request, params["name"]), params["arguments"]) : {};
  const response = await handler(asCurrentRevisionRequest(request, ownMethod, ownMethod === "server/discover" ? {} : params, paramHeaders));
  if (!response.ok) return response;
  const headers = copyResponseHeaders(response.headers);
  const reply = parseObject(await response.text()) ?? {};
  if (!("id" in message)) return new Response(null, { status: 202, headers });
  const id = message["id"];
  const result = reply["result"];
  if (!isJsonObject(result)) return json({ jsonrpc: "2.0", id, error: reply["error"] ?? { code: -32603, message: "The server gave no result." } }, headers);
  if (method === "initialize") return json({ jsonrpc: "2.0", id, result: initializeResult(params["protocolVersion"], result) }, headers);
  if (method === "ping") return json({ jsonrpc: "2.0", id, result: {} }, headers);
  if (ownMethod === "server/discover") return json({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } }, headers);
  return json({ jsonrpc: "2.0", id, result: Object.fromEntries(Object.entries(result).filter(([member]) => !CURRENT_ONLY_MEMBERS.has(member))) }, headers);
}

async function cardWithHandshake(handler: WebHandler, request: Request): Promise<Response> {
  const headers = new Headers(request.headers);
  headers.delete("If-None-Match");
  const response = await handler(new Request(request.url, { method: "GET", headers, signal: request.signal }));
  if (response.status !== 200 || response.headers.get("Content-Type") !== MCP_SERVER_CARD_MEDIA_TYPE) return response;
  const card = parseObject(await response.text());
  if (card === undefined) return new Response(null, { status: 502 });
  const remotes = Array.isArray(card["remotes"]) ? card["remotes"].map((remote: unknown) => (isJsonObject(remote) ? withHandshakeVersions(remote) : remote)) : card["remotes"];
  return mcpServerCardResponse(request, { ...card, remotes });
}

function withHandshakeVersions(remote: JsonObject): JsonObject {
  const listed: unknown = remote["supportedProtocolVersions"];
  const versions: readonly unknown[] = Array.isArray(listed) ? listed : [];
  return { ...remote, supportedProtocolVersions: [...versions, ...HANDSHAKE_VERSIONS.filter((version) => !versions.includes(version))] };
}

function isHandshakeRequest(header: string | null, metaVersion: unknown): boolean {
  if (header === null) return metaVersion !== MCP_PROTOCOL_VERSION;
  return HANDSHAKE_VERSIONS.some((version) => version === header);
}

async function inputSchemaOf(handler: WebHandler, request: Request, name: unknown): Promise<unknown> {
  const response = await handler(asCurrentRevisionRequest(request, "tools/list", {}));
  const result = response.ok ? parseObject(await response.text())?.["result"] : undefined;
  const tools = isJsonObject(result) && Array.isArray(result["tools"]) ? result["tools"] : [];
  const tool: unknown = tools.find((each: unknown) => isJsonObject(each) && each["name"] === name);
  return isJsonObject(tool) ? tool["inputSchema"] : undefined;
}

function asCurrentRevisionRequest(request: Request, method: string, params: JsonObject, paramHeaders: Record<string, string> = {}): Request {
  const wrapped = mcpWrappedRequest(method, params);
  const headers = new Headers([...request.headers].filter(([name]) => !name.startsWith("mcp-param-")));
  for (const [name, value] of Object.entries({ ...wrapped.headers, ...paramHeaders })) headers.set(name, value);
  return new Request(request.url, { method: "POST", headers, body: wrapped.body, signal: request.signal });
}

/**
 * The result of `initialize`, from the result of `server/discover`. The wrapper keeps no session, so it cannot send
 * `notifications/tools/list_changed`. The events and skills extensions are only for revision 2026-07-28, so the
 * capabilities do not have them, nor the resources of the skills (spec/surfaces/mcp.md#events, spec/surfaces/mcp.md#methods).
 */
function initializeResult(offered: unknown, discovered: JsonObject): JsonObject {
  const { name = "", version = "", instructions, capabilities = {} } = mcpDiscovered(discovered);
  return {
    protocolVersion: HANDSHAKE_VERSIONS.find((each) => each === offered) ?? LATEST_HANDSHAKE_VERSION,
    capabilities: { ...withoutExtensions(capabilities), tools: { listChanged: false } },
    serverInfo: { name, version },
    ...(instructions === undefined ? {} : { instructions }),
  };
}

function withoutExtensions(capabilities: JsonObject): JsonObject {
  const { extensions, resources: _resources, ...rest } = capabilities;
  if (!isJsonObject(extensions)) return rest;
  const { [MCP_EVENTS_EXTENSION]: _events, [MCP_SKILLS_EXTENSION]: _skills, ...others } = extensions;
  return Object.keys(others).length === 0 ? rest : { ...rest, extensions: others };
}

function metaOf(message: JsonObject): JsonObject {
  const params = message["params"];
  const meta = isJsonObject(params) ? params["_meta"] : undefined;
  return isJsonObject(meta) ? meta : {};
}

async function readMessage(request: Request, maximumBytes: number): Promise<JsonObject | undefined> {
  const body = await readBounded(request, maximumBytes);
  return "text" in body ? parseObject(body.text) : undefined;
}

function parseObject(text: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isJsonObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const SKIPPED_RESPONSE_HEADERS = new Set(["content-type", "content-length", "transfer-encoding", "mcp-session-id"]);

function copyResponseHeaders(from: Headers): Headers {
  const headers = new Headers();
  for (const [name, value] of from) {
    if (!SKIPPED_RESPONSE_HEADERS.has(name.toLowerCase())) headers.append(name, value);
  }
  return headers;
}

function json(body: JsonObject, baseHeaders: Headers): Response {
  const headers = new Headers(baseHeaders);
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify(body), { status: 200, headers });
}
