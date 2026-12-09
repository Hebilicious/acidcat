import { AttachmentError } from "@acid-cat/shared-ts/attachments";
import type { AttachmentStore } from "@acid-cat/shared-ts/attachments";
import { derivedFrom, undeclared } from "@acid-cat/shared-ts/forward";
import { callFailure, isJsonObject } from "@acid-cat/spec-ts";
import type { Availability, CallFailure, CapabilityUpdate, Occurrence, Outcome, Result } from "@acid-cat/spec-ts";

import type { AnyCapability, AnyEventDefinition, App, Decode, DecodedEvent } from "./app.ts";
import type { StandardSchemaV1 } from "./standard-schema.ts";

export interface SubscribeOptions {
  /** Abort to cancel the subscription. The occurrences then end with no error. */
  readonly signal?: AbortSignal | undefined;
  /** Start after this position (spec/events.md#resuming). */
  readonly cursor?: string | undefined;
  /** Send no occurrence that is older than this number of milliseconds. */
  readonly maxAgeMs?: number | undefined;
}

/**
 * The operations of a target (spec/invocation.md#forwarding): a session, the client of a server, or a provider that the
 * program writes, for example one that wraps a client. No method rejects: a problem is a call failure.
 */
export interface Provider {
  /** The capabilities of the target, by id, with their availability. A capability that is not in the map is not served. */
  capabilities(options?: { readonly signal?: AbortSignal | undefined }): Promise<ReadonlyMap<string, Availability> | CallFailure>;
  /** Call a capability. Abort the signal to cancel the call. */
  invoke(id: string, input: unknown, options?: { readonly signal?: AbortSignal | undefined }): Promise<Outcome<unknown, unknown>>;
  /**
   * Subscribe to an event. The result is the occurrences, or the call failure that refuses the subscription. The
   * occurrences reject with a `CallFailureError` when the subscription ends with a call failure.
   */
  subscribe(id: string, input: unknown, options?: SubscribeOptions): Promise<AsyncIterable<Occurrence> | CallFailure>;
  /** Read the current state of a capability in its JSON form. */
  state?(id: string, options?: { readonly signal?: AbortSignal | undefined }): Promise<{ readonly ok: true; readonly value: unknown } | CallFailure>;
  /**
   * Follow live capability availability and state updates of the target. The iterable yields the initial availability
   * snapshot, the initial state of each stateful capability, and subsequent updates as they change.
   */
  observe?(options?: { readonly signal?: AbortSignal | undefined }): Promise<AsyncIterable<CapabilityUpdate> | CallFailure>;
  readonly attachmentStore?: AttachmentStore | undefined;
}

/** The operation of a provider that a call of a `lazyProviderWith` makes. */
export type ProviderCall =
  | { readonly operation: "capabilities" }
  | { readonly operation: "invoke"; readonly id: string; readonly input: unknown }
  | { readonly operation: "subscribe"; readonly id: string; readonly input: unknown }
  | { readonly operation: "state"; readonly id: string }
  | { readonly operation: "observe" };

/**
 * A provider that calls `connect` on the first call that reaches it, and gives each call to the provider that `connect`
 * gives. `connect` runs at most one time: a call that is cancelled while `connect` runs does not stop it, and the next
 * call waits for the same result. When `connect` gives a call failure, each call that needs the provider ends with it.
 * Like a method of a provider, `connect` does not reject. Give it to `forwardRest`, so that `--help` and the
 * capabilities that the program runs itself do not connect.
 */
export function lazyProvider(connect: () => Promise<Provider | CallFailure>): Provider {
  return lazyProviderWith(
    async () => {
      const connected = await connect();
      return "kind" in connected ? { ok: false, error: connected } : { ok: true, value: connected };
    },
    (failure) => failure,
  );
}

/**
 * A `lazyProvider` whose `connect` resolves to a result: the provider, or an error of the program. `refuse` gives each
 * call that needs the provider its call failure from that error and the call. `connect` still runs at most one time.
 */
