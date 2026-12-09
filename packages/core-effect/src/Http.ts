import { createHttpWebSocket, serveHttpWebSocket } from "@acid-cat/shared-ts/http-ws";
import type { HttpWebSocket, HttpWebSocketUpgrade, WsSession } from "@acid-cat/shared-ts/http-ws";
import { admitted, corsPreflight, jsonResponse, pathUnder, withCorsHeaders } from "@acid-cat/shared-ts/remote";
import {
  callFailure,
  HTTP_CAPABILITIES_STREAM_PATH,
  HTTP_STATUS,
  httpCapabilityStateId,
  httpCapabilityStreamMessage,
  httpEventMessage,
  httpStatus,
  isCallFailure,
  isHttpWsUpgrade,
  KEEPALIVE_MS,
} from "@acid-cat/spec-ts";
import type { AllowedOrigins, CallFailure } from "@acid-cat/spec-ts";
import { Cause, Effect, Exit, Layer, Scope, Stream } from "effect";

import type * as App from "./App.ts";
import { cancelOnAbort } from "./internal/cancel.ts";
import * as HttpClient from "./internal/httpClient.ts";
import { withHeartbeat } from "./internal/idle.ts";
import type { IncomingRequest, ResponseDecoration } from "./Remote.ts";
import { answerWith, closeUnlessStreaming, closeWithServer, decorateResponse, eventStream } from "./internal/web.ts";
import type { Streaming } from "./internal/web.ts";
import * as Session from "./Session.ts";

export type { HttpWebSocket, HttpWebSocketUpgrade } from "@acid-cat/shared-ts/http-ws";
export type { AllowedOrigins } from "@acid-cat/spec-ts";
export type { ClientHeaders, ClientResponse, HttpClientWebSocket, HttpEventTransport, WebSocketFactory } from "./internal/httpClient.ts";

export interface Options<R = never> {
  /** The origins that can call the API. A request with no `Origin` header is accepted. The default is no origin. */
  readonly allowedOrigins?: AllowedOrigins | undefined;
  /** The target that the API serves. The default is `"api"`. */
  readonly target?: string | undefined;
  /**
   * The path before `/capabilities`, `/events` and `/catalog`, for example `"/api"`. The default is `""`. A path that is
   * not `base` and does not start with `base` and `/` gets the `404` of an unknown route.
   */
  readonly base?: string | undefined;
  /** Serve `GET {base}/catalog`. The default is `true`. */
  readonly serveCatalog?: boolean | undefined;
  /** The maximum size of a request body or WebSocket message, in bytes. The default is 1 MiB. */
  readonly maximumBytes?: number | undefined;
  /**
   * When `toWebHandler` builds the services from `layer`. With `"shared"`, the default, it builds them once, for the
   * first request that passes the screening, and all requests use them. With `"per-request"`, it builds them for each
   * request that passes the screening, and releases them when the response is complete. Use `"per-request"` when a
   * request must not use objects that an earlier request made, for example on Cloudflare Workers, or when a stateful
   * service must not be shared between callers. With `"per-request"`, the layer can read the head of the request from
   * `Remote.IncomingRequest`, and refuse the request with a `Remote.Refusal`.
   */
  readonly services?: "shared" | "per-request" | undefined;
  /**
   * The time in milliseconds with no message on a stream of server-sent events or a WebSocket after which the surface
   * sends a keepalive. The default is 15 000. Set to `0` on a WebSocket to send no unsolicited pings.
   */
  readonly keepaliveMs?: number | undefined;
  /**
   * The time in milliseconds to wait for `connection_init` after a WebSocket upgrades. The default is 5000.
   * Set to `0` to disable the timeout.
   */
  readonly connectionInitTimeoutMs?: number | undefined;
  /** The number of occurrences of one subscription that the session keeps for a slow client. See `Session.Options`. */
  readonly eventBuffer?: number | undefined;
  /** When this signal aborts, active SSE and WebSocket subscriptions end cleanly as complete (spec/surfaces/README.md#remote-surfaces). */
  readonly closing?: AbortSignal | undefined;
  /** Decorate response headers after execution and before the per-request scope closes. */
  readonly onResponse?: ((response: ResponseDecoration) => Effect.Effect<void, never, R>) | undefined;
}

