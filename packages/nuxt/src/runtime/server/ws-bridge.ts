import type { AcidCatHttpWebSocket, AcidCatServerHttpHandler } from "./define";
import { missingHttpSurfaceResponse } from "./define";

export interface CrossWsUpgradeRequestLike {
  readonly url: string;
  readonly headers: Headers;
  readonly context?: Record<string, unknown> | undefined;
}

export interface CrossWsPeerLike {
  readonly request: CrossWsUpgradeRequestLike;
  readonly context: Record<string, unknown>;
  send(data: unknown, options?: { compress?: boolean }): number | void | undefined;
  close(code?: number, reason?: string): void;
}

export interface CrossWsMessageLike {
  readonly rawData: unknown;
  uint8Array(): Uint8Array;
}

export interface CrossWsCloseDetailsLike {
  readonly code?: number | undefined;
  readonly reason?: string | undefined;
}

export interface CrossWsHooks {
  upgrade(request: CrossWsUpgradeRequestLike): Response | ResponseInit | void;
  open(peer: CrossWsPeerLike): void;
  message(peer: CrossWsPeerLike, message: CrossWsMessageLike): void;
  close(peer: CrossWsPeerLike, details: CrossWsCloseDetailsLike): void;
  error(peer: CrossWsPeerLike): void;
}

interface RawNodeWs {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "message", listener: (raw: unknown, isBinary: boolean) => void): void;
  on(event: "close", listener: (code: unknown, reason: unknown) => void): void;
  on(event: "error", listener: () => void): void;
}

interface HookPeerBridge {
  readonly socket: AcidCatHttpWebSocket;
  emitMessage(data: unknown): void;
  emitClose(code: number, reason: string): void;
  emitError(): void;
}

const CROSSWS_HOOKS_SYMBOL = Symbol.for("crossws.hooks");
const UPGRADE_REQUEST_KEY = Symbol.for("acidcat.ws.upgradeRequest");
const decoder = new TextDecoder();

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isRawNodeWs(value: unknown): value is RawNodeWs {
  return (
    isObjectRecord(value) &&
    typeof Reflect.get(value, "on") === "function" &&
    typeof Reflect.get(value, "send") === "function" &&
    typeof Reflect.get(value, "close") === "function"
  );
}

function appendRecordHeaders(target: Headers, source: Record<string, unknown>): void {
  for (const [key, rawValue] of Object.entries(source)) {
    if (typeof rawValue === "string") {
      target.append(key, rawValue);
    } else if (Array.isArray(rawValue)) {
      for (const item of rawValue) {
        if (typeof item === "string") target.append(key, item);
      }
    }
  }
}

function copyHeaders(source: unknown): Headers {
  const headers = new Headers();
  if (source instanceof Headers) {
    source.forEach((value, key) => {
      headers.append(key, value);
    });
    return headers;
  }
  if (isObjectRecord(source)) {
    appendRecordHeaders(headers, source);
  }
  return headers;
}

function rawNodeReqOf(rawRequest: unknown): Record<string, unknown> | undefined {
  if (!isObjectRecord(rawRequest)) return undefined;
  const candidate: unknown = Reflect.get(rawRequest, "_req");
  return isObjectRecord(candidate) ? candidate : undefined;
}

function rawNodeHeadersOf(rawRequest: unknown): Record<string, unknown> | undefined {
  const nodeReq = rawNodeReqOf(rawRequest);
  if (nodeReq === undefined) return undefined;
  const headers: unknown = Reflect.get(nodeReq, "headers");
  return isObjectRecord(headers) ? headers : undefined;
}

