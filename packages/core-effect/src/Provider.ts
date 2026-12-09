import { AttachmentError } from "@acid-cat/shared-ts/attachments";
import type { AttachmentStore } from "@acid-cat/shared-ts/attachments";
import { callFailure } from "@acid-cat/spec-ts";
import type { Availability, CapabilityUpdate, Occurrence, Outcome, Resume } from "@acid-cat/spec-ts";
import { Context, Effect, Fiber } from "effect";
import type { Scope, Stream } from "effect";

import { CallFailed } from "./Session.ts";

export type { CapabilityUpdate } from "@acid-cat/spec-ts";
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
  /** Read the current state of a capability in its JSON form. */
  readonly readState?: (id: string) => Effect.Effect<unknown, CallFailed>;
  /**
   * Follow live capability availability and state updates of the target. The stream emits the initial availability
   * snapshot, the initial state of each stateful capability, and subsequent updates as they change.
   */
  readonly observe?: Effect.Effect<Stream.Stream<CapabilityUpdate, CallFailed>, CallFailed, Scope.Scope>;
  readonly attachmentStore?: AttachmentStore | undefined;
}

/**
 * The provider that `Capability.forward` and `Event.forward` use when they get no provider. Give it with a layer, for
 * example `Layer.succeed(Provider.Provider, Http.client(url))`, or a per-request layer to give each session its own.
 */
export class Provider extends Context.Service<Provider, Shape>()("@acid-cat/core-effect/Provider") {}

/** The operation of a provider that an operation of a `Provider.lazyWith` makes. */
export type Call =
  | { readonly operation: "capabilities" }
  | { readonly operation: "invoke"; readonly id: string; readonly input: unknown }
  | { readonly operation: "subscribe"; readonly id: string; readonly input: unknown }
  | { readonly operation: "state"; readonly id: string }
  | { readonly operation: "observe" };

/**
 * A provider that runs `connect` on the first operation that reaches it, and gives each operation to the provider that
 * `connect` gives. `connect` runs at most one time: an operation that is interrupted while `connect` runs does not stop
 * it, and the next operation waits for the same result. When `connect` fails, each operation that needs the provider
 * ends with that call failure. Give it with a layer, `Layer.effect(Provider.Provider, Provider.lazy(connect))`, to
 * `App.forwardRest`, so that `--help` and the capabilities that the program runs itself do not connect.
 */
export const lazy = <R>(connect: Effect.Effect<Shape, CallFailed, R>): Effect.Effect<Shape, never, R> => lazyWith(connect, (failed) => failed);

/**
 * A `Provider.lazy` whose `connect` fails with an error of the program, and `refuse` gives each operation that needs the
 * provider its call failure from that error and the operation. `connect` still runs at most one time.
 */
export const lazyWith = <E, R>(connect: Effect.Effect<Shape, E, R>, refuse: (error: E, call: Call) => CallFailed): Effect.Effect<Shape, never, R> =>
  Effect.gen(function* () {
    const context = yield* Effect.context<R>();
    const connection = yield* Effect.cached(Effect.forkDetach(Effect.provideContext(connect, context)));
    const connected = (call: Call) =>
      connection.pipe(
        Effect.flatMap(Fiber.join),
        Effect.mapError((error) => refuse(error, call)),
      );
    const resolveStore = (): Promise<AttachmentStore> =>
      Effect.runPromise(
        connected({ operation: "capabilities" }).pipe(
          Effect.flatMap((provider) =>
            provider.attachmentStore === undefined
              ? Effect.fail(new AttachmentError("store-error", "The provider does not support attachments."))
              : Effect.succeed(provider.attachmentStore),
          ),
          Effect.mapError((error) => (error instanceof AttachmentError ? error : new AttachmentError("store-error", error.message))),
        ),
      );
    const attachmentStore: AttachmentStore = {
      put: async (input) => (await resolveStore()).put(input),
      get: async (handle, owner, options) => (await resolveStore()).get(handle, owner, options),
      head: async (handle, owner, options) => (await resolveStore()).head(handle, owner, options),
      keep: async (handle, owner) => (await resolveStore()).keep(handle, owner),
      delete: async (handle, owner, options) => (await resolveStore()).delete(handle, owner, options),
    };
    return {
      attachmentStore,
      capabilities: Effect.flatMap(connected({ operation: "capabilities" }), (provider) => provider.capabilities),
      invoke: (id, input) =>
        connected({ operation: "invoke", id, input }).pipe(
          Effect.flatMap((provider) => provider.invoke(id, input)),
          Effect.catchTag("CallFailed", (failed) => Effect.succeed(callFailure(failed.kind, failed.message))),
        ),
      subscribe: (id, input, options) => Effect.flatMap(connected({ operation: "subscribe", id, input }), (provider) => provider.subscribe(id, input, options)),
      readState: (id) =>
        Effect.flatMap(connected({ operation: "state", id }), (provider) =>
          provider.readState === undefined
            ? Effect.fail(new CallFailed(callFailure("unknown-capability", `There is no state for capability ${id}.`)))
            : provider.readState(id),
        ),
      observe: Effect.flatMap(connected({ operation: "observe" }), (provider) =>
        provider.observe === undefined
          ? Effect.fail(new CallFailed(callFailure("unknown-capability", "The provider does not stream capability updates.")))
          : provider.observe,
      ),
    };
  });