export interface WebHandler {
  (request: Request): Promise<Response>;
  /** Screen a WebSocket upgrade request before upgrading it. Returns a rejection `Response` or the negotiated upgrade settings. */
  readonly screenWebSocket: (request: Request) => Response | HttpWebSocketUpgrade;
  /** Serve an already-upgraded WebSocket connection for `request`. */
  readonly webSocket: (request: Request, socket: HttpWebSocket) => Promise<void>;
}

/**
 * A client of the HTTP surface of an application that runs in another process or on another machine. Give it to the
 * `remote` option of the command line (spec/surfaces/cli.md#server).
 */
export type Client = HttpClient.Client;

export type ClientOptions = HttpClient.ClientOptions;

/** A capability that the server lists, with its availability. */
export type Listed = HttpClient.Listed;

/**
 * A client of the HTTP surface at `base`, an `http` or `https` URL, for example `http://pi.local:8080/cli`. It throws an
 * `Error` when `base` is not such a URL, when `base` has a user name, a password, a query or a fragment, or when a
 * header is not valid. Give a token in a header, for example `Authorization`. The message of the error does not contain
 * the URL or the value of a header.
 *
 * The client gives the call failure `unavailable` when the server does not answer, and `internal` when the server
 * gives an answer that the HTTP surface does not give.
 */
export const client = (base: string, options?: ClientOptions): Client => HttpClient.make(base, options);

/**
 * A web request handler for the API. Each request has its own session. `layer` gives the services that the
 * capabilities and the events need. `options.services` tells when the handler builds them. The session of a
 * subscription, and its services with `"per-request"`, stay open until the stream or WebSocket ends. An
 * application that needs no services, for example `yield* Session.Application` in a capability, needs no layer.
 *
 * With `"per-request"`, the layer can read the head of the request from `Remote.IncomingRequest`, for example to
 * find the caller. When the layer fails with a `Remote.Refusal`, the handler answers with the refusal before it opens
 * a session.
 */
export function toWebHandler<R, E, RO = never>(
  app: App.App<R>,
  layer: Layer.Layer<R | RO, E, IncomingRequest>,
  options: Options<RO> & { readonly services: "per-request" },
): WebHandler;
export function toWebHandler<R, E, RO = never>(app: App.App<R>, layer: Layer.Layer<R | RO, E>, options: Options<RO>): WebHandler;
export function toWebHandler(app: App.App<never>, options: Options): WebHandler;
export function toWebHandler<R, E, RO = never>(
  ...args: [app: App.App<R>, layer: Layer.Layer<R | RO, E, IncomingRequest>, options: Options<RO>] | [app: App.App<never>, options: Options]
): WebHandler {
  return args.length === 2 ? webHandler(args[0], Layer.empty, args[1]) : webHandler(...args);
}

function webHandler<R, E, RO>(app: App.App<R>, layer: Layer.Layer<R | RO, E, IncomingRequest>, options: Options<RO>): WebHandler {
  const { answer, openContext } = answerWith(layer, options.services);
  const ws = createHttpWebSocket(
    {
      async open(initRequest) {
        const opened = await openContext(initRequest);
        if ("refusal" in opened) return { refusal: opened.refusal };
        return { session: await opened.run(openWsSession(app, options, opened.release)) };
      },
    },
    options,
  );

  const handleRequest = async (request: Request): Promise<Response> => {
    if (isHttpWsUpgrade(request)) return ws.handleUpgrade(request);
    const preflight = corsPreflight("http", request, options.allowedOrigins);
    if (preflight !== undefined) return preflight;
    const body = await admitted("http", request, options);
    const response = body instanceof Response ? body : await answer(request, (scope) => respond(app, request, body.text, options, scope));
    return withCorsHeaders(request, options.allowedOrigins, response);
  };

  return Object.assign(handleRequest, { screenWebSocket: ws.screenWebSocket, webSocket: ws.serve });
}

