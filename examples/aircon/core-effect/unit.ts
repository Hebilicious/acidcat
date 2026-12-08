import { AVAILABLE } from "@acid-cat/spec-ts";
import type { Availability } from "@acid-cat/spec-ts";
import { Context, Effect, Layer, Ref, Stream, SubscriptionRef } from "effect";

import { App, Capability, Event } from "@acid-cat/core-effect";

import * as catalog from "./catalog.generated.ts";
import type { FanSpeed, Mode, Reading, Schedule, Status } from "./catalog.generated.ts";

export class Unit extends Context.Service<
  Unit,
  {
    readonly status: SubscriptionRef.SubscriptionRef<Status>;
    readonly connection: SubscriptionRef.SubscriptionRef<Availability>;
    readonly firmware: string;
    readonly schedule: Ref.Ref<Schedule>;
    readonly statusListeners: SubscriptionRef.SubscriptionRef<number>;
  }
>()("aircon/Unit") {}

export const unitLayer = Layer.effect(
  Unit,
  Effect.gen(function* () {
    return {
      status: yield* SubscriptionRef.make<Status>({ power: false, mode: "cool", fan: "auto", targetCelsius: 22, roomCelsius: 25 }),
      connection: yield* SubscriptionRef.make<Availability>(AVAILABLE),
      firmware: "1.0.0",
      schedule: yield* Ref.make<Schedule>({ days: [], hours: [] }),
      statusListeners: yield* SubscriptionRef.make(0),
    };
  }),
);

export const onlineStatus = Effect.gen(function* () {
  const unit = yield* Unit;
  if (!(yield* SubscriptionRef.get(unit.connection)).available) return yield* Effect.fail(catalog.FailureOffline.make({ _tag: "Offline" }));
  return unit.status;
});

const change = (update: (status: Status) => Status) =>
  Effect.gen(function* () {
    yield* SubscriptionRef.update(yield* onlineStatus, update);
    return null;
  });

export const statusGet = Capability.make({
  ...catalog.airconStatusGet,
  state: { ...catalog.airconStatusGet.state, value: Unit.useSync((unit) => unit.status) },
  run: () => Effect.flatMap(onlineStatus, SubscriptionRef.get),
});

const report = ({ power, mode, fan, targetCelsius, roomCelsius }: Status): string =>
  `power: ${power ? "on" : "off"}\nmode: ${mode}\nfan: ${fan}\ntarget: ${targetCelsius}°C\nroom: ${roomCelsius}°C\n`;

export const statusReport = Capability.make({
  ...catalog.airconStatusReport,
  run: () => Effect.map(Effect.flatMap(onlineStatus, SubscriptionRef.get), report),
});

const MODES: readonly Mode[] = ["cool", "heat", "dry", "fan", "auto"];
const FAN_SPEEDS: readonly FanSpeed[] = ["auto", "low", "medium", "high"];

const READINGS: readonly Reading[] = Array.from({ length: 24 }, (_, hour) => ({
  at: `2026-01-01T${String(hour).padStart(2, "0")}:00:00Z`,
  celsius: 20 + (hour % 6) / 2,
  mode: MODES[hour % MODES.length] ?? "cool",
  fan: FAN_SPEEDS[hour % FAN_SPEEDS.length] ?? "auto",
  alerts: [...(hour % 6 === 0 ? (["filter"] as const) : []), ...(hour % 4 === 0 ? (["frost"] as const) : [])],
  note: hour % 8 === 0 ? "defrost" : null,
}));

export const readingsList = Capability.make({
  ...catalog.airconReadingsList,
  run: ({ limit = 10, cursor = "0", where }) => {
    const first = Number(cursor);
    const matching = READINGS.filter((reading) => App.whereMatches(where, reading));
    return Effect.succeed({ items: matching.slice(first, first + limit), nextCursor: first + limit < matching.length ? String(first + limit) : null });
  },
});

export const statusRestore = Capability.make({
  ...catalog.airconStatusRestore,
  run: ({ status: { power, mode, fan, targetCelsius } }) => change((state) => ({ ...state, power, mode, fan, targetCelsius })),
});

export const powerSet = Capability.make({
  ...catalog.airconPowerSet,
  run: ({ on }) => change((state) => ({ ...state, power: on })),
});

export const modeSet = Capability.make({
  ...catalog.airconModeSet,
  run: ({ mode }) =>
    Effect.gen(function* () {
      if (!(yield* SubscriptionRef.get((yield* Unit).status)).power) return yield* Effect.fail(catalog.FailurePoweredOff.make({ _tag: "PoweredOff" }));
      return yield* change((state) => ({ ...state, mode }));
    }),
});

export const temperatureSet = Capability.make({
  ...catalog.airconTemperatureSet,
  run: ({ celsius }) => change((state) => ({ ...state, targetCelsius: celsius })),
});

export const fanSet = Capability.make({
  ...catalog.airconFanSet,
  run: ({ speed }) => change((state) => ({ ...state, fan: speed })),
});

export const scheduleSet = Capability.make({
  ...catalog.airconScheduleSet,
  run: ({ days, hours = [7] }) =>
    Effect.gen(function* () {
      yield* onlineStatus;
      const schedule = { days, hours };
      yield* Ref.set((yield* Unit).schedule, schedule);
      return schedule;
    }),
});

export const firmwareUpdate = Capability.make({
  ...catalog.airconFirmwareUpdate,
  availability: Unit.useSync((unit) => unit.connection),
  run: () => Effect.flatMap(Unit, (unit) => Effect.fail(catalog.FailureUpToDate.make({ _tag: "UpToDate", version: unit.firmware }))),
});

const sameStatus = (a: Status, b: Status) => JSON.stringify(a) === JSON.stringify(b);

export const statusChanged = Event.make({
  ...catalog.airconStatusChanged,
  subscribe: () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const unit = yield* Unit;
        yield* Effect.acquireRelease(SubscriptionRef.update(unit.statusListeners, (count) => count + 1), () =>
          SubscriptionRef.update(unit.statusListeners, (count) => count - 1),
        );
        return SubscriptionRef.changes(unit.status);
      }),
    ).pipe(
      Stream.changesWith(sameStatus),
      Stream.drop(1),
      Stream.map((status) => ({ data: status })),
    ),
});

export const unitApp: App.App<Unit> = App.make({
  ...catalog.application,
  capabilities: [statusGet, statusReport, statusRestore, readingsList, powerSet, modeSet, temperatureSet, fanSet, scheduleSet, firmwareUpdate],
  events: [statusChanged],
});
