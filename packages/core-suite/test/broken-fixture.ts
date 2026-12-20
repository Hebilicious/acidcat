import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";

import { isObject, memberOf, serve } from "@acid-cat/toolkit/conform-primitives";
import type { StoppableServer, WebHandler, WebMcpInstall } from "@acid-cat/toolkit/conform-primitives";
import { httpWebSocketOf } from "@acid-cat/shared-ts/http-ws";
import type { HttpWebSocket, HttpWebSocketHandler } from "@acid-cat/shared-ts/http-ws";
import { attachNodeWebSockets } from "@acid-cat/shared-ts/node-ws";
import { canonicalJson, encodeMcpHeaderValue, KEEPALIVE_MS } from "@acid-cat/spec-ts";

import { createSession, httpHandler, installWebMcp, mcpHandler, memoryAttachmentStore, refuse } from "../../core-ts/src/index.ts";
import type { HttpHandler, McpHandler, Refusal } from "../../core-ts/src/index.ts";
import { webhookDelivery } from "../../core-ts/src/node.ts";
import { CONTEXT_CALLER, CONTEXT_TOKEN, contextFixture, Holds, HoldsThatIgnoreCancellation, options, principalOf, Starts, toJsonSchema, Watchers, WatchersThatIgnoreCancellation, WEBHOOK_LIMITS } from "../../core-ts/test/fixture.ts";
import type { Marker, RequestContext } from "../../core-ts/test/fixture.ts";
import { fixture } from "../../core-ts/test/fixture-skills.ts";
import { testCertificate } from "../../core-ts/test/webhook-receiver.ts";
import { bundledProgram } from "./bundled-program.ts";

export const FAULTS = [
  "ignore-call-cancellation",
  "ignore-event-cancellation",
  "without-marker",
  "cancel-other-call",
  "end-call-twice",
  "occurrence-after-end",
  "wrong-heartbeat-grant",
  "wrong-default-heartbeat",
  "abrupt-server-stop",
  "trust-content-length",
  "run-before-validate",
  "skip-mcp-name-poll",
  "skip-integer-mcp-param",
  "optional-required-repeated-flag",
  "text-only-keeps-schema",
  "forwarded-bad-cursor-sends-request",
  "context-no-release",
  "blocking-ignores-second-interrupt",
  "language-wrong-error-name",
  "language-no-truncation",
  "lease-expires-without-cancelling",
  "webhook-refuses-renewal-at-limit",
  "cors-missing-origin",
  "webmcp-rejects-call-failure",
  "guard-drops-retry-after",
  "skip-attachment-sha256",
] as const;

export const ALLOWED_ORIGIN = "https://allowed.example";

const LEASE_FAULT_MS = 500;

export type Fault = (typeof FAULTS)[number];

export const isFault = (value: string): value is Fault => FAULTS.some((fault) => fault === value);

class HoldsThatCancelOthers extends Holds {
  override hold(key: string, marker: string | undefined, signal: AbortSignal): Promise<void> {
    const releaseAll = () => {
      for (const held of this.held()) this.release(held);
    };
    signal.addEventListener("abort", releaseAll, { once: true });
    return super.hold(key, marker, signal).finally(() => signal.removeEventListener("abort", releaseAll));
  }
}

export function faultOptions(fault: Fault, { marker, starts = new Starts() }: { readonly marker?: Marker; readonly starts?: Starts } = {}) {
  switch (fault) {
    case "ignore-call-cancellation":
      return options(new HoldsThatIgnoreCancellation(marker), new Watchers(marker), starts);
    case "ignore-event-cancellation":
      return options(new Holds(marker), new WatchersThatIgnoreCancellation(marker, { keepAlive: marker !== undefined }), starts);
    case "without-marker":
      return options(new Holds(), new Watchers(marker), starts);
    case "cancel-other-call":
      return options(new HoldsThatCancelOthers(marker), new Watchers(marker), starts);
    case "end-call-twice":
    case "occurrence-after-end":
    case "wrong-heartbeat-grant":
    case "wrong-default-heartbeat":
    case "abrupt-server-stop":
    case "trust-content-length":
    case "run-before-validate":
    case "skip-mcp-name-poll":
    case "skip-integer-mcp-param":
    case "optional-required-repeated-flag":
    case "text-only-keeps-schema":
    case "forwarded-bad-cursor-sends-request":
    case "context-no-release":
    case "blocking-ignores-second-interrupt":
    case "language-wrong-error-name":
    case "language-no-truncation":
    case "lease-expires-without-cancelling":
    case "webhook-refuses-renewal-at-limit":
    case "cors-missing-origin":
    case "webmcp-rejects-call-failure":
    case "guard-drops-retry-after":
    case "skip-attachment-sha256":
      return options(new Holds(marker), new Watchers(marker), starts);
  }
}

