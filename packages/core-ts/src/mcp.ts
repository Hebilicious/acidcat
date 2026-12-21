import { toolCache } from "@acid-cat/shared-ts/catalog";
import type { CorsOptions } from "@acid-cat/shared-ts/remote";
import { mcpOAuth, oauthCard } from "@acid-cat/shared-ts/mcp-oauth";
import type { McpOAuth } from "@acid-cat/shared-ts/mcp-oauth";
export type { McpOAuth } from "@acid-cat/shared-ts/mcp-oauth";
import { DEFAULT_ATTACHMENT_OWNER, memoryAttachmentStore } from "@acid-cat/shared-ts/attachments";
import type { AttachmentStore } from "@acid-cat/shared-ts/attachments";
import { readMcpAttachmentResource } from "@acid-cat/shared-ts/mcp-attachments";
import { admitted, applyResponseHook, corsPreflight, mcpRejection, refusalResponse, withCorsHeaders } from "@acid-cat/shared-ts/remote";
import { mcpSkills, mergeMcpCapabilities } from "@acid-cat/shared-ts/skills";
import type { McpSkills } from "@acid-cat/shared-ts/skills";
import {
  bundle,
  isJsonObject,
  KEEPALIVE_MS,
  MCP_HEADER_MISMATCH,
  MCP_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSION_KEY,
  MCP_UNKNOWN_TOOL,
  mcpCapabilityId,
  mcpHeaderMismatch,
  mcpServerCard,
  mcpServerCardIdentity,
  mcpServerCardResponse,
  mcpServerCardSettings,
  mcpServerUrlOfCardRequest,
  mcpToolAnnotations,
  mcpToolName,
  mcpToolResult,
  parseAttachmentUri,
  SSE_MEDIA_TYPE,
  sseMessage,
} from "@acid-cat/spec-ts";
import type { AllowedOrigins, JsonObject, McpServerCardSettings } from "@acid-cat/spec-ts";

import type { App, Application, ToJsonSchema } from "./app.ts";
import { openContext } from "./context.ts";
import type { ContextOption, ResponseDecoration, ResponseHook } from "./context.ts";
import { systemClock } from "./clock.ts";
import type { Clock } from "./clock.ts";
import { eventCapabilities, forbidden, listEvents, servesEvents, startEventStream, unsupportedWebhook } from "./mcp-events.ts";
import type { OpenSession, RpcAnswer, WebhookDelivery } from "./mcp-events.ts";
import { PollLeases } from "./mcp-poll.ts";
import type { PollOptions } from "./mcp-poll.ts";
import { closeWithServer } from "./server-closing.ts";
import { createSession, isApplication } from "./session.ts";
import type { Session } from "./session.ts";
import { textStream } from "./stream.ts";

export type McpOptions<Context> = Omit<McpSettings<Context>, "onResponse"> &
  ContextOption<Context> & {
    /** Decorate response headers after execution and before context disposal. */
    readonly onResponse?: ResponseHook<Context> | undefined;
  };

export interface McpAttachmentsOptions {
  /** Pluggable streaming attachment store. Defaults to an in-memory store scoped to this handler. */
  readonly store?: AttachmentStore | undefined;
  /** Maximum bytes allowed for inline `resources/read` of `attachment://<handle>`. Defaults to 16 MiB. */
  readonly maximumReadBytes?: number | undefined;
}

