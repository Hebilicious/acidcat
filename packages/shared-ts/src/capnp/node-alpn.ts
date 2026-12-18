import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createHttp2Server } from "node:http2";
import type { Http2ServerRequest, Http2ServerResponse, ServerHttp2Session } from "node:http2";
import type { AddressInfo, Socket } from "node:net";
import { createServer as tlsCreateServer } from "node:tls";
import type { TLSSocket } from "node:tls";

import { CAPNP_TLS_ALPN, TLS_HANDSHAKE_TIMEOUT_MS_DEFAULT } from "@acid-cat/spec-ts";

import { baseUrl, outgoingHeaders, requestOf, router } from "../node-server.ts";
import type { CustomListener, TlsOptions } from "../node-server.ts";
import { attachNodeWebSockets } from "../node-ws.ts";
import { servedUntil } from "../server-closing.ts";
import type { CapnpConnectionTransport } from "./framing.ts";
import { checkCapnpFraming, streamCapnpTransport } from "./node-transport.ts";
import { serveCapnpConnection } from "./server.ts";
import type { CapnpConnectionServerOptions, CapnpServedConnection } from "./server.ts";

export type NodeAlpnWebHandler = (request: Request) => Promise<Response> | Response;

export interface NodeAlpnRoutes {
  readonly [prefix: string]: NodeAlpnWebHandler;
}

export interface NodeTlsAlpnServeOptions {
  readonly port?: number | undefined;
  readonly hostname?: string | undefined;
  readonly listener?: CustomListener | undefined;
  readonly tls: TlsOptions;
  readonly handshakeTimeoutMs?: number | undefined;
  readonly packed?: boolean | undefined;
  readonly zstd?: boolean | undefined;
  readonly zstdStream?: boolean | undefined;
}

export interface NodeTlsAlpnServed extends AsyncDisposable {
  readonly address: string;
  readonly port: number;
  readonly url: string;
  readonly close: () => Promise<void>;
}

const HTTP2_FORBIDDEN_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
]);

function isAddressInfo(address: string | AddressInfo | null): address is AddressInfo {
  return typeof address === "object" && address !== null;
}

function mergeAlpnProtocols(existing: TlsOptions["ALPNProtocols"]): readonly string[] {
  const result: string[] = [];
  const existingStrings: string[] = [];
  if (Array.isArray(existing)) {
    for (const item of existing) {
      if (typeof item === "string") existingStrings.push(item);
    }
  }
  for (const proto of [CAPNP_TLS_ALPN, "h2", "http/1.1"]) {
    if (!existingStrings.includes(proto)) result.push(proto);
  }
  for (const proto of existingStrings) {
    if (!result.includes(proto)) result.push(proto);
  }
  return result;
}

export async function serveTlsAlpnNode(
  connectionOptions: CapnpConnectionServerOptions,
  handler: NodeAlpnWebHandler | NodeAlpnRoutes,
  serveOptions: NodeTlsAlpnServeOptions,
): Promise<NodeTlsAlpnServed> {
  checkCapnpFraming(
    serveOptions.packed === true,
    serveOptions.zstd === true,
    serveOptions.zstdStream === true,
    false,
  );
  const route = router(handler);
  const closing = new AbortController();
  const activeCapnp = new Set<CapnpServedConnection>();
  const activeH1 = new Set<Promise<void>>();
  const activeH2 = new Set<Promise<void>>();
  const h2Sessions = new Set<ServerHttp2Session>();
  const openSockets = new Set<Socket>();

  const attachCapnp = (transport: CapnpConnectionTransport) => {
    const listeners: ((error?: Error) => void)[] = [];
    const served = serveCapnpConnection(
      {
        ...transport,
        onClose: (onClose) => listeners.push(onClose),
      },
      {
        ...connectionOptions,
        closing: closing.signal,
      },
    );
    activeCapnp.add(served);
    transport.onClose((error) => {
      activeCapnp.delete(served);
      for (const notify of listeners) notify(error);
    });
  };

  const h1Server = createHttpServer({ keepAliveTimeout: 0 }, (incoming, outgoing) => {
    const done = answerHttp1(incoming, outgoing, route, closing.signal).finally(() => {
      activeH1.delete(done);
      if (closing.signal.aborted) h1Server.closeIdleConnections();
    });
    activeH1.add(done);
  });
  const ws = attachNodeWebSockets(h1Server, route, closing.signal);

  const h2Server = createHttp2Server();
  h2Server.on("session", (session) => {
    h2Sessions.add(session);
    session.once("close", () => h2Sessions.delete(session));
    session.on("error", () => undefined);
  });
  h2Server.on("request", (incoming, outgoing) => {
    const done = answerHttp2(incoming, outgoing, route, closing.signal).finally(() => {
      activeH2.delete(done);
    });
    activeH2.add(done);
  });

  const tlsServer = tlsCreateServer(
    {
      ...serveOptions.tls,
      minVersion: serveOptions.tls.minVersion ?? "TLSv1.3",
      ALPNProtocols: mergeAlpnProtocols(serveOptions.tls.ALPNProtocols),
      handshakeTimeout: serveOptions.handshakeTimeoutMs ?? TLS_HANDSHAKE_TIMEOUT_MS_DEFAULT,
    },
    (socket: TLSSocket) => {
      if (closing.signal.aborted) {
        socket.destroy();
        return;
      }
      const proto = socket.alpnProtocol;
      if (proto === CAPNP_TLS_ALPN) {
        attachCapnp(
          streamCapnpTransport(
            socket,
            connectionOptions.limits,
            serveOptions.packed,
            serveOptions.zstd,
            serveOptions.zstdStream,
          ),
        );
        return;
      }
      if (proto === "h2") {
        h2Server.emit("connection", socket);
        return;
      }
      if (proto === "http/1.1" || proto === false || proto === "") {
        h1Server.emit("connection", socket);
        return;
      }
      socket.destroy();
    },
  );
  tlsServer.on("connection", (raw: Socket) => {
    raw.setNoDelay(true);
    openSockets.add(raw);
    raw.once("close", () => openSockets.delete(raw));
  });
  tlsServer.on("tlsClientError", (_error, socket) => {
    socket.destroy();
  });

  await new Promise<void>((resolve, reject) => {
    tlsServer.once("error", reject);
    if (serveOptions.listener !== undefined) {
      tlsServer.listen(serveOptions.listener, () => {
        tlsServer.off("error", reject);
        resolve();
      });
    } else {
      tlsServer.listen(serveOptions.port ?? 0, serveOptions.hostname ?? "127.0.0.1", () => {
        tlsServer.off("error", reject);
        resolve();
      });
    }
  });

  const rawAddr = tlsServer.address();
  const port = isAddressInfo(rawAddr) ? rawAddr.port : 0;
  const host = serveOptions.hostname ?? (isAddressInfo(rawAddr) ? rawAddr.address : "127.0.0.1");
  const address = `${host.includes(":") ? `[${host}]` : host}:${port}`;
  const url = baseUrl(host, port, true);

  let closedPromise: Promise<void> | undefined;
  const close = () => {
    if (closedPromise !== undefined) return closedPromise;
    closedPromise = (async () => {
      closing.abort();
      const tlsClosed = new Promise<void>((resolve) => tlsServer.close(() => resolve()));
      h1Server.closeIdleConnections();
      await Promise.allSettled([
        ...Array.from(activeCapnp, (conn) => conn.closeGracefully()),
        ...activeH1,
        ...activeH2,
        ws.waitForClose(),
      ]);
      await Promise.allSettled(
        Array.from(
          h2Sessions,
          (session) =>
            new Promise<void>((resolve) => {
              if (session.destroyed || session.closed) {
                resolve();
                return;
              }
              session.close(() => resolve());
            }),
        ),
      );
      for (const raw of openSockets) raw.destroy();
      await tlsClosed;
    })();
    return closedPromise;
  };

  return {
    address,
    port,
    url,
    close,
    async [Symbol.asyncDispose]() {
      await close();
    },
  };
}

