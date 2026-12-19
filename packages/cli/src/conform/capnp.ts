import { createHash, randomUUID } from "node:crypto";
import { connect as netConnect } from "node:net";
import { constants, zstdCompressSync } from "node:zlib";

import { decodeJsonBytes } from "@acid-cat/shared-ts/capnp/acidcat-schema";
import { parseCapnpBindings } from "@acid-cat/shared-ts/capnp/bindings";
import type { CapnpBindings } from "@acid-cat/shared-ts/capnp/bindings";
import { CapnpClient } from "@acid-cat/shared-ts/capnp/client";
import { connectCapnpTransportNode, streamCapnpTransport } from "@acid-cat/shared-ts/capnp/node-transport";
import type { NodeCapnpConnectOptions } from "@acid-cat/shared-ts/capnp/node-transport";
import {
  CAPNP_MAX_BATCH_SIZE,
  CAPNP_MAX_MESSAGE_BYTES_DEFAULT,
  CAPNP_ZSTD_DELTA_FLAG,
  CAPNP_ZSTD_HEADER_BYTES,
  CAPNP_ZSTD_STREAM_WINDOW_BYTES,
  CallFailureError,
  isCallFailure,
} from "@acid-cat/spec-ts";
import type { CallFailure, Occurrence, Outcome, Resume } from "@acid-cat/spec-ts";

import { isObject, isStringArray, memberOf } from "../json.ts";
import {
  Checks,
  EVEN_FILTER,
  eventIdsOf,
  expect,
  expectEqual,
  expectOccurrence,
  idsOf,
  isEven,
  negativeReport,
  pageItems,
  sorted,
  startsOf,
  until,
} from "./check.ts";
import type { StartsCounts } from "./check.ts";
import { callFailureKind, outcomeName, recordCall, Sessions } from "./lifecycle.ts";
import type { Session } from "./lifecycle.ts";

const RULE = "spec/surfaces/capnp.md";

export interface CapnpConformOptions {
  readonly address: string;
  readonly mode?: "gate" | "direct" | undefined;
  readonly bearerToken?: string | undefined;
  readonly bufferLimit?: number | undefined;
  readonly zstd?: boolean | undefined;
  readonly zstdStream?: boolean | undefined;
  readonly bindings?: string | undefined;
  readonly deadline: number;
  readonly signal?: AbortSignal | undefined;
}

type StreamAddress = { readonly unixPath: string } | { readonly host: string; readonly port: number };

function parseCapnpTarget(
  address: string,
  framing?: { readonly zstd?: boolean | undefined; readonly zstdStream?: boolean | undefined },
): NodeCapnpConnectOptions {
  const zstdOpts = {
    ...(framing?.zstd === true ? { zstd: true } : {}),
    ...(framing?.zstdStream === true ? { zstdStream: true } : {}),
  };
  if (address.startsWith("ws://") || address.startsWith("wss://")) {
    return { websocketUrl: address, ...zstdOpts };
  }
  if (address.startsWith("unix://")) {
    return { unixPath: address.slice("unix://".length), ...zstdOpts };
  }
  const stripped = address.startsWith("capnp://")
    ? address.slice("capnp://".length)
    : address.startsWith("tcp://")
      ? address.slice("tcp://".length)
      : address;
  const lastColon = stripped.lastIndexOf(":");
  if (lastColon <= 0) {
    throw new Error(`Invalid Cap'n Proto endpoint address: ${address}`);
  }
  const host = stripped.slice(0, lastColon).replace(/^\[|\]$/gu, "");
  const port = Number(stripped.slice(lastColon + 1));
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`Invalid Cap'n Proto port in address: ${address}`);
  }
  return { host, port, ...zstdOpts };
}

function streamAddressOf(connectOpts: NodeCapnpConnectOptions): StreamAddress | undefined {
  if (connectOpts.unixPath !== undefined) return { unixPath: connectOpts.unixPath };
  if (connectOpts.host !== undefined && connectOpts.port !== undefined) {
    return { host: connectOpts.host, port: connectOpts.port };
  }
  return undefined;
}

function connectRawSocket(address: StreamAddress) {
  return "unixPath" in address ? netConnect({ path: address.unixPath }) : netConnect({ host: address.host, port: address.port });
}

