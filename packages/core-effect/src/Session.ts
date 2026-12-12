import * as Verdict from "./Verdict.ts";
import { sessionCatalog } from "@acid-cat/shared-ts/catalog";
import { authorization } from "@acid-cat/shared-ts/access";
import { createSessionAttachmentRegistry, DEFAULT_ATTACHMENT_OWNER, memoryAttachmentStore } from "@acid-cat/shared-ts/attachments";
import type { AttachmentStore, CallAttachments, ClientAttachments } from "@acid-cat/shared-ts/attachments";
import { derivedFrom, isServedFrom } from "@acid-cat/shared-ts/forward";
import { isRetryableObserveFailure, OBSERVE_RETRY_BASE_MS, OBSERVE_RETRY_MAX_MS } from "@acid-cat/shared-ts/http-client";
import { AVAILABLE, callFailure, inputPropertyAudienceFailure, MISSING_CAPABILITY_MESSAGE, normalizeCallFailure, occurrenceOf, sameAvailability, unavailable } from "@acid-cat/spec-ts";
import type { Availability, CallFailure, CapabilityUpdate, CatalogDocument, Emitted, Occurrence, Outcome, Resume } from "@acid-cat/spec-ts";
import { Cause, Context, Data, Deferred, Effect, Exit, Fiber, FiberSet, Option, Queue, Ref, Result, Schema, Scope, Stream, SubscriptionRef } from "effect";

import * as App from "./App.ts";
import * as Capability from "./Capability.ts";
import * as Event from "./Event.ts";
import { changesAfter, readable } from "./internal/changes.ts";
import { describe } from "./internal/issues.ts";
import { AnyObject } from "./internal/schemas.ts";
import type { Listed, Shape } from "./Provider.ts";
import { resumeIssue } from "./internal/resume.ts";
import { register } from "./internal/served.ts";
import type { ObservedLifecycle } from "./internal/served.ts";

/**
 * The target of the session that runs the effect (spec/invocation.md#sessions). The work of a capability, its
 * availability and its state, and the provider of an event read it with `yield* Session.Target`. Each session provides
 * it, so it is not in the services that an application needs. Outside a session, its value is the empty string.
 */
export const Target: Context.Reference<string> = Context.Reference<string>("@acid-cat/core-effect/Session/Target", { defaultValue: () => "" });

/**
 * The application of the session that runs the effect, with the services of the session. The services that the effect
 * provides around it replace the services of the session. Outside a session, it is an application with no targets.
 */
export const Application: Context.Reference<App.App> = Context.Reference<App.App>("@acid-cat/core-effect/Session/Application", {
  defaultValue: () => ({ targets: {}, capabilities: [] }),
});

export { AttachmentError, memoryAttachmentStore, streamWithLimits } from "@acid-cat/shared-ts/attachments";
export type {
  Attachment,
  AttachmentErrorCode,
  AttachmentMeta,
  AttachmentPutInput,
  AttachmentStore,
  CallAttachments,
  ClientAttachments,
  StorePutInput,
} from "@acid-cat/shared-ts/attachments";

export const Attachments: Context.Reference<CallAttachments> = Context.Reference<CallAttachments>("@acid-cat/core-effect/Session/Attachments", {
  defaultValue: () => createSessionAttachmentRegistry(memoryAttachmentStore(), DEFAULT_ATTACHMENT_OWNER).call,
});

const Cancellation = Context.Reference<Effect.Effect<void>>("@acid-cat/core-effect/Session/Cancellation", { defaultValue: () => Effect.never });

/**
 * Ends when the call that runs the effect is cancelled, or when its session closes. The `run` of a capability with
 * `finishAfterCancel` waits for it, stops its work, and ends the call with its own outcome. Elsewhere, it never ends.
 */
export const cancelled: Effect.Effect<void> = Effect.flatten(Cancellation);

// Effect ends an interrupted fiber as interrupted, so only the wait stops at an interrupt of the caller: then the caller
// stops the fiber, waits for its end, and still gets its exit.
const awaitAfterStop = <A, E>(fiber: Fiber.Fiber<A, E>, stop: Effect.Effect<unknown>) =>
  Effect.uninterruptible(Effect.interruptible(Fiber.await(fiber)).pipe(Effect.catchCause(() => Effect.andThen(stop, Fiber.await(fiber)))));

export class CallFailed extends Data.TaggedError("CallFailed")<CallFailure> {}

export interface Executable<Input, Value, Failure, R> {
  readonly id: string;
  readonly run: (input: Input) => Effect.Effect<Value, Failure | CallFailed, R>;
}

export interface Preparable<Value, Failure, R> {
  readonly id: string;
  readonly prepare: (input: unknown) => Effect.Effect<Effect.Effect<Value, Failure | CallFailed, R>, string>;
}

export interface Followable<Input, Payload, R> {
  readonly id: string;
  readonly open: (input: Input) => Effect.Effect<Event.Opener<Payload, R>, string>;
}

export type SubscribeOptions = Resume;

/**
 * A subscription that started: the stream of its occurrences. Run it one time. The stream ends when the provider has
 * no more occurrences, or when the session closes. It fails with the call failure `internal` when the provider fails,
 * or gives a payload that does not agree with the payload schema. Interrupt it, or close the scope of the
 * subscription, to cancel the subscription.
 */
export type Subscription<Payload> = Stream.Stream<Occurrence<Payload>, CallFailed>;

export interface Options {
  readonly target: string;
  /**
   * The number of occurrences of one subscription that the session keeps for a client that reads slower than the
   * provider gives them. When the limit is full, the session removes the oldest occurrence, and the next occurrence
   * that the client reads has `truncated: true` (spec/events.md#slow-clients). The default is 1024.
   */
  readonly eventBuffer?: number | undefined;
  /** Pluggable streaming attachment store. Defaults to an in-memory store for this session. */
  readonly attachments?: AttachmentStore | undefined;
  /** Owner identifier for attachment isolation. Defaults to a fresh unique session id. */
  readonly attachmentOwner?: string | undefined;
  /** Release unretained client-registered attachments when this session closes. Defaults to `true`. */
  readonly releaseAttachmentsOnClose?: boolean | undefined;
}

