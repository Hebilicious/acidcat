import { typesUsedBy, visitObjects } from "@acid-cat/spec-ts";
import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";
import { SchemaRepresentation } from "effect";

import { catalogSchemas, readSchemas } from "../catalog.ts";

interface Root {
  readonly name: string;
  readonly schema: JsonObject;
  readonly tag?: string;
}

const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const words = (text: string) => text.split(/[^A-Za-z0-9]+/u).map(upperFirst).join("");

function uniqueNames() {
  const used = new Set<string>();
  return (base: string) => {
    let name = base;
    for (let index = 2; used.has(name); index++) name = base + index;
    used.add(name);
    return name;
  };
}

function literal(value: unknown, indent?: number): string {
  return JSON.stringify(value, null, indent).replace(/"__proto__":/gu, '["__proto__"]:');
}

function schemaCode(roots: readonly Root[], definitions: NonNullable<CatalogDocument["$defs"]>) {
  const fallback = new Set<Root>();
  const safeDefinitions = { ...definitions };
  const accepts = (schema: JsonObject) => {
    try {
      readSchemas([schema], definitions, "apply");
      return true;
    } catch {
      return false;
    }
  };
  for (const name of Object.keys(definitions)) {
    if (!accepts({ $ref: `#/$defs/${name}` })) safeDefinitions[name] = {};
  }
  const schemas = roots.map((root) => {
    const tagged = { type: "object", properties: { _tag: { const: root.tag } }, required: ["_tag"] };
    const schema = root.tag === undefined ? root.schema : { allOf: [root.schema, tagged] };
    if (accepts(schema)) return schema;
    fallback.add(root);
    if (root.tag !== undefined) return tagged;
    return typeof schema.$ref === "string" ? { $ref: schema.$ref } : {};
  });
  const [first = {}, ...rest] = schemas;
  const [head, ...tail] = readSchemas([first, ...rest], safeDefinitions, "apply");
  const document = SchemaRepresentation.toCodeDocument(SchemaRepresentation.toRepresentations([head.ast, ...tail.map((schema) => schema.ast)]));
  return { document, fallback };
}

export function generateEffect(catalog: CatalogDocument): string {
  const definitions = catalog.$defs ?? {};
  const unique = uniqueNames();
  const roots = new Map<string, Root>();
  const key = (schema: JsonObject, tag?: string) => JSON.stringify([schema, tag]);
  const register = (name: string, schema: JsonObject, tag?: string) => {
    const id = key(schema, tag);
    if (!roots.has(id)) roots.set(id, { name, schema, ...(tag === undefined ? {} : { tag }) });
    return id;
  };
  const named = Object.keys(definitions).map((name) => register(name, { $ref: `#/$defs/${name}` }));
  const members = new Map<string, Map<string, string>>();
  for (const [id, member, schema] of catalogSchemas(catalog)) {
    const tag = member.startsWith("failure ") ? member.slice("failure ".length) : undefined;
    const name = tag === undefined ? words(id) + upperFirst(member) : `Failure${words(tag)}`;
    const slots = members.get(id) ?? new Map<string, string>();
    slots.set(member, register(name, schema, tag));
    members.set(id, slots);
  }

  const { document, fallback } = schemaCode([...roots.values()], definitions);
  const needsValidator = (root: Root) => {
    if (fallback.has(root)) return true;
    let closed = false;
    const check = (node: JsonObject) => { if (node.additionalProperties === false) closed = true; };
    visitObjects(root.schema, check);
    for (const type of typesUsedBy(root.schema, definitions).values()) visitObjects(type, check);
    return closed;
  };
  const imports = [];
  const blocks = [];
  const hasDefs = named.length > 0;
  if ([...roots.values()].some((root) => !needsValidator(root))) imports.push('import * as app from "@acid-cat/core-effect/App";');
  if (roots.size > 0) imports.push('import { Schema } from "effect";');
  if ([...roots.values()].some(needsValidator)) imports.push('import { checked } from "@acid-cat/core-effect/JsonSchema";');
  if (hasDefs) blocks.push(`const $defs = ${literal(definitions, 2)} as const;`);
  const carried = (schema: JsonObject) => hasDefs ? `{ ${literal(schema).slice(1, -1)}${Object.keys(schema).length ? ", " : ""}$defs }` : literal(schema);
  const rootNames = new Map<string, string>();
  const namedRoots = new Map<string, Root>();
  for (const [index, id] of named.entries()) {
    const name = document.codes[index]?.runtime;
    const root = roots.get(id);
    if (root === undefined || name === undefined) throw new Error("Missing named schema.");
    rootNames.set(id, name);
    namedRoots.set(name, root);
  }
  function expression(root: Root, runtime: string) {
    const json = carried(root.schema);
    return `${needsValidator(root) ? "checked" : "app.withJsonSchema"}(
  ${runtime},
  ${json},
)`;
  }
  const references = [
    ...Object.entries(document.references.recursives).map(([$ref, code]) => ({ $ref, code, recursive: true })),
    ...document.references.nonRecursives.map((reference) => ({ ...reference, recursive: false })),
  ];
  for (const { $ref, code, recursive } of references) {
    unique($ref);
    const root = namedRoots.get($ref);
    const runtime = recursive ? `Schema.suspend((): Schema.Codec<${$ref}> => ${code.runtime})` : code.runtime;
    const schema = root === undefined ? runtime : expression(root, runtime);
    blocks.push(`export type ${$ref} = ${code.Type};\nexport const ${$ref} = ${schema};`);
  }
  for (const [index, [id, root]] of [...roots].entries()) {
    if (rootNames.has(id)) continue;
    const code = document.codes[index];
    if (code === undefined) throw new Error(`Missing schema for ${root.name}.`);
    const name = unique(root.name);
    const runtime = expression(root, code.runtime);
    blocks.push(`export const ${name} = ${runtime};\nexport type ${name} = typeof ${name}.Type;`);
    rootNames.set(id, name);
  }

  function declaration(id: string, metadata: JsonObject) {
    const fields = [`  id: ${literal(id)},`];
    for (const [name, value] of Object.entries(metadata)) fields.push(`  ${literal(name)}: ${literal(value)},`);
    const failures = [];
    for (const [member, schema] of members.get(id) ?? []) {
      const name = rootNames.get(schema);
      if (member.startsWith("failure ")) failures.push(name);
      else fields.push(`  ${member}: ${member === "state" ? `{ schema: ${name} }` : name},`);
    }
    if (failures.length > 0) fields.push(`  failures: [${failures.join(", ")}],`);
    const name = unique(id.replace(/[.-]([a-z0-9])/gu, (_, next: string) => next.toUpperCase()));
    blocks.push(`export const ${name} = {\n${fields.join("\n")}\n} as const;`);
  }
  for (const [id, { input: _input, output: _output, failures: _failures, state: _state, audience = [], ...metadata }] of Object.entries(catalog.capabilities)) {
    declaration(id, { ...metadata, audience });
  }
  for (const [id, { input: _input, payload: _payload, audience = [], ...metadata }] of Object.entries(catalog.events ?? {})) {
    declaration(id, { ...metadata, audience });
  }
  const { title, description, targets } = catalog;
  blocks.push(`export const application = ${literal({ title, description, targets }, 2)} as const;`);
  return [...(imports.length > 0 ? [imports.join("\n")] : []), ...blocks].join("\n\n") + "\n";
}
