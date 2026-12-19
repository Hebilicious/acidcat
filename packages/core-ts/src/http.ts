import type { CorsOptions } from "@acid-cat/shared-ts/remote";
import { DEFAULT_ATTACHMENT_OWNER, memoryAttachmentStore } from "@acid-cat/shared-ts/attachments";
import type { AttachmentStore } from "@acid-cat/shared-ts/attachments";
import { handleAttachmentDelete, handleAttachmentRead, handleAttachmentUpload, matchAttachmentRoute, screenAttachmentRequest } from "@acid-cat/shared-ts/http-attachments";
import {
  capnpCallFailureResponse,
  capnpMaxBytesForRequest,
  capnpOutcomeResponse,
} from "@acid-cat/shared-ts/http-capnp";
import type { HttpCapnpCodec } from "@acid-cat/shared-ts/http-capnp";
import { createHttpWebSocket } from "@acid-cat/shared-ts/http-ws";
import type { HttpWebSocket, HttpWebSocketUpgrade, WsSession } from "@acid-cat/shared-ts/http-ws";
import { admittedHttp, applyResponseHook, callFailureResponse, catalogResponse, corsPreflight, jsonResponse, pathUnder, refusalResponse, withCorsHeaders } from "@acid-cat/shared-ts/remote";
import {
  CallFailureError,
  callFailure,
  HTTP_CAPABILITIES_STREAM_PATH,
  httpCapabilityStateId,
  httpCapabilityStreamMessage,
  httpEventMessage,
  isCallFailure,
  isHttpWsUpgrade,
  KEEPALIVE_MS,
  normalizeCallFailure,
  SSE_MEDIA_TYPE,
} from "@acid-cat/spec-ts";
import type { AllowedOrigins, CallFailure } from "@acid-cat/spec-ts";

import type { App, Application, ToJsonSchema } from "./app.ts";
import { openContext } from "./context.ts";
import type { ContextOption, ResponseDecoration, ResponseHook } from "./context.ts";
import { createSession, isApplication, maxAgeOf, maxAgeOfText, subscribeWithMaxAge } from "./session.ts";
import type { Session } from "./session.ts";
import { closeWithServer } from "./server-closing.ts";
import { idlePuller, textStream } from "./stream.ts";

export type { HttpWebSocket, HttpWebSocketUpgrade } from "@acid-cat/shared-ts/http-ws";
export type { HttpCapnpCodec } from "@acid-cat/shared-ts/http-capnp";
export type { AllowedOrigins } from "@acid-cat/spec-ts";

export type HttpOptions<Context> = Omit<HttpSettings<Context>, "onResponse"> &
  ContextOption<Context> & {
    /** Decorate response headers after execution and before context disposal. */
    readonly onResponse?: ResponseHook<Context> | undefined;
  };

export interface HttpAttachmentsOptions<Context = unknown> {
  /** Pluggable streaming attachment store. Defaults to an in-memory store scoped to this handler. */
  readonly store?: AttachmentStore | undefined;
  /** Maximum upload size in bytes. Defaults to 100 MiB. */
  readonly maximumBytes?: number | undefined;
  /** Owner (principal) for attachment isolation. Defaults to a shared anonymous owner. */
  readonly owner?: ((request: Request, context: Context) => string | undefined | Promise<string | undefined>) | undefined;
}

