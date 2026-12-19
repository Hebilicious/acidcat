import { Pointer, TextList, utils } from "capnp-es";
import { Exception_Type } from "capnp-es/capnp/rpc";
import {
  ATTACHMENT_MAX_BYTES_DEFAULT,
  CAPNP_ATTACHMENT_CHUNK_BYTES_DEFAULT,
  CAPNP_AUTH_TIMEOUT_MS_DEFAULT,
  CAPNP_EVENT_BUFFER_LIMIT_DEFAULT,
  CAPNP_MAX_BATCH_SIZE,
  callFailure,
  isCallFailure,
  normalizeAttachmentMediaType,
  sanitizeAttachmentName,
} from "@acid-cat/spec-ts";
import type { Availability, CallFailure, Occurrence, Outcome, Resume } from "@acid-cat/spec-ts";

import {
  ACIDCAT_IFACE,
  ACTIVE_CALL_METHOD,
  ATTACHMENT_METHOD,
  ATTACHMENT_WRITER_METHOD,
  CAPABILITY_WATCH_SINK_METHOD,
  decodeJsonBytes,
  encodeJsonBytes,
  EVENT_SINK_METHOD,
  GATE_METHOD,
  initChildStruct,
  initStructAtPtr,
  readDataBytes,
  readHeaderList,
  readInterfaceCapIndex,
  readRootStruct,
  SESSION_METHOD,
  SIZE,
  SUBSCRIPTION_HANDLE_METHOD,
  writeAttachmentMeta,
  writeCallFailure,
  writeCapabilityInfoList,
  writeCapabilityUpdate,
  writeEventInfoList,
  writeInterfaceField,
  writeOccurrence,
  writeOutcome,
  writeSubscriptionEnd,
} from "./acidcat-schema.ts";
import type {
  WireAttachmentMeta,
  WireCapabilityInfo,
  WireCapabilityUpdate,
  WireHeader,
  WireOutcome,
  WireSubscriptionEnd,
} from "./acidcat-schema.ts";
import type { BoundMethod, BoundService } from "./bindings.ts";
import { resolveCapnpLimits } from "./framing.ts";
import type { CapnpConnectionTransport, CapnpLimits } from "./framing.ts";
import { RpcConnection, RpcExceptionError } from "@acid-cat/capnp-ts/rpc";
import type { RpcCapability, RpcClientRef } from "@acid-cat/capnp-ts/rpc";
import { AttachmentError } from "../attachments.ts";
import type { AttachmentMeta, ClientAttachments } from "../attachments.ts";

export function capnpAttachmentAdapter(attachments: ClientAttachments, maxBytes?: number): CapnpAttachmentAdapter {
  return {
    maxBytes,
    put: async ({ name, mediaType, sha256, stream }) => {
      try {
        const meta = await attachments.put({
          name,
          mediaType,
          body: stream,
          maxBytes,
          expectedSha256: sha256,
        });
        return { ok: true, meta };
      } catch (error) {
        if (error instanceof AttachmentError && (error.code === "too-large" || error.code === "sha256-mismatch")) {
          return { ok: false, failure: callFailure("invalid-input", error.message) };
        }
        return { ok: false, failure: callFailure("internal", "Failed to store attachment.") };
      }
    },
    open: async (handle) => {
      const found = await attachments.get(handle);
      if (found === undefined) {
        return { ok: false, failure: callFailure("unknown-capability", "Attachment not found.") };
      }
      return { ok: true, meta: found, stream: found.body };
    },
    release: (handle) => attachments.release(handle),
  };
}

export interface CapnpSessionAdapter {
  readonly listCapabilities: () => Promise<readonly WireCapabilityInfo[]> | readonly WireCapabilityInfo[];
  readonly listEvents: () => Promise<readonly string[]> | readonly string[];
  readonly invoke: (id: string, input: unknown, signal: AbortSignal) => Promise<Outcome<unknown, unknown>>;
  readonly subscribe: (
    id: string,
    input: unknown,
    resume: Resume,
    signal: AbortSignal,
  ) => Promise<{ readonly ok: true; readonly stream: AsyncIterable<Occurrence> } | { readonly ok: false; readonly failure: CallFailure }>;
  readonly getState: (id: string) => Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly failure: CallFailure }>;
  readonly watchCapabilities?: (
    signal: AbortSignal,
  ) => Promise<{ readonly ok: true; readonly stream: AsyncIterable<WireCapabilityUpdate> } | { readonly ok: false; readonly failure: CallFailure }>;
  readonly attachments?: CapnpAttachmentAdapter | undefined;
  readonly close: () => Promise<void> | void;
}

export interface CapnpAttachmentAdapter {
  readonly maxBytes?: number | undefined;
  readonly put: (input: {
    readonly name: string;
    readonly mediaType: string;
    readonly sha256?: string | undefined;
    readonly stream: ReadableStream<Uint8Array>;
  }) => Promise<{ readonly ok: true; readonly meta: AttachmentMeta } | { readonly ok: false; readonly failure: CallFailure }>;
  readonly open: (handle: string) => Promise<
    | { readonly ok: true; readonly meta: AttachmentMeta; readonly stream: ReadableStream<Uint8Array> }
    | { readonly ok: false; readonly failure: CallFailure }
  >;
  readonly release: (handle: string) => Promise<void> | void;
}

export interface CapnpAuthRequest {
  readonly bearerToken: string;
  readonly metadata: readonly WireHeader[];
}

