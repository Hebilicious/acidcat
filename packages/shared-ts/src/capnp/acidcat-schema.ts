import { CompositeList, ObjectSize, Pointer, PointerType, Struct, utils } from "capnp-es";
import { CALL_FAILURE_KINDS, callFailure, normalizeCallFailure } from "@acid-cat/spec-ts";
import type { Availability, CallFailure, CallFailureKind, Occurrence } from "@acid-cat/spec-ts";

/** Canonical 64-bit Cap'n Proto interface IDs compiled from `schemas/acidcat.capnp`. */
export const ACIDCAT_IFACE = {
  Gate: 0xae62964f1f8ec3b4n,
  Session: 0xea5f34cc0ed96850n,
  ActiveCall: 0xf0b2e3f1796e8767n,
  EventSink: 0xeaad35d488c0bbcbn,
  SubscriptionHandle: 0xde15b2982a791311n,
  CapabilityWatchSink: 0x81b6dd38105d7e03n,
  AttachmentWriter: 0xf91bfc2944b48d2bn,
  Attachment: 0xe039281ed0096df7n,
} as const;

export const GATE_METHOD = { authenticate: 0 } as const;

export const SESSION_METHOD = {
  listCapabilities: 0,
  listEvents: 1,
  startCall: 2,
  subscribe: 3,
  getState: 4,
  watchCapabilities: 5,
  registerAttachment: 6,
  openAttachment: 7,
  releaseAttachment: 8,
  close: 9,
} as const;

export const ACTIVE_CALL_METHOD = { wait: 0, cancel: 1 } as const;
export const EVENT_SINK_METHOD = { occurrence: 0, end: 1 } as const;
export const SUBSCRIPTION_HANDLE_METHOD = { cancel: 0 } as const;
export const CAPABILITY_WATCH_SINK_METHOD = { update: 0, end: 1 } as const;
export const ATTACHMENT_WRITER_METHOD = { write: 0, finish: 1, abort: 2 } as const;
export const ATTACHMENT_METHOD = { meta: 0, read: 1 } as const;

/** Exact ObjectSize(dataBytes, pointerCount) layouts from `capnp compile -o- schemas/acidcat.capnp`. */
export const SIZE = {
  CallFailure: new ObjectSize(16, 1),
  Outcome: new ObjectSize(8, 1),
  Availability: new ObjectSize(8, 1),
  CapabilityInfo: new ObjectSize(8, 2),
  EventInfo: new ObjectSize(0, 1),
  Occurrence: new ObjectSize(8, 5),
  SubscriptionEnd: new ObjectSize(8, 1),
  SubscribeResult: new ObjectSize(8, 1),
  StateResult: new ObjectSize(8, 1),
  StateUpdate: new ObjectSize(0, 2),
  CapabilityUpdate: new ObjectSize(8, 1),
  AttachmentMeta: new ObjectSize(8, 5),
  AttachmentMetaResult: new ObjectSize(8, 1),
  AttachmentWriteResult: new ObjectSize(8, 1),
  AttachmentOpenResult: new ObjectSize(8, 1),
  Header: new ObjectSize(0, 2),
  AuthRefusal: new ObjectSize(8, 1),
  Empty: new ObjectSize(0, 0),
  OnePtr: new ObjectSize(0, 1),
  TwoPtrs: new ObjectSize(0, 2),
  AuthResults: new ObjectSize(8, 2),
  SubscribeParams: new ObjectSize(16, 4),
  RegisterAttachmentParams: new ObjectSize(0, 3),
  ReadParams: new ObjectSize(8, 0),
  ReadResults: new ObjectSize(8, 1),
} as const;

class RawStruct extends Struct {
  static override readonly _capnp = { displayName: "Struct", id: "0", size: new ObjectSize(0, 0) };
}

class CapabilityInfoStruct extends Struct {
  static override readonly _capnp = { displayName: "CapabilityInfo", id: "c93594399bfa3cff", size: SIZE.CapabilityInfo };
}
const CapabilityInfoList = CompositeList(CapabilityInfoStruct);

class EventInfoStruct extends Struct {
  static override readonly _capnp = { displayName: "EventInfo", id: "ebae97cc0e948a57", size: SIZE.EventInfo };
}
const EventInfoList = CompositeList(EventInfoStruct);

class HeaderStruct extends Struct {
  static override readonly _capnp = { displayName: "Header", id: "9fb96b4908ba18c9", size: SIZE.Header };
}
const HeaderList = CompositeList(HeaderStruct);

