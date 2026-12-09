import { existsSync, readFileSync } from "node:fs";

import { CALL_FAILURE_KINDS } from "@acid-cat/spec-ts";
import type { Outcome } from "@acid-cat/spec-ts";
import { conform as conformTrace } from "everystate";
import type { ConformResult, Observation } from "everystate";

import { isObject } from "../json.ts";
import type { JsonObject } from "../json.ts";
import { abortable } from "./check.ts";
import type { Checks } from "./check.ts";

const NAME = "each session gives the steps of its calls and subscriptions in an order that the lifecycle model allows";

const RULE = "spec/invocation.md#sessions";

export type SessionMode = "session" | "fixture";

export interface SessionOptions {
  readonly mode?: SessionMode | undefined;
  readonly hidden?: number | undefined;
}

type ItemAction =
  | "Call"
  | "Release"
  | "CallEnds"
  | "Subscribe"
  | "SubscriptionStarts"
  | "SubscriptionFails"
  | "Occurrence"
  | "SubscriptionEnds"
  | "Cancel";

type Step =
  | { readonly action: ItemAction; readonly key: string; readonly value?: string | undefined }
  | { readonly action: "UnseenEnd"; readonly key: string; readonly value: string }
  | { readonly action: "StartClosing" | "Close" };

const PARAMETERS: { readonly [action in ItemAction]: readonly [string, string?] } = {
  Call: ["c"],
  Release: ["c"],
  CallEnds: ["c", "o"],
  Subscribe: ["s"],
  SubscriptionStarts: ["s"],
  SubscriptionFails: ["s", "k"],
  Occurrence: ["s"],
  SubscriptionEnds: ["s", "e"],
  Cancel: ["x"],
};

const PHASE_AFTER: { readonly [action in ItemAction]: string | undefined } = {
  Call: "running",
  Release: undefined,
  CallEnds: "ended",
  Subscribe: "pending",
  SubscriptionStarts: "active",
  SubscriptionFails: "ended",
  Occurrence: "active",
  SubscriptionEnds: "ended",
  Cancel: undefined,
};

interface Item {
  readonly kind: "call" | "subscription";
  readonly id: string;
  readonly label: string;
  started: boolean;
  ended: boolean;
  cancelled: boolean;
  released: boolean;
}

export interface CallTrace {
  readonly isEnded: boolean;
  readonly isCancelled: boolean;
  release(): void;
  cancel(): void;
  ended(outcome: string | undefined): void;
  endedUnseen(value: string): void;
}

export interface WatchTrace {
  readonly hasStarted: boolean;
  readonly isEnded: boolean;
  readonly isCancelled: boolean;
  started(): void;
  failed(kind: string | undefined): void;
  occurrence(): void;
  ended(end: string): void;
  endedUnseen(value: string): void;
  cancel(): void;
}

export class Session {
  readonly name: string;
  readonly mode: SessionMode;
  readonly hidden: number;
  readonly #steps: Step[] = [];
  readonly #items = new Map<string, Item>();
  #calls = 0;
  #subscriptions = 0;
  #closing = false;
  #closed = false;

  constructor(name: string, options: SessionOptions = {}) {
    this.name = name;
    this.mode = options.mode ?? "session";
    this.hidden = options.hidden ?? 0;
  }

  get steps(): readonly Step[] {
    return this.#steps;
  }

  get items(): ReadonlyMap<string, Item> {
    return this.#items;
  }

