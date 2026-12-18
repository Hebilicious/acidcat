import assert from "node:assert/strict";
import { test } from "node:test";

import { CallFailureError, isJsonObject } from "@acid-cat/spec-ts";
import type { Emitted, JsonObject } from "@acid-cat/spec-ts";
import { assertTestCoverage, createSut, propertyTest, testPaths } from "@xstate/test";
import * as fc from "fast-check";
import { z } from "zod";

import { createSession, defineApp, defineEvent } from "../src/index.ts";
import { startEventStream } from "../src/mcp-events.ts";
import { runSubscription } from "../src/subscription.ts";
import { ManualClock } from "./manual-clock.ts";
import {
  mcpHeartbeatModel,
  STREAM_HEARTBEAT_MS,
  SUBSCRIPTION_BUFFER_LIMIT,
  subscriptionModel,
} from "./subscription.model.ts";
import type { HeartbeatContext, SubscriptionContext } from "./subscription.model.ts";

const flush = async (turns = 8): Promise<void> => {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
};

function createSubscriptionHarness() {
  const queue: ({ readonly kind: "value"; readonly n: number } | { readonly kind: "complete" } | { readonly kind: "fail" })[] = [];
  let wake: (() => void) | undefined;
  let ended = false;
  let nextValue = 1;
  let stopped = false;

  const source: AsyncIterable<Emitted<{ readonly n: number }>> = {
    async *[Symbol.asyncIterator]() {
      for (;;) {
        const next = queue.shift();
        if (next !== undefined) {
          if (next.kind === "value") {
            yield { data: { n: next.n } };
            continue;
          }
          if (next.kind === "complete") return;
          throw new Error("boom");
        }
        if (ended) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    },
  };

  const signalWake = () => {
    const fn = wake;
    wake = undefined;
    fn?.();
  };

  const controller = new AbortController();
  const running = runSubscription({
    name: "sub.test",
    source,
    check: async (data) => data,
    controller,
    limit: SUBSCRIPTION_BUFFER_LIMIT,
    onDefect: () => {},
    onEnd: () => {
      stopped = true;
    },
  });

  const delivered: { readonly n: number; readonly truncated: boolean }[] = [];
  let terminal: "none" | "done" | "error" = "none";
  let sourceStopped = false;

  const emit = async () => {
    const n = nextValue;
    nextValue += 1;
    if (sourceStopped) return;
    queue.push({ kind: "value", n });
    signalWake();
    await flush();
  };

  const pull = async () => {
    try {
      const step = await running.occurrences.next();
      if (step.done === true) {
        terminal = "done";
      } else {
        delivered.push({ n: step.value.data.n, truncated: step.value.truncated === true });
      }
    } catch (error) {
      assert.ok(error instanceof CallFailureError && error.kind === "internal");
      terminal = "error";
    }
  };

  const complete = async () => {
    if (sourceStopped) return;
    sourceStopped = true;
    queue.push({ kind: "complete" });
    signalWake();
    await flush();
  };

  const fail = async () => {
    if (sourceStopped) return;
    sourceStopped = true;
    queue.push({ kind: "fail" });
    signalWake();
    await flush();
  };

  const cancel = async () => {
    sourceStopped = true;
    ended = true;
    signalWake();
    const res = await running.occurrences.return();
    assert.equal(res.done, true);
    terminal = "done";
    await flush();
  };

  return {
    emit,
    pull,
    complete,
    fail,
    cancel,
    read: () => ({
      phase: terminal !== "none" ? "closed" : stopped ? "draining" : "running",
      delivered: [...delivered],
      terminal,
    }),
    dispose: async () => {
      sourceStopped = true;
      ended = true;
      signalWake();
      await running.occurrences.return();
    },
  };
}

test("runSubscription preserves ring-buffer truncation, drain order on complete/fail, and immediate drop on cancel", async () => {
  const serializeSub = (snapshot: { readonly value: unknown; readonly context: SubscriptionContext }) =>
    JSON.stringify({
      v: snapshot.value,
      b: snapshot.context.buffer.length,
      d: snapshot.context.dropped ? 1 : 0,
      e: snapshot.context.ending,
      t: snapshot.context.terminal,
      r: Math.min(snapshot.context.delivered.length, 2),
    });

  const sut = createSut(subscriptionModel, {
    create() {
      const h = createSubscriptionHarness();
      return {
        events: {
          EMIT: () => h.emit(),
          PULL: () => h.pull(),
          COMPLETE: () => h.complete(),
          FAIL: () => h.fail(),
          CANCEL: () => h.cancel(),
        },
        read: () => h.read(),
        dispose: () => h.dispose(),
      };
    },
    projectModel: (snapshot) => ({
      phase: snapshot.value,
      delivered: snapshot.context.delivered,
      terminal: snapshot.context.terminal,
    }),
  });

  const { coverage } = await testPaths(subscriptionModel, {
    pathGenerator: "edges",
    serializeState: serializeSub,
    sut,
  });
  assertTestCoverage(coverage, { transitions: 1 });

  await testPaths(subscriptionModel, {
    serializeState: serializeSub,
    cover: {
      requirements: {
        "overflow drops oldest and flags only first pulled item as truncated": [
          ({ event }) => event.type === "EMIT",
          ({ event }) => event.type === "EMIT",
          ({ event }) => event.type === "EMIT",
          ({ event }) => event.type === "PULL",
          ({ event }) => event.type === "PULL",
        ],
        "fail drains remaining buffer before rejecting with internal error": [
          ({ event }) => event.type === "EMIT",
          ({ event }) => event.type === "FAIL",
          ({ event }) => event.type === "PULL",
          ({ event }) => event.type === "PULL",
        ],
        "cancel clears buffered items immediately": [
          ({ event }) => event.type === "EMIT",
          ({ event }) => event.type === "COMPLETE",
          ({ event }) => event.type === "CANCEL",
        ],
      },
    },
    sut,
  });

  await testPaths(subscriptionModel, {
    serializeState: serializeSub,
    checkUnhandled: {
      EMIT: ({ snapshot }) => snapshot.matches("closed"),
      COMPLETE: ({ snapshot }) => snapshot.matches("closed"),
      FAIL: ({ snapshot }) => snapshot.matches("closed"),
    },
    sut,
  });

  await propertyTest(subscriptionModel, {
    seed: 41,
    numRuns: 40,
    maxCommands: 12,
    events: {
      EMIT: fc.constant({}),
      PULL: {
        generate: fc.constant({}),
        when: ({ snapshot }) =>
          (snapshot.matches("running") && snapshot.context.buffer.length > 0) || snapshot.matches("draining"),
      },
      COMPLETE: fc.constant({}),
      FAIL: fc.constant({}),
      CANCEL: { generate: fc.constant({}), when: ({ snapshot }) => !snapshot.matches("closed") },
    },
    sut,
  });
});

async function createHeartbeatHarness() {
  const clock = new ManualClock();
  const queue: (
    | { readonly kind: "event"; readonly cursor: string; readonly truncated: boolean }
    | { readonly kind: "complete" }
    | { readonly kind: "fail" }
  )[] = [];
  let wake: (() => void) | undefined;
  let done = false;
  let nextCursor = 1;

  const signalWake = () => {
    const fn = wake;
    wake = undefined;
    fn?.();
  };

  const app = defineApp({
    targets: { mcp: { surfaces: ["mcp"] } },
    capabilities: [],
    events: [
      defineEvent({
        id: "stream.heartbeat",
        description: "Heartbeat stream for model tests.",
        audience: ["mcp"],
        payload: z.object({ ok: z.boolean() }),
        async *subscribe(_input, { signal }) {
          const onAbort = () => signalWake();
          signal.addEventListener("abort", onAbort, { once: true });
          try {
            for (;;) {
              const item = queue.shift();
              if (item !== undefined) {
                if (item.kind === "event") {
                  yield {
                    data: { ok: true },
                    cursor: item.cursor,
                    ...(item.truncated ? { truncated: true as const } : {}),
                  };
                  continue;
                }
                if (item.kind === "complete") return;
                throw new Error("stream error");
              }
              if (done || signal.aborted) return;
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
            }
          } finally {
            signal.removeEventListener("abort", onAbort);
          }
        },
      }),
    ],
  });

  const session = createSession(app, {
    target: "mcp",
    context: undefined,
    onDefect: () => {},
    toJsonSchema: (schema) => {
      if (!(schema instanceof z.ZodType)) throw new Error("Only Zod.");
      return z.toJSONSchema(schema, { target: "draft-2020-12" });
    },
  });

  const controller = new AbortController();
  const started = await startEventStream(
    session,
    1,
    { name: "stream.heartbeat", heartbeatMs: STREAM_HEARTBEAT_MS },
    {
      defaultHeartbeatMs: STREAM_HEARTBEAT_MS,
      resultMeta: {},
      signal: controller.signal,
      clock,
    },
  );
  if ("error" in started) throw new Error(started.error.message);

  let phase: "start" | "open" | "ended" = "start";
  let lastCursor: string | null = null;
  let heartbeats = 0;
  let activeNotices = 0;
  let eventsDelivered = 0;
  let endKind: "none" | "complete" | "terminated" = "none";

  const recordMessages = (batch: readonly JsonObject[] | undefined) => {
    if (batch === undefined) return;
    let sawTerminated = false;
    for (const msg of batch) {
      if (msg["method"] === "notifications/events/active") {
        activeNotices += 1;
        phase = "open";
      } else if (msg["method"] === "notifications/events/heartbeat") {
        heartbeats += 1;
        const params = msg["params"];
        assert.ok(isJsonObject(params));
        if (isJsonObject(params)) {
          assert.equal(params["cursor"], lastCursor);
        }
      } else if (msg["method"] === "notifications/events/event") {
        eventsDelivered += 1;
        const params = msg["params"];
        if (isJsonObject(params) && typeof params["cursor"] === "string") lastCursor = params["cursor"];
      } else if (msg["method"] === "notifications/events/terminated") {
        sawTerminated = true;
      } else if (isJsonObject(msg["result"]) && msg["result"]["resultType"] === "complete") {
        phase = "ended";
        endKind = sawTerminated ? "terminated" : "complete";
      }
    }
  };

  return {
    pullActive: async () => {
      recordMessages(await started.messages());
    },
    idleHeartbeat: async () => {
      const pending = started.messages();
      while (clock.pending === 0) await Promise.resolve();
      clock.advance(STREAM_HEARTBEAT_MS);
      recordMessages(await pending);
    },
    emitEvent: async (truncated: boolean) => {
      const cursor = `c${nextCursor}`;
      nextCursor += 1;
      const pending = started.messages();
      queue.push({ kind: "event", cursor, truncated });
      signalWake();
      recordMessages(await pending);
    },
    complete: async () => {
      const pending = started.messages();
      queue.push({ kind: "complete" });
      signalWake();
      recordMessages(await pending);
    },
    fail: async () => {
      const pending = started.messages();
      queue.push({ kind: "fail" });
      signalWake();
      recordMessages(await pending);
    },
    read: () => ({
      phase,
      lastCursor,
      heartbeats,
      activeNotices,
      eventsDelivered,
      endKind,
    }),
    dispose: async () => {
      done = true;
      signalWake();
      started.cancel();
      controller.abort();
      await session.dispose();
    },
  };
}

test("startEventStream preserves active handshake, heartbeat cursor carry-over, truncation notices, and termination", async () => {
  const serializeHeartbeat = (snapshot: { readonly value: unknown; readonly context: HeartbeatContext }) =>
    JSON.stringify({
      v: snapshot.value,
      c: snapshot.context.lastCursor !== null ? 1 : 0,
      h: Math.min(snapshot.context.heartbeats, 1),
      a: Math.min(snapshot.context.activeNotices, 2),
      e: Math.min(snapshot.context.eventsDelivered, 1),
      k: snapshot.context.endKind,
    });

  const sut = createSut(mcpHeartbeatModel, {
    async create() {
      const h = await createHeartbeatHarness();
      return {
        events: {
          PULL_ACTIVE: () => h.pullActive(),
          IDLE_HEARTBEAT: () => h.idleHeartbeat(),
          EMIT_EVENT: () => h.emitEvent(false),
          EMIT_TRUNCATED: () => h.emitEvent(true),
          COMPLETE: () => h.complete(),
          FAIL: () => h.fail(),
        },
        read: () => h.read(),
        dispose: () => h.dispose(),
      };
    },
    projectModel: (snapshot) => ({
      phase: snapshot.value,
      lastCursor: snapshot.context.lastCursor,
      heartbeats: snapshot.context.heartbeats,
      activeNotices: snapshot.context.activeNotices,
      eventsDelivered: snapshot.context.eventsDelivered,
      endKind: snapshot.context.endKind,
    }),
  });

  const { coverage } = await testPaths(mcpHeartbeatModel, {
    pathGenerator: "edges",
    serializeState: serializeHeartbeat,
    sut,
  });
  assertTestCoverage(coverage, { transitions: 1 });

  await testPaths(mcpHeartbeatModel, {
    serializeState: serializeHeartbeat,
    cover: {
      requirements: {
        "heartbeat before and after events carries latest cursor then terminates on error": [
          ({ event }) => event.type === "PULL_ACTIVE",
          ({ event }) => event.type === "IDLE_HEARTBEAT",
          ({ event }) => event.type === "EMIT_EVENT",
          ({ event }) => event.type === "IDLE_HEARTBEAT",
          ({ event }) => event.type === "EMIT_TRUNCATED",
          ({ event }) => event.type === "FAIL",
        ],
      },
    },
    sut,
  });

  await propertyTest(mcpHeartbeatModel, {
    seed: 53,
    numRuns: 30,
    maxCommands: 10,
    events: {
      PULL_ACTIVE: { generate: fc.constant({}), when: ({ snapshot }) => snapshot.matches("start") },
      IDLE_HEARTBEAT: { generate: fc.constant({}), when: ({ snapshot }) => snapshot.matches("open") },
      EMIT_EVENT: { generate: fc.constant({}), when: ({ snapshot }) => snapshot.matches("open") },
      EMIT_TRUNCATED: { generate: fc.constant({}), when: ({ snapshot }) => snapshot.matches("open") },
      COMPLETE: { generate: fc.constant({}), when: ({ snapshot }) => snapshot.matches("open") },
      FAIL: { generate: fc.constant({}), when: ({ snapshot }) => snapshot.matches("open") },
    },
    sut,
  });
});
