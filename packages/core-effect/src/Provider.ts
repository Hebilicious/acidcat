import type { Availability, Occurrence, Outcome, Resume } from "@acid-cat/spec-ts";
import { Context } from "effect";
import type { Effect, Scope, Stream } from "effect";

import type { CallFailed } from "./Session.ts";

/** A capability of the target of a provider, with its availability. */
export type Listed = { readonly id: string } & Availability;

/**
 * The operations of a target (spec/invocation.md#forwarding): a session, the client of a server from `Http.client`, or
 * a provider that the program writes, for example one that wraps a client.
 */
export interface Shape {
  /** The capabilities of the target, with their availability. A capability that is not in the list is not served. */
  readonly capabilities: Effect.Effect<ReadonlyArray<Listed>, CallFailed>;
  /** Call a capability. The outcome is in its JSON form, and the effect never fails. Interrupt it to cancel the call. */
  readonly invoke: (id: string, input: unknown) => Effect.Effect<Outcome<unknown, unknown>>;
  /**
   * Subscribe to an event. The effect fails with the call failure before the first occurrence. The stream fails with
   * the call failure that ends the subscription. Close the scope, or interrupt the stream, to cancel the subscription.
   */
  readonly subscribe: (id: string, input: unknown, options?: Resume) => Effect.Effect<Stream.Stream<Occurrence, CallFailed>, CallFailed, Scope.Scope>;
}

/**
 * The provider that `Capability.forward` and `Event.forward` use when they get no provider. Give it with a layer, for
 * example `Layer.succeed(Provider.Provider, Http.client(url))`, or a per-request layer to give each session its own.
 */
export class Provider extends Context.Service<Provider, Shape>()("@acid-cat/core-effect/Provider") {}
