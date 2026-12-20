import { isJsonObject } from "@acid-cat/spec-ts";
import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";

import { GenerateError, scopeCatalog, uniqueNames, words } from "./model.ts";
import type { GenerateOptions } from "./model.ts";
import { filterSchemas, mapValueSchema, nullableInner, referencedName, typeName } from "./schema-shape.ts";

export interface ProtoLockedField {
  readonly number: number;
  readonly type: string;
  readonly repeated?: true;
  readonly oneof?: string;
  readonly removed?: true;
}

export interface ProtoLockedEnumValue {
  readonly number: number;
  readonly removed?: true;
}

export interface ProtoLockedMessage {
  readonly kind: "message";
  readonly nextNumber: number;
  readonly fields: { readonly [name: string]: ProtoLockedField };
}

export interface ProtoLockedEnum {
  readonly kind: "enum";
  readonly nextNumber: number;
  readonly values: { readonly [name: string]: ProtoLockedEnumValue };
}

export type ProtoLockedType = ProtoLockedMessage | ProtoLockedEnum;

export interface ProtoLockfile {
  readonly version: 1;
  readonly package: string;
  readonly types: { readonly [name: string]: ProtoLockedType };
}

export interface GenerateProtoOptions extends GenerateOptions {
  readonly lockfile?: ProtoLockfile | undefined;
  readonly packageName?: string | undefined;
  readonly nanopb?: boolean | undefined;
}

export interface GenerateProtoResult {
  readonly schema: string;
  readonly lockfile: ProtoLockfile;
  readonly lockfileText: string;
  readonly optionsText?: string | undefined;
}

const PROTO_RESERVED_START = 19_000;
const PROTO_RESERVED_END = 19_999;
const PROTO_MAX_FIELD_NUMBER = 536_870_911;
const NANOPB_MAX_UTF8_LENGTH = 536_870_911;

const ENVELOPE_MAX_SIZES = {
  callFailureMessage: 256,
  eventId: 65,
  timestamp: 33,
  cursor: 65,
} as const;

const PROTO_PACKAGE_KEYWORDS: ReadonlySet<string> = new Set([
  "enum", "extend", "extensions", "import", "map", "max", "message", "oneof", "option",
  "optional", "package", "public", "repeated", "required", "reserved", "returns", "rpc",
  "service", "stream", "syntax", "to", "weak",
]);

const FIELD_KEYWORDS: ReadonlySet<string> = new Set([
  ...PROTO_PACKAGE_KEYWORDS,
  "alignas", "alignof", "auto", "bool", "break", "bytes", "case", "catch", "char", "class",
  "const", "continue", "default", "delete", "do", "double", "else", "explicit", "extern",
  "false", "fixed32", "fixed64", "float", "for", "friend", "goto", "if", "inline", "int",
  "int32", "int64", "long", "mutable", "namespace", "new", "nullptr", "operator", "private",
  "protected", "register", "restrict", "return", "sfixed32", "sfixed64", "short", "signed",
  "sint32", "sint64", "sizeof", "static", "string", "struct", "switch", "template", "this",
  "throw", "true", "try", "typedef", "typename", "uint32", "uint64", "union", "unsigned",
  "using", "virtual", "void", "volatile", "while",
]);

const PROTO_SCALAR_TYPES: ReadonlySet<string> = new Set([
  "bool", "bytes", "double", "fixed32", "fixed64", "float", "int32", "int64",
  "sfixed32", "sfixed64", "sint32", "sint64", "string", "uint32", "uint64",
]);

const RESERVED_TOP_LEVEL = [
  "AcidCatEmpty",
  "AcidCatCallFailureKind",
  "AcidCatCallFailure",
  "AcidCatJsonValue",
  "AcidCatJsonArray",
  "AcidCatJsonObject",
  "AcidCatJsonEntry",
];

const PACKAGE_SEGMENT = /^[a-z][a-z0-9_]*$/u;

function nextFieldNumber(current: number): number {
  let candidate = current < 1 ? 1 : current;
  if (candidate >= PROTO_RESERVED_START && candidate <= PROTO_RESERVED_END) {
    candidate = PROTO_RESERVED_END + 1;
  }
  if (candidate > PROTO_MAX_FIELD_NUMBER) {
    throw new GenerateError("proto field number exceeded protocol buffers maximum (536870911)");
  }
  return candidate;
}

