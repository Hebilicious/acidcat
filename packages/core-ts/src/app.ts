import type { Authorization } from "@acid-cat/shared-ts/access";
import type { Access, InputPropertyAudience, OutputViews } from "@acid-cat/spec-ts";
import { canonicalText } from "@acid-cat/catalog";
import type { CallAttachments } from "@acid-cat/shared-ts/attachments";
import type { CliSettings } from "@acid-cat/shared-ts/catalog";
import { aliasOf, catalogDocument, moveDefinitions, perCatalog } from "@acid-cat/shared-ts/catalog";
import type { Skills } from "@acid-cat/shared-ts/skills";
import { isJsonObject, objectInput } from "@acid-cat/spec-ts";
import type { Availability, CallFailure, CatalogCapability, CatalogDocument, CatalogEvent, Emitted, JsonObject, Result } from "@acid-cat/spec-ts";

import type { Provider } from "./provider.ts";
import type { StandardJSONSchemaV1, StandardSchemaV1 } from "./standard-schema.ts";

export interface Observable<T> {
  getSnapshot(): T;
  subscribe(listener: (value: T) => void): { unsubscribe(): void };
}

export type EmptyInput = Record<string, never>;

export type FailureData = { readonly [tag: string]: object };

export type FailureOf<Failures> = { [Tag in keyof Failures]: { readonly _tag: Tag } & Failures[Tag] }[keyof Failures];

/** The schema of a failure describes the object, without or with its `_tag`. */
export type FailureSchemas<Failures> = { readonly [Tag in keyof Failures]: StandardSchemaV1<unknown, Failures[Tag]> };

/** `use` gives the application and the context of the session to a function. */
export interface Application {
  readonly use: <Result>(serve: <Context>(app: App<Context>, context: Context) => Result) => Result;
}

export interface Call<Context> {
  readonly signal: AbortSignal;
  readonly context: Context;
  /** The target of the session, for example `"mcp"` or `"cli"`. */
  readonly target: string;
  /** The application of the session. */
  readonly application: Application;
  /** Session-scoped attachment operations for this call (spec/extensions/attachments.md). */
  readonly attachments: CallAttachments;
}

/** How `run` ends: a result, or a call failure that reaches the client with its kind and its message unchanged. */
export type Ran<Value, Failures> = Result<NoInfer<Value>, NoInfer<FailureOf<Failures>>> | CallFailure;

export type Run<Context, Input, Value, Failures> = (input: Input, call: Call<Context>) => Promise<Ran<Value, Failures>> | Ran<Value, Failures>;

export interface CapabilityParts<Context, Value, Failures, State, Id extends string> {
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
  /** The value of a successful call. With no output schema, the value is `null`. */
  readonly output?: StandardSchemaV1<unknown, Value> | undefined;
  readonly views?: OutputViews | undefined;
  readonly failures?: FailureSchemas<Failures> | undefined;
  readonly state?: { readonly schema: StandardSchemaV1<unknown, State>; readonly source: (context: Context) => Observable<NoInfer<State>> } | undefined;
  /** The availability of the capability. With none, the capability is always available. */
  readonly availability?: ((context: Context) => Observable<Availability>) | undefined;
  /**
   * `true`: after a cancellation, the session waits for `run`, and the call ends with its outcome. `run` sees the
   * cancellation through `call.signal`. Without it, the call ends as `cancelled` at once.
   */
  readonly finishAfterCancel?: boolean | undefined;
}

/**
 * A capability with an input schema: an object schema, or a union of object schemas. The catalog writes a union with
 * `"type": "object"`. `run` receives the output of the schema.
 */
export interface WithInput<Context, Input, Value, Failures, Encoded = unknown> {
  readonly input: StandardSchemaV1<Encoded, Input>;
  readonly run: Run<Context, Input, Value, Failures>;
}

export interface WithoutInput<Context, Value, Failures> {
  readonly input?: undefined;
  readonly run: Run<Context, EmptyInput, Value, Failures>;
}