export interface McpSettings<Context = unknown> {
  readonly name: string;
  readonly version: string;
  /**
   * Guidance for a model about the whole server, which `server/discover` gives as `instructions`. The default is the
   * description of the application.
   */
  readonly instructions?: string | undefined;
  /**
   * Serve the tools as text only (spec/surfaces/mcp.md#tools): no tool has `outputSchema`, and a tool result gives a
   * value only as its text content, with no `structuredContent`. The default is `false`.
   */
  readonly textOnly?: boolean | undefined;
  /** The origins that can call the server. A request with no `Origin` header is accepted. The default is no origin. */
  readonly allowedOrigins?: AllowedOrigins | undefined;
  readonly cors?: CorsOptions | undefined;
  readonly toJsonSchema?: ToJsonSchema | undefined;
  /** The target that the server serves. The default is `"mcp"`. */
  readonly target?: string | undefined;
  /** The maximum size of a request body, in bytes. The default is 1 MiB. */
  readonly maximumBytes?: number | undefined;
  /** The time with nothing sent on an `events/stream` response after which the server sends a heartbeat, in milliseconds. The default is 15 seconds. */
  readonly heartbeatMs?: number | undefined;
  /** The number of occurrences that each subscription keeps for a client that reads slowly. The default is 256. */
  readonly bufferLimit?: number | undefined;
  /**
   * The identity of the client of a request: the principal (spec/surfaces/mcp.md#webhook). It is part of the key of a
   * poll lease and of a webhook subscription. `undefined` means that the request has no identity. With no function, no
   * request has an identity.
   */
  readonly principal?: ((request: Request, context: Context) => string | undefined | Promise<string | undefined>) | undefined;
  readonly poll?: PollOptions | undefined;
  /**
   * Webhook delivery. It is off when this member is absent. `webhookDelivery` of `@acid-cat/core-ts/node` makes it.
   * A request to `events/subscribe` or `events/unsubscribe` with no principal gets `Forbidden`.
   */
  readonly webhooks?: WebhookDelivery | undefined;
  /** The clock of the poll leases and of the heartbeats of `events/stream`. The default is the clock of the system. */
  readonly clock?: Clock | undefined;
  /**
   * The Server Card at the URL of the server and `/server-card` (spec/surfaces/mcp.md#server-card). The server serves
   * it with the default settings when this member is absent. With `false`, the server serves no card, and a `GET`
   * request to that URL gets 404. A given name, description or URL that breaks the rules makes `mcpHandler` throw, and
   * so does a version that is a range while the card is on. So does webhook delivery with signing keys or egress ranges
   * and the card off.
   */
  readonly oauth?: McpOAuth | undefined;
  readonly serverCard?: McpServerCardSettings | false | undefined;
  /** When this signal aborts, active `events/stream` subscriptions end cleanly as complete (spec/surfaces/README.md#remote-surfaces). */
  readonly closing?: AbortSignal | undefined;
  /** Decorate response headers after execution and before context disposal. */
  readonly onResponse?: ((response: Omit<ResponseDecoration<never>, "context">) => void | Promise<void>) | undefined;
  /** Enable MCP attachment handle sharing and `resources/read` for `attachment://<handle>`. */
  readonly attachments?: McpAttachmentsOptions | undefined;
}

export function skillsOrThrow(app: App<never>, target: string): McpSkills {
  const declared = Object.hasOwn(app.targets, target) ? app.targets[target] : undefined;
  const served = mcpSkills(target, declared === undefined ? undefined : { surfaces: declared.surfaces, ...(declared.options === undefined ? {} : { options: declared.options }) }, app.skills);
  if (!served.ok) throw new TypeError(served.error);
  return served.value;
}

/**
 * The web request handler of an MCP server through HTTP. `close` ends the poll leases and the webhook subscriptions.
 * `await using` calls it at the end of its block.
 */
export interface McpHandler {
  (request: Request): Promise<Response>;
  readonly close: () => Promise<void>;
  readonly [Symbol.asyncDispose]: () => Promise<void>;
}

/** A request with no `id` is a notification. */
interface JsonRpcRequest {
  readonly id?: string | number | null;
  readonly method?: string | undefined;
  readonly name?: string | undefined;
  readonly arguments?: unknown;
  readonly params: JsonObject;
  readonly protocolVersion?: unknown;
}

