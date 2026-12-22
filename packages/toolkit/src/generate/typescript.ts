import { isJsonObject, REFERENCE, typesUsedBy } from "@acid-cat/spec-ts";
import type { JsonObject } from "@acid-cat/spec-ts";

import { GenerateError } from "./model.ts";
import type { Declaration, Declarations, NamedSchema } from "./model.ts";

/** A `__proto__` key in an object literal sets the prototype. */
export function literal(value: unknown, indent?: number): string {
  return JSON.stringify(value, null, indent).replace(/"__proto__":/gu, '["__proto__"]:');
}

const defBinding = (name: string) => `$def_${name}`;

export function sharedSchemas(model: Declarations) {
  const names = new Map<string, string>();
  const aliases = new Map<string, string>();
  const schemas = model.schemas.filter(({ name, schema, definition, tag }) => {
    if (definition !== undefined || tag !== undefined) return true;
    const key = JSON.stringify(schema);
    const previous = names.get(key);
    if (previous === undefined) {
      names.set(key, name);
      return true;
    }
    aliases.set(name, previous);
    return false;
  });
  return { schemas, aliases };
}

export function definitionsBlock({ definitions }: Declarations): string | undefined {
  const entries = Object.entries(definitions);
  if (entries.length === 0) return undefined;
  const bindings = entries.map(([name, schema]) => `const ${defBinding(name)} = ${literal(schema, 2)} as const;`);
  const summary = `export const $defs = {\n${entries.map(([name]) => `  ${literal(name)}: ${defBinding(name)},`).join("\n")}\n} as const;`;
  return [...bindings, summary].join("\n\n");
}

export function carried({ definitions }: Declarations, schema: JsonObject): string {
  const used = typesUsedBy(schema, definitions);
  if (used.size === 0) return literal(schema);
  const names = Object.keys(definitions);
  const refs = used.size === names.length ? "$defs" : `$defs: { ${names
    .filter((name) => used.has(name))
    .map((name) => `${literal(name)}: ${defBinding(name)}`).join(", ")} }`;
  const body = literal(schema).slice(1, -1);
  return `{ ${body}${body.length > 0 ? ", " : ""}${refs} }`;
}

export function declarationBlocks(model: Declarations, aliases: ReadonlyMap<string, string>, failuresOf: (failures: Declaration["failures"]) => string) {
  const shapes = new Map<string, string>();
  const referenced = new Set<string>();
  const declarations = model.declarations.map((declaration) => {
    const { member, id, name, metadata, members, failures } = declaration;
    const fields = members.map(([key, schema]) => [key, aliases.get(schema) ?? schema]);
    const shape = JSON.stringify([member, metadata, fields, failures]);
    const first = shapes.get(shape);
    if (first !== undefined) return `export const ${name} = { ...${first}, id: ${literal(id)} } as const;`;
    shapes.set(shape, name);
    for (const [, schema] of members) referenced.add(schema);
    return declarationBlock(declaration, failuresOf);
  });
  const exports = Array.from(aliases, ([name, first]) => referenced.has(name)
    ? `export type ${name} = ${first};\nexport const ${name} = ${first};`
    : `export { ${first} as ${name} };`);
  return [...exports, ...declarations];
}

