import { CallFailureError, callFailure, httpEventMessage, httpStatus, isCallFailure, KEEPALIVE_MS, readBounded, screenRequest, SSE_MEDIA_TYPE } from "@acid-cat/spec-ts";
import type { CallFailure, Rejection } from "@acid-cat/spec-ts";

import type { App, Application, ToJsonSchema } from "./app.ts";
import { openContext, refusalResponse } from "./context.ts";
import type { ContextOption } from "./context.ts";
import { createSession, isApplication, maxAgeOfText, subscribeWithMaxAge } from "./session.ts";
import type { Session } from "./session.ts";
import { closeWithServer } from "./server-closing.ts";
import { idlePuller, textStream } from "./stream.ts";

export type HttpOptions<Context> = HttpSettings & ContextOption<Context>;

export interface HttpSettings {
  /** The origins that can call the API. A request with no `Origin` header is accepted. The default is no origin. */
  readonly allowedOrigins?: readonly string[] | undefined;
  readonly toJsonSchema?: ToJsonSchema | undefined;
  /** The target that the API serves. The default is `"api"`. */
  readonly target?: string | undefined;
  /** The path before `/capabilities` and `/catalog`, for example `"/api"`. The default is `""`. */
  readonly base?: string | undefined;
  /** Serve `GET {base}/catalog`. The default is `true`. */
  readonly serveCatalog?: boolean | undefined;
  /** The maximum size of a request body, in bytes. The default is 1 MiB. */
  readonly maximumBytes?: number | undefined;
  /** The time with nothing sent on the stream of a subscription after which the surface sends a comment line, in milliseconds. The default is 15 seconds. */
  readonly keepaliveMs?: number | undefined;
  /** The number of occurrences that each subscription keeps for a client that reads slowly. The default is 256. */
  readonly bufferLimit?: number | undefined;
}

/**
 * A web request handler for the API. Each request has its own session, and with `createContext` its own context.
 * `createContext` can refuse a request: then the handler answers with the refusal, and opens no session. Give the
 * `application` of a call or a subscription to serve the application of its session, with the context of its session.
 */
export function httpHandler(application: Application, settings: HttpSettings): (request: Request) => Promise<Response>;
export function httpHandler<Context>(app: App<Context>, options: HttpOptions<Context>): (request: Request) => Promise<Response>;
export function httpHandler<Context>(app: App<Context> | Application, options: HttpOptions<Context> | HttpSettings): (request: Request) => Promise<Response> {
  if (isApplication(app)) return app.use((served, context) => httpHandler(served, { ...options, context, createContext: undefined }));
  if (!("context" in options) && !("createContext" in options)) throw new TypeError("Give the option context or createContext.");
  const maximumBytes = options.maximumBytes ?? 1_048_576;
  return async (request: Request): Promise<Response> => {
    const screened = screenRequest(request, {
      methods: ["GET", "POST"],
      allowedOrigins: options.allowedOrigins ?? [],
      mediaType: "application/json",
      maximumBytes,
    });
    if (screened !== undefined) return rejection(screened);
    const body = await readBounded(request, maximumBytes);
    if ("rejection" in body) return rejection(body.rejection);

    const url = new URL(request.url);
    const path = pathUnder(url.pathname, options.base ?? "");
    const opened = await openContext<Context>(options, request);
    if ("refusal" in opened) return refusalResponse(opened.refusal);
    const session = createSession(app, {
      target: options.target ?? "api",
      context: opened.context,
      toJsonSchema: options.toJsonSchema,
      ...(options.bufferLimit === undefined ? {} : { bufferLimit: options.bufferLimit }),
    });
    const close = async () => {
      await session.dispose();
      await opened.release();
    };
    let streamOwnsClose = false;
    try {
      if (request.method === "GET" && path === "/capabilities") {
        return json(
          200,
          [...session.handles.values()].map((handle) => ({ id: handle.id, ...handle.availability.getSnapshot() })),
        );
      }
      if (request.method === "GET" && path === "/events") return json(200, [...session.eventHandles.keys()].map((id) => ({ id })));
      if (request.method === "GET" && path === "/catalog" && options.serveCatalog !== false) return json(200, session.catalog);
      const route = request.method === "POST" && path !== undefined ? postRoute(path) : undefined;
      if (route === undefined) return json(404, callFailure("unknown-capability", "There is no such route."));

      const id = decodedId(route.id);
      if (id === undefined) return json(404, callFailure("unknown-capability", "There is no such route."));
      let input: unknown;
      try {
        input = body.text === "" ? {} : JSON.parse(body.text);
      } catch {
        const failure = notJson(session, route.kind, id, request.signal);
        return json(httpStatus(failure), failureBody(failure));
      }
      if (route.kind === "capability") {
        const outcome = await session.invoke(id, input, { signal: request.signal });
        return json(httpStatus(outcome), isCallFailure(outcome) ? failureBody(outcome) : outcome);
      }
      const subscribed = await subscribe(session, id, input, url, request, { keepaliveMs: options.keepaliveMs ?? KEEPALIVE_MS, close });
      streamOwnsClose = subscribed.streamOwnsClose;
      return subscribed.response;
    } finally {
      if (!streamOwnsClose) await close();
    }
  };
}

