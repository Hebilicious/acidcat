import { callFailure, httpWsSubprotocol } from "@acid-cat/spec-ts";

import { jsonResponse, pathUnder } from "./remote.ts";

/** Minimal WebSocket connection interface compatible with Node `ws`, browsers, Deno, Bun, and Cloudflare Workers. */
export interface HttpWebSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event: { readonly code: number; readonly reason: string }) => void): void;
  addEventListener(type: "error", listener: () => void): void;
}

export interface ScreenedWsUpgrade {
  readonly subprotocol?: string | undefined;
  readonly maximumBytes: number;
}

export interface HttpWebSocketHandler {
  readonly screenUpgrade: (request: Request) => Response | ScreenedWsUpgrade;
  readonly serve: (request: Request, socket: HttpWebSocket) => Promise<void>;
}

const webSocketHandlers = new WeakMap<object, HttpWebSocketHandler>();

export function registerHttpWebSocket(handler: object, ws: HttpWebSocketHandler): void {
  webSocketHandlers.set(handler, ws);
}

export const httpWebSocketOf = (handler: object): HttpWebSocketHandler | undefined => webSocketHandlers.get(handler);

export interface WsUpgradeOptions {
  readonly base?: string | undefined;
  readonly allowedOrigins?: readonly string[] | undefined;
  readonly maximumBytes?: number | undefined;
}

export function screenHttpWsUpgrade(request: Request, options: WsUpgradeOptions): Response | ScreenedWsUpgrade {
  if (request.method !== "GET") {
    return new Response(null, { status: 405, headers: { Allow: "GET, POST", "Cache-Control": "no-store" } });
  }
  const origin = request.headers.get("Origin");
  if (origin !== null && !(options.allowedOrigins ?? []).includes(origin)) {
    return new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const url = new URL(request.url);
  if (pathUnder(url.pathname, options.base ?? "") !== "/events") {
    return jsonResponse(404, callFailure("unknown-capability", "There is no such route."));
  }
  const upgrade = (request.headers.get("Upgrade") ?? "").trim().toLowerCase();
  const key = (request.headers.get("Sec-WebSocket-Key") ?? "").trim();
  const version = (request.headers.get("Sec-WebSocket-Version") ?? "").trim();
  if (upgrade !== "websocket" || key === "" || version !== "13") {
    return new Response(null, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  return {
    subprotocol: httpWsSubprotocol(request.headers.get("Sec-WebSocket-Protocol")),
    maximumBytes: options.maximumBytes ?? 1_048_576,
  };
}

/** Convert an `http:` or `https:` base URL to its `ws:` or `wss:` WebSocket events URL (`{base}/events`). */
export function httpWebSocketUrl(base: string): string {
  const url = new URL(`${base}/events`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

export function textFrameOf(data: unknown): { readonly text: string; readonly bytes: number } | undefined {
  if (typeof data !== "string") return undefined;
  return { text: data, bytes: new TextEncoder().encode(data).byteLength };
}

interface CloudflareWebSocket extends HttpWebSocket {
  accept(): void;
}

interface CloudflareWebSocketPairConstructor {
  new (): { readonly 0: unknown; readonly 1: CloudflareWebSocket };
}

function isCloudflareWebSocket(value: unknown): value is CloudflareWebSocket {
  return (
    typeof value === "object" &&
    value !== null &&
    "accept" in value &&
    typeof value.accept === "function" &&
    "send" in value &&
    typeof value.send === "function" &&
    "close" in value &&
    typeof value.close === "function" &&
    "addEventListener" in value &&
    typeof value.addEventListener === "function"
  );
}

function cloudflareWebSocketPair(): CloudflareWebSocketPairConstructor | undefined {
  if (!("WebSocketPair" in globalThis)) return undefined;
  const candidate: unknown = Reflect.get(globalThis, "WebSocketPair");
  if (typeof candidate !== "function") return undefined;
  return isWebSocketPairConstructor(candidate) ? candidate : undefined;
}

function isWebSocketPairConstructor(value: unknown): value is CloudflareWebSocketPairConstructor {
  return typeof value === "function";
}

function cloudflareResponse(client: unknown, subprotocol: string | undefined): Response {
  const headers = subprotocol === undefined ? undefined : { "Sec-WebSocket-Protocol": subprotocol };
  const init: ResponseInit & { readonly webSocket?: unknown } = { status: 101, ...(headers === undefined ? {} : { headers }), webSocket: client };
  return new Response(null, init);
}

/** Upgrade a WebSocket request on runtimes that expose Cloudflare Workers' `WebSocketPair`, or return `undefined`. */
export function tryCloudflareWebSocketPair(
  request: Request,
  screened: ScreenedWsUpgrade,
  serve: (request: Request, socket: HttpWebSocket) => Promise<void>,
): Response | undefined {
  const Pair = cloudflareWebSocketPair();
  if (Pair === undefined) return undefined;
  const pair: unknown = new Pair();
  if (typeof pair !== "object" || pair === null || !(0 in pair) || !(1 in pair)) return undefined;
  const client: unknown = Reflect.get(pair, 0);
  const server: unknown = Reflect.get(pair, 1);
  if (!isCloudflareWebSocket(server)) return undefined;
  server.accept();
  void serve(request, server);
  return cloudflareResponse(client, screened.subprotocol);
}
