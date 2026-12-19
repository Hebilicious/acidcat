import type { Authorization } from "@acid-cat/shared-ts/access";
import { canonicalText } from "@acid-cat/catalog";
import type { CliSettings } from "@acid-cat/shared-ts/catalog";
import { aliasOf, catalogDocument, moveDefinitions, perCatalog } from "@acid-cat/shared-ts/catalog";
import { undeclared } from "@acid-cat/shared-ts/forward";
import type { Skills } from "@acid-cat/shared-ts/skills";
import { isJsonObject, objectInput, REFERENCE } from "@acid-cat/spec-ts";
import type { CatalogCapability, CatalogDocument, CatalogEvent, JsonObject } from "@acid-cat/spec-ts";
import { Predicate, Schema } from "effect";
import type { Context, Effect } from "effect";
import { dual } from "effect/Function";

import * as Capability from "./Capability.ts";
import type { AnySchema } from "./Capability.ts";
import * as Event from "./Event.ts";
import type { Ui } from "./internal/human.ts";
import { Provider } from "./Provider.ts";
import type { Shape } from "./Provider.ts";

/** An alias of the command line (spec/surfaces/cli.md#aliases). Make it with `App.alias` or `App.aliasDefault`. */
export interface Alias {
  readonly member: "capability" | "event";
  readonly id: string;
  readonly input?: JsonObject | undefined;
  readonly arguments?: readonly string[] | undefined;
  readonly isDefault: boolean;
}

type Aliased<Input extends AnySchema> = { readonly id: string; readonly input?: Input | undefined } & ({ readonly run: unknown } | { readonly subscribe: unknown });

/** An alias of a capability or an event. The fixed input has some properties of the input, in the encoded form of the input schema. */
export const alias = <Input extends AnySchema>(of: Aliased<Input>, input?: NoInfer<Partial<Input["Encoded"]>>): Alias => aliasOf(of, input, false);

/**
 * An alias of a capability or an event that takes properties of the input as positional arguments, in order
 * (spec/surfaces/cli.md#positional-arguments). The fixed input is as in `alias`.
 */
export const aliasArguments = <Input extends AnySchema>(
  of: Aliased<Input>,
  positional: readonly (keyof NoInfer<Input["Encoded"]> & string)[],
  input?: NoInfer<Partial<Input["Encoded"]>>,
): Alias => aliasOf(of, input, false, positional);

/** The alias that runs when the program gets no arguments. It must be a command alias, and a target has one at most. */
export const aliasDefault = <Input extends AnySchema>(of: Aliased<Input>, input?: NoInfer<Partial<Input["Encoded"]>>): Alias => aliasOf(of, input, true);

/**
 * How the command line writes the outcomes of a capability, the occurrences of an event, or a shared failure tag for a
 * person. Make it with `App.format` or `App.formatFailure`, and give it in the `formats` of the command line.
 */
export interface Format {
  readonly member: "capability" | "event" | "failure";
  readonly id: string;
  /** The output schema of the capability, the payload schema of the event, or the failure schema. */
  readonly schema?: AnySchema | undefined;
  /** The formatter of the value of the capability, the payload of the event, or the failure. */
  readonly value?: ((value: unknown, ui: Ui) => string) | undefined;
  readonly failureSchemas?: readonly AnySchema[] | undefined;
  readonly failures?: { readonly [tag: string]: ((failure: unknown, ui: Ui) => string) | undefined } | undefined;
}

type Tag<Failure> = Failure extends { readonly _tag: infer T extends string } ? T : never;

export interface CapabilityFormats<Value, Failure> {
  readonly value?: ((value: Value, ui: Ui) => string) | undefined;
  readonly failures?:
    | ([Tag<Failure>] extends [never] ? never : { readonly [T in Tag<Failure>]?: (failure: Extract<Failure, { readonly _tag: T }>, ui: Ui) => string })
    | undefined;
}

type Formatted<Output extends AnySchema, Failure extends AnySchema> = {
  readonly id: string;
  readonly output?: Output | undefined;
  readonly failures?: readonly Failure[] | undefined;
  readonly run: unknown;
};

type FormattedEvent<Payload extends AnySchema> = { readonly id: string; readonly payload?: Payload | undefined; readonly subscribe: unknown };