export type CapabilityDeclaration<Context, Input, Value, Failures, State, Id extends string, Encoded = unknown> = CapabilityParts<Context, Value, Failures, State, Id> &
  (WithInput<Context, Input, Value, Failures, Encoded> | WithoutInput<Context, Value, Failures>);

export type Decoded<Context> =
  | { readonly issues: readonly StandardSchemaV1.Issue[] }
  | { readonly start: (call: Call<Context>) => Promise<Result<unknown, unknown> | CallFailure> | Result<unknown, unknown> | CallFailure };

export type Decode<Context> = (input: unknown) => Promise<Decoded<Context>>;

/** `Encoded` is the type that the input schema accepts: the JSON side of the input. */
export type Capability<Context = unknown, Input = EmptyInput, Value = null, Failures = {}, State = never, Id extends string = string, Encoded = unknown> = CapabilityDeclaration<
  Context,
  Input,
  Value,
  Failures,
  State,
  Id,
  Encoded
> & { readonly decode: Decode<Context> };

export interface AnyCapability<Context = never> {
  readonly id: string;
  readonly description: string;
  readonly audience: readonly string[];
  readonly inputPropertyAudience?: InputPropertyAudience | undefined;
  readonly access?: Access | undefined;
  readonly readOnly?: boolean | undefined;
  readonly destructive?: boolean | undefined;
  readonly idempotent?: boolean | undefined;
  readonly input?: StandardSchemaV1 | undefined;
  readonly output?: StandardSchemaV1 | undefined;
  readonly views?: OutputViews | undefined;
  readonly failures?: { readonly [tag: string]: StandardSchemaV1 } | undefined;
  /** With no source, the capability has the state schema in the catalog, and no state in a session. */
  readonly state?: { readonly schema: StandardSchemaV1; readonly source?: ((context: Context) => Observable<unknown>) | undefined } | undefined;
  readonly availability?: ((context: Context) => Observable<Availability>) | undefined;
  readonly finishAfterCancel?: boolean | undefined;
  /** The provider of a forwarded capability. `Session.capabilities` gives the availability that it gives. */
  readonly forwardedTo?: ((context: Context) => Provider) | undefined;
  readonly decode: Decode<Context>;
}

/**
 * Declare a capability. `Context` is the type of the services that `run` receives. The other types come from the
 * schemas, and the id keeps its literal type. With an input schema, `run` receives the output of the schema. With
 * none, it receives an empty object.
 */
export function defineCapability<
  Context = unknown,
  Input = EmptyInput,
  Value = null,
  Failures extends FailureData = {},
  State = never,
  const Id extends string = string,
  Encoded = unknown,
>(
  declaration: CapabilityParts<Context, Value, Failures, State, Id> & WithInput<Context, Input, Value, Failures, Encoded>,
): Capability<Context, Input, Value, Failures, State, Id, Encoded>;
export function defineCapability<Context = unknown, Value = null, Failures extends FailureData = {}, State = never, const Id extends string = string>(
  declaration: CapabilityParts<Context, Value, Failures, State, Id> & WithoutInput<Context, Value, Failures>,
): Capability<Context, EmptyInput, Value, Failures, State, Id, never>;
// TypeScript gives `run` no contextual type from a union of the two signatures above, so they are separate overloads.
export function defineCapability<Context, Input, Value, Failures, State, Id extends string>(
  declaration: CapabilityDeclaration<Context, Input, Value, Failures, State, Id>,
): Capability<Context, Input, Value, Failures, State, Id> {
  return { ...declaration, decode: decoderOf(declaration) };
}

function decoderOf<Context, Input, Value, Failures, State, Id extends string>(
  declaration: CapabilityDeclaration<Context, Input, Value, Failures, State, Id>,
): Decode<Context> {
  if (declaration.input === undefined) {
    const { run } = declaration;
    return (input) =>
      Promise.resolve(
        isJsonObject(input) ? { start: (call) => run({}, call) } : { issues: [{ message: "Expected an object." }] },
      );
  }
  const { input: schema, run } = declaration;
  return async (input) => {
    const validated = await schema["~standard"].validate(input);
    if (validated.issues !== undefined) return { issues: validated.issues };
    const { value } = validated;
    return { start: (call) => run(value, call) };
  };
}

