import * as Verdict from "./Verdict.ts";
import type { Access, InputPropertyAudience, OutputViews } from "@acid-cat/spec-ts";
import { derivedFrom } from "@acid-cat/shared-ts/forward";
import { normalizeCallFailure } from "@acid-cat/spec-ts";
import type { Availability, CallFailure } from "@acid-cat/spec-ts";
import { Effect, Schema } from "effect";
import type { Stream, SubscriptionRef } from "effect";

import { readable } from "./internal/changes.ts";
import { describe } from "./internal/issues.ts";
import { AnyObject } from "./internal/schemas.ts";
import { Provider } from "./Provider.ts";
import type { Shape } from "./Provider.ts";
import { CallFailed } from "./Session.ts";

type Report<A> = A | Verdict.Negative<A>;

export type AnySchema = Schema.Codec<unknown, unknown, never, never>;

/** The input that `run` gets when a capability has no input schema: the object that the client sent. */
export type NoInput = { readonly [key: string]: unknown };

export interface Readable<A> {
  readonly get: () => A;
  /** The current value, then each change. */
  readonly changes: Stream.Stream<A>;
}

export type PipelineError =
  | { readonly _tag: "InvalidInput"; readonly message: string }
  | { readonly _tag: "Failure"; readonly error: unknown }
  | { readonly _tag: "CallFailed"; readonly failure: CallFailure }
  | { readonly _tag: "Disagrees" };

/**
 * The calls of a capability for code that does not know the types of its schemas, for example a session that serves
 * all the capabilities of an application. `make` builds the pipeline where the types are known, so each part checks
 * its values with the schemas of the same capability.
 */
export interface Pipeline<R> {
  /**
   * Decode an input that is not trusted with the input schema, run the capability, and encode its value with the
   * output schema. A failure of the capability is encoded with the failure schemas.
   */
  readonly invoke: (input: unknown) => Effect.Effect<unknown, PipelineError, R>;
  /** Check an input that is already decoded against the input schema, and run the capability. Nothing is encoded. */
  readonly execute: (input: unknown) => Effect.Effect<unknown, PipelineError, R>;
  /** The state, if the capability has one. A session gets it one time, when it opens. */
  readonly state: Effect.Effect<Readable<unknown>, never, R> | undefined;
}

export interface Capability<
  Input extends AnySchema = AnySchema,
  Output extends AnySchema = AnySchema,
  Failure extends AnySchema = AnySchema,
  R = never,
  State extends AnySchema = AnySchema,
  Id extends string = string,
