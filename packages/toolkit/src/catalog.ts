import { canonicalText } from "@acid-cat/catalog";
import { accessScopes, inputPropertyAudienceErrors, isAccess, isOutputViews, viewErrors, bundle, cliAliases, cliFlagErrors, eventSchemasOf, mcpHeaderErrors, mcpOptionsErrors, mcpToolNameErrors, REFERENCE, resolveType, schemasOf, targetCatalog, visitObjects } from "@acid-cat/spec-ts";
import type { CatalogCapability, CatalogDocument as Catalog, CatalogEvent } from "@acid-cat/spec-ts";
import { Result, Schema, SchemaIssue, SchemaRepresentation } from "effect";
import type { JsonSchema } from "effect";

import catalogJsonSchema from "../../../schemas/catalog.schema.json" with { type: "json" };
import { isObject, isRecordOf, isStringArray } from "./json.ts";
import type { JsonObject } from "./json.ts";

export { bundle, targetCatalog };
export type { Catalog };

/** The result of a check. An error breaks a rule. A warning breaks a recommendation. */
export interface Report {
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
}

const KNOWN_MEMBERS = {
  catalog: ["acidcat", "title", "description", "targets", "scopes", "$defs", "capabilities", "events"],
  target: ["surfaces", "description", "options"],
  capability: ["description", "audience", "access", "input", "output", "views", "failures", "readOnly", "destructive", "idempotent", "state", "inputPropertyAudience"],
  event: ["description", "audience", "access", "input", "payload"],
  cliOptions: ["aliases", "default", "flagCase", "preferredViews", "flagSets", "generic"],
  mcpOptions: ["skills"],
};

const optional = (object: JsonObject, key: string, isMember: (value: unknown) => boolean): boolean =>
  !Object.hasOwn(object, key) || isMember(object[key]);

const isString = (value: unknown): value is string => typeof value === "string";

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

const isTarget = (value: unknown): value is Catalog["targets"][string] => isObject(value) && isStringArray(value.surfaces);

const isCapability = (value: unknown): value is CatalogCapability =>
  isObject(value) &&
  typeof value.description === "string" &&
  optional(value, "access", isAccess) &&
  optional(value, "audience", isStringArray) &&
  optional(value, "inputPropertyAudience", (fields) => isRecordOf(fields, isStringArray)) &&
  optional(value, "input", isObject) &&
  optional(value, "output", isObject) &&
  optional(value, "views", isOutputViews) &&
  optional(value, "state", isObject) &&
  optional(value, "failures", (failures) => isRecordOf(failures, isObject)) &&
  optional(value, "readOnly", isBoolean) &&
  optional(value, "destructive", isBoolean) &&
  optional(value, "idempotent", isBoolean);

const isEvent = (value: unknown): value is CatalogEvent =>
  isObject(value) &&
  typeof value.description === "string" &&
  optional(value, "access", isAccess) &&
  optional(value, "audience", isStringArray) &&
  optional(value, "input", isObject) &&
  optional(value, "payload", isObject);

export const isCatalog = (value: unknown): value is Catalog =>
  isObject(value) &&
  typeof value.acidcat === "string" &&
  optional(value, "title", isString) &&
  optional(value, "description", isString) &&
  optional(value, "scopes", isStringArray) &&
  isRecordOf(value.targets, isTarget) &&
  optional(value, "$defs", (types) => isRecordOf(types, isObject)) &&
  isRecordOf(value.capabilities, isCapability) &&
  optional(value, "events", (events) => isRecordOf(events, isEvent));

const decodeCatalog = (() => {
  const { $defs, $schema: _schema, $id: _id, ...root } = catalogJsonSchema;
  const definitions: JsonSchema.Definitions = $defs;
  const schema = SchemaRepresentation.fromJsonSchemaDocument(
    { dialect: "draft-2020-12", schema: root, definitions },
    { patterns: "apply" },
  );
  // A schema imported from JSON Schema has no transformations, so its type side checks the same values and needs no
  // services to decode.
  const catalog = Schema.toType(schema).pipe(Schema.refine(isCatalog, { message: "the members do not have the types of a catalog" }));
  return Schema.decodeUnknownResult(catalog);
})();

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

