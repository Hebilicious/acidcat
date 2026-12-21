import { isJsonObject, isOutputViews } from "@acid-cat/spec-ts";
import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";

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

export interface GenerateGoOptions extends GenerateOptions {
  readonly packageName?: string | undefined;
}

const KEYWORDS = new Set([
  "break", "case", "chan", "const", "continue", "default", "defer", "else", "fallthrough",
  "for", "func", "go", "goto", "if", "import", "interface", "map", "package", "range",
  "return", "select", "struct", "switch", "type", "var",
]);

const GO_PACKAGE_NAME = /^[a-z][a-z0-9_]*$/u;

export const isGoPackageName = (name: string): boolean => GO_PACKAGE_NAME.test(name) && !KEYWORDS.has(name);

const RESERVED = [
  ...KEYWORDS,
  "any", "bool", "byte", "comparable", "complex64", "complex128", "error", "float32", "float64",
  "int", "int8", "int16", "int32", "int64", "rune", "string", "uint", "uint8", "uint16", "uint32",
  "uint64", "uintptr", "true", "false", "iota", "nil", "acidcat", "json", "fmt", "Application", "Declarations",
];

const PRIMITIVES = new Map([
  ["string", "string"],
  ["boolean", "bool"],
  ["integer", "int64"],
  ["number", "float64"],
  ["null", "any"],
]);

function goString(text: string): string {
  let escaped = "";
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (ESCAPES[character] !== undefined) {
      escaped += ESCAPES[character];
    } else if (code < 0x20 || code === 0x7f) {
      escaped += `\\x${code.toString(16).padStart(2, "0")}`;
    } else {
      escaped += character;
    }
  }
  return `"${escaped}"`;
}

function formatKeyValueBlock(entries: readonly (readonly [key: string, value: string])[], indent: string): string {
  const lines: string[] = [];
  let singleLineRun: (readonly [key: string, value: string])[] = [];
  const flush = () => {
    if (singleLineRun.length === 0) return;
    const keyWidth = Math.max(...singleLineRun.map(([each]) => each.length));
    for (const [eachKey, eachValue] of singleLineRun) {
      const pad = " ".repeat(keyWidth - eachKey.length);
      lines.push(`${indent}${eachKey}: ${pad}${eachValue},`);
    }
    singleLineRun = [];
  };
  for (const entry of entries) {
    const [key, value] = entry;
    if (value.includes("\n")) {
      flush();
      lines.push(`${indent}${key}: ${value},`);
    } else {
      singleLineRun.push(entry);
    }
  }
  flush();
  return lines.join("\n");
}

function goLiteral(value: unknown, indent: string): string {
  const inner = `${indent}\t`;
  if (value === null) return "nil";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isInteger(value) ? `float64(${value})` : String(value);
  if (typeof value === "string") return goString(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]any{}";
    return `[]any{\n${value.map((item) => `${inner}${goLiteral(item, inner)},`).join("\n")}\n${indent}}`;
  }
  if (isJsonObject(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return "map[string]any{}";
    const pairs = entries.map(([key, item]) => [goString(key), goLiteral(item, inner)] as const);
    return `map[string]any{\n${formatKeyValueBlock(pairs, inner)}\n${indent}}`;
  }
  return "nil";
}

function goExported(text: string, prefix = "Field"): string {
  const name = words(text);
  if (name === "" || !/^[A-Za-z]/u.test(name)) return `${prefix}${name}`;
  return name;
}

function goUnexported(text: string): string {
  const name = goExported(text, "Decl");
  return name.charAt(0).toLowerCase() + name.slice(1);
}

interface StructField {
  readonly name: string;
  readonly type: string;
  readonly tag: string;
}

function formatStruct(name: string, fields: readonly StructField[]): string {
  if (fields.length === 0) return `type ${name} struct{}`;
  const nameWidth = Math.max(...fields.map((field) => field.name.length));
  const typeWidth = Math.max(...fields.map((field) => field.type.length));
  const lines = fields.map((field) => {
    const namePad = " ".repeat(nameWidth - field.name.length);
    const typePad = " ".repeat(typeWidth - field.type.length);
    return `\t${field.name}${namePad} ${field.type}${typePad} ${field.tag}`.trimEnd();
  });
  return `type ${name} struct {\n${lines.join("\n")}\n}`;
}

