import { readdir, readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { connectCapnpTransportNode, serveCapnpNode } from "@acid-cat/shared-ts/capnp/node-transport";
import type { NodeCapnpConnectOptions, NodeCapnpServed, NodeCapnpServeOptions } from "@acid-cat/shared-ts/capnp/node-transport";
import { skillOf } from "@acid-cat/shared-ts/skill";
import type { Skill } from "@acid-cat/shared-ts/skills";
import { nodeServer, outgoingHeaders, portInUse, requestOf, router, servedAddress } from "@acid-cat/shared-ts/node-server";
import type { CustomListener, TlsOptions } from "@acid-cat/shared-ts/node-server";
import { attachNodeWebSockets, unixSocketWebSocket } from "@acid-cat/shared-ts/node-ws";
import { ok } from "@acid-cat/spec-ts";
import type { CallFailure, Result } from "@acid-cat/spec-ts";

import { CapnpClient, capnpServerOptions } from "./capnp.ts";
import type { CapnpClientOptions, CapnpOptions } from "./capnp.ts";
import type { App } from "./app.ts";

export { unixSocketWebSocket };
export type { CustomListener, NodeCapnpConnectOptions, NodeCapnpServed, NodeCapnpServeOptions, TlsOptions };
export { webhookDelivery } from "./webhook.ts";
export type { WebhookOptions } from "./webhook.ts";

export function serveCapnp<Context>(
  app: App<Context>,
  options: CapnpOptions<Context> & NodeCapnpServeOptions,
): Promise<NodeCapnpServed> {
  return serveCapnpNode(capnpServerOptions(app, options), options);
}

export async function connectCapnp(options: NodeCapnpConnectOptions & CapnpClientOptions): Promise<CapnpClient> {
  const transport = await connectCapnpTransportNode(options);
  return new CapnpClient(transport, options);
}

/**
 * The skill in a directory, for the `skills` of an application: each file below the directory, by its path from the
 * directory, with `/` between the segments. Symbolic links are not files of the skill.
 */
export async function readSkill(directory: string | URL): Promise<Skill> {
  const root = directory instanceof URL ? fileURLToPath(directory) : directory;
  const files: Record<string, Uint8Array> = {};
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files[relative(root, path).split(sep).join("/")] = new Uint8Array(await readFile(path));
  }
  return skillOf(files);
}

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

export interface Served extends AsyncDisposable {
  /** The base URL, for example `http://127.0.0.1:3000` or `https://127.0.0.1:3000`. */
  readonly url: string;
  readonly port: number;
  /**
   * Stop accepting connections, end the open subscriptions of the surfaces as complete, and resolve when the open
   * requests are complete.
   */
  readonly close: () => Promise<void>;
}

export interface UnixServed extends AsyncDisposable {
  /** The base URL to give with the path of the socket, `http://localhost` (or `https://localhost` with `tls`). Each request uses it for its path and its `Host` header. */
  readonly url: string;
  readonly path: string;
  /**
   * Stop accepting connections, remove the socket file, end the open subscriptions of the surfaces as complete, and
   * resolve when the open requests are complete.
   */
  readonly close: () => Promise<void>;
}

/**
 * Serve one handler for all paths, or handlers by path prefix. The promise resolves when the server listens, and rejects
 * when it cannot listen, for example when the port is in use. By default the server serves plain HTTP/1.1; pass `tls`
 * for HTTPS (including TLS 1.3 via `minVersion: "TLSv1.3"`) or `listener` for a custom pre-bound `node:net` listener.
 *
 * - The signal of each request aborts when the client closes the connection before the response is complete. A handler
 *   that follows the signal then cancels its work.
 * - A path that no prefix matches gets `404`. A handler that throws or rejects gets `500`. A request that is not valid
 *   HTTP for a URL gets `400`.
 * - The body of a request is a stream that reads from the connection only when the handler reads it.
 * - When the server closes, the handlers of `httpHandler` and `mcpHandler` end their open subscriptions as complete. A
 *   call in progress still gets its answer.
 *
 * With `path`, the server listens on a Unix socket. Give its clients the fetch of `unixSocketFetch`.
 */
export function serve(handler: WebHandler | Routes, options: UnixServeOptions): Promise<UnixServed>;
export function serve(handler: WebHandler | Routes, options: ListenerServeOptions): Promise<Served | UnixServed>;
export function serve(handler: WebHandler | Routes, options?: ServeOptions): Promise<Served>;
export function serve(handler: WebHandler | Routes, options?: ServeOptions | UnixServeOptions | ListenerServeOptions): Promise<Served | UnixServed>;
export function serve(handler: WebHandler | Routes, options: ServeOptions | UnixServeOptions | ListenerServeOptions = {}): Promise<Served | UnixServed> {
  const route = router(handler);
  const closing = new AbortController();
  const isTls = options.tls !== undefined;
  const server = nodeServer((incoming, outgoing) => void answer(incoming, outgoing, route, closing.signal), options.tls);
  const ws = attachNodeWebSockets(server, route, closing.signal);
  const close = async () => {
    closing.abort();
    await Promise.all([new Promise<void>((done) => server.close(() => done())), ws.waitForClose()]);
  };
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    const listening = (served: Served | UnixServed) => {
      server.off("error", reject);
      resolve(served);
    };
    if ("listener" in options) {
      server.listen(options.listener, () => listening({ ...servedAddress(server, isTls), close, [Symbol.asyncDispose]: close }));
      return;
    }
    if ("path" in options) {
      const { path } = options;
      server.listen(path, () => listening({ url: `${isTls ? "https" : "http"}://localhost`, path, close, [Symbol.asyncDispose]: close }));
      return;
    }
    const hostname = options.hostname ?? "127.0.0.1";
    server.listen(options.port ?? 3000, hostname, () => {
      const resolved = servedAddress(server, isTls, hostname);
      listening({ ...resolved, close, [Symbol.asyncDispose]: close });
    });
  });
}

