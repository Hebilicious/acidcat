import { isJsonObject, REFERENCE } from "@acid-cat/spec-ts";
import type { JsonObject } from "@acid-cat/spec-ts";

import { GenerateError, uniqueNames, words } from "./model.ts";
import type { Declaration } from "./model.ts";

export const VALUE_ONLY_KEYWORDS = new Set([
  "$comment", "$schema", "default", "deprecated", "description", "examples", "format", "readOnly", "title", "writeOnly",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "pattern",
  "minItems", "maxItems", "uniqueItems", "minProperties", "maxProperties", "contentEncoding", "contentMediaType", "contentSchema",
]);

export const SHAPE_KEYWORDS = new Set(["$ref", "type", "enum", "properties", "required", "items", "additionalProperties"]);

export const CONSTRAINT_KEYWORDS = new Set([
  "allOf", "anyOf", "oneOf", "not", "if", "then", "else", "dependentRequired", "dependentSchemas",
]);

const SUBSCHEMA_SINGLE = [
  "items", "contains", "additionalProperties", "propertyNames", "if", "then", "else", "not",
  "unevaluatedItems", "unevaluatedProperties", "contentSchema",
] as const;
const SUBSCHEMA_ARRAY = ["prefixItems", "allOf", "anyOf", "oneOf"] as const;
const SUBSCHEMA_RECORD = ["properties", "patternProperties", "dependentSchemas"] as const;

export const TAG = "_tag";
export const WHERE = "where";

export const ESCAPES: { readonly [character: string]: string } = {
  "\\": "\\\\",
  '"': '\\"',
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
};

export const CAPABILITY_METADATA_MEMBERS = new Set(["description", "audience", "inputPropertyAudience", "access", "views", "readOnly", "destructive", "idempotent"]);

export const typeName = (schema: JsonObject): string | undefined => (typeof schema.type === "string" ? schema.type : undefined);

export function isPlain(schema: JsonObject): boolean {
  return Object.keys(schema).every((keyword) => SHAPE_KEYWORDS.has(keyword) || VALUE_ONLY_KEYWORDS.has(keyword) || keyword.startsWith("x-"));
}

function hasDisallowedConstraintKeyword(sub: JsonObject): boolean {
  return (
    sub.$ref !== undefined ||
    sub.$dynamicRef !== undefined ||
    sub.patternProperties !== undefined ||
    (sub.additionalProperties !== undefined && typeof sub.additionalProperties !== "boolean") ||
    (sub.unevaluatedProperties !== undefined && typeof sub.unevaluatedProperties !== "boolean")
  );
}

function isSafeObjectLiteral(value: unknown, declaredProperties: JsonObject): boolean {
  if (!isJsonObject(value)) return true;
  for (const [key, entry] of Object.entries(value)) {
    if (!Object.hasOwn(declaredProperties, key)) return false;
    const declared = declaredProperties[key];
    if (isJsonObject(entry)) {
      if (!isJsonObject(declared) || declared.$ref !== undefined || declared.$dynamicRef !== undefined || !isJsonObject(declared.properties)) return false;
      if (!isSafeObjectLiteral(entry, declared.properties)) return false;
    }
  }
  return true;
}

function isSafePropertyConstraint(sub: unknown, declared: unknown): boolean {
  if (typeof sub === "boolean") return true;
  if (!isJsonObject(sub) || hasDisallowedConstraintKeyword(sub)) return false;
  if (Object.hasOwn(sub, "const") && isJsonObject(sub.const)) {
    if (!isJsonObject(declared) || declared.$ref !== undefined || declared.$dynamicRef !== undefined || !isJsonObject(declared.properties)) return false;
    if (!isSafeObjectLiteral(sub.const, declared.properties)) return false;
  }
  if (Array.isArray(sub.enum) && sub.enum.some((entry) => isJsonObject(entry))) {
    if (!isJsonObject(declared) || declared.$ref !== undefined || declared.$dynamicRef !== undefined || !isJsonObject(declared.properties)) return false;
    const { properties: declaredProps } = declared;
    if (sub.enum.some((entry) => !isSafeObjectLiteral(entry, declaredProps))) return false;
  }
  if (sub.properties !== undefined || sub.required !== undefined || sub.dependentRequired !== undefined || sub.dependentSchemas !== undefined) {
    if (!isJsonObject(declared) || declared.$ref !== undefined || declared.$dynamicRef !== undefined || !isJsonObject(declared.properties)) return false;
    return isSafeConstraintSubschema(sub, declared.properties);
  }
  const declaredItems = isJsonObject(declared) ? declared.items : undefined;
  if (sub.items !== undefined && !isSafePropertyConstraint(sub.items, declaredItems)) return false;
  if (sub.contains !== undefined && !isSafePropertyConstraint(sub.contains, declaredItems)) return false;
  if (sub.prefixItems !== undefined && (!Array.isArray(sub.prefixItems) || !sub.prefixItems.every((item) => isSafePropertyConstraint(item, undefined)))) return false;
  for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
    const list = sub[keyword];
    if (list !== undefined && (!Array.isArray(list) || !list.every((item) => isSafePropertyConstraint(item, declared)))) return false;
  }
  for (const keyword of ["not", "if", "then", "else"] as const) {
    if (sub[keyword] !== undefined && !isSafePropertyConstraint(sub[keyword], declared)) return false;
  }
  return true;
}

