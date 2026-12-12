import { canonicalText } from "@acid-cat/catalog";
import { accessScopes, inputPropertyAudienceErrors, isAccess, bundle, cliAliases, eventSchemasOf, mcpHeaderErrors, mcpOptionsErrors, REFERENCE, resolveType, schemasOf, targetCatalog, visitObjects } from "@acid-cat/spec-ts";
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
  capability: ["description", "audience", "access", "input", "output", "failures", "readOnly", "destructive", "idempotent", "state", "inputPropertyAudience"],
  event: ["description", "audience", "access", "input", "payload"],
  cliOptions: ["aliases", "default"],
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
  const warnings = [...accessWarnings(catalog), ...unknownMembers(catalog), ...(errors.length === 0 ? schemaWarnings(catalog) : [])];
  if (text !== undefined && text !== canonicalText(catalog)) {
    warnings.push("the file is not in canonical form: run `acid-cat format --write`");
  }
  return { errors, warnings };
}

function ruleErrors(catalog: Catalog): string[] {
  const errors: string[] = [];
  const types = catalog.$defs ?? {};
  for (const [name, type] of Object.entries(types)) {
    errors.push(...referenceErrors(type, types).map((error) => `type ${name} ${error}`));
  }
  const entries = [
    ...Object.entries(catalog.capabilities).map(([id, capability]) => ({ id, entry: capability, schemas: schemasOf(capability) })),
    ...Object.entries(catalog.events ?? {}).map(([id, event]) => ({ id, entry: event, schemas: eventSchemasOf(event) })),
  ];
  for (const id of Object.keys(catalog.events ?? {})) {
    if (Object.hasOwn(catalog.capabilities, id)) errors.push(`${id}: the id is both a capability and an event`);
  }
  for (const [id, capability] of Object.entries(catalog.capabilities)) {
    errors.push(...inputPropertyAudienceErrors(id, capability, types));
    const output = resolveType(capability.output ?? {}, types);
    const field = output["x-acidcat-verdict"];
    if (field === undefined) continue;
    const verdict = typeof field === "string" && isObject(output.properties) ? output.properties[field] : undefined;
    if (output.type !== "object" || !isStringArray(output.required) || typeof field !== "string" || !output.required.includes(field) ||
      !isObject(verdict) || resolveType(verdict, types).type !== "boolean") {
      errors.push(`${id}: x-acidcat-verdict must name a required boolean output property`);
    }
  }
  for (const { id, entry, schemas } of entries) {
    for (const target of entry.audience ?? []) {
      if (!Object.hasOwn(catalog.targets, target)) errors.push(`${id}: the audience names ${target}, which is not a target`);
    }
    for (const [member, schema] of schemas) {
      const references = referenceErrors(schema, types);
      errors.push(...references.map((error) => `${id} ${member} ${error}`));
      if ((member === "input" || member === "payload") && references.length === 0 && resolveType(schema, types).type !== "object") {
        errors.push(`${id}: the ${member} is not an object`);
      }
      if (member === "input" && references.length === 0) {
        errors.push(...mcpHeaderErrors(bundle(schema, types)).map((error) => `${id} input: ${error}`));
      }
    }
  }
  for (const [name, target] of Object.entries(catalog.targets)) errors.push(...cliAliases(catalog, name).errors, ...mcpOptionsErrors(name, target));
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

function schemaWarnings(catalog: Catalog): string[] {
  const definitions = catalog.$defs ?? {};
  const warnings: string[] = [];
  for (const [id, member, schema] of catalogSchemas(catalog)) {
    try {
      readSchemas([schema], definitions, "ignore");
    } catch (cause) {
      warnings.push(`${id} ${member}: cannot check this schema: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  return warnings;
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