/** Check a catalog. When `text` is given, the file must also be in canonical form. */
export function check(document: unknown, text?: string): Report {
  const decoded = decodeCatalog(document);
  if (Result.isFailure(decoded)) {
    const errors = formatIssues(decoded.failure.issue).issues.map(
      (issue) => `${(issue.path ?? []).map((key) => `[${JSON.stringify(key)}]`).join("") || "the catalog"}: ${issue.message}`,
    );
    return { errors, warnings: [] };
  }
  const catalog = decoded.success;
  const errors = ruleErrors(catalog);
  const warnings = [...accessWarnings(catalog), ...unknownMembers(catalog)];
  if (text !== undefined && text !== canonicalText(catalog)) {
    warnings.push("the file is not in canonical form: run `acid-cat format write`");
  }
  return { errors, warnings };
}

function ruleErrors(catalog: Catalog): string[] {
  const errors: string[] = [];
  const types = catalog.$defs ?? {};
  for (const [name, type] of Object.entries(types)) {
    errors.push(...referenceErrors(type, types).map((error) => `type ${name} ${error}`));
    errors.push(...schemaErrors(`type ${name}`, type));
  }
  const entries = [
    ...Object.entries(catalog.capabilities).map(([id, capability]) => ({ id, entry: capability, schemas: schemasOf(capability) })),
    ...Object.entries(catalog.events ?? {}).map(([id, event]) => ({ id, entry: event, schemas: eventSchemasOf(event) })),
  ];
  for (const id of Object.keys(catalog.events ?? {})) {
    if (Object.hasOwn(catalog.capabilities, id)) errors.push(`${id}: the id is both a capability and an event`);
  }
  for (const [id, capability] of Object.entries(catalog.capabilities)) errors.push(...inputPropertyAudienceErrors(id, capability, types));
  for (const { id, entry, schemas } of entries) {
    for (const target of entry.audience ?? []) {
      if (!Object.hasOwn(catalog.targets, target)) errors.push(`${id}: the audience names ${target}, which is not a target`);
    }
    for (const [member, schema] of schemas) {
      const references = referenceErrors(schema, types);
      errors.push(...references.map((error) => `${id} ${member} ${error}`));
      errors.push(...schemaErrors(`${id} ${member}`, schema));
      if ((member === "input" || member === "payload") && references.length === 0 && resolveType(schema, types).type !== "object") {
        errors.push(`${id}: the ${member} is not an object`);
      }
      if (member === "input" && references.length === 0) {
        errors.push(...mcpHeaderErrors(bundle(schema, types)).map((error) => `${id} input: ${error}`));
      }
    }
  }
  errors.push(...viewErrors(catalog), ...mcpToolNameErrors(catalog));
  for (const [name, target] of Object.entries(catalog.targets)) errors.push(...cliFlagErrors(catalog, name), ...cliAliases(catalog, name).errors, ...mcpOptionsErrors(name, target));
  return errors;
}

export function catalogSchemas(catalog: Catalog): readonly (readonly [string, string, JsonObject])[] {
  return [
    ...Object.entries(catalog.capabilities).flatMap(([id, capability]) => schemasOf(capability).map(([member, schema]) => [id, member, schema] as const)),
    ...Object.entries(catalog.events ?? {}).flatMap(([id, event]) => eventSchemasOf(event).map(([member, schema]) => [id, member, schema] as const)),
  ];
}

function accessWarnings(catalog: Catalog): string[] {
  const scopes = new Set(catalog.scopes);
  const warnings: string[] = [];
  for (const [id, entry] of [...Object.entries(catalog.capabilities), ...Object.entries(catalog.events ?? {})]) {
    if (entry.access === undefined) {
      if (catalog.scopes !== undefined) warnings.push(`${id}: missing access`);
      continue;
    }
    for (const name of accessScopes(entry.access)) {
      if (!scopes.has(name)) warnings.push(`${id}: unknown scope ${name}`);
    }
  }
  return warnings;
}

