import { test } from "node:test";

import { z } from "zod";

import { capabilitiesFor, createSession, defineApp, defineCapability, fail, forwardCapability, forwardRest, verdict } from "../src/index.ts";
import type { EmptyInput, FailuresOf, HandleOf, InputOf, OutputOf, Provider, Result, StateOf } from "../src/index.ts";

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

test("defineCapability and capabilitiesFor keep the literal id", () => {
  const find = defineCapability({ id: "probe.find", description: "Find a record.", audience: ["mcp"], run: () => verdict.positive(null) });
  const capability = capabilitiesFor<{ readonly store: Map<string, string> }>();
  const save = capability({ id: "probe.save", description: "Save a record.", audience: ["mcp"], run: () => verdict.positive(null) });

  const ids: readonly ["probe.find", "probe.save"] = [find.id, save.id];
  // @ts-expect-error The id is "probe.find".
  const other: "probe.load" = find.id;
  void [ids, other];
});

test("run gets the type of its input from the input schema, and its result must agree with the other schemas", () => {
  const Overflow = z.object({ _tag: z.literal("Overflow"), capacity: z.number() });
  const capability = capabilitiesFor<{ readonly capacity: number }>();
  const fill = capability({
    id: "probe.fill",
    description: "Add water.",
    audience: ["mcp"],
    input: z.object({ litres: z.number() }),
    failures: { Overflow },
    run: ({ litres }, { context }) => (litres > context.capacity ? fail({ _tag: "Overflow", capacity: context.capacity }) : verdict.positive(null)),
  });
  const empty = capability({
    id: "probe.empty",
    description: "Take no input.",
    audience: ["mcp"],
    run: (input) => {
      const nothing: Record<string, never> = input;
      return verdict.positive(nothing === input ? null : null);
    },
  });

  const wrong = [
    // @ts-expect-error The failure Overflow must have `capacity`.
    capability({ id: "probe.a", description: "x", audience: [], failures: { Overflow }, run: () => fail({ _tag: "Overflow" }) }),
    // @ts-expect-error The only failure is Overflow.
    capability({ id: "probe.b", description: "x", audience: [], failures: { Overflow }, run: () => fail({ _tag: "Empty" }) }),
    // @ts-expect-error With no output schema, the value is `null`.
    capability({ id: "probe.c", description: "x", audience: [], run: () => verdict.positive(1) }),
    // @ts-expect-error The value must agree with the output schema.
    capability({ id: "probe.d", description: "x", audience: [], output: z.object({ celsius: z.number() }), run: () => verdict.positive({ celsius: "hot" }) }),
    // @ts-expect-error `litres` is a number.
    capability({ id: "probe.e", description: "x", audience: [], input: z.object({ litres: z.number() }), run: ({ litres }) => verdict.positive(litres === "one" ? null : null) }),
  ];
  const calls = (filling: HandleOf<typeof fill>, emptying: HandleOf<typeof empty>) => [
    filling.execute({ litres: 1 }),
    // @ts-expect-error The input of probe.fill needs `litres`.
    filling.execute({}),
    emptying.execute({}),
  ];
  void [fill, empty, wrong, calls];
});

test("InputOf, OutputOf, FailuresOf, StateOf and HandleOf handle declarations with omitted input or output", () => {
  const Offline = z.object({ since: z.string().optional() });
  const Status = z.object({ on: z.boolean() });
  const firmwareUpdate = {
    id: "probe.firmware.update",
    description: "Update the firmware.",
    audience: ["app"],
    failures: { Offline },
  } as const;
  const statusGet = {
    id: "probe.status.get",
    description: "Read the status.",
    audience: ["app"],
    output: Status,
    state: { schema: Status },
  } as const;
  const powerSet = {
    id: "probe.power.set",
    description: "Turn the unit on or off.",
    audience: ["app"],
    input: z.object({ on: z.boolean() }),
    failures: { Offline },
  } as const;
  const provider: Provider = {
    capabilities: async () => new Map(),
    invoke: async () => verdict.positive(null),
    subscribe: async () => (async function* () {})(),
  };
  const forwardedFirmware = forwardCapability(firmwareUpdate, () => provider);
  const forwardedStatus = forwardCapability(statusGet, () => provider);

  const checks: readonly [
    Equals<InputOf<typeof firmwareUpdate>, EmptyInput>,
    Equals<OutputOf<typeof firmwareUpdate>, null>,
    Equals<FailuresOf<typeof firmwareUpdate>, { readonly _tag: "Offline" } & { since?: string | undefined }>,
    Equals<StateOf<typeof firmwareUpdate>, never>,
    Equals<InputOf<typeof forwardedFirmware>, EmptyInput>,
    Equals<OutputOf<typeof forwardedFirmware>, null>,
    Equals<InputOf<typeof statusGet>, EmptyInput>,
    Equals<OutputOf<typeof statusGet>, { on: boolean }>,
    Equals<FailuresOf<typeof statusGet>, never>,
    Equals<StateOf<typeof statusGet>, { on: boolean }>,
    Equals<OutputOf<typeof forwardedStatus>, { on: boolean }>,
    Equals<InputOf<typeof powerSet>, { on: boolean }>,
    Equals<OutputOf<typeof powerSet>, null>,
  ] = [true, true, true, true, true, true, true, true, true, true, true, true, true];

  const app = forwardRest(defineApp({ targets: { app: { surfaces: ["typescript"] } }, capabilities: [forwardedFirmware] }), {
    capabilities: [firmwareUpdate, statusGet, powerSet],
  }, () => provider);
  const checkCalls = (firmware: HandleOf<typeof firmwareUpdate>, status: HandleOf<typeof statusGet>) => {
    const session = createSession(app, { target: "app", context: {} });
    const f1: Promise<Result<null, { readonly _tag: "Offline" } & { since?: string | undefined }>> = session.handle(firmwareUpdate).execute({});
    const f2: Promise<Result<null, { readonly _tag: "Offline" } & { since?: string | undefined }>> = session.handle(forwardedFirmware).execute({});
    const f3: Promise<Result<null, { readonly _tag: "Offline" } & { since?: string | undefined }>> = session.call(firmwareUpdate, {});
    const s1: Promise<Result<{ on: boolean }, never>> = session.handle(statusGet).execute({});
    const p1: Promise<Result<null, { readonly _tag: "Offline" } & { since?: string | undefined }>> = session.handle(powerSet).execute({ on: true });
    // @ts-expect-error The input of probe.power.set requires `on: boolean`.
    const badPower = session.handle(powerSet).execute({ on: "yes" });
    // @ts-expect-error probe.firmware.update takes an empty input object.
    const badFirmware = firmware.execute({ extra: 1 });
    // @ts-expect-error probe.status.get takes an empty input object.
    const badStatus = status.execute({ extra: 1 });
    return [f1, f2, f3, s1, p1, badPower, badFirmware, badStatus];
  };
  void [checks, checkCalls];
});
