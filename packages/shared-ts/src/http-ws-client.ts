import {
  callFailure,
  HTTP_WS_CLOSE_CODES,
  HTTP_WS_SUBPROTOCOL,
  httpWsClientMessage,
  parseHttpWsServerMessage,
} from "@acid-cat/spec-ts";
import type { CallFailure, Occurrence, Resume } from "@acid-cat/spec-ts";

import { appendHeaderEntries, broken, notAnAnswer } from "./http-client.ts";
import { httpWebSocketUrl } from "./http-ws.ts";

/** Minimal client WebSocket interface compatible with global `WebSocket` (browsers and Node >=24) and `ws`. */
export interface HttpClientWebSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event: { readonly code: number; readonly reason: string }) => void): void;
  addEventListener(type: "error", listener: () => void): void;
}

export type WebSocketFactory = (url: string, protocols: readonly string[]) => HttpClientWebSocket;

export interface HttpWsSubscriptionSink {
  onNext(occurrence: Occurrence): void;
  onComplete(): void;
  onError(failure: CallFailure): void;
}

export type DynamicHeaders =
  | Readonly<Record<string, string>>
  | (() => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>);

export interface HttpWsPoolOptions {
  readonly base: string;
  readonly headers?: DynamicHeaders | undefined;
  readonly webSocket?: WebSocketFactory | undefined;
}

interface ActiveSubscription {
  started: boolean;
  readonly onStart: (failure: CallFailure | undefined) => void;
  readonly sink: HttpWsSubscriptionSink;
}

interface SharedConnection {
  readonly socket: HttpClientWebSocket;
  phase: "connecting" | "ready" | "closed";
  opened: boolean;
  nextId: number;
  pendingOpens: number;
  readonly subscribers: Map<string, ActiveSubscription>;
  readonly ready: Promise<CallFailure | undefined>;
}

const defaultWebSocket: WebSocketFactory = (url, protocols) => new WebSocket(url, [...protocols]);
const isAborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

const markStarted = (sub: ActiveSubscription) => {
  if (sub.started) return;
  sub.started = true;
  sub.onStart(undefined);
};

const failSubscriber = (sub: ActiveSubscription, failure: CallFailure) => {
  if (!sub.started) sub.onStart(failure);
  else sub.sink.onError(failure);
};

const safeClose = (socket: HttpClientWebSocket, code: number, reason?: string) => {
  try {
    socket.close(code, reason);
  } catch {}
};

export class HttpWsPool {
  readonly #base: string;
  readonly #url: string;
  readonly #headers: DynamicHeaders | undefined;
  readonly #createSocket: WebSocketFactory;
  #connection: SharedConnection | undefined;

  constructor(options: HttpWsPoolOptions) {
    this.#base = options.base;
    this.#url = httpWebSocketUrl(options.base);
    this.#headers =
      typeof options.headers === "function"
        ? options.headers
        : options.headers !== undefined && Object.keys(options.headers).length > 0
          ? options.headers
          : undefined;
    this.#createSocket = options.webSocket ?? defaultWebSocket;
  }

  async subscribe(
    event: string,
    input: unknown,
    resume: Resume,
    sink: HttpWsSubscriptionSink,
    signal?: AbortSignal,
  ): Promise<{ readonly cancel: () => void } | CallFailure> {
    if (isAborted(signal)) return callFailure("cancelled", "The subscription was cancelled.");
    const connection = this.#acquire();
    connection.pendingOpens += 1;
    const ready = await raceAbort(connection.ready, signal);
    connection.pendingOpens -= 1;

    if (isAborted(signal)) {
      this.#releaseIfIdle(connection);
      return callFailure("cancelled", "The subscription was cancelled.");
    }
    if (ready !== undefined || connection.phase !== "ready") {
      this.#releaseIfIdle(connection);
      return ready ?? broken;
    }

    const id = String(++connection.nextId);
    const { promise: started, resolve } = Promise.withResolvers<CallFailure | undefined>();
    let settled = false;
    const onStart = (failure: CallFailure | undefined) => {
      if (settled) return;
      settled = true;
      resolve(failure);
    };
    connection.subscribers.set(id, { started: false, onStart, sink });

    const cancel = () => {
      if (!connection.subscribers.delete(id)) return;
      if (connection.phase === "ready") {
        try {
          connection.socket.send(httpWsClientMessage.complete(id));
        } catch {}
      }
      this.#releaseIfIdle(connection);
    };

    try {
      connection.socket.send(httpWsClientMessage.subscribe(id, event, input, resume));
    } catch {
      connection.subscribers.delete(id);
      this.#releaseIfIdle(connection);
      return broken;
    }

    const startResult = await raceAbort(started, signal);
    if (isAborted(signal)) {
      cancel();
      return callFailure("cancelled", "The subscription was cancelled.");
    }
    if (startResult !== undefined) {
      connection.subscribers.delete(id);
      this.#releaseIfIdle(connection);
      return startResult;
    }
    return { cancel };
  }