export type CapnpAuthDecision =
  | { readonly refused: false; readonly session: CapnpSessionAdapter }
  | { readonly refused: true; readonly status: number; readonly message: string };

export interface CapnpConnectionServerOptions {
  readonly mode: "gate" | "direct";
  readonly service?: BoundService;
  readonly authenticate?: ((request: CapnpAuthRequest) => Promise<CapnpAuthDecision> | CapnpAuthDecision) | undefined;
  readonly openDirectSession?: (() => Promise<CapnpSessionAdapter> | CapnpSessionAdapter) | undefined;
  readonly limits?: CapnpLimits | undefined;
  readonly bufferLimit?: number | undefined;
  readonly batchLimit?: number | undefined;
  readonly authTimeoutMs?: number | undefined;
  readonly attachmentChunkBytes?: number | undefined;
  readonly closing?: AbortSignal | undefined;
}

export interface CapnpServedConnection {
  readonly connection: RpcConnection;
  readonly closeGracefully: () => Promise<void>;
}

const SHA256_PATTERN = /^[0-9a-fA-F]{64}$/u;

function toWireOutcome(outcome: Outcome<unknown, unknown>): WireOutcome {
  if (isCallFailure(outcome)) return { tag: "callFailure", callFailure: outcome };
  if (outcome.ok) return { tag: "value", bytes: encodeJsonBytes(outcome.value) };
  return { tag: "failure", bytes: encodeJsonBytes(outcome.error) };
}

function toWireAttachmentMeta(meta: AttachmentMeta): WireAttachmentMeta {
  return {
    handle: meta.handle,
    name: meta.name,
    mediaType: meta.mediaType,
    size: meta.size,
    etag: meta.etag,
    sha256: meta.sha256,
  };
}

class RingStreamPump<Item> {
  private readonly limit: number;
  private readonly sendItem: (item: Item, truncated: boolean, more?: Item[]) => Promise<void>;
  private readonly batchSize: number;
  private readonly sendEnd: (end: WireSubscriptionEnd) => Promise<void>;
  private readonly queue: Item[] = [];
  private pendingTruncated = false;
  private ended: WireSubscriptionEnd | undefined;
  private cancelled = false;
  private notifyWake: (() => void) | undefined;
  private readonly donePromise: Promise<void>;

  constructor(
    limit: number,
    sendItem: (item: Item, truncated: boolean, more?: Item[]) => Promise<void>,
    sendEnd: (end: WireSubscriptionEnd) => Promise<void>,
    batchSize = 1,
  ) {
    this.limit = Math.max(1, limit);
    this.sendItem = sendItem;
    this.sendEnd = sendEnd;
    this.batchSize = batchSize;
    this.donePromise = this.drain();
  }

  push(item: Item): void {
    if (this.cancelled || this.ended !== undefined) return;
    if (this.queue.length >= this.limit) {
      this.queue.shift();
      this.pendingTruncated = true;
    }
    this.queue.push(item);
    this.wake();
  }

  finish(end: WireSubscriptionEnd): void {
    if (this.cancelled || this.ended !== undefined) return;
    this.ended = end;
    this.wake();
  }

  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    this.queue.length = 0;
    this.wake();
  }

  waitForDrain(): Promise<void> {
    return this.donePromise;
  }

  private wake(): void {
    const fn = this.notifyWake;
    this.notifyWake = undefined;
    fn?.();
  }

  private waitForEvent(): Promise<void> {
    if (this.queue.length > 0 || this.ended !== undefined || this.cancelled) return Promise.resolve();
    return new Promise<void>((resolve) => {
      this.notifyWake = resolve;
    });
  }

  private async drain(): Promise<void> {
    try {
      while (!this.cancelled) {
        if (this.queue.length > 0) {
          const item = this.queue.shift();
          const wasTruncated = this.pendingTruncated;
          this.pendingTruncated = false;
          if (item !== undefined) {
            const more = this.batchSize > 1 && this.queue.length > 0 ? this.queue.splice(0, this.batchSize - 1) : undefined;
            await this.sendItem(item, wasTruncated, more);
          }
          continue;
        }
        if (this.ended !== undefined) {
          await this.sendEnd(this.ended);
          return;
        }
        await this.waitForEvent();
      }
    } catch {
    }
  }
}

interface ActiveSubEntry {
  readonly stopGracefully: () => Promise<void>;
  readonly cancel: () => void;
}

class SessionController {
  private readonly adapter: CapnpSessionAdapter;
  private closing = false;
  private closed = false;
  private closePromise: Promise<void> | undefined;
  private readonly inFlightCalls = new Set<Promise<unknown>>();
  private readonly activeSubs = new Set<ActiveSubEntry>();
  private readonly activeWriters = new Set<() => void>();
  private readonly bufferLimit: number;
  private readonly batchLimit: number;
  private readonly attachmentChunkBytes: number;
  private readonly maxMessageBytes: number;

  constructor(
    adapter: CapnpSessionAdapter,
    bufferLimit: number,
    batchLimit: number,
    attachmentChunkBytes: number,
    limits?: CapnpLimits,
  ) {
    this.adapter = adapter;
    this.bufferLimit = bufferLimit;
    this.batchLimit = batchLimit;
    this.attachmentChunkBytes = attachmentChunkBytes;
    this.maxMessageBytes = Math.min(resolveCapnpLimits(limits).maxMessageBytes, 64 * 1024);
  }

