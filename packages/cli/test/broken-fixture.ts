import { httpWebSocketOf } from "@acid-cat/shared-ts/http-ws";
import type { HttpWebSocketHandler } from "@acid-cat/shared-ts/http-ws";

import { createSession, httpHandler, installWebMcp, mcpHandler, memoryAttachmentStore } from "../../core-ts/src/index.ts";
import type { HttpHandler, McpHandler } from "../../core-ts/src/index.ts";
import { Holds, HoldsThatIgnoreCancellation, options, Watchers, WatchersThatIgnoreCancellation } from "../../core-ts/test/fixture.ts";
import type { Marker } from "../../core-ts/test/fixture.ts";
import { fixture } from "../../core-ts/test/fixture-skills.ts";
import { serve } from "../src/conform/serve.ts";
import type { WebHandler } from "../src/conform/serve.ts";
import type { WebMcpInstall } from "../src/conform/webmcp.ts";
import { isObject } from "../src/json.ts";
import { bundledProgram } from "./bundled-program.ts";

export const FAULTS = [
  "ignore-call-cancellation",
  "ignore-event-cancellation",
  "without-marker",
  "cancel-other-call",
  "end-call-twice",
  "occurrence-after-end",
  "wrong-heartbeat-grant",
] as const;

export type Fault = (typeof FAULTS)[number];

export const isFault = (value: string): value is Fault => FAULTS.some((fault) => fault === value);

class HoldsThatCancelOthers extends Holds {
  override hold(key: string, marker: string | undefined, signal: AbortSignal): Promise<void> {
    const releaseAll = () => {
      for (const held of this.held()) this.release(held);
    };
    signal.addEventListener("abort", releaseAll, { once: true });
    return super.hold(key, marker, signal).finally(() => signal.removeEventListener("abort", releaseAll));
  }
}

export function faultOptions(fault: Fault, { marker }: { readonly marker?: Marker } = {}) {
  switch (fault) {
    case "ignore-call-cancellation":
      return options(new HoldsThatIgnoreCancellation(marker), new Watchers(marker));
    case "ignore-event-cancellation":
      return options(new Holds(marker), new WatchersThatIgnoreCancellation(marker, { keepAlive: marker !== undefined }));
    case "without-marker":
      return options(new Holds(), new Watchers(marker));
    case "cancel-other-call":
      return options(new HoldsThatCancelOthers(marker), new Watchers(marker));
    case "end-call-twice":
    case "occurrence-after-end":
    case "wrong-heartbeat-grant":
      return options(new Holds(marker), new Watchers(marker));
  }
}

function attachHttpWebSocket(handler: WebHandler, ws: HttpWebSocketHandler): void {
  Object.assign(handler, { screenWebSocket: ws.screenWebSocket, webSocket: ws.webSocket });
}

function wrapHttp(inner: HttpHandler, wrap: (request: Request, next: HttpHandler) => Promise<Response>): WebHandler {
  const handler: WebHandler = (request) => wrap(request, inner);
  const ws = httpWebSocketOf(inner);
  if (ws !== undefined) attachHttpWebSocket(handler, ws);
  return handler;
}

function wrapEndCallTwice(inner: HttpHandler, base: string): WebHandler {
  return wrapHttp(inner, async (request, next) => {
    const response = await next(request);
    if (request.method !== "POST" || new URL(request.url).pathname !== `${base}/capabilities/fixture.refuse`) return response;
    const text = await response.text();
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    return new Response(`${text}${text}`, { status: response.status, headers });
  });
}

const EXTRA_TICK_FRAME = new TextEncoder().encode(
  `event: next\ndata: ${JSON.stringify({ name: "fixture.ticks", data: { n: 999 }, eventId: "999", timestamp: "2026-01-01T00:00:00.000Z", cursor: "999" })}\n\n`,
);

function wrapOccurrenceAfterEnd(inner: HttpHandler, base: string): WebHandler {
  return wrapHttp(inner, async (request, next) => {
    const response = await next(request);
    if (
      request.method !== "POST" ||
      new URL(request.url).pathname !== `${base}/events/fixture.ticks` ||
      response.status !== 200 ||
      response.headers.get("Content-Type")?.startsWith("text/event-stream") !== true ||
      response.body === null
    ) {
      return response;
    }
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        flush(controller) {
          controller.enqueue(EXTRA_TICK_FRAME);
        },
      }),
    );
    return new Response(body, { status: response.status, headers: response.headers });
  });
}

