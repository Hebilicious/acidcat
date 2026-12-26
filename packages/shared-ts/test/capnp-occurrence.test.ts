import assert from "node:assert/strict";
import { duplexPair } from "node:stream";
import { test } from "node:test";
import { Message } from "capnp-typescript/wire";
import { RpcConnection } from "capnp-typescript/rpc";
import type { RpcCapability, RpcClientRef } from "capnp-typescript/rpc";

import bindings from "../../../examples/aircon/acidcatgen/aircon.bindings.json" with { type: "json" };
import cases from "../../../test-support/capnp-timestamps.json" with { type: "json" };
import {
  EVENT_SINK_METHOD,
  initChildStruct,
  initStructAtPtr,
  readChildStruct,
  readInterfaceCapIndex,
  readRootStruct,
  SIZE,
  writeInterfaceField,
  writeSubscriptionEnd,
} from "../src/capnp/acidcat-schema.ts";
import { bindService } from "../src/capnp/bindings.ts";
import { CapnpClient } from "../src/capnp/client.ts";
import { streamCapnpTransport } from "../src/capnp/node-transport.ts";

const AIRCON_EVENT = "aircon.status.changed";
const AIRCON_DATA = { fan: "auto", mode: "cool", power: true, roomCelsius: 25, targetCelsius: 22 } as const;

test("typed occurrences preserve timestamp text and omit redundant pointers", () => {
  const method = bindService({ bindings })?.find("event", AIRCON_EVENT);
  assert.ok(method);
  const eventId = "id";
  const write = (timestamp: string, cursor?: string) => {
    const parent = new Message().initRootStruct(SIZE.OnePtr);
    method.writeOccurrence(parent, { name: AIRCON_EVENT, eventId, timestamp, data: AIRCON_DATA, ...(cursor === undefined ? {} : { cursor }) });
    return readChildStruct(parent, 0);
  };
  for (const [timestamp, ms] of Object.entries(cases.milliseconds)) {
    const wire = write(timestamp, eventId);
    for (const i of [1, 2, 4]) assert.equal(wire.hasPointer(i), false);
    assert.equal(wire.getBool(1), true);
    assert.equal(wire.getInt64(8), BigInt(ms));
    assert.equal(wire.getBool(2), true);
    assert.deepEqual(method.readOccurrence(wire), { name: AIRCON_EVENT, eventId, timestamp, data: AIRCON_DATA, cursor: eventId });
  }
  for (const timestamp of cases.text) {
    const wire = write(timestamp, "next");
    assert.equal(wire.getBool(1), false);
    assert.equal(wire.getInt64(8), 0n);
    assert.equal(wire.getText(2), timestamp);
    assert.equal(wire.getBool(2), false);
    assert.deepEqual(method.readOccurrence(wire), { name: AIRCON_EVENT, eventId, timestamp, data: AIRCON_DATA, cursor: "next" });
  }
  const wire = write("1970-01-01T00:00:00.000Z");
  assert.equal(wire.hasPointer(4), false);
  assert.equal(method.readOccurrence(wire).cursor, undefined);
  for (const ms of cases.invalid) {
    wire.setInt64(8, BigInt(ms));
    assert.throws(() => method.readOccurrence(wire), /timestampMs/u);
  }
  assert.throws(() => method.readOccurrence(write("")), /Invalid occurrence/u);
  const empty = write("2026-11-10T09:30:00Z", eventId);
  empty.setText(0, "");
  assert.throws(() => method.readOccurrence(empty), /Invalid occurrence/u);
});

test("typed sinks accept one to 128 occurrences per batch", () => {
  const method = bindService({ bindings })?.find("batch", AIRCON_EVENT);
  assert.ok(method);
  for (const length of [0, 1, 128, 129]) {
    const items = Array.from({ length }, (_, i) => ({ name: AIRCON_EVENT, eventId: String(i), timestamp: "2026-11-10T09:30:00Z", data: AIRCON_DATA }));
    const parent = new Message().initRootStruct(SIZE.OnePtr);
    method.writeOccurrences(parent, items);
    if (length === 0 || length > 128) assert.throws(() => method.readOccurrences(parent), /batch size/u);
    else assert.deepEqual(method.readOccurrences(parent), items);
  }
});

test("CapnpClient preserves pipelined batch order and completion across async beforeAck hooks", async () => {
  const service = bindService({ bindings });
  assert.ok(service);
  const method = service.find("batch", AIRCON_EVENT);
  assert.ok(method);
  const make = (id: string) => ({ name: AIRCON_EVENT, eventId: id, timestamp: "2026-11-10T09:30:00Z", data: AIRCON_DATA });

  const [clientStream, serverStream] = duplexPair();
  const sinkReady = Promise.withResolvers<RpcClientRef>();
  const handleCap: RpcCapability = {
    call: () => ({ build: (root) => { initStructAtPtr(root, SIZE.Empty); } }),
  };
  const sessionCap: RpcCapability = {
    call: (_ifaceId, _methodId, params, context) => {
      const p = readRootStruct(params);
      const capIndex = readInterfaceCapIndex(p, method.cursor + 1);
      const cap = capIndex === undefined ? null : context.getCap(capIndex);
      assert.ok(cap);
      sinkReady.resolve(cap);
      return {
        build: (root, exportCap) => {
          const r = initStructAtPtr(root, SIZE.OnePtr);
          const subRes = initChildStruct(r, 0, SIZE.SubscribeResult);
          subRes.setUint16(0, 0);
          writeInterfaceField(subRes, 0, exportCap(handleCap));
        },
      };
    },
  };
  const serverConn = new RpcConnection(streamCapnpTransport(serverStream, {}, false, false, false), { bootstrap: sessionCap });
  const client = new CapnpClient(streamCapnpTransport(clientStream, {}, false, false, false), { mode: "direct", bindings });
  let sink: RpcClientRef | undefined;

  try {
    const release = Promise.withResolvers<void>();
    let entered = 0;
    const sub = await client.subscribe(AIRCON_EVENT, {}, {}, undefined, {
      beforeAck: () => {
        entered += 1;
        if (entered >= 2) release.resolve();
        return release.promise;
      },
    });
    assert.equal(sub.ok, true);
    if (!sub.ok) return;

    sink = await sinkReady.promise;
    const b1 = sink.call(method.iface, EVENT_SINK_METHOD.occurrences, (root) => {
      method.writeOccurrences(initStructAtPtr(root, SIZE.OnePtr), [make("0"), make("1")]);
    });
    const b2 = sink.call(method.iface, EVENT_SINK_METHOD.occurrences, (root) => {
      method.writeOccurrences(initStructAtPtr(root, SIZE.OnePtr), [make("2"), make("3")]);
    });
    const endQ = sink.call(method.iface, EVENT_SINK_METHOD.end, (root) => {
      const p = initStructAtPtr(root, SIZE.OnePtr);
      writeSubscriptionEnd(initChildStruct(p, 0, SIZE.SubscriptionEnd), { tag: "complete" });
    });

    const received: string[] = [];
    for await (const occ of sub.stream) received.push(occ.eventId);
    assert.deepEqual(received, ["0", "1", "2", "3"]);

    const answers = await Promise.all([b1.promise, b2.promise, endQ.promise]);
    for (const answer of answers) answer.release();
    await sub.cancel();
  } finally {
    sink?.release();
    await client.close();
    serverConn.close();
  }
});
