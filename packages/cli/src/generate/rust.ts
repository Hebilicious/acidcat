import { isJsonObject, REFERENCE } from "@acid-cat/spec-ts";
import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";

import { declarationsOf, GenerateError, uniqueNames, words } from "./model.ts";
import type { Declaration } from "./model.ts";

const KEYWORDS = new Set([
  "abstract", "as", "async", "await", "become", "box", "break", "const", "continue", "crate", "do", "dyn", "else", "enum",
  "extern", "false", "final", "fn", "for", "gen", "if", "impl", "in", "let", "loop", "macro", "match", "mod", "move", "mut",
  "override", "priv", "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "try", "type",
  "typeof", "unsafe", "unsized", "use", "virtual", "where", "while", "yield",
]);
const NOT_RAW = new Set(["crate", "self", "Self", "super"]);

const VALUE_ONLY_KEYWORDS = new Set([
  "$comment", "$schema", "default", "deprecated", "description", "examples", "format", "readOnly", "title", "writeOnly",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minLength", "maxLength", "pattern",
  "minItems", "maxItems", "uniqueItems", "minProperties", "maxProperties", "contentEncoding", "contentMediaType", "contentSchema",
]);
const SHAPE_KEYWORDS = new Set(["$ref", "type", "enum", "properties", "required", "items", "additionalProperties"]);

const TAG = "_tag";
const WHERE = "where";
const VALUE = "serde_json::Value";
const OBJECT = "serde_json::Map<String, serde_json::Value>";
const DERIVE = "#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]";
const DERIVE_ENUM = "#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]";
const PRIMITIVES = new Map([["string", "String"], ["boolean", "bool"], ["integer", "i64"], ["number", "f64"], ["null", "()"]]);

const ESCAPES: { readonly [character: string]: string } = { "\\": "\\\\", '"': '\\"', "\n": "\\n", "\r": "\\r", "\t": "\\t" };

function rustString(text: string): string {
  let escaped = "";
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    escaped += ESCAPES[character] ?? (code < 0x20 || code === 0x7f ? `\\u{${code.toString(16)}}` : character);
  }
  return `"${escaped}"`;
}

