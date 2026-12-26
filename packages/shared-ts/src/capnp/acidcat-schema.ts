import { ObjectSize } from "capnp-typescript/wire";
import type { Struct } from "capnp-typescript/wire";
import {
  initChildStruct,
  initStructAtPtr,
  readChildStruct,
  readDataBytes,
  readInterfaceCapIndex,
  readRootStruct,
  writeDataBytes,
  writeInterfaceField,
} from "capnp-typescript/rpc";
import { CALL_FAILURE_KINDS, callFailure, normalizeCallFailure } from "@acid-cat/spec-ts";
import type { Availability, CallFailure, CallFailureKind, Occurrence } from "@acid-cat/spec-ts";

export {
  initChildStruct,
  initStructAtPtr,
  readChildStruct,
  readDataBytes,
  readInterfaceCapIndex,
  readRootStruct,
  writeDataBytes,
  writeInterfaceField,
};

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
export const EVENT_SINK_METHOD = { occurrence: 0, end: 1, occurrences: 2 } as const;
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
  WaitResult: new ObjectSize(8, 1),
  OnePtr: new ObjectSize(0, 1),
  TwoPtrs: new ObjectSize(0, 2),
  AuthResults: new ObjectSize(8, 3),
  SubscribeParams: new ObjectSize(16, 4),
  RegisterAttachmentParams: new ObjectSize(0, 3),
  ReadParams: new ObjectSize(8, 0),
  ReadResults: new ObjectSize(8, 1),
} as const;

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

export function callFailureKindToOrdinal(kind: CallFailureKind): number {
  const index = CALL_FAILURE_KINDS.indexOf(kind);
  return index >= 0 ? index : 7;
}

export function ordinalToCallFailureKind(ordinal: number): CallFailureKind {
  return CALL_FAILURE_KINDS[ordinal] ?? "internal";
}

export function writeCallFailure(target: Struct, failure: CallFailure): void {
  const normalized = normalizeCallFailure(failure);
  target.setUint16(0, callFailureKindToOrdinal(normalized.kind));
  target.setText(0, normalized.message);
  if (normalized.retryAfterSeconds !== undefined) {
    target.setBool(16, true);
    target.setUint64(8, BigInt(normalized.retryAfterSeconds));
  } else {
    target.setBool(16, false);
    target.setUint64(8, 0n);
  }
}

export function readCallFailure(source: Struct): CallFailure {
  const kind = ordinalToCallFailureKind(source.getUint16(0));
  const message = source.getText(0);
  const hasRetry = source.getBool(16);
  if (hasRetry) {
    const raw = source.getUint64(8);
    const seconds = raw <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(raw) : Number.MAX_SAFE_INTEGER;
    return callFailure(kind, message, { retryAfterSeconds: seconds });
  }
  return callFailure(kind, message);
}

export function writeOutcome(target: Struct, outcome: WireOutcome): void {
  if (outcome.tag === "value") {
    target.setUint16(0, 0);
    writeDataBytes(target, 0, outcome.bytes);
  } else if (outcome.tag === "failure") {
    target.setUint16(0, 1);
    writeDataBytes(target, 0, outcome.bytes);
  } else {
    target.setUint16(0, 2);
    const cf = initChildStruct(target, 0, SIZE.CallFailure);
    writeCallFailure(cf, outcome.callFailure);
  }
}

export function readOutcome(source: Struct): WireOutcome {
  const disc = source.getUint16(0);
  if (disc === 0) return { tag: "value", bytes: readDataBytes(source, 0) };
  if (disc === 1) return { tag: "failure", bytes: readDataBytes(source, 0) };
  return { tag: "callFailure", callFailure: readCallFailure(readChildStruct(source, 0)) };
}

export function writeCapabilityInfo(target: Struct, info: WireCapabilityInfo): void {
  target.setText(0, info.id);
  const avail = initChildStruct(target, 1, SIZE.Availability);
  avail.setBool(0, info.availability.available);
  avail.setText(0, info.availability.available ? "" : info.availability.reason);
  target.setBool(0, info.hasState);
  if (info.readOnly !== undefined) {
    target.setBool(1, true);
    target.setBool(2, info.readOnly);
  }
  if (info.destructive !== undefined) {
    target.setBool(3, true);
    target.setBool(4, info.destructive);
  }
  if (info.idempotent !== undefined) {
    target.setBool(5, true);
    target.setBool(6, info.idempotent);
  }
}

export function readCapabilityInfo(source: Struct): WireCapabilityInfo {
  const id = source.getText(0);
  const avail = readChildStruct(source, 1);
  const available = avail.getBool(0);
  const availability: Availability = available ? { available: true } : { available: false, reason: avail.getText(0) };
  const hasState = source.getBool(0);
  const readOnly = source.getBool(1) ? source.getBool(2) : undefined;
  const destructive = source.getBool(3) ? source.getBool(4) : undefined;
  const idempotent = source.getBool(5) ? source.getBool(6) : undefined;
  return { id, availability, hasState, readOnly, destructive, idempotent };
}

export function writeCapabilityInfoList(parent: Struct, pointerIndex: number, items: readonly WireCapabilityInfo[]): void {
  const list = parent.initCompositeList(pointerIndex, items.length, SIZE.CapabilityInfo);
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item !== undefined) writeCapabilityInfo(list.getStruct(i), item);
  }
}