> {
  readonly id: Id;
  readonly description: string;
  /** The targets that can use the capability. With no audience, no target can use it. */
  readonly audience: readonly string[];
  readonly inputPropertyAudience?: InputPropertyAudience | undefined;
  readonly access?: Access | undefined;
  readonly readOnly?: boolean | undefined;
  /** `true` when a call can delete or overwrite something that a client can see, `false` when a call only adds. */
  readonly destructive?: boolean | undefined;
  /** `true` when a second call with the same input has no further effect that a client can see. */
  readonly idempotent?: boolean | undefined;
  /**
   * `true`: after a cancellation, the session does not interrupt `run`. `run` sees the cancellation through
   * `Session.cancelled`, and the call ends with its outcome. Without it, the session interrupts `run`, its finalizers
   * run, and the call ends as `cancelled`.
   */
  readonly finishAfterCancel?: boolean | undefined;
  /**
   * The input, a `Schema.Struct`, or a `Schema.Union` of structs. With no input schema, the input is an empty object.
   */
  readonly input?: Input | undefined;
  /** The value of a successful call. With no output schema, the value is `null`. */
  readonly output?: Output | undefined;
  readonly views?: OutputViews | undefined;
  /** The failures, each a `Schema.TaggedStruct` with its own tag. */
  readonly failures?: readonly Failure[] | undefined;
  /**
   * A value that clients can observe (spec/invocation.md#state): its schema, and the ref that holds it. A session gets
   * the ref one time, when it opens. Handles need a state schema that encodes synchronously, because `getSnapshot` is
   * synchronous. `Handles.make` checks this when it opens.
   */
  readonly state?:
    | { readonly schema: State; readonly value: Effect.Effect<SubscriptionRef.SubscriptionRef<State["Type"]>, never, R> }
    | undefined;
  /**
   * The ref that holds the availability of the capability. A session gets the ref one time, when it opens, and reads it
   * when a call comes in. With no ref, the capability is always available.
   */
  readonly availability?: Effect.Effect<SubscriptionRef.SubscriptionRef<Availability>, never, R> | undefined;
  /**
   * The operation, with an input that is already decoded. A capability with no input schema ignores its input. A
   * `CallFailed` error ends the call with that call failure, with the same kind and message.
   */
  readonly run: (input: Input["Type"]) => Effect.Effect<Report<Output["Type"]>, Failure["Type"] | CallFailed, R>;
  /**
   * Decode an input that is not trusted with the input schema. The result is the call of `run` with the decoded input,
   * or the message of an input that does not decode. `make` builds it.
   */
  readonly prepare: (input: unknown) => Effect.Effect<Effect.Effect<Report<Output["Type"]>, Failure["Type"] | CallFailed, R>, string>;
  readonly pipeline: Pipeline<R>;
}

/**
 * A capability with schemas that are not known, which needs the services `R`. Each `Capability` that needs only
 * services in `R` is an `Any<R>`. An application keeps its capabilities in this form. It has the data of the catalog,
 * and calls the capability only through its `pipeline`.
 */
export interface Any<R = unknown> {
  readonly id: string;
  readonly description: string;
  readonly audience: readonly string[];
  readonly inputPropertyAudience?: InputPropertyAudience | undefined;
  readonly access?: Access | undefined;
  readonly readOnly?: boolean | undefined;
  readonly destructive?: boolean | undefined;
  readonly idempotent?: boolean | undefined;
  readonly finishAfterCancel?: boolean | undefined;
  readonly input?: AnySchema | undefined;
  readonly output?: AnySchema | undefined;
  readonly views?: OutputViews | undefined;
  readonly failures?: readonly AnySchema[] | undefined;
  readonly state?: { readonly schema: AnySchema } | undefined;
  readonly availability?: Effect.Effect<SubscriptionRef.SubscriptionRef<Availability>, never, R> | undefined;
  /** The provider of a forwarded capability. `Session.capabilities` gives the availability that it gives. */
  readonly forwardedTo?: Effect.Effect<Shape, never, R> | undefined;
  readonly pipeline: Pipeline<R>;
}

export type Services<C> = C extends Any<infer R> ? R : never;

type SchemaType<S, Fallback> = [S] extends [never] ? Fallback : [S] extends [AnySchema] ? S["Type"] : Fallback;
type SchemaEncoded<S, Fallback> = [S] extends [never] ? Fallback : [S] extends [AnySchema] ? S["Encoded"] : Fallback;

export type InputOf<C> = [C] extends [{ readonly input?: infer S }] ? SchemaType<NonNullable<S>, {}> : {};

export type OutputOf<C> = [C] extends [{ readonly output?: infer S }] ? SchemaType<NonNullable<S>, null> : null;

export type FailureOf<C> = [C] extends [{ readonly failures?: infer F }]
  ? [NonNullable<F>] extends [never]
    ? never
    : [NonNullable<F>] extends [readonly (infer S)[]]
      ? [S] extends [AnySchema]
        ? S["Type"]
        : never
      : never
  : never;

export type StateOf<C> = [C] extends [{ readonly state?: infer St }]
  ? [NonNullable<St>] extends [{ readonly schema: infer S }]
    ? SchemaEncoded<S, never>
    : never
  : never;

