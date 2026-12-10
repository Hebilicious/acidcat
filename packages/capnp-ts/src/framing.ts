import { Message } from "capnp-es";

export interface CapnpLimits {
  readonly maxMessageBytes?: number | undefined;
  readonly traversalLimitWords?: number | undefined;
  readonly nestingLimit?: number | undefined;
}

export interface ResolvedCapnpLimits {
  readonly maxMessageBytes: number;
  readonly traversalLimitWords: number;
  readonly nestingLimit: number;
}

export const DEFAULT_CAPNP_LIMITS: ResolvedCapnpLimits = {
  maxMessageBytes: 8 * 1024 * 1024,
  traversalLimitWords: 8 * 1024 * 1024,
  nestingLimit: 64,
};

export interface CapnpWebSocketCloseCodes {
  readonly normal: number;
  readonly protocolError: number;
  readonly unsupportedData: number;
  readonly messageTooBig: number;
}

export const DEFAULT_WS_CLOSE_CODES: CapnpWebSocketCloseCodes = {
  normal: 1000,
  protocolError: 1002,
  unsupportedData: 1003,
  messageTooBig: 1009,
};

export function resolveCapnpLimits(
  limits?: CapnpLimits,
  defaults: ResolvedCapnpLimits = DEFAULT_CAPNP_LIMITS,
): ResolvedCapnpLimits {
  return {
    maxMessageBytes: limits?.maxMessageBytes ?? defaults.maxMessageBytes,
    traversalLimitWords: limits?.traversalLimitWords ?? defaults.traversalLimitWords,
    nestingLimit: limits?.nestingLimit ?? defaults.nestingLimit,
  };
}

const MAX_SEGMENTS = 512;

export class CapnpFramingError extends Error {
  readonly code: "message-too-big" | "malformed-frame";

  constructor(code: "message-too-big" | "malformed-frame", message: string) {
    super(message);
    this.name = "CapnpFramingError";
    this.code = code;
  }
}

export function encodeCapnpFrame(message: Message): Uint8Array {
  return new Uint8Array(message.toArrayBuffer());
}

export function inspectCapnpFrameLength(bytes: Uint8Array, maxMessageBytes: number): number | undefined {
  if (bytes.byteLength < 4) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const segCountMinusOne = view.getUint32(0, true);
  if (segCountMinusOne >= MAX_SEGMENTS) {
    throw new CapnpFramingError("malformed-frame", `Cap'n Proto segment count exceeds ${MAX_SEGMENTS}.`);
  }
  const segCount = segCountMinusOne + 1;
  const headerWords = Math.floor((segCount + 2) / 2);
  const headerBytes = headerWords * 8;
  if (headerBytes > maxMessageBytes) {
    throw new CapnpFramingError("message-too-big", `Cap'n Proto header exceeds ${maxMessageBytes} bytes.`);
  }
  if (bytes.byteLength < headerBytes) return undefined;
  let totalWords = headerWords;
  for (let i = 0; i < segCount; i++) {
    const segWords = view.getUint32(4 + i * 4, true);
    totalWords += segWords;
    if (totalWords * 8 > maxMessageBytes) {
      throw new CapnpFramingError("message-too-big", `Cap'n Proto message exceeds ${maxMessageBytes} bytes.`);
    }
  }
  return totalWords * 8;
}

export function decodeCapnpMessage(frame: Uint8Array, limits?: CapnpLimits): Message {
  const resolved = resolveCapnpLimits(limits);
  if (frame.byteLength > resolved.maxMessageBytes) {
    throw new CapnpFramingError("message-too-big", `Cap'n Proto message exceeds ${resolved.maxMessageBytes} bytes.`);
  }
  const expected = inspectCapnpFrameLength(frame, resolved.maxMessageBytes);
  if (expected === undefined || expected !== frame.byteLength) {
    throw new CapnpFramingError("malformed-frame", "Incomplete or trailing bytes in Cap'n Proto frame.");
  }
  const copy = new Uint8Array(frame.byteLength);
  copy.set(frame);
  const message = new Message(copy.buffer, false, false);
  message._capnp.traversalLimit = resolved.traversalLimitWords * 8;
  return message;
}

export class StreamFrameDecoder {
  private readonly maxMessageBytes: number;
  private readonly chunks: Uint8Array[] = [];
  private bufferedBytes = 0;
  private expectedLength: number | undefined;

