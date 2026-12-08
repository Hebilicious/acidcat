import { derivedFrom, isServedFrom } from "@acid-cat/shared-ts/forward";
import { AVAILABLE, callFailure, occurrenceOf, targetCatalog, unavailable } from "@acid-cat/spec-ts";
import type { Availability, CallFailure, CatalogDocument, Emitted, Occurrence, Outcome, Resume } from "@acid-cat/spec-ts";
import { Cause, Context, Data, Deferred, Effect, Exit, Fiber, FiberSet, Queue, Ref, Schema, Scope, Stream, SubscriptionRef } from "effect";

import * as App from "./App.ts";
import type * as Capability from "./Capability.ts";
import * as Event from "./Event.ts";
import { changesAfter, readable } from "./internal/changes.ts";
import { describe } from "./internal/issues.ts";
import type { Listed, Shape } from "./Provider.ts";
import { resumeIssue } from "./internal/resume.ts";
import { register } from "./internal/served.ts";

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
}

export const DEFAULT_EVENT_BUFFER = 1024;

export interface Session<R = never> extends Shape {
  readonly target: string;
  /**
   * The catalog of the target (spec/catalog.md#the-catalog-of-a-target). Surfaces take names, descriptions and schemas from it. The
   * session writes it when it is first read.
   */
  readonly catalog: CatalogDocument;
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
}

/**
 * Open a session for a target. The session gets the availability and state refs of the capabilities in the target one
 * time, and starts no fiber. The session closes with its scope.
 */