export interface Target<
  Input extends AnySchema = Schema.Codec<{}, never>,
  Output extends AnySchema = typeof Schema.Null,
  Failure extends AnySchema = typeof Schema.Never,
  R = never,
  State extends AnySchema = typeof Schema.Never,
> {
  readonly id: string;
  readonly description: string;
  readonly audience: readonly string[];
  readonly inputPropertyAudience?: InputPropertyAudience | undefined;
  readonly access?: Access | undefined;
  readonly input?: Input | undefined;
  readonly output?: Output | undefined;
  readonly views?: OutputViews | undefined;
  readonly failures?: readonly Failure[] | undefined;
  readonly state?: { readonly schema: State } | undefined;
  readonly forwardedTo?: Effect.Effect<Shape, never, R> | undefined;
  readonly run?: ((input: Input["Type"]) => Effect.Effect<Report<Output["Type"]>, Failure["Type"] | CallFailed, R>) | undefined;
  readonly prepare?: ((input: unknown) => Effect.Effect<Effect.Effect<Report<Output["Type"]>, Failure["Type"] | CallFailed, R>, string>) | undefined;
}

export interface Declaration<Output extends AnySchema, Failure extends AnySchema, State extends AnySchema, Id extends string, RAvailability, RState> {
  readonly id: Id;
  readonly description: string;
  readonly audience: readonly string[];
  readonly inputPropertyAudience?: InputPropertyAudience | undefined;
  readonly access?: Access | undefined;
  readonly readOnly?: boolean | undefined;
  readonly destructive?: boolean | undefined;
  readonly idempotent?: boolean | undefined;
  readonly finishAfterCancel?: boolean | undefined;
  readonly output?: Output | undefined;
  readonly views?: OutputViews | undefined;
  readonly failures?: readonly Failure[] | undefined;
  readonly availability?: Effect.Effect<SubscriptionRef.SubscriptionRef<Availability>, never, RAvailability> | undefined;
  readonly state?:
    | { readonly schema: State; readonly value: Effect.Effect<SubscriptionRef.SubscriptionRef<State["Type"]>, never, RState> }
    | undefined;
}

export interface WithInput<
  Input extends AnySchema,
  Output extends AnySchema,
  Failure extends AnySchema,
  R,
  State extends AnySchema,
  Id extends string,
  RAvailability,
  RState,
> extends Declaration<Output, Failure, State, Id, RAvailability, RState> {
  readonly input: Input;
  readonly run: (input: Input["Type"]) => Effect.Effect<Report<Output["Type"]>, Failure["Type"] | CallFailed, R>;
}

export interface WithoutInput<Output extends AnySchema, Failure extends AnySchema, R, State extends AnySchema, Id extends string, RAvailability, RState>
  extends Declaration<Output, Failure, State, Id, RAvailability, RState> {
  readonly input?: undefined;
  readonly run: (input: NoInput) => Effect.Effect<Report<Output["Type"]>, Failure["Type"] | CallFailed, R>;
}

/** TypeScript does not narrow a union on a property whose type is a type parameter, so this check narrows it. */
function hasInput<With extends { readonly input: object }, Without extends { readonly input?: undefined }>(
  definition: With | Without,
): definition is With {
  return definition.input !== undefined;
}

export function make<
  Input extends AnySchema,
  R = never,
  Output extends AnySchema = typeof Schema.Null,
  Failure extends AnySchema = typeof Schema.Never,
  State extends AnySchema = typeof Schema.Never,
  const Id extends string = string,
  RAvailability = never,
  RState = never,
>(
  definition: WithInput<Input, Output, Failure, R, State, Id, RAvailability, RState>,
): Capability<Input, Output, Failure, NoInfer<R | RAvailability | RState>, State, Id>;
export function make<
  R = never,
  Output extends AnySchema = typeof Schema.Null,
  Failure extends AnySchema = typeof Schema.Never,
  State extends AnySchema = typeof Schema.Never,
  const Id extends string = string,
  RAvailability = never,
  RState = never,
