import { isJsonObject, REFERENCE } from "@acid-cat/spec-ts";
import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";

import { declarationsOf, GenerateError } from "./model.ts";
import type { NamedSchema } from "./model.ts";
import { applicationBlock, carried, declarationBlock, declarationsBlock, definitionsBlock, literal, sourceOf } from "./typescript.ts";

/** JSON Schema 2020-12 treats `format` as an annotation by default. */
const ANNOTATIONS = new Set(["$comment", "$schema", "default", "deprecated", "description", "examples", "format", "readOnly", "title", "writeOnly"]);

const TYPES: { readonly [type: string]: { readonly test: (value: string) => string; readonly noun: string } } = {
  string: { test: (value) => `typeof ${value} === "string"`, noun: "a string" },
  number: { test: (value) => `Number.isFinite(${value})`, noun: "a number" },
  integer: { test: (value) => `Number.isInteger(${value})`, noun: "an integer" },
  boolean: { test: (value) => `typeof ${value} === "boolean"`, noun: "a boolean" },
  null: { test: (value) => `${value} === null`, noun: "null" },
  object: { test: (value) => `isJsonObject(${value})`, noun: "an object" },
  array: { test: (value) => `Array.isArray(${value})`, noun: "an array" },
};

const KEYWORDS = new Set([
  "$ref", "type", "enum", "const", "allOf", "anyOf", "oneOf", "not",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
  "minLength", "maxLength", "pattern",
  "properties", "required", "additionalProperties",
  "items", "minItems", "maxItems",
]);

const HELPERS: readonly (readonly [name: string, code: string, needs: readonly string[]])[] = [
  ["Issues", "type Issues = StandardSchemaV1.Issue[];", ["StandardSchemaV1"]],
  ["Path", "type Path = readonly PropertyKey[];", []],
  ["Check", "type Check<T> = (value: unknown, path: Path, issues: Issues) => value is T;", ["Path", "Issues"]],
  ["report", `function report(issues: Issues, path: Path, message: string): void {
  issues.push({ message, path });
}`, ["Issues", "Path"]],
  ["equalsOneOf", `function equalsOneOf(value: unknown, values: readonly unknown[]): boolean {
  if (typeof value !== "object" || value === null) return values.includes(value);
  const text = canonicalJson(value);
  return values.some((each) => typeof each === "object" && each !== null && canonicalJson(each) === text);
}`, ["canonicalJson"]],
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
  ["withoutTag", `function withoutTag(value: unknown): unknown {
  if (!isJsonObject(value)) return value;
  const { _tag: _, ...data } = value;
  return data;
}`, ["isJsonObject"]],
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
  ["canonicalJson", "@acid-cat/spec-ts", false],
  ["isJsonObject", "@acid-cat/spec-ts", false],
  ["JsonObject", "@acid-cat/spec-ts", true],
];

function helpersFor(needed: ReadonlySet<string>): { readonly imports: readonly string[]; readonly helpers: string | undefined } {
  const used = new Set<string>();
  const add = (name: string) => {
    if (used.has(name)) return;
    used.add(name);
    for (const each of HELPERS.find(([helper]) => helper === name)?.[2] ?? []) add(each);
  };
  needed.forEach(add);
  const helpers = HELPERS.filter(([name]) => used.has(name)).map(([, code]) => code);
  const imports = [];
  for (const module of ["@acid-cat/core-ts", "@acid-cat/spec-ts"]) {
    const of = IMPORTS.filter(([name, from]) => from === module && used.has(name));
    const values = of.filter(([, , typeOnly]) => !typeOnly).map(([name]) => name);
    const types = of.filter(([, , typeOnly]) => typeOnly).map(([name]) => name);
    if (values.length > 0) imports.push(`import { ${values.join(", ")} } from "${module}";`);
    if (types.length > 0) imports.push(`import type { ${types.join(", ")} } from "${module}";`);
  }
  return { imports, helpers: helpers.length === 0 ? undefined : helpers.join("\n\n") };
}

const checkName = (type: string) => `check${type}`;
const mentions = (lines: readonly string[], name: string) => lines.some((line) => new RegExp(`\\b${name}\\b`, "u").test(line));
const isNumber = (value: unknown): value is number => typeof value === "number";
const isCount = (value: unknown): value is number => Number.isInteger(value) && isNumber(value) && value >= 0;