  createWiredCapability(service?: BoundService): RpcCapability {
    return {
      call: async (interfaceId, methodId, params, context) => {
        if (service !== undefined && interfaceId === service.id) {
          const bound = service.byOrdinal(methodId);
          if (bound === undefined) {
            throw new RpcExceptionError("Unknown service method.", Exception_Type.UNIMPLEMENTED);
          }
          switch (bound.method.kind) {
            case "call": return this.handleStartCall(params, bound);
            case "invoke": return this.handleStartCall(params, bound, context.signal);
            case "state": return this.handleGetState(params, bound);
            case "batch":
            case "event": return this.handleSubscribeWithSink(params, context.getCap, bound);
            default: throw new RpcExceptionError("Unknown method kind.", Exception_Type.UNIMPLEMENTED);
          }
        }
        if (interfaceId !== ACIDCAT_IFACE.Session) {
          throw new RpcExceptionError("Unimplemented interface on Session.", Exception_Type.UNIMPLEMENTED);
        }
        switch (methodId) {
          case SESSION_METHOD.listCapabilities:
            return this.handleListCapabilities();
          case SESSION_METHOD.listEvents:
            return this.handleListEvents();
          case SESSION_METHOD.startCall:
            return this.handleStartCall(params);
          case SESSION_METHOD.subscribe:
            return this.handleSubscribeWithSink(params, context.getCap);
          case SESSION_METHOD.getState:
            return this.handleGetState(params);
          case SESSION_METHOD.watchCapabilities:
            return this.handleWatchCapabilitiesWithSink(params, context.getCap);
          case SESSION_METHOD.registerAttachment:
            return this.handleRegisterAttachment(params);
          case SESSION_METHOD.openAttachment:
            return this.handleOpenAttachment(params);
          case SESSION_METHOD.releaseAttachment:
            return this.handleReleaseAttachment(params);
          case SESSION_METHOD.close:
            await this.closeGracefully();
            return { build: (root) => { initStructAtPtr(root, SIZE.Empty); } };
          default:
            throw new RpcExceptionError(`Unknown Session method ${methodId}.`, Exception_Type.UNIMPLEMENTED);
        }
      },
      onRelease: () => {
        void this.closeImmediate();
      },
    };
  }

  async closeGracefully(): Promise<void> {
    if (this.closePromise !== undefined) return this.closePromise;
    this.closing = true;
    this.closePromise = (async () => {
      const subs = Array.from(this.activeSubs);
      await Promise.allSettled(subs.map((sub) => sub.stopGracefully()));
      const writers = Array.from(this.activeWriters);
      for (const abortWriter of writers) abortWriter();
      await Promise.allSettled(this.inFlightCalls);
      if (!this.closed) {
        this.closed = true;
        await this.adapter.close();
      }
    })();
    return this.closePromise;
  }

  async closeImmediate(): Promise<void> {
    this.closing = true;
    for (const sub of Array.from(this.activeSubs)) sub.cancel();
    for (const abortWriter of Array.from(this.activeWriters)) abortWriter();
    if (!this.closed) {
      this.closed = true;
      await this.adapter.close();
    }
  }

  private async handleListCapabilities() {
    const caps = await this.adapter.listCapabilities();
    return {
      build: (root: Pointer) => {
        const res = initStructAtPtr(root, SIZE.OnePtr);
        writeCapabilityInfoList(res, 0, caps);
      },
    };
  }

  private async handleListEvents() {
    const events = await this.adapter.listEvents();
    return {
      build: (root: Pointer) => {
        const res = initStructAtPtr(root, SIZE.OnePtr);
        writeEventInfoList(res, 0, events);
      },
    };
  }

  private handleStartCall(params: Pointer, bound?: BoundMethod, directSignal?: AbortSignal) {
    const p = readRootStruct(params);
    const id = bound?.method.id ?? utils.getText(0, p);
    const ac = new AbortController();
    const invoke = async (): Promise<Outcome<unknown, unknown>> => {
      if (this.closing) return callFailure("cancelled", "Session is closing.");
      const decoded = bound?.readInput(p) ?? decodeJsonBytes(readDataBytes(p, 1));
      if (!decoded.ok) return callFailure("invalid-input", decoded.reason);
      return this.adapter.invoke(id, decoded.value, ac.signal);
    };
    const outcomePromise = invoke().catch(() => callFailure("internal", "Internal error."));
    this.inFlightCalls.add(outcomePromise);
    let settled = false;
    void outcomePromise.finally(() => {
      this.inFlightCalls.delete(outcomePromise);
      settled = true;
    });

    const wait = async (signal: AbortSignal) => {
      const onHardDrop = () => {
        if (!settled) ac.abort();
      };
      if (signal.aborted) onHardDrop();
      else signal.addEventListener("abort", onHardDrop, { once: true });
      try {
        const outcome = await outcomePromise;
        return {
          build: (root: Pointer) => {
            const res = initStructAtPtr(root, SIZE.WaitResult);
            if (!isCallFailure(outcome) && outcome.ok && outcome.verdict === "negative") utils.setBit(0, true, res);
            if (bound) bound.writeOutcome(res, outcome);
            else writeOutcome(initChildStruct(res, 0, SIZE.Outcome), toWireOutcome(outcome));
          },
        };
      } finally {
        signal.removeEventListener("abort", onHardDrop);
      }
    };
    if (directSignal) return wait(directSignal);

    const activeCallCap: RpcCapability = {
      call: async (ifaceId, methodId, _params, ctx) => {
        if (ifaceId !== (bound?.iface ?? ACIDCAT_IFACE.ActiveCall)) {
          throw new RpcExceptionError("Unimplemented interface on ActiveCall.", Exception_Type.UNIMPLEMENTED);
        }
        if (methodId === ACTIVE_CALL_METHOD.wait) return wait(ctx.signal);
        if (methodId === ACTIVE_CALL_METHOD.cancel) {
          ac.abort();
          return { build: (root) => { initStructAtPtr(root, SIZE.Empty); } };
        }
        throw new RpcExceptionError(`Unknown ActiveCall method ${methodId}.`, Exception_Type.UNIMPLEMENTED);
      },
      onRelease: () => {
        if (!settled) ac.abort();
      },
    };

    return {
      build: (root: Pointer, exportCap: (cap: RpcCapability) => number) => {
        const res = initStructAtPtr(root, SIZE.OnePtr);
        const capIdx = exportCap(activeCallCap);
        writeInterfaceField(res, 0, capIdx);
      },
    };
  }