export interface CapabilityFactory<Context> {
  <Input, Value = null, Failures extends FailureData = {}, State = never, const Id extends string = string, Encoded = unknown>(
    declaration: CapabilityParts<Context, Value, Failures, State, Id> & WithInput<Context, Input, Value, Failures, Encoded>,
  ): Capability<Context, Input, Value, Failures, State, Id, Encoded>;
  <Value = null, Failures extends FailureData = {}, State = never, const Id extends string = string>(
    declaration: CapabilityParts<Context, Value, Failures, State, Id> & WithoutInput<Context, Value, Failures>,
  ): Capability<Context, EmptyInput, Value, Failures, State, Id, never>;
}

/**
 * Declare capabilities for one context type. The other types come from the schemas:
 *
 * ```ts
 * const capability = capabilitiesFor<{ unit: Unit }>();
 * capability({ id: "aircon.power.set", input: z.object({ on: z.boolean() }), run: ({ on }, { context }) => … });
 * ```
 */
export const capabilitiesFor = <Context>(): CapabilityFactory<Context> => defineCapability;

/** The signal aborts when the subscription ends, in all ways. */
export interface Subscription<Context> {
  readonly signal: AbortSignal;
  readonly context: Context;
  /** The target of the session, for example `"mcp"` or `"cli"`. */
  readonly target: string;
  /** The application of the session. */
  readonly application: Application;
  /** The cursor of the client. With none, the subscription starts now. */
  readonly cursor?: string | undefined;
  /** The client wants no occurrence that is older than this number of milliseconds. */
  readonly maxAgeMs?: number | undefined;
}

/** The occurrences of a subscription, or the call failure that refuses it before it starts. */
export type EventSource<P> = AsyncIterable<Emitted<P>> | CallFailure;

/**
 * The function of an event. It gives one value for each occurrence, in order, until the signal aborts or the source
 * has no more occurrences. Each `data` must agree with the payload schema. To refuse the subscription before it
 * starts, return a call failure, or throw a `CallFailureError`: the client gets it with its kind. A `CallFailureError`
 * that the source throws ends the subscription with `internal` and its message.
 */
export type Subscribe<Context, Input, Payload> = (input: Input, subscription: Subscription<Context>) => EventSource<NoInfer<Payload>> | Promise<EventSource<NoInfer<Payload>>>;

export interface EventParts<Payload, Id extends string> {
  readonly id: Id;
  readonly description: string;
  /** The targets that can use the event. With no audience, no target can use it. */
  readonly audience: readonly string[];
  readonly access?: Access | undefined;
  /** The schema of the `data` of each occurrence: an object schema. With no payload schema, the data is an empty object. */
  readonly payload?: StandardSchemaV1<unknown, Payload> | undefined;
}

export interface EventWithInput<Context, Input, Payload, Encoded = unknown> {
  readonly input: StandardSchemaV1<Encoded, Input>;
  readonly subscribe: Subscribe<Context, Input, Payload>;
}

export interface EventWithoutInput<Context, Payload> {
  readonly input?: undefined;
  readonly subscribe: Subscribe<Context, EmptyInput, Payload>;
}

export type EventDeclaration<Context, Input, Payload, Id extends string, Encoded = unknown> = EventParts<Payload, Id> &
  (EventWithInput<Context, Input, Payload, Encoded> | EventWithoutInput<Context, Payload>);

export type DecodedEvent<Context> =
  | { readonly issues: readonly StandardSchemaV1.Issue[] }
  | { readonly start: (subscription: Subscription<Context>) => EventSource<unknown> | Promise<EventSource<unknown>> };

