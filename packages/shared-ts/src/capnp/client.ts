import { TextList, utils } from "capnp-es";
import { Exception_Type } from "capnp-es/capnp/rpc";
import {
  CallFailureError,
  CAPNP_ATTACHMENT_CHUNK_BYTES_DEFAULT,
  callFailure,
  fail,
  isCallFailure,
  ok,
} from "@acid-cat/spec-ts";
import type { CallFailure, Occurrence, Outcome, Resume } from "@acid-cat/spec-ts";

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
  initStructAtPtr,
  readAttachmentMeta,
  readCallFailure,
  readCapabilityInfoList,
  readCapabilityUpdate,
  readChildStruct,
  readDataBytes,
  readEventInfoList,
  readInterfaceCapIndex,
  readOccurrence,
  readOutcome,
  readRootStruct,
  readSubscriptionEnd,
  SESSION_METHOD,
  SIZE,
  SUBSCRIPTION_HANDLE_METHOD,
  writeDataBytes,
  writeHeaderList,
  writeInterfaceField,
} from "./acidcat-schema.ts";
import type {
  WireAttachmentMeta,
  WireAuthRefusal,
  WireCapabilityInfo,
  WireCapabilityUpdate,
  WireHeader,
} from "./acidcat-schema.ts";
import { bindService } from "./bindings.ts";
import type { BindingOptions, BoundMethod, BoundService } from "./bindings.ts";
import type { CapnpConnectionTransport, CapnpLimits } from "./framing.ts";
import { RpcConnection, RpcExceptionError } from "@acid-cat/capnp-ts/rpc";
import type { RpcCapability, RpcClientRef, RpcQuestionHandle } from "@acid-cat/capnp-ts/rpc";

export interface CapnpClientOptions extends BindingOptions {
  readonly bearerToken?: string | undefined;
  readonly metadata?: readonly WireHeader[] | undefined;
  readonly limits?: CapnpLimits | undefined;
  readonly attachmentChunkBytes?: number | undefined;
}

export interface CapnpActiveCallHandle {
  readonly wait: () => Promise<Outcome<unknown, unknown>>;
  readonly cancel: () => Promise<void>;
  readonly drop: () => void;
}

export type CapnpAuthStatus =
  | { readonly refused: false }
  | { readonly refused: true; readonly refusal: WireAuthRefusal };

class AsyncQueue<Item> implements AsyncIterable<Item> {
  private readonly items: Item[] = [];
  private readonly waiters: ((result: IteratorResult<Item>) => void)[] = [];
  private readonly errorWaiters: ((err: Error) => void)[] = [];
  private done = false;
  private error: Error | undefined;

  push(item: Item): void {
    if (this.done) return;
    const waiter = this.waiters.shift();
    this.errorWaiters.shift();
    if (waiter !== undefined) {
      waiter({ value: item, done: false });
    } else {
      this.items.push(item);
    }
  }

  complete(): void {
    if (this.done) return;
    this.done = true;
    while (this.waiters.length > 0) {
      const waiter = this.waiters.shift();
      this.errorWaiters.shift();
      waiter?.({ value: undefined, done: true });
    }
  }

