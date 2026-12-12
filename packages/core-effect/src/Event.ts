import type { Access } from "@acid-cat/spec-ts";
import { derivedFrom } from "@acid-cat/shared-ts/forward";
import type { Emitted, Resume } from "@acid-cat/spec-ts";
import type { Scope } from "effect";
import { Data, Effect, Schema, Stream } from "effect";

import type { AnySchema, NoInput } from "./Capability.ts";
import { describe } from "./internal/issues.ts";
import { AnyObject, NoMembers } from "./internal/schemas.ts";
import { Provider } from "./Provider.ts";
import type { Shape } from "./Provider.ts";
import { CallFailed } from "./Session.ts";

export type { AnySchema, NoInput } from "./Capability.ts";
export type { Emitted, Resume } from "@acid-cat/spec-ts";

export class PayloadDisagrees extends Data.TaggedError("PayloadDisagrees")<{}> {}

/**
 * The start of a subscription with an input that is already checked: the occurrences that the provider gives from
 * `resume`. Each payload is checked with the payload schema. A payload that does not agree fails the stream with
 * `PayloadDisagrees`.
 */
type Source<P, E, R> = Stream.Stream<Emitted<P>, E, R>;
type Started<P, E, R> = Effect.Effect<Source<P, E, R>, CallFailed, R | Scope.Scope>;
type Start<P, E, R> = Source<P, E, R> | Started<P, E, R>;

const started = <P, E, R>(source: Start<P, E, R>): Started<P, E, R> =>
  Effect.isEffect(source) ? source : Effect.succeed(source);

export type Opener<Payload, R> = (resume: Resume) => Started<Payload, PayloadDisagrees | CallFailed, R>;

/**
 * The subscriptions of an event for code that does not know the types of its schemas, for example a session that
 * serves all the events of an application. `make` builds it.
 */
export interface Pipeline<R> {
  /**
   * Decode an input that is not trusted with the input schema. The opener gives each payload in its JSON form, encoded
   * with the payload schema. The failure is the message of an input that does not decode.
   */
  readonly prepare: (input: unknown) => Effect.Effect<Opener<unknown, R>, string>;
}

export interface Event<Input extends AnySchema = AnySchema, Payload extends AnySchema = AnySchema, R = never, Id extends string = string> {
  readonly id: Id;
  /** What happens, and when the provider gives an occurrence. */
  readonly description: string;
  /** The targets that can use the event. With no audience, no target can use it. */
  readonly audience: readonly string[];
  readonly access?: Access | undefined;
  /** The input of a subscription, a `Schema.Struct`. With no input schema, the input is an object. */
  readonly input?: Input | undefined;
  /** The data of each occurrence, a `Schema.Struct`. With no payload schema, the data is an empty object. */
  readonly payload?: Payload | undefined;
  /**
   * The things that happen, for an input that is already decoded. The stream starts at `resume`, or now when `resume`
   * has no cursor. A subscription ends when the stream ends, or when it is interrupted. Put the problems of the source
   * in the payload: a defect of the stream ends the subscription with the call failure `internal`. A `CallFailed`
   * error of the stream ends the subscription with `internal` and its message. To refuse the subscription with its
   * kind, `subscribe` in `make` gives an effect that fails with `CallFailed` before it gives the stream.
   */
  readonly subscribe: (input: Input["Type"], resume: Resume) => Stream.Stream<Emitted<Payload["Type"]>, CallFailed, R>;
  /**
   * Check an input that is already decoded against the input schema. The opener gives each payload as a copy, in its
   * type. The failure is the message of an input that does not agree. `make` builds it.
   */
  readonly open: (input: Input["Type"]) => Effect.Effect<Opener<Payload["Type"], R>, string>;
  readonly pipeline: Pipeline<R>;
}

/**
 * An event with schemas that are not known, which needs the services `R`. Each `Event` that needs only services in `R`
 * is an `Any<R>`. An application keeps its events in this form.
 */
export interface Any<R = unknown> {
  readonly id: string;
  readonly description: string;
  readonly audience: readonly string[];
  readonly access?: Access | undefined;
  readonly input?: AnySchema | undefined;
  readonly payload?: AnySchema | undefined;
  readonly forwardedTo?: Effect.Effect<Shape, never, R> | undefined;
  readonly pipeline: Pipeline<R>;
}

