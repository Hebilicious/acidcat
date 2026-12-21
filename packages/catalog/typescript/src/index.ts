import { viewErrors } from "@acid-cat/spec-ts";
import type { CliFlagSet, CliFlagSets, OutputViews } from "@acid-cat/spec-ts";
import { byCodePoint, canonicalText } from "./canonical.ts";
import { isJsonObject, reference, Schemas, type SchemaSource } from "./standard.ts";

export { canonicalText } from "./canonical.ts";
export type { CliFlagSet, CliFlagSets };

/** A JSON Schema 2020-12 schema, written as a plain object. */
export type Schema = { readonly [keyword: string]: unknown };

export interface TargetOptions {
  /** The surfaces that serve the target, such as `"typescript"` and `"webmcp"`. */
  readonly surfaces: readonly string[];
  readonly description?: string;
  /** Settings for the surfaces, in a form each surface defines. */
  readonly options?: Schema;
}

export type Access = string | { readonly all: readonly Access[] } | { readonly any: readonly Access[] };

export interface CapabilityOptions {
  /** What the capability does for its caller, written for people and agents. */
  readonly description: string;
  /** The targets the capability is offered to. Empty means no target. */
  readonly audience?: readonly string[];
  readonly inputPropertyAudience?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly access?: Access;
  /** The input schema. It must describe an object. Absent means an empty object. */
  readonly input?: SchemaSource;
  /** The schema of a successful call's value. Absent means `null`. */
  readonly output?: SchemaSource;
  readonly views?: OutputViews;
  /** The failures, keyed by tag. */
  readonly failures?: Readonly<Record<string, SchemaSource>>;
  /** `true` when a call changes nothing anyone can observe. A hint for clients. */
  readonly readOnly?: boolean;
  /** `true` when a call can delete or overwrite something that a client can see, `false` when a call only adds. A hint for clients. */
  readonly destructive?: boolean;
  /** `true` when a second call with the same input has no further effect that a client can see. A hint for clients. */
  readonly idempotent?: boolean;
  /** The schema of a value that clients can observe. */
  readonly state?: SchemaSource;
}

export interface EventOptions {
  /** What happens, and when the provider sends an occurrence, written for people and agents. */
  readonly description: string;
  /** The targets the event is offered to. Empty means no target. */
  readonly audience?: readonly string[];
  readonly access?: Access;
  /** The input schema of a subscription, for example a filter. It must describe an object. Absent means an empty object. */
  readonly input?: SchemaSource;
  /** The schema of the data of each occurrence. It must describe an object. Absent means an empty object. */
  readonly payload?: SchemaSource;
}

const ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)+$/;
const NAME = /^[a-z][a-z0-9-]*(:[a-z][a-z0-9-]*)?$/;
const TYPE_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const REFERENCE = /^#\/\$defs\/([A-Za-z][A-Za-z0-9_]*)$/;
const FILTERABLE_TYPES = new Set(["string", "integer", "number", "boolean"]);
const WHERE_DESCRIPTION = "Each filter keeps the items whose field is or contains one of the values (op =), or none of the values (op !=).";

export class Catalog {
  readonly #scopes: readonly string[] | undefined;
  readonly #title: string | undefined;
  readonly #description: string | undefined;
  readonly #targets = new Map<string, TargetOptions>();
  readonly #schemas = new Schemas();
  readonly #types = this.#schemas.types;
  readonly #capabilities = new Map<string, CapabilityOptions>();
  readonly #events = new Map<string, EventOptions>();

  constructor(options: { readonly scopes?: readonly string[]; readonly title?: string; readonly description?: string } = {}) {
    this.#scopes = options.scopes;
    this.#title = options.title;
    this.#description = options.description;
  }

