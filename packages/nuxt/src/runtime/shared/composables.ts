import { useAsyncData, useNuxtApp } from "#app";
import { CallFailureError, callFailure, isCallFailure } from "@acid-cat/spec-ts";
import type { Availability, CallFailure, Occurrence, Outcome } from "@acid-cat/spec-ts";
import { computed, onMounted, onScopeDispose, ref, shallowRef, toValue, watch } from "vue";
import type { MaybeRefOrGetter, ShallowRef } from "vue";

import { stableSerialize } from "./fetch";
import type {
  CapabilityStatus,
  EventStreamStatus,
  UseCapabilityOptions,
  UseCapabilityReturn,
  UseEventOptions,
  UseEventReturn,
  WebMcpController,
  WebMcpPhase,
  WireCapabilityPayload,
} from "./types";
import type { WebMcpActivity } from "./webmcp-host";

export function isReadOnlyCapability(value: object): boolean {
  return "readOnly" in value && value.readOnly === true;
}

export function isPromiseLike<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
  return typeof value === "object" && value !== null && "then" in value && typeof value.then === "function";
}

export interface MutableWebMcpController {
  readonly controller: WebMcpController;
  readonly setStatus: (phase: WebMcpPhase, message: string | null) => void;
  readonly setActivities: (activities: readonly WebMcpActivity[]) => void;
}

export function createWebMcpController(actions: {
  readonly retry: () => void;
  readonly remove: () => Promise<void>;
  readonly stop: (id?: string) => void;
}): MutableWebMcpController {
  const phase = ref<WebMcpPhase>("no-host");
  const message = ref<string | null>(null);
  const activities = shallowRef<readonly WebMcpActivity[]>([]);

  return {
    controller: {
      phase: computed(() => phase.value),
      message: computed(() => message.value),
      activities: computed(() => activities.value),
      retry: actions.retry,
      remove: actions.remove,
      stop: actions.stop,
    },
    setStatus(nextPhase, nextMessage) {
      phase.value = nextPhase;
      message.value = nextMessage;
    },
    setActivities(nextActivities) {
      activities.value = nextActivities;
    },
  };
}

export function useSharedWebMcp(): WebMcpController {
  const nuxtApp = useNuxtApp();
  const existing = nuxtApp.$acidCatWebMcp;
  if (existing !== undefined) return existing;
  return createWebMcpController({
    retry: () => undefined,
    remove: async () => undefined,
    stop: () => undefined,
  }).controller;
}

export interface CapabilityDriver<Value, Failure, State> {
  readonly id: string;
  readonly isReadOnly: boolean;
  readonly ssrForwarding: boolean;
  readonly initialAvailability: Availability;
  readonly initialState: State | undefined;
  readonly call: (input: unknown, signal: AbortSignal) => Promise<Outcome<Value, Failure>>;
  readonly fetchWire: (input: unknown) => Promise<WireCapabilityPayload>;
  readonly decodeWire: (outcome: Outcome<unknown, unknown>) => Outcome<Value, Failure> | Promise<Outcome<Value, Failure>>;
  readonly subscribeAvailability?: ((listener: (next: Availability) => void) => () => void) | undefined;
  readonly subscribeState?: ((listener: (next: State | undefined) => void) => () => void) | undefined;
}