async function answerHttp1(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  route: (path: string) => NodeAlpnWebHandler | undefined,
  closing: AbortSignal,
): Promise<void> {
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
    const response = await handler(request);
    outgoing.writeHead(response.status, response.statusText, outgoingHeaders(response));
    await writeResponseBody(response, outgoing);
  } catch {
    if (outgoing.headersSent) outgoing.destroy();
    else outgoing.writeHead(500).end();
  }
}

async function answerHttp2(
  incoming: Http2ServerRequest,
  outgoing: Http2ServerResponse,
  route: (path: string) => NodeAlpnWebHandler | undefined,
  closing: AbortSignal,
): Promise<void> {
  const abort = new AbortController();
  outgoing.on("close", () => {
    if (!outgoing.writableFinished) abort.abort();
  });
  let request: Request;
  try {
    request = h2RequestOf(incoming, abort.signal, closing);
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
    const response = await handler(request);
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(outgoingHeaders(response))) {
      if (!HTTP2_FORBIDDEN_HEADERS.has(name.toLowerCase())) headers[name] = value;
    }
    outgoing.writeHead(response.status, headers);
    await writeResponseBody(response, outgoing);
  } catch {
    if (outgoing.headersSent) outgoing.destroy();
    else outgoing.writeHead(500).end();
  }
}

function h2RequestOf(incoming: Http2ServerRequest, signal: AbortSignal, closing: AbortSignal): Request {
  const authority = incoming.authority || incoming.headers.host || "localhost";
  const url = new URL(incoming.url || "/", `https://${authority}`);
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (name.startsWith(":")) continue;
    if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
    else if (value !== undefined) headers.set(name, value);
  }
  const method = incoming.method || "GET";
  const init: RequestInit = { method, headers, signal };
  if (method === "GET" || method === "HEAD") return servedUntil(new Request(url, init), closing);
  const withBody: RequestInit & { readonly duplex: "half" } = {
    ...init,
    body: bodyOf(incoming, () => incoming.resume()),
    duplex: "half",
  };
  return servedUntil(new Request(url, withBody), closing);
}

interface WritableResponse {
  readonly destroyed: boolean;
  flushHeaders(): void;
  write(chunk: Uint8Array): boolean;
  end(): unknown;
  on(event: "close" | "drain", listener: () => void): unknown;
  off(event: "close" | "drain", listener: () => void): unknown;
}

async function writeResponseBody(response: Response, outgoing: WritableResponse): Promise<void> {
  if (response.body === null) {
    outgoing.end();
    return;
  }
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

function drained(outgoing: WritableResponse): Promise<void> {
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

interface ReadableRequest {
  pause(): unknown;
  resume(): unknown;
  on(event: "data", listener: (chunk: unknown) => void): unknown;
  on(event: "end", listener: () => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
}

function bodyOf(incoming: ReadableRequest, cancel: () => void): ReadableStream<Uint8Array> {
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