/**
 * Serve an already-upgraded WebSocket connection for `request` using the services in the Effect context.
 * The services must stay open until this Effect completes.
 */
export const handleWebSocket = <R, RO = never>(app: App.App<R>, request: Request, socket: HttpWebSocket, options: Options<RO>): Effect.Effect<void, never, R> =>
  Effect.flatMap(Effect.context<R>(), (context) =>
    Effect.promise(() =>
      serveHttpWebSocket(
        request,
        socket,
        {
          open: async () => ({
            session: await Effect.runPromise(openWsSession(app, options, () => Promise.resolve()).pipe(Effect.provideContext(context))),
          }),
        },
        {
          maximumBytes: options.maximumBytes,
          keepaliveMs: options.keepaliveMs,
          connectionInitTimeoutMs: options.connectionInitTimeoutMs,
          closing: options.closing,
        },
      ),
    ),
  );

const openWsSession = <R, RO = never>(app: App.App<R>, options: Options<RO>, release: () => Promise<void>): Effect.Effect<WsSession, never, R> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<R>();
    const sessionScope = yield* Scope.make();
    const session = yield* Session.make(app, { target: options.target ?? "api", eventBuffer: options.eventBuffer }).pipe(Scope.provide(sessionScope));
    const run = <A, E>(effect: Effect.Effect<A, E, R>) => Effect.runPromise(Effect.provideContext(effect, context));
    let sessionClosed = false;

    const wsSession: WsSession = {
      async subscribe(event, input, resume, sink, signal) {
        const subScope = Effect.runSync(Scope.make());
        const closeSubScope = () => Effect.runPromise(Scope.close(subScope, Exit.void));
        if (resume.cursor !== undefined && typeof resume.cursor !== "string") {
          await closeSubScope();
          if (sessionClosed || signal.aborted) return callFailure("cancelled", "The subscription was cancelled.");
          const served = (app.events ?? []).some((each) => each.id === event && each.audience.includes(session.target));
          return served
            ? callFailure("invalid-input", "cursor must be a string.")
            : callFailure("unknown-capability", `There is no event ${event}.`);
        }
        const maxAgeMs =
          resume.maxAgeMs === undefined ? undefined : typeof resume.maxAgeMs === "number" ? resume.maxAgeMs : Number.NaN;
        const started = await run(
          Effect.result(
            session
              .subscribe(event, input, {
                ...(resume.cursor === undefined ? {} : { cursor: resume.cursor }),
                ...(maxAgeMs === undefined ? {} : { maxAgeMs }),
              })
              .pipe(Scope.provide(subScope)),
          ),
        );
        if (started._tag === "Failure") {
          await closeSubScope();
          return callFailure(started.failure.kind, started.failure.message);
        }
        const stream = started.success;
        return {
          cancel: () => void closeSubScope(),
          start: async () => {
            try {
              const result = await run(
                Effect.exit(
                  Stream.runForEach(stream, (occurrence) =>
                    Effect.sync(() => {
                      if (!signal.aborted) sink.onNext(occurrence);
                    }),
                  ),
                ).pipe(cancelOnAbort(signal)),
              );
              if (signal.aborted || !Exit.isExit(result)) return;
              if (Exit.isSuccess(result)) {
                sink.onComplete();
              } else {
                const error = Cause.findErrorOption(result.cause);
                if (error._tag === "Some" && error.value instanceof Session.CallFailed) {
                  sink.onError(callFailure(error.value.kind, error.value.message));
                } else {
                  sink.onError(callFailure("internal", "The event failed."));
                }
              }
            } finally {
              await closeSubScope();
            }
          },
        };
      },
      close: async () => {
        sessionClosed = true;
        await Effect.runPromise(Scope.close(sessionScope, Exit.void));
      },
      release,
    };
    return wsSession;
  });

