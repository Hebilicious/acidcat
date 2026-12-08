import { isServedFrom } from "@acid-cat/shared-ts/forward";
import { capabilityOutsideTarget, constant, detached, eventOutsideTarget } from "@acid-cat/shared-ts/handles";
import { AVAILABLE, CallFailureError, callFailure, isCallFailure, targetCatalog, unavailable } from "@acid-cat/spec-ts";
import type { Availability, CallFailure, CatalogDocument, Emitted, Outcome, Result } from "@acid-cat/spec-ts";

import { catalogOf } from "./app.ts";
import type {
  AnyCapability,
  AnyEventDefinition,
  App,
  Application,
  Call,
  EmptyInput,
  EventSource,
  FailureOf,
  FailureSchemas,
  Observable,
  Run,
  Subscribe,
  Subscription,
  ToJsonSchema,
} from "./app.ts";
import type { ForwardedCapability, ForwardedEvent, Provider, SubscribeOptions } from "./provider.ts";
import type { StandardSchemaV1 } from "./standard-schema.ts";
import { DEFAULT_BUFFER_LIMIT, runSubscription } from "./subscription.ts";
import type { Occurrences } from "./subscription.ts";

export type { SubscribeOptions } from "./provider.ts";

/**
 * The handle of an event (spec/surfaces/typescript.md#event-handles). `session.eventHandle` gives a handle with the
 * types of the event. A handle of `session.eventHandles` has the input type `never`: only `subscribeExternal` can
 * subscribe with it, because it decodes the input.
 */
export interface EventHandle<Input = never, Payload = unknown> {
  readonly id: string;
  readonly description: string;
  readonly audience: readonly string[];
  /**
   * A subscription with an input that is already valid. The promise resolves when the subscription has started. A call
   * failure before the first occurrence rejects with a `CallFailureError`.
   */
  subscribe(input: Input, options?: SubscribeOptions): Promise<Occurrences<Payload>>;
  subscribeExternal(input: unknown, options?: SubscribeOptions): Promise<Occurrences<unknown>>;
}

type SchemaOutput<S, Fallback> = [S] extends [never] ? Fallback : [S] extends [StandardSchemaV1] ? StandardSchemaV1.InferOutput<S> : Fallback;

export type InputOf<D> = [D] extends [{ readonly input?: infer S }] ? SchemaOutput<NonNullable<S>, EmptyInput> : EmptyInput;

export type OutputOf<D> = [D] extends [{ readonly output?: infer S }] ? SchemaOutput<NonNullable<S>, null> : null;

export type PayloadOf<D> = [D] extends [{ readonly payload?: infer S }] ? SchemaOutput<NonNullable<S>, EmptyInput> : EmptyInput;

export type FailuresOf<D> = [D] extends [{ readonly failures?: infer F }]
  ? [NonNullable<F>] extends [never]
    ? never
    : [NonNullable<F>] extends [{ readonly [tag: string]: StandardSchemaV1 }]
      ? { [Tag in keyof NonNullable<F>]: { readonly _tag: Tag } & StandardSchemaV1.InferOutput<NonNullable<F>[Tag]> }[keyof NonNullable<F>]
      : never
  : never;

export type StateOf<D> = [D] extends [{ readonly state?: infer St }]
  ? [NonNullable<St>] extends [{ readonly schema: infer S }]
    ? SchemaOutput<S, never>
    : never
  : never;

type CapabilitySource<Context, Input, Value, Failures> =
  | { readonly input: StandardSchemaV1<unknown, Input>; readonly run: Run<Context, Input, Value, Failures> }
  | { readonly input?: undefined; readonly run: Run<Context, EmptyInput, Value, Failures> }
  | { readonly input: StandardSchemaV1<unknown, Input>; readonly run?: undefined }
  | { readonly input?: undefined; readonly run?: undefined };

export type SessionCapability<Context = unknown, Input = EmptyInput, Value = null, Failures = {}, State = never> = {
  readonly id: string;
  readonly description: string;
  readonly audience: readonly string[];
  readonly output?: StandardSchemaV1<unknown, Value> | undefined;
  readonly failures?: FailureSchemas<Failures> | undefined;
  readonly state?: { readonly schema: StandardSchemaV1<unknown, State>; readonly source?: ((context: Context) => Observable<State>) | undefined } | undefined;
  readonly forwardedTo?: ((context: Context) => Provider) | undefined;
} & CapabilitySource<Context, Input, Value, Failures>;

