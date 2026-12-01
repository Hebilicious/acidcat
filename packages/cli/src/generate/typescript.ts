import { isJsonObject, REFERENCE } from "@acid-cat/spec-ts";
import type { JsonObject } from "@acid-cat/spec-ts";

import { GenerateError } from "./model.ts";
import type { Declaration, Declarations, NamedSchema } from "./model.ts";

/** A `__proto__` key in an object literal sets the prototype. */
export function literal(value: unknown, indent?: number): string {
  return JSON.stringify(value, null, indent).replace(/"__proto__":/gu, '["__proto__"]:');
}

export const definitionsBlock = ({ definitions }: Declarations): string | undefined =>
  Object.keys(definitions).length === 0 ? undefined : `export const $defs = ${literal(definitions, 2)} as const;`;

export function carried({ definitions }: Declarations, schema: JsonObject): string {
  if (Object.keys(definitions).length === 0) return literal(schema);
  return `{ ${literal(schema).slice(1, -1)}${Object.keys(schema).length > 0 ? ", " : ""}$defs }`;
}

export function declarationBlock({ id, name, metadata, members, failures }: Declaration, failuresOf: (failures: Declaration["failures"]) => string): string {
  const fields = [`  id: ${literal(id)},`];
  for (const [key, value] of Object.entries(metadata)) fields.push(`  ${literal(key)}: ${literal(value)},`);
  for (const [member, schema] of members) fields.push(`  ${member}: ${member === "state" ? `{ schema: ${schema} }` : schema},`);
  if (failures.length > 0) fields.push(`  failures: ${failuresOf(failures)},`);
  return `export const ${name} = {\n${fields.join("\n")}\n} as const;`;
}

export function declarationsBlock({ declarations }: Declarations): string {
  const names = (member: Declaration["member"]) => declarations.filter((each) => each.member === member).map(({ name }) => name);
  const events = names("event");
  const members = [`  capabilities: [${names("capability").join(", ")}],`, ...(events.length === 0 ? [] : [`  events: [${events.join(", ")}],`])];
  return `export const declarations = {\n${members.join("\n")}\n} as const;`;
}

export const applicationBlock = ({ application }: Declarations): string => `export const application = ${literal(application, 2)} as const;`;

export const sourceOf = (imports: readonly string[], blocks: readonly (string | undefined)[]): string =>
  [...(imports.length > 0 ? [imports.join("\n")] : []), ...blocks.filter((block) => block !== undefined)].join("\n\n") + "\n";

export type Helper = readonly [name: string, code: string, needs: readonly string[]];

export const CHECK_HELPERS: readonly Helper[] = [
  ["Path", "type Path = readonly PropertyKey[];", []],
  ["Issues", "type Issues = { readonly message: string; readonly path: Path }[];", ["Path"]],
  ["report", `function report(issues: Issues, path: Path, message: string): void {
  issues.push({ message, path });
}`, ["Issues", "Path"]],
  ["isJsonObject", `function isJsonObject(value: unknown): value is { readonly [key: string]: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}`, []],
  ["equalJson", `function equalJson(left: unknown, right: unknown): boolean {
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) if (!equalJson(left[index], right[index])) return false;
    return true;
  }
  if (!isJsonObject(left)) return left === right;
  const prototype: unknown = Object.getPrototypeOf(left);
  if (!isJsonObject(right) || (prototype !== null && !(isJsonObject(prototype) && prototype.constructor === Object))) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && equalJson(left[key], right[key]));
}`, ["isJsonObject"]],
  ["equalsOneOf", `function equalsOneOf(value: unknown, values: readonly unknown[]): boolean {
  return values.some((each) => equalJson(value, each));
}`, ["equalJson"]],
  ["withoutTag", `function withoutTag(value: unknown): unknown {
  if (!isJsonObject(value)) return value;
  const { _tag: _, ...data } = value;
  return data;
}`, ["isJsonObject"]],
];

export function helperCode(helpers: readonly Helper[], needed: ReadonlySet<string>): { readonly used: ReadonlySet<string>; readonly code: string | undefined } {
  const used = new Set<string>();
  const add = (name: string) => {
    if (used.has(name)) return;
    used.add(name);
    for (const each of helpers.find(([helper]) => helper === name)?.[2] ?? []) add(each);
  };
  needed.forEach(add);
  const code = helpers.filter(([name]) => used.has(name)).map(([, each]) => each);
  return { used, code: code.length === 0 ? undefined : code.join("\n\n") };
}