  private async handleSubscribeWithSink(params: Pointer, getCap: (index: number) => RpcClientRef | null, bound?: BoundMethod) {
    const p = readRootStruct(params);
    const id = bound?.method.id ?? utils.getText(0, p);
    const cursorIndex = bound?.cursor ?? 2;
    const rawCursor = utils.isNull(utils.getPointer(cursorIndex, p)) ? "" : utils.getText(cursorIndex, p);
    const cursor = rawCursor.length > 0 ? rawCursor : undefined;
    const hasMaxAgeMs = utils.getBit(0, p);
    const rawMaxAgeMs = hasMaxAgeMs ? utils.getInt64(8, p) : undefined;
    const sinkCapIdx = readInterfaceCapIndex(p, cursorIndex + 1);
    const sinkRef = sinkCapIdx === undefined ? null : getCap(sinkCapIdx);

    const failSubscribe = (failure: CallFailure) => {
      sinkRef?.release();
      return {
        build: (root: Pointer) => {
          const res = initStructAtPtr(root, SIZE.OnePtr);
          const subRes = initChildStruct(res, 0, SIZE.SubscribeResult);
          utils.setUint16(0, 1, subRes);
          const cf = initChildStruct(subRes, 0, SIZE.CallFailure);
          writeCallFailure(cf, failure);
        },
      };
    };

    if (this.closing) return failSubscribe(callFailure("cancelled", "Session is closing."));
    if (sinkRef === null) return failSubscribe(callFailure("invalid-input", "Missing EventSink capability."));

    const decoded = bound?.readInput(p) ?? decodeJsonBytes(readDataBytes(p, 1));
    if (!decoded.ok) {
      return failSubscribe(callFailure("invalid-input", decoded.reason));
    }

    let maxAgeMs: number | undefined;
    if (rawMaxAgeMs !== undefined) {
      if (rawMaxAgeMs < 0n || rawMaxAgeMs > BigInt(Number.MAX_SAFE_INTEGER)) {
        return failSubscribe(callFailure("invalid-input", "maxAgeMs must be a non-negative integer."));
      }
      maxAgeMs = Number(rawMaxAgeMs);
    }

    const ac = new AbortController();
    const resume: Resume = {
      ...(cursor === undefined ? {} : { cursor }),
      ...(maxAgeMs === undefined ? {} : { maxAgeMs }),
    };

    const started = await this.adapter.subscribe(id, decoded.value, resume, ac.signal);
    if (!started.ok) {
      return failSubscribe(started.failure);
    }

    const tooLarge = new RangeError("Occurrence batch exceeds the message limit.");
    const send = async (occ: Occurrence, more?: Occurrence[]): Promise<void> => {
      try {
        const q = sinkRef.call(
          bound?.iface ?? ACIDCAT_IFACE.EventSink,
          more ? EVENT_SINK_METHOD.occurrences : EVENT_SINK_METHOD.occurrence,
          (root) => {
            const pStruct = initStructAtPtr(root, SIZE.OnePtr);
            if (bound && more) {
              bound.writeOccurrences(pStruct, [occ, ...more]);
              const segments = root.segment.message._capnp.segments;
              const header = Math.ceil((segments.length + 1) / 2) * 8;
              if (segments.reduce((n, s) => n + s.byteLength, header) > this.maxMessageBytes) throw tooLarge;
            } else if (bound) bound.writeOccurrence(pStruct, occ);
            else writeOccurrence(initChildStruct(pStruct, 0, SIZE.Occurrence), occ);
          },
          { stream: true },
        );
        const answer = await q.promise;
        answer.release();
      } catch (error) {
        if (error !== tooLarge || !more) throw error;
        const mid = Math.floor(more.length / 2);
        const next = more[mid];
        if (!next) throw error;
        await send(occ, mid === 0 ? undefined : more.slice(0, mid));
        await send(next, mid + 1 === more.length ? undefined : more.slice(mid + 1));
      }
    };
    const pump = new RingStreamPump<Occurrence>(
      this.bufferLimit,
      (occ, wasTruncated, more) => send(wasTruncated ? { ...occ, truncated: true } : occ, more),
      async (end) => {
        const q = sinkRef.call(
          bound?.iface ?? ACIDCAT_IFACE.EventSink,
          EVENT_SINK_METHOD.end,
          (root) => {
            const pStruct = initStructAtPtr(root, SIZE.OnePtr);
            const endStruct = initChildStruct(pStruct, 0, SIZE.SubscriptionEnd);
            writeSubscriptionEnd(endStruct, end);
          },
        );
        const answer = await q.promise;
        answer.release();
      },
      bound?.method.kind === "batch" ? this.batchLimit : 1,
    );

    let stopped = false;
    let gracefulStop = false;

    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      this.activeSubs.delete(subEntry);
      sinkRef.release();
    };