export const DEFAULT_EVENT_BUFFER = 1024;

export interface Session<R = never> extends Shape {
  readonly target: string;
  /**
   * The catalog of the target (spec/catalog.md#the-catalog-of-a-target). Surfaces take names, descriptions and schemas from it. The
   * session writes it when it is first read.
   */
  readonly catalog: CatalogDocument;
  /** Session-scoped attachment operations (spec/extensions/attachments.md). */
  readonly attachments: ClientAttachments;
  readonly availability: (id: string) => Effect.Effect<Availability>;
  /**
   * The availability of each capability of the target. A forwarded capability has the availability that its provider
   * gives: a capability that the provider does not serve is not in the list, and a call failure of the provider makes
   * each capability that the session forwards to it unavailable, with the message of the call failure.
   */
  readonly capabilities: Effect.Effect<ReadonlyArray<Listed>>;
  /**
   * An event each time the availability of a capability changes, after the stream starts. The stream follows the
   * availability refs only while it runs.
   */
  readonly changes: Stream.Stream<void>;
  /**
   * The state of a capability (spec/invocation.md#state), in its JSON form: the current value, then each change.
   * The stream follows the state ref only while it runs. It is empty for a capability with no state, or outside the
   * target.
   */
  readonly state: (id: string) => Stream.Stream<unknown>;
  /** Read the current state of a capability in its JSON form. */
  readonly readState: (id: string) => Effect.Effect<unknown, CallFailed>;
  readonly observe: Effect.Effect<Stream.Stream<CapabilityUpdate, CallFailed>, CallFailed, Scope.Scope>;
  /** A call with an input that is not trusted. The outcome is in its JSON form. This effect never fails. */
  readonly invoke: (id: string, input: unknown) => Effect.Effect<Outcome<unknown, unknown>>;
  /**
   * A typed call from Effect code, with an input that is not trusted. The input schema of the capability decodes the
   * input, so the value and the failure have the types of the capability. Accepts a local capability, a forwarded
   * capability, or the declaration that the session forwarded from. An input that does not decode fails as the call
   * failure `invalid-input`. Any other object, also one with the same id, fails as `unknown-capability`. Failures and
   * call failures are in the error channel.
   */
  readonly call: <
    Input extends Capability.AnySchema = Schema.Codec<{}, never>,
    Output extends Capability.AnySchema = typeof Schema.Null,
    Failure extends Capability.AnySchema = typeof Schema.Never,
    State extends Capability.AnySchema = typeof Schema.Never,
  >(
    capability: Capability.Target<Input, Output, Failure, R, State>,
    input: unknown,
  ) => Effect.Effect<Output["Type"], Failure["Type"] | CallFailed>;
  readonly callOutcome: <
    Input extends Capability.AnySchema = Schema.Codec<{}, never>,
    Output extends Capability.AnySchema = typeof Schema.Null,
    Failure extends Capability.AnySchema = typeof Schema.Never,
    State extends Capability.AnySchema = typeof Schema.Never,
  >(
    capability: Capability.Target<Input, Output, Failure, R, State>,
    input: unknown,
  ) => Effect.Effect<Outcome<Output["Type"], Failure["Type"]>>;
  /** A typed call, as `call`, with an input that is already decoded. */
  readonly execute: <
    Input extends Capability.AnySchema = Schema.Codec<{}, never>,
    Output extends Capability.AnySchema = typeof Schema.Null,
    Failure extends Capability.AnySchema = typeof Schema.Never,
    State extends Capability.AnySchema = typeof Schema.Never,
  >(
    capability: Capability.Target<Input, Output, Failure, R, State>,
    input: NoInfer<Input["Type"]>,
  ) => Effect.Effect<Output["Type"], Failure["Type"] | CallFailed>;
  /** A typed call, as `execute`, whose outcome holds the value, the failure or the call failure. This effect never fails. */
  readonly outcome: <
    Input extends Capability.AnySchema = Schema.Codec<{}, never>,
    Output extends Capability.AnySchema = typeof Schema.Null,
    Failure extends Capability.AnySchema = typeof Schema.Never,
    State extends Capability.AnySchema = typeof Schema.Never,
  >(
    capability: Capability.Target<Input, Output, Failure, R, State>,
    input: NoInfer<Input["Type"]>,
  ) => Effect.Effect<Outcome<Output["Type"], Failure["Type"]>>;
  /**
   * Subscribe to an event with an input that is not trusted. Each `data` is in its JSON form. The effect succeeds when
   * the subscription has started. It fails with a call failure before the first occurrence: `cancelled` when the
   * session is closing, `unknown-capability` when the event is not in the target, and `invalid-input` when the input
   * does not decode or `maxAgeMs` is not an integer that is 0 or more. The scope is the lifetime of the subscription:
   * when it closes, the subscription is cancelled.
   */
  readonly subscribe: (id: string, input: unknown, options?: SubscribeOptions) => Effect.Effect<Subscription<unknown>, CallFailed, Scope.Scope>;
  /**
   * A typed subscription from Effect code, with an input that is already decoded. Each `data` is a copy, with the type
   * of the payload schema. Accepts a local event, a forwarded event, or the declaration that the session forwarded
   * from. Any other object, also one with the same id, fails as `unknown-capability`. See `subscribe`.
   */
  readonly follow: <
    Input extends Capability.AnySchema = Schema.Codec<{}, never>,
    Payload extends Capability.AnySchema = typeof Event.EmptyPayload,
  >(
    event: Event.Target<Input, Payload, R>,
    input: NoInfer<Input["Type"]>,
    options?: SubscribeOptions,
  ) => Effect.Effect<Subscription<Payload["Type"]>, CallFailed, Scope.Scope>;
}