export function createCapabilityComposable<Input, Value, Failure, State>(
  driver: CapabilityDriver<Value, Failure, State>,
  input: MaybeRefOrGetter<Input> | undefined,
  options: UseCapabilityOptions = {},
): UseCapabilityReturn<Input, Value, Failure, State> {
  const immediate = options.immediate ?? driver.isReadOnly;
  const abortOnUnmount = options.abortOnUnmount ?? driver.isReadOnly;

  const status = ref<CapabilityStatus>("idle");
  const value: ShallowRef<Value | undefined> = shallowRef(undefined);
  const failure: ShallowRef<Failure | undefined> = shallowRef(undefined);
  const callFailureRef: ShallowRef<CallFailure | undefined> = shallowRef(undefined);
  const availability: ShallowRef<Availability> = shallowRef(driver.initialAvailability);
  const state: ShallowRef<State | undefined> = shallowRef(driver.initialState);

  const available = computed(() => availability.value.available);
  const reason = computed(() => (availability.value.available ? undefined : availability.value.reason));

  let activeController: AbortController | undefined;
  let manualExecution = false;

  const abort = () => {
    activeController?.abort();
    activeController = undefined;
  };

  const applyDecodedOutcome = (outcome: Outcome<Value, Failure>) => {
    if (isCallFailure(outcome)) {
      status.value = "call-failure";
      value.value = undefined;
      failure.value = undefined;
      callFailureRef.value = outcome;
      return;
    }
    if (outcome.ok) {
      status.value = "value";
      value.value = outcome.value;
      failure.value = undefined;
      callFailureRef.value = undefined;
      return;
    }
    status.value = "failure";
    value.value = undefined;
    failure.value = outcome.error;
    callFailureRef.value = undefined;
  };

  const applyWirePayload = (payload: WireCapabilityPayload): Promise<void> | void => {
    availability.value = payload.availability;
    const decoded = driver.decodeWire(payload.outcome);
    if (isPromiseLike(decoded)) {
      return Promise.resolve(decoded).then((resolved) => {
        applyDecodedOutcome(resolved);
      });
    }
    applyDecodedOutcome(decoded);
  };

  const currentUnknownInput = (override?: Input): unknown => {
    if (override !== undefined) return override;
    if (input !== undefined) return toValue(input);
    return {};
  };

  const execute = async (override?: Input): Promise<void> => {
    manualExecution = true;
    abort();
    const controller = new AbortController();
    activeController = controller;
    status.value = "pending";
    callFailureRef.value = undefined;
    try {
      const outcome = await driver.call(currentUnknownInput(override), controller.signal);
      if (activeController !== controller) return;
      applyDecodedOutcome(outcome);
    } catch (error: unknown) {
      if (activeController !== controller) return;
      applyDecodedOutcome(
        controller.signal.aborted
          ? callFailure("cancelled", "The capability call was cancelled.")
          : error instanceof CallFailureError
            ? { kind: error.kind, message: error.message }
            : callFailure("internal", error instanceof Error ? error.message : "The capability call failed."),
      );
    } finally {
      if (activeController === controller) {
        activeController = undefined;
      }
    }
  };

  if (immediate && driver.isReadOnly && (import.meta.client || driver.ssrForwarding)) {
    const initialInput = currentUnknownInput();
    const asyncKey = `acid-cat:${driver.id}:${options.key ?? stableSerialize(initialInput)}`;
    const asyncData = useAsyncData<WireCapabilityPayload>(asyncKey, async () => {
      const payload = await driver.fetchWire(initialInput);
      if (!manualExecution) {
        await applyWirePayload(payload);
      }
      return payload;
    });

    if (asyncData.data.value !== undefined && asyncData.data.value !== null) {
      void applyWirePayload(asyncData.data.value);
    }

    if (import.meta.client) {
      watch(
        () => asyncData.data.value,
        (payload) => {
          if (payload === undefined || payload === null || manualExecution) return;
          void applyWirePayload(payload);
        },
      );
    }
  } else if (immediate && !driver.isReadOnly && import.meta.client) {
    onMounted(() => {
      void execute();
    });
  }

  if (import.meta.client) {
    const stopAvail = driver.subscribeAvailability?.((next) => {
      availability.value = next;
    });
    const stopState = driver.subscribeState?.((next) => {
      state.value = next;
    });

    if (input !== undefined && immediate) {
      watch(
        () => stableSerialize(toValue(input)),
        () => {
          void execute();
        },
      );
    }

    onScopeDispose(() => {
      stopAvail?.();
      stopState?.();
      if (abortOnUnmount) abort();
    });
  }

  return {
    status: computed(() => status.value),
    value: computed(() => value.value),
    failure: computed(() => failure.value),
    callFailure: computed(() => callFailureRef.value),
    available,
    reason,
    state: computed(() => state.value),
    execute,
    abort,
  };
}

export interface EventDriver<Payload> {
  readonly run: (params: {
    readonly cursor?: string | undefined;
    readonly maxAgeMs?: number | undefined;
    readonly signal: AbortSignal;
    readonly onOpen: () => void;
    readonly onOccurrence: (occurrence: Occurrence<Payload>) => void;
  }) => Promise<void>;
}

export function createEventComposable<Input, Payload>(
  driver: EventDriver<Payload>,
  input: MaybeRefOrGetter<Input> | undefined,
  options: UseEventOptions = {},
): UseEventReturn<Payload> {
  const maxOccurrences = Math.max(1, options.maxOccurrences ?? 100);
  const immediate = options.immediate ?? true;

  const status = ref<EventStreamStatus>("idle");
  const occurrences: ShallowRef<readonly Occurrence<Payload>[]> = shallowRef([]);
  const callFailureRef: ShallowRef<CallFailure | undefined> = shallowRef(undefined);
  const latest = computed(() => occurrences.value.at(-1));

  let activeController: AbortController | undefined;
  let lastCursor: string | undefined;
  let disposed = false;

  const close = () => {
    activeController?.abort();
    activeController = undefined;
    if (status.value !== "idle") status.value = "closed";
  };

  const start = async (cursor?: string) => {
    if (!import.meta.client || disposed) return;
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    status.value = "connecting";
    callFailureRef.value = undefined;

    try {
      await driver.run({
        ...(cursor === undefined ? {} : { cursor }),
        ...(options.maxAgeMs === undefined ? {} : { maxAgeMs: options.maxAgeMs }),
        signal: controller.signal,
        onOpen: () => {
          if (activeController === controller && !disposed) {
            status.value = "open";
          }
        },
        onOccurrence: (occurrence) => {
          if (activeController !== controller || disposed) return;
          if (occurrence.cursor !== undefined) lastCursor = occurrence.cursor;
          const next = [...occurrences.value, occurrence];
          occurrences.value = next.length > maxOccurrences ? next.slice(-maxOccurrences) : next;
        },
      });
      if (activeController === controller && !disposed) {
        status.value = "closed";
      }
    } catch (error: unknown) {
      if (activeController !== controller || disposed) return;
      status.value = "error";
      callFailureRef.value =
        error instanceof CallFailureError
          ? { kind: error.kind, message: error.message }
          : callFailure("internal", error instanceof Error ? error.message : "The event subscription failed.");
    }
  };

  const reconnect = () => {
    void start(lastCursor);
  };

  if (import.meta.client) {
    if (immediate) {
      onMounted(() => {
        void start();
      });
    }
    if (input !== undefined) {
      watch(
        () => stableSerialize(toValue(input)),
        () => {
          lastCursor = undefined;
          occurrences.value = [];
          if (immediate) void start();
        },
      );
    }
    onScopeDispose(() => {
      disposed = true;
      close();
    });
  }

  return {
    status: computed(() => status.value),
    occurrences: computed(() => occurrences.value),
    latest,
    callFailure: computed(() => callFailureRef.value),
    close,
    reconnect,
  };
}