function isSafeConstraintSubschema(sub: unknown, declaredProperties: JsonObject): boolean {
  if (typeof sub === "boolean") return true;
  if (!isJsonObject(sub) || hasDisallowedConstraintKeyword(sub)) return false;
  if (Object.hasOwn(sub, "const") && !isSafeObjectLiteral(sub.const, declaredProperties)) return false;
  if (Array.isArray(sub.enum) && sub.enum.some((entry) => !isSafeObjectLiteral(entry, declaredProperties))) return false;
  if (sub.required !== undefined) {
    if (!Array.isArray(sub.required) || sub.required.some((name) => typeof name !== "string" || !Object.hasOwn(declaredProperties, name))) return false;
  }
  if (sub.dependentRequired !== undefined) {
    if (!isJsonObject(sub.dependentRequired)) return false;
    for (const [key, value] of Object.entries(sub.dependentRequired)) {
      if (!Object.hasOwn(declaredProperties, key)) return false;
      if (!Array.isArray(value) || value.some((name) => typeof name !== "string" || !Object.hasOwn(declaredProperties, name))) return false;
    }
  }
  if (sub.dependentSchemas !== undefined) {
    if (!isJsonObject(sub.dependentSchemas)) return false;
    for (const [key, child] of Object.entries(sub.dependentSchemas)) {
      if (!Object.hasOwn(declaredProperties, key) || !isSafeConstraintSubschema(child, declaredProperties)) return false;
    }
  }
  if (sub.properties !== undefined) {
    if (!isJsonObject(sub.properties)) return false;
    for (const [key, child] of Object.entries(sub.properties)) {
      if (!Object.hasOwn(declaredProperties, key) || !isSafePropertyConstraint(child, declaredProperties[key])) return false;
    }
  }
  for (const keyword of ["allOf", "anyOf", "oneOf"] as const) {
    const list = sub[keyword];
    if (list !== undefined && (!Array.isArray(list) || !list.every((child) => isSafeConstraintSubschema(child, declaredProperties)))) return false;
  }
  for (const keyword of ["not", "if", "then", "else"] as const) {
    if (sub[keyword] !== undefined && !isSafeConstraintSubschema(sub[keyword], declaredProperties)) return false;
  }
  return true;
}

export function isConstraintOnlyObject(schema: JsonObject): boolean {
  if (typeName(schema) !== "object" || !isJsonObject(schema.properties)) return false;
  const { properties } = schema;
  if (schema.$ref !== undefined || schema.enum !== undefined || Object.hasOwn(schema, "const")) return false;
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== "boolean") return false;
  const keys = Object.keys(schema);
  if (!keys.some((keyword) => CONSTRAINT_KEYWORDS.has(keyword))) return false;
  if (!keys.every((keyword) => SHAPE_KEYWORDS.has(keyword) || VALUE_ONLY_KEYWORDS.has(keyword) || CONSTRAINT_KEYWORDS.has(keyword) || keyword.startsWith("x-"))) return false;
  const required = schema.required === undefined ? [] : Array.isArray(schema.required) ? schema.required : undefined;
  if (required === undefined || required.some((name) => typeof name !== "string" || !Object.hasOwn(properties, name))) return false;
  const constraints: Record<string, unknown> = {};
  for (const keyword of CONSTRAINT_KEYWORDS) {
    if (Object.hasOwn(schema, keyword)) constraints[keyword] = schema[keyword];
  }
  return isSafeConstraintSubschema(constraints, properties);
}

