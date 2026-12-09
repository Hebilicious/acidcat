import { randomUUID } from "node:crypto";

import { httpWebSocketUrl } from "@acid-cat/shared-ts/http-ws";
import {
  HTTP_WS_CLOSE_CODES,
  HTTP_WS_PING,
  HTTP_WS_PONG,
  HTTP_WS_SUBPROTOCOL,
  httpWsClientMessage,
  parseHttpWsServerMessage,
} from "@acid-cat/spec-ts";
import type { HttpWsServerMessage, Occurrence } from "@acid-cat/spec-ts";
import { WebSocket as NodeWebSocket } from "ws";

import { isObject, parseJsonOrUndefined } from "../json.ts";
import { abortable, expect, expectEqual, expectOccurrence, FORBIDDEN_ORIGIN, until } from "./check.ts";
import type { Checks, StartsCounts } from "./check.ts";
import { callFailureKind } from "./lifecycle.ts";
import type { Session, Sessions, WatchTrace } from "./lifecycle.ts";

const WS_RULE = "spec/surfaces/http.md#websocket-events";

export interface WsClient {
  readonly protocol: string;
  send(data: string | Uint8Array): void;
  next(signal: AbortSignal): Promise<HttpWsServerMessage>;
  closed(signal: AbortSignal): Promise<{ readonly code: number; readonly reason: string }>;
  close(): void;
}

const rawText = (data: unknown): string =>
  typeof data === "string"
    ? data
    : Buffer.isBuffer(data)
      ? data.toString("utf8")
      : Array.isArray(data)
        ? Buffer.concat(data.filter((chunk): chunk is Uint8Array => chunk instanceof Uint8Array)).toString("utf8")
        : data instanceof ArrayBuffer
          ? Buffer.from(data).toString("utf8")
          : "";

export async function openWs(url: string, signal: AbortSignal): Promise<WsClient> {
  const socket = new NodeWebSocket(url, HTTP_WS_SUBPROTOCOL);
  const queue: HttpWsServerMessage[] = [];
  const waiters: { readonly resolve: (m: HttpWsServerMessage) => void; readonly reject: (e: Error) => void }[] = [];
  const closedDeferred = Promise.withResolvers<{ readonly code: number; readonly reason: string }>();
  let closeError: Error | undefined;
  const fail = (error: Error) => {
    closeError ??= error;
    for (const waiter of waiters.splice(0)) waiter.reject(error);
  };

  socket.on("message", (data, isBinary) => {
    if (isBinary) return fail(new Error("server sent a binary WebSocket frame"));
    const text = rawText(data);
    const parsed = parseHttpWsServerMessage(text);
    if (parsed === undefined) return fail(new Error(`server sent an invalid WebSocket message: ${text}`));
    const waiter = waiters.shift();
    if (waiter !== undefined) waiter.resolve(parsed);
    else queue.push(parsed);
  });
  socket.once("close", (code, reason) => {
    const result = { code, reason: reason.toString("utf8") };
    closedDeferred.resolve(result);
    fail(new Error(`WebSocket closed unexpectedly with code ${code}: ${result.reason}`));
  });
  socket.on("error", (error) => fail(error instanceof Error ? error : new Error(String(error))));

  await abortable(
    new Promise<void>((resolve, reject) => {
      if (socket.readyState === NodeWebSocket.OPEN) return resolve();
      socket.once("open", () => resolve());
      socket.once("error", (error) => reject(error instanceof Error ? error : new Error(String(error))));
      socket.once("unexpected-response", (_req, res) => reject(new Error(`unexpected HTTP status ${res.statusCode ?? 0} on WebSocket upgrade`)));
    }),
    signal,
  );

  return {
    get protocol() {
      return socket.protocol;
    },
    send: (data) => socket.send(data),
    async next(readSignal) {
      for (;;) {
        const message =
          queue.shift() ??
          (await abortable(
            new Promise<HttpWsServerMessage>((resolve, reject) => {
              if (closeError !== undefined) reject(closeError);
              else waiters.push({ resolve, reject });
            }),
            readSignal,
          ));
        if (message.type === "ping") {
          socket.send(HTTP_WS_PONG);
          continue;
        }
        return message;
      }
    },
    closed: (waitSignal) => abortable(closedDeferred.promise, waitSignal),
    close: () => {
      if (socket.readyState === NodeWebSocket.CONNECTING || socket.readyState === NodeWebSocket.OPEN) socket.close();
    },
  };
}

export async function openReadyWs(url: string, signal: AbortSignal): Promise<WsClient> {
  const ws = await openWs(url, signal);
  ws.send(httpWsClientMessage.connectionInit());
  expectEqual(await ws.next(signal), { type: "connection_ack" }, "response to connection_init");
  return ws;
}