    const subEntry: ActiveSubEntry = {
      stopGracefully: async () => {
        if (stopped) return;
        gracefulStop = true;
        ac.abort();
        pump.finish({ tag: "complete" });
        await pump.waitForDrain();
        cleanup();
      },
      cancel: () => {
        if (stopped) return;
        ac.abort();
        pump.cancel();
        cleanup();
      },
    };
    this.activeSubs.add(subEntry);

    void (async () => {
      try {
        for await (const occ of started.stream) {
          if (stopped || gracefulStop || ac.signal.aborted) break;
          pump.push(occ);
        }
        if (!stopped) {
          pump.finish({ tag: "complete" });
          await pump.waitForDrain();
        }
      } catch (error) {
        if (!stopped && !gracefulStop && !ac.signal.aborted) {
          const message = error instanceof Error && error.message.length > 0 ? error.message : "Subscription failed.";
          pump.finish({ tag: "callFailure", callFailure: callFailure("internal", message) });
          await pump.waitForDrain();
        }
      } finally {
        cleanup();
      }
    })();

    const handleCap: RpcCapability = {
      call: (ifaceId, methodId) => {
        if (ifaceId !== (bound && bound.bindings.handle !== undefined ? BigInt(bound.bindings.handle) : ACIDCAT_IFACE.SubscriptionHandle) || methodId !== SUBSCRIPTION_HANDLE_METHOD.cancel) {
          throw new RpcExceptionError("Unimplemented method on SubscriptionHandle.", Exception_Type.UNIMPLEMENTED);
        }
        subEntry.cancel();
        return { build: (root) => { initStructAtPtr(root, SIZE.Empty); } };
      },
      onRelease: () => {
        subEntry.cancel();
      },
    };

