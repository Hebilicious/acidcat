import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Readable, Writable } from "node:stream";

import {
  abortable,
  checkProperties,
  Checks,
  eventIdsOf,
  expect,
  expectEqual,
  expectOccurrence,
  fixture,
  idsOf,
  isObject,
  isOutcome,
  isStringArray,
  memberOf,
  orStop,
  outcomeName,
  parseJson,
  Sessions,
  sorted,
  startsOf,
  until,
} from "@acid-cat/toolkit/conform-primitives";
import type { Invoke, JsonObject, Session, WatchTrace } from "@acid-cat/toolkit/conform-primitives";
import { CALL_FAILURE_KINDS, targetCatalog } from "@acid-cat/spec-ts";
import type { Availability, CallFailure, Occurrence, Outcome } from "@acid-cat/spec-ts";

const PROGRAMMATIC_SESSIONS = "spec/surfaces/programmatic.md#sessions";
const PROGRAMMATIC_HANDLES = "spec/surfaces/programmatic.md#handles";
const PROGRAMMATIC_OBSERVABLE = "spec/surfaces/programmatic.md#observable-values";
const PROGRAMMATIC_EVENTS = "spec/surfaces/programmatic.md#event-handles";
const TYPESCRIPT_HANDLES = "spec/surfaces/typescript.md#handles";
const EVENTS_SLOW = "spec/events.md#slow-clients";
const CONFORMANCE_LANGUAGE = "spec/conformance.md#language-surfaces";

type SupportedLanguage = "typescript" | "rust" | "go" | "blood";

interface LanguageCapabilities {
  readonly hasExternalHandle: boolean;
  readonly iteratorReturn: boolean;
  readonly errorNames: boolean;
  readonly watchEndOnClose: boolean;
}

const LANGUAGE_CAPABILITIES: Readonly<Record<SupportedLanguage, LanguageCapabilities>> = {
  typescript: {
    hasExternalHandle: true,
    iteratorReturn: true,
    errorNames: true,
    watchEndOnClose: false,
  },
  rust: {
    hasExternalHandle: false,
    iteratorReturn: false,
    errorNames: false,
    watchEndOnClose: true,
  },
  go: {
    hasExternalHandle: false,
    iteratorReturn: false,
    errorNames: false,
    watchEndOnClose: true,
  },
  blood: {
    hasExternalHandle: false,
    iteratorReturn: false,
    errorNames: false,
    watchEndOnClose: true,
  },
};

function isSupportedLanguage(value: unknown): value is SupportedLanguage {
  return value === "typescript" || value === "rust" || value === "go" || value === "blood";
}

type LanguageOutcome = Outcome<unknown, unknown> | { readonly kind: "no-handle" };
type SubscribeFailure = CallFailure | { readonly kind: "no-handle" };

function isCallFailure(value: unknown): value is CallFailure {
  return (
    isObject(value) &&
    !("ok" in value) &&
    CALL_FAILURE_KINDS.some((kind) => kind === value.kind) &&
    typeof value.message === "string" &&
    (value.retryAfterSeconds === undefined || (typeof value.retryAfterSeconds === "number" && Number.isInteger(value.retryAfterSeconds) && value.retryAfterSeconds >= 0))
  );
}

function isNoHandle(value: unknown): value is { readonly kind: "no-handle" } {
  return isObject(value) && value.kind === "no-handle";
}

function isLanguageOutcome(value: unknown): value is LanguageOutcome {
  return isOutcome(value) || isNoHandle(value);
}

function isSubscribeFailure(value: unknown): value is SubscribeFailure {
  return isCallFailure(value) || isNoHandle(value);
}

function isAvailability(value: unknown): value is Availability {
  if (!isObject(value)) return false;
  if (value.available === true) return true;
  return value.available === false && typeof value.reason === "string";
}

interface CallEndEvent {
  readonly outcome: LanguageOutcome;
  readonly errorName?: string | undefined;
}

type NextResultEvent =
  | { readonly status: "value"; readonly occurrence: unknown }
  | { readonly status: "done" }
  | { readonly status: "abandoned" }
  | { readonly status: "error"; readonly failure: CallFailure; readonly errorName?: string | undefined };

interface WatchState {
  readonly changes: { readonly availability?: Availability | undefined; readonly snapshot?: unknown }[];
  ended: boolean;
  readonly waiters: (() => void)[];
}

interface OpenSessionResult {
  readonly session: string;
  readonly catalog: JsonObject;
  readonly capabilities: readonly string[];
  readonly events: readonly string[];
  readonly closing: boolean;
}

interface SubscribeResult {
  readonly started: boolean;
  readonly failure?: SubscribeFailure | undefined;
  readonly errorName?: string | undefined;
}

function parseCallEnd(message: JsonObject): CallEndEvent {
  const outcome = message.outcome;
  if (!isLanguageOutcome(outcome)) {
    throw new Error(`call_end had invalid outcome: ${JSON.stringify(message)}`);
  }
  const errorName = message.errorName;
  if (errorName !== undefined && typeof errorName !== "string") {
    throw new Error(`call_end had non-string errorName: ${JSON.stringify(message)}`);
  }
  return { outcome, ...(errorName === undefined ? {} : { errorName }) };
}

function parseNextResult(message: JsonObject): NextResultEvent {
  const status = message.status;
  if (status === "value") {
    return { status: "value", occurrence: message.occurrence };
  }
  if (status === "done") return { status: "done" };
  if (status === "abandoned") return { status: "abandoned" };
  if (status === "error") {
    if (!isCallFailure(message.failure)) {
      throw new Error(`next_result error had invalid failure: ${JSON.stringify(message)}`);
    }
    const errorName = message.errorName;
    if (errorName !== undefined && typeof errorName !== "string") {
      throw new Error(`next_result error had non-string errorName: ${JSON.stringify(message)}`);
    }
    return { status: "error", failure: message.failure, ...(errorName === undefined ? {} : { errorName }) };
  }
  throw new Error(`next_result had unknown status: ${JSON.stringify(message)}`);
}

class LanguageAdapter {
  readonly #child: ChildProcessByStdio<Writable, Readable, Readable>;
  readonly #pending = new Map<number, { readonly resolve: (reply: JsonObject) => void; readonly reject: (error: Error) => void }>();
  readonly #callEnds = new Map<string, PromiseWithResolvers<CallEndEvent>>();
  readonly #nextResults = new Map<string, PromiseWithResolvers<NextResultEvent>>();
  readonly #watches = new Map<string, WatchState>();
  readonly #closedSessions = new Set<string>();
  readonly #sessionCloseWaiters = new Map<string, (() => void)[]>();
  readonly #stderrChunks: string[] = [];
  #nextId = 0;
  #nextWork = 0;
  #nextReq = 0;
  #nextWatch = 0;
  #buffer = "";
  #closed = false;
  #exitError: Error | undefined;
  readonly #exited: Promise<void>;

