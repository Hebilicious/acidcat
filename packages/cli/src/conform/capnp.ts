import { createHash, randomUUID } from "node:crypto";

import { decodeJsonBytes } from "@acid-cat/shared-ts/capnp/acidcat-schema";
import { CapnpClient } from "@acid-cat/shared-ts/capnp/client";
import { connectCapnpTransportNode } from "@acid-cat/shared-ts/capnp/node-transport";
import type { NodeCapnpConnectOptions } from "@acid-cat/shared-ts/capnp/node-transport";
import { CallFailureError, isCallFailure } from "@acid-cat/spec-ts";
import type { CallFailure, Occurrence, Outcome } from "@acid-cat/spec-ts";

import { isObject, isStringArray, memberOf } from "../json.ts";
import {
  Checks,
  EVEN_FILTER,
  eventIdsOf,
  expect,
  expectEqual,
  expectOccurrence,
  idsOf,
  negativeReport,
  pageItems,
  sorted,
  startsOf,
  until,
} from "./check.ts";
import type { StartsCounts } from "./check.ts";

const RULE = "spec/surfaces/capnp.md";

export interface CapnpConformOptions {
  readonly address: string;
  readonly mode?: "gate" | "direct" | undefined;
  readonly bearerToken?: string | undefined;
  readonly bufferLimit?: number | undefined;
  readonly deadline: number;
  readonly signal?: AbortSignal | undefined;
}

function parseCapnpTarget(address: string): NodeCapnpConnectOptions {
  if (address.startsWith("ws://") || address.startsWith("wss://")) {
    return { websocketUrl: address };
  }
  if (address.startsWith("unix://")) {
    return { unixPath: address.slice("unix://".length) };
  }
  const stripped = address.startsWith("capnp://") ? address.slice("capnp://".length) : address;
  const lastColon = stripped.lastIndexOf(":");
  if (lastColon <= 0) {
    throw new Error(`Invalid Cap'n Proto endpoint address: ${address}`);
  }
  const host = stripped.slice(0, lastColon).replace(/^\[|\]$/gu, "");
  const port = Number(stripped.slice(lastColon + 1));
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`Invalid Cap'n Proto port in address: ${address}`);
  }
  return { host, port };
}

