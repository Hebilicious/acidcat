import type { Availability, CallFailure, Occurrence } from "@acid-cat/spec-ts";
import type { ComputedRef } from "vue";

import type { WebMcpActivity } from "./webmcp-host";

export type CapabilityStatus = "idle" | "pending" | "value" | "failure" | "call-failure";

export interface UseCapabilityOptions {
  /** Override whether the capability auto-runs on SSR / mount. Defaults to `declaration.readOnly === true`. */
  readonly immediate?: boolean | undefined;
  /** Override whether an in-flight call is aborted on scope dispose. Defaults to `declaration.readOnly === true`. */
  readonly abortOnUnmount?: boolean | undefined;
  /** Optional key suffix to disambiguate `useAsyncData` entries. */
  readonly key?: string | undefined;
}

export interface UseCapabilityReturn<Input, Value, Failure, State> {
  readonly status: ComputedRef<CapabilityStatus>;
  readonly value: ComputedRef<Value | undefined>;
  readonly failure: ComputedRef<Failure | undefined>;
  readonly callFailure: ComputedRef<CallFailure | undefined>;
  readonly available: ComputedRef<boolean>;
  readonly reason: ComputedRef<string | undefined>;
  readonly state: ComputedRef<State | undefined>;
  readonly execute: (input?: Input) => Promise<void>;
  readonly abort: () => void;
}

export type EventStreamStatus = "idle" | "connecting" | "open" | "closed" | "error";

export interface UseEventOptions {
  /** Maximum number of occurrences retained in `occurrences`. Defaults to `100`. */
  readonly maxOccurrences?: number | undefined;
  /** Maximum age in milliseconds when resuming a subscription. */
  readonly maxAgeMs?: number | undefined;
  /** Start subscribing automatically on client mount. Defaults to `true`. */
  readonly immediate?: boolean | undefined;
}

export interface UseEventReturn<Payload> {
  readonly status: ComputedRef<EventStreamStatus>;
  readonly occurrences: ComputedRef<readonly Occurrence<Payload>[]>;
  readonly latest: ComputedRef<Occurrence<Payload> | undefined>;
  readonly callFailure: ComputedRef<CallFailure | undefined>;
  readonly close: () => void;
  readonly reconnect: () => void;
}

export type WebMcpPhase = "no-host" | "loading" | "reconciling" | "ready" | "failed" | "closing" | "disposed";

export interface WebMcpController {
  readonly phase: ComputedRef<WebMcpPhase>;
  readonly message: ComputedRef<string | null>;
  readonly activities: ComputedRef<readonly WebMcpActivity[]>;
  readonly retry: () => void;
  readonly remove: () => Promise<void>;
  readonly stop: (id?: string) => void;
}

export interface WireCapabilityPayload {
  readonly kind: "outcome";
  readonly outcome:
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false; readonly error: unknown }
    | CallFailure;
  readonly availability: Availability;
}
