import { AVAILABLE, callFailure, capabilitiesFor, cliFormat, defineApp, eventsFor, fail, forwardCapability, forwardEvent, httpHandler, ok, runMcpStdio, unavailable } from "@acid-cat/core-ts";
import type { App, Availability, CliOutput, CliUi, McpStdioIo, Observable, Provider } from "@acid-cat/core-ts";

import * as catalog from "./catalog.generated.ts";
import type { Schedule, Status } from "./catalog.generated.ts";

export type State = Status & { online: boolean; firmware: string };

export class Unit {
  readonly #statusListeners = new Set<(value: Status) => void>();

  readonly status: Observable<Status> = {
    getSnapshot: () => {
      const { online: _online, firmware: _firmware, ...status } = this.state;
      return status;
    },
    subscribe: (listener) => {
      this.#statusListeners.add(listener);
      return { unsubscribe: () => this.#statusListeners.delete(listener) };
    },
  };

  state: State = { power: false, mode: "cool", fan: "auto", targetCelsius: 22, roomCelsius: 25, online: true, firmware: "1.0.0" };
  schedule: Schedule = { days: [], hours: [] };
  readonly #listeners = new Set<(value: Availability) => void>();

  readonly online: Observable<Availability> = {
    getSnapshot: () => (this.state.online ? AVAILABLE : unavailable("The unit is offline.")),
    subscribe: (listener) => {
      this.#listeners.add(listener);
      return { unsubscribe: () => this.#listeners.delete(listener) };
    },
  };

  statusChanges(signal: AbortSignal): AsyncIterable<Status> {
    const queue: Status[] = [];
    let last = JSON.stringify(this.status.getSnapshot());
    let wake = () => {};
    let open = true;
    const listener = (status: Status) => {
      const text = JSON.stringify(status);
      if (text === last) return;
      last = text;
      queue.push(status);
      wake();
    };
    const stop = () => {
      open = false;
      this.#statusListeners.delete(listener);
      signal.removeEventListener("abort", stop);
      wake();
    };
    this.#statusListeners.add(listener);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    const iterator: AsyncIterator<Status, undefined> = {
      next: async () => {
        for (;;) {
          const status = queue.shift();
          if (status !== undefined) return { done: false, value: status };
          if (!open) return { done: true, value: undefined };
          await new Promise<void>((resolve) => (wake = resolve));
        }
      },
      return: async () => {
        stop();
        return { done: true, value: undefined };
      },
    };
    return { [Symbol.asyncIterator]: () => iterator };
  }

  get statusListeners(): number {
    return this.#statusListeners.size;
  }

  change(update: Partial<State>) {
    this.state = { ...this.state, ...update };
    this.#listeners.forEach((listener) => listener(this.online.getSnapshot()));
    this.#statusListeners.forEach((listener) => listener(this.status.getSnapshot()));
  }
}

export interface Listening {
  readonly url: string;
  readonly close: () => Promise<void>;
}

/** A web page cannot load the file system, network and standard input and output modules of Node.js, so the program on Node.js gives them. */
export interface Context {
  readonly unit: Unit;
  readonly writeFile?: (path: string, text: string) => Promise<void>;
  readonly listen?: (routes: { readonly [prefix: string]: (request: Request) => Promise<Response> }, port: number | undefined) => Promise<Listening>;
  readonly stdio?: McpStdioIo;
}

const capability = capabilitiesFor<Context>();
const event = eventsFor<Context>();

const change = (unit: Unit, update: Partial<State>) => {
  if (!unit.state.online) return fail({ _tag: "Offline" });
  unit.change(update);
  return ok(null);
};

export const statusGet = capability({
  ...catalog.airconStatusGet,
  state: { ...catalog.airconStatusGet.state, source: (context) => context.unit.status },
  run: (_, { context }) => {
    const { online, firmware: _firmware, ...status } = context.unit.state;
    return online ? ok(status) : fail({ _tag: "Offline" });
  },
});

export const powerSet = capability({
  ...catalog.airconPowerSet,
  run: ({ on }, { context }) => change(context.unit, { power: on }),
});

export const modeSet = capability({
  ...catalog.airconModeSet,
  run: ({ mode }, { context }) =>
    context.unit.state.power ? change(context.unit, { mode }) : fail({ _tag: "PoweredOff" }),
});

export const temperatureSet = capability({
  ...catalog.airconTemperatureSet,
  run: ({ celsius }, { context }) => change(context.unit, { targetCelsius: celsius }),
});

export const fanSet = capability({
  ...catalog.airconFanSet,
  run: ({ speed }, { context }) => change(context.unit, { fan: speed }),
});

export const scheduleSet = capability({
  ...catalog.airconScheduleSet,
  run: ({ days, hours = [7] }, { context }) => {
    if (!context.unit.state.online) return fail({ _tag: "Offline" });
    context.unit.schedule = { days, hours };
    return ok(context.unit.schedule);
  },
});

const written = async (context: Context, path: string, status: unknown) => {
  if (context.writeFile === undefined) return fail({ _tag: "WriteFailed" });
  return context.writeFile(path, JSON.stringify(status)).then(
    () => ok(null),
    () => fail({ _tag: "WriteFailed" }),
  );
};

export const statusExport = capability({
  ...catalog.airconStatusExport,
  run: async ({ path }, { context }) => {
    const { online, firmware: _firmware, ...status } = context.unit.state;
    if (!online) return fail({ _tag: "Offline" });
    return written(context, path, status);
  },
});

export const firmwareUpdate = capability({
  ...catalog.airconFirmwareUpdate,
  availability: (context) => context.unit.online,
  run: (_, { context }) => fail({ _tag: "UpToDate", version: context.unit.state.firmware }),
});

export const statusChanged = event({
  ...catalog.airconStatusChanged,
  async *subscribe(_, { context, signal }) {
    for await (const status of context.unit.statusChanges(signal)) yield { data: status };
  },
});

const cancelled = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    signal.addEventListener("abort", () => resolve(), { once: true });
  });