async function openCapnpClient(
  options: CapnpConformOptions,
  override?: { readonly bearerToken?: string | undefined },
): Promise<CapnpClient> {
  const connectOpts = parseCapnpTarget(options.address);
  const transport = await connectCapnpTransportNode(connectOpts);
  return new CapnpClient(transport, {
    mode: options.mode ?? "direct",
    bearerToken: override?.bearerToken ?? options.bearerToken ?? "",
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

export async function checkCapnp(options: CapnpConformOptions): Promise<Checks> {
  const checks = new Checks("capnp", options.deadline, options.signal);

  const withClient = async <T>(fn: (client: CapnpClient) => Promise<T>): Promise<T> => {
    const client = await openCapnpClient(options);
    try {
      return await fn(client);
    } finally {
      await client.close();
    }
  };

  if (options.mode === "gate") {
    await checks.run("Gate refuses invalid credentials without opening a session", `${RULE}#authentication`, async () => {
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

  await checks.run("Session.listCapabilities lists the target capabilities with availability", `${RULE}#discovery`, async () => {
    await withClient(async (client) => {
      const list = await client.listCapabilities();
      expectEqual(sorted(list.map((c) => c.id)), idsOf("api"), "capability ids");
      expect(list.every((c) => typeof c.availability.available === "boolean"), "each capability has availability");
      const switchCap = list.find((c) => c.id === "fixture.switch.set");
      expect(switchCap?.hasState === true, "fixture.switch.set reports hasState: true");
    });
  });

  await checks.run("Session.listEvents lists the events of the target", `${RULE}#discovery`, async () => {
    await withClient(async (client) => {
      const events = await client.listEvents();
      expectEqual(sorted(events), eventIdsOf("api"), "event ids");
    });
  });

  await checks.run("Session.startCall + ActiveCall.wait returns Value in 1 RTT", `${RULE}#invoking-capabilities`, async () => {
    await withClient(async (client) => {
      const value = expectValue(await client.invoke("fixture.echo", { text: "hello-capnp" }), "fixture.echo");
      expectEqual(value, { text: "hello-capnp" }, "value");
      expectEqual(await client.invoke("fixture.check", { path: "bad" }), { ok: true, value: negativeReport, verdict: "negative" }, "negative report");
    });
  });

  await checks.run("pagination and filters work over Cap'n Proto", "spec/extensions/pagination.md", async () => {
    await withClient(async (client) => {
      const p1 = expectValue(await client.invoke("fixture.pages", { count: 25 }), "fixture.pages");
      expectEqual(p1, { items: pageItems(1, 10), nextCursor: "10" }, "page 1");
      const pFiltered = expectValue(await client.invoke("fixture.pages", { count: 25, where: EVEN_FILTER }), "filtered fixture.pages");
      const items = memberOf(pFiltered, "items");
      expect(Array.isArray(items) && items.length > 0, "filtered items non-empty");
    });
  });

  await checks.run("a domain failure returns Outcome.failure", `${RULE}#invoking-capabilities`, async () => {
    await withClient(async (client) => {
      const err = expectFailure(await client.invoke("fixture.refuse", {}), "fixture.refuse");
      expect(isObject(err) && err._tag === "Refused", "failure _tag is Refused");
    });
  });

  await checks.run("an unknown capability returns CallFailure(unknown-capability)", `${RULE}#invoking-capabilities`, async () => {
    await withClient(async (client) => {
      expectCallFailure(await client.invoke("fixture.does-not-exist", {}), "unknown-capability", "unknown capability");
    });
  });

  await checks.run("invalid input fails with invalid-input without running the capability", `${RULE}#invoking-capabilities`, async () => {
    await withClient(async (client) => {
      const before: StartsCounts = startsOf(expectValue(await client.invoke("fixture.starts", {}), "fixture.starts before"));
      expectCallFailure(await client.invoke("fixture.echo", { text: 12345 }), "invalid-input", "invalid input");
      const after: StartsCounts = startsOf(expectValue(await client.invoke("fixture.starts", {}), "fixture.starts after"));
      expectEqual(after.echo, before.echo, "fixture.echo did not start");
    });
  });

  await checks.run("a defect returns CallFailure(internal) without leaking internal details", `${RULE}#invoking-capabilities`, async () => {
    await withClient(async (client) => {
      const cf = expectCallFailure(await client.invoke("fixture.crash", {}), "internal", "crash");
      expect(!cf.message.includes("secret"), `internal message leaked details: ${cf.message}`);
    });
  });

  await checks.run("an unavailable capability fails with unavailable and recovers", `${RULE}#availability-and-state`, async () => {
    await withClient(async (client) => {
      expectValue(await client.invoke("fixture.switch.set", { on: false }), "switch off");
      try {
        expectCallFailure(await client.invoke("fixture.toggle", {}), "unavailable", "unavailable toggle");
      } finally {
        await client.invoke("fixture.switch.set", { on: true });
      }
      expectValue(await client.invoke("fixture.toggle", {}), "recovered toggle");
    });
  });

  await checks.run("unauthenticated, forbidden, and rate-limited with retryAfterSeconds preserve CallFailure fields", `${RULE}#invoking-capabilities`, async () => {
    await withClient(async (client) => {
      expectCallFailure(await client.invoke("fixture.guard", { kind: "unauthenticated" }), "unauthenticated", "unauthenticated");
      expectCallFailure(await client.invoke("fixture.guard", { kind: "forbidden" }), "forbidden", "forbidden");
      const limited = expectCallFailure(
        await client.invoke("fixture.guard", { kind: "rate-limited", retryAfterSeconds: 42 }),
        "rate-limited",
        "rate-limited",
      );
      expectEqual(limited.retryAfterSeconds, 42, "retryAfterSeconds");
    });
  });

  async function cancelHeld(client: CapnpClient, id: string, key: string, signal: AbortSignal) {
    const call = client.startCall(id, { key });
    await until(
      id + " entered in-flight state",
      async (): Promise<readonly string[]> => {
        const out = await client.invoke("fixture.held", {});
        if (isCallFailure(out) || !out.ok || !isObject(out.value)) return [];
        return isStringArray(out.value.keys) ? out.value.keys : [];
      },
      (keys) => keys.includes(key),
      signal,
    );
    await call.cancel();
    return call.wait();
  }

  await checks.run("ActiveCall.cancel cancels an in-flight call and returns CallFailure(cancelled)", `${RULE}#invocation-and-cancellation`, async (signal) => {
    await withClient(async (client) => {
      expectCallFailure(await cancelHeld(client, "fixture.hold", randomUUID(), signal), "cancelled", "cancelled hold");
    });
  });

  await checks.run("ActiveCall.cancel delivers clean final Value when finishAfterCancel is true", `${RULE}#invocation-and-cancellation`, async (signal) => {
    await withClient(async (client) => {
      const key = randomUUID();
      const outcome = await cancelHeld(client, "fixture.finish", key, signal);
      expectEqual(expectValue(outcome, "fixture.finish"), { key }, "clean final value after cancel");
    });
  });

  await checks.run("Session.getState reads state and returns unknown-capability when absent", `${RULE}#availability-and-state`, async () => {
    await withClient(async (client) => {
      expectValue(await client.invoke("fixture.switch.set", { on: true }), "set switch on");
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
      const badMaxAge = await client.subscribe("fixture.ticks", { count: 2 }, { maxAgeMs: -1 });
      expect(!badMaxAge.ok && badMaxAge.failure.kind === "invalid-input", "negative maxAgeMs rejected");

      const first: Occurrence[] = [];
      const sub1 = await client.subscribe("fixture.ticks", { count: 4 }, {});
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
      const sub2 = await client.subscribe("fixture.ticks", { count: 4 }, { cursor: cursor2 });
      expect(sub2.ok, "resumed subscribe");
      if (!sub2.ok) return;
      for await (const occ of sub2.stream) {
        expectOccurrence(occ, "fixture.ticks");
        resumed.push(occ);
      }
      expectEqual(resumed.length, 2, "resumed receives remaining 2 occurrences");
    });
  });

  await checks.run("Session.subscribe ends with internal callFailure on broken stream without leaking details", `${RULE}#events`, async () => {
    await withClient(async (client) => {
      const sub = await client.subscribe("fixture.broken", {}, {});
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

  await checks.run("cancelling one subscription does not cancel sibling subscriptions", `${RULE}#events`, async (signal) => {
    await withClient(async (client) => {
      const keyA = `capnp-watch-a-${randomUUID()}`;
      const keyB = `capnp-watch-b-${randomUUID()}`;
      const subA = await client.subscribe("fixture.watch", { key: keyA }, {});
      const subB = await client.subscribe("fixture.watch", { key: keyB }, {});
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
      expectValue(await client.invoke("fixture.signal", { key: keyB, value: "alive" }), "signal B");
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
    await checks.run("bounded EventSink ring buffer drops oldest occurrences and sets truncated=true for slow clients", `${RULE}#events`, async (signal) => {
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

  return checks;
}
