import { registerTools, registrationFailure, webMcpTool } from "@acid-cat/shared-ts/webmcp";
import { CallFailureError, callFailure } from "@acid-cat/spec-ts";
import type { McpToolAnnotations } from "@acid-cat/spec-ts";
import { Effect, Fiber, Option, Predicate, Queue, Scope, Stream, SubscriptionRef } from "effect";

import { runner } from "./internal/cancel.ts";
import type * as Session from "./Session.ts";

export interface ModelContextTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: object;
  readonly outputSchema: object;
  readonly annotations: McpToolAnnotations;
  readonly execute: (input: unknown, options?: { readonly signal?: AbortSignal }) => Promise<unknown>;
}

export interface ModelContext {
  readonly registerTool: (tool: ModelContextTool, options: { readonly signal: AbortSignal }) => unknown;
}

export type Phase = "loading" | "reconciling" | "ready" | "failed" | "closing" | "disposed";

export interface Status {
  readonly phase: Phase;
  readonly message: string | null;
}

export interface Installation {
  readonly status: SubscriptionRef.SubscriptionRef<Status>;
  /** Ask for the last failed update again. The effect ends when the request is queued. `status` gives the outcome. */
  readonly retry: Effect.Effect<void>;
  /**
   * Remove all tools, and stop the updates, while the scope stays open. The effect ends when the tools are removed. The
   * calls in progress continue. `status` is `closing` until they end, then `disposed`. `retry` then does nothing. A
   * second `remove` does nothing more, and the scope can close after it.
   */
  readonly remove: Effect.Effect<void>;
}

export function findHost(): ModelContext | undefined {
  for (const owner of ["document", "navigator"]) {
    const candidate = property(property(globalThis, owner), "modelContext");
    if (isModelContext(candidate)) return candidate;
  }
  return undefined;
}

const property = (value: unknown, name: string): unknown => (Predicate.hasProperty(value, name) ? value[name] : undefined);

// JavaScript cannot check function parameters, so the guard stops there (spec/surfaces/webmcp.md#host).
const isModelContext = (value: unknown): value is ModelContext =>
  Predicate.hasProperty(value, "registerTool") && typeof value.registerTool === "function";

/**
 * Register the capabilities of a session as tools. If there is no host, do nothing and return `None`. The tools are
 * removed when the scope closes. The surface serves no events (`spec/surfaces/webmcp.md#events`): the page follows them
 * through the event handles of `Handles`.
 */
export const install = (session: Session.Session, options: { readonly host?: ModelContext | undefined } = {}) =>
  Effect.gen(function* () {
    const host = options.host ?? findHost();
    if (host === undefined) return Option.none<Installation>();

    const scope = yield* Effect.scope;
    const context = yield* Effect.context<never>();
    const status = yield* SubscriptionRef.make<Status>({ phase: "loading", message: null });
    const lifetime = new AbortController();
    const withdrawal = new AbortController();
    const registered = new Map<string, AbortController>();
    const calls = new Set<Promise<unknown>>();
    const run = runner(lifetime.signal, context);
    const requests = yield* Queue.sliding<void>(1);

    const toolFor = (id: string): ModelContextTool =>
      webMcpTool(
        session.catalog,
        id,
        (input, callOptions) =>
          run(session.invoke(id, input), callOptions).catch((error: unknown) =>
            error instanceof CallFailureError ? callFailure(error.kind, error.message) : Promise.reject(error),
          ),
        calls,
      );

    const pass = Effect.gen(function* () {
      const wanted = new Set<string>();
      for (const id of Object.keys(session.catalog.capabilities)) {
        if ((yield* session.availability(id)).available) wanted.add(id);
      }
      const result = yield* Effect.tryPromise(() => registerTools(host, wanted, registered, toolFor, { signals: [withdrawal.signal, lifetime.signal], noMoreRegistrations: withdrawal.signal })).pipe(Effect.result);
      if (result._tag === "Failure") return yield* Effect.fail(registrationFailure(result.failure.cause));
    });

    const updates = yield* Effect.forever(
      Effect.gen(function* () {
        yield* Queue.take(requests);
        yield* SubscriptionRef.set(status, { phase: "reconciling", message: null });
        const result = yield* Effect.result(pass);
        const next: Status =
          result._tag === "Success" ? { phase: "ready", message: null } : { phase: "failed", message: result.failure };
        yield* SubscriptionRef.set(status, next);
      }),
    ).pipe(Effect.forkIn(scope));

    const follower = yield* subscribeThenRead(session.changes, Queue.offer(requests, undefined), scope);

    const disposed = SubscriptionRef.set(status, { phase: "disposed", message: null });

    yield* Scope.addFinalizer(
      scope,
      Effect.gen(function* () {
        yield* SubscriptionRef.set(status, { phase: "closing", message: null });
        lifetime.abort();
        registered.clear();
        yield* Effect.promise(() => Promise.allSettled(calls));
        yield* disposed;
      }),
    );

    const remove = yield* Effect.cached(
      Effect.gen(function* () {
        if (lifetime.signal.aborted) return;
        withdrawal.abort();
        registered.clear();
        yield* Fiber.interruptAll([updates, follower]);
        if (calls.size === 0) return yield* disposed;
        yield* SubscriptionRef.set(status, { phase: "closing", message: null });
        yield* Effect.promise(() => Promise.allSettled(calls)).pipe(Effect.andThen(disposed), Effect.forkIn(scope));
      }).pipe(Effect.uninterruptible),
    );

    return Option.some<Installation>({ status, retry: Queue.offer(requests, undefined).pipe(Effect.asVoid), remove });
  });

const subscribeThenRead = <A, X>(changes: Stream.Stream<A>, read: Effect.Effect<X>, scope: Scope.Scope): Effect.Effect<Fiber.Fiber<void>> =>
  Effect.gen(function* () {
    const follower = yield* changes.pipe(
      Stream.runForEach(() => read),
      Effect.forkIn(scope, { startImmediately: true }),
    );
    yield* read;
    return follower;
  });
