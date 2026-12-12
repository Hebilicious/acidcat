import { isJsonObject } from "@acid-cat/spec-ts";
import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";

import { catalogSchemas } from "../catalog.ts";
import { declarationsOf, GenerateError, scopeCatalog, uniqueNames, words } from "./model.ts";
import type { GenerateOptions } from "./model.ts";
import {
  collectMetadataCalls,
  ESCAPES,
  failureSets,
  filterSchemas,
  isCyclicRef,
  isPlain,
  isStruct,
  mapValueSchema,
  nullableInner,
  objectShape,
  referencedName,
  schemaExpressions,
  TAG,
  typeName,
  variantsOf,
  WHERE,
} from "./schema-shape.ts";

const KEYWORDS = new Set([
  "abstract", "as", "async", "await", "become", "box", "break", "const", "continue", "crate", "do", "dyn", "else", "enum",
  "extern", "false", "final", "fn", "for", "gen", "if", "impl", "in", "let", "loop", "macro", "match", "mod", "move", "mut",
  "override", "priv", "pub", "ref", "return", "self", "Self", "static", "struct", "super", "trait", "true", "try", "type",
  "typeof", "unsafe", "unsized", "use", "virtual", "where", "while", "yield",
]);
const NOT_RAW = new Set(["crate", "self", "Self", "super"]);

const VALUE = "serde_json::Value";
const OBJECT = "serde_json::Map<String, serde_json::Value>";
const DERIVE = "#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]";
const DERIVE_ENUM = "#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]";
const PRIMITIVES = new Map([["string", "String"], ["boolean", "bool"], ["integer", "i64"], ["number", "f64"], ["null", "()"]]);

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

const rustVariants = (schema: JsonObject) => variantsOf(schema, (variant) => KEYWORDS.has(variant));

function rustTypes(
  definitions: { readonly [name: string]: JsonObject },
  definitionNames: ReadonlySet<string>,
  failureTypes: ReadonlySet<string>,
  unique: (base: string) => string,
) {
  const blocks: string[] = [];

  function fieldsOf(owner: string, schema: JsonObject, { failure = false, visibility = "pub ", rootDefinition }: { readonly failure?: boolean; readonly visibility?: string; readonly rootDefinition?: string | undefined } = {}): readonly string[] {
    const { properties, required } = objectShape(schema) ?? { properties: {}, required: [] };
    const fieldName = uniqueNames([]);
    const listed = Object.entries(properties).filter(([property]) => !(failure && property === TAG));
    return listed.flatMap(([property, child]) => {
      const name = fieldName(snakeCase(property));
      const optional = !required.includes(property);
      const baseType = (property === WHERE ? filtersForm(child, owner + words(property)) : undefined) ?? formOf(child, owner + words(property), rootDefinition);
      const directRef = isJsonObject(child) ? referenced(child) : undefined;
      const boxed = optional && directRef !== undefined && rootDefinition !== undefined && isCyclicRef(directRef, rootDefinition, definitions, definitionNames)
        ? `Box<${baseType}>`
        : baseType;
      const type = optional && !boxed.startsWith("Option<") ? `Option<${boxed}>` : boxed;
      return [
        ...(name === property ? [] : [`#[serde(rename = ${rustString(property)})]`]),
        ...(optional ? ['#[serde(skip_serializing_if = "Option::is_none")]'] : []),
        `${visibility}${identifier(name)}: ${type},`,
      ];
    });
  }

  const braced = (head: string, lines: readonly string[], indent: string) =>
    lines.length === 0 ? `${head} {}` : `${head} {\n${lines.map((line) => indent + "    " + line).join("\n")}\n${indent}}`;

  const referenced = (schema: JsonObject) => referencedName(definitionNames, schema);

  function declare(name: string, schema: unknown, rootDefinition = definitionNames.has(name) ? name : undefined): void {
    const slot = blocks.push("") - 1;
    const object = isJsonObject(schema) ? schema : {};
    const variants = rustVariants(object);
    if (isStruct(object) || (failureTypes.has(name) && objectShape(object) !== undefined)) {
      blocks[slot] = `${DERIVE}\n${braced(`pub struct ${name}`, fieldsOf(name, object, { failure: failureTypes.has(name), rootDefinition }), "")}`;
    } else if (variants !== undefined) {
      const lines = variants.flatMap(([variant, value]) => [`#[serde(rename = ${rustString(value)})]`, `${variant},`]);
      blocks[slot] = `${DERIVE_ENUM}\n${braced(`pub enum ${name}`, lines, "")}`;
    } else {
      blocks[slot] = `pub type ${name} = ${inlineForm(schema, name, rootDefinition)};`;
    }
  }

  function inlineForm(schema: unknown, hint: string, rootDefinition?: string): string {
    if (!isJsonObject(schema)) return VALUE;
    const inner = nullableInner(schema);
    if (inner !== undefined) {
      const ref = referenced(inner);
      if (ref !== undefined && rootDefinition !== undefined && isCyclicRef(ref, rootDefinition, definitions, definitionNames)) {
        return `Option<Box<${ref}>>`;
      }
      const innerType = formOf(inner, hint, rootDefinition);
      if (innerType === VALUE || innerType.startsWith("Option<")) return innerType;
      return `Option<${innerType}>`;
    }
    if (!isPlain(schema)) return VALUE;
    const name = referenced(schema);
    if (name !== undefined) return name;
    if (schema.$ref !== undefined || schema.enum !== undefined) return VALUE;
    const mapValue = mapValueSchema(schema);
    if (mapValue !== undefined) return `std::collections::BTreeMap<String, ${formOf(mapValue, `${hint}Value`)}>`;
    const type = typeName(schema);
    if (type === undefined) return VALUE;
    const primitive = PRIMITIVES.get(type);
    if (primitive !== undefined) return primitive;
    if (type === "array") return `Vec<${schema.items === undefined ? VALUE : formOf(schema.items, `${hint}Item`)}>`;
    if (type === "object" && objectShape(schema) !== undefined && !Object.hasOwn(schema, "required")) return OBJECT;
    return VALUE;
  }

  const filterTypes = new Map<string, string>();

  function filtersForm(schema: unknown, hint: string): string | undefined {
    const filters = filterSchemas(schema, [...KEYWORDS]);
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
    const key = lines.join("\n");
    const previous = filterTypes.get(key);
    if (previous !== undefined) {
      blocks[slot] = `pub use self::${previous} as ${name};`;
      return `Vec<${name}>`;
    }
    filterTypes.set(key, name);
    blocks[slot] = `${DERIVE}\n#[serde(tag = "field")]\n${braced(`pub enum ${name}`, lines, "")}`;
    return `Vec<${name}>`;
  }

  function formOf(schema: unknown, hint: string, rootDefinition?: string): string {
    const object = isJsonObject(schema) ? schema : {};
    if (!isStruct(object) && rustVariants(object) === undefined) return inlineForm(schema, hint, rootDefinition);
    const name = unique(hint);
    declare(name, schema, rootDefinition);
    return name;
  }

  return { blocks, declare, fieldsOf, braced, referenced };
}