export type Services<E> = E extends Any<infer R> ? R : never;

type SchemaType<S, Fallback> = [S] extends [never] ? Fallback : [S] extends [AnySchema] ? S["Type"] : Fallback;

export type InputOf<E> = [E] extends [{ readonly input?: infer S }] ? SchemaType<NonNullable<S>, {}> : {};

export type PayloadOf<E> = [E] extends [{ readonly payload?: infer S }] ? SchemaType<NonNullable<S>, {}> : {};

export interface Target<Input extends AnySchema = Schema.Codec<{}, never>, Payload extends AnySchema = typeof EmptyPayload, R = never> {
  readonly id: string;
  readonly description: string;
  readonly audience: readonly string[];
  readonly access?: Access | undefined;
  readonly input?: Input | undefined;
  readonly payload?: Payload | undefined;
  readonly forwardedTo?: Effect.Effect<Shape, never, R> | undefined;
  readonly open?: ((input: Input["Type"]) => Effect.Effect<Opener<Payload["Type"], R>, string>) | undefined;
}

export interface Declaration<Payload extends AnySchema, Id extends string> {
  readonly id: Id;
  readonly description: string;
  readonly audience: readonly string[];
  readonly access?: Access | undefined;
  readonly payload?: Payload | undefined;
}

export interface WithInput<Input extends AnySchema, Payload extends AnySchema, R, Id extends string> extends Declaration<Payload, Id> {
  readonly input: Input;
  readonly subscribe: (input: Input["Type"], resume: Resume) => Start<Payload["Type"], CallFailed, R>;
}

export interface WithoutInput<Payload extends AnySchema, R, Id extends string> extends Declaration<Payload, Id> {
  readonly input?: undefined;
  readonly subscribe: (input: NoInput, resume: Resume) => Start<Payload["Type"], CallFailed, R>;
}

export const EmptyPayload = Schema.Struct({});

function hasInput<With extends { readonly input: object }, Without extends { readonly input?: undefined }>(
  definition: With | Without,
): definition is With {
  return definition.input !== undefined;
}

export function make<Input extends AnySchema, R = never, Payload extends AnySchema = typeof EmptyPayload, const Id extends string = string>(
  definition: WithInput<Input, Payload, R, Id>,
): Event<Input, Payload, R, Id>;
export function make<R = never, Payload extends AnySchema = typeof EmptyPayload, const Id extends string = string>(
  definition: WithoutInput<Payload, R, Id>,
): Event<Schema.Codec<{}, never>, Payload, R, Id>;
export function make<Input extends AnySchema, R, Payload extends AnySchema, const Id extends string>(
  definition: WithInput<Input, Payload, R, Id> | WithoutInput<Payload, R, Id>,
): Event<Input, Payload, R, Id> {
  const disagrees = () => new PayloadDisagrees();
  const encoded = (data: unknown) =>
    Schema.encodeUnknownEffect(definition.payload ?? NoMembers)(data).pipe(
      Effect.mapError(disagrees),
      Effect.flatMap((json) => Effect.try({ try: () => structuredClone(json), catch: disagrees })),
    );
  const copied = typedCopy(definition.payload, encoded, disagrees);
  const declared = {
    id: definition.id,
    description: definition.description,
    audience: definition.audience,
    access: definition.access,
    input: definition.input,
    payload: definition.payload,
  };

  const finish = <In>(
    calls: {
      readonly decode: (input: unknown) => Effect.Effect<In, string>;
      readonly check: (input: unknown) => Effect.Effect<In, string>;
      readonly subscribe: (input: In, resume: Resume) => Start<Payload["Type"], CallFailed, R>;
    },
    subscribe: (input: Input["Type"], resume: Resume) => Start<Payload["Type"], CallFailed, R>,
  ): Event<Input, Payload, R, Id> => ({
    ...declared,
    subscribe: (input, resume) => Stream.unwrap(started(subscribe(input, resume))),
    open: (input) =>
      Effect.map(
        calls.check(input),
        (checked): Opener<Payload["Type"], R> =>
          (resume) => Effect.map(started(calls.subscribe(checked, resume)), (stream) => stream.pipe(Stream.mapEffect((emitted) => Effect.map(copied(emitted.data), (data) => ({ ...emitted, data }))))),
      ),
    pipeline: {
      prepare: (input) =>
        Effect.map(
          calls.decode(input),
          (decoded): Opener<unknown, R> =>
            (resume) => Effect.map(started(calls.subscribe(decoded, resume)), (stream) => stream.pipe(Stream.mapEffect((emitted) => Effect.map(encoded(emitted.data), (data) => ({ ...emitted, data }))))),
        ),
    },
  });

  if (hasInput(definition)) {
    const schema = definition.input;
    return finish(
      {
        decode: (input) => Schema.decodeUnknownEffect(schema)(input).pipe(Effect.mapError((error) => describe(error.issue))),
        check: (input) => (Schema.is(schema)(input) ? Effect.succeed(input) : Effect.fail(notInput)),
        subscribe: definition.subscribe,
      },
      definition.subscribe,
    );
  }
  const subscribe = (_input: unknown, resume: Resume) => definition.subscribe({}, resume);
  return finish(
    {
      decode: (input) => Schema.decodeUnknownEffect(AnyObject)(input).pipe(Effect.mapError((error) => describe(error.issue))),
      check: (input) => (Schema.is(AnyObject)(input) ? Effect.succeed(input) : Effect.fail(notInput)),
      subscribe,
    },
    subscribe,
  );
}

