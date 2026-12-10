import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

import { httpWebSocketUrl } from "@acid-cat/shared-ts/http-ws";
import { HTTP_WS_CLOSE_CODES, httpWsClientMessage } from "@acid-cat/spec-ts";

import { isObject, isStringArray, memberOf, parseJson, readJson } from "../json.ts";
import { abortable, Checks, expect, expectEqual, until } from "./check.ts";
import type { Check } from "./check.ts";
import { eventRequests, httpChannel, subscriptionOf } from "./mcp.ts";
import { sseReader } from "./sse.ts";
import { openReadyWs } from "./ws.ts";

const STOP_RULE = "spec/surfaces/README.md#remote-surfaces";
const WS_RULE = "spec/surfaces/http.md#websocket-events";

export interface StoppableServer {
  /** The base URL of the HTTP API, before `/capabilities`. */
  readonly http?: string | undefined;
  /** The URL of the MCP server, for example `http://127.0.0.1:40123/mcp`. */
  readonly mcp?: string | undefined;
  /** Stop the server gracefully. */
  stop(): Promise<void>;
}

/**
 * Starts a fresh server for each server-stop check, or a command that starts a server, writes one JSON line
 * `{"http":"...","mcp":"..."}` to standard output, and stops gracefully on `SIGTERM` or `SIGINT`.
 */
export type ServerStop = (() => Promise<StoppableServer>) | readonly string[];

function startFromCommand(
  command: readonly string[],
  startSignal: AbortSignal,
  lifetimeSignal: AbortSignal | undefined,
): Promise<StoppableServer> {
  const [program, ...args] = command;
  if (program === undefined) throw new Error("the command that starts the server is empty");
  const child = spawn(program, args, { stdio: ["ignore", "pipe", "pipe"] });
  const stderr: Buffer[] = [];
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));

  const exited = new Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, exitSignal) => resolve({ code, signal: exitSignal }));
  });
  exited.catch(() => undefined);

  const forceKill = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  };
  lifetimeSignal?.addEventListener("abort", forceKill, { once: true });

  const firstLine = new Promise<string>((resolve, reject) => {
    let buffer = "";
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      child.stdout.off("data", onData);
      resolve(buffer.slice(0, newline).trim());
    };
    child.stdout.on("data", onData);
    void exited.then(
      ({ code, signal: exitSignal }) => {
        child.stdout.off("data", onData);
        reject(new Error(`the server exited (${String(code ?? exitSignal)}) before writing its URLs: ${Buffer.concat(stderr).toString("utf8")}`));
      },
      reject,
    );
  });

  return abortable(firstLine, startSignal).then(
    (line) => {
      const parsed = parseJson(line);
      if (!isObject(parsed)) throw new Error(`the server must write a JSON object with http and/or mcp URLs, got ${JSON.stringify(line)}`);
      const http = typeof parsed.http === "string" ? parsed.http : undefined;
      const mcp = typeof parsed.mcp === "string" ? parsed.mcp : undefined;
      if (http === undefined && mcp === undefined) {
        throw new Error(`the server must write http and/or mcp string URLs, got ${JSON.stringify(parsed)}`);
      }
      return {
        http,
        mcp,
        async stop() {
          try {
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
            await (lifetimeSignal === undefined ? exited : abortable(exited, lifetimeSignal));
          } finally {
            forceKill();
            lifetimeSignal?.removeEventListener("abort", forceKill);
          }
        },
      };
    },
    (error: unknown) => {
      forceKill();
      lifetimeSignal?.removeEventListener("abort", forceKill);
      throw error;
    },
  );
}

async function httpWatching(base: string, signal: AbortSignal): Promise<readonly string[]> {
  const response = await fetch(`${base}/capabilities/fixture.watching`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
    signal,
  });
  const keys = memberOf(memberOf(await readJson(response), "value"), "keys");
  expect(isStringArray(keys), `fixture.watching must give a list of keys, got ${JSON.stringify(keys)}`);
  return keys;
}