function json(value: unknown, indent: string): string {
  const inner = `${indent}    `;
  if (typeof value === "string") return rustString(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[\n${value.map((item) => inner + json(item, inner)).join(",\n")}\n${indent}]`;
  }
  if (isJsonObject(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return "{}";
    return `{\n${entries.map(([key, item]) => `${inner}${rustString(key)}: ${json(item, inner)}`).join(",\n")}\n${indent}}`;
  }
  return JSON.stringify(value);
}

const jsonMacro = (value: unknown, indent: string) => `serde_json::json!(${json(value, indent)})`;

const identifier = (name: string) => (KEYWORDS.has(name) ? (NOT_RAW.has(name) ? `${name}_` : `r#${name}`) : name);

function snakeCase(text: string): string {
  const snake = text
    .replace(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .replace(/[^A-Za-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .toLowerCase();
  if (snake === "") return "value";
  return /^[0-9]/u.test(snake) ? `_${snake}` : snake;
}

const typeNames = (schema: JsonObject) => (typeof schema.type === "string" ? schema.type : undefined);

function isPlain(schema: JsonObject): boolean {
  return Object.keys(schema).every((keyword) => SHAPE_KEYWORDS.has(keyword) || VALUE_ONLY_KEYWORDS.has(keyword) || keyword.startsWith("x-"));
}

function objectShape(schema: JsonObject): { readonly properties: JsonObject; readonly required: readonly unknown[] } | undefined {
  if (typeNames(schema) !== "object" || !isPlain(schema)) return undefined;
  if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== "boolean") return undefined;
  const properties = schema.properties === undefined ? {} : isJsonObject(schema.properties) ? schema.properties : undefined;
  const required = Array.isArray(schema.required) ? schema.required : [];
  if (properties === undefined || required.some((name) => typeof name !== "string" || !Object.hasOwn(properties, name))) return undefined;
  return { properties, required };
}

const isStruct = (schema: JsonObject) => Object.hasOwn(schema, "properties") && objectShape(schema) !== undefined;

function variantsOf(schema: JsonObject): readonly (readonly [variant: string, value: string])[] | undefined {
  if (!Array.isArray(schema.enum) || !isPlain(schema) || (schema.type !== undefined && schema.type !== "string")) return undefined;
  if (Object.keys(schema).some((keyword) => SHAPE_KEYWORDS.has(keyword) && keyword !== "enum" && keyword !== "type")) return undefined;
  const variants: (readonly [string, string])[] = [];
  for (const value of schema.enum) {
    const variant = typeof value === "string" ? words(value) : "";
    if (typeof value !== "string" || !/^[A-Za-z]/u.test(variant) || KEYWORDS.has(variant) || variants.some(([used]) => used === variant)) return undefined;
    variants.push([variant, value]);
  }
  return variants.length === 0 ? undefined : variants;
}

function referencedName(definitionNames: ReadonlySet<string>, schema: JsonObject): string | undefined {
  const name = typeof schema.$ref === "string" ? REFERENCE.exec(schema.$ref)?.[1] : undefined;
  const others = Object.keys(schema).some((keyword) => SHAPE_KEYWORDS.has(keyword) && keyword !== "$ref");
  return name !== undefined && definitionNames.has(name) && isPlain(schema) && !others ? name : undefined;
}

function filterSchemas(schema: unknown): readonly (readonly [variant: string, field: string, values: unknown])[] | undefined {
  if (!isJsonObject(schema) || schema.type !== "array" || !isJsonObject(schema.items) || !Array.isArray(schema.items.anyOf)) return undefined;
  const filters: (readonly [string, string, unknown])[] = [];
  for (const filter of schema.items.anyOf) {
    const properties = isJsonObject(filter) && isJsonObject(filter.properties) ? filter.properties : {};
    const field = isJsonObject(properties.field) ? properties.field.const : undefined;
    const values = isJsonObject(properties.values) ? properties.values : {};
    const variant = typeof field === "string" ? words(field) : "";
    const valid = /^[A-Za-z]/u.test(variant) && !KEYWORDS.has(variant) && !filters.some(([used]) => used === variant);
    if (typeof field !== "string" || !valid || values.type !== "array" || values.items === undefined) return undefined;
    filters.push([variant, field, values.items]);
  }
  return filters.length === 0 ? undefined : filters;
}

function rustTypes(definitionNames: ReadonlySet<string>, failureTypes: ReadonlySet<string>, unique: (base: string) => string) {
  const blocks: string[] = [];

  function fieldsOf(owner: string, schema: JsonObject, { failure = false, visibility = "pub " } = {}): readonly string[] {
    const { properties, required } = objectShape(schema) ?? { properties: {}, required: [] };
    const fieldName = uniqueNames([]);
    const listed = Object.entries(properties).filter(([property]) => !(failure && property === TAG));
    return listed.flatMap(([property, child]) => {
      const name = fieldName(snakeCase(property));
      const type = (property === WHERE ? filtersForm(child, owner + words(property)) : undefined) ?? formOf(child, owner + words(property));
      const optional = !required.includes(property);
      return [
        ...(name === property ? [] : [`#[serde(rename = ${rustString(property)})]`]),
        ...(optional ? ['#[serde(skip_serializing_if = "Option::is_none")]'] : []),
        `${visibility}${identifier(name)}: ${optional ? `Option<${type}>` : type},`,
      ];
    });
  }

  const braced = (head: string, lines: readonly string[], indent: string) =>
    lines.length === 0 ? `${head} {}` : `${head} {\n${lines.map((line) => indent + "    " + line).join("\n")}\n${indent}}`;

  const referenced = (schema: JsonObject) => referencedName(definitionNames, schema);

  function declare(name: string, schema: unknown): void {
    const slot = blocks.push("") - 1;
    const object = isJsonObject(schema) ? schema : {};
    const variants = variantsOf(object);
    if (isStruct(object) || (failureTypes.has(name) && objectShape(object) !== undefined)) {
      blocks[slot] = `${DERIVE}\n${braced(`pub struct ${name}`, fieldsOf(name, object, { failure: failureTypes.has(name) }), "")}`;
    } else if (variants !== undefined) {
      const lines = variants.flatMap(([variant, value]) => [`#[serde(rename = ${rustString(value)})]`, `${variant},`]);
      blocks[slot] = `${DERIVE_ENUM}\n${braced(`pub enum ${name}`, lines, "")}`;
    } else {
      blocks[slot] = `pub type ${name} = ${inlineForm(schema, name)};`;
    }
  }

  function inlineForm(schema: unknown, hint: string): string {
    if (!isJsonObject(schema) || !isPlain(schema)) return VALUE;
    const name = referenced(schema);
    if (name !== undefined) return name;
    if (schema.$ref !== undefined || schema.enum !== undefined) return VALUE;
    const type = typeNames(schema);
    if (type === undefined) return VALUE;
    const primitive = PRIMITIVES.get(type);
    if (primitive !== undefined) return primitive;
    if (type === "array") return `Vec<${schema.items === undefined ? VALUE : formOf(schema.items, `${hint}Item`)}>`;
    if (type === "object" && objectShape(schema) !== undefined && !Object.hasOwn(schema, "required")) return OBJECT;
    return VALUE;
  }

  function filtersForm(schema: unknown, hint: string): string | undefined {
    const filters = filterSchemas(schema);
    if (filters === undefined) return undefined;
    const name = unique(`${hint}Item`);
    const slot = blocks.push("") - 1;
    const lines = filters.flatMap(([variant, field, values]) => [
      ...(variant === field ? [] : [`#[serde(rename = ${rustString(field)})]`]),
      `${variant} {`,
      "    op: acid_cat_core::FilterOp,",
      `    values: Vec<${formOf(values, name + variant)}>,`,
      "},",
    ]);
    blocks[slot] = `${DERIVE}\n#[serde(tag = "field")]\n${braced(`pub enum ${name}`, lines, "")}`;
    return `Vec<${name}>`;
  }

  function formOf(schema: unknown, hint: string): string {
    const object = isJsonObject(schema) ? schema : {};
    if (!isStruct(object) && variantsOf(object) === undefined) return inlineForm(schema, hint);
    const name = unique(hint);
    declare(name, schema);
    return name;
  }

  return { blocks, declare, fieldsOf, braced, referenced };
}

function failureSets(declarations: readonly Declaration[], unique: (base: string) => string) {
  const sets = new Map<string, { readonly name: string; readonly failures: Declaration["failures"] }>();
  const nameOf = new Map<string, string>();
  for (const { id, failures } of declarations) {
    if (failures.length === 0) continue;
    const key = JSON.stringify(failures);
    const known = sets.get(key) ?? { name: unique(`Failure${failures.map(([tag]) => words(tag)).join("Or")}`), failures };
    sets.set(key, known);
    nameOf.set(id, known.name);
  }
  return { sets: [...sets.values()], nameOf };
}

const capabilityMembers = new Set(["description", "audience", "readOnly", "destructive", "idempotent"]);

function metadataCalls(id: string, metadata: JsonObject): string[] {
  const calls: string[] = [];
  for (const [key, value] of Object.entries(metadata)) {
    if (!capabilityMembers.has(key)) throw new GenerateError(`${id}: acid-cat generate --core rust cannot write the member ${key}`);
    if (key === "audience" && Array.isArray(value) && value.length > 0) {
      calls.push(`.audience([${value.map((target) => rustString(String(target))).join(", ")}])`);
    }
    if (key === "readOnly" && value === true) calls.push(".read_only()");
    if ((key === "destructive" || key === "idempotent") && typeof value === "boolean") calls.push(`.${key}(${value})`);
  }
  return calls;
}

const chain = (head: string, calls: readonly string[]) => [`    ${head}`, ...calls.map((call) => `        ${call}`)].join("\n");

export function generateRust(catalog: CatalogDocument): string {
  const model = declarationsOf(catalog, "rust", ["Option", "String", "Vec"]);
  const { definitions, schemas, declarations, application } = model;
  for (const name of Object.keys(definitions)) {
    if (KEYWORDS.has(name)) throw new GenerateError(`type ${name}: the name is a Rust keyword; give the type another name`);
  }
  const typeNamesInUse = schemas.filter((schema) => schema.tag === undefined).map((schema) => schema.name);
  const unique = uniqueNames(["Option", "String", "Vec", ...typeNamesInUse]);
  const schemaOf = new Map(schemas.map((schema) => [schema.name, schema.schema]));
  const definitionNames = new Set(Object.keys(definitions));
  const failureTypes = new Set(declarations.flatMap(({ failures }) => failures.flatMap(([, name]) => {
    const reference = referencedName(definitionNames, schemaOf.get(name) ?? {});
    return reference === undefined ? [] : [reference];
  })));
  const types = rustTypes(definitionNames, failureTypes, unique);

  for (const schema of schemas) {
    if (schema.tag !== undefined) continue;
    types.declare(schema.name, schema.definition === undefined ? schema.schema : definitions[schema.definition]);
  }

  const { sets, nameOf } = failureSets(declarations, unique);
  for (const { name, failures } of sets) {
    const variants: string[] = [];
    const conversions: string[] = [];
    for (const [tag, schemaName] of failures) {
      const schema = schemaOf.get(schemaName) ?? {};
      const variant = words(tag);
      const rename = variant === tag ? [] : [`    #[serde(rename = ${rustString(tag)})]`];
      const reference = types.referenced(schema);
      const definition = reference === undefined ? undefined : definitions[reference];
      if (reference !== undefined && definition !== undefined && objectShape(definition) !== undefined) {
        variants.push(...rename, `    ${variant}(${reference}),`);
        if (failures.filter(([, other]) => types.referenced(schemaOf.get(other) ?? {}) === reference).length === 1) {
          conversions.push(`impl From<${reference}> for ${name} {\n    fn from(failure: ${reference}) -> Self {\n        ${name}::${variant}(failure)\n    }\n}`);
        }
      } else if (reference === undefined && objectShape(schema) !== undefined) {
        variants.push(...rename, `    ${types.braced(variant, types.fieldsOf(name + variant, schema, { failure: true, visibility: "" }), "    ")},`);
      } else {
        variants.push(...rename, `    ${variant}(${OBJECT}),`);
      }
    }
    types.blocks.push(`${DERIVE}\n#[serde(tag = ${rustString(TAG)})]\npub enum ${name} {\n${variants.join("\n")}\n}`, ...conversions);
  }

  const functionName = uniqueNames(["application", "declarations"]);
  const blocks = [...types.blocks];
  const listed: string[] = [];
  for (const declaration of declarations) {
    const { id, metadata, members } = declaration;
    const name = identifier(functionName(snakeCase(id)));
    const member = (key: string) => members.find(([each]) => each === key)?.[1];
    const carried = (key: string) => jsonMacro(schemaOf.get(member(key) ?? "") ?? {}, "        ");
    const { description, ...rest } = metadata;
    const head = (kind: string) => `acid_cat_core::${kind}::new(${rustString(id)}, ${rustString(String(description))})`;
    const calls = metadataCalls(id, rest);
    const input = member("input");
    const fixed = input ?? "acid_cat_core::NoInput";
    if (input !== undefined) calls.push(`.input_schema::<${input}>(${carried("input")})`);
    if (Object.hasOwn(catalog.capabilities, id)) {
      const output = member("output") ?? "()";
      const failures = nameOf.get(id) ?? "acid_cat_core::NoFailure";
      if (member("output") !== undefined) calls.push(`.output_schema::<${output}>(${carried("output")})`);
      if (declaration.failures.length > 0) {
        const pairs = declaration.failures.map(([tag, schemaName]) => `            (${rustString(tag)}, ${jsonMacro(schemaOf.get(schemaName), "            ")}),`);
        calls.push(`.failure_schemas::<${failures}, &str>([\n${pairs.join("\n")}\n        ])`);
      }
      const returned = `acid_cat_core::Capability<C, ${input ?? "()"}, ${output}, ${failures}, ${fixed}>`;
      const state = member("state");
      if (state === undefined) {
        blocks.push(`pub fn ${name}<C>() -> ${returned} {\n${chain(head("Capability"), calls)}\n}`);
        listed.push(`.capability(${name}())`);
      } else {
        const declared = identifier(functionName(`${snakeCase(id)}_declared`));
        calls.push(`.declared_state(${carried("state")})`);
        const parameter = `\n    state: impl Fn(&C) -> tokio::sync::watch::Receiver<${state}> + Send + Sync + 'static,\n`;
        blocks.push(`pub fn ${name}<C>(${parameter}) -> ${returned} {\n    ${declared}().state_source(state)\n}`);
        blocks.push(`fn ${declared}<C>() -> ${returned} {\n${chain(head("Capability"), calls)}\n}`);
        listed.push(`.capability(${declared}())`);
      }
    } else {
      const payload = member("payload") ?? "acid_cat_core::NoPayload";
      if (member("payload") !== undefined) calls.push(`.payload_schema::<${payload}>(${carried("payload")})`);
      blocks.push(`pub fn ${name}<C>() -> acid_cat_core::Event<C, ${input ?? "()"}, ${payload}, ${fixed}> {\n${chain(head("Event"), calls)}\n}`);
      listed.push(`.event(${name}())`);
    }
  }
  blocks.push(`pub fn declarations<C>() -> acid_cat_core::Declarations<C> {\n${chain("acid_cat_core::Declarations::new()", listed)}\n}`);

  const settings: string[] = [];
  if (typeof application.title === "string") settings.push(`.title(${rustString(application.title)})`);
  if (typeof application.description === "string") settings.push(`.description(${rustString(application.description)})`);
  for (const [target, value] of Object.entries(catalog.targets)) {
    const { surfaces, description, options, ...extra } = value;
    const unknown = Object.keys(extra)[0];
    if (unknown !== undefined) throw new GenerateError(`target ${target}: acid-cat generate --core rust cannot write the member ${unknown}`);
    const members = [
      `surfaces: vec![${surfaces.map((surface) => `${rustString(surface)}.into()`).join(", ")}],`,
      `description: ${typeof description === "string" ? `Some(${rustString(description)}.into())` : "None"},`,
      `options: ${options === undefined ? "None" : `Some(${jsonMacro(options, "                ")})`},`,
    ];
    settings.push(`.target_with(\n            ${rustString(target)},\n            acid_cat_core::Target {\n${members.map((line) => `                ${line}`).join("\n")}\n            },\n        )`);
  }
  for (const [name, schema] of Object.entries(definitions)) settings.push(`.r#type(${rustString(name)}, ${jsonMacro(schema, "        ")})`);
  blocks.push(`pub fn application<C: Send + Sync + 'static>() -> acid_cat_core::App<C> {\n${chain("acid_cat_core::App::new()", settings)}\n}`);
  return `${blocks.join("\n\n")}\n`;
}
