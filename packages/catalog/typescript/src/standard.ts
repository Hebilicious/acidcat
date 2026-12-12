import { canonicalText } from "./canonical.ts";
import type { Schema } from "./index.ts";

type Direction = "input" | "output";
type Converter<Result = Schema> = Record<Direction, (options: { target: "draft-2020-12" }) => Result>;
export type SchemaSource = Schema | { readonly "~standard": { readonly jsonSchema: Converter } };

export const isJsonObject = (value: unknown): value is Schema => value !== null && typeof value === "object" && !Array.isArray(value);

function isConverter(value: unknown): value is Converter<unknown> {
  return isJsonObject(value) && typeof value.input === "function" && typeof value.output === "function";
}

const maps = new Set(["properties", "patternProperties", "dependentSchemas"]);
const singles = new Set([
  "additionalProperties", "unevaluatedProperties", "propertyNames", "items", "unevaluatedItems",
  "contains", "not", "if", "then", "else", "contentSchema",
]);
const lists = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);

export function reference(name: string): Schema {
  return { $ref: `#/$defs/${name}` };
}

export class Schemas {
  readonly types = new Map<string, Schema>();
  readonly #names = new Map<string, string>();

  convert(source: SchemaSource, direction: Direction, declared?: string): Schema {
    const standard = source?.["~standard"];
    const converter = isJsonObject(standard) ? standard.jsonSchema : undefined;
    if (!isConverter(converter)) return source;
    const document = converter[direction]({ target: "draft-2020-12" });
    if (!isJsonObject(document)) throw new TypeError("Expected a JSON Schema object");

    const definitions = new Map<string, Schema>();
    const names = new Map<string, string>();
    const child = (value: unknown): unknown => isJsonObject(value) ? lift(value) : value;

    const define = (ref: string, definition: Schema): string => {
      const known = names.get(ref);
      if (known !== undefined) return known;
      const key = ref.slice("#/$defs/".length);
      const own = declared !== undefined && document.$ref === ref;
      let name = own ? declared : key;
      if (!own && (name === declared || this.types.has(name))) {
        const base = name + (direction === "input" ? "Input" : "Output");
        name = base;
        for (let i = 2; name === declared || this.types.has(name) || definitions.has(`#/$defs/${name}`); i++) name = base + i;
      }
      names.set(ref, name);
      const body = lift(definition, false);
      const signature = canonicalText(body);
      const match = this.#names.get(signature);
      if (!own && match !== undefined) {
        names.set(ref, match);
        return match;
      }
      this.types.set(name, body);
      this.#names.set(signature, name);
      return name;
    };

    const lift = (schema: Schema, reuse = true): Schema => {
      const { $schema: _dialect, $defs, ...keywords } = schema;
      const body: Record<string, unknown> = keywords;
      if (isJsonObject($defs)) {
        for (const [key, definition] of Object.entries($defs)) {
          if (!isJsonObject(definition)) throw new TypeError(`The type ${key} is not a JSON object`);
          definitions.set(`#/$defs/${key}`, definition);
        }
      }
      for (const [key, value] of Object.entries(body)) {
        if (maps.has(key) && isJsonObject(value)) {
          body[key] = Object.fromEntries(Object.entries(value).map(([field, item]) => [field, child(item)]));
        } else if (lists.has(key) && Array.isArray(value)) {
          body[key] = value.map(child);
        } else if (singles.has(key)) {
          body[key] = child(value);
        } else if (key === "$ref" && typeof value === "string") {
          const definition = definitions.get(value);
          if (definition !== undefined) {
            const key = value.slice("#/$defs/".length);
            if (schema === document && direction === "input" && this.types.has(key)) {
              const input = lift(definition);
              definitions.delete(value);
              delete body.$ref;
              return { ...input, ...body };
            }
            const name = define(value, definition);
            if (schema === document && declared === name) {
              delete body.$ref;
              return { ...this.types.get(name), ...body };
            }
            body.$ref = `#/$defs/${name}`;
          }
        }
      }
      const match = reuse && this.#names.size > 0 ? this.#names.get(canonicalText(body)) : undefined;
      return match === undefined ? body : reference(match);
    };

    const result = lift(document, declared === undefined);
    for (const [ref, definition] of definitions) define(ref, definition);
    if (declared !== undefined) this.#names.set(canonicalText(result), declared);
    return result;
  }
}