function declarationBlock({ id, name, metadata, members, failures }: Declaration, failuresOf: (failures: Declaration["failures"]) => string): string {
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

export const applicationBlock = ({ application }: Declarations): string => {
  const declaration = `export const application = ${literal(application, 2)} as const;`;
  return application.scopes === undefined ? declaration : `${declaration}

export type Scopes<Context> = { readonly [Name in typeof application.scopes[number]]: (context: Context) => import("@acid-cat/spec-ts").CallFailure | undefined };`;
};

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
  ["hasDuplicates", `function hasDuplicates(values: readonly unknown[]): boolean {
  return values.some((value, index) => values.slice(index + 1).some((other) => equalJson(value, other)));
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

const TYPES: { readonly [type: string]: { readonly test: (value: string) => string; readonly noun: string } } = {
  string: { test: (value) => `typeof ${value} === "string"`, noun: "a string" },
  number: { test: (value) => `Number.isFinite(${value})`, noun: "a number" },
  integer: { test: (value) => `Number.isInteger(${value})`, noun: "an integer" },
  boolean: { test: (value) => `typeof ${value} === "boolean"`, noun: "a boolean" },
  null: { test: (value) => `${value} === null`, noun: "null" },
  object: { test: (value) => `isJsonObject(${value})`, noun: "an object" },
  array: { test: (value) => `Array.isArray(${value})`, noun: "an array" },
};

export const checkName = (type: string) => `check${type}`;
const mentions = (lines: readonly string[], name: string) => lines.some((line) => new RegExp(`\\b${name}\\b`, "u").test(line));
const isNumber = (value: unknown): value is number => typeof value === "number";
const isCount = (value: unknown): value is number => Number.isInteger(value) && isNumber(value) && value >= 0;

export const definitionNamesOf = ({ schemas }: Declarations): ReadonlyMap<string, string> =>
  new Map(schemas.flatMap(({ definition, name }) => (definition === undefined ? [] : [[definition, name] as const])));

export const ownSchema = ({ definitions }: Declarations, { definition, schema }: NamedSchema): JsonObject =>
  definition === undefined ? schema : (definitions[definition] ?? {});

export function declaresTag(schema: unknown, definitions: { readonly [name: string]: JsonObject }, seen = new Set<string>()): boolean {
  if (!isJsonObject(schema)) return false;
  const reference = typeof schema.$ref === "string" ? REFERENCE.exec(schema.$ref)?.[1] : undefined;
  if (reference !== undefined && !seen.has(reference)) {
    seen.add(reference);
    if (declaresTag(definitions[reference], definitions, seen)) return true;
  }
  if (isJsonObject(schema.properties) && Object.hasOwn(schema.properties, "_tag")) return true;
  if (Array.isArray(schema.required) && schema.required.includes("_tag")) return true;
  return [schema.allOf, schema.anyOf, schema.oneOf].some((list) => Array.isArray(list) && list.some((member) => declaresTag(member, definitions, seen)));
}

export function referencedType(definitionNames: ReadonlyMap<string, string>, where: string, schema: JsonObject): string {
  const name = typeof schema.$ref === "string" ? REFERENCE.exec(schema.$ref)?.[1] : undefined;
  const type = name === undefined ? undefined : definitionNames.get(name);
  if (type === undefined) throw new GenerateError(`${where}: $ref ${literal(schema.$ref)} does not name a type of the catalog`);
  return type;
}

export function typeNames(type: unknown): readonly string[] {
  return Array.isArray(type) ? type.filter((each) => typeof each === "string") : typeof type === "string" ? [type] : [];
}

function groupedFilters(members: readonly unknown[]) {
  const groups = new Map<string, { schema: JsonObject; fields: string[] }>();
  const seen = new Set<string>();
  for (const member of members) {
    if (!isJsonObject(member) || member.type !== "object" || !isJsonObject(member.properties) ||
        !Array.isArray(member.required) || !member.required.includes("field")) return undefined;
    const { field, ...properties } = member.properties;
    if (!isJsonObject(field) || typeof field.const !== "string" || Object.keys(field).length !== 1 || seen.has(field.const)) return undefined;
    seen.add(field.const);
    const schema = { ...member, properties: { ...properties, field: true } };
    const key = JSON.stringify(schema);
    const group = groups.get(key) ?? { schema, fields: new Array<string>() };
    group.fields.push(field.const);
    groups.set(key, group);
  }
  return groups.values();
}

export function checkWriter(definitionNames: ReadonlyMap<string, string>, needed: Set<string>) {
  function checks(where: string, schema: unknown, value: string, path: readonly string[], issues: string | { valid: string }, fresh: (prefix: string) => string): string[] {
    const pathText = path.length === 0 ? "path" : `[...path, ${path.join(", ")}]`;
    const reported = (message: string) => {
      if (typeof issues !== "string") return `${issues.valid} = false;`;
      needed.add("report");
      return `report(${issues}, ${pathText}, ${literal(message)});`;
    };
    if (schema === true) return [];
    if (schema === false) return [reported("must not be present")];
    if (!isJsonObject(schema)) throw new GenerateError(`${where}: a schema is not an object or a boolean`);
    const invalid = (keyword: string): never => {
      throw new GenerateError(`${where}: the value of the keyword ${keyword} is not valid`);
    };
    const validPattern = (keyword: string, pattern: unknown): string => {
      if (typeof pattern !== "string") return invalid(keyword);
      try {
        new RegExp(pattern, "u");
      } catch {
        invalid(keyword);
      }
      return pattern;
    };
    const lines: string[] = [];
    const nested = (child: unknown, childValue: string, childPath: readonly string[], childIssues = issues) =>
      checks(where, child, childValue, childPath, childIssues, fresh).map((line) => `  ${line}`);

    if (schema.$ref !== undefined) {
      const check = checkName(referencedType(definitionNames, where, schema));
      lines.push(typeof issues === "string" ? `${check}(${value}, ${pathText}, ${issues});` : `if (!${check}(${value}, [], [])) ${issues.valid} = false;`);
    }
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
      const primitive = values.length <= 4 && values.every((item) => item === null || typeof item !== "object");
      if (!primitive) needed.add("equalsOneOf");
      const matches = primitive ? values.map((item) => `${value} === ${literal(item)}`).join(" || ") || "false" : `equalsOneOf(${value}, ${literal(values)})`;
      lines.push(`if (!(${matches})) ${reported(`must be one of ${values.map((each) => JSON.stringify(each)).join(", ")}`)}`);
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
      const checkMember = (member: unknown) => {
        const valid = fresh("valid");
        const body = nested(member, value, path, { valid });
        if (body.length === 0) return [`${matched} += 1;`];
        return ["{", `  let ${valid} = true;`, ...body, `  if (${valid}) ${matched} += 1;`, "}"];
      };
      const filters = groupedFilters(members);
      if (filters === undefined) {
        for (const member of members) lines.push(...checkMember(member));
      } else {
        needed.add("isJsonObject");
        lines.push(`if (isJsonObject(${value})) {`, `  switch (${value}["field"]) {`);
        for (const { schema: filter, fields } of filters) {
          for (const field of fields) lines.push(`    case ${literal(field)}:`);
          lines.push(...checkMember(filter).map((line) => `      ${line}`), "      break;");
        }
        lines.push("  }", "}");
      }
      lines.push(keyword === "anyOf"
        ? `if (${matched} === 0) ${reported("must match at least one schema of anyOf")}`
        : `if (${matched} !== 1) ${reported("must match exactly one schema of oneOf")}`);
    }
    if (schema.not !== undefined) {
      const notIssues = fresh("issues");
      lines.push("{", `  const ${notIssues}: Issues = [];`, ...nested(schema.not, value, path, notIssues), `  if (${notIssues}.length === 0) ${reported("must not match the schema of not")}`, "}");
    }
    if (schema.if !== undefined) {
      const ifIssues = fresh("issues");
      const branch = (child: unknown) => (child === undefined ? [] : nested(child, value, path).map((line) => `  ${line}`));
      const then = branch(schema.then);
      const otherwise = branch(schema.else);
      lines.push("{", `  const ${ifIssues}: Issues = [];`, ...nested(schema.if, value, path, ifIssues));
      if (then.length > 0) lines.push(`  if (${ifIssues}.length === 0) {`, ...then, "  }");
      if (otherwise.length > 0) lines.push(`  if (${ifIssues}.length > 0) {`, ...otherwise, "  }");
      lines.push("}");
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
    if (schema.multipleOf !== undefined) {
      const { multipleOf } = schema;
      if (!isNumber(multipleOf) || multipleOf <= 0) return invalid("multipleOf");
      numbers.push(`  if (!Number.isInteger(${value} / ${multipleOf})) ${reported(`must be a multiple of ${multipleOf}`)}`);
    }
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
      const pattern = validPattern("pattern", schema.pattern);
      strings.push(`  if (!new RegExp(${literal(pattern)}, "u").test(${value})) ${reported(`must match the pattern ${pattern}`)}`);
    }
    if (strings.length > 0) lines.push(`if (typeof ${value} === "string") {`, ...strings, "}");

    const objects: string[] = [];
    const schemaMap = (keyword: string) => {
      const map = schema[keyword];
      return map === undefined ? {} : isJsonObject(map) ? map : invalid(keyword);
    };
    const properties = schemaMap("properties");
    const patterns = schemaMap("patternProperties");
    for (const pattern of Object.keys(patterns)) validPattern("patternProperties", pattern);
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
    const eachMember = (key: string, child: string, inner: readonly string[], unless?: string) => {
      if (inner.length === 0) return;
      const body = unless === undefined ? inner.map((line) => `  ${line}`) : [`    if (!(${unless})) {`, ...inner.map((line) => `    ${line}`), "    }"];
      const readsKey = mentions(body, key);
      const entries = !mentions(inner, child)
        ? `const ${readsKey ? key : "_" + key} of Object.keys(${value})`
        : readsKey ? `const [${key}, ${child}] of Object.entries(${value})` : `const ${child} of Object.values(${value})`;
      objects.push(`  for (${entries}) {`, ...body, "  }");
    };
    for (const [pattern, property] of Object.entries(patterns)) {
      const key = fresh("key");
      const child = fresh("value");
      eachMember(key, child, nested(property, child, [...path, key]), `!new RegExp(${literal(pattern)}, "u").test(${key})`);
    }
    const additional = schema.additionalProperties;
    if (additional !== undefined && additional !== true) {
      const key = fresh("key");
      const child = fresh("value");
      const known = Object.keys(properties);
      const matched = [
        ...(known.length === 0 ? [] : [`${literal(known)}.includes(${key})`]),
        ...Object.keys(patterns).map((pattern) => `new RegExp(${literal(pattern)}, "u").test(${key})`),
      ];
      eachMember(key, child, nested(additional, child, [...path, key]), matched.length === 0 ? undefined : matched.join(" || "));
    }
    if (schema.propertyNames !== undefined) {
      const key = fresh("key");
      eachMember(key, fresh("value"), nested(schema.propertyNames, key, [...path, key]));
    }
    const count = (keyword: string, failsWhen: string, message: string) => {
      const limit = schema[keyword];
      if (limit === undefined) return;
      if (!isCount(limit)) return invalid(keyword);
      objects.push(`  if (Object.keys(${value}).length ${failsWhen} ${limit}) ${reported(`${message} ${limit} properties`)}`);
    };
    count("minProperties", "<", "must have at least");
    count("maxProperties", ">", "must have at most");
    for (const [name, needs] of Object.entries(schemaMap("dependentRequired"))) {
      const names = Array.isArray(needs) && needs.every((each) => typeof each === "string") ? needs : invalid("dependentRequired");
      const missing = names.map((each) => `  if (!Object.hasOwn(${value}, ${literal(each)})) ${reported(`must have the property ${JSON.stringify(each)} when it has ${JSON.stringify(name)}`)}`);
      if (missing.length > 0) objects.push(`  if (Object.hasOwn(${value}, ${literal(name)})) {`, ...missing.map((line) => `  ${line}`), "  }");
    }
    for (const [name, dependent] of Object.entries(schemaMap("dependentSchemas"))) {
      const inner = nested(dependent, value, path);
      if (inner.length > 0) objects.push(`  if (Object.hasOwn(${value}, ${literal(name)})) {`, ...inner.map((line) => `  ${line}`), "  }");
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
    if (schema.uniqueItems === true) {
      needed.add("hasDuplicates");
      arrays.push(`  if (hasDuplicates(${value})) ${reported("must have unique items")}`);
    } else if (schema.uniqueItems !== undefined && schema.uniqueItems !== false) {
      invalid("uniqueItems");
    }
    const prefix = schema.prefixItems === undefined ? [] : Array.isArray(schema.prefixItems) ? schema.prefixItems : invalid("prefixItems");
    for (const [position, member] of prefix.entries()) {
      const child = fresh("item");
      const inner = nested(member, child, [...path, String(position)]);
      const read = mentions(inner, child) ? [`    const ${child} = ${value}[${position}];`] : [];
      if (inner.length > 0) arrays.push(`  if (${value}.length > ${position}) {`, ...read, ...inner.map((line) => `  ${line}`), "  }");
    }
    if (schema.items !== undefined) {
      const index = fresh("index");
      const child = fresh("item");
      const inner = nested(schema.items, child, [...path, index]);
      const entries = prefix.length === 0 && !mentions(inner, index)
        ? `const ${mentions(inner, child) ? child : "_" + child} of ${value}`
        : mentions(inner, child) ? `const [${index}, ${child}] of ${value}.entries()` : `const ${index} of ${value}.keys()`;
      const body = prefix.length === 0 ? inner.map((line) => `  ${line}`) : [`    if (${index} >= ${prefix.length}) {`, ...inner.map((line) => `    ${line}`), "    }"];
      if (inner.length > 0) arrays.push(`  for (${entries}) {`, ...body, "  }");
    }
    if (schema.contains !== undefined) {
      const least = schema.minContains ?? 1;
      const most = schema.maxContains;
      if (!isCount(least)) return invalid("minContains");
      if (most !== undefined && !isCount(most)) return invalid("maxContains");
      const child = fresh("item");
      const containsIssues = fresh("issues");
      const matched = fresh("matched");
      arrays.push(
        `  let ${matched} = 0;`,
        `  for (const ${child} of ${value}) {`,
        `    const ${containsIssues}: Issues = [];`,
        ...nested(schema.contains, child, path, containsIssues).map((line) => `  ${line}`),
        `    if (${containsIssues}.length === 0) ${matched} += 1;`,
        "  }",
      );
      if (least > 0) arrays.push(`  if (${matched} < ${least}) ${reported(`must contain at least ${least} matching items`)}`);
      if (most !== undefined) arrays.push(`  if (${matched} > ${most}) ${reported(`must contain at most ${most} matching items`)}`);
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