export interface UntilCancelled {
  /** The signal of the call. The server closes when it aborts. */
  readonly signal: AbortSignal;
  readonly listening?: ((served: { readonly url: string }) => void) | undefined;
}

/**
 * The work of a capability that serves handlers until its call is cancelled, for example `aircon serve`. It listens as
 * `serve` does, calls `listening`, waits until the signal aborts, closes the server, and ends with the value `null`. A
 * port in use ends the call with the call failure `unavailable` and the message "The port <port> is in use.". Each
 * other error of `serve` rejects. If `listening` throws, the server closes, and the call rejects with that error. Give
 * the capability `finishAfterCancel: true`, so that the call ends when the server is closed.
 */
export async function serveUntilCancelled(
  handler: WebHandler | Routes,
  options: (ServeOptions | UnixServeOptions | ListenerServeOptions) & UntilCancelled,
): Promise<Result<null, never> | CallFailure> {
  const served = await serve(handler, options).catch((error: unknown) => {
    const failure = portInUse(error);
    if (failure === undefined) throw error;
    return failure;
  });
  if ("kind" in served) return served;
  try {
    options.listening?.(served);
    if (!options.signal.aborted) await new Promise((resolve) => options.signal.addEventListener("abort", resolve, { once: true }));
  } finally {
    await served.close();
  }
  return ok(null);
}

/**
 * A fetch that sends each request with plain HTTP/1.1 through the Unix socket at `path`. The URL of the request gives
 * its path and its `Host` header. Give it to `httpClient`, for example
 * `httpClient("http://localhost/cli", { fetch: unixSocketFetch("/run/app.sock") })`. A socket that does not exist
 * rejects, as a server that does not answer.
 */
export function unixSocketFetch(path: string): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body = request.body === null ? undefined : Buffer.from(await request.arrayBuffer());
    return new Promise((resolve, reject) => {
      const outgoing = httpRequest(
        { socketPath: path, method: request.method, path: `${url.pathname}${url.search}`, headers: { ...Object.fromEntries(request.headers), host: url.host }, signal: request.signal },
        (incoming) => {
          const status = incoming.statusCode ?? 502;
          const empty = request.method === "HEAD" || [101, 204, 205, 304].includes(status);
          resolve(new Response(empty ? null : bodyOf(incoming, () => incoming.destroy()), { status, statusText: incoming.statusMessage ?? "", headers: headersOf(incoming.rawHeaders) }));
        },
      );
      outgoing.on("error", reject);
      outgoing.end(body);
    });
  };
}

function headersOf(raw: readonly string[]): Headers {
  const headers = new Headers();
  for (let index = 0; index + 1 < raw.length; index += 2) headers.append(raw[index] ?? "", raw[index + 1] ?? "");
  return headers;
}

async function answer(incoming: IncomingMessage, outgoing: ServerResponse, route: (path: string) => WebHandler | undefined, closing: AbortSignal): Promise<void> {
  const abort = new AbortController();
  outgoing.on("close", () => {
    if (!outgoing.writableFinished) abort.abort();
  });
  let request: Request;
  try {
    request = requestOf(incoming, abort.signal, closing, () => bodyOf(incoming, () => incoming.resume()));
  } catch {
    outgoing.writeHead(400).end();
    return;
  }
  const handler = route(new URL(request.url).pathname);
  if (handler === undefined) {
    outgoing.writeHead(404).end();
    return;
  }
  try {
    await send(await handler(request), outgoing);
  } catch {
    if (outgoing.headersSent) outgoing.destroy();
    else outgoing.writeHead(500).end();
  }
}

async function send(response: Response, outgoing: ServerResponse): Promise<void> {
  outgoing.writeHead(response.status, response.statusText, outgoingHeaders(response));
  if (response.body === null) {
    outgoing.end();
    return;
  }
  // Send the headers at once, so that the client gets the response before the first chunk, for example a stream of
  // server-sent events that waits for its first event.
  outgoing.flushHeaders();
  const reader = response.body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  outgoing.on("close", cancel);
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (outgoing.destroyed) return;
      if (!outgoing.write(chunk.value)) await drained(outgoing);
    }
    outgoing.end();
  } finally {
    outgoing.off("close", cancel);
  }
}

function drained(outgoing: ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      outgoing.off("drain", done);
      outgoing.off("close", done);
      resolve();
    };
    outgoing.on("drain", done);
    outgoing.on("close", done);
  });
}

/** Node.js discards an unread request body after its response. */
function bodyOf(incoming: IncomingMessage, cancel: () => void): ReadableStream<Uint8Array> {
  let open = true;
  const close = (end: () => void) => {
    if (open) end();
    open = false;
  };
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        incoming.pause();
        incoming.on("data", (chunk: unknown) => {
          if (!open) return;
          if (!(chunk instanceof Uint8Array)) return close(() => controller.error(new TypeError("a chunk of the body is not bytes")));
          controller.enqueue(chunk);
          incoming.pause();
        });
        incoming.on("end", () => close(() => controller.close()));
        incoming.on("error", (error) => close(() => controller.error(error)));
      },
      pull() {
        incoming.resume();
      },
      cancel() {
        open = false;
        cancel();
      },
    },
    { highWaterMark: 0 },
  );
}