interface Served<R> {
  readonly capability: Capability.Any<R>;
  readonly availability: SubscriptionRef.SubscriptionRef<Availability> | undefined;
  readonly state: { readonly value: Capability.Readable<unknown>; readonly schema: Capability.AnySchema } | undefined;
  readonly forwardedObserver: ForwardedObserver | undefined;
  readonly forwardedState: SubscriptionRef.SubscriptionRef<Option.Option<unknown>> | undefined;
}

interface ForwardedObserver {
  readonly registerAvailability: (id: string) => Effect.Effect<SubscriptionRef.SubscriptionRef<Availability>>;
  readonly registerState: (id: string) => Effect.Effect<SubscriptionRef.SubscriptionRef<Option.Option<unknown>>>;
  readonly lifecycle: ObservedLifecycle;
  readonly stop: Effect.Effect<void>;
}

const makeForwardedObserver = (
  provider: Shape,
  running: FiberSet.FiberSet<unknown, unknown>,
  closed: Ref.Ref<boolean>,
): ForwardedObserver => {
  const availabilityRefs = new Map<string, SubscriptionRef.SubscriptionRef<Availability>>();
  const stateRefs = new Map<string, SubscriptionRef.SubscriptionRef<Option.Option<unknown>>>();
  let subscribers = 0;
  let active: Fiber.Fiber<unknown, unknown> | undefined;

  const apply = (update: CapabilityUpdate): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (update.type === "availability") {
        const byId = new Map<string, Availability>();
        for (const item of update.capabilities) {
          byId.set(item.id, item.available ? AVAILABLE : unavailable(item.reason));
        }
        for (const [id, ref] of availabilityRefs) {
          const next = byId.get(id) ?? unavailable(MISSING_CAPABILITY_MESSAGE);
          const previous = yield* SubscriptionRef.get(ref);
          if (!sameAvailability(previous, next)) yield* SubscriptionRef.set(ref, next);
        }
        return;
      }
      const stateRef = stateRefs.get(update.id);
      if (stateRef !== undefined) yield* SubscriptionRef.set(stateRef, Option.some(update.value));
    });

  const runLoop = Effect.gen(function* () {
    const observe = provider.observe;
    if (observe === undefined) return;
    let backoffMs = OBSERVE_RETRY_BASE_MS;
    while (!(yield* Ref.get(closed))) {
      const outcome = yield* Effect.result(
        Effect.scoped(
          Effect.flatMap(observe, (stream) =>
            Stream.runForEach(stream, (update) =>
              Effect.andThen(
                Effect.sync(() => {
                  backoffMs = OBSERVE_RETRY_BASE_MS;
                }),
                apply(update),
              ),
            ),
          ),
        ),
      );
      if (outcome._tag === "Success") return;
      if (!isRetryableObserveFailure(outcome.failure)) return;
      if (yield* Ref.get(closed)) return;
      yield* Effect.sleep(backoffMs);
      backoffMs = Math.min(OBSERVE_RETRY_MAX_MS, backoffMs * 2);
    }
  });

  const stop = Effect.suspend(() => {
    const current = active;
    active = undefined;
    return current === undefined ? Effect.void : Fiber.interrupt(current);
  });

  const retain = Effect.gen(function* () {
    subscribers += 1;
    if (subscribers === 1 && !(yield* Ref.get(closed))) {
      active = yield* FiberSet.run(running, runLoop);
    }
  });

  const release = Effect.suspend(() => {
    subscribers = Math.max(0, subscribers - 1);
    return subscribers === 0 ? stop : Effect.void;
  });

  return {
    registerAvailability: (id) =>
      Effect.gen(function* () {
        const existing = availabilityRefs.get(id);
        if (existing !== undefined) return existing;
        const created = yield* SubscriptionRef.make<Availability>(AVAILABLE);
        availabilityRefs.set(id, created);
        return created;
      }),
    registerState: (id) =>
      Effect.gen(function* () {
        const existing = stateRefs.get(id);
        if (existing !== undefined) return existing;
        const created = yield* SubscriptionRef.make<Option.Option<unknown>>(Option.none());
        stateRefs.set(id, created);
        return created;
      }),
    lifecycle: { retain, release },
    stop,
  };
};

/**
 * Open a session for a target. The session gets the availability and state refs of the capabilities in the target one
 * time, and starts no fiber. The session closes with its scope.
 */