const cannotServe = () => callFailure("unavailable", "This program cannot serve the unit.");

const portInUse = (error: unknown): error is Error & { readonly port: number } =>
  error instanceof Error && "code" in error && error.code === "EADDRINUSE" && "port" in error && typeof error.port === "number";

const serverRun = capability({
  ...catalog.airconServerRun,
  finishAfterCancel: true,
  run: async ({ port }, { context, signal, application }) => {
    if (context.listen === undefined) return cannotServe();
    const routes = { "/api": application.use((app, context) => httpHandler(app, { allowedOrigins: [], target: "api", base: "/api", context })) };
    const server = await context.listen(routes, port).catch((error: unknown) => {
      if (portInUse(error)) return callFailure("unavailable", `The port ${error.port} is in use.`);
      throw error;
    });
    if ("kind" in server) return server;
    console.error(`${server.url}/api`);
    await cancelled(signal);
    await server.close();
    return ok(null);
  },
});

const mcpServe = capability({
  ...catalog.airconMcpServe,
  run: async (_, { context, application }) => {
    const { stdio } = context;
    if (stdio === undefined) return cannotServe();
    await application.use((app, context) => runMcpStdio(app, { name: "aircon", version: "0.1.0", context }, stdio));
    return ok(null);
  },
});

export const aircon: App<Context> = defineApp<Context>({
  ...catalog.application,
  capabilities: [statusGet, powerSet, modeSet, temperatureSet, fanSet, scheduleSet, statusExport, firmwareUpdate, serverRun, mcpServe],
  events: [statusChanged],
});

export function forwardedTo(provider: Provider): App<Context> {
  const to = () => provider;
  return defineApp<Context>({
    ...catalog.application,
    capabilities: [
      forwardCapability(catalog.airconStatusGet, to),
      forwardCapability(catalog.airconPowerSet, to),
      forwardCapability(catalog.airconModeSet, to),
      forwardCapability(catalog.airconTemperatureSet, to),
      forwardCapability(catalog.airconFanSet, to),
      forwardCapability(catalog.airconScheduleSet, to),
      capability({
        ...catalog.airconStatusExport,
        run: async ({ path }, { context, signal }) => {
          const status = await provider.invoke(catalog.airconStatusGet.id, {}, { signal });
          if ("kind" in status) return status;
          return status.ok ? written(context, path, status.value) : fail({ _tag: "Offline" });
        },
      }),
      serverRun,
      mcpServe,
    ],
    events: [forwardEvent(catalog.airconStatusChanged, to)],
  });
}

const statusText = ({ power, mode, fan, targetCelsius, roomCelsius }: Status, ui: CliUi): string =>
  `${ui.bold(power ? "on" : "off")} · ${mode} · fan ${fan} · target ${targetCelsius}°C · room ${roomCelsius}°C`;

export const output: CliOutput = {
  default: "auto",
  flags: [
    { names: ["--output", "-o"], values: { human: "human", json: "json" } },
    { names: ["--json"], form: "json" },
  ],
  formats: [
    cliFormat(statusGet, {
      value: statusText,
      failures: { Offline: ({ since }, ui) => `${ui.error("offline")}${since === undefined ? "" : ` since ${since}`}` },
    }),
    cliFormat(statusChanged, statusText),
  ],
};
