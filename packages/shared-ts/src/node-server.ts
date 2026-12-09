import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage, Server as HttpServer, ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { Server as HttpsServer, ServerOptions as HttpsServerOptions } from "node:https";
import type { Server as NetServer } from "node:net";

import { callFailure } from "@acid-cat/spec-ts";
import type { CallFailure } from "@acid-cat/spec-ts";

import { servedUntil } from "./server-closing.ts";

export type NodeHttpServer = HttpServer | HttpsServer;

export type TlsOptions = HttpsServerOptions;

export type CustomListener = NetServer | { readonly fd: number };

export const baseUrl = (host: string, port: number, tls = false): string =>
  `${tls ? "https" : "http"}://${host.includes(":") ? `[${host}]` : host}:${port}`;

export type ServedAddress = { readonly url: string; readonly port: number } | { readonly url: string; readonly path: string };

export function servedAddress(server: NodeHttpServer, tls: boolean, fallbackHost?: string): ServedAddress {
  const address = server.address();
  if (typeof address === "string") {
    return { url: `${tls ? "https" : "http"}://localhost`, path: address };
  }
  const host = fallbackHost ?? (address?.address || "127.0.0.1");
  const port = address?.port ?? 0;
  return { url: baseUrl(host, port, tls), port };
}

export function portInUse(error: unknown): CallFailure | undefined {
  if (error instanceof Error && "code" in error && error.code === "EADDRINUSE" && "port" in error && typeof error.port === "number") {
    return callFailure("unavailable", `The port ${error.port} is in use.`);
  }
  return undefined;
}

// With `keepAliveTimeout: 0`, Node.js closes no idle connection and sends no `Keep-Alive` header, so a client never
// sends a request on a connection at the moment when the server closes it. `close` ends only the connections that are
// idle at that moment, so each other connection ends when both its request and its response are complete.
export function nodeServer(answer: (incoming: IncomingMessage, outgoing: ServerResponse) => void, tls?: TlsOptions): NodeHttpServer {
  const handle = (incoming: IncomingMessage, outgoing: ServerResponse) => {
    const closeIfIdle = () => server.listening || server.closeIdleConnections();
    incoming.on("end", closeIfIdle);
    outgoing.on("finish", closeIfIdle);
    answer(incoming, outgoing);
  };
  const server: NodeHttpServer = tls === undefined ? createHttpServer({ keepAliveTimeout: 0 }, handle) : createHttpsServer({ ...tls, keepAliveTimeout: 0 }, handle);
  return server;
}

export function outgoingHeaders(response: Response): Record<string, string | string[]> {
  const headers: Record<string, string | string[]> = {};
  for (const [name, value] of response.headers) if (name !== "set-cookie") headers[name] = value;
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) headers["set-cookie"] = cookies;
  return headers;
}

type Routes<Handler> = { readonly [prefix: string]: Handler };

export function router<Handler extends (request: Request) => unknown>(handler: Handler | Routes<Handler>): (path: string) => Handler | undefined {
  if (typeof handler === "function") return () => handler;
  const prefixes = Object.keys(handler).sort((a, b) => b.length - a.length);
  const matches = (path: string, prefix: string) =>
    prefix.endsWith("/") ? path.startsWith(prefix) || path === prefix.slice(0, -1) : path === prefix || path.startsWith(`${prefix}/`);
  return (path) => {
    const prefix = prefixes.find((candidate) => matches(path, candidate));
    return prefix === undefined ? undefined : handler[prefix];
  };
}

export function requestOf(incoming: IncomingMessage, signal: AbortSignal, closing: AbortSignal, bodyOf: () => ReadableStream<Uint8Array>): Request {
  const encrypted = "encrypted" in incoming.socket && incoming.socket.encrypted === true;
  const url = new URL(incoming.url ?? "/", `${encrypted ? "https" : "http"}://${incoming.headers.host ?? "localhost"}`);
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
    else if (value !== undefined) headers.set(name, value);
  }
  const method = incoming.method ?? "GET";
  const init: RequestInit = { method, headers, signal };
  if (method === "GET" || method === "HEAD") return servedUntil(new Request(url, init), closing);
  // A request with a stream body must have `duplex: "half"`. The type RequestInit of the DOM library does not declare it.
  const withBody: RequestInit & { readonly duplex: "half" } = { ...init, body: bodyOf(), duplex: "half" };
  return servedUntil(new Request(url, withBody), closing);
}
