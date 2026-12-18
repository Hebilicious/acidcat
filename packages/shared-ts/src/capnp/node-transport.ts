import { unlink } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { connect as netConnect, createServer as netCreateServer } from "node:net";
import type { AddressInfo, Socket } from "node:net";
import type { Duplex } from "node:stream";
import { connect as tlsConnect, createServer as tlsCreateServer } from "node:tls";
import type { ConnectionOptions as TlsConnectOptions } from "node:tls";
import { WebSocket, WebSocketServer } from "ws";
import {
  nodeWebSocketCapnpTransport as createRawNodeWsTransport,
  streamCapnpTransport as createRawStreamTransport,
} from "@acid-cat/capnp-ts/node";
import {
  CAPNP_TLS_ALPN,
  CAPNP_WS_CLOSE_CODES,
  CAPNP_WS_SUBPROTOCOL,
  isAllowedOrigin,
} from "@acid-cat/spec-ts";
import type { AllowedOrigins } from "@acid-cat/spec-ts";

import { resolveCapnpLimits } from "./framing.ts";
import type { CapnpConnectionTransport, CapnpLimits } from "./framing.ts";
import { serveCapnpConnection } from "./server.ts";
import type { CapnpConnectionServerOptions, CapnpServedConnection } from "./server.ts";
import type { CustomListener, TlsOptions } from "../node-server.ts";
import { zstdDuplex, zstdFraming } from "./zstd.ts";

export function checkCapnpFraming(packed: boolean, zstd: boolean, streaming: boolean, websocket: boolean): void {
  if ((zstd && streaming) || ((zstd || streaming) && (packed || websocket))) {
    throw new Error("Select one Zstandard mode on an unpacked TCP or Unix stream.");
  }
}

export function streamCapnpTransport(stream: Duplex, limits?: CapnpLimits, packed = false, zstd = false, zstdStream = false): CapnpConnectionTransport {
  checkCapnpFraming(packed, zstd, zstdStream, false);
  return createRawStreamTransport(zstdStream ? zstdDuplex(stream) : stream, resolveCapnpLimits(limits), zstd ? zstdFraming : packed);
}

export function serveCapnpSocket(
  socket: Duplex,
  connectionOptions: CapnpConnectionServerOptions,
  framing: { readonly packed?: boolean | undefined; readonly zstd?: boolean | undefined; readonly zstdStream?: boolean | undefined } = {},
): CapnpServedConnection {
  return serveCapnpConnection(
    streamCapnpTransport(socket, connectionOptions.limits, framing.packed, framing.zstd, framing.zstdStream),
    connectionOptions,
  );
}

export function nodeWebSocketCapnpTransport(ws: WebSocket, limits?: CapnpLimits, packed = false): CapnpConnectionTransport {
  return createRawNodeWsTransport(ws, resolveCapnpLimits(limits), CAPNP_WS_CLOSE_CODES, packed);
}

export interface NodeCapnpServeOptions {
  readonly port?: number | undefined;
  readonly hostname?: string | undefined;
  readonly unixPath?: string | undefined;
  readonly listener?: CustomListener | undefined;
  readonly tls?: TlsOptions | undefined;
  readonly websocket?: boolean | undefined;
  readonly websocketPath?: string | undefined;
  readonly allowedOrigins?: AllowedOrigins | undefined;
  readonly packed?: boolean | undefined;
  readonly zstd?: boolean | undefined;
  readonly zstdStream?: boolean | undefined;
}

export interface NodeCapnpServed extends AsyncDisposable {
  readonly address: string;
  readonly port?: number | undefined;
  readonly unixPath?: string | undefined;
  readonly url?: string | undefined;
  readonly close: () => Promise<void>;
}

function isAddressInfo(address: string | AddressInfo | null): address is AddressInfo {
  return typeof address === "object" && address !== null;
}

export function ensureAlpnProtocols(existing: TlsOptions["ALPNProtocols"], required: readonly string[]): readonly string[] {
  const existingStrings: string[] = [];
  const decoder = new TextDecoder();
  if (Array.isArray(existing)) {
    for (const item of existing) {
      if (typeof item === "string") {
        existingStrings.push(item);
      } else if (ArrayBuffer.isView(item)) {
        existingStrings.push(decoder.decode(new Uint8Array(item.buffer, item.byteOffset, item.byteLength)));
      }
    }
  } else if (ArrayBuffer.isView(existing)) {
    const bytes = new Uint8Array(existing.buffer, existing.byteOffset, existing.byteLength);
    let offset = 0;
    while (offset < bytes.length) {
      const length = bytes[offset] ?? 0;
      offset += 1;
      if (length === 0 || offset + length > bytes.length) break;
      existingStrings.push(decoder.decode(bytes.subarray(offset, offset + length)));
      offset += length;
    }
  }
  const result: string[] = [];
  for (const proto of required) {
    if (!result.includes(proto)) result.push(proto);
  }
  for (const proto of existingStrings) {
    if (!result.includes(proto)) result.push(proto);
  }
  return result;
}