export function rebuildUpgradeRequest(rawRequest: unknown): Request {
  if (rawRequest instanceof Request) {
    return new Request(rawRequest.url, {
      method: rawRequest.method,
      headers: copyHeaders(rawRequest.headers),
    });
  }
  const nodeReq = rawNodeReqOf(rawRequest);
  const rawHeaders: unknown = isObjectRecord(rawRequest) ? Reflect.get(rawRequest, "headers") : undefined;
  const headers = rawHeaders !== undefined ? copyHeaders(rawHeaders) : copyHeaders(nodeReq === undefined ? undefined : Reflect.get(nodeReq, "headers"));

  const rawMethod: unknown =
    (isObjectRecord(rawRequest) ? Reflect.get(rawRequest, "method") : undefined) ??
    (nodeReq === undefined ? undefined : Reflect.get(nodeReq, "method"));
  const method = typeof rawMethod === "string" && rawMethod.trim() !== "" ? rawMethod.trim().toUpperCase() : "GET";

  const rawUrl: unknown =
    (isObjectRecord(rawRequest) ? Reflect.get(rawRequest, "url") : undefined) ??
    (nodeReq === undefined ? undefined : Reflect.get(nodeReq, "url"));
  const urlString = typeof rawUrl === "string" && rawUrl.trim() !== "" ? rawUrl : "/events";
  const host = headers.get("host") || "localhost";
  const proto = headers.get("x-forwarded-proto") === "https" ? "https" : "http";
  const absoluteUrl = /^https?:\/\//i.test(urlString) ? urlString : new URL(urlString, `${proto}://${host}`).toString();

  return new Request(absoluteUrl, { method, headers });
}

function concatUint8Arrays(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function toBytes(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw)) {
    const chunks: Uint8Array[] = [];
    for (const part of raw) {
      if (part instanceof Uint8Array) chunks.push(part);
      else if (part instanceof ArrayBuffer) chunks.push(new Uint8Array(part));
    }
    return concatUint8Arrays(chunks);
  }
  if (typeof raw === "string") return new TextEncoder().encode(raw);
  return new Uint8Array(0);
}

function decodeNodeMessage(raw: unknown, isBinary: boolean): unknown {
  if (isBinary) return toBytes(raw);
  if (typeof raw === "string") return raw;
  return decoder.decode(toBytes(raw));
}

function decodeCloseReason(reason: unknown): string {
  if (typeof reason === "string") return reason;
  if (reason instanceof Uint8Array) return decoder.decode(reason);
  if (reason instanceof ArrayBuffer) return decoder.decode(new Uint8Array(reason));
  return "";
}

type WebSocketListenerArgs =
  | readonly ["message", (event: { readonly data: unknown }) => void]
  | readonly ["close", (event: { readonly code: number; readonly reason: string }) => void]
  | readonly ["error", () => void];

function wrapRawNodeWs(rawWs: RawNodeWs): AcidCatHttpWebSocket {
  return {
    send(data) {
      rawWs.send(data);
    },
    close(code, reason) {
      rawWs.close(code, reason);
    },
    addEventListener(...args: WebSocketListenerArgs) {
      if (args[0] === "message") {
        const onMessage = args[1];
        rawWs.on("message", (raw, isBinary) => {
          onMessage({ data: decodeNodeMessage(raw, isBinary) });
        });
      } else if (args[0] === "close") {
        const onClose = args[1];
        rawWs.on("close", (code, reason) => {
          onClose({ code: typeof code === "number" ? code : 1000, reason: decodeCloseReason(reason) });
        });
      } else {
        const onError = args[1];
        rawWs.on("error", () => {
          onError();
        });
      }
    },
  };
}

function createHookPeerBridge(peer: CrossWsPeerLike): HookPeerBridge {
  const messageListeners = new Set<(event: { readonly data: unknown }) => void>();
  const closeListeners = new Set<(event: { readonly code: number; readonly reason: string }) => void>();
  const errorListeners = new Set<() => void>();

  const socket: AcidCatHttpWebSocket = {
    send(data) {
      peer.send(data);
    },
    close(code, reason) {
      peer.close(code, reason);
    },
    addEventListener(...args: WebSocketListenerArgs) {
      if (args[0] === "message") {
        messageListeners.add(args[1]);
      } else if (args[0] === "close") {
        closeListeners.add(args[1]);
      } else {
        errorListeners.add(args[1]);
      }
    },
  };

  return {
    socket,
    emitMessage(data) {
      for (const listener of messageListeners) listener({ data });
    },
    emitClose(code, reason) {
      for (const listener of closeListeners) listener({ code, reason });
    },
    emitError() {
      for (const listener of errorListeners) listener();
    },
  };
}

function rawNodeWsFromPeer(peer: CrossWsPeerLike): RawNodeWs | undefined {
  const internal: unknown = Reflect.get(peer, "_internal");
  if (!isObjectRecord(internal)) return undefined;
  const ws: unknown = Reflect.get(internal, "ws");
  return isRawNodeWs(ws) ? ws : undefined;
}