function attachHttpWebSocket(handler: WebHandler, ws: HttpWebSocketHandler): void {
  Object.assign(handler, { screenWebSocket: ws.screenWebSocket, webSocket: ws.webSocket });
}

function wrapHttp(inner: HttpHandler, wrap: (request: Request, next: HttpHandler) => Promise<Response>): WebHandler {
  const handler: WebHandler = (request) => wrap(request, inner);
  const ws = httpWebSocketOf(inner);
  if (ws !== undefined) attachHttpWebSocket(handler, ws);
  return handler;
}

function wrapEndCallTwice(inner: HttpHandler, base: string): WebHandler {
  return wrapHttp(inner, async (request, next) => {
    const response = await next(request);
    if (request.method !== "POST" || new URL(request.url).pathname !== `${base}/capabilities/fixture.refuse`) return response;
    const text = await response.text();
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    return new Response(`${text}${text}`, { status: response.status, headers });
  });
}

const EXTRA_TICK_FRAME = new TextEncoder().encode(
  `event: next\ndata: ${JSON.stringify({ name: "fixture.ticks", data: { n: 999 }, eventId: "999", timestamp: "2026-01-01T00:00:00.000Z", cursor: "999" })}\n\n`,
);

function wrapOccurrenceAfterEnd(inner: HttpHandler, base: string): WebHandler {
  return wrapHttp(inner, async (request, next) => {
    const response = await next(request);
    if (
      request.method !== "POST" ||
      new URL(request.url).pathname !== `${base}/events/fixture.ticks` ||
      response.status !== 200 ||
      response.headers.get("Content-Type")?.startsWith("text/event-stream") !== true ||
      response.body === null
    ) {
      return response;
    }
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        flush(controller) {
          controller.enqueue(EXTRA_TICK_FRAME);
        },
      }),
    );
    return new Response(body, { status: response.status, headers: response.headers });
  });
}

function rewriteHeartbeatGrant(frame: string): string {
  return frame
    .split("\n")
    .map((line) => {
      if (!line.startsWith("data:")) return line;
      const raw = line.slice("data:".length).replace(/^ /, "");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return line;
      }
      if (!isObject(parsed) || parsed.method !== "notifications/events/active" || !isObject(parsed.params) || typeof parsed.params.heartbeatMs !== "number") {
        return line;
      }
      return `data: ${JSON.stringify({ ...parsed, params: { ...parsed.params, heartbeatMs: 1 } })}`;
    })
    .join("\n");
}

function wrapWrongHeartbeatGrant(inner: WebHandler): WebHandler {
  return async (request) => {
    const response = await inner(request);
    if (response.status !== 200 || response.headers.get("Content-Type")?.startsWith("text/event-stream") !== true || response.body === null) {
      return response;
    }
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let buffer = "";
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          buffer += decoder.decode(chunk, { stream: true });
          for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
            const frame = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            controller.enqueue(encoder.encode(`${rewriteHeartbeatGrant(frame)}\n\n`));
          }
        },
        flush(controller) {
          buffer += decoder.decode();
          if (buffer.length > 0) controller.enqueue(encoder.encode(rewriteHeartbeatGrant(buffer)));
        },
      }),
    );
    return new Response(body, { status: response.status, headers: response.headers });
  };
}

function parseJsonBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

class InvalidTickCountingSocket implements HttpWebSocket {
  readonly #inner: HttpWebSocket;
  readonly #starts: Starts;

  constructor(inner: HttpWebSocket, starts: Starts) {
    this.#inner = inner;
    this.#starts = starts;
  }

  send(data: string): void {
    this.#inner.send(data);
  }