/**
 * Answer one API request with a new session. The request is screened and its body is bounded, as in `toWebHandler`.
 * A host that builds the services itself provides them to this Effect. The services must stay open until the stream
 * of a subscription ends.
 */
export const handle = <R, RO = never>(app: App.App<R>, request: Request, options: Options<RO>): Effect.Effect<Response, never, R | RO> => {
  const preflight = corsPreflight("http", request, options.allowedOrigins);
  if (preflight !== undefined) return Effect.succeed(preflight);
  return Effect.flatMap(
    Effect.promise(() => admitted("http", request, options)),
    (body) => (body instanceof Response ? Effect.succeed(body) : Effect.flatMap(Scope.make(), (scope) => respond(app, request, body.text, options, scope))),
  ).pipe(Effect.map((response) => withCorsHeaders(request, options.allowedOrigins, response)));
};

const respond = <R, RO>(app: App.App<R>, request: Request, body: string, options: Options<RO>, scope: Scope.Closeable): Effect.Effect<Response, never, R | RO> =>
  Effect.gen(function* () {
    const url = new URL(request.url);
    const path = pathUnder(url.pathname, options.base ?? "");
    const session = yield* Session.make(app, { target: options.target ?? "api", eventBuffer: options.eventBuffer }).pipe(Scope.provide(scope));

    if (request.method === "GET" && path === "/capabilities") {
      const listed = yield* session.capabilities.pipe(cancelOnAbort(request.signal));
      if ("kind" in listed) return jsonResponse(HTTP_STATUS[listed.kind], { kind: listed.kind, message: listed.message });
      return jsonResponse(200, listed);
    }
    if (request.method === "GET" && path === HTTP_CAPABILITIES_STREAM_PATH) {
      return yield* streamCapabilities(session, request, options, scope);
    }
    const stateId = request.method === "GET" && path !== undefined ? httpCapabilityStateId(path) : undefined;
    if (stateId !== undefined) {
      const result = yield* Effect.result(session.readState(stateId)).pipe(cancelOnAbort(request.signal));
      if ("kind" in result) return jsonResponse(HTTP_STATUS[result.kind], { kind: result.kind, message: result.message });
      if (result._tag === "Failure") {
        const { kind, message } = result.failure;
        return jsonResponse(HTTP_STATUS[kind], { kind, message });
      }
      return jsonResponse(200, result.success);
    }
    if (request.method === "GET" && path === "/events") {
      return jsonResponse(200, Object.keys(session.catalog.events ?? {}).map((id) => ({ id })));
    }
    if (request.method === "GET" && path === "/catalog" && options.serveCatalog !== false) {
      return jsonResponse(200, session.catalog);
    }
    const route = request.method === "POST" && path !== undefined ? routeOf(path) : undefined;
    if (route === undefined) return jsonResponse(404, callFailure("unknown-capability", "There is no such route."));

    let input: unknown;
    try {
      input = body === "" ? {} : JSON.parse(body);
    } catch {
      const failure = yield* failureBeforeInput(app, session, route);
      if (failure !== undefined) return jsonResponse(HTTP_STATUS[failure.kind], failure);
      return jsonResponse(422, callFailure("invalid-input", "The request body is not JSON."));
    }
    if (route.kind === "event") return yield* subscribe(session, route.id, input, request, url, options, scope);
    const outcome = yield* session.invoke(route.id, input).pipe(cancelOnAbort(request.signal));
    return jsonResponse(httpStatus(outcome), isCallFailure(outcome) ? { kind: outcome.kind, message: outcome.message } : outcome);
  }).pipe(Effect.flatMap(decorateResponse(options.onResponse, request)), closeUnlessStreaming(scope));

