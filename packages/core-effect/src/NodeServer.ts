import type { IncomingMessage, ServerResponse } from "node:http";
import type { ListenOptions } from "node:net";

import { Data, Effect, Exit, FiberSet, Layer } from "effect";
import type { Scope } from "effect";

import { nodeServer, outgoingHeaders, portInUse, requestOf, router, servedAddress } from "@acid-cat/shared-ts/node-server";
import type { CustomListener, NodeHttpServer, TlsOptions } from "@acid-cat/shared-ts/node-server";
import { attachNodeWebSockets, unixSocketWebSocket } from "@acid-cat/shared-ts/node-ws";

import * as Session from "./Session.ts";

export { unixSocketWebSocket };
export type { CustomListener, TlsOptions };

export type WebHandler = (request: Request) => Promise<Response> | Response;

/**
 * Handlers by path prefix, for example `{ "/mcp": mcp, "/api": http }`. A prefix matches its own path and the paths
 * below it: `/api` matches `/api` and `/api/status`, but not `/apis`. The longest prefix that matches gets the request.
 * The prefix `/` matches all paths. The handler gets the full URL of the request.
 */
export interface Routes {
  readonly [prefix: string]: WebHandler;
}

export interface ServeOptions {
  /** The port. The default is `3000`. With `0`, the system chooses a free port. */
  readonly port?: number | undefined;
  /**
   * The address to listen on. The default is `127.0.0.1`, so that only the same computer can connect. Use `0.0.0.0`
   * or `::` to accept connections from the network.
   */
  readonly hostname?: string | undefined;
  readonly tls?: TlsOptions | undefined;
}

export interface UnixServeOptions {
  /** The path of a new Unix socket to listen on. Serving fails when a file is at this path. */
  readonly path: string;
  readonly tls?: TlsOptions | undefined;
}

export interface ListenerServeOptions {
  /** A pre-bound `node:net` server or file descriptor handle to accept connections from. */
  readonly listener: CustomListener;
  readonly tls?: TlsOptions | undefined;
}

export interface Address {
  /** The base URL, for example `http://127.0.0.1:3000` or `https://127.0.0.1:3000`. */
  readonly url: string;
  readonly port: number;
}

export interface UnixAddress {
  /** The base URL to give with the path of the socket, `http://localhost` (or `https://localhost` with `tls`). Each request uses it for its path and its `Host` header. */
  readonly url: string;
  readonly path: string;
}

/** The server cannot listen, for example because the port is in use. `cause` is the error of Node.js. */
export class ServeError extends Data.TaggedError("ServeError")<{ readonly cause: unknown }> {}

/**
 * Serve one handler for all paths, or handlers by path prefix, for example `{ "/mcp": mcp, "/api": http }`. The effect
 * succeeds when the server listens. When the scope closes, the server stops accepting connections, the handlers of
 * `Http.toWebHandler`, `Mcp.toWebHandler` and `Mcp.withEvents` end their open subscriptions as complete, and the scope
 * waits until the open requests are complete. A call in progress still gets its answer. By default the server serves
 * plain HTTP/1.1; pass `tls` for HTTPS (including TLS 1.3 via `minVersion: "TLSv1.3"`) or `listener` for a custom
 * pre-bound `node:net` listener.
 *
 * - The signal of each request aborts when the client closes the connection before the response is complete. The
 *   handlers of the core then cancel the call.
 * - A path that no prefix matches gets `404`. A handler that throws or rejects gets `500`. A request that is not valid
 *   HTTP for a URL gets `400`.
 * - The body of a request is a stream that reads from the connection only when the handler reads it.
 * - The headers of a response with a body go to the client before the first chunk of the body, so that a client of a
 *   stream, for example of server-sent events, gets the status before the first message.
 *
 * With `path`, the server listens on a Unix socket. Give its clients the layer `NodeHttpClient.layerUndiciOptions({
 * connect: { socketPath } })` of `@effect/platform-node`.
 */