  close(code?: number, reason?: string): void {
    this.#inner.close(code, reason);
  }

  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event: { readonly code: number; readonly reason: string }) => void): void;
  addEventListener(type: "error", listener: () => void): void;
  addEventListener(
    type: "message" | "close" | "error",
    listener:
      | ((event: { readonly data: unknown }) => void)
      | ((event: { readonly code: number; readonly reason: string }) => void)
      | (() => void),
  ): void {
    if (type === "message") {
      this.#inner.addEventListener("message", (event) => {
        if (typeof event.data === "string") {
          const parsed = parseJsonBody(event.data);
          if (isObject(parsed) && parsed.type === "subscribe" && parsed.event === "fixture.ticks") {
            const count = memberOf(parsed.input, "count");
            if (typeof count !== "number" || !Number.isInteger(count) || count < 0 || count > 100) {
              this.#starts.ticks += 1;
            }
          }
        }
        Reflect.apply(listener, undefined, [event]);
      });
    } else if (type === "close") {
      this.#inner.addEventListener("close", (event) => {
        Reflect.apply(listener, undefined, [event]);
      });
    } else {
      this.#inner.addEventListener("error", () => {
        Reflect.apply(listener, undefined, []);
      });
    }
  }
}

async function forwardWithBody(
  inner: WebHandler,
  request: Request,
  body: Uint8Array<ArrayBuffer>,
  headers: Headers = new Headers(request.headers),
): Promise<Response> {
  // Node.js undici links Request.signal through a WeakRef; hold request.signal until inner settles so GC cannot sever abort propagation.
  const controller = new AbortController();
  const onAbort = () => controller.abort(request.signal.reason);
  if (request.signal.aborted) onAbort();
  else request.signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await inner(new Request(request.url, { method: request.method, headers, body, signal: controller.signal }));
  } finally {
    request.signal.removeEventListener("abort", onAbort);
  }
}

