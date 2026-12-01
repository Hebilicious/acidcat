import type { Availability, CallFailure, Occurrence, Outcome } from "@acid-cat/spec-ts";

import type { AnyCapability, AnyEventDefinition, App } from "./app.ts";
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
}

export type ForwardedCapability<Context> = Omit<AnyCapability<Context>, "decode" | "forwardedTo" | "availability" | "state"> & {
  readonly state?: { readonly schema: StandardSchemaV1 } | undefined;
};
export type ForwardedEvent = Omit<AnyEventDefinition, "decode" | "forwardedTo">;

/**
 * A capability whose calls go to a provider, for example the client of a server. `provider` gets the context of the
 * session, so a program can give each session its own provider. The input schema checks the input, and the provider
 * gets the input unchanged, or `{}` when there is no input schema. The outcome of the provider is the outcome of the
 * call, and the schemas do not check it: its value, its failure, or its call failure with the same kind and message.
 * The availability is the one that the provider gives in `capabilities`. The capability keeps its state schema in the
 * catalog, and has no state in a session.
 */
export function forwardCapability<Context, const Declaration extends ForwardedCapability<Context>>(
  declaration: Declaration,
  provider: (context: Context) => Provider,
): Declaration & AnyCapability<Context> {
  const { id, input, state } = declaration;
  return {
    ...declaration,
    availability: undefined,
    ...(state === undefined ? {} : { state: { schema: state.schema } }),
    forwardedTo: provider,
    decode: async (value) => {
      const issues = await issuesOf(input, value);
      if (issues !== undefined) return { issues };
      return { start: (call) => provider(call.context).invoke(id, input === undefined ? {} : value, { signal: call.signal }) };
    },
  };
}

/**
 * An event whose subscriptions go to a provider. Each occurrence of the provider is an occurrence of the event, with
 * its cursor, and the payload schema does not check it. The cursor and `maxAgeMs` of the client go to the provider. A
 * refusal of the provider refuses the subscription with its kind, and a call failure of its occurrences ends the
 * subscription with `internal`.
 */
export function forwardEvent<Context, const Declaration extends ForwardedEvent>(
  declaration: Declaration,
  provider: (context: Context) => Provider,
): Declaration & AnyEventDefinition<Context> {
  const { id, input } = declaration;
  return {
    ...declaration,
    forwardedTo: provider,
    decode: async (value) => {
      const issues = await issuesOf(input, value);
      if (issues !== undefined) return { issues };
      return { start: (subscription) => provider(subscription.context).subscribe(id, input === undefined ? {} : value, subscription) };
    },
  };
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
  const ids = new Set([...app.capabilities, ...(app.events ?? [])].map(({ id }) => id));
  return {
    ...app,
    capabilities: [...app.capabilities, ...declarations.capabilities.filter(({ id }) => !ids.has(id)).map((declaration) => forwardCapability(declaration, provider))],
    events: [...(app.events ?? []), ...(declarations.events ?? []).filter(({ id }) => !ids.has(id)).map((declaration) => forwardEvent(declaration, provider))],
  };
}

async function issuesOf(schema: StandardSchemaV1 | undefined, value: unknown): Promise<readonly StandardSchemaV1.Issue[] | undefined> {
  if (schema === undefined) return undefined;
  return (await schema["~standard"].validate(value)).issues;
}