export function lazyProviderWith<Failure>(connect: () => Promise<Result<Provider, Failure>>, refuse: (error: Failure, call: ProviderCall) => CallFailure): Provider {
  let connection: Promise<Result<Provider, Failure>> | undefined;
  const connected = (signal: AbortSignal | undefined) => untilAborted((connection ??= connect()), signal);
  const storeOf = async (signal: AbortSignal | undefined): Promise<AttachmentStore> => {
    const provider = await connected(signal);
    if (provider === undefined) throw new AttachmentError("store-error", "The attachment operation was cancelled.");
    if (!provider.ok) throw new AttachmentError("store-error", refuse(provider.error, { operation: "capabilities" }).message);
    if (provider.value.attachmentStore === undefined) throw new AttachmentError("store-error", "The provider does not support attachments.");
    return provider.value.attachmentStore;
  };
  const attachmentStore: AttachmentStore = {
    put: async (input) => (await storeOf(input.signal)).put(input),
    get: async (handle, owner, options) => (await storeOf(options?.signal)).get(handle, owner, options),
    head: async (handle, owner, options) => (await storeOf(options?.signal)).head(handle, owner, options),
    keep: async (handle, owner) => (await storeOf(undefined)).keep(handle, owner),
    delete: async (handle, owner, options) => (await storeOf(undefined)).delete(handle, owner, options),
  };
  return {
    attachmentStore,
    capabilities: async (options) => {
      const provider = await connected(options?.signal);
      if (provider === undefined) return callFailure("cancelled", "The call was cancelled.");
      return provider.ok ? provider.value.capabilities(options) : refuse(provider.error, { operation: "capabilities" });
    },
    invoke: async (id, input, options) => {
      const provider = await connected(options?.signal);
      if (provider === undefined) return callFailure("cancelled", "The call was cancelled.");
      return provider.ok ? provider.value.invoke(id, input, options) : refuse(provider.error, { operation: "invoke", id, input });
    },
    subscribe: async (id, input, options) => {
      const provider = await connected(options?.signal);
      if (provider === undefined) return callFailure("cancelled", "The subscription was cancelled.");
      return provider.ok ? provider.value.subscribe(id, input, options) : refuse(provider.error, { operation: "subscribe", id, input });
    },
    state: async (id, options) => {
      const provider = await connected(options?.signal);
      if (provider === undefined) return callFailure("cancelled", "The call was cancelled.");
      if (!provider.ok) return refuse(provider.error, { operation: "state", id });
      return provider.value.state === undefined ? callFailure("unknown-capability", `There is no state for capability ${id}.`) : provider.value.state(id, options);
    },
    observe: async (options) => {
      const provider = await connected(options?.signal);
      if (provider === undefined) return callFailure("cancelled", "The stream was cancelled.");
      if (!provider.ok) return refuse(provider.error, { operation: "observe" });
      return provider.value.observe === undefined ? callFailure("unknown-capability", "The provider does not stream capability updates.") : provider.value.observe(options);
    },
  };
}

async function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T | undefined> {
  if (signal === undefined) return promise;
  if (signal.aborted) return undefined;
  const settled = new AbortController();
  const aborted = new Promise<undefined>((resolve) => signal.addEventListener("abort", () => resolve(undefined), { once: true, signal: settled.signal }));
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    settled.abort();
  }
}

export type ForwardedCapability<Context = never> = Omit<AnyCapability<Context>, "decode" | "forwardedTo" | "availability" | "state"> & {
  readonly state?: { readonly schema: StandardSchemaV1 } | undefined;
};
export type ForwardedEvent = Omit<AnyEventDefinition, "decode" | "forwardedTo">;

export type ForwardedCapabilityDefinition<Declaration extends ForwardedCapability, Context = unknown> = Omit<Declaration, "availability"> & {
  readonly availability?: undefined;
  readonly forwardedTo: (context: Context) => Provider;
  readonly decode: Decode<Context>;
};

