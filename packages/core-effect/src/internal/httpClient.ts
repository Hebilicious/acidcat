import { createSessionAttachmentRegistry, DEFAULT_ATTACHMENT_OWNER } from "@acid-cat/shared-ts/attachments";
import type { AttachmentStore, ClientAttachments } from "@acid-cat/shared-ts/attachments";
import { httpClientAttachmentStore } from "@acid-cat/shared-ts/http-attachments";
import { decodeHttpCapnpResponse, prepareHttpCapnpInvoke } from "@acid-cat/shared-ts/http-capnp";
import type { HttpCapnpCodec } from "@acid-cat/shared-ts/http-capnp";
import { appendHeaderEntries, broken, MAXIMUM_ANSWER_BYTES, notAnAnswer, serverBase } from "@acid-cat/shared-ts/http-client";
import { HttpWsPool } from "@acid-cat/shared-ts/http-ws-client";
import type { WebSocketFactory } from "@acid-cat/shared-ts/http-ws-client";
import {
  callFailure,
  HTTP_CAPABILITIES_STREAM_PATH,
  HTTP_CAPABILITY_STATE_SUFFIX,
  HTTP_CAPNP_MEDIA_TYPE,
  HTTP_STATUS,
  HTTP_VERDICT_HEADER,
  isOccurrence,
  normalizeCallFailure,
  parseCallFailure,
  parseCapabilityUpdate,
  parseMediaType,
  SSE_MEDIA_TYPE,
} from "@acid-cat/spec-ts";
import type { CallFailure, CapabilityUpdate, Occurrence, Outcome, Resume } from "@acid-cat/spec-ts";
import { Cause, Context, Effect, Layer, Option, Queue, Result, Schema, Scope, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { HttpClientResponse } from "effect/http";

import type { Listed, Shape } from "../Provider.ts";
import { CallFailed } from "../Session.ts";

export type { Listed } from "../Provider.ts";
export type { HttpClientWebSocket, WebSocketFactory } from "@acid-cat/shared-ts/http-ws-client";

export type HttpEventTransport = "sse" | "websocket";

/**
 * A client of the HTTP surface of a server. It is a provider of the target of the server: `capabilities` is
 * `GET {base}/capabilities`, `invoke` is `POST {base}/capabilities/{id}`, and `subscribe` is `POST {base}/events/{id}`,
 * with the cursor in `Last-Event-ID` and `maxAgeMs` in the query. A server that does not answer is the call failure
 * `unavailable`, and an answer that the HTTP surface does not give is `internal`. A cursor that is not a header value
 * fails with `invalid-input`, and the client sends no request. An interrupt closes the request, and the server then
 * cancels the call or the subscription.
 */
export interface Client extends Shape {
  /** The base URL, with no `/` at the end, for example `http://pi.local:8080/cli`. */
  readonly base: string;
  readonly attachmentStore: AttachmentStore;
  readonly attachments: ClientAttachments;
}

export type ClientHeaders = Readonly<Record<string, string>> | (() => Effect.Effect<Readonly<Record<string, string>>>);

export interface ClientResponse {
  readonly status: number;
  readonly headers: Headers;
}

export interface ClientOptions {
  /**
   * The headers that the client adds to each request, for example `{ Authorization: "Bearer …" }`, or a function that
   * returns an Effect producing them before each request. The client never writes them to its errors or to its call
   * failures.
   */
  readonly headers?: ClientHeaders | undefined;
  readonly onUnauthorized?: ((id: string) => Effect.Effect<boolean>) | undefined;
  /** Inspect each HTTP response status and headers before the call returns. */
  readonly onResponse?: ((response: ClientResponse) => Effect.Effect<void>) | undefined;
  /**
   * The HTTP client that sends the requests. The default is `FetchHttpClient.layer` of `effect/http`, which uses
   * `globalThis.fetch`. Give another layer for another transport, for example to trust the certificate of a server, or
   * `NodeHttpClient.layerUndiciOptions({ connect: { socketPath } })` of `@effect/platform-node` to reach a server on a
   * Unix socket. The client builds the layer for each request, and keeps it until the response is read.
   */
  readonly layer?: Layer.Layer<HttpClient.HttpClient> | undefined;
  /** How `subscribe` connects to events: `"sse"` (default) or `"websocket"` (multiplexed over `GET {base}/events`). */
  readonly events?: HttpEventTransport | undefined;
  /** The factory that opens a WebSocket when `events` is `"websocket"`. The default uses the global `WebSocket`. */
  readonly webSocket?: WebSocketFactory | undefined;
  /** Optional Cap'n Proto codec from `Capnp.httpCodec(...)` to negotiate binary `application/capnp` on capability calls. */
  readonly capnp?: HttpCapnpCodec | undefined;
}

export function make(base: string, options: ClientOptions = {}): Client {
  const root = serverBase(base);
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
  const layer = options.layer ?? FetchHttpClient.layer;
  const wsPool =
    options.events === "websocket"
      ? new HttpWsPool({
          base: root,
          headers: dynamicHeaders === undefined ? headerEntries : () => Effect.runPromise(dynamicHeaders()),
          webSocket: options.webSocket,
        })
      : undefined;
  const unreachable = callFailure("unavailable", `The server at ${root} does not answer.`);

  const send = (
    method: "GET" | "POST",
    path: string,
    body: string | Uint8Array | undefined,
    extra: Readonly<Record<string, string>> = {},
    contentType = "application/json",
  ) =>
    Effect.gen(function* () {
      const requestHeaders = new Headers(staticHeaders);
      if (dynamicHeaders !== undefined) {
        const entries = yield* dynamicHeaders();
        const invalid = appendHeaderEntries(requestHeaders, entries);
        if (invalid !== undefined) return yield* new CallFailed(callFailure("invalid-input", invalid));
      }
      const http = HttpClient.withScope(Context.get(yield* Layer.build(layer), HttpClient.HttpClient));
      let request = HttpClientRequest.make(method)(`${root}${path}`, {
        headers: { ...Object.fromEntries(requestHeaders), Accept: `application/json, ${SSE_MEDIA_TYPE}`, ...extra },
      });
      if (typeof body === "string") request = HttpClientRequest.bodyText(request, body, contentType);
      else if (body instanceof Uint8Array) request = HttpClientRequest.bodyUint8Array(request, body, contentType);
      const answer = yield* http.execute(request).pipe(Effect.mapError(() => new CallFailed(unreachable)));
      if (onResponse !== undefined) {
        yield* onResponse({ status: answer.status, headers: new Headers(answer.headers) });
      }
      return answer;
    });

  const capabilities = Effect.scoped(
    Effect.gen(function* () {
      const answer = yield* send("GET", "/capabilities", undefined);
      const body = yield* readJson(answer);
      if (answer.status !== 200) return yield* new CallFailed(failureOf(body, answer.headers["retry-after"]));
      const listed = Schema.decodeUnknownOption(CapabilityList)(body);
      if (Option.isNone(listed)) return yield* new CallFailed(notAnAnswer);
      return listed.value.map((item): Listed => (item.available ? { id: item.id, available: true } : { id: item.id, available: false, reason: item.reason }));
    }),
  );

  const invoke = (id: string, input: unknown): Effect.Effect<Outcome<unknown, unknown>> =>
    Effect.gen(function* () {
      const { useCapnp, payload, contentType, accept } = prepareHttpCapnpInvoke(capnp, id, input);
      const extra: Record<string, string> = accept === undefined ? {} : { Accept: accept };
      const request = send("POST", `/capabilities/${encodeURIComponent(id)}`, payload, extra, contentType);
      const attempt = (refresh?: ClientOptions["onUnauthorized"]) =>
        Effect.scoped(Effect.gen(function* () {
          const answer = yield* request;
          if (answer.status === HTTP_STATUS.unauthenticated && refresh && (yield* refresh(id))) return undefined;
          if (useCapnp && capnp !== undefined && parseMediaType(answer.headers["content-type"] ?? null) === HTTP_CAPNP_MEDIA_TYPE) {
            const bytes = yield* readBytes(answer, Math.min(MAXIMUM_ANSWER_BYTES, capnp.maxMessageBytes));
            return decodeHttpCapnpResponse(
              capnp,
              id,
              answer.status,
              bytes,
              answer.headers[HTTP_VERDICT_HEADER.toLowerCase()],
              answer.headers["retry-after"],
              notAnAnswer,
            );
          }
          const body = yield* readJson(answer);
          if (answer.status !== 200) return failureOf(body, answer.headers["retry-after"]);
          return Option.getOrElse(Schema.decodeUnknownOption(CallResult)(body), () => notAnAnswer);
        }));
      const first = yield* attempt(options.onUnauthorized);
      return first ?? (yield* attempt()) ?? notAnAnswer;
    }).pipe(Effect.catch((failed) => Effect.succeed(normalizeCallFailure(failed))));

  const openSse = <A>(
    method: "GET" | "POST",
    path: string,
    body: unknown,
    extra: Readonly<Record<string, string>>,
    parse: (stream: Stream.Stream<Uint8Array, unknown>) => Stream.Stream<A, CallFailed>,
  ): Effect.Effect<Stream.Stream<A, CallFailed>, CallFailed, Scope.Scope> =>
    Effect.gen(function* () {
      const answer = yield* send(method, path, JSON.stringify(body), extra);
      if (answer.status !== 200) return yield* new CallFailed(failureOf(yield* readJson(answer), answer.headers["retry-after"]));
      const mediaType = (answer.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
      if (mediaType !== SSE_MEDIA_TYPE) return yield* new CallFailed(notAnAnswer);
      return parse(answer.stream);
    });

  const subscribe = (id: string, input: unknown, resume: Resume = {}) =>
    Effect.gen(function* () {
      if (wsPool !== undefined) return yield* subscribeWebSocket(wsPool, id, input, resume);
      if (resume.cursor !== undefined && !isHeaderValue(resume.cursor)) {
        return yield* new CallFailed(callFailure("invalid-input", "The cursor must contain only visible ASCII characters, spaces and tabs."));
      }
      const query = resume.maxAgeMs === undefined ? "" : `?maxAgeMs=${resume.maxAgeMs}`;
      return yield* openSse(
        "POST",
        `/events/${encodeURIComponent(id)}${query}`,
        input,
        resume.cursor === undefined ? {} : { "Last-Event-ID": resume.cursor },
        occurrences,
      );
    });

  const readState = (id: string): Effect.Effect<unknown, CallFailed> =>
    Effect.scoped(
      Effect.gen(function* () {
        const answer = yield* send("GET", `/capabilities/${encodeURIComponent(id)}${HTTP_CAPABILITY_STATE_SUFFIX}`, undefined);
        const body = yield* readJson(answer);
        if (answer.status !== 200) return yield* new CallFailed(failureOf(body, answer.headers["retry-after"]));
        return body;
      }),
    );

  const observe: Effect.Effect<Stream.Stream<CapabilityUpdate, CallFailed>, CallFailed, Scope.Scope> = openSse(
    "GET",
    HTTP_CAPABILITIES_STREAM_PATH,
    undefined,
    {},
    capabilityUpdates,
  );

  const resolveAttachmentHeaders = async (): Promise<Headers> => {
    const out = new Headers(staticHeaders);
    if (dynamicHeaders !== undefined) {
      const entries = await Effect.runPromise(dynamicHeaders());
      const invalid = appendHeaderEntries(out, entries);
      if (invalid !== undefined) throw new Error(invalid);
    }
    return out;
  };
  const attachmentStore = httpClientAttachmentStore(root, resolveAttachmentHeaders, globalThis.fetch);
  const attachments = createSessionAttachmentRegistry(attachmentStore, DEFAULT_ATTACHMENT_OWNER, { releaseOnClose: false }).client;

  return { base: root, attachmentStore, attachments, capabilities, invoke, subscribe, readState, observe };
}

const subscribeWebSocket = (
  pool: HttpWsPool,
  id: string,
  input: unknown,
  resume: Resume,
): Effect.Effect<Stream.Stream<Occurrence, CallFailed>, CallFailed, Scope.Scope> =>
  Effect.gen(function* () {
    const queue = yield* Queue.unbounded<Occurrence, CallFailed | Cause.Done>();
    const started = yield* Effect.tryPromise({
      try: (signal) =>
        pool.subscribe(
          id,
          input,
          resume,
          {
            onNext: (occurrence) => {
              Queue.offerUnsafe(queue, occurrence);
            },
            onComplete: () => {
              Effect.runSync(Queue.end(queue));
            },
            onError: (failure) => {
              Effect.runSync(Queue.fail(queue, new CallFailed(failure)));
            },
          },
          signal,
        ),
      catch: () => new CallFailed(broken),
    });
    if ("kind" in started) return yield* new CallFailed(started);
    yield* Effect.addFinalizer(() => Effect.sync(() => started.cancel()));
    return Stream.fromQueue(queue).pipe(Stream.ensuring(Effect.sync(() => started.cancel())));
  });

const CallResult = Schema.Union([Schema.Struct({ ok: Schema.Literal(true), value: Schema.Json, verdict: Schema.optionalKey(Schema.Literal("negative")) }), Schema.Struct({ ok: Schema.Literal(false), error: Schema.Json })]);

const CapabilityList = Schema.Array(
  Schema.Union([
    Schema.Struct({ id: Schema.String, available: Schema.Literal(true) }),
    Schema.Struct({ id: Schema.String, available: Schema.Literal(false), reason: Schema.String }),
  ]),
);

const isHeaderValue = (text: string): boolean => /^[\t\x20-\x7e]*$/.test(text);

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

function failureOf(body: unknown, retryAfter?: string | null): CallFailure {
  return parseCallFailure(body, retryAfter) ?? notAnAnswer;
}

const readBytes = (answer: HttpClientResponse.HttpClientResponse, limit: number): Effect.Effect<Uint8Array, CallFailed> =>
  answer.stream.pipe(
    Stream.mapError(() => new CallFailed(broken)),
    Stream.runFoldEffect(
      () => ({ chunks: new Array<Uint8Array>(), size: 0 }),
      (read, chunk) => {
        const size = read.size + chunk.length;
        if (size > limit) return Effect.fail(new CallFailed(notAnAnswer));
        read.chunks.push(chunk);
        return Effect.succeed({ chunks: read.chunks, size });
      },
    ),
    Effect.map(({ chunks }) => {
      const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      return bytes;
    }),
  );

const readJson = (answer: HttpClientResponse.HttpClientResponse): Effect.Effect<unknown, CallFailed> =>
  readBytes(answer, MAXIMUM_ANSWER_BYTES).pipe(
    Effect.flatMap((bytes) =>
      Option.match(parseJson(new TextDecoder().decode(bytes)), {
        onNone: () => Effect.fail(new CallFailed(notAnAnswer)),
        onSome: Effect.succeed,
      }),
    ),
  );

export interface Message {
  readonly event: string;
  readonly data: string;
  readonly id: string | undefined;
}

interface Fields {
  readonly event: string;
  readonly data: readonly string[];
  readonly id: string | undefined;
}

const noFields: Fields = { event: "", data: [], id: undefined };

/**
 * Read one line of a stream of server-sent events (the event stream format of the HTML standard). A blank line ends a
 * message. A line that starts with `:` is a comment, for example a keepalive. A field with no `:` has the empty value,
 * and one space after the `:` is not part of the value. Fields other than `event`, `data` and `id` are ignored.
 */
export function readLine(fields: Fields, line: string): readonly [Fields, readonly Message[]] {
  if (line === "") {
    if (fields.event === "" && fields.data.length === 0) return [noFields, []];
    return [noFields, [{ event: fields.event, data: fields.data.join("\n"), id: fields.id }]];
  }
  if (line.startsWith(":")) return [fields, []];
  const colon = line.indexOf(":");
  const name = colon === -1 ? line : line.slice(0, colon);
  const rest = colon === -1 ? "" : line.slice(colon + 1);
  const value = rest.startsWith(" ") ? rest.slice(1) : rest;
  if (name === "event") return [{ ...fields, event: value }, []];
  if (name === "data") return [{ ...fields, data: [...fields.data, value] }, []];
  if (name === "id" && !value.includes("\0")) return [{ ...fields, id: value }, []];
  return [fields, []];
}

type Signal<A> =
  | { readonly _tag: "next"; readonly value: A }
  | { readonly _tag: "complete" }
  | { readonly _tag: "error"; readonly failure: CallFailure };

function signalOf<A>(message: Message, parse: (data: unknown) => A | undefined): Signal<A> | undefined {
  if (message.event === "next") {
    const parsed = Option.getOrUndefined(parseJson(message.data));
    const value = parsed === undefined ? undefined : parse(parsed);
    return value === undefined ? { _tag: "error", failure: notAnAnswer } : { _tag: "next", value };
  }
  if (message.event === "complete") return { _tag: "complete" };
  if (message.event === "error") {
    const body = parseJson(message.data);
    return { _tag: "error", failure: Option.match(body, { onNone: () => notAnAnswer, onSome: failureOf }) };
  }
  return undefined;
}

const sseMessages = <A, E>(body: Stream.Stream<Uint8Array, E>, parse: (data: unknown) => A | undefined): Stream.Stream<A, CallFailed> =>
  body.pipe(
    Stream.mapError(() => new CallFailed(broken)),
    Stream.decodeText,
    Stream.splitLines,
    Stream.mapAccum(() => noFields, readLine),
    Stream.filterMap((message) => {
      const signal = signalOf(message, parse);
      return signal === undefined ? Result.failVoid : Result.succeed(signal);
    }),
    Stream.concat(Stream.succeed<Signal<A>>({ _tag: "error", failure: broken })),
    Stream.takeUntil((signal) => signal._tag !== "next"),
    Stream.flatMap((signal) => {
      if (signal._tag === "next") return Stream.succeed(signal.value);
      if (signal._tag === "complete") return Stream.empty;
      return Stream.fail(new CallFailed(signal.failure));
    }),
  );

export const occurrences = <E>(body: Stream.Stream<Uint8Array, E>): Stream.Stream<Occurrence, CallFailed> =>
  sseMessages(body, (value) => (isOccurrence(value) ? value : undefined));

export const capabilityUpdates = <E>(body: Stream.Stream<Uint8Array, E>): Stream.Stream<CapabilityUpdate, CallFailed> =>
  sseMessages(body, parseCapabilityUpdate);