function schemaWriter(definitionNames: ReadonlyMap<string, string>, needed: Set<string>) {
  const referenced = (where: string, schema: JsonObject) => {
    const name = typeof schema.$ref === "string" ? REFERENCE.exec(schema.$ref)?.[1] : undefined;
    const type = name === undefined ? undefined : definitionNames.get(name);
    if (type === undefined) throw new GenerateError(`${where}: $ref ${literal(schema.$ref)} does not name a type of the catalog`);
    return type;
  };

  function typeOf(where: string, schema: unknown): string {
    if (schema === true) return "unknown";
    if (schema === false) return "never";
    if (!isJsonObject(schema)) throw new GenerateError(`${where}: a schema is not an object or a boolean`);
    const parts: string[] = [];
    if (schema.$ref !== undefined) parts.push(referenced(where, schema));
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
    if (type === "array") return `ReadonlyArray<${schema.items === undefined ? "unknown" : typeOf(where, schema.items)}>`;
    if (type !== "object") return type;
    const properties = isJsonObject(schema.properties) ? schema.properties : {};
    const required = Array.isArray(schema.required) ? schema.required.filter((name) => typeof name === "string") : [];
    const fields = Object.entries(properties).map(([name, property]) => `readonly ${literal(name)}${required.includes(name) ? "" : "?"}: ${typeOf(where, property)}`);
    for (const name of required) if (!Object.hasOwn(properties, name)) fields.push(`readonly ${literal(name)}: unknown`);
    if (fields.length > 0) return `{ ${fields.join("; ")} }`;
    needed.add("JsonObject");
    return "JsonObject";
  }

  function typeNames(type: unknown): readonly string[] {
    return Array.isArray(type) ? type.filter((each) => typeof each === "string") : typeof type === "string" ? [type] : [];
  }

  function checks(where: string, schema: unknown, value: string, path: readonly string[], issues: string, fresh: (prefix: string) => string): string[] {
    const pathText = path.length === 0 ? "path" : `[...path, ${path.join(", ")}]`;
    const reported = (message: string) => {
      needed.add("report");
      return `report(${issues}, ${pathText}, ${literal(message)});`;
    };
    if (schema === true) return [];
    if (schema === false) return [reported("must not be present")];
    if (!isJsonObject(schema)) throw new GenerateError(`${where}: a schema is not an object or a boolean`);
    for (const keyword of Object.keys(schema)) {
      if (!KEYWORDS.has(keyword) && !ANNOTATIONS.has(keyword) && !keyword.startsWith("x-")) {
        throw new GenerateError(`${where}: acid-cat generate --core ts cannot check the keyword ${keyword}`);
      }
    }
    const invalid = (keyword: string): never => {
      throw new GenerateError(`${where}: the value of the keyword ${keyword} is not valid`);
    };
    const lines: string[] = [];
    const nested = (child: unknown, childValue: string, childPath: readonly string[], childIssues = issues) =>
      checks(where, child, childValue, childPath, childIssues, fresh).map((line) => `  ${line}`);

    if (schema.$ref !== undefined) lines.push(`${checkName(referenced(where, schema))}(${value}, ${pathText}, ${issues});`);
    if (schema.type !== undefined) {
      const types = typeNames(schema.type);
      if (types.length === 0 || types.length !== (Array.isArray(schema.type) ? schema.type.length : 1)) invalid("type");
      const tests = types.map((type) => TYPES[type] ?? invalid("type"));
      if (types.includes("object")) needed.add("isJsonObject");
      const test = tests.map((each) => each.test(value)).join(" || ");
      lines.push(`if (!${test.includes(" ") ? `(${test})` : test}) ${reported(`must be ${tests.map(({ noun }) => noun).join(" or ")}`)}`);
    }
    if (schema.enum !== undefined) {
      const values = Array.isArray(schema.enum) ? schema.enum : invalid("enum");
      needed.add("equalsOneOf");
      lines.push(`if (!equalsOneOf(${value}, ${literal(values)})) ${reported(`must be one of ${values.map((each) => JSON.stringify(each)).join(", ")}`)}`);
    }
    if (Object.hasOwn(schema, "const")) needed.add("equalsOneOf");
    if (Object.hasOwn(schema, "const")) lines.push(`if (!equalsOneOf(${value}, [${literal(schema.const)}])) ${reported(`must be ${JSON.stringify(schema.const)}`)}`);
    for (const member of Array.isArray(schema.allOf) ? schema.allOf : schema.allOf === undefined ? [] : invalid("allOf")) {
      lines.push(...nested(member, value, path).map((line) => line.slice(2)));
    }
    for (const keyword of ["anyOf", "oneOf"] as const) {
      const union = schema[keyword];
      if (union === undefined) continue;
      const members = Array.isArray(union) && union.length > 0 ? union : invalid(keyword);
      const matched = fresh("matched");
      lines.push(`let ${matched} = 0;`);
      for (const member of members) {
        const memberIssues = fresh("issues");
        lines.push("{", `  const ${memberIssues}: Issues = [];`, ...nested(member, value, path, memberIssues), `  if (${memberIssues}.length === 0) ${matched} += 1;`, "}");
      }
      lines.push(keyword === "anyOf"
        ? `if (${matched} === 0) ${reported("must match at least one schema of anyOf")}`
        : `if (${matched} !== 1) ${reported("must match exactly one schema of oneOf")}`);
    }
    if (schema.not !== undefined) {
      const notIssues = fresh("issues");
      lines.push("{", `  const ${notIssues}: Issues = [];`, ...nested(schema.not, value, path, notIssues), `  if (${notIssues}.length === 0) ${reported("must not match the schema of not")}`, "}");
    }

    const numbers: string[] = [];
    const bound = (keyword: string, failsWhen: string, message: string) => {
      const limit = schema[keyword];
      if (limit === undefined) return;
      if (!isNumber(limit)) return invalid(keyword);
      numbers.push(`  if (${value} ${failsWhen} ${limit}) ${reported(`${message} ${limit}`)}`);
    };
    bound("minimum", "<", "must be at least");
    bound("maximum", ">", "must be at most");
    bound("exclusiveMinimum", "<=", "must be more than");
    bound("exclusiveMaximum", ">=", "must be less than");
    if (numbers.length > 0) lines.push(`if (typeof ${value} === "number") {`, ...numbers, "}");

    const strings: string[] = [];
    const length = (keyword: string, failsWhen: string, message: string) => {
      const limit = schema[keyword];
      if (limit === undefined) return;
      if (!isCount(limit)) return invalid(keyword);
      strings.push(`  if (Array.from(${value}).length ${failsWhen} ${limit}) ${reported(`${message} ${limit} characters`)}`);
    };
    length("minLength", "<", "must have at least");
    length("maxLength", ">", "must have at most");
    if (schema.pattern !== undefined) {
      const { pattern } = schema;
      if (typeof pattern !== "string") return invalid("pattern");
      try {
        new RegExp(pattern, "u");
      } catch {
        invalid("pattern");
      }
      strings.push(`  if (!new RegExp(${literal(pattern)}, "u").test(${value})) ${reported(`must match the pattern ${pattern}`)}`);
    }
    if (strings.length > 0) lines.push(`if (typeof ${value} === "string") {`, ...strings, "}");

    const objects: string[] = [];
    const properties = schema.properties === undefined ? {} : isJsonObject(schema.properties) ? schema.properties : invalid("properties");
    const required = schema.required === undefined ? [] : Array.isArray(schema.required) ? schema.required : invalid("required");
    for (const name of required) {
      if (typeof name !== "string") return invalid("required");
      objects.push(`  if (!Object.hasOwn(${value}, ${literal(name)})) ${reported(`must have the property ${JSON.stringify(name)}`)}`);
    }
    for (const [name, property] of Object.entries(properties)) {
      const child = fresh("value");
      const inner = nested(property, child, [...path, literal(name)]);
      const read = mentions(inner, child) ? [`    const ${child} = ${value}[${literal(name)}];`] : [];
      if (inner.length > 0) objects.push(`  if (Object.hasOwn(${value}, ${literal(name)})) {`, ...read, ...inner.map((line) => `  ${line}`), "  }");
    }
    const additional = schema.additionalProperties;
    if (additional !== undefined && additional !== true) {
      const key = fresh("key");
      const child = fresh("value");
      const inner = nested(additional, child, [...path, key]);
      const known = Object.keys(properties);
      const entries = mentions(inner, child) ? `const [${key}, ${child}] of Object.entries(${value})` : `const ${key} of Object.keys(${value})`;
      const body = known.length === 0 ? inner.map((line) => `  ${line}`) : [`    if (!${literal(known)}.includes(${key})) {`, ...inner.map((line) => `    ${line}`), "    }"];
      objects.push(`  for (${entries}) {`, ...body, "  }");
    }
    if (objects.length > 0) {
      needed.add("isJsonObject");
      lines.push(`if (isJsonObject(${value})) {`, ...objects, "}");
    }

    const arrays: string[] = [];
    const items = (keyword: string, failsWhen: string, message: string) => {
      const limit = schema[keyword];
      if (limit === undefined) return;
      if (!isCount(limit)) return invalid(keyword);
      arrays.push(`  if (${value}.length ${failsWhen} ${limit}) ${reported(`${message} ${limit} items`)}`);
    };
    items("minItems", "<", "must have at least");
    items("maxItems", ">", "must have at most");
    if (schema.items !== undefined) {
      const index = fresh("index");
      const child = fresh("item");
      const inner = nested(schema.items, child, [...path, index]);
      const entries = mentions(inner, child) ? `const [${index}, ${child}] of ${value}.entries()` : `const ${index} of ${value}.keys()`;
      if (inner.length > 0) arrays.push(`  for (${entries}) {`, ...inner.map((line) => `  ${line}`), "  }");
    }
    if (arrays.length > 0) lines.push(`if (Array.isArray(${value})) {`, ...arrays, "}");
    return lines;
  }

  return function typeCheckAndSchema(where: string, name: string, schema: JsonObject, carriedSchema: string, wrapper: string): string {
    let count = 0;
    const fresh = (prefix: string) => `${prefix}${++count}`;
    const body = checks(where, schema, "value", [], "issues", fresh);
    needed.add(wrapper);
    const check = body.length === 0
      ? `function ${checkName(name)}(_value: unknown): _value is ${name} {\n  return true;\n}`
      : `function ${checkName(name)}(value: unknown, path: Path, issues: Issues): value is ${name} {\n  const count = issues.length;\n${body.map((line) => `  ${line}`).join("\n")}\n  return issues.length === count;\n}`;
    return `export type ${name} = ${typeOf(where, schema)};\n${check}\nexport const ${name} = ${wrapper}(${checkName(name)}, ${carriedSchema});`;
  }
}