export const make = <R>(app: App.App<R>, options: Options): Effect.Effect<Session<R>, never, R | Scope.Scope> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<R>();
    const authorize = authorization(app, context);
    const attachmentRegistry = createSessionAttachmentRegistry(
      options.attachments ?? memoryAttachmentStore(),
      options.attachmentOwner ?? newEventId(),
      { releaseOnClose: options.releaseAttachmentsOnClose },
    );
    let services: Context.Context<R> | undefined;
    const sessionServices = () => services ??= context.pipe(
      Context.add(Application, withServices(app, context)),
      Context.add(Attachments, attachmentRegistry.call),
      Context.add(Target, options.target),
    );
    const inSession = <A, E>(effect: Effect.Effect<A, E, R>) =>
      Effect.provideContext(effect, Exit.isExit(effect) ? context : sessionServices());
    const scope = yield* Effect.scope;
    const running = yield* FiberSet.make<unknown, unknown>();
    const closed = yield* Ref.make(false);
    const finishing = new Map<Fiber.Fiber<unknown, unknown>, Deferred.Deferred<void>>();
    yield* Scope.addFinalizer(
      scope,
      Effect.gen(function* () {
        yield* Ref.set(closed, true);
        for (const cancel of finishing.values()) yield* Deferred.succeed(cancel, undefined);
        yield* Fiber.awaitAll(finishing.keys());
        if (attachmentRegistry.hasPendingReleases()) yield* Effect.promise(() => attachmentRegistry.close());
      }),
    );

    const observers = new Map<Shape, ForwardedObserver>();
    const observerFor = (provider: Shape): ForwardedObserver | undefined => {
      if (provider.observe === undefined) return undefined;
      let observer = observers.get(provider);
      if (observer === undefined) {
        observer = makeForwardedObserver(provider, running, closed);
        observers.set(provider, observer);
      }
      return observer;
    };

    const served = new Map<string, Served<R>>();
    for (const capability of app.capabilities) {
      if (!capability.audience.includes(options.target)) continue;
      if (served.has(capability.id)) throw new Error(`The capability ${capability.id} is declared two times.`);
      if (capability.forwardedTo !== undefined) {
        const provider = yield* inSession(capability.forwardedTo);
        const observer = observerFor(provider);
        const availability = observer === undefined ? undefined : yield* observer.registerAvailability(capability.id);
        const forwardedState =
          observer === undefined || capability.state === undefined ? undefined : yield* observer.registerState(capability.id);
        served.set(capability.id, { capability, availability, state: undefined, forwardedObserver: observer, forwardedState });
        continue;
      }
      const availability = capability.availability === undefined ? undefined : yield* inSession(capability.availability);
      const stateValue = capability.pipeline.state === undefined ? undefined : yield* inSession(capability.pipeline.state);
      const state = stateValue === undefined || capability.state === undefined ? undefined : { value: stateValue, schema: capability.state.schema };
      served.set(capability.id, { capability, availability, state, forwardedObserver: undefined, forwardedState: undefined });
    }

    const events = new Map<string, Event.Any<R>>();
    for (const event of app.events ?? []) {
      if (!event.audience.includes(options.target)) continue;
      if (events.has(event.id)) throw new Error(`The event ${event.id} is declared two times.`);
      events.set(event.id, event);
    }
    const capacity = Math.max(1, options.eventBuffer ?? DEFAULT_EVENT_BUFFER);

    const stateOf = (id: string): Stream.Stream<unknown> => {
      const entry = served.get(id);
      if (entry === undefined || authorize(entry.capability.access) !== undefined) return Stream.empty;
      if (entry.state !== undefined) {
        const encodeState = Schema.encodeUnknownEffect(entry.state.schema);
        return entry.state.value.changes.pipe(Stream.mapEffect((value) => Effect.orDie(encodeState(value))));
      }
      if (entry.forwardedState !== undefined && entry.forwardedObserver !== undefined) {
        const { forwardedState, forwardedObserver } = entry;
        return Stream.unwrap(
          Effect.acquireRelease(forwardedObserver.lifecycle.retain, () => forwardedObserver.lifecycle.release).pipe(
            Effect.as(
              SubscriptionRef.changes(forwardedState).pipe(
                Stream.filterMap((each) => (Option.isSome(each) ? Result.succeed(structuredClone(each.value)) : Result.failVoid)),
              ),
            ),
          ),
        );
      }
      return Stream.empty;
    };

    const readState = (id: string): Effect.Effect<unknown, CallFailed> =>
      Effect.gen(function* () {
        if (yield* Ref.get(closed)) return yield* new CallFailed(callFailure("cancelled", "The session is closed."));
        const entry = served.get(id);
        if (entry === undefined) return yield* new CallFailed(unknown(id));
        const denied = authorize(entry.capability.access);
        if (denied !== undefined) return yield* new CallFailed(denied);
        if (entry.capability.forwardedTo !== undefined) {
          if (entry.capability.state === undefined) return yield* new CallFailed(callFailure("unknown-capability", `There is no state for capability ${id}.`));
          const provider = yield* inSession(entry.capability.forwardedTo);
          if (provider.readState === undefined) return yield* new CallFailed(callFailure("unknown-capability", `There is no state for capability ${id}.`));
          return yield* provider.readState(id);
        }
        const localState = entry.state;
        if (localState === undefined) return yield* new CallFailed(callFailure("unknown-capability", `There is no state for capability ${id}.`));
        const encodeState = Schema.encodeUnknownEffect(localState.schema);
        return yield* Effect.suspend(() => encodeState(localState.value.get())).pipe(
          Effect.catchCause(() => Effect.fail(new CallFailed(callFailure("internal", "The capability failed.")))),
        );
      });

    const unknown = (id: string) => callFailure("unknown-capability", `There is no capability ${id}.`);

    const availabilityOf = (id: string): Effect.Effect<Availability> => {
      const entry = served.get(id);
      if (entry === undefined) return Effect.succeed({ available: false, reason: unknown(id).message });
      const denied = authorize(entry.capability.access);
      if (denied !== undefined) return Effect.succeed(unavailable(denied.message));
      return entry.availability === undefined ? Effect.succeed(AVAILABLE) : SubscriptionRef.get(entry.availability);
    };

    const call = <A, E>(program: Effect.Effect<A | Verdict.Negative<A>, E | CallFailed, R>, finishAfterCancel: boolean | undefined) =>
      Effect.gen(function* () {
        const cancel = yield* Deferred.make<void>();
        const settled = program.pipe(
          Effect.map((value): Outcome<A, E> => value instanceof Verdict.Negative ? { ok: true, value: value.value, verdict: "negative" } : { ok: true, value }),
          Effect.catchIf(isCallFailed, (failed) => Effect.succeed<Outcome<A, E>>(normalizeCallFailure(failed))),
          Effect.provideService(Cancellation, Deferred.await(cancel)),
        );
        const fiber = yield* FiberSet.run(running, inSession(settled));
        if (finishAfterCancel === true) finishing.set(fiber, cancel);
        const stop = finishAfterCancel === true ? Deferred.succeed(cancel, undefined) : Fiber.interrupt(fiber);
        const exit = yield* awaitAfterStop(fiber, stop);
        finishing.delete(fiber);
        if (Exit.isSuccess(exit)) return exit.value;
        const failure = Cause.findErrorOption(exit.cause);
        if (failure._tag === "Some") return { ok: false as const, error: failure.value };
        if (Cause.hasInterruptsOnly(exit.cause)) return callFailure("cancelled", "The call was cancelled.");
        yield* Effect.logError("A capability failed with a defect", Cause.pretty(exit.cause));
        return callFailure("internal", "The capability failed.");
      });

    const admit = (id: string, input: unknown, object?: { readonly id: string }) =>
      Effect.gen(function* () {
        if (yield* Ref.get(closed)) return callFailure("cancelled", "The session is closed.");
        const entry = served.get(id);
        if (entry === undefined || (object !== undefined && !isServedFrom(entry.capability, object))) return unknown(id);
        const denied = authorize(entry.capability.access, id);
        if (denied !== undefined) return denied;
        if (entry.capability.forwardedTo === undefined) {
          const current = yield* availabilityOf(id);
          if (!current.available) return callFailure("unavailable", current.reason);
        }
        const refusal = inputPropertyAudienceFailure(entry.capability.inputPropertyAudience, options.target, input);
        if (refusal !== undefined) return refusal;
        return entry.capability;
      });

    const throughPipeline = (
      id: string,
      input: unknown,
      use: (pipeline: Capability.Pipeline<R>) => Effect.Effect<unknown, Capability.PipelineError, R>,
    ): Effect.Effect<Outcome<unknown, unknown>> =>
      Effect.gen(function* () {
        const admitted = yield* admit(id, input);
        if ("kind" in admitted) return admitted;
        const outcome = yield* call(use(admitted.pipeline), admitted.finishAfterCancel);
        if ("kind" in outcome) return outcome;
        if (outcome.ok) return outcome;
        switch (outcome.error._tag) {
          case "InvalidInput":
            return callFailure("invalid-input", outcome.error.message);
          case "Failure":
            return { ok: false as const, error: outcome.error.error };
          case "CallFailed":
            return outcome.error.failure;
          case "Disagrees":
            return callFailure("internal", "The capability returned a value that does not agree with its schema.");
        }
      });

    const invoke = (id: string, input: unknown): Effect.Effect<Outcome<unknown, unknown>> =>
      throughPipeline(id, input, (pipeline) => pipeline.invoke(input));

    const perform = <A, E>(
      capability: { readonly id: string },
      input: unknown,
      prepare: (admitted: Capability.Any<R>) => Effect.Effect<Effect.Effect<A, E | CallFailed, R>, string>,
    ) =>
      Effect.gen(function* () {
        const admitted = yield* admit(capability.id, input, capability);
        if ("kind" in admitted) return admitted;
        const program = yield* Effect.interruptible(Effect.result(prepare(admitted)));
        if (program._tag === "Failure") return callFailure("invalid-input", program.failure);
        return yield* call(program.success, admitted.finishAfterCancel);
      });

    const invokeForwarded = (
      capability: Capability.Forwarded,
      source: Effect.Effect<Shape, never, R>,
      wireInput: unknown,
    ): Effect.Effect<unknown, unknown, R> =>
      Effect.gen(function* () {
        const remote = yield* (yield* source).invoke(capability.id, capability.input === undefined ? {} : wireInput);
        if ("kind" in remote) return yield* new CallFailed(remote);
        if (remote.ok) {
          const value = yield* decodeForwardedOutput(capability.output, remote.value);
          return remote.verdict === "negative" ? Verdict.negative(value) : value;
        }
        return yield* decodeForwardedFailure(capability.failures, remote.error);
      });

    function outcome<
      Input extends Capability.AnySchema = Schema.Codec<{}, never>,
      Output extends Capability.AnySchema = typeof Schema.Null,
      Failure extends Capability.AnySchema = typeof Schema.Never,
      State extends Capability.AnySchema = typeof Schema.Never,
    >(
      capability: Capability.Target<Input, Output, Failure, R, State>,
      input: NoInfer<Input["Type"]>,
    ): Effect.Effect<Outcome<Output["Type"], Failure["Type"]>>;
    function outcome<Input extends Capability.AnySchema>(
      capability: Capability.Forwarded & {
        readonly input?: Input | undefined;
        readonly run?: ((input: Input["Type"]) => Effect.Effect<unknown, unknown, R>) | undefined;
      },
      input: Input["Type"],
    ): Effect.Effect<Outcome<unknown, unknown>> {
      return perform(capability, input, (admitted) => {
        if (admitted.forwardedTo !== undefined) {
          const source = admitted.forwardedTo;
          return Effect.map(encodeForwardedInput(capability.input, input), (wire) => invokeForwarded(capability, source, wire));
        }
        const run = capability.run;
        if (run === undefined) return Effect.succeed(Effect.fail(new CallFailed(callFailure("internal", "The capability has no provider."))));
        return Effect.succeed(Effect.suspend(() => run(input)));
      });
    }

    const execute: Session<R>["execute"] = (capability, input) => lift(outcome(capability, input));

    function callOutcome<
      Input extends Capability.AnySchema = Schema.Codec<{}, never>,
      Output extends Capability.AnySchema = typeof Schema.Null,
      Failure extends Capability.AnySchema = typeof Schema.Never,
      State extends Capability.AnySchema = typeof Schema.Never,
    >(
      capability: Capability.Target<Input, Output, Failure, R, State>,
      input: unknown,
    ): Effect.Effect<Outcome<Output["Type"], Failure["Type"]>>;
    function callOutcome(
      capability: Capability.Forwarded & { readonly prepare?: ((input: unknown) => Effect.Effect<Effect.Effect<unknown, unknown, R>, string>) | undefined },
      input: unknown,
    ): Effect.Effect<Outcome<unknown, unknown>> {
      return perform(capability, input, (admitted) => {
        if (admitted.forwardedTo !== undefined) {
          const source = admitted.forwardedTo;
          const validated = Schema.decodeUnknownEffect(capability.input ?? AnyObject)(input).pipe(Effect.mapError((error) => describe(error.issue)));
          return Effect.as(validated, invokeForwarded(capability, source, input));
        }
        const prepare = capability.prepare;
        if (prepare === undefined) return Effect.succeed(Effect.fail(new CallFailed(callFailure("internal", "The capability has no provider."))));
        return prepare(input);
      });
    }

    const start = <P>(
      id: string,
      object: { readonly id: string } | undefined,
      open: (event: Event.Any<R>) => Effect.Effect<Event.Opener<P, R>, string>,
      resume: SubscribeOptions = {},
    ): Effect.Effect<Subscription<P>, CallFailed, Scope.Scope> =>
      Effect.gen(function* () {
        if (yield* Ref.get(closed)) return yield* new CallFailed(callFailure("cancelled", "The session is closed."));
        const event = events.get(id);
        if (event === undefined || (object !== undefined && !isServedFrom(event, object))) {
          return yield* new CallFailed(callFailure("unknown-capability", `There is no event ${id}.`));
        }
        const denied = authorize(event.access, id);
        if (denied !== undefined) return yield* new CallFailed(denied);
        const issue = resumeIssue(resume);
        if (issue !== undefined) return yield* new CallFailed(callFailure("invalid-input", issue));
        const opener = yield* Effect.mapError(open(event), (message) => new CallFailed(callFailure("invalid-input", message)));
        const where: Resume = {
          ...(resume.cursor === undefined ? {} : { cursor: resume.cursor }),
          ...(resume.maxAgeMs === undefined ? {} : { maxAgeMs: resume.maxAgeMs }),
        };
        const buffer = yield* truncatingBuffer<P>(capacity);
        const subscriptionScope = yield* Effect.scope;
        const opening = yield* FiberSet.run(running, inSession(Scope.provide(Effect.suspend(() => opener(where)), subscriptionScope)));
        const opened = yield* Fiber.await(opening).pipe(Effect.onInterrupt(() => Fiber.interrupt(opening)));
        if (Exit.isFailure(opened) && Cause.hasInterruptsOnly(opened.cause)) {
          return yield* new CallFailed(callFailure("cancelled", "The subscription was cancelled."));
        }
        const stream: Stream.Stream<Emitted<P>, Event.PayloadDisagrees | CallFailed, R> = yield* Exit.match(opened, {
          onSuccess: Effect.succeed,
          onFailure: (cause) => Effect.catchDefect(Effect.failCause(cause), (defect) => Effect.succeed(Stream.die(defect))),
        });
        const provider = stream.pipe(
          Stream.runForEach((emitted) => Effect.sync(() => buffer.offer(occurrenceOf(id, emitted, newEventId, () => new Date())))),
          Effect.exit,
          Effect.flatMap((exit) => {
            if (Exit.isSuccess(exit) || Cause.hasInterruptsOnly(exit.cause)) return buffer.end;
            const error = Cause.findErrorOption(exit.cause);
            if (error._tag === "Some" && error.value instanceof CallFailed) {
              return buffer.fail(new CallFailed(callFailure("internal", error.value.message)));
            }
            const disagrees = error._tag === "Some";
            return Effect.logError(disagrees ? "An event gave a payload that does not agree with its schema" : "An event failed with a defect", Cause.pretty(exit.cause)).pipe(
              Effect.andThen(buffer.fail(new CallFailed(callFailure("internal", disagrees ? "The event gave a payload that does not agree with its schema." : "The event failed.")))),
            );
          }),
          Effect.onInterrupt(() => buffer.end),
        );
        const fiber = yield* FiberSet.run(running, inSession(provider));
        yield* Effect.addFinalizer(() => Fiber.interrupt(fiber));
        return buffer.occurrences;
      });

    const subscribe: Session<R>["subscribe"] = (id, input, resume) => start(id, undefined, (event) => event.pipeline.prepare(input), resume);

    const capabilities: Effect.Effect<ReadonlyArray<Listed>> = Effect.gen(function* () {
      const asked = new Map<Shape, Effect.Effect<ReadonlyArray<Listed>, CallFailed>>();
      const listed: Listed[] = [];
      for (const [id, { capability }] of served) {
        if (capability.forwardedTo === undefined || authorize(capability.access) !== undefined) {
          listed.push({ id, ...(yield* availabilityOf(id)) });
          continue;
        }
        const provider = yield* inSession(capability.forwardedTo);
        const answer = asked.get(provider) ?? (yield* Effect.cached(provider.capabilities));
        asked.set(provider, answer);
        const forwarded = yield* Effect.match(answer, {
          onFailure: (failure): Availability | undefined => unavailable(failure.message),
          onSuccess: (served) => served.find((each) => each.id === id),
        });
        if (forwarded !== undefined) listed.push({ ...forwarded, id });
      }
      return listed;
    });
    function follow<
      Input extends Capability.AnySchema = Schema.Codec<{}, never>,
      Payload extends Capability.AnySchema = typeof Event.EmptyPayload,
    >(
      event: Event.Target<Input, Payload, R>,
      input: NoInfer<Input["Type"]>,
      resume?: SubscribeOptions,
    ): Effect.Effect<Subscription<Payload["Type"]>, CallFailed, Scope.Scope>;
    function follow<Input extends Capability.AnySchema>(
      event: Event.Forwarded & {
        readonly input?: Input | undefined;
        readonly open?: ((input: Input["Type"]) => Effect.Effect<Event.Opener<unknown, R>, string>) | undefined;
      },
      input: Input["Type"],
      resume?: SubscribeOptions,
    ): Effect.Effect<Subscription<unknown>, CallFailed, Scope.Scope> {
      return start(
        event.id,
        event,
        (servedEvent) => {
          if (servedEvent.forwardedTo !== undefined) {
            const source = servedEvent.forwardedTo;
            return Effect.map(encodeForwardedInput(event.input, input), (wire): Event.Opener<unknown, R> => (where) =>
              Effect.flatMap(source, (provider) => provider.subscribe(event.id, event.input === undefined ? {} : wire, where)).pipe(
                Effect.map((stream) =>
                  stream.pipe(Stream.mapEffect((emitted) => Effect.map(Event.decodePayload(event.payload, emitted.data), (data) => ({ ...emitted, data })))),
                ),
              ),
            );
          }
          if (event.open === undefined) return Effect.fail("The event has no provider.");
          return event.open(input);
        },
        resume,
      );
    }

    const observerList = [...observers.values()];
    const retainAllObservers = Effect.forEach(observerList, (observer) => observer.lifecycle.retain, { discard: true });
    const releaseAllObservers = Effect.forEach(observerList, (observer) => observer.lifecycle.release, { discard: true });

    const availabilityRefs = [...served.values()].flatMap(({ availability }) => (availability === undefined ? [] : [readable(availability)]));
    const mergedAvailabilityChanges = Stream.suspend(() =>
      Stream.mergeAll(
        availabilityRefs.map((ref) => changesAfter(ref, ref.get())),
        { concurrency: "unbounded" },
      ),
    ).pipe(Stream.as(undefined));
    const changes =
      observerList.length === 0
        ? mergedAvailabilityChanges
        : Stream.unwrap(Effect.acquireRelease(retainAllObservers, () => releaseAllObservers).pipe(Effect.as(mergedAvailabilityChanges)));

    const observe: Effect.Effect<Stream.Stream<CapabilityUpdate, CallFailed>, CallFailed, Scope.Scope> = Effect.gen(function* () {
      if (yield* Ref.get(closed)) return yield* new CallFailed(callFailure("cancelled", "The session is closed."));
      const observeScope = yield* Effect.scope;
      const queue = yield* Queue.unbounded<CapabilityUpdate, CallFailed | Cause.Done>();
      let lastAvailability = "";
      const lastState = new Map<string, string>();
      const pushAvailability = Effect.gen(function* () {
        const listed: Listed[] = [];
        for (const id of served.keys()) {
          listed.push({ id, ...(yield* availabilityOf(id)) });
        }
        const serialized = JSON.stringify(listed);
        if (serialized === lastAvailability) return;
        lastAvailability = serialized;
        Queue.offerUnsafe(queue, { type: "availability", capabilities: listed });
      });
      const pushState = (id: string, value: unknown) =>
        Effect.sync(() => {
          if (value === undefined) return;
          const serialized = JSON.stringify(value);
          if (lastState.get(id) === serialized) return;
          lastState.set(id, serialized);
          Queue.offerUnsafe(queue, { type: "state", id, value });
        });
      const endQueue = Queue.end(queue).pipe(Effect.asVoid);
      yield* Scope.addFinalizer(scope, endQueue);
      yield* Scope.addFinalizer(observeScope, endQueue);

      const watchers: Fiber.Fiber<unknown, unknown>[] = [];
      const initialStates: { readonly id: string; readonly value: unknown }[] = [];
      watchers.push(
        yield* changes.pipe(Stream.runForEach(() => pushAvailability), Effect.forkIn(observeScope, { startImmediately: true })),
      );
      for (const [id, entry] of served) {
        if (authorize(entry.capability.access) !== undefined) continue;
        const localState = entry.state;
        if (localState !== undefined) {
          const encodeState = Schema.encodeUnknownEffect(localState.schema);
          const start = localState.value.get();
          watchers.push(
            yield* changesAfter(localState.value, start).pipe(
              Stream.mapEffect((value) => Effect.orDie(encodeState(value))),
              Stream.runForEach((value) => pushState(id, value)),
              Effect.forkIn(observeScope, { startImmediately: true }),
            ),
          );
          const encoded = yield* Effect.result(Effect.suspend(() => encodeState(start)));
          if (encoded._tag === "Success") initialStates.push({ id, value: encoded.success });
        } else if (entry.forwardedState !== undefined && entry.forwardedObserver !== undefined) {
          const { forwardedState, forwardedObserver } = entry;
          const ref = readable(forwardedState);
          const start = ref.get();
          watchers.push(
            yield* Stream.unwrap(
              Effect.acquireRelease(forwardedObserver.lifecycle.retain, () => forwardedObserver.lifecycle.release).pipe(
                Effect.as(changesAfter(ref, start)),
              ),
            ).pipe(
              Stream.runForEach((each) => (Option.isSome(each) ? pushState(id, structuredClone(each.value)) : Effect.void)),
              Effect.forkIn(observeScope, { startImmediately: true }),
            ),
          );
          if (Option.isSome(start)) initialStates.push({ id, value: structuredClone(start.value) });
        }
      }
      yield* pushAvailability;
      for (const { id, value } of initialStates) yield* pushState(id, value);
      yield* Scope.addFinalizer(observeScope, Fiber.interruptAll(watchers));
      return Stream.fromQueue(queue);
    });

    let catalog: CatalogDocument | undefined;

    const session: Session<R> = {
      target: options.target,
      get catalog() {
        return (catalog ??= sessionCatalog(App.document(app), options.target));
      },
      attachments: attachmentRegistry.client,
      availability: availabilityOf,
      capabilities,
      changes,
      state: stateOf,
      readState,
      observe,
      invoke,
      call: (capability, input) => lift(callOutcome(capability, input)),
      callOutcome,
      execute,
      outcome,
      subscribe,
      follow,
    };
    register(session, {
      denied: (id) => authorize(served.get(id)?.capability.access),
      availability: (id) => served.get(id)?.availability,
      availabilityLifecycle: (id) => served.get(id)?.forwardedObserver?.lifecycle,
      state: (id) => served.get(id)?.state?.value,
      forwardedState: (id) => {
        const entry = served.get(id);
        if (entry?.forwardedState === undefined || entry.forwardedObserver === undefined) return undefined;
        return { ref: readable(entry.forwardedState), lifecycle: entry.forwardedObserver.lifecycle };
      },
      execute: (id, input) => throughPipeline(id, input, (pipeline) => pipeline.execute(input)),
      serves: (capability) => isServedFrom(served.get(capability.id)?.capability, capability),
      servesEvent: (event) => isServedFrom(events.get(event.id), event),
    });
    return session;
  });

