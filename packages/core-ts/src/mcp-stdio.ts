import { memoryAttachmentStore } from "@acid-cat/shared-ts/attachments";
import type { AttachmentStore } from "@acid-cat/shared-ts/attachments";
import { readMcpAttachmentResource } from "@acid-cat/shared-ts/mcp-attachments";
import { mergeMcpCapabilities } from "@acid-cat/shared-ts/skills";
import type { McpSkills } from "@acid-cat/shared-ts/skills";
import { isJsonObject, KEEPALIVE_MS, MCP_PROTOCOL_VERSION, MCP_PROTOCOL_VERSION_KEY, MCP_SUBSCRIPTION_ID, MCP_UNKNOWN_TOOL, mcpCapabilityId, mcpToolResult, parseAttachmentUri } from "@acid-cat/spec-ts";
import type { JsonObject } from "@acid-cat/spec-ts";

import type { App, Application, ToJsonSchema } from "./app.ts";
import { hasObjectOutput, listTools, skillsOrThrow } from "./mcp.ts";
import type { McpAttachmentsOptions } from "./mcp.ts";
import { systemClock } from "./clock.ts";
import type { Clock } from "./clock.ts";
import { eventCapabilities, listEvents, servesEvents, startEventStream, unsupportedWebhook } from "./mcp-events.ts";
import type { OpenSession } from "./mcp-events.ts";
import { PollLeases } from "./mcp-poll.ts";
import type { PollOptions } from "./mcp-poll.ts";
import { createSession, isApplication } from "./session.ts";
import type { Session } from "./session.ts";

export type McpStdioOptions<Context> = McpStdioSettings & { readonly context: Context };

export interface McpStdioSettings {
  readonly name: string;
  readonly version: string;
  /** Guidance for a model about the whole server. The default is the description of the application. */
  readonly instructions?: string | undefined;
  /**
   * Serve the tools as text only (spec/surfaces/mcp.md#tools): no tool has `outputSchema`, and a tool result gives a
   * value only as its text content, with no `structuredContent`. The default is `false`.
   */
  readonly textOnly?: boolean | undefined;
  readonly toJsonSchema?: ToJsonSchema | undefined;
  /** The target that the server serves. The default is `"mcp"`. */
  readonly target?: string | undefined;
  /** The time with nothing sent on an `events/stream` request after which the server sends a heartbeat, in milliseconds. The default is 15 seconds. */
  readonly heartbeatMs?: number | undefined;
  /** The number of occurrences that each subscription keeps for a client that reads slowly. The default is 256. */
  readonly bufferLimit?: number | undefined;
  /**
   * The settings of poll delivery: the lease time, the size of the buffer, `maxEvents` and `nextPollMs`. Each lease
   * has a session of its own with `context`. The leases have no identity, because the process serves one client.
   */
  readonly poll?: PollOptions | undefined;
  /** The clock of the poll leases and of the heartbeats of `events/stream`. The default is the clock of the system. */
  readonly clock?: Clock | undefined;
  /** Enable MCP attachment `resources/read` for `attachment://<handle>` and custom attachment store. */
  readonly attachments?: McpAttachmentsOptions | undefined;
  /** Stops the server before the input ends, for example the signal of the call of a capability that serves MCP. */
  readonly signal?: AbortSignal | undefined;
}

export interface McpStdioIo {
  /**
   * Standard input: bytes or text, one JSON-RPC message on each line. When the option `signal` aborts, the server calls
   * `destroy`, which each Node.js stream has, so that the input does not keep the process running.
   */
  readonly input: AsyncIterable<string | Uint8Array> & { readonly destroy?: () => unknown };
  /** Write one line to standard output. The text ends with a newline. */
  readonly write: (text: string) => void;
}

const LATEST_HANDSHAKE_VERSION = "2025-11-25";

const HANDSHAKE_VERSIONS = [LATEST_HANDSHAKE_VERSION, "2025-06-18"] as const;