function whereOf(schema: NamedSchema, places: ReadonlyMap<string, string>): string {
  return schema.definition === undefined ? (places.get(schema.name) ?? schema.name) : `type ${schema.definition}`;
}

export function generateTs(catalog: CatalogDocument): string {
  const model = declarationsOf(catalog, ["$defs", "application", "declarations", ...HELPERS.map(([name]) => name), ...IMPORTS.map(([name]) => name)]);
  const { definitions, schemas } = model;
  const definitionNames = new Map(schemas.flatMap((schema) => (schema.definition === undefined ? [] : [[schema.definition, schema.name] as const])));
  const places = new Map<string, string>();
  for (const { id, members, failures } of model.declarations) {
    for (const [member, name] of members) if (!places.has(name)) places.set(name, `${id} ${member}`);
    for (const [tag, name] of failures) if (!places.has(name)) places.set(name, `${id} failure ${tag}`);
  }
  const needed = new Set<string>();
  const write = schemaWriter(definitionNames, needed);
  const blocks = [definitionsBlock(model)];
  for (const schema of schemas) {
    const own = schema.definition === undefined ? schema.schema : (definitions[schema.definition] ?? {});
    blocks.push(write(whereOf(schema, places), schema.name, own, carried(model, schema.schema), schema.tag === undefined ? "standard" : "failure"));
  }
  for (const declaration of model.declarations) {
    blocks.push(declarationBlock(declaration, (failures) => `{ ${failures.map(([tag, name]) => `${literal(tag)}: ${name}`).join(", ")} }`));
  }
  blocks.push(declarationsBlock(model), applicationBlock(model));
  const { imports, helpers } = helpersFor(needed);
  return sourceOf(imports, [helpers, ...blocks]);
}