type EventSourceTarget<Context, Input, Payload> =
  | { readonly input: StandardSchemaV1<unknown, Input>; readonly subscribe: Subscribe<Context, Input, Payload> }
  | { readonly input?: undefined; readonly subscribe: Subscribe<Context, EmptyInput, Payload> }
  | { readonly input: StandardSchemaV1<unknown, Input>; readonly subscribe?: undefined }
  | { readonly input?: undefined; readonly subscribe?: undefined };

export type SessionEvent<Context = unknown, Input = EmptyInput, Payload = EmptyInput> = {
  readonly id: string;
  readonly description: string;
  readonly audience: readonly string[];
  readonly payload?: StandardSchemaV1<unknown, Payload> | undefined;
  readonly forwardedTo?: ((context: Context) => Provider) | undefined;
} & EventSourceTarget<Context, Input, Payload>;

export type EventHandleOf<E extends ForwardedEvent> = EventHandle<InputOf<E>, PayloadOf<E>>;

/**
 * The handle of a capability (spec/surfaces/typescript.md#handles). `Input`, `Value`, `Failure` and `State` are the
 * types of the schemas of the capability. `session.handle` gives a handle with these types. A handle of
 * `session.handles` has the input type `never`: only `invokeExternal` can call it, because it decodes the input.
 */
export interface Handle<Input = never, Value = unknown, Failure = unknown, State = unknown> {
  readonly id: string;
  readonly description: string;
  readonly audience: readonly string[];
  readonly availability: Observable<Availability>;
  /** The state of the capability, if it has one. Each value is a copy. */
  readonly snapshot?: Observable<State>;
  /** A call with an input that is already valid. A call failure rejects with a `CallFailureError`. */
  execute(input: Input, options?: { readonly signal?: AbortSignal | undefined }): Promise<Result<Value, Failure>>;
  /** A call with an input that is not trusted. A call failure rejects with a `CallFailureError`. */
  invokeExternal(input: unknown, options?: { readonly signal?: AbortSignal | undefined }): Promise<Result<unknown, unknown>>;
}

export type HandleOf<C extends ForwardedCapability> = Handle<InputOf<C>, OutputOf<C>, FailuresOf<C>, StateOf<C>>;

/** A session. Its functions do not use `this`, so code can pass them on alone, for example `onClose(session.dispose)`. */
export interface Session<Context = unknown> extends Provider {
  readonly target: string;
  /**
   * The catalog of the target. Surfaces take names, descriptions and schemas from it. The session writes it when it
   * is first read.
   */
  readonly catalog: CatalogDocument;
  readonly handles: ReadonlyMap<string, Handle>;
  /**
   * The handle of a capability, with the types of the capability. Accepts a local capability, a forwarded capability,
   * or the declaration that the session forwarded from. Any other capability, also one with the same id, gets a handle
   * that is always unavailable, and each call rejects as `unknown-capability`. Each call of `handle` gives a new handle.
   */
  readonly handle: <Input = EmptyInput, Value = null, Failures = {}, State = never>(
    capability: SessionCapability<Context, Input, Value, Failures, State>,
  ) => Handle<Input, Value, FailureOf<Failures>, State>;
  /**
   * A call of a capability with an input that is not trusted. The input schema of the capability checks the input, so
   * the result has the types of the capability. Accepts a local capability, a forwarded capability, or the declaration
   * that the session forwarded from. A call failure rejects with a `CallFailureError`. An input that does not agree
   * with the schema rejects as `invalid-input`.
   */
  readonly call: <Input = EmptyInput, Value = null, Failures = {}, State = never>(
    capability: SessionCapability<Context, Input, Value, Failures, State>,
    input: unknown,
    options?: { readonly signal?: AbortSignal | undefined },
  ) => Promise<Result<Value, FailureOf<Failures>>>;
  readonly eventHandles: ReadonlyMap<string, EventHandle>;
  /**
   * The handle of an event, with the types of the event. Accepts a local event, a forwarded event, or the declaration
   * that the session forwarded from. Any other event, also one with the same id, gets a handle whose subscriptions
   * reject as `unknown-capability`.
   */
  readonly eventHandle: <Input = EmptyInput, Payload = EmptyInput>(event: SessionEvent<Context, Input, Payload>) => EventHandle<Input, Payload>;
  /**
   * A subscription with an input that is not trusted. The promise never rejects: it gives the occurrences, or the call
   * failure before the first occurrence.
   */
  readonly subscribe: (id: string, input: unknown, options?: SubscribeOptions) => Promise<Occurrences<unknown> | CallFailure>;
  /**
   * The availability of each capability of the target. A forwarded capability has the availability that its provider
   * gives: a capability that the provider does not serve is not in the map, and a call failure of the provider makes
   * each capability that the session forwards to it unavailable, with the message of the call failure.
   */
  readonly capabilities: (options?: { readonly signal?: AbortSignal | undefined }) => Promise<ReadonlyMap<string, Availability>>;
  /** A call with an input that is not trusted. The outcome is in its JSON form. The promise never rejects. */
  readonly invoke: (id: string, input: unknown, options?: { readonly signal?: AbortSignal | undefined }) => Promise<Outcome<unknown, unknown>>;
  /**
   * An event each time the availability of a capability changes. The session subscribes to the availabilities when the
   * first listener subscribes, and unsubscribes after the last listener unsubscribes.
   */
  readonly onChange: (listener: () => void) => { unsubscribe(): void };
  /** The signal of the session. It aborts when the session closes. */
  readonly signal: AbortSignal;
  /**
   * Close the session: accept no new calls and subscriptions, cancel the calls in progress, end each subscription as
   * complete, and wait for the calls.
   */
  readonly dispose: () => Promise<void>;
  readonly [Symbol.asyncDispose]: () => Promise<void>;
}