    return {
      build: (root: Pointer, exportCap: (cap: RpcCapability) => number) => {
        const res = initStructAtPtr(root, SIZE.OnePtr);
        const subRes = initChildStruct(res, 0, SIZE.SubscribeResult);
        utils.setUint16(0, 0, subRes);
        const capIdx = exportCap(handleCap);
        writeInterfaceField(subRes, 0, capIdx);
      },
    };
  }

  private async handleGetState(params: Pointer, bound?: BoundMethod) {
    const id = bound?.method.id ?? utils.getText(0, readRootStruct(params));
    const stateResult = this.closing
      ? { ok: false as const, failure: callFailure("cancelled", "Session is closing.") }
      : await this.adapter.getState(id);
    return {
      build: (root: Pointer) => {
        const res = initStructAtPtr(root, SIZE.OnePtr);
        if (bound) return bound.writeOutcome(res, stateResult.ok ? stateResult : stateResult.failure);
        const st = initChildStruct(res, 0, SIZE.StateResult);
        if (stateResult.ok) {
          utils.setUint16(0, 0, st);
          const data = utils.initData(0, encodeJsonBytes(stateResult.value).byteLength, st);
          data.copyBuffer(encodeJsonBytes(stateResult.value));
        } else {
          utils.setUint16(0, 1, st);
          const cf = initChildStruct(st, 0, SIZE.CallFailure);
          writeCallFailure(cf, stateResult.failure);
        }
      },
    };
  }

  private async handleWatchCapabilitiesWithSink(params: Pointer, getCap: (index: number) => RpcClientRef | null) {
    const p = readRootStruct(params);
    const sinkCapIdx = readInterfaceCapIndex(p, 0);
    const sinkRef = sinkCapIdx === undefined ? null : getCap(sinkCapIdx);

    const failWatch = (failure: CallFailure) => {
      sinkRef?.release();
      return {
        build: (root: Pointer) => {
          const res = initStructAtPtr(root, SIZE.OnePtr);
          const subRes = initChildStruct(res, 0, SIZE.SubscribeResult);
          utils.setUint16(0, 1, subRes);
          const cf = initChildStruct(subRes, 0, SIZE.CallFailure);
          writeCallFailure(cf, failure);
        },
      };
    };

    if (this.closing) return failWatch(callFailure("cancelled", "Session is closing."));
    if (sinkRef === null) return failWatch(callFailure("invalid-input", "Missing CapabilityWatchSink capability."));
    if (this.adapter.watchCapabilities === undefined) {
      return failWatch(callFailure("unavailable", "Capability watching is not supported."));
    }

    const ac = new AbortController();
    const started = await this.adapter.watchCapabilities(ac.signal);
    if (!started.ok) return failWatch(started.failure);

    const pump = new RingStreamPump<WireCapabilityUpdate>(
      this.bufferLimit,
      async (update) => {
        const q = sinkRef.call(
          ACIDCAT_IFACE.CapabilityWatchSink,
          CAPABILITY_WATCH_SINK_METHOD.update,
          (root) => {
            const pStruct = initStructAtPtr(root, SIZE.OnePtr);
            const uStruct = initChildStruct(pStruct, 0, SIZE.CapabilityUpdate);
            writeCapabilityUpdate(uStruct, update);
          },
          { stream: true },
        );
        const answer = await q.promise;
        answer.release();
      },
      async (end) => {
        const q = sinkRef.call(
          ACIDCAT_IFACE.CapabilityWatchSink,
          CAPABILITY_WATCH_SINK_METHOD.end,
          (root) => {
            const pStruct = initStructAtPtr(root, SIZE.OnePtr);
            const endStruct = initChildStruct(pStruct, 0, SIZE.SubscriptionEnd);
            writeSubscriptionEnd(endStruct, end);
          },
        );
        const answer = await q.promise;
        answer.release();
      },
    );

    let stopped = false;
    let gracefulStop = false;

    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      this.activeSubs.delete(subEntry);
      sinkRef.release();
    };

    const subEntry: ActiveSubEntry = {
      stopGracefully: async () => {
        if (stopped) return;
        gracefulStop = true;
        ac.abort();
        pump.finish({ tag: "complete" });
        await pump.waitForDrain();
        cleanup();
      },
      cancel: () => {
        if (stopped) return;
        ac.abort();
        pump.cancel();
        cleanup();
      },
    };
    this.activeSubs.add(subEntry);

    void (async () => {
      try {
        for await (const update of started.stream) {
          if (stopped || gracefulStop || ac.signal.aborted) break;
          pump.push(update);
        }
        if (!stopped) {
          pump.finish({ tag: "complete" });
          await pump.waitForDrain();
        }
      } catch {
        if (!stopped && !gracefulStop && !ac.signal.aborted) {
          pump.finish({ tag: "callFailure", callFailure: callFailure("internal", "Capability watch failed.") });
          await pump.waitForDrain();
        }
      } finally {
        cleanup();
      }
    })();

    const handleCap: RpcCapability = {
      call: (ifaceId, methodId) => {
        if (ifaceId !== ACIDCAT_IFACE.SubscriptionHandle || methodId !== SUBSCRIPTION_HANDLE_METHOD.cancel) {
          throw new RpcExceptionError("Unimplemented method on SubscriptionHandle.", Exception_Type.UNIMPLEMENTED);
        }
        subEntry.cancel();
        return { build: (root) => { initStructAtPtr(root, SIZE.Empty); } };
      },
      onRelease: () => {
        subEntry.cancel();
      },
    };

    return {
      build: (root: Pointer, exportCap: (cap: RpcCapability) => number) => {
        const res = initStructAtPtr(root, SIZE.OnePtr);
        const subRes = initChildStruct(res, 0, SIZE.SubscribeResult);
        utils.setUint16(0, 0, subRes);
        const capIdx = exportCap(handleCap);
        writeInterfaceField(subRes, 0, capIdx);
      },
    };
  }

  private handleRegisterAttachment(params: Pointer) {
    const p = readRootStruct(params);
    const name = sanitizeAttachmentName(utils.getText(0, p));
    const mediaType = normalizeAttachmentMediaType(utils.getText(1, p));
    const rawSha256 = utils.isNull(utils.getPointer(2, p)) ? "" : utils.getText(2, p).trim().toLowerCase();
    const sha256 = rawSha256.length > 0 ? rawSha256 : undefined;

    const failWrite = (failure: CallFailure) => ({
      build: (root: Pointer) => {
        const res = initStructAtPtr(root, SIZE.OnePtr);
        const out = initChildStruct(res, 0, SIZE.AttachmentWriteResult);
        utils.setUint16(0, 1, out);
        writeCallFailure(initChildStruct(out, 0, SIZE.CallFailure), failure);
      },
    });

    if (this.closing) return failWrite(callFailure("cancelled", "Session is closing."));
    const attachments = this.adapter.attachments;
    if (attachments === undefined) return failWrite(callFailure("unavailable", "Attachments are not enabled."));
    if (sha256 !== undefined && !SHA256_PATTERN.test(sha256)) {
      return failWrite(callFailure("invalid-input", "sha256 must be 64 hexadecimal digits."));
    }

    const maxBytes = attachments.maxBytes ?? ATTACHMENT_MAX_BYTES_DEFAULT;
    let totalBytes = 0;
    let sizeExceeded = false;
    let finished = false;
    let aborted = false;
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
    });

    const putPromise = attachments.put({ name, mediaType, sha256, stream }).catch(
      (): { readonly ok: false; readonly failure: CallFailure } => ({
        ok: false,
        failure: callFailure("internal", "Failed to store attachment."),
      }),
    );

    const abortUpload = () => {
      if (finished || aborted) return;
      aborted = true;
      this.activeWriters.delete(abortUpload);
      try {
        streamController?.error(new Error("Attachment upload aborted."));
      } catch {
      }
    };
    this.activeWriters.add(abortUpload);

    const writerCap: RpcCapability = {
      call: async (ifaceId, methodId, wParams) => {
        if (ifaceId !== ACIDCAT_IFACE.AttachmentWriter) {
          throw new RpcExceptionError("Unimplemented interface on AttachmentWriter.", Exception_Type.UNIMPLEMENTED);
        }
        if (methodId === ATTACHMENT_WRITER_METHOD.write) {
          if (!finished && !aborted && !sizeExceeded) {
            const wp = readRootStruct(wParams);
            const chunk = readDataBytes(wp, 0);
            totalBytes += chunk.byteLength;
            if (totalBytes > maxBytes) {
              sizeExceeded = true;
              try {
                streamController?.error(new Error("Attachment exceeds size limit."));
              } catch {
              }
            } else if (chunk.byteLength > 0) {
              const copy = new Uint8Array(chunk.byteLength);
              copy.set(chunk);
              streamController?.enqueue(copy);
            }
          }
          return { build: (root) => { initStructAtPtr(root, SIZE.Empty); } };
        }
        if (methodId === ATTACHMENT_WRITER_METHOD.finish) {
          if (!finished && !aborted) {
            finished = true;
            this.activeWriters.delete(abortUpload);
            if (!sizeExceeded) {
              try {
                streamController?.close();
              } catch {
              }
            }
          }
          const result = sizeExceeded
            ? { ok: false as const, failure: callFailure("invalid-input", `Attachment exceeds ${maxBytes} bytes.`) }
            : aborted
              ? { ok: false as const, failure: callFailure("cancelled", "Attachment upload aborted.") }
              : await putPromise;
          return {
            build: (root) => {
              const res = initStructAtPtr(root, SIZE.OnePtr);
              const metaRes = initChildStruct(res, 0, SIZE.AttachmentMetaResult);
              if (result.ok) {
                utils.setUint16(0, 0, metaRes);
                writeAttachmentMeta(initChildStruct(metaRes, 0, SIZE.AttachmentMeta), toWireAttachmentMeta(result.meta));
              } else {
                utils.setUint16(0, 1, metaRes);
                writeCallFailure(initChildStruct(metaRes, 0, SIZE.CallFailure), result.failure);
              }
            },
          };
        }
        if (methodId === ATTACHMENT_WRITER_METHOD.abort) {
          abortUpload();
          return { build: (root) => { initStructAtPtr(root, SIZE.Empty); } };
        }
        throw new RpcExceptionError(`Unknown AttachmentWriter method ${methodId}.`, Exception_Type.UNIMPLEMENTED);
      },
      onRelease: () => {
        abortUpload();
      },
    };

    return {
      build: (root: Pointer, exportCap: (cap: RpcCapability) => number) => {
        const res = initStructAtPtr(root, SIZE.OnePtr);
        const out = initChildStruct(res, 0, SIZE.AttachmentWriteResult);
        utils.setUint16(0, 0, out);
        writeInterfaceField(out, 0, exportCap(writerCap));
      },
    };
  }

  private async handleOpenAttachment(params: Pointer) {
    const p = readRootStruct(params);
    const handle = utils.getText(0, p);

    const failOpen = (failure: CallFailure) => ({
      build: (root: Pointer) => {
        const res = initStructAtPtr(root, SIZE.OnePtr);
        const out = initChildStruct(res, 0, SIZE.AttachmentOpenResult);
        utils.setUint16(0, 1, out);
        writeCallFailure(initChildStruct(out, 0, SIZE.CallFailure), failure);
      },
    });

    if (this.closing) return failOpen(callFailure("cancelled", "Session is closing."));
    const attachments = this.adapter.attachments;
    if (attachments === undefined) return failOpen(callFailure("unavailable", "Attachments are not enabled."));

    const opened = await attachments.open(handle);
    if (!opened.ok) return failOpen(opened.failure);

    const reader = opened.stream.getReader();
    let pending: Uint8Array = new Uint8Array(0);
    let eof = false;
    const defaultChunk = this.attachmentChunkBytes;

    const attachmentCap: RpcCapability = {
      call: async (ifaceId, methodId, aParams) => {
        if (ifaceId !== ACIDCAT_IFACE.Attachment) {
          throw new RpcExceptionError("Unimplemented interface on Attachment.", Exception_Type.UNIMPLEMENTED);
        }
        if (methodId === ATTACHMENT_METHOD.meta) {
          return {
            build: (root) => {
              const res = initStructAtPtr(root, SIZE.OnePtr);
              writeAttachmentMeta(initChildStruct(res, 0, SIZE.AttachmentMeta), toWireAttachmentMeta(opened.meta));
            },
          };
        }
        if (methodId === ATTACHMENT_METHOD.read) {
          const ap = readRootStruct(aParams);
          const requested = utils.getUint32(0, ap);
          const limit = requested === 0 ? defaultChunk : Math.min(requested, defaultChunk);
          while (pending.byteLength === 0 && !eof) {
            const next = await reader.read();
            if (next.done) {
              eof = true;
            } else if (next.value.byteLength > 0) {
              pending = next.value;
            }
          }
          let chunk: Uint8Array;
          if (pending.byteLength <= limit) {
            chunk = pending;
            pending = new Uint8Array(0);
          } else {
            chunk = pending.subarray(0, limit);
            pending = pending.subarray(limit);
          }
          const done = eof && pending.byteLength === 0;
          return {
            build: (root) => {
              const res = initStructAtPtr(root, SIZE.ReadResults);
              const data = utils.initData(0, chunk.byteLength, res);
              data.copyBuffer(chunk);
              utils.setBit(0, done, res);
            },
          };
        }
        throw new RpcExceptionError(`Unknown Attachment method ${methodId}.`, Exception_Type.UNIMPLEMENTED);
      },
      onRelease: () => {
        void reader.cancel().catch(() => {});
      },
    };

    return {
      build: (root: Pointer, exportCap: (cap: RpcCapability) => number) => {
        const res = initStructAtPtr(root, SIZE.OnePtr);
        const out = initChildStruct(res, 0, SIZE.AttachmentOpenResult);
        utils.setUint16(0, 0, out);
        writeInterfaceField(out, 0, exportCap(attachmentCap));
      },
    };
  }

  private async handleReleaseAttachment(params: Pointer) {
    const p = readRootStruct(params);
    const handle = utils.getText(0, p);
    if (this.adapter.attachments !== undefined) {
      await this.adapter.attachments.release(handle);
    }
    return { build: (root: Pointer) => { initStructAtPtr(root, SIZE.Empty); } };
  }
}