  #acquire(): SharedConnection {
    if (this.#connection !== undefined && this.#connection.phase !== "closed") return this.#connection;
    const socket = this.#createSocket(this.#url, [HTTP_WS_SUBPROTOCOL]);
    const { promise: ready, resolve: resolveReady } = Promise.withResolvers<CallFailure | undefined>();
    const connection: SharedConnection = { socket, phase: "connecting", opened: false, nextId: 0, pendingOpens: 0, subscribers: new Map(), ready };
    this.#connection = connection;

    const failConnection = (failure: CallFailure) => {
      if (connection.phase === "closed") return;
      const wasReady = connection.phase === "ready";
      connection.phase = "closed";
      if (this.#connection === connection) this.#connection = undefined;
      if (!wasReady) resolveReady(failure);
      const pending = [...connection.subscribers.values()];
      connection.subscribers.clear();
      for (const subscriber of pending) failSubscriber(subscriber, failure);
    };
    const unavailable = () => callFailure("unavailable", `The server at ${this.#base} does not answer.`);

    socket.addEventListener("open", () => {
      if (connection.phase !== "connecting") return;
      connection.opened = true;
      void (async () => {
        let initHeaders: Readonly<Record<string, string>> | undefined;
        try {
          if (typeof this.#headers === "function") {
            const resolved = await this.#headers();
            const invalid = appendHeaderEntries(new Headers(), resolved);
            if (invalid !== undefined) {
              failConnection(callFailure("invalid-input", invalid));
              safeClose(socket, HTTP_WS_CLOSE_CODES.normal);
              return;
            }
            initHeaders = Object.keys(resolved).length > 0 ? resolved : undefined;
          } else {
            initHeaders = this.#headers;
          }
        } catch {
          failConnection(callFailure("internal", "Could not build request headers."));
          safeClose(socket, HTTP_WS_CLOSE_CODES.normal);
          return;
        }
        if (connection.phase !== "connecting") return;
        try {
          socket.send(httpWsClientMessage.connectionInit(initHeaders));
        } catch {
          failConnection(broken);
        }
      })();
    });

    socket.addEventListener("message", (event) => {
      if (connection.phase === "closed") return;
      const message = typeof event.data === "string" ? parseHttpWsServerMessage(event.data) : undefined;
      if (message === undefined) {
        failConnection(notAnAnswer);
        safeClose(socket, HTTP_WS_CLOSE_CODES.badRequest, typeof event.data === "string" ? "Invalid server message." : "Expected a text frame.");
        return;
      }
      if (message.type === "ping") {
        try {
          socket.send(httpWsClientMessage.pong());
        } catch {}
        return;
      }
      if (message.type === "pong") return;
      if (message.type === "connection_ack") {
        if (connection.phase === "connecting") {
          connection.phase = "ready";
          resolveReady(undefined);
        }
        return;
      }
      if (connection.phase !== "ready") return;
      const subscriber = connection.subscribers.get(message.id);
      if (subscriber === undefined) return;
      if (message.type === "subscribed") return markStarted(subscriber);
      if (message.type === "next") {
        markStarted(subscriber);
        subscriber.sink.onNext(message.payload);
        return;
      }
      connection.subscribers.delete(message.id);
      if (message.type === "complete") {
        markStarted(subscriber);
        subscriber.sink.onComplete();
      } else {
        failSubscriber(subscriber, message.payload);
      }
      this.#releaseIfIdle(connection);
    });

    socket.addEventListener("error", () => failConnection(connection.opened ? broken : unavailable()));
    socket.addEventListener("close", (event) => {
      if (!connection.opened) return failConnection(unavailable());
      const refused = connection.phase === "connecting" && event.code >= 4400 && event.code <= 4599;
      failConnection(refused ? callFailure("internal", event.reason || "The server refused the WebSocket connection.") : broken);
    });

    return connection;
  }

  #releaseIfIdle(connection: SharedConnection): void {
    if (connection.phase === "closed" || connection.pendingOpens > 0 || connection.subscribers.size > 0) return;
    connection.phase = "closed";
    if (this.#connection === connection) this.#connection = undefined;
    safeClose(connection.socket, HTTP_WS_CLOSE_CODES.normal);
  }
}

async function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T | undefined> {
  if (signal === undefined) return promise;
  if (signal.aborted) return undefined;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<undefined>((resolve) => {
    onAbort = () => resolve(undefined);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  }
}
