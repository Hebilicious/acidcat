import { isJsonObject, typesUsedBy, visitObjects } from "@acid-cat/spec-ts";
import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";
import { Schema, SchemaRepresentation } from "effect";

import { readSchemas } from "../catalog.ts";
import { declarationsOf, scopeCatalog } from "./model.ts";
import type { GenerateOptions, NamedSchema } from "./model.ts";
import {
  applicationBlock, carried, CHECK_HELPERS, checkName, checkWriter, declarationBlock, declarationsBlock, declaresTag, definitionNamesOf,
  definitionsBlock, helperCode, ownSchema, placesOf, sourceOf,
} from "./typescript.ts";
import type { Helper } from "./typescript.ts";

/** An Effect struct removes the properties that it does not name, when it decodes and when it encodes. */
const HELPERS: readonly Helper[] = [
  ...CHECK_HELPERS,
  ["checked", `function checked<S extends Schema.Top>(schema: S, check: (value: unknown, path: Path, issues: Issues) => boolean) {
  const filter = Schema.makeFilter((value) => {
    const issues: Issues = [];
    check(value, [], issues);
    return issues.map(({ path, message }) => ({ path, issue: message }));
  });
  return Schema.declare(Schema.is(Schema.toEncoded(schema))).check(filter).pipe(Schema.decodeTo(schema.check(filter)));
}`, ["Path", "Issues"]],
  ["checkedFailure", `function checkedFailure<S extends Schema.Top>(schema: S, check: (value: unknown, path: Path, issues: Issues) => boolean) {
  return checked(schema, (value, path, issues) => check(withoutTag(value), path, issues));
}`, ["checked", "withoutTag"]],
];

/** Effect divides decimals for `multipleOf`; core-rust and the generated check divide binary floating-point numbers. */
const unlikeEffect = (node: JsonObject) =>
  node.additionalProperties === false || (typeof node.multipleOf === "number" && !Number.isInteger(node.multipleOf));

function checkedByCode(root: NamedSchema, definitions: NonNullable<CatalogDocument["$defs"]>): boolean {
  let found = false;
  const check = (node: JsonObject) => { if (unlikeEffect(node)) found = true; };
  visitObjects(root.schema, check);
  for (const type of typesUsedBy(root.schema, definitions).values()) visitObjects(type, check);
  return found;
}

function schemaCode(roots: readonly NamedSchema[], definitions: NonNullable<CatalogDocument["$defs"]>) {
  const fallback = new Set<NamedSchema>();
  const safeDefinitions = { ...definitions };
  const accepts = (schema: JsonObject, tag?: string) => {
    try {
      const [read] = readSchemas([schema], definitions, "apply");
      if (tag === undefined) return true;
      if (read.ast._tag === "Never") return false;
      const { schema: json } = Schema.toJsonSchemaDocument(read);
      const property = isJsonObject(json.properties) ? json.properties._tag : undefined;
      return isJsonObject(property) && (property.const === tag || (Array.isArray(property.enum) && property.enum.length === 1 && property.enum[0] === tag));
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
    if (accepts(schema, root.tag)) return schema;
    fallback.add(root);
    if (root.tag !== undefined) return tagged;
    return typeof schema.$ref === "string" ? { $ref: schema.$ref } : {};
  });
  const [first = {}, ...rest] = schemas;
  const [head, ...tail] = readSchemas([first, ...rest], safeDefinitions, "apply");
  const document = SchemaRepresentation.toCodeDocument(SchemaRepresentation.toRepresentations([head.ast, ...tail.map((schema) => schema.ast)]));
  return { document, fallback };
}

export function generateEffect(catalog: CatalogDocument, options?: GenerateOptions): string {
  const scoped = scopeCatalog(catalog, options);
  const model = declarationsOf(scoped, "effect", ["$defs", "application", "declarations", "app", "Schema", ...HELPERS.map(([name]) => name)]);
  const { definitions, schemas } = model;
  const { document, fallback } = schemaCode(schemas, definitions);
  const needsCheck = (root: NamedSchema) => fallback.has(root) || checkedByCode(root, definitions);
  const definitionNames = definitionNamesOf(model);
  const whereOf = placesOf(model);
  const needed = new Set<string>();
  const checkFunction = checkWriter(definitionNames, needed);
  const checks = new Map<string, string>();
  for (const root of schemas.filter(needsCheck)) {
    const own = ownSchema(model, root);
    if (!checks.has(root.name)) checks.set(root.name, checkFunction(whereOf(root), root.name, own));
    for (const [definition, schema] of typesUsedBy(own, definitions)) {
      const name = definitionNames.get(definition) ?? definition;
      if (!checks.has(name)) checks.set(name, checkFunction(`type ${definition}`, name, schema));
    }
  }
  const blocks = [definitionsBlock(model), ...checks.values()];
  function expression(root: NamedSchema, runtime: string) {
    const helper = root.tag === undefined || declaresTag(ownSchema(model, root), definitions) ? "checked" : "checkedFailure";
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