interface TruncatingBuffer<P> {
  readonly offer: (occurrence: Occurrence<P>) => void;
  readonly end: Effect.Effect<boolean>;
  readonly fail: (failure: CallFailed) => Effect.Effect<boolean>;
  readonly occurrences: Stream.Stream<Occurrence<P>, CallFailed>;
}

const truncatingBuffer = <P>(capacity: number): Effect.Effect<TruncatingBuffer<P>> =>
  Effect.gen(function* () {
    const queue = yield* Queue.sliding<{ readonly sequence: number; readonly occurrence: Occurrence<P> }, CallFailed | Cause.Done>(capacity);
    let offered = 0;
    let delivered = -1;
    return {
      offer: (occurrence) => {
        Queue.offerUnsafe(queue, { sequence: offered++, occurrence });
      },
      end: Queue.end(queue),
      fail: (failure) => Queue.fail(queue, failure),
      occurrences: Stream.fromQueue(queue).pipe(
        Stream.map(({ sequence, occurrence }) => {
          const dropped = sequence !== delivered + 1;
          delivered = sequence;
          return dropped && occurrence.truncated !== true ? { ...occurrence, truncated: true as const } : occurrence;
        }),
      ),
    };
  });

const schemaDisagrees = () => new CallFailed(callFailure("internal", "The capability returned a value that does not agree with its schema."));

