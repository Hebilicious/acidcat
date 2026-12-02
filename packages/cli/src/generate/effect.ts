import { typesUsedBy, visitObjects } from "@acid-cat/spec-ts";
import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";
import { SchemaRepresentation } from "effect";

import { readSchemas } from "../catalog.ts";
import { declarationsOf } from "./model.ts";
import type { NamedSchema } from "./model.ts";
import { applicationBlock, carried, declarationBlock, declarationsBlock, definitionsBlock, sourceOf } from "./typescript.ts";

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
  const model = declarationsOf(catalog, ["$defs", "application", "declarations", "app", "Schema", "checked"]);
  const { definitions, schemas } = model;
  const { document, fallback } = schemaCode(schemas, definitions);
  const needsValidator = (root: NamedSchema) => {
    if (fallback.has(root)) return true;
    let closed = false;
    const check = (node: JsonObject) => { if (node.additionalProperties === false) closed = true; };
    visitObjects(root.schema, check);
    for (const type of typesUsedBy(root.schema, definitions).values()) visitObjects(type, check);
    return closed;
  };
  const imports = [];
  if (schemas.some((root) => !needsValidator(root))) imports.push('import * as app from "@acid-cat/core-effect/App";');
  if (schemas.length > 0) imports.push('import { Schema } from "effect";');
  if (schemas.some(needsValidator)) imports.push('import { checked } from "@acid-cat/core-effect/JsonSchema";');
  const blocks = [definitionsBlock(model)];
  function expression(root: NamedSchema, runtime: string) {
    return `${needsValidator(root) ? "checked" : "app.withJsonSchema"}(
  ${runtime},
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
  return sourceOf(imports, blocks);
}
