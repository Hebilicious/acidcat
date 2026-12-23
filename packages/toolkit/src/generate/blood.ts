import { isJsonObject, isOutputViews } from "@acid-cat/spec-ts";
import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";

import { catalogSchemas } from "../catalog.ts";
import { declarationsOf, GenerateError, scopeCatalog, uniqueNames, words } from "./model.ts";
import type { GenerateOptions } from "./model.ts";
import {
  CAPABILITY_METADATA_MEMBERS,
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

export interface GenerateBloodOptions extends GenerateOptions {
  readonly namespace?: string | undefined;
}

const KEYWORDS = new Set([
  "as", "async", "await", "bench", "break", "catch", "const", "continue", "defer", "do", "dyn",
  "effect", "else", "ensures", "enum", "errdefer", "extern", "fail", "fails", "false", "fn",
  "for", "fork", "from", "fuzz", "if", "impl", "import", "in", "is", "layer", "let", "linear",
  "loop", "macro", "match", "mod", "move", "mut", "namespace", "needs", "package", "priv",
  "provide", "pub", "recur", "ref", "region", "requires", "return", "scope", "self", "Self",
  "service", "shareable", "static", "struct", "super", "test", "trait", "true", "try", "type",
  "union", "unsafe", "use", "view", "where", "while", "with", "yield",
]);

const NOT_RAW = new Set(["self", "Self"]);

const BLOOD_NAMESPACE_SEGMENT = /^[a-z][a-z0-9_]*$/u;

export function isBloodNamespace(name: string): boolean {
  if (name === "") return false;
  return name.split(".").every((segment) => BLOOD_NAMESPACE_SEGMENT.test(segment) && !KEYWORDS.has(segment));
}

const RESERVED = [
  ...KEYWORDS,
  "bool", "str", "i8", "i16", "i32", "i64", "u8", "u16", "u32", "u64", "f32", "f64",
  "Vec", "Option", "Result", "Map", "Set", "Box", "Copy", "Discard", "Eq", "Ord", "Show",
  "FilterOp", "std", "acidcat",
];

type BloodType =
  | { readonly kind: "unit" }
  | { readonly kind: "bool" }
  | { readonly kind: "i64" }
  | { readonly kind: "f64" }
  | { readonly kind: "str" }
  | { readonly kind: "json" }
  | { readonly kind: "named"; readonly name: string }
  | { readonly kind: "option"; readonly inner: BloodType }
  | { readonly kind: "box"; readonly inner: BloodType }
  | { readonly kind: "vec"; readonly inner: BloodType }
  | { readonly kind: "map"; readonly value: BloodType };

interface StructFieldSpec {
  readonly ident: string;
  readonly jsonKey: string;
  readonly type: BloodType;
  readonly optional: boolean;
  readonly nullable: boolean;
}

interface FilterVariantSpec {
  readonly variant: string;
  readonly field: string;
  readonly valuesType: BloodType;
}

interface FailureVariantSpec {
  readonly variant: string;
  readonly tag: string;
  readonly kind: "ref" | "inline" | "raw";
  readonly refName?: string | undefined;
  readonly fields?: readonly StructFieldSpec[] | undefined;
}

type DeclaredType =
  | { readonly kind: "struct"; readonly name: string; readonly fields: readonly StructFieldSpec[] }
  | { readonly kind: "string-enum"; readonly name: string; readonly variants: readonly (readonly [variant: string, value: string])[] }
  | { readonly kind: "wrapper"; readonly name: string; readonly inner: BloodType }
  | { readonly kind: "filter-enum"; readonly name: string; readonly variants: readonly FilterVariantSpec[] }
  | { readonly kind: "failure-enum"; readonly name: string; readonly variants: readonly FailureVariantSpec[] };

function bloodString(text: string): string {
  let escaped = "";
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (character === "$") {
      escaped += "$$";
    } else if (ESCAPES[character] !== undefined) {
      escaped += ESCAPES[character];
    } else if (code < 0x20 || code === 0x7f) {
      escaped += `\\u{${code.toString(16)}}`;
    } else {
      escaped += character;
    }
  }
  return `"${escaped}"`;
}

function formatFloat(value: number): string {
  const text = String(value);
  if (text.includes(".") || text.includes("e") || text.includes("E")) return text;
  return `${text}.0`;
}

function bloodIdent(name: string): string {
  if (NOT_RAW.has(name)) return `${name}_`;
  return KEYWORDS.has(name) ? `r#${name}` : name;
}

