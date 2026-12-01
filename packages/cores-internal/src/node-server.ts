import type { IncomingMessage } from "node:http";

import { callFailure } from "@acid-cat/spec-ts";
import type { CallFailure } from "@acid-cat/spec-ts";

import { servedUntil } from "./server-closing.ts";

/** The base URL of a server that listens on `host` and `port`. */
export const baseUrl = (host: string, port: number): string => `http://${host.includes(":") ? `[${host}]` : host}:${port}`;

/** The call failure of a server that cannot listen because its port is in use, or `undefined` for an other error. */
export function portInUse(error: unknown): CallFailure | undefined {
  if (error instanceof Error && "code" in error && error.code === "EADDRINUSE" && "port" in error && typeof error.port === "number") {
    return callFailure("unavailable", `The port ${error.port} is in use.`);
  }
  return undefined;
}

type Routes<Handler> = { readonly [prefix: string]: Handler };

/** The handler of each path: the one handler, or the handler of the longest prefix that matches. */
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

/** The request of a Node.js server, which closes with the server when `closing` aborts. */
export function requestOf(incoming: IncomingMessage, signal: AbortSignal, closing: AbortSignal, bodyOf: () => ReadableStream<Uint8Array>): Request {
  const url = new URL(incoming.url ?? "/", `http://${incoming.headers.host ?? "localhost"}`);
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