function rewriteHeartbeatGrant(frame: string): string {
  return frame
    .split("\n")
    .map((line) => {
      if (!line.startsWith("data:")) return line;
      const raw = line.slice("data:".length).replace(/^ /, "");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return line;
      }
      if (!isObject(parsed) || parsed.method !== "notifications/events/active" || !isObject(parsed.params) || typeof parsed.params.heartbeatMs !== "number") {
        return line;
      }
      return `data: ${JSON.stringify({ ...parsed, params: { ...parsed.params, heartbeatMs: 1 } })}`;
    })
    .join("\n");
}

function wrapWrongHeartbeatGrant(inner: WebHandler): WebHandler {
  return async (request) => {
    const response = await inner(request);
    if (response.status !== 200 || response.headers.get("Content-Type")?.startsWith("text/event-stream") !== true || response.body === null) {
      return response;
    }
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let buffer = "";
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          buffer += decoder.decode(chunk, { stream: true });
          for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
            const frame = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            controller.enqueue(encoder.encode(`${rewriteHeartbeatGrant(frame)}\n\n`));
          }
        },
        flush(controller) {
          buffer += decoder.decode();
          if (buffer.length > 0) controller.enqueue(encoder.encode(rewriteHeartbeatGrant(buffer)));
        },
      }),
    );
    return new Response(body, { status: response.status, headers: response.headers });
  };
}

function httpForFault(fault: Fault, base: string): WebHandler {
  const inner = httpHandler(fixture, { allowedOrigins: [], base, attachments: { store: memoryAttachmentStore(), maximumBytes: 1_048_576 }, ...faultOptions(fault) });
  if (fault === "end-call-twice") return wrapEndCallTwice(inner, base);
  if (fault === "occurrence-after-end") return wrapOccurrenceAfterEnd(inner, base);
  return inner;
}

function mcpForFault(fault: Fault): { readonly handler: WebHandler; readonly close: () => Promise<void> } {
  const inner: McpHandler = mcpHandler(fixture, { name: "fixture", version: "0.0.0", allowedOrigins: [], attachments: { store: memoryAttachmentStore() }, ...faultOptions(fault) });
  const handler: WebHandler = fault === "wrong-heartbeat-grant" ? wrapWrongHeartbeatGrant(inner) : inner;
  return { handler, close: () => inner.close() };
}

export interface BrokenFixture {
  mcpUrl(fault: Fault): string;
  httpUrl(fault: Fault): string;
  cliArgs(fault: Fault): readonly string[];
  mcpStdioArgs(fault: Fault): readonly string[];
  webmcp(fault: Fault): WebMcpInstall;
  close(): Promise<void>;
}

export async function startBrokenFixture(): Promise<BrokenFixture> {
  const routes: Record<string, WebHandler> = {};
  const closers: (() => Promise<void>)[] = [];

  for (const fault of FAULTS) {
    const mcp = mcpForFault(fault);
    routes[`/f/${fault}/mcp`] = mcp.handler;
    closers.push(mcp.close);
    const apiBase = `/f/${fault}/api`;
    routes[apiBase] = httpForFault(fault, apiBase);
  }

  const served = await serve(routes);

  return {
    mcpUrl: (fault) => `${served.url}/f/${fault}/mcp`,
    httpUrl: (fault) => `${served.url}/f/${fault}/api`,
    cliArgs: (fault) => [process.execPath, bundledProgram("test/broken-fixture-program.ts"), "cli", fault],
    mcpStdioArgs: (fault) => [process.execPath, bundledProgram("test/broken-fixture-program.ts"), "mcp-stdio", fault],
    webmcp: (fault) => (modelContext) => {
      const session = createSession(fixture, { target: "app", ...faultOptions(fault) });
      const installation = installWebMcp(session, { host: modelContext });
      if (installation === undefined) throw new Error("installWebMcp returned undefined");
      return async () => {
        await installation.dispose();
        await session.dispose();
      };
    },
    close: async () => {
      await served.close();
      await Promise.all(closers.map((close) => close()));
    },
  };
}