function formatConstBlock(entries: readonly (readonly [name: string, type: string, value: string])[]): string {
  const nameWidth = Math.max(...entries.map(([name]) => name.length));
  const lines = entries.map(([name, type, value]) => {
    const pad = " ".repeat(nameWidth - name.length);
    return `\t${name}${pad} ${type} = ${value}`;
  });
  return `const (\n${lines.join("\n")}\n)`;
}

const markerMethod = (receiver: string, marker: string) => `func (${receiver}) ${marker}() {\n}`;

function goTypes(
  definitions: { readonly [name: string]: JsonObject },
  definitionNames: ReadonlySet<string>,
  failureTypes: ReadonlySet<string>,
  unique: (base: string) => string,
  imports: Set<string>,
) {
  const blocks: string[] = [];

  function fieldsOf(owner: string, schema: JsonObject, failure = false, rootDefinition?: string): readonly StructField[] {
    const { properties, required } = objectShape(schema) ?? { properties: {}, required: [] };
    const fieldName = uniqueNames([]);
    const listed = Object.entries(properties).filter(([property]) => !(failure && property === TAG));
    return listed.map(([property, child]) => {
      const name = fieldName(goExported(property));
      const optional = !required.includes(property);
      const baseType = (property === WHERE ? filtersForm(child, owner + words(property)) : undefined) ?? formOf(child, owner + words(property), rootDefinition);
      const needsPointer = optional && !baseType.startsWith("[]") && !baseType.startsWith("map[") && !baseType.startsWith("*") && baseType !== "any" && !baseType.startsWith("acidcat.Nullable[");
      const type = needsPointer ? `*${baseType}` : baseType;
      const jsonTag = optional ? `${property},omitempty` : property;
      return { name, type, tag: `\`json:${goString(jsonTag)}\`` };
    });
  }

  const referenced = (schema: JsonObject) => referencedName(definitionNames, schema);

  function declare(name: string, schema: unknown, rootDefinition = definitionNames.has(name) ? name : undefined): void {
    const slot = blocks.push("") - 1;
    const object = isJsonObject(schema) ? schema : {};
    const variants = variantsOf(object);
    if (isStruct(object) || (failureTypes.has(name) && objectShape(object) !== undefined)) {
      blocks[slot] = formatStruct(name, fieldsOf(name, object, failureTypes.has(name), rootDefinition));
    } else if (variants !== undefined) {
      const constEntries = variants.map(([variant, value]) => [unique(`${name}${variant}`), name, goString(value)] as const);
      blocks[slot] = `type ${name} string\n\n${formatConstBlock(constEntries)}`;
    } else {
      blocks[slot] = `type ${name} = ${inlineForm(schema, name, rootDefinition)}`;
    }
  }

  function inlineForm(schema: unknown, hint: string, rootDefinition?: string): string {
    if (!isJsonObject(schema)) return "any";
    const inner = nullableInner(schema);
    if (inner !== undefined) {
      const ref = referenced(inner);
      if (ref !== undefined && rootDefinition !== undefined && isCyclicRef(ref, rootDefinition, definitions, definitionNames)) {
        return `*${ref}`;
      }
      const innerType = formOf(inner, hint, rootDefinition);
      if (innerType === "any" || innerType.startsWith("acidcat.Nullable[") || innerType.startsWith("*")) return innerType;
      return `acidcat.Nullable[${innerType}]`;
    }
    if (!isPlain(schema)) return "any";
    const name = referenced(schema);
    if (name !== undefined) return name;
    if (schema.$ref !== undefined || schema.enum !== undefined) return "any";
    const mapValue = mapValueSchema(schema);
    if (mapValue !== undefined) return `map[string]${formOf(mapValue, `${hint}Value`)}`;
    const type = typeName(schema);
    if (type === undefined) return "any";
    const primitive = PRIMITIVES.get(type);
    if (primitive !== undefined) return primitive;
    if (type === "array") return `[]${schema.items === undefined ? "any" : formOf(schema.items, `${hint}Item`)}`;
    if (type === "object" && objectShape(schema) !== undefined && !Object.hasOwn(schema, "required")) return "map[string]any";
    return "any";
  }

  const filterTypes = new Map<string, string[]>();

  function filtersForm(schema: unknown, hint: string): string | undefined {
    const filters = filterSchemas(schema, [...KEYWORDS], (field) => goExported(field));
    if (filters === undefined) return undefined;
    imports.add("encoding/json");
    imports.add("fmt");
    const itemName = unique(`${hint}Item`);
    const ifaceName = unique(`${hint}Filter`);
    const marker = `is${ifaceName}`;
    const slot = blocks.push("") - 1;
    const parts: string[] = [];
    parts.push(`type ${ifaceName} interface {\n\t${marker}()\n}`);

    const variantSpecs = filters.map(([variant, field, values]) => {
      const elemType = formOf(values, itemName + variant);
      return { structName: unique(`${itemName}${variant}`), field, elemType };
    });
    const key = JSON.stringify(variantSpecs.map(({ field, elemType }) => [field, elemType]));
    const names = [itemName, ifaceName, ...variantSpecs.map(({ structName }) => structName)];
    const previous = filterTypes.get(key);
    if (previous !== undefined) {
      blocks[slot] = names.map((name, i) => `type ${name} = ${previous[i]}`).join("\n");
      return `[]${itemName}`;
    }
    filterTypes.set(key, names);
    for (const { structName, elemType } of variantSpecs) {
      parts.push(
        formatStruct(structName, [
          { name: "Op", type: "acidcat.FilterOp", tag: '`json:"op"`' },
          { name: "Values", type: `[]${elemType}`, tag: '`json:"values"`' },
        ]),
      );
      parts.push(markerMethod(structName, marker));
    }

    parts.push(`type ${itemName} struct {\n\tFilter ${ifaceName}\n}`);

    const unmarshalCases = variantSpecs.map(({ structName, field }) =>
      `\tcase ${goString(field)}:\n\t\tvar v ${structName}\n\t\tif err := json.Unmarshal(data, &v); err != nil {\n\t\t\treturn err\n\t\t}\n\t\tw.Filter = v`,
    );
    parts.push(
      `func (w *${itemName}) UnmarshalJSON(data []byte) error {\n`
      + `\tvar head struct {\n`
      + `\t\tField string \`json:"field"\`\n`
      + `\t}\n`
      + `\tif err := json.Unmarshal(data, &head); err != nil {\n`
      + `\t\treturn err\n`
      + `\t}\n`
      + `\tswitch head.Field {\n`
      + `${unmarshalCases.join("\n")}\n`
      + `\tdefault:\n`
      + `\t\treturn fmt.Errorf("unknown filter field %q", head.Field)\n`
      + `\t}\n`
      + `\treturn nil\n`
      + `}`,
    );

    const marshalCases = variantSpecs.map(({ structName, field, elemType }) => {
      const sliceType = `[]${elemType}`;
      const typeWidth = Math.max("string".length, "acidcat.FilterOp".length, sliceType.length);
      return `\tcase ${structName}:\n`
        + `\t\treturn json.Marshal(struct {\n`
        + `\t\t\tField  string${" ".repeat(typeWidth - "string".length)} \`json:"field"\`\n`
        + `\t\t\tOp     acidcat.FilterOp${" ".repeat(typeWidth - "acidcat.FilterOp".length)} \`json:"op"\`\n`
        + `\t\t\tValues ${sliceType}${" ".repeat(typeWidth - sliceType.length)} \`json:"values"\`\n`
        + `\t\t}{Field: ${goString(field)}, Op: v.Op, Values: v.Values})`;
    });
    parts.push(
      `func (w ${itemName}) MarshalJSON() ([]byte, error) {\n`
      + `\tswitch v := w.Filter.(type) {\n`
      + `${marshalCases.join("\n")}\n`
      + `\tdefault:\n`
      + `\t\treturn nil, fmt.Errorf("unknown filter type %T", w.Filter)\n`
      + `\t}\n`
      + `}`,
    );

    blocks[slot] = parts.join("\n\n");
    return `[]${itemName}`;
  }

  function formOf(schema: unknown, hint: string, rootDefinition?: string): string {
    const object = isJsonObject(schema) ? schema : {};
    if (!isStruct(object) && variantsOf(object) === undefined) return inlineForm(schema, hint, rootDefinition);
    const name = unique(hint);
    declare(name, schema, rootDefinition);
    return name;
  }

  return { blocks, declare, fieldsOf, referenced };
}

