import { test } from "node:test";

import type { Availability } from "@acid-cat/spec-ts";
import { Context, Effect, Schema, Stream, SubscriptionRef } from "effect";

import { App, Capability, Event, Handles, Session } from "../src/index.ts";
import type { Provider } from "../src/index.ts";

class Connection extends Context.Service<Connection, SubscriptionRef.SubscriptionRef<Availability>>()("probe/Connection") {}
class Progress extends Context.Service<Progress, SubscriptionRef.SubscriptionRef<string>>()("probe/Progress") {}
class Store extends Context.Service<Store, { readonly save: Effect.Effect<void> }>()("probe/Store") {}

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const save = Capability.make({
  id: "probe.save",
  description: "Save the document.",
  audience: ["app"],
  availability: Connection,
  state: { schema: Schema.String, value: Progress },
  run: () => Effect.flatMap(Store, (store) => store.save).pipe(Effect.as(null)),
});

test("Capability.make keeps the literal id", () => {
  const id: "probe.save" = save.id;
  // @ts-expect-error The id is "probe.save".
  const other: "probe.load" = save.id;
  void [id, other];
});

test("Capability.make needs the services of availability, state and run", () => {
  const services: Equals<Capability.Services<typeof save>, Connection | Progress | Store> = true;
  void services;
});

test("InputOf, OutputOf, FailureOf, StateOf, PayloadOf and HandleOf handle declarations with omitted input or output", () => {
  const Offline = Schema.TaggedStruct("Offline", { since: Schema.optionalKey(Schema.String) });
  const Status = Schema.Struct({ on: Schema.Boolean });
  const firmwareUpdate = {
    id: "probe.firmware.update",
    description: "Update the firmware.",
    audience: ["app"],
    failures: [Offline],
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
    input: Schema.Struct({ on: Schema.Boolean }),
    failures: [Offline],
  } as const;
  const ping = { id: "probe.ping", description: "A ping.", audience: ["app"] } as const;
  const changed = {
    id: "probe.changed",
    description: "The status changed.",
    audience: ["app"],
    input: Schema.Struct({ room: Schema.String }),
    payload: Status,
  } as const;

  const provider: Provider.Shape = {
    capabilities: Effect.succeed([]),
    invoke: () => Effect.succeed({ ok: true, value: null }),
    subscribe: () => Effect.succeed(Stream.empty),
  };
  const forwardedFirmware = Capability.forward(firmwareUpdate, Effect.succeed(provider));
  const forwardedStatus = Capability.forward(statusGet, Effect.succeed(provider));
  const forwardedPing = Event.forward(ping, Effect.succeed(provider));
  const forwardedChanged = Event.forward(changed, Effect.succeed(provider));

  const checks: readonly [
    Equals<Capability.InputOf<typeof firmwareUpdate>, {}>,
    Equals<Capability.OutputOf<typeof firmwareUpdate>, null>,
    Equals<Capability.FailureOf<typeof firmwareUpdate>, typeof Offline.Type>,
    Equals<Capability.StateOf<typeof firmwareUpdate>, never>,
    Equals<Capability.InputOf<typeof forwardedFirmware>, {}>,
    Equals<Capability.OutputOf<typeof forwardedFirmware>, null>,
    Equals<Capability.InputOf<typeof statusGet>, {}>,
    Equals<Capability.OutputOf<typeof statusGet>, typeof Status.Type>,
    Equals<Capability.FailureOf<typeof statusGet>, never>,
    Equals<Capability.StateOf<typeof statusGet>, typeof Status.Encoded>,
    Equals<Capability.OutputOf<typeof forwardedStatus>, typeof Status.Type>,
    Equals<Capability.InputOf<typeof powerSet>, { readonly on: boolean }>,
    Equals<Capability.OutputOf<typeof powerSet>, null>,
    Equals<Event.InputOf<typeof ping>, {}>,
    Equals<Event.PayloadOf<typeof ping>, {}>,
    Equals<Event.InputOf<typeof forwardedPing>, {}>,
    Equals<Event.PayloadOf<typeof forwardedPing>, {}>,
    Equals<Event.InputOf<typeof changed>, { readonly room: string }>,
    Equals<Event.PayloadOf<typeof changed>, typeof Status.Type>,
    Equals<Event.PayloadOf<typeof forwardedChanged>, typeof Status.Type>,
  ] = [true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true, true];

  const app = App.forwardRest(
    App.make({ targets: { app: { surfaces: ["typescript"] } }, capabilities: [forwardedFirmware], events: [forwardedPing] }),
    { capabilities: [firmwareUpdate, statusGet, powerSet], events: [ping, changed] },
    Effect.succeed(provider),
  );
  const checkCalls = (
    firmware: Handles.HandleOf<typeof firmwareUpdate>,
    status: Handles.HandleOf<typeof statusGet>,
    pings: Handles.EventHandleOf<typeof ping>,
    changes: Handles.EventHandleOf<typeof changed>,
    session: Session.Session,
    promiseSession: Handles.PromiseSession,
  ) => {
    const e1: Effect.Effect<null, typeof Offline.Type | Session.CallFailed> = session.execute(firmwareUpdate, {});
    const e2: Effect.Effect<null, typeof Offline.Type | Session.CallFailed> = session.execute(forwardedFirmware, {});
    const e3: Effect.Effect<typeof Status.Type, Session.CallFailed> = session.execute(statusGet, {});
    const e4: Effect.Effect<null, typeof Offline.Type | Session.CallFailed> = session.call(powerSet, { on: true });
    const h1 = promiseSession.handle(firmwareUpdate).execute({});
    const h2 = promiseSession.handle(statusGet).execute({});
    const h3 = promiseSession.event(ping).subscribe({});
    const h4 = promiseSession.event(changed).subscribe({ room: "hall" });
    // @ts-expect-error probe.power.set requires `on: boolean`.
    const badPower = session.execute(powerSet, { on: "yes" });
    // @ts-expect-error probe.changed requires `room: string`.
    const badChanged = changes.subscribe({ room: 1 });
    return [app, firmware.execute({}), status.execute({}), pings.subscribe({}), e1, e2, e3, e4, h1, h2, h3, h4, badPower, badChanged];
  };
  void [checks, checkCalls];
});