function encodeForwardedInput(schema: Capability.AnySchema | undefined, input: unknown): Effect.Effect<unknown, string> {
  return schema === undefined
    ? Schema.decodeUnknownEffect(AnyObject)(input).pipe(Effect.mapError((error) => describe(error.issue)), Effect.as<unknown>({}))
    : Schema.encodeUnknownEffect(schema)(input).pipe(Effect.mapError((error) => describe(error.issue)));
}

function decodeForwardedOutput(schema: Capability.AnySchema | undefined, value: unknown): Effect.Effect<unknown, CallFailed> {
  return Schema.decodeUnknownEffect(schema ?? Schema.Null)(value).pipe(
    Effect.tapError((error) => Effect.logError("A forwarded capability returned a value that does not agree with its schema", error)),
    Effect.mapError(schemaDisagrees),
  );
}

function decodeForwardedFailure(schemas: readonly Capability.AnySchema[] | undefined, error: unknown): Effect.Effect<never, unknown> {
  return Schema.decodeUnknownEffect(Schema.Union(schemas ?? []))(error).pipe(
    Effect.tapError((cause) => Effect.logError("A forwarded capability returned a failure that does not agree with its schema", cause)),
    Effect.matchEffect({
      onFailure: () => Effect.fail<unknown>(schemaDisagrees()),
      onSuccess: (decoded) => Effect.fail<unknown>(decoded),
    }),
  );
}