export interface HttpSettings<Context = unknown> {
  /** The origins that can call the API. A request with no `Origin` header is accepted. The default is no origin. */
  readonly allowedOrigins?: AllowedOrigins | undefined;
  readonly cors?: CorsOptions | undefined;
  readonly toJsonSchema?: ToJsonSchema | undefined;
  /** The target that the API serves. The default is `"api"`. */
  readonly target?: string | undefined;
  /** The path before `/capabilities` and `/catalog`, for example `"/api"`. The default is `""`. */
  readonly base?: string | undefined;
  /** Serve `GET {base}/catalog`. The default is `true`. */
  readonly serveCatalog?: boolean | undefined;
  /** The maximum size of a request body or WebSocket message, in bytes. The default is 1 MiB. */
  readonly maximumBytes?: number | undefined;
  /**
   * The time with nothing sent on a subscription stream or WebSocket after which the surface sends a keepalive, in
   * milliseconds. The default is 15 seconds. Set to `0` on a WebSocket to send no unsolicited pings.
   */
  readonly keepaliveMs?: number | undefined;
  /**
   * The time in milliseconds to wait for `connection_init` after a WebSocket upgrades. The default is 5000 ms.
   * Set to `0` to disable the timeout.
   */
  readonly connectionInitTimeoutMs?: number | undefined;
  /** The number of occurrences that each subscription keeps for a client that reads slowly. The default is 256. */
  readonly bufferLimit?: number | undefined;
  /** When this signal aborts, active SSE and WebSocket subscriptions end cleanly as complete (spec/surfaces/README.md#remote-surfaces). */
  readonly closing?: AbortSignal | undefined;
  /** Decorate response headers after execution and before context disposal. */
  readonly onResponse?: ((response: Omit<ResponseDecoration<never>, "context">) => void | Promise<void>) | undefined;
  /** Enable HTTP attachment routes (`/attachments`, `/attachments/{handle}`). */
  readonly attachments?: HttpAttachmentsOptions<Context> | undefined;
  /** Enable stateless binary Cap'n Proto payloads (`application/capnp`) on `POST {base}/capabilities/{id}`. */
  readonly capnp?: HttpCapnpCodec | undefined;
}

export interface HttpHandler {
  (request: Request): Promise<Response>;
  /** Screen a WebSocket upgrade request before upgrading it. Returns a rejection `Response` or the negotiated upgrade settings. */
  readonly screenWebSocket: (request: Request) => Response | HttpWebSocketUpgrade;
  /** Serve an already-upgraded WebSocket connection for `request`. */
  readonly webSocket: (request: Request, socket: HttpWebSocket) => Promise<void>;
}

/**
 * A web request handler for the API. Each request has its own session, and with `createContext` its own context.
 * `createContext` can refuse a request: then the handler answers with the refusal, and opens no session. Give the
 * `application` of a call or a subscription to serve the application of its session, with the context of its session.
 */
function isHttpApplicationArgs<Context>(
  args: [application: Application, settings: HttpSettings] | [app: App<Context>, options: HttpOptions<Context>],
): args is [application: Application, settings: HttpSettings] {
  return isApplication(args[0]);
}

