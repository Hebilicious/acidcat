import { createSessionAttachmentRegistry, DEFAULT_ATTACHMENT_OWNER } from "@acid-cat/shared-ts/attachments";
import type { AttachmentStore, ClientAttachments } from "@acid-cat/shared-ts/attachments";
import { httpClientAttachmentStore } from "@acid-cat/shared-ts/http-attachments";
import { decodeHttpCapnpResponse, prepareHttpCapnpInvoke } from "@acid-cat/shared-ts/http-capnp";
import type { HttpCapnpCodec } from "@acid-cat/shared-ts/http-capnp";
import { appendHeaderEntries, broken, MAXIMUM_ANSWER_BYTES, notAnAnswer, serverBase } from "@acid-cat/shared-ts/http-client";
import { HttpWsPool } from "@acid-cat/shared-ts/http-ws-client";
import type { DynamicHeaders, WebSocketFactory } from "@acid-cat/shared-ts/http-ws-client";
import {
  AVAILABLE,
  CallFailureError,
  callFailure,
  HTTP_CAPABILITIES_STREAM_PATH,
  HTTP_CAPABILITY_STATE_SUFFIX,
  HTTP_CAPNP_MEDIA_TYPE,
  HTTP_STATUS,
  HTTP_VERDICT_HEADER,
  isJsonObject,
  isOccurrence,
  parseCallFailure,
  parseCapabilityUpdate,
  parseListedCapability,
  parseMediaType,
  SSE_MEDIA_TYPE,
  unavailable,
} from "@acid-cat/spec-ts";
import type { Availability, CallFailure, Occurrence } from "@acid-cat/spec-ts";

import type { Provider, SubscribeOptions } from "./provider.ts";

export type { HttpClientWebSocket, WebSocketFactory } from "@acid-cat/shared-ts/http-ws-client";

export type HttpEventTransport = "sse" | "websocket";

export type HttpClientHeaders = DynamicHeaders;

export interface HttpClientResponse {
  readonly status: number;
  readonly headers: Headers;
}

export interface HttpClientOptions {
  /**
   * The headers to send with each request, for example `{ Authorization: "Bearer …" }`, or a function that returns them
   * before each request. The client never writes them in a message or an error.
   */
  readonly headers?: HttpClientHeaders | undefined;
  readonly onUnauthorized?: ((id: string) => boolean | Promise<boolean>) | undefined;
  /** Inspect each HTTP response status and headers before the call returns. */
  readonly onResponse?: ((response: HttpClientResponse) => void | Promise<void>) | undefined;
  /** The function that sends the requests. The default is the global `fetch`. */
  readonly fetch?: typeof fetch | undefined;
  /** How `subscribe` connects to events: `"sse"` (default) or `"websocket"` (multiplexed over `GET {base}/events`). */
  readonly events?: HttpEventTransport | undefined;
  /** The factory that opens a WebSocket when `events` is `"websocket"`. The default uses the global `WebSocket`. */
  readonly webSocket?: WebSocketFactory | undefined;
  /** Optional Cap'n Proto codec from `httpCapnpCodec(...)` to negotiate binary `application/capnp` on capability calls. */
  readonly capnp?: HttpCapnpCodec | undefined;
}

/**
 * The options of a subscription through HTTP. Abort the signal to close the request: the server then cancels the
 * subscription. The cursor goes in `Last-Event-ID`, and `maxAgeMs` in the query.
 */
export type HttpSubscribeOptions = SubscribeOptions;

/**
 * A client of an HTTP surface at a base URL. It is a provider of the target of the server: `capabilities` is
 * `GET {base}/capabilities`, `invoke` is `POST {base}/capabilities/{id}`, and `subscribe` is `POST {base}/events/{id}`.
 * No method rejects: a server that does not answer is the call failure `unavailable`, an answer that the HTTP surface
 * does not give is `internal`, and an abort is `cancelled`. An abort closes the request, and the server then cancels
 * the call or the subscription.
 */
export interface HttpClient extends Provider {
  /** The base URL, without its last `/`. */
  readonly base: string;
  readonly attachmentStore: AttachmentStore;
  readonly attachments: ClientAttachments;
}

/**
 * A client of the HTTP surface at `url`, an `http` or `https` URL, for example `http://pi.local:8080/cli`. It throws
 * when the URL or a header is not valid. The error does not contain the value of a header.
 */
