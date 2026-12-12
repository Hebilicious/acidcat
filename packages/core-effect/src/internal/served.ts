import type { Availability, CallFailure, Outcome } from "@acid-cat/spec-ts";
import type { Effect, Option, SubscriptionRef } from "effect";

import type { Readable } from "../Capability.ts";

export interface ObservedLifecycle {
  readonly retain: Effect.Effect<void>;
  readonly release: Effect.Effect<void>;
}

export interface ServedRefs {
  readonly denied: (id: string) => CallFailure | undefined;
  readonly availability: (id: string) => SubscriptionRef.SubscriptionRef<Availability> | undefined;
  readonly availabilityLifecycle: (id: string) => ObservedLifecycle | undefined;
  readonly state: (id: string) => Readable<unknown> | undefined;
  readonly forwardedState: (id: string) => { readonly ref: Readable<Option.Option<unknown>>; readonly lifecycle: ObservedLifecycle } | undefined;
  readonly execute: (id: string, input: unknown) => Effect.Effect<Outcome<unknown, unknown>>;
  readonly serves: (capability: { readonly id: string }) => boolean;
  readonly servesEvent: (event: { readonly id: string }) => boolean;
}

const sessions = new WeakMap<object, ServedRefs>();

export const register = (session: object, refs: ServedRefs): void => void sessions.set(session, refs);

export function refsOf(session: object): ServedRefs {
  const refs = sessions.get(session);
  if (refs === undefined) throw new Error("The session did not come from Session.make.");
  return refs;
}