function snakeCase(text: string): string {
  const snake = text
    .replace(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .replace(/[^A-Za-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .toLowerCase();
  if (snake === "") return "value";
  return /^[0-9]/u.test(snake) ? `_${snake}` : snake;
}

function upperSnakeCase(text: string): string {
  return snakeCase(text).toUpperCase();
}

function renderType(t: BloodType): string {
  switch (t.kind) {
    case "unit":
      return "()";
    case "bool":
      return "bool";
    case "i64":
      return "i64";
    case "f64":
      return "f64";
    case "str":
      return "str";
    case "json":
      return "std.json.Value";
    case "named":
      return t.name;
    case "option":
      return `Option<${renderType(t.inner)}>`;
    case "box":
      return `Box<${renderType(t.inner)}>`;
    case "vec":
      return `Vec<${renderType(t.inner)}>`;
    case "map":
      return `Map<str, ${renderType(t.value)}>`;
  }
}

function jsonLiteral(value: unknown, indent: string): string {
  const inner = `${indent}    `;
  if (value === null) return "acidcat.catalog.json_null()";
  if (typeof value === "boolean") return `acidcat.catalog.json_bool(${value ? "true" : "false"})`;
  if (typeof value === "number") {
    if (Number.isInteger(value) && Number.isSafeInteger(value)) {
      return `acidcat.catalog.json_int(${Object.is(value, -0) ? 0 : value}i64)`;
    }
    return `acidcat.catalog.json_float(${formatFloat(value)})`;
  }
  if (typeof value === "string") return `acidcat.catalog.json_str(${bloodString(value)})`;
  if (Array.isArray(value)) {
    if (value.length === 0) return "acidcat.catalog.json_array([])";
    if (value.every((item): item is string => typeof item === "string")) {
      return `acidcat.catalog.json_strings([${value.map(bloodString).join(", ")}])`;
    }
    return `acidcat.catalog.json_array([\n${value.map((item) => `${inner}${jsonLiteral(item, inner)},`).join("\n")}\n${indent}])`;
  }
  if (isJsonObject(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return "acidcat.catalog.json_object([])";
    const lines = entries.map(([key, item]) => `${inner}(${bloodString(key)}, ${jsonLiteral(item, inner)}),`);
    return `acidcat.catalog.json_object([\n${lines.join("\n")}\n${indent}])`;
  }
  return "acidcat.catalog.json_null()";
}

function accessLiteral(value: unknown, indent: string, id: string): string {
  if (typeof value === "string") {
    if (value === "public") return "acidcat.catalog.Access.Public";
    return `acidcat.catalog.Access.Scope { name: ${bloodString(value)} }`;
  }
  if (isJsonObject(value)) {
    const inner = `${indent}    `;
    if (Array.isArray(value.all)) {
      const rules = value.all.map((child) => `${inner}${accessLiteral(child, inner, id)},`);
      return `acidcat.catalog.Access.All {\n${indent}    rules: [\n${rules.join("\n")}\n${indent}    ],\n${indent}}`;
    }
    if (Array.isArray(value.any)) {
      const rules = value.any.map((child) => `${inner}${accessLiteral(child, inner, id)},`);
      return `acidcat.catalog.Access.Any {\n${indent}    rules: [\n${rules.join("\n")}\n${indent}    ],\n${indent}}`;
    }
  }
  throw new GenerateError(`${id}: invalid access rule`);
}

function emitEncodeExpr(t: BloodType, expr: string, indent: string, counter: { n: number }): string {
  switch (t.kind) {
    case "unit":
      return "acidcat.core.json_null()";
    case "bool":
      return `acidcat.core.json_bool(${expr})`;
    case "i64":
      return `acidcat.core.json_int(${expr})`;
    case "f64":
      return `acidcat.core.json_float(${expr})`;
    case "str":
      return `acidcat.core.json_str(${expr})`;
    case "json":
      return `${expr}.clone()`;
    case "named":
      return `${t.name}.to_json(${expr})`;
    case "box":
      return emitEncodeExpr(t.inner, `${expr}.get()`, indent, counter);
    case "option": {
      const v = `v_${++counter.n}`;
      const innerIndent = `${indent}    `;
      const encoded = emitEncodeExpr(t.inner, v, innerIndent, counter);
      return `match ${expr} {\n${innerIndent}.Some(${v}) => ${encoded},\n${innerIndent}.None => acidcat.core.json_null(),\n${indent}}`;
    }
    case "vec": {
      const listVar = `arr_${++counter.n}`;
      const itemVar = `item_${counter.n}`;
      const innerIndent = `${indent}    `;
      const itemIndent = `${innerIndent}    `;
      const encoded = emitEncodeExpr(t.inner, itemVar, itemIndent, counter);
      return `{\n${innerIndent}let ${listVar}: Vec<std.json.Value> = Vec.with_capacity(${expr}.len())\n${innerIndent}for ${itemVar} in ${expr} {\n${itemIndent}${listVar}.push(${encoded})\n${innerIndent}}\n${innerIndent}acidcat.core.json_array(move ${listVar})\n${indent}}`;
    }
    case "map": {
      const entriesVar = `entries_${++counter.n}`;
      const keyVar = `k_${counter.n}`;
      const valVar = `val_${counter.n}`;
      const innerIndent = `${indent}    `;
      const bodyIndent = `${innerIndent}    `;
      const valIndent = `${bodyIndent}    `;
      const encoded = emitEncodeExpr(t.value, valVar, valIndent, counter);
      return `{\n${innerIndent}let ${entriesVar}: Vec<(str, std.json.Value)> = Vec.with_capacity(${expr}.len())\n${innerIndent}for ${keyVar} in acidcat.core.sorted_map_keys<${renderType(t.value)}>(${expr}) {\n${bodyIndent}if ${expr}.get_cloned(${keyVar}) is .Some(${valVar}) {\n${valIndent}${entriesVar}.push((${keyVar}.clone(), ${encoded}))\n${bodyIndent}}\n${innerIndent}}\n${innerIndent}acidcat.core.json_object(move ${entriesVar})\n${indent}}`;
    }
  }
}

function emitDecodeStmts(
  t: BloodType,
  srcExpr: string,
  targetVar: string,
  indent: string,
  counter: { n: number },
): string[] {
  switch (t.kind) {
    case "unit":
      return [
        `${indent}let ${targetVar}: () = match ${srcExpr} {`,
        `${indent}    .Null => (),`,
        `${indent}    .Bool { .. } | .Number { .. } | .Str { .. } | .List { .. } | .Object { .. } => return .Err("expected null"),`,
        `${indent}}`,
      ];
    case "bool":
      return [
        `${indent}let ${targetVar}: bool = match ${srcExpr} {`,
        `${indent}    .Bool { value } => value,`,
        `${indent}    .Null | .Number { .. } | .Str { .. } | .List { .. } | .Object { .. } => return .Err("expected boolean"),`,
        `${indent}}`,
      ];
    case "i64":
      return [
        `${indent}let .Some(${targetVar}) = acidcat.core.json_as_i64(${srcExpr}) else { return .Err("expected integer") }`,
      ];
    case "f64":
      return [
        `${indent}let .Some(${targetVar}) = acidcat.core.json_as_f64(${srcExpr}) else { return .Err("expected number") }`,
      ];
    case "str":
      return [
        `${indent}let ${targetVar}: str = match ${srcExpr} {`,
        `${indent}    .Str { value } => value.clone(),`,
        `${indent}    .Null | .Bool { .. } | .Number { .. } | .List { .. } | .Object { .. } => return .Err("expected string"),`,
        `${indent}}`,
      ];
    case "json":
      return [`${indent}let ${targetVar}: std.json.Value = ${srcExpr}.clone()`];
    case "named":
      return [
        `${indent}let ${targetVar} = match ${t.name}.from_json(${srcExpr}) {`,
        `${indent}    .Ok(val) => val,`,
        `${indent}    .Err(err) => return .Err(err),`,
        `${indent}}`,
      ];
    case "box": {
      const innerVar = `box_inner_${++counter.n}`;
      return [
        ...emitDecodeStmts(t.inner, srcExpr, innerVar, indent, counter),
        `${indent}let ${targetVar}: Box<${renderType(t.inner)}> = Box.new(move ${innerVar})`,
      ];
    }
    case "option": {
      const srcVar = `opt_src_${++counter.n}`;
      const innerVar = `opt_inner_${counter.n}`;
      return [
        `${indent}let ${srcVar} = ${srcExpr}`,
        `${indent}let ${targetVar}: Option<${renderType(t.inner)}> = if ${srcVar} is .Null {`,
        `${indent}    .None`,
        `${indent}} else {`,
        ...emitDecodeStmts(t.inner, srcVar, innerVar, `${indent}    `, counter),
        `${indent}    .Some(${innerVar})`,
        `${indent}}`,
      ];
    }
    case "vec": {
      const itemsVar = `raw_items_${++counter.n}`;
      const idxVar = `i_${counter.n}`;
      const elemVar = `elem_${counter.n}`;
      return [
        `${indent}let .List { items: ${itemsVar} } = ${srcExpr} else { return .Err("expected array") }`,
        `${indent}let ${targetVar}: Vec<${renderType(t.inner)}> = Vec.with_capacity(${itemsVar}.len())`,
        `${indent}for ${idxVar} in 0..${itemsVar}.len() {`,
        ...emitDecodeStmts(t.inner, `${itemsVar}.get(${idxVar}).clone()`, elemVar, `${indent}    `, counter),
        `${indent}    ${targetVar}.push(${elemVar})`,
        `${indent}}`,
      ];
    }
    case "map": {
      const srcVar = `raw_map_src_${++counter.n}`;
      const rawMap = `raw_map_${counter.n}`;
      const keyVar = `k_${counter.n}`;
      const valView = `val_view_${counter.n}`;
      const elemVar = `elem_${counter.n}`;
      return [
        `${indent}let ${srcVar} = ${srcExpr}`,
        `${indent}if !${srcVar}.is_object() { return .Err("expected object") }`,
        `${indent}let ${rawMap} = acidcat.core.json_obj_to_map(${srcVar})`,
        `${indent}let ${targetVar}: Map<str, ${renderType(t.value)}> = Map.new()`,
        `${indent}for ${keyVar} in acidcat.core.sorted_map_keys<std.json.Value>(${rawMap}) {`,
        `${indent}    if ${rawMap}.get_view(${keyVar}) is .Some(${valView}) {`,
        ...emitDecodeStmts(t.value, `${valView}.to_owned()`, elemVar, `${indent}        `, counter),
        `${indent}        ${targetVar}.insert(${keyVar}.clone(), ${elemVar})`,
        `${indent}    }`,
        `${indent}}`,
      ];
    }
  }
}

function computeTraits(declared: readonly DeclaredType[]): {
  readonly isCopy: ReadonlySet<string>;
  readonly hasEq: ReadonlySet<string>;
  readonly hasShow: ReadonlySet<string>;
} {
  const isCopy = new Set<string>();
  const hasEq = new Set<string>();
  const hasShow = new Set<string>();

  const typeIsCopy = (t: BloodType): boolean => {
    switch (t.kind) {
      case "unit":
      case "bool":
      case "i64":
      case "f64":
        return true;
      case "str":
      case "json":
      case "vec":
      case "map":
      case "box":
        return false;
      case "option":
        return typeIsCopy(t.inner);
      case "named":
        return isCopy.has(t.name);
    }
  };

  const typeHasEq = (t: BloodType): boolean => {
    switch (t.kind) {
      case "unit":
      case "bool":
      case "i64":
      case "f64":
      case "str":
      case "json":
        return true;
      case "map":
      case "box":
        return false;
      case "option":
      case "vec":
        return typeHasEq(t.inner);
      case "named":
        return hasEq.has(t.name);
    }
  };

  const typeHasShow = (t: BloodType): boolean => {
    switch (t.kind) {
      case "unit":
      case "bool":
      case "i64":
      case "f64":
      case "str":
        return true;
      case "json":
      case "map":
      case "box":
        return false;
      case "option":
      case "vec":
        return typeHasShow(t.inner);
      case "named":
        return hasShow.has(t.name);
    }
  };

  const fieldsOfDecl = (decl: DeclaredType): readonly BloodType[] => {
    switch (decl.kind) {
      case "struct":
        return decl.fields.map((f) => f.type);
      case "string-enum":
        return [];
      case "wrapper":
        return [decl.inner];
      case "filter-enum":
        return decl.variants.map((v) => ({ kind: "vec", inner: v.valuesType }));
      case "failure-enum":
        return decl.variants.flatMap((v): BloodType[] => {
          if (v.kind === "ref" && v.refName !== undefined) return [{ kind: "named", name: v.refName }];
          if (v.kind === "inline" && v.fields !== undefined) return v.fields.map((f) => f.type);
          return [{ kind: "json" }];
        });
    }
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (const decl of declared) {
      const types = fieldsOfDecl(decl);
      if (!isCopy.has(decl.name) && types.every(typeIsCopy)) {
        isCopy.add(decl.name);
        changed = true;
      }
      if (!hasEq.has(decl.name) && types.every(typeHasEq)) {
        hasEq.add(decl.name);
        changed = true;
      }
      if (!hasShow.has(decl.name) && types.every(typeHasShow)) {
        hasShow.add(decl.name);
        changed = true;
      }
    }
  }
  return { isCopy, hasEq, hasShow };
}

function deriveAttr(name: string, traits: { readonly isCopy: ReadonlySet<string>; readonly hasEq: ReadonlySet<string>; readonly hasShow: ReadonlySet<string> }): string {
  const list: string[] = [];
  if (traits.hasEq.has(name)) list.push("std.Eq");
  if (traits.hasShow.has(name)) list.push("std.Show");
  if (traits.isCopy.has(name)) list.push("Copy");
  return list.length === 0 ? "" : `@derive(${list.join(", ")})\n`;
}

function emitStructFieldDecode(
  fields: readonly StructFieldSpec[],
  srcVar: string,
  indent: string,
  counter: { n: number },
): { readonly stmts: string[]; readonly ctorFields: string[] } {
  const stmts: string[] = [];
  const ctorFields: string[] = [];
  for (const field of fields) {
    const localVar = `f_${++counter.n}`;
    const rawVar = `raw_${counter.n}`;
    if (field.optional) {
      const innerType = field.type.kind === "option" ? field.type.inner : field.type;
      const decodedVar = `dec_${counter.n}`;
      stmts.push(`${indent}let ${localVar}: ${renderType(field.type)} = match acidcat.core.json_get(${srcVar}, ${bloodString(field.jsonKey)}) {`);
      if (field.nullable) {
        stmts.push(`${indent}    .Some(${rawVar}) => if ${rawVar} is .Null {`);
        stmts.push(`${indent}        .None`);
        stmts.push(`${indent}    } else {`);
        stmts.push(...emitDecodeStmts(innerType, rawVar, decodedVar, `${indent}        `, counter));
        stmts.push(`${indent}        .Some(${decodedVar})`);
        stmts.push(`${indent}    },`);
      } else {
        stmts.push(`${indent}    .Some(${rawVar}) => {`);
        stmts.push(...emitDecodeStmts(innerType, rawVar, decodedVar, `${indent}        `, counter));
        stmts.push(`${indent}        .Some(${decodedVar})`);
        stmts.push(`${indent}    },`);
      }
      stmts.push(`${indent}    .None => .None,`);
      stmts.push(`${indent}}`);
    } else {
      stmts.push(
        `${indent}let .Some(${rawVar}) = acidcat.core.json_get(${srcVar}, ${bloodString(field.jsonKey)}) else { return .Err(${bloodString(`missing field ${field.jsonKey}`)}) }`,
      );
      stmts.push(...emitDecodeStmts(field.type, rawVar, localVar, indent, counter));
    }
    ctorFields.push(`${field.ident}: ${localVar}`);
  }
  return { stmts, ctorFields };
}

function emitStructEncodeLines(
  fields: readonly StructFieldSpec[],
  receiver: string,
  indent: string,
  counter: { n: number },
): string[] {
  if (fields.length === 0) {
    return [`${indent}let _ = ${receiver}`, `${indent}acidcat.core.json_object([])`];
  }
  const lines: string[] = [`${indent}let entries: Vec<(str, std.json.Value)> = []`];
  for (const field of fields) {
    const access = `${receiver}.${field.ident}`;
    if (field.optional) {
      const valVar = `opt_${++counter.n}`;
      const innerType = field.type.kind === "option" ? field.type.inner : field.type;
      const encoded = emitEncodeExpr(innerType, valVar, `${indent}    `, counter);
      lines.push(`${indent}if ${access} is .Some(${valVar}) {`);
      lines.push(`${indent}    entries.push((${bloodString(field.jsonKey)}, ${encoded}))`);
      lines.push(`${indent}}`);
    } else {
      const encoded = emitEncodeExpr(field.type, access, indent, counter);
      lines.push(`${indent}entries.push((${bloodString(field.jsonKey)}, ${encoded}))`);
    }
  }
  lines.push(`${indent}acidcat.core.json_object(move entries)`);
  return lines;
}

function renderDeclaredType(
  decl: DeclaredType,
  traits: { readonly isCopy: ReadonlySet<string>; readonly hasEq: ReadonlySet<string>; readonly hasShow: ReadonlySet<string> },
): string {
  const attr = deriveAttr(decl.name, traits);
  const counter = { n: 0 };
  switch (decl.kind) {
    case "struct": {
      const body = decl.fields.length === 0
        ? `pub struct ${decl.name} {}`
        : `pub struct ${decl.name} {\n${decl.fields.map((f) => `    pub ${f.ident}: ${renderType(f.type)},`).join("\n")}\n}`;
      const encodeLines = emitStructEncodeLines(decl.fields, "v", "    ", counter);
      const { stmts, ctorFields } = emitStructFieldDecode(decl.fields, "v", "    ", counter);
      const ctor = ctorFields.length === 0 ? `${decl.name} {}` : `${decl.name} { ${ctorFields.join(", ")} }`;
      const decodeBody = decl.fields.length === 0
        ? `    if !v.is_object() { return .Err("expected object") }\n    .Ok(${decl.name} {})`
        : `    if !v.is_object() { return .Err("expected object") }\n${stmts.join("\n")}\n    .Ok(${ctor})`;
      return [
        `${attr}${body}`,
        `pub fn ${decl.name}.to_json(v: ${decl.name}) -> std.json.Value {\n${encodeLines.join("\n")}\n}`,
        `pub fn ${decl.name}.from_json(v: std.json.Value) -> Result<${decl.name}, str> {\n${decodeBody}\n}`,
      ].join("\n\n");
    }
    case "string-enum": {
      const variants = decl.variants.map(([variant]) => `    ${variant},`).join("\n");
      const toStrArms = decl.variants.map(([variant, value]) => `        .${variant} => ${bloodString(value)},`).join("\n");
      const fromStrChecks = decl.variants
        .map(([variant, value]) => `    if s == ${bloodString(value)} { return .Some(${decl.name}.${variant}) }`)
        .join("\n");
      return [
        `${attr}pub enum ${decl.name} {\n${variants}\n}`,
        `pub fn ${decl.name}.as_str(v: ${decl.name}) -> str {\n    match v {\n${toStrArms}\n    }\n}`,
        `pub fn ${decl.name}.from_str(s: str) -> Option<${decl.name}> {\n${fromStrChecks}\n    .None\n}`,
        `pub fn ${decl.name}.to_json(v: ${decl.name}) -> std.json.Value {\n    acidcat.core.json_str(v.as_str())\n}`,
        `pub fn ${decl.name}.from_json(v: std.json.Value) -> Result<${decl.name}, str> {\n    match v {\n        .Str { value } => match ${decl.name}.from_str(value) {\n            .Some(parsed) => .Ok(parsed),\n            .None => .Err("invalid ${decl.name} variant"),\n        },\n        .Null | .Bool { .. } | .Number { .. } | .List { .. } | .Object { .. } => .Err("expected string"),\n    }\n}`,
      ].join("\n\n");
    }
    case "wrapper": {
      const innerType = renderType(decl.inner);
      const encodeBody = decl.inner.kind === "unit"
        ? "    let _ = v\n    acidcat.core.json_null()"
        : `    ${emitEncodeExpr(decl.inner, "v.value", "    ", counter)}`;
      const decodeStmts = emitDecodeStmts(decl.inner, "v", "decoded", "    ", counter);
      return [
        `${attr}pub struct ${decl.name} {\n    pub value: ${innerType},\n}`,
        `pub fn ${decl.name}.to_json(v: ${decl.name}) -> std.json.Value {\n${encodeBody}\n}`,
        `pub fn ${decl.name}.from_json(v: std.json.Value) -> Result<${decl.name}, str> {\n${decodeStmts.join("\n")}\n    .Ok(${decl.name} { value: decoded })\n}`,
      ].join("\n\n");
    }
    case "filter-enum": {
      const variants = decl.variants
        .map((v) => `    ${v.variant} { op: FilterOp, values: Vec<${renderType(v.valuesType)}> },`)
        .join("\n");
      const encodeArms = decl.variants.map((v) => {
        const vecEncode = emitEncodeExpr({ kind: "vec", inner: v.valuesType }, "values", "            ", counter);
        return [
          `        .${v.variant} { op, values } => acidcat.core.json_object([`,
          `            ("field", acidcat.core.json_str(${bloodString(v.field)})),`,
          `            ("op", acidcat.core.json_str(op.as_str())),`,
          `            ("values", ${vecEncode}),`,
          `        ]),`,
        ].join("\n");
      });
      const decodeBranches = decl.variants.map((v) => {
        const valVar = `vals_${++counter.n}`;
        const stmts = emitDecodeStmts({ kind: "vec", inner: v.valuesType }, "raw_values", valVar, "        ", counter);
        return [
          `    if field == ${bloodString(v.field)} {`,
          ...stmts,
          `        return .Ok(${decl.name}.${v.variant} { op, values: ${valVar} })`,
          `    }`,
        ].join("\n");
      });
      return [
        `${attr}pub enum ${decl.name} {\n${variants}\n}`,
        `pub fn ${decl.name}.to_json(v: ${decl.name}) -> std.json.Value {\n    match v {\n${encodeArms.join("\n")}\n    }\n}`,
        `pub fn ${decl.name}.from_json(v: std.json.Value) -> Result<${decl.name}, str> {\n    if !v.is_object() { return .Err("expected filter object") }\n    let .Some(field) = acidcat.core.json_get_str(v, "field") else { return .Err("missing filter field") }\n    let .Some(op_str) = acidcat.core.json_get_str(v, "op") else { return .Err("missing filter op") }\n    let .Some(op) = FilterOp.from_str(op_str) else { return .Err("invalid filter op") }\n    let .Some(raw_values) = acidcat.core.json_get(v, "values") else { return .Err("missing filter values") }\n${decodeBranches.join("\n")}\n    .Err("unknown filter field")\n}`,
      ].join("\n\n");
    }
    case "failure-enum": {
      const variants = decl.variants.map((v) => {
        if (v.kind === "ref" && v.refName !== undefined) return `    ${v.variant} { value: ${v.refName} },`;
        if (v.kind === "inline" && v.fields !== undefined) {
          if (v.fields.length === 0) return `    ${v.variant},`;
          return `    ${v.variant} {\n${v.fields.map((f) => `        ${f.ident}: ${renderType(f.type)},`).join("\n")}\n    },`;
        }
        return `    ${v.variant} { value: std.json.Value },`;
      });
      const tagArms = decl.variants.map((v) => {
        const pat = v.kind === "inline" && (v.fields?.length ?? 0) === 0 ? `.${v.variant}` : `.${v.variant} { .. }`;
        return `        ${pat} => ${bloodString(v.tag)},`;
      });
      const encodeArms = decl.variants.map((v) => {
        if (v.kind === "ref" && v.refName !== undefined) {
          return `        .${v.variant} { value } => acidcat.core.json_obj_set(${v.refName}.to_json(value), ${bloodString(TAG)}, acidcat.core.json_str(${bloodString(v.tag)})),`;
        }
        if (v.kind === "inline" && v.fields !== undefined) {
          if (v.fields.length === 0) {
            return `        .${v.variant} => acidcat.core.json_object([(${bloodString(TAG)}, acidcat.core.json_str(${bloodString(v.tag)}))]),`;
          }
          const bindings = v.fields.map((f) => f.ident).join(", ");
          const lines: string[] = [
            `            let entries: Vec<(str, std.json.Value)> = [(${bloodString(TAG)}, acidcat.core.json_str(${bloodString(v.tag)}))]`,
          ];
          for (const field of v.fields) {
            if (field.optional) {
              const valVar = `opt_${++counter.n}`;
              const innerType = field.type.kind === "option" ? field.type.inner : field.type;
              const encoded = emitEncodeExpr(innerType, valVar, "                ", counter);
              lines.push(`            if ${field.ident} is .Some(${valVar}) {`);
              lines.push(`                entries.push((${bloodString(field.jsonKey)}, ${encoded}))`);
              lines.push(`            }`);
            } else {
              const encoded = emitEncodeExpr(field.type, field.ident, "            ", counter);
              lines.push(`            entries.push((${bloodString(field.jsonKey)}, ${encoded}))`);
            }
          }
          lines.push("            acidcat.core.json_object(move entries)");
          return `        .${v.variant} { ${bindings} } => {\n${lines.join("\n")}\n        },`;
        }
        return `        .${v.variant} { value } => acidcat.core.json_obj_set(value, ${bloodString(TAG)}, acidcat.core.json_str(${bloodString(v.tag)})),`;
      });
      const decodeBranches = decl.variants.map((v) => {
        if (v.kind === "ref" && v.refName !== undefined) {
          return [
            `    if tag == ${bloodString(v.tag)} {`,
            `        match ${v.refName}.from_json(v) {`,
            `            .Ok(parsed) => return .Ok(${decl.name}.${v.variant} { value: parsed }),`,
            `            .Err(err) => return .Err(err),`,
            `        }`,
            `    }`,
          ].join("\n");
        }
        if (v.kind === "inline" && v.fields !== undefined) {
          if (v.fields.length === 0) {
            return `    if tag == ${bloodString(v.tag)} {\n        return .Ok(${decl.name}.${v.variant})\n    }`;
          }
          const { stmts, ctorFields } = emitStructFieldDecode(v.fields, "v", "        ", counter);
          return [
            `    if tag == ${bloodString(v.tag)} {`,
            ...stmts,
            `        return .Ok(${decl.name}.${v.variant} { ${ctorFields.join(", ")} })`,
            `    }`,
          ].join("\n");
        }
        return `    if tag == ${bloodString(v.tag)} {\n        return .Ok(${decl.name}.${v.variant} { value: v.clone() })\n    }`;
      });
      return [
        `${attr}pub enum ${decl.name} {\n${variants.join("\n")}\n}`,
        `pub fn ${decl.name}.tag(v: ${decl.name}) -> str {\n    match v {\n${tagArms.join("\n")}\n    }\n}`,
        `pub fn ${decl.name}.to_json(v: ${decl.name}) -> std.json.Value {\n    match v {\n${encodeArms.join("\n")}\n    }\n}`,
        `pub fn ${decl.name}.from_json(v: std.json.Value) -> Result<${decl.name}, str> {\n    if !v.is_object() { return .Err("expected failure object") }\n    let .Some(tag) = acidcat.core.json_get_str(v, ${bloodString(TAG)}) else { return .Err("missing failure _tag") }\n${decodeBranches.join("\n")}\n    .Err("unknown failure tag")\n}`,
      ].join("\n\n");
    }
  }
}

const PRIMITIVES = new Map<string, BloodType>([
  ["string", { kind: "str" }],
  ["boolean", { kind: "bool" }],
  ["integer", { kind: "i64" }],
  ["number", { kind: "f64" }],
  ["null", { kind: "unit" }],
]);

export function generateBlood(catalog: CatalogDocument, options?: GenerateBloodOptions): string {
  const ns = options?.namespace === undefined || options.namespace === "" ? "acidcatgen" : options.namespace;
  if (!isBloodNamespace(ns)) {
    throw new GenerateError(`namespace ${ns}: must be a dot-separated lowercase Blood namespace and not a Blood keyword`);
  }
  const scoped = scopeCatalog(catalog, options);
  const model = declarationsOf(scoped, "blood", RESERVED);
  const { definitions, schemas, declarations, application } = model;
  for (const name of Object.keys(definitions)) {
    if (KEYWORDS.has(name)) throw new GenerateError(`type ${name}: the name is a Blood keyword; give the type another name`);
  }

  const typeNamesInUse = schemas.filter((schema) => schema.tag === undefined).map((schema) => schema.name);
  const unique = uniqueNames([...RESERVED, ...typeNamesInUse]);
  const schemaOf = new Map(schemas.map((schema) => [schema.name, schema.schema]));
  const definitionNames = new Set(Object.keys(definitions));
  const failureTypes = new Set(declarations.flatMap(({ failures }) => failures.flatMap(([, name]) => {
    const reference = referencedName(definitionNames, schemaOf.get(name) ?? {});
    return reference === undefined ? [] : [reference];
  })));

  const declared: DeclaredType[] = [];
  let needsFilterOp = false;

  const referenced = (schema: JsonObject) => referencedName(definitionNames, schema);
  const bloodVariants = (schema: JsonObject) => variantsOf(schema, (variant) => KEYWORDS.has(variant));

  function fieldsOf(owner: string, schema: JsonObject, failure = false, rootDefinition?: string): readonly StructFieldSpec[] {
    const { properties, required } = objectShape(schema) ?? { properties: {}, required: [] };
    const fieldName = uniqueNames([]);
    const listed = Object.entries(properties).filter(([property]) => !(failure && property === TAG));
    return listed.map(([property, child]) => {
      const ident = bloodIdent(fieldName(snakeCase(property)));
      const optional = !required.includes(property);
      const nullable = isJsonObject(child) && nullableInner(child) !== undefined;
      const baseType = (property === WHERE ? filtersForm(child, owner + words(property)) : undefined)
        ?? formOf(child, owner + words(property), rootDefinition);
      const directRef = isJsonObject(child) ? referenced(child) : undefined;
      const boxed: BloodType = optional && directRef !== undefined && rootDefinition !== undefined && isCyclicRef(directRef, rootDefinition, definitions, definitionNames)
        ? { kind: "box", inner: baseType }
        : baseType;
      const type: BloodType = optional && boxed.kind !== "option" ? { kind: "option", inner: boxed } : boxed;
      return { ident, jsonKey: property, type, optional, nullable };
    });
  }

  function declare(name: string, schema: unknown, rootDefinition = definitionNames.has(name) ? name : undefined): void {
    const slot = declared.push({ kind: "struct", name, fields: [] }) - 1;
    const object = isJsonObject(schema) ? schema : {};
    const variants = bloodVariants(object);
    if (isStruct(object) || (failureTypes.has(name) && objectShape(object) !== undefined)) {
      declared[slot] = { kind: "struct", name, fields: fieldsOf(name, object, failureTypes.has(name), rootDefinition) };
    } else if (variants !== undefined) {
      declared[slot] = { kind: "string-enum", name, variants };
    } else {
      declared[slot] = { kind: "wrapper", name, inner: inlineForm(schema, name, rootDefinition) };
    }
  }

  function inlineForm(schema: unknown, hint: string, rootDefinition?: string): BloodType {
    if (!isJsonObject(schema)) return { kind: "json" };
    const inner = nullableInner(schema);
    if (inner !== undefined) {
      const ref = referenced(inner);
      if (ref !== undefined && rootDefinition !== undefined && isCyclicRef(ref, rootDefinition, definitions, definitionNames)) {
        return { kind: "option", inner: { kind: "box", inner: { kind: "named", name: ref } } };
      }
      const innerType = formOf(inner, hint, rootDefinition);
      if (innerType.kind === "json" || innerType.kind === "option") return innerType;
      return { kind: "option", inner: innerType };
    }
    if (!isPlain(schema)) return { kind: "json" };
    const name = referenced(schema);
    if (name !== undefined) return { kind: "named", name };
    if (schema.$ref !== undefined || schema.enum !== undefined) return { kind: "json" };
    const mapValue = mapValueSchema(schema);
    if (mapValue !== undefined) return { kind: "map", value: formOf(mapValue, `${hint}Value`) };
    const type = typeName(schema);
    if (type === undefined) return { kind: "json" };
    const primitive = PRIMITIVES.get(type);
    if (primitive !== undefined) return primitive;
    if (type === "array") return { kind: "vec", inner: schema.items === undefined ? { kind: "json" } : formOf(schema.items, `${hint}Item`) };
    if (type === "object" && objectShape(schema) !== undefined && !Object.hasOwn(schema, "required")) return { kind: "json" };
    return { kind: "json" };
  }

  function filtersForm(schema: unknown, hint: string): BloodType | undefined {
    const filters = filterSchemas(schema, [...KEYWORDS]);
    if (filters === undefined) return undefined;
    needsFilterOp = true;
    const name = unique(`${hint}Item`);
    const slot = declared.push({ kind: "filter-enum", name, variants: [] }) - 1;
    const variants: FilterVariantSpec[] = filters.map(([variant, field, values]) => ({
      variant,
      field,
      valuesType: formOf(values, name + variant),
    }));
    declared[slot] = { kind: "filter-enum", name, variants };
    return { kind: "vec", inner: { kind: "named", name } };
  }

  function formOf(schema: unknown, hint: string, rootDefinition?: string): BloodType {
    const object = isJsonObject(schema) ? schema : {};
    if (!isStruct(object) && bloodVariants(object) === undefined) return inlineForm(schema, hint, rootDefinition);
    const name = unique(hint);
    declare(name, schema, rootDefinition);
    return { kind: "named", name };
  }

  for (const schema of schemas) {
    if (schema.tag !== undefined) continue;
    declare(schema.name, schema.definition === undefined ? schema.schema : definitions[schema.definition]);
  }

  const { sets, nameOf } = failureSets(declarations, unique);
  for (const { name, failures } of sets) {
    const variants: FailureVariantSpec[] = [];
    for (const [tag, schemaName] of failures) {
      const schema = schemaOf.get(schemaName) ?? {};
      const variant = words(tag);
      const ref = referenced(schema);
      const definition = ref === undefined ? undefined : definitions[ref];
      if (ref !== undefined && definition !== undefined && objectShape(definition) !== undefined) {
        variants.push({ variant, tag, kind: "ref", refName: ref });
      } else if (ref === undefined && objectShape(schema) !== undefined) {
        variants.push({ variant, tag, kind: "inline", fields: fieldsOf(name + variant, schema, true) });
      } else {
        variants.push({ variant, tag, kind: "raw" });
      }
    }
    declared.push({ kind: "failure-enum", name, variants });
  }

  const traits = computeTraits(declared);
  const blocks: string[] = [];

  const constLines: string[] = [];
  const usedConsts = new Set<string>();
  const uniqueConst = (base: string): string => {
    let candidate = base;
    let index = 2;
    while (usedConsts.has(candidate)) {
      candidate = `${base}_${index}`;
      index += 1;
    }
    usedConsts.add(candidate);
    return candidate;
  };
  if (scoped.scopes !== undefined) {
    for (const scope of scoped.scopes) {
      constLines.push(`pub const ${uniqueConst(`SCOPE_${upperSnakeCase(scope)}`)}: str = ${bloodString(scope)}`);
    }
  }
  for (const declaration of declarations) {
    const prefix = declaration.member === "capability" ? "CAP" : "EVENT";
    constLines.push(`pub const ${uniqueConst(`${prefix}_${upperSnakeCase(declaration.id)}`)}: str = ${bloodString(declaration.id)}`);
  }
  if (constLines.length > 0) {
    blocks.push(constLines.join("\n"));
  }

  if (needsFilterOp) {
    blocks.push([
      "@derive(std.Eq, std.Show, Copy)",
      "pub enum FilterOp {",
      "    Eq,",
      "    Ne,",
      "}",
      "",
      "pub fn FilterOp.as_str(v: FilterOp) -> str {",
      "    match v {",
      '        .Eq => "=",',
      '        .Ne => "!=",',
      "    }",
      "}",
      "",
      "pub fn FilterOp.from_str(s: str) -> Option<FilterOp> {",
      '    if s == "=" { return .Some(FilterOp.Eq) }',
      '    if s == "!=" { return .Some(FilterOp.Ne) }',
      "    .None",
      "}",
    ].join("\n"));
  }

  for (const decl of declared) {
    blocks.push(renderDeclaredType(decl, traits));
  }

  const fnName = uniqueNames(["build_catalog", "build_app", "catalog_json", "declared_scopes"]);
  const helperBlocks: string[] = [];
  for (const declaration of declarations) {
    const { id, members } = declaration;
    const base = snakeCase(id);
    const member = (key: string) => members.find(([each]) => each === key)?.[1];
    const input = member("input");
    if (input !== undefined) {
      const decName = bloodIdent(fnName(`${base}_decode_input`));
      const encName = bloodIdent(fnName(`${base}_encode_input`));
      helperBlocks.push(
        `pub fn ${decName}(v: std.json.Value) -> Result<${input}, str> {\n    ${input}.from_json(v)\n}`,
        `pub fn ${encName}(v: ${input}) -> std.json.Value {\n    ${input}.to_json(v)\n}`,
      );
    }
    if (declaration.member === "capability") {
      const output = member("output");
      if (output !== undefined) {
        const encName = bloodIdent(fnName(`${base}_encode_output`));
        const decName = bloodIdent(fnName(`${base}_decode_output`));
        helperBlocks.push(
          `pub fn ${encName}(v: ${output}) -> std.json.Value {\n    ${output}.to_json(v)\n}`,
          `pub fn ${decName}(v: std.json.Value) -> Result<${output}, str> {\n    ${output}.from_json(v)\n}`,
        );
      }
      const failType = nameOf.get(id);
      if (failType !== undefined) {
        const encName = bloodIdent(fnName(`${base}_encode_failure`));
        const decName = bloodIdent(fnName(`${base}_decode_failure`));
        helperBlocks.push(
          `pub fn ${encName}(v: ${failType}) -> std.json.Value {\n    ${failType}.to_json(v)\n}`,
          `pub fn ${decName}(v: std.json.Value) -> Result<${failType}, str> {\n    ${failType}.from_json(v)\n}`,
        );
      }
      const state = member("state");
      if (state !== undefined) {
        const encName = bloodIdent(fnName(`${base}_encode_state`));
        const decName = bloodIdent(fnName(`${base}_decode_state`));
        helperBlocks.push(
          `pub fn ${encName}(v: ${state}) -> std.json.Value {\n    ${state}.to_json(v)\n}`,
          `pub fn ${decName}(v: std.json.Value) -> Result<${state}, str> {\n    ${state}.from_json(v)\n}`,
        );
      }
    } else {
      const payload = member("payload");
      if (payload !== undefined) {
        const encName = bloodIdent(fnName(`${base}_encode_payload`));
        const decName = bloodIdent(fnName(`${base}_decode_payload`));
        helperBlocks.push(
          `pub fn ${encName}(v: ${payload}) -> std.json.Value {\n    ${payload}.to_json(v)\n}`,
          `pub fn ${decName}(v: std.json.Value) -> Result<${payload}, str> {\n    ${payload}.from_json(v)\n}`,
        );
      }
    }
  }
  blocks.push(...helperBlocks);

  const schemaHelperName = uniqueNames(["build_catalog", "build_app", "catalog_json", "declared_scopes"]);
  const uses = Map.groupBy(catalogSchemas(scoped), ([, , schema]) => JSON.stringify(schema));
  const sharedSchemaBlocks: string[] = [];
  const shared = schemaExpressions(schemaHelperName, (name, schema) => {
    sharedSchemaBlocks.push(`priv fn ${name}() -> std.json.Value {\n    ${jsonLiteral(schema, "    ")}\n}`);
  });
  const schemaExpr = (schema: JsonObject, indent: string) =>
    (uses.get(JSON.stringify(schema))?.length ?? 0) > 1 ? shared(schema) : jsonLiteral(schema, indent);

  const catLines: string[] = [];
  const titleExpr = typeof application.title === "string" ? `.Some(${bloodString(application.title)})` : ".None";
  const descExpr = typeof application.description === "string" ? `.Some(${bloodString(application.description)})` : ".None";
  catLines.push(`    let c = acidcat.catalog.Catalog.new(${titleExpr}, ${descExpr})`);

  if (scoped.scopes !== undefined) {
    catLines.push(`    c.scopes([${scoped.scopes.map(bloodString).join(", ")}])`);
  }

  for (const [target, value] of Object.entries(scoped.targets)) {
    const { surfaces, description, options: targetOptions, ...extra } = value;
    const unknown = Object.keys(extra)[0];
    if (unknown !== undefined) throw new GenerateError(`target ${target}: acid-cat generate blood cannot write the member ${unknown}`);
    const fields: string[] = [
      `        surfaces: [${surfaces.map(bloodString).join(", ")}],`,
    ];
    if (typeof description === "string") {
      fields.push(`        description: .Some(${bloodString(description)}),`);
    }
    if (targetOptions !== undefined) {
      fields.push(`        options: .Some(${jsonLiteral(targetOptions, "        ")}),`);
    }
    catLines.push(`    c.target(${bloodString(target)}, acidcat.catalog.Target {\n${fields.join("\n")}\n    })`);
  }

  for (const [name, schema] of Object.entries(definitions)) {
    catLines.push(`    let _ = c.def_type(${bloodString(name)}, ${jsonLiteral(schema, "    ")})`);
  }

  for (const declaration of declarations) {
    const { id, metadata, members } = declaration;
    for (const key of Object.keys(metadata)) {
      if (!CAPABILITY_METADATA_MEMBERS.has(key)) throw new GenerateError(`${id}: acid-cat generate blood cannot write the member ${key}`);
    }
    const member = (key: string) => members.find(([each]) => each === key)?.[1];
    const memberSchema = (key: string) => schemaOf.get(member(key) ?? "") ?? {};
    const fields: string[] = [
      `        description: ${bloodString(String(metadata.description))},`,
    ];
    if (Array.isArray(metadata.audience) && metadata.audience.length > 0) {
      fields.push(`        audience: [${metadata.audience.map((t) => bloodString(String(t))).join(", ")}],`);
    }
    if (metadata.access !== undefined) {
      fields.push(`        access: .Some(${accessLiteral(metadata.access, "        ", id)}),`);
    }
    if (member("input") !== undefined) {
      fields.push(`        input: .Some(${schemaExpr(memberSchema("input"), "        ")}),`);
    }
    if (declaration.member === "capability") {
      if (member("output") !== undefined) {
        fields.push(`        output: .Some(${schemaExpr(memberSchema("output"), "        ")}),`);
      }
      if (metadata.views !== undefined) {
        if (!isOutputViews(metadata.views)) throw new GenerateError(`${id}: invalid output views`);
        const entries = Object.entries(metadata.views).map(
          ([vname, view]) =>
            `            (${bloodString(vname)}, acidcat.catalog.OutputView { select: ${bloodString(view.select)}, content_media_type: ${bloodString(view.contentMediaType)} }),`,
        );
        fields.push(`        views: .Some(acidcat.catalog.view_map([\n${entries.join("\n")}\n        ])),`);
      }
      if (declaration.failures.length > 0) {
        const entries = declaration.failures.map(
          ([tag, schemaName]) => `            (${bloodString(tag)}, ${schemaExpr(schemaOf.get(schemaName) ?? {}, "            ")}),`,
        );
        fields.push(`        failures: acidcat.catalog.schema_map([\n${entries.join("\n")}\n        ]),`);
      }
      if (metadata.readOnly === true) {
        fields.push("        read_only: true,");
      }
      if (typeof metadata.destructive === "boolean") {
        fields.push(`        destructive: .Some(${metadata.destructive ? "true" : "false"}),`);
      }
      if (typeof metadata.idempotent === "boolean") {
        fields.push(`        idempotent: .Some(${metadata.idempotent ? "true" : "false"}),`);
      }
      if (member("state") !== undefined) {
        fields.push(`        state: .Some(${schemaExpr(memberSchema("state"), "        ")}),`);
      }
      if (isJsonObject(metadata.inputPropertyAudience)) {
        const entries = Object.entries(metadata.inputPropertyAudience).flatMap(([field, targets]) =>
          Array.isArray(targets)
            ? [`            (${bloodString(field)}, [${targets.map((t) => bloodString(String(t))).join(", ")}]),`]
            : [],
        );
        if (entries.length > 0) {
          fields.push(`        input_property_audience: acidcat.catalog.audience_map([\n${entries.join("\n")}\n        ]),`);
        }
      }
      catLines.push(`    c.capability(${bloodString(id)}, acidcat.catalog.Capability {\n${fields.join("\n")}\n    })`);
    } else {
      if (member("payload") !== undefined) {
        fields.push(`        payload: .Some(${schemaExpr(memberSchema("payload"), "        ")}),`);
      }
      catLines.push(`    c.event(${bloodString(id)}, acidcat.catalog.Event {\n${fields.join("\n")}\n    })`);
    }
  }

  catLines.push("    c");

  blocks.push(...sharedSchemaBlocks);
  if (scoped.scopes !== undefined) {
    blocks.push(`pub fn declared_scopes() -> Vec<str> {\n    [${scoped.scopes.map(bloodString).join(", ")}]\n}`);
  }
  blocks.push(`pub fn build_catalog() -> acidcat.catalog.Catalog {\n${catLines.join("\n")}\n}`);
  blocks.push(
    "pub fn build_app(opts: acidcat.core.AppBuildOptions) -> Result<acidcat.core.App, str> {\n    acidcat.core.App.from_catalog(build_catalog(), opts)\n}",
  );
  blocks.push(
    "pub fn catalog_json() -> str {\n    try {\n        build_catalog().render()?\n    } catch {\n        acidcat.catalog.CatalogError { problems } => acidcat.catalog.CatalogError { problems }.format(),\n    }\n}",
  );

  const header = `// Generated by acid-cat generate blood. Do not edit.\n\nnamespace ${ns}`;
  return `${header}\n\n${blocks.join("\n\n")}\n`;
}