/** `Encoded` is the type that the input schema accepts: the JSON side of the input. */
export type EventDefinition<Context = unknown, Input = EmptyInput, Payload = EmptyInput, Id extends string = string, Encoded = unknown> = EventDeclaration<
  Context,
  Input,
  Payload,
  Id,
  Encoded
> & {
  readonly decode: (input: unknown) => Promise<DecodedEvent<Context>>;
};

export interface AnyEventDefinition<Context = never> {
  readonly id: string;
  readonly description: string;
  readonly audience: readonly string[];
  readonly access?: Access | undefined;
  readonly input?: StandardSchemaV1 | undefined;
  readonly payload?: StandardSchemaV1 | undefined;
  /** The provider of a forwarded event. The payload schema does not check its occurrences. */
  readonly forwardedTo?: ((context: Context) => Provider) | undefined;
  readonly decode: (input: unknown) => Promise<DecodedEvent<Context>>;
}

/**
 * Declare an event. `Context` is the type of the services that `subscribe` receives. The other types come from the
 * schemas, and the id keeps its literal type.
 */
export function defineEvent<Context = unknown, Input = EmptyInput, Payload = EmptyInput, const Id extends string = string, Encoded = unknown>(
  declaration: EventParts<Payload, Id> & EventWithInput<Context, Input, Payload, Encoded>,
): EventDefinition<Context, Input, Payload, Id, Encoded>;
export function defineEvent<Context = unknown, Payload = EmptyInput, const Id extends string = string>(
  declaration: EventParts<Payload, Id> & EventWithoutInput<Context, Payload>,
): EventDefinition<Context, EmptyInput, Payload, Id, never>;
// TypeScript gives `subscribe` no contextual type from a union of the two signatures above, so they are separate overloads.
export function defineEvent<Context, Input, Payload, Id extends string>(
  declaration: EventDeclaration<Context, Input, Payload, Id>,
): EventDefinition<Context, Input, Payload, Id> {
  if (declaration.input === undefined) {
    const { subscribe } = declaration;
    return {
      ...declaration,
      decode: (input) =>
        Promise.resolve(
          isJsonObject(input) ? { start: (subscription) => subscribe({}, subscription) } : { issues: [{ message: "Expected an object." }] },
        ),
    };
  }
  const { input: schema, subscribe } = declaration;
  return {
    ...declaration,
    decode: async (input) => {
      const validated = await schema["~standard"].validate(input);
      if (validated.issues !== undefined) return { issues: validated.issues };
      const { value } = validated;
      return { start: (subscription) => subscribe(value, subscription) };
    },
  };
}

export interface EventFactory<Context> {
  <Input, Payload = EmptyInput, const Id extends string = string, Encoded = unknown>(
    declaration: EventParts<Payload, Id> & EventWithInput<Context, Input, Payload, Encoded>,
  ): EventDefinition<Context, Input, Payload, Id, Encoded>;
  <Payload = EmptyInput, const Id extends string = string>(declaration: EventParts<Payload, Id> & EventWithoutInput<Context, Payload>): EventDefinition<Context, EmptyInput, Payload, Id, never>;
}

export const eventsFor = <Context>(): EventFactory<Context> => defineEvent;

/** An alias of the command line (spec/surfaces/cli.md#aliases). Make it with `cliAlias` or `cliAliasDefault`. */
export interface CliAlias {
  readonly member: "capability" | "event";
  readonly id: string;
  readonly input?: JsonObject | undefined;
  readonly arguments?: readonly string[] | undefined;
  readonly isDefault: boolean;
}

type Aliased<Encoded> = { readonly id: string; readonly input?: StandardSchemaV1<Encoded, unknown> | undefined } & ({ readonly run: unknown } | { readonly subscribe: unknown });

/** An alias of a capability or an event. The fixed input has some properties of the input, in the form that the input schema accepts. */
export const cliAlias = <Encoded>(of: Aliased<Encoded>, input?: NoInfer<Partial<Encoded>>): CliAlias => aliasOf(of, input, false);