const metadataCalls = (id: string, metadata: JsonObject): string[] =>
  collectMetadataCalls(id, "go", metadata, {
    access: (value) => `.Access(${goLiteral(value, "\t\t")})`,
    inputPropertyAudience: (field, targets) => `.InputPropertyAudience(${[field, ...targets].map((name) => goString(name)).join(", ")})`,
    audience: (targets) => `.Audience(${targets.map((target) => goString(target)).join(", ")})`,
    views: (value) => {
      if (!isOutputViews(value)) throw new GenerateError(`${id}: invalid output views`);
      const entries = Object.entries(value).map(([name, view]) =>
        [goString(name), `{Select: ${goString(view.select)}, ContentMediaType: ${goString(view.contentMediaType)}}`] as const,
      );
      return `.Views(map[string]acidcat.OutputView{\n${formatKeyValueBlock(entries, "\t\t\t")}\n\t\t})`;
    },
    readOnly: () => ".ReadOnly()",
    destructive: (value) => `.Destructive(${value})`,
    idempotent: (value) => `.Idempotent(${value})`,
  });

const chain = (head: string, calls: readonly string[]) =>
  calls.length === 0 ? `\treturn ${head}` : `\treturn ${head}.\n${calls.map((call) => `\t\t${call.slice(1)}`).join(".\n")}`;

