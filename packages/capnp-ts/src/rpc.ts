import { Message, ObjectSize, Pointer, PointerType, Struct, Void, utils } from "capnp-es";
import {
  Call_SendResultsTo_Which,
  CapDescriptor_Which,
  Disembargo_Context_Which,
  Exception_Type,
  Message as RpcMessage,
  Message_Which,
  MessageTarget_Which,
  PromisedAnswer_Op_Which,
  Resolve_Which,
  Return_Which,
} from "capnp-es/capnp/rpc";
import type { CapDescriptor, Payload } from "capnp-es/capnp/rpc";

import { decodeCapnpMessage, encodeCapnpFrame, resolveCapnpLimits } from "./framing.ts";
import type { CapnpConnectionTransport, CapnpLimits, ResolvedCapnpLimits } from "./framing.ts";

class RawStruct extends Struct {
  static override readonly _capnp = { displayName: "Struct", id: "0", size: new ObjectSize(0, 0) };
}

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

export class RpcExceptionError extends Error {
  readonly rpcType: Exception_Type;

  constructor(reason: string, rpcType: Exception_Type = Exception_Type.FAILED) {
    super(reason);
    this.name = "RpcExceptionError";
    this.rpcType = rpcType;
  }
}

export interface RpcCallContext {
  readonly signal: AbortSignal;
  readonly getCap: (index: number) => RpcClientRef | null;
  readonly exportCap: (cap: RpcCapability) => number;
}

export interface RpcCallResult {
  readonly build: (root: Pointer, exportCap: (cap: RpcCapability) => number) => void;
}

export interface RpcCapability {
  readonly call: (
    interfaceId: bigint,
    methodId: number,
    params: Pointer,
    context: RpcCallContext,
  ) => Promise<RpcCallResult> | RpcCallResult;
  readonly onRelease?: (() => void) | undefined;
}

export interface RpcAnswerResult {
  readonly content: Pointer;
  readonly getCap: (index: number) => RpcClientRef | null;
  readonly release: () => void;
}

export interface RpcQuestionHandle {
  readonly questionId: number;
  readonly promise: Promise<RpcAnswerResult>;
  readonly pipeline: (pointerFieldIndex: number) => RpcClientRef;
  readonly cancel: () => void;
}

export interface RpcClientCallOptions {
  readonly signal?: AbortSignal | undefined;
  readonly stream?: boolean | undefined;
}

export interface RpcClientRef {
  readonly call: (
    interfaceId: bigint,
    methodId: number,
    buildParams: (root: Pointer, addCap: (cap: RpcCapability | RpcClientRef | null) => number) => void,
    options?: RpcClientCallOptions,
  ) => RpcQuestionHandle;
  readonly release: () => void;
}

interface ExportEntry {
  readonly id: number;
  readonly cap: RpcCapability;
  refCount: number;
}

type ImportResolution =
  | { readonly kind: "import"; readonly importId: number }
  | { readonly kind: "export"; readonly exportId: number }
  | { readonly kind: "ref"; readonly ref: RpcClientRef }
  | { readonly kind: "error"; readonly error: Error };

interface ImportEntry {
  readonly id: number;
  remoteRefs: number;
  localRefs: number;
  resolvedTo?: ImportResolution;
}

interface QuestionEntry {
  readonly id: number;
  readonly sentParamExportIds: number[];
  readonly resolve: (result: RpcAnswerResult) => void;
  readonly reject: (error: Error) => void;
  finished: boolean;
  resolvedCapRefs: (RpcClientRef | null)[];
  readonly retainedCapIndices: Set<number>;
  resolvedRoot?: Pointer;
  error?: Error;
  readonly resolvedListeners: (() => void)[];
}

interface QueuedPipelinedCall {
  readonly answerId: number;
  readonly interfaceId: bigint;
  readonly methodId: number;
  readonly params: Pointer;
  readonly paramCaps: (RpcClientRef | null)[];
  readonly transform: readonly number[];
  readonly sendResultsToCaller: boolean;
}

interface AnswerEntry {
  readonly id: number;
  readonly abortController: AbortController;
  readonly exportedResultIds: number[];
  done: boolean;
  resultRoot?: Pointer;
  resultCapEntries?: (ExportEntry | RpcClientRef | null)[];
  error?: Error;
  readonly queued: QueuedPipelinedCall[];
  readonly resolvedListeners: (() => void)[];
}

export interface RpcConnectionOptions {
  readonly bootstrap?: RpcCapability | undefined;
  readonly limits?: CapnpLimits | undefined;
  readonly onClose?: ((error?: Error) => void) | undefined;
}

export class RpcConnection {
  private readonly transport: CapnpConnectionTransport;
  private readonly limits: ResolvedCapnpLimits;
  private readonly bootstrapCap: RpcCapability | undefined;
  private readonly onCloseCallback: ((error?: Error) => void) | undefined;

  private nextQuestionId = 1;
  private nextExportId = 1;

  private readonly questions = new Map<number, QuestionEntry>();
  private readonly answers = new Map<number, AnswerEntry>();
  private readonly exports = new Map<number, ExportEntry>();
  private readonly imports = new Map<number, ImportEntry>();
  private readonly capToExportId = new WeakMap<RpcCapability, number>();

  private closed = false;
  private closeError: Error | undefined;