export function httpHandler(application: Application, settings: HttpSettings): HttpHandler;
export function httpHandler<Context>(app: App<Context>, options: HttpOptions<Context>): HttpHandler;
export function httpHandler<Context>(
  ...args: [application: Application, settings: HttpSettings] | [app: App<Context>, options: HttpOptions<Context>]
): HttpHandler {
  if (isHttpApplicationArgs(args)) {
    const [application, settings] = args;
    return application.use((served, context) => httpHandler(served, { ...settings, context, createContext: undefined }));
  }
  const [app, resolved] = args;
  if (!("context" in resolved) && !("createContext" in resolved)) throw new TypeError("Give the option context or createContext.");
  const attachmentStore = resolved.attachments === undefined ? undefined : (resolved.attachments.store ?? memoryAttachmentStore());
  const target = resolved.target ?? "api";
  const capnpCodec = resolved.capnp;
  const targetCapIds = new Set(
    app.capabilities.filter((entry) => entry.audience.includes(target)).map((entry) => entry.id),
  );
  const ws = createHttpWebSocket(wsBackend(app, resolved), resolved);

  const handleHttp = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = pathUnder(url.pathname, resolved.base ?? "");
    const attachmentRoute = attachmentStore === undefined ? undefined : matchAttachmentRoute(path);
    if (attachmentRoute !== undefined && attachmentStore !== undefined) {
      const screened = screenAttachmentRequest(request, attachmentRoute, {
        allowedOrigins: resolved.allowedOrigins,
        maximumBytes: resolved.attachments?.maximumBytes,
      });
      if (screened !== undefined) return screened;
      const opened = await openContext<Context>(resolved, request);
      if ("refusal" in opened) return refusalResponse(opened.refusal);
      try {
        const owner = (await resolved.attachments?.owner?.(request, opened.context)) ?? DEFAULT_ATTACHMENT_OWNER;
        if (attachmentRoute.kind === "upload") {
          return await handleAttachmentUpload(request, attachmentStore, owner, resolved.attachments?.maximumBytes);
        }
        if (request.method === "DELETE") return await handleAttachmentDelete(attachmentRoute.handle, attachmentStore, owner);
        return await handleAttachmentRead(request.method === "HEAD" ? "HEAD" : "GET", attachmentRoute.handle, attachmentStore, owner, request.signal);
      } finally {
        await opened.release();
      }
    }

    const capnpMaxBytes = capnpMaxBytesForRequest(capnpCodec, request.method, path, (id) => targetCapIds.has(id));
    const body = await admittedHttp(request, resolved, path, capnpMaxBytes);
    if (body instanceof Response) return body;

    const opened = await openContext<Context>(resolved, request);
    if ("refusal" in opened) return refusalResponse(opened.refusal);
    const attachmentOwner = attachmentStore === undefined ? undefined : ((await resolved.attachments?.owner?.(request, opened.context)) ?? DEFAULT_ATTACHMENT_OWNER);
    const session = createSession(app, {
      target: resolved.target ?? "api",
      context: opened.context,
      toJsonSchema: resolved.toJsonSchema,
      ...(resolved.bufferLimit === undefined ? {} : { bufferLimit: resolved.bufferLimit }),
      ...(attachmentStore === undefined ? {} : { attachments: attachmentStore, attachmentOwner, releaseAttachmentsOnClose: false }),
    });
    const close = async () => {
      await session.dispose();
      await opened.release();
    };
    const onResponse = resolved.onResponse;
    const decorate = (response: Response): Promise<Response> =>
      onResponse === undefined
        ? Promise.resolve(response)
        : applyResponseHook(response, (headers) => onResponse({ request, status: response.status, headers, context: opened.context }));
    let streamOwnsClose = false;
    try {
      let response: Response;
      if (request.method === "GET" && path === "/capabilities") {
        const listed = await session.capabilities({ signal: request.signal });
        response = jsonResponse(
          200,
          [...listed.entries()].map(([id, availability]) => ({ id, ...availability })),
        );
      } else if (request.method === "GET" && path === HTTP_CAPABILITIES_STREAM_PATH) {
        const streamed = await streamCapabilities(session, request, { keepaliveMs: resolved.keepaliveMs ?? KEEPALIVE_MS, close });
        response = await decorate(streamed.response);
        streamOwnsClose = streamed.streamOwnsClose;
        return response;
      } else {
        const stateId = request.method === "GET" && path !== undefined ? httpCapabilityStateId(path) : undefined;
        if (stateId !== undefined) {
          const result = await session.state(stateId, { signal: request.signal });
          response = "kind" in result ? callFailureResponse(result) : jsonResponse(200, result.value);
        } else if (request.method === "GET" && path === "/events") {
          response = jsonResponse(200, [...session.eventHandles.keys()].map((id) => ({ id })));
        } else if (request.method === "GET" && path === "/catalog" && resolved.serveCatalog !== false) {
          response = catalogResponse(session.catalog);
        } else {
          const route = request.method === "POST" && path !== undefined ? postRoute(path) : undefined;
          const id = route === undefined ? undefined : decodedId(route.id);
          if (route === undefined || id === undefined) {
            response = jsonResponse(404, callFailure("unknown-capability", "There is no such route."));
          } else if (route.kind === "capability") {
            response = await invokeCapabilityHttp(session, id, body, capnpCodec, request.signal);
          } else {
            let input: unknown;
            let invalidJson = false;
            try {
              input = body.format === "json" ? (body.text === "" ? {} : JSON.parse(body.text)) : undefined;
              if (body.format !== "json") invalidJson = true;
            } catch {
              invalidJson = true;
            }
            if (invalidJson) {
              const failure = notJson(session, route.kind, id, request.signal);
              response = callFailureResponse(failure);
            } else {
              const subscribed = await subscribe(session, id, input, url, request, {
                keepaliveMs: resolved.keepaliveMs ?? KEEPALIVE_MS,
                close,
                closing: resolved.closing,
              });
              response = await decorate(subscribed.response);
              streamOwnsClose = subscribed.streamOwnsClose;
              return response;
            }
          }
        }
      }
      return await decorate(response);
    } finally {
      if (!streamOwnsClose) await close();
    }
  };

  const handle = async (request: Request): Promise<Response> => {
    if (isHttpWsUpgrade(request)) return ws.handleUpgrade(request);
    const preflight = corsPreflight("http", request, resolved, { attachments: attachmentStore !== undefined });
    if (preflight !== undefined) return preflight;
    return withCorsHeaders(request, resolved, await handleHttp(request));
  };

  return Object.assign(handle, { screenWebSocket: ws.screenWebSocket, webSocket: ws.serve });
}