type AnyFormats = ((value: unknown, ui: Ui) => string) | CapabilityFormats<unknown, unknown> | { readonly failures?: Format["failures"] };

/**
 * The formatters of a capability for the command line. Each one gets its value in the `Type` form of its schema: the
 * command line decodes the JSON form with the output schema, or with the failure schemas, before it calls the
 * formatter. A function alone is the formatter of the value.
 */
export function format<Output extends AnySchema, Failure extends AnySchema>(
  capability: Formatted<Output, Failure>,
  formats: CapabilityFormats<Output["Type"], Failure["Type"]> | ((value: Output["Type"], ui: Ui) => string),
): Format;
export function format<Payload extends AnySchema>(event: FormattedEvent<Payload>, payload: (payload: Payload["Type"], ui: Ui) => string): Format;
export function format(of: Formatted<AnySchema, AnySchema> | FormattedEvent<AnySchema>, formats: AnyFormats): Format {
  if ("subscribe" in of) {
    if (typeof formats !== "function") throw new Error(`The format of the event ${of.id} must be a function of its payload.`);
    return { member: "event", id: of.id, schema: of.payload, value: formats };
  }
  const { value, failures } = typeof formats === "function" ? { value: formats, failures: undefined } : { value: undefined, ...formats };
  const tags = (of.failures ?? []).map(failureTag);
  for (const tag of Object.keys(failures ?? {})) {
    if (!tags.includes(tag)) throw new Error(`The capability ${of.id} has no failure ${tag}.`);
  }
  return { member: "capability", id: of.id, schema: of.output, value, failureSchemas: of.failures, failures };
}

/**
 * A shared formatter for a declared failure tag across all capabilities in the target. Per-capability failure
 * formatters in `App.format` take precedence over this shared formatter.
 */
export function formatFailure<Failure extends AnySchema>(
  failure: Failure,
  format: (failure: Failure["Type"], ui: Ui) => string,
): Format;
export function formatFailure(failure: AnySchema, format: (failure: unknown, ui: Ui) => string): Format {
  const tag = failureTag(failure);
  if (tag === undefined) throw new Error("Each shared failure format must take a failure schema with a string _tag literal.");
  return { member: "failure", id: tag, schema: failure, value: format };
}

export interface Target {
  /** The surfaces that serve the target, for example `["mcp"]`. */
  readonly surfaces: readonly string[];
  readonly description?: string | undefined;
  readonly options?: JsonObject | undefined;
  readonly cli?: CliSettings<Alias> | undefined;
}

export interface App<R = never> extends Authorization<Context.Context<R>> {
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly targets: { readonly [name: string]: Target };
  readonly capabilities: readonly Capability.Any<R>[];
  /** The events (spec/events.md). Capabilities and events share one set of ids. */
  readonly events?: readonly Event.Any<R>[] | undefined;
  /**
   * The skills, by skill name (spec/surfaces/mcp.md#skills). A target names its skills in `options.mcp.skills`, and its
   * MCP server serves them. `Skill.make` makes a skill from its files, and `Skill.read` reads the skill in a directory.
   */
  readonly skills?: Skills | undefined;
}

export type Services<Capabilities extends readonly Capability.Any[], Events extends readonly Event.Any[]> =
  | Capability.Services<Capabilities[number]>
  | Event.Services<Events[number]>;

type EachNeedsOnly<Members extends readonly unknown[], Member> = Members & readonly Member[];

export const make = <const Capabilities extends readonly Capability.Any[], const Events extends readonly Event.Any[] = readonly []>(app: Authorization<Context.Context<Services<Capabilities, Events>>> & {
  readonly title?: string;
  readonly description?: string;
  readonly targets: { readonly [name: string]: Target };
  readonly capabilities: EachNeedsOnly<Capabilities, Capability.Any<Services<Capabilities, Events>>>;
  readonly events?: EachNeedsOnly<Events, Event.Any<Services<Capabilities, Events>>>;
  readonly skills?: Skills;
}): App<Services<Capabilities, Events>> => app;

/** The capabilities and events of a catalog, with no work. `acid-cat generate --core effect` writes them in `declarations`. */
export interface Declarations {
  readonly capabilities: readonly Capability.Forwarded[];
  readonly events?: readonly Event.Forwarded[] | undefined;
}

