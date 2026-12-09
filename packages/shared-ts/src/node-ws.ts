import { STATUS_CODES } from "node:http";
import type { IncomingMessage } from "node:http";
import { createConnection } from "node:net";
import type { Duplex } from "node:stream";

import { WebSocket as NodeWebSocket, WebSocketServer } from "ws";

import { httpWebSocketOf } from "./http-ws.ts";
import type { WebSocketFactory } from "./http-ws-client.ts";
import { requestOf } from "./node-server.ts";
import type { NodeHttpServer } from "./node-server.ts";

export function unixSocketWebSocket(path: string): WebSocketFactory {
  return (url, protocols) =>
    new NodeWebSocket(url, [...protocols], {
      createConnection: () => createConnection({ path }),
    });
}

export function attachNodeWebSockets(
  server: NodeHttpServer,
  route: (path: string) => object | undefined,
  closing: AbortSignal,
): { readonly waitForClose: () => Promise<void> } {
  const active = new Set<Promise<void>>();
  server.on("upgrade", (incoming: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (closing.aborted) {
      writeHttpRejection(socket, new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } }));
      return;
    }
    const abort = new AbortController();
    socket.on("close", () => abort.abort());
    let request: Request;
    try {
      request = requestOf(incoming, abort.signal, closing, () => new ReadableStream());
    } catch {
      writeHttpRejection(socket, new Response(null, { status: 400 }));
      return;
    }
    const matched = route(new URL(request.url).pathname);
    const wsHandler = matched === undefined ? undefined : httpWebSocketOf(matched);
    if (wsHandler === undefined) {
      writeHttpRejection(socket, new Response(null, { status: 404 }));
      return;
    }
    const screened = wsHandler.screenWebSocket(request);
    if (screened instanceof Response) {
      writeHttpRejection(socket, screened);
      return;
    }
    const wss = new WebSocketServer({
      noServer: true,
      maxPayload: screened.maximumBytes,
      handleProtocols: (protocols) => (screened.subprotocol !== undefined && protocols.has(screened.subprotocol) ? screened.subprotocol : false),
    });
    wss.handleUpgrade(incoming, socket, head, (ws) => {
      const done = wsHandler
        .webSocket(request, ws)
        .catch(() => undefined)
        .finally(() => {
          active.delete(done);
          wss.close();
        });
      active.add(done);
    });
  });
  return {
    waitForClose: async () => {
      await Promise.allSettled(active);
    },
  };
}

function writeHttpRejection(socket: Duplex, response: Response): void {
  void response
    .arrayBuffer()
    .then((buffer) => {
      const body = Buffer.from(buffer);
      const reason = response.statusText || STATUS_CODES[response.status] || "";
      const lines = [`HTTP/1.1 ${response.status} ${reason}`];
      response.headers.forEach((value, name) => lines.push(`${name}: ${value}`));
      lines.push(`content-length: ${body.byteLength}`, "connection: close", "", "");
      socket.write(Buffer.concat([Buffer.from(lines.join("\r\n")), body]), () => socket.end());
    })
    .catch(() => socket.destroy());
}