function wrapRunBeforeValidateHttp(inner: HttpHandler, base: string, starts: Starts): WebHandler {
  const handler: WebHandler = async (request) => {
    if (request.method !== "POST") return inner(request);
    const pathname = new URL(request.url).pathname;
    if (pathname !== `${base}/capabilities/fixture.echo` && pathname !== `${base}/events/fixture.ticks`) return inner(request);
    const bytes = new Uint8Array(await request.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    const parsed = parseJsonBody(text);
    if (pathname === `${base}/capabilities/fixture.echo` && isObject(parsed) && typeof parsed.text !== "string") {
      starts.echo += 1;
    } else if (pathname === `${base}/events/fixture.ticks` && isObject(parsed) && (typeof parsed.count !== "number" || !Number.isInteger(parsed.count) || parsed.count < 0 || parsed.count > 100)) {
      starts.ticks += 1;
    }
    return forwardWithBody(inner, request, bytes);
  };
  const ws = httpWebSocketOf(inner);
  if (ws !== undefined) {
    attachHttpWebSocket(handler, {
      screenWebSocket: ws.screenWebSocket,
      webSocket: (request, socket) => ws.webSocket(request, new InvalidTickCountingSocket(socket, starts)),
    });
  }
  return handler;
}

function wrapRunBeforeValidateMcp(inner: WebHandler, starts: Starts): WebHandler {
  return async (request) => {
    if (request.method !== "POST" || request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json") !== true) {
      return inner(request);
    }
    const mcpName = request.headers.get("Mcp-Name");
    if (mcpName !== "fixture.echo" && mcpName !== "fixture.ticks") return inner(request);
    const bytes = new Uint8Array(await request.arrayBuffer());
    const parsed = parseJsonBody(new TextDecoder().decode(bytes));
    if (isObject(parsed) && isObject(parsed.params)) {
      const method = parsed.method;
      const name = parsed.params.name;
      const args = parsed.params.arguments;
      if (method === "tools/call" && name === "fixture.echo" && isObject(args) && typeof args.text !== "string") {
        starts.echo += 1;
      } else if ((method === "events/stream" || method === "events/poll") && name === "fixture.ticks" && isObject(args)) {
        const count = args.count;
        if (typeof count !== "number" || !Number.isInteger(count) || count < 0 || count > 100) {
          starts.ticks += 1;
        }
      }
    }
    return forwardWithBody(inner, request, bytes);
  };
}

function wrapRewriteMcpHeaders(
  inner: WebHandler,
  matches: (request: Request) => boolean,
  rewrite: (parsed: Record<string, unknown>, headers: Headers) => void,
): WebHandler {
  return async (request) => {
    if (
      request.method !== "POST" ||
      request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json") !== true ||
      !matches(request)
    ) {
      return inner(request);
    }
    const bytes = new Uint8Array(await request.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    const parsed = parseJsonBody(text);
    const headers = new Headers(request.headers);
    if (isObject(parsed)) rewrite(parsed, headers);
    return forwardWithBody(inner, request, bytes, headers);
  };
}

function wrapCancelOtherHold(inner: WebHandler, isHoldRequest: (request: Request, parsed: unknown) => boolean): WebHandler {
  const active = new Set<AbortController>();
  return async (request) => {
    if (request.method !== "POST") return inner(request);
    const bytes = new Uint8Array(await request.arrayBuffer());
    const parsed = parseJsonBody(new TextDecoder().decode(bytes));
    if (!isHoldRequest(request, parsed)) return forwardWithBody(inner, request, bytes);
    const controller = new AbortController();
    active.add(controller);
    const onAbort = () => {
      for (const each of active) each.abort(request.signal.reason);
    };
    if (request.signal.aborted) onAbort();
    else request.signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await inner(new Request(request.url, { method: request.method, headers: new Headers(request.headers), body: bytes, signal: controller.signal }));
    } finally {
      active.delete(controller);
      request.signal.removeEventListener("abort", onAbort);
    }
  };
}

function stripOriginHeader(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.delete("Access-Control-Allow-Origin");
  return new Response(response.body, { status: response.status, headers });
}

function stripRetryAfterFromObject(value: unknown): unknown {
  if (!isObject(value)) return value;
  if (!("retryAfterSeconds" in value)) return value;
  const { retryAfterSeconds: _dropped, ...rest } = value;
  return rest;
}

function wrapGuardDropsRetryAfterHttp(inner: HttpHandler, base: string): WebHandler {
  return wrapHttp(inner, async (request, next) => {
    const response = await next(request);
    const pathname = new URL(request.url).pathname;
    if (response.status !== 429 || (pathname !== `${base}/capabilities/fixture.guard` && pathname !== `${base}/events/fixture.guarded`)) {
      return response;
    }
    const headers = new Headers(response.headers);
    headers.delete("Retry-After");
    headers.delete("content-length");
    const parsed = parseJsonBody(await response.text());
    return new Response(JSON.stringify(stripRetryAfterFromObject(parsed)), { status: response.status, headers });
  });
}

function wrapGuardDropsRetryAfterMcp(inner: WebHandler): WebHandler {
  return async (request) => {
    const response = await inner(request);
    if (response.status !== 200 || response.headers.get("Content-Type")?.toLowerCase().startsWith("application/json") !== true) {
      return response;
    }
    const text = await response.text();
    const parsed = parseJsonBody(text);
    if (!isObject(parsed)) return new Response(text, { status: response.status, headers: response.headers });
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    const error = memberOf(parsed, "error");
    if (isObject(error) && isObject(error.data) && "retryAfterSeconds" in error.data) {
      const updated = { ...parsed, error: { ...error, data: stripRetryAfterFromObject(error.data) } };
      return new Response(JSON.stringify(updated), { status: response.status, headers });
    }
    const result = memberOf(parsed, "result");
    const content: readonly unknown[] | undefined = isObject(result) && Array.isArray(result.content) ? result.content : undefined;
    if (isObject(result) && result.isError === true && content !== undefined && content.length > 0) {
      const [first, ...rest] = content;
      if (isObject(first) && typeof first.text === "string") {
        const innerParsed = parseJsonBody(first.text);
        if (isObject(innerParsed) && "retryAfterSeconds" in innerParsed) {
          const updated = {
            ...parsed,
            result: {
              ...result,
              content: [{ ...first, text: JSON.stringify(stripRetryAfterFromObject(innerParsed)) }, ...rest],
            },
          };
          return new Response(JSON.stringify(updated), { status: response.status, headers });
        }
      }
    }
    return new Response(text, { status: response.status, headers: response.headers });
  };
}

function wrapSkipAttachmentSha256(inner: HttpHandler, base: string): WebHandler {
  return wrapHttp(inner, async (request, next) => {
    if (request.method !== "POST" || new URL(request.url).pathname !== `${base}/attachments` || !request.headers.has("X-Attachment-Sha256")) {
      return next(request);
    }
    const bytes = new Uint8Array(await request.arrayBuffer());
    const headers = new Headers(request.headers);
    headers.delete("X-Attachment-Sha256");
    return forwardWithBody(next, request, bytes, headers);
  });
}

function httpForFault(fault: Fault, base: string): WebHandler {
  const attachments = { store: memoryAttachmentStore(), maximumBytes: 1_048_576 };
  const allowedOrigins = fault === "cors-missing-origin" ? [ALLOWED_ORIGIN] : [];
  if (fault === "trust-content-length") {
    const shared = faultOptions(fault);
    const strict = httpHandler(fixture, { allowedOrigins, base, attachments, ...shared });
    const permissive = httpHandler(fixture, { allowedOrigins, base, attachments, maximumBytes: 10 * 1024 * 1024, ...shared });
    return wrapHttp(strict, (request, next) => (request.headers.has("content-length") ? next(request) : permissive(request)));
  }
  const starts = new Starts();
  const shared = fault === "cancel-other-call" ? options(new Holds(), new Watchers(), starts) : faultOptions(fault, { starts });
  const inner = httpHandler(fixture, { allowedOrigins, base, attachments, ...shared });
  if (fault === "cancel-other-call") {
    const wrapped = wrapCancelOtherHold(inner, (request) => new URL(request.url).pathname === `${base}/capabilities/fixture.hold`);
    const ws = httpWebSocketOf(inner);
    if (ws !== undefined) attachHttpWebSocket(wrapped, ws);
    return wrapped;
  }
  if (fault === "end-call-twice") return wrapEndCallTwice(inner, base);
  if (fault === "occurrence-after-end") return wrapOccurrenceAfterEnd(inner, base);
  if (fault === "run-before-validate") return wrapRunBeforeValidateHttp(inner, base, starts);
  if (fault === "cors-missing-origin") return wrapHttp(inner, async (request, next) => stripOriginHeader(await next(request)));
  if (fault === "guard-drops-retry-after") return wrapGuardDropsRetryAfterHttp(inner, base);
  if (fault === "skip-attachment-sha256") return wrapSkipAttachmentSha256(inner, base);
  return inner;
}

function mcpForFault(fault: Fault): { readonly handler: WebHandler; readonly close: () => Promise<void> } {
  const attachments = { store: memoryAttachmentStore() };
  const allowedOrigins = fault === "cors-missing-origin" ? [ALLOWED_ORIGIN] : [];
  if (fault === "trust-content-length") {
    const shared = faultOptions(fault);
    const strict: McpHandler = mcpHandler(fixture, { name: "fixture", version: "0.0.0", allowedOrigins, attachments, ...shared });
    const permissive: McpHandler = mcpHandler(fixture, { name: "fixture", version: "0.0.0", allowedOrigins, attachments, maximumBytes: 10 * 1024 * 1024, ...shared });
    const handler: WebHandler = (request) => (request.headers.has("content-length") ? strict(request) : permissive(request));
    return { handler, close: async () => void (await Promise.all([strict.close(), permissive.close()])) };
  }
  const starts = new Starts();
  const shared = fault === "cancel-other-call" ? options(new Holds(), new Watchers(), starts) : faultOptions(fault, { starts });
  const inner: McpHandler = mcpHandler(fixture, {
    name: "fixture",
    version: "0.0.0",
    allowedOrigins,
    attachments,
    ...(fault === "wrong-default-heartbeat" ? { heartbeatMs: KEEPALIVE_MS + 1000 } : {}),
    ...shared,
  });
  let handler: WebHandler = inner;
  if (fault === "cancel-other-call") {
    handler = wrapCancelOtherHold(
      inner,
      (_request, parsed) => isObject(parsed) && parsed.method === "tools/call" && isObject(parsed.params) && parsed.params.name === "fixture.hold",
    );
  } else if (fault === "wrong-heartbeat-grant") {
    handler = wrapWrongHeartbeatGrant(inner);
  } else if (fault === "run-before-validate") {
    handler = wrapRunBeforeValidateMcp(inner, starts);
  } else if (fault === "cors-missing-origin") {
    handler = async (request) => stripOriginHeader(await inner(request));
  } else if (fault === "guard-drops-retry-after") {
    handler = wrapGuardDropsRetryAfterMcp(inner);
  } else if (fault === "skip-mcp-name-poll") {
    handler = wrapRewriteMcpHeaders(
      inner,
      (request) => request.headers.get("Mcp-Method") === "events/poll",
      (parsed, headers) => {
        if (parsed.method === "events/poll" && isObject(parsed.params) && typeof parsed.params.name === "string") {
          headers.set("Mcp-Name", encodeMcpHeaderValue(parsed.params.name));
        }
      },
    );
  } else if (fault === "skip-integer-mcp-param") {
    handler = wrapRewriteMcpHeaders(
      inner,
      (request) => request.headers.get("Mcp-Method") === "tools/call" && request.headers.get("Mcp-Name") === "fixture.pages",
      (parsed, headers) => {
        if (parsed.method === "tools/call" && isObject(parsed.params) && parsed.params.name === "fixture.pages" && isObject(parsed.params.arguments)) {
          const count = parsed.params.arguments.count;
          if (typeof count === "number" && Number.isSafeInteger(count)) {
            headers.set("Mcp-Param-Count", String(count));
          }
        }
      },
    );
  }
  return { handler, close: () => inner.close() };
}

async function startAbruptStopServer(): Promise<StoppableServer> {
  const shared = options();
  const attachments = { store: memoryAttachmentStore(), maximumBytes: 1_048_576 };
  const mcp = mcpHandler(fixture, { name: "fixture", version: "0.0.0", allowedOrigins: [], attachments, ...shared });
  const http = httpHandler(fixture, { allowedOrigins: [], base: "/api", attachments, ...shared });
  const routes: Record<string, WebHandler> = { "/mcp": mcp, "/api": http };
  const prefixes = Object.keys(routes).sort((a, b) => b.length - a.length);
  const route = (pathname: string) => {
    const prefix = prefixes.find((candidate) => candidate === "/" || pathname === candidate || pathname.startsWith(`${candidate}/`));
    return prefix === undefined ? undefined : routes[prefix];
  };
  const neverClosing = new AbortController();
  const server = createServer({ keepAliveTimeout: 0 }, (incoming: IncomingMessage, outgoing: ServerResponse) => {
    void (async () => {
      const url = new URL(incoming.url ?? "/", `http://${incoming.headers.host ?? "127.0.0.1"}`);
      const handler = route(url.pathname);
      if (handler === undefined) {
        outgoing.writeHead(404).end();
        return;
      }
      const abort = new AbortController();
      outgoing.on("close", () => {
        if (!outgoing.writableFinished) abort.abort();
      });
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
        else if (value !== undefined) headers.set(name, value);
      }
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) {
        if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
      }
      const body = incoming.method !== "GET" && incoming.method !== "HEAD" ? Buffer.concat(chunks) : undefined;
      const response = await handler(new Request(url, { method: incoming.method ?? "GET", headers, ...(body === undefined ? {} : { body }), signal: abort.signal }));
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body === null) {
        outgoing.end();
        return;
      }
      outgoing.flushHeaders();
      const reader = response.body.getReader();
      abort.signal.addEventListener("abort", () => void reader.cancel().catch(() => undefined), { once: true });
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) outgoing.write(chunk.value);
      outgoing.end();
    })().catch(() => {
      if (!outgoing.headersSent) outgoing.writeHead(500);
      outgoing.end();
    });
  });
  const sockets = new Set<Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  attachNodeWebSockets(server, route, neverClosing.signal);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    http: `${baseUrl}/api`,
    mcp: `${baseUrl}/mcp`,
    stop: async () => {
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await mcp.close();
    },
  };
}

