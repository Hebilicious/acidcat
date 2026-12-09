import { useNuxtApp } from "#app";
import { Session } from "@acid-cat/core-effect";
import type { Capability, Event, Handles } from "@acid-cat/core-effect";
import { AVAILABLE, callFailure, isCallFailure } from "@acid-cat/spec-ts";
import type { Availability, Outcome } from "@acid-cat/spec-ts";
import { Effect, Exit, Result, Schema, Scope, Stream } from "effect";
import { toValue } from "vue";
import type { MaybeRefOrGetter } from "vue";

import {
  createCapabilityComposable,
  createEventComposable,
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
import type { AcidCatEffectContext } from "../plugin";

function requireEffectContext(): AcidCatEffectContext {
  const nuxtApp = useNuxtApp();
  const context = nuxtApp.$acidCatEffect;
  if (context === undefined) {
    throw new Error(
      '@acid-cat/nuxt/effect: no AcidCat core-effect session is available (configure acidCat.core: "effect" and acidCat.http in nuxt.config.ts).',
    );
  }
  return context;
}

export interface EffectSessionTools {
  readonly session: Session.Session;
  readonly handles: ReadonlyMap<string, Handles.Handle>;
  readonly runPromise: <A, E>(effect: Effect.Effect<A, E>, options?: { readonly signal?: AbortSignal | undefined }) => Promise<A>;
}

export function useEffectSession(): EffectSessionTools {
  const context = requireEffectContext();
  return {
    session: context.session,
    handles: context.handles,
    runPromise: context.runPromise,
  };
}

export function useWebMcp(): WebMcpController {
  return useSharedWebMcp();
}

function decodeWireEffectOutcome<
  Input extends Capability.AnySchema = Schema.Codec<{}, never>,
  Output extends Capability.AnySchema = typeof Schema.Null,
  Failure extends Capability.AnySchema = typeof Schema.Never,
  State extends Capability.AnySchema = typeof Schema.Never,
>(
  declaration: Capability.Target<Input, Output, Failure, never, State>,
  wire: Outcome<unknown, unknown>,
): Outcome<Output["Type"], Failure["Type"]>;
function decodeWireEffectOutcome(
  declaration: Capability.Forwarded,
  wire: Outcome<unknown, unknown>,
): Outcome<unknown, unknown> {
  if (isCallFailure(wire)) return wire;
  if (wire.ok) {
    if (declaration.output === undefined) {
      return wire.value === null
        ? { ok: true, value: null }
        : callFailure("internal", "Expected null output for a capability without an output schema.");
    }
    const decoded = Schema.decodeUnknownResult(declaration.output)(wire.value);
    if (Result.isFailure(decoded)) {
      return callFailure("internal", `The response did not match the output schema: ${String(decoded.failure)}`);
    }
    return { ok: true, value: decoded.success };
  }
  const errorWire = wire.error;
  if (typeof errorWire !== "object" || errorWire === null || !("_tag" in errorWire) || typeof errorWire._tag !== "string") {
    return callFailure("internal", "The failure payload has no _tag.");
  }
  const tag = errorWire._tag;
  const schema = declaration.failures?.find((each) => Result.isSuccess(Schema.decodeUnknownResult(each)(errorWire)));
  if (schema === undefined) {
    return callFailure("internal", `Unknown or invalid failure "${tag}".`);
  }
  const decoded = Schema.decodeUnknownResult(schema)(errorWire);
  if (Result.isFailure(decoded)) {
    return callFailure("internal", `The failure "${tag}" did not match its schema: ${String(decoded.failure)}`);
  }
  return { ok: false, error: decoded.success };
}

function decodeStateValue<State extends Capability.AnySchema>(
  schema: State | undefined,
  wire: unknown,
): State["Type"] | undefined {
  if (schema === undefined || wire === undefined) return undefined;
  const decoded = Schema.decodeUnknownResult(schema)(wire);
  return Result.isSuccess(decoded) ? decoded.success : undefined;
}

export function useCapability<
  Input extends Capability.AnySchema = Schema.Codec<{}, never>,
  Output extends Capability.AnySchema = typeof Schema.Null,
  Failure extends Capability.AnySchema = typeof Schema.Never,
  State extends Capability.AnySchema = typeof Schema.Never,
>(
  declaration: Capability.Target<Input, Output, Failure, never, State>,
  input?: MaybeRefOrGetter<Input["Type"]>,
  options: UseCapabilityOptions = {},
): UseCapabilityReturn<Input["Type"], Output["Type"], Failure["Type"], State["Type"]> {
  const { session, handles, ssrForwarding, runPromise } = requireEffectContext();
  const handle = handles.get(declaration.id);

  return createCapabilityComposable(
    {
      id: declaration.id,
      isReadOnly: isReadOnlyCapability(declaration),
      ssrForwarding,
      initialAvailability: handle?.availability.getSnapshot() ?? AVAILABLE,
      initialState: decodeStateValue(declaration.state?.schema, handle?.snapshot?.getSnapshot()),
      call: (callInput, signal) =>
        runPromise(
          session.call(declaration, callInput).pipe(
            Effect.match({
              onSuccess: (val): Outcome<Output["Type"], Failure["Type"]> => ({ ok: true, value: val }),
              onFailure: (err): Outcome<Output["Type"], Failure["Type"]> =>
                err instanceof Session.CallFailed ? callFailure(err.kind, err.message) : { ok: false, error: err },
            }),
          ),
          { signal },
        ),
      fetchWire: async (callInput) => {
        const [outcome, listed] = await runPromise(Effect.all([session.invoke(declaration.id, callInput), session.capabilities]));
        const found = listed.find((each) => each.id === declaration.id);
        const availability: Availability =
          found === undefined
            ? (handle?.availability.getSnapshot() ?? AVAILABLE)
            : found.available
              ? { available: true }
              : { available: false, reason: found.reason };
        return { kind: "outcome", outcome, availability };
      },
      decodeWire: (outcome) => decodeWireEffectOutcome(declaration, outcome),
      subscribeAvailability:
        handle === undefined
          ? undefined
          : (listener) => {
              const sub = handle.availability.subscribe(listener);
              return () => sub.unsubscribe();
            },
      subscribeState:
        handle?.snapshot === undefined
          ? undefined
          : (listener) => {
              const sub = handle.snapshot?.subscribe((next) => {
                listener(decodeStateValue(declaration.state?.schema, next));
              });
              return () => sub?.unsubscribe();
            },
    },
    input,
    options,
  );
}

export function useEvent<
  Input extends Capability.AnySchema = Schema.Codec<{}, never>,
  Payload extends Capability.AnySchema = typeof Event.EmptyPayload,
>(
  declaration: Event.Target<Input, Payload, never>,
  input?: MaybeRefOrGetter<Input["Type"]>,
  options: UseEventOptions = {},
): UseEventReturn<Payload["Type"]> {
  const { session, runPromise } = requireEffectContext();

  function followWithOptionalInput(
    targetSession: Session.Session,
    targetDeclaration: Event.Target<Input, Payload, never>,
    providedInput: MaybeRefOrGetter<Input["Type"]> | undefined,
    subscribeOptions: Session.SubscribeOptions,
  ): Effect.Effect<Session.Subscription<Payload["Type"]>, Session.CallFailed, Scope.Scope>;
  function followWithOptionalInput(
    targetSession: Session.Session,
    targetDeclaration: Event.Forwarded,
    providedInput: MaybeRefOrGetter<unknown>,
    subscribeOptions: Session.SubscribeOptions,
  ): Effect.Effect<Session.Subscription<unknown>, Session.CallFailed, Scope.Scope> {
    const resolved = providedInput !== undefined ? toValue(providedInput) : {};
    return targetSession.follow(targetDeclaration, resolved, subscribeOptions);
  }

  return createEventComposable(
    {
      run: async ({ cursor, maxAgeMs, signal, onOpen, onOccurrence }) => {
        const subScope = Effect.runSync(Scope.make());
        const closeScope = () => {
          void Effect.runPromise(Scope.close(subScope, Exit.void));
        };
        signal.addEventListener("abort", closeScope, { once: true });
        try {
          const subscription = await runPromise(
            followWithOptionalInput(session, declaration, input, {
              ...(cursor === undefined ? {} : { cursor }),
              ...(maxAgeMs === undefined ? {} : { maxAgeMs }),
            }).pipe(Scope.provide(subScope)),
            { signal },
          );
          if (signal.aborted) return;
          onOpen();
          await runPromise(
            subscription.pipe(
              Stream.runForEach((occurrence) =>
                Effect.sync(() => {
                  if (!signal.aborted) onOccurrence(occurrence);
                }),
              ),
            ),
            { signal },
          );
        } finally {
          signal.removeEventListener("abort", closeScope);
          await Effect.runPromise(Scope.close(subScope, Exit.void));
        }
      },
    },
    input,
    options,
  );
}