const failureBeforeInput = <R>(
  app: App.App<R>,
  session: Session.Session<R>,
  route: { readonly kind: "capability" | "event"; readonly id: string },
): Effect.Effect<CallFailure | undefined> =>
  Effect.gen(function* () {
    const served = (entry: { readonly id: string; readonly audience: readonly string[] }) => entry.id === route.id && entry.audience.includes(session.target);
    if (route.kind === "event") {
      return (app.events ?? []).some(served) ? undefined : callFailure("unknown-capability", `There is no event ${route.id}.`);
    }
    if (!app.capabilities.some(served)) return callFailure("unknown-capability", `There is no capability ${route.id}.`);
    const availability = yield* session.availability(route.id);
    return availability.available ? undefined : callFailure("unavailable", availability.reason);
  });

function decodedId(encoded: string): string | undefined {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
}

function routeOf(path: string): { readonly kind: "capability" | "event"; readonly id: string } | undefined {
  if (path.startsWith("/capabilities/")) {
    const id = decodedId(path.slice("/capabilities/".length));
    return id === undefined ? undefined : { kind: "capability", id };
  }
  if (path.startsWith("/events/")) {
    const id = decodedId(path.slice("/events/".length));
    return id === undefined ? undefined : { kind: "event", id };
  }
  return undefined;
}

const sseResponse = <A, RO = never>(
  stream: Stream.Stream<A, Session.CallFailed>,
  format: (value: A) => string,
  request: Request,
  options: Options<RO>,
  scope: Scope.Closeable,
): Effect.Effect<Streaming> =>
  Effect.gen(function* () {
    const messages = Stream.concat(Stream.map(stream, format), Stream.make(httpEventMessage.complete())).pipe(
      Stream.catchTag("CallFailed", (failure) => Stream.make(httpEventMessage.error(failure))),
    );
    const body = withHeartbeat(messages, options.keepaliveMs ?? KEEPALIVE_MS, httpEventMessage.keepalive).pipe(
      Stream.encodeText,
      Stream.ensuring(Scope.close(scope, Exit.void)),
      Stream.toReadableStreamWith(yield* Effect.context<never>(), { signal: request.signal }),
    );
    return eventStream(body, request, scope);
  });

const streamCapabilities = <R, RO = never>(
  session: Session.Session<R>,
  request: Request,
  options: Options<RO>,
  scope: Scope.Closeable,
): Effect.Effect<Response | Streaming> =>
  Effect.gen(function* () {
    yield* closeWithServer(request, scope);
    const started = yield* Effect.result(session.observe.pipe(Scope.provide(scope)));
    if (started._tag === "Failure") {
      const { kind, message } = started.failure;
      return jsonResponse(HTTP_STATUS[kind], { kind, message });
    }
    return yield* sseResponse(started.success, httpCapabilityStreamMessage.next, request, options, scope);
  });

const subscribe = <R, RO = never>(
  session: Session.Session<R>,
  id: string,
  input: unknown,
  request: Request,
  url: URL,
  options: Options<RO>,
  scope: Scope.Closeable,
): Effect.Effect<Response | Streaming> =>
  Effect.gen(function* () {
    const maxAge = url.searchParams.get("maxAgeMs");
    const maxAgeMs = maxAge === null ? undefined : /^(0|[1-9][0-9]*)$/.test(maxAge) ? Number(maxAge) : Number.NaN;
    const cursor = request.headers.get("Last-Event-ID") ?? undefined;
    yield* closeWithServer(request, scope, options.closing);
    const started = yield* Effect.result(
      session
        .subscribe(id, input, { ...(cursor === undefined ? {} : { cursor }), ...(maxAgeMs === undefined ? {} : { maxAgeMs }) })
        .pipe(Scope.provide(scope)),
    );
    if (started._tag === "Failure") {
      const { kind, message } = started.failure;
      return jsonResponse(HTTP_STATUS[kind], { kind, message });
    }
    return yield* sseResponse(started.success, httpEventMessage.next, request, options, scope);
  });