export interface SessionOptions<Context> {
  readonly target: string;
  readonly context: Context;
  readonly toJsonSchema?: ToJsonSchema | undefined;
  /** Record a defect. The default writes it to the console. */
  readonly onDefect?: ((id: string, cause: unknown) => void) | undefined;
  /**
   * The number of occurrences that each subscription keeps for a client that reads slowly. When the limit is full, the
   * oldest occurrence goes, and the next occurrence that the client reads has `truncated: true`. The default is 256.
   */
  readonly bufferLimit?: number | undefined;
}

interface Served<Context> {
  readonly capability: AnyCapability<Context>;
  readonly availability: Observable<Availability>;
}

type Prepared<Context, T> = { readonly issues: readonly StandardSchemaV1.Issue[] } | { readonly start: (call: Call<Context>) => Promise<T> };

/**
 * True if `maxAgeMs` is absent, or an integer that is 0 or more (spec/events.md#resuming). A session rejects another
 * value as `invalid-input`, after it checks the id of the event.
 */
const isMaxAgeMs = (maxAgeMs: number | undefined): boolean => maxAgeMs === undefined || (Number.isSafeInteger(maxAgeMs) && maxAgeMs >= 0);

const INVALID_MAX_AGE = "maxAgeMs must be an integer that is 0 or more.";

/** The `maxAgeMs` of a subscription request, as a surface reads it. */
export type MaxAge = { readonly kind: "absent" } | { readonly kind: "valid"; readonly ms: number } | { readonly kind: "invalid" };

/** Read the `maxAgeMs` of a JSON request. `null` is absent. */
export function maxAgeOf(value: unknown): MaxAge {
  if (value === undefined || value === null) return { kind: "absent" };
  return typeof value === "number" && isMaxAgeMs(value) ? { kind: "valid", ms: value } : { kind: "invalid" };
}

/** Read the `maxAgeMs` of a query string. Only digits are valid. */
export function maxAgeOfText(text: string | null): MaxAge {
  if (text === null) return { kind: "absent" };
  return /^[0-9]+$/.test(text) ? maxAgeOf(Number(text)) : { kind: "invalid" };
}

/**
 * Subscribe with the `maxAgeMs` that a surface read. An invalid `maxAgeMs` gives the failures of `session.subscribe`
 * in the same order: `cancelled`, then `unknown-capability`, then `invalid-input` (spec/events.md#subscribing).
 */
