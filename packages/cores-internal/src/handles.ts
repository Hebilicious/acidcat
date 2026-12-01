import { CallFailureError, callFailure } from "@acid-cat/spec-ts";
import type { Availability } from "@acid-cat/spec-ts";

interface Observable<T> {
  readonly getSnapshot: () => T;
  readonly subscribe: (listener: (value: T) => void) => { readonly unsubscribe: () => void };
}

interface Declared {
  readonly id: string;
  readonly description: string;
}

export const constant = <T>(value: T): Observable<T> => ({ getSnapshot: () => value, subscribe: () => ({ unsubscribe() {} }) });

/** An observable that gives a copy of each value of `source`, so that a listener cannot change the value of another. */
export const detached = <T>(source: Observable<T>): Observable<T> => ({
  getSnapshot: () => structuredClone(source.getSnapshot()),
  subscribe: (listener) => source.subscribe((value) => listener(structuredClone(value))),
});

/** The handle of a capability that is not in the target of the session: it is unavailable, and each call fails. */
export function capabilityOutsideTarget(capability: Declared) {
  const failure = callFailure("unknown-capability", `There is no capability ${capability.id}.`);
  const unavailable: Availability = { available: false, reason: failure.message };
  const reject = () => Promise.reject(new CallFailureError(failure));
  return { id: capability.id, description: capability.description, audience: [], availability: constant(unavailable), execute: reject, invokeExternal: reject };
}

/** The handle of an event that is not in the target of the session: each subscription fails. */
export function eventOutsideTarget(event: Declared) {
  const reject = () => Promise.reject(new CallFailureError(callFailure("unknown-capability", `There is no event ${event.id}.`)));
  return { id: event.id, description: event.description, audience: [], subscribe: reject, subscribeExternal: reject };
}
