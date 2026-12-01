import { AVAILABLE, callFailure } from "@acid-cat/spec-ts";
import type { Availability } from "@acid-cat/spec-ts";
import { Console, Context, Effect, Layer, Option, Ref, Stdio, Stream, SubscriptionRef } from "effect";
import type { Scope } from "effect";

import { App, Capability, Event, Http, Mcp, Session } from "@acid-cat/core-effect";
import type { Provider } from "@acid-cat/core-effect";
import type { ServeError } from "@acid-cat/core-effect/NodeServer";

import * as catalog from "./catalog.generated.ts";
import type { Schedule, Status } from "./catalog.generated.ts";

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

export class Files extends Context.Service<Files, { readonly writeFile: (path: string, text: string) => Promise<void> }>()("aircon/Files") {}

/** A web page cannot load the network modules of Node.js, so the program on Node.js gives this service. */
export class Network extends Context.Service<
  Network,
  {
    readonly listen: (
      routes: { readonly [prefix: string]: (request: Request) => Promise<Response> },
      port: number | undefined,
    ) => Effect.Effect<{ readonly url: string }, ServeError, Scope.Scope>;
  }
>()("aircon/Network") {}

const onlineStatus = Effect.gen(function* () {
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

const written = (path: string, status: unknown) =>
  Effect.gen(function* () {
    const files = yield* Effect.serviceOption(Files);
    if (Option.isNone(files)) return yield* Effect.fail(catalog.FailureWriteFailed.make({ _tag: "WriteFailed" }));
    yield* Effect.tryPromise({ try: () => files.value.writeFile(path, JSON.stringify(status)), catch: () => catalog.FailureWriteFailed.make({ _tag: "WriteFailed" }) });
    return null;
  });

export const statusExport = Capability.make({
  ...catalog.airconStatusExport,
  run: ({ path }) => Effect.flatMap(Effect.flatMap(onlineStatus, SubscriptionRef.get), (status) => written(path, status)),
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

const cannotServe = new Session.CallFailed(callFailure("unavailable", "This program cannot serve the unit."));

const portInUse = (error: unknown): error is Error & { readonly port: number } =>
  error instanceof Error && "code" in error && error.code === "EADDRINUSE" && "port" in error && typeof error.port === "number";

const inUse = (error: ServeError) =>
  portInUse(error.cause) ? Effect.fail(new Session.CallFailed(callFailure("unavailable", `The port ${error.cause.port} is in use.`))) : Effect.die(error);

const serving = <R>(app: () => App.App<R>) =>
  [
    Capability.make({
      ...catalog.airconServerRun,
      finishAfterCancel: true,
      run: ({ port }) =>
        Effect.gen(function* () {
          const network = yield* Effect.serviceOption(Network);
          if (Option.isNone(network)) return yield* cannotServe;
          const context = yield* Effect.context<R>();
          const api = (request: Request) => Effect.runPromise(Effect.provideContext(Http.handle(app(), request, { allowedOrigins: [], target: "api", base: "/api" }), context));
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { url } = yield* network.value.listen({ "/api": api }, port).pipe(Effect.catchTag("ServeError", inUse));
              yield* Console.error(`${url}/api`);
              yield* Session.cancelled;
            }),
          );
          return null;
        }),
    }),
    Capability.make({
      ...catalog.airconMcpServe,
      run: () =>
        Effect.gen(function* () {
          const stdio = yield* Effect.serviceOption(Stdio.Stdio);
          if (Option.isNone(stdio)) return yield* cannotServe;
          yield* Mcp.serveStdio(app(), { name: "aircon", version: "0.1.0" }).pipe(Effect.provideService(Stdio.Stdio, stdio.value), Effect.orDie);
          return null;
        }),
    }),
  ] as const;

export const aircon: App.App<Unit> = App.make({
  ...catalog.application,
  capabilities: [statusGet, powerSet, modeSet, temperatureSet, fanSet, scheduleSet, statusExport, firmwareUpdate, ...serving(() => aircon)],
  events: [statusChanged],
});

export function forwardedTo(provider: Provider.Shape): App.App<never> {
  const to = Effect.succeed(provider);
  const app: App.App<never> = App.make({
    ...catalog.application,
    capabilities: [
      Capability.forward(catalog.airconStatusGet, to),
      Capability.forward(catalog.airconPowerSet, to),
      Capability.forward(catalog.airconModeSet, to),
      Capability.forward(catalog.airconTemperatureSet, to),
      Capability.forward(catalog.airconFanSet, to),
      Capability.forward(catalog.airconScheduleSet, to),
      Capability.make({
        ...catalog.airconStatusExport,
        run: ({ path }) =>
          Effect.gen(function* () {
            const status = yield* provider.invoke(catalog.airconStatusGet.id, {});
            if ("kind" in status) return yield* new Session.CallFailed(status);
            if (!status.ok) return yield* Effect.fail(catalog.FailureOffline.make({ _tag: "Offline" }));
            return yield* written(path, status.value);
          }),
      }),
      ...serving(() => app),
    ],
    events: [Event.forward(catalog.airconStatusChanged, to)],
  });
  return app;
}
