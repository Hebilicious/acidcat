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
  CAPNP_WS_CLOSE_CODES,
  CAPNP_WS_SUBPROTOCOL,
  isAllowedOrigin,
} from "@acid-cat/spec-ts";
import type { AllowedOrigins } from "@acid-cat/spec-ts";

import {
  CapnpFramingError,
  inspectCapnpFrameLength,
  resolveCapnpLimits,
  StreamFrameDecoder,
} from "./framing.ts";
import type { CapnpConnectionTransport, CapnpLimits } from "./framing.ts";
import { serveCapnpConnection } from "./server.ts";
import type { CapnpConnectionServerOptions, CapnpServedConnection } from "./server.ts";
import type { TlsOptions } from "../node-server.ts";

export function streamCapnpTransport(stream: Duplex, limits?: CapnpLimits): CapnpConnectionTransport {
  const resolved = resolveCapnpLimits(limits);
  const decoder = new StreamFrameDecoder(resolved.maxMessageBytes);
  let frameHandler: ((frame: Uint8Array) => void) | undefined;
  let closeHandler: ((error?: Error) => void) | undefined;
  const queuedFrames: Uint8Array[] = [];
  let closed = false;

  const emitClose = (error?: Error) => {
    if (closed) return;
    closed = true;
    closeHandler?.(error);
  };

  stream.on("data", (chunk: Buffer | Uint8Array | string) => {
    if (closed) return;
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    let frames: readonly Uint8Array[];
    try {
      frames = decoder.push(bytes);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      stream.destroy(err);
      emitClose(err);
      return;
    }
    for (const frame of frames) {
      if (closed) break;
      if (frameHandler !== undefined) frameHandler(frame);
      else queuedFrames.push(frame);
    }
  });

  stream.on("end", () => emitClose());
  stream.on("close", () => emitClose());
  stream.on("error", (error: Error) => emitClose(error));

  return {
    send: (frame) => {
      if (closed || stream.destroyed) return;
      stream.write(frame);
    },
    onFrame: (handler) => {
      frameHandler = handler;
      while (queuedFrames.length > 0 && !closed) {
        const next = queuedFrames.shift();
        if (next !== undefined) handler(next);
      }
    },
    onClose: (handler) => {
      closeHandler = handler;
      if (closed) handler();
    },
    close: () => {
      if (closed) return;
      closed = true;
      stream.end();
      closeHandler?.();
    },
  };
}

export function nodeWebSocketCapnpTransport(ws: WebSocket, limits?: CapnpLimits): CapnpConnectionTransport {
  const resolved = resolveCapnpLimits(limits);
  let frameHandler: ((frame: Uint8Array) => void) | undefined;
  let closeHandler: ((error?: Error) => void) | undefined;
  const queuedFrames: Uint8Array[] = [];
  let closed = false;

  const emitClose = (error?: Error) => {
    if (closed) return;
    closed = true;
    closeHandler?.(error);
  };

  ws.on("message", (rawData, isBinary) => {
    if (closed) return;
    if (!isBinary) {
      ws.close(CAPNP_WS_CLOSE_CODES.unsupportedData, "Text frames are not allowed.");
      emitClose(new CapnpFramingError("malformed-frame", "Text frames are not allowed on Cap'n Proto WebSocket."));
      return;
    }
    const bytes = rawData instanceof Buffer
      ? new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength)
      : Array.isArray(rawData)
        ? new Uint8Array(Buffer.concat(rawData))
        : new Uint8Array(rawData);
    if (bytes.byteLength > resolved.maxMessageBytes) {
      ws.close(CAPNP_WS_CLOSE_CODES.messageTooBig, "Message exceeds limit.");
      emitClose(new CapnpFramingError("message-too-big", `Cap'n Proto message exceeds ${resolved.maxMessageBytes} bytes.`));
      return;
    }
    try {
      const expected = inspectCapnpFrameLength(bytes, resolved.maxMessageBytes);
      if (expected === undefined || expected !== bytes.byteLength) {
        ws.close(CAPNP_WS_CLOSE_CODES.protocolError, "Malformed Cap'n Proto frame.");
        emitClose(new CapnpFramingError("malformed-frame", "Malformed Cap'n Proto frame."));
        return;
      }
    } catch (error) {
      const code = error instanceof CapnpFramingError && error.code === "message-too-big"
        ? CAPNP_WS_CLOSE_CODES.messageTooBig
        : CAPNP_WS_CLOSE_CODES.protocolError;
      ws.close(code, error instanceof Error ? error.message : "Framing error.");
      emitClose(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    if (frameHandler !== undefined) frameHandler(bytes);
    else queuedFrames.push(bytes);
  });

  ws.on("close", () => emitClose());
  ws.on("error", (error) => emitClose(error));

  return {
    send: (frame) => {
      if (closed || ws.readyState !== WebSocket.OPEN) return;
      ws.send(frame, { binary: true });
    },
    onFrame: (handler) => {
      frameHandler = handler;
      while (queuedFrames.length > 0 && !closed) {
        const next = queuedFrames.shift();
        if (next !== undefined) handler(next);
      }
    },
    onClose: (handler) => {
      closeHandler = handler;
      if (closed) handler();
    },
    close: (code = CAPNP_WS_CLOSE_CODES.normal, reason = "") => {
      if (closed) return;
      closed = true;
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(code, reason);
        }
      } finally {
        closeHandler?.();
      }
    },
  };
}