export interface WireCapabilityInfo {
  readonly id: string;
  readonly availability: Availability;
  readonly hasState: boolean;
  readonly readOnly?: boolean | undefined;
  readonly destructive?: boolean | undefined;
  readonly idempotent?: boolean | undefined;
}

export interface WireAttachmentMeta {
  readonly handle: string;
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly etag?: string | undefined;
  readonly sha256?: string | undefined;
}

export interface WireHeader {
  readonly name: string;
  readonly value: string;
}

export interface WireAuthRefusal {
  readonly status: number;
  readonly message: string;
}

export type WireOutcome =
  | { readonly tag: "value"; readonly bytes: Uint8Array }
  | { readonly tag: "failure"; readonly bytes: Uint8Array }
  | { readonly tag: "callFailure"; readonly callFailure: CallFailure };

export type WireSubscriptionEnd =
  | { readonly tag: "complete" }
  | { readonly tag: "callFailure"; readonly callFailure: CallFailure };

export type WireCapabilityUpdate =
  | { readonly tag: "availability"; readonly capabilities: readonly WireCapabilityInfo[] }
  | { readonly tag: "state"; readonly id: string; readonly valueBytes: Uint8Array };

export function initStructAtPtr(ptr: Pointer, size: ObjectSize): Struct {
  const s = new Struct(ptr.segment, ptr.byteOffset);
  utils.initStruct(size, s);
  return s;
}

export function initChildStruct(parent: Struct, pointerIndex: number, size: ObjectSize): Struct {
  const ptr = utils.getPointer(pointerIndex, parent);
  return initStructAtPtr(ptr, size);
}

export function readRootStruct(ptr: Pointer): Struct {
  return utils.getAs(RawStruct, ptr);
}

export function readChildStruct(parent: Struct, pointerIndex: number): Struct {
  return utils.getAs(RawStruct, utils.getPointer(pointerIndex, parent));
}

export function writeDataBytes(parent: Struct, pointerIndex: number, bytes: Uint8Array): void {
  const data = utils.initData(pointerIndex, bytes.byteLength, parent);
  data.copyBuffer(bytes);
}

export function readDataBytes(parent: Struct, pointerIndex: number): Uint8Array {
  const ptr = utils.getPointer(pointerIndex, parent);
  if (utils.isNull(ptr)) return new Uint8Array(0);
  const data = utils.getData(pointerIndex, parent);
  return data.toUint8Array();
}

export function writeInterfaceField(parent: Struct, pointerIndex: number, capIndex: number): void {
  utils.setInterfacePointer(capIndex, utils.getPointer(pointerIndex, parent));
}

export function readInterfaceCapIndex(parent: Struct, pointerIndex: number): number | undefined {
  const ptr = utils.getPointer(pointerIndex, parent);
  if (utils.isNull(ptr) || utils.getPointerType(ptr) !== PointerType.OTHER) return undefined;
  return utils.getCapabilityId(ptr);
}

export function callFailureKindToOrdinal(kind: CallFailureKind): number {
  const index = CALL_FAILURE_KINDS.indexOf(kind);
  return index >= 0 ? index : 7;
}

export function ordinalToCallFailureKind(ordinal: number): CallFailureKind {
  return CALL_FAILURE_KINDS[ordinal] ?? "internal";
}

export function writeCallFailure(target: Struct, failure: CallFailure): void {
  const normalized = normalizeCallFailure(failure);
  utils.setUint16(0, callFailureKindToOrdinal(normalized.kind), target);
  utils.setText(0, normalized.message, target);
  if (normalized.retryAfterSeconds !== undefined) {
    utils.setBit(16, true, target);
    utils.setUint64(8, BigInt(normalized.retryAfterSeconds), target);
  } else {
    utils.setBit(16, false, target);
    utils.setUint64(8, 0n, target);
  }
}

export function readCallFailure(source: Struct): CallFailure {
  const kind = ordinalToCallFailureKind(utils.getUint16(0, source));
  const message = utils.getText(0, source);
  const hasRetry = utils.getBit(16, source);
  if (hasRetry) {
    const raw = utils.getUint64(8, source);
    const seconds = raw <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(raw) : Number.MAX_SAFE_INTEGER;
    return callFailure(kind, message, { retryAfterSeconds: seconds });
  }
  return callFailure(kind, message);
}

