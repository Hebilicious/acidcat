#!/usr/bin/env node
import { createInterface } from "node:readline";

import { CallFailureError } from "@acid-cat/spec-ts";
import { Effect, Exit, Layer, Logger, Scope } from "effect";

import { Handles } from "../src/index.ts";
import { fixtureLayer } from "./fixture.ts";
import type { Holds, Starts, Switch, SwitchState, Watchers } from "./fixture.ts";
import { fixture } from "./fixture-skills.ts";

console.log = (...args: unknown[]) => console.error(...args);
console.info = (...args: unknown[]) => console.error(...args);
console.warn = (...args: unknown[]) => console.error(...args);

const rootScope = Effect.runSync(Scope.make());
const sharedServices = Effect.runSync(Layer.buildWithScope(fixtureLayer, rootScope));
const sharedLayer = Layer.merge(Layer.succeedContext(sharedServices), Layer.succeed(Logger.LogToStderr, true));

interface PullIterator {
  next(): Promise<{ readonly done?: boolean | undefined; readonly value: unknown }>;
  return?(): Promise<unknown>;
}

const sessions = new Map<string, Handles.PromiseSession<Switch | SwitchState | Holds | Watchers | Starts>>();
const calls = new Map<string, AbortController>();
const subscriptions = new Map<string, { readonly iterator: PullIterator; readonly controller: AbortController }>();
const watches = new Map<string, { unsubscribe(): void }>();
let nextSession = 0;

