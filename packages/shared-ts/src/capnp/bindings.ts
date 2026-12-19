import {
  BoolList, CompositeList, Float64List, Int64List, List, ObjectSize, PointerList, Struct, TextList, Uint16List, utils,
} from "capnp-es";
import type { ListCtor, Pointer } from "capnp-es";
import { CAPNP_MAX_BATCH_SIZE, callFailure, isCallFailure, isJsonObject, ok } from "@acid-cat/spec-ts";
import type { JsonObject, Occurrence, Outcome } from "@acid-cat/spec-ts";

import {
  initChildStruct, initStructAtPtr, readCallFailure, readChildStruct, SIZE, writeCallFailure,
} from "./acidcat-schema.ts";
import { timestampMs, timestampText } from "./timestamp.ts";

interface Field {
  readonly name: string;
  readonly key: string;
  readonly type: string;
  readonly offset: number;
  readonly arm?: number;
  readonly presence?: number;
  readonly extra?: boolean;
  readonly optional?: boolean;
  readonly nullable?: boolean;
}

interface Layout {
  readonly words: number;
  readonly pointers: number;
  readonly fields: readonly Field[];
  readonly tag?: number;
  readonly mode?: string;
}

interface Method {
  readonly id: string;
  readonly kind: string;
  readonly ordinal: number;
  readonly input?: string;
  readonly result: string;
  readonly iface?: string;
}

export interface CapnpCapabilityEntry {
  readonly id: string;
  readonly input?: string;
  readonly result: string;
}

export interface CapnpBindings {
  readonly services?: Readonly<Record<string, { readonly id: string; readonly methods: readonly Method[] }>>;
  readonly capabilities?: Readonly<Record<string, readonly CapnpCapabilityEntry[]>>;
  readonly handle?: string;
  readonly types: Readonly<Record<string, Layout>>;
  readonly enums: Readonly<Record<string, readonly string[]>>;
}

export interface BindingOptions {
  readonly bindings?: CapnpBindings | undefined;
  readonly target?: string | undefined;
  readonly mode?: "gate" | "direct" | undefined;
}

function required<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new TypeError(`Invalid Cap'n Proto ${name}.`);
  return value;
}

function object(value: unknown): JsonObject {
  if (!isJsonObject(value)) throw new TypeError("Expected an object.");
  return value;
}