function readRequest(body: unknown): JsonRpcRequest {
  if (!isJsonObject(body)) return { params: {} };
  const { id, method, params } = body;
  const meta = isJsonObject(params) ? params["_meta"] : undefined;
  return {
    ...("id" in body ? { id: typeof id === "string" || typeof id === "number" ? id : null } : {}),
    method: typeof method === "string" ? method : undefined,
    name: isJsonObject(params) && typeof params["name"] === "string" ? params["name"] : undefined,
    arguments: isJsonObject(params) ? params["arguments"] : undefined,
    params: isJsonObject(params) ? params : {},
    protocolVersion: isJsonObject(meta) ? meta[MCP_PROTOCOL_VERSION_KEY] : undefined,
  };
}

/**
 * A web request handler for the MCP server. Each request has its own session, and with `createContext` its own
 * context. `createContext` can refuse a request: then the handler answers with the refusal, and opens no session.
 * Each poll lease and each webhook subscription also has its own session, with the context of the request that
 * started it. The handler releases that context when the answer is done and each of those leases and subscriptions
 * has ended. Give the `application` of a call or a subscription to serve the application of its session, with the
 * context of its session.
 */
function isMcpApplicationArgs<Context>(
  args: [application: Application, settings: McpSettings] | [app: App<Context>, options: McpOptions<Context>],
): args is [application: Application, settings: McpSettings] {
  return isApplication(args[0]);
}