const SUPPORTED_VERSIONS = [MCP_PROTOCOL_VERSION, ...HANDSHAKE_VERSIONS];

type Id = string | number;

interface Message {
  readonly id: Id | null | undefined;
  readonly method: string | undefined;
  readonly params: JsonObject;
  /** The revision in `params._meta`. Only requests of revision 2026-07-28 have it. */
  readonly protocolVersion: unknown;
}

function readMessage(body: JsonObject): Message {
  const { id, method, params } = body;
  const members = isJsonObject(params) ? params : {};
  const meta = members["_meta"];
  return {
    id: typeof id === "string" || typeof id === "number" ? id : "id" in body ? null : undefined,
    method: typeof method === "string" ? method : undefined,
    params: members,
    protocolVersion: isJsonObject(meta) ? meta[MCP_PROTOCOL_VERSION_KEY] : undefined,
  };
}

/**
 * Serve the MCP server on the lines of `io.input` until the input ends or `signal` aborts. Then the session closes: the
 * calls in progress are cancelled, and the promise resolves. This function works in all runtimes. The default `io` is the standard input
 * and output of the process. Give the `application` of a call or a subscription to serve the application of its
 * session, with the context of its session.
 */
export function runMcpStdio(application: Application, settings: McpStdioSettings, io?: McpStdioIo): Promise<void>;
export function runMcpStdio<Context>(app: App<Context>, options: McpStdioOptions<Context>, io?: McpStdioIo): Promise<void>;
export async function runMcpStdio<Context>(app: App<Context> | Application, options: McpStdioOptions<Context> | McpStdioSettings, io: McpStdioIo = processStdio()): Promise<void> {
  if (isApplication(app)) return app.use((served, context) => runMcpStdio(served, { ...options, context }, io));
  if (!("context" in options)) throw new TypeError("Give the option context.");
  const target = options.target ?? "mcp";
  const skills = skillsOrThrow(app, target);
  const attachmentStore = options.attachments === undefined ? undefined : (options.attachments.store ?? memoryAttachmentStore());
  const attachmentOwner = crypto.randomUUID();
  const session = createSession(app, {
    target: options.target ?? "mcp",
    context: options.context,
    toJsonSchema: options.toJsonSchema,
    ...(options.bufferLimit === undefined ? {} : { bufferLimit: options.bufferLimit }),
    ...(attachmentStore === undefined ? {} : { attachments: attachmentStore, attachmentOwner }),
  });
  const instructions = options.instructions ?? app.description;
  const open: OpenSession = () => {
    const own = createSession(app, {
      target: options.target ?? "mcp",
      context: options.context,
      toJsonSchema: options.toJsonSchema,
      ...(options.bufferLimit === undefined ? {} : { bufferLimit: options.bufferLimit }),
      ...(attachmentStore === undefined ? {} : { attachments: attachmentStore, attachmentOwner, releaseAttachmentsOnClose: false }),
    });
    return Promise.resolve({ session: own, close: own.dispose });
  };
  const leases = new PollLeases(options.poll, options.clock);
  const server = new StdioServer(
    session,
    {
      name: options.name,
      version: options.version,
      instructions,
      textOnly: options.textOnly === true,
      heartbeatMs: options.heartbeatMs ?? KEEPALIVE_MS,
      clock: options.clock ?? systemClock,
      attachments: attachmentStore === undefined ? undefined : { store: attachmentStore, owner: attachmentOwner, maximumReadBytes: options.attachments?.maximumReadBytes },
    },
    io.write,
    { leases, open },
    skills,
  );
  try {
    await receiveUntilAborted(io.input, options.signal, (line) => server.receive(line));
  } finally {
    await server.close();
  }
}

/**
 * Run the MCP server on the standard input and output of the process, until standard input ends. The logs of the
 * session go to standard error.
 */
export function main<Context>(app: App<Context>, options: McpStdioOptions<Context>): void {
  void runMcpStdio(app, options);
}

const processStdio = (): McpStdioIo => ({ input: process.stdin, write: (text) => process.stdout.write(text) });

