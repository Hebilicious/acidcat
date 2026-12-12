import { test } from "node:test";

import { z } from "zod";

import { createSession, defineApp, defineEvent, eventsFor, forwardEvent, forwardRest, verdict } from "../src/index.ts";
import type { EmptyInput, EventHandleOf, InputOf, Occurrence, PayloadOf, Provider } from "../src/index.ts";
import { toJsonSchema } from "./sensors.ts";

test("subscribe gets the type of its input from the input schema, and each data must agree with the payload schema", async () => {
  const event = eventsFor<{ readonly rooms: readonly string[] }>();
  const reading = event({
    id: "probe.reading",
    description: "A reading.",
    audience: ["app"],
    input: z.object({ room: z.string() }),
    payload: z.object({ celsius: z.number() }),
    async *subscribe({ room }, { context }) {
      if (context.rooms.includes(room)) yield { data: { celsius: 20 } };
    },
  });
  const tick = defineEvent({
    id: "probe.tick",
    description: "A tick.",
    audience: ["app"],
    async *subscribe(input) {
      const nothing: Record<string, never> = input;
      yield { data: nothing };
    },
  });
  const ids: readonly ["probe.reading", "probe.tick"] = [reading.id, tick.id];

  const wrong = [
    // @ts-expect-error The data must agree with the payload schema.
    event({ id: "probe.a", description: "x", audience: [], payload: z.object({ celsius: z.number() }), async *subscribe() { yield { data: { celsius: "hot" } }; } }),
    // @ts-expect-error `room` is a string.
    event({ id: "probe.b", description: "x", audience: [], input: z.object({ room: z.string() }), async *subscribe({ room }) { if (room === 1) yield { data: {} }; } }),
  ];

  const session = createSession(defineApp({ targets: { app: { surfaces: ["typescript"] } }, capabilities: [], events: [reading, tick] }), {
    target: "app",
    context: { rooms: ["hall"] },
    toJsonSchema,
  });
  const handle: EventHandleOf<typeof reading> = session.eventHandle(reading);
  const subscribe = () => handle.subscribe({ room: "hall" });
  const first = async () => {
    for await (const occurrence of await subscribe()) {
      const typed: Occurrence<{ celsius: number }> = occurrence;
      return typed.data.celsius;
    }
    return undefined;
  };
  // @ts-expect-error The input of the handle has the type of the input schema.
  const badInput = () => handle.subscribe({ room: 1 });
  const subscriptions = (readings: EventHandleOf<typeof reading>, ticks: EventHandleOf<typeof tick>) => [
    readings.subscribe({ room: "hall" }),
    // @ts-expect-error The input of probe.reading needs `room`.
    readings.subscribe({}),
    ticks.subscribe({}),
  ];
  void [ids, wrong, first, badInput, subscriptions];
  await session.dispose();
});

test("EventHandleOf, InputOf and PayloadOf handle forwarded event declarations with omitted input or payload", () => {
  type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
  const ping = { id: "probe.ping", description: "A ping.", audience: ["app"] } as const;
  const reading = { id: "probe.reading", description: "A reading.", audience: ["app"], input: z.object({ room: z.string() }), payload: z.object({ celsius: z.number() }) } as const;
  const provider: Provider = { capabilities: async () => new Map(), invoke: async () => verdict.positive(null), subscribe: async () => (async function* () {})() };
  const forwardedPing = forwardEvent(ping, () => provider);
  const forwardedReading = forwardEvent(reading, () => provider);

  const checks: readonly [
    Equals<InputOf<typeof ping>, EmptyInput>,
    Equals<PayloadOf<typeof ping>, EmptyInput>,
    Equals<InputOf<typeof forwardedPing>, EmptyInput>,
    Equals<PayloadOf<typeof forwardedPing>, EmptyInput>,
    Equals<InputOf<typeof reading>, { room: string }>,
    Equals<PayloadOf<typeof reading>, { celsius: number }>,
    Equals<PayloadOf<typeof forwardedReading>, { celsius: number }>,
  ] = [true, true, true, true, true, true, true];

  const app = forwardRest(defineApp({ targets: { app: { surfaces: ["typescript"] } }, capabilities: [], events: [forwardedPing] }), { capabilities: [], events: [ping, reading] }, () => provider);
  const checkSubscriptions = (pings: EventHandleOf<typeof ping>, readings: EventHandleOf<typeof reading>) => {
    const session = createSession(app, { target: "app", context: {} });
    const a = session.eventHandle(ping).subscribe({});
    const b = session.eventHandle(forwardedPing).subscribe({});
    const c = session.eventHandle(reading).subscribe({ room: "hall" });
    // @ts-expect-error probe.reading requires `room: string`.
    const badReading = readings.subscribe({ room: 1 });
    // @ts-expect-error probe.ping takes an empty input object.
    const badPing = pings.subscribe({ extra: 1 });
    return [a, b, c, badReading, badPing];
  };
  void [checks, checkSubscriptions];
});