export function serveCapnpConnection(
  transport: CapnpConnectionTransport,
  options: CapnpConnectionServerOptions,
): CapnpServedConnection {
  const requested = options.batchLimit ?? CAPNP_MAX_BATCH_SIZE;
  const batchLimit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, CAPNP_MAX_BATCH_SIZE) : CAPNP_MAX_BATCH_SIZE;
  const bufferLimit = options.bufferLimit ?? CAPNP_EVENT_BUFFER_LIMIT_DEFAULT;
  const attachmentChunkBytes = options.attachmentChunkBytes ?? CAPNP_ATTACHMENT_CHUNK_BYTES_DEFAULT;
  const authTimeoutMs = options.authTimeoutMs ?? CAPNP_AUTH_TIMEOUT_MS_DEFAULT;

  let sessionController: SessionController | undefined;
  let directSessionPromise: Promise<SessionController> | undefined;
  let authTimer: ReturnType<typeof setTimeout> | undefined;
  let authenticated = false;

  const getDirectController = (): Promise<SessionController> => {
    if (directSessionPromise !== undefined) return directSessionPromise;
    if (options.openDirectSession === undefined) {
      return Promise.reject(new RpcExceptionError("Direct session opener not configured.", Exception_Type.FAILED));
    }
    directSessionPromise = Promise.resolve()
      .then(() => options.openDirectSession?.())
      .then((adapter) => {
        if (adapter === undefined) throw new RpcExceptionError("Direct session opener returned undefined.");
        const ctrl = new SessionController(adapter, bufferLimit, batchLimit, attachmentChunkBytes, options.limits);
        sessionController = ctrl;
        return ctrl;
      });
    return directSessionPromise;
  };

  let bootstrap: RpcCapability;
  if (options.mode === "direct") {
    bootstrap = {
      call: async (interfaceId, methodId, params, context) => {
        const ctrl = await getDirectController();
        return ctrl.createWiredCapability(options.service).call(interfaceId, methodId, params, context);
      },
      onRelease: () => {
        void sessionController?.closeImmediate();
      },
    };
  } else {
    bootstrap = {
      call: async (interfaceId, methodId, params) => {
        if (interfaceId !== ACIDCAT_IFACE.Gate || methodId !== GATE_METHOD.authenticate) {
          throw new RpcExceptionError("Unimplemented method on Gate.", Exception_Type.UNIMPLEMENTED);
        }
        if (authTimer !== undefined) {
          clearTimeout(authTimer);
          authTimer = undefined;
        }
        if (authenticated) {
          throw new RpcExceptionError("Session already authenticated on this connection.", Exception_Type.FAILED);
        }
        authenticated = true;
        if (options.authenticate === undefined) {
          throw new RpcExceptionError("Gate authenticator not configured.", Exception_Type.FAILED);
        }
        const p = readRootStruct(params);
        const bearerToken = utils.getText(0, p);
        const metadata = readHeaderList(p, 1);
        const decision = await options.authenticate({ bearerToken, metadata });
        if (decision.refused) {
          return {
            build: (root) => {
              const res = initStructAtPtr(root, SIZE.AuthResults);
              utils.setBit(0, true, res);
              const refusal = initChildStruct(res, 1, SIZE.AuthRefusal);
              utils.setUint16(0, decision.status, refusal);
              utils.setText(0, decision.message, refusal);
            },
          };
        }
        const ctrl = new SessionController(decision.session, bufferLimit, batchLimit, attachmentChunkBytes, options.limits);
        sessionController = ctrl;
        const cap = ctrl.createWiredCapability(options.service);
        return {
          build: (root, exportCap) => {
            const res = initStructAtPtr(root, SIZE.AuthResults);
            writeInterfaceField(res, 0, exportCap(cap));
            utils.setBit(0, false, res);
            const refusal = initChildStruct(res, 1, SIZE.AuthRefusal);
            utils.setUint16(0, 0, refusal);
            utils.setText(0, "", refusal);
            const ids = options.service?.cancellableInvokes;
            if (ids?.length) {
              const list = utils.initList(2, TextList, ids.length, res);
              ids.forEach((id, i) => list.set(i, id));
            }
          },
        };
      },
    };
  }

  const connection = new RpcConnection(transport, {
    bootstrap,
    limits: options.limits,
    onClose: () => {
      if (authTimer !== undefined) {
        clearTimeout(authTimer);
        authTimer = undefined;
      }
      void sessionController?.closeImmediate();
    },
  });

  if (options.mode === "gate" && authTimeoutMs > 0) {
    authTimer = setTimeout(() => {
      if (!authenticated && !connection.isClosed) {
        connection.abort("Authentication timed out.", Exception_Type.FAILED);
      }
    }, authTimeoutMs);
  }

  const closeGracefully = async () => {
    if (authTimer !== undefined) {
      clearTimeout(authTimer);
      authTimer = undefined;
    }
    if (sessionController !== undefined) {
      await sessionController.closeGracefully();
    }
    connection.close();
  };

  if (options.closing !== undefined) {
    if (options.closing.aborted) {
      void closeGracefully();
    } else {
      const onClosing = () => {
        void closeGracefully();
      };
      options.closing.addEventListener("abort", onClosing, { once: true });
      transport.onClose(() => options.closing?.removeEventListener("abort", onClosing));
    }
  }

  return { connection, closeGracefully };
}

export type { Availability };