  target(name: string, options: TargetOptions): this {
    if (this.#targets.has(name)) throw new Error(`The target ${name} is declared twice`);
    this.#targets.set(name, options);
    return this;
  }

  /** Declare a shared type, and get the schema that references it. */
  type(name: string, schema: SchemaSource): Schema {
    if (this.#types.has(name)) throw new Error(`The type ${name} is declared twice`);
    this.#types.set(name, this.#schemas.convert(schema, "output", name));
    return reference(name);
  }

  /**
   * The schema of the input property `where` (spec/extensions/filters.md): one filter schema for each filterable field
   * of the item schema, in code point order. The item schema, and each of its properties, can reference a declared
   * type. Throws when the item schema has no filterable field.
   */
  where(item: SchemaSource): Schema {
    const properties = this.#resolve(this.#schemas.convert(item, "output")).properties;
    const fields = isJsonObject(properties)
      ? Object.keys(properties)
          .sort(byCodePoint)
          .flatMap((field) => {
            const schema = properties[field];
            const values = isJsonObject(schema) ? this.#filterValueSchema(schema) : undefined;
            return values === undefined ? [] : [[field, values] as const];
          })
      : [];
    if (fields.length === 0) throw new Error("The item schema has no filterable field: an enum of strings, a string, an integer, a number, a boolean, or an array of one of them");
    return {
      description: WHERE_DESCRIPTION,
      items: {
        anyOf: fields.map(([field, schema]) => ({
          properties: {
            field: { const: field },
            op: { enum: ["=", "!="] },
            values: { items: schema, minItems: 1, type: "array" },
          },
          required: ["field", "op", "values"],
          type: "object",
        })),
      },
      type: "array",
    };
  }

  #filterValueSchema(schema: Schema): Schema | undefined {
    if (this.#isFilterableScalar(schema)) return schema;
    const resolved = this.#resolve(schema);
    if (resolved.type === "array" && isJsonObject(resolved.items) && this.#isFilterableScalar(resolved.items)) return resolved.items;
    return undefined;
  }

  #isScalarFilterSchema(schema: Schema): boolean {
    const { enum: values, type } = this.#resolve(schema);
    const isEnumOfStrings = Array.isArray(values) && values.length > 0 && values.every((value: unknown) => typeof value === "string");
    return isEnumOfStrings || (typeof type === "string" && FILTERABLE_TYPES.has(type));
  }

  #isNullSchema(schema: Schema): boolean {
    return this.#resolve(schema).type === "null";
  }

  #isFilterableScalar(schema: Schema): boolean {
    if (this.#isScalarFilterSchema(schema)) return true;
    const resolved = this.#resolve(schema);
    const { enum: values, type } = resolved;
    if (
      Array.isArray(values)
      && values.length > 0
      && values.every((value: unknown) => typeof value === "string" || value === null)
      && values.some((value: unknown) => typeof value === "string")
    ) {
      return true;
    }
    if (Array.isArray(type) && type.length === 2 && type.includes("null")) {
      const other: unknown = type.find((entry) => entry !== "null");
      if (typeof other === "string" && FILTERABLE_TYPES.has(other)) return true;
    }
    const hasAnyOf = Object.hasOwn(resolved, "anyOf");
    const hasOneOf = Object.hasOwn(resolved, "oneOf");
    const union = hasAnyOf !== hasOneOf ? (hasAnyOf ? resolved.anyOf : resolved.oneOf) : undefined;
    if (Array.isArray(union) && union.length === 2 && isJsonObject(union[0]) && isJsonObject(union[1])) {
      return (
        (this.#isNullSchema(union[0]) && this.#isScalarFilterSchema(union[1]))
        || (this.#isNullSchema(union[1]) && this.#isScalarFilterSchema(union[0]))
      );
    }
    return false;
  }

  capability(id: string, options: CapabilityOptions): this {
    if (this.#capabilities.has(id)) throw new Error(`The capability ${id} is declared twice`);
    const { input, output, state, failures, ...rest } = options;
    this.#capabilities.set(id, {
      ...rest,
      ...(input === undefined ? {} : { input: this.#schemas.convert(input, "input") }),
      ...(output === undefined ? {} : { output: this.#schemas.convert(output, "output") }),
      ...(state === undefined ? {} : { state: this.#schemas.convert(state, "output") }),
      ...(failures === undefined ? {} : {
        failures: Object.fromEntries(Object.entries(failures).map(([tag, schema]) => [tag, this.#schemas.convert(schema, "output")])),
      }),
    });
    return this;
  }

  event(id: string, options: EventOptions): this {
    if (this.#events.has(id)) throw new Error(`The event ${id} is declared twice`);
    const { input, payload, ...rest } = options;
    this.#events.set(id, {
      ...rest,
      ...(input === undefined ? {} : { input: this.#schemas.convert(input, "input") }),
      ...(payload === undefined ? {} : { payload: this.#schemas.convert(payload, "output") }),
    });
    return this;
  }

  /** The catalog rules this catalog breaks. Empty when it conforms. */
  validate(): string[] {
    const problems: string[] = [];
    for (const [name, target] of this.#targets) {
      if (!NAME.test(name)) problems.push(`the target name ${name} is malformed`);
      if (target.surfaces.length === 0) problems.push(`the target ${name} has no surfaces`);
      if (new Set(target.surfaces).size !== target.surfaces.length) problems.push(`the target ${name} repeats a surface`);
      for (const surface of target.surfaces) {
        if (!NAME.test(surface)) problems.push(`the target ${name} names the malformed surface ${surface}`);
      }
      const cli = isJsonObject(target.options) ? target.options.cli : undefined;
      if (isJsonObject(cli) && cli.flagCase !== undefined) {
        if (!target.surfaces.includes("cli") || (cli.flagCase !== "exact" && cli.flagCase !== "kebab" && cli.flagCase !== "any")) {
          problems.push(`target ${name} has invalid flagCase`);
        }
      }
    }
    for (const [name, schema] of this.#types) {
      if (!TYPE_NAME.test(name)) problems.push(`the type name ${name} is malformed`);
      if (!isJsonObject(schema)) problems.push(`the type ${name} is not a JSON object`);
      problems.push(...this.#referenceProblems(schema).map((problem) => `the type ${name} ${problem}`));
    }
    for (const [id, capability] of this.#capabilities) {
      const schemas: (readonly [string, Schema | undefined])[] = [
        ["input", capability.input],
        ["output", capability.output],
        ["state", capability.state],
        ...Object.entries(capability.failures ?? {}).map(([tag, schema]) => [`failure ${tag}`, schema] as const),
      ];
      problems.push(...schemaProblems(id, schemas));
      problems.push(...this.#entryProblems(id, capability));
      for (const [field, targets] of Object.entries(capability.inputPropertyAudience ?? {})) {
        const input = this.#resolve(capability.input ?? {});
        if (!isJsonObject(input.properties) || !Object.hasOwn(input.properties, field) || (Array.isArray(input.required) && input.required.includes(field))) {
          problems.push(`${id} inputPropertyAudience needs an optional property ${field}`);
        }
        if (new Set(targets).size !== targets.length || targets.some((target) => !capability.audience?.includes(target))) {
          problems.push(`${id} inputPropertyAudience.${field} must name distinct targets in the audience`);
        }
      }
      for (const [, schema] of schemas) {
        if (schema !== undefined) problems.push(...this.#referenceProblems(schema).map((problem) => `${id} ${problem}`));
      }
    }
    for (const [id, event] of this.#events) {
      if (this.#capabilities.has(id)) problems.push(`${id} is both a capability and an event`);
      problems.push(...schemaProblems(id, [["input", event.input], ["payload", event.payload]]));
      problems.push(...this.#entryProblems(id, event));
      if (isJsonObject(event.payload) && this.#resolve(event.payload).type !== "object") {
        problems.push(`${id} payload does not describe an object`);
      }
      for (const schema of [event.input, event.payload]) {
        if (schema !== undefined) problems.push(...this.#referenceProblems(schema).map((problem) => `${id} ${problem}`));
      }
    }
    problems.push(...viewErrors({ targets: Object.fromEntries(this.#targets), capabilities: Object.fromEntries(this.#capabilities), $defs: Object.fromEntries(this.#types) }));
    return problems;
  }

  #entryProblems(id: string, entry: { readonly description: string; readonly audience?: readonly string[]; readonly input?: Schema }): string[] {
    const problems: string[] = [];
    if (id.length > 128 || !ID.test(id)) problems.push(`the id ${id} is malformed`);
    if (entry.description.trim() === "") problems.push(`${id} has no description`);
    const audience = entry.audience ?? [];
    if (new Set(audience).size !== audience.length) problems.push(`${id} repeats a target in its audience`);
    for (const target of audience) {
      if (!this.#targets.has(target)) problems.push(`${id} names the undeclared target ${target}`);
    }
    if (isJsonObject(entry.input) && this.#resolve(entry.input).type !== "object") {
      problems.push(`${id} input does not describe an object`);
    }
    return problems;
  }

  /** The catalog as a JSON value. Throws when the catalog breaks a rule. */
  toJSON(): Schema {
    const problems = this.validate();
    if (problems.length > 0) throw new Error(`The catalog does not conform:\n${problems.join("\n")}`);
    return compact({
      acidcat: "0.1",
      title: this.#title,
      scopes: this.#scopes,
      description: this.#description,
      targets: Object.fromEntries(
        [...this.#targets].map(([name, target]) => [
          name,
          compact({ surfaces: target.surfaces, description: target.description, options: target.options }),
        ]),
      ),
      $defs: this.#types.size === 0 ? undefined : Object.fromEntries(this.#types),
      capabilities: Object.fromEntries(
        [...this.#capabilities].map(([id, capability]) => [
          id,
          compact({
            description: capability.description,
            access: capability.access,
            audience: capability.audience ?? [],
            input: capability.input,
            output: capability.output,
            views: capability.views,
            failures: Object.keys(capability.failures ?? {}).length === 0 ? undefined : capability.failures,
            readOnly: capability.readOnly,
            destructive: capability.destructive,
            idempotent: capability.idempotent,
            state: capability.state,
            inputPropertyAudience: Object.keys(capability.inputPropertyAudience ?? {}).length === 0 ? undefined : capability.inputPropertyAudience,
          }),
        ]),
      ),
      events:
        this.#events.size === 0
          ? undefined
          : Object.fromEntries(
              [...this.#events].map(([id, event]) => [
                id,
                compact({ description: event.description, access: event.access, audience: event.audience ?? [], input: event.input, payload: event.payload }),
              ]),
            ),
    });
  }

  /** The catalog as JSON text in canonical form, ready to write to `acidcat.catalog.json`. */
  render(): string {
    return canonicalText(this.toJSON());
  }

  #resolve(schema: Schema): Schema {
    const name = typeof schema.$ref === "string" ? REFERENCE.exec(schema.$ref)?.[1] : undefined;
    const resolved = name === undefined ? schema : (this.#types.get(name) ?? schema);
    return isJsonObject(resolved) ? resolved : {};
  }

  #referenceProblems(schema: unknown): string[] {
    const problems: string[] = [];
    visit(schema, (node) => {
      if (Object.hasOwn(node, "$defs")) problems.push("carries its own $defs; declare shared types with type()");
      if (node.$ref === undefined) return;
      const name = typeof node.$ref === "string" ? REFERENCE.exec(node.$ref)?.[1] : undefined;
      if (name === undefined || !this.#types.has(name)) problems.push(`references ${typeof node.$ref === "string" ? node.$ref : JSON.stringify(node.$ref)}, which is not a type`);
    });
    return problems;
  }
}

/**
 * The schemas of a capability or an event that are not JSON objects. The types of this library allow only objects,
 * but a JavaScript caller can still give a boolean schema such as `true`.
 */
function schemaProblems(id: string, schemas: readonly (readonly [string, unknown])[]): string[] {
  return schemas
    .filter(([, schema]) => schema !== undefined && !isJsonObject(schema))
    .map(([member]) => `${id} ${member} is not a JSON object`);
}

function compact(value: Record<string, unknown>): Schema {
  return Object.fromEntries(Object.entries(value).filter(([, member]) => member !== undefined));
}

function visit(value: unknown, onObject: (node: Readonly<Record<string, unknown>>) => void): void {
  if (Array.isArray(value)) {
    value.forEach((item: unknown) => visit(item, onObject));
  } else if (isJsonObject(value)) {
    onObject(value);
    Object.values(value).forEach((item) => visit(item, onObject));
  }
}
