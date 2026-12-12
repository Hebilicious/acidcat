import assert from "node:assert/strict";
import { test } from "node:test";

import { isOccurrence } from "@acid-cat/spec-ts";

import { CallFailureError, catalogOf, createSession, defineApp, defineCapability, defineEvent, verdict, renderCatalog } from "../src/index.ts";
import type { Occurrences } from "../src/index.ts";
import { broken, hidden, readingChanged, sensorOptions, Sensors, sensorsApp, ticks, toJsonSchema } from "./sensors.ts";
import { until } from "../../../test-support/until.ts";

async function nextOf<Payload>(occurrences: Occurrences<Payload>) {
  const step = await occurrences.next();
  if (step.done === true) throw new Error("The subscription ended.");
  return step.value;
}

const kindOf = (started: Occurrences<unknown> | { readonly kind: string }) => ("kind" in started ? started.kind : undefined);

async function failureKind(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof CallFailureError) return error.kind;
    throw error;
  }
  throw new Error("The promise did not reject.");
}

test("the catalog has the events, after the capabilities, and each event has its schemas; with no events, it has no events member", () => {
  const catalog = catalogOf(sensorsApp, { toJsonSchema });
  assert.deepEqual(Object.keys(catalog), ["acidcat", "title", "description", "targets", "$defs", "capabilities", "events"]);
  assert.deepEqual(catalog.events?.["sensor.reading.changed"], {
    description: readingChanged.description,
    audience: ["app", "api", "cli", "mcp"],
    input: { type: "object", properties: { room: { type: "string" } }, additionalProperties: false },
    payload: { $ref: "#/$defs/Reading" },
  });
  assert.deepEqual(catalog.events?.["sensor.ticks"], { description: ticks.description, audience: ["app", "api", "cli", "mcp"] });
  assert.equal(catalog.events?.["sensor.threshold"]?.input?.type, "object");
  assert.ok(renderCatalog(sensorsApp, { toJsonSchema }).includes('"events": {'));
  const noEvents = defineApp({ targets: { app: { surfaces: ["typescript"] } }, capabilities: [] });
  assert.equal("events" in catalogOf(noEvents, { toJsonSchema }), false);
});

test("an id that is both a capability and an event stops the catalog and the session", () => {
  const app = defineApp({
    targets: { app: { surfaces: ["typescript"] } },
    capabilities: [defineCapability({ id: "probe.same", description: "A capability.", audience: ["app"], run: () => verdict.positive(null) })],
    events: [defineEvent({ id: "probe.same", description: "An event.", audience: ["app"], async *subscribe() {} })],
  });
  assert.throws(() => catalogOf(app, { toJsonSchema }), /probe\.same/);
  assert.throws(() => createSession(app, { target: "app", ...sensorOptions() }), /probe\.same/);
});

test("a subscription gives each occurrence, with the members of the provider or the ones that the surface makes", async (t) => {
  const sensors = new Sensors();
  await using session = createSession(sensorsApp, { target: "app", ...sensorOptions(sensors) });
  const handle = session.eventHandle(readingChanged);
  const occurrences = await handle.subscribe({ room: "kitchen" });
  await until(t, () => sensors.listeners, (listeners) => listeners === 1);
  sensors.emit("hall", 18, "2026-11-10T09:00:00.000Z");
  sensors.emit("kitchen", 21, "2026-11-10T09:00:01.000Z");
  const first = await nextOf(occurrences);
  assert.deepEqual(first, { eventId: "reading-1", name: "sensor.reading.changed", timestamp: "2026-11-10T09:00:01.000Z", data: { room: "kitchen", celsius: 21 }, cursor: "1" });
  first.data.celsius = 99;
  assert.equal(sensors.history[1]?.data.celsius, 21);

  const tick = await nextOf(await session.eventHandle(ticks).subscribe({}));
  assert.ok(isOccurrence(tick));
  assert.equal(tick.name, "sensor.ticks");
  assert.deepEqual(tick.data, {});
  assert.ok(tick.eventId.length > 0);
  assert.ok(!Number.isNaN(Date.parse(tick.timestamp)));
});