export function serve(handler: WebHandler | Routes, options: UnixServeOptions): Effect.Effect<UnixAddress, ServeError, Scope.Scope>;
export function serve(handler: WebHandler | Routes, options: ListenerServeOptions): Effect.Effect<Address | UnixAddress, ServeError, Scope.Scope>;
export function serve(handler: WebHandler | Routes, options?: ServeOptions): Effect.Effect<Address, ServeError, Scope.Scope>;
export function serve(handler: WebHandler | Routes, options?: ServeOptions | UnixServeOptions | ListenerServeOptions): Effect.Effect<Address | UnixAddress, ServeError, Scope.Scope>;
export function serve(handler: WebHandler | Routes, options: ServeOptions | UnixServeOptions | ListenerServeOptions = {}): Effect.Effect<Address | UnixAddress, ServeError, Scope.Scope> {
  return serveOn(handler, options);
}

const serveOn = Effect.fnUntraced(function* (handler: WebHandler | Routes, options: ServeOptions | UnixServeOptions | ListenerServeOptions) {
  const route = router(handler);
  // The scope closes the server first, which waits for the open requests. Then the set interrupts the fibers that are left.
  const run = yield* FiberSet.makeRuntime();
  const closing = new AbortController();
  const isTls = options.tls !== undefined;
  const server = nodeServer((incoming, outgoing) => run(answer(incoming, outgoing, route, closing.signal)), options.tls);
  const ws = attachNodeWebSockets(server, route, closing.signal);
  const target: ListenOptions | CustomListener =
    "listener" in options ? options.listener : "path" in options ? { path: options.path } : { port: options.port ?? 3000, host: options.hostname ?? "127.0.0.1" };
  yield* Effect.acquireRelease(listen(server, target), () =>
    Effect.andThen(Effect.sync(() => closing.abort()), Effect.all([close(server), Effect.promise(() => ws.waitForClose())], { concurrency: "unbounded" })),
  );
  if ("listener" in options) {
    return servedAddress(server, isTls);
  }
  if ("path" in options) {
    const address: UnixAddress = { url: `${isTls ? "https" : "http"}://localhost`, path: options.path };
    return address;
  }
  return servedAddress(server, isTls, options.hostname ?? "127.0.0.1");
});

export interface UntilCancelled {
  /** Called with the address when the server listens, for example to write its URL. */
  readonly listening?: ((address: { readonly url: string }) => Effect.Effect<void>) | undefined;
}

/**
 * The work of a capability that serves handlers until its call is cancelled, for example `aircon serve`. It listens as
 * `serve` does, runs `listening`, waits for `Session.cancelled`, closes the server, and succeeds with `null`. A port in
 * use fails with the call failure `unavailable` and the message "The port <port> is in use.". Each other `ServeError`
 * is a defect. Give the capability `finishAfterCancel: true`, so that the call ends when the server is closed.
 */
export const serveUntilCancelled = (handler: WebHandler | Routes, options: (ServeOptions | UnixServeOptions | ListenerServeOptions) & UntilCancelled): Effect.Effect<null, Session.CallFailed> =>
  Effect.scoped(
    Effect.gen(function* () {
      const address = yield* serveOn(handler, options).pipe(Effect.catchTag("ServeError", inUse));
      if (options.listening !== undefined) yield* options.listening(address);
      yield* Session.cancelled;
      return null;
    }),
  );

const inUse = ({ cause }: ServeError) => {
  const failure = portInUse(cause);
  return failure === undefined ? Effect.die(cause) : Effect.fail(new Session.CallFailed(failure));
};

/**
 * A layer that serves the handlers while it is built. Run it as a program with `Layer.launch`, which serves until the
 * program is interrupted. See `serve` for the options.
 */
export const layer = (handler: WebHandler | Routes, options: ServeOptions | UnixServeOptions | ListenerServeOptions = {}): Layer.Layer<never, ServeError> =>
  Layer.effectDiscard(serveOn(handler, options));

const listen = (server: NodeHttpServer, target: ListenOptions | CustomListener) =>
  Effect.callback<void, ServeError>((resume) => {
    const failed = (cause: unknown) => resume(Effect.fail(new ServeError({ cause })));
    server.once("error", failed);
    server.listen(target, () => {
      server.off("error", failed);
      resume(Effect.void);
    });
  });

const close = (server: NodeHttpServer) =>
  Effect.callback<void>((resume) => {
    server.close(() => resume(Effect.void));
  });