export function stripObjectConstraints(schema: JsonObject): { readonly schema: JsonObject; readonly stripped: boolean } {
  const dropConstraints = isConstraintOnlyObject(schema);
  let stripped = dropConstraints;
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (dropConstraints && CONSTRAINT_KEYWORDS.has(key)) continue;
    result[key] = value;
  }
  for (const keyword of SUBSCHEMA_SINGLE) {
    const child = result[keyword];
    if (!isJsonObject(child)) continue;
    const next = stripObjectConstraints(child);
    if (next.stripped) {
      stripped = true;
      result[keyword] = next.schema;
    }
  }
  for (const keyword of SUBSCHEMA_ARRAY) {
    const list = result[keyword];
    if (!Array.isArray(list)) continue;
    let changed = false;
    const mapped = list.map((item: unknown): unknown => {
      if (!isJsonObject(item)) return item;
      const next = stripObjectConstraints(item);
      if (next.stripped) {
        changed = true;
        return next.schema;
      }
      return item;
    });
    if (changed) {
      stripped = true;
      result[keyword] = mapped;
    }
  }
  for (const keyword of SUBSCHEMA_RECORD) {
    const map = result[keyword];
    if (!isJsonObject(map)) continue;
    let changed = false;
    const mapped: Record<string, unknown> = {};
    for (const [entryKey, child] of Object.entries(map)) {
      if (isJsonObject(child)) {
        const next = stripObjectConstraints(child);
        if (next.stripped) changed = true;
        mapped[entryKey] = next.schema;
      } else {
        mapped[entryKey] = child;
      }
    }
    if (changed) {
      stripped = true;
      result[keyword] = mapped;
    }
  }
  return { schema: stripped ? result : schema, stripped };
}

export function objectShape(schema: JsonObject): { readonly properties: JsonObject; readonly required: readonly unknown[] } | undefined {
  if (typeName(schema) !== "object" || (!isPlain(schema) && !isConstraintOnlyObject(schema))) return undefined;
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== "boolean") return undefined;
  const properties = schema.properties === undefined ? {} : isJsonObject(schema.properties) ? schema.properties : undefined;
  const required = Array.isArray(schema.required) ? schema.required : [];
  if (properties === undefined || required.some((name) => typeof name !== "string" || !Object.hasOwn(properties, name))) return undefined;
  return { properties, required };
}

export const isStruct = (schema: JsonObject): boolean => Object.hasOwn(schema, "properties") && objectShape(schema) !== undefined;

export function variantsOf(
  schema: JsonObject,
  isReserved: (variant: string) => boolean = () => false,
): readonly (readonly [variant: string, value: string])[] | undefined {
  if (!Array.isArray(schema.enum) || !isPlain(schema) || (schema.type !== undefined && schema.type !== "string")) return undefined;
  if (Object.keys(schema).some((keyword) => SHAPE_KEYWORDS.has(keyword) && keyword !== "enum" && keyword !== "type")) return undefined;
  const variants: (readonly [string, string])[] = [];
  for (const value of schema.enum) {
    const variant = typeof value === "string" ? words(value) : "";
    if (typeof value !== "string" || !/^[A-Za-z]/u.test(variant) || isReserved(variant) || variants.some(([used]) => used === variant)) return undefined;
    variants.push([variant, value]);
  }
  return variants.length === 0 ? undefined : variants;
}

export function referencedName(definitionNames: ReadonlySet<string>, schema: JsonObject): string | undefined {
  const name = typeof schema.$ref === "string" ? REFERENCE.exec(schema.$ref)?.[1] : undefined;
  const others = Object.keys(schema).some((keyword) => SHAPE_KEYWORDS.has(keyword) && keyword !== "$ref");
  return name !== undefined && definitionNames.has(name) && isPlain(schema) && !others ? name : undefined;
}

function isNullBranch(schema: unknown): boolean {
  if (!isJsonObject(schema)) return false;
  const keys = Object.keys(schema).filter((keyword) => !VALUE_ONLY_KEYWORDS.has(keyword) && !keyword.startsWith("x-"));
  return keys.length === 1 && ((keys[0] === "type" && schema.type === "null") || (keys[0] === "const" && schema.const === null));
}

export function nullableInner(schema: JsonObject): JsonObject | undefined {
  if (Array.isArray(schema.type) && schema.type.length === 2 && schema.type.includes("null") && isPlain(schema) && schema.enum === undefined) {
    const other: unknown = schema.type.find((entry) => entry !== "null");
    if (typeof other === "string" && other !== "null") return { ...schema, type: other };
  }
  const keys = Object.keys(schema).filter((keyword) => !VALUE_ONLY_KEYWORDS.has(keyword) && !keyword.startsWith("x-"));
  if (keys.length === 1 && (keys[0] === "anyOf" || keys[0] === "oneOf")) {
    const union = schema[keys[0]];
    if (Array.isArray(union) && union.length === 2) {
      const first: unknown = union[0];
      const second: unknown = union[1];
      if (isNullBranch(first) && isJsonObject(second) && !isNullBranch(second)) return second;
      if (isNullBranch(second) && isJsonObject(first) && !isNullBranch(first)) return first;
    }
  }
  return undefined;
}