function leakingRequestContextOptions() {
  const counts = { acquired: 0, released: 0 };
  const createContext = (request: Request): RequestContext | Refusal => {
    if (request.headers.get("Authorization") !== `Bearer ${CONTEXT_TOKEN}`) {
      return refuse(401, "Give a valid token.", { "WWW-Authenticate": "Bearer" });
    }
    counts.acquired += 1;
    return { caller: CONTEXT_CALLER, contextCounts: counts };
  };
  return { createContext, toJsonSchema, onDefect: () => undefined };
}

function wrapRefuseWebhookRenewalAtLimit(inner: WebHandler, maxSubscriptions: number): WebHandler {
  const activeByPrincipal = new Map<string, Map<string, number>>();
  const activeOf = (principal: string): Map<string, number> => {
    let entries = activeByPrincipal.get(principal);
    if (entries === undefined) {
      entries = new Map<string, number>();
      activeByPrincipal.set(principal, entries);
    }
    const now = Date.now();
    for (const [key, expiresAt] of entries) {
      if (now >= expiresAt) entries.delete(key);
    }
    return entries;
  };
  return async (request) => {
    if (request.method !== "POST" || request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json") !== true) {
      return inner(request);
    }
    const principal = principalOf(request);
    if (principal === undefined) return inner(request);
    const bytes = new Uint8Array(await request.arrayBuffer());
    const parsed = parseJsonBody(new TextDecoder().decode(bytes));
    if (!isObject(parsed) || !isObject(parsed.params)) return forwardWithBody(inner, request, bytes);
    const method = parsed.method;
    const name = parsed.params.name;
    const delivery = parsed.params.delivery;
    const hookUrl = isObject(delivery) && typeof delivery.url === "string" ? delivery.url : undefined;
    if ((method !== "events/subscribe" && method !== "events/unsubscribe") || typeof name !== "string" || hookUrl === undefined) {
      return forwardWithBody(inner, request, bytes);
    }
    const subKey = canonicalJson([principal, hookUrl, name, parsed.params.arguments ?? {}]);
    const active = activeOf(principal);
    if (method === "events/subscribe" && active.has(subKey) && active.size >= maxSubscriptions) {
      return Response.json(
        {
          jsonrpc: "2.0",
          id: parsed.id ?? null,
          error: {
            code: -32025,
            message: "Too many webhook subscriptions.",
            data: { limit: "subscriptions", max: maxSubscriptions },
          },
        },
        { status: 200 },
      );
    }
    const response = await forwardWithBody(inner, request, bytes);
    if (method === "events/unsubscribe") {
      active.delete(subKey);
      return response;
    }
    if (response.status === 200 && response.headers.get("Content-Type")?.toLowerCase().startsWith("application/json") === true) {
      const responseText = await response.text();
      const body = parseJsonBody(responseText);
      const refreshBefore = memberOf(memberOf(body, "result"), "refreshBefore");
      if (typeof refreshBefore === "string") {
        const parsedTime = Date.parse(refreshBefore);
        if (!Number.isNaN(parsedTime)) active.set(subKey, parsedTime);
      }
      return new Response(responseText, { status: response.status, headers: response.headers });
    }
    return response;
  };
}