  #add(kind: Item["kind"], label: string): { readonly key: string; readonly item: Item } {
    const id = kind === "call" ? `c${(this.#calls += 1)}` : `s${(this.#subscriptions += 1)}`;
    const item: Item = { kind, id, label, started: false, ended: false, cancelled: false, released: false };
    this.#items.set(id, item);
    this.#steps.push({ action: kind === "call" ? "Call" : "Subscribe", key: id });
    return { key: id, item };
  }

  #step(action: ItemAction, key: string, value?: string): void {
    const item = this.#items.get(key);
    if (item === undefined) return;
    if (action === "SubscriptionStarts") item.started = true;
    if (PHASE_AFTER[action] === "ended") item.ended = true;
    this.#steps.push({ action, key, value });
  }

  #cancel(key: string): void {
    const item = this.#items.get(key);
    if (item === undefined || item.ended || item.cancelled) return;
    item.cancelled = true;
    this.#step("Cancel", key);
  }

  #release(key: string): void {
    const item = this.#items.get(key);
    if (item === undefined || item.ended || item.released) return;
    item.released = true;
    this.#step("Release", key);
  }

  #endsUnseen(key: string, value: string): void {
    const item = this.#items.get(key);
    if (item === undefined) return;
    item.ended = true;
    this.#steps.push({ action: "UnseenEnd", key, value });
  }

  startCall(label: string): CallTrace {
    const { key, item } = this.#add("call", label);
    return {
      get isEnded() {
        return item.ended;
      },
      get isCancelled() {
        return item.cancelled;
      },
      release: () => this.#release(key),
      cancel: () => this.#cancel(key),
      ended: (outcome) => this.#step("CallEnds", key, outcome),
      endedUnseen: (value) => this.#endsUnseen(key, value),
    };
  }

  watch(label: string): WatchTrace {
    const { key, item } = this.#add("subscription", label);
    return {
      get hasStarted() {
        return item.started;
      },
      get isEnded() {
        return item.ended;
      },
      get isCancelled() {
        return item.cancelled;
      },
      started: () => this.#step("SubscriptionStarts", key),
      failed: (kind) => this.#step("SubscriptionFails", key, kind),
      occurrence: () => this.#step("Occurrence", key),
      ended: (end) => this.#step("SubscriptionEnds", key, end),
      endedUnseen: (value) => this.#endsUnseen(key, value),
      cancel: () => this.#cancel(key),
    };
  }

  startClosing(): void {
    if (this.#closing) return;
    this.#closing = true;
    this.#steps.push({ action: "StartClosing" });
  }

  close(): void {
    this.startClosing();
    if (this.#closed) return;
    this.#closed = true;
    this.#steps.push({ action: "Close" });
  }

  closes(): void {
    this.close();
  }
}

export class Sessions {
  readonly #sessions: Session[] = [];
  readonly #pending: Promise<unknown>[] = [];

  open(name: string, options?: SessionOptions): Session {
    const session = new Session(name, options);
    this.#sessions.push(session);
    return session;
  }

  wait(work: Promise<unknown>): void {
    this.#pending.push(work);
  }

  async check(checks: Checks): Promise<void> {
    if (this.#sessions.every((session) => session.items.size === 0)) return;
    await checks.run(NAME, RULE, async (signal) => {
      await abortable(Promise.allSettled(this.#pending), signal);
      const failures = this.#sessions.flatMap(failuresOf);
      if (failures.length === 0) return;
      const shown = failures.slice(0, 3);
      const more = failures.length > shown.length ? `\n\n${failures.length - shown.length} more traces do not conform.` : "";
      throw new Error(`${shown.join("\n\n")}${more}`);
    });
  }
}

export function outcomeName(outcome: Outcome<unknown, unknown>): string {
  if ("ok" in outcome) return outcome.ok ? "value" : "failure";
  return outcome.kind;
}

export const callFailureKind = (value: unknown): string | undefined => CALL_FAILURE_KINDS.find((kind) => kind === value);

export async function recordCall<T>(
  session: Session,
  label: string,
  signal: AbortSignal | undefined,
  run: () => Promise<T>,
  outcomeOf: (result: T) => Promise<string | undefined> | string | undefined,
  options: { readonly cancelReason?: unknown } = {},
): Promise<T> {
  const call = session.startCall(label);
  const cancel = () => call.cancel();
  if (signal?.aborted === true) cancel();
  else signal?.addEventListener("abort", cancel, { once: true });
  try {
    const result = await run();
    call.ended(await outcomeOf(result));
    return result;
  } catch (error) {
    if ("cancelReason" in options && error === options.cancelReason) call.ended("cancelled");
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

const MODEL_FILES = ["Session", "FixtureSession", "Facts"] as const;

const PUBLISHED_MODEL = "lifecycle/";

const REPOSITORY_MODEL = "model/lifecycle/";

function hasAllModelFiles(url: URL): boolean {
  return MODEL_FILES.every((name) => existsSync(new URL(`${name}.tla`, url)));
}

function nearestModelDirectory(): URL | undefined {
  let directory = new URL(".", import.meta.url);
  for (;;) {
    const here = directory;
    const found = [PUBLISHED_MODEL, REPOSITORY_MODEL].map((path) => new URL(path, here)).find(hasAllModelFiles);
    const parent = new URL("..", here);
    if (found !== undefined || parent.href === here.href) return found;
    directory = parent;
  }
}

let model: { readonly [name: string]: string } | undefined;

function lifecycleModel(): { readonly [name: string]: string } {
  if (model !== undefined) return model;
  const directory = nearestModelDirectory();
  if (directory === undefined) throw new Error("the lifecycle model Session.tla is missing from the package");
  model = Object.fromEntries(MODEL_FILES.map((name) => [name, readFileSync(new URL(`${name}.tla`, directory), "utf8")]));
  return model;
}

function observationsOf(session: Session): {
  readonly calls: readonly string[];
  readonly subscriptions: readonly string[];
  readonly observations: readonly Observation[];
} {
  const calls: string[] = [];
  const subscriptions: string[] = [];
  const phase: Record<string, string> = {};
  const outcome: Record<string, string | undefined> = {};
  for (const item of session.items.values()) {
    if (item.kind === "call") calls.push(item.id);
    else subscriptions.push(item.id);
    phase[item.id] = "unsent";
    outcome[item.id] = "none";
  }

  const observations: Observation[] = [];
  for (const step of session.steps) {
    if (!("key" in step)) {
      observations.push({ action: step.action });
      continue;
    }
    if (step.action === "UnseenEnd") {
      phase[step.key] = "ended";
      outcome[step.key] = step.value;
      const allOutcomesKnown = Object.values(outcome).every((value) => value !== undefined);
      observations.push({
        state: {
          phase: { ...phase },
          ...(allOutcomesKnown ? { outcome: { ...outcome } } : {}),
        },
      });
      continue;
    }
    const [itemParam, valueParam] = PARAMETERS[step.action];
    const params: JsonObject = {
      [itemParam]: step.key,
      ...(valueParam === undefined || step.value === undefined ? {} : { [valueParam]: step.value }),
    };
    const nextPhase = PHASE_AFTER[step.action];
    if (nextPhase !== undefined) phase[step.key] = nextPhase;
    if (valueParam !== undefined) outcome[step.key] = step.value;
    observations.push({ action: step.action, params });
  }
  return { calls, subscriptions, observations };
}

const verdicts = new Map<string, ConformResult>();

function checkTrace(
  mode: SessionMode,
  calls: readonly string[],
  subscriptions: readonly string[],
  observations: readonly Observation[],
  hidden: number,
): ConformResult {
  const root = mode === "fixture" ? "FixtureSession" : "Session";
  const config = `CONSTANTS\n  Calls = {${calls.join(", ")}}\n  Subscriptions = {${subscriptions.join(", ")}}\nSPECIFICATION Spec\nCHECK_DEADLOCK FALSE\n`;
  const key = JSON.stringify([root, calls.length, subscriptions.length, hidden, observations]);
  let verdict = verdicts.get(key);
  if (verdict === undefined) {
    verdict = conformTrace({ root, modules: { ...lifecycleModel() }, config, trace: [...observations], hidden });
    verdicts.set(key, verdict);
  }
  return verdict;
}

function describe(observation: Observation): string {
  const { action, params, state } = observation;
  if (typeof action !== "string") {
    const outcomes = isObject(state) && isObject(state.outcome) ? Object.entries(state.outcome).filter(([, value]) => value !== "none") : [];
    const summary = outcomes.map(([id, value]) => `${id}=${JSON.stringify(value)}`).join(", ");
    return `an end (${summary || "unseen"}), after steps that the surface does not show`;
  }
  const values = isObject(params) ? Object.values(params).map((value, index) => (index === 0 ? String(value) : JSON.stringify(value))) : [];
  return values.length === 0 ? action : `${action}(${values.join(", ")})`;
}

function failuresOf(session: Session): string[] {
  if (session.items.size === 0) return [];
  const { calls, subscriptions, observations } = observationsOf(session);
  const verdict = checkTrace(session.mode, calls, subscriptions, observations, session.hidden);
  if (verdict.status === "conforms") return [];
  const legend = [...session.items.values()].map((item) => `${item.id} = ${item.label}`).join(", ");
  const failedIndex = verdict.failed?.index;
  const steps = observations.map((observation, index) => `${index + 1 === failedIndex ? ">" : " "} ${index + 1}. ${describe(observation)}`);
  const enabled = (verdict.enabled ?? []).map((step) => step.action);
  const more = (verdict.enabledMore ?? 0) > 0 ? `, and ${verdict.enabledMore} more` : "";
  const allowed = failedIndex === undefined ? [] : [`Steps that the model allows there: ${enabled.join(", ") || "none"}${more}.`];
  const hidden = session.hidden > 0 ? [`Up to ${session.hidden} steps that the surface does not show can come before each step.`] : [];
  return [[`${session.name} (${legend}):`, ...steps, `everystate: ${verdict.status}: ${verdict.message ?? "no message"}`, ...allowed, ...hidden].join("\n")];
}