export function readCapabilityInfoList(parent: Struct, pointerIndex: number): WireCapabilityInfo[] {
  if (!parent.hasPointer(pointerIndex)) return [];
  const list = parent.getList(pointerIndex);
  const out: WireCapabilityInfo[] = [];
  for (let i = 0; i < list.length; i++) out.push(readCapabilityInfo(list.getStruct(i)));
  return out;
}

export function writeEventInfoList(parent: Struct, pointerIndex: number, ids: readonly string[]): void {
  const list = parent.initCompositeList(pointerIndex, ids.length, SIZE.EventInfo);
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    if (id !== undefined) list.getStruct(i).setText(0, id);
  }
}

export function readEventInfoList(parent: Struct, pointerIndex: number): string[] {
  if (!parent.hasPointer(pointerIndex)) return [];
  const list = parent.getList(pointerIndex);
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) out.push(list.getStruct(i).getText(0));
  return out;
}

export function writeHeaderList(parent: Struct, pointerIndex: number, headers: readonly WireHeader[]): void {
  const list = parent.initCompositeList(pointerIndex, headers.length, SIZE.Header);
  for (let i = 0; i < headers.length; i++) {
    const h = headers[i];
    if (h !== undefined) {
      const item = list.getStruct(i);
      item.setText(0, h.name);
      item.setText(1, h.value);
    }
  }
}

export function readHeaderList(parent: Struct, pointerIndex: number): WireHeader[] {
  if (!parent.hasPointer(pointerIndex)) return [];
  const list = parent.getList(pointerIndex);
  const out: WireHeader[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = list.getStruct(i);
    out.push({ name: item.getText(0), value: item.getText(1) });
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
  target.setText(0, occurrence.eventId);
  target.setText(1, occurrence.name);
  target.setText(2, occurrence.timestamp);
  writeDataBytes(target, 3, encodeJsonBytes(occurrence.data));
  if (occurrence.cursor !== undefined && occurrence.cursor.length > 0) {
    target.setText(4, occurrence.cursor);
  }
  target.setBool(0, occurrence.truncated === true);
}

export function readOccurrence(source: Struct): Occurrence {
  const eventId = source.getText(0);
  const name = source.getText(1);
  const timestamp = source.getText(2);
  const decoded = decodeJsonBytes(readDataBytes(source, 3));
  const data = decoded.ok ? decoded.value : {};
  const rawCursor = source.hasPointer(4) ? source.getText(4) : undefined;
  const cursor = rawCursor !== undefined && rawCursor.length > 0 ? rawCursor : undefined;
  const truncated = source.getBool(0);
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
    target.setUint16(0, 0);
  } else {
    target.setUint16(0, 1);
    const cf = initChildStruct(target, 0, SIZE.CallFailure);
    writeCallFailure(cf, end.callFailure);
  }
}

export function readSubscriptionEnd(source: Struct): WireSubscriptionEnd {
  const disc = source.getUint16(0);
  if (disc === 0) return { tag: "complete" };
  return { tag: "callFailure", callFailure: readCallFailure(readChildStruct(source, 0)) };
}

export function writeCapabilityUpdate(target: Struct, update: WireCapabilityUpdate): void {
  if (update.tag === "availability") {
    target.setUint16(0, 0);
    writeCapabilityInfoList(target, 0, update.capabilities);
  } else {
    target.setUint16(0, 1);
    const st = initChildStruct(target, 0, SIZE.StateUpdate);
    st.setText(0, update.id);
    writeDataBytes(st, 1, update.valueBytes);
  }
}

export function readCapabilityUpdate(source: Struct): WireCapabilityUpdate {
  const disc = source.getUint16(0);
  if (disc === 0) return { tag: "availability", capabilities: readCapabilityInfoList(source, 0) };
  const st = readChildStruct(source, 0);
  return { tag: "state", id: st.getText(0), valueBytes: readDataBytes(st, 1) };
}

export function writeAttachmentMeta(target: Struct, meta: WireAttachmentMeta): void {
  target.setText(0, meta.handle);
  target.setText(1, meta.name);
  target.setText(2, meta.mediaType);
  target.setUint64(0, BigInt(meta.size));
  if (meta.etag !== undefined && meta.etag.length > 0) {
    target.setText(3, meta.etag);
  }
  if (meta.sha256 !== undefined && meta.sha256.length > 0) {
    target.setText(4, meta.sha256);
  }
}

export function readAttachmentMeta(source: Struct): WireAttachmentMeta {
  const handle = source.getText(0);
  const name = source.getText(1);
  const mediaType = source.getText(2);
  const size = Number(source.getUint64(0));
  const rawEtag = source.hasPointer(3) ? source.getText(3) : undefined;
  const etag = rawEtag !== undefined && rawEtag.length > 0 ? rawEtag : undefined;
  const rawSha = source.hasPointer(4) ? source.getText(4) : undefined;
  const sha256 = rawSha !== undefined && rawSha.length > 0 ? rawSha : undefined;
  return { handle, name, mediaType, size, etag, sha256 };
}