export function httpClient(url: string, options: HttpClientOptions = {}): HttpClient {
  const base = serverBase(url);
  const rawHeaders = options.headers;
  const staticHeaders = typeof rawHeaders === "function" ? undefined : new Headers();
  const headerEntries: Record<string, string> = {};
  if (staticHeaders !== undefined && typeof rawHeaders !== "function") {
    const entries = rawHeaders ?? {};
    const invalid = appendHeaderEntries(staticHeaders, entries);
    if (invalid !== undefined) throw new Error(invalid);
    for (const [name, value] of Object.entries(entries)) headerEntries[name] = value;
  }
  const dynamicHeaders = typeof rawHeaders === "function" ? rawHeaders : undefined;
  const onResponse = options.onResponse;
  const capnp = options.capnp;
  const send = options.fetch ?? fetch;
  const wsPool =
    options.events === "websocket"
      ? new HttpWsPool({ base, headers: dynamicHeaders ?? headerEntries, webSocket: options.webSocket })
      : undefined;
  const notAnswering = () => callFailure("unavailable", `The server at ${base} does not answer.`);

  async function request(
    method: "GET" | "POST",
    path: string,
    init: {
      readonly body?: string | Uint8Array;
      readonly contentType?: string;
      readonly accept?: string;
      readonly signal?: AbortSignal | undefined;
      readonly lastEventId?: string | undefined;
    },
  ): Promise<Response | CallFailure> {
    if (aborted(init.signal)) return cancelled();
    const requestHeaders = new Headers(staticHeaders);
    if (dynamicHeaders !== undefined) {
      let entries: Readonly<Record<string, string>>;
      try {
        entries = await dynamicHeaders();
      } catch {
        return aborted(init.signal) ? cancelled() : callFailure("internal", "Could not build request headers.");
      }
      if (aborted(init.signal)) return cancelled();
      const invalid = appendHeaderEntries(requestHeaders, entries);
      if (invalid !== undefined) return callFailure("invalid-input", invalid);
    }
    requestHeaders.set("Accept", init.accept ?? `application/json, ${SSE_MEDIA_TYPE}`);
    if (init.lastEventId !== undefined) {
      try {
        requestHeaders.set("Last-Event-ID", init.lastEventId);
      } catch {
        return callFailure("invalid-input", "The cursor cannot be sent in the header Last-Event-ID.");
      }
    }
    const { body } = init;
    if (method === "POST") requestHeaders.set("Content-Type", init.contentType ?? "application/json");
    const wireBody = body instanceof Uint8Array ? new Blob([new Uint8Array(body)]) : body;
    let response: Response;
    try {
      response = await send(`${base}${path}`, { method, headers: requestHeaders, ...(wireBody === undefined ? {} : { body: wireBody }), ...(init.signal === undefined ? {} : { signal: init.signal }) });
    } catch {
      return aborted(init.signal) ? cancelled() : notAnswering();
    }
    if (onResponse !== undefined) {
      try {
        await onResponse({ status: response.status, headers: new Headers(response.headers) });
      } catch {
        await response.body?.cancel().catch(() => undefined);
        return aborted(init.signal) ? cancelled() : callFailure("internal", "The response hook failed.");
      }
    }
    return response;
  }

  async function read(
    response: Response,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly status: number; readonly body: unknown; readonly retryAfter: string | null } | CallFailure> {
    const text = await boundedText(response, signal);
    if (typeof text !== "string") return text;
    try {
      return { status: response.status, body: JSON.parse(text), retryAfter: response.headers.get("Retry-After") };
    } catch {
      return notAnAnswer;
    }
  }

  const resolveAttachmentHeaders = async (): Promise<Headers> => {
    const out = new Headers(staticHeaders);
    if (dynamicHeaders !== undefined) {
      const entries = await dynamicHeaders();
      const invalid = appendHeaderEntries(out, entries);
      if (invalid !== undefined) throw new Error(invalid);
    }
    return out;
  };
  const attachmentStore = httpClientAttachmentStore(base, resolveAttachmentHeaders, send);
  const attachments = createSessionAttachmentRegistry(attachmentStore, DEFAULT_ATTACHMENT_OWNER, { releaseOnClose: false }).client;

  return {
    base,
    attachmentStore,
    attachments,
    async capabilities(callOptions = {}) {
      const response = await request("GET", "/capabilities", { signal: callOptions.signal });
      if (!(response instanceof Response)) return response;
      const answer = await read(response, callOptions.signal);
      if (!("status" in answer)) return answer;
      if (answer.status !== 200) return failureOf(answer.body, answer.retryAfter);
      if (!Array.isArray(answer.body)) return notAnAnswer;
      const served = new Map<string, Availability>();
      for (const item of answer.body) {
        const entry = parseListedCapability(item);
        if (entry === undefined) return notAnAnswer;
        served.set(entry.id, entry.available ? AVAILABLE : unavailable(entry.reason));
      }
      return served;
    },
    async state(id, callOptions = {}) {
      const response = await request("GET", `/capabilities/${encodeURIComponent(id)}${HTTP_CAPABILITY_STATE_SUFFIX}`, { signal: callOptions.signal });
      if (!(response instanceof Response)) return response;
      const answer = await read(response, callOptions.signal);
      if (!("status" in answer)) return answer;
      if (answer.status !== 200) return failureOf(answer.body, answer.retryAfter);
      return { ok: true, value: answer.body };
    },
    async observe(observeOptions = {}) {
      const response = await request("GET", HTTP_CAPABILITIES_STREAM_PATH, { signal: observeOptions.signal });
      return openSse(response, observeOptions.signal, parseCapabilityUpdate);
    },
    async invoke(id, input, callOptions = {}) {
      const { signal } = callOptions;
      if (aborted(signal)) return cancelled();
      const { useCapnp, payload, contentType, accept } = prepareHttpCapnpInvoke(capnp, id, input);
      const attempt = () => request("POST", `/capabilities/${encodeURIComponent(id)}`, { body: payload, contentType, ...(accept === undefined ? {} : { accept }), signal });
      let response = await attempt();
      if (response instanceof Response && response.status === HTTP_STATUS.unauthenticated && options.onUnauthorized && !aborted(signal)) {
        let retry: boolean;
        try {
          retry = await options.onUnauthorized(id);
        } catch {
          await response.body?.cancel().catch(() => undefined);
          return aborted(signal) ? cancelled() : callFailure("internal", "The authorization hook failed.");
        }
        if (retry || aborted(signal)) {
          await response.body?.cancel().catch(() => undefined);
          if (aborted(signal)) return cancelled();
          response = await attempt();
        }
      }
      if (!(response instanceof Response)) return response;
      if (useCapnp && capnp !== undefined && parseMediaType(response.headers.get("Content-Type")) === HTTP_CAPNP_MEDIA_TYPE) {
        const raw = await boundedBytes(response, signal, Math.min(MAXIMUM_ANSWER_BYTES, capnp.maxMessageBytes));
        if (!(raw instanceof Uint8Array)) return raw;
        return decodeHttpCapnpResponse(
          capnp,
          id,
          response.status,
          raw,
          response.headers.get(HTTP_VERDICT_HEADER),
          response.headers.get("Retry-After"),
          notAnAnswer,
        );
      }
      const answer = await read(response, callOptions.signal);
      if (!("status" in answer)) return answer;
      if (answer.status !== 200) return failureOf(answer.body, answer.retryAfter);
      const { body } = answer;
      if (isJsonObject(body) && body.ok === true && "value" in body) {
        if (body.verdict === "negative") return { ok: true, value: body.value, verdict: body.verdict };
        if (body.verdict === undefined) return { ok: true, value: body.value };
      }
      if (isJsonObject(body) && body.ok === false && "error" in body) return { ok: false, error: body.error };
      return notAnAnswer;
    },
    async subscribe(id, input, subscribeOptions = {}) {
      if (wsPool !== undefined) return subscribeWebSocket(wsPool, id, input, subscribeOptions);
      const query = subscribeOptions.maxAgeMs === undefined ? "" : `?maxAgeMs=${encodeURIComponent(String(subscribeOptions.maxAgeMs))}`;
      const response = await request("POST", `/events/${encodeURIComponent(id)}${query}`, {
        body: JSON.stringify(input ?? {}),
        signal: subscribeOptions.signal,
        lastEventId: subscribeOptions.cursor,
      });
      return openSse(response, subscribeOptions.signal, (value) => (isOccurrence(value) ? value : undefined));
    },
  };

  async function openSse<T>(
    response: Response | CallFailure,
    signal: AbortSignal | undefined,
    parse: (value: unknown) => T | undefined,
  ): Promise<AsyncIterable<T> | CallFailure> {
    if (!(response instanceof Response)) return response;
    if (response.status !== 200) {
      const answer = await read(response, signal);
      return "status" in answer ? failureOf(answer.body, answer.retryAfter) : answer;
    }
    const mediaType = (response.headers.get("Content-Type") ?? "").split(";")[0]?.trim().toLowerCase();
    if (mediaType !== SSE_MEDIA_TYPE || response.body === null) {
      await response.body?.cancel().catch(() => undefined);
      return notAnAnswer;
    }
    return sseMessagesOf(response.body, signal, parse);
  }
}