export function writeOutcome(target: Struct, outcome: WireOutcome): void {
  if (outcome.tag === "value") {
    utils.setUint16(0, 0, target);
    writeDataBytes(target, 0, outcome.bytes);
  } else if (outcome.tag === "failure") {
    utils.setUint16(0, 1, target);
    writeDataBytes(target, 0, outcome.bytes);
  } else {
    utils.setUint16(0, 2, target);
    const cf = initChildStruct(target, 0, SIZE.CallFailure);
    writeCallFailure(cf, outcome.callFailure);
  }
}

export function readOutcome(source: Struct): WireOutcome {
  const disc = utils.getUint16(0, source);
  if (disc === 0) return { tag: "value", bytes: readDataBytes(source, 0) };
  if (disc === 1) return { tag: "failure", bytes: readDataBytes(source, 0) };
  return { tag: "callFailure", callFailure: readCallFailure(readChildStruct(source, 0)) };
}

export function writeCapabilityInfo(target: Struct, info: WireCapabilityInfo): void {
  utils.setText(0, info.id, target);
  const avail = initChildStruct(target, 1, SIZE.Availability);
  utils.setBit(0, info.availability.available, avail);
  utils.setText(0, info.availability.available ? "" : info.availability.reason, avail);
  utils.setBit(0, info.hasState, target);
  if (info.readOnly !== undefined) {
    utils.setBit(1, true, target);
    utils.setBit(2, info.readOnly, target);
  }
  if (info.destructive !== undefined) {
    utils.setBit(3, true, target);
    utils.setBit(4, info.destructive, target);
  }
  if (info.idempotent !== undefined) {
    utils.setBit(5, true, target);
    utils.setBit(6, info.idempotent, target);
  }
}

export function readCapabilityInfo(source: Struct): WireCapabilityInfo {
  const id = utils.getText(0, source);
  const avail = readChildStruct(source, 1);
  const available = utils.getBit(0, avail);
  const availability: Availability = available ? { available: true } : { available: false, reason: utils.getText(0, avail) };
  const hasState = utils.getBit(0, source);
  const readOnly = utils.getBit(1, source) ? utils.getBit(2, source) : undefined;
  const destructive = utils.getBit(3, source) ? utils.getBit(4, source) : undefined;
  const idempotent = utils.getBit(5, source) ? utils.getBit(6, source) : undefined;
  return { id, availability, hasState, readOnly, destructive, idempotent };
}

export function writeCapabilityInfoList(parent: Struct, pointerIndex: number, items: readonly WireCapabilityInfo[]): void {
  const list = utils.initList(pointerIndex, CapabilityInfoList, items.length, parent);
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item !== undefined) writeCapabilityInfo(list.at(i), item);
  }
}

export function readCapabilityInfoList(parent: Struct, pointerIndex: number): WireCapabilityInfo[] {
  const ptr = utils.getPointer(pointerIndex, parent);
  if (utils.isNull(ptr)) return [];
  const list = new CapabilityInfoList(ptr.segment, ptr.byteOffset);
  const out: WireCapabilityInfo[] = [];
  for (let i = 0; i < list.length; i++) out.push(readCapabilityInfo(list.at(i)));
  return out;
}

export function writeEventInfoList(parent: Struct, pointerIndex: number, ids: readonly string[]): void {
  const list = utils.initList(pointerIndex, EventInfoList, ids.length, parent);
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    if (id !== undefined) utils.setText(0, id, list.at(i));
  }
}

export function readEventInfoList(parent: Struct, pointerIndex: number): string[] {
  const ptr = utils.getPointer(pointerIndex, parent);
  if (utils.isNull(ptr)) return [];
  const list = new EventInfoList(ptr.segment, ptr.byteOffset);
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) out.push(utils.getText(0, list.at(i)));
  return out;
}

export function writeHeaderList(parent: Struct, pointerIndex: number, headers: readonly WireHeader[]): void {
  const list = utils.initList(pointerIndex, HeaderList, headers.length, parent);
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i];
    if (h !== undefined) {
      const item = list.at(i);
      utils.setText(0, h.name, item);
      utils.setText(1, h.value, item);
    }
  }
}