  constructor(maxMessageBytes: number = DEFAULT_CAPNP_LIMITS.maxMessageBytes) {
    this.maxMessageBytes = maxMessageBytes;
  }

  push(chunk: Uint8Array): readonly Uint8Array[] {
    if (chunk.byteLength === 0) return [];
    this.chunks.push(chunk);
    this.bufferedBytes += chunk.byteLength;
    const frames: Uint8Array[] = [];

    for (;;) {
      if (this.expectedLength === undefined) {
        if (this.bufferedBytes < 4) break;
        const headerProbe = this.peekPrefix(Math.min(this.bufferedBytes, (MAX_SEGMENTS + 2) * 4));
        const len = inspectCapnpFrameLength(headerProbe, this.maxMessageBytes);
        if (len === undefined) break;
        this.expectedLength = len;
      }
      if (this.bufferedBytes < this.expectedLength) break;
      frames.push(this.consume(this.expectedLength));
      this.expectedLength = undefined;
    }

    return frames;
  }

  private peekPrefix(count: number): Uint8Array {
    const first = this.chunks[0];
    if (first !== undefined && first.byteLength >= count) {
      return first.subarray(0, count);
    }
    const out = new Uint8Array(count);
    let offset = 0;
    for (const chunk of this.chunks) {
      const take = Math.min(chunk.byteLength, count - offset);
      out.set(chunk.subarray(0, take), offset);
      offset += take;
      if (offset >= count) break;
    }
    return out;
  }

  private consume(count: number): Uint8Array {
    const first = this.chunks[0];
    if (first !== undefined && first.byteLength === count) {
      this.chunks.shift();
      this.bufferedBytes -= count;
      return first;
    }
    if (first !== undefined && first.byteLength > count) {
      const slice = first.subarray(0, count);
      this.chunks[0] = first.subarray(count);
      this.bufferedBytes -= count;
      return slice;
    }
    const out = new Uint8Array(count);
    let offset = 0;
    while (offset < count) {
      const head = this.chunks[0];
      if (head === undefined) break;
      const need = count - offset;
      if (head.byteLength <= need) {
        out.set(head, offset);
        offset += head.byteLength;
        this.chunks.shift();
      } else {
        out.set(head.subarray(0, need), offset);
        this.chunks[0] = head.subarray(need);
        offset += need;
      }
    }
    this.bufferedBytes -= count;
    return out;
  }
}

export interface CapnpConnectionTransport {
  readonly send: (frame: Uint8Array) => void;
  readonly onFrame: (handler: (frame: Uint8Array) => void) => void;
  readonly onClose: (handler: (error?: Error) => void) => void;
  readonly close: (code?: number, reason?: string) => void;
}

export interface BinaryWebSocketLike {
  readonly send: (data: Uint8Array) => void;
  readonly close: (code?: number, reason?: string) => void;
  readonly addEventListener: (type: string, listener: (event: unknown) => void) => void;
  readonly readyState?: number | undefined;
  binaryType?: string;
}

function isObjectRecord(value: unknown): value is { readonly [key: string]: unknown } {
  return typeof value === "object" && value !== null;
}

function toBinaryPayload(data: unknown): Uint8Array | "text" | "unknown" {
  if (typeof data === "string") return "text";
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return "unknown";
}