export function mcpHandler(application: Application, settings: McpSettings): McpHandler;
export function mcpHandler<Context>(app: App<Context>, options: McpOptions<Context>): McpHandler;
export function mcpHandler<Context>(
  ...args: [application: Application, settings: McpSettings] | [app: App<Context>, options: McpOptions<Context>]
): McpHandler {
  if (isMcpApplicationArgs(args)) {
    const [application, settings] = args;
    return application.use((served, context) => mcpHandler(served, { ...settings, context, createContext: undefined }));
  }
  const [app, options] = args;
  if (!("context" in options) && !("createContext" in options)) throw new TypeError("Give the option context or createContext.");
  const target = options.target ?? "mcp";
  const skills = skillsOrThrow(app, target);
  const attachmentStore = options.attachments === undefined ? undefined : (options.attachments.store ?? memoryAttachmentStore());
  const leases = new PollLeases(options.poll, options.clock);
  const closeAll = async () => {
    await Promise.allSettled([leases.close(), options.webhooks?.close()]);
  };
  const oauth = mcpOAuth(app, options);
  const cardSettings = mcpServerCardSettings(oauthCard(options.serverCard, options.oauth), options.webhooks?.publishesOnServerCard === true);
  const identity =
    cardSettings === undefined ? undefined : mcpServerCardIdentity(cardSettings, { name: options.name, version: options.version, descriptions: [app.description, options.instructions, options.name] });
  const handleMcp = async (request: Request): Promise<Response> => {
    const body = await admitted("mcp", request, options);
    if (body instanceof Response) return body;
    let message: JsonRpcRequest;
    try {
      message = readRequest(JSON.parse(body.text));
    } catch {
      return mcpRejection("not-utf8");
    }

    const opened = await openContext<Context>(options, request);
    if ("refusal" in opened) return refusalResponse(opened.refusal);
    const onResponse = options.onResponse;
    const decorate = (response: Response): Promise<Response> =>
      onResponse === undefined
        ? Promise.resolve(response)
        : applyResponseHook(response, (headers) => onResponse({ request, status: response.status, headers, context: opened.context }));
    const withoutSession = answerWithoutSession(request, message);
    if (withoutSession !== undefined) {
      try {
        return await decorate(withoutSession);
      } finally {
        await opened.release();
      }
    }
    const id = message.id ?? null;

    const context = sharedUntilLastRelease(opened.release);
    const principal = await options.principal?.(request, opened.context);
    const attachmentOwner = principal ?? DEFAULT_ATTACHMENT_OWNER;
    const open: OpenSession = async () => {
      const releaseContext = context.hold();
      const session = createSession(app, {
        target: options.target ?? "mcp",
        context: opened.context,
        toJsonSchema: options.toJsonSchema,
        ...(options.bufferLimit === undefined ? {} : { bufferLimit: options.bufferLimit }),
        ...(attachmentStore === undefined ? {} : { attachments: attachmentStore, attachmentOwner, releaseAttachmentsOnClose: false }),
      });
      let closing: Promise<void> | undefined;
      const close = () =>
        (closing ??= (async () => {
          try {
            await session.dispose();
          } finally {
            await releaseContext();
          }
        })());
      return { session, close };
    };
    const { session, close } = await open();
    let streamOwnsClose = false;
    try {
      let response: Response;
      const mismatch = mcpHeaderMismatch((name) => request.headers.get(name), message.method ?? "", message.params, inputSchemaOf(session, message));
      if (mismatch !== undefined) {
        response = error(400, id, MCP_HEADER_MISMATCH, mismatch);
      } else if (message.method === "events/stream" && message.id !== null && message.id !== undefined && servesEvents(session)) {
        closeWithServer(request, session, options.closing);
        const started = await startEventStream(session, message.id, message.params, {
          defaultHeartbeatMs: options.heartbeatMs ?? KEEPALIVE_MS,
          resultMeta: serverInfoOf(options),
          signal: request.signal,
          clock: options.clock ?? systemClock,
        });
        if ("error" in started) {
          response = error(200, id, started.error.code, started.error.message, started.error.data);
        } else {
          const { messages, cancel } = started;
          const produce = async () => (await messages())?.map((each) => sseMessage({ data: JSON.stringify(each) }));
          const body = textStream(produce, cancel, close);
          response = await decorate(new Response(body, { status: 200, headers: { "Content-Type": SSE_MEDIA_TYPE, "Cache-Control": "no-store" } }));
          streamOwnsClose = true;
          return response;
        }
      } else if (servesEvents(session) && message.method !== undefined && LONG_LIVED.has(message.method)) {
        const answered = await longLived(message.method, message.params, principal, open, leases, options.webhooks);
        response =
          "error" in answered
            ? error(200, id, answered.error.code, answered.error.message, answered.error.data)
            : reply(id, { _meta: serverInfoOf(options), resultType: "complete", ...answered.result });
      } else {
        response = await answer(
          session,
          skills,
          message,
          { ...options, instructions: options.instructions ?? app.description },
          request.signal,
          attachmentStore === undefined ? undefined : { store: attachmentStore, owner: attachmentOwner, maximumReadBytes: options.attachments?.maximumReadBytes },
        );
      }
      return await decorate(response);
    } finally {
      if (!streamOwnsClose) await close();
    }
  };
  const handle = async (request: Request): Promise<Response> => {
    const discovery = oauth?.discover(request);
    if (discovery !== undefined) return discovery;
    const serverUrl = mcpServerUrlOfCardRequest(request);
    if (serverUrl !== undefined && identity !== undefined) return mcpServerCardResponse(request, mcpServerCard(identity, serverUrl, await options.webhooks?.cardInfo?.()));
    if (serverUrl !== undefined && request.method === "GET") return new Response(null, { status: 404 });
    const preflight = corsPreflight("mcp", request, options);
    if (preflight !== undefined) return preflight;
    const response = await handleMcp(request);
    return withCorsHeaders(request, options, oauth?.challenge(request, response) ?? response);
  };
  return Object.assign(handle, { close: closeAll, [Symbol.asyncDispose]: closeAll });
}

/**
 * Hold a resource for each holder, and release it when the last holder lets it go. Each function that `hold` gives
 * lets go once.
 */
function sharedUntilLastRelease(release: () => Promise<void>): { readonly hold: () => () => Promise<void> } {
  let holders = 0;
  return {
    hold: () => {
      holders += 1;
      let held = true;
      return async () => {
        if (!held) return;
        held = false;
        holders -= 1;
        if (holders === 0) await release();
      };
    },
  };
}

