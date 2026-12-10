import { createInterface } from "node:readline";

import { CallFailureError, createSession } from "../src/index.ts";
import type { Occurrence, Session } from "../src/index.ts";
import { options } from "./fixture.ts";
import type { Context } from "./fixture.ts";
import { fixture } from "./fixture-skills.ts";

export interface LanguageAdapterConfig {
  readonly sessionOptions?: ReturnType<typeof options> | undefined;
  readonly ignoreBufferLimit?: boolean | undefined;
  readonly overrideErrorName?: string | undefined;
}

export function runLanguageAdapter(config: LanguageAdapterConfig = {}): void {
  console.log = (...args: unknown[]) => console.error(...args);
  console.info = (...args: unknown[]) => console.error(...args);
  console.warn = (...args: unknown[]) => console.error(...args);

  const sharedOptions = config.sessionOptions ?? options();
  const sessions = new Map<string, Session<Context>>();
  const calls = new Map<string, AbortController>();
  const subscriptions = new Map<string, { readonly iterator: AsyncIterator<Occurrence<unknown>, undefined>; readonly controller: AbortController }>();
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
        errorName: config.overrideErrorName ?? error.name,
      };
    }
    const message = error instanceof Error ? error.message : String(error);
    const name = config.overrideErrorName ?? (error instanceof Error ? error.name : undefined);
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
      const bufferLimit = !config.ignoreBufferLimit && typeof message.bufferLimit === "number" ? message.bufferLimit : undefined;
      const session = createSession(fixture, {
        target,
        ...sharedOptions,
        ...(bufferLimit === undefined ? {} : { bufferLimit }),
      });
      const sid = `s${(nextSession += 1)}`;
      sessions.set(sid, session);
      session.signal.addEventListener("abort", () => write({ event: "session_closing", session: sid }), { once: true });
      write({
        id,
        session: sid,
        catalog: session.catalog,
        capabilities: [...session.handles.keys()],
        events: [...session.eventHandles.keys()],
        closing: session.signal.aborted,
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
      const via = message.via === "external" ? "external" : "session";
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
      if (via === "external") {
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
      void session
        .invoke(capability, message.input, { signal: controller.signal })
        .then((outcome) => write({ event: "call_end", work, outcome }))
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
      if (session !== undefined) {
        const handle = capability === undefined ? undefined : session.handles.get(capability);
        if (handle !== undefined) {
          watches.set(
            watch,
            handle.availability.subscribe((availability) => write({ event: "availability_changed", watch, availability })),
          );
        } else {
          watches.set(
            watch,
            session.onChange(() => write({ event: "availability_changed", watch })),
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
      const via = message.via === "external" ? "external" : "session";
      const preCancelled = message.preCancelled === true;
      const session = sessions.get(sid);
      if (session === undefined) {
        write({ id, started: false, failure: { kind: "cancelled", message: "Unknown session." } });
        return;
      }
      const controller = new AbortController();
      if (preCancelled) controller.abort();
      const subOptions = {
        signal: controller.signal,
        ...(cursor === undefined ? {} : { cursor }),
        ...(maxAgeMs === undefined ? {} : { maxAgeMs }),
      };
      if (via === "external") {
        const handle = session.eventHandles.get(event);
        if (handle === undefined) {
          write({ id, started: false, failure: { kind: "no-handle" } });
          return;
        }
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
      void session.subscribe(event, message.input, subOptions).then((started) => {
        if ("kind" in started) {
          write({ id, started: false, failure: started });
          return;
        }
        subscriptions.set(work, { iterator: started[Symbol.asyncIterator](), controller });
        write({ id, started: true });
      });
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
    void Promise.all([...sessions.values()].map((session) => session.dispose().catch(() => undefined))).then(() => {
      process.exit(0);
    });
  });
}