function stashUpgradeRequest(rawRequest: CrossWsUpgradeRequestLike, request: Request): void {
  const context = rawRequest.context;
  if (isObjectRecord(context)) {
    Reflect.set(context, UPGRADE_REQUEST_KEY, request);
  }
}

function readStashedUpgradeRequest(peer: CrossWsPeerLike): Request {
  const stashed: unknown = isObjectRecord(peer.context) ? Reflect.get(peer.context, UPGRADE_REQUEST_KEY) : undefined;
  return stashed instanceof Request ? stashed : rebuildUpgradeRequest(peer.request);
}

export function createCrossWsHooks(
  getHandler: () => AcidCatServerHttpHandler | undefined,
  options: { readonly nitroVersion: 2 | 3 },
): CrossWsHooks {
  const bridges = new WeakMap<object, HookPeerBridge>();

  return {
    upgrade(rawRequest) {
      const handler = getHandler();
      if (handler === undefined) return missingHttpSurfaceResponse();
      if (handler.screenWebSocket === undefined || handler.webSocket === undefined) {
        return new Response(null, { status: 426, headers: { upgrade: "websocket", "cache-control": "no-store" } });
      }
      const request = rebuildUpgradeRequest(rawRequest);
      const screened = handler.screenWebSocket(request);
      if (screened instanceof Response) return screened;

      stashUpgradeRequest(rawRequest, request);

      // crossws@0.3.5 on Node does not set ws's handleProtocols, so ws emits Sec-WebSocket-Protocol from nodeReq.headers.
      if (options.nitroVersion === 2) {
        const nodeHeaders = rawNodeHeadersOf(rawRequest);
        if (nodeHeaders !== undefined) {
          if (screened.subprotocol === undefined) {
            Reflect.deleteProperty(nodeHeaders, "sec-websocket-protocol");
          } else {
            nodeHeaders["sec-websocket-protocol"] = screened.subprotocol;
          }
          return undefined;
        }
      }

      if (screened.subprotocol === undefined) return undefined;
      return { headers: { "sec-websocket-protocol": screened.subprotocol } };
    },
    open(peer) {
      const handler = getHandler();
      if (handler?.webSocket === undefined) {
        peer.close(1011, "HTTP handler unavailable.");
        return;
      }
      const request = readStashedUpgradeRequest(peer);
      // crossws@0.3.5 Node adapter drops ws's isBinary flag; bind directly to the ws socket when present.
      const rawNodeWs = options.nitroVersion === 2 ? rawNodeWsFromPeer(peer) : undefined;
      if (rawNodeWs !== undefined) {
        void handler.webSocket(request, wrapRawNodeWs(rawNodeWs)).catch(() => {
          rawNodeWs.close(1011, "Internal error.");
        });
        return;
      }
      const bridge = createHookPeerBridge(peer);
      bridges.set(peer, bridge);
      void handler.webSocket(request, bridge.socket).catch(() => {
        peer.close(1011, "Internal error.");
      });
    },
    message(peer, message) {
      const bridge = bridges.get(peer);
      if (bridge === undefined) return;
      const data = typeof message.rawData === "string" ? message.rawData : message.uint8Array();
      bridge.emitMessage(data);
    },
    close(peer, details) {
      const bridge = bridges.get(peer);
      if (bridge === undefined) return;
      bridges.delete(peer);
      bridge.emitClose(details.code ?? 1000, details.reason ?? "");
    },
    error(peer) {
      const bridge = bridges.get(peer);
      if (bridge === undefined) return;
      bridges.delete(peer);
      bridge.emitError();
    },
  };
}

export function attachCrossWsHooks(request: Request, hooks: CrossWsHooks): Response {
  const context: unknown = Reflect.get(request, "context");
  if (isObjectRecord(context)) {
    Reflect.set(context, CROSSWS_HOOKS_SYMBOL, hooks);
  }
  Reflect.set(request, CROSSWS_HOOKS_SYMBOL, hooks);
  return Object.assign(new Response("WebSocket upgrade is required.", { status: 426 }), { crossws: hooks });
}