/**
 * An alias of a capability or an event that takes properties of the input as positional arguments, in order
 * (spec/surfaces/cli.md#positional-arguments). The fixed input is as in `cliAlias`.
 */
export const cliAliasArguments = <Encoded>(
  of: Aliased<Encoded>,
  positional: readonly (keyof NoInfer<Encoded> & string)[],
  input?: NoInfer<Partial<Encoded>>,
): CliAlias => aliasOf(of, input, false, positional);

/** The alias that runs when the program gets no arguments. It must be a command alias, and a target has one at most. */
export const cliAliasDefault = <Encoded>(of: Aliased<Encoded>, input?: NoInfer<Partial<Encoded>>): CliAlias => aliasOf(of, input, true);

export interface Target {
  readonly surfaces: readonly string[];
  readonly description?: string | undefined;
  readonly options?: JsonObject | undefined;
  readonly cli?: CliSettings<CliAlias> | undefined;
}

export interface App<Context = unknown> extends Authorization<Context> {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly targets: { readonly [name: string]: Target };
  readonly capabilities: readonly AnyCapability<Context>[];
  /** Capabilities and events share one set of ids. */
  readonly events?: readonly AnyEventDefinition<Context>[] | undefined;
  /**
   * The skills, by skill name (spec/surfaces/mcp.md#skills). A target names its skills in `options.mcp.skills`, and its
   * MCP server serves them. `skill` of `@acid-cat/core-ts/skills` makes a skill from its files, and `readSkill` of
   * `@acid-cat/core-ts/node` reads the skill in a directory.
   */
  readonly skills?: Skills | undefined;
}

export const defineApp = <Context = unknown>(app: App<Context>): App<Context> => app;

/**
 * Converts a schema to JSON Schema 2020-12, for example `(schema) => z.toJSONSchema(schema)` with Zod. The catalog
 * uses it for each schema that `withJsonSchema` did not make. A schema that gives its own JSON Schema (Standard JSON
 * Schema) needs no converter.
 */
export type ToJsonSchema = (schema: StandardSchemaV1) => JsonObject;

export interface CatalogOptions {
  readonly toJsonSchema?: ToJsonSchema | undefined;
}

const carried = new WeakSet<StandardSchemaV1>();

/**
 * A schema that validates with `schema` and gives `jsonSchema` to the catalog unchanged, for example a schema of a
 * catalog file. Put the types that `jsonSchema` refers to in its `$defs`: the catalog writes them in its own `$defs`.
 */
export function withJsonSchema<Input, Output>(
  schema: StandardSchemaV1<Input, Output>,
  jsonSchema: JsonObject,
): StandardSchemaV1<Input, Output> & StandardJSONSchemaV1<Input, Output> {
  const { vendor, types } = schema["~standard"];
  const give = (options: StandardJSONSchemaV1.Options): JsonObject => {
    if (options.target !== "draft-2020-12") throw new Error(`The schema has JSON Schema draft-2020-12 only, not ${options.target}.`);
    return jsonSchema;
  };
  const made = {
    "~standard": { version: 1, vendor, types, validate: (value: unknown) => schema["~standard"].validate(value), jsonSchema: { input: give, output: give } },
  } as const;
  carried.add(made);
  return made;
}

function hasOwnJsonSchema(schema: StandardSchemaV1): schema is StandardSchemaV1 & StandardJSONSchemaV1 {
  const props: object = schema["~standard"];
  if (!("jsonSchema" in props) || typeof props.jsonSchema !== "object" || props.jsonSchema === null) return false;
  const converter = props.jsonSchema;
  return "input" in converter && typeof converter.input === "function" && "output" in converter && typeof converter.output === "function";
}

type JsonSchemaDirection = "input" | "output";