/**
 * The application with each capability and event of `declarations` that it does not have forwarded to the service
 * `Provider.Provider`, or to the provider that `provider` gives, as `Capability.forward` and `Event.forward` do. Give a
 * `run` or a `subscribe` to each capability and event that the program runs itself, and forward the rest with one call.
 */
export function forwardRest<R>(app: App<R>, declarations: Declarations): App<R | Provider>;
export function forwardRest<R, RProvider>(app: App<R>, declarations: Declarations, provider: Effect.Effect<Shape, never, RProvider>): App<R | RProvider>;
export function forwardRest<R, RProvider>(app: App<R>, declarations: Declarations, provider?: Effect.Effect<Shape, never, RProvider>): App<R | RProvider | Provider> {
  const source: Effect.Effect<Shape, never, RProvider | Provider> = provider ?? Provider.useSync((given) => given);
  const rest = undeclared(app, declarations);
  return {
    ...app,
    capabilities: [...app.capabilities, ...rest.capabilities.map((declaration) => Capability.forward(declaration, source))],
    events: [...(app.events ?? []), ...rest.events.map((declaration) => Event.forward(declaration, source))],
  };
}

const jsonSchemaKey = "acidcat/jsonSchema";

export { skillFromFrontmatter as skill } from "@acid-cat/shared-ts/skills";
export type { Skill, SkillFiles, SkillFrontmatter, Skills } from "@acid-cat/shared-ts/skills";

/** Whether an item matches each filter of `where` (spec/extensions/filters.md). With no `where`, each item matches. */
export { whereMatches } from "@acid-cat/spec-ts";

/**
 * Give a schema the JSON Schema that the catalog writes for it in place of the one that Effect derives, for example a
 * schema of a catalog file. The schema still decodes and encodes the values. Put the types that `jsonSchema` refers to
 * in its `$defs`: the catalog writes them in its own `$defs`.
 */
export const withJsonSchema: {
  (jsonSchema: JsonObject): <S extends Schema.Top>(schema: S) => S["Rebuild"];
  <S extends Schema.Top>(schema: S, jsonSchema: JsonObject): S["Rebuild"];
} = dual(2, <S extends Schema.Top>(schema: S, jsonSchema: JsonObject): S["Rebuild"] => schema.annotate({ [jsonSchemaKey]: jsonSchema }));

function jsonSchemaWithDefinitions(schema: Schema.Top): JsonObject {
  const carried = Schema.resolveAnnotations(schema)?.[jsonSchemaKey];
  if (isJsonObject(carried)) return carried;
  const { schema: json, definitions } = Schema.toJsonSchemaDocument(schema, { includeAnnotationKey: isJsonSchemaAnnotation });
  return Object.keys(definitions).length === 0 ? json : { ...json, $defs: definitions };
}

const documents = new WeakMap<App<unknown>, CatalogDocument>();

/**
 * The catalog of an application, as a JSON document. The document is written one time for each application. Later
 * calls give the same document.
 */
export function document(app: App<unknown>): CatalogDocument {
  let written = documents.get(app);
  if (written === undefined) {
    written = write(app);
    documents.set(app, written);
  }
  return written;
}