function unknownMembers(catalog: Catalog): string[] {
  const unknown = (where: string, value: JsonObject, known: readonly string[]) =>
    Object.keys(value)
      .filter((key) => !known.includes(key) && !key.startsWith("x-"))
      .map((key) => `${where}: unknown member ${key}; give extensions an x- prefix`);
  return [
    ...unknown("the catalog", catalog, KNOWN_MEMBERS.catalog),
    ...Object.entries(catalog.targets).flatMap(([name, target]) => [
      ...unknown(`target ${name}`, target, KNOWN_MEMBERS.target),
      ...(isObject(target.options) && isObject(target.options.cli)
        ? unknown(`target ${name} options.cli`, target.options.cli, KNOWN_MEMBERS.cliOptions)
        : []),
      ...(isObject(target.options) && isObject(target.options.mcp)
        ? unknown(`target ${name} options.mcp`, target.options.mcp, KNOWN_MEMBERS.mcpOptions)
        : []),
    ]),
    ...Object.entries(catalog.capabilities).flatMap(([id, capability]) =>
      unknown(id, capability, KNOWN_MEMBERS.capability),
    ),
    ...Object.entries(catalog.events ?? {}).flatMap(([id, event]) => unknown(id, event, KNOWN_MEMBERS.event)),
  ];
}

export function readSchemas(schemas: readonly [JsonObject, ...JsonObject[]], definitions: JsonSchema.Definitions, patterns: "apply" | "ignore") {
  return SchemaRepresentation.fromJsonSchemaMultiDocument({ dialect: "draft-2020-12", schemas, definitions }, { patterns });
}

const SCHEMA_TYPES = new Set(["null", "boolean", "object", "array", "number", "string", "integer"]);
const SUBSCHEMA_KEYWORDS = ["items", "contains", "additionalProperties", "propertyNames", "if", "then", "else", "not", "unevaluatedItems", "unevaluatedProperties", "contentSchema"] as const;
const SUBSCHEMA_LIST_KEYWORDS = ["prefixItems", "allOf", "anyOf", "oneOf"] as const;
const SUBSCHEMA_MAP_KEYWORDS = ["properties", "patternProperties", "dependentSchemas"] as const;

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isNonNegativeInteger = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
const isUniqueStringArray = (value: unknown): value is readonly string[] => isStringArray(value) && new Set(value).size === value.length;
const isSchemaType = (value: unknown): boolean =>
  (typeof value === "string" && SCHEMA_TYPES.has(value)) ||
  (isUniqueStringArray(value) && value.length > 0 && value.every((entry) => SCHEMA_TYPES.has(entry)));

function isValidPattern(pattern: string): boolean {
  try {
    new RegExp(pattern, "u");
    return true;
  } catch {
    return false;
  }
}

