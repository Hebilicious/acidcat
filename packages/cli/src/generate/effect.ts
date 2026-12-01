import { typesUsedBy, visitObjects } from "@acid-cat/spec-ts";
import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";
import { SchemaRepresentation } from "effect";

import { readSchemas } from "../catalog.ts";
import { declarationsOf } from "./model.ts";
import type { NamedSchema } from "./model.ts";
import {
  applicationBlock, carried, CHECK_HELPERS, checkName, checkWriter, declarationBlock, declarationsBlock, definitionsBlock, helperCode, placesOf, sourceOf,
} from "./typescript.ts";
import type { Helper } from "./typescript.ts";

/**
 * Effect strips the properties that a struct does not name before a check of the decoded value runs. The check of the
 * encoded value sees the value as it arrives.
 */
const HELPERS: readonly Helper[] = [
  ...CHECK_HELPERS,
  ["checked", `function checked<S extends Schema.Top>(schema: S, check: (value: unknown, path: Path, issues: Issues) => boolean) {
  return Schema.declare(Schema.is(Schema.toEncoded(schema))).check(Schema.makeFilter((value) => {
    const issues: Issues = [];
    check(value, [], issues);
    return issues.map(({ path, message }) => ({ path, issue: message }));
  })).pipe(Schema.decodeTo(schema));
}`, ["Path", "Issues"]],
  ["checkedFailure", `function checkedFailure<S extends Schema.Top>(schema: S, check: (value: unknown, path: Path, issues: Issues) => boolean) {
  return checked(schema, (value, path, issues) => check(withoutTag(value), path, issues));
}`, ["checked", "withoutTag"]],
];

function closedObject(root: NamedSchema, definitions: NonNullable<CatalogDocument["$defs"]>): boolean {
  let closed = false;
  const check = (node: JsonObject) => { if (node.additionalProperties === false) closed = true; };
  visitObjects(root.schema, check);
  for (const type of typesUsedBy(root.schema, definitions).values()) visitObjects(type, check);
  return closed;
}

/** A failure that has a closed object reads as an empty schema in Effect, because its `_tag` is not a property of it. */
function schemaCode(roots: readonly NamedSchema[], definitions: NonNullable<CatalogDocument["$defs"]>) {
  const fallback = new Set<NamedSchema>();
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
    if ((root.tag === undefined || !closedObject(root, definitions)) && accepts(schema)) return schema;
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
  const model = declarationsOf(catalog, ["$defs", "application", "declarations", "app", "Schema", ...HELPERS.map(([name]) => name)]);
  const { definitions, schemas } = model;
  const { document, fallback } = schemaCode(schemas, definitions);
  const needsCheck = (root: NamedSchema) => fallback.has(root) || closedObject(root, definitions);
  const definitionNames = new Map(schemas.flatMap((root) => (root.definition === undefined ? [] : [[root.definition, root.name] as const])));
  const whereOf = placesOf(model);
  const needed = new Set<string>();
  const checkFunction = checkWriter("effect", definitionNames, needed);
  const checks = new Map<string, string>();
  for (const root of schemas.filter(needsCheck)) {
    const own = root.definition === undefined ? root.schema : (definitions[root.definition] ?? {});
    if (!checks.has(root.name)) checks.set(root.name, checkFunction(whereOf(root), root.name, own));
    for (const [definition, schema] of typesUsedBy(own, definitions)) {
      const name = definitionNames.get(definition) ?? definition;
      if (!checks.has(name)) checks.set(name, checkFunction(`type ${definition}`, name, schema));
    }
  }
  const blocks = [definitionsBlock(model), ...checks.values()];
  function expression(root: NamedSchema, runtime: string) {
    const helper = root.tag === undefined ? "checked" : "checkedFailure";
    if (needsCheck(root)) needed.add(helper);
    return `app.withJsonSchema(
  ${needsCheck(root) ? `${helper}(${runtime}, ${checkName(root.name)})` : runtime},
  ${carried(model, root.schema)},
)`;
  }
  const byDefinition = new Map(schemas.flatMap((root) => (root.definition === undefined ? [] : [[root.definition, root] as const])));
  const references = [
    ...Object.entries(document.references.recursives).map(([$ref, code]) => ({ $ref, code, recursive: true })),
    ...document.references.nonRecursives.map((reference) => ({ ...reference, recursive: false })),
  ];
  for (const { $ref, code, recursive } of references) {
    const root = byDefinition.get($ref);
    const runtime = recursive ? `Schema.suspend((): Schema.Codec<${$ref}> => ${code.runtime})` : code.runtime;
    const schema = root === undefined ? runtime : expression(root, runtime);
    blocks.push(`export type ${$ref} = ${code.Type};\nexport const ${$ref} = ${schema};`);
  }
  for (const [index, root] of schemas.entries()) {
    const code = document.codes[index];
    if (code === undefined) throw new Error(`Missing schema for ${root.name}.`);
    if (root.definition !== undefined) {
      if (code.runtime !== root.name) throw new Error(`Effect names the type ${root.name} ${code.runtime}.`);
      continue;
    }
    blocks.push(`export const ${root.name} = ${expression(root, code.runtime)};\nexport type ${root.name} = typeof ${root.name}.Type;`);
  }
  for (const declaration of model.declarations) {
    blocks.push(declarationBlock(declaration, (failures) => `[${failures.map(([, name]) => name).join(", ")}]`));
  }
  blocks.push(declarationsBlock(model), applicationBlock(model));
  const imports = schemas.length === 0 ? [] : ['import * as app from "@acid-cat/core-effect/App";', 'import { Schema } from "effect";'];
  return sourceOf(imports, [helperCode(HELPERS, needed).code, ...blocks]);
}