class BadRequest extends Data.TaggedError("BadRequest")<{ readonly cause: unknown }> {}

class HandlerError extends Data.TaggedError("HandlerError")<{ readonly cause: unknown }> {}

const answer = (incoming: IncomingMessage, outgoing: ServerResponse, route: (path: string) => WebHandler | undefined, closing: AbortSignal) =>
  Effect.gen(function* () {
    const abort = new AbortController();
    outgoing.on("close", () => {
      if (!outgoing.writableFinished) abort.abort();
    });
    const request = yield* Effect.try({ try: () => requestOf(incoming, abort.signal, closing, () => bodyOf(incoming)), catch: (cause) => new BadRequest({ cause }) });
    const handler = route(new URL(request.url).pathname);
    if (handler === undefined) {
      outgoing.writeHead(404).end();
      return;
    }
    yield* Effect.tryPromise({ try: async () => handler(request), catch: (cause) => new HandlerError({ cause }) }).pipe(
      Effect.flatMap((response) => send(response, outgoing)),
      Effect.onInterrupt(() => Effect.sync(() => abort.abort())),
    );
  }).pipe(
    Effect.catchTag("BadRequest", () => Effect.sync(() => outgoing.writeHead(400).end())),
    Effect.catchTag("HandlerError", () =>
      // Before the headers, the client gets a 500. After them, the response is cut, so that the client sees that it failed.
      Effect.sync(() => (outgoing.headersSent ? outgoing.destroy() : outgoing.writeHead(500).end())),
    ),
  );

const send = (response: Response, outgoing: ServerResponse) =>
  Effect.gen(function* () {
    yield* Effect.try({
      try: () => outgoing.writeHead(response.status, response.statusText, outgoingHeaders(response)),
      catch: (cause) => new HandlerError({ cause }),
    });
    const body = response.body;
    if (body === null) {
      outgoing.end();
      return;
    }
    // Send the headers now. The first chunk of a stream, for example of server-sent events, can come much later.
    outgoing.flushHeaders();
    yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        const reader = body.getReader();
        const cancel = () => void reader.cancel().catch(() => undefined);
        outgoing.on("close", cancel);
        return { reader, cancel };
      }),
      ({ reader }) => write(reader, outgoing),
      ({ cancel }, exit) =>
        Effect.sync(() => {
          outgoing.off("close", cancel);
          if (Exit.isFailure(exit)) cancel();
        }),
    );
  });

const write = (reader: ReadableStreamDefaultReader<Uint8Array>, outgoing: ServerResponse) =>
  Effect.gen(function* () {
    for (;;) {
      const chunk = yield* Effect.tryPromise({ try: () => reader.read(), catch: (cause) => new HandlerError({ cause }) });
      if (chunk.done) break;
      if (outgoing.destroyed) return;
      if (!outgoing.write(chunk.value)) yield* drained(outgoing);
    }
    outgoing.end();
  });

const drained = (outgoing: ServerResponse) =>
  Effect.callback<void>((resume) => {
    const done = () => {
      outgoing.off("drain", done);
      outgoing.off("close", done);
      resume(Effect.void);
    };
    outgoing.on("drain", done);
    outgoing.on("close", done);
    return Effect.sync(() => {
      outgoing.off("drain", done);
      outgoing.off("close", done);
    });
  });

/** A request that the handler does not read stays unread, so that Node.js discards it after the response. */
function bodyOf(incoming: IncomingMessage): ReadableStream<Uint8Array> {
  let open = true;
  let reading = false;
  const close = (end: () => void) => {
    if (open) end();
    open = false;
  };
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (!reading) {
          reading = true;
          incoming.on("data", (chunk: unknown) => {
            if (!open) return;
            if (!(chunk instanceof Uint8Array)) return close(() => controller.error(new TypeError("a chunk of the request body is not bytes")));
            controller.enqueue(chunk);
            incoming.pause();
          });
          incoming.on("end", () => close(() => controller.close()));
          incoming.on("error", (error) => close(() => controller.error(error)));
        }
        incoming.resume();
      },
      cancel() {
        open = false;
        incoming.resume();
      },
    },
    { highWaterMark: 0 },
  );
}