function scalar(type: string, value: unknown, variants?: readonly string[]): boolean | string | number | bigint | null {
  if (type === "Void" && value === null) return null;
  if (type === "Text" && typeof value === "string") return value;
  if (type === "Bool" && typeof value === "boolean") return value;
  if (type === "Float64" && typeof value === "number" && Number.isFinite(value)) return value;
  if (type === "Int64" && typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (variants !== undefined && typeof value === "string") {
    const ordinal = variants.indexOf(value);
    if (ordinal >= 0) return ordinal;
  }
  throw new TypeError(`Expected ${type}.`);
}

function decodedScalar(value: unknown, variants?: readonly string[]): unknown {
  if (typeof value === "bigint") {
    if (!Number.isSafeInteger(Number(value))) throw new RangeError("Integer outside safe range.");
    return Number(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new RangeError("Non-finite number.");
    if (variants !== undefined) return required(variants[value], "enum ordinal");
  }
  return value;
}

export function layoutSize(layout: Layout): ObjectSize {
  return new ObjectSize(layout.words * 8, layout.pointers);
}

const size = layoutSize;

function listClass(bindings: CapnpBindings, type: string): ListCtor<unknown> {
  if (type.startsWith("List(")) return PointerList(listClass(bindings, type.slice(5, -1)));
  if (type === "Text") return TextList;
  if (type === "Bool") return BoolList;
  if (type === "Int64") return Int64List;
  if (type === "Float64") return Float64List;
  if (bindings.enums[type] !== undefined) return Uint16List;
  const layout = required(bindings.types[type], type);
  return CompositeList(class extends Struct {
    static override readonly _capnp = { displayName: type, id: "", size: size(layout) };
  });
}

function entries(value: unknown) {
  return Object.entries(object(value)).map(([key, item]) => ({ key, value: item }));
}

function fromEntries(values: unknown) {
  if (!Array.isArray(values)) throw new TypeError("Expected entries.");
  const pairs = values.map((entry: unknown) => {
    const { key, value } = object(entry);
    if (typeof key !== "string") throw new TypeError("Invalid map key.");
    return [key, value] as const;
  });
  return Object.fromEntries(pairs);
}

function writeField(bindings: CapnpBindings, parent: Struct, offset: number, type: string, value: unknown): void {
  if (type.startsWith("List(")) {
    const itemType = type.slice(5, -1);
    const items = itemType === "AcidCatJsonEntry" ? entries(value) : value;
    if (!Array.isArray(items)) throw new TypeError("Expected array.");
    const list = utils.initList(offset, listClass(bindings, itemType), items.length, parent);
    const layout = bindings.types[itemType];
    items.forEach((item: unknown, i) => {
      if (itemType.startsWith("List(")) {
        const child = list.at(i);
        if (!(child instanceof List)) throw new TypeError("Expected list.");
        const wrapper = initStructAtPtr(parent.segment.allocate(8), SIZE.OnePtr);
        writeField(bindings, wrapper, 0, itemType, item);
        utils.adopt(utils.disown(utils.getPointer(0, wrapper)), child);
      } else if (layout === undefined) {
        list.set(i, scalar(itemType, item, bindings.enums[itemType]));
      } else {
        const child = list.at(i);
        if (!(child instanceof Struct)) throw new TypeError("Expected struct.");
        writeStruct(bindings, child, layout, item);
      }
    });
    return;
  }
  const layout = bindings.types[type];
  if (layout !== undefined) {
    writeStruct(bindings, initChildStruct(parent, offset, size(layout)), layout, value);
    return;
  }
  const v = scalar(type, value, bindings.enums[type]);
  if (typeof v === "string") utils.setText(offset, v, parent);
  else if (typeof v === "boolean") utils.setBit(offset, v, parent);
  else if (typeof v === "bigint") utils.setInt64(offset * 8, v, parent);
  else if (typeof v === "number") {
    if (type === "Float64") utils.setFloat64(offset * 8, v, parent);
    else utils.setUint16(offset * 2, v, parent);
  }
}

function readList(bindings: CapnpBindings, list: List<unknown>, itemType: string): unknown {
  const values = list.map((item) => {
    if (item instanceof List) return readList(bindings, item, itemType.slice(5, -1));
    if (item instanceof Struct) return readStruct(bindings, item, required(bindings.types[itemType], itemType));
    return decodedScalar(item, bindings.enums[itemType]);
  });
  return itemType === "AcidCatJsonEntry" ? fromEntries(values) : values;
}

function readField(bindings: CapnpBindings, parent: Struct, offset: number, type: string): unknown {
  switch (type) {
    case "Void": return null;
    case "Bool": return utils.getBit(offset, parent);
    case "Text": return utils.getText(offset, parent);
    case "Int64": return decodedScalar(utils.getInt64(offset * 8, parent));
    case "Float64": return decodedScalar(utils.getFloat64(offset * 8, parent));
  }
  if (bindings.enums[type] !== undefined) return decodedScalar(utils.getUint16(offset * 2, parent), bindings.enums[type]);
  if (type.startsWith("List(")) {
    const itemType = type.slice(5, -1);
    const list = utils.getList(offset, listClass(bindings, itemType), parent);
    return readList(bindings, list, itemType);
  }
  return readStruct(bindings, readChildStruct(parent, offset), required(bindings.types[type], type));
}

function jsonArm(value: unknown): string {
  if (value === null) return "isNull";
  if (Array.isArray(value)) return "array";
  if (typeof value === "string") return "text";
  return typeof value;
}

function unionField(bindings: CapnpBindings, layout: Layout, value: unknown): Field {
  const key = layout.mode === "json" ? jsonArm(value)
    : layout.mode === "optional" ? (value === null ? "none" : "some")
    : layout.mode === "failure" ? object(value)._tag
    : layout.mode === "filter" ? object(value).field
    : undefined;
  if (key !== undefined) return required(layout.fields.find((f) => f.key === key), "union arm");
  const field = layout.fields.find(({ type }) => {
    if (type === "Void") return value === null;
    if (type === "Bool") return typeof value === "boolean";
    if (type === "Float64" || type === "Int64") return typeof value === "number";
    if (type === "Text") return typeof value === "string";
    if (type.startsWith("List(")) return Array.isArray(value);
    if (typeof value === "string") return bindings.enums[type]?.includes(value);
    return isJsonObject(value) && bindings.types[type]?.fields.every((f) => f.optional || Object.hasOwn(value, f.key));
  });
  return required(field, "union arm");
}

export function writeStruct(bindings: CapnpBindings, target: Struct, layout: Layout, value: unknown): void {
  if (layout.tag !== undefined) {
    const field = unionField(bindings, layout, value);
    utils.setUint16(layout.tag * 2, required(field.arm, "discriminant"), target);
    if (layout.mode === "failure" || layout.mode === "filter") {
      const properties = { ...object(value) };
      const tag = layout.mode === "failure" ? "_tag" : "field";
      if (!bindings.types[field.type]?.fields.some((f) => f.key === tag)) delete properties[tag];
      value = properties;
    }
    writeField(bindings, target, field.offset, field.type, value);
    return;
  }
  const properties = layout.mode === "wrapper" ? { value }
    : layout.mode === "map" ? { entries: entries(value) } : object(value);
  const extra = layout.fields.find((f) => f.extra);
  const additional = [];
  for (const [key, item] of Object.entries(properties)) {
    if (layout.fields.some((f) => !f.extra && f.key === key)) continue;
    if (!extra) throw new TypeError(`Undeclared field ${key}.`);
    additional.push({ key, value: item });
  }
  for (const field of layout.fields) {
    const item = field.extra ? additional : properties[field.key];
    if ((field.optional && item === undefined) || (field.nullable && item === null)) continue;
    if (field.presence !== undefined) utils.setBit(field.presence, true, target);
    writeField(bindings, target, field.offset, field.type, item);
  }
}

function selectedField(layout: Layout, source: Struct): Field {
  const arm = utils.getUint16(required(layout.tag, "tag") * 2, source);
  return required(layout.fields.find((f) => f.arm === arm), "union discriminant");
}

export function readStruct(bindings: CapnpBindings, source: Struct, layout: Layout): unknown {
  if (layout.tag !== undefined) {
    const field = selectedField(layout, source);
    const item = readField(bindings, source, field.offset, field.type);
    if (layout.mode === "failure") return { ...object(item), _tag: field.key };
    if (layout.mode === "filter") return { ...object(item), field: field.key };
    return item;
  }
  const result: Record<string, unknown> = {};
  let additional: JsonObject | undefined;
  for (const field of layout.fields) {
    if ((field.optional || field.nullable) && (field.presence !== undefined
      ? !utils.getBit(field.presence, source)
      : utils.isNull(utils.getPointer(field.offset, source)))) {
      if (field.nullable && !field.optional) result[field.key] = null;
      continue;
    }
    const item = readField(bindings, source, field.offset, field.type);
    if (field.extra) additional = fromEntries(item);
    else Object.defineProperty(result, field.key, { value: item, enumerable: true });
  }
  if (layout.mode === "wrapper") return result.value;
  if (layout.mode === "map") return fromEntries(result.entries);
  return additional === undefined ? result : { ...additional, ...result };
}

function wireOccurrence(occurrence: Occurrence, compact: boolean) {
  const { eventId, data, timestamp, cursor = "", truncated = false } = occurrence;
  if (!compact) return { ...occurrence, cursor, truncated };
  const ms = timestampMs(timestamp);
  const cursorIsEventId = cursor !== "" && cursor === eventId;
  return {
    eventId, data, truncated, cursorIsEventId,
    ...(ms === undefined ? { timestamp } : { timestampMs: ms }),
    ...(cursor === "" || cursorIsEventId ? {} : { cursor }),
  };
}

export class BoundMethod {
  readonly bindings: CapnpBindings;
  readonly method: Method;
  readonly result: Layout;
  readonly iface: bigint;
  readonly cursor: number;
  private readonly compact: boolean;

  constructor(bindings: CapnpBindings, method: Method) {
    this.bindings = bindings;
    this.method = method;
    this.result = required(bindings.types[method.result], method.result);
    this.compact = this.result.fields.some((field) => field.name === "timestampMs");
    this.iface = BigInt(method.iface ?? 0);
    this.cursor = method.input === undefined ? 0 : 1;
  }

  initParams(root: Pointer, input: unknown): Struct {
    const event = this.method.kind === "event" || this.method.kind === "batch";
    const p = initStructAtPtr(root, new ObjectSize(event ? 16 : 0, this.cursor + (event ? 2 : 0)));
    if (this.method.input !== undefined) writeField(this.bindings, p, 0, this.method.input, input);
    else if (Object.keys(object(input)).length > 0) throw new TypeError("Expected empty input.");
    return p;
  }

  readInput(p: Struct) {
    try {
      const value = this.method.input === undefined ? {} : readField(this.bindings, p, 0, this.method.input);
      return { ok: true as const, value };
    } catch {
      return { ok: false as const, reason: "Invalid typed input." };
    }
  }

  writeOutcome(parent: Struct, outcome: Outcome<unknown, unknown>): void {
    writeOutcomeStruct(this.bindings, this.result, initChildStruct(parent, 0, size(this.result)), outcome);
  }

  readOutcome(source: Struct): Outcome<unknown, unknown> {
    return readOutcomeStruct(this.bindings, this.result, source);
  }

  writeOccurrence(parent: Struct, occurrence: Occurrence): void {
    writeStruct(this.bindings, initChildStruct(parent, 0, size(this.result)), this.result, wireOccurrence(occurrence, this.compact));
  }

  writeOccurrences(parent: Struct, items: readonly Occurrence[]): void {
    writeField(this.bindings, parent, 0, `List(${this.method.result})`, items.map((item) => wireOccurrence(item, this.compact)));
  }

  readOccurrences(parent: Struct): Occurrence[] {
    const list = utils.getList(0, listClass(this.bindings, this.method.result), parent);
    if (list.length === 0 || list.length > CAPNP_MAX_BATCH_SIZE) throw new RangeError("Invalid occurrence batch size.");
    return list.map((item) => {
      if (!(item instanceof Struct)) throw new TypeError("Invalid occurrence.");
      return this.readOccurrence(item);
    });
  }

  readOccurrence(source: Struct): Occurrence {
    const wire = object(readStruct(this.bindings, source, this.result));
    const { eventId, data, truncated } = wire;
    const timestamp = typeof wire.timestampMs === "number" ? timestampText(wire.timestampMs) : wire.timestamp;
    const cursor = wire.cursorIsEventId === true ? eventId : wire.cursor;
    if (typeof eventId !== "string" || (wire.cursorIsEventId === true && !eventId) || typeof timestamp !== "string" || !timestamp) {
      throw new TypeError("Invalid occurrence.");
    }
    return {
      eventId, name: this.method.id, data, timestamp,
      ...(typeof cursor === "string" && cursor !== "" ? { cursor } : {}),
      ...(truncated === true ? { truncated } : {}),
    };
  }
}

interface ServiceCapability {
  readonly id: string;
  readonly audience: readonly string[];
  readonly finishAfterCancel?: boolean | undefined;
  readonly forwardedTo?: unknown;
}

export function writeOutcomeStruct(
  bindings: CapnpBindings,
  layout: Layout,
  target: Struct,
  outcome: Outcome<unknown, unknown>,
): void {
  const tag = required(layout.tag, "outcome tag") * 2;
  if (!isCallFailure(outcome)) {
    try {
      const name = outcome.ok ? "value" : "failure";
      const field = required(layout.fields.find((f) => f.name === name), "outcome");
      utils.setUint16(tag, required(field.arm, "outcome arm"), target);
      writeField(bindings, target, field.offset, field.type, outcome.ok ? outcome.value : outcome.error);
      return;
    } catch {
      outcome = callFailure("internal", "Invalid typed outcome.");
    }
  }
  const failure = required(layout.fields.find((f) => f.name === "callFailure"), "callFailure");
  utils.setUint16(tag, required(failure.arm, "callFailure arm"), target);
  writeCallFailure(initChildStruct(target, failure.offset, SIZE.CallFailure), outcome);
}

export function readOutcomeStruct(bindings: CapnpBindings, layout: Layout, source: Struct): Outcome<unknown, unknown> {
  try {
    const field = selectedField(layout, source);
    if (field.name === "callFailure") return readCallFailure(readChildStruct(source, field.offset));
    const value = readField(bindings, source, field.offset, field.type);
    if (field.name === "value") return ok(value);
    if (field.name === "failure") return { ok: false, error: value };
  } catch {
    return callFailure("internal", "Invalid typed outcome.");
  }
  return callFailure("internal", "Unknown outcome arm.");
}

export function resolveCapabilityEntries(bindings: CapnpBindings, target: string): readonly CapnpCapabilityEntry[] {
  const service = bindings.services?.[target];
  if (service !== undefined) {
    const byId = new Map<string, CapnpCapabilityEntry>();
    for (const method of service.methods) {
      if (method.kind === "invoke" || (method.kind === "call" && !byId.has(method.id))) {
        byId.set(method.id, {
          id: method.id,
          ...(method.input === undefined ? {} : { input: method.input }),
          result: method.result,
        });
      }
    }
    return [...byId.values()];
  }
  const caps = bindings.capabilities?.[target];
  if (caps !== undefined) return caps;
  throw new TypeError(`No Cap'n Proto bindings for target "${target}".`);
}

export function bindService(options: BindingOptions, capabilities: readonly ServiceCapability[] = []) {
  const { bindings, target = "api" } = options;
  if (bindings === undefined) return undefined;
  const service = required(bindings.services?.[target], target);
  const handle = required(bindings.handle, "handle");
  const methods = service.methods.map((method) => new BoundMethod(bindings, method));
  const ordinary = new Set(capabilities
    .filter((cap) => cap.audience.includes(target) && cap.forwardedTo === undefined && !cap.finishAfterCancel)
    .map((cap) => cap.id));
  return {
    id: BigInt(service.id),
    cancellableInvokes: service.methods.filter((m) => m.kind === "invoke" && ordinary.has(m.id)).map((m) => m.id),
    handle: BigInt(handle),
    byOrdinal: (ordinal: number) => methods.find((m) => m.method.ordinal === ordinal),
    find: (kind: string, id: string) => methods.find((m) => m.method.kind === kind && m.method.id === id),
  };
}

export type BoundService = ReturnType<typeof bindService>;

function isOffset(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isField(field: unknown): field is Field {
  return isJsonObject(field) && typeof field.name === "string" && typeof field.key === "string" &&
    typeof field.type === "string" && isOffset(field.offset) &&
    (field.arm === undefined || isOffset(field.arm)) && (field.presence === undefined || isOffset(field.presence)) &&
    (field.extra === undefined || typeof field.extra === "boolean") &&
    (field.optional === undefined || typeof field.optional === "boolean") &&
    (field.nullable === undefined || typeof field.nullable === "boolean");
}

function isMethod(method: unknown): method is Method {
  return isJsonObject(method) && typeof method.id === "string" && isOffset(method.ordinal) &&
    typeof method.result === "string" && (method.input === undefined || typeof method.input === "string") &&
    (method.kind === "state" || method.kind === "invoke" ? method.iface === undefined :
      (method.kind === "call" || method.kind === "event" || method.kind === "batch") && typeof method.iface === "string");
}

function isCapabilityEntry(entry: unknown): entry is CapnpCapabilityEntry {
  return isJsonObject(entry) && typeof entry.id === "string" && typeof entry.result === "string" &&
    (entry.input === undefined || typeof entry.input === "string");
}

function isBindings(value: unknown): value is CapnpBindings {
  if (!isJsonObject(value) || !isJsonObject(value.types) || !isJsonObject(value.enums)) return false;
  const hasRpc = value.services !== undefined && value.handle !== undefined;
  const hasMessagesOnly = value.capabilities !== undefined;
  if (!hasRpc && !hasMessagesOnly) return false;
  if (value.handle !== undefined && typeof value.handle !== "string") return false;
  if (value.services !== undefined) {
    if (!isJsonObject(value.services) || !Object.values(value.services).every((s) => isJsonObject(s) && typeof s.id === "string" &&
      Array.isArray(s.methods) && s.methods.every(isMethod))) return false;
  }
  if (value.capabilities !== undefined) {
    if (!isJsonObject(value.capabilities) || !Object.values(value.capabilities).every((list) =>
      Array.isArray(list) && list.every(isCapabilityEntry))) return false;
  }
  return Object.values(value.types).every((t) => isJsonObject(t) && isOffset(t.words) && isOffset(t.pointers) &&
      (t.tag === undefined || isOffset(t.tag)) && (t.mode === undefined || typeof t.mode === "string") &&
      Array.isArray(t.fields) && t.fields.every(isField)) &&
    Object.values(value.enums).every((e) => Array.isArray(e) && e.every((v) => typeof v === "string"));
}

export function parseCapnpBindings(text: string): CapnpBindings {
  const value: unknown = JSON.parse(text);
  if (!isBindings(value)) throw new TypeError("Invalid Cap'n Proto bindings.");
  return value;
}