export const make = <R>(app: App.App<R>, options: Options): Effect.Effect<Session<R>, never, R | Scope.Scope> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<R>();
    let application: App.App | undefined;
    const inSession = <A, E>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(Target, options.target),
        Effect.provideServiceEffect(
          Application,
          Effect.sync(() => (application ??= withServices(app, context))),
        ),
        Effect.provideContext(context),
      );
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
      }),
    );

    const served = new Map<string, Served<R>>();
    for (const capability of app.capabilities) {
      if (!capability.audience.includes(options.target)) continue;
      if (served.has(capability.id)) throw new Error(`The capability ${capability.id} is declared two times.`);
      const availability = capability.availability === undefined ? undefined : yield* inSession(capability.availability);
      const stateValue = capability.pipeline.state === undefined ? undefined : yield* inSession(capability.pipeline.state);
      const state = stateValue === undefined || capability.state === undefined ? undefined : { value: stateValue, schema: capability.state.schema };
      served.set(capability.id, { capability, availability, state });
    }

    const events = new Map<string, Event.Any<R>>();
    for (const event of app.events ?? []) {
      if (!event.audience.includes(options.target)) continue;
      if (events.has(event.id)) throw new Error(`The event ${event.id} is declared two times.`);
      events.set(event.id, event);
    }
    const capacity = Math.max(1, options.eventBuffer ?? DEFAULT_EVENT_BUFFER);

    const stateOf = (id: string): Stream.Stream<unknown> => {
      const state = served.get(id)?.state;
      if (state === undefined) return Stream.empty;
      const encodeState = Schema.encodeUnknownEffect(state.schema);
      return state.value.changes.pipe(Stream.mapEffect((value) => Effect.orDie(encodeState(value))));
    };

    const unknown = (id: string) => callFailure("unknown-capability", `There is no capability ${id}.`);

    const availabilityOf = (id: string): Effect.Effect<Availability> => {
      const entry = served.get(id);
      if (entry === undefined) return Effect.succeed({ available: false, reason: unknown(id).message });
      return entry.availability === undefined ? Effect.succeed(AVAILABLE) : SubscriptionRef.get(entry.availability);
    };

    const call = <A, E>(program: Effect.Effect<A, E | CallFailed, R>, finishAfterCancel: boolean | undefined) =>
      Effect.gen(function* () {
        const cancel = yield* Deferred.make<void>();
        const settled = program.pipe(
          Effect.map((value): Outcome<A, E> => ({ ok: true, value })),
          Effect.catchIf(isCallFailed, (failed) => Effect.succeed<Outcome<A, E>>(callFailure(failed.kind, failed.message))),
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

    const admit = (id: string, object?: { readonly id: string }) =>
      Effect.gen(function* () {
        if (yield* Ref.get(closed)) return callFailure("cancelled", "The session is closed.");
        const entry = served.get(id);
        if (entry === undefined || (object !== undefined && !isServedFrom(entry.capability, object))) return unknown(id);
        const current = yield* availabilityOf(id);
        if (!current.available) return callFailure("unavailable", current.reason);
        return entry.capability;
      });

    const throughPipeline = (
      id: string,
      use: (pipeline: Capability.Pipeline<R>) => Effect.Effect<unknown, Capability.PipelineError, R>,
    ): Effect.Effect<Outcome<unknown, unknown>> =>
      Effect.gen(function* () {
        const admitted = yield* admit(id);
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
      throughPipeline(id, (pipeline) => pipeline.invoke(input));

    const perform = <A, E>(
      capability: { readonly id: string },
      prepare: (admitted: Capability.Any<R>) => Effect.Effect<Effect.Effect<A, E | CallFailed, R>, string>,
    ) =>
      Effect.gen(function* () {
        const admitted = yield* admit(capability.id, capability);
        if ("kind" in admitted) return admitted;
        const program = yield* Effect.interruptible(Effect.result(prepare(admitted)));
        if (program._tag === "Failure") return callFailure("invalid-input", program.failure);
        return yield* call(program.success, admitted.finishAfterCancel);
      });

    const invokeForwarded = <
      Input extends Capability.AnySchema,
      Output extends Capability.AnySchema,
      Failure extends Capability.AnySchema,
      State extends Capability.AnySchema,
    >(
      capability: Capability.Target<Input, Output, Failure, R, State>,
      source: Effect.Effect<Shape, never, R>,
      wireInput: unknown,
    ): Effect.Effect<Output["Type"], Failure["Type"] | CallFailed, R> =>
      Effect.gen(function* () {
        const remote = yield* (yield* source).invoke(capability.id, capability.input === undefined ? {} : wireInput);
        if ("kind" in remote) return yield* new CallFailed(remote);
        if (remote.ok) return yield* decodeForwardedOutput(capability.output, remote.value);
        return yield* decodeForwardedFailure(capability.failures, remote.error);
      });

    const outcome: Session<R>["outcome"] = (capability, input) =>
      perform(capability, (admitted) => {
        if (admitted.forwardedTo !== undefined) {
          const source = admitted.forwardedTo;
          const encoded =
            capability.input === undefined
              ? Schema.decodeUnknownEffect(AnyObject)(input).pipe(Effect.mapError((error) => describe(error.issue)), Effect.as<unknown>({}))
              : Schema.encodeUnknownEffect(capability.input)(input).pipe(Effect.mapError((error) => describe(error.issue)));
          return Effect.map(encoded, (wire) => invokeForwarded(capability, source, wire));
        }
        const run = capability.run;
        if (run === undefined) return Effect.succeed(Effect.fail(new CallFailed(callFailure("internal", "The capability has no provider."))));
        return Effect.succeed(Effect.suspend(() => run(input)));
      });
    const execute: Session<R>["execute"] = (capability, input) => lift(outcome(capability, input));
    const typedCall: Session<R>["call"] = (capability, input) =>
      lift(
        perform(capability, (admitted) => {
          if (admitted.forwardedTo !== undefined) {
            const source = admitted.forwardedTo;
            const validated = Schema.decodeUnknownEffect(capability.input ?? AnyObject)(input).pipe(Effect.mapError((error) => describe(error.issue)));
            return Effect.as(validated, invokeForwarded(capability, source, input));
          }
          const prepare = capability.prepare;
          if (prepare === undefined) return Effect.succeed(Effect.fail(new CallFailed(callFailure("internal", "The capability has no provider."))));
          return prepare(input);
        }),
      );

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
        if (capability.forwardedTo === undefined) {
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
    ): Effect.Effect<Subscription<Payload["Type"]>, CallFailed, Scope.Scope> {
      return start(
        event.id,
        event,
        (servedEvent) => {
          if (servedEvent.forwardedTo !== undefined) {
            const source = servedEvent.forwardedTo;
            const encoded =
              event.input === undefined
                ? Schema.decodeUnknownEffect(AnyObject)(input).pipe(Effect.mapError((error) => describe(error.issue)), Effect.as<unknown>({}))
                : Schema.encodeUnknownEffect(event.input)(input).pipe(Effect.mapError((error) => describe(error.issue)));
            return Effect.map(encoded, (wire): Event.Opener<Payload["Type"], R> => (where) =>
              Effect.flatMap(source, (provider) => provider.subscribe(event.id, event.input === undefined ? {} : wire, where)).pipe(
                Effect.map((stream) =>
                  stream.pipe(Stream.mapEffect((emitted) => Effect.map(decodeForwardedPayload(event.payload, emitted.data), (data) => ({ ...emitted, data })))),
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

    const availabilityRefs = [...served.values()].flatMap(({ availability }) => (availability === undefined ? [] : [readable(availability)]));
    const changes = Stream.suspend(() =>
      Stream.mergeAll(
        availabilityRefs.map((ref) => changesAfter(ref, ref.get())),
        { concurrency: "unbounded" },
      ),
    ).pipe(Stream.as(undefined));

    let catalog: CatalogDocument | undefined;

    const session: Session<R> = {
      target: options.target,
      get catalog() {
        return (catalog ??= targetCatalog(App.document(app), options.target));
      },
      availability: availabilityOf,
      capabilities,
      changes,
      state: stateOf,
      invoke,
      call: typedCall,
      execute,
      outcome,
      subscribe,
      follow,
    };
    register(session, {
      availability: (id) => served.get(id)?.availability,
      state: (id) => served.get(id)?.state?.value,
      execute: (id, input) => throughPipeline(id, (pipeline) => pipeline.execute(input)),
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

const AnyObject = Schema.Record(Schema.String, Schema.Unknown);

const NoMembers = Schema.Record(Schema.String, Schema.Never);

const schemaDisagrees = () => new CallFailed(callFailure("internal", "The capability returned a value that does not agree with its schema."));

function isNullOutput<Output extends Capability.AnySchema>(schema: Output | undefined, value: unknown): value is Output["Type"] {
  return schema === undefined && value === null;
}

function isEmptyPayload<Payload extends Capability.AnySchema>(schema: Payload | undefined, value: unknown): value is Payload["Type"] {
  return schema === undefined && typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;
}

function decodeForwardedOutput<Output extends Capability.AnySchema>(
  schema: Output | undefined,
  value: unknown,
): Effect.Effect<Output["Type"], CallFailed> {
  if (schema === undefined) {
    if (isNullOutput<Output>(schema, value)) return Effect.succeed(value);
    return Effect.logError("A forwarded capability returned a non-null value for an omitted output schema", value).pipe(Effect.andThen(Effect.fail(schemaDisagrees())));
  }
  return Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.tapError((error) => Effect.logError("A forwarded capability returned a value that does not agree with its schema", error)),
    Effect.mapError(schemaDisagrees),
  );
}

function decodeForwardedFailure<Failure extends Capability.AnySchema>(
  schemas: readonly Failure[] | undefined,
  error: unknown,
): Effect.Effect<never, Failure["Type"] | CallFailed> {
  if (schemas === undefined || schemas.length === 0) {
    return Effect.logError("A forwarded capability returned an undeclared failure", error).pipe(Effect.andThen(Effect.fail(schemaDisagrees())));
  }
  return Schema.decodeUnknownEffect(Schema.Union(schemas))(error).pipe(
    Effect.tapError((cause) => Effect.logError("A forwarded capability returned a failure that does not agree with its schema", cause)),
    Effect.matchEffect({
      onFailure: () => Effect.fail<Failure["Type"] | CallFailed>(schemaDisagrees()),
      onSuccess: (decoded) => Effect.fail<Failure["Type"] | CallFailed>(decoded),
    }),
  );
}

function decodeForwardedPayload<Payload extends Capability.AnySchema>(
  schema: Payload | undefined,
  data: unknown,
): Effect.Effect<Payload["Type"], Event.PayloadDisagrees> {
  const disagrees = () => new Event.PayloadDisagrees();
  const cloned = Effect.try({ try: () => structuredClone(data), catch: disagrees });
  if (schema === undefined) {
    return Effect.flatMap(cloned, (copy) =>
      Schema.decodeUnknownEffect(NoMembers)(copy).pipe(
        Effect.mapError(disagrees),
        Effect.flatMap((checked) => (isEmptyPayload<Payload>(schema, checked) ? Effect.succeed(checked) : Effect.fail(disagrees()))),
      ),
    );
  }
  return Effect.flatMap(cloned, (copy) => Effect.mapError(Schema.decodeUnknownEffect(schema)(copy), disagrees));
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
  return {
    ...app,
    capabilities: app.capabilities.map((declaration) => {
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
    }),
    events: app.events?.map((declaration) => {
      const { forwardedTo, pipeline, ...event } = declaration;
      return derivedFrom(declaration, {
        ...event,
        ...(forwardedTo === undefined ? {} : { forwardedTo: under(forwardedTo) }),
        pipeline: { prepare: (input) => Effect.map(pipeline.prepare(input), opened) },
      });
    }),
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