export interface NodeCapnpServeOptions {
  readonly port?: number | undefined;
  readonly hostname?: string | undefined;
  readonly unixPath?: string | undefined;
  readonly tls?: TlsOptions | undefined;
  readonly websocket?: boolean | undefined;
  readonly websocketPath?: string | undefined;
  readonly allowedOrigins?: AllowedOrigins | undefined;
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

export async function serveCapnpNode(
  connectionOptions: CapnpConnectionServerOptions,
  serveOptions: NodeCapnpServeOptions = {},
): Promise<NodeCapnpServed> {
  const closing = new AbortController();
  const active = new Set<CapnpServedConnection>();

  const attachTransport = (transport: CapnpConnectionTransport) => {
    const served = serveCapnpConnection(transport, {
      ...connectionOptions,
      closing: closing.signal,
    });
    active.add(served);
    transport.onClose(() => active.delete(served));
  };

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
        attachTransport(nodeWebSocketCapnpTransport(ws, connectionOptions.limits));
      });
    });

    await new Promise<void>((resolve, reject) => {
      httpServer.once("error", reject);
      if (serveOptions.unixPath !== undefined) {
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
      await Promise.allSettled([...active].map((conn) => conn.closeGracefully()));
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
        },
        (socket) => {
          if (closing.signal.aborted) {
            socket.destroy();
            return;
          }
          attachTransport(streamCapnpTransport(socket, connectionOptions.limits));
        },
      )
    : netCreateServer((socket: Socket) => {
        if (closing.signal.aborted) {
          socket.destroy();
          return;
        }
        socket.setNoDelay(true);
        attachTransport(streamCapnpTransport(socket, connectionOptions.limits));
      });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    if (serveOptions.unixPath !== undefined) {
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
    await Promise.allSettled([...active].map((conn) => conn.closeGracefully()));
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
}

export async function connectCapnpTransportNode(options: NodeCapnpConnectOptions): Promise<CapnpConnectionTransport> {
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
    return nodeWebSocketCapnpTransport(ws, options.limits);
  }

  if (options.tls !== undefined) {
    const socket = await new Promise<Duplex>((resolve, reject) => {
      const tlsOpts: TlsConnectOptions = {
        minVersion: "TLSv1.3",
        ...options.tls,
        ...(options.unixPath !== undefined ? { path: options.unixPath } : { host: options.host ?? "127.0.0.1", port: options.port }),
      };
      const conn = tlsConnect(tlsOpts, () => {
        conn.off("error", reject);
        resolve(conn);
      });
      conn.once("error", reject);
    });
    return streamCapnpTransport(socket, options.limits);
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
  return streamCapnpTransport(socket, options.limits);
}