/** JSON Schema 2020-12 treats `format` as an annotation by default. */
const ANNOTATIONS = new Set([
  "$comment", "$schema", "contentEncoding", "contentMediaType", "contentSchema", "default", "deprecated", "description", "examples", "format", "readOnly", "title",
  "writeOnly",
]);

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

export const checkName = (type: string) => `check${type}`;
const mentions = (lines: readonly string[], name: string) => lines.some((line) => new RegExp(`\\b${name}\\b`, "u").test(line));
const isNumber = (value: unknown): value is number => typeof value === "number";
const isCount = (value: unknown): value is number => Number.isInteger(value) && isNumber(value) && value >= 0;

export const definitionNamesOf = ({ schemas }: Declarations): ReadonlyMap<string, string> =>
  new Map(schemas.flatMap(({ definition, name }) => (definition === undefined ? [] : [[definition, name] as const])));

export const ownSchema = ({ definitions }: Declarations, { definition, schema }: NamedSchema): JsonObject =>
  definition === undefined ? schema : (definitions[definition] ?? {});

export function referencedType(definitionNames: ReadonlyMap<string, string>, where: string, schema: JsonObject): string {
  const name = typeof schema.$ref === "string" ? REFERENCE.exec(schema.$ref)?.[1] : undefined;
  const type = name === undefined ? undefined : definitionNames.get(name);
  if (type === undefined) throw new GenerateError(`${where}: $ref ${literal(schema.$ref)} does not name a type of the catalog`);
  return type;
}

export function typeNames(type: unknown): readonly string[] {
  return Array.isArray(type) ? type.filter((each) => typeof each === "string") : typeof type === "string" ? [type] : [];
}

export function checkWriter(core: string, definitionNames: ReadonlyMap<string, string>, needed: Set<string>) {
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
        throw new GenerateError(`${where}: acid-cat generate --core ${core} cannot check the keyword ${keyword}`);
      }
    }
    const invalid = (keyword: string): never => {
      throw new GenerateError(`${where}: the value of the keyword ${keyword} is not valid`);
    };
    const lines: string[] = [];
    const nested = (child: unknown, childValue: string, childPath: readonly string[], childIssues = issues) =>
      checks(where, child, childValue, childPath, childIssues, fresh).map((line) => `  ${line}`);

    if (schema.$ref !== undefined) lines.push(`${checkName(referencedType(definitionNames, where, schema))}(${value}, ${pathText}, ${issues});`);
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
      if (inner.length > 0) objects.push(`  for (${entries}) {`, ...body, "  }");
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

  return function checkFunction(where: string, name: string, schema: JsonObject, guard?: string): string {
    let count = 0;
    const fresh = (prefix: string) => `${prefix}${++count}`;
    const body = checks(where, schema, "value", [], "issues", fresh);
    needed.add("Path");
    needed.add("Issues");
    const parameter = (each: string) => (mentions(body, each) ? each : `_${each}`);
    const value = parameter("value");
    const signature = `function ${checkName(name)}(${value}: unknown, ${parameter("path")}: Path, ${parameter("issues")}: Issues): ${guard === undefined ? "boolean" : `${value} is ${guard}`}`;
    if (body.length === 0) return `${signature} {\n  return true;\n}`;
    return `${signature} {\n  const count = issues.length;\n${body.map((line) => `  ${line}`).join("\n")}\n  return issues.length === count;\n}`;
  };
}

export function placesOf({ declarations }: Declarations): (schema: NamedSchema) => string {
  const places = new Map<string, string>();
  for (const { id, members, failures } of declarations) {
    for (const [member, name] of members) if (!places.has(name)) places.set(name, `${id} ${member}`);
    for (const [tag, name] of failures) if (!places.has(name)) places.set(name, `${id} failure ${tag}`);
  }
  return (schema) => (schema.definition === undefined ? (places.get(schema.name) ?? schema.name) : `type ${schema.definition}`);
}