const metadataCalls = (id: string, metadata: JsonObject): string[] =>
  collectMetadataCalls(id, "rust", metadata, {
    access: (value) => `.access(${jsonMacro(value, "        ")})`,
    inputPropertyAudience: (field, targets) => `.input_property_audience(${rustString(field)}, [${targets.map((name) => rustString(name)).join(", ")}])`,
    audience: (targets) => `.audience([${targets.map((target) => rustString(target)).join(", ")}])`,
    views: (value) => `.views(${jsonMacro(value, "        ")})`,
    readOnly: () => ".read_only()",
    destructive: (value) => `.destructive(${value})`,
    idempotent: (value) => `.idempotent(${value})`,
  });

const chain = (head: string, calls: readonly string[]) => [`    ${head}`, ...calls.map((call) => `        ${call}`)].join("\n");

export function generateRust(catalog: CatalogDocument, options?: GenerateOptions): string {
  const scoped = scopeCatalog(catalog, options);
  const model = declarationsOf(scoped, "rust", ["Option", "String", "Vec"]);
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
  const types = rustTypes(definitions, definitionNames, failureTypes, unique);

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
  const uses = Map.groupBy(catalogSchemas(scoped), ([, , schema]) => JSON.stringify(schema));
  const shared = schemaExpressions(functionName, (name, schema) => {
    blocks.push(`fn ${name}() -> serde_json::Value {\n    ${jsonMacro(schema, "    ")}\n}`);
  });
  const schemaExpression = (schema: JsonObject, indent: string) =>
    (uses.get(JSON.stringify(schema))?.length ?? 0) > 1 ? shared(schema) : jsonMacro(schema, indent);
  for (const declaration of declarations) {
    const { id, metadata, members } = declaration;
    const name = identifier(functionName(snakeCase(id)));
    const member = (key: string) => members.find(([each]) => each === key)?.[1];
    const carried = (key: string) => schemaExpression(schemaOf.get(member(key) ?? "") ?? {}, "        ");
    const { description, ...rest } = metadata;
    const head = (kind: string) => `acid_cat_core::${kind}::new(${rustString(id)}, ${rustString(String(description))})`;
    const calls = metadataCalls(id, rest);
    const input = member("input");
    const fixed = input ?? "acid_cat_core::NoInput";
    if (input !== undefined) calls.push(`.input_schema::<${input}>(${carried("input")})`);
    if (Object.hasOwn(scoped.capabilities, id)) {
      const output = member("output") ?? "()";
      const failures = nameOf.get(id) ?? "acid_cat_core::NoFailure";
      if (member("output") !== undefined) calls.push(`.output_schema::<${output}>(${carried("output")})`);
      if (declaration.failures.length > 0) {
        const pairs = declaration.failures.map(([tag, schemaName]) => `            (${rustString(tag)}, ${schemaExpression(schemaOf.get(schemaName) ?? {}, "            ")}),`);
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
  if (scoped.scopes?.length === 0) settings.push(".scopes(std::iter::empty::<&str>())");
  if (scoped.scopes !== undefined && scoped.scopes.length > 0) {
    const field = uniqueNames([]);
    const names = scoped.scopes.map((scope) => [scope, identifier(field(snakeCase(scope)))] as const);
    const fields = names.map(([, name]) => `    pub ${name}: acid_cat_core::Guard<C>,`);
    const calls = names.map(([scope, name]) => `            .scope(${rustString(scope)}, move |ctx| (self.${name})(ctx))`);
    blocks.push(`pub struct Scopes<C> {\n${fields.join("\n")}\n}`);
    blocks.push(`impl<C: Send + Sync + 'static> Scopes<C> {
    pub fn apply(self, app: acid_cat_core::App<C>) -> acid_cat_core::App<C> {
        app
${calls.join("\n")}
    }
}`);
    settings.push(`.scopes([${scoped.scopes.map(rustString).join(", ")}])`);
  }
  if (typeof application.title === "string") settings.push(`.title(${rustString(application.title)})`);
  if (typeof application.description === "string") settings.push(`.description(${rustString(application.description)})`);
  for (const [target, value] of Object.entries(scoped.targets)) {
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