test("session.eventHandle only subscribes to the event object that the session serves", async () => {
  await using session = createSession(sensorsApp, { target: "app", ...sensorOptions() });
  assert.equal(await failureKind(session.eventHandle(hidden).subscribe({})), "unknown-capability");
  const other = defineEvent({ id: "sensor.ticks", description: "Another object with the same id.", audience: ["app"], async *subscribe() {} });
  assert.equal(await failureKind(session.eventHandle(other).subscribe({})), "unknown-capability");
});

test("non-finite maxAgeMs values fail as invalid-input in each way to subscribe", async () => {
  const sensors = new Sensors();
  await using session = createSession(sensorsApp, { target: "app", ...sensorOptions(sensors) });
  for (const maxAgeMs of [Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(kindOf(await session.subscribe("sensor.reading.changed", {}, { maxAgeMs })), "invalid-input", String(maxAgeMs));
    assert.equal(await failureKind(session.eventHandle(readingChanged).subscribe({}, { maxAgeMs })), "invalid-input", String(maxAgeMs));
  }
  assert.equal(sensors.listeners, 0);
});

test("a provider that throws when it starts fails as internal before the first occurrence", async () => {
  const defects: string[] = [];
  const app = defineApp({
    targets: { app: { surfaces: ["typescript"] } },
    capabilities: [],
    events: [
      defineEvent({
        id: "probe.throws",
        description: "subscribe throws.",
        audience: ["app"],
        subscribe: () => {
          throw new Error("secret");
        },
      }),
    ],
  });
  await using session = createSession(app, { target: "app", ...sensorOptions(), onDefect: (id) => defects.push(id) });
  const failure = await session.subscribe("probe.throws", {});
  assert.deepEqual(failure, { kind: "internal", message: "The event failed." });
  assert.deepEqual(defects, ["probe.throws"]);
});

test("a payload that does not agree with its schema ends the iterator with internal, then done", async () => {
  await using session = createSession(sensorsApp, { target: "app", ...sensorOptions() });
  const occurrences = await session.eventHandle(broken).subscribe({});
  assert.deepEqual((await nextOf(occurrences)).data, { room: "hall", celsius: 20 });
  await assert.rejects(occurrences.next(), (error) => error instanceof CallFailureError && error.kind === "internal" && error.message === "The event failed.");
  assert.deepEqual(await occurrences.next(), { done: true, value: undefined });
});

test("the cursor and maxAgeMs reach the provider, and a skipped occurrence gives truncated", async () => {
  const sensors = new Sensors();
  const old = sensors.ago(60_000);
  sensors.emit("hall", 1, old);
  sensors.emit("hall", 2, old);
  sensors.emit("hall", 3);
  await using session = createSession(sensorsApp, { target: "app", ...sensorOptions(sensors) });
  const resumed = await session.eventHandle(readingChanged).subscribe({}, { cursor: "0" });
  assert.deepEqual([(await nextOf(resumed)).cursor, (await nextOf(resumed)).cursor], ["1", "2"]);
  const recent = await session.eventHandle(readingChanged).subscribe({}, { cursor: "0", maxAgeMs: 1000 });
  const first = await nextOf(recent);
  assert.equal(first.cursor, "2");
  assert.equal(first.truncated, true);
});

test("an event with no payload schema must give an empty object", async () => {
  const app = defineApp({
    targets: { app: { surfaces: ["typescript"] } },
    capabilities: [],
    events: [
      defineEvent({
        id: "probe.filled",
        description: "Gives data that is not empty, with no payload schema.",
        audience: ["app"],
        async *subscribe() {
          yield { data: Object.defineProperty({}, "secret", { value: 1, enumerable: true }) };
        },
      }),
    ],
  });
  await using session = createSession(app, { target: "app", ...sensorOptions() });
  const filled = await session.subscribe("probe.filled", {});
  assert.ok(!("kind" in filled));
  await assert.rejects(filled.next(), (error) => error instanceof CallFailureError && error.kind === "internal");
});