function wsBackend<Context>(app: App<Context>, options: HttpOptions<Context>) {
  return {
    async open(initRequest: Request) {
      const opened = await openContext<Context>(options, initRequest);
      if ("refusal" in opened) return { refusal: opened.refusal };
      const session = createSession(app, {
        target: options.target ?? "api",
        context: opened.context,
        toJsonSchema: options.toJsonSchema,
        ...(options.bufferLimit === undefined ? {} : { bufferLimit: options.bufferLimit }),
      });
      const wsSession: WsSession = {
        async subscribe(event, input, resume, sink, signal) {
          if (resume.cursor !== undefined && typeof resume.cursor !== "string") {
            return invalidResumeFailure(session, event, signal, "cursor must be a string.");
          }
          const maxAge =
            resume.maxAgeMs === undefined ? { kind: "absent" as const } : resume.maxAgeMs === null ? { kind: "invalid" as const } : maxAgeOf(resume.maxAgeMs);
          const subscribed = await subscribeWithMaxAge(session, event, input, {
            signal,
            cursor: resume.cursor,
            maxAge,
          });
          if ("kind" in subscribed) return subscribed;
          return {
            cancel: () => void subscribed.return(),
            start: async () => {
              try {
                for await (const occurrence of subscribed) {
                  if (signal.aborted) return;
                  sink.onNext(occurrence);
                }
                if (!signal.aborted) sink.onComplete();
              } catch (error) {
                if (!signal.aborted) sink.onError(callFailureOf(error));
              } finally {
                await subscribed.return();
              }
            },
          };
        },
        close: () => session.dispose(),
        release: () => opened.release(),
      };
      return { session: wsSession };
    },
  };
}

function invalidResumeFailure(session: Session, id: string, signal: AbortSignal, message: string): CallFailure {
  if (session.signal.aborted || signal.aborted) return callFailure("cancelled", "The subscription was cancelled.");
  if (!session.eventHandles.has(id)) return callFailure("unknown-capability", `There is no event ${id}.`);
  return callFailure("invalid-input", message);
}

function postRoute(path: string): { readonly kind: "capability" | "event"; readonly id: string } | undefined {
  if (path.startsWith("/capabilities/")) return { kind: "capability", id: path.slice("/capabilities/".length) };
  if (path.startsWith("/events/")) return { kind: "event", id: path.slice("/events/".length) };
  return undefined;
}

function decodedId(encoded: string): string | undefined {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
}

async function invokeCapabilityHttp(
  session: Session,
  id: string,
  body:
    | { readonly format: "json"; readonly text: string; readonly responseFormat: "json" | "capnp" }
    | { readonly format: "capnp"; readonly bytes: Uint8Array; readonly responseFormat: "json" | "capnp" },
  capnpCodec: HttpCapnpCodec | undefined,
  signal: AbortSignal,
): Promise<Response> {
  const answerFailure = (failure: CallFailure): Response =>
    body.responseFormat === "capnp" && capnpCodec !== undefined
      ? capnpCallFailureResponse(capnpCodec, failure)
      : callFailureResponse(failure);
  let input: unknown;
  if (body.format === "capnp") {
    const before = beforeBodyDecode(session, "capability", id, signal);
    if (before !== undefined) return answerFailure(before);
    const decoded = capnpCodec?.decodeInput(id, body.bytes);
    if (decoded === undefined || !decoded.ok) {
      return answerFailure(callFailure("invalid-input", decoded?.reason ?? "The request body is not valid Cap'n Proto."));
    }
    input = decoded.value;
  } else {
    try {
      input = body.text === "" ? {} : JSON.parse(body.text);
    } catch {
      return answerFailure(notJson(session, "capability", id, signal));
    }
  }
  const outcome = await session.invoke(id, input, { signal });
  if (isCallFailure(outcome)) return answerFailure(outcome);
  if (body.responseFormat === "capnp" && capnpCodec !== undefined) {
    return capnpOutcomeResponse(capnpCodec, id, outcome);
  }
  return jsonResponse(200, outcome);
}

