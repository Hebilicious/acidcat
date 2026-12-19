import { createHash } from "node:crypto";

import { isJsonObject } from "@acid-cat/spec-ts";
import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";

import { GenerateError, scopeCatalog, uniqueNames, upperFirst, words } from "./model.ts";
import type { GenerateOptions } from "./model.ts";
import { filterSchemas, isPlain, mapValueSchema, nullableInner, objectShape, referencedName, typeName, variantsOf } from "./schema-shape.ts";

export interface CapnpLockedField {
  readonly ordinal: number;
  readonly type: string;
  readonly removed?: true;
}

export interface CapnpLockedEnumerant {
  readonly ordinal: number;
  readonly removed?: true;
}

export interface CapnpLockedMethod {
  readonly ordinal: number;
  readonly signature: string;
  readonly removed?: true;
}

export interface CapnpLockedStruct {
  readonly id: string;
  readonly kind: "struct" | "union";
  readonly nextOrdinal: number;
  readonly fields: { readonly [name: string]: CapnpLockedField };
}

export interface CapnpLockedEnum {
  readonly id: string;
  readonly kind: "enum";
  readonly nextOrdinal: number;
  readonly enumerants: { readonly [name: string]: CapnpLockedEnumerant };
}

export interface CapnpLockedInterface {
  readonly id: string;
  readonly kind: "interface";
  readonly nextOrdinal: number;
  readonly methods: { readonly [name: string]: CapnpLockedMethod };
}

export type CapnpLockedType = CapnpLockedStruct | CapnpLockedEnum | CapnpLockedInterface;

export interface CapnpLockfile {
  readonly version: 1;
  readonly fileId: string;
  readonly types: { readonly [name: string]: CapnpLockedType };
}

export interface GenerateCapnpOptions extends GenerateOptions {
  readonly lockfile?: CapnpLockfile | undefined;
  readonly acidcatImport?: string | undefined;
  readonly messagesOnly?: boolean | undefined;
}

export interface CapnpCapabilityBinding {
  readonly id: string;
  readonly input?: string | undefined;
  readonly result: string;
  readonly audience: readonly string[];
}

export interface GenerateCapnpResult {
  readonly schema: string;
  readonly declarations: readonly DeclSpec[];
  readonly capabilities: readonly CapnpCapabilityBinding[];
  readonly targets: readonly string[];
  readonly messagesOnly: boolean;
  readonly lockfile: CapnpLockfile;
  readonly lockfileText: string;
}

const CAPNP_KEYWORDS: ReadonlySet<string> = new Set([
  "annotation", "anyPointer", "as", "bool", "const", "data", "deprecated", "dollar", "embed",
  "enum", "extends", "false", "fixed", "float32", "float64", "from", "group", "import", "in",
  "int8", "int16", "int32", "int64", "interface", "list", "namespace", "null", "of", "on",
  "stream", "struct", "text", "true", "uint8", "uint16", "uint32", "uint64", "union", "using",
  "void", "with",
]);

const RESERVED_TOP_LEVEL = [
  "AcidCat",
  "AcidCatCallFailureKind",
  "AcidCatCallFailure",
  "AcidCatAvailability",
  "AcidCatSubscriptionEnd",
  "AcidCatSubscriptionHandle",
  "AcidCatSubscribeResult",
  "AcidCatJsonValue",
  "AcidCatJsonEntry",
];

function deterministicId(seed: string): string {
  const digest = createHash("sha256").update(seed).digest();
  const value = digest.readBigUInt64BE(0) | 0x8000000000000000n;
  return `0x${value.toString(16).padStart(16, "0")}`;
}