  constructor(command: readonly string[]) {
    const [program, ...args] = command;
    if (program === undefined) throw new Error("the command that starts the language adapter is empty");
    this.#child = spawn(program, args, { stdio: ["pipe", "pipe", "pipe"] });
    const exitDeferred = Promise.withResolvers<void>();
    this.#exited = exitDeferred.promise;

    this.#child.stderr.setEncoding("utf8");
    this.#child.stderr.on("data", (chunk: string) => {
      this.#stderrChunks.push(chunk);
    });

    this.#child.stdout.setEncoding("utf8");
    this.#child.stdout.on("data", (chunk: string) => {
      this.#buffer += chunk;
      for (;;) {
        const newline = this.#buffer.indexOf("\n");
        if (newline < 0) break;
        const line = this.#buffer.slice(0, newline).replace(/\r$/, "");
        this.#buffer = this.#buffer.slice(newline + 1);
        if (line.trim() === "") continue;
        this.#handleLine(line);
      }
    });

    this.#child.on("error", (error) => {
      this.#failAll(new Error(`the language adapter process failed: ${error.message}`));
      exitDeferred.resolve();
    });

    this.#child.on("close", (code, sig) => {
      if (!this.#closed) {
        const stderr = this.#stderrChunks.join("").trim();
        const detail = stderr === "" ? "" : `\nstderr:\n${stderr}`;
        this.#failAll(new Error(`the language adapter exited unexpectedly (code=${String(code)}, signal=${String(sig)})${detail}`));
      }
      exitDeferred.resolve();
    });
  }

  #failAll(error: Error): void {
    this.#exitError ??= error;
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
    for (const call of this.#callEnds.values()) call.reject(error);
    this.#callEnds.clear();
    for (const next of this.#nextResults.values()) next.reject(error);
    this.#nextResults.clear();
    for (const watch of this.#watches.values()) {
      for (const wake of watch.waiters) wake();
      watch.waiters.length = 0;
    }
    for (const waiters of this.#sessionCloseWaiters.values()) {
      for (const wake of waiters) wake();
    }
    this.#sessionCloseWaiters.clear();
  }

  #handleLine(line: string): void {
    let parsed: unknown;
    try {
      parsed = parseJson(line);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.#failAll(new Error(`the language adapter wrote invalid JSON on stdout: ${message}; line=${JSON.stringify(line)}`));
      return;
    }
    if (!isObject(parsed)) {
      this.#failAll(new Error(`the language adapter wrote a non-object JSON line: ${JSON.stringify(parsed)}`));
      return;
    }
    if (typeof parsed.id === "number" && Number.isInteger(parsed.id)) {
      const pending = this.#pending.get(parsed.id);
      if (pending !== undefined) {
        this.#pending.delete(parsed.id);
        pending.resolve(parsed);
      }
      return;
    }
    if (typeof parsed.event !== "string") {
      this.#failAll(new Error(`the language adapter wrote a message with neither id nor event: ${JSON.stringify(parsed)}`));
      return;
    }
    this.#handleEvent(parsed.event, parsed);
  }

  #handleEvent(event: string, message: JsonObject): void {
    if (event === "session_closing") {
      const session = message.session;
      if (typeof session !== "string") return;
      this.#closedSessions.add(session);
      const waiters = this.#sessionCloseWaiters.get(session);
      if (waiters !== undefined) {
        this.#sessionCloseWaiters.delete(session);
        for (const wake of waiters) wake();
      }
      return;
    }
    if (event === "call_end") {
      const work = message.work;
      if (typeof work !== "string") return;
      const deferred = this.#callEnds.get(work);
      if (deferred === undefined) return;
      this.#callEnds.delete(work);
      try {
        deferred.resolve(parseCallEnd(message));
      } catch (error) {
        deferred.reject(error instanceof Error ? error : new Error(String(error)));
      }
      return;
    }
    if (event === "next_result") {
      const req = message.req;
      if (typeof req !== "string") return;
      const deferred = this.#nextResults.get(req);
      if (deferred === undefined) return;
      this.#nextResults.delete(req);
      try {
        deferred.resolve(parseNextResult(message));
      } catch (error) {
        deferred.reject(error instanceof Error ? error : new Error(String(error)));
      }
      return;
    }
    if (event === "availability_changed") {
      const watchId = message.watch;
      if (typeof watchId !== "string") return;
      const watch = this.#watches.get(watchId);
      if (watch === undefined) return;
      const availability = isAvailability(message.availability) ? message.availability : undefined;
      watch.changes.push(availability === undefined ? {} : { availability });
      for (const wake of watch.waiters.splice(0)) wake();
      return;
    }
    if (event === "state_changed") {
      const watchId = message.watch;
      if (typeof watchId !== "string") return;
      const watch = this.#watches.get(watchId);
      if (watch === undefined) return;
      watch.changes.push({ snapshot: message.snapshot });
      for (const wake of watch.waiters.splice(0)) wake();
      return;
    }
    if (event === "watch_end") {
      const watchId = message.watch;
      if (typeof watchId !== "string") return;
      const watch = this.#watches.get(watchId);
      if (watch === undefined) return;
      watch.ended = true;
      for (const wake of watch.waiters.splice(0)) wake();
    }
  }

  send(payload: JsonObject, signal: AbortSignal): Promise<JsonObject> {
    if (this.#exitError !== undefined) return Promise.reject(this.#exitError);
    const id = this.#nextId;
    this.#nextId += 1;
    const { promise, resolve, reject } = Promise.withResolvers<JsonObject>();
    this.#pending.set(id, { resolve, reject });
    const line = `${JSON.stringify({ id, ...payload })}\n`;
    this.#child.stdin.write(line, (error) => {
      if (error !== null && error !== undefined) {
        this.#pending.delete(id);
        reject(error);
      }
    });
    return abortable(promise, signal);
  }

  async hello(signal: AbortSignal): Promise<SupportedLanguage> {
    const reply = await this.send({ op: "hello" }, signal);
    const language = reply.language;
    expect(isSupportedLanguage(language), `hello must return language "typescript", "rust", "go", or "blood", got ${JSON.stringify(reply)}`);
    return language;
  }

  async open(target: string, signal: AbortSignal, bufferLimit?: number): Promise<OpenSessionResult> {
    const reply = await this.send(
      { op: "open", target, ...(bufferLimit === undefined ? {} : { bufferLimit }) },
      signal,
    );
    expect(typeof reply.session === "string", `open must return session id, got ${JSON.stringify(reply)}`);
    expect(isObject(reply.catalog), `open must return catalog object, got ${JSON.stringify(reply)}`);
    expect(isStringArray(reply.capabilities), `open must return capabilities string[], got ${JSON.stringify(reply)}`);
    expect(isStringArray(reply.events), `open must return events string[], got ${JSON.stringify(reply)}`);
    expect(typeof reply.closing === "boolean", `open must return closing boolean, got ${JSON.stringify(reply)}`);
    return {
      session: reply.session,
      catalog: reply.catalog,
      capabilities: reply.capabilities,
      events: reply.events,
      closing: reply.closing,
    };
  }

  async closeSession(session: string, signal: AbortSignal): Promise<{ readonly closing: boolean }> {
    const reply = await this.send({ op: "close", session }, signal);
    expect(typeof reply.closing === "boolean", `close must return closing boolean, got ${JSON.stringify(reply)}`);
    return { closing: reply.closing };
  }

  waitSessionClosing(session: string, signal: AbortSignal): Promise<void> {
    if (this.#closedSessions.has(session)) return Promise.resolve();
    if (this.#exitError !== undefined) return Promise.reject(this.#exitError);
    const { promise, resolve } = Promise.withResolvers<void>();
    const waiters = this.#sessionCloseWaiters.get(session) ?? [];
    waiters.push(resolve);
    this.#sessionCloseWaiters.set(session, waiters);
    return abortable(promise, signal);
  }

  async startCall(
    session: string,
    capability: string,
    input: unknown,
    signal: AbortSignal,
    options: { readonly via?: "session" | "external" | undefined; readonly preCancelled?: boolean | undefined } = {},
  ): Promise<{ readonly work: string; readonly settled: Promise<CallEndEvent> }> {
    const work = `w${(this.#nextWork += 1)}`;
    const deferred = Promise.withResolvers<CallEndEvent>();
    this.#callEnds.set(work, deferred);
    // Attach a no-op rejection handler so an aborted caller does not trigger unhandledRejection if the adapter exits later.
    deferred.promise.catch(() => undefined);
    const reply = await this.send(
      {
        op: "call",
        session,
        capability,
        input,
        work,
        ...(options.via === undefined ? {} : { via: options.via }),
        ...(options.preCancelled === undefined ? {} : { preCancelled: options.preCancelled }),
      },
      signal,
    );
    expect(reply.started === true, `call must reply { started: true }, got ${JSON.stringify(reply)}`);
    return { work, settled: deferred.promise };
  }

  async call(
    session: string,
    capability: string,
    input: unknown,
    signal: AbortSignal,
    options: { readonly via?: "session" | "external" | undefined; readonly preCancelled?: boolean | undefined } = {},
  ): Promise<CallEndEvent> {
    const { settled } = await this.startCall(session, capability, input, signal, options);
    return abortable(settled, signal);
  }

  async cancel(work: string, signal: AbortSignal, how?: "cancel" | "return"): Promise<void> {
    const reply = await this.send({ op: "cancel", work, ...(how === undefined ? {} : { how }) }, signal);
    expect(reply.ok === true, `cancel must reply { ok: true }, got ${JSON.stringify(reply)}`);
  }

  async availability(session: string, capability: string, signal: AbortSignal): Promise<Availability | null> {
    const reply = await this.send({ op: "availability", session, capability }, signal);
    const value = reply.availability;
    expect(value === null || isAvailability(value), `availability must return Availability | null, got ${JSON.stringify(reply)}`);
    return value;
  }

  async watchAvailability(session: string, signal: AbortSignal, capability?: string): Promise<string> {
    const watch = `a${(this.#nextWatch += 1)}`;
    this.#watches.set(watch, { changes: [], ended: false, waiters: [] });
    const reply = await this.send(
      { op: "watch_availability", session, watch, ...(capability === undefined ? {} : { capability }) },
      signal,
    );
    expect(reply.ok === true, `watch_availability must reply { ok: true }, got ${JSON.stringify(reply)}`);
    return watch;
  }

  async state(session: string, capability: string, signal: AbortSignal): Promise<{ readonly hasState: boolean; readonly snapshot?: unknown }> {
    const reply = await this.send({ op: "state", session, capability }, signal);
    expect(typeof reply.hasState === "boolean", `state must return hasState boolean, got ${JSON.stringify(reply)}`);
    return reply.hasState ? { hasState: true, snapshot: reply.snapshot } : { hasState: false };
  }

  async watchState(session: string, capability: string, signal: AbortSignal): Promise<string> {
    const watch = `st${(this.#nextWatch += 1)}`;
    this.#watches.set(watch, { changes: [], ended: false, waiters: [] });
    const reply = await this.send({ op: "watch_state", session, capability, watch }, signal);
    expect(reply.ok === true, `watch_state must reply { ok: true }, got ${JSON.stringify(reply)}`);
    return watch;
  }

  async unwatch(watch: string, signal: AbortSignal): Promise<void> {
    const reply = await this.send({ op: "unwatch", watch }, signal);
    expect(reply.ok === true, `unwatch must reply { ok: true }, got ${JSON.stringify(reply)}`);
    this.#watches.delete(watch);
  }

  watchChangeCount(watch: string): number {
    return this.#watches.get(watch)?.changes.length ?? 0;
  }

  async waitWatchChange(watch: string, afterCount: number, signal: AbortSignal): Promise<void> {
    const state = this.#watches.get(watch);
    expect(state !== undefined, `unknown watch ${watch}`);
    while (state.changes.length <= afterCount) {
      if (this.#exitError !== undefined) throw this.#exitError;
      if (state.ended) throw new Error(`watch ${watch} ended before a change arrived`);
      const { promise, resolve } = Promise.withResolvers<void>();
      state.waiters.push(resolve);
      await abortable(promise, signal);
    }
  }

  latestWatchSnapshot(watch: string): unknown {
    const state = this.#watches.get(watch);
    if (state === undefined || state.changes.length === 0) return undefined;
    return state.changes[state.changes.length - 1]?.snapshot;
  }

  async waitWatchEnd(watch: string, signal: AbortSignal): Promise<void> {
    const state = this.#watches.get(watch);
    expect(state !== undefined, `unknown watch ${watch}`);
    while (!state.ended) {
      if (this.#exitError !== undefined) throw this.#exitError;
      const { promise, resolve } = Promise.withResolvers<void>();
      state.waiters.push(resolve);
      await abortable(promise, signal);
    }
  }

  async subscribe(
    session: string,
    event: string,
    input: unknown,
    signal: AbortSignal,
    options: {
      readonly cursor?: string | undefined;
      readonly maxAgeMs?: number | undefined;
      readonly via?: "session" | "external" | undefined;
      readonly preCancelled?: boolean | undefined;
    } = {},
  ): Promise<{ readonly work: string; readonly result: SubscribeResult }> {
    const work = `sub${(this.#nextWork += 1)}`;
    const reply = await this.send(
      {
        op: "subscribe",
        session,
        event,
        input,
        work,
        ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
        ...(options.maxAgeMs === undefined ? {} : { maxAgeMs: options.maxAgeMs }),
        ...(options.via === undefined ? {} : { via: options.via }),
        ...(options.preCancelled === undefined ? {} : { preCancelled: options.preCancelled }),
      },
      signal,
    );
    expect(typeof reply.started === "boolean", `subscribe must return started boolean, got ${JSON.stringify(reply)}`);
    if (reply.started) return { work, result: { started: true } };
    expect(isSubscribeFailure(reply.failure), `failed subscribe must return CallFailure or no-handle, got ${JSON.stringify(reply)}`);
    const errorName = reply.errorName;
    expect(errorName === undefined || typeof errorName === "string", `subscribe errorName must be string when present, got ${JSON.stringify(reply)}`);
    return { work, result: { started: false, failure: reply.failure, ...(errorName === undefined ? {} : { errorName }) } };
  }

  async startNext(work: string, signal: AbortSignal): Promise<{ readonly req: string; readonly settled: Promise<NextResultEvent> }> {
    const req = `n${(this.#nextReq += 1)}`;
    const deferred = Promise.withResolvers<NextResultEvent>();
    this.#nextResults.set(req, deferred);
    deferred.promise.catch(() => undefined);
    const reply = await this.send({ op: "next", work, req }, signal);
    expect(reply.pending === true, `next must reply { pending: true }, got ${JSON.stringify(reply)}`);
    return { req, settled: deferred.promise };
  }

  async next(work: string, signal: AbortSignal): Promise<NextResultEvent> {
    const { settled } = await this.startNext(work, signal);
    return abortable(settled, signal);
  }

  async close(deadline: number): Promise<void> {
    this.#closed = true;
    this.#child.stdin.end();
    try {
      await abortable(this.#exited, AbortSignal.timeout(deadline));
    } catch {
      this.#child.kill("SIGKILL");
      await this.#exited;
    }
  }
}

function expectNoSecretLeak(message: string): void {
  expect(!message.includes("secret internal detail"), `internal error leaked provider detail: ${JSON.stringify(message)}`);
}

function expectUnknownOrNoHandle(outcome: LanguageOutcome | SubscribeFailure, id: string, listed: readonly string[]): void {
  expect(!listed.includes(id), `${id} should not be listed in the target`);
  expect("kind" in outcome, `expected call failure for ${id}, got ${JSON.stringify(outcome)}`);
  expect(
    outcome.kind === "unknown-capability" || outcome.kind === "no-handle",
    `expected unknown-capability (or no-handle) for unlisted ${id}, got ${JSON.stringify(outcome)}`,
  );
}

function expectValue(outcome: LanguageOutcome, what: string): unknown {
  expect("ok" in outcome && outcome.ok === true, `${what}: expected ok value, got ${JSON.stringify(outcome)}`);
  return outcome.value;
}

function expectCallFailureKind(outcome: LanguageOutcome, kind: CallFailure["kind"], what: string): CallFailure {
  expect("kind" in outcome && outcome.kind === kind && "message" in outcome, `${what}: expected ${kind}, got ${JSON.stringify(outcome)}`);
  return outcome;
}

async function readStarts(adapter: LanguageAdapter, session: string, signal: AbortSignal) {
  const { outcome } = await adapter.call(session, "fixture.starts", {}, signal);
  return startsOf(expectValue(outcome, "fixture.starts"));
}

async function readHeld(adapter: LanguageAdapter, session: string, signal: AbortSignal): Promise<readonly string[]> {
  const { outcome } = await adapter.call(session, "fixture.held", {}, signal);
  const keys = memberOf(expectValue(outcome, "fixture.held"), "keys");
  expect(isStringArray(keys), `fixture.held must return keys string[], got ${JSON.stringify(outcome)}`);
  return keys;
}

async function readWatching(adapter: LanguageAdapter, session: string, signal: AbortSignal): Promise<readonly string[]> {
  const { outcome } = await adapter.call(session, "fixture.watching", {}, signal);
  const keys = memberOf(expectValue(outcome, "fixture.watching"), "keys");
  expect(isStringArray(keys), `fixture.watching must return keys string[], got ${JSON.stringify(outcome)}`);
  return keys;
}

function verifyTargetCatalog(catalog: JsonObject, target: string): void {
  const expected = targetCatalog(fixture, target);
  const capabilities = catalog.capabilities;
  expect(isObject(capabilities), `${target} catalog must have capabilities object`);
  expectEqual(sorted(Object.keys(capabilities)), idsOf(target), `the capabilities in the ${target} catalog`);
  for (const id of idsOf(target)) {
    const entry = capabilities[id];
    expect(isObject(entry), `capability ${id} in ${target} catalog must be an object`);
    expectEqual(entry.audience, [target], `the audience of ${id} in ${target} catalog`);
  }
  const expectedEvents = Object.keys(expected.events ?? {}).sort();
  if (expectedEvents.length === 0) {
    expect(catalog.events === undefined, `${target} catalog must have no events`);
  } else {
    expect(isObject(catalog.events), `${target} catalog must have events object`);
    expectEqual(sorted(Object.keys(catalog.events)), expectedEvents, `the events in the ${target} catalog`);
    for (const id of expectedEvents) {
      const entry = catalog.events[id];
      expect(isObject(entry), `event ${id} in ${target} catalog must be an object`);
      expectEqual(entry.audience, [target], `the audience of ${id} in ${target} catalog`);
    }
  }
}

const languageOutcomeName = (outcome: LanguageOutcome): string =>
  isNoHandle(outcome) ? "unknown-capability" : outcomeName(outcome);

const subscribeFailureKind = (failure: SubscribeFailure | undefined): string | undefined =>
  failure === undefined ? undefined : isNoHandle(failure) ? "unknown-capability" : failure.kind;

function recordLanguageNext(watch: WatchTrace, step: NextResultEvent): void {
  if (step.status === "value") watch.occurrence();
  else if (step.status === "error") watch.ended(step.failure.kind);
  else if (step.status === "abandoned") watch.ended("cancelled");
  else if (!watch.isEnded) watch.ended(watch.isCancelled ? "cancelled" : "complete");
}

async function tracedCall(
  trace: Session,
  adapter: LanguageAdapter,
  session: string,
  capability: string,
  input: unknown,
  signal: AbortSignal,
  options: { readonly via?: "session" | "external" | undefined; readonly preCancelled?: boolean | undefined } = {},
): Promise<CallEndEvent> {
  const call = trace.startCall(capability);
  if (options.preCancelled === true) call.cancel();
  const result = await adapter.call(session, capability, input, signal, options);
  call.ended(languageOutcomeName(result.outcome));
  return result;
}

async function tracedSubscribe(
  trace: Session,
  adapter: LanguageAdapter,
  session: string,
  event: string,
  input: unknown,
  signal: AbortSignal,
  options: {
    readonly cursor?: string | undefined;
    readonly maxAgeMs?: number | undefined;
    readonly via?: "session" | "external" | undefined;
    readonly preCancelled?: boolean | undefined;
  } = {},
) {
  const watch = trace.watch(event);
  if (options.preCancelled === true) watch.cancel();
  const sub = await adapter.subscribe(session, event, input, signal, options);
  if (sub.result.started) watch.started();
  else watch.failed(subscribeFailureKind(sub.result.failure));
  return { ...sub, watch };
}

async function tracedNext(watch: WatchTrace, adapter: LanguageAdapter, work: string, signal: AbortSignal): Promise<NextResultEvent> {
  const step = await adapter.next(work, signal);
  recordLanguageNext(watch, step);
  return step;
}

export async function checkLanguage(
  command: readonly string[],
  options: { readonly deadline: number; readonly signal?: AbortSignal | undefined },
): Promise<readonly Checks[]> {
  const checks = new Checks("language", options.deadline, options.signal);
  const sessions = new Sessions();
  const adapter = new LanguageAdapter(command);
  let language: SupportedLanguage | undefined;

  try {
    await checks.run("the adapter completes the handshake with a supported language", CONFORMANCE_LANGUAGE, async (signal) => {
      language = await adapter.hello(signal);
    });
    if (language === undefined) return [checks];
    const caps = LANGUAGE_CAPABILITIES[language];

    await checks.run("a session exposes the target catalog, capability ids and event ids for its target", PROGRAMMATIC_SESSIONS, async (signal) => {
      const mcp = await adapter.open("mcp", signal);
      const app = await adapter.open("app", signal);
      try {
        expectEqual(mcp.closing, false, "a newly opened mcp session is not closing");
        expectEqual(app.closing, false, "a newly opened app session is not closing");
        expectEqual(sorted(mcp.capabilities), idsOf("mcp"), "mcp capabilities");
        expectEqual(sorted(mcp.events), eventIdsOf("mcp"), "mcp events");
        expect(!mcp.capabilities.includes("fixture.hidden"), "mcp must omit fixture.hidden");
        expect(!mcp.events.includes("fixture.secret"), "mcp must omit fixture.secret");
        verifyTargetCatalog(mcp.catalog, "mcp");

        expectEqual(sorted(app.capabilities), idsOf("app"), "app capabilities");
        expectEqual(sorted(app.events), eventIdsOf("app"), "app events");
        expect(app.capabilities.includes("fixture.hidden"), "app must include fixture.hidden");
        expect(app.events.includes("fixture.secret"), "app must include fixture.secret");
        verifyTargetCatalog(app.catalog, "app");
      } finally {
        await adapter.closeSession(mcp.session, AbortSignal.timeout(options.deadline)).catch(() => undefined);
        await adapter.closeSession(app.session, AbortSignal.timeout(options.deadline)).catch(() => undefined);
      }
    });

    await checks.run("a call returns a value, a failure, or the expected call failure, and validates input before running", PROGRAMMATIC_HANDLES, async (signal) => {
      const { session, capabilities } = await adapter.open("mcp", signal);
      const trace = sessions.open("language calls");
      try {
        const echo = await tracedCall(trace, adapter, session, "fixture.echo", { text: "hello" }, signal);
        expectEqual(echo.outcome, { ok: true, value: { text: "hello" } }, "fixture.echo outcome");

        const refused = await tracedCall(trace, adapter, session, "fixture.refuse", {}, signal);
        expectEqual(refused.outcome, { ok: false, error: { _tag: "Refused", reason: "No." } }, "fixture.refuse outcome");

        const crashed = await tracedCall(trace, adapter, session, "fixture.crash", {}, signal);
        const crashFailure = expectCallFailureKind(crashed.outcome, "internal", "fixture.crash");
        expectNoSecretLeak(crashFailure.message);

        const hidden = await tracedCall(trace, adapter, session, "fixture.hidden", {}, signal);
        expectUnknownOrNoHandle(hidden.outcome, "fixture.hidden", capabilities);

        const missing = await tracedCall(trace, adapter, session, "fixture.missing", {}, signal);
        expectUnknownOrNoHandle(missing.outcome, "fixture.missing", capabilities);

        const beforeInvalid = await readStarts(adapter, session, signal);
        const invalid = await tracedCall(trace, adapter, session, "fixture.echo", { text: 123 }, signal);
        expectCallFailureKind(invalid.outcome, "invalid-input", "invalid input to fixture.echo");
        const afterInvalid = await readStarts(adapter, session, signal);
        expectEqual(afterInvalid.echo, beforeInvalid.echo, "fixture.echo must not start on invalid input");

        const preCancelled = await tracedCall(trace, adapter, session, "fixture.echo", { text: "never" }, signal, { preCancelled: true });
        expectCallFailureKind(preCancelled.outcome, "cancelled", "pre-cancelled call to fixture.echo");
        const afterPreCancelled = await readStarts(adapter, session, signal);
        expectEqual(afterPreCancelled.echo, beforeInvalid.echo, "fixture.echo must not start when pre-cancelled");

        expectValue((await tracedCall(trace, adapter, session, "fixture.switch.set", { on: false }, signal)).outcome, "turn switch off");
        const off = await tracedCall(trace, adapter, session, "fixture.toggle", {}, signal);
        const unavailableFailure = expectCallFailureKind(off.outcome, "unavailable", "fixture.toggle while switch is off");
        expect(unavailableFailure.message.length > 0, "unavailable failure must include a reason");

        expectValue((await tracedCall(trace, adapter, session, "fixture.switch.set", { on: true }, signal)).outcome, "turn switch on");
        const on = await tracedCall(trace, adapter, session, "fixture.toggle", {}, signal);
        expectEqual(on.outcome, { ok: true, value: null }, "fixture.toggle while switch is on");

        for (const [guardInput, expectedKind, expectedRetry] of [
          [{ kind: "unauthenticated" }, "unauthenticated", undefined],
          [{ kind: "forbidden" }, "forbidden", undefined],
          [{ kind: "rate-limited", retryAfterSeconds: 42 }, "rate-limited", 42],
        ] as const) {
          const guarded = await tracedCall(trace, adapter, session, "fixture.guard", guardInput, signal);
          const guardFailure = expectCallFailureKind(guarded.outcome, expectedKind, `fixture.guard (${expectedKind})`);
          expect(guardFailure.message.length > 0, `fixture.guard (${expectedKind}) must include a message`);
          if (expectedRetry !== undefined) expectEqual(guardFailure.retryAfterSeconds, expectedRetry, "retryAfterSeconds");
        }
      } finally {
        const cleanup = AbortSignal.timeout(options.deadline);
        await adapter.call(session, "fixture.switch.set", { on: true }, cleanup).catch(() => undefined);
        await adapter.closeSession(session, cleanup).catch(() => undefined);
        trace.closes();
      }
    });

    if (caps.hasExternalHandle) {
      await checks.run("external handle calls reject with TypeError for invalid-input and AbortError for cancelled", TYPESCRIPT_HANDLES, async (signal) => {
        const { session } = await adapter.open("app", signal);
        const trace = sessions.open("language external handle calls");
        try {
          const ok = await tracedCall(trace, adapter, session, "fixture.echo", { text: "ext" }, signal, { via: "external" });
          expectEqual(ok.outcome, { ok: true, value: { text: "ext" } }, "external fixture.echo");

          const invalid = await tracedCall(trace, adapter, session, "fixture.echo", { text: 123 }, signal, { via: "external" });
          expectCallFailureKind(invalid.outcome, "invalid-input", "external invalid input");
          expectEqual(invalid.errorName, "TypeError", "error.name for invalid-input");

          const cancelled = await tracedCall(trace, adapter, session, "fixture.echo", { text: "cancel" }, signal, { via: "external", preCancelled: true });
          expectCallFailureKind(cancelled.outcome, "cancelled", "external pre-cancelled call");
          expectEqual(cancelled.errorName, "AbortError", "error.name for cancelled");

          const crashed = await tracedCall(trace, adapter, session, "fixture.crash", {}, signal, { via: "external" });
          const crashFailure = expectCallFailureKind(crashed.outcome, "internal", "external fixture.crash");
          expectNoSecretLeak(crashFailure.message);

          const rateLimited = await tracedCall(trace, adapter, session, "fixture.guard", { kind: "rate-limited", retryAfterSeconds: 42 }, signal, { via: "external" });
          const rateFailure = expectCallFailureKind(rateLimited.outcome, "rate-limited", "external fixture.guard");
          expectEqual(rateFailure.retryAfterSeconds, 42, "external retryAfterSeconds");
        } finally {
          await adapter.closeSession(session, AbortSignal.timeout(options.deadline)).catch(() => undefined);
          trace.closes();
        }
      });
    }

    await checks.run("availability and state report snapshots, announce changes, and end on session close where applicable", PROGRAMMATIC_OBSERVABLE, async (signal) => {
      const s1 = await adapter.open("mcp", signal);
      const s2 = await adapter.open("mcp", signal);
      let availWatch: string | undefined;
      let stateWatch: string | undefined;
      try {
        expectEqual(await adapter.availability(s1.session, "fixture.hidden", signal), null, "availability of capability outside target");
        expectEqual(await adapter.availability(s1.session, "fixture.toggle", signal), { available: true }, "initial availability of fixture.toggle");

        expectEqual(await adapter.state(s1.session, "fixture.echo", signal), { hasState: false }, "fixture.echo has no state");
        expectEqual(await adapter.state(s1.session, "fixture.switch.set", signal), { hasState: true, snapshot: { on: true } }, "initial state of fixture.switch.set");

        availWatch = await adapter.watchAvailability(s1.session, signal, "fixture.toggle");
        stateWatch = await adapter.watchState(s1.session, "fixture.switch.set", signal);

        const availBeforeOff = adapter.watchChangeCount(availWatch);
        const stateBeforeOff = adapter.watchChangeCount(stateWatch);
        expectValue((await adapter.call(s2.session, "fixture.switch.set", { on: false }, signal)).outcome, "switch off");

        await adapter.waitWatchChange(availWatch, availBeforeOff, signal);
        const offAvail = await until(
          "fixture.toggle availability becomes unavailable",
          () => adapter.availability(s1.session, "fixture.toggle", signal),
          (value) => value !== null && !value.available,
          signal,
        );
        expect(offAvail !== null && !offAvail.available && offAvail.reason.length > 0, `expected unavailable with reason, got ${JSON.stringify(offAvail)}`);

        await adapter.waitWatchChange(stateWatch, stateBeforeOff, signal);
        const watchedStateOff = stateWatch;
        await until(
          "fixture.switch.set watched state becomes { on: false }",
          async () => adapter.latestWatchSnapshot(watchedStateOff),
          (snapshot) => JSON.stringify(snapshot) === JSON.stringify({ on: false }),
          signal,
        );
        expectEqual(await adapter.state(s1.session, "fixture.switch.set", signal), { hasState: true, snapshot: { on: false } }, "state after switch off");

        const availBeforeOn = adapter.watchChangeCount(availWatch);
        const stateBeforeOn = adapter.watchChangeCount(stateWatch);
        expectValue((await adapter.call(s2.session, "fixture.switch.set", { on: true }, signal)).outcome, "switch on");

        await adapter.waitWatchChange(availWatch, availBeforeOn, signal);
        await until(
          "fixture.toggle availability becomes available",
          () => adapter.availability(s1.session, "fixture.toggle", signal),
          (value) => value !== null && value.available,
          signal,
        );

        await adapter.waitWatchChange(stateWatch, stateBeforeOn, signal);
        const watchedStateOn = stateWatch;
        await until(
          "fixture.switch.set watched state becomes { on: true }",
          async () => adapter.latestWatchSnapshot(watchedStateOn),
          (snapshot) => JSON.stringify(snapshot) === JSON.stringify({ on: true }),
          signal,
        );
        expectEqual(await adapter.state(s1.session, "fixture.switch.set", signal), { hasState: true, snapshot: { on: true } }, "state after switch on");

        const closing = adapter.waitSessionClosing(s1.session, signal);
        const closed = await adapter.closeSession(s1.session, signal);
        expectEqual(closed.closing, true, "session is closing after close");
        await closing;

        if (caps.watchEndOnClose) {
          await adapter.waitWatchEnd(availWatch, signal);
          await adapter.waitWatchEnd(stateWatch, signal);
        } else {
          await adapter.unwatch(availWatch, signal);
          await adapter.unwatch(stateWatch, signal);
        }
        availWatch = undefined;
        stateWatch = undefined;
      } finally {
        const cleanup = AbortSignal.timeout(options.deadline);
        if (availWatch !== undefined) await adapter.unwatch(availWatch, cleanup).catch(() => undefined);
        if (stateWatch !== undefined) await adapter.unwatch(stateWatch, cleanup).catch(() => undefined);
        await adapter.call(s2.session, "fixture.switch.set", { on: true }, cleanup).catch(() => undefined);
        await adapter.closeSession(s1.session, cleanup).catch(() => undefined);
        await adapter.closeSession(s2.session, cleanup).catch(() => undefined);
      }
    });

    await checks.run("cancelling one call or closing one session leaves other calls and sessions unaffected", PROGRAMMATIC_SESSIONS, async (signal) => {
      const s1 = await adapter.open("mcp", signal);
      const s2 = await adapter.open("mcp", signal);
      const s1Trace = sessions.open("language held calls on s1", { mode: "fixture" });
      const s2Trace = sessions.open("language held call on s2", { mode: "fixture" });
      const k1 = `lang-k1-${randomUUID()}`;
      const k2 = `lang-k2-${randomUUID()}`;
      const k3 = `lang-k3-${randomUUID()}`;
      const c1Trace = s1Trace.startCall(`fixture.hold (${k1})`);
      const c2Trace = s1Trace.startCall(`fixture.hold (${k2})`);
      const c3Trace = s2Trace.startCall(`fixture.hold (${k3})`);
      try {
        const c1 = await adapter.startCall(s1.session, "fixture.hold", { key: k1 }, signal);
        const c2 = await adapter.startCall(s1.session, "fixture.hold", { key: k2 }, signal);
        const c3 = await adapter.startCall(s2.session, "fixture.hold", { key: k3 }, signal);
        const c1Settled = c1.settled.then((end) => {
          c1Trace.ended(languageOutcomeName(end.outcome));
          return end;
        });
        const c2Settled = c2.settled.then((end) => {
          c2Trace.ended(languageOutcomeName(end.outcome));
          return end;
        });
        const c3Settled = c3.settled.then((end) => {
          c3Trace.ended(languageOutcomeName(end.outcome));
          return end;
        });
        c1Settled.catch(() => undefined);
        c2Settled.catch(() => undefined);
        c3Settled.catch(() => undefined);
        sessions.wait(Promise.allSettled([c1Settled, c2Settled, c3Settled]));

        await until(
          "all three held calls appear in fixture.held",
          () => readHeld(adapter, s2.session, signal),
          (keys) => keys.includes(k1) && keys.includes(k2) && keys.includes(k3),
          signal,
        );

        c1Trace.cancel();
        await adapter.cancel(c1.work, signal, "cancel");
        const c1End = await abortable(c1Settled, signal);
        expectCallFailureKind(c1End.outcome, "cancelled", "cancelled hold call");

        const heldAfterCancel = await until(
          "cancelled key leaves fixture.held",
          () => readHeld(adapter, s2.session, signal),
          (keys) => !keys.includes(k1),
          signal,
        );
        expect(heldAfterCancel.includes(k2) && heldAfterCancel.includes(k3), `other held calls must remain held, got ${JSON.stringify(heldAfterCancel)}`);

        const closing = adapter.waitSessionClosing(s1.session, signal);
        s1Trace.startClosing();
        const closeReply = await adapter.closeSession(s1.session, signal);
        expectEqual(closeReply.closing, true, "closed s1 reports closing: true");
        await closing;

        const c2End = await abortable(c2Settled, signal);
        expectCallFailureKind(c2End.outcome, "cancelled", "held call on closed session");

        const heldAfterClose = await until(
          "key from closed session leaves fixture.held",
          () => readHeld(adapter, s2.session, signal),
          (keys) => !keys.includes(k2),
          signal,
        );
        expect(heldAfterClose.includes(k3), `held call on other session must stay held, got ${JSON.stringify(heldAfterClose)}`);

        const afterClose = await tracedCall(s1Trace, adapter, s1.session, "fixture.echo", { text: "late" }, signal);
        expectCallFailureKind(afterClose.outcome, "cancelled", "call on closed session");

        c3Trace.release();
        expectValue((await adapter.call(s2.session, "fixture.release", { key: k3 }, signal)).outcome, "release k3");
        const c3End = await abortable(c3Settled, signal);
        expectEqual(c3End.outcome, { ok: true, value: { key: k3 } }, "released call on s2");
      } finally {
        const cleanup = AbortSignal.timeout(options.deadline);
        if (!c1Trace.isEnded) c1Trace.release();
        if (!c2Trace.isEnded) c2Trace.release();
        if (!c3Trace.isEnded) c3Trace.release();
        await adapter.call(s2.session, "fixture.release", { key: k1 }, cleanup).catch(() => undefined);
        await adapter.call(s2.session, "fixture.release", { key: k2 }, cleanup).catch(() => undefined);
        await adapter.call(s2.session, "fixture.release", { key: k3 }, cleanup).catch(() => undefined);
        await adapter.closeSession(s1.session, cleanup).catch(() => undefined);
        await adapter.closeSession(s2.session, cleanup).catch(() => undefined);
        s1Trace.close();
        s2Trace.close();
      }
    });

    await checks.run("a subscription rejects unknown events, invalid input, invalid maxAgeMs and pre-cancelled starts before running", PROGRAMMATIC_EVENTS, async (signal) => {
      const { session, events } = await adapter.open("mcp", signal);
      const trace = sessions.open("language subscription refusals");
      try {
        const secret = await tracedSubscribe(trace, adapter, session, "fixture.secret", {}, signal);
        expect(secret.result.started === false && secret.result.failure !== undefined, `fixture.secret on mcp must fail, got ${JSON.stringify(secret.result)}`);
        expectUnknownOrNoHandle(secret.result.failure, "fixture.secret", events);

        const missing = await tracedSubscribe(trace, adapter, session, "fixture.missing", {}, signal);
        expect(missing.result.started === false && missing.result.failure !== undefined, `fixture.missing must fail, got ${JSON.stringify(missing.result)}`);
        expectUnknownOrNoHandle(missing.result.failure, "fixture.missing", events);

        const beforeInvalid = await readStarts(adapter, session, signal);
        const badInput = await tracedSubscribe(trace, adapter, session, "fixture.ticks", { count: -1 }, signal);
        expect(badInput.result.started === false && badInput.result.failure !== undefined, `invalid input to fixture.ticks must fail, got ${JSON.stringify(badInput.result)}`);
        expectEqual(badInput.result.failure.kind, "invalid-input", "invalid input to fixture.ticks");
        expectEqual((await readStarts(adapter, session, signal)).ticks, beforeInvalid.ticks, "fixture.ticks must not start on invalid input");

        for (const maxAgeMs of [-1, 1.5]) {
          const badAge = await tracedSubscribe(trace, adapter, session, "fixture.ticks", { count: 1 }, signal, { maxAgeMs });
          expect(badAge.result.started === false && badAge.result.failure !== undefined, `maxAgeMs=${String(maxAgeMs)} must fail`);
          expectEqual(badAge.result.failure.kind, "invalid-input", `maxAgeMs=${String(maxAgeMs)} failure kind`);
        }

        const unknownWithBadAge = await tracedSubscribe(trace, adapter, session, "fixture.missing", {}, signal, { maxAgeMs: -1 });
        expect(unknownWithBadAge.result.started === false && unknownWithBadAge.result.failure !== undefined, "unknown event with invalid maxAgeMs must fail");
        expectUnknownOrNoHandle(unknownWithBadAge.result.failure, "fixture.missing", events);

        const preCancelled = await tracedSubscribe(trace, adapter, session, "fixture.ticks", { count: 1 }, signal, { preCancelled: true });
        expect(preCancelled.result.started === false && preCancelled.result.failure !== undefined, "pre-cancelled subscribe must fail");
        expectEqual(preCancelled.result.failure.kind, "cancelled", "pre-cancelled subscribe failure kind");
        expectEqual((await readStarts(adapter, session, signal)).ticks, beforeInvalid.ticks, "fixture.ticks must not start when pre-cancelled");

        const zeroAge = await tracedSubscribe(trace, adapter, session, "fixture.ticks", { count: 0 }, signal, { maxAgeMs: 0 });
        expect(zeroAge.result.started, `maxAgeMs=0 must be accepted, got ${JSON.stringify(zeroAge.result)}`);
        expectEqual(await tracedNext(zeroAge.watch, adapter, zeroAge.work, signal), { status: "done" }, "zero-count ticks with maxAgeMs=0 ends done");

        for (const [guardInput, expectedKind, expectedRetry] of [
          [{ kind: "unauthenticated" }, "unauthenticated", undefined],
          [{ kind: "forbidden" }, "forbidden", undefined],
          [{ kind: "rate-limited", retryAfterSeconds: 42 }, "rate-limited", 42],
        ] as const) {
          const guarded = await tracedSubscribe(trace, adapter, session, "fixture.guarded", guardInput, signal);
          expect(guarded.result.started === false && guarded.result.failure !== undefined, `fixture.guarded (${expectedKind}) must fail`);
          expectEqual(guarded.result.failure.kind, expectedKind, `fixture.guarded (${expectedKind}) kind`);
          if (expectedRetry !== undefined && "retryAfterSeconds" in guarded.result.failure) {
            expectEqual(guarded.result.failure.retryAfterSeconds, expectedRetry, "fixture.guarded retryAfterSeconds");
          } else if (expectedRetry !== undefined) {
            throw new Error(`fixture.guarded (${expectedKind}) missing retryAfterSeconds: ${JSON.stringify(guarded.result.failure)}`);
          }
        }

        if (caps.hasExternalHandle) {
          const extInvalid = await tracedSubscribe(trace, adapter, session, "fixture.ticks", { count: -1 }, signal, { via: "external" });
          expect(extInvalid.result.started === false && extInvalid.result.failure !== undefined, "external invalid subscribe must fail");
          expectEqual(extInvalid.result.failure.kind, "invalid-input", "external invalid subscribe kind");
          expectEqual(extInvalid.result.errorName, "TypeError", "external invalid subscribe errorName");

          const extCancelled = await tracedSubscribe(trace, adapter, session, "fixture.ticks", { count: 1 }, signal, { via: "external", preCancelled: true });
          expect(extCancelled.result.started === false && extCancelled.result.failure !== undefined, "external pre-cancelled subscribe must fail");
          expectEqual(extCancelled.result.failure.kind, "cancelled", "external pre-cancelled subscribe kind");
          expectEqual(extCancelled.result.errorName, "AbortError", "external pre-cancelled subscribe errorName");
        }
      } finally {
        await adapter.closeSession(session, AbortSignal.timeout(options.deadline)).catch(() => undefined);
        trace.closes();
      }
    });

    await checks.run("a subscription delivers occurrences in order, resumes from a cursor, preserves gaps, and ends with internal then done on a defect", PROGRAMMATIC_EVENTS, async (signal) => {
      const { session } = await adapter.open("mcp", signal);
      const trace = sessions.open("language subscriptions");
      try {
        const ticks = await tracedSubscribe(trace, adapter, session, "fixture.ticks", { count: 3 }, signal);
        expect(ticks.result.started, `fixture.ticks failed to start: ${JSON.stringify(ticks.result)}`);
        for (const n of [1, 2, 3]) {
          const step = await tracedNext(ticks.watch, adapter, ticks.work, signal);
          expect(step.status === "value", `expected value for tick ${String(n)}, got ${JSON.stringify(step)}`);
          const occurrence = expectOccurrence(step.occurrence, "fixture.ticks");
          expectEqual(occurrence.data, { n }, `tick ${String(n)} data`);
          expectEqual(occurrence.eventId, String(n), `tick ${String(n)} eventId`);
          expectEqual(occurrence.cursor, String(n), `tick ${String(n)} cursor`);
          expect(occurrence.truncated === undefined, `tick ${String(n)} must not be truncated`);
        }
        expectEqual(await tracedNext(ticks.watch, adapter, ticks.work, signal), { status: "done" }, "fixture.ticks ends as done");

        const resumed = await tracedSubscribe(trace, adapter, session, "fixture.ticks", { count: 3 }, signal, { cursor: "1" });
        expect(resumed.result.started, "resumed fixture.ticks started");
        for (const n of [2, 3]) {
          const step = await tracedNext(resumed.watch, adapter, resumed.work, signal);
          expect(step.status === "value", `expected resumed tick ${String(n)}, got ${JSON.stringify(step)}`);
          expectEqual(expectOccurrence(step.occurrence, "fixture.ticks").data, { n }, `resumed tick ${String(n)}`);
        }
        expectEqual(await tracedNext(resumed.watch, adapter, resumed.work, signal), { status: "done" }, "resumed fixture.ticks ends as done");

        const gapped = await tracedSubscribe(trace, adapter, session, "fixture.ticks", { count: 3, gap: 2 }, signal);
        expect(gapped.result.started, "gapped fixture.ticks started");
        for (const n of [1, 2, 3]) {
          const step = await tracedNext(gapped.watch, adapter, gapped.work, signal);
          expect(step.status === "value", `expected gapped tick ${String(n)}, got ${JSON.stringify(step)}`);
          const occurrence = expectOccurrence(step.occurrence, "fixture.ticks");
          expectEqual(occurrence.data, { n }, `gapped tick ${String(n)}`);
          expectEqual(occurrence.truncated === true, n === 2, `truncated flag on tick ${String(n)}`);
        }
        expectEqual(await tracedNext(gapped.watch, adapter, gapped.work, signal), { status: "done" }, "gapped fixture.ticks ends as done");

        const broken = await tracedSubscribe(trace, adapter, session, "fixture.broken", {}, signal);
        expect(broken.result.started, "fixture.broken started");
        const firstBroken = await tracedNext(broken.watch, adapter, broken.work, signal);
        expect(firstBroken.status === "value", `expected first occurrence from fixture.broken, got ${JSON.stringify(firstBroken)}`);
        expectEqual(expectOccurrence(firstBroken.occurrence, "fixture.broken").data, { n: 1 }, "first occurrence of fixture.broken");

        const errStep = await tracedNext(broken.watch, adapter, broken.work, signal);
        expect(errStep.status === "error", `expected error after defect in fixture.broken, got ${JSON.stringify(errStep)}`);
        expectEqual(errStep.failure.kind, "internal", "defect in fixture.broken has kind internal");
        expectNoSecretLeak(errStep.failure.message);

        expectEqual(await tracedNext(broken.watch, adapter, broken.work, signal), { status: "done" }, "next after defect in fixture.broken resolves done");
      } finally {
        await adapter.closeSession(session, AbortSignal.timeout(options.deadline)).catch(() => undefined);
        trace.closes();
      }
    });

    await checks.run("concurrent subscriptions are isolated, cancelling while waiting ends only that subscription, and closing a session ends open subscriptions", PROGRAMMATIC_EVENTS, async (signal) => {
      const s1 = await adapter.open("mcp", signal);
      const s2 = await adapter.open("mcp", signal);
      const s1Trace = sessions.open("language concurrent subscriptions on s1");
      const s2Trace = sessions.open("language concurrent subscriptions on s2");
      const keyA = `lang-watch-a-${randomUUID()}`;
      const keyB = `lang-watch-b-${randomUUID()}`;
      try {
        const subA = await tracedSubscribe(s1Trace, adapter, s1.session, "fixture.watch", { key: keyA }, signal);
        const subB = await tracedSubscribe(s1Trace, adapter, s1.session, "fixture.watch", { key: keyB }, signal);
        expect(subA.result.started && subB.result.started, "both fixture.watch subscriptions started");

        await until(
          "both keys appear in fixture.watching",
          () => readWatching(adapter, s2.session, signal),
          (keys) => keys.includes(keyA) && keys.includes(keyB),
          signal,
        );

        const pendingA = await adapter.startNext(subA.work, signal);
        subA.watch.cancel();
        await adapter.cancel(subA.work, signal, caps.iteratorReturn ? "return" : "cancel");
        const resA = await abortable(pendingA.settled, signal);
        recordLanguageNext(subA.watch, resA);
        expectEqual(resA.status, caps.iteratorReturn ? "done" : "abandoned", "pending next after cancel");

        const watchingAfterCancel = await until(
          "cancelled key leaves fixture.watching",
          () => readWatching(adapter, s2.session, signal),
          (keys) => !keys.includes(keyA),
          signal,
        );
        expect(watchingAfterCancel.includes(keyB), `other subscription must stay active, got ${JSON.stringify(watchingAfterCancel)}`);

        const sigA = await adapter.call(s2.session, "fixture.signal", { key: keyA, value: "after" }, signal);
        expectEqual(sigA.outcome, { ok: true, value: { delivered: 0 } }, "signal to cancelled key delivers to 0");

        const sigB = await adapter.call(s2.session, "fixture.signal", { key: keyB, value: "still" }, signal);
        expectEqual(sigB.outcome, { ok: true, value: { delivered: 1 } }, "signal to active key delivers to 1");

        const stepB = await tracedNext(subB.watch, adapter, subB.work, signal);
        expect(stepB.status === "value", `active subscription receives occurrence, got ${JSON.stringify(stepB)}`);
        expectEqual(expectOccurrence(stepB.occurrence, "fixture.watch").data, { key: keyB, value: "still" }, "active subscription data");

        const pendingB = await adapter.startNext(subB.work, signal);
        s1Trace.startClosing();
        await adapter.closeSession(s1.session, signal);
        const resB = await abortable(pendingB.settled, signal);
        recordLanguageNext(subB.watch, resB);
        expectEqual(resB, { status: "done" }, "closing session ends open subscription as done");

        await until(
          "closed session key leaves fixture.watching",
          () => readWatching(adapter, s2.session, signal),
          (keys) => !keys.includes(keyB),
          signal,
        );

        const afterCloseSub = await tracedSubscribe(s1Trace, adapter, s1.session, "fixture.ticks", { count: 1 }, signal);
        expect(afterCloseSub.result.started === false && afterCloseSub.result.failure !== undefined, "subscribing on a closed session must fail");
        expectEqual(afterCloseSub.result.failure.kind, "cancelled", "subscribing on a closed session fails as cancelled");

        if (caps.iteratorReturn) {
          const keySig = `lang-watch-sig-${randomUUID()}`;
          const subSig = await tracedSubscribe(s2Trace, adapter, s2.session, "fixture.watch", { key: keySig }, signal);
          expect(subSig.result.started, "signal-cancelled fixture.watch started");
          await until("signal watch key appears in fixture.watching", () => readWatching(adapter, s2.session, signal), (keys) => keys.includes(keySig), signal);
          const pendingSig = await adapter.startNext(subSig.work, signal);
          subSig.watch.cancel();
          await adapter.cancel(subSig.work, signal, "cancel");
          const resSig = await abortable(pendingSig.settled, signal);
          recordLanguageNext(subSig.watch, resSig);
          expectEqual(resSig, { status: "done" }, "cancelling via signal while next waits resolves done");
          await until("signal-cancelled key leaves fixture.watching", () => readWatching(adapter, s2.session, signal), (keys) => !keys.includes(keySig), signal);
        }
      } finally {
        const cleanup = AbortSignal.timeout(options.deadline);
        await adapter.closeSession(s1.session, cleanup).catch(() => undefined);
        await adapter.closeSession(s2.session, cleanup).catch(() => undefined);
        s1Trace.close();
        s2Trace.close();
      }
    });

    await checks.run("a slow subscriber loses the oldest occurrences and sees truncated: true on the next occurrence", EVENTS_SLOW, async (signal) => {
      const s1 = await adapter.open("mcp", signal, 2);
      const s2 = await adapter.open("mcp", signal);
      const trace = sessions.open("language slow subscriber");
      const key = `lang-slow-${randomUUID()}`;
      try {
        const sub = await tracedSubscribe(trace, adapter, s1.session, "fixture.watch", { key }, signal);
        expect(sub.result.started, "slow fixture.watch started");
        await until("slow watch key appears in fixture.watching", () => readWatching(adapter, s2.session, signal), (keys) => keys.includes(key), signal);

        const values = ["v1", "v2", "v3", "v4"];
        for (const value of values) {
          const delivered = await adapter.call(s2.session, "fixture.signal", { key, value }, signal);
          expectEqual(delivered.outcome, { ok: true, value: { delivered: 1 } }, `signal ${value} delivered`);
        }

        const received: Occurrence[] = [];
        for (let i = 0; i < values.length; i += 1) {
          const step = await tracedNext(sub.watch, adapter, sub.work, signal);
          expect(step.status === "value", `expected buffered occurrence, got ${JSON.stringify(step)}`);
          const occurrence = expectOccurrence(step.occurrence, "fixture.watch");
          received.push(occurrence);
          if (memberOf(occurrence.data, "value") === "v4") break;
        }
        expect(received.length < values.length, `bufferLimit=2 must drop oldest occurrences, received all ${String(received.length)}`);
        expect(received.some((each) => each.truncated === true), `slow consumer must see truncated: true, got ${JSON.stringify(received)}`);
        expectEqual(memberOf(received[received.length - 1]?.data, "value"), "v4", "last received occurrence must be the latest value");
      } finally {
        const cleanup = AbortSignal.timeout(options.deadline);
        await adapter.closeSession(s1.session, cleanup).catch(() => undefined);
        await adapter.closeSession(s2.session, cleanup).catch(() => undefined);
        trace.closes();
      }
    });

    await sessions.check(checks);

    if (options.signal?.aborted === true) return [checks];
    const propSession = await adapter.open("mcp", orStop(AbortSignal.timeout(options.deadline), options.signal));
    try {
      const invoke: Invoke = async (id, input, callSignal) => {
        const runSignal = orStop(AbortSignal.timeout(options.deadline), options.signal);
        if (callSignal?.aborted === true) {
          const { outcome } = await adapter.call(propSession.session, id, input, runSignal, { preCancelled: true });
          expect(isOutcome(outcome), `property invoke got non-outcome ${JSON.stringify(outcome)}`);
          return outcome;
        }
        const { work, settled } = await adapter.startCall(propSession.session, id, input, runSignal);
        const onAbort = () => {
          void adapter.cancel(work, AbortSignal.timeout(options.deadline), "cancel").catch(() => undefined);
        };
        callSignal?.addEventListener("abort", onAbort, { once: true });
        try {
          const { outcome } = await abortable(settled, runSignal);
          expect(isOutcome(outcome), `property invoke got non-outcome ${JSON.stringify(outcome)}`);
          return outcome;
        } finally {
          callSignal?.removeEventListener("abort", onAbort);
        }
      };
      const propertyChecks = await checkProperties("language", invoke, options.deadline, options.signal);
      return [checks, propertyChecks];
    } finally {
      await adapter.closeSession(propSession.session, AbortSignal.timeout(options.deadline)).catch(() => undefined);
    }
  } finally {
    await adapter.close(options.deadline);
  }
}
