import assert from "node:assert/strict";
import { test } from "node:test";
import { callFailure, ok } from "@acid-cat/spec-ts";
import type { Occurrence } from "@acid-cat/spec-ts";

import { CapnpClient } from "../src/capnp/client.ts";
import { memoryCapnpTransportPair, StreamFrameDecoder } from "../src/capnp/framing.ts";
import { serveCapnpConnection } from "../src/capnp/server.ts";
import type { CapnpSessionAdapter } from "../src/capnp/server.ts";

function makeAdapter(): CapnpSessionAdapter {
  return {
    listCapabilities: () => [{ id: "unit.hold", availability: { available: true }, hasState: false }],
    listEvents: () => ["unit.tick"],
    invoke: async (id, _input, signal) => {
      if (id === "unit.hold") {
        return new Promise((resolve) => {
          const onAbort = () => resolve(ok({ cleanStop: true }));
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        });
      }
      return callFailure("unknown-capability", "Unknown capability.");
    },
    subscribe: async (id, _input, resume, signal) => {
      if (id !== "unit.tick") return { ok: false, failure: callFailure("unknown-capability", "Unknown event.") };
      const start = resume.cursor === undefined ? 1 : Number(resume.cursor) + 1;
      async function* gen(): AsyncIterable<Occurrence> {
        for (let i = start; i <= start + 19; i++) {
          if (signal.aborted) return;
          yield {
            eventId: `ev-${i}`,
            name: "unit.tick",
            timestamp: "2026-12-10T00:00:00Z",
            data: { seq: i },
            cursor: String(i),
          };
        }
      }
      return { ok: true, stream: gen() };
    },
    getState: async () => ({ ok: false, failure: callFailure("unknown-capability", "No state.") }),
    watchCapabilities: async () => ({ ok: false, failure: callFailure("unavailable", "Not wired.") }),
    close: () => {},
  };
}

test("ActiveCall.cancel delivers clean final Value when finishAfterCancel is true", async () => {
  const [clientTransport, serverTransport] = memoryCapnpTransportPair();
  serveCapnpConnection(serverTransport, {
    mode: "direct",
    openDirectSession: () => makeAdapter(),
  });
  await using client = new CapnpClient(clientTransport, { mode: "direct" });
  const active = client.startCall("unit.hold", {});
  await active.cancel();
  assert.deepEqual(await active.wait(), { ok: true, value: { cleanStop: true } });
});

test("Bounded ring buffer drops oldest occurrences and marks truncated=true under small bufferLimit", async () => {
  const [clientTransport, serverTransport] = memoryCapnpTransportPair();
  serveCapnpConnection(serverTransport, {
    mode: "direct",
    openDirectSession: () => makeAdapter(),
    bufferLimit: 3,
  });
  await using client = new CapnpClient(clientTransport, { mode: "direct" });
  const sub = await client.subscribe("unit.tick", {}, { cursor: "0" });
  assert.equal(sub.ok, true);
  const received: Occurrence[] = [];
  for await (const occ of sub.stream) received.push(occ);
  assert.ok(received.length > 0);
  assert.ok(received.some((occ) => occ.truncated === true), "expected truncated=true when bufferLimit=3 drops older items");
});

test("StreamFrameDecoder rejects frames exceeding maxMessageBytes before allocating full payload", () => {
  const decoder = new StreamFrameDecoder(64);
  const header = new Uint8Array(8);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0, true);
  view.setUint32(4, 100, true);
  assert.throws(() => decoder.push(header), /exceeds 64 bytes/u);
});