function pathUnder(pathname: string, base: string): string | undefined {
  if (pathname !== base && !pathname.startsWith(`${base}/`)) return undefined;
  return pathname.slice(base.length);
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

/**
 * The call failure of a request whose body is not JSON. The kinds before `invalid-input` apply first
 * (spec/invocation.md#call-failures, spec/events.md#subscribing): `cancelled`, `unknown-capability`, then `unavailable`
 * for a capability.
 */
function notJson(session: Session, kind: "capability" | "event", id: string, signal: AbortSignal): CallFailure {
  if (session.signal.aborted || signal.aborted) return callFailure("cancelled", "The call was cancelled.");
  if (kind === "event") {
    if (!session.eventHandles.has(id)) return callFailure("unknown-capability", `There is no event ${id}.`);
  } else {
    const handle = session.handles.get(id);
    if (handle === undefined) return callFailure("unknown-capability", `There is no capability ${id}.`);
    const availability = handle.availability.getSnapshot();
    if (!availability.available) return callFailure("unavailable", availability.reason);
  }
  return callFailure("invalid-input", "The request body is not JSON.");
}

async function subscribe(
  session: Session,
  id: string,
  input: unknown,
  url: URL,
  request: Request,
  stream: { readonly keepaliveMs: number; readonly close: () => Promise<void> },
): Promise<{ readonly response: Response; readonly streamOwnsClose: boolean }> {
  closeWithServer(request, session);
  const subscribed = await subscribeWithMaxAge(session, id, input, {
    signal: request.signal,
    cursor: request.headers.get("Last-Event-ID") ?? undefined,
    maxAge: maxAgeOfText(url.searchParams.get("maxAgeMs")),
  });
  if ("kind" in subscribed) return { response: json(httpStatus(subscribed), failureBody(subscribed)), streamOwnsClose: false };

  const pull = idlePuller(subscribed, stream.keepaliveMs);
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
    return [httpEventMessage.next(pulled.step.value)];
  };
  const body = textStream(produce, () => void subscribed.return(), stream.close);
  return { response: new Response(body, { status: 200, headers: { "Content-Type": SSE_MEDIA_TYPE, "Cache-Control": "no-store" } }), streamOwnsClose: true };
}

function callFailureOf(error: unknown): CallFailure {
  return error instanceof CallFailureError ? callFailure(error.kind, error.message) : callFailure("internal", "The event failed.");
}

const failureBody = (failure: CallFailure) => ({ kind: failure.kind, message: failure.message });

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const statuses: { readonly [R in Rejection]: number } = {
  method: 405,
  origin: 403,
  "media-type": 415,
  "too-large": 413,
  "not-utf8": 400,
};

function rejection(reason: Rejection): Response {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (reason === "method") headers.set("Allow", "GET, POST");
  return new Response(null, { status: statuses[reason], headers });
}