>(
  definition: WithoutInput<Output, Failure, R, State, Id, RAvailability, RState>,
): Capability<Schema.Codec<{}, never>, Output, Failure, NoInfer<R | RAvailability | RState>, State, Id>;
export function make<
  Input extends AnySchema,
  R,
  Output extends AnySchema,
  Failure extends AnySchema,
  State extends AnySchema,
  const Id extends string,
  RAvailability,
  RState,
>(
  definition:
    | WithInput<Input, Output, Failure, R, State, Id, RAvailability, RState>
    | WithoutInput<Output, Failure, R, State, Id, RAvailability, RState>,
): Capability<Input, Output, Failure, R | RAvailability | RState, State, Id> {
  const declared = {
    id: definition.id,
    description: definition.description,
    audience: definition.audience,
    inputPropertyAudience: definition.inputPropertyAudience,
    access: definition.access,
    readOnly: definition.readOnly,
    destructive: definition.destructive,
    idempotent: definition.idempotent,
    finishAfterCancel: definition.finishAfterCancel,
    input: definition.input,
    output: definition.output,
    views: definition.views,
    failures: definition.failures,
    state: definition.state,
    availability: definition.availability,
  };
  const state = definition.state === undefined ? undefined : Effect.map(definition.state.value, readable);
  const parts = { output: definition.output, failures: definition.failures, state };
  const finish = <In>(
    calls: {
      readonly decode: (input: unknown) => Effect.Effect<In, string>;
      readonly check: (input: unknown) => Effect.Effect<In, string>;
      readonly run: (input: In) => Effect.Effect<Report<Output["Type"]>, Failure["Type"] | CallFailed, R>;
    },
    run: (input: Input["Type"]) => Effect.Effect<Report<Output["Type"]>, Failure["Type"] | CallFailed, R>,
  ): Capability<Input, Output, Failure, R | RAvailability | RState, State, Id> => ({
    ...declared,
    run,
    prepare: (input) => Effect.map(calls.decode(input), (decoded) => Effect.suspend(() => calls.run(decoded))),
    pipeline: pipeline({ ...parts, ...calls }),
  });
  if (hasInput(definition)) {
    const schema = definition.input;
    return finish({ ...decoderOf(schema), run: definition.run }, definition.run);
  }
  const run = () => definition.run({});
  return finish({ ...anyInput, run }, run);
}

const decoderOf = <Input extends AnySchema>(schema: Input) => ({
  decode: (input: unknown) => Schema.decodeUnknownEffect(schema)(input).pipe(Effect.mapError((error) => describe(error.issue))),
  check: (input: unknown) => (Schema.is(schema)(input) ? Effect.succeed(input) : Effect.fail(notInput)),
});

const anyInput = decoderOf(AnyObject);

export type Forwarded = Omit<Any, "pipeline" | "forwardedTo" | "availability">;

export type ForwardedCapability<D extends Forwarded, R = Provider> = Omit<D, "availability"> & {
  readonly availability?: undefined;
  readonly forwardedTo: Effect.Effect<Shape, never, R>;
  readonly pipeline: Pipeline<R>;
};

/**
 * A capability whose calls go to a provider: the service `Provider.Provider`, or the provider that `provider` gives,
 * for example from the services of a session. The input schema checks the input, and the provider gets the input
 * unchanged, or `{}` when there is no input schema. On external calls, the outcome of the provider is the outcome of
 * the call without schema checks. Typed calls through `Session` or `Handles` encode decoded input and decode the value
 * and failures with the declaration's Effect Schemas. The availability is the one that the provider gives in
 * `capabilities`. The capability keeps its state schema in the catalog, and has no state in a session.
 */
