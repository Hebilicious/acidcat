import assert from "node:assert/strict";
import { once } from "node:events";

import { HTTP_WS_SUBPROTOCOL, parseHttpWsServerMessage } from "../packages/spec-ts/src/index.ts";
import type { HttpWsServerMessage } from "../packages/spec-ts/src/index.ts";
import { WebSocket as NodeWebSocket } from "ws";

export class WsTestClient {
  readonly socket: NodeWebSocket;
  readonly #messages: HttpWsServerMessage[] = [];
  readonly #waiters: ((message: HttpWsServerMessage) => void)[] = [];
  readonly closed: Promise<{ readonly code: number; readonly reason: string }>;

  constructor(url: string, protocols: string | readonly string[] = HTTP_WS_SUBPROTOCOL, headers?: Record<string, string>) {
    this.socket = new NodeWebSocket(url, typeof protocols === "string" ? protocols : [...protocols], headers === undefined ? {} : { headers });
    this.socket.on("message", (data) => {
      const text =
        typeof data === "string"
          ? data
          : Buffer.isBuffer(data)
            ? data.toString("utf8")
            : Array.isArray(data)
              ? Buffer.concat(data).toString("utf8")
              : Buffer.from(data).toString("utf8");
      const parsed = parseHttpWsServerMessage(text);
      assert.ok(parsed !== undefined, `unexpected server frame: ${text}`);
      const waiter = this.#waiters.shift();
      if (waiter !== undefined) waiter(parsed);
      else this.#messages.push(parsed);
    });
    this.closed = new Promise((resolve) => {
      this.socket.once("close", (code, reason) => resolve({ code, reason: reason.toString("utf8") }));
    });
  }

  async open(): Promise<void> {
    if (this.socket.readyState !== NodeWebSocket.OPEN) await once(this.socket, "open");
  }

  send(text: string): void {
    this.socket.send(text);
  }

  async next(): Promise<HttpWsServerMessage> {
    const queued = this.#messages.shift();
    if (queued !== undefined) return queued;
    return new Promise((resolve) => this.#waiters.push(resolve));
  }

  /** The server sends a keepalive ping each time it sends nothing for its keepalive time, so a ping can come before any message. */
  async nextAfterPings(): Promise<HttpWsServerMessage> {
    let message: HttpWsServerMessage;
    do {
      message = await this.next();
    } while (message.type === "ping");
    return message;
  }

  close(): void {
    this.socket.close();
  }
}