function write(app: App<unknown>): CatalogDocument {
  const types: Record<string, JsonObject> = {};

  const tags = new Map<Schema.Top, string>();
  const toJson = (schema: Schema.Top, where: string): JsonObject => moveDefinitions(jsonSchemaWithDefinitions(schema), types, where);

  const capabilities: Record<string, CatalogCapability> = {};
  for (const capability of app.capabilities) {
    if (capability.id in capabilities) throw new Error(`The capability ${capability.id} is declared two times.`);
    const failures: Record<string, JsonObject> = {};
    for (const failure of capability.failures ?? []) {
      const tag = tags.get(failure) ?? failureTag(failure);
      if (tag === undefined) throw new Error(`${capability.id}: each failure must be a Schema.TaggedStruct.`);
      tags.set(failure, tag);
      failures[tag] = toJson(failure, capability.id);
    }
    capabilities[capability.id] = {
      description: capability.description,
      audience: capability.audience,
      ...(capability.inputPropertyAudience === undefined || Object.keys(capability.inputPropertyAudience).length === 0 ? {} : { inputPropertyAudience: capability.inputPropertyAudience }),
      ...(capability.access === undefined ? {} : { access: capability.access }),
      ...(capability.input === undefined
        ? {}
        : { input: objectInput(inputSchema(capability.input, toJson(capability.input, capability.id)), types) }),
      ...(capability.output === undefined ? {} : { output: toJson(capability.output, capability.id) }),
      ...(capability.views === undefined ? {} : { views: capability.views }),
      ...(Object.keys(failures).length === 0 ? {} : { failures }),
      ...(capability.readOnly === true ? { readOnly: true } : {}),
      ...(capability.destructive === undefined ? {} : { destructive: capability.destructive }),
      ...(capability.idempotent === undefined ? {} : { idempotent: capability.idempotent }),
      ...(capability.state === undefined ? {} : { state: toJson(capability.state.schema, capability.id) }),
    };
  }

  const events: Record<string, CatalogEvent> = {};
  for (const event of app.events ?? []) {
    if (event.id in capabilities) throw new Error(`The id ${event.id} is both a capability and an event.`);
    if (event.id in events) throw new Error(`The event ${event.id} is declared two times.`);
    const payload = event.payload === undefined ? undefined : toJson(event.payload, event.id);
    if (payload !== undefined && !isObjectSchema(payload, types)) throw new Error(`${event.id}: the payload must be an object, for example a Schema.Struct.`);
    events[event.id] = {
      description: event.description,
      audience: event.audience,
      ...(event.access === undefined ? {} : { access: event.access }),
      ...(event.input === undefined ? {} : { input: objectInput(inputSchema(event.input, toJson(event.input, event.id)), types) }),
      ...(payload === undefined ? {} : { payload }),
    };
  }

  return catalogDocument(app, { types, capabilities, events });
}

function isObjectSchema(schema: JsonObject, types: { readonly [name: string]: JsonObject }): boolean {
  const name = typeof schema.$ref === "string" ? REFERENCE.exec(schema.$ref)?.[1] : undefined;
  const resolved = name === undefined ? schema : types[name];
  return resolved?.type === "object";
}

const isJsonSchemaAnnotation = (key: string): boolean => key.startsWith("x-") || key === "format";

const rendered = new WeakMap<CatalogDocument, string>();

/** The catalog of an application, as text in canonical form. */
export const render = (app: App<unknown>): string => perCatalog(rendered, document(app), canonicalText);

function failureTag(failure: Schema.Top): string | undefined {
  for (const side of [failure, Schema.toType(failure)]) {
    const { schema, definitions } = Schema.toJsonSchemaDocument(side);
    const tag = tagOf(schema, definitions);
    if (tag !== undefined) return tag;
  }
  return undefined;
}

function tagOf(schema: JsonObject, types: { readonly [name: string]: JsonObject }): string | undefined {
  const name = typeof schema.$ref === "string" ? REFERENCE.exec(schema.$ref)?.[1] : undefined;
  const resolved = name === undefined ? schema : types[name];
  const properties = resolved?.properties;
  const tag = Predicate.isReadonlyObject(properties) ? properties._tag : undefined;
  if (!Predicate.isReadonlyObject(tag)) return undefined;
  if (typeof tag.const === "string") return tag.const;
  if (Array.isArray(tag.enum) && tag.enum.length === 1 && typeof tag.enum[0] === "string") return tag.enum[0];
  return undefined;
}

/**
 * Effect writes an empty `Schema.Struct({})` as "not null", because an empty TypeScript object type accepts almost
 * any value. A catalog input is always an object, so write it as one. An empty struct is an input with no properties,
 * so it gets an empty `properties` (spec/catalog.md#capabilities).
 */
function inputSchema(input: Schema.Top, json: JsonObject): JsonObject {
  const notNull = Object.keys(json).length === 1 && JSON.stringify(json.not) === JSON.stringify({ type: "null" });
  if (!notNull) return json;
  const fields = "fields" in input ? input.fields : undefined;
  return Predicate.isReadonlyObject(fields) && Object.keys(fields).length === 0 ? { type: "object", properties: {} } : { type: "object" };
}