async function expectNext(ws: WsClient, signal: AbortSignal, id: string, event: string): Promise<Occurrence> {
  const message = await ws.next(signal);
  expect(message.type === "next" && message.id === id, `expected next for ${id}, got ${JSON.stringify(message)}`);
  return expectOccurrence(message.payload, event);
}

function upgradeRejectionStatus(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<number> {
  return abortable(
    new Promise<number>((resolve, reject) => {
      const socket = new NodeWebSocket(url, HTTP_WS_SUBPROTOCOL, { headers });
      socket.once("unexpected-response", (req, res) => {
        const status = res.statusCode ?? 0;
        res.destroy();
        req.destroy();
        socket.terminate();
        resolve(status);
      });
      socket.once("open", () => {
        socket.close();
        reject(new Error("WebSocket upgrade unexpectedly succeeded"));
      });
      socket.once("error", (error) => reject(error instanceof Error ? error : new Error(String(error))));
    }),
    signal,
  );
}

function recordWs(ws: WsClient, session: Session): WsClient {
  const watches = new Map<string, WatchTrace>();
  return {
    get protocol() {
      return ws.protocol;
    },
    send(data) {
      if (typeof data === "string") {
        const parsed = parseJsonOrUndefined(data);
        if (isObject(parsed) && typeof parsed.id === "string") {
          if (parsed.type === "subscribe" && typeof parsed.event === "string") {
            const existing = watches.get(parsed.id);
            if (existing === undefined || existing.isEnded) {
              watches.set(parsed.id, session.watch(`subscribe ${parsed.event} (${parsed.id})`));
            }
          } else if (parsed.type === "complete") {
            watches.get(parsed.id)?.cancel();
          }
        }
      }
      ws.send(data);
    },
    async next(signal) {
      const message = await ws.next(signal);
      if (message.type === "subscribed") {
        watches.get(message.id)?.started();
      } else if (message.type === "next") {
        watches.get(message.id)?.occurrence();
      } else if (message.type === "complete") {
        watches.get(message.id)?.ended("complete");
      } else if (message.type === "error") {
        const watch = watches.get(message.id);
        if (watch !== undefined) {
          if (watch.hasStarted) watch.ended(message.payload.kind);
          else watch.failed(callFailureKind(message.payload.kind));
        }
      }
      return message;
    },
    async closed(signal) {
      const result = await ws.closed(signal);
      session.closes();
      return result;
    },
    close() {
      session.closes();
      ws.close();
    },
  };
}

export async function checkWebSocketEvents(
  checks: Checks,
  base: string,
  watching: (signal: AbortSignal) => Promise<readonly string[]>,
  signalKey: (signal: AbortSignal, key: string, value: string) => Promise<number>,
  starts: (signal: AbortSignal) => Promise<StartsCounts>,
  maximumBytes: number,
  sessions?: Sessions,
): Promise<void> {
  const url = httpWebSocketUrl(base);
  const count = (keys: readonly string[], key: string) => keys.filter((each) => each === key).length;
  const openRecordedReadyWs = async (signal: AbortSignal): Promise<WsClient> => {
    const ws = await openReadyWs(url, signal);
    return sessions === undefined ? ws : recordWs(ws, sessions.open("a WebSocket connection"));
  };
  const withWs = async <T>(open: (s: AbortSignal) => Promise<WsClient>, signal: AbortSignal, body: (ws: WsClient) => Promise<T>): Promise<T> => {
    const ws = await open(signal);
    try {
      return await body(ws);
    } finally {
      ws.close();
    }
  };

  await checks.run("a WebSocket upgrade from an origin that is not allowed is rejected with 403", WS_RULE, async (signal) => {
    expectEqual(await upgradeRejectionStatus(url, { Origin: FORBIDDEN_ORIGIN }, signal), 403, "status");
  });

  await checks.run("GET /events negotiates the subprotocol, answers ping with pong, and answers connection_init with connection_ack", WS_RULE, (signal) =>
    withWs((s) => openWs(url, s), signal, async (ws) => {
      expectEqual(ws.protocol, HTTP_WS_SUBPROTOCOL, "negotiated subprotocol");
      ws.send(HTTP_WS_PING);
      expectEqual(await ws.next(signal), { type: "pong" }, "response to ping before connection_init");
      ws.send(httpWsClientMessage.connectionInit());
      expectEqual(await ws.next(signal), { type: "connection_ack" }, "response to connection_init");
      ws.send(HTTP_WS_PING);
      expectEqual(await ws.next(signal), { type: "pong" }, "response to ping after connection_ack");
    }),
  );

  await checks.run("subscribe before connection_ack closes the WebSocket with 4401", WS_RULE, (signal) =>
    withWs((s) => openWs(url, s), signal, async (ws) => {
      ws.send(httpWsClientMessage.subscribe("early", "fixture.ticks", { count: 1 }));
      expectEqual((await ws.closed(signal)).code, HTTP_WS_CLOSE_CODES.unauthorized, "close code");
    }),
  );

  await checks.run("complete before connection_ack closes the WebSocket with 4401", WS_RULE, (signal) =>
    withWs((s) => openWs(url, s), signal, async (ws) => {
      ws.send(httpWsClientMessage.complete("early"));
      expectEqual((await ws.closed(signal)).code, HTTP_WS_CLOSE_CODES.unauthorized, "close code");
    }),
  );

  await checks.run("a second connection_init closes the WebSocket with 4429", WS_RULE, (signal) =>
    withWs(openRecordedReadyWs, signal, async (ws) => {
      ws.send(httpWsClientMessage.connectionInit());
      expectEqual((await ws.closed(signal)).code, HTTP_WS_CLOSE_CODES.tooManyInits, "close code");
    }),
  );

  await checks.run("invalid JSON or a binary frame closes the WebSocket with 4400", WS_RULE, async (signal) => {
    for (const [label, frame] of [["invalid JSON", "not json"], ["binary frame", new Uint8Array([1, 2, 3])]] as const) {
      await withWs((s) => openWs(url, s), signal, async (ws) => {
        ws.send(frame);
        expectEqual((await ws.closed(signal)).code, HTTP_WS_CLOSE_CODES.badRequest, `close code for ${label}`);
      });
    }
  });

  await checks.run("invalid connection_init headers close the WebSocket with 4400", WS_RULE, async (signal) => {
    const cases = [
      ["non-object headers", JSON.stringify({ type: "connection_init", headers: "bad" })],
      ["invalid header name", JSON.stringify({ type: "connection_init", headers: { "Bad Name": "x" } })],
      ["invalid header value", JSON.stringify({ type: "connection_init", headers: { "X-Test": "a\nb" } })],
      ["non-string header value", JSON.stringify({ type: "connection_init", headers: { "X-Test": 123 } })],
    ] as const;
    for (const [label, frame] of cases) {
      await withWs((s) => openWs(url, s), signal, async (ws) => {
        ws.send(frame);
        expectEqual((await ws.closed(signal)).code, HTTP_WS_CLOSE_CODES.badRequest, `close code for ${label}`);
      });
    }
  });

  await checks.run("a WebSocket frame over the size limit closes the WebSocket with 1009", WS_RULE, (signal) =>
    withWs((s) => openWs(url, s), signal, async (ws) => {
      ws.send(JSON.stringify({ type: "ping", pad: "a".repeat(maximumBytes) }));
      expectEqual((await ws.closed(signal)).code, HTTP_WS_CLOSE_CODES.messageTooBig, "close code");
    }),
  );

  await checks.run("WebSocket subscription refusals send error without ending the connection", WS_RULE, (signal) =>
    withWs(openRecordedReadyWs, signal, async (ws) => {
      const cases = [
        ["r1", httpWsClientMessage.subscribe("r1", "fixture.secret", {}), "unknown-capability"],
        ["r2", httpWsClientMessage.subscribe("r2", "fixture.echo", { text: "x" }), "unknown-capability"],
        ["r3", httpWsClientMessage.subscribe("r3", "fixture.ticks", { count: 101 }), "invalid-input"],
        ["r4", JSON.stringify({ type: "subscribe", id: "r4", event: "fixture.ticks", input: { count: 1 }, maxAgeMs: -1 }), "invalid-input"],
        ["r5", JSON.stringify({ type: "subscribe", id: "r5", event: "fixture.ticks", input: { count: 1 }, maxAgeMs: 1.5 }), "invalid-input"],
        ["r6", JSON.stringify({ type: "subscribe", id: "r6", event: "fixture.ticks", input: { count: 1 }, maxAgeMs: "soon" }), "invalid-input"],
        ["r7", JSON.stringify({ type: "subscribe", id: "r7", event: "fixture.ticks", input: { count: 1 }, maxAgeMs: null }), "invalid-input"],
        ["r8", JSON.stringify({ type: "subscribe", id: "r8", event: "fixture.ticks", input: { count: 1 }, cursor: 123 }), "invalid-input"],
        ["r9", httpWsClientMessage.subscribe("r9", "fixture.guarded", { kind: "unauthenticated" }), "unauthenticated"],
        ["r10", httpWsClientMessage.subscribe("r10", "fixture.guarded", { kind: "forbidden" }), "forbidden"],
        ["r11", httpWsClientMessage.subscribe("r11", "fixture.guarded", { kind: "rate-limited" }), "rate-limited"],
      ] as const;
      for (const [id, raw, kind] of cases) {
        ws.send(raw);
        const answer = await ws.next(signal);
        expect(answer.type === "error", `expected error for ${id}, got ${JSON.stringify(answer)}`);
        expectEqual([answer.id, answer.payload.kind], [id, kind], `refusal for ${id}`);
        expect(typeof answer.payload.message === "string" && answer.payload.message.length > 0, "failure message must be non-empty");
      }
      ws.send(httpWsClientMessage.subscribe("r12", "fixture.guarded", { kind: "rate-limited", retryAfterSeconds: 60 }));
      const retryAnswer = await ws.next(signal);
      expect(retryAnswer.type === "error", `expected error for r12, got ${JSON.stringify(retryAnswer)}`);
      expectEqual([retryAnswer.id, retryAnswer.payload.kind, retryAnswer.payload.retryAfterSeconds], ["r12", "rate-limited", 60], "rate-limited refusal with retryAfterSeconds");
      ws.send(httpWsClientMessage.subscribe("ok", "fixture.ticks", { count: 1 }));
      expectEqual(await ws.next(signal), { type: "subscribed", id: "ok" }, "connection must stay open after refusals");
      await expectNext(ws, signal, "ok", "fixture.ticks");
      expectEqual(await ws.next(signal), { type: "complete", id: "ok" }, "complete for ok");
    }),
  );

  await checks.run("a WebSocket subscription gives subscribed, each occurrence as next in order, then complete", WS_RULE, (signal) =>
    withWs(openRecordedReadyWs, signal, async (ws) => {
      ws.send(httpWsClientMessage.subscribe("t1", "fixture.ticks", { count: 3 }));
      expectEqual(await ws.next(signal), { type: "subscribed", id: "t1" }, "subscribed");
      for (const n of [1, 2, 3]) {
        const occurrence = await expectNext(ws, signal, "t1", "fixture.ticks");
        expectEqual([occurrence.data, occurrence.eventId, occurrence.cursor], [{ n }, String(n), String(n)], "data, eventId and cursor");
      }
      expectEqual(await ws.next(signal), { type: "complete", id: "t1" }, "complete");
    }),
  );

  await checks.run("a WebSocket occurrence after a gap has truncated: true, and the other occurrences have no truncated", WS_RULE, (signal) =>
    withWs(openRecordedReadyWs, signal, async (ws) => {
      ws.send(httpWsClientMessage.subscribe("gap", "fixture.ticks", { count: 3, gap: 2 }));
      expectEqual(await ws.next(signal), { type: "subscribed", id: "gap" }, "subscribed");
      for (const n of [1, 2, 3]) {
        const occurrence = await expectNext(ws, signal, "gap", "fixture.ticks");
        expectEqual([occurrence.data, occurrence.truncated], [{ n }, n === 2 ? true : undefined], "the data and truncated");
      }
      expectEqual(await ws.next(signal), { type: "complete", id: "gap" }, "complete");
    }),
  );

  await checks.run("cursor in subscribe starts the WebSocket subscription after that position", WS_RULE, (signal) =>
    withWs(openRecordedReadyWs, signal, async (ws) => {
      ws.send(httpWsClientMessage.subscribe("cur", "fixture.ticks", { count: 3 }, { cursor: "1" }));
      expectEqual(await ws.next(signal), { type: "subscribed", id: "cur" }, "subscribed");
      for (const n of [2, 3]) expectEqual((await expectNext(ws, signal, "cur", "fixture.ticks")).data, { n }, "data");
      expectEqual(await ws.next(signal), { type: "complete", id: "cur" }, "complete");
    }),
  );

  await checks.run("a defect ends only its WebSocket subscription with error and internal, leaving other subscriptions alive", WS_RULE, (signal) =>
    withWs(openRecordedReadyWs, signal, async (ws) => {
      const key = randomUUID();
      ws.send(httpWsClientMessage.subscribe("keep", "fixture.watch", { key }));
      expectEqual(await ws.next(signal), { type: "subscribed", id: "keep" }, "subscribed for keep");
      await until("fixture.watching gives keep", () => watching(signal), (keys) => count(keys, key) === 1, signal);

      ws.send(httpWsClientMessage.subscribe("boom", "fixture.broken", {}));
      expectEqual(await ws.next(signal), { type: "subscribed", id: "boom" }, "subscribed for boom");
      expectEqual((await expectNext(ws, signal, "boom", "fixture.broken")).data, { n: 1 }, "data");
      const failed = await ws.next(signal);
      expect(failed.type === "error" && failed.id === "boom", `expected error for boom, got ${JSON.stringify(failed)}`);
      expectEqual(failed.payload.kind, "internal", "failure kind");
      expect(!/\n\s+at /.test(failed.payload.message), "the message must not contain a stack trace");

      expectEqual(await signalKey(signal, key, "still-here"), 1, "keep must still be active after boom failed");
      expectEqual((await expectNext(ws, signal, "keep", "fixture.watch")).data, { key, value: "still-here" }, "data for keep");
    }),
  );

  await checks.run("two WebSocket subscriptions share one connection, complete cancels only one, and closing cancels the rest", WS_RULE, (signal) =>
    withWs(openRecordedReadyWs, signal, async (ws) => {
      const key = randomUUID();
      for (const id of ["s1", "s2"]) {
        ws.send(httpWsClientMessage.subscribe(id, "fixture.watch", { key }));
        expectEqual(await ws.next(signal), { type: "subscribed", id }, `subscribed ${id}`);
      }
      await until("fixture.watching gives both subscriptions", () => watching(signal), (keys) => count(keys, key) === 2, signal);

      expectEqual(await signalKey(signal, key, "both"), 2, "the subscriptions that fixture.signal reached");
      const ids = (await Promise.all([ws.next(signal), ws.next(signal)])).map((each) => {
        expect(each.type === "next", `expected next, got ${JSON.stringify(each)}`);
        expectEqual(expectOccurrence(each.payload, "fixture.watch").data, { key, value: "both" }, "data");
        return each.id;
      }).sort();
      expectEqual(ids, ["s1", "s2"], "both subscriptions must receive the occurrence");

      ws.send(httpWsClientMessage.complete("s1"));
      await until("cancelled s1 leaves fixture.watching", () => watching(signal), (keys) => count(keys, key) === 1, signal);

      expectEqual(await signalKey(signal, key, "after"), 1, "only s2 must remain");
      expectEqual((await expectNext(ws, signal, "s2", "fixture.watch")).data, { key, value: "after" }, "data for s2");

      ws.close();
      await until("closing the WebSocket removes s2 from fixture.watching", () => watching(signal), (keys) => count(keys, key) === 0, signal);
    }),
  );

  await checks.run("a duplicate active subscription id closes the WebSocket with 4409", WS_RULE, (signal) =>
    withWs(openRecordedReadyWs, signal, async (ws) => {
      const key = randomUUID();
      ws.send(httpWsClientMessage.subscribe("dup", "fixture.watch", { key }));
      expectEqual(await ws.next(signal), { type: "subscribed", id: "dup" }, "subscribed dup");
      await until("fixture.watching gives dup", () => watching(signal), (keys) => count(keys, key) === 1, signal);
      ws.send(httpWsClientMessage.subscribe("dup", "fixture.watch", { key }));
      expectEqual((await ws.closed(signal)).code, HTTP_WS_CLOSE_CODES.subscriberAlreadyExists, "close code");
    }),
  );

  await checks.run("a WebSocket subscription id can be reused after the subscription ends", WS_RULE, (signal) =>
    withWs(openRecordedReadyWs, signal, async (ws) => {
      for (const attempt of ["first", "second"]) {
        ws.send(httpWsClientMessage.subscribe("reuse", "fixture.ticks", { count: 1 }));
        expectEqual(await ws.next(signal), { type: "subscribed", id: "reuse" }, `subscribed (${attempt})`);
        expectEqual((await expectNext(ws, signal, "reuse", "fixture.ticks")).data, { n: 1 }, `data (${attempt})`);
        expectEqual(await ws.next(signal), { type: "complete", id: "reuse" }, `complete (${attempt})`);
      }
    }),
  );

  await checks.run("input is validated before a WebSocket subscription starts", "spec/events.md#subscribing", (signal) =>
    withWs(openRecordedReadyWs, signal, async (ws) => {
      const before = await starts(signal);
      ws.send(httpWsClientMessage.subscribe("bad", "fixture.ticks", { count: 101 }));
      const answer = await ws.next(signal);
      expect(answer.type === "error", `expected error for bad, got ${JSON.stringify(answer)}`);
      expectEqual([answer.id, answer.payload.kind], ["bad", "invalid-input"], "refusal");
      expectEqual((await starts(signal)).ticks, before.ticks, "fixture.ticks start count after invalid input");
    }),
  );
}
