import { AVAILABLE, callFailure, capabilitiesFor, defineApp, eventsFor, fail, verdict, unavailable, whereMatches } from "@acid-cat/core-ts";
import type { App, Availability, Observable } from "@acid-cat/core-ts";

import * as catalog from "./catalog.generated.ts";
import type { FanSpeed, Mode, Reading, Schedule, Status } from "./catalog.generated.ts";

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
  adminToken?: string | undefined;
  powerLimit?: number | undefined;
  powerChanges = 0;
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

export interface Context {
  readonly unit: Unit;
  readonly role?: string | undefined;
}

const capability = capabilitiesFor<Context>();
const event = eventsFor<Context>();

const change = (unit: Unit, update: Partial<State>) => {
  if (!unit.state.online) return fail({ _tag: "Offline" });
  unit.change(update);
  return verdict.positive(null);
};

export const statusGet = capability({
  ...catalog.airconStatusGet,
  state: { ...catalog.airconStatusGet.state, source: (context) => context.unit.status },
  run: (_, { context }) => {
    const { online, firmware: _firmware, ...status } = context.unit.state;
    return online ? verdict.positive(status) : fail({ _tag: "Offline" });
  },
});

const report = ({ power, mode, fan, targetCelsius, roomCelsius }: Status): string =>
  `power: ${power ? "on" : "off"}\nmode: ${mode}\nfan: ${fan}\ntarget: ${targetCelsius}°C\nroom: ${roomCelsius}°C\n`;

export const statusReport = capability({
  ...catalog.airconStatusReport,
  run: (_, { context }) => {
    const { online, firmware: _firmware, ...status } = context.unit.state;
    return online ? verdict.positive(report(status)) : fail({ _tag: "Offline" });
  },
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

export const readingsList = capability({
  ...catalog.airconReadingsList,
  run: ({ limit = 10, cursor = "0", where }) => {
    const first = Number(cursor);
    const matching = READINGS.filter((reading) => whereMatches(where, reading));
    const items = matching.slice(first, first + limit);
    return verdict.positive({ items, nextCursor: first + limit < matching.length ? String(first + limit) : null });
  },
});

export const statusRestore = capability({
  ...catalog.airconStatusRestore,
  run: ({ status: { power, mode, fan, targetCelsius } }, { context }) => change(context.unit, { power, mode, fan, targetCelsius }),
});

const requireAdmin = (purpose: string) => ({ unit, role }: Context) => {
  if (unit.adminToken === undefined) return undefined;
  if (role === undefined) return callFailure("unauthenticated", `Authentication required${purpose}.`);
  return role === unit.adminToken ? undefined : callFailure("forbidden", `Admin token required${purpose}.`);
};

export const resolveScopes: catalog.Scopes<Context> = { admin: requireAdmin("") };

export const powerSet = capability({
  ...catalog.airconPowerSet,
  run: ({ on }, { context }) => {
    const { unit } = context;
    if (unit.adminToken !== undefined) {
      if (unit.powerLimit !== undefined && unit.powerChanges >= unit.powerLimit) {
        return callFailure("rate-limited", "Power change rate limit exceeded.", { retryAfterSeconds: 60 });
      }
      unit.powerChanges += 1;
    }
    return change(unit, { power: on });
  },
});

export const modeSet = capability({
  ...catalog.airconModeSet,
  run: ({ mode }, { context }) =>
    context.unit.state.power ? change(context.unit, { mode }) : fail({ _tag: "PoweredOff" }),
});

export const temperatureCheck = capability({
  ...catalog.airconTemperatureCheck,
  run: ({ celsius }) => {
    const report = { passed: celsius >= 16 && celsius <= 31, celsius };
    return report.passed ? verdict.positive(report) : verdict.negative(report);
  },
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
    return verdict.positive(context.unit.schedule);
  },
});

export const firmwareUpdate = capability({
  ...catalog.airconFirmwareUpdate,
  availability: (context) => context.unit.online,
  run: (_, { context }) => fail({ _tag: "UpToDate", version: context.unit.state.firmware }),
});

export const diagnosticsAttach = capability({
  ...catalog.airconDiagnosticsAttach,
  run: async ({ file }, { context, attachments, signal }) => {
    if (!context.unit.state.online) return fail({ _tag: "Offline" });
    const attachment = await attachments.get(file, { signal });
    if (attachment === undefined) return fail({ _tag: "AttachmentUnavailable" });
    const bytes = new Uint8Array(await new Response(attachment.body).arrayBuffer());
    return verdict.positive({ name: attachment.name, mediaType: attachment.mediaType, size: bytes.byteLength, sha256: attachment.sha256 ?? "" });
  },
});

export const diagnosticsCapture = capability({
  ...catalog.airconDiagnosticsCapture,
  run: async (_, { context, attachments, signal }) => {
    const { online, firmware: _firmware, ...status } = context.unit.state;
    if (!online) return fail({ _tag: "Offline" });
    const meta = await attachments.put({
      name: "diagnostics.txt",
      mediaType: "text/plain",
      body: new TextEncoder().encode(report(status)),
      signal,
    });
    return verdict.positive({ file: meta.handle });
  },
});

export const statusChanged = event({
  ...catalog.airconStatusChanged,
  async *subscribe(_, { context, signal }) {
    for await (const status of context.unit.statusChanges(signal)) yield { data: status };
  },
});

export const unitApp: App<Context> = defineApp<Context>({
  ...catalog.application,
  resolveScopes,
  guards: { [powerSet.id]: [requireAdmin(" to change power")] },
  capabilities: [statusGet, statusReport, statusRestore, readingsList, diagnosticsAttach, diagnosticsCapture, powerSet, modeSet, temperatureCheck, temperatureSet, fanSet, scheduleSet, firmwareUpdate],
  events: [statusChanged],
});
