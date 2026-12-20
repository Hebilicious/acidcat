import { isJsonObject, typesUsedBy, visitObjects } from "@acid-cat/spec-ts";
import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";
import { Codegen, Schema, SchemaRepresentation } from "effect";

import { readSchemas } from "../catalog.ts";
import { declarationsOf, scopeCatalog, uniqueNames } from "./model.ts";
import type { GenerateOptions, NamedSchema } from "./model.ts";
import { stripObjectConstraints } from "./schema-shape.ts";
import {
  applicationBlock, carried, CHECK_HELPERS, checkName, checkWriter, declarationBlocks, declarationsBlock, declaresTag, definitionNamesOf,
  definitionsBlock, helperCode, ownSchema, placesOf, sharedSchemas, sourceOf,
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

type Representation = SchemaRepresentation.Representation;

function tagFailure(representation: Representation, tag: string): Representation {
  if (representation._tag !== "Objects") return representation;
  const literal = JSON.stringify(tag);
  return {
    ...representation,
    propertySignatures: representation.propertySignatures.map((property) => {
      if (property.name !== "_tag" || property.type._tag !== "Literal" || property.type.literal !== tag) return property;
      const toCode: SchemaRepresentation.Generation.Declaration = () => ({
        runtime: `Schema.tag(${literal})`,
        Type: literal,
        importDeclarations: ['import * as Schema from "effect/Schema"'],
      });
      return {
        ...property,
        type: {
          _tag: "Declaration",
          typeParameters: [],
          checks: property.type.checks,
          annotations: { ...property.type.annotations, toCode },
        },
      };
    }),
  };
}

function shareProperties(schemas: Record<string, Representation>, references: SchemaRepresentation.References) {
  const names = uniqueNames([...Object.keys(schemas), ...Object.keys(references)]);
  const shared = new Map<string, Representation>();
  const refs = new Map<Representation, SchemaRepresentation.Reference>();
  function visit(node: Representation): Representation {
    if (node._tag === "Arrays") return { ...node, rest: node.rest.map(visit) };
    if (node._tag === "Objects") {
      const propertySignatures = node.propertySignatures.map((property) => ({ ...property, type: refs.get(property.type) ?? visit(property.type) }));
      return { ...node, propertySignatures };
    }
    if (node._tag !== "Union") return node;
    const fields = node.types.flatMap((member) => member._tag === "Objects" ? member.propertySignatures : []);
    const candidates = fields.map(({ type }) => type).filter((type) => type._tag === "Arrays" || type._tag === "Union");
    const key = (representation: Representation) => JSON.stringify(SchemaRepresentation.toJson({ representation, references: {} }));
    for (const group of Map.groupBy(candidates, key).values()) {
      const first = group[0];
      if (first === undefined || group.length < 2) continue;
      const $ref = names(`$member${shared.size}`);
      shared.set($ref, first);
      schemas[$ref] = { _tag: "Reference", $ref };
      for (const type of group) refs.set(type, { _tag: "Reference", $ref });
    }
    return { ...node, types: node.types.map(visit) };
  }
  for (const [name, node] of Object.entries(schemas)) schemas[name] = visit(node);
  return shared;
}

function schemaCode(roots: readonly NamedSchema[], definitions: NonNullable<CatalogDocument["$defs"]>) {
  const fallback = new Set<NamedSchema>();
  const strippedDefs = new Set<string>();
  const strippedRoots = new Set<NamedSchema>();
  const strippedDefinitions: Record<string, JsonObject> = {};
  for (const [name, definition] of Object.entries(definitions)) {
    const { schema, stripped } = stripObjectConstraints(definition);
    strippedDefinitions[name] = schema;
    if (stripped) strippedDefs.add(name);
  }
  const safeDefinitions: Record<string, JsonObject> = { ...strippedDefinitions };
  const accepts = (schema: JsonObject, tag?: string) => {
    try {
      const [read] = readSchemas([schema], strippedDefinitions, "apply");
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
    const { schema: cleanRoot, stripped } = stripObjectConstraints(root.schema);
    if (stripped) strippedRoots.add(root);
    const schema = root.tag === undefined ? cleanRoot : { allOf: [cleanRoot, tagged] };
    if (accepts(schema, root.tag)) return schema;
    fallback.add(root);
    if (root.tag !== undefined) return tagged;
    return typeof schema.$ref === "string" ? { $ref: schema.$ref } : {};
  });
  if (roots.length === 0) {
    return {
      privateBindings: new Set<Codegen.Binding>(),
      finalized: { names: new Map<Codegen.Binding, string>(), declarations: [], imports: [] },
      rootByBinding: new Map<Codegen.Binding, NamedSchema>(),
      fallback,
      strippedDefs,
      strippedRoots,
    };
  }
  const [first = {}, ...rest] = schemas;
  const [head, ...tail] = readSchemas([first, ...rest], safeDefinitions, "apply");
  const multiDocument = SchemaRepresentation.toRepresentations([head.ast, ...tail.map((schema) => schema.ast)]);
  const namedSchemas: Record<string, SchemaRepresentation.Representation> = {};
  for (const [index, root] of roots.entries()) {
    const representation = multiDocument.representations[index];
    if (representation === undefined) throw new Error(`Missing schema for ${root.name}.`);
    namedSchemas[root.name] = representation;
  }
  const codeModule = new Codegen.Module(["$defs", "application", "declarations", "app", ...HELPERS.map(([name]) => name)]);
  codeModule.provideImport({
    module: "effect/Schema",
    kind: "Namespace",
    imported: "*",
    local: "Schema",
    typeOnly: false,
    attributes: "",
  });
  const shared = shareProperties(namedSchemas, multiDocument.references);
  for (const root of roots) {
    const representation = namedSchemas[root.name];
    if (root.tag !== undefined && representation !== undefined) namedSchemas[root.name] = tagFailure(representation, root.tag);
  }
  const bindings = codeModule.addSchemas(namedSchemas, { references: { ...multiDocument.references, ...Object.fromEntries(shared) } });
  const privateBindings = new Set<Codegen.Binding>();
  for (const [name, binding] of bindings) if (shared.has(name)) privateBindings.add(binding);
  const rootByBinding = new Map<Codegen.Binding, NamedSchema>();
  for (const root of roots) {
    const binding = bindings.get(root.name);
    if (binding === undefined) throw new Error(`Missing schema for ${root.name}.`);
    rootByBinding.set(binding, root);
  }
  return { privateBindings, finalized: codeModule.finalize(), rootByBinding, fallback, strippedDefs, strippedRoots };
}

export function generateEffect(catalog: CatalogDocument, options?: GenerateOptions): string {
  const scoped = scopeCatalog(catalog, options);
  const model = declarationsOf(scoped, "effect", ["$defs", "application", "declarations", "app", "Schema", ...HELPERS.map(([name]) => name)]);
  const { definitions } = model;
  const { schemas, aliases } = sharedSchemas(model);
  const { privateBindings, finalized, rootByBinding, fallback, strippedDefs, strippedRoots } = schemaCode(schemas, definitions);
  const needsCheck = (root: NamedSchema) =>
    fallback.has(root) ||
    strippedRoots.has(root) ||
    checkedByCode(root, definitions) ||
    [...typesUsedBy(root.schema, definitions).keys()].some((name) => strippedDefs.has(name));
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
  for (const { binding, fragments } of finalized.declarations) {
    const name = finalized.names.get(binding);
    const root = rootByBinding.get(binding);
    if (name === undefined || fragments.length !== 2) {
      blocks.push(fragments.join("\n"));
      continue;
    }
    const [typeDecl, constDecl] = fragments;
    const prefix = `export const ${name} = `;
    if (typeDecl === undefined || constDecl === undefined || !constDecl.startsWith(prefix)) {
      blocks.push(fragments.join("\n"));
      continue;
    }
    if (privateBindings.has(binding)) {
      blocks.push(`${constDecl.slice("export ".length)};`);
      continue;
    }
    if (root === undefined) {
      blocks.push(`${typeDecl};\n${constDecl};`);
      continue;
    }
    if (name !== root.name) throw new Error(`Effect names the type ${root.name} ${name}.`);
    const runtime = constDecl.slice(prefix.length);
    if (root.definition !== undefined) {
      blocks.push(`${typeDecl};\nexport const ${root.name} = ${expression(root, runtime)};`);
      continue;
    }
    blocks.push(`export const ${root.name} = ${expression(root, runtime)};\nexport type ${root.name} = typeof ${root.name}.Type;`);
  }
  blocks.push(...declarationBlocks(model, aliases, (failures) => `[${failures.map(([, name]) => name).join(", ")}]`));
  blocks.push(declarationsBlock(model), applicationBlock(model));
  const imports = schemas.length === 0 ? [] : ['import * as app from "@acid-cat/core-effect/App";', 'import * as Schema from "effect/Schema";', ...finalized.imports];
  return sourceOf(imports, [helperCode(HELPERS, needed).code, ...blocks]);
}