const KEYWORD_RULES: readonly (readonly [readonly string[], (value: unknown) => boolean, string])[] = [
  [["type"], isSchemaType, "must be a JSON Schema type or a non-empty array of unique types"],
  [["enum", "examples"], Array.isArray, "must be an array"],
  [["multipleOf"], (value) => isFiniteNumber(value) && value > 0, "must be a positive number"],
  [["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"], isFiniteNumber, "must be a number"],
  [["minLength", "maxLength", "minItems", "maxItems", "minProperties", "maxProperties", "minContains", "maxContains"], isNonNegativeInteger, "must be a non-negative integer"],
  [["pattern"], (value) => typeof value === "string" && isValidPattern(value), "must be a valid regular expression"],
  [["uniqueItems", "deprecated", "readOnly", "writeOnly"], isBoolean, "must be a boolean"],
  [["title", "description", "format", "contentEncoding", "contentMediaType", "$schema", "$id", "$anchor", "$dynamicRef", "$dynamicAnchor", "$comment"], isString, "must be a string"],
  [["$anchor", "$dynamicAnchor"], (value) => typeof value !== "string" || /^[A-Za-z_][-A-Za-z0-9._]*$/u.test(value), "must be a valid anchor"],
  [["$id"], (value) => typeof value !== "string" || /^[^\s#]*#?$/u.test(value), "must not contain a non-empty fragment or whitespace"],
  [["$vocabulary"], (value) => isRecordOf(value, isBoolean), "must be an object of booleans"],
  [["required"], isUniqueStringArray, "must be an array of unique strings"],
];

const escapePointer = (segment: string): string => segment.replaceAll("~", "~0").replaceAll("/", "~1");
const locationOf = (where: string, pointer: string): string => (pointer === "" ? where : `${where} at ${pointer}`);

function schemaErrors(where: string, schema: unknown, pointer = ""): string[] {
  if (typeof schema === "boolean") return [];
  if (!isObject(schema)) return [`${locationOf(where, pointer)}: must be a JSON Schema object or boolean`];
  const errors: string[] = [];
  const at = locationOf(where, pointer);
  for (const [keywords, valid, message] of KEYWORD_RULES) {
    for (const keyword of keywords) {
      if (Object.hasOwn(schema, keyword) && !valid(schema[keyword])) errors.push(`${at}: ${keyword} ${message}`);
    }
  }
  if (Object.hasOwn(schema, "dependentRequired")) {
    const map = schema.dependentRequired;
    if (!isObject(map)) errors.push(`${at}: dependentRequired must be an object`);
    else {
      for (const [key, value] of Object.entries(map)) {
        if (!isUniqueStringArray(value)) errors.push(`${locationOf(where, `${pointer}/dependentRequired/${escapePointer(key)}`)}: must be an array of unique strings`);
      }
    }
  }
  for (const keyword of SUBSCHEMA_KEYWORDS) {
    if (Object.hasOwn(schema, keyword)) errors.push(...schemaErrors(where, schema[keyword], `${pointer}/${keyword}`));
  }
  for (const keyword of SUBSCHEMA_LIST_KEYWORDS) {
    if (!Object.hasOwn(schema, keyword)) continue;
    const list = schema[keyword];
    if (!Array.isArray(list) || list.length === 0) errors.push(`${at}: ${keyword} must be a non-empty array of schemas`);
    else for (const [index, item] of list.entries()) errors.push(...schemaErrors(where, item, `${pointer}/${keyword}/${index}`));
  }
  for (const keyword of SUBSCHEMA_MAP_KEYWORDS) {
    if (!Object.hasOwn(schema, keyword)) continue;
    const map = schema[keyword];
    if (!isObject(map)) errors.push(`${at}: ${keyword} must be an object`);
    else {
      for (const [key, child] of Object.entries(map)) {
        const childPointer = `${pointer}/${keyword}/${escapePointer(key)}`;
        if (keyword === "patternProperties" && !isValidPattern(key)) errors.push(`${locationOf(where, childPointer)}: key must be a valid regular expression`);
        errors.push(...schemaErrors(where, child, childPointer));
      }
    }
  }
  return errors;
}

function referenceErrors(schema: unknown, types: { readonly [name: string]: JsonObject }): string[] {
  const errors: string[] = [];
  visitObjects(schema, (node) => {
    if (Object.hasOwn(node, "$defs")) errors.push("has its own $defs; put shared types in the catalog's $defs");
    if (node.$ref === undefined) return;
    const name = typeof node.$ref === "string" ? REFERENCE.exec(node.$ref)?.[1] : undefined;
    if (name === undefined || !Object.hasOwn(types, name)) {
      const reference = typeof node.$ref === "string" ? node.$ref : JSON.stringify(node.$ref);
      errors.push(`references ${reference}, which is not a type`);
    }
  });
  return errors;
}

