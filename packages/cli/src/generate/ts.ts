import { isJsonObject } from "@acid-cat/spec-ts";
import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";

import { declarationsOf, GenerateError, scopeCatalog } from "./model.ts";
import type { GenerateOptions } from "./model.ts";
import {
  applicationBlock, carried, CHECK_HELPERS, checkName, checkWriter, declarationBlock, declarationsBlock, declaresTag, definitionNamesOf,
  definitionsBlock, helperCode, literal, ownSchema, placesOf, sharedSchemas, referencedType, sourceOf, typeNames,
} from "./typescript.ts";
import type { Helper } from "./typescript.ts";

const HELPERS: readonly Helper[] = [
  ...CHECK_HELPERS,
  ["Check", "type Check<T> = (value: unknown, path: Path, issues: Issues) => value is T;", ["Path", "Issues"]],
  ["standard", `function standard<T>(check: Check<T>, jsonSchema: JsonObject) {
  const schema: StandardSchemaV1<T> = {
    "~standard": {
      version: 1,
      vendor: "acid-cat",
      validate: (value) => {
        const issues: Issues = [];
        return check(value, [], issues) ? { value } : { issues };
      },
    },
  };
  return withJsonSchema(schema, jsonSchema);
}`, ["Check", "Issues", "StandardSchemaV1", "JsonObject", "withJsonSchema"]],
  ["failure", `function failure<T>(check: Check<T>, jsonSchema: JsonObject) {
  const schema: StandardSchemaV1<T> = {
    "~standard": {
      version: 1,
      vendor: "acid-cat",
      validate: (value) => {
        const issues: Issues = [];
        const data = withoutTag(value);
        return check(data, [], issues) ? { value: data } : { issues };
      },
    },
  };
  return withJsonSchema(schema, jsonSchema);
}`, ["Check", "Issues", "StandardSchemaV1", "JsonObject", "withJsonSchema", "withoutTag"]],
];

const IMPORTS: readonly (readonly [name: string, module: string, typeOnly: boolean])[] = [
  ["withJsonSchema", "@acid-cat/core-ts", false],
  ["StandardSchemaV1", "@acid-cat/core-ts", true],
  ["JsonObject", "@acid-cat/spec-ts", true],
];

function importsOf(used: ReadonlySet<string>): readonly string[] {
  const imports = [];
  for (const module of ["@acid-cat/core-ts", "@acid-cat/spec-ts"]) {
    const of = IMPORTS.filter(([name, from]) => from === module && used.has(name));
    const values = of.filter(([, , typeOnly]) => !typeOnly).map(([name]) => name);
    const types = of.filter(([, , typeOnly]) => typeOnly).map(([name]) => name);
    if (values.length > 0) imports.push(`import { ${values.join(", ")} } from "${module}";`);
    if (types.length > 0) imports.push(`import type { ${types.join(", ")} } from "${module}";`);
  }
  return imports;
}

function typeWriter(definitionNames: ReadonlyMap<string, string>, needed: Set<string>) {
  function typeOf(where: string, schema: unknown): string {
    if (schema === true) return "unknown";
    if (schema === false) return "never";
    if (!isJsonObject(schema)) throw new GenerateError(`${where}: a schema is not an object or a boolean`);
    const parts: string[] = [];
    if (schema.$ref !== undefined) parts.push(referencedType(definitionNames, where, schema));
    if (Array.isArray(schema.enum)) parts.push(schema.enum.map((value) => literal(value)).join(" | ") || "never");
    else if (Object.hasOwn(schema, "const")) parts.push(literal(schema.const));
    else if (schema.type !== undefined) parts.push(typeNames(schema.type).map((type) => valueType(where, schema, type)).join(" | "));
    if (Array.isArray(schema.allOf)) parts.push(...schema.allOf.map((member) => typeOf(where, member)));
    for (const union of [schema.anyOf, schema.oneOf]) {
      if (!Array.isArray(union)) continue;
      const members = union.map((member) => typeOf(where, member));
      if (!members.includes("unknown")) parts.push(members.join(" | "));
    }
    const known = parts.filter((part) => part !== "unknown");
    if (known.length === 0) return "unknown";
    return known.length === 1 ? (known[0] ?? "unknown") : known.map((part) => (part.includes("|") ? `(${part})` : part)).join(" & ");
  }

  function valueType(where: string, schema: JsonObject, type: string): string {
    if (type === "integer") return "number";
    if (type === "array") {
      const rest = schema.items === undefined ? "unknown" : typeOf(where, schema.items);
      if (!Array.isArray(schema.prefixItems)) return `ReadonlyArray<${rest}>`;
      const grouped = (each: string) => (/[|&]/u.test(each) ? `(${each})` : each);
      const prefix = schema.prefixItems.map((member) => `${grouped(typeOf(where, member))}?`);
      return `readonly [${[...prefix, `...${grouped(rest)}[]`].join(", ")}]`;
    }
    if (type !== "object") return type;
    const properties = isJsonObject(schema.properties) ? schema.properties : {};
    const required = Array.isArray(schema.required) ? schema.required.filter((name) => typeof name === "string") : [];
    const fields = Object.entries(properties).map(([name, property]) => `readonly ${literal(name)}${required.includes(name) ? "" : "?"}: ${typeOf(where, property)}`);
    for (const name of required) if (!Object.hasOwn(properties, name)) fields.push(`readonly ${literal(name)}: unknown`);
    if (fields.length > 0) return `{ ${fields.join("; ")} }`;
    if (isJsonObject(schema.additionalProperties)) {
      const value = typeOf(where, schema.additionalProperties);
      if (value !== "unknown") return `{ readonly [key: string]: ${value} }`;
    }
    needed.add("JsonObject");
    return "JsonObject";
  }

  return typeOf;
}

export function generateTs(catalog: CatalogDocument, options?: GenerateOptions): string {
  const scoped = scopeCatalog(catalog, options);
  const model = declarationsOf(scoped, "ts", ["$defs", "application", "declarations", ...HELPERS.map(([name]) => name), ...IMPORTS.map(([name]) => name)]);
  const definitionNames = definitionNamesOf(model);
  const whereOf = placesOf(model);
  const needed = new Set<string>();
  const typeOf = typeWriter(definitionNames, needed);
  const checkFunction = checkWriter(definitionNames, needed);
  const blocks = [definitionsBlock(model)];
  const { schemas, aliases } = sharedSchemas(model);
  for (const schema of schemas) {
    const own = ownSchema(model, schema);
    const where = whereOf(schema);
    const wrapper = schema.tag === undefined || declaresTag(own, model.definitions) ? "standard" : "failure";
    needed.add(wrapper);
    const check = checkFunction(where, schema.name, own, schema.name);
    blocks.push(`export type ${schema.name} = ${typeOf(where, own)};
${check}
export const ${schema.name} = ${wrapper}(${checkName(schema.name)}, ${carried(model, schema.schema)});`);
  }
  blocks.push(...aliases);
  for (const declaration of model.declarations) {
    blocks.push(declarationBlock(declaration, (failures) => `{ ${failures.map(([tag, name]) => `${literal(tag)}: ${name}`).join(", ")} }`));
  }
  blocks.push(declarationsBlock(model), applicationBlock(model));
  const { used, code } = helperCode(HELPERS, needed);
  return sourceOf(importsOf(used), [code, ...blocks]);
}
