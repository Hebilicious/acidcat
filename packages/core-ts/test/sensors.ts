import { z } from "zod";

import { capabilitiesFor, defineApp, eventsFor, verdict } from "../src/index.ts";
import type { Emitted, ToJsonSchema } from "../src/index.ts";

export const Reading = z.object({ room: z.string(), celsius: z.number() }).meta({ id: "Reading" });
export type Reading = z.infer<typeof Reading>;

export class Sensors {
  readonly #listeners = new Set<(reading: Emitted<Reading>) => void>();
  readonly history: Emitted<Reading>[] = [];
  /** The clock of the sensors stands still, so the age of a reading does not depend on the speed of the test. */
  readonly now = Date.parse("2026-11-10T09:00:00.000Z");

  ago(ms: number): string {
    return new Date(this.now - ms).toISOString();
  }

  emit(room: string, celsius: number, timestamp = this.ago(0)): void {
    const emitted = { data: { room, celsius }, eventId: `reading-${this.history.length}`, timestamp, cursor: String(this.history.length) };
    this.history.push(emitted);
    this.#listeners.forEach((listener) => listener(emitted));
  }

  get listeners(): number {
    return this.#listeners.size;
  }

  listen(signal: AbortSignal): AsyncIterable<Emitted<Reading>> {
    return queueOf<Emitted<Reading>>(signal, (push) => {
      this.#listeners.add(push);
      return () => this.#listeners.delete(push);
    });
  }
}

export function queueOf<T>(signal: AbortSignal, subscribe: (push: (value: T) => void) => () => void): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      const queue: T[] = [];
      let wake = () => {};
      const unsubscribe = subscribe((value) => {
        queue.push(value);
        wake();
      });
      const onAbort = () => wake();
      signal.addEventListener("abort", onAbort);
      const stop = () => {
        unsubscribe();
        signal.removeEventListener("abort", onAbort);
      };
      if (signal.aborted) stop();
      return {
        async next(): Promise<IteratorResult<T, undefined>> {
          for (;;) {
            if (signal.aborted) {
              stop();
              return { done: true, value: undefined };
            }
            const value = queue.shift();
            if (value !== undefined) return { done: false, value };
            await new Promise<void>((resolve) => (wake = resolve));
          }
        },
        async return(): Promise<IteratorResult<T, undefined>> {
          stop();
          return { done: true, value: undefined };
        },
      };
    },
  };
}

export interface Context {
  readonly sensors: Sensors;
}

const event = eventsFor<Context>();
const capability = capabilitiesFor<Context>();

export const readingChanged = event({
  id: "sensor.reading.changed",
  description: "A sensor gave a new reading. The occurrence gives the room and the temperature.",
  audience: ["app", "api", "cli", "mcp"],
  input: z.object({ room: z.string().optional() }),
  payload: Reading,
  async *subscribe({ room }, { context, signal, cursor, maxAgeMs }) {
    if (cursor !== undefined) {
      const after = Number(cursor);
      const oldest = maxAgeMs === undefined ? 0 : context.sensors.now - maxAgeMs;
      let skipped = false;
      for (const reading of context.sensors.history.slice(after + 1)) {
        if (Date.parse(reading.timestamp ?? "") < oldest) {
          skipped = true;
          continue;
        }
        if (room === undefined || reading.data.room === room) yield skipped ? { ...reading, truncated: true } : reading;
        skipped = false;
      }
    }
    for await (const reading of context.sensors.listen(signal)) {
      if (room === undefined || reading.data.room === room) yield reading;
    }
  },
});

export const ticks = event({
  id: "sensor.ticks",
  description: "Three ticks, then the subscription is complete.",
  audience: ["app", "api", "cli", "mcp"],
  async *subscribe() {
    for (let tick = 0; tick < 3; tick += 1) yield { data: {} };
  },
});

export const clock = event({
  id: "sensor.clock",
  description: "A tick every 10 milliseconds.",
  audience: ["app", "api", "cli", "mcp"],
  async *subscribe(_, { signal }) {
    while (!signal.aborted) {
      yield { data: {} };
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  },
});

export const broken = event({
  id: "sensor.broken",
  description: "One good reading, then a reading that is too hot.",
  audience: ["app", "api", "cli", "mcp"],
  payload: z.object({ room: z.string(), celsius: z.number().max(100) }),
  async *subscribe() {
    yield { data: { room: "hall", celsius: 20 } };
    yield { data: { room: "hall", celsius: 500 } };
  },
});

export const failing = event({
  id: "sensor.failing",
  description: "One reading, then the sensor fails.",
  audience: ["app", "api", "cli", "mcp"],
  payload: Reading,
  async *subscribe() {
    yield { data: { room: "hall", celsius: 20 } };
    throw new Error("The secret sensor database is down.");
  },
});

export const hidden = event({
  id: "sensor.hidden",
  description: "An event for another target.",
  audience: ["other"],
  async *subscribe() {},
});

export const threshold = event({
  id: "sensor.threshold",
  description: "The readings above a temperature.",
  audience: ["app", "api", "cli", "mcp"],
  input: z.union([z.object({ above: z.number() }), z.object({ below: z.number() })]),
  payload: Reading,
  async *subscribe(input, { context, signal }) {
    for await (const reading of context.sensors.listen(signal)) {
      if ("above" in input ? reading.data.celsius > input.above : reading.data.celsius < input.below) yield reading;
    }
  },
});

export const read = capability({
  id: "sensor.read",
  description: "The last reading.",
  audience: ["app", "api", "cli", "mcp"],
  readOnly: true,
  output: Reading.nullable(),
  run: (_, { context }) => verdict.positive(context.sensors.history.at(-1)?.data ?? null),
});

export const sensorsApp = defineApp<Context>({
  title: "Sensors",
  description: "Temperature sensors that give readings as events.",
  targets: {
    app: { surfaces: ["typescript"] },
    api: { surfaces: ["http"] },
    cli: { surfaces: ["cli"] },
    mcp: { surfaces: ["mcp"] },
    other: { surfaces: ["typescript"] },
  },
  capabilities: [read],
  events: [readingChanged, ticks, clock, broken, failing, hidden, threshold],
});

export const toJsonSchema: ToJsonSchema = (schema) => {
  if (!(schema instanceof z.ZodType)) throw new TypeError("The sensors give only Zod schemas.");
  return z.toJSONSchema(schema, { target: "draft-2020-12" });
};

export const sensorOptions = (sensors = new Sensors()) => ({ context: { sensors }, toJsonSchema, onDefect: () => undefined });