function withServices<R>(app: App.App<R>, services: Context.Context<R>): App.App {
  const under = <A, E>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E> =>
    Effect.updateContext(effect, (current: Context.Context<never>) => Context.merge(services, current));
  const opened = <P>(open: Event.Opener<P, R>): Event.Opener<P, never> => (resume) => {
    const started: Effect.Effect<Stream.Stream<Emitted<P>, Event.PayloadDisagrees | CallFailed>, CallFailed, R | Scope.Scope> = Effect.map(open(resume), (stream) =>
      Stream.updateContext(stream, (current: Context.Context<never>) => Context.merge(services, current)),
    );
    return Effect.updateContext(started, (current: Context.Context<Scope.Scope>) => Context.merge(services, current));
  };
  let capabilities: App.App["capabilities"] | undefined;
  let events: App.App["events"];
  return {
    ...app,
    resolveScopes: Object.fromEntries(Object.entries(app.resolveScopes ?? {}).map(([name, resolve]) => [name, (current: Context.Context<never>) => resolve(Context.merge(services, current))])),
    guards: Object.fromEntries(Object.entries(app.guards ?? {}).map(([id, guards]) => [id, guards.map((guard) => (current: Context.Context<never>) => guard(Context.merge(services, current), id))])),
    get capabilities() {
      return capabilities ??= app.capabilities.map((declaration) => {
        const { availability, forwardedTo, pipeline, ...capability } = declaration;
        return derivedFrom(declaration, {
          ...capability,
          ...(availability === undefined ? {} : { availability: under(availability) }),
          ...(forwardedTo === undefined ? {} : { forwardedTo: under(forwardedTo) }),
          pipeline: {
            invoke: (input) => under(pipeline.invoke(input)),
            execute: (input) => under(pipeline.execute(input)),
            state: pipeline.state === undefined ? undefined : under(pipeline.state),
          },
        });
      });
    },
    get events() {
      return events ??= app.events?.map((declaration) => {
        const { forwardedTo, pipeline, ...event } = declaration;
        return derivedFrom(declaration, {
          ...event,
          ...(forwardedTo === undefined ? {} : { forwardedTo: under(forwardedTo) }),
          pipeline: { prepare: (input) => Effect.map(pipeline.prepare(input), opened) },
        });
      });
    },
  };
}

const newEventId = (): string => globalThis.crypto.randomUUID();

const isCallFailed = (error: unknown): error is CallFailed => error instanceof CallFailed;

const lift = <Value, Failure>(outcome: Effect.Effect<Outcome<Value, Failure>>): Effect.Effect<Value, Failure | CallFailed> =>
  Effect.gen(function* () {
    const each = yield* outcome;
    if ("kind" in each) return yield* new CallFailed(each);
    if (!each.ok) return yield* Effect.fail(each.error);
    return each.value;
  });