  fail(error: Error): void {
    if (this.done) return;
    this.done = true;
    this.error = error;
    while (this.errorWaiters.length > 0) {
      this.waiters.shift();
      const reject = this.errorWaiters.shift();
      reject?.(error);
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<Item> {
    return {
      next: () => {
        if (this.items.length > 0) {
          const item = this.items.shift();
          if (item !== undefined) return Promise.resolve({ value: item, done: false });
        }
        if (this.error !== undefined) {
          const err = this.error;
          this.error = undefined;
          return Promise.reject(err);
        }
        if (this.done) return Promise.resolve({ value: undefined, done: true });
        return new Promise<IteratorResult<Item>>((resolve, reject) => {
          this.waiters.push(resolve);
          this.errorWaiters.push(reject);
        });
      },
    };
  }
}

function isTaggedFailure(value: unknown): value is { readonly _tag: string } {
  return typeof value === "object" && value !== null && "_tag" in value && typeof Reflect.get(value, "_tag") === "string";
}

function fromWireOutcome(wire: ReturnType<typeof readOutcome>): Outcome<unknown, unknown> {
  if (wire.tag === "callFailure") return wire.callFailure;
  const decoded = decodeJsonBytes(wire.bytes);
  if (!decoded.ok) return callFailure("internal", `Invalid JSON in outcome: ${decoded.reason}`);
  if (wire.tag === "value") return ok(decoded.value);
  if (isTaggedFailure(decoded.value)) return fail(decoded.value);
  return { ok: false, error: decoded.value };
}

async function callOutcome(question: RpcQuestionHandle, bound?: BoundMethod): Promise<Outcome<unknown, unknown>> {
  try {
    const answer = await question.promise;
    try {
      const r = readRootStruct(answer.content);
      const outcome = readChildStruct(r, 0);
      const result = bound ? bound.readOutcome(outcome) : fromWireOutcome(readOutcome(outcome));
      return !isCallFailure(result) && result.ok && utils.getSize(r).dataByteLength > 0 && utils.getBit(0, r) ? ok(result.value, { verdict: "negative" }) : result;
    } finally {
      answer.release();
    }
  } catch (error) {
    return callFailure("internal", error instanceof Error ? error.message : String(error));
  }
}

export class CapnpClient implements AsyncDisposable {
  readonly connection: RpcConnection;
  private readonly bootstrapRef: RpcClientRef;
  private readonly sessionRef: RpcClientRef;
  private readonly authPromise: Promise<CapnpAuthStatus>;
  private readonly chunkBytes: number;
  private closed = false;
  private readonly service: BoundService;
  private readonly cancellableInvokes = new Set<string>();

  constructor(transport: CapnpConnectionTransport, options: CapnpClientOptions = {}) {
    try {
      this.service = bindService(options);
    } catch (error) {
      transport.close();
      throw error;
    }
    this.chunkBytes = options.attachmentChunkBytes ?? CAPNP_ATTACHMENT_CHUNK_BYTES_DEFAULT;
    this.connection = new RpcConnection(transport, { limits: options.limits });
    this.bootstrapRef = this.connection.bootstrap();

    const mode = options.mode ?? "gate";
    if (mode === "direct") {
      this.sessionRef = this.bootstrapRef;
      this.authPromise = Promise.resolve({ refused: false });
    } else {
      const token = options.bearerToken ?? "";
      const metadata = options.metadata ?? [];
      const authQ = this.bootstrapRef.call(
        ACIDCAT_IFACE.Gate,
        GATE_METHOD.authenticate,
        (root) => {
          const p = initStructAtPtr(root, SIZE.TwoPtrs);
          utils.setText(0, token, p);
          writeHeaderList(p, 1, metadata);
        },
      );
      this.sessionRef = authQ.pipeline(0);
      this.authPromise = authQ.promise.then((answer) => {
        try {
          const r = readRootStruct(answer.content);
          const refused = utils.getBit(0, r);
          if (refused) {
            const ref = readChildStruct(r, 1);
            return {
              refused: true as const,
              refusal: { status: utils.getUint16(0, ref), message: utils.getText(0, ref) },
            };
          }
          if (this.service && utils.getSize(r).pointerLength > 2) {
            const ids = utils.getList(2, TextList, r);
            for (const id of ids) this.cancellableInvokes.add(id);
          }
          return { refused: false as const };
        } finally {
          answer.release();
        }
      });
      this.authPromise.catch(() => {});
    }
  }

  authenticate(): Promise<CapnpAuthStatus> {
    return this.authPromise;
  }

  async listCapabilities(): Promise<WireCapabilityInfo[]> {
    const q = this.sessionRef.call(ACIDCAT_IFACE.Session, SESSION_METHOD.listCapabilities, (root) => {
      initStructAtPtr(root, SIZE.Empty);
    });
    const answer = await q.promise;
    try {
      return readCapabilityInfoList(readRootStruct(answer.content), 0);
    } finally {
      answer.release();
    }
  }

  async listEvents(): Promise<string[]> {
    const q = this.sessionRef.call(ACIDCAT_IFACE.Session, SESSION_METHOD.listEvents, (root) => {
      initStructAtPtr(root, SIZE.Empty);
    });
    const answer = await q.promise;
    try {
      return readEventInfoList(readRootStruct(answer.content), 0);
    } finally {
      answer.release();
    }
  }

  startCall(id: string, input: unknown = {}): CapnpActiveCallHandle {
    const bound = this.service?.find("call", id);
    const rejected = (failure: CallFailure): CapnpActiveCallHandle => ({
      wait: async () => failure,
      cancel: async () => {},
      drop: () => {},
    });
    if (this.service && !bound) return rejected(callFailure("unknown-capability", "Unknown capability."));
    const callId = bound?.iface ?? ACIDCAT_IFACE.ActiveCall;
    let startQ;
    try {
      startQ = this.sessionRef.call(this.service?.id ?? ACIDCAT_IFACE.Session, bound?.method.ordinal ?? SESSION_METHOD.startCall, (root) => {
        if (bound) {
          bound.initParams(root, input);
        } else {
          const p = initStructAtPtr(root, SIZE.TwoPtrs);
          utils.setText(0, id, p);
          writeDataBytes(p, 1, encodeJsonBytes(input));
        }
      });
    } catch (error) {
      if (!bound) throw error;
      return rejected(callFailure("invalid-input", "Invalid typed input."));
    }
    const callRef = startQ.pipeline(0);
    const waitQ = callRef.call(callId, ACTIVE_CALL_METHOD.wait, (root) => {
      initStructAtPtr(root, SIZE.Empty);
    });
    void startQ.promise.then((ans) => ans.release(), () => {});

    let released = false;
    const releaseCall = () => {
      if (released) return;
      released = true;
      callRef.release();
    };

    const outcomePromise = callOutcome(waitQ, bound).finally(releaseCall);
    outcomePromise.catch(() => {});

    return {
      wait: () => outcomePromise,
      cancel: async () => {
        if (released) return;
        const cancelQ = callRef.call(callId, ACTIVE_CALL_METHOD.cancel, (root) => {
          initStructAtPtr(root, SIZE.Empty);
        });
        try {
          const ans = await cancelQ.promise;
          ans.release();
        } catch {
        }
      },
      drop: () => {
        waitQ.cancel();
        releaseCall();
      },
    };
  }

  async invoke(id: string, input: unknown = {}, signal?: AbortSignal): Promise<Outcome<unknown, unknown>> {
    if (signal?.aborted) return callFailure("cancelled", "Call cancelled.");
    if (this.service && (signal === undefined || this.cancellableInvokes.has(id))) {
      const bound = this.service.find("invoke", id);
      if (bound) {
        try {
          const question = this.sessionRef.call(this.service.id, bound.method.ordinal, (root) => bound.initParams(root, input));
          const outcome = callOutcome(question, bound);
          if (!signal) return outcome;
          const cancelled = Promise.withResolvers<CallFailure>();
          const onAbort = () => {
            question.cancel();
            cancelled.resolve(callFailure("cancelled", "Call cancelled."));
          };
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
          try {
            return await Promise.race([outcome, cancelled.promise]);
          } finally {
            signal.removeEventListener("abort", onAbort);
          }
        } catch {
          return callFailure("invalid-input", "Invalid typed input.");
        }
      }
    }
    const active = this.startCall(id, input);
    const onAbort = () => {
      void active.cancel();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await active.wait();
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async subscribe(
    id: string,
    input: unknown = {},
    resume: Resume = {},
    signal?: AbortSignal,
    hooks?: { readonly beforeAck?: ((occurrence: Occurrence, batchSize: number) => Promise<void> | void) | undefined },
  ): Promise<
    | { readonly ok: true; readonly stream: AsyncIterable<Occurrence>; readonly cancel: () => Promise<void> }
    | { readonly ok: false; readonly failure: CallFailure }
  > {
    if (signal?.aborted) return { ok: false, failure: callFailure("cancelled", "Subscription cancelled.") };
    const bound = this.service?.find("batch", id) ?? this.service?.find("event", id);
    if (this.service && !bound) return { ok: false, failure: callFailure("unknown-capability", "Unknown event.") };
    const queue = new AsyncQueue<Occurrence>();
    const sinkCap: RpcCapability = {
      call: async (ifaceId, methodId, params) => {
        if (ifaceId !== (bound?.iface ?? ACIDCAT_IFACE.EventSink)) {
          throw new RpcExceptionError("Unimplemented interface on EventSink.", Exception_Type.UNIMPLEMENTED);
        }
        const batch = methodId === EVENT_SINK_METHOD.occurrences && bound?.method.kind === "batch";
        if (methodId === EVENT_SINK_METHOD.occurrence || batch) {
          const p = readRootStruct(params);
          const items = batch ? bound.readOccurrences(p) :
            [bound ? bound.readOccurrence(readChildStruct(p, 0)) : readOccurrence(readChildStruct(p, 0))];
          for (const occ of items) queue.push(occ);
          if (hooks?.beforeAck !== undefined) {
            for (const occ of items) {
              const ack = hooks.beforeAck(occ, items.length);
              if (ack !== undefined) await ack;
            }
          }
          return { build: (root) => { initStructAtPtr(root, SIZE.Empty); } };
        }
        if (methodId === EVENT_SINK_METHOD.end) {
          const p = readRootStruct(params);
          const end = readSubscriptionEnd(readChildStruct(p, 0));
          if (end.tag === "complete") {
            queue.complete();
          } else {
            queue.fail(new CallFailureError(end.callFailure));
          }
          return { build: (root) => { initStructAtPtr(root, SIZE.Empty); } };
        }
        throw new RpcExceptionError(`Unknown EventSink method ${methodId}.`, Exception_Type.UNIMPLEMENTED);
      },
      onRelease: () => {
        queue.complete();
      },
    };

    let subQ;
    try {
      subQ = this.sessionRef.call(this.service?.id ?? ACIDCAT_IFACE.Session, bound?.method.ordinal ?? SESSION_METHOD.subscribe, (root, addCap) => {
        const p = bound ? bound.initParams(root, input) : initStructAtPtr(root, SIZE.SubscribeParams);
        const cursor = bound?.cursor ?? 2;
        if (!bound) {
          utils.setText(0, id, p);
          writeDataBytes(p, 1, encodeJsonBytes(input));
        }
        if (resume.cursor !== undefined && resume.cursor.length > 0) utils.setText(cursor, resume.cursor, p);
        if (resume.maxAgeMs !== undefined) {
          utils.setBit(0, true, p);
          utils.setInt64(8, BigInt(Math.trunc(resume.maxAgeMs)), p);
        }
        writeInterfaceField(p, cursor + 1, addCap(sinkCap));
      });
    } catch (error) {
      if (!bound) throw error;
      return { ok: false, failure: callFailure("invalid-input", "Invalid typed input.") };
    }

    const answer = await subQ.promise;
    try {
      const r = readRootStruct(answer.content);
      const subRes = readChildStruct(r, 0);
      const disc = utils.getUint16(0, subRes);
      if (disc === 1) {
        return { ok: false, failure: readCallFailure(readChildStruct(subRes, 0)) };
      }
      const handleIdx = readInterfaceCapIndex(subRes, 0);
      const handleRef = handleIdx === undefined ? null : answer.getCap(handleIdx);

      let cancelled = false;
      const cancel = async () => {
        if (cancelled) return;
        cancelled = true;
        queue.complete();
        if (handleRef !== null) {
          try {
            const cq = handleRef.call(this.service?.handle ?? ACIDCAT_IFACE.SubscriptionHandle, SUBSCRIPTION_HANDLE_METHOD.cancel, (root) => {
              initStructAtPtr(root, SIZE.Empty);
            });
            const ca = await cq.promise;
            ca.release();
          } catch {
          } finally {
            handleRef.release();
          }
        }
      };

      if (signal !== undefined) {
        if (signal.aborted) {
          void cancel();
        } else {
          signal.addEventListener("abort", () => void cancel(), { once: true });
        }
      }

      return { ok: true, stream: queue, cancel };
    } finally {
      answer.release();
    }
  }

  async getState(id: string): Promise<{ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly failure: CallFailure }> {
    const bound = this.service?.find("state", id);
    if (this.service && !bound) return { ok: false, failure: callFailure("unknown-capability", "Unknown state.") };
    const q = this.sessionRef.call(this.service?.id ?? ACIDCAT_IFACE.Session, bound?.method.ordinal ?? SESSION_METHOD.getState, (root) => {
      if (bound) {
        initStructAtPtr(root, SIZE.Empty);
        return;
      }
      const p = initStructAtPtr(root, SIZE.OnePtr);
      utils.setText(0, id, p);
    });
    const answer = await q.promise;
    try {
      const r = readRootStruct(answer.content);
      const st = readChildStruct(r, 0);
      if (bound) {
        const outcome = bound.readOutcome(st);
        if (isCallFailure(outcome)) return { ok: false, failure: outcome };
        return outcome.ok ? outcome : { ok: false, failure: callFailure("internal", "Invalid state.") };
      }
      const disc = utils.getUint16(0, st);
      if (disc === 1) return { ok: false, failure: readCallFailure(readChildStruct(st, 0)) };
      const decoded = decodeJsonBytes(readDataBytes(st, 0));
      if (!decoded.ok) return { ok: false, failure: callFailure("internal", `Invalid JSON state: ${decoded.reason}`) };
      return { ok: true, value: decoded.value };
    } finally {
      answer.release();
    }
  }

  async watchCapabilities(signal?: AbortSignal): Promise<
    | { readonly ok: true; readonly stream: AsyncIterable<WireCapabilityUpdate>; readonly cancel: () => Promise<void> }
    | { readonly ok: false; readonly failure: CallFailure }
  > {
    if (signal?.aborted) return { ok: false, failure: callFailure("cancelled", "Watch cancelled.") };
    const queue = new AsyncQueue<WireCapabilityUpdate>();
    const sinkCap: RpcCapability = {
      call: (ifaceId, methodId, params) => {
        if (ifaceId !== ACIDCAT_IFACE.CapabilityWatchSink) {
          throw new RpcExceptionError("Unimplemented interface on CapabilityWatchSink.", Exception_Type.UNIMPLEMENTED);
        }
        if (methodId === CAPABILITY_WATCH_SINK_METHOD.update) {
          const p = readRootStruct(params);
          queue.push(readCapabilityUpdate(readChildStruct(p, 0)));
          return { build: (root) => { initStructAtPtr(root, SIZE.Empty); } };
        }
        if (methodId === CAPABILITY_WATCH_SINK_METHOD.end) {
          const p = readRootStruct(params);
          const end = readSubscriptionEnd(readChildStruct(p, 0));
          if (end.tag === "complete") queue.complete();
          else queue.fail(new Error(end.callFailure.message));
          return { build: (root) => { initStructAtPtr(root, SIZE.Empty); } };
        }
        throw new RpcExceptionError(`Unknown CapabilityWatchSink method ${methodId}.`, Exception_Type.UNIMPLEMENTED);
      },
      onRelease: () => {
        queue.complete();
      },
    };

    const q = this.sessionRef.call(ACIDCAT_IFACE.Session, SESSION_METHOD.watchCapabilities, (root, addCap) => {
      const p = initStructAtPtr(root, SIZE.OnePtr);
      writeInterfaceField(p, 0, addCap(sinkCap));
    });
    const answer = await q.promise;
    try {
      const r = readRootStruct(answer.content);
      const subRes = readChildStruct(r, 0);
      if (utils.getUint16(0, subRes) === 1) {
        return { ok: false, failure: readCallFailure(readChildStruct(subRes, 0)) };
      }
      const handleIdx = readInterfaceCapIndex(subRes, 0);
      const handleRef = handleIdx === undefined ? null : answer.getCap(handleIdx);
      let cancelled = false;
      const cancel = async () => {
        if (cancelled) return;
        cancelled = true;
        queue.complete();
        if (handleRef !== null) {
          try {
            const cq = handleRef.call(ACIDCAT_IFACE.SubscriptionHandle, SUBSCRIPTION_HANDLE_METHOD.cancel, (root) => {
              initStructAtPtr(root, SIZE.Empty);
            });
            const ca = await cq.promise;
            ca.release();
          } catch {
          } finally {
            handleRef.release();
          }
        }
      };
      if (signal !== undefined) {
        if (signal.aborted) void cancel();
        else signal.addEventListener("abort", () => void cancel(), { once: true });
      }
      return { ok: true, stream: queue, cancel };
    } finally {
      answer.release();
    }
  }

  async registerAttachment(input: {
    readonly name?: string | undefined;
    readonly mediaType?: string | undefined;
    readonly sha256?: string | undefined;
    readonly data: Uint8Array | ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>;
    readonly chunkBytes?: number | undefined;
  }): Promise<{ readonly ok: true; readonly meta: WireAttachmentMeta } | { readonly ok: false; readonly failure: CallFailure }> {
    const q = this.sessionRef.call(ACIDCAT_IFACE.Session, SESSION_METHOD.registerAttachment, (root) => {
      const p = initStructAtPtr(root, SIZE.RegisterAttachmentParams);
      utils.setText(0, input.name ?? "", p);
      utils.setText(1, input.mediaType ?? "", p);
      if (input.sha256 !== undefined && input.sha256.length > 0) {
        utils.setText(2, input.sha256, p);
      }
    });

    const answer = await q.promise;
    let writerRef: RpcClientRef | null = null;
    try {
      const r = readRootStruct(answer.content);
      const out = readChildStruct(r, 0);
      if (utils.getUint16(0, out) === 1) {
        return { ok: false, failure: readCallFailure(readChildStruct(out, 0)) };
      }
      const idx = readInterfaceCapIndex(out, 0);
      writerRef = idx === undefined ? null : answer.getCap(idx);
    } finally {
      answer.release();
    }

    if (writerRef === null) return { ok: false, failure: callFailure("internal", "Missing AttachmentWriter capability.") };
    const chunkSize = input.chunkBytes ?? this.chunkBytes;

    const sendChunk = async (bytes: Uint8Array) => {
      for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
        const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength));
        const wq = writerRef.call(
          ACIDCAT_IFACE.AttachmentWriter,
          ATTACHMENT_WRITER_METHOD.write,
          (root) => {
            const p = initStructAtPtr(root, SIZE.OnePtr);
            writeDataBytes(p, 0, slice);
          },
          { stream: true },
        );
        const wa = await wq.promise;
        wa.release();
      }
    };

    try {
      if (input.data instanceof Uint8Array) {
        await sendChunk(input.data);
      } else if ("getReader" in input.data) {
        const reader = input.data.getReader();
        try {
          for (;;) {
            const next = await reader.read();
            if (next.done) break;
            if (next.value.byteLength > 0) await sendChunk(next.value);
          }
        } finally {
          reader.releaseLock();
        }
      } else {
        for await (const chunk of input.data) {
          if (chunk.byteLength > 0) await sendChunk(chunk);
        }
      }

      const fq = writerRef.call(ACIDCAT_IFACE.AttachmentWriter, ATTACHMENT_WRITER_METHOD.finish, (root) => {
        initStructAtPtr(root, SIZE.Empty);
      });
      const fa = await fq.promise;
      try {
        const fr = readRootStruct(fa.content);
        const metaRes = readChildStruct(fr, 0);
        if (utils.getUint16(0, metaRes) === 1) {
          return { ok: false, failure: readCallFailure(readChildStruct(metaRes, 0)) };
        }
        return { ok: true, meta: readAttachmentMeta(readChildStruct(metaRes, 0)) };
      } finally {
        fa.release();
      }
    } finally {
      writerRef.release();
    }
  }

  async openAttachment(handle: string): Promise<
    | { readonly ok: true; readonly meta: WireAttachmentMeta; readonly stream: ReadableStream<Uint8Array> }
    | { readonly ok: false; readonly failure: CallFailure }
  > {
    const q = this.sessionRef.call(ACIDCAT_IFACE.Session, SESSION_METHOD.openAttachment, (root) => {
      const p = initStructAtPtr(root, SIZE.OnePtr);
      utils.setText(0, handle, p);
    });
    const answer = await q.promise;
    let attRef: RpcClientRef | null = null;
    try {
      const r = readRootStruct(answer.content);
      const out = readChildStruct(r, 0);
      if (utils.getUint16(0, out) === 1) {
        return { ok: false, failure: readCallFailure(readChildStruct(out, 0)) };
      }
      const idx = readInterfaceCapIndex(out, 0);
      attRef = idx === undefined ? null : answer.getCap(idx);
    } finally {
      answer.release();
    }

    if (attRef === null) return { ok: false, failure: callFailure("internal", "Missing Attachment capability.") };

    const metaQ = attRef.call(ACIDCAT_IFACE.Attachment, ATTACHMENT_METHOD.meta, (root) => {
      initStructAtPtr(root, SIZE.Empty);
    });
    const metaAnswer = await metaQ.promise;
    let meta: WireAttachmentMeta;
    try {
      meta = readAttachmentMeta(readChildStruct(readRootStruct(metaAnswer.content), 0));
    } finally {
      metaAnswer.release();
    }

    const chunkBytes = this.chunkBytes;
    const cap = attRef;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      cap.release();
    };

    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const rq = cap.call(ACIDCAT_IFACE.Attachment, ATTACHMENT_METHOD.read, (root) => {
            const p = initStructAtPtr(root, SIZE.ReadParams);
            utils.setUint32(0, chunkBytes, p);
          });
          const ra = await rq.promise;
          try {
            const rr = readRootStruct(ra.content);
            const chunk = readDataBytes(rr, 0);
            const done = utils.getBit(0, rr);
            if (chunk.byteLength > 0) {
              const copy = new Uint8Array(chunk.byteLength);
              copy.set(chunk);
              controller.enqueue(copy);
            }
            if (done) {
              release();
              controller.close();
            }
          } finally {
            ra.release();
          }
        } catch (error) {
          release();
          controller.error(error);
        }
      },
      cancel() {
        release();
      },
    });

    return { ok: true, meta, stream };
  }

  async releaseAttachment(handle: string): Promise<void> {
    const q = this.sessionRef.call(ACIDCAT_IFACE.Session, SESSION_METHOD.releaseAttachment, (root) => {
      const p = initStructAtPtr(root, SIZE.OnePtr);
      utils.setText(0, handle, p);
    });
    const answer = await q.promise;
    answer.release();
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      const q = this.sessionRef.call(ACIDCAT_IFACE.Session, SESSION_METHOD.close, (root) => {
        initStructAtPtr(root, SIZE.Empty);
      });
      const ans = await q.promise;
      ans.release();
    } catch {
    } finally {
      if (this.sessionRef !== this.bootstrapRef) this.sessionRef.release();
      this.bootstrapRef.release();
      this.connection.close();
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close();
  }
}