export function forward<const D extends Forwarded>(declaration: D): ForwardedCapability<D, Provider>;
export function forward<const D extends Forwarded, R>(declaration: D, provider: Effect.Effect<Shape, never, R>): ForwardedCapability<D, R>;
export function forward<const D extends Forwarded, R>(declaration: D, provider?: Effect.Effect<Shape, never, R>): ForwardedCapability<D, R | Provider> {
  const source: Effect.Effect<Shape, never, R | Provider> = provider ?? Provider.useSync((given) => given);
  const schema = declaration.input ?? AnyObject;
  const validate = Schema.decodeUnknownEffect(schema);
  const encode = Schema.encodeUnknownEffect(schema);
  const send = (input: unknown) => Effect.gen(function* () {
    const outcome = yield* (yield* source).invoke(declaration.id, declaration.input === undefined ? {} : input);
    if ("kind" in outcome) return yield* Effect.fail<PipelineError>({ _tag: "CallFailed", failure: outcome });
    if (!outcome.ok) return yield* Effect.fail<PipelineError>({ _tag: "Failure", error: outcome.error });
    return outcome.verdict === "negative" ? Verdict.negative(outcome.value) : outcome.value;
  });
  const invalid = (error: Schema.SchemaError): PipelineError => ({ _tag: "InvalidInput", message: describe(error.issue) });
  return derivedFrom(declaration, {
    ...declaration,
    availability: undefined,
    forwardedTo: source,
    pipeline: {
      state: undefined,
      invoke: (input) => validate(input).pipe(Effect.mapError(invalid), Effect.andThen(() => send(input))),
      execute: (input) => encode(input).pipe(Effect.mapError(invalid), Effect.flatMap(send)),
    },
  });
}

const notInput = "input: The input does not agree with the input schema.";

const callFailed = (error: CallFailed): PipelineError => ({ _tag: "CallFailed", failure: normalizeCallFailure(error) });

function pipeline<In, Value, Error, R, RState>(parts: {
  readonly decode: (input: unknown) => Effect.Effect<In, string>;
  readonly check: (input: unknown) => Effect.Effect<In, string>;
  readonly run: (input: In) => Effect.Effect<Value, Error, R>;
  readonly output: AnySchema | undefined;
  readonly failures: readonly AnySchema[] | undefined;
  readonly state: Effect.Effect<Readable<unknown>, never, RState> | undefined;
}): Pipeline<R | RState> {
  const encodeValue = Schema.encodeUnknownEffect(parts.output ?? Schema.Null);
  const encodeFailure = Schema.encodeUnknownEffect(Schema.Union(parts.failures ?? []));
  const disagrees: PipelineError = { _tag: "Disagrees" };
  const invalid = (message: string): PipelineError => ({ _tag: "InvalidInput", message });
  return {
    invoke: (untrusted) =>
      parts.decode(untrusted).pipe(
        Effect.mapError(invalid),
        Effect.flatMap((input) =>
          parts.run(input).pipe(
            Effect.matchEffect({
              onSuccess: (value) => {
                const encoded = Effect.mapError(encodeValue(value instanceof Verdict.Negative ? value.value : value), () => disagrees);
                return value instanceof Verdict.Negative ? Effect.map(encoded, Verdict.negative) : encoded;
              },
              onFailure: (error) =>
                error instanceof CallFailed
                  ? Effect.fail(callFailed(error))
                  : encodeFailure(error).pipe(
                  Effect.mapError(() => disagrees),
                  Effect.flatMap((encoded) => Effect.fail<PipelineError>({ _tag: "Failure", error: encoded })),
                ),
            }),
          ),
        ),
      ),
    execute: (decoded) =>
      parts.check(decoded).pipe(
        Effect.mapError(invalid),
        Effect.flatMap((input) => Effect.mapError(parts.run(input), (error): PipelineError => (error instanceof CallFailed ? callFailed(error) : { _tag: "Failure", error }))),
      ),
    state: parts.state,
  };
}