export function readHeaderList(parent: Struct, pointerIndex: number): WireHeader[] {
  const ptr = utils.getPointer(pointerIndex, parent);
  if (utils.isNull(ptr)) return [];
  const list = new HeaderList(ptr.segment, ptr.byteOffset);
  const out: WireHeader[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = list.at(i);
    out.push({ name: utils.getText(0, item), value: utils.getText(1, item) });
  }
  return out;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export function encodeJsonBytes(value: unknown): Uint8Array {
  return textEncoder.encode(JSON.stringify(value));
}

export function decodeJsonBytes(bytes: Uint8Array): { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly reason: string } {
  if (bytes.byteLength === 0) return { ok: true, value: {} };
  try {
    const text = textDecoder.decode(bytes);
    const parsed: unknown = JSON.parse(text);
    return { ok: true, value: parsed };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}

export function writeOccurrence(target: Struct, occurrence: Occurrence): void {
  utils.setText(0, occurrence.eventId, target);
  utils.setText(1, occurrence.name, target);
  utils.setText(2, occurrence.timestamp, target);
  writeDataBytes(target, 3, encodeJsonBytes(occurrence.data));
  if (occurrence.cursor !== undefined && occurrence.cursor.length > 0) {
    utils.setText(4, occurrence.cursor, target);
  }
  utils.setBit(0, occurrence.truncated === true, target);
}

export function readOccurrence(source: Struct): Occurrence {
  const eventId = utils.getText(0, source);
  const name = utils.getText(1, source);
  const timestamp = utils.getText(2, source);
  const decoded = decodeJsonBytes(readDataBytes(source, 3));
  const data = decoded.ok ? decoded.value : {};
  const rawCursor = utils.isNull(utils.getPointer(4, source)) ? undefined : utils.getText(4, source);
  const cursor = rawCursor !== undefined && rawCursor.length > 0 ? rawCursor : undefined;
  const truncated = utils.getBit(0, source);
  return {
    eventId,
    name,
    timestamp,
    data,
    ...(cursor === undefined ? {} : { cursor }),
    ...(truncated ? { truncated: true as const } : {}),
  };
}

export function writeSubscriptionEnd(target: Struct, end: WireSubscriptionEnd): void {
  if (end.tag === "complete") {
    utils.setUint16(0, 0, target);
  } else {
    utils.setUint16(0, 1, target);
    const cf = initChildStruct(target, 0, SIZE.CallFailure);
    writeCallFailure(cf, end.callFailure);
  }
}

export function readSubscriptionEnd(source: Struct): WireSubscriptionEnd {
  const disc = utils.getUint16(0, source);
  if (disc === 0) return { tag: "complete" };
  return { tag: "callFailure", callFailure: readCallFailure(readChildStruct(source, 0)) };
}

export function writeCapabilityUpdate(target: Struct, update: WireCapabilityUpdate): void {
  if (update.tag === "availability") {
    utils.setUint16(0, 0, target);
    writeCapabilityInfoList(target, 0, update.capabilities);
  } else {
    utils.setUint16(0, 1, target);
    const st = initChildStruct(target, 0, SIZE.StateUpdate);
    utils.setText(0, update.id, st);
    writeDataBytes(st, 1, update.valueBytes);
  }
}

export function readCapabilityUpdate(source: Struct): WireCapabilityUpdate {
  const disc = utils.getUint16(0, source);
  if (disc === 0) return { tag: "availability", capabilities: readCapabilityInfoList(source, 0) };
  const st = readChildStruct(source, 0);
  return { tag: "state", id: utils.getText(0, st), valueBytes: readDataBytes(st, 1) };
}

export function writeAttachmentMeta(target: Struct, meta: WireAttachmentMeta): void {
  utils.setText(0, meta.handle, target);
  utils.setText(1, meta.name, target);
  utils.setText(2, meta.mediaType, target);
  utils.setUint64(0, BigInt(meta.size), target);
  if (meta.etag !== undefined && meta.etag.length > 0) {
    utils.setText(3, meta.etag, target);
  }
  if (meta.sha256 !== undefined && meta.sha256.length > 0) {
    utils.setText(4, meta.sha256, target);
  }
}

export function readAttachmentMeta(source: Struct): WireAttachmentMeta {
  const handle = utils.getText(0, source);
  const name = utils.getText(1, source);
  const mediaType = utils.getText(2, source);
  const size = Number(utils.getUint64(0, source));
  const rawEtag = utils.isNull(utils.getPointer(3, source)) ? undefined : utils.getText(3, source);
  const etag = rawEtag !== undefined && rawEtag.length > 0 ? rawEtag : undefined;
  const rawSha = utils.isNull(utils.getPointer(4, source)) ? undefined : utils.getText(4, source);
  const sha256 = rawSha !== undefined && rawSha.length > 0 ? rawSha : undefined;
  return { handle, name, mediaType, size, etag, sha256 };
}
