import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { attachNodeWebSockets } from "@acid-cat/shared-ts/node-ws";

export interface Served {
  /** The base URL, for example `http://127.0.0.1:40123`. */
  readonly url: string;
  close(): Promise<void>;
}

export type WebHandler = (request: Request) => Promise<Response> | Response;

/** Handlers by path prefix, for example `{ "/mcp": mcp, "/api": http }`. The longest prefix that matches gets the request. */
export interface Routes {
  readonly [prefix: string]: WebHandler;
}

/** Serve one handler for all paths, or handlers by path prefix, on `127.0.0.1` and a free port. */
export function serve(handler: WebHandler | Routes): Promise<Served> {
  const routes: Routes = typeof handler === "function" ? { "/": handler } : handler;
  const prefixes = Object.keys(routes).sort((a, b) => b.length - a.length);
  // With `keepAliveTimeout: 0`, Node.js closes no idle connection and sends no `Keep-Alive` header, so a client never
  // sends a request on a connection at the moment when the server closes it. `close` ends only the connections that are
  // idle at that moment, so each other connection ends when both its request and its response are complete.
  const server = createServer({ keepAliveTimeout: 0 }, (incoming, outgoing) => {
    const closeIfIdle = () => server.listening || server.closeIdleConnections();
    incoming.on("end", closeIfIdle);
    outgoing.on("finish", closeIfIdle);
    void answer(incoming, outgoing, prefixes, routes);
  });
  const route = (pathname: string) => {
    const prefix = prefixes.find((candidate) => candidate === "/" || pathname === candidate || pathname.startsWith(`${candidate}/`));
    return prefix === undefined ? undefined : routes[prefix];
  };
  const closing = new AbortController();
  const ws = attachNodeWebSockets(server, route, closing.signal);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: async () => {
          closing.abort();
          await Promise.all([new Promise<void>((done) => server.close(() => done())), ws.waitForClose()]);
        },
      });
    });
  });
}

async function answer(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  prefixes: readonly string[],
  routes: Routes,
): Promise<void> {
  const url = new URL(incoming.url ?? "/", `http://${incoming.headers.host ?? "127.0.0.1"}`);
  const prefix = prefixes.find(
    (candidate) => candidate === "/" || url.pathname === candidate || url.pathname.startsWith(`${candidate}/`),
  );
  const handler = prefix === undefined ? undefined : routes[prefix];
  if (handler === undefined) {
    outgoing.writeHead(404).end();
    return;
  }
  const abort = new AbortController();
  outgoing.on("close", () => {
    if (!outgoing.writableFinished) abort.abort();
  });
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
    else if (value !== undefined) headers.set(name, value);
  }
  const hasBody = incoming.method !== "GET" && incoming.method !== "HEAD";
  const init: RequestInit = { method: incoming.method ?? "GET", headers, signal: abort.signal };
  // A request with a stream body must have `duplex: "half"`. The type RequestInit of the DOM library does not declare it.
  const withBody = (): RequestInit & { readonly duplex: "half" } => ({ ...init, body: bodyOf(incoming), duplex: "half" });
  const request = new Request(url, hasBody ? withBody() : init);
  try {
    const response = await handler(request);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body === null) {
      outgoing.end();
      return;
    }
    // Send the headers before the first chunk, so that the client of a stream of server-sent events gets the status
    // before the first message.
    outgoing.flushHeaders();
    const reader = response.body.getReader();
    abort.signal.addEventListener("abort", () => void reader.cancel().catch(() => undefined), { once: true });
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) outgoing.write(chunk.value);
    outgoing.end();
  } catch {
    if (!outgoing.headersSent) outgoing.writeHead(500);
    outgoing.end();
  }
}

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