/**
 * The answer to a message that needs no session: an error for a request that does not name revision 2026-07-28
 * correctly, or the empty answer of a notification. `undefined` for a request that the server answers with a session.
 */
function answerWithoutSession(request: Request, message: JsonRpcRequest): Response | undefined {
  // Revision 2026-07-28: each request names its revision in a header, and each request repeats it in `_meta`.
  const version = request.headers.get("MCP-Protocol-Version");
  const id = message.id ?? null;
  if (version === null) return error(400, id, MCP_HEADER_MISMATCH, "MCP-Protocol-Version header is required");
  if (version !== MCP_PROTOCOL_VERSION) {
    return error(400, id, -32022, `Unsupported protocol version ${version}`, { supported: [MCP_PROTOCOL_VERSION] });
  }
  if (message.id === undefined) return new Response(null, { status: 200, headers: { "Content-Type": "application/json" } });
  const metaVersion = message.protocolVersion;
  if (metaVersion === undefined) return error(400, id, -32602, "Required request metadata is missing");
  if (metaVersion !== version) return error(400, id, MCP_HEADER_MISMATCH, "MCP-Protocol-Version header does not match request metadata");
  return undefined;
}

const LONG_LIVED: ReadonlySet<string> = new Set(["events/poll", "events/subscribe", "events/unsubscribe"]);

async function longLived(method: string, params: JsonObject, principal: string | undefined, open: OpenSession, leases: PollLeases, webhooks: WebhookDelivery | undefined): Promise<RpcAnswer> {
  if (method === "events/poll") return leases.poll(principal, params, open);
  if (webhooks === undefined) return { error: unsupportedWebhook };
  if (principal === undefined) return { error: forbidden };
  return method === "events/subscribe" ? webhooks.subscribe(principal, params, open) : webhooks.unsubscribe(principal, params);
}

const serverInfoOf = (options: Pick<McpSettings, "name" | "version">): JsonObject => ({ "io.modelcontextprotocol/serverInfo": { name: options.name, version: options.version } });

async function answer(
  session: Session,
  skills: McpSkills,
  message: JsonRpcRequest,
  options: Pick<McpSettings, "name" | "version" | "instructions" | "textOnly" | "webhooks">,
  signal: AbortSignal,
  attachments?: { readonly store: AttachmentStore; readonly owner: string; readonly maximumReadBytes?: number | undefined },
): Promise<Response> {
  const id = message.id ?? null;
  const complete = (result: object, list = false) =>
    reply(id, {
      _meta: serverInfoOf(options),
      resultType: "complete",
      ...(list ? { ttlMs: 0, cacheScope: "private" } : {}),
      ...result,
    });
  switch (message.method) {
    case "server/discover":
      return complete(
        {
          supportedVersions: [MCP_PROTOCOL_VERSION],
          capabilities: mergeMcpCapabilities(
            { tools: { listChanged: false } },
            eventCapabilities(session),
            skills.capabilities,
            attachments === undefined ? {} : { resources: {} },
          ),
          ...(options.instructions === undefined ? {} : { instructions: options.instructions }),
        },
        true,
      );
    case "tools/list":
      return complete({ tools: listTools(session, options.textOnly === true) }, true);
    case "tools/call": {
      const name = message.name ?? "";
      const capabilityId = mcpCapabilityId(session.catalog.capabilities, name);
      const handle = capabilityId === undefined ? undefined : session.handles.get(capabilityId);
      if (capabilityId === undefined || handle === undefined || !handle.availability.getSnapshot().available) {
        return error(200, id, MCP_UNKNOWN_TOOL, `Tool '${name}' not found`);
      }
      const outcome = await session.invoke(capabilityId, message.arguments ?? {}, { signal });
      return complete(mcpToolResult(outcome, options.textOnly !== true && hasObjectOutput(session, capabilityId)));
    }
    case "events/list":
      if (!servesEvents(session)) break;
      return complete({ events: listEvents(session, options.webhooks !== undefined) }, true);
    case "resources/read": {
      const uri = typeof message.params["uri"] === "string" ? message.params["uri"] : undefined;
      if (attachments !== undefined && uri !== undefined && parseAttachmentUri(uri) !== undefined) {
        const read = await readMcpAttachmentResource(uri, attachments.store, attachments.owner, attachments.maximumReadBytes, signal);
        return read.ok ? complete({ contents: [read.content] }, true) : error(200, id, read.code, read.message, read.data);
      }
      break;
    }
  }
  const answered = await skills.answer(message.method ?? "", message.params);
  if (answered !== undefined) return "error" in answered ? error(200, id, answered.error.code, answered.error.message) : complete(answered.result, true);
  if (attachments !== undefined && message.method === "resources/list") return complete({ resources: [] }, true);
  if (attachments !== undefined && message.method === "resources/read") {
    const uri = typeof message.params["uri"] === "string" ? message.params["uri"] : "";
    const read = await readMcpAttachmentResource(uri, attachments.store, attachments.owner, attachments.maximumReadBytes, signal);
    return read.ok ? complete({ contents: [read.content] }, true) : error(200, id, read.code, read.message, read.data);
  }
  return error(404, id, -32601, `Method not found: ${message.method}`);
}