export interface BrokenFixture {
  mcpUrl(fault: Fault): string;
  mcpTextOnlyUrl(fault: Fault): string;
  pollLeaseUrl(fault: Fault): string;
  readonly pollLeaseMs: number;
  webhookUrl(fault: Fault): string;
  readonly webhookCertificate: { readonly cert: string; readonly key: string };
  httpUrl(fault: Fault): string;
  contextHttpUrl(fault: Fault): string;
  contextMcpUrl(fault: Fault): string;
  cliArgs(fault: Fault): readonly string[];
  forwardedCliArgs(fault: Fault): readonly string[];
  cliBlockingArgs(fault: Fault): readonly string[];
  mcpStdioArgs(fault: Fault): readonly string[];
  mcpStdioTextOnlyArgs(fault: Fault): readonly string[];
  languageArgs(fault: Fault): readonly string[];
  webmcp(fault: Fault): WebMcpInstall;
  serverStop(fault: Fault): () => Promise<StoppableServer>;
  close(): Promise<void>;
}

export async function startBrokenFixture(): Promise<BrokenFixture> {
  const routes: Record<string, WebHandler> = {};
  const closers: (() => Promise<void>)[] = [];

  for (const fault of FAULTS) {
    const mcp = mcpForFault(fault);
    routes[`/f/${fault}/mcp`] = mcp.handler;
    closers.push(mcp.close);
    const apiBase = `/f/${fault}/api`;
    routes[apiBase] = httpForFault(fault, apiBase);
  }

  const textOnlyBroken = mcpHandler(fixture, { name: "fixture", version: "0.0.0", allowedOrigins: [], ...options(), textOnly: false });
  routes["/f/text-only-keeps-schema/mcp-text-only"] = textOnlyBroken;
  closers.push(() => textOnlyBroken.close());

  const contextApiBase = "/f/context-no-release/context-api";
  routes[contextApiBase] = httpHandler(contextFixture, { allowedOrigins: [], base: contextApiBase, ...leakingRequestContextOptions() });
  const contextMcpBroken = mcpHandler(contextFixture, { name: "fixture", version: "0.0.0", allowedOrigins: [], ...leakingRequestContextOptions() });
  routes["/f/context-no-release/context-mcp"] = contextMcpBroken;
  closers.push(() => contextMcpBroken.close());

  const pollLeaseBroken = mcpHandler(fixture, {
    name: "fixture",
    version: "0.0.0",
    allowedOrigins: [],
    ...options(new Holds(), new WatchersThatIgnoreCancellation()),
    poll: { leaseMs: LEASE_FAULT_MS },
  });
  routes["/f/lease-expires-without-cancelling/mcp-lease"] = pollLeaseBroken;
  closers.push(() => pollLeaseBroken.close());

  const webhookCertificate = testCertificate();
  const webhookInner = mcpHandler(fixture, {
    name: "fixture",
    version: "0.0.0",
    allowedOrigins: [],
    attachments: { store: memoryAttachmentStore() },
    ...options(),
    principal: principalOf,
    webhooks: webhookDelivery({
      allowPrivateNetworks: true,
      ca: webhookCertificate.cert,
      retryDelayMs: () => 50,
      ...WEBHOOK_LIMITS,
    }),
  });
  routes["/f/webhook-refuses-renewal-at-limit/mcp-webhook"] = wrapRefuseWebhookRenewalAtLimit(webhookInner, WEBHOOK_LIMITS.maxSubscriptions);
  closers.push(() => webhookInner.close());

  const served = await serve(routes);

  return {
    mcpUrl: (fault) => `${served.url}/f/${fault}/mcp`,
    mcpTextOnlyUrl: (fault) => `${served.url}/f/${fault}/mcp-text-only`,
    pollLeaseUrl: (fault) => `${served.url}/f/${fault}/mcp-lease`,
    pollLeaseMs: LEASE_FAULT_MS,
    webhookUrl: (fault) => `${served.url}/f/${fault}/mcp-webhook`,
    webhookCertificate,
    httpUrl: (fault) => `${served.url}/f/${fault}/api`,
    contextHttpUrl: (fault) => `${served.url}/f/${fault}/context-api`,
    contextMcpUrl: (fault) => `${served.url}/f/${fault}/context-mcp`,
    cliArgs: (fault) => [process.execPath, bundledProgram("test/broken-fixture-program.ts"), "cli", fault],
    forwardedCliArgs: (fault) => [process.execPath, bundledProgram("test/broken-fixture-program.ts"), "cli-forwarded", fault],
    cliBlockingArgs: (fault) => [process.execPath, bundledProgram("test/broken-fixture-program.ts"), "cli-blocking", fault],
    mcpStdioArgs: (fault) => [process.execPath, bundledProgram("test/broken-fixture-program.ts"), "mcp-stdio", fault],
    mcpStdioTextOnlyArgs: (fault) => [process.execPath, bundledProgram("test/broken-fixture-program.ts"), "mcp-stdio-text-only", fault],
    languageArgs: (fault) => [process.execPath, bundledProgram("test/broken-fixture-program.ts"), "language", fault],
    webmcp: (fault) => (modelContext) => {
      const starts = new Starts();
      const session = createSession(fixture, { target: "app", ...faultOptions(fault, { starts }) });
      const wrappedHost =
        fault === "run-before-validate"
          ? {
              registerTool(tool: Parameters<typeof modelContext.registerTool>[0], registerOptions: Parameters<typeof modelContext.registerTool>[1]) {
                if (tool.name !== "fixture.echo") return modelContext.registerTool(tool, registerOptions);
                return modelContext.registerTool(
                  {
                    ...tool,
                    execute: (input, execOptions) => {
                      if (!isObject(input) || typeof input.text !== "string") starts.echo += 1;
                      return tool.execute(input, execOptions);
                    },
                  },
                  registerOptions,
                );
              },
            }
          : fault === "webmcp-rejects-call-failure"
            ? {
                registerTool(tool: Parameters<typeof modelContext.registerTool>[0], registerOptions: Parameters<typeof modelContext.registerTool>[1]) {
                  return modelContext.registerTool(
                    {
                      ...tool,
                      execute: async (input, execOptions) => {
                        const result = await tool.execute(input, execOptions);
                        if (isObject(result) && typeof result.kind === "string" && !("ok" in result)) {
                          throw new Error(typeof result.message === "string" ? result.message : result.kind);
                        }
                        return result;
                      },
                    },
                    registerOptions,
                  );
                },
              }
            : fault === "guard-drops-retry-after"
              ? {
                  registerTool(tool: Parameters<typeof modelContext.registerTool>[0], registerOptions: Parameters<typeof modelContext.registerTool>[1]) {
                    if (tool.name !== "fixture.guard") return modelContext.registerTool(tool, registerOptions);
                    return modelContext.registerTool(
                      {
                        ...tool,
                        execute: async (input, execOptions) => stripRetryAfterFromObject(await tool.execute(input, execOptions)),
                      },
                      registerOptions,
                    );
                  },
                }
              : modelContext;
      const installation = installWebMcp(session, { host: wrappedHost });
      if (installation === undefined) throw new Error("installWebMcp returned undefined");
      return async () => {
        await installation.dispose();
        await session.dispose();
      };
    },
    serverStop: (fault) => {
      if (fault === "abrupt-server-stop") return startAbruptStopServer;
      throw new Error(`No serverStop implementation for fault ${fault}`);
    },
    close: async () => {
      await served.close();
      await Promise.all(closers.map((close) => close()));
    },
  };
}