  constructor(transport: CapnpConnectionTransport, options?: RpcConnectionOptions) {
    this.transport = transport;
    this.limits = resolveCapnpLimits(options?.limits);
    this.bootstrapCap = options?.bootstrap;
    this.onCloseCallback = options?.onClose;

    this.transport.onFrame((frame) => this.handleRawFrame(frame));
    this.transport.onClose((error) => this.handleClosed(error));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  bootstrap(): RpcClientRef {
    if (this.closed) {
      return this.brokenClientRef(this.closeError ?? new RpcExceptionError("Connection closed.", Exception_Type.DISCONNECTED));
    }
    const questionId = this.nextQuestionId++;
    const entry = this.registerQuestion(questionId, []);
    const promise = this.questionPromises.get(entry.id);
    this.questionPromises.delete(entry.id);
    const msg = new Message();
    const root = msg.initRoot(RpcMessage);
    const boot = root._initBootstrap();
    boot.questionId = questionId;
    this.sendMessage(msg);
    const ref = this.createPromisedClientRef(entry, []);
    void promise?.then((res) => res.release(), () => {});
    return ref;
  }

  close(code?: number, reason?: string): void {
    if (this.closed) return;
    this.transport.close(code, reason);
    this.handleClosed();
  }

  abort(reason: string, type: Exception_Type = Exception_Type.FAILED): void {
    if (this.closed) return;
    try {
      const msg = new Message();
      const root = msg.initRoot(RpcMessage);
      const exc = root._initAbort();
      exc.reason = reason;
      exc.type = type;
      this.sendMessage(msg);
    } catch {
    }
    this.close();
  }

  private sendMessage(message: Message): void {
    if (this.closed) return;
    this.transport.send(encodeCapnpFrame(message));
  }

  private handleClosed(error?: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.closeError = error ?? new RpcExceptionError("Connection closed.", Exception_Type.DISCONNECTED);

    for (const q of this.questions.values()) {
      q.error = this.closeError;
      q.reject(this.closeError);
      for (const listener of q.resolvedListeners) listener();
    }
    this.questions.clear();

    for (const a of this.answers.values()) {
      a.abortController.abort();
    }
    this.answers.clear();

    for (const exp of this.exports.values()) {
      try {
        exp.cap.onRelease?.();
      } catch {
      }
    }
    this.exports.clear();
    this.imports.clear();
    this.onCloseCallback?.(error);
  }

  private handleRawFrame(frame: Uint8Array): void {
    if (this.closed) return;
    let decoded: Message;
    try {
      decoded = decodeCapnpMessage(frame, this.limits);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.abort(err.message, Exception_Type.FAILED);
      return;
    }
    try {
      const root = decoded.getRoot(RpcMessage);
      this.dispatchRpcMessage(root);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.abort(err.message, Exception_Type.FAILED);
    }
  }

  private dispatchRpcMessage(msg: RpcMessage): void {
    switch (msg.which()) {
      case Message_Which.BOOTSTRAP:
        this.handleBootstrap(msg.bootstrap.questionId);
        break;
      case Message_Which.CALL:
        this.handleCall(msg);
        break;
      case Message_Which.RETURN:
        this.handleReturn(msg);
        break;
      case Message_Which.FINISH:
        this.handleFinish(msg);
        break;
      case Message_Which.RELEASE:
        this.handleRelease(msg.release.id, msg.release.referenceCount);
        break;
      case Message_Which.RESOLVE:
        this.handleResolve(msg);
        break;
      case Message_Which.DISEMBARGO:
        this.handleDisembargo(msg);
        break;
      case Message_Which.ABORT:
        this.handleClosed(new RpcExceptionError(msg.abort.reason, msg.abort.type));
        break;
      case Message_Which.UNIMPLEMENTED:
        break;
      default: {
        const reply = new Message();
        const r = reply.initRoot(RpcMessage);
        const unimpl = r._initUnimplemented();
        utils.copyFrom(msg, unimpl);
        this.sendMessage(reply);
        break;
      }
    }
  }

  private exportLocalCap(cap: RpcCapability): ExportEntry {
    const existingId = this.capToExportId.get(cap);
    if (existingId !== undefined) {
      const entry = this.exports.get(existingId);
      if (entry !== undefined) {
        entry.refCount += 1;
        return entry;
      }
    }
    const id = this.nextExportId++;
    const entry: ExportEntry = { id, cap, refCount: 1 };
    this.exports.set(id, entry);
    this.capToExportId.set(cap, id);
    return entry;
  }

  private releaseExport(id: number, count: number): void {
    const entry = this.exports.get(id);
    if (entry === undefined) return;
    entry.refCount -= count;
    if (entry.refCount <= 0) {
      this.exports.delete(id);
      this.capToExportId.delete(entry.cap);
      try {
        entry.cap.onRelease?.();
      } catch {
      }
    }
  }

  private retainImport(importId: number): ImportEntry {
    const existing = this.imports.get(importId);
    if (existing !== undefined) {
      existing.remoteRefs += 1;
      existing.localRefs += 1;
      return existing;
    }
    const entry: ImportEntry = { id: importId, remoteRefs: 1, localRefs: 1 };
    this.imports.set(importId, entry);
    return entry;
  }

  private releaseImportLocal(importId: number): void {
    const entry = this.imports.get(importId);
    if (entry === undefined) return;
    entry.localRefs -= 1;
    if (entry.localRefs <= 0) {
      const refsToRelease = entry.remoteRefs;
      const resolved = entry.resolvedTo;
      this.imports.delete(importId);
      if (refsToRelease > 0 && !this.closed) {
        const msg = new Message();
        const root = msg.initRoot(RpcMessage);
        const rel = root._initRelease();
        rel.id = importId;
        rel.referenceCount = refsToRelease;
        this.sendMessage(msg);
      }
      if (resolved?.kind === "import") {
        this.releaseImportLocal(resolved.importId);
      } else if (resolved?.kind === "ref") {
        resolved.ref.release();
      }
    }
  }

  private decodePayloadCaps(payload: Payload): (RpcClientRef | null)[] {
    if (!payload._hasCapTable()) return [];
    const capTable = payload.capTable;
    const refs: (RpcClientRef | null)[] = [];
    for (let i = 0; i < capTable.length; i++) {
      refs.push(this.decodeCapDescriptor(capTable.at(i)));
    }
    return refs;
  }

  private decodeCapDescriptor(desc: CapDescriptor): RpcClientRef | null {
    switch (desc.which()) {
      case CapDescriptor_Which.NONE:
        return null;
      case CapDescriptor_Which.SENDER_HOSTED: {
        const entry = this.retainImport(desc.senderHosted);
        return this.createImportClientRef(entry.id);
      }
      case CapDescriptor_Which.SENDER_PROMISE: {
        const entry = this.retainImport(desc.senderPromise);
        return this.createImportClientRef(entry.id);
      }
      case CapDescriptor_Which.RECEIVER_HOSTED: {
        const exp = this.exports.get(desc.receiverHosted);
        if (exp === undefined) return this.brokenClientRef(new RpcExceptionError(`Unknown receiverHosted export ${desc.receiverHosted}.`));
        return this.createLocalClientRef(exp.cap);
      }
      case CapDescriptor_Which.RECEIVER_ANSWER: {
        const ra = desc.receiverAnswer;
        const answer = this.answers.get(ra.questionId);
        if (answer === undefined) return this.brokenClientRef(new RpcExceptionError(`Unknown receiverAnswer ${ra.questionId}.`));
        try {
          const transform = this.readTransform(ra.transform);
          return this.resolveAnswerTargetAsClientRef(answer, transform);
        } catch (error) {
          return this.brokenClientRef(error instanceof Error ? error : new Error(String(error)));
        }
      }
      default:
        return this.brokenClientRef(new RpcExceptionError("Unsupported CapDescriptor."));
    }
  }

  private readTransform(ops: { readonly length: number; readonly at: (i: number) => { readonly which: () => PromisedAnswer_Op_Which; readonly getPointerField: number } }): number[] {
    const transform: number[] = [];
    for (let i = 0; i < ops.length; i++) {
      const op = ops.at(i);
      const which = op.which();
      if (which === PromisedAnswer_Op_Which.GET_POINTER_FIELD) {
        transform.push(op.getPointerField);
      } else if (which === PromisedAnswer_Op_Which.NOOP) {
        continue;
      } else {
        throw new RpcExceptionError(`Unsupported PromisedAnswer.Op (${String(which)}).`, Exception_Type.UNIMPLEMENTED);
      }
    }
    return transform;
  }

  private handleBootstrap(questionId: number): void {
    const answer: AnswerEntry = {
      id: questionId,
      abortController: new AbortController(),
      exportedResultIds: [],
      done: true,
      queued: [],
      resolvedListeners: [],
    };
    this.answers.set(questionId, answer);

    const reply = new Message();
    const root = reply.initRoot(RpcMessage);
    const ret = root._initReturn();
    ret.answerId = questionId;
    ret.releaseParamCaps = false;

    if (this.bootstrapCap === undefined) {
      const exc = ret._initException();
      exc.type = Exception_Type.UNIMPLEMENTED;
      exc.reason = "No bootstrap capability exported.";
      answer.error = new RpcExceptionError(exc.reason, Exception_Type.UNIMPLEMENTED);
      this.sendMessage(reply);
      return;
    }

    const exp = this.exportResultCapForAnswer(answer, this.bootstrapCap);
    const results = ret._initResults();
    const capTable = results._initCapTable(1);
    capTable.at(0).senderHosted = exp.id;
    utils.setInterfacePointer(0, results.content);

    answer.resultRoot = results.content;
    answer.resultCapEntries = [exp];
    this.sendMessage(reply);
  }

  private handleCall(msg: RpcMessage): void {
    const call = msg.call;
    const answerId = call.questionId;
    const interfaceId = call.interfaceId;
    const methodId = call.methodId;
    const paramCaps = this.decodePayloadCaps(call.params);
    const params = call.params.content;
    const sendResultsToCaller = call.sendResultsTo.which() === Call_SendResultsTo_Which.CALLER;

    const answer: AnswerEntry = {
      id: answerId,
      abortController: new AbortController(),
      exportedResultIds: [],
      done: false,
      queued: [],
      resolvedListeners: [],
    };
    this.answers.set(answerId, answer);

    const target = call.target;
    if (target.which() === MessageTarget_Which.IMPORTED_CAP) {
      const exp = this.exports.get(target.importedCap);
      if (exp === undefined) {
        this.finishAnswerException(answer, new RpcExceptionError(`Unknown export ${target.importedCap}.`, Exception_Type.FAILED));
        return;
      }
      this.executeOnCapability(answer, exp.cap, interfaceId, methodId, params, paramCaps, sendResultsToCaller);
      return;
    }

    if (target.which() === MessageTarget_Which.PROMISED_ANSWER) {
      const pa = target.promisedAnswer;
      const sourceAnswer = this.answers.get(pa.questionId);
      let transform: number[];
      try {
        transform = this.readTransform(pa.transform);
      } catch (error) {
        this.finishAnswerException(answer, error instanceof Error ? error : new Error(String(error)));
        return;
      }
      if (sourceAnswer === undefined) {
        this.finishAnswerException(answer, new RpcExceptionError(`Unknown promised answer ${pa.questionId}.`, Exception_Type.FAILED));
        return;
      }
      const queued: QueuedPipelinedCall = {
        answerId,
        interfaceId,
        methodId,
        params,
        paramCaps,
        transform,
        sendResultsToCaller,
      };
      if (sourceAnswer.done) {
        this.dispatchPipelinedCall(sourceAnswer, queued);
      } else {
        sourceAnswer.queued.push(queued);
      }
      return;
    }

    this.finishAnswerException(answer, new RpcExceptionError("Unsupported MessageTarget.", Exception_Type.UNIMPLEMENTED));
  }

  private dispatchPipelinedCall(source: AnswerEntry, queued: QueuedPipelinedCall): void {
    const answer = this.answers.get(queued.answerId);
    if (answer === undefined) return;
    if (source.error !== undefined) {
      this.finishAnswerException(answer, source.error);
      return;
    }
    const targetEntry = this.followAnswerTransform(source, queued.transform);
    if (targetEntry === null) {
      this.finishAnswerException(answer, new RpcExceptionError("Called null capability.", Exception_Type.FAILED));
      return;
    }
    if ("cap" in targetEntry) {
      this.executeOnCapability(
        answer,
        targetEntry.cap,
        queued.interfaceId,
        queued.methodId,
        queued.params,
        queued.paramCaps,
        queued.sendResultsToCaller,
      );
      return;
    }
    const q = targetEntry.call(queued.interfaceId, queued.methodId, (root) => {
      utils.copyFrom(queued.params, root);
    });
    void q.promise.then(
      (res) => {
        this.finishAnswerResult(answer, {
          build: (root) => {
            utils.copyFrom(res.content, root);
          },
        }, queued.sendResultsToCaller);
        res.release();
      },
      (error: unknown) => {
        const err = error instanceof Error ? error : new Error(String(error));
        this.finishAnswerException(answer, err);
      },
    );
  }

  private followAnswerTransform(source: AnswerEntry, transform: readonly number[]): ExportEntry | RpcClientRef | null {
    let ptr = source.resultRoot;
    if (ptr === undefined || utils.isNull(ptr)) return null;
    for (const fieldIndex of transform) {
      if (utils.isNull(ptr)) return null;
      const struct = utils.getAs(RawStruct, ptr);
      if (fieldIndex >= utils.getSize(struct).pointerLength) return null;
      ptr = utils.getPointer(fieldIndex, struct);
    }
    if (utils.isNull(ptr) || utils.getPointerType(ptr) !== PointerType.OTHER) return null;
    const capIdx = utils.getCapabilityId(ptr);
    const entry = source.resultCapEntries?.[capIdx];
    return entry ?? null;
  }

  private resolveAnswerTargetAsClientRef(source: AnswerEntry, transform: readonly number[]): RpcClientRef {
    const resolveDone = (): RpcClientRef => {
      if (source.error !== undefined) return this.brokenClientRef(source.error);
      const entry = this.followAnswerTransform(source, transform);
      if (entry === null) return this.brokenClientRef(new RpcExceptionError("Null receiverAnswer capability."));
      if ("cap" in entry) return this.createLocalClientRef(entry.cap);
      return entry;
    };
    if (source.done) {
      return resolveDone();
    }
    let resolvedRef: RpcClientRef | undefined;
    let released = false;
    const ready = new Promise<RpcClientRef>((resolve) => {
      source.resolvedListeners.push(() => {
        resolvedRef = resolveDone();
        if (released) resolvedRef.release();
        resolve(resolvedRef);
      });
    });
    return {
      call: (interfaceId, methodId, buildParams, options) => {
        if (released) return this.brokenQuestionHandle(new RpcExceptionError("Capability already released."));
        if (resolvedRef !== undefined) return resolvedRef.call(interfaceId, methodId, buildParams, options);
        let activeHandle: RpcQuestionHandle | undefined;
        let canceled = false;
        const promise = ready.then((target) => {
          if (canceled) throw new RpcExceptionError("Call cancelled before resolution.", Exception_Type.FAILED);
          activeHandle = target.call(interfaceId, methodId, buildParams, options);
          return activeHandle.promise;
        });
        promise.catch(() => {});
        return {
          questionId: 0,
          promise,
          pipeline: () => this.brokenClientRef(new RpcExceptionError("Pipelining on pending receiverAnswer not supported.")),
          cancel: () => {
            canceled = true;
            activeHandle?.cancel();
          },
        };
      },
      release: () => {
        if (released) return;
        released = true;
        resolvedRef?.release();
      },
    };
  }

  private executeOnCapability(
    answer: AnswerEntry,
    cap: RpcCapability,
    interfaceId: bigint,
    methodId: number,
    params: Pointer,
    paramCaps: (RpcClientRef | null)[],
    sendResultsToCaller: boolean,
  ): void {
    const usedCapIndices = new Set<number>();
    const context: RpcCallContext = {
      signal: answer.abortController.signal,
      getCap: (index) => {
        usedCapIndices.add(index);
        return paramCaps[index] ?? null;
      },
      exportCap: () => {
        throw new Error("exportCap must be called inside RpcCallResult.build.");
      },
    };

    const releaseUnusedParamCaps = () => {
      for (let i = 0; i < paramCaps.length; i++) {
        if (!usedCapIndices.has(i)) paramCaps[i]?.release();
      }
    };

    Promise.resolve()
      .then(() => cap.call(interfaceId, methodId, params, context))
      .then(
        (result) => {
          releaseUnusedParamCaps();
          this.finishAnswerResult(answer, result, sendResultsToCaller);
        },
        (error: unknown) => {
          releaseUnusedParamCaps();
          const err = error instanceof Error ? error : new Error(String(error));
          this.finishAnswerException(answer, err);
        },
      );
  }

  private finishAnswerResult(answer: AnswerEntry, result: RpcCallResult, sendResultsToCaller: boolean): void {
    if (answer.done) return;
    answer.done = true;

    const reply = new Message();
    const root = reply.initRoot(RpcMessage);
    const ret = root._initReturn();
    ret.answerId = answer.id;
    ret.releaseParamCaps = false;

    const exportedEntries: ExportEntry[] = [];
    const results = ret._initResults();
    result.build(results.content, (cap) => {
      const exp = this.exportResultCapForAnswer(answer, cap);
      exportedEntries.push(exp);
      return exportedEntries.length - 1;
    });

    if (exportedEntries.length > 0) {
      const capTable = results._initCapTable(exportedEntries.length);
      for (let i = 0; i < exportedEntries.length; i++) {
        const exp = exportedEntries[i];
        if (exp !== undefined) capTable.at(i).senderHosted = exp.id;
      }
    }

    answer.resultRoot = results.content;
    answer.resultCapEntries = exportedEntries;

    if (sendResultsToCaller && !this.closed) {
      this.sendMessage(reply);
    }

    const queued = answer.queued.splice(0, answer.queued.length);
    for (const q of queued) this.dispatchPipelinedCall(answer, q);
    const listeners = answer.resolvedListeners.splice(0, answer.resolvedListeners.length);
    for (const listener of listeners) listener();
  }

  private finishAnswerException(answer: AnswerEntry, error: Error): void {
    if (answer.done) return;
    answer.done = true;
    answer.error = error;

    if (!this.closed) {
      const reply = new Message();
      const root = reply.initRoot(RpcMessage);
      const ret = root._initReturn();
      ret.answerId = answer.id;
      ret.releaseParamCaps = false;
      if (answer.abortController.signal.aborted && error.name === "AbortError") {
        ret.canceled = true;
      } else {
        const exc = ret._initException();
        exc.reason = error.message;
        exc.type = error instanceof RpcExceptionError ? error.rpcType : Exception_Type.FAILED;
      }
      this.sendMessage(reply);
    }

    const queued = answer.queued.splice(0, answer.queued.length);
    for (const q of queued) this.dispatchPipelinedCall(answer, q);
    const listeners = answer.resolvedListeners.splice(0, answer.resolvedListeners.length);
    for (const listener of listeners) listener();
  }

  private exportResultCapForAnswer(answer: AnswerEntry, cap: RpcCapability): ExportEntry {
    const exp = this.exportLocalCap(cap);
    exp.refCount += 1;
    answer.exportedResultIds.push(exp.id);
    return exp;
  }

  private handleFinish(msg: RpcMessage): void {
    const finish = msg.finish;
    const answer = this.answers.get(finish.questionId);
    if (answer === undefined) return;
    if (!answer.done) {
      answer.abortController.abort();
    }
    const releaseCount = finish.releaseResultCaps ? 2 : 1;
    for (const expId of answer.exportedResultIds) {
      this.releaseExport(expId, releaseCount);
    }
    this.answers.delete(finish.questionId);
  }

  private handleRelease(exportId: number, referenceCount: number): void {
    this.releaseExport(exportId, referenceCount);
  }

  private handleResolve(msg: RpcMessage): void {
    const resolve = msg.resolve;
    const imp = this.imports.get(resolve.promiseId);
    if (imp === undefined) return;
    const previous = imp.resolvedTo;
    if (previous?.kind === "import") {
      this.releaseImportLocal(previous.importId);
    } else if (previous?.kind === "ref") {
      previous.ref.release();
    }
    if (resolve.which() === Resolve_Which.CAP) {
      const desc = resolve.cap;
      switch (desc.which()) {
        case CapDescriptor_Which.SENDER_HOSTED: {
          if (desc.senderHosted !== imp.id) {
            this.retainImport(desc.senderHosted);
            imp.resolvedTo = { kind: "import", importId: desc.senderHosted };
          }
          break;
        }
        case CapDescriptor_Which.SENDER_PROMISE: {
          if (desc.senderPromise !== imp.id) {
            this.retainImport(desc.senderPromise);
            imp.resolvedTo = { kind: "import", importId: desc.senderPromise };
          }
          break;
        }
        case CapDescriptor_Which.RECEIVER_HOSTED: {
          imp.resolvedTo = { kind: "export", exportId: desc.receiverHosted };
          break;
        }
        case CapDescriptor_Which.RECEIVER_ANSWER: {
          const ra = desc.receiverAnswer;
          const answer = this.answers.get(ra.questionId);
          if (answer === undefined) {
            imp.resolvedTo = { kind: "error", error: new RpcExceptionError(`Unknown receiverAnswer ${ra.questionId}.`) };
            break;
          }
          try {
            const transform = this.readTransform(ra.transform);
            imp.resolvedTo = { kind: "ref", ref: this.resolveAnswerTargetAsClientRef(answer, transform) };
          } catch (error) {
            imp.resolvedTo = { kind: "error", error: error instanceof Error ? error : new Error(String(error)) };
          }
          break;
        }
        case CapDescriptor_Which.NONE: {
          imp.resolvedTo = { kind: "error", error: new RpcExceptionError("Resolved to null capability.") };
          break;
        }
        default: {
          imp.resolvedTo = { kind: "error", error: new RpcExceptionError("Unsupported CapDescriptor in Resolve.", Exception_Type.UNIMPLEMENTED) };
          break;
        }
      }
    } else if (resolve.which() === Resolve_Which.EXCEPTION) {
      imp.resolvedTo = { kind: "error", error: new RpcExceptionError(resolve.exception.reason, resolve.exception.type) };
    }
  }

  private handleDisembargo(msg: RpcMessage): void {
    const disembargo = msg.disembargo;
    if (disembargo.context.which() !== Disembargo_Context_Which.SENDER_LOOPBACK) return;
    const embargoId = disembargo.context.senderLoopback;
    const reply = new Message();
    const root = reply.initRoot(RpcMessage);
    const out = root._initDisembargo();
    const ctx = out._initContext();
    ctx.receiverLoopback = embargoId;
    const target = disembargo.target;
    const outTarget = out._initTarget();
    if (target.which() === MessageTarget_Which.IMPORTED_CAP) {
      outTarget.importedCap = target.importedCap;
    } else if (target.which() === MessageTarget_Which.PROMISED_ANSWER) {
      const pa = target.promisedAnswer;
      const outPa = outTarget._initPromisedAnswer();
      outPa.questionId = pa.questionId;
      const ops = this.readTransform(pa.transform);
      const outOps = outPa._initTransform(ops.length);
      for (let i = 0; i < ops.length; i++) {
        const field = ops[i];
        if (field !== undefined) outOps.at(i).getPointerField = field;
      }
    }
    this.sendMessage(reply);
  }

  private handleReturn(msg: RpcMessage): void {
    const ret = msg.return;
    const questionId = ret.answerId;
    const question = this.questions.get(questionId);
    if (question === undefined) return;
    this.questions.delete(questionId);

    if (ret.releaseParamCaps) {
      for (const expId of question.sentParamExportIds) {
        this.releaseExport(expId, 1);
      }
    }

    const sendFinishIfNeeded = (releaseResultCaps: boolean) => {
      if (question.finished || ret.noFinishNeeded || this.closed) return;
      question.finished = true;
      const finMsg = new Message();
      const finRoot = finMsg.initRoot(RpcMessage);
      const fin = finRoot._initFinish();
      fin.questionId = questionId;
      fin.releaseResultCaps = releaseResultCaps;
      this.sendMessage(finMsg);
    };

    switch (ret.which()) {
      case Return_Which.RESULTS: {
        const results = ret.results;
        const caps = this.decodePayloadCaps(results);
        question.resolvedCapRefs = caps;
        question.resolvedRoot = results.content;
        sendFinishIfNeeded(false);
        let released = false;
        const answerResult: RpcAnswerResult = {
          content: results.content,
          getCap: (index) => {
            question.retainedCapIndices.add(index);
            return caps[index] ?? null;
          },
          release: () => {
            if (released) return;
            released = true;
            for (let i = 0; i < caps.length; i++) {
              if (!question.retainedCapIndices.has(i)) caps[i]?.release();
            }
          },
        };
        for (const listener of question.resolvedListeners) listener();
        question.resolve(answerResult);
        break;
      }
      case Return_Which.EXCEPTION: {
        const err = new RpcExceptionError(ret.exception.reason, ret.exception.type);
        question.error = err;
        sendFinishIfNeeded(true);
        question.reject(err);
        for (const listener of question.resolvedListeners) listener();
        break;
      }
      case Return_Which.CANCELED: {
        const err = new RpcExceptionError("Call canceled.", Exception_Type.FAILED);
        question.error = err;
        sendFinishIfNeeded(true);
        question.reject(err);
        for (const listener of question.resolvedListeners) listener();
        break;
      }
      case Return_Which.RESULTS_SENT_ELSEWHERE: {
        const emptyMsg = new Message();
        const emptyRoot = emptyMsg.initRoot(Void);
        question.resolvedRoot = emptyRoot;
        sendFinishIfNeeded(false);
        question.resolve({ content: emptyRoot, getCap: () => null, release: () => {} });
        for (const listener of question.resolvedListeners) listener();
        break;
      }
      default: {
        const err = new RpcExceptionError("Unsupported Return arm.", Exception_Type.UNIMPLEMENTED);
        question.error = err;
        sendFinishIfNeeded(true);
        question.reject(err);
        for (const listener of question.resolvedListeners) listener();
        break;
      }
    }
  }

  private registerQuestion(questionId: number, sentParamExportIds: number[]): QuestionEntry {
    let resolveFn: (result: RpcAnswerResult) => void = () => {};
    let rejectFn: (error: Error) => void = () => {};
    const promise = new Promise<RpcAnswerResult>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    // Prevent unhandled rejection if caller pipelines without directly awaiting the intermediate question.
    promise.catch(() => {});
    const entry: QuestionEntry = {
      id: questionId,
      sentParamExportIds,
      resolve: resolveFn,
      reject: rejectFn,
      finished: false,
      resolvedCapRefs: [],
      retainedCapIndices: new Set<number>(),
      resolvedListeners: [],
    };
    this.questions.set(questionId, entry);
    this.questionPromises.set(questionId, promise);
    return entry;
  }

  private readonly questionPromises = new Map<number, Promise<RpcAnswerResult>>();

  private makeQuestionHandle(entry: QuestionEntry, signal?: AbortSignal): RpcQuestionHandle {
    const promise = this.questionPromises.get(entry.id) ?? Promise.reject(new Error("Missing question promise."));
    this.questionPromises.delete(entry.id);

    const cancel = () => {
      if (entry.finished || this.closed) return;
      entry.finished = true;
      const finMsg = new Message();
      const finRoot = finMsg.initRoot(RpcMessage);
      const fin = finRoot._initFinish();
      fin.questionId = entry.id;
      fin.releaseResultCaps = true;
      this.sendMessage(finMsg);
    };

    if (signal !== undefined) {
      if (signal.aborted) {
        cancel();
      } else {
        const onAbort = () => cancel();
        signal.addEventListener("abort", onAbort, { once: true });
        void promise.finally(() => signal.removeEventListener("abort", onAbort));
      }
    }

    return {
      questionId: entry.id,
      promise,
      pipeline: (pointerFieldIndex) => this.createPromisedClientRef(entry, [pointerFieldIndex]),
      cancel,
    };
  }

  private sendCall(
    targetWriter: (target: ReturnType<RpcMessage["call"]["_initTarget"]>) => void,
    interfaceId: bigint,
    methodId: number,
    buildParams: (root: Pointer, addCap: (cap: RpcCapability | RpcClientRef | null) => number) => void,
    options?: RpcClientCallOptions,
  ): RpcQuestionHandle {
    if (this.closed) {
      return this.brokenQuestionHandle(this.closeError ?? new RpcExceptionError("Connection closed.", Exception_Type.DISCONNECTED));
    }
    const questionId = this.nextQuestionId++;
    const sentExportIds: number[] = [];
    const capDescriptors: ({ readonly kind: "none" } | { readonly kind: "export"; readonly id: number } | { readonly kind: "import"; readonly id: number })[] = [];

    const msg = new Message();
    const root = msg.initRoot(RpcMessage);
    const call = root._initCall();
    call.questionId = questionId;
    call.interfaceId = interfaceId;
    call.methodId = methodId;
    targetWriter(call._initTarget());
    const sendTo = call._initSendResultsTo();
    sendTo.caller = true;

    const params = call._initParams();
    buildParams(params.content, (cap) => {
      if (cap === null) {
        capDescriptors.push({ kind: "none" });
        return capDescriptors.length - 1;
      }
      if ("call" in cap && !("release" in cap)) {
        const exp = this.exportLocalCap(cap);
        sentExportIds.push(exp.id);
        capDescriptors.push({ kind: "export", id: exp.id });
        return capDescriptors.length - 1;
      }
      const resolvedImport = this.importIdOfClientRef(cap);
      if (resolvedImport !== undefined) {
        capDescriptors.push({ kind: "import", id: resolvedImport });
        return capDescriptors.length - 1;
      }
      capDescriptors.push({ kind: "none" });
      return capDescriptors.length - 1;
    });

    if (capDescriptors.length > 0) {
      const capTable = params._initCapTable(capDescriptors.length);
      for (let i = 0; i < capDescriptors.length; i++) {
        const item = capDescriptors[i];
        if (item === undefined || item.kind === "none") {
          capTable.at(i).none = true;
        } else if (item.kind === "export") {
          capTable.at(i).senderHosted = item.id;
        } else {
          capTable.at(i).receiverHosted = item.id;
        }
      }
    }

    const entry = this.registerQuestion(questionId, sentExportIds);
    this.sendMessage(msg);
    return this.makeQuestionHandle(entry, options?.signal);
  }

  private readonly clientRefImportIds = new WeakMap<RpcClientRef, number>();

  private resolveImportTarget(importId: number): ImportResolution {
    const visited = new Set<number>();
    let currentId = importId;
    for (;;) {
      if (visited.has(currentId)) {
        return { kind: "error", error: new RpcExceptionError("Cyclic capability resolution.") };
      }
      visited.add(currentId);
      const imp = this.imports.get(currentId);
      if (imp?.resolvedTo === undefined) {
        return { kind: "import", importId: currentId };
      }
      if (imp.resolvedTo.kind === "import") {
        currentId = imp.resolvedTo.importId;
        continue;
      }
      return imp.resolvedTo;
    }
  }

  private importIdOfClientRef(ref: RpcClientRef): number | undefined {
    const rawId = this.clientRefImportIds.get(ref);
    if (rawId === undefined) return undefined;
    const resolved = this.resolveImportTarget(rawId);
    return resolved.kind === "import" ? resolved.importId : undefined;
  }

  private createImportClientRef(importId: number): RpcClientRef {
    let released = false;
    const ref: RpcClientRef = {
      call: (interfaceId, methodId, buildParams, options) => {
        if (released) return this.brokenQuestionHandle(new RpcExceptionError("Capability already released."));
        const target = this.resolveImportTarget(importId);
        if (target.kind === "error") return this.brokenQuestionHandle(target.error);
        if (target.kind === "export") {
          const exp = this.exports.get(target.exportId);
          if (exp !== undefined) return this.createLocalClientRef(exp.cap).call(interfaceId, methodId, buildParams, options);
          return this.brokenQuestionHandle(new RpcExceptionError(`Unknown resolved export ${target.exportId}.`));
        }
        if (target.kind === "ref") {
          return target.ref.call(interfaceId, methodId, buildParams, options);
        }
        const targetId = target.importId;
        return this.sendCall((t) => { t.importedCap = targetId; }, interfaceId, methodId, buildParams, options);
      },
      release: () => {
        if (released) return;
        released = true;
        this.releaseImportLocal(importId);
      },
    };
    this.clientRefImportIds.set(ref, importId);
    return ref;
  }

  private createPromisedClientRef(question: QuestionEntry, transform: readonly number[]): RpcClientRef {
    let resolvedRef: RpcClientRef | null | undefined;
    let released = false;

    const resolveNow = () => {
      if (resolvedRef !== undefined) return;
      if (question.error !== undefined) {
        resolvedRef = this.brokenClientRef(question.error);
        return;
      }
      let ptr = question.resolvedRoot;
      if (ptr === undefined || utils.isNull(ptr)) {
        resolvedRef = null;
        return;
      }
      for (const idx of transform) {
        if (utils.isNull(ptr)) {
          resolvedRef = null;
          return;
        }
        const s = utils.getAs(RawStruct, ptr);
        if (idx >= utils.getSize(s).pointerLength) {
          resolvedRef = null;
          return;
        }
        ptr = utils.getPointer(idx, s);
      }
      if (utils.isNull(ptr) || utils.getPointerType(ptr) !== PointerType.OTHER) {
        resolvedRef = null;
        return;
      }
      const capIdx = utils.getCapabilityId(ptr);
      const baseRef = question.resolvedCapRefs[capIdx] ?? null;
      if (baseRef !== null) {
        const importId = this.importIdOfClientRef(baseRef);
        if (importId !== undefined) {
          const entry = this.imports.get(importId);
          if (entry !== undefined) {
            entry.localRefs += 1;
            resolvedRef = this.createImportClientRef(importId);
          } else {
            question.retainedCapIndices.add(capIdx);
            resolvedRef = baseRef;
          }
        } else {
          question.retainedCapIndices.add(capIdx);
          resolvedRef = baseRef;
        }
      } else {
        resolvedRef = null;
      }
      if (released && resolvedRef !== null) {
        resolvedRef.release();
      }
    };

    if (question.resolvedRoot !== undefined || question.error !== undefined) {
      resolveNow();
    } else {
      question.resolvedListeners.push(resolveNow);
    }

    return {
      call: (interfaceId, methodId, buildParams, options) => {
        if (released) return this.brokenQuestionHandle(new RpcExceptionError("Capability already released."));
        if (resolvedRef !== undefined) {
          if (resolvedRef === null) return this.brokenQuestionHandle(new RpcExceptionError("Called null capability."));
          return resolvedRef.call(interfaceId, methodId, buildParams, options);
        }
        return this.sendCall(
          (t) => {
            const pa = t._initPromisedAnswer();
            pa.questionId = question.id;
            if (transform.length > 0) {
              const ops = pa._initTransform(transform.length);
              for (let i = 0; i < transform.length; i++) {
                const idx = transform[i];
                if (idx !== undefined) ops.at(i).getPointerField = idx;
              }
            }
          },
          interfaceId,
          methodId,
          buildParams,
          options,
        );
      },
      release: () => {
        if (released) return;
        released = true;
        if (resolvedRef !== undefined && resolvedRef !== null) {
          resolvedRef.release();
        }
      },
    };
  }

  private createLocalClientRef(cap: RpcCapability): RpcClientRef {
    return {
      call: (interfaceId, methodId, buildParams, options) => {
        const msg = new Message();
        const paramsRoot = new Pointer(msg.getSegment(0), 0);
        const passedCaps: (RpcClientRef | null)[] = [];
        buildParams(paramsRoot, (item) => {
          if (item === null) {
            passedCaps.push(null);
          } else if ("call" in item && !("release" in item)) {
            passedCaps.push(this.createLocalClientRef(item));
          } else {
            passedCaps.push(item);
          }
          return passedCaps.length - 1;
        });
        const ac = new AbortController();
        if (options?.signal !== undefined) {
          if (options.signal.aborted) ac.abort();
          else options.signal.addEventListener("abort", () => ac.abort(), { once: true });
        }
        const ctx: RpcCallContext = {
          signal: ac.signal,
          getCap: (index) => passedCaps[index] ?? null,
          exportCap: () => 0,
        };
        const promise = Promise.resolve()
          .then(() => cap.call(interfaceId, methodId, paramsRoot, ctx))
          .then((res) => {
            const outMsg = new Message();
            const outRoot = new Pointer(outMsg.getSegment(0), 0);
            const outCaps: RpcClientRef[] = [];
            res.build(outRoot, (exported) => {
              outCaps.push(this.createLocalClientRef(exported));
              return outCaps.length - 1;
            });
            return {
              content: outRoot,
              getCap: (index: number) => outCaps[index] ?? null,
              release: () => {},
            };
          });
        return {
          questionId: 0,
          promise,
          pipeline: () => this.brokenClientRef(new RpcExceptionError("Local pipelining not supported directly.")),
          cancel: () => ac.abort(),
        };
      },
      release: () => {},
    };
  }

  private brokenClientRef(error: Error): RpcClientRef {
    return {
      call: () => this.brokenQuestionHandle(error),
      release: () => {},
    };
  }

  private brokenQuestionHandle(error: Error): RpcQuestionHandle {
    const promise = Promise.reject<RpcAnswerResult>(error);
    promise.catch(() => {});
    return {
      questionId: 0,
      promise,
      pipeline: () => this.brokenClientRef(error),
      cancel: () => {},
    };
  }
}
