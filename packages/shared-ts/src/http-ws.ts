import {
  callFailure,
  HTTP_WS_CLOSE_CODES,
  HTTP_WS_INIT_TIMEOUT_MS,
  httpWsCloseCode,
  httpWsCloseReason,
  httpWsServerMessage,
  httpWsSubprotocol,
  isAllowedOrigin,
  KEEPALIVE_MS,
  mergeHttpWsHeaders,
  parseHttpWsClientMessage,
} from "@acid-cat/spec-ts";
import type { AllowedOrigins, CallFailure, Occurrence } from "@acid-cat/spec-ts";

import { jsonResponse, pathUnder } from "./remote.ts";
import { closingSignal } from "./server-closing.ts";

/** Minimal WebSocket connection interface compatible with Node `ws`, browsers, Deno, Bun, and Cloudflare Workers. */
export interface HttpWebSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event: { readonly code: number; readonly reason: string }) => void): void;
  addEventListener(type: "error", listener: () => void): void;
}

export interface HttpWebSocketUpgrade {
  readonly subprotocol?: string | undefined;
  readonly maximumBytes: number;
}

export interface HttpWebSocketHandler {
  readonly screenWebSocket: (request: Request) => Response | HttpWebSocketUpgrade;
  readonly webSocket: (request: Request, socket: HttpWebSocket) => Promise<void>;
}

const isHttpWebSocketHandler = (value: unknown): value is HttpWebSocketHandler =>
  (typeof value === "function" || (typeof value === "object" && value !== null)) &&
  typeof Reflect.get(value, "screenWebSocket") === "function" &&
  typeof Reflect.get(value, "webSocket") === "function";

export const httpWebSocketOf = (handler: object): HttpWebSocketHandler | undefined =>
  isHttpWebSocketHandler(handler) ? handler : undefined;

export interface WsUpgradeOptions {
  readonly base?: string | undefined;
  readonly allowedOrigins?: AllowedOrigins | undefined;
  readonly maximumBytes?: number | undefined;
}

export function screenHttpWsUpgrade(request: Request, options: WsUpgradeOptions): Response | HttpWebSocketUpgrade {
  if (request.method !== "GET") return new Response(null, { status: 405, headers: { Allow: "GET, POST", "Cache-Control": "no-store" } });
  const origin = request.headers.get("Origin");
  if (origin !== null && !isAllowedOrigin(origin, request, options.allowedOrigins ?? [])) return new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } });
  if (pathUnder(new URL(request.url).pathname, options.base ?? "") !== "/events") {
    return jsonResponse(404, callFailure("unknown-capability", "There is no such route."));
  }
  const upgrade = (request.headers.get("Upgrade") ?? "").trim().toLowerCase();
  const key = (request.headers.get("Sec-WebSocket-Key") ?? "").trim();
  const version = (request.headers.get("Sec-WebSocket-Version") ?? "").trim();
  if (upgrade !== "websocket" || key === "" || version !== "13") return new Response(null, { status: 400, headers: { "Cache-Control": "no-store" } });
  return { subprotocol: httpWsSubprotocol(request.headers.get("Sec-WebSocket-Protocol")), maximumBytes: options.maximumBytes ?? 1_048_576 };
}