function beforeBodyDecode(session: Session, kind: "capability" | "event", id: string, signal: AbortSignal): CallFailure | undefined {
  if (session.signal.aborted || signal.aborted) return callFailure("cancelled", "The call was cancelled.");
  if (kind === "event") {
    if (!session.eventHandles.has(id)) return callFailure("unknown-capability", `There is no event ${id}.`);
    return undefined;
  }
  const handle = session.handles.get(id);
  if (handle === undefined) return callFailure("unknown-capability", `There is no capability ${id}.`);
  const availability = handle.availability.getSnapshot();
  if (!availability.available) return callFailure("unavailable", availability.reason);
  return undefined;
}

/**
 * The call failure of a request whose body is not JSON. The kinds before `invalid-input` apply first
 * (spec/invocation.md#call-failures, spec/events.md#subscribing): `cancelled`, `unknown-capability`, then `unavailable`
 * for a capability.
 */
function notJson(session: Session, kind: "capability" | "event", id: string, signal: AbortSignal): CallFailure {
  return beforeBodyDecode(session, kind, id, signal) ?? callFailure("invalid-input", "The request body is not JSON.");
}

function sseStream<T>(
  iterator: AsyncIterator<T, unknown>,
  format: (value: T) => string,
  stream: { readonly keepaliveMs: number; readonly close: () => Promise<void> },
): Response {
  const pull = idlePuller(iterator, stream.keepaliveMs);
  let ended = false;
  const produce = async (): Promise<readonly string[] | undefined> => {
    if (ended) return undefined;
    const pulled = await pull();
    if ("idle" in pulled) return [httpEventMessage.keepalive()];
    if ("error" in pulled) {
      ended = true;
      return [httpEventMessage.error(callFailureOf(pulled.error))];
    }
    if (pulled.step.done === true) {
      ended = true;
      return [httpEventMessage.complete()];
    }
    return [format(pulled.step.value)];
  };
  const body = textStream(produce, () => void iterator.return?.(), stream.close);
  return new Response(body, { status: 200, headers: { "Content-Type": SSE_MEDIA_TYPE, "Cache-Control": "no-store" } });
}

async function streamCapabilities(
  session: Session,
  request: Request,
  stream: { readonly keepaliveMs: number; readonly close: () => Promise<void> },
): Promise<{ readonly response: Response; readonly streamOwnsClose: boolean }> {
  closeWithServer(request, session);
  const observed = await session.observe({ signal: request.signal });
  if ("kind" in observed) return { response: callFailureResponse(observed), streamOwnsClose: false };
  return { response: sseStream(observed[Symbol.asyncIterator](), httpCapabilityStreamMessage.next, stream), streamOwnsClose: true };
}

async function subscribe(
  session: Session,
  id: string,
  input: unknown,
  url: URL,
  request: Request,
  stream: { readonly keepaliveMs: number; readonly close: () => Promise<void>; readonly closing?: AbortSignal | undefined },
): Promise<{ readonly response: Response; readonly streamOwnsClose: boolean }> {
  closeWithServer(request, session, stream.closing);
  const subscribed = await subscribeWithMaxAge(session, id, input, {
    signal: request.signal,
    cursor: request.headers.get("Last-Event-ID") ?? undefined,
    maxAge: maxAgeOfText(url.searchParams.get("maxAgeMs")),
  });
  if ("kind" in subscribed) return { response: callFailureResponse(subscribed), streamOwnsClose: false };
  return { response: sseStream(subscribed, httpEventMessage.next, stream), streamOwnsClose: true };
}

function callFailureOf(error: unknown): CallFailure {
  return error instanceof CallFailureError ? normalizeCallFailure(error) : callFailure("internal", "The event failed.");
}