async function receiveUntilAborted(input: McpStdioIo["input"], signal: AbortSignal | undefined, receive: (line: string) => void): Promise<void> {
  const read = async () => {
    for await (const line of lines(input)) {
      if (signal?.aborted === true) return;
      receive(line);
    }
  };
  if (signal === undefined) return read();
  const { promise: stopped, resolve } = Promise.withResolvers<void>();
  const stop = () => {
    resolve();
    input.destroy?.();
  };
  if (signal.aborted) return stop();
  signal.addEventListener("abort", stop, { once: true });
  try {
    // A destroyed stream rejects the read in progress. The race has ended then, and takes that rejection.
    await Promise.race([stopped, read()]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

async function* lines(input: AsyncIterable<string | Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of input) {
    rest += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    const parts = rest.split("\n");
    rest = parts.pop() ?? "";
    yield* parts;
  }
  rest += decoder.decode();
  if (rest !== "") yield rest;
}

interface ServerInfo {
  readonly name: string;
  readonly version: string;
  readonly instructions: string | undefined;
  readonly textOnly: boolean;
  readonly heartbeatMs: number;
  readonly clock: Clock;
  readonly attachments?: { readonly store: AttachmentStore; readonly owner: string; readonly maximumReadBytes?: number | undefined } | undefined;
}

class StdioServer {
  readonly #session: Session;
  readonly #options: ServerInfo;
  readonly #write: (text: string) => void;
  readonly #calls = new Map<Id, AbortController>();
  readonly #streamsOnlyTheClientCancels = new Map<Id, AbortController>();
  readonly #streaming = new Set<Promise<void>>();
  readonly #subscriptions = new Set<Id>();
  /** True after the `initialize` handshake: the client then gets `notifications/tools/list_changed` with no subscription. */
  #initialized = false;
  #listed: string;
  readonly #changes: { unsubscribe(): void };
  readonly #poll: { readonly leases: PollLeases; readonly open: OpenSession };
  readonly #skills: McpSkills;

  constructor(session: Session, options: ServerInfo, write: (text: string) => void, poll: { readonly leases: PollLeases; readonly open: OpenSession }, skills: McpSkills) {
    this.#session = session;
    this.#skills = skills;
    this.#poll = poll;
    this.#options = options;
    this.#write = write;
    this.#listed = this.#availableIds();
    this.#changes = session.onChange(() => this.#announce());
  }

  receive(line: string): void {
    if (line.trim() === "") return;
    let body: unknown;
    try {
      body = JSON.parse(line);
    } catch {
      return this.#error(null, -32700, "The line is not JSON.");
    }
    if (Array.isArray(body)) return this.#error(null, -32600, "JSON-RPC batches are not supported.");
    if (!isJsonObject(body)) return this.#error(null, -32600, "A message must be a JSON object.");
    const message = readMessage(body);
    if (message.method === undefined) {
      if (message.id !== undefined) return;
      return this.#error(null, -32600, "A message must have a method.");
    }
    if (message.id === undefined) return this.#notification(message);
    void this.#request({ ...message, id: message.id ?? null });
  }

  async close(): Promise<void> {
    this.#changes.unsubscribe();
    await this.#poll.leases.close();
    this.#subscriptions.clear();
    for (const controller of this.#calls.values()) controller.abort();
    await this.#session.dispose();
    await Promise.allSettled(this.#streaming);
  }

  #notification(message: Message): void {
    if (message.method !== "notifications/cancelled") return;
    const requestId = message.params["requestId"];
    if (typeof requestId !== "string" && typeof requestId !== "number") return;
    this.#calls.get(requestId)?.abort();
    this.#streamsOnlyTheClientCancels.get(requestId)?.abort();
    this.#subscriptions.delete(requestId);
  }

  async #request(message: Message & { readonly id: Id | null }): Promise<void> {
    const { id, method, protocolVersion } = message;
    if (method === "initialize") return this.#initialize(id, message.params["protocolVersion"]);
    if (method === "ping") return this.#result(id, {});
    const modern = protocolVersion !== undefined;
    if (modern && protocolVersion !== MCP_PROTOCOL_VERSION) {
      return this.#error(id, -32022, `Unsupported protocol version ${JSON.stringify(protocolVersion)}`, { supported: SUPPORTED_VERSIONS });
    }
    /** The result of a request: in revision 2026-07-28 it has the server information and a result type. */
    const complete = (result: JsonObject, list = false) =>
      this.#result(
        id,
        modern
          ? {
              _meta: this.#serverInfo(),
              resultType: "complete",
              ...(list ? { ttlMs: 0, cacheScope: "private" } : {}),
              ...result,
            }
          : result,
      );
    switch (method) {
      case "server/discover":
        return complete(
          {
            supportedVersions: SUPPORTED_VERSIONS,
            capabilities: mergeMcpCapabilities(
              { tools: { listChanged: true } },
              eventCapabilities(this.#session),
              this.#skills.capabilities,
              this.#options.attachments === undefined ? {} : { resources: {} },
            ),
            ...(this.#options.instructions === undefined ? {} : { instructions: this.#options.instructions }),
          },
          true,
        );
      case "subscriptions/listen":
        return this.#listen(id, message.params);
      case "tools/list":
        return complete({ tools: listTools(this.#session, this.#options.textOnly) }, true);
      case "tools/call":
        return this.#call(id, message.params, complete);
    }
    // The events extension is only for revision 2026-07-28, and only when the target has events.
    if (modern && servesEvents(this.#session)) {
      switch (method) {
        case "events/list":
          return complete({ events: listEvents(this.#session) }, true);
        case "events/poll": {
          const answered = await this.#poll.leases.poll(undefined, message.params, this.#poll.open);
          if ("error" in answered) return this.#error(id, answered.error.code, answered.error.message, answered.error.data);
          return complete(answered.result);
        }
        case "events/unsubscribe":
        case "events/subscribe": {
          const { code, message: text, data } = unsupportedWebhook;
          return this.#error(id, code, text, data);
        }
        case "events/stream":
          if (id !== null) {
            const work = this.#stream(id, message.params).finally(() => this.#streaming.delete(work));
            this.#streaming.add(work);
            return work;
          }
      }
    }
    if (method === "resources/read" && this.#options.attachments !== undefined) {
      const uri = typeof message.params["uri"] === "string" ? message.params["uri"] : undefined;
      if (uri !== undefined && parseAttachmentUri(uri) !== undefined) {
        const read = await readMcpAttachmentResource(uri, this.#options.attachments.store, this.#options.attachments.owner, this.#options.attachments.maximumReadBytes);
        return read.ok ? complete({ contents: [read.content] }, true) : this.#error(id, read.code, read.message, read.data);
      }
    }
    const answered = modern && method !== undefined ? await this.#skills.answer(method, message.params) : undefined;
    if (answered !== undefined) return "error" in answered ? this.#error(id, answered.error.code, answered.error.message) : complete(answered.result, true);
    if (this.#options.attachments !== undefined && method === "resources/list") return complete({ resources: [] }, true);
    if (this.#options.attachments !== undefined && method === "resources/read") {
      const uri = typeof message.params["uri"] === "string" ? message.params["uri"] : "";
      const read = await readMcpAttachmentResource(uri, this.#options.attachments.store, this.#options.attachments.owner, this.#options.attachments.maximumReadBytes);
      return read.ok ? complete({ contents: [read.content] }, true) : this.#error(id, read.code, read.message, read.data);
    }
    return this.#error(id, -32601, `Method not found: ${method}`);
  }

  async #stream(id: Id, params: JsonObject): Promise<void> {
    const controller = new AbortController();
    this.#streamsOnlyTheClientCancels.set(id, controller);
    try {
      const started = await startEventStream(this.#session, id, params, { defaultHeartbeatMs: this.#options.heartbeatMs, resultMeta: this.#serverInfo(), signal: controller.signal, clock: this.#options.clock });
      if (controller.signal.aborted) return;
      if ("error" in started) return this.#error(id, started.error.code, started.error.message, started.error.data);
      for (let messages = await started.messages(); messages !== undefined; messages = await started.messages()) {
        if (controller.signal.aborted) return;
        messages.forEach((message) => this.#send(message));
      }
    } finally {
      if (this.#streamsOnlyTheClientCancels.get(id) === controller) this.#streamsOnlyTheClientCancels.delete(id);
    }
  }

  #serverInfo(): JsonObject {
    return { "io.modelcontextprotocol/serverInfo": { name: this.#options.name, version: this.#options.version } };
  }

  /** The server selects the revision of the client if it serves it, or else its latest. */
  #initialize(id: Id | null, offered: unknown): void {
    const version = HANDSHAKE_VERSIONS.find((each) => each === offered) ?? LATEST_HANDSHAKE_VERSION;
    this.#result(id, {
      protocolVersion: version,
      capabilities: { tools: { listChanged: true } },
      serverInfo: { name: this.#options.name, version: this.#options.version },
      ...(this.#options.instructions === undefined ? {} : { instructions: this.#options.instructions }),
    });
    this.#initialized = true;
  }

  /** The request stays open until the client cancels it or standard input ends, so the server never answers it. */
  #listen(id: Id | null, params: JsonObject): void {
    const wanted = params["notifications"];
    const tools = isJsonObject(wanted) && wanted["toolsListChanged"] === true && id !== null;
    this.#send({
      jsonrpc: "2.0",
      method: "notifications/subscriptions/acknowledged",
      params: { _meta: { [MCP_SUBSCRIPTION_ID]: id }, notifications: tools ? { toolsListChanged: true } : {} },
    });
    if (tools) this.#subscriptions.add(id);
  }

  async #call(id: Id | null, params: JsonObject, complete: (result: JsonObject) => void): Promise<void> {
    const name = typeof params["name"] === "string" ? params["name"] : "";
    const capabilityId = mcpCapabilityId(this.#session.catalog.capabilities, name);
    const handle = capabilityId === undefined ? undefined : this.#session.handles.get(capabilityId);
    if (capabilityId === undefined || handle === undefined || !handle.availability.getSnapshot().available) {
      return this.#error(id, MCP_UNKNOWN_TOOL, `Tool '${name}' not found`);
    }
    const controller = new AbortController();
    if (id !== null) this.#calls.set(id, controller);
    try {
      const outcome = await this.#session.invoke(capabilityId, params["arguments"] ?? {}, { signal: controller.signal });
      // The server does not answer a cancelled request.
      if (controller.signal.aborted) return;
      complete({ ...mcpToolResult(outcome, !this.#options.textOnly && hasObjectOutput(this.#session, capabilityId)) });
    } finally {
      if (id !== null && this.#calls.get(id) === controller) this.#calls.delete(id);
    }
  }

  #availableIds(): string {
    return [...this.#session.handles.values()]
      .filter((handle) => handle.availability.getSnapshot().available)
      .map((handle) => handle.id)
      .join("\n");
  }

  #announce(): void {
    const next = this.#availableIds();
    if (next === this.#listed) return;
    this.#listed = next;
    if (this.#initialized) this.#send({ jsonrpc: "2.0", method: "notifications/tools/list_changed", params: {} });
    for (const id of this.#subscriptions) {
      this.#send({ jsonrpc: "2.0", method: "notifications/tools/list_changed", params: { _meta: { [MCP_SUBSCRIPTION_ID]: id } } });
    }
  }

  #result(id: Id | null, result: JsonObject): void {
    this.#send({ jsonrpc: "2.0", id, result });
  }

  #error(id: Id | null, code: number, message: string, data?: JsonObject): void {
    this.#send({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } });
  }

  #send(message: JsonObject): void {
    this.#write(`${JSON.stringify(message)}\n`);
  }
}