export function generateGo(catalog: CatalogDocument, options?: GenerateGoOptions): string {
  const packageName = options?.packageName === undefined || options.packageName === "" ? "catalog" : options.packageName;
  if (!isGoPackageName(packageName)) {
    throw new GenerateError(`package ${packageName}: must be a lowercase Go identifier and not a Go keyword`);
  }
  const scoped = scopeCatalog(catalog, options);
  const model = declarationsOf(scoped, "go", RESERVED);
  const { definitions, schemas, declarations, application } = model;
  for (const name of Object.keys(definitions)) {
    if (KEYWORDS.has(name)) throw new GenerateError(`type ${name}: the name is a Go keyword; give the type another name`);
  }
  const typeNamesInUse = schemas.filter((schema) => schema.tag === undefined).map((schema) => schema.name);
  const unique = uniqueNames([...RESERVED, ...typeNamesInUse]);
  const schemaOf = new Map(schemas.map((schema) => [schema.name, schema.schema]));
  const definitionNames = new Set(Object.keys(definitions));
  const failureTypes = new Set(declarations.flatMap(({ failures }) => failures.flatMap(([, name]) => {
    const reference = referencedName(definitionNames, schemaOf.get(name) ?? {});
    return reference === undefined ? [] : [reference];
  })));

  const imports = new Set<string>();
  const types = goTypes(definitions, definitionNames, failureTypes, unique, imports);

  for (const schema of schemas) {
    if (schema.tag !== undefined) continue;
    types.declare(schema.name, schema.definition === undefined ? schema.schema : definitions[schema.definition]);
  }

  const refTags = new Map<string, Set<string>>();
  for (const { failures } of declarations) {
    for (const [tag, schemaName] of failures) {
      const ref = types.referenced(schemaOf.get(schemaName) ?? {});
      if (ref !== undefined) {
        const set = refTags.get(ref) ?? new Set<string>();
        set.add(tag);
        refTags.set(ref, set);
      }
    }
  }
  const singleTagRefs = new Set([...refTags.entries()].filter(([, tags]) => tags.size === 1).map(([ref]) => ref));
  const taggedStructsEmitted = new Set<string>();
  const inlineFailureStructName = new Map<string, string>();

  const { sets, nameOf } = failureSets(declarations, unique);
  for (const { name: unionName, failures } of sets) {
    imports.add("encoding/json");
    imports.add("fmt");
    const marker = `is${unionName}`;
    types.blocks.push(`type ${unionName} interface {\n\tacidcat.Failure\n\t${marker}()\n}`);
    const decodeCases: string[] = [];

    for (const [tag, schemaName] of failures) {
      const schema = schemaOf.get(schemaName) ?? {};
      const ref = types.referenced(schema);
      const definition = ref === undefined ? undefined : definitions[ref];
      let structName: string;

      if (ref !== undefined && definition !== undefined && objectShape(definition) !== undefined && singleTagRefs.has(ref)) {
        structName = ref;
      } else if (ref !== undefined && definition !== undefined && objectShape(definition) !== undefined) {
        structName = unique(`${unionName}${goExported(tag)}`);
        types.blocks.push(`type ${structName} struct {\n\t${ref}\n}`);
      } else if (ref === undefined && objectShape(schema) !== undefined) {
        const existing = inlineFailureStructName.get(schemaName);
        if (existing !== undefined) {
          structName = existing;
        } else {
          structName = unique(goExported(tag));
          inlineFailureStructName.set(schemaName, structName);
          types.blocks.push(formatStruct(structName, types.fieldsOf(structName, schema, true)));
        }
      } else {
        structName = unique(`${unionName}${goExported(tag)}`);
        types.blocks.push(`type ${structName} map[string]any`);
      }
      if (!taggedStructsEmitted.has(structName)) {
        taggedStructsEmitted.add(structName);
        types.blocks.push(`func (${structName}) FailureTag() string {\n\treturn ${goString(tag)}\n}`);
      }
      types.blocks.push(markerMethod(structName, marker));

      decodeCases.push(
        `\tcase ${goString(tag)}:\n`
        + `\t\tvar v ${structName}\n`
        + `\t\tif err := json.Unmarshal(data, &v); err != nil {\n`
        + `\t\t\treturn nil, err\n`
        + `\t\t}\n`
        + `\t\treturn v, nil`,
      );
    }

    const decodeName = unique(`Decode${unionName}`);
    types.blocks.push(
      `func ${decodeName}(raw any) (${unionName}, error) {\n`
      + `\tdata, err := json.Marshal(raw)\n`
      + `\tif err != nil {\n`
      + `\t\treturn nil, err\n`
      + `\t}\n`
      + `\tvar head struct {\n`
      + `\t\tTag string \`json:"_tag"\`\n`
      + `\t}\n`
      + `\tif err := json.Unmarshal(data, &head); err != nil {\n`
      + `\t\treturn nil, err\n`
      + `\t}\n`
      + `\tswitch head.Tag {\n`
      + `${decodeCases.join("\n")}\n`
      + `\tdefault:\n`
      + `\t\treturn nil, fmt.Errorf("unknown failure tag %q", head.Tag)\n`
      + `\t}\n`
      + `}`,
    );
  }

  const funcName = uniqueNames(["Application", "Declarations"]);
  const blocks = [...types.blocks];
  const declLines: string[] = [];
  const lazy = unique("lazySchema");
  const sync = unique("sync");
  const schemaExpression = schemaExpressions(unique, (name, schema) => {
    if (!imports.has("sync")) {
      imports.add("encoding/json");
      imports.add("sync");
      blocks.push(`func ${lazy}(text string) func() map[string]any {
\treturn ${sync}.OnceValue(func() map[string]any {
\t\tvar value map[string]any
\t\tif err := json.Unmarshal([]byte(text), &value); err != nil {
\t\t\tpanic(err)
\t\t}
\t\treturn value
\t})
}`);
    }
    blocks.push(`var ${name} = ${lazy}(${goString(JSON.stringify(schema))})`);
  });

  for (const declaration of declarations) {
    const { id, metadata, members } = declaration;
    const name = funcName(goExported(id, "Cap"));
    const member = (key: string) => members.find(([each]) => each === key)?.[1];
    const carried = (key: string) => schemaExpression(schemaOf.get(member(key) ?? "") ?? {});
    const { description, ...rest } = metadata;
    const calls = metadataCalls(id, rest);
    const input = member("input");
    if (input !== undefined) calls.push(`.InputSchema(${carried("input")})`);

    if (Object.hasOwn(scoped.capabilities, id)) {
      const output = member("output") ?? "acidcat.NoOutput";
      const failureType = nameOf.get(id) ?? "acidcat.NoFailure";
      const inType = input ?? "acidcat.NoInput";
      if (member("output") !== undefined) calls.push(`.OutputSchema(${carried("output")})`);
      if (declaration.failures.length > 0) {
        const failurePairs = declaration.failures.map(([tag, schemaName]) =>
          [goString(tag), schemaExpression(schemaOf.get(schemaName) ?? {})] as const,
        );
        calls.push(`.FailureSchemas(map[string]map[string]any{\n${formatKeyValueBlock(failurePairs, "\t\t\t")}\n\t\t})`);
      }
      const head = `acidcat.NewCapability[C, ${inType}, ${output}, ${failureType}](${goString(id)}, ${goString(String(description))})`;
      const returned = `*acidcat.Capability[C, ${inType}, ${output}, ${failureType}]`;
      const state = member("state");
      if (state === undefined) {
        blocks.push(`func ${name}[C any]() ${returned} {\n${chain(head, calls)}\n}`);
        declLines.push(`\tacidcat.AddCapabilityDeclaration(d, ${name}[C]())`);
      } else {
        const declared = funcName(`${goUnexported(id)}Declared`);
        calls.push(`.DeclaredState(${carried("state")})`);
        blocks.push(
          `func ${name}[C any](state func(C) *acidcat.Watcher[${state}]) ${returned} {\n`
          + `\treturn acidcat.WithStateSource(${declared}[C](), state)\n`
          + `}`,
        );
        blocks.push(`func ${declared}[C any]() ${returned} {\n${chain(head, calls)}\n}`);
        declLines.push(`\tacidcat.AddCapabilityDeclaration(d, ${declared}[C]())`);
      }
    } else {
      const inType = input ?? "acidcat.NoInput";
      const payload = member("payload") ?? "acidcat.NoPayload";
      if (member("payload") !== undefined) calls.push(`.PayloadSchema(${carried("payload")})`);
      const head = `acidcat.NewEvent[C, ${inType}, ${payload}](${goString(id)}, ${goString(String(description))})`;
      const returned = `*acidcat.Event[C, ${inType}, ${payload}]`;
      blocks.push(`func ${name}[C any]() ${returned} {\n${chain(head, calls)}\n}`);
      declLines.push(`\tacidcat.AddEventDeclaration(d, ${name}[C]())`);
    }
  }

  blocks.push(
    `func Declarations[C any]() *acidcat.Declarations[C] {\n`
    + `\td := acidcat.NewDeclarations[C]()\n`
    + `${declLines.join("\n")}\n`
    + `\treturn d\n`
    + `}`,
  );

  const settings: string[] = [];
  if (scoped.scopes !== undefined) {
    const unique = uniqueNames(["Apply"]);
    const names = scoped.scopes.map((scope) => [scope, unique(goExported(scope, "Scope"))] as const);
    const fields = names.map(([, name]) => ({ name, type: "acidcat.Guard[C]", tag: "" }));
    const calls = names.map(([scope, name]) => `\tapp.Scope(${goString(scope)}, s.${name})`);
    blocks.push(formatStruct("Scopes[C any]", fields));
    blocks.push(`func (s Scopes[C]) Apply(app *acidcat.App[C]) *acidcat.App[C] {\n${calls.join("\n")}\n\treturn app\n}`);
    settings.push(`.Scopes(${scoped.scopes.map(goString).join(", ")})`);
  }
  if (typeof application.title === "string") settings.push(`.Title(${goString(application.title)})`);
  if (typeof application.description === "string") settings.push(`.Description(${goString(application.description)})`);
  for (const [target, value] of Object.entries(scoped.targets)) {
    const { surfaces, description, options, ...extra } = value;
    const unknown = Object.keys(extra)[0];
    if (unknown !== undefined) throw new GenerateError(`target ${target}: acid-cat generate go cannot write the member ${unknown}`);
    const targetPairs: (readonly [string, string])[] = [
      ["Surfaces", `[]string{${surfaces.map((surface) => goString(surface)).join(", ")}}`],
    ];
    if (typeof description === "string") {
      targetPairs.push(["Description", goString(description)]);
    }
    if (options !== undefined) {
      if (!isJsonObject(options)) throw new GenerateError(`target ${target}: options must be an object`);
      targetPairs.push(["Options", schemaExpression(options)]);
    }
    settings.push(
      `.TargetWith(\n\t\t\t${goString(target)},\n\t\t\tacidcat.Target{\n${formatKeyValueBlock(targetPairs, "\t\t\t\t")}\n\t\t\t},\n\t\t)`,
    );
  }
  for (const [name, schema] of Object.entries(definitions)) {
    settings.push(`.Type(${goString(name)}, ${schemaExpression(schema)})`);
  }
  blocks.push(`func Application[C any]() *acidcat.App[C] {\n${chain("acidcat.NewApp[C]()", settings)}\n}`);

  const stdImports = [...imports].sort();
  const importLines = [
    ...stdImports.map((pkg) => `\t${pkg === "sync" && sync !== pkg ? sync + " " : ""}${goString(pkg)}`),
    ...(stdImports.length > 0 ? [""] : []),
    `\tacidcat "github.com/Hebilicious/acidcat/packages/core-go"`,
  ];
  const header = `// Code generated by acid-cat generate go. DO NOT EDIT.\n\npackage ${packageName}\n\nimport (\n${importLines.join("\n")}\n)`;
  return `${header}\n\n${blocks.join("\n\n")}\n`;
}