/** True if the signal aborted. A function, so that TypeScript does not keep a test of the signal from before an await. */
const aborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

const cancelled = () => callFailure("cancelled", "The call was cancelled.");

function failureOf(body: unknown, retryAfter?: string | null): CallFailure {
  return parseCallFailure(body, retryAfter) ?? notAnAnswer;
}

async function boundedBytes(response: Response, signal: AbortSignal | undefined, limit: number): Promise<Uint8Array | CallFailure> {
  if (response.body === null) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        return notAnAnswer;
      }
      chunks.push(chunk.value);
    }
  } catch {
    return aborted(signal) ? cancelled() : broken;
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function boundedText(response: Response, signal: AbortSignal | undefined): Promise<string | CallFailure> {
  const bytes = await boundedBytes(response, signal, MAXIMUM_ANSWER_BYTES);
  return bytes instanceof Uint8Array ? new TextDecoder().decode(bytes) : bytes;
}

interface Message {
  readonly event: string;
  readonly data: string;
}

/**
 * The parser of a stream of server-sent events (https://html.spec.whatwg.org/multipage/server-sent-events.html): lines
 * end with CRLF, LF or CR, a line that starts with `:` is a comment, and a blank line ends a message.
 */
export class SseParser {
  #buffer = "";
  #event = "";
  #data: string[] = [];
  #started = false;

  push(text: string): Message[] {
    this.#buffer += text;
    if (!this.#started && this.#buffer.length > 0) {
      this.#started = true;
      if (this.#buffer.startsWith("﻿")) this.#buffer = this.#buffer.slice(1);
    }
    const messages: Message[] = [];
    for (;;) {
      const end = this.#buffer.search(/\r\n|\n|\r/);
      if (end < 0) break;
      // A CR at the end of the buffer can be the start of a CRLF that the next text ends.
      if (this.#buffer[end] === "\r" && end === this.#buffer.length - 1) break;
      const line = this.#buffer.slice(0, end);
      this.#buffer = this.#buffer.slice(end + (this.#buffer.startsWith("\r\n", end) ? 2 : 1));
      const message = this.#line(line);
      if (message !== undefined) messages.push(message);
    }
    return messages;
  }

  #line(line: string): Message | undefined {
    if (line === "") {
      const message = { event: this.#event === "" ? "message" : this.#event, data: this.#data.join("\n") };
      const empty = this.#data.length === 0;
      this.#event = "";
      this.#data = [];
      // Server-sent events dispatch no message without data, but the `complete` message of the HTTP surface has none.
      return empty && message.event !== "complete" ? undefined : message;
    }
    if (line.startsWith(":")) return undefined;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const raw = colon < 0 ? "" : line.slice(colon + 1);
    const value = raw.startsWith(" ") ? raw.slice(1) : raw;
    if (field === "event") this.#event = value;
    else if (field === "data") this.#data.push(value);
    return undefined;
  }
}

function parseJson(text: string): { readonly value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return undefined;
  }
}

async function* sseMessagesOf<T>(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal | undefined,
  parseNext: (value: unknown) => T | undefined,
): AsyncGenerator<T> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseParser();
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch {
        if (aborted(signal)) return;
        throw new CallFailureError(broken);
      }
      if (chunk.done) {
        if (aborted(signal)) return;
        throw new CallFailureError(broken);
      }
      for (const message of parser.push(decoder.decode(chunk.value, { stream: true }))) {
        const data = parseJson(message.data);
        if (message.event === "next") {
          const parsed = data === undefined ? undefined : parseNext(data.value);
          if (parsed === undefined) throw new CallFailureError(notAnAnswer);
          yield parsed;
        } else if (message.event === "complete") {
          return;
        } else if (message.event === "error") {
          throw new CallFailureError(data === undefined ? notAnAnswer : failureOf(data.value));
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

type WsEvent =
  | { readonly kind: "next"; readonly occurrence: Occurrence }
  | { readonly kind: "complete" }
  | { readonly kind: "error"; readonly failure: CallFailure };

async function subscribeWebSocket(
  pool: HttpWsPool,
  id: string,
  input: unknown,
  options: SubscribeOptions,
): Promise<AsyncGenerator<Occurrence> | CallFailure> {
  const queue: WsEvent[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  const push = (event: WsEvent) => {
    if (ended) return;
    if (event.kind !== "next") ended = true;
    queue.push(event);
    const resume = wake;
    wake = undefined;
    resume?.();
  };

  const started = await pool.subscribe(
    id,
    input,
    {
      ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
      ...(options.maxAgeMs === undefined ? {} : { maxAgeMs: options.maxAgeMs }),
    },
    {
      onNext: (occurrence) => push({ kind: "next", occurrence }),
      onComplete: () => push({ kind: "complete" }),
      onError: (failure) => push({ kind: "error", failure }),
    },
    options.signal,
  );
  if ("kind" in started) return started;

  const { cancel } = started;
  const onAbort = () => {
    cancel();
    push({ kind: "complete" });
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });

  async function* stream(): AsyncGenerator<Occurrence> {
    try {
      for (;;) {
        while (queue.length === 0) {
          if (aborted(options.signal)) return;
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
        const event = queue.shift();
        if (event === undefined) continue;
        if (event.kind === "next") yield event.occurrence;
        else if (event.kind === "complete") return;
        else {
          if (aborted(options.signal)) return;
          throw new CallFailureError(event.failure);
        }
      }
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
      cancel();
    }
  }

  return stream();
}