export interface CapnpConnectionTracker {
  readonly attach: (transport: CapnpConnectionTransport) => void;
  readonly closeAll: () => Promise<void>;
}

export function createCapnpConnectionTracker(
  connectionOptions: CapnpConnectionServerOptions,
  closing: AbortSignal,
): CapnpConnectionTracker {
  const active = new Set<CapnpServedConnection>();
  return {
    attach(transport) {
      const listeners: ((error?: Error) => void)[] = [];
      const served = serveCapnpConnection(
        {
          ...transport,
          onClose: (handler) => listeners.push(handler),
        },
        {
          ...connectionOptions,
          closing,
        },
      );
      active.add(served);
      transport.onClose((error) => {
        active.delete(served);
        for (const notify of listeners) notify(error);
      });
    },
    async closeAll() {
      await Promise.allSettled([...active].map((conn) => conn.closeGracefully()));
    },
  };
}

export async function serveCapnpNode(
  connectionOptions: CapnpConnectionServerOptions,
  serveOptions: NodeCapnpServeOptions = {},
): Promise<NodeCapnpServed> {
  checkCapnpFraming(serveOptions.packed === true, serveOptions.zstd === true, serveOptions.zstdStream === true, serveOptions.websocket === true);
  const closing = new AbortController();
  const tracker = createCapnpConnectionTracker(connectionOptions, closing.signal);

  if (serveOptions.websocket === true) {
    const wsPath = serveOptions.websocketPath ?? "/capnp";
    const resolvedLimits = resolveCapnpLimits(connectionOptions.limits);
    const httpServer = serveOptions.tls !== undefined
      ? createHttpsServer({
          cert: serveOptions.tls.cert,
          key: serveOptions.tls.key,
          ca: serveOptions.tls.ca,
          minVersion: serveOptions.tls.minVersion ?? "TLSv1.3",
          maxVersion: serveOptions.tls.maxVersion,
          requestCert: serveOptions.tls.requestCert,
          rejectUnauthorized: serveOptions.tls.rejectUnauthorized,
        }, (_req, res) => {
          res.writeHead(426, { "content-type": "application/json" });
          res.end(JSON.stringify({ message: "WebSocket upgrade required." }));
        })
      : createHttpServer((_req, res) => {
          res.writeHead(426, { "content-type": "application/json" });
          res.end(JSON.stringify({ message: "WebSocket upgrade required." }));
        });

    const wss = new WebSocketServer({
      noServer: true,
      maxPayload: resolvedLimits.maxMessageBytes + 1,
      handleProtocols: (protocols) => (protocols.has(CAPNP_WS_SUBPROTOCOL) ? CAPNP_WS_SUBPROTOCOL : false),
    });

    httpServer.on("upgrade", (req: IncomingMessage, socket, head) => {
      if (closing.signal.aborted) {
        socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      const reqPath = new URL(req.url ?? "/", "http://localhost").pathname;
      if (reqPath !== wsPath) {
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      const origin = req.headers.origin;
      if (origin !== undefined && serveOptions.allowedOrigins !== undefined) {
        const probeReq = new Request(`http://${req.headers.host ?? "localhost"}${req.url ?? "/"}`, {
          headers: { origin },
        });
        if (!isAllowedOrigin(origin, probeReq, serveOptions.allowedOrigins)) {
          socket.write("HTTP/1.1 403 Forbidden\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        tracker.attach(nodeWebSocketCapnpTransport(ws, connectionOptions.limits, serveOptions.packed === true));
      });
    });

    await new Promise<void>((resolve, reject) => {
      httpServer.once("error", reject);
      if (serveOptions.listener !== undefined) {
        httpServer.listen(serveOptions.listener, () => {
          httpServer.off("error", reject);
          resolve();
        });
      } else if (serveOptions.unixPath !== undefined) {
        httpServer.listen(serveOptions.unixPath, () => {
          httpServer.off("error", reject);
          resolve();
        });
      } else {
        httpServer.listen(serveOptions.port ?? 0, serveOptions.hostname ?? "127.0.0.1", () => {
          httpServer.off("error", reject);
          resolve();
        });
      }
    });

    const rawAddr = httpServer.address();
    const scheme = serveOptions.tls !== undefined ? "wss" : "ws";
    const port = isAddressInfo(rawAddr) ? rawAddr.port : undefined;
    const host = serveOptions.hostname ?? "127.0.0.1";
    const url = port !== undefined ? `${scheme}://${host}:${port}${wsPath}` : undefined;
    const address = url ?? serveOptions.unixPath ?? "";

    const close = async () => {
      closing.abort();
      await tracker.closeAll();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      if (serveOptions.unixPath !== undefined) {
        await unlink(serveOptions.unixPath).catch(() => {});
      }
    };

    return {
      address,
      port,
      unixPath: serveOptions.unixPath,
      url,
      close,
      async [Symbol.asyncDispose]() {
        await close();
      },
    };
  }

  const server = serveOptions.tls !== undefined
    ? tlsCreateServer(
        {
          cert: serveOptions.tls.cert,
          key: serveOptions.tls.key,
          ca: serveOptions.tls.ca,
          minVersion: serveOptions.tls.minVersion ?? "TLSv1.3",
          maxVersion: serveOptions.tls.maxVersion,
          requestCert: serveOptions.tls.requestCert,
          rejectUnauthorized: serveOptions.tls.rejectUnauthorized,
          ALPNProtocols: ensureAlpnProtocols(serveOptions.tls.ALPNProtocols, [CAPNP_TLS_ALPN]),
        },
        (socket) => {
          if (closing.signal.aborted) {
            socket.destroy();
            return;
          }
          tracker.attach(streamCapnpTransport(socket, connectionOptions.limits, serveOptions.packed, serveOptions.zstd, serveOptions.zstdStream));
        },
      )
    : netCreateServer((socket: Socket) => {
        if (closing.signal.aborted) {
          socket.destroy();
          return;
        }
        socket.setNoDelay(true);
        tracker.attach(streamCapnpTransport(socket, connectionOptions.limits, serveOptions.packed, serveOptions.zstd, serveOptions.zstdStream));
      });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    if (serveOptions.listener !== undefined) {
      server.listen(serveOptions.listener, () => {
        server.off("error", reject);
        resolve();
      });
    } else if (serveOptions.unixPath !== undefined) {
      server.listen(serveOptions.unixPath, () => {
        server.off("error", reject);
        resolve();
      });
    } else {
      server.listen(serveOptions.port ?? 0, serveOptions.hostname ?? "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    }
  });

  const rawAddr = server.address();
  const port = isAddressInfo(rawAddr) ? rawAddr.port : undefined;
  const host = serveOptions.hostname ?? "127.0.0.1";
  const address = serveOptions.unixPath !== undefined
    ? `unix://${serveOptions.unixPath}`
    : `${serveOptions.tls !== undefined ? "capnp+tls" : "capnp"}://${host}:${port ?? 0}`;

  const close = async () => {
    closing.abort();
    await tracker.closeAll();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (serveOptions.unixPath !== undefined) {
      await unlink(serveOptions.unixPath).catch(() => {});
    }
  };

  return {
    address,
    port,
    unixPath: serveOptions.unixPath,
    close,
    async [Symbol.asyncDispose]() {
      await close();
    },
  };
}

export interface NodeCapnpConnectOptions {
  readonly host?: string | undefined;
  readonly port?: number | undefined;
  readonly unixPath?: string | undefined;
  readonly tls?: TlsConnectOptions | undefined;
  readonly websocketUrl?: string | undefined;
  readonly websocketHeaders?: { readonly [name: string]: string } | undefined;
  readonly limits?: CapnpLimits | undefined;
  readonly packed?: boolean | undefined;
  readonly zstd?: boolean | undefined;
  readonly zstdStream?: boolean | undefined;
}

export async function connectCapnpTransportNode(options: NodeCapnpConnectOptions): Promise<CapnpConnectionTransport> {
  const packed = options.packed === true;
  checkCapnpFraming(packed, options.zstd === true, options.zstdStream === true, options.websocketUrl !== undefined);
  if (options.websocketUrl !== undefined) {
    const ws = new WebSocket(options.websocketUrl, [CAPNP_WS_SUBPROTOCOL], {
      headers: options.websocketHeaders,
      ca: options.tls?.ca,
      cert: options.tls?.cert,
      key: options.tls?.key,
      rejectUnauthorized: options.tls?.rejectUnauthorized,
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => {
        ws.off("error", reject);
        resolve();
      });
      ws.once("error", reject);
    });
    return nodeWebSocketCapnpTransport(ws, options.limits, packed);
  }

  if (options.tls !== undefined) {
    const socket = await new Promise<Duplex>((resolve, reject) => {
      const tlsOpts: TlsConnectOptions = {
        minVersion: "TLSv1.3",
        ...options.tls,
        ALPNProtocols: [CAPNP_TLS_ALPN],
        ...(options.unixPath !== undefined ? { path: options.unixPath } : { host: options.host ?? "127.0.0.1", port: options.port }),
      };
      const conn = tlsConnect(tlsOpts, () => {
        conn.off("error", reject);
        resolve(conn);
      });
      conn.once("error", reject);
    });
    return streamCapnpTransport(socket, options.limits, packed, options.zstd, options.zstdStream);
  }

  const socket = await new Promise<Socket>((resolve, reject) => {
    const conn = options.unixPath !== undefined
      ? netConnect({ path: options.unixPath })
      : netConnect({ host: options.host ?? "127.0.0.1", port: options.port ?? 0 });
    conn.once("connect", () => {
      conn.off("error", reject);
      conn.setNoDelay(true);
      resolve(conn);
    });
    conn.once("error", reject);
  });
  return streamCapnpTransport(socket, options.limits, packed, options.zstd, options.zstdStream);
}