const notInput = "input: The input does not agree with the input schema.";

function typedCopy<Payload extends AnySchema>(
  schema: Payload | undefined,
  encoded: (data: unknown) => Effect.Effect<unknown, PayloadDisagrees>,
  disagrees: () => PayloadDisagrees,
): (data: Payload["Type"]) => Effect.Effect<Payload["Type"], PayloadDisagrees> {
  if (schema === undefined) return (data) => Effect.flatMap(encoded(data), () => Effect.try({ try: () => structuredClone(data), catch: disagrees }));
  const decode = Schema.decodeUnknownEffect(schema);
  return (data) => Effect.flatMap(encoded(data), (json) => Effect.mapError(decode(json), disagrees));
}

export function decodePayload(schema: AnySchema | undefined, data: unknown): Effect.Effect<unknown, PayloadDisagrees> {
  const disagrees = () => new PayloadDisagrees();
  return Effect.try({ try: () => structuredClone(data), catch: disagrees }).pipe(
    Effect.flatMap((copy) => Effect.mapError(Schema.decodeUnknownEffect(schema ?? NoMembers)(copy), disagrees)),
  );
}

export type Forwarded = Omit<Any, "pipeline" | "forwardedTo">;

export type ForwardedEvent<D extends Forwarded, R = Provider> = D & {
  readonly forwardedTo: Effect.Effect<Shape, never, R>;
  readonly pipeline: Pipeline<R>;
};

/**
 * An event whose subscriptions go to a provider: the service `Provider.Provider`, or the provider that `provider`
 * gives. The input schema checks the input, and the provider gets the input unchanged, or `{}` when there is no input
 * schema, with the cursor and `maxAgeMs`. On external subscriptions, the payload schema does not check occurrences;
 * typed subscriptions through `Session.follow` or `Handles` encode decoded input and decode each payload with the
 * declaration's Effect Schema. A refusal of the provider refuses the subscription with its kind, and a call failure
 * of its stream ends the subscription with `internal`.
 */
export function forward<const D extends Forwarded>(declaration: D): ForwardedEvent<D, Provider>;
export function forward<const D extends Forwarded, R>(declaration: D, provider: Effect.Effect<Shape, never, R>): ForwardedEvent<D, R>;
export function forward<const D extends Forwarded, R>(declaration: D, provider?: Effect.Effect<Shape, never, R>): ForwardedEvent<D, R | Provider> {
  const source: Effect.Effect<Shape, never, R | Provider> = provider ?? Provider.useSync((given) => given);
  const input = declaration.input ?? AnyObject;
  const decodeInput = Schema.decodeUnknownEffect(input);
  return derivedFrom(declaration, {
    ...declaration,
    forwardedTo: source,
    pipeline: {
      prepare: (untrusted) => decodeInput(untrusted).pipe(
        Effect.mapError((error) => describe(error.issue)),
        Effect.map((): Opener<unknown, R | Provider> => (resume) =>
          Effect.flatMap(source, (provider) => provider.subscribe(declaration.id, declaration.input === undefined ? {} : untrusted, resume))),
      ),
    },
  });
}