function isValidFieldNumber(value: unknown): value is number {
  return (
    typeof value === "number"
    && Number.isInteger(value)
    && value >= 1
    && value <= PROTO_MAX_FIELD_NUMBER
    && (value < PROTO_RESERVED_START || value > PROTO_RESERVED_END)
  );
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function validatePackageName(name: string): string {
  const segments = name.split(".");
  if (
    segments.length === 0
    || segments.some((segment) => !PACKAGE_SEGMENT.test(segment) || PROTO_PACKAGE_KEYWORDS.has(segment))
  ) {
    throw new GenerateError(`invalid proto package name "${name}": expected dot-separated lower_snake_case identifiers`);
  }
  return name;
}

function derivePackageName(catalog: CatalogDocument): string {
  const raw = catalog.title ?? Object.keys(catalog.targets).sort().join("_");
  const normalized = raw
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  if (normalized.length === 0) return "acidcat";
  const candidate = /^[a-z]/u.test(normalized) ? normalized : `acidcat_${normalized}`;
  return PROTO_PACKAGE_KEYWORDS.has(candidate) ? `acidcat_${candidate}` : candidate;
}

function protoPascal(raw: string, fallback = "Item"): string {
  const cleaned = words(raw).replaceAll(/[^A-Za-z0-9]/gu, "");
  if (cleaned.length === 0) return fallback;
  if (/^[0-9]/u.test(cleaned)) return `${fallback}${cleaned}`;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function protoSnake(raw: string, fallback = "field", escapeKeywords = true): string {
  if (raw === "=") return "eq";
  if (raw === "!=") return "neq";
  const withSign = raw.startsWith("-") ? `neg_${raw.slice(1)}` : raw;
  const snake = withSign
    .replaceAll(/([a-z0-9])([A-Z])/gu, "$1_$2")
    .replaceAll(/([A-Z]+)([A-Z][a-z])/gu, "$1_$2")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "_")
    .replace(/^_+|_+$/gu, "");
  let candidate = snake.length === 0 ? fallback : /^[a-z]/u.test(snake) ? snake : `${fallback}_${snake}`;
  if (escapeKeywords && FIELD_KEYWORDS.has(candidate)) candidate = `${candidate}_value`;
  return candidate;
}

export function parseProtoLockfile(text: string, source = "lockfile"): ProtoLockfile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new GenerateError(`${source}: invalid JSON in Protobuf lockfile: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isJsonObject(parsed) || parsed.version !== 1 || typeof parsed.package !== "string" || !isJsonObject(parsed.types)) {
    throw new GenerateError(`${source}: invalid Protobuf lockfile format (expected version 1, package, and types)`);
  }
  const packageName = validatePackageName(parsed.package);
  const types: Record<string, ProtoLockedType> = {};
  for (const [name, entry] of Object.entries(parsed.types)) {
    if (!isJsonObject(entry) || !isNonNegativeInt(entry.nextNumber)) {
      throw new GenerateError(`${source}: invalid lockfile entry for type ${name}`);
    }
    if (entry.kind === "message") {
      if (!isJsonObject(entry.fields) || entry.nextNumber < 1) {
        throw new GenerateError(`${source}: invalid fields for ${name}`);
      }
      const fields: Record<string, ProtoLockedField> = {};
      for (const [fieldName, fieldEntry] of Object.entries(entry.fields)) {
        if (
          !isJsonObject(fieldEntry)
          || !isValidFieldNumber(fieldEntry.number)
          || typeof fieldEntry.type !== "string"
          || (fieldEntry.repeated !== undefined && fieldEntry.repeated !== true)
          || (fieldEntry.oneof !== undefined && typeof fieldEntry.oneof !== "string")
          || (fieldEntry.removed !== undefined && fieldEntry.removed !== true)
        ) {
          throw new GenerateError(`${source}: invalid field ${name}.${fieldName} in lockfile`);
        }
        fields[fieldName] = {
          number: fieldEntry.number,
          type: fieldEntry.type,
          ...(fieldEntry.repeated === true ? { repeated: true as const } : {}),
          ...(typeof fieldEntry.oneof === "string" ? { oneof: fieldEntry.oneof } : {}),
          ...(fieldEntry.removed === true ? { removed: true as const } : {}),
        };
      }
      types[name] = { kind: "message", nextNumber: entry.nextNumber, fields };
    } else if (entry.kind === "enum") {
      if (!isJsonObject(entry.values)) throw new GenerateError(`${source}: invalid values for ${name}`);
      const values: Record<string, ProtoLockedEnumValue> = {};
      for (const [valueName, valueEntry] of Object.entries(entry.values)) {
        if (
          !isJsonObject(valueEntry)
          || !isNonNegativeInt(valueEntry.number)
          || (valueEntry.removed !== undefined && valueEntry.removed !== true)
        ) {
          throw new GenerateError(`${source}: invalid enum value ${name}.${valueName} in lockfile`);
        }
        values[valueName] = {
          number: valueEntry.number,
          ...(valueEntry.removed === true ? { removed: true as const } : {}),
        };
      }
      types[name] = { kind: "enum", nextNumber: entry.nextNumber, values };
    } else {
      throw new GenerateError(`${source}: unknown type kind for ${name}`);
    }
  }
  return { version: 1, package: packageName, types };
}

function serializeLockfile(lockfile: ProtoLockfile): string {
  const sortedTypes: Record<string, ProtoLockedType> = {};
  for (const name of Object.keys(lockfile.types).sort()) {
    const entry = lockfile.types[name];
    if (entry === undefined) continue;
    if (entry.kind === "message") {
      const fields: Record<string, ProtoLockedField> = {};
      for (const fieldName of Object.keys(entry.fields).sort()) {
        const field = entry.fields[fieldName];
        if (field !== undefined) fields[fieldName] = field;
      }
      sortedTypes[name] = { kind: "message", nextNumber: entry.nextNumber, fields };
    } else {
      const values: Record<string, ProtoLockedEnumValue> = {};
      for (const valueName of Object.keys(entry.values).sort()) {
        const value = entry.values[valueName];
        if (value !== undefined) values[valueName] = value;
      }
      sortedTypes[name] = { kind: "enum", nextNumber: entry.nextNumber, values };
    }
  }
  return `${JSON.stringify({ version: 1, package: lockfile.package, types: sortedTypes }, null, 2)}\n`;
}

interface FieldBounds {
  readonly maxSize?: number | undefined;
  readonly maxCount?: number | undefined;
}

interface ProtoFieldSpec {
  readonly name: string;
  readonly type: string;
  readonly optional?: true;
  readonly repeated?: true;
  readonly oneof?: string;
  readonly bounds?: FieldBounds | undefined;
}

type ProtoDeclSpec =
  | { readonly kind: "message"; readonly name: string; readonly fields: readonly ProtoFieldSpec[] }
  | { readonly kind: "enum"; readonly name: string; readonly values: readonly string[] };

interface ResolvedType {
  readonly type: string;
  readonly repeated?: true;
  readonly bounds?: FieldBounds | undefined;
}

function isStringEnumValues(schema: JsonObject): readonly string[] | undefined {
  if (!Array.isArray(schema.enum) || schema.enum.length === 0) return undefined;
  if (schema.type !== undefined && schema.type !== "string") return undefined;
  if (!schema.enum.every((item): item is string => typeof item === "string")) return undefined;
  return schema.enum;
}

function branchLabel(branch: JsonObject, index: number, definitionNames: ReadonlySet<string>): string {
  if (typeof branch.title === "string" && branch.title.trim().length > 0) return protoSnake(branch.title, "variant");
  const ref = referencedName(definitionNames, branch);
  if (ref !== undefined) return protoSnake(ref, "variant");
  if (isJsonObject(branch.properties)) {
    const fieldProp = branch.properties.field;
    if (isJsonObject(fieldProp) && typeof fieldProp.const === "string") return protoSnake(fieldProp.const, "field");
    const tagProp = branch.properties._tag;
    if (isJsonObject(tagProp) && typeof tagProp.const === "string") return protoSnake(tagProp.const, "tag");
  }
  if (isStringEnumValues(branch) !== undefined) return "special";
  const t = typeName(branch);
  if (t === "string") return "text";
  if (t === "number") return "number";
  if (t === "integer") return "integer";
  if (t === "boolean") return "boolean";
  if (t === "null") return "is_null";
  if (t === "array") return "array";
  if (t === "object") return "object";
  return `variant_${index}`;
}

function stringMaxSize(schema: JsonObject): number | undefined {
  if (typeof schema.const === "string") return Buffer.byteLength(schema.const, "utf8") + 1;
  if (isNonNegativeInt(schema.maxLength) && schema.maxLength <= NANOPB_MAX_UTF8_LENGTH) {
    return schema.maxLength * 4 + 1;
  }
  return undefined;
}

function protoMapValueSchema(schema: JsonObject): JsonObject | undefined {
  const direct = mapValueSchema(schema);
  if (direct !== undefined) return direct;
  if (!Object.hasOwn(schema, "propertyNames")) return undefined;
  const { propertyNames: _propertyNames, ...rest } = schema;
  return mapValueSchema(rest);
}

function mapKeyMaxSize(schema: JsonObject): number | undefined {
  if (!isJsonObject(schema.propertyNames)) return undefined;
  return stringMaxSize(schema.propertyNames);
}

function detectMessageCycles(declarations: readonly ProtoDeclSpec[]): readonly string[] {
  const messageFields = new Map<string, readonly string[]>();
  for (const decl of declarations) {
    if (decl.kind !== "message") continue;
    const refs = new Set<string>();
    for (const field of decl.fields) {
      if (!PROTO_SCALAR_TYPES.has(field.type)) refs.add(field.type);
    }
    messageFields.set(decl.name, [...refs]);
  }
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const cycles: string[] = [];
  const reported = new Set<string>();

  const visit = (name: string): void => {
    state.set(name, 1);
    stack.push(name);
    for (const dep of messageFields.get(name) ?? []) {
      if (!messageFields.has(dep)) continue;
      const depState = state.get(dep);
      if (depState === 1) {
        const start = stack.indexOf(dep);
        const cycle = [...stack.slice(start), dep].join(" -> ");
        if (!reported.has(cycle)) {
          reported.add(cycle);
          cycles.push(cycle);
        }
      } else if (depState === undefined) {
        visit(dep);
      }
    }
    stack.pop();
    state.set(name, 2);
  };

  for (const name of messageFields.keys()) {
    if (state.get(name) === undefined) visit(name);
  }
  return cycles;
}

function formatReservedNumbers(numbers: readonly number[]): string {
  return `reserved ${numbers.join(", ")};`;
}

function formatReservedNames(names: readonly string[]): string {
  return `reserved ${names.map((name) => JSON.stringify(name)).join(", ")};`;
}

export function generateProto(catalogInput: CatalogDocument, options?: GenerateProtoOptions): GenerateProtoResult {
  const nanopb = options?.nanopb === true;
  const catalog = scopeCatalog(catalogInput, options);
  const previousLock = options?.lockfile;
  const packageName =
    options?.packageName !== undefined
      ? validatePackageName(options.packageName)
      : previousLock !== undefined
        ? previousLock.package
        : derivePackageName(catalog);

  const definitions = catalog.$defs ?? {};
  const definitionNames = new Set(Object.keys(definitions));
  const uniqueType = uniqueNames(RESERVED_TOP_LEVEL);
  const usedEnumValues = uniqueNames([
    "ACID_CAT_CALL_FAILURE_KIND_UNSPECIFIED",
    "ACID_CAT_CALL_FAILURE_KIND_CANCELLED",
    "ACID_CAT_CALL_FAILURE_KIND_UNKNOWN_CAPABILITY",
    "ACID_CAT_CALL_FAILURE_KIND_UNAVAILABLE",
    "ACID_CAT_CALL_FAILURE_KIND_INVALID_INPUT",
    "ACID_CAT_CALL_FAILURE_KIND_UNAUTHENTICATED",
    "ACID_CAT_CALL_FAILURE_KIND_FORBIDDEN",
    "ACID_CAT_CALL_FAILURE_KIND_RATE_LIMITED",
    "ACID_CAT_CALL_FAILURE_KIND_INTERNAL",
  ]);

  const defTypeNames = new Map<string, string>();
  for (const name of Object.keys(definitions).sort()) {
    defTypeNames.set(name, uniqueType(protoPascal(name, "Type")));
  }

  const declarations: ProtoDeclSpec[] = [];
  const emittedTypes = new Set<string>();
  const nanopbErrors: string[] = [];
  const recordNanopbError = (message: string): void => {
    if (nanopb) nanopbErrors.push(message);
  };

  let usesEmpty = false;
  let usesJson = false;
  const markEmpty = (): string => {
    usesEmpty = true;
    return "AcidCatEmpty";
  };
  const markJson = (sourcePath: string, type: "AcidCatJsonValue" | "AcidCatJsonObject"): string => {
    usesJson = true;
    if (type === "AcidCatJsonValue") usesEmpty = true;
    recordNanopbError(`${sourcePath}: dynamic JSON schema cannot be statically bounded for --nanopb`);
    return type;
  };

  const registerDecl = (decl: ProtoDeclSpec): void => {
    if (emittedTypes.has(decl.name)) return;
    emittedTypes.add(decl.name);
    declarations.push(decl);
  };

  const registerEnum = (name: string, rawValues: readonly string[]): string => {
    const prefix = protoSnake(name, "enum", false).toUpperCase();
    const values = [
      usedEnumValues(`${prefix}_UNSPECIFIED`),
      ...rawValues.map((value) => usedEnumValues(`${prefix}_${protoSnake(value, "value", false).toUpperCase()}`)),
    ];
    registerDecl({ kind: "enum", name, values });
    return name;
  };

  const wrapRepeated = (resolved: ResolvedType, hintName: string): ResolvedType => {
    if (resolved.repeated !== true) return resolved;
    const wrapperName = uniqueType(`${protoPascal(hintName, "Items")}List`);
    registerDecl({
      kind: "message",
      name: wrapperName,
      fields: [{ name: "items", type: resolved.type, repeated: true, bounds: resolved.bounds }],
    });
    return { type: wrapperName };
  };

  const registerMapEntriesField = (
    entryBase: string,
    fieldName: string,
    mapSchema: JsonObject,
    valueSchema: JsonObject,
    sourcePath: string,
    valuePath: string,
  ): ProtoFieldSpec => {
    const entryName = uniqueType(`${entryBase}Entry`);
    const keySize = mapKeyMaxSize(mapSchema);
    if (keySize === undefined) {
      recordNanopbError(`${sourcePath}: map keys require propertyNames.maxLength for --nanopb`);
    }
    const maxEntries = isPositiveInt(mapSchema.maxProperties) ? mapSchema.maxProperties : undefined;
    if (maxEntries === undefined) {
      recordNanopbError(`${sourcePath}: map with additionalProperties requires a positive integer maxProperties for --nanopb`);
    }
    const valResolved = wrapRepeated(resolveType(valueSchema, `${entryBase}Value`, valuePath), `${entryBase}Value`);
    registerDecl({
      kind: "message",
      name: entryName,
      fields: [
        { name: "key", type: "string", bounds: keySize === undefined ? undefined : { maxSize: keySize } },
        { name: "value", type: valResolved.type, bounds: valResolved.bounds },
      ],
    });
    return {
      name: fieldName,
      type: entryName,
      repeated: true,
      bounds: maxEntries === undefined ? undefined : { maxCount: maxEntries },
    };
  };

  const emitMessageFields = (
    ownerName: string,
    ownerPath: string,
    properties: JsonObject,
    requiredSet: ReadonlySet<string>,
    ownerSchema: JsonObject,
  ): ProtoFieldSpec[] => {
    const fields: ProtoFieldSpec[] = [];
    const usedFieldNames = uniqueNames([]);
    for (const propName of Object.keys(properties).sort()) {
      const rawProp = properties[propName];
      const propSchema = isJsonObject(rawProp) ? rawProp : {};
      const nullable = nullableInner(propSchema);
      const isOptional = !requiredSet.has(propName) || nullable !== undefined;
      const effectiveSchema = nullable ?? propSchema;
      const fieldName = usedFieldNames(protoSnake(propName, "field"));
      const propPath = `${ownerPath}.${propName}`;
      const resolved = resolveType(effectiveSchema, `${ownerName}${protoPascal(propName, "Field")}`, propPath);
      if (isOptional && resolved.repeated === true) {
        const wrapped = wrapRepeated(resolved, `${ownerName}${protoPascal(propName, "Field")}`);
        fields.push({ name: fieldName, type: wrapped.type, optional: true });
      } else {
        fields.push({
          name: fieldName,
          type: resolved.type,
          ...(resolved.repeated === true ? { repeated: true as const } : {}),
          ...(isOptional ? { optional: true as const } : {}),
          ...(resolved.bounds === undefined ? {} : { bounds: resolved.bounds }),
        });
      }
    }
    if (isJsonObject(ownerSchema.additionalProperties)) {
      const extraPath = `${ownerPath}.<additionalProperties>`;
      fields.push(
        registerMapEntriesField(`${ownerName}Extra`, usedFieldNames("extra"), ownerSchema, ownerSchema.additionalProperties, extraPath, extraPath),
      );
    }
    return fields;
  };

  const emitUnionDecl = (unionName: string, branches: readonly JsonObject[], sourcePath: string): string => {
    const oneofName = "variant";
    const usedArms = uniqueNames([oneofName]);
    const fields: ProtoFieldSpec[] = [];
    for (let i = 0; i < branches.length; i++) {
      const branch = branches[i];
      if (branch === undefined) continue;
      const armName = usedArms(branchLabel(branch, i, definitionNames));
      const resolved = wrapRepeated(
        resolveType(branch, `${unionName}${protoPascal(armName, "Variant")}`, `${sourcePath}.${armName}`),
        `${unionName}${protoPascal(armName, "Variant")}`,
      );
      fields.push({
        name: armName,
        type: resolved.type,
        oneof: oneofName,
        ...(resolved.bounds === undefined ? {} : { bounds: resolved.bounds }),
      });
    }
    registerDecl({ kind: "message", name: unionName, fields });
    return unionName;
  };

  const resolveType = (schema: JsonObject, hintName: string, sourcePath: string, fixedName?: string): ResolvedType => {
    if (fixedName === undefined) {
      const ref = referencedName(definitionNames, schema);
      if (ref !== undefined) {
        const target = defTypeNames.get(ref);
        if (target !== undefined) return { type: target };
      }
    }

    const nullable = nullableInner(schema);
    if (nullable !== undefined) {
      const boxName = fixedName ?? uniqueType(`Optional${protoPascal(hintName, "Value")}`);
      const inner = wrapRepeated(resolveType(nullable, `${hintName}Value`, sourcePath), `${hintName}Value`);
      registerDecl({
        kind: "message",
        name: boxName,
        fields: [{ name: "value", type: inner.type, optional: true, bounds: inner.bounds }],
      });
      return { type: boxName };
    }

    const filterBranches = filterSchemas(schema, []);
    if (filterBranches !== undefined) {
      const maxFilters = isPositiveInt(schema.maxItems) ? schema.maxItems : undefined;
      if (maxFilters === undefined) {
        recordNanopbError(`${sourcePath}: unbounded filter array requires a positive integer maxItems for --nanopb`);
      }
      const filterMsg = uniqueType(`${protoPascal(hintName, "Where")}Filter`);
      const opEnum = uniqueType(`${filterMsg}Op`);
      registerEnum(opEnum, ["=", "!="]);
      const oneofName = "field_filter";
      const usedArms = uniqueNames([oneofName]);
      const fields: ProtoFieldSpec[] = [];
      const rawAnyOf = isJsonObject(schema.items) && Array.isArray(schema.items.anyOf) ? schema.items.anyOf : [];
      for (let i = 0; i < filterBranches.length; i++) {
        const entry = filterBranches[i];
        if (entry === undefined) continue;
        const [variant, fieldKey, valuesItemSchema] = entry;
        const rawFilter: unknown = rawAnyOf[i];
        const valuesContainer = isJsonObject(rawFilter) && isJsonObject(rawFilter.properties) && isJsonObject(rawFilter.properties.values)
          ? rawFilter.properties.values
          : undefined;
        const maxValues = valuesContainer !== undefined && isPositiveInt(valuesContainer.maxItems) ? valuesContainer.maxItems : undefined;
        if (maxValues === undefined) {
          recordNanopbError(`${sourcePath}[].${fieldKey}.values: unbounded filter values array requires a positive integer maxItems for --nanopb`);
        }
        const itemSchema = isJsonObject(valuesItemSchema) ? valuesItemSchema : {};
        const itemResolved = wrapRepeated(
          resolveType(itemSchema, `${filterMsg}${variant}Item`, `${sourcePath}[].${fieldKey}.values[]`),
          `${filterMsg}${variant}Item`,
        );
        const branchMsg = uniqueType(`${filterMsg}${variant}`);
        const valueBounds: FieldBounds | undefined =
          maxValues !== undefined || itemResolved.bounds?.maxSize !== undefined
            ? {
                ...(maxValues === undefined ? {} : { maxCount: maxValues }),
                ...(itemResolved.bounds?.maxSize === undefined ? {} : { maxSize: itemResolved.bounds.maxSize }),
              }
            : undefined;
        registerDecl({
          kind: "message",
          name: branchMsg,
          fields: [
            { name: "op", type: opEnum },
            { name: "values", type: itemResolved.type, repeated: true, bounds: valueBounds },
          ],
        });
        fields.push({ name: usedArms(protoSnake(variant, "field")), type: branchMsg, oneof: oneofName });
      }
      registerDecl({ kind: "message", name: filterMsg, fields });
      return { type: filterMsg, repeated: true, bounds: maxFilters === undefined ? undefined : { maxCount: maxFilters } };
    }

    const rawEnum = isStringEnumValues(schema);
    if (rawEnum !== undefined) {
      const enumName = fixedName ?? uniqueType(protoPascal(hintName, "Enum"));
      return { type: registerEnum(enumName, rawEnum) };
    }

    const mapVal = protoMapValueSchema(schema);
    if (mapVal !== undefined) {
      const mapName = fixedName ?? uniqueType(protoPascal(hintName, "Map"));
      const entriesField = registerMapEntriesField(mapName, "entries", schema, mapVal, sourcePath, `${sourcePath}.*`);
      registerDecl({ kind: "message", name: mapName, fields: [entriesField] });
      return { type: mapName };
    }

    if (typeName(schema) === "object") {
      if (isJsonObject(schema.properties)) {
        const msgName = fixedName ?? uniqueType(protoPascal(hintName, "Object"));
        const requiredSet = new Set(Array.isArray(schema.required) ? schema.required.filter((entry): entry is string => typeof entry === "string") : []);
        const fields = emitMessageFields(msgName, sourcePath, schema.properties, requiredSet, schema);
        registerDecl({ kind: "message", name: msgName, fields });
        return { type: msgName };
      }
      if (!Object.hasOwn(schema, "properties")) {
        return { type: markJson(sourcePath, "AcidCatJsonObject") };
      }
    }

    if (typeName(schema) === "array") {
      const maxItems = isPositiveInt(schema.maxItems) ? schema.maxItems : undefined;
      if (maxItems === undefined) {
        recordNanopbError(`${sourcePath}: unbounded array requires a positive integer maxItems for --nanopb`);
      }
      const items = isJsonObject(schema.items) ? schema.items : {};
      const itemResolved = wrapRepeated(resolveType(items, `${hintName}Item`, `${sourcePath}[]`), `${hintName}Item`);
      const bounds: FieldBounds | undefined =
        maxItems !== undefined || itemResolved.bounds?.maxSize !== undefined
          ? {
              ...(maxItems === undefined ? {} : { maxCount: maxItems }),
              ...(itemResolved.bounds?.maxSize === undefined ? {} : { maxSize: itemResolved.bounds.maxSize }),
            }
          : undefined;
      return { type: itemResolved.type, repeated: true, bounds };
    }

    const unionBranches = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : undefined;
    if (unionBranches !== undefined && unionBranches.length > 0) {
      const objectBranches = unionBranches.filter(isJsonObject);
      if (objectBranches.length === 1 && objectBranches[0] !== undefined) {
        return resolveType(objectBranches[0], hintName, sourcePath, fixedName);
      }
      if (objectBranches.length >= 2) {
        const unionName = fixedName ?? uniqueType(protoPascal(hintName, "Union"));
        return { type: emitUnionDecl(unionName, objectBranches, sourcePath) };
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
        const msgName = fixedName ?? uniqueType(protoPascal(hintName, "Object"));
        const fields = emitMessageFields(msgName, sourcePath, mergedProps, mergedReq, {});
        registerDecl({ kind: "message", name: msgName, fields });
        return { type: msgName };
      }
    }

    if (Object.hasOwn(schema, "const")) {
      const val = schema.const;
      if (typeof val === "string") return { type: "string", bounds: { maxSize: Buffer.byteLength(val, "utf8") + 1 } };
      if (typeof val === "boolean") return { type: "bool" };
      if (typeof val === "number") return { type: Number.isInteger(val) ? "int64" : "double" };
      if (val === null) return { type: markEmpty() };
    }

    const t = typeName(schema);
    if (t === "string") {
      const size = stringMaxSize(schema);
      if (size === undefined) {
        recordNanopbError(`${sourcePath}: unbounded string requires maxLength for --nanopb`);
      }
      return { type: "string", bounds: size === undefined ? undefined : { maxSize: size } };
    }
    if (t === "boolean") return { type: "bool" };
    if (t === "integer") return { type: "int64" };
    if (t === "number") return { type: "double" };
    if (t === "null") return { type: markEmpty() };

    return { type: markJson(sourcePath, "AcidCatJsonValue") };
  };

  for (const name of Object.keys(definitions).sort()) {
    const schema = definitions[name];
    const protoName = defTypeNames.get(name);
    if (schema === undefined || protoName === undefined) continue;
    const resolved = resolveType(schema, protoName, `$defs.${name}`, protoName);
    if (!emittedTypes.has(protoName)) {
      registerDecl({
        kind: "message",
        name: protoName,
        fields: [
          {
            name: "value",
            type: resolved.type,
            ...(resolved.repeated === true ? { repeated: true as const } : {}),
            ...(resolved.bounds === undefined ? {} : { bounds: resolved.bounds }),
          },
        ],
      });
    }
  }

  const emitInputDecl = (schema: JsonObject, base: string, sourcePath: string): void => {
    const inputResolved = resolveType(schema, `${base}Input`, sourcePath);
    if (inputResolved.repeated === true || PROTO_SCALAR_TYPES.has(inputResolved.type)) {
      registerDecl({
        kind: "message",
        name: uniqueType(`${base}Input`),
        fields: [
          {
            name: "value",
            type: inputResolved.type,
            ...(inputResolved.repeated === true ? { repeated: true as const } : {}),
            ...(inputResolved.bounds === undefined ? {} : { bounds: inputResolved.bounds }),
          },
        ],
      });
    }
  };

  const capabilityIds = Object.keys(catalog.capabilities).sort();
  const eventIds = Object.keys(catalog.events ?? {}).sort();
  const usesCallFailure = capabilityIds.length > 0;

  for (const id of capabilityIds) {
    const cap = catalog.capabilities[id];
    if (cap === undefined) continue;
    const base = protoPascal(id, "Capability");
    if (cap.input !== undefined) emitInputDecl(cap.input, base, `${id}.input`);

    const outputResolved =
      cap.output === undefined
        ? { type: markEmpty() }
        : wrapRepeated(resolveType(cap.output, `${base}Output`, `${id}.output`), `${base}Output`);

    const failureEntries = Object.entries(cap.failures ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    let failureType: string | undefined;
    if (failureEntries.length > 0) {
      const failureMsgName = uniqueType(`${base}Failure`);
      const oneofName = "kind";
      const usedArms = uniqueNames([oneofName]);
      const fields: ProtoFieldSpec[] = [];
      for (const [tag, failSchema] of failureEntries) {
        const armName = usedArms(protoSnake(tag, "failure"));
        const failResolved = wrapRepeated(
          resolveType(failSchema, `${base}Failure${protoPascal(tag, "Detail")}`, `${id}.failures.${tag}`),
          `${base}Failure${protoPascal(tag, "Detail")}`,
        );
        fields.push({
          name: armName,
          type: failResolved.type,
          oneof: oneofName,
          ...(failResolved.bounds === undefined ? {} : { bounds: failResolved.bounds }),
        });
      }
      registerDecl({ kind: "message", name: failureMsgName, fields });
      failureType = failureMsgName;
    }

    const outcomeName = uniqueType(`${base}Outcome`);
    const outcomeFields: ProtoFieldSpec[] = [
      {
        name: "value",
        type: outputResolved.type,
        oneof: "outcome",
        ...(outputResolved.bounds === undefined ? {} : { bounds: outputResolved.bounds }),
      },
      ...(failureType === undefined ? [] : [{ name: "failure", type: failureType, oneof: "outcome" }]),
      { name: "call_failure", type: "AcidCatCallFailure", oneof: "outcome" },
    ];
    registerDecl({ kind: "message", name: outcomeName, fields: outcomeFields });

    if (cap.state !== undefined) {
      const stateResolved = wrapRepeated(resolveType(cap.state, `${base}State`, `${id}.state`), `${base}State`);
      const stateResultName = uniqueType(`${base}StateResult`);
      registerDecl({
        kind: "message",
        name: stateResultName,
        fields: [
          {
            name: "value",
            type: stateResolved.type,
            oneof: "result",
            ...(stateResolved.bounds === undefined ? {} : { bounds: stateResolved.bounds }),
          },
          { name: "call_failure", type: "AcidCatCallFailure", oneof: "result" },
        ],
      });
    }
  }

  for (const id of eventIds) {
    const ev = catalog.events?.[id];
    if (ev === undefined) continue;
    const base = protoPascal(id, "Event");
    if (ev.input !== undefined) emitInputDecl(ev.input, base, `${id}.input`);

    const payloadResolved =
      ev.payload === undefined
        ? { type: markJson(`${id}.payload`, "AcidCatJsonObject") }
        : wrapRepeated(resolveType(ev.payload, `${base}Payload`, `${id}.payload`), `${base}Payload`);

    const occurrenceName = uniqueType(`${base}Occurrence`);
    registerDecl({
      kind: "message",
      name: occurrenceName,
      fields: [
        { name: "event_id", type: "string", bounds: { maxSize: ENVELOPE_MAX_SIZES.eventId } },
        { name: "timestamp", type: "string", optional: true, bounds: { maxSize: ENVELOPE_MAX_SIZES.timestamp } },
        { name: "data", type: payloadResolved.type, bounds: payloadResolved.bounds },
        { name: "cursor", type: "string", optional: true, bounds: { maxSize: ENVELOPE_MAX_SIZES.cursor } },
        { name: "truncated", type: "bool" },
      ],
    });
  }

  if (nanopb) {
    for (const cycle of detectMessageCycles(declarations)) {
      nanopbErrors.push(`recursive message cycle (${cycle}) cannot be statically allocated for --nanopb`);
    }
    if (nanopbErrors.length > 0) {
      throw new GenerateError(`cannot generate --nanopb options:\n${nanopbErrors.map((e) => `  - ${e}`).join("\n")}`);
    }
  }

  const protocolBlocks: string[] = [];
  const optionsLines: string[] = [];

  if (usesEmpty) {
    protocolBlocks.push("message AcidCatEmpty {}");
  }
  if (usesCallFailure) {
    protocolBlocks.push(
      [
        "enum AcidCatCallFailureKind {",
        "  ACID_CAT_CALL_FAILURE_KIND_UNSPECIFIED = 0;",
        "  ACID_CAT_CALL_FAILURE_KIND_CANCELLED = 1;",
        "  ACID_CAT_CALL_FAILURE_KIND_UNKNOWN_CAPABILITY = 2;",
        "  ACID_CAT_CALL_FAILURE_KIND_UNAVAILABLE = 3;",
        "  ACID_CAT_CALL_FAILURE_KIND_INVALID_INPUT = 4;",
        "  ACID_CAT_CALL_FAILURE_KIND_UNAUTHENTICATED = 5;",
        "  ACID_CAT_CALL_FAILURE_KIND_FORBIDDEN = 6;",
        "  ACID_CAT_CALL_FAILURE_KIND_RATE_LIMITED = 7;",
        "  ACID_CAT_CALL_FAILURE_KIND_INTERNAL = 8;",
        "}",
      ].join("\n"),
    );
    protocolBlocks.push(
      [
        "message AcidCatCallFailure {",
        "  AcidCatCallFailureKind kind = 1;",
        "  string message = 2;",
        "  optional uint64 retry_after_seconds = 3;",
        "}",
      ].join("\n"),
    );
    if (nanopb) {
      optionsLines.push(`${packageName}.AcidCatCallFailure.message max_size:${ENVELOPE_MAX_SIZES.callFailureMessage}`);
    }
  }
  if (usesJson) {
    protocolBlocks.push(
      [
        "message AcidCatJsonValue {",
        "  oneof kind {",
        "    AcidCatEmpty is_null = 1;",
        "    bool boolean = 2;",
        "    double number = 3;",
        "    string text = 4;",
        "    AcidCatJsonArray array = 5;",
        "    AcidCatJsonObject object = 6;",
        "  }",
        "}",
      ].join("\n"),
    );
    protocolBlocks.push(
      [
        "message AcidCatJsonArray {",
        "  repeated AcidCatJsonValue items = 1;",
        "}",
      ].join("\n"),
    );
    protocolBlocks.push(
      [
        "message AcidCatJsonObject {",
        "  repeated AcidCatJsonEntry entries = 1;",
        "}",
      ].join("\n"),
    );
    protocolBlocks.push(
      [
        "message AcidCatJsonEntry {",
        "  string key = 1;",
        "  AcidCatJsonValue value = 2;",
        "}",
      ].join("\n"),
    );
  }

  const nextTypes: Record<string, ProtoLockedType> = {};
  const renderedBlocks: string[] = [];

  for (const decl of declarations) {
    const prev = previousLock?.types[decl.name];
    if (prev !== undefined && prev.kind !== decl.kind) {
      throw new GenerateError(`proto lockfile conflict in ${decl.name}: incompatible kind change from ${prev.kind} to ${decl.kind}`);
    }

    if (decl.kind === "message") {
      const prevMsg = prev !== undefined && prev.kind === "message" ? prev : undefined;
      let nextNum = prevMsg?.nextNumber ?? 1;
      const fieldsMap: Record<string, ProtoLockedField> = {};
      const activeByName = new Map(decl.fields.map((field) => [field.name, field]));

      if (prevMsg !== undefined) {
        for (const [prevFieldName, prevField] of Object.entries(prevMsg.fields)) {
          if (!activeByName.has(prevFieldName)) {
            fieldsMap[prevFieldName] = {
              number: prevField.number,
              type: prevField.type,
              ...(prevField.repeated === true ? { repeated: true as const } : {}),
              ...(prevField.oneof === undefined ? {} : { oneof: prevField.oneof }),
              removed: true,
            };
          }
        }
      }

      for (const field of decl.fields) {
        const existing = prevMsg?.fields[field.name];
        if (existing !== undefined) {
          const prevSig = `${existing.repeated === true ? "repeated " : ""}${existing.type}`;
          const nextSig = `${field.repeated === true ? "repeated " : ""}${field.type}`;
          if (prevSig !== nextSig || existing.oneof !== field.oneof) {
            throw new GenerateError(
              `proto lockfile conflict in ${decl.name}.${field.name}: incompatible field change from ${prevSig}${existing.oneof ? ` (oneof ${existing.oneof})` : ""} to ${nextSig}${field.oneof ? ` (oneof ${field.oneof})` : ""}`,
            );
          }
          fieldsMap[field.name] = {
            number: existing.number,
            type: existing.type,
            ...(existing.repeated === true ? { repeated: true as const } : {}),
            ...(existing.oneof === undefined ? {} : { oneof: existing.oneof }),
          };
        } else {
          const assigned = nextFieldNumber(nextNum);
          nextNum = nextFieldNumber(assigned + 1);
          fieldsMap[field.name] = {
            number: assigned,
            type: field.type,
            ...(field.repeated === true ? { repeated: true as const } : {}),
            ...(field.oneof === undefined ? {} : { oneof: field.oneof }),
          };
        }
      }

      nextTypes[decl.name] = { kind: "message", nextNumber: nextNum, fields: fieldsMap };

      const removedEntries = Object.entries(fieldsMap)
        .filter(([, info]) => info.removed === true)
        .sort(([, a], [, b]) => a.number - b.number);
      const activeOrdered = decl.fields
        .map((field) => {
          const locked = fieldsMap[field.name];
          return locked === undefined ? undefined : { field, number: locked.number };
        })
        .filter((entry): entry is { readonly field: ProtoFieldSpec; readonly number: number } => entry !== undefined)
        .sort((a, b) => a.number - b.number);

      const lines: string[] = [];
      if (removedEntries.length > 0) {
        lines.push(`  ${formatReservedNumbers(removedEntries.map(([, info]) => info.number))}`);
        lines.push(`  ${formatReservedNames(removedEntries.map(([name]) => name))}`);
      }

      const regular = activeOrdered.filter(({ field }) => field.oneof === undefined);
      const oneofGroups = new Map<string, { readonly field: ProtoFieldSpec; readonly number: number }[]>();
      for (const entry of activeOrdered) {
        if (entry.field.oneof === undefined) continue;
        const group = oneofGroups.get(entry.field.oneof) ?? [];
        group.push(entry);
        oneofGroups.set(entry.field.oneof, group);
      }

      for (const { field, number } of regular) {
        const modifier = field.repeated === true ? "repeated " : field.optional === true ? "optional " : "";
        lines.push(`  ${modifier}${field.type} ${field.name} = ${number};`);
      }
      for (const [oneofName, entries] of oneofGroups) {
        lines.push(`  oneof ${oneofName} {`);
        for (const { field, number } of entries) {
          lines.push(`    ${field.type} ${field.name} = ${number};`);
        }
        lines.push("  }");
      }

      renderedBlocks.push(lines.length === 0 ? `message ${decl.name} {}` : [`message ${decl.name} {`, ...lines, "}"].join("\n"));

      if (nanopb) {
        for (const { field } of activeOrdered) {
          const parts: string[] = [];
          if (field.bounds?.maxCount !== undefined) parts.push(`max_count:${field.bounds.maxCount}`);
          if (field.bounds?.maxSize !== undefined) parts.push(`max_size:${field.bounds.maxSize}`);
          if (parts.length > 0) {
            optionsLines.push(`${packageName}.${decl.name}.${field.name} ${parts.join(" ")}`);
          }
        }
      }
    } else {
      const prevEnum = prev !== undefined && prev.kind === "enum" ? prev : undefined;
      let nextNum = prevEnum?.nextNumber ?? 0;
      const valuesMap: Record<string, ProtoLockedEnumValue> = {};
      const activeSet = new Set(decl.values);

      if (prevEnum !== undefined) {
        for (const [prevValue, info] of Object.entries(prevEnum.values)) {
          if (!activeSet.has(prevValue)) {
            valuesMap[prevValue] = { number: info.number, removed: true };
          }
        }
      }

      for (const value of decl.values) {
        const existing = prevEnum?.values[value];
        if (existing !== undefined) {
          valuesMap[value] = { number: existing.number };
        } else {
          valuesMap[value] = { number: nextNum++ };
        }
      }

      nextTypes[decl.name] = { kind: "enum", nextNumber: nextNum, values: valuesMap };

      const removedValues = Object.entries(valuesMap)
        .filter(([, info]) => info.removed === true)
        .sort(([, a], [, b]) => a.number - b.number);
      const activeValues = Object.entries(valuesMap)
        .filter(([, info]) => info.removed !== true)
        .sort(([, a], [, b]) => a.number - b.number);

      const lines: string[] = [];
      if (removedValues.length > 0) {
        lines.push(`  ${formatReservedNumbers(removedValues.map(([, info]) => info.number))}`);
        lines.push(`  ${formatReservedNames(removedValues.map(([name]) => name))}`);
      }
      for (const [name, info] of activeValues) {
        lines.push(`  ${name} = ${info.number};`);
      }

      renderedBlocks.push([`enum ${decl.name} {`, ...lines, "}"].join("\n"));
    }
  }

  if (previousLock !== undefined) {
    for (const [prevName, prevEntry] of Object.entries(previousLock.types)) {
      if (!Object.hasOwn(nextTypes, prevName)) {
        nextTypes[prevName] = prevEntry;
      }
    }
  }

  const lockfile: ProtoLockfile = { version: 1, package: packageName, types: nextTypes };
  const headerLines = [
    "// Generated by `acid-cat generate --proto`. Do not edit by hand.",
    'syntax = "proto3";',
    "",
    `package ${packageName};`,
  ];

  const blocks = [headerLines.join("\n"), ...protocolBlocks, ...renderedBlocks];
  const schema = `${blocks.join("\n\n")}\n`;
  const lockfileText = serializeLockfile(lockfile);
  const optionsText = nanopb
    ? `${["# Generated by `acid-cat generate --proto --nanopb`. Do not edit by hand.", ...optionsLines].join("\n")}\n`
    : undefined;

  return {
    schema,
    lockfile,
    lockfileText,
    ...(optionsText === undefined ? {} : { optionsText }),
  };
}