export async function checkServerStop(
  serverStop: ServerStop,
  options: { readonly deadline: number; readonly signal?: AbortSignal | undefined },
): Promise<readonly Check[]> {
  const start = (signal: AbortSignal): Promise<StoppableServer> =>
    typeof serverStop === "function" ? abortable(serverStop(), signal) : startFromCommand(serverStop, signal, options.signal);

  let initial: StoppableServer | undefined;
  const httpChecks = new Checks("http", options.deadline, options.signal);
  const mcpChecks = new Checks("mcp", options.deadline, options.signal);

  const probe = new Checks("server-stop", options.deadline, options.signal);
  await probe.run("a stoppable server starts and provides at least one surface URL", STOP_RULE, async (signal) => {
    const started = await start(signal);
    if (started.http === undefined && started.mcp === undefined) {
      await started.stop();
      throw new Error("the stoppable server gave neither http nor mcp");
    }
    initial = started;
  });
  if (initial === undefined) return probe.results;

  const hasHttp = initial.http !== undefined;
  const hasMcp = initial.mcp !== undefined;
  let reuse: StoppableServer | undefined = initial;
  const take = async (signal: AbortSignal): Promise<StoppableServer> => {
    if (reuse !== undefined) {
      const server = reuse;
      reuse = undefined;
      return server;
    }
    return start(signal);
  };

  if (hasHttp) {
    await httpChecks.run("stopping the server ends an open SSE subscription with event: complete", STOP_RULE, async (signal) => {
      const server = await take(signal);
      const controller = new AbortController();
      let stopped: Promise<void> | undefined;
      try {
        const base = server.http;
        expect(base !== undefined, "the stoppable server must give http");
        const key = randomUUID();
        const response = await fetch(`${base}/events/fixture.watch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ key }),
          signal: AbortSignal.any([signal, controller.signal]),
        });
        expectEqual(response.status, 200, "status");
        expect(response.headers.get("Content-Type")?.startsWith("text/event-stream") === true, `the media type must be text/event-stream, got ${response.headers.get("Content-Type")}`);
        const reader = sseReader(response);
        await until("fixture.watching gives the key", () => httpWatching(base, signal), (keys) => keys.includes(key), signal);
        stopped = server.stop();
        stopped.catch(() => undefined);
        const message = await reader.next();
        expect(message?.event === "complete", `expected event: complete, got ${JSON.stringify(message)}`);
        expectEqual(message.data, "", "the data of event: complete");
        expectEqual(await reader.next(), undefined, "the stream after event: complete");
        await abortable(stopped, signal);
      } finally {
        controller.abort();
        await abortable((stopped ?? server.stop()).catch(() => undefined), AbortSignal.timeout(options.deadline)).catch(() => undefined);
      }
    });

    await httpChecks.run("stopping the server ends an open capability availability stream with event: complete", STOP_RULE, async (signal) => {
      const server = await take(signal);
      const controller = new AbortController();
      let stopped: Promise<void> | undefined;
      try {
        const base = server.http;
        expect(base !== undefined, "the stoppable server must give http");
        const response = await fetch(`${base}/capabilities/stream`, {
          headers: { Accept: "text/event-stream" },
          signal: AbortSignal.any([signal, controller.signal]),
        });
        expectEqual(response.status, 200, "status");
        expect(response.headers.get("Content-Type")?.startsWith("text/event-stream") === true, `the media type must be text/event-stream, got ${response.headers.get("Content-Type")}`);
        const reader = sseReader(response);
        const initial = await reader.next();
        expectEqual(initial?.event, "next", "initial event on /capabilities/stream");
        stopped = server.stop();
        stopped.catch(() => undefined);
        let message = await reader.next();
        while (message?.event === "next") message = await reader.next();
        expect(message?.event === "complete", `expected event: complete, got ${JSON.stringify(message)}`);
        expectEqual(message.data, "", "the data of event: complete");
        expectEqual(await reader.next(), undefined, "the stream after event: complete");
        await abortable(stopped, signal);
      } finally {
        controller.abort();
        await abortable((stopped ?? server.stop()).catch(() => undefined), AbortSignal.timeout(options.deadline)).catch(() => undefined);
      }
    });

    await httpChecks.run("stopping the server ends an open WebSocket subscription with complete and closes with 1000", WS_RULE, async (signal) => {
      const server = await take(signal);
      let ws: Awaited<ReturnType<typeof openReadyWs>> | undefined;
      let stopped: Promise<void> | undefined;
      try {
        const base = server.http;
        expect(base !== undefined, "the stoppable server must give http");
        const key = randomUUID();
        ws = await openReadyWs(httpWebSocketUrl(base), signal);
        ws.send(httpWsClientMessage.subscribe("stop", "fixture.watch", { key }));
        expectEqual(await ws.next(signal), { type: "subscribed", id: "stop" }, "subscribed");
        await until("fixture.watching gives the key", () => httpWatching(base, signal), (keys) => keys.includes(key), signal);
        stopped = server.stop();
        stopped.catch(() => undefined);
        expectEqual(await ws.next(signal), { type: "complete", id: "stop" }, "complete");
        expectEqual((await ws.closed(signal)).code, HTTP_WS_CLOSE_CODES.normal, "close code");
        await abortable(stopped, signal);
      } finally {
        ws?.close();
        await abortable((stopped ?? server.stop()).catch(() => undefined), AbortSignal.timeout(options.deadline)).catch(() => undefined);
      }
    });
  }

  if (hasMcp) {
    await mcpChecks.run("stopping the server ends an open events/stream subscription with resultType: complete", STOP_RULE, async (signal) => {
      const server = await take(signal);
      let stream: Awaited<ReturnType<ReturnType<typeof httpChannel>["stream"]>> | undefined;
      let stopped: Promise<void> | undefined;
      try {
        const url = server.mcp;
        expect(url !== undefined, "the stoppable server must give mcp");
        const channel = httpChannel(url);
        const { watching } = eventRequests(channel);
        const key = randomUUID();
        const id = `conform-${randomUUID()}`;
        stream = await channel.stream(id, { name: "fixture.watch", arguments: { key } }, signal);
        const active = await stream.next();
        expect(active !== undefined && active.method === "notifications/events/active", `expected notifications/events/active, got ${JSON.stringify(active)}`);
        expectEqual(subscriptionOf(active), id, "the subscription id of notifications/events/active");
        await until("fixture.watching gives the key", () => watching(signal), (keys) => keys.includes(key), signal);
        stopped = server.stop();
        stopped.catch(() => undefined);
        const message = await stream.next();
        expect(message !== undefined && message.id === id, `expected the result of events/stream, got ${JSON.stringify(message)}`);
        expectEqual(memberOf(memberOf(message, "result"), "resultType"), "complete", "resultType");
        expectEqual(subscriptionOf(message), id, "the subscription id of the result");
        expectEqual(await stream.next(), undefined, "the stream after the result");
        await abortable(stopped, signal);
      } finally {
        await stream?.cancel();
        await abortable((stopped ?? server.stop()).catch(() => undefined), AbortSignal.timeout(options.deadline)).catch(() => undefined);
      }
    });
  }

  if (reuse !== undefined) await reuse.stop().catch(() => undefined);
  return [...httpChecks.results, ...mcpChecks.results];
}
