import { useNuxtApp } from "#app";
import { callFailure } from "@acid-cat/core-ts";
import type {
  EmptyInput,
  FailureOf,
  ForwardedCapability,
  Occurrence,
  Session,
  SessionCapability,
  SessionEvent,
  StandardSchemaV1,
} from "@acid-cat/core-ts";
import { isCallFailure } from "@acid-cat/spec-ts";
import type { Outcome } from "@acid-cat/spec-ts";
import { toValue } from "vue";
import type { MaybeRefOrGetter } from "vue";

import {
  createCapabilityComposable,
  createEventComposable,
  isPromiseLike,
  isReadOnlyCapability,
  useSharedWebMcp,
} from "../../shared/composables";
import type {
  UseCapabilityOptions,
  UseCapabilityReturn,
  UseEventOptions,
  UseEventReturn,
  WebMcpController,
} from "../../shared/types";
import type { AcidCatTsContext } from "../plugin";

function requireTsContext(): AcidCatTsContext {
  const nuxtApp = useNuxtApp();
  const context = nuxtApp.$acidCat;
  if (context === undefined) {
    throw new Error("@acid-cat/nuxt: no AcidCat core-ts session is available (configure acidCat.http in nuxt.config.ts).");
  }
  return context;
}

export function useAcidCatSession(): Session {
  return requireTsContext().session;
}

export function useWebMcp(): WebMcpController {
  return useSharedWebMcp();
}

function finalizeOutputValidation(validated: StandardSchemaV1.Result<unknown>): Outcome<unknown, unknown> {
  if ("issues" in validated && validated.issues !== undefined) {
    const detail = validated.issues.map((issue) => issue.message).join("; ");
    return callFailure("internal", `The response did not match the output schema: ${detail}`);
  }
  return { ok: true, value: validated.value };
}

function finalizeFailureValidation(tag: string, validated: StandardSchemaV1.Result<unknown>): Outcome<unknown, unknown> {
  if ("issues" in validated && validated.issues !== undefined) {
    const detail = validated.issues.map((issue) => issue.message).join("; ");
    return callFailure("internal", `The failure "${tag}" did not match its schema: ${detail}`);
  }
  const tagged = Object.assign({ _tag: tag }, typeof validated.value === "object" && validated.value !== null ? validated.value : {});
  return { ok: false, error: tagged };
}

function decodeWireOutcome<Input = EmptyInput, Value = null, Failures = {}, State = never>(
  declaration: SessionCapability<unknown, Input, Value, Failures, State>,
  wire: Outcome<unknown, unknown>,
): Outcome<Value, FailureOf<Failures>> | Promise<Outcome<Value, FailureOf<Failures>>>;
function decodeWireOutcome(
  declaration: ForwardedCapability,
  wire: Outcome<unknown, unknown>,
): Outcome<unknown, unknown> | Promise<Outcome<unknown, unknown>> {
  if (isCallFailure(wire)) return wire;
  if (wire.ok) {
    if (declaration.output === undefined) {
      return wire.value === null
        ? { ok: true, value: null }
        : callFailure("internal", "Expected null output for a capability without an output schema.");
    }
    const validated = declaration.output["~standard"].validate(wire.value);
    if (isPromiseLike(validated)) {
      return Promise.resolve(validated).then(finalizeOutputValidation);
    }
    return finalizeOutputValidation(validated);
  }
  const errorWire = wire.error;
  if (typeof errorWire !== "object" || errorWire === null || !("_tag" in errorWire) || typeof errorWire._tag !== "string") {
    return callFailure("internal", "The failure payload has no _tag.");
  }
  const tag = errorWire._tag;
  const schema: StandardSchemaV1 | undefined = declaration.failures?.[tag];
  if (schema === undefined) {
    return callFailure("internal", `Unknown failure tag "${tag}".`);
  }
  const validated = schema["~standard"].validate(errorWire);
  if (isPromiseLike(validated)) {
    return Promise.resolve(validated).then((resolved) => finalizeFailureValidation(tag, resolved));
  }
  return finalizeFailureValidation(tag, validated);
}

export function useCapability<Input = EmptyInput, Value = null, Failures = {}, State = never>(
  declaration: SessionCapability<unknown, Input, Value, Failures, State>,
  input?: MaybeRefOrGetter<Input>,
  options: UseCapabilityOptions = {},
): UseCapabilityReturn<Input, Value, FailureOf<Failures>, State> {
  const { session, ssrForwarding } = requireTsContext();
  const handle = session.handle(declaration);

  return createCapabilityComposable(
    {
      id: declaration.id,
      isReadOnly: isReadOnlyCapability(declaration),
      ssrForwarding,
      initialAvailability: handle.availability.getSnapshot(),
      initialState: handle.snapshot?.getSnapshot(),
      call: (callInput, signal) => session.call(declaration, callInput, { signal }),
      fetchWire: async (callInput) => {
        const [outcome, listed] = await Promise.all([
          session.invoke(declaration.id, callInput),
          session.capabilities(),
        ]);
        const availability = listed.get(declaration.id) ?? handle.availability.getSnapshot();
        return { kind: "outcome", outcome, availability };
      },
      decodeWire: (outcome) => decodeWireOutcome(declaration, outcome),
      subscribeAvailability: (listener) => {
        const sub = handle.availability.subscribe(listener);
        return () => sub.unsubscribe();
      },
      subscribeState:
        handle.snapshot === undefined
          ? undefined
          : (listener) => {
              const sub = handle.snapshot?.subscribe(listener);
              return () => sub?.unsubscribe();
            },
    },
    input,
    options,
  );
}

export function useEvent<Input = EmptyInput, Payload = EmptyInput>(
  declaration: SessionEvent<unknown, Input, Payload>,
  input?: MaybeRefOrGetter<Input>,
  options: UseEventOptions = {},
): UseEventReturn<Payload> {
  const { session } = requireTsContext();
  const handle = session.eventHandle(declaration);

  function subscribeWithOptionalInput(
    targetHandle: typeof handle,
    providedInput: MaybeRefOrGetter<Input> | undefined,
    subscribeOptions: { readonly signal: AbortSignal; readonly cursor?: string | undefined; readonly maxAgeMs?: number | undefined },
  ): Promise<AsyncIterable<Occurrence<Payload>>>;
  function subscribeWithOptionalInput(
    targetHandle: {
      subscribe(
        input: unknown,
        options?: { readonly signal?: AbortSignal; readonly cursor?: string; readonly maxAgeMs?: number },
      ): Promise<AsyncIterable<Occurrence<unknown>>>;
    },
    providedInput: MaybeRefOrGetter<unknown>,
    subscribeOptions: { readonly signal: AbortSignal; readonly cursor?: string | undefined; readonly maxAgeMs?: number | undefined },
  ): Promise<AsyncIterable<Occurrence<unknown>>> {
    const resolved = providedInput !== undefined ? toValue(providedInput) : {};
    return targetHandle.subscribe(resolved, subscribeOptions);
  }

  return createEventComposable(
    {
      run: async ({ cursor, maxAgeMs, signal, onOpen, onOccurrence }) => {
        const stream = await subscribeWithOptionalInput(handle, input, {
          signal,
          ...(cursor === undefined ? {} : { cursor }),
          ...(maxAgeMs === undefined ? {} : { maxAgeMs }),
        });
        if (signal.aborted) return;
        onOpen();
        for await (const occurrence of stream) {
          if (signal.aborted) break;
          onOccurrence(occurrence);
        }
      },
    },
    input,
    options,
  );
}