function inputSchemaOf(session: Session, message: JsonRpcRequest): JsonObject | undefined {
  const name = message.name ?? "";
  if (message.method === "tools/call") {
    const capabilityId = mcpCapabilityId(session.catalog.capabilities, name);
    const capability =
      capabilityId !== undefined && session.handles.get(capabilityId)?.availability.getSnapshot().available === true
        ? session.catalog.capabilities[capabilityId]
        : undefined;
    return capability === undefined ? undefined : toolInputSchema(session, capability.input);
  }
  const event = message.method?.startsWith("events/") === true && servesEvents(session) && Object.hasOwn(session.catalog.events ?? {}, name) ? session.catalog.events?.[name] : undefined;
  return event?.input === undefined ? undefined : bundle(event.input, session.catalog.$defs ?? {});
}

const toolInputSchema = (session: Session, input: JsonObject | undefined): JsonObject => bundle(input ?? { type: "object" }, session.catalog.$defs ?? {});

function describeTool(session: Session, id: string, textOnly: boolean) {
  const capability = session.catalog.capabilities[id];
  if (capability === undefined) throw new Error(`The catalog of the session has no capability ${id}.`);
  const output = textOnly || capability.output === undefined ? undefined : bundle(capability.output, session.catalog.$defs ?? {});
  return {
    name: mcpToolName(id),
    description: capability.description,
    inputSchema: toolInputSchema(session, capability.input),
    ...(output?.type === "object" ? { outputSchema: output } : {}),
    annotations: mcpToolAnnotations(capability),
  };
}

const descriptors = toolCache<ReturnType<typeof describeTool>>();

export function listTools(session: Session, textOnly: boolean) {
  const tools = descriptors(session.catalog, textOnly);
  return [...session.handles.values()]
    .filter((handle) => handle.availability.getSnapshot().available)
    .map(({ id }) => {
      const existing = tools.get(id);
      if (existing !== undefined) return existing;
      const tool = describeTool(session, id, textOnly);
      tools.set(id, tool);
      return tool;
    });
}

export function hasObjectOutput(session: Session, id: string): boolean {
  const output = session.catalog.capabilities[id]?.output;
  return output !== undefined && bundle(output, session.catalog.$defs ?? {}).type === "object";
}

function reply(id: string | number | null, result: object): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { status: 200, headers: { "Content-Type": "application/json" } });
}

function error(status: number, id: string | number | null, code: number, message: string, data?: object): Response {
  const body = { jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } };
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