export function httpWebSocketUrl(base: string): string {
  const url = new URL(`${base}/events`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

export function textFrameOf(data: unknown): { readonly text: string; readonly bytes: number } | undefined {
  return typeof data === "string" ? { text: data, bytes: new TextEncoder().encode(data).byteLength } : undefined;
}

interface CloudflareWebSocket extends HttpWebSocket {
  accept(): void;
}

const isCloudflareWebSocket = (value: unknown): value is CloudflareWebSocket =>
  typeof value === "object" &&
  value !== null &&
  (["accept", "send", "close", "addEventListener"] as const).every((key) => typeof Reflect.get(value, key) === "function");

const isConstructor = (value: unknown): value is new () => unknown => typeof value === "function";

export function tryCloudflareWebSocketPair(
  request: Request,
  screened: HttpWebSocketUpgrade,
  serve: (request: Request, socket: HttpWebSocket) => Promise<void>,
): Response | undefined {
  const Pair: unknown = "WebSocketPair" in globalThis ? Reflect.get(globalThis, "WebSocketPair") : undefined;
  if (!isConstructor(Pair)) return undefined;
  const pair = new Pair();
  if (typeof pair !== "object" || pair === null || !(0 in pair) || !(1 in pair)) return undefined;
  const client: unknown = Reflect.get(pair, 0);
  const server: unknown = Reflect.get(pair, 1);
  if (!isCloudflareWebSocket(server)) return undefined;
  server.accept();
  void serve(request, server);
  const headers = screened.subprotocol === undefined ? undefined : { "Sec-WebSocket-Protocol": screened.subprotocol };
  const init: ResponseInit & { readonly webSocket?: unknown } = { status: 101, ...(headers === undefined ? {} : { headers }), webSocket: client };
  return new Response(null, init);
}

export interface WsServerSink {
  onNext(occurrence: Occurrence): void;
  onComplete(): void;
  onError(failure: CallFailure): void;
}

export interface WsSession {
  subscribe(
    event: string,
    input: unknown,
    resume: { readonly cursor: unknown; readonly maxAgeMs: unknown },
    sink: WsServerSink,
    signal: AbortSignal,
  ): Promise<{ readonly start: () => Promise<void>; readonly cancel: () => void } | CallFailure>;
  close(): Promise<void>;
  release(): Promise<void>;
}

export interface WsSessionBackend {
  open(initRequest: Request): Promise<{ readonly refusal: { readonly status: number; readonly message: string } } | { readonly session: WsSession }>;
}

export interface WsServeSettings {
  readonly maximumBytes?: number | undefined;
  readonly keepaliveMs?: number | undefined;
  readonly connectionInitTimeoutMs?: number | undefined;
  readonly closing?: AbortSignal | undefined;
}

export interface WsHandlerOptions extends WsUpgradeOptions, WsServeSettings {}

export function createHttpWebSocket(
  backend: WsSessionBackend,
  options: WsHandlerOptions,
): {
  readonly handleUpgrade: (request: Request) => Response;
  readonly screenWebSocket: (request: Request) => Response | HttpWebSocketUpgrade;
  readonly serve: (request: Request, socket: HttpWebSocket) => Promise<void>;
} {
  const screenWebSocket = (request: Request) => screenHttpWsUpgrade(request, options);
  const serve = (request: Request, socket: HttpWebSocket) => serveHttpWebSocket(request, socket, backend, options);
  return {
    handleUpgrade(request) {
      const screened = screenWebSocket(request);
      if (screened instanceof Response) return screened;
      return (
        tryCloudflareWebSocketPair(request, screened, serve) ??
        new Response(null, { status: 426, headers: { Upgrade: "websocket", "Cache-Control": "no-store" } })
      );
    },
    screenWebSocket,
    serve,
  };
}

export async function serveHttpWebSocket(
  upgradeRequest: Request,
  socket: HttpWebSocket,
  backend: WsSessionBackend,
  settings: WsServeSettings,
): Promise<void> {
  const maximumBytes = settings.maximumBytes ?? 1_048_576;
  const keepaliveMs = settings.keepaliveMs ?? KEEPALIVE_MS;
  const initTimeoutMs = settings.connectionInitTimeoutMs ?? HTTP_WS_INIT_TIMEOUT_MS;
  const closing = closingSignal(upgradeRequest, settings.closing);

  let phase: "waiting-init" | "initializing" | "ready" | "closed" = "waiting-init";
  const isClosed = (): boolean => phase === "closed";
  let session: WsSession | undefined;
  const active = new Map<string, { readonly cancel: AbortController; readonly done: Promise<void>; stop?: (() => void) | undefined }>();
  let initTimer: ReturnType<typeof setTimeout> | undefined;
  let keepaliveTimer: ReturnType<typeof setTimeout> | undefined;
  let cleaned = false;
  const { promise: finished, resolve: resolveDone } = Promise.withResolvers<void>();

  const clearTimers = () => {
    clearTimeout(initTimer);
    clearTimeout(keepaliveTimer);
    initTimer = keepaliveTimer = undefined;
  };
  const resetKeepalive = () => {
    clearTimeout(keepaliveTimer);
    keepaliveTimer = keepaliveMs > 0 && !isClosed() ? setTimeout(() => send(httpWsServerMessage.ping()), keepaliveMs) : undefined;
  };
  const send = (text: string) => {
    if (isClosed()) return;
    try {
      socket.send(text);
      resetKeepalive();
    } catch {}
  };
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    phase = "closed";
    clearTimers();
    closing?.removeEventListener("abort", onServerClosing);
    const pending = [...active.values()].map((entry) => {
      entry.cancel.abort();
      entry.stop?.();
      return entry.done;
    });
    active.clear();
    if (session !== undefined) await session.close();
    await Promise.allSettled(pending);
    if (session !== undefined) await session.release();
    resolveDone();
  };
  const closeSocket = (code: number, reason?: string) => {
    if (isClosed()) return;
    phase = "closed";
    clearTimers();
    try {
      socket.close(code, reason === undefined ? undefined : httpWsCloseReason(reason));
    } catch {}
    void cleanup();
  };
  const onServerClosing = () => {
    if (isClosed()) return;
    void (async () => {
      if (session !== undefined) await session.close();
      await Promise.allSettled([...active.values()].map((entry) => entry.done));
      closeSocket(HTTP_WS_CLOSE_CODES.normal);
    })();
  };

  if (closing?.aborted === true) {
    closeSocket(HTTP_WS_CLOSE_CODES.normal);
    await finished;
    return;
  }
  closing?.addEventListener("abort", onServerClosing, { once: true });
  if (initTimeoutMs > 0) {
    initTimer = setTimeout(() => {
      if (phase === "waiting-init") closeSocket(HTTP_WS_CLOSE_CODES.initTimeout, "Connection initialisation timeout.");
    }, initTimeoutMs);
  }

  const startSubscription = (id: string, event: string, input: unknown, cursor: unknown, maxAgeMs: unknown) => {
    if (session === undefined || phase !== "ready") return;
    if (active.has(id)) {
      closeSocket(HTTP_WS_CLOSE_CODES.subscriberAlreadyExists, `Subscriber for ${id} already exists.`);
      return;
    }
    const cancel = new AbortController();
    const currentSession = session;
    const releaseId = () => {
      if (active.get(id)?.cancel === cancel) active.delete(id);
    };
    const entry: { readonly cancel: AbortController; done: Promise<void>; stop?: (() => void) | undefined } = { cancel, done: Promise.resolve() };
    entry.done = (async () => {
      try {
        const subscribed = await currentSession.subscribe(
          event,
          input,
          { cursor, maxAgeMs },
          {
            onNext: (occurrence) => !cancel.signal.aborted && !isClosed() && send(httpWsServerMessage.next(id, occurrence)),
            onComplete: () => {
              releaseId();
              if (!cancel.signal.aborted && !isClosed()) send(httpWsServerMessage.complete(id));
            },
            onError: (failure) => {
              releaseId();
              if (!cancel.signal.aborted && !isClosed()) send(httpWsServerMessage.error(id, failure));
            },
          },
          cancel.signal,
        );
        if (cancel.signal.aborted || isClosed()) {
          if (!("kind" in subscribed)) subscribed.cancel();
          return;
        }
        if ("kind" in subscribed) {
          releaseId();
          send(httpWsServerMessage.error(id, subscribed));
          return;
        }
        entry.stop = subscribed.cancel;
        send(httpWsServerMessage.subscribed(id));
        await subscribed.start();
      } finally {
        releaseId();
      }
    })();
    active.set(id, entry);
  };

  socket.addEventListener("message", (event) => {
    if (isClosed()) return;
    const frame = textFrameOf(event.data);
    if (frame === undefined) return closeSocket(HTTP_WS_CLOSE_CODES.badRequest, "Expected a text frame.");
    if (frame.bytes > maximumBytes) return closeSocket(HTTP_WS_CLOSE_CODES.messageTooBig, "The message is too large.");
    const message = parseHttpWsClientMessage(frame.text);
    if (message === undefined) return closeSocket(HTTP_WS_CLOSE_CODES.badRequest, "Invalid message.");
    if (message.type === "ping") return send(httpWsServerMessage.pong());
    if (message.type === "pong") return;
    if (message.type === "connection_init") {
      if (phase !== "waiting-init") return closeSocket(HTTP_WS_CLOSE_CODES.tooManyInits, "Too many initialisation requests.");
      phase = "initializing";
      clearTimeout(initTimer);
      initTimer = undefined;
      void (async () => {
        const initRequest = new Request(upgradeRequest.url, {
          method: "GET",
          headers: mergeHttpWsHeaders(upgradeRequest.headers, message.headers),
          signal: upgradeRequest.signal,
        });
        let opened;
        try {
          opened = await backend.open(initRequest);
        } catch {
          return closeSocket(HTTP_WS_CLOSE_CODES.badRequest, "Initialisation failed.");
        }
        if (phase !== "initializing") {
          if ("session" in opened) {
            await opened.session.close();
            await opened.session.release();
          }
          return;
        }
        if ("refusal" in opened) return closeSocket(httpWsCloseCode(opened.refusal.status), opened.refusal.message);
        session = opened.session;
        if (closing?.aborted === true) {
          await session.close();
          return closeSocket(HTTP_WS_CLOSE_CODES.normal);
        }
        phase = "ready";
        send(httpWsServerMessage.connectionAck());
      })();
      return;
    }
    if (phase !== "ready") return closeSocket(HTTP_WS_CLOSE_CODES.unauthorized, "Unauthorized.");
    if (message.type === "subscribe") return startSubscription(message.id, message.event, message.input, message.cursor, message.maxAgeMs);
    const existing = active.get(message.id);
    if (existing !== undefined) {
      active.delete(message.id);
      existing.cancel.abort();
      existing.stop?.();
    }
  });

  socket.addEventListener("close", () => void cleanup());
  socket.addEventListener("error", () => void cleanup());
  resetKeepalive();
  await finished;
}