function jsonSchemaOf(schema: StandardSchemaV1, direction: JsonSchemaDirection, toJsonSchema: ToJsonSchema | undefined, where: string): JsonObject {
  if (hasOwnJsonSchema(schema) && (toJsonSchema === undefined || carried.has(schema))) {
    const json = schema["~standard"].jsonSchema[direction]({ target: "draft-2020-12" });
    if (!isJsonObject(json)) throw new Error(`${where}: the JSON Schema of a schema is not a JSON object.`);
    return json;
  }
  if (toJsonSchema === undefined) {
    throw new Error(`${where}: a schema does not give its own JSON Schema (https://standardschema.dev/json-schema). Give the option toJsonSchema.`);
  }
  return toJsonSchema(schema);
}

const catalogs = new WeakMap<App<never>, Map<ToJsonSchema | undefined, CatalogDocument>>();

/**
 * The catalog of an application, as a JSON document. The catalog is written one time for each application and
 * `toJsonSchema`. Later calls with the same two give the same document.
 */
export function catalogOf(app: App<never>, options: CatalogOptions = {}): CatalogDocument {
  let byConverter = catalogs.get(app);
  if (byConverter === undefined) {
    byConverter = new Map();
    catalogs.set(app, byConverter);
  }
  let written = byConverter.get(options.toJsonSchema);
  if (written === undefined) {
    written = write(app, options.toJsonSchema);
    byConverter.set(options.toJsonSchema, written);
  }
  return written;
}

function write(app: App<never>, toJsonSchema: ToJsonSchema | undefined): CatalogDocument {
  const types: Record<string, JsonObject> = {};

  const toJson = (schema: StandardSchemaV1, direction: JsonSchemaDirection, where: string): JsonObject => {
    const json = jsonSchemaOf(schema, direction, toJsonSchema, where);
    const { $schema: _, ...derived } = json;
    return moveDefinitions(carried.has(schema) ? json : derived, types, where);
  };

  const capabilities: Record<string, CatalogCapability> = {};
  for (const capability of app.capabilities) {
    if (capability.id in capabilities) throw new Error(`The capability ${capability.id} is declared two times.`);
    const failures = Object.fromEntries(
      Object.entries(capability.failures ?? {}).map(([tag, schema]) => [tag, toJson(schema, "output", capability.id)]),
    );
    capabilities[capability.id] = {
      description: capability.description,
      audience: capability.audience,
      ...(capability.inputPropertyAudience === undefined || Object.keys(capability.inputPropertyAudience).length === 0 ? {} : { inputPropertyAudience: capability.inputPropertyAudience }),
      ...(capability.access === undefined ? {} : { access: capability.access }),
      ...(capability.input === undefined ? {} : { input: objectInput(toJson(capability.input, "input", capability.id), types) }),
      ...(capability.output === undefined ? {} : { output: toJson(capability.output, "output", capability.id) }),
      ...(capability.views === undefined ? {} : { views: capability.views }),
      ...(Object.keys(failures).length === 0 ? {} : { failures }),
      ...(capability.readOnly === true ? { readOnly: true } : {}),
      ...(capability.destructive === undefined ? {} : { destructive: capability.destructive }),
      ...(capability.idempotent === undefined ? {} : { idempotent: capability.idempotent }),
      ...(capability.state === undefined ? {} : { state: toJson(capability.state.schema, "output", capability.id) }),
    };
  }

  const events: Record<string, CatalogEvent> = {};
  for (const event of app.events ?? []) {
    if (event.id in capabilities || event.id in events) throw new Error(`The id ${event.id} is declared two times.`);
    events[event.id] = {
      description: event.description,
      audience: event.audience,
      ...(event.access === undefined ? {} : { access: event.access }),
      ...(event.input === undefined ? {} : { input: objectInput(toJson(event.input, "input", event.id), types) }),
      ...(event.payload === undefined ? {} : { payload: objectInput(toJson(event.payload, "output", event.id), types) }),
    };
  }

  return catalogDocument(app, { types, capabilities, events });
}

const rendered = new WeakMap<CatalogDocument, string>();

/** The catalog of an application, as text in canonical form. */
export const renderCatalog = (app: App<never>, options: CatalogOptions = {}): string => perCatalog(rendered, catalogOf(app, options), canonicalText);