function write(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorOutcome(error: unknown): { readonly outcome: { readonly kind: string; readonly message: string; readonly retryAfterSeconds?: number }; readonly errorName?: string } {
  if (error instanceof CallFailureError) {
    return {
      outcome: {
        kind: error.kind,
        message: error.message,
        ...(error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds }),
      },
      errorName: error.name,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  const name = error instanceof Error ? error.name : undefined;
  return { outcome: { kind: "internal", message }, ...(name === undefined ? {} : { errorName: name }) };
}

function handleCommand(message: Record<string, unknown>): void {
  const id = message.id;
  const op = message.op;
  if (typeof id !== "number" || typeof op !== "string") return;

  if (op === "hello") {
    write({ id, language: "typescript" });
    return;
  }

  if (op === "open") {
    const target = typeof message.target === "string" ? message.target : "";
    const eventBuffer = typeof message.bufferLimit === "number" ? message.bufferLimit : undefined;
    void Handles.open(fixture, sharedLayer, {
      target,
      ...(eventBuffer === undefined ? {} : { eventBuffer }),
    }).then((session) => {
      const sid = `s${(nextSession += 1)}`;
      sessions.set(sid, session);
      session.signal.addEventListener("abort", () => write({ event: "session_closing", session: sid }), { once: true });
      write({
        id,
        session: sid,
        catalog: session.catalog,
        capabilities: [...session.handles.keys()],
        events: [...session.events.keys()],
        closing: session.signal.aborted,
      });
    });
    return;
  }

  if (op === "close") {
    const sid = typeof message.session === "string" ? message.session : "";
    const session = sessions.get(sid);
    if (session === undefined) {
      write({ id, closing: true });
      return;
    }
    void session.dispose().then(() => {
      write({ id, closing: session.signal.aborted });
    });
    return;
  }

  if (op === "call") {
    const sid = typeof message.session === "string" ? message.session : "";
    const capability = typeof message.capability === "string" ? message.capability : "";
    const work = typeof message.work === "string" ? message.work : "";
    const preCancelled = message.preCancelled === true;
    const session = sessions.get(sid);
    const controller = new AbortController();
    if (preCancelled) controller.abort();
    calls.set(work, controller);
    write({ id, started: true });
    if (session === undefined) {
      calls.delete(work);
      write({ event: "call_end", work, outcome: { kind: "cancelled", message: "Unknown session." } });
      return;
    }
    const handle = session.handles.get(capability);
    if (handle === undefined) {
      calls.delete(work);
      write({ event: "call_end", work, outcome: { kind: "no-handle" } });
      return;
    }
    void handle
      .invokeExternal(message.input, { signal: controller.signal })
      .then(
        (outcome) => write({ event: "call_end", work, outcome }),
        (error: unknown) => {
          const { outcome, errorName } = errorOutcome(error);
          write({ event: "call_end", work, outcome, ...(errorName === undefined ? {} : { errorName }) });
        },
      )
      .finally(() => calls.delete(work));
    return;
  }

  if (op === "cancel") {
    const work = typeof message.work === "string" ? message.work : "";
    const how = message.how === "return" ? "return" : "cancel";
    const call = calls.get(work);
    if (call !== undefined) {
      call.abort();
    } else {
      const sub = subscriptions.get(work);
      if (sub !== undefined) {
        if (how === "return") {
          void sub.iterator.return?.();
        } else {
          sub.controller.abort();
        }
      }
    }
    write({ id, ok: true });
    return;
  }

  if (op === "availability") {
    const sid = typeof message.session === "string" ? message.session : "";
    const capability = typeof message.capability === "string" ? message.capability : "";
    const handle = sessions.get(sid)?.handles.get(capability);
    write({ id, availability: handle === undefined ? null : handle.availability.getSnapshot() });
    return;
  }

  if (op === "watch_availability") {
    const sid = typeof message.session === "string" ? message.session : "";
    const watch = typeof message.watch === "string" ? message.watch : "";
    const capability = typeof message.capability === "string" ? message.capability : undefined;
    const session = sessions.get(sid);
    if (session !== undefined && capability !== undefined) {
      const handle = session.handles.get(capability);
      if (handle !== undefined) {
        watches.set(
          watch,
          handle.availability.subscribe((availability) => write({ event: "availability_changed", watch, availability })),
        );
      }
    }
    write({ id, ok: true });
    return;
  }

  if (op === "state") {
    const sid = typeof message.session === "string" ? message.session : "";
    const capability = typeof message.capability === "string" ? message.capability : "";
    const snapshot = sessions.get(sid)?.handles.get(capability)?.snapshot;
    if (snapshot === undefined) {
      write({ id, hasState: false });
    } else {
      write({ id, hasState: true, snapshot: snapshot.getSnapshot() });
    }
    return;
  }

  if (op === "watch_state") {
    const sid = typeof message.session === "string" ? message.session : "";
    const capability = typeof message.capability === "string" ? message.capability : "";
    const watch = typeof message.watch === "string" ? message.watch : "";
    const snapshot = sessions.get(sid)?.handles.get(capability)?.snapshot;
    if (snapshot !== undefined) {
      watches.set(
        watch,
        snapshot.subscribe((value) => write({ event: "state_changed", watch, snapshot: value })),
      );
    }
    write({ id, ok: true });
    return;
  }

  if (op === "unwatch") {
    const watch = typeof message.watch === "string" ? message.watch : "";
    watches.get(watch)?.unsubscribe();
    watches.delete(watch);
    write({ id, ok: true });
    return;
  }

  if (op === "subscribe") {
    const sid = typeof message.session === "string" ? message.session : "";
    const event = typeof message.event === "string" ? message.event : "";
    const work = typeof message.work === "string" ? message.work : "";
    const cursor = typeof message.cursor === "string" ? message.cursor : undefined;
    const maxAgeMs = typeof message.maxAgeMs === "number" ? message.maxAgeMs : undefined;
    const preCancelled = message.preCancelled === true;
    const session = sessions.get(sid);
    if (session === undefined) {
      write({ id, started: false, failure: { kind: "cancelled", message: "Unknown session." } });
      return;
    }
    const handle = session.events.get(event);
    if (handle === undefined) {
      write({ id, started: false, failure: { kind: "no-handle" } });
      return;
    }
    const controller = new AbortController();
    if (preCancelled) controller.abort();
    const subOptions = {
      signal: controller.signal,
      ...(cursor === undefined ? {} : { cursor }),
      ...(maxAgeMs === undefined ? {} : { maxAgeMs }),
    };
    void handle.subscribeExternal(message.input, subOptions).then(
      (iterable) => {
        subscriptions.set(work, { iterator: iterable[Symbol.asyncIterator](), controller });
        write({ id, started: true });
      },
      (error: unknown) => {
        const { outcome, errorName } = errorOutcome(error);
        write({ id, started: false, failure: outcome, ...(errorName === undefined ? {} : { errorName }) });
      },
    );
    return;
  }

  if (op === "next") {
    const work = typeof message.work === "string" ? message.work : "";
    const req = typeof message.req === "string" ? message.req : "";
    const sub = subscriptions.get(work);
    if (sub === undefined) {
      write({ id, pending: true });
      write({ event: "next_result", work, req, status: "done" });
      return;
    }
    const pending = sub.iterator.next();
    write({ id, pending: true });
    void pending.then(
      (step) => {
        if (step.done === true) {
          write({ event: "next_result", work, req, status: "done" });
        } else {
          write({ event: "next_result", work, req, status: "value", occurrence: step.value });
        }
      },
      (error: unknown) => {
        const { outcome, errorName } = errorOutcome(error);
        write({ event: "next_result", work, req, status: "error", failure: outcome, ...(errorName === undefined ? {} : { errorName }) });
      },
    );
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  if (line.trim() === "") return;
  const parsed: unknown = JSON.parse(line);
  if (isObject(parsed)) handleCommand(parsed);
});
lines.on("close", () => {
  for (const watch of watches.values()) watch.unsubscribe();
  watches.clear();
  void Promise.all([...sessions.values()].map((session) => session.dispose().catch(() => undefined)))
    .then(() => Effect.runPromise(Scope.close(rootScope, Exit.void)))
    .then(() => {
      process.exit(0);
    });
});