function capnpPascal(raw: string, fallback = "Item"): string {
  const cleaned = words(raw).replaceAll(/[^A-Za-z0-9]/gu, "");
  if (cleaned.length === 0) return fallback;
  if (/^[0-9]/u.test(cleaned)) return `${fallback}${cleaned}`;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function capnpCamel(raw: string, fallback = "field"): string {
  if (raw === "=") return "eq";
  if (raw === "!=") return "neq";
  const prefix = raw.startsWith("-") ? "neg" : "";
  const pascal = capnpPascal(prefix ? `${prefix} ${raw.slice(1)}` : raw, upperFirst(fallback));
  let candidate = pascal.charAt(0).toLowerCase() + pascal.slice(1);
  if (!/^[a-z]/u.test(candidate)) candidate = `${fallback}${pascal}`;
  if (CAPNP_KEYWORDS.has(candidate)) candidate = `${candidate}Value`;
  return candidate;
}

function isHexCapnpId(value: unknown): value is string {
  return typeof value === "string" && /^0x[89a-f][0-9a-f]{15}$/u.test(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function parseCapnpLockfile(text: string, source = "lockfile"): CapnpLockfile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new GenerateError(`${source}: invalid JSON in Cap'n Proto lockfile: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isJsonObject(parsed) || parsed.version !== 1 || !isHexCapnpId(parsed.fileId) || !isJsonObject(parsed.types)) {
    throw new GenerateError(`${source}: invalid Cap'n Proto lockfile format (expected version 1, hex fileId, and types)`);
  }
  const types: Record<string, CapnpLockedType> = {};
  for (const [name, entry] of Object.entries(parsed.types)) {
    if (!isJsonObject(entry) || !isHexCapnpId(entry.id) || !isNonNegativeInt(entry.nextOrdinal)) {
      throw new GenerateError(`${source}: invalid lockfile entry for type ${name}`);
    }
    if (entry.kind === "struct" || entry.kind === "union") {
      if (!isJsonObject(entry.fields)) throw new GenerateError(`${source}: invalid fields for ${name}`);
      const fields: Record<string, CapnpLockedField> = {};
      for (const [fieldName, fieldEntry] of Object.entries(entry.fields)) {
        if (!isJsonObject(fieldEntry) || !isNonNegativeInt(fieldEntry.ordinal) || typeof fieldEntry.type !== "string") {
          throw new GenerateError(`${source}: invalid field ${name}.${fieldName} in lockfile`);
        }
        fields[fieldName] = {
          ordinal: fieldEntry.ordinal,
          type: fieldEntry.type,
          ...(fieldEntry.removed === true ? { removed: true as const } : {}),
        };
      }
      types[name] = { id: entry.id, kind: entry.kind, nextOrdinal: entry.nextOrdinal, fields };
    } else if (entry.kind === "enum") {
      if (!isJsonObject(entry.enumerants)) throw new GenerateError(`${source}: invalid enumerants for ${name}`);
      const enumerants: Record<string, CapnpLockedEnumerant> = {};
      for (const [variantName, variantEntry] of Object.entries(entry.enumerants)) {
        if (!isJsonObject(variantEntry) || !isNonNegativeInt(variantEntry.ordinal)) {
          throw new GenerateError(`${source}: invalid enumerant ${name}.${variantName} in lockfile`);
        }
        enumerants[variantName] = {
          ordinal: variantEntry.ordinal,
          ...(variantEntry.removed === true ? { removed: true as const } : {}),
        };
      }
      types[name] = { id: entry.id, kind: "enum", nextOrdinal: entry.nextOrdinal, enumerants };
    } else if (entry.kind === "interface") {
      if (!isJsonObject(entry.methods)) throw new GenerateError(`${source}: invalid methods for ${name}`);
      const methods: Record<string, CapnpLockedMethod> = {};
      for (const [methodName, methodEntry] of Object.entries(entry.methods)) {
        if (!isJsonObject(methodEntry) || !isNonNegativeInt(methodEntry.ordinal) || typeof methodEntry.signature !== "string") {
          throw new GenerateError(`${source}: invalid method ${name}.${methodName} in lockfile`);
        }
        methods[methodName] = {
          ordinal: methodEntry.ordinal,
          signature: methodEntry.signature,
          ...(methodEntry.removed === true ? { removed: true as const } : {}),
        };
      }
      types[name] = { id: entry.id, kind: "interface", nextOrdinal: entry.nextOrdinal, methods };
    } else {
      throw new GenerateError(`${source}: unknown type kind for ${name}`);
    }
  }
  return { version: 1, fileId: parsed.fileId, types };
}

interface StructFieldSpec {
  readonly extra?: boolean;
  readonly key?: string;
  readonly presence?: string;
  readonly optional?: boolean;
  readonly nullable?: boolean;
  readonly name: string;
  readonly type: string;
}

interface InterfaceMethodSpec {
  readonly name: string;
  readonly params: string;
  readonly result: string;
  readonly stream?: true;
  readonly binding?: {
    readonly id: string;
    readonly kind: "call" | "invoke" | "state" | "event" | "batch";
    readonly input?: string | undefined;
    readonly result: string;
    readonly iface?: string;
  };
}

type DeclSpec =
  | { readonly kind: "struct" | "union"; readonly name: string; readonly fields: readonly StructFieldSpec[]; readonly mode?: string }
  | { readonly kind: "enum"; readonly name: string; readonly enumerants: readonly string[]; readonly values: readonly string[] }
  | { readonly kind: "interface"; readonly name: string; readonly methods: readonly InterfaceMethodSpec[]; readonly target?: string };

function serializeLockfile(lockfile: CapnpLockfile): string {
  const sortedTypes: Record<string, CapnpLockedType> = {};
  for (const name of Object.keys(lockfile.types).sort()) {
    const entry = lockfile.types[name];
    if (entry === undefined) continue;
    if (entry.kind === "struct" || entry.kind === "union") {
      const fields: Record<string, CapnpLockedField> = {};
      for (const fieldName of Object.keys(entry.fields).sort()) {
        const field = entry.fields[fieldName];
        if (field !== undefined) fields[fieldName] = field;
      }
      sortedTypes[name] = { id: entry.id, kind: entry.kind, nextOrdinal: entry.nextOrdinal, fields };
    } else if (entry.kind === "enum") {
      const enumerants: Record<string, CapnpLockedEnumerant> = {};
      for (const variantName of Object.keys(entry.enumerants).sort()) {
        const variant = entry.enumerants[variantName];
        if (variant !== undefined) enumerants[variantName] = variant;
      }
      sortedTypes[name] = { id: entry.id, kind: "enum", nextOrdinal: entry.nextOrdinal, enumerants };
    } else if (entry.kind === "interface") {
      const methods: Record<string, CapnpLockedMethod> = {};
      for (const methodName of Object.keys(entry.methods).sort()) {
        const method = entry.methods[methodName];
        if (method !== undefined) methods[methodName] = method;
      }
      sortedTypes[name] = { id: entry.id, kind: "interface", nextOrdinal: entry.nextOrdinal, methods };
    }
  }
  return `${JSON.stringify({ version: 1, fileId: lockfile.fileId, types: sortedTypes }, null, 2)}\n`;
}

function protocolRefs(acidcatImport: string | undefined) {
  const prefix = acidcatImport === undefined ? "AcidCat" : "AcidCat.";
  return {
    callFailureKind: `${prefix}CallFailureKind`,
    callFailure: `${prefix}CallFailure`,
    availability: `${prefix}Availability`,
    subscriptionEnd: `${prefix}SubscriptionEnd`,
    subscriptionHandle: `${prefix}SubscriptionHandle`,
    subscribeResult: `${prefix}SubscribeResult`,
    jsonValue: `${prefix}JsonValue`,
    jsonEntry: `${prefix}JsonEntry`,
  };
}

export const jsonTypes = [
  {
    name: "AcidCatJsonValue", kind: "union", mode: "json",
    fields: [
      { name: "isNull", type: "Void" },
      { name: "boolean", type: "Bool" },
      { name: "number", type: "Float64" },
      { name: "text", type: "Text" },
      { name: "array", type: "List(AcidCatJsonValue)" },
      { name: "object", type: "List(AcidCatJsonEntry)" },
    ],
  },
  {
    name: "AcidCatJsonEntry", kind: "struct",
    fields: [{ name: "key", type: "Text" }, { name: "value", type: "AcidCatJsonValue" }],
  },
] satisfies DeclSpec[];

function inlineProtocolLines(messagesOnly: boolean): readonly string[] {
  return [
    "enum AcidCatCallFailureKind {",
    "  cancelled @0;",
    "  unknownCapability @1;",
    "  unavailable @2;",
    "  invalidInput @3;",
    "  unauthenticated @4;",
    "  forbidden @5;",
    "  rateLimited @6;",
    "  internal @7;",
    "}",
    "",
    "struct AcidCatCallFailure {",
    "  kind @0 :AcidCatCallFailureKind;",
    "  message @1 :Text;",
    "  hasRetryAfterSeconds @2 :Bool;",
    "  retryAfterSeconds @3 :UInt64;",
    "}",
    "",
    "struct AcidCatAvailability {",
    "  available @0 :Bool;",
    "  reason @1 :Text;",
    "}",
    "",
    "struct AcidCatSubscriptionEnd {",
    "  union {",
    "    complete @0 :Void;",
    "    callFailure @1 :AcidCatCallFailure;",
    "  }",
    "}",
    "",
    ...(messagesOnly
      ? []
      : [
          "interface AcidCatSubscriptionHandle {",
          "  cancel @0 () -> ();",
          "}",
          "",
          "struct AcidCatSubscribeResult {",
          "  union {",
          "    handle @0 :AcidCatSubscriptionHandle;",
          "    callFailure @1 :AcidCatCallFailure;",
          "  }",
          "}",
          "",
        ]),
    ...jsonTypes.flatMap(({ name, kind, fields }) => [
      `struct ${name} {`,
      ...(kind === "union" ? ["  union {"] : []),
      ...fields.map((field, ordinal) => `${kind === "union" ? "    " : "  "}${field.name} @${ordinal} :${field.type};`),
      ...(kind === "union" ? ["  }"] : []),
      "}",
      "",
    ]).slice(0, -1),
  ];
}

function isStringEnumValues(schema: JsonObject): readonly string[] | undefined {
  if (!Array.isArray(schema.enum) || schema.enum.length === 0) return undefined;
  if (schema.type !== undefined && schema.type !== "string") return undefined;
  if (!schema.enum.every((item): item is string => typeof item === "string")) return undefined;
  return schema.enum;
}

function branchLabel(branch: JsonObject, index: number, definitionNames: ReadonlySet<string>): string {
  if (typeof branch.title === "string" && branch.title.trim().length > 0) return capnpCamel(branch.title, "variant");
  const ref = referencedName(definitionNames, branch);
  if (ref !== undefined) return capnpCamel(ref, "variant");
  if (isJsonObject(branch.properties)) {
    const fieldProp = branch.properties.field;
    if (isJsonObject(fieldProp) && typeof fieldProp.const === "string") return capnpCamel(fieldProp.const, "field");
    const tagProp = branch.properties._tag;
    if (isJsonObject(tagProp) && typeof tagProp.const === "string") return capnpCamel(tagProp.const, "tag");
  }
  const enumValues = isStringEnumValues(branch);
  if (enumValues !== undefined) return "special";
  const t = typeName(branch);
  if (t === "string") return "text";
  if (t === "number") return "number";
  if (t === "integer") return "integer";
  if (t === "boolean") return "boolean";
  if (t === "null") return "isNull";
  if (t === "array") return "array";
  if (t === "object") return "object";
  return `variant${index}`;
}

export function generateCapnp(catalogInput: CatalogDocument, options?: GenerateCapnpOptions): GenerateCapnpResult {
  const messagesOnly = options?.messagesOnly === true;
  if (messagesOnly && options?.acidcatImport !== undefined) {
    throw new GenerateError("--messages-only cannot be combined with --acidcat-import because schemas/acidcat.capnp declares RPC interfaces.");
  }
  const catalog = scopeCatalog(catalogInput, options);
  const previousLock = options?.lockfile;
  const proto = protocolRefs(options?.acidcatImport);
  const definitions = catalog.$defs ?? {};
  const definitionNames = new Set(Object.keys(definitions));
  const uniqueType = uniqueNames(RESERVED_TOP_LEVEL);
  const defTypeNames = new Map<string, string>();
  for (const name of Object.keys(definitions).sort()) {
    const capnpName = uniqueType(capnpPascal(name, "Type"));
    defTypeNames.set(name, capnpName);
  }

  const declarations: DeclSpec[] = [];
  const emittedTypes = new Set<string>();
  const enumTypes = new Set<string>();
  const optionalBoxCache = new Map<string, string>();

  for (const name of Object.keys(definitions).sort()) {
    const schema = definitions[name];
    const capnpName = defTypeNames.get(name);
    if (schema === undefined || capnpName === undefined) continue;
    if (variantsOf(schema) !== undefined || isStringEnumValues(schema) !== undefined) {
      enumTypes.add(capnpName);
    }
  }

  const CAPNP_SCALAR_TYPES = new Set([
    "Void",
    "Bool",
    "Int8",
    "Int16",
    "Int32",
    "Int64",
    "UInt8",
    "UInt16",
    "UInt32",
    "UInt64",
    "Float32",
    "Float64",
  ]);

  const isCapnpScalarType = (typeName: string): boolean => CAPNP_SCALAR_TYPES.has(typeName) || enumTypes.has(typeName);

  const registerDecl = (decl: DeclSpec): void => {
    if (messagesOnly && decl.kind === "interface") return;
    if (emittedTypes.has(decl.name)) return;
    emittedTypes.add(decl.name);
    if (decl.kind === "enum") enumTypes.add(decl.name);
    declarations.push(decl);
  };

  const optionalBoxType = (innerType: string): string => {
    const existing = optionalBoxCache.get(innerType);
    if (existing !== undefined) return existing;
    const boxName = uniqueType(`Optional${capnpPascal(innerType.replaceAll(/[^A-Za-z0-9]/gu, " "), "Value")}`);
    optionalBoxCache.set(innerType, boxName);
    registerDecl({
      kind: "union",
      name: boxName,
      mode: "optional",
      fields: [
        { name: "none", type: "Void" },
        { name: "some", type: innerType },
      ],
    });
    return boxName;
  };

  const emitStructFields = (
    ownerName: string,
    properties: JsonObject,
    requiredSet: ReadonlySet<string>,
    extraAdditional?: JsonObject,
  ): StructFieldSpec[] => {
    const fields: StructFieldSpec[] = [];
    const usedFieldNames = uniqueNames([]);
    for (const propName of Object.keys(properties).sort()) {
      const rawProp = properties[propName];
      const propSchema = isJsonObject(rawProp) ? rawProp : {};
      const nullable = nullableInner(propSchema);
      const isOptional = !requiredSet.has(propName) || nullable !== undefined;
      const effectiveSchema = nullable ?? propSchema;
      const fieldName = usedFieldNames(capnpCamel(propName, "field"));
      const fieldType = resolveType(effectiveSchema, `${ownerName}${capnpPascal(propName, "Field")}`, true);
      const presence = isOptional && isCapnpScalarType(fieldType) ? usedFieldNames(`has${upperFirst(fieldName)}`) : undefined;
      fields.push({
        name: fieldName, type: fieldType, key: propName,
        ...(presence === undefined ? {} : { presence }),
        ...(requiredSet.has(propName) ? {} : { optional: true }),
        ...(nullable === undefined ? {} : { nullable: true }),
      });
      if (presence !== undefined) {
        fields.push({ name: presence, type: "Bool" });
      }
    }
    if (extraAdditional !== undefined) {
      const entryName = uniqueType(`${ownerName}ExtraEntry`);
      const valType = resolveType(extraAdditional, `${ownerName}ExtraValue`, false);
      registerDecl({
        kind: "struct",
        name: entryName,
        fields: [
          { name: "key", type: "Text" },
          { name: "value", type: valType },
        ],
      });
      const extraField = usedFieldNames("extra");
      fields.push({ name: extraField, extra: true, type: `List(${entryName})` });
    }
    return fields;
  };

  const resolveType = (schema: JsonObject, hintName: string, allowVoid: boolean): string => {
    const ref = referencedName(definitionNames, schema);
    if (ref !== undefined) {
      const target = defTypeNames.get(ref);
      if (target !== undefined) return target;
    }

    const nullable = nullableInner(schema);
    if (nullable !== undefined) {
      const inner = resolveType(nullable, `${hintName}Value`, false);
      return optionalBoxType(inner);
    }

    const filterBranches = filterSchemas(schema, []);
    if (filterBranches !== undefined) {
      const filterStruct = uniqueType(`${hintName}Filter`);
      const fields: StructFieldSpec[] = [];
      const usedArms = uniqueNames([]);
      const opEnum = uniqueType(`${filterStruct}Op`);
      registerDecl({ kind: "enum", name: opEnum, enumerants: ["eq", "neq"], values: ["=", "!="] });
      for (const [variant, field, valuesSchema] of filterBranches) {
        const itemSchema = isJsonObject(valuesSchema) ? valuesSchema : {};
        const itemType = resolveType(itemSchema, `${filterStruct}${variant}Item`, false);
        const branchStruct = uniqueType(`${filterStruct}${variant}`);
        registerDecl({
          kind: "struct",
          name: branchStruct,
          fields: [
            { name: "op", type: opEnum },
            { name: "values", type: `List(${itemType})` },
          ],
        });
        fields.push({ name: usedArms(capnpCamel(variant, "field")), type: branchStruct, key: field });
      }
      if (fields.length === 1) {
        fields.push({ name: usedArms("other"), type: proto.jsonValue });
      }
      registerDecl({ kind: "union", name: filterStruct, mode: "filter", fields });
      return `List(${filterStruct})`;
    }

    const variants = variantsOf(schema);
    if (variants !== undefined) {
      const enumName = uniqueType(capnpPascal(hintName, "Enum"));
      const usedEnum = uniqueNames([]);
      registerDecl({
        kind: "enum",
        name: enumName,
        values: variants.map(([, value]) => value), enumerants: variants.map(([, value]) => usedEnum(capnpCamel(value, "v"))),
      });
      return enumName;
    }

    const rawEnum = isStringEnumValues(schema);
    if (rawEnum !== undefined) {
      const enumName = uniqueType(capnpPascal(hintName, "Enum"));
      const usedEnum = uniqueNames([]);
      registerDecl({
        kind: "enum",
        name: enumName,
        values: rawEnum, enumerants: rawEnum.map((value) => usedEnum(capnpCamel(value, "v"))),
      });
      return enumName;
    }

    const mapVal = mapValueSchema(schema);
    if (mapVal !== undefined) {
      const mapName = uniqueType(capnpPascal(hintName, "Map"));
      const entryName = uniqueType(`${mapName}Entry`);
      const valType = resolveType(mapVal, `${mapName}Value`, false);
      registerDecl({
        kind: "struct",
        name: entryName,
        fields: [
          { name: "key", type: "Text" },
          { name: "value", type: valType },
        ],
      });
      registerDecl({
        kind: "struct",
        name: mapName,
        mode: "map",
        fields: [{ name: "entries", type: `List(${entryName})` }],
      });
      return mapName;
    }

    const shape = objectShape(schema);
    if (shape !== undefined) {
      const hasProps = Object.keys(shape.properties).length > 0;
      if (!hasProps && !Object.hasOwn(schema, "properties")) {
        return `List(${proto.jsonEntry})`;
      }
      const structName = uniqueType(capnpPascal(hintName, "Object"));
      const requiredSet = new Set(shape.required.filter((entry): entry is string => typeof entry === "string"));
      const fields = emitStructFields(structName, shape.properties, requiredSet);
      registerDecl({ kind: "struct", name: structName, fields });
      return structName;
    }

    if (typeName(schema) === "object" && isJsonObject(schema.properties) && isPlain(schema)) {
      const structName = uniqueType(capnpPascal(hintName, "Object"));
      const requiredSet = new Set(Array.isArray(schema.required) ? schema.required.filter((entry): entry is string => typeof entry === "string") : []);
      const extra = isJsonObject(schema.additionalProperties) ? schema.additionalProperties : undefined;
      const fields = emitStructFields(structName, schema.properties, requiredSet, extra);
      registerDecl({ kind: "struct", name: structName, fields });
      return structName;
    }

    if (typeName(schema) === "object" && isJsonObject(schema.properties)) {
      return proto.jsonValue;
    }

    if (typeName(schema) === "array") {
      const items = isJsonObject(schema.items) ? schema.items : {};
      const itemType = resolveType(items, `${hintName}Item`, false);
      return `List(${itemType})`;
    }

    const unionBranches = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : undefined;
    if (unionBranches !== undefined && unionBranches.length > 0) {
      const objectBranches = unionBranches.filter(isJsonObject);
      if (objectBranches.length === 1 && objectBranches[0] !== undefined) {
        return resolveType(objectBranches[0], hintName, allowVoid);
      }
      if (objectBranches.length >= 2) {
        const unionName = uniqueType(capnpPascal(hintName, "Union"));
        const usedArms = uniqueNames([]);
        const fields: StructFieldSpec[] = [];
        for (let i = 0; i < objectBranches.length; i++) {
          const branch = objectBranches[i];
          if (branch === undefined) continue;
          const armName = usedArms(branchLabel(branch, i, definitionNames));
          const armType = resolveType(branch, `${unionName}${capnpPascal(armName, "Variant")}`, true);
          fields.push({ name: armName, type: armType });
        }
        registerDecl({ kind: "union", name: unionName, mode: "union", fields });
        return unionName;
      }
    }

    if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
      const mergedProps: Record<string, unknown> = {};
      const mergedReq = new Set<string>();
      let allObjects = true;
      for (const part of schema.allOf) {
        if (!isJsonObject(part)) {
          allObjects = false;
          break;
        }
        const refName = referencedName(definitionNames, part);
        const resolved = refName !== undefined ? definitions[refName] : part;
        if (resolved === undefined || !isJsonObject(resolved) || !isJsonObject(resolved.properties)) {
          allObjects = false;
          break;
        }
        for (const [k, v] of Object.entries(resolved.properties)) mergedProps[k] = v;
        if (Array.isArray(resolved.required)) {
          for (const r of resolved.required) if (typeof r === "string") mergedReq.add(r);
        }
      }
      if (allObjects) {
        const structName = uniqueType(capnpPascal(hintName, "Object"));
        const fields = emitStructFields(structName, mergedProps, mergedReq);
        registerDecl({ kind: "struct", name: structName, fields });
        return structName;
      }
    }

    if (Object.hasOwn(schema, "const")) {
      const val = schema.const;
      if (typeof val === "string") return "Text";
      if (typeof val === "boolean") return "Bool";
      if (typeof val === "number") return Number.isInteger(val) ? "Int64" : "Float64";
      if (val === null) return allowVoid ? "Void" : proto.jsonValue;
    }

    const t = typeName(schema);
    if (t === "string") return "Text";
    if (t === "boolean") return "Bool";
    if (t === "integer") return "Int64";
    if (t === "number") return "Float64";
    if (t === "null") return allowVoid ? "Void" : proto.jsonValue;

    return proto.jsonValue;
  };

  for (const name of Object.keys(definitions).sort()) {
    const schema = definitions[name];
    const capnpName = defTypeNames.get(name);
    if (schema === undefined || capnpName === undefined) continue;

    const variants = variantsOf(schema);
    if (variants !== undefined) {
      const usedEnum = uniqueNames([]);
      registerDecl({ kind: "enum", name: capnpName, values: variants.map(([, value]) => value), enumerants: variants.map(([, value]) => usedEnum(capnpCamel(value, "v"))) });
      continue;
    }
    const rawEnum = isStringEnumValues(schema);
    if (rawEnum !== undefined) {
      const usedEnum = uniqueNames([]);
      registerDecl({ kind: "enum", name: capnpName, values: rawEnum, enumerants: rawEnum.map((value) => usedEnum(capnpCamel(value, "v"))) });
      continue;
    }
    const mapVal = mapValueSchema(schema);
    if (mapVal !== undefined) {
      const entryName = uniqueType(`${capnpName}Entry`);
      const valType = resolveType(mapVal, `${capnpName}Value`, false);
      registerDecl({
        kind: "struct",
        name: entryName,
        fields: [
          { name: "key", type: "Text" },
          { name: "value", type: valType },
        ],
      });
      registerDecl({ kind: "struct", name: capnpName, mode: "map", fields: [{ name: "entries", type: `List(${entryName})` }] });
      continue;
    }
    const shape = objectShape(schema);
    if (shape !== undefined) {
      const requiredSet = new Set(shape.required.filter((entry): entry is string => typeof entry === "string"));
      const fields =
        Object.keys(shape.properties).length === 0 && !Object.hasOwn(schema, "properties")
          ? [{ name: "entries", type: `List(${proto.jsonEntry})` }]
          : emitStructFields(capnpName, shape.properties, requiredSet);
      registerDecl({ kind: "struct", name: capnpName, fields });
      continue;
    }
    if (typeName(schema) === "object" && isJsonObject(schema.properties) && isPlain(schema)) {
      const requiredSet = new Set(Array.isArray(schema.required) ? schema.required.filter((entry): entry is string => typeof entry === "string") : []);
      const extra = isJsonObject(schema.additionalProperties) ? schema.additionalProperties : undefined;
      const fields = emitStructFields(capnpName, schema.properties, requiredSet, extra);
      registerDecl({ kind: "struct", name: capnpName, fields });
      continue;
    }
    if (typeName(schema) === "object" && isJsonObject(schema.properties)) {
      registerDecl({ kind: "struct", name: capnpName, mode: "wrapper", fields: [{ name: "value", type: proto.jsonValue }] });
      continue;
    }
    const unionBranches = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : undefined;
    if (unionBranches !== undefined && unionBranches.length >= 2) {
      const objectBranches = unionBranches.filter(isJsonObject);
      const usedArms = uniqueNames([]);
      const fields: StructFieldSpec[] = [];
      for (let i = 0; i < objectBranches.length; i++) {
        const branch = objectBranches[i];
        if (branch === undefined) continue;
        const armName = usedArms(branchLabel(branch, i, definitionNames));
        const armType = resolveType(branch, `${capnpName}${capnpPascal(armName, "Variant")}`, true);
        fields.push({ name: armName, type: armType });
      }
      registerDecl({ kind: "union", name: capnpName, mode: "union", fields });
      continue;
    }
    const innerType = resolveType(schema, `${capnpName}Inner`, true);
    registerDecl({ kind: "struct", name: capnpName, mode: "wrapper", fields: [{ name: "value", type: innerType }] });
  }

  interface CapBinding {
    readonly id: string;
    readonly methodName: string;
    readonly inputType: string | undefined;
    readonly outcomeName: string;
    readonly callInterface: string;
    readonly stateResultStruct: string | undefined;
    readonly audience: readonly string[];
  }
  const capBindings: CapBinding[] = [];

  for (const id of Object.keys(catalog.capabilities).sort()) {
    const cap = catalog.capabilities[id];
    if (cap === undefined) continue;
    const base = capnpPascal(id, "Capability");
    const inputType = cap.input === undefined ? undefined : resolveType(cap.input, `${base}Input`, false);
    const outputType = cap.output === undefined ? "Void" : resolveType(cap.output, `${base}Output`, true);

    const failureEntries = Object.entries(cap.failures ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    let failureType: string | undefined;
    if (failureEntries.length > 0) {
      const failureUnionName = uniqueType(`${base}Failure`);
      const usedArms = uniqueNames([]);
      const fields: StructFieldSpec[] = [{ name: usedArms("other"), type: proto.jsonValue }];
      for (const [tag, failSchema] of failureEntries) {
        const armName = usedArms(capnpCamel(tag, "failure"));
        const failType = resolveType(failSchema, `${base}Failure${capnpPascal(tag, "Detail")}`, true);
        fields.push({ name: armName, key: tag, type: failType });
      }
      registerDecl({ kind: "union", name: failureUnionName, mode: "failure", fields });
      failureType = failureUnionName;
    }

    const outcomeName = uniqueType(`${base}Outcome`);
    const outcomeFields: StructFieldSpec[] =
      failureType !== undefined
        ? [
            { name: "value", type: outputType },
            { name: "failure", type: failureType },
            { name: "callFailure", type: proto.callFailure },
          ]
        : [
            { name: "value", type: outputType },
            { name: "callFailure", type: proto.callFailure },
          ];
    registerDecl({ kind: "union", name: outcomeName, fields: outcomeFields });

    const callInterface = uniqueType(`${base}Call`);
    registerDecl({
      kind: "interface",
      name: callInterface,
      methods: [
        { name: "wait", params: "", result: `outcome :${outcomeName}, negative :Bool` },
        { name: "cancel", params: "", result: "" },
      ],
    });

    let stateResultStruct: string | undefined;
    if (cap.state !== undefined) {
      const stateType = resolveType(cap.state, `${base}State`, true);
      stateResultStruct = uniqueType(`${base}StateResult`);
      registerDecl({
        kind: "union",
        name: stateResultStruct,
        fields: [
          { name: "value", type: stateType },
          { name: "callFailure", type: proto.callFailure },
        ],
      });
    }

    capBindings.push({
      id,
      methodName: capnpCamel(id, "call"),
      inputType,
      outcomeName,
      callInterface,
      stateResultStruct,
      audience: cap.audience ?? [],
    });
  }

  interface EventBinding {
    readonly id: string;
    readonly methodName: string;
    readonly inputType: string | undefined;
    readonly occurrenceStruct: string;
    readonly sinkInterface: string;
    readonly audience: readonly string[];
  }
  const eventBindings: EventBinding[] = [];

  for (const id of Object.keys(catalog.events ?? {}).sort()) {
    const ev = catalog.events?.[id];
    if (ev === undefined) continue;
    const base = capnpPascal(id, "Event");
    const inputType = ev.input === undefined ? undefined : resolveType(ev.input, `${base}Input`, false);
    const payloadType = ev.payload === undefined ? `List(${proto.jsonEntry})` : resolveType(ev.payload, `${base}Payload`, false);

    const occurrenceStruct = uniqueType(`${base}Occurrence`);
    registerDecl({
      kind: "struct",
      name: occurrenceStruct,
      fields: [
        { name: "eventId", type: "Text" },
        { name: "timestamp", type: "Text", optional: true },
        { name: "data", type: payloadType },
        { name: "cursor", type: "Text", optional: true },
        { name: "truncated", type: "Bool" },
        { name: "timestampMs", type: "Int64", presence: "hasTimestampMs", optional: true },
        { name: "hasTimestampMs", type: "Bool" },
        { name: "cursorIsEventId", type: "Bool" },
      ],
    });

    const sinkInterface = uniqueType(`${base}Sink`);
    registerDecl({
      kind: "interface",
      name: sinkInterface,
      methods: [
        { name: "occurrence", params: `occurrence :${occurrenceStruct}`, result: "", stream: true },
        { name: "end", params: `result :${proto.subscriptionEnd}`, result: "" },
        { name: "occurrences", params: `items :List(${occurrenceStruct})`, result: "", stream: true },
      ],
    });

    eventBindings.push({
      id,
      methodName: capnpCamel(`subscribe.${id}`, "subscribe"),
      inputType,
      occurrenceStruct,
      sinkInterface,
      audience: ev.audience ?? [],
    });
  }

  for (const targetName of Object.keys(catalog.targets).sort()) {
    const serviceName = uniqueType(`${capnpPascal(targetName, "Target")}Service`);
    const usedMethods = uniqueNames([]);
    const methods: InterfaceMethodSpec[] = [];
    for (const cap of capBindings) {
      if (!cap.audience.includes(targetName)) continue;
      methods.push({
        name: usedMethods(cap.methodName),
        binding: { id: cap.id, kind: "call", input: cap.inputType, result: cap.outcomeName, iface: cap.callInterface },
        params: cap.inputType === undefined ? "" : `input :${cap.inputType}`,
        result: `call :${cap.callInterface}`,
      });
      if (cap.stateResultStruct !== undefined) {
        methods.push({
          name: usedMethods(`${cap.methodName}State`),
          binding: { id: cap.id, kind: "state", result: cap.stateResultStruct },
          params: "",
          result: `result :${cap.stateResultStruct}`,
        });
      }
    }
    for (const ev of eventBindings) {
      if (!ev.audience.includes(targetName)) continue;
      const paramParts = [
        ...(ev.inputType === undefined ? [] : [`input :${ev.inputType}`]),
        "cursor :Text",
        "hasMaxAgeMs :Bool",
        "maxAgeMs :Int64",
        `sink :${ev.sinkInterface}`,
      ];
      methods.push({
        name: usedMethods(ev.methodName),
        binding: { id: ev.id, kind: "event", input: ev.inputType, result: ev.occurrenceStruct, iface: ev.sinkInterface },
        params: paramParts.join(", "),
        result: `result :${proto.subscribeResult}`,
      });
    }
    for (const { name, binding, params, result } of methods.slice()) {
      if (binding?.kind === "call") {
        methods.push({
          name: usedMethods(`${name}Invoke`), params, result: `outcome :${binding.result}, negative :Bool`,
          binding: { id: binding.id, kind: "invoke", input: binding.input, result: binding.result },
        });
      } else if (binding?.kind === "event") {
        methods.push({ name: usedMethods(`${name}Batch`), params, result, binding: { ...binding, kind: "batch" } });
      }
    }
    registerDecl({ kind: "interface", name: serviceName, target: targetName, methods });
  }

  const fileSeed = catalog.title ?? (Object.keys(catalog.targets).sort().join(",") || "acidcat");
  const fileId = previousLock?.fileId ?? deterministicId(`acidcat-capnp-file:${fileSeed}`);
  const nextTypes: Record<string, CapnpLockedType> = {};
  const renderedBlocks: string[] = [];

  for (const decl of declarations) {
    const prev = previousLock?.types[decl.name];
    if (prev !== undefined && prev.kind !== decl.kind) {
      throw new GenerateError(`capnp lockfile conflict in ${decl.name}: incompatible kind change from ${prev.kind} to ${decl.kind}`);
    }
    const typeId = prev?.id ?? deterministicId(`acidcat-capnp-type:${fileId}:${decl.name}`);

    if (decl.kind === "struct" || decl.kind === "union") {
      const prevStruct = prev !== undefined && (prev.kind === "struct" || prev.kind === "union") ? prev : undefined;
      let nextOrdinal = prevStruct?.nextOrdinal ?? 0;
      const fieldsMap: Record<string, CapnpLockedField> = {};
      const activeNames = new Set(decl.fields.map((f) => f.name));
      if (prevStruct !== undefined) {
        for (const [prevFieldName, prevField] of Object.entries(prevStruct.fields)) {
          if (!activeNames.has(prevFieldName)) {
            fieldsMap[prevFieldName] = { ordinal: prevField.ordinal, type: prevField.type, removed: true };
          }
        }
      }

      for (const field of decl.fields) {
        const existing = prevStruct?.fields[field.name];
        if (existing !== undefined) {
          if (existing.type !== field.type) {
            throw new GenerateError(
              `capnp lockfile conflict in ${decl.name}.${field.name}: incompatible field type change from ${existing.type} to ${field.type}`,
            );
          }
          fieldsMap[field.name] = { ordinal: existing.ordinal, type: existing.type };
        } else {
          fieldsMap[field.name] = { ordinal: nextOrdinal++, type: field.type };
        }
      }

      nextTypes[decl.name] = { id: typeId, kind: decl.kind, nextOrdinal, fields: fieldsMap };

      const ordered = Object.entries(fieldsMap).sort(([, a], [, b]) => a.ordinal - b.ordinal);
      const usedRenderNames = new Set(ordered.filter(([, f]) => f.removed !== true).map(([name]) => name));
      const fieldLines = ordered.map(([name, info]) => {
        if (info.removed === true) {
          let obs = `obsolete${info.ordinal}`;
          while (usedRenderNames.has(obs)) obs = `${obs}Slot`;
          usedRenderNames.add(obs);
          return `${obs} @${info.ordinal} :${info.type};`;
        }
        return `${name} @${info.ordinal} :${info.type};`;
      });

      if (decl.kind === "union") {
        renderedBlocks.push([
          `struct ${decl.name} @${typeId} {`,
          "  union {",
          ...fieldLines.map((line) => `    ${line}`),
          "  }",
          "}",
        ].join("\n"));
      } else {
        renderedBlocks.push([
          `struct ${decl.name} @${typeId} {`,
          ...fieldLines.map((line) => `  ${line}`),
          "}",
        ].join("\n"));
      }
    } else if (decl.kind === "enum") {
      const prevEnum = prev !== undefined && prev.kind === "enum" ? prev : undefined;
      let nextOrdinal = prevEnum?.nextOrdinal ?? 0;
      const enumMap: Record<string, CapnpLockedEnumerant> = {};
      const activeNames = new Set(decl.enumerants);

      if (prevEnum !== undefined) {
        for (const [prevVariant, info] of Object.entries(prevEnum.enumerants)) {
          if (!activeNames.has(prevVariant)) {
            enumMap[prevVariant] = { ordinal: info.ordinal, removed: true };
          }
        }
      }

      for (const variant of decl.enumerants) {
        const existing = prevEnum?.enumerants[variant];
        if (existing !== undefined) {
          enumMap[variant] = { ordinal: existing.ordinal };
        } else {
          enumMap[variant] = { ordinal: nextOrdinal++ };
        }
      }

      nextTypes[decl.name] = { id: typeId, kind: "enum", nextOrdinal, enumerants: enumMap };

      const ordered = Object.entries(enumMap).sort(([, a], [, b]) => a.ordinal - b.ordinal);
      const usedRenderNames = new Set(ordered.filter(([, e]) => e.removed !== true).map(([name]) => name));
      const lines = ordered.map(([name, info]) => {
        if (info.removed === true) {
          let obs = `obsolete${info.ordinal}`;
          while (usedRenderNames.has(obs)) obs = `${obs}Value`;
          usedRenderNames.add(obs);
          return `  ${obs} @${info.ordinal};`;
        }
        return `  ${name} @${info.ordinal};`;
      });

      renderedBlocks.push([`enum ${decl.name} @${typeId} {`, ...lines, "}"].join("\n"));
    } else if (decl.kind === "interface") {
      const prevIface = prev !== undefined && prev.kind === "interface" ? prev : undefined;
      let nextOrdinal = prevIface?.nextOrdinal ?? 0;
      const methodsMap: Record<string, CapnpLockedMethod> = {};
      const activeMethods = new Map(decl.methods.map((m) => [m.name, m]));

      if (prevIface !== undefined) {
        for (const [prevMethod, info] of Object.entries(prevIface.methods)) {
          if (!activeMethods.has(prevMethod)) {
            methodsMap[prevMethod] = { ordinal: info.ordinal, signature: info.signature, removed: true };
          }
        }
      }

      for (const method of decl.methods) {
        const signature = method.stream === true ? `(${method.params}) -> stream` : `(${method.params}) -> (${method.result})`;
        const existing = prevIface?.methods[method.name];
        if (existing !== undefined) {
          const addsVerdict = (method.name === "wait" || method.binding?.kind === "invoke") && existing.signature === signature.replace(", negative :Bool)", ")");
          if (existing.signature !== signature && !addsVerdict) {
            throw new GenerateError(
              `capnp lockfile conflict in ${decl.name}.${method.name}: incompatible method signature change from ${existing.signature} to ${signature}`,
            );
          }
          methodsMap[method.name] = { ordinal: existing.ordinal, signature };
        } else {
          methodsMap[method.name] = { ordinal: nextOrdinal++, signature };
        }
      }

      nextTypes[decl.name] = { id: typeId, kind: "interface", nextOrdinal, methods: methodsMap };

      const ordered = Object.entries(methodsMap).sort(([, a], [, b]) => a.ordinal - b.ordinal);
      const usedRenderNames = new Set(ordered.filter(([, m]) => m.removed !== true).map(([name]) => name));
      const lines = ordered.map(([name, info]) => {
        if (info.removed === true) {
          let obs = `obsolete${info.ordinal}`;
          while (usedRenderNames.has(obs)) obs = `${obs}Method`;
          usedRenderNames.add(obs);
          return `  ${obs} @${info.ordinal} ${info.signature};`;
        }
        return `  ${name} @${info.ordinal} ${info.signature};`;
      });

      renderedBlocks.push([`interface ${decl.name} @${typeId} {`, ...lines, "}"].join("\n"));
    }
  }

  if (previousLock !== undefined) {
    for (const [prevName, prevEntry] of Object.entries(previousLock.types)) {
      if (!Object.hasOwn(nextTypes, prevName)) {
        nextTypes[prevName] = prevEntry;
      }
    }
  }

  const targets = Object.keys(catalog.targets).sort();
  const lockfile: CapnpLockfile = { version: 1, fileId, types: nextTypes };
  const headerLines = [
    `@${fileId};`,
    "",
    messagesOnly
      ? "# Generated by `acid-cat generate --capnp --messages-only`. Do not edit by hand."
      : "# Generated by `acid-cat generate --capnp`. Do not edit by hand.",
    ...(options?.acidcatImport === undefined ? ["", ...inlineProtocolLines(messagesOnly)] : ["", `using AcidCat = import ${JSON.stringify(options.acidcatImport)};`]),
  ];

  const schema = `${[headerLines.join("\n"), ...renderedBlocks].join("\n\n")}\n`;
  const lockfileText = serializeLockfile(lockfile);
  const capabilities: CapnpCapabilityBinding[] = capBindings.map(({ id, inputType, outcomeName, audience }) => ({
    id,
    ...(inputType === undefined ? {} : { input: inputType }),
    result: outcomeName,
    audience,
  }));
  return { schema, lockfile, lockfileText, declarations, capabilities, targets, messagesOnly };
}