export type ForwardedEventDefinition<Declaration extends ForwardedEvent, Context = unknown> = Declaration & {
  readonly forwardedTo: (context: Context) => Provider;
  readonly decode: (input: unknown) => Promise<DecodedEvent<Context>>;
};

/**
 * A capability whose calls go to a provider, for example the client of a server. `provider` gets the context of the
 * session, so a program can give each session its own provider. The input schema checks the input, and the provider
 * gets the input unchanged, or `{}` when there is no input schema. On external calls, the outcome of the provider is
 * the outcome of the call without schema checks. Typed calls through `session.handle` or `session.call` validate the
 * value and failures against the declaration's schemas. The availability is the one that the provider gives in
 * `capabilities`, and when the provider implements `observe`, the session forwards live availability updates and
 * capability state snapshots.
 */
export function forwardCapability<Context, const Declaration extends ForwardedCapability<Context>>(
  declaration: Declaration,
  provider: (context: Context) => Provider,
): ForwardedCapabilityDefinition<Declaration, Context> {
  const { id, input, state } = declaration;
  return derivedFrom(declaration, {
    ...declaration,
    availability: undefined,
    ...(state === undefined ? {} : { state: { schema: state.schema } }),
    forwardedTo: provider,
    decode: async (value) => {
      const issues = await issuesOf(input, value);
      if (issues !== undefined) return { issues };
      return { start: (call) => provider(call.context).invoke(id, input === undefined ? {} : value, { signal: call.signal }) };
    },
  });
}

/**
 * An event whose subscriptions go to a provider. Each occurrence of the provider is an occurrence of the event, with
 * its cursor. On external subscriptions, the payload schema does not check occurrences; typed subscriptions through
 * `session.eventHandle` validate each payload against the declaration's payload schema. The cursor and `maxAgeMs` of
 * the client go to the provider. A refusal of the provider refuses the subscription with its kind, and a call failure
 * of its occurrences ends the subscription with `internal`.
 */
export function forwardEvent<Context, const Declaration extends ForwardedEvent>(
  declaration: Declaration,
  provider: (context: Context) => Provider,
): ForwardedEventDefinition<Declaration, Context> {
  const { id, input } = declaration;
  return derivedFrom(declaration, {
    ...declaration,
    forwardedTo: provider,
    decode: async (value) => {
      const issues = await issuesOf(input, value);
      if (issues !== undefined) return { issues };
      return { start: (subscription) => provider(subscription.context).subscribe(id, input === undefined ? {} : value, subscription) };
    },
  });
}

/** The capabilities and events of a catalog, with no work. `acid-cat generate --core ts` writes them in `declarations`. */
export interface Declarations {
  readonly capabilities: readonly ForwardedCapability<never>[];
  readonly events?: readonly ForwardedEvent[] | undefined;
}

/**
 * The application with each capability and event of `declarations` that it does not have forwarded to the provider,
 * as `forwardCapability` and `forwardEvent` do. Give a handler to each capability and event that the program runs
 * itself, and forward the rest with one call.
 */
export function forwardRest<Context>(app: App<Context>, declarations: Declarations, provider: (context: Context) => Provider): App<Context> {
  const rest = undeclared(app, declarations);
  return {
    ...app,
    capabilities: [...app.capabilities, ...rest.capabilities.map((declaration) => forwardCapability(declaration, provider))],
    events: [...(app.events ?? []), ...rest.events.map((declaration) => forwardEvent(declaration, provider))],
  };
}

async function issuesOf(schema: StandardSchemaV1 | undefined, value: unknown): Promise<readonly StandardSchemaV1.Issue[] | undefined> {
  if (schema === undefined) return isJsonObject(value) ? undefined : [{ message: "Expected an object." }];
  return (await schema["~standard"].validate(value)).issues;
}