async function openCapnpClient(
  options: CapnpConformOptions,
  override?: { readonly bearerToken?: string | undefined; readonly bindings?: CapnpBindings | undefined },
): Promise<CapnpClient> {
  const connectOpts = parseCapnpTarget(options.address, options);
  const transport = await connectCapnpTransportNode(connectOpts);
  return new CapnpClient(transport, {
    mode: options.mode ?? "direct",
    bearerToken: override?.bearerToken ?? options.bearerToken ?? "",
    ...(override?.bindings !== undefined ? { bindings: override.bindings } : {}),
  });
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function expectValue(outcome: Outcome<unknown, unknown>, label: string): unknown {
  expect(!isCallFailure(outcome) && outcome.ok === true, `${label}: expected value outcome, got ${JSON.stringify(outcome)}`);
  if (isCallFailure(outcome) || !outcome.ok) throw new Error("unreachable");
  return outcome.value;
}

function expectFailure(outcome: Outcome<unknown, unknown>, label: string): unknown {
  expect(!isCallFailure(outcome) && outcome.ok === false, `${label}: expected failure outcome, got ${JSON.stringify(outcome)}`);
  if (isCallFailure(outcome) || outcome.ok) throw new Error("unreachable");
  return outcome.error;
}

function expectCallFailure(outcome: Outcome<unknown, unknown>, expectedKind: CallFailure["kind"], label: string): CallFailure {
  expect(isCallFailure(outcome), `${label}: expected callFailure, got ${JSON.stringify(outcome)}`);
  if (!isCallFailure(outcome)) throw new Error("unreachable");
  expectEqual(outcome.kind, expectedKind, `${label} kind`);
  return outcome;
}

function rejectWire(address: StreamAddress, name: string, bytes: Buffer): Promise<void> {
  return new Promise<void>((resolveClose, reject) => {
    const peer = connectRawSocket(address);
    peer.once("error", (err) => {
      if (!("code" in err && err.code === "ECONNRESET")) reject(err);
    });
    peer.once("close", () => resolveClose());
    peer.setTimeout(2000, () => peer.destroy(new Error(`Cap'n Proto server accepted malformed frame: ${name}`)));
    peer.resume();
    peer.write(bytes);
  });
}

async function invokeRecorded(
  client: CapnpClient,
  session: Session,
  id: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<Outcome<unknown, unknown>> {
  return recordCall(session, id, signal, () => client.invoke(id, input, signal), outcomeName);
}

async function subscribeRecorded(
  client: CapnpClient,
  session: Session,
  id: string,
  input: unknown,
  resume: Resume = {},
  signal?: AbortSignal,
  sinkOptions?: { readonly beforeAck?: (occurrence: Occurrence, batchSize: number) => Promise<void> | void },
) {
  const watch = session.watch(id);
  const sub = await client.subscribe(id, input, resume, signal, sinkOptions);
  if (!sub.ok) {
    watch.failed(callFailureKind(sub.failure.kind));
    return sub;
  }
  watch.started();
  const stream: AsyncIterable<Occurrence> = {
    [Symbol.asyncIterator]() {
      const inner = sub.stream[Symbol.asyncIterator]();
      return {
        async next() {
          try {
            const step = await inner.next();
            if (step.done === true) {
              if (!watch.isEnded && !watch.isCancelled) watch.ended("complete");
            } else {
              watch.occurrence();
            }
            return step;
          } catch (error) {
            if (!watch.isEnded && error instanceof CallFailureError) {
              watch.ended(error.kind);
            }
            throw error;
          }
        },
        async return() {
          watch.cancel();
          return inner.return !== undefined ? inner.return() : { done: true, value: undefined };
        },
      };
    },
  };
  return {
    ok: true as const,
    stream,
    cancel: async () => {
      watch.cancel();
      await sub.cancel();
    },
  };
}

export async function checkCapnp(options: CapnpConformOptions): Promise<Checks> {
  const checks = new Checks("capnp", options.deadline, options.signal);
  const sessions = new Sessions();
  const mode = options.mode ?? "direct";
  const connectOpts = parseCapnpTarget(options.address, options);
  const streamAddress = streamAddressOf(connectOpts);
  const parsedBindings = options.bindings !== undefined ? parseCapnpBindings(options.bindings) : undefined;

  const withClient = async <T>(
    fn: (client: CapnpClient) => Promise<T>,
    override?: { readonly bearerToken?: string | undefined; readonly bindings?: CapnpBindings | undefined },
  ): Promise<T> => {
    const client = await openCapnpClient(options, override);
    try {
      return await fn(client);
    } finally {
      await client.close();
    }
  };

  if (mode === "gate") {
    await checks.run("Gate refuses invalid credentials without opening a session", `${RULE}#bootstrap-and-sessions`, async () => {
      const client = await openCapnpClient(options, { bearerToken: `invalid-${randomUUID()}` });
      try {
        const auth = await client.authenticate();
        expect(auth.refused, "expected refused: true for invalid credentials");
        expect(auth.refusal !== undefined && auth.refusal.status >= 400, "expected 4xx/5xx refusal status");
      } finally {
        await client.close();
      }
    });
  }

  await checks.run("Session.listCapabilities lists the target capabilities with availability", `${RULE}#listing`, async () => {
    await withClient(async (client) => {
      const list = await client.listCapabilities();
      expectEqual(sorted(list.map((c) => c.id)), idsOf("api"), "capability ids");
      expect(list.every((c) => typeof c.availability.available === "boolean"), "each capability has availability");
      const switchCap = list.find((c) => c.id === "fixture.switch.set");
      expect(switchCap?.hasState === true, "fixture.switch.set reports hasState: true");
    });
  });

  await checks.run("Session.listEvents lists the events of the target", `${RULE}#listing`, async () => {
    await withClient(async (client) => {
      const events = await client.listEvents();
      expectEqual(sorted(events), eventIdsOf("api"), "event ids");
    });
  });

  await checks.run("Session.startCall + ActiveCall.wait returns Value in 1 RTT", `${RULE}#outcomes`, async () => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto calls");
      const value = expectValue(await invokeRecorded(client, session, "fixture.echo", { text: "hello-capnp" }), "fixture.echo");
      expectEqual(value, { text: "hello-capnp" }, "value");
      expectEqual(
        await invokeRecorded(client, session, "fixture.check", { path: "bad" }),
        { ok: true, value: negativeReport, verdict: "negative" },
        "negative report",
      );
    });
  });

  await checks.run("pagination and filters work over Cap'n Proto", "spec/extensions/pagination.md", async () => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto pagination");
      const p1 = expectValue(await invokeRecorded(client, session, "fixture.pages", { count: 25 }), "fixture.pages");
      expectEqual(p1, { items: pageItems(1, 10), nextCursor: "10" }, "page 1");
      const pFiltered = expectValue(
        await invokeRecorded(client, session, "fixture.pages", { count: 25, where: EVEN_FILTER }),
        "filtered fixture.pages",
      );
      const items = memberOf(pFiltered, "items");
      expect(Array.isArray(items) && items.length > 0, "filtered items non-empty");
    });
  });

  await checks.run("a domain failure returns Outcome.failure", `${RULE}#outcomes`, async () => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto failure");
      const err = expectFailure(await invokeRecorded(client, session, "fixture.refuse", {}), "fixture.refuse");
      expect(isObject(err) && err._tag === "Refused", "failure _tag is Refused");
    });
  });

  await checks.run("an unknown capability returns CallFailure(unknown-capability)", `${RULE}#outcomes`, async () => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto unknown capability");
      expectCallFailure(await invokeRecorded(client, session, "fixture.does-not-exist", {}), "unknown-capability", "unknown capability");
    });
  });

  await checks.run("invalid input fails with invalid-input without running the capability", `${RULE}#input`, async () => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto invalid input");
      const before: StartsCounts = startsOf(expectValue(await invokeRecorded(client, session, "fixture.starts", {}), "fixture.starts before"));
      expectCallFailure(await invokeRecorded(client, session, "fixture.echo", { text: 12345 }), "invalid-input", "invalid input");
      const after: StartsCounts = startsOf(expectValue(await invokeRecorded(client, session, "fixture.starts", {}), "fixture.starts after"));
      expectEqual(after.echo, before.echo, "fixture.echo did not start");
    });
  });

  await checks.run("a defect returns CallFailure(internal) without leaking internal details", `${RULE}#outcomes`, async () => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto defect");
      const cf = expectCallFailure(await invokeRecorded(client, session, "fixture.crash", {}), "internal", "crash");
      expect(!cf.message.includes("secret"), `internal message leaked details: ${cf.message}`);
    });
  });

  await checks.run("an unavailable capability fails with unavailable and recovers", `${RULE}#availability-and-state`, async () => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto availability");
      expectValue(await invokeRecorded(client, session, "fixture.switch.set", { on: false }), "switch off");
      try {
        expectCallFailure(await invokeRecorded(client, session, "fixture.toggle", {}), "unavailable", "unavailable toggle");
      } finally {
        await invokeRecorded(client, session, "fixture.switch.set", { on: true });
      }
      expectValue(await invokeRecorded(client, session, "fixture.toggle", {}), "recovered toggle");
    });
  });

  await checks.run("unauthenticated, forbidden, and rate-limited with retryAfterSeconds preserve CallFailure fields", `${RULE}#outcomes`, async () => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto guards");
      expectCallFailure(await invokeRecorded(client, session, "fixture.guard", { kind: "unauthenticated" }), "unauthenticated", "unauthenticated");
      expectCallFailure(await invokeRecorded(client, session, "fixture.guard", { kind: "forbidden" }), "forbidden", "forbidden");
      const limited = expectCallFailure(
        await invokeRecorded(client, session, "fixture.guard", { kind: "rate-limited", retryAfterSeconds: 42 }),
        "rate-limited",
        "rate-limited",
      );
      expectEqual(limited.retryAfterSeconds, 42, "retryAfterSeconds");
    });
  });

  async function heldKeys(client: CapnpClient): Promise<readonly string[]> {
    const out = await client.invoke("fixture.held", {});
    if (isCallFailure(out) || !out.ok || !isObject(out.value)) return [];
    return isStringArray(out.value.keys) ? out.value.keys : [];
  }

  async function cancelHeld(client: CapnpClient, session: Session, id: string, key: string, signal: AbortSignal) {
    const trace = session.startCall(`${id} (${key})`);
    const call = client.startCall(id, { key });
    await until(`${id} entered in-flight state`, () => heldKeys(client), (keys) => keys.includes(key), signal);
    trace.cancel();
    await call.cancel();
    const outcome = await call.wait();
    trace.ended(outcomeName(outcome));
    return outcome;
  }

  await checks.run("ActiveCall.cancel cancels an in-flight call and returns CallFailure(cancelled)", `${RULE}#invocation-and-cancellation`, async (signal) => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto cancel hold", { mode: "fixture" });
      expectCallFailure(await cancelHeld(client, session, "fixture.hold", randomUUID(), signal), "cancelled", "cancelled hold");
    });
  });

  await checks.run("ActiveCall.cancel delivers clean final Value when finishAfterCancel is true", `${RULE}#invocation-and-cancellation`, async (signal) => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto finish after cancel");
      const key = randomUUID();
      const outcome = await cancelHeld(client, session, "fixture.finish", key, signal);
      expectEqual(expectValue(outcome, "fixture.finish"), { key }, "clean final value after cancel");
    });
  });

  await checks.run("concurrent held calls isolate cancellation and release cleanly", "spec/invocation.md#cancellation-and-concurrency", async (signal) => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto concurrent held calls", { mode: "fixture" });
      const keyCancel = `capnp-cancel-${randomUUID()}`;
      const keyKeep = `capnp-keep-${randomUUID()}`;
      const cancelTrace = session.startCall(`fixture.hold (${keyCancel})`);
      const keepTrace = session.startCall(`fixture.hold (${keyKeep})`);
      const cancelCall = client.startCall("fixture.hold", { key: keyCancel });
      const keepCall = client.startCall("fixture.hold", { key: keyKeep });
      try {
        await until(
          "both held calls entered in-flight state",
          () => heldKeys(client),
          (keys) => keys.includes(keyCancel) && keys.includes(keyKeep),
          signal,
        );
        cancelTrace.cancel();
        await cancelCall.cancel();
        const cancelledOutcome = await cancelCall.wait();
        cancelTrace.ended(outcomeName(cancelledOutcome));
        expectCallFailure(cancelledOutcome, "cancelled", "cancelled concurrent hold");
        const remaining = await until(
          "only kept call remains held",
          () => heldKeys(client),
          (keys) => !keys.includes(keyCancel) && keys.includes(keyKeep),
          signal,
        );
        expect(remaining.includes(keyKeep), "kept call remained held");
        keepTrace.release();
        await client.invoke("fixture.release", { key: keyKeep });
        const keptOutcome = await keepCall.wait();
        keepTrace.ended(outcomeName(keptOutcome));
        expectEqual(expectValue(keptOutcome, "kept hold"), { key: keyKeep }, "kept hold value");
      } finally {
        if (!cancelTrace.isEnded) cancelTrace.release();
        if (!keepTrace.isEnded) keepTrace.release();
        await Promise.all([
          client.invoke("fixture.release", { key: keyCancel }).catch(() => undefined),
          client.invoke("fixture.release", { key: keyKeep }).catch(() => undefined),
        ]);
      }
    });
  });

  await checks.run("Session.getState reads state and returns unknown-capability when absent", `${RULE}#availability-and-state`, async () => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto state");
      expectValue(await invokeRecorded(client, session, "fixture.switch.set", { on: true }), "set switch on");
      const st = await client.getState("fixture.switch.set");
      expect(st.ok, "getState fixture.switch.set ok");
      if (st.ok) {
        expectEqual(st.value, { on: true }, "switch state");
      }
      const missing = await client.getState("fixture.echo");
      expect(!missing.ok && missing.failure.kind === "unknown-capability", "no state -> unknown-capability");
    });
  });

  await checks.run("Session.watchCapabilities streams initial snapshot and live state updates", `${RULE}#availability-and-state`, async (signal) => {
    await withClient(async (client) => {
      const watch = await client.watchCapabilities(signal);
      expect(watch.ok, "watchCapabilities started");
      if (!watch.ok) return;
      try {
        const iter = watch.stream[Symbol.asyncIterator]();
        const first = await iter.next();
        expect(!first.done && first.value.tag === "availability", "received initial availability snapshot");
        expectValue(await client.invoke("fixture.switch.set", { on: false }), "set switch false");
        let sawFalse = false;
        while (!sawFalse) {
          const next = await iter.next();
          if (next.done) break;
          if (next.value.tag === "state" && next.value.id === "fixture.switch.set") {
            const decoded = decodeJsonBytes(next.value.valueBytes);
            if (decoded.ok && isObject(decoded.value) && decoded.value.on === false) {
              sawFalse = true;
            }
          }
        }
        expect(sawFalse, "received live state update on=false");
      } finally {
        await watch.cancel();
      }
    });
  });

  await checks.run("Session.subscribe streams occurrences, supports cursor resume, and rejects negative maxAgeMs", `${RULE}#events`, async () => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto ticks");
      const badMaxAge = await subscribeRecorded(client, session, "fixture.ticks", { count: 2 }, { maxAgeMs: -1 });
      expect(!badMaxAge.ok && badMaxAge.failure.kind === "invalid-input", "negative maxAgeMs rejected");

      const first: Occurrence[] = [];
      const sub1 = await subscribeRecorded(client, session, "fixture.ticks", { count: 4 }, {});
      expect(sub1.ok, "subscribe fixture.ticks");
      if (!sub1.ok) return;
      for await (const occ of sub1.stream) {
        expectOccurrence(occ, "fixture.ticks");
        first.push(occ);
      }
      expectEqual(first.length, 4, "4 occurrences");
      const cursor2 = first[1]?.cursor;
      expect(typeof cursor2 === "string" && cursor2.length > 0, "occurrence carries cursor");

      const resumed: Occurrence[] = [];
      const sub2 = await subscribeRecorded(client, session, "fixture.ticks", { count: 4 }, { cursor: cursor2 });
      expect(sub2.ok, "resumed subscribe");
      if (!sub2.ok) return;
      for await (const occ of sub2.stream) {
        expectOccurrence(occ, "fixture.ticks");
        resumed.push(occ);
      }
      expectEqual(resumed.length, 2, "resumed receives remaining 2 occurrences");
    });
  });

  await checks.run("Session.subscribe ends with internal callFailure on broken stream without leaking details", `${RULE}#ending-and-cancellation`, async () => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto broken subscription");
      const sub = await subscribeRecorded(client, session, "fixture.broken", {}, {});
      expect(sub.ok, "subscribe fixture.broken started");
      if (!sub.ok) return;
      let caught: unknown;
      try {
        for await (const _occ of sub.stream) {
        }
      } catch (error) {
        caught = error;
      }
      if (caught instanceof CallFailureError) {
        expectEqual(caught.kind, "internal", "broken stream end kind");
        expect(!caught.message.includes("secret"), "no secret leak in end message");
      } else {
        throw new Error(`expected CallFailureError end, got ${String(caught)}`);
      }
    });
  });

  await checks.run("cancelling one subscription does not cancel sibling subscriptions", `${RULE}#ending-and-cancellation`, async (signal) => {
    await withClient(async (client) => {
      const session = sessions.open("Cap'n Proto sibling subscriptions");
      const keyA = `capnp-watch-a-${randomUUID()}`;
      const keyB = `capnp-watch-b-${randomUUID()}`;
      const subA = await subscribeRecorded(client, session, "fixture.watch", { key: keyA }, {});
      const subB = await subscribeRecorded(client, session, "fixture.watch", { key: keyB }, {});
      expect(subA.ok && subB.ok, "both subscriptions started");
      if (!subA.ok || !subB.ok) return;
      await subA.cancel();
      await until(
        "only subB remains watching",
        async (): Promise<readonly string[]> => {
          const out = await client.invoke("fixture.watching", {});
          if (isCallFailure(out) || !out.ok || !isObject(out.value)) return [];
          return isStringArray(out.value.keys) ? out.value.keys : [];
        },
        (keys) => !keys.includes(keyA) && keys.includes(keyB),
        signal,
      );
      expectValue(await invokeRecorded(client, session, "fixture.signal", { key: keyB, value: "alive" }), "signal B");
      const iter = subB.stream[Symbol.asyncIterator]();
      const next = await iter.next();
      expect(!next.done, "subB received occurrence");
      if (!next.done) {
        expectEqual(memberOf(next.value.data, "value"), "alive", "subB payload");
      }
      await subB.cancel();
    });
  });

  if (options.bufferLimit !== undefined && options.bufferLimit > 0) {
    const limit = options.bufferLimit;
    await checks.run("bounded EventSink ring buffer drops oldest occurrences and sets truncated=true for slow clients", `${RULE}#occurrences-and-slow-clients`, async (signal) => {
      await withClient(async (client) => {
        const key = `capnp-slow-${randomUUID()}`;
        let releaseGate: (() => void) | undefined;
        const gate = new Promise<void>((resolve) => {
          releaseGate = resolve;
        });
        let resolveFirstReceived: (() => void) | undefined;
        const firstReceived = new Promise<void>((resolve) => {
          resolveFirstReceived = resolve;
        });
        let seen = 0;

        const sub = await client.subscribe(
          "fixture.watch",
          { key },
          {},
          signal,
          {
            beforeAck: async () => {
              seen += 1;
              if (seen === 1) resolveFirstReceived?.();
              await gate;
            },
          },
        );
        expect(sub.ok, "slow-client subscription started");
        if (!sub.ok) return;

        try {
          await until(
            "slow-client watch registered",
            async (): Promise<readonly string[]> => {
              const out = await client.invoke("fixture.watching", {});
              if (isCallFailure(out) || !out.ok || !isObject(out.value)) return [];
              return isStringArray(out.value.keys) ? out.value.keys : [];
            },
            (keys) => keys.includes(key),
            signal,
          );

          const pad = "x".repeat(4096);
          const total = Math.max(limit + 24, 28);
          expectValue(await client.invoke("fixture.signal", { key, value: `0:${pad}` }), "signal 0");
          await firstReceived;

          for (let i = 1; i < total; i++) {
            expectValue(await client.invoke("fixture.signal", { key, value: `${i}:${pad}` }), `signal ${i}`);
          }
          releaseGate?.();

          const iter = sub.stream[Symbol.asyncIterator]();
          const received: Occurrence[] = [];
          const lastValue = `${total - 1}:${pad}`;
          for (;;) {
            const next = await iter.next();
            if (next.done) break;
            received.push(next.value);
            if (isObject(next.value.data) && next.value.data.value === lastValue) break;
          }
          expect(received.length < total, `expected oldest occurrences to be dropped (got ${received.length} of ${total})`);
          expect(received.some((occ) => occ.truncated === true), "expected at least one occurrence with truncated: true");
          expectEqual(
            received.slice(-limit).map((occ) => memberOf(occ.data, "value")),
            Array.from({ length: limit }, (_, index) => `${total - limit + index}:${pad}`),
            "the buffer retains the newest occurrences in order",
          );
        } finally {
          releaseGate?.();
          await sub.cancel();
        }
      });
    });
  }

  await checks.run("streaming attachments support upload, SHA-256 verification, inspect, download, and release", `${RULE}#attachments`, async () => {
    await withClient(async (client) => {
      const bytes = new Uint8Array(100_000);
      for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
      const digest = sha256Hex(bytes);

      const badSha = await client.registerAttachment({
        name: "bad.bin",
        mediaType: "application/octet-stream",
        sha256: "0".repeat(64),
        data: bytes,
      });
      expect(!badSha.ok && badSha.failure.kind === "invalid-input", "SHA-256 mismatch rejected");

      const reg = await client.registerAttachment({
        name: "sample.bin",
        mediaType: "application/octet-stream",
        sha256: digest,
        data: bytes,
      });
      expect(reg.ok, "registerAttachment ok");
      if (!reg.ok) return;
      expectEqual(reg.meta.size, bytes.length, "registered size");
      expectEqual(reg.meta.sha256, digest, "registered sha256");

      const inspected = expectValue(await client.invoke("fixture.attachment.inspect", { file: reg.meta.handle }), "fixture.attachment.inspect");
      expectEqual(memberOf(inspected, "size"), bytes.length, "inspected size");
      expectEqual(memberOf(inspected, "sha256"), digest, "inspected sha256");

      const opened = await client.openAttachment(reg.meta.handle);
      expect(opened.ok, "openAttachment ok");
      if (opened.ok) {
        const reader = opened.stream.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          total += value.byteLength;
        }
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          merged.set(c, offset);
          offset += c.byteLength;
        }
        expectEqual(sha256Hex(merged), digest, "downloaded bytes match");
      }

      await client.releaseAttachment(reg.meta.handle);
      const afterRelease = await client.openAttachment(reg.meta.handle);
      expect(!afterRelease.ok && afterRelease.failure.kind === "unknown-capability", "released handle returns unknown-capability");
    });
  });

  if ((options.zstd === true || options.zstdStream === true) && streamAddress !== undefined) {
    const setupFrames: Buffer[] = [];
    await checks.run("Zstandard framing compresses repetitive payloads on the wire", `${RULE}#zstandard-framing`, async () => {
      const socket = connectRawSocket(streamAddress);
      const transport = streamCapnpTransport(socket, undefined, false, options.zstd === true, options.zstdStream === true);
      const client = new CapnpClient(
        {
          ...transport,
          send(frame) {
            if (setupFrames.length < 2) setupFrames.push(Buffer.from(frame));
            transport.send(frame);
          },
        },
        {
          mode,
          bearerToken: options.bearerToken ?? "",
          ...(parsedBindings !== undefined ? { bindings: parsedBindings } : {}),
        },
      );
      try {
        if (mode === "gate") {
          expectEqual(await client.authenticate(), { refused: false }, "Zstandard gate authentication");
        }
        const text = Array.from({ length: 512 }, (_, i) => `AcidCat 港 ${i} ${i * i} `).join("");
        const { bytesRead, bytesWritten } = socket;
        expectEqual(await client.invoke("fixture.echo", { text }), { ok: true, value: { text } }, "Zstandard echo");
        expect(socket.bytesWritten - bytesWritten < text.length, "Zstandard request must shrink on the wire");
        expect(socket.bytesRead - bytesRead < text.length, "Zstandard response must shrink on the wire");
      } finally {
        await client.close();
      }
    });

    if (options.zstdStream === true) {
      await checks.run(
        "streaming Zstandard rejects malformed windows, dictionaries, extra frames, trailing bytes, and oversized payloads",
        `${RULE}#connection-scoped-streaming-zstandard`,
        async () => {
          const magic = Buffer.of(0x28, 0xb5, 0x2f, 0xfd);
          const empty = zstdCompressSync(Buffer.alloc(0));
          const header = Buffer.alloc(8);
          header.writeUInt32LE(CAPNP_MAX_MESSAGE_BYTES_DEFAULT / 8, 4);
          const bomb = Buffer.alloc(CAPNP_MAX_MESSAGE_BYTES_DEFAULT + 8);
          header.copy(bomb);
          const params = { [constants.ZSTD_c_windowLog]: Math.log2(CAPNP_ZSTD_STREAM_WINDOW_BYTES) };
          const cases: readonly (readonly [string, Buffer])[] = [
            ["large window", Buffer.concat([magic, Buffer.of(0, 0x31)])],
            ["large single segment", Buffer.concat([magic, Buffer.of(0xa0, 1, 0, 1, 0)])],
            ["dictionary", Buffer.concat([magic, Buffer.of(1, 0x30, 1)])],
            ["skippable frame", Buffer.of(0x50, 0x2a, 0x4d, 0x18, 0, 0, 0, 0)],
            ["second frame", Buffer.concat([empty, empty])],
            ["trailing bytes", Buffer.concat([empty, Buffer.of(1)])],
            ["oversized segment", zstdCompressSync(header)],
            ["compressed oversized message", zstdCompressSync(bomb, { params })],
          ];
          for (const [name, bytes] of cases) {
            await rejectWire(streamAddress, name, bytes);
          }
        },
      );
    } else {
      await checks.run(
        "stateless Zstandard rejects malformed headers, delta flags, truncated or extra frames, and oversized messages",
        `${RULE}#stateless-zstandard`,
        async () => {
          const [bootstrap, second] = setupFrames;
          expect(bootstrap !== undefined && second !== undefined, "captured initial RPC frames for stateless Zstandard checks");
          if (bootstrap === undefined || second === undefined) return;
          const compressed = zstdCompressSync(bootstrap);
          const concatenated = Buffer.concat([compressed, zstdCompressSync(Buffer.alloc(0))]);
          expect(concatenated.length < bootstrap.length, "concatenated frame stays smaller than uncompressed message");
          const pair = Buffer.concat([bootstrap, second]);
          const oversized = CAPNP_MAX_MESSAGE_BYTES_DEFAULT + 8;
          const malformed: readonly { readonly name: string; readonly body: Buffer; readonly plain: number; readonly length?: number }[] = [
            { name: "empty body", body: Buffer.alloc(0), plain: 16 },
            { name: "oversized frame", body: Buffer.alloc(0), length: oversized, plain: oversized },
            { name: "oversized output", body: compressed, plain: oversized },
            { name: "unaligned output", body: compressed, plain: bootstrap.length + 2 },
            { name: "delta flag on raw message", body: bootstrap, plain: bootstrap.length + CAPNP_ZSTD_DELTA_FLAG },
            { name: "body exceeds output", body: bootstrap, plain: bootstrap.length - 8 },
            { name: "wrong output length", body: compressed, plain: bootstrap.length + 8 },
            { name: "truncated compressed body", body: compressed.subarray(0, -1), plain: bootstrap.length },
            { name: "trailing bytes", body: Buffer.concat([compressed, Buffer.of(1)]), plain: bootstrap.length },
            { name: "two Zstandard frames", body: concatenated, plain: bootstrap.length },
            { name: "two messages", body: pair, plain: pair.length },
          ];
          for (const { name, body, plain, length = body.length } of malformed) {
            const header = Buffer.alloc(CAPNP_ZSTD_HEADER_BYTES);
            header.writeUInt32LE(length);
            header.writeUInt32LE(plain, 4);
            await rejectWire(streamAddress, name, Buffer.concat([header, body]));
          }
        },
      );
    }
  }

  if (parsedBindings !== undefined) {
    if (mode === "gate") {
      await checks.run("Gate refuses empty and invalid credentials on typed calls and subscriptions", `${RULE}#generated-service`, async () => {
        for (const bearerToken of ["", `invalid-${randomUUID()}`]) {
          await withClient(async (denied) => {
            const auth = await denied.authenticate();
            expect(auth.refused === true && auth.refusal.status === 401, "typed Gate refusal returns 401");
            expect(isCallFailure(await denied.invoke("fixture.echo", { text: "denied" })), "typed call fails after Gate refusal");
            let subscribeError: unknown;
            try {
              await denied.subscribe("fixture.ticks", { count: 1 });
            } catch (error) {
              subscribeError = error;
            }
            expect(subscribeError instanceof Error && /null capability/iu.test(subscribeError.message), "typed subscribe rejects with null capability");
          }, { bearerToken, bindings: parsedBindings });
        }
      });
    }

    await checks.run("generated Cap'n Proto bindings support typed calls, verdicts, failures, filters, state reads, and cancellation", `${RULE}#generated-service`, async (signal) => {
      const api = parsedBindings.services?.api;
      const invokeOnly: CapnpBindings = api !== undefined && mode === "gate"
        ? {
            ...parsedBindings,
            services: {
              ...parsedBindings.services,
              api: { ...api, methods: api.methods.filter((m) => m.id !== "fixture.hold" || m.kind !== "call") },
            },
          }
        : parsedBindings;
      await withClient(async (client) => {
        const session = sessions.open("Cap'n Proto typed calls");
        expectEqual(await invokeRecorded(client, session, "fixture.echo", { text: "typed-capnp" }), { ok: true, value: { text: "typed-capnp" } }, "typed echo");
        expectEqual(
          await invokeRecorded(client, session, "fixture.check", { path: "bad" }),
          { ok: true, value: negativeReport, verdict: "negative" },
          "typed negative verdict",
        );
        const refused = expectFailure(await invokeRecorded(client, session, "fixture.refuse", {}), "typed refuse");
        expect(isObject(refused) && refused._tag === "Refused", "typed failure _tag is Refused");
        expectCallFailure(await invokeRecorded(client, session, "fixture.pages", { count: 25, limit: 0 }), "invalid-input", "typed invalid pages");
        expectEqual(
          await invokeRecorded(client, session, "fixture.pages", { count: 6, where: EVEN_FILTER }),
          { ok: true, value: { items: pageItems(1, 6, isEven), nextCursor: null } },
          "typed filtered pages",
        );
        expectEqual(await invokeRecorded(client, session, "fixture.switch.set", { on: true }), { ok: true, value: null }, "typed switch.set");
        expectEqual(await client.getState("fixture.switch.set"), { ok: true, value: { on: true } }, "typed getState");

        const fixtureSession = sessions.open("Cap'n Proto typed cancellation", { mode: "fixture" });
        const holdKey = `typed-hold-${randomUUID()}`;
        if (mode === "gate") {
          expectEqual(await client.authenticate(), { refused: false }, "typed Gate authenticate");
          expectCallFailure(
            await invokeRecorded(client, fixtureSession, "fixture.hold", { key: holdKey }, AbortSignal.timeout(100)),
            "cancelled",
            "typed one-RPC hold cancel",
          );
        }
        const finishKey = `typed-finish-${randomUUID()}`;
        expectEqual(
          expectValue(await cancelHeld(client, session, "fixture.finish", finishKey, signal), "typed finish"),
          { key: finishKey },
          "typed finishAfterCancel",
        );
        if (mode === "gate") {
          const open = await client.subscribe("fixture.watch", { key: `typed-close-${randomUUID()}` });
          expect(open.ok, "typed open watch before close");
          if (open.ok) {
            const end = open.stream[Symbol.asyncIterator]().next();
            await client.close();
            expectEqual((await end).done, true, "closing client ends open typed subscription");
          }
        }
      }, { bindings: invokeOnly });
    });

    await checks.run("typed event subscriptions deliver compact occurrences with name, UTC timestamps, cursors, and truncation", `${RULE}#typed-occurrences`, async () => {
      await withClient(async (client) => {
        const session = sessions.open("Cap'n Proto typed ticks");
        const sub = await subscribeRecorded(client, session, "fixture.ticks", { count: 100, gap: 33 }, {});
        expect(sub.ok, "typed subscribe fixture.ticks");
        if (!sub.ok) return;
        let count = 0;
        for await (const occ of sub.stream) {
          count += 1;
          expectEqual(occ.data, { n: count }, "typed occurrence data");
          expectEqual(occ.cursor, String(count), "typed occurrence cursor");
          expectEqual(occ.eventId, String(count), "typed occurrence eventId");
          expectEqual(occ.name, "fixture.ticks", "typed occurrence name");
          expectEqual(occ.timestamp, new Date(occ.timestamp).toISOString(), "typed occurrence UTC ISO timestamp");
          expectEqual(occ.truncated ?? false, count === 33, "typed occurrence truncated bit");
        }
        expectEqual(count, 100, "typed occurrence count");
      }, { bindings: parsedBindings });
    });

    if (options.bufferLimit === undefined || options.bufferLimit >= CAPNP_MAX_BATCH_SIZE) {
      await checks.run("typed event sink batches queued occurrences in order up to the 128-occurrence cap", `${RULE}#generated-service`, async (signal) => {
        await withClient(async (client) => {
          const session = sessions.open("Cap'n Proto typed batching");
          const key = `typed-batch-${randomUUID()}`;
          const release = Promise.withResolvers<void>();
          let largest = 0;
          const sub = await subscribeRecorded(client, session, "fixture.watch", { key }, {}, signal, {
            beforeAck: (_, size) => {
              largest = Math.max(largest, size);
              return release.promise;
            },
          });
          expect(sub.ok, "typed watch started");
          if (!sub.ok) return;
          const watching = (present: boolean) =>
            until(
              "typed subscription registration",
              async (): Promise<readonly string[]> => {
                const result = await client.invoke("fixture.watching", {});
                if (isCallFailure(result) || !result.ok || !isObject(result.value)) return [];
                return isStringArray(result.value.keys) ? result.value.keys : [];
              },
              (keys) => keys.includes(key) === present,
              signal,
            );
          try {
            await watching(true);
            const total = CAPNP_MAX_BATCH_SIZE + 32;
            const iterator = sub.stream[Symbol.asyncIterator]();
            expectEqual(await invokeRecorded(client, session, "fixture.signal", { key, value: "ready" }), { ok: true, value: { delivered: 1 } }, "signal ready");
            const first = await iterator.next();
            expect(!first.done, "first typed watch occurrence");
            if (!first.done) {
              expectEqual(first.value.name, "fixture.watch", "typed watch name");
              expectEqual(first.value.cursor, undefined, "typed watch omits cursor");
            }
            try {
              for (let i = 0; i < total; i++) {
                expectEqual(await invokeRecorded(client, session, "fixture.signal", { key, value: String(i) }), { ok: true, value: { delivered: 1 } }, `signal ${i}`);
              }
            } finally {
              release.resolve();
            }
            for (let i = 0; i < total; i++) {
              const item = await iterator.next();
              expect(!item.done, `typed queued occurrence ${i}`);
              if (!item.done) {
                expectEqual(item.value.data, { key, value: String(i) }, `typed queued data ${i}`);
                expectEqual(item.value.truncated ?? false, false, `typed queued truncated ${i}`);
              }
            }
            expect(largest > 0 && largest <= CAPNP_MAX_BATCH_SIZE, `expected batch size in 1..${CAPNP_MAX_BATCH_SIZE}, got ${largest}`);
            await sub.cancel();
            await watching(false);
          } finally {
            release.resolve();
            await sub.cancel();
          }
        }, { bindings: parsedBindings });
      });
    }
  }

  await sessions.check(checks);
  return checks;
}
