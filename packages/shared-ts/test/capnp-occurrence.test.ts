import assert from "node:assert/strict";
import { test } from "node:test";
import { Message, utils } from "capnp-es";
import { Message as RpcMessage } from "capnp-es/capnp/rpc";

import bindings from "../../../examples/aircon/catalog/aircon.bindings.json" with { type: "json" };
import cases from "../../../test-support/capnp-timestamps.json" with { type: "json" };
import { initStructAtPtr, readChildStruct, SIZE } from "../src/capnp/acidcat-schema.ts";
import { bindService } from "../src/capnp/bindings.ts";

test("typed occurrences preserve timestamp text and omit redundant pointers", () => {
  const name = "aircon.status.changed";
  const method = bindService({ bindings })?.find("event", name);
  assert.ok(method);
  const data = { fan: "auto", mode: "cool", power: true, roomCelsius: 25, targetCelsius: 22 };
  const eventId = "id";
  const write = (timestamp: string, cursor?: string) => {
    const parent = initStructAtPtr(new Message().initRoot(RpcMessage), SIZE.OnePtr);
    method.writeOccurrence(parent, { name, eventId, timestamp, data, ...(cursor === undefined ? {} : { cursor }) });
    return readChildStruct(parent, 0);
  };
  for (const [timestamp, ms] of Object.entries(cases.milliseconds)) {
    const wire = write(timestamp, eventId);
    for (const i of [1, 2, 4]) assert.ok(utils.isNull(utils.getPointer(i, wire)));
    assert.equal(utils.getBit(1, wire), true);
    assert.equal(utils.getInt64(8, wire), BigInt(ms));
    assert.equal(utils.getBit(2, wire), true);
    assert.deepEqual(method.readOccurrence(wire), { name, eventId, timestamp, data, cursor: eventId });
  }
  for (const timestamp of cases.text) {
    const wire = write(timestamp, "next");
    assert.equal(utils.getBit(1, wire), false);
    assert.equal(utils.getInt64(8, wire), 0n);
    assert.equal(utils.getText(2, wire), timestamp);
    assert.equal(utils.getBit(2, wire), false);
    assert.deepEqual(method.readOccurrence(wire), { name, eventId, timestamp, data, cursor: "next" });
  }
  const wire = write("1970-01-01T00:00:00.000Z");
  assert.ok(utils.isNull(utils.getPointer(4, wire)));
  assert.equal(method.readOccurrence(wire).cursor, undefined);
  for (const ms of cases.invalid) {
    utils.setInt64(8, BigInt(ms), wire);
    assert.throws(() => method.readOccurrence(wire), /timestampMs/u);
  }
  assert.throws(() => method.readOccurrence(write("")), /Invalid occurrence/u);
  const empty = write("2026-11-10T09:30:00Z", eventId);
  utils.setText(0, "", empty);
  assert.throws(() => method.readOccurrence(empty), /Invalid occurrence/u);
});

test("typed sinks accept one to 128 occurrences per batch", () => {
  const name = "aircon.status.changed";
  const method = bindService({ bindings })?.find("batch", name);
  assert.ok(method);
  const data = { fan: "auto", mode: "cool", power: true, roomCelsius: 25, targetCelsius: 22 };
  for (const length of [0, 1, 128, 129]) {
    const items = Array.from({ length }, (_, i) => ({ name, eventId: String(i), timestamp: "2026-11-10T09:30:00Z", data }));
    const parent = initStructAtPtr(new Message().initRoot(RpcMessage), SIZE.OnePtr);
    method.writeOccurrences(parent, items);
    if (length === 0 || length > 128) assert.throws(() => method.readOccurrences(parent), /batch size/u);
    else assert.deepEqual(method.readOccurrences(parent), items);
  }
});