export function webSocketCapnpTransport(
  socket: BinaryWebSocketLike,
  limits?: CapnpLimits,
  closeCodes: CapnpWebSocketCloseCodes = DEFAULT_WS_CLOSE_CODES,
): CapnpConnectionTransport {
  const resolved = resolveCapnpLimits(limits);
  try {
    socket.binaryType = "arraybuffer";
  } catch {
    // Some WebSocket adapters have a read-only binaryType.
  }

  let frameHandler: ((frame: Uint8Array) => void) | undefined;
  let closeHandler: ((error?: Error) => void) | undefined;
  let closed = false;
  const queuedFrames: Uint8Array[] = [];

  const emitClose = (error?: Error) => {
    if (closed) return;
    closed = true;
    closeHandler?.(error);
  };

  socket.addEventListener("message", (event) => {
    if (closed) return;
    const rawData = isObjectRecord(event) ? event.data : undefined;
    const payload = toBinaryPayload(rawData);
    if (payload === "text") {
      socket.close(closeCodes.unsupportedData, "Text frames are not allowed.");
      emitClose(new CapnpFramingError("malformed-frame", "Text frames are not allowed on Cap'n Proto WebSocket."));
      return;
    }
    if (payload === "unknown") {
      socket.close(closeCodes.protocolError, "Unsupported WebSocket payload.");
      emitClose(new CapnpFramingError("malformed-frame", "Unsupported WebSocket payload."));
      return;
    }
    if (payload.byteLength > resolved.maxMessageBytes) {
      socket.close(closeCodes.messageTooBig, "Message exceeds limit.");
      emitClose(new CapnpFramingError("message-too-big", `Cap'n Proto message exceeds ${resolved.maxMessageBytes} bytes.`));
      return;
    }
    try {
      const expected = inspectCapnpFrameLength(payload, resolved.maxMessageBytes);
      if (expected === undefined || expected !== payload.byteLength) {
        socket.close(closeCodes.protocolError, "Malformed Cap'n Proto frame.");
        emitClose(new CapnpFramingError("malformed-frame", "Malformed Cap'n Proto frame."));
        return;
      }
    } catch (error) {
      const code = error instanceof CapnpFramingError && error.code === "message-too-big"
        ? closeCodes.messageTooBig
        : closeCodes.protocolError;
      socket.close(code, error instanceof Error ? error.message : "Framing error.");
      emitClose(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    if (frameHandler !== undefined) {
      frameHandler(payload);
    } else {
      queuedFrames.push(payload);
    }
  });

  socket.addEventListener("close", () => emitClose());
  socket.addEventListener("error", () => emitClose(new Error("WebSocket transport error.")));

  return {
    send: (frame) => {
      if (closed) return;
      socket.send(frame);
    },
    onFrame: (handler) => {
      frameHandler = handler;
      while (queuedFrames.length > 0 && !closed) {
        const next = queuedFrames.shift();
        if (next !== undefined) handler(next);
      }
    },
    onClose: (handler) => {
      closeHandler = handler;
      if (closed) handler();
    },
    close: (code = closeCodes.normal, reason = "") => {
      if (closed) return;
      try {
        socket.close(code, reason);
      } finally {
        emitClose();
      }
    },
  };
}

export function memoryCapnpTransportPair(limits?: CapnpLimits): readonly [CapnpConnectionTransport, CapnpConnectionTransport] {
  const resolved = resolveCapnpLimits(limits);
  let onFrameA: ((frame: Uint8Array) => void) | undefined;
  let onFrameB: ((frame: Uint8Array) => void) | undefined;
  let onCloseA: ((error?: Error) => void) | undefined;
  let onCloseB: ((error?: Error) => void) | undefined;
  const queueA: Uint8Array[] = [];
  const queueB: Uint8Array[] = [];
  let closed = false;

  const closeBoth = (error?: Error) => {
    if (closed) return;
    closed = true;
    queueMicrotask(() => {
      onCloseA?.(error);
      onCloseB?.(error);
    });
  };

  const deliver = (frame: Uint8Array, isToB: boolean) => {
    if (closed) return;
    if (frame.byteLength > resolved.maxMessageBytes) {
      closeBoth(new CapnpFramingError("message-too-big", `Cap'n Proto message exceeds ${resolved.maxMessageBytes} bytes.`));
      return;
    }
    const copy = new Uint8Array(frame.byteLength);
    copy.set(frame);
    queueMicrotask(() => {
      if (closed) return;
      if (isToB) {
        if (onFrameB !== undefined) onFrameB(copy);
        else queueB.push(copy);
      } else if (onFrameA !== undefined) {
        onFrameA(copy);
      } else {
        queueA.push(copy);
      }
    });
  };

  const a: CapnpConnectionTransport = {
    send: (frame) => deliver(frame, true),
    onFrame: (handler) => {
      onFrameA = handler;
      while (queueA.length > 0 && !closed) {
        const next = queueA.shift();
        if (next !== undefined) handler(next);
      }
    },
    onClose: (handler) => {
      onCloseA = handler;
      if (closed) handler();
    },
    close: () => closeBoth(),
  };

  const b: CapnpConnectionTransport = {
    send: (frame) => deliver(frame, false),
    onFrame: (handler) => {
      onFrameB = handler;
      while (queueB.length > 0 && !closed) {
        const next = queueB.shift();
        if (next !== undefined) handler(next);
      }
    },
    onClose: (handler) => {
      onCloseB = handler;
      if (closed) handler();
    },
    close: () => closeBoth(),
  };

  return [a, b] as const;
}