export function subscribeWithMaxAge(
  session: Session,
  id: string,
  input: unknown,
  options: { readonly signal?: AbortSignal | undefined; readonly cursor: string | undefined; readonly maxAge: MaxAge },
): Promise<Occurrences<unknown> | CallFailure> {
  const { signal, cursor, maxAge } = options;
  if (maxAge.kind === "invalid") {
    if (session.signal.aborted || signal?.aborted === true) return Promise.resolve(callFailure("cancelled", "The subscription was cancelled."));
    if (!session.eventHandles.has(id)) return Promise.resolve(callFailure("unknown-capability", `There is no event ${id}.`));
    return Promise.resolve(callFailure("invalid-input", INVALID_MAX_AGE));
  }
  return session.subscribe(id, input, {
    ...(signal === undefined ? {} : { signal }),
    ...(cursor === undefined ? {} : { cursor }),
    ...(maxAge.kind === "valid" ? { maxAgeMs: maxAge.ms } : {}),
  });
}

const always: Observable<Availability> = constant(AVAILABLE);

const applications = new WeakSet<object>();

export function isApplication<Context>(value: App<Context> | Application): value is Application {
  return applications.has(value);
}

export function createSession<Context>(app: App<Context>, options: SessionOptions<Context>): Session<Context> {
  const application: Application = { use: (serve) => serve(app, options.context) };
  applications.add(application);
  const lifetime = new AbortController();
  const running = new Set<Promise<unknown>>();
  const listeners = new Set<() => void>();
  let subscriptions: { unsubscribe(): void }[] = [];
  const onDefect = options.onDefect ?? ((id, cause) => console.error(`A capability or an event failed with a defect: ${id}`, cause));

  const served = new Map<string, Served<Context>>();
  for (const capability of app.capabilities) {
    if (!capability.audience.includes(options.target)) continue;
    if (served.has(capability.id)) throw new Error(`The capability ${capability.id} is declared two times.`);
    const availability = capability.availability?.(options.context) ?? always;
    served.set(capability.id, { capability, availability });
  }

  async function perform<T>(id: string, entry: Served<Context>, prepare: () => Promise<Prepared<Context, T>>, signal?: AbortSignal): Promise<T | CallFailure> {
    if (lifetime.signal.aborted || signal?.aborted) return callFailure("cancelled", "The call was cancelled.");
    const availability = entry.availability.getSnapshot();
    if (!availability.available) return callFailure("unavailable", availability.reason);

    const controller = new AbortController();
    const abort = () => controller.abort();
    lifetime.signal.addEventListener("abort", abort);
    signal?.addEventListener("abort", abort);
    const cancelled = new Promise<CallFailure>((resolve) =>
      controller.signal.addEventListener("abort", () => resolve(callFailure("cancelled", "The call was cancelled."))),
    );
    if (lifetime.signal.aborted || signal?.aborted) controller.abort();
    try {
      let prepared;
      try {
        prepared = await prepare();
      } catch (cause) {
        onDefect(id, cause);
        return callFailure("internal", "The capability failed.");
      }
      if (controller.signal.aborted) return callFailure("cancelled", "The call was cancelled.");
      if ("issues" in prepared) return callFailure("invalid-input", issueMessage(prepared.issues));

      const { start } = prepared;
      const work = Promise.resolve()
        .then(() => start({ signal: controller.signal, context: options.context, target: options.target, application }))
        .catch((cause: unknown) => {
          onDefect(id, cause);
          return callFailure("internal", "The capability failed.");
        });
      const outcome = entry.capability.finishAfterCancel === true ? work : Promise.race([work, cancelled]);
      running.add(outcome);
      try {
        return await outcome;
      } finally {
        running.delete(outcome);
      }
    } finally {
      lifetime.signal.removeEventListener("abort", abort);
      signal?.removeEventListener("abort", abort);
    }
  }

  async function invoke(id: string, input: unknown, signal?: AbortSignal): Promise<Outcome<unknown, unknown>> {
    if (lifetime.signal.aborted || signal?.aborted) return callFailure("cancelled", "The call was cancelled.");
    const entry = served.get(id);
    if (entry === undefined) return callFailure("unknown-capability", `There is no capability ${id}.`);
    const { capability } = entry;
    return perform(id, entry, async () => {
      const decoded = await capability.decode(input);
      if ("issues" in decoded) return decoded;
      return {
        start: async (call) => {
          const ran = await decoded.start(call);
          return capability.forwardedTo !== undefined || isCallFailure(ran) ? ran : checkResult(capability, ran);
        },
      };
    }, signal);
  }

  const settle = async <T>(outcome: Promise<Result<T, unknown> | CallFailure>): Promise<Result<T, unknown>> => {
    const settled = await outcome;
    if (isCallFailure(settled)) throw new CallFailureError(settled);
    return settled;
  };

  function handle<Input = EmptyInput, Value = null, Failures = {}, State = never>(
    capability: SessionCapability<Context, Input, Value, Failures, State>,
  ): Handle<Input, Value, FailureOf<Failures>, State> {
    const entry = served.get(capability.id);
    if (entry === undefined || !isServedFrom(entry.capability, capability)) return capabilityOutsideTarget(capability);
    const forwardedTo = entry.capability.forwardedTo;
    const state = forwardedTo === undefined ? capability.state?.source?.(options.context) : undefined;
    const run = async (input: Input, callContext: Call<Context>): Promise<Result<Value, FailureOf<Failures>> | CallFailure> => {
      if (forwardedTo !== undefined) {
        const ran = await forwardedTo(callContext.context).invoke(capability.id, capability.input === undefined ? {} : input, { signal: callContext.signal });
        return isCallFailure(ran) ? ran : checkDeclaredResult(capability, ran);
      }
      if (capability.run === undefined) return callFailure("internal", "The capability has no provider.");
      const ran = await (capability.input === undefined ? capability.run({}, callContext) : capability.run(input, callContext));
      return isCallFailure(ran) ? ran : checkDeclaredResult(capability, ran);
    };
    return {
      id: capability.id,
      description: capability.description,
      audience: [options.target],
      availability: entry.availability,
      ...(state === undefined ? {} : { snapshot: detached(state) }),
      execute: async (input, callOptions) => {
        const outcome = await perform(capability.id, entry, () => Promise.resolve({ start: (callContext: Call<Context>) => run(input, callContext) }), callOptions?.signal);
        if (isCallFailure(outcome)) throw new CallFailureError(outcome);
        return outcome;
      },
      invokeExternal: (input, callOptions) => settle(invoke(capability.id, input, callOptions?.signal)),
    };
  }

  async function call<Input = EmptyInput, Value = null, Failures = {}, State = never>(
    capability: SessionCapability<Context, Input, Value, Failures, State>,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<Result<Value, FailureOf<Failures>>> {
    const entry = served.get(capability.id);
    if (entry === undefined || !isServedFrom(entry.capability, capability)) {
      throw new CallFailureError(callFailure("unknown-capability", `There is no capability ${capability.id}.`));
    }
    const prepare = async (): Promise<Prepared<Context, Result<Value, FailureOf<Failures>> | CallFailure>> => {
      const decoded = await entry.capability.decode(input);
      if ("issues" in decoded) return decoded;
      return {
        start: async (each) => {
          const ran = await decoded.start(each);
          return isCallFailure(ran) ? ran : checkDeclaredResult(capability, ran);
        },
      };
    };
    const outcome = await perform(capability.id, entry, prepare, signal);
    if (isCallFailure(outcome)) throw new CallFailureError(outcome);
    return outcome;
  }

  const handles = new Map<string, Handle>();
  for (const [id, { capability, availability }] of served) {
    const invokeExternal = (input: unknown, callOptions?: { readonly signal?: AbortSignal | undefined }) => settle(invoke(id, input, callOptions?.signal));
    const state = capability.state?.source?.(options.context);
    handles.set(id, {
      id,
      description: capability.description,
      audience: [options.target],
      availability,
      ...(state === undefined ? {} : { snapshot: detached(state) }),
      execute: invokeExternal,
      invokeExternal,
    });
  }

  const servedEvents = new Map<string, AnyEventDefinition<Context>>();
  for (const event of app.events ?? []) {
    if (!event.audience.includes(options.target)) continue;
    if (served.has(event.id) || servedEvents.has(event.id)) throw new Error(`The id ${event.id} is declared two times.`);
    servedEvents.set(event.id, event);
  }
  const bufferLimit = options.bufferLimit ?? DEFAULT_BUFFER_LIMIT;

  async function start<Source, Payload>(
    id: string,
    prepare: () => Promise<{ readonly issues: readonly StandardSchemaV1.Issue[] } | { readonly start: (subscription: Subscription<Context>) => EventSource<Source> | Promise<EventSource<Source>> }>,
    check: (data: Source) => Promise<Payload>,
    subscribeOptions: SubscribeOptions = {},
  ): Promise<Occurrences<Payload> | CallFailure> {
    const { signal } = subscribeOptions;
    const cancelled = () => lifetime.signal.aborted || signal?.aborted === true;
    if (cancelled()) return callFailure("cancelled", "The subscription was cancelled.");
    if (!isMaxAgeMs(subscribeOptions.maxAgeMs)) return callFailure("invalid-input", INVALID_MAX_AGE);
    let prepared;
    try {
      prepared = await prepare();
    } catch (cause) {
      if (cause instanceof CallFailureError) return callFailure(cause.kind, cause.message);
      onDefect(id, cause);
      return callFailure("internal", "The event failed.");
    }
    if (cancelled()) return callFailure("cancelled", "The subscription was cancelled.");
    if ("issues" in prepared) return callFailure("invalid-input", issueMessage(prepared.issues));

    const controller = new AbortController();
    let source: AsyncIterable<Emitted<Source>>;
    try {
      const started = await prepared.start({
        signal: AbortSignal.any([controller.signal, lifetime.signal, ...(signal === undefined ? [] : [signal])]),
        context: options.context,
        target: options.target,
        application,
        ...(subscribeOptions.cursor === undefined ? {} : { cursor: subscribeOptions.cursor }),
        ...(subscribeOptions.maxAgeMs === undefined ? {} : { maxAgeMs: subscribeOptions.maxAgeMs }),
      });
      if (cancelled()) return callFailure("cancelled", "The subscription was cancelled.");
      if ("kind" in started) return started;
      source = started;
      if (!isAsyncIterable(source)) throw new TypeError("subscribe did not give an async iterable.");
    } catch (cause) {
      if (cause instanceof CallFailureError) return callFailure(cause.kind, cause.message);
      onDefect(id, cause);
      return callFailure("internal", "The event failed.");
    }

    const complete = () => running.complete();
    const cancel = () => running.cancel();
    const running = runSubscription({
      name: id,
      source,
      check,
      controller,
      limit: bufferLimit,
      onDefect: (cause) => onDefect(id, cause),
      onEnd: () => {
        lifetime.signal.removeEventListener("abort", complete);
        signal?.removeEventListener("abort", cancel);
      },
    });
    lifetime.signal.addEventListener("abort", complete);
    signal?.addEventListener("abort", cancel);
    return running.occurrences;
  }

  async function subscribe(id: string, input: unknown, subscribeOptions?: SubscribeOptions): Promise<Occurrences<unknown> | CallFailure> {
    if (lifetime.signal.aborted || subscribeOptions?.signal?.aborted === true) return callFailure("cancelled", "The subscription was cancelled.");
    const event = servedEvents.get(id);
    if (event === undefined) return callFailure("unknown-capability", `There is no event ${id}.`);
    const check = event.forwardedTo === undefined ? (data: unknown) => checkPayload(event.payload, data, (value) => value) : (data: unknown) => Promise.resolve(data);
    return start(id, () => event.decode(input), check, subscribeOptions);
  }

  const opened = async <Payload>(subscription: Promise<Occurrences<Payload> | CallFailure>): Promise<Occurrences<Payload>> => {
    const settled = await subscription;
    if ("kind" in settled) throw new CallFailureError(settled);
    return settled;
  };

  function eventHandle<Input = EmptyInput, Payload = EmptyInput>(event: SessionEvent<Context, Input, Payload>): EventHandle<Input, Payload> {
    const servedEvent = servedEvents.get(event.id);
    if (servedEvent === undefined || !isServedFrom(servedEvent, event)) return eventOutsideTarget(event);
    const forwardedTo = servedEvent.forwardedTo;
    const source = (input: Input, subscription: Subscription<Context>): EventSource<unknown> | Promise<EventSource<unknown>> => {
      if (forwardedTo !== undefined) {
        return forwardedTo(subscription.context).subscribe(event.id, event.input === undefined ? {} : input, subscription);
      }
      if (event.subscribe === undefined) return callFailure("internal", "The event has no provider.");
      return event.input === undefined ? event.subscribe({}, subscription) : event.subscribe(input, subscription);
    };
    const check = (data: unknown): Promise<Payload> => checkDeclaredPayload(event.payload, data);
    return {
      id: event.id,
      description: event.description,
      audience: [options.target],
      subscribe: (input, subscribeOptions) => {
        if (lifetime.signal.aborted || subscribeOptions?.signal?.aborted === true) {
          return Promise.reject(new CallFailureError(callFailure("cancelled", "The subscription was cancelled.")));
        }
        return opened(start(event.id, () => Promise.resolve({ start: (subscription: Subscription<Context>) => source(input, subscription) }), check, subscribeOptions));
      },
      subscribeExternal: (input, subscribeOptions) => opened(subscribe(event.id, input, subscribeOptions)),
    };
  }

  const eventHandles = new Map<string, EventHandle>();
  for (const [id, event] of servedEvents) {
    const subscribeExternal = (input: unknown, subscribeOptions?: SubscribeOptions) => opened(subscribe(id, input, subscribeOptions));
    eventHandles.set(id, { id, description: event.description, audience: [options.target], subscribe: subscribeExternal, subscribeExternal });
  }

  const unsubscribeAll = () => {
    subscriptions.forEach((subscription) => subscription.unsubscribe());
    subscriptions = [];
  };

  async function capabilities(capabilitiesOptions: { readonly signal?: AbortSignal | undefined } = {}): Promise<ReadonlyMap<string, Availability>> {
    const asked = new Map<Provider, Promise<ReadonlyMap<string, Availability> | CallFailure>>();
    const listed = new Map<string, Availability>();
    for (const [id, { capability, availability }] of served) {
      if (capability.forwardedTo === undefined) {
        listed.set(id, availability.getSnapshot());
        continue;
      }
      const provider = capability.forwardedTo(options.context);
      const answer = asked.get(provider) ?? provider.capabilities(capabilitiesOptions);
      asked.set(provider, answer);
      const served = await answer;
      const forwarded = "kind" in served ? unavailable(served.message) : served.get(id);
      if (forwarded !== undefined) listed.set(id, forwarded);
    }
    return listed;
  }

  let catalog: CatalogDocument | undefined;

  async function dispose() {
    lifetime.abort();
    listeners.clear();
    unsubscribeAll();
    await Promise.allSettled(running);
  }

  return {
    target: options.target,
    get catalog() {
      return (catalog ??= targetCatalog(catalogOf(app, { toJsonSchema: options.toJsonSchema }), options.target));
    },
    handles,
    handle,
    eventHandles,
    eventHandle,
    subscribe,
    capabilities,
    call: (capability, input, callOptions) => call(capability, input, callOptions?.signal),
    signal: lifetime.signal,
    invoke: (id, input, callOptions) => invoke(id, input, callOptions?.signal),
    onChange: (listener) => {
      if (lifetime.signal.aborted) return { unsubscribe() {} };
      if (listeners.size === 0) {
        const announce = () => listeners.forEach((each) => each());
        subscriptions = [...served.values()].map(({ availability }) => availability.subscribe(announce));
      }
      listeners.add(listener);
      return {
        unsubscribe() {
          if (listeners.delete(listener) && listeners.size === 0) unsubscribeAll();
        },
      };
    },
    dispose,
    [Symbol.asyncDispose]: dispose,
  };
}

function issueMessage(issues: readonly StandardSchemaV1.Issue[]): string {
  return issues
    .map((issue) => `${(issue.path ?? []).map((key) => (typeof key === "object" ? String(key.key) : String(key))).join(".") || "input"}: ${issue.message}`)
    .join("; ");
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return typeof value === "object" && value !== null && Symbol.asyncIterator in value && typeof value[Symbol.asyncIterator] === "function";
}

async function checkPayload<Payload>(schema: StandardSchemaV1<unknown, Payload> | undefined, data: unknown, empty: (value: unknown) => Payload): Promise<Payload> {
  if (schema === undefined) {
    if (typeof data !== "object" || data === null || Array.isArray(data) || Object.keys(data).length > 0) {
      throw new Error("The data of an occurrence of an event with no payload schema is not an empty object.");
    }
    return structuredClone(empty(data));
  }
  const checked = await schema["~standard"].validate(data);
  if (checked.issues !== undefined) throw new Error(`The data of an occurrence does not agree with the payload schema: ${checked.issues[0]?.message}`);
  return structuredClone(checked.value);
}

async function checkResult(capability: AnyCapability<never>, result: Result<unknown, unknown>): Promise<Outcome<unknown, unknown>> {
  if (result.ok) {
    if (capability.output === undefined) return { ok: true, value: result.value ?? null };
    const checked = await capability.output["~standard"].validate(result.value);
    if (checked.issues !== undefined) throw new Error(`The output does not agree with its schema: ${checked.issues[0]?.message}`);
    return { ok: true, value: checked.value };
  }
  const { error } = result;
  const tag = typeof error === "object" && error !== null && "_tag" in error ? error._tag : undefined;
  const schema = typeof tag === "string" ? capability.failures?.[tag] : undefined;
  if (typeof tag !== "string" || schema === undefined) throw new Error(`The failure ${String(tag)} is not in failures.`);
  const checked = await schema["~standard"].validate(error);
  if (checked.issues !== undefined) throw new Error(`The failure ${tag} does not agree with its schema: ${checked.issues[0]?.message}`);
  const data = typeof checked.value === "object" && checked.value !== null ? checked.value : {};
  return { ok: false, error: { _tag: tag, ...data } };
}

function isNullValue<Value>(schema: StandardSchemaV1<unknown, Value> | undefined, value: unknown): value is Value {
  return schema === undefined && value === null;
}

function isEmptyObjectPayload<Payload>(schema: StandardSchemaV1<unknown, Payload> | undefined, data: unknown): data is Payload {
  return schema === undefined && typeof data === "object" && data !== null && !Array.isArray(data) && Object.keys(data).length === 0;
}

function hasOwnFailure<Failures>(schemas: FailureSchemas<Failures>, tag: string): tag is keyof Failures & string {
  return Object.hasOwn(schemas, tag);
}

async function checkDeclaredPayload<Payload>(schema: StandardSchemaV1<unknown, Payload> | undefined, data: unknown): Promise<Payload> {
  if (schema === undefined) {
    if (isEmptyObjectPayload<Payload>(schema, data)) return structuredClone(data);
    throw new Error("The data of an occurrence of an event with no payload schema is not an empty object.");
  }
  const checked = await schema["~standard"].validate(data);
  if (checked.issues !== undefined) throw new Error(`The data of an occurrence does not agree with the payload schema: ${checked.issues[0]?.message}`);
  return structuredClone(checked.value);
}

async function checkDeclaredResult<Value, Failures>(
  capability: { readonly output?: StandardSchemaV1<unknown, Value> | undefined; readonly failures?: FailureSchemas<Failures> | undefined },
  result: Result<unknown, unknown>,
): Promise<Result<Value, FailureOf<Failures>>> {
  if (result.ok) {
    if (capability.output === undefined) {
      if (isNullValue<Value>(capability.output, result.value)) return { ok: true, value: result.value };
      throw new Error("The output does not agree with its schema: expected null.");
    }
    const checked = await capability.output["~standard"].validate(result.value);
    if (checked.issues !== undefined) throw new Error(`The output does not agree with its schema: ${checked.issues[0]?.message}`);
    return { ok: true, value: checked.value };
  }
  const { error } = result;
  const tag = typeof error === "object" && error !== null && "_tag" in error ? error._tag : undefined;
  if (typeof tag !== "string" || capability.failures === undefined || !hasOwnFailure(capability.failures, tag)) {
    throw new Error(`The failure ${String(tag)} is not in failures.`);
  }
  return { ok: false, error: await checkFailure(error, tag, capability.failures) };
}

async function checkFailure<Failures, Tag extends keyof Failures>(
  failure: unknown,
  tag: Tag,
  schemas: FailureSchemas<Failures>,
): Promise<{ [Each in keyof Failures]: { readonly _tag: Each } & Failures[Each] }[Tag]> {
  const schema: StandardSchemaV1<unknown, Failures[Tag]> | undefined = schemas[tag];
  if (schema === undefined) throw new Error(`The failure ${String(tag)} is not in failures.`);
  const checked = await schema["~standard"].validate(failure);
  if (checked.issues !== undefined) throw new Error(`The failure ${String(tag)} does not agree with its schema: ${checked.issues[0]?.message}`);
  return { _tag: tag, ...checked.value };
}
