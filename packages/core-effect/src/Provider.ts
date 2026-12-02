import { callFailure } from "@acid-cat/spec-ts";
import type { Availability, Occurrence, Outcome, Resume } from "@acid-cat/spec-ts";
import { Context, Effect, Fiber } from "effect";
import type { Scope, Stream } from "effect";

import type { CallFailed } from "./Session.ts";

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
   * Subscribe to an event. The effect fails with the call failure that refuses the subscription. The stream fails with
   * the call failure that ends the subscription. Close the scope, or interrupt the stream, to cancel the subscription.
   */
  readonly subscribe: (id: string, input: unknown, options?: Resume) => Effect.Effect<Stream.Stream<Occurrence, CallFailed>, CallFailed, Scope.Scope>;
}

/**
 * The provider that `Capability.forward` and `Event.forward` use when they get no provider. Give it with a layer, for
 * example `Layer.succeed(Provider.Provider, Http.client(url))`, or a per-request layer to give each session its own.
 */
export class Provider extends Context.Service<Provider, Shape>()("@acid-cat/core-effect/Provider") {}

/**
 * A provider that runs `connect` on the first operation that reaches it, and gives each operation to the provider that
 * `connect` gives. `connect` runs at most one time: an operation that is interrupted while `connect` runs does not stop
 * it, and the next operation waits for the same result. When `connect` fails, each operation that needs the provider
 * ends with that call failure. Give it with a layer, `Layer.effect(Provider.Provider, Provider.lazy(connect))`, to
 * `App.forwardRest`, so that `--help` and the capabilities that the program runs itself do not connect.
 */
export const lazy = <R>(connect: Effect.Effect<Shape, CallFailed, R>): Effect.Effect<Shape, never, R> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<R>();
    const connection = yield* Effect.cached(Effect.forkDetach(Effect.provideContext(connect, context)));
    const connected = Effect.flatMap(connection, Fiber.join);
    return {
      capabilities: Effect.flatMap(connected, (provider) => provider.capabilities),
      invoke: (id, input) =>
        connected.pipe(
          Effect.flatMap((provider) => provider.invoke(id, input)),
          Effect.catchTag("CallFailed", (failed) => Effect.succeed(callFailure(failed.kind, failed.message))),
        ),
      subscribe: (id, input, options) => Effect.flatMap(connected, (provider) => provider.subscribe(id, input, options)),
    };
  });