export function mapValueSchema(schema: JsonObject): JsonObject | undefined {
  if (typeName(schema) !== "object" || !isPlain(schema) || !isJsonObject(schema.additionalProperties)) return undefined;
  if (schema.$ref !== undefined || schema.enum !== undefined || schema.items !== undefined) return undefined;
  if (schema.properties !== undefined && (!isJsonObject(schema.properties) || Object.keys(schema.properties).length > 0)) return undefined;
  if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.length > 0)) return undefined;
  return schema.additionalProperties;
}

export function isCyclicRef(
  target: string,
  owner: string,
  definitions: { readonly [name: string]: JsonObject },
  definitionNames: ReadonlySet<string>,
  seen = new Set<string>(),
): boolean {
  if (target === owner) return true;
  if (seen.has(target)) return false;
  seen.add(target);
  const schema = definitions[target];
  if (schema === undefined) return false;
  const reaches = (node: unknown): boolean => {
    if (!isJsonObject(node)) return false;
    const inner = nullableInner(node);
    if (inner !== undefined) return reaches(inner);
    const ref = referencedName(definitionNames, node);
    if (ref !== undefined) return isCyclicRef(ref, owner, definitions, definitionNames, seen);
    const shape = objectShape(node);
    if (shape !== undefined) return Object.values(shape.properties).some((child) => reaches(child));
    return false;
  };
  return reaches(schema);
}

export function filterSchemas(
  schema: unknown,
  reserved: readonly string[],
  toVariant: (field: string) => string = (field) => {
    const variant = words(field);
    return /^[A-Za-z]/u.test(variant) ? variant : `Field${variant}`;
  },
): readonly (readonly [variant: string, field: string, values: unknown])[] | undefined {
  if (!isJsonObject(schema) || schema.type !== "array" || !isJsonObject(schema.items) || !Array.isArray(schema.items.anyOf)) return undefined;
  const filters: (readonly [string, string, unknown])[] = [];
  const variantName = uniqueNames(reserved);
  for (const filter of schema.items.anyOf) {
    const properties = isJsonObject(filter) && isJsonObject(filter.properties) ? filter.properties : {};
    const field = isJsonObject(properties.field) ? properties.field.const : undefined;
    const values = isJsonObject(properties.values) ? properties.values : {};
    if (typeof field !== "string" || values.type !== "array" || values.items === undefined) return undefined;
    filters.push([variantName(toVariant(field)), field, values.items]);
  }
  return filters.length === 0 ? undefined : filters;
}

export function failureSets(declarations: readonly Declaration[], unique: (base: string) => string) {
  const sets = new Map<string, { readonly name: string; readonly failures: Declaration["failures"] }>();
  const nameOf = new Map<string, string>();
  for (const { id, failures } of declarations) {
    if (failures.length === 0) continue;
    const key = JSON.stringify(failures);
    const known = sets.get(key) ?? { name: unique(`Failure${failures.map(([tag]) => words(tag)).join("Or")}`), failures };
    sets.set(key, known);
    nameOf.set(id, known.name);
  }
  return { sets: [...sets.values()], nameOf };
}

export interface MetadataRenderers {
  readonly views: (value: unknown) => string;
  readonly access: (value: unknown) => string;
  readonly inputPropertyAudience: (field: string, targets: readonly string[]) => string;
  readonly audience: (targets: readonly string[]) => string;
  readonly readOnly: () => string;
  readonly destructive: (value: boolean) => string;
  readonly idempotent: (value: boolean) => string;
}

export function collectMetadataCalls(id: string, core: string, metadata: JsonObject, render: MetadataRenderers): string[] {
  const calls: string[] = [];
  for (const [key, value] of Object.entries(metadata)) {
    if (!CAPABILITY_METADATA_MEMBERS.has(key)) throw new GenerateError(`${id}: acid-cat generate --core ${core} cannot write the member ${key}`);
    if (key === "views") calls.push(render.views(value));
    if (key === "access") calls.push(render.access(value));
    if (key === "audience" && Array.isArray(value) && value.length > 0) calls.push(render.audience(value.map(String)));
    if (key === "inputPropertyAudience" && isJsonObject(value)) {
      for (const [field, targets] of Object.entries(value)) {
        if (Array.isArray(targets)) calls.push(render.inputPropertyAudience(field, targets.map(String)));
      }
    }
    if (key === "readOnly" && value === true) calls.push(render.readOnly());
    if (key === "destructive" && typeof value === "boolean") calls.push(render.destructive(value));
    if (key === "idempotent" && typeof value === "boolean") calls.push(render.idempotent(value));
  }
  return calls;
}

export function schemaExpressions(unique: (base: string) => string, emit: (name: string, schema: JsonObject) => void) {
  const names = new Map<string, string>();
  return (schema: JsonObject) => {
    const key = JSON.stringify(schema);
    let name = names.get(key);
    if (name === undefined) {
      name = unique(`schema${names.size}`);
      names.set(key, name);
      emit(name, schema);
    }
    return name + "()";
  };
}
