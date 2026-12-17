import type { Duplex } from "node:stream";
import { WebSocket } from "ws";

import {
  CapnpFramingError,
  DEFAULT_WS_CLOSE_CODES,
  inspectCapnpFrameLength,
  packCapnpFrame,
  PackedStreamFrameDecoder,
  resolveCapnpLimits,
  StreamFrameDecoder,
  unpackCapnpFrame,
} from "./framing.ts";
import type { CapnpConnectionTransport, CapnpLimits, CapnpWebSocketCloseCodes } from "./framing.ts";

interface StreamFraming {
  readonly inspect: typeof inspectCapnpFrameLength;
  readonly encode: (frame: Uint8Array, maxMessageBytes: number) => Uint8Array;
  readonly decode: (wire: Uint8Array, maxMessageBytes: number) => Uint8Array;
}

export function streamCapnpTransport(stream: Duplex, limits?: CapnpLimits, framing: boolean | StreamFraming = false): CapnpConnectionTransport {
  const resolved = resolveCapnpLimits(limits);
  const codec = typeof framing === "object" ? framing : undefined;
  const decoder = framing === true
    ? new PackedStreamFrameDecoder(resolved.maxMessageBytes)
    : new StreamFrameDecoder(resolved.maxMessageBytes, codec?.inspect);
  let frameHandler: ((frame: Uint8Array) => void) | undefined;
  let closeHandler: ((error?: Error) => void) | undefined;
  const queuedFrames: Uint8Array[] = [];
  let closed = false;

  const emitClose = (error?: Error) => {
    if (closed) return;
    closed = true;
    closeHandler?.(error);
  };

  const rejectFrame = (error: unknown) => {
    const err = error instanceof Error ? error : new Error(String(error));
    stream.destroy(err);
    emitClose(err);
  };

  stream.on("data", (chunk: Buffer | Uint8Array | string) => {
    if (closed) return;
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    let frames: readonly Uint8Array[];
    try {
      frames = decoder.push(bytes);
    } catch (error) {
      return rejectFrame(error);
    }
    for (const wire of frames) {
      if (closed) break;
      let frame = wire;
      if (codec !== undefined) {
        try {
          frame = codec.decode(wire, resolved.maxMessageBytes);
        } catch (error) {
          return rejectFrame(error);
        }
      }
      if (frameHandler !== undefined) frameHandler(frame);
      else queuedFrames.push(frame);
    }
  });

  stream.on("end", () => emitClose());
  stream.on("close", () => emitClose());
  stream.on("error", (error: Error) => emitClose(error));

  return {
    send: (frame) => {
      if (closed || stream.destroyed) return;
      if (codec === undefined) {
        stream.write(framing === true ? packCapnpFrame(frame) : frame);
        return;
      }
      try {
        stream.write(codec.encode(frame, resolved.maxMessageBytes));
      } catch (error) {
        rejectFrame(error);
      }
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
    close: () => {
      if (closed) return;
      closed = true;
      stream.end();
      closeHandler?.();
    },
  };
}

export function nodeWebSocketCapnpTransport(
  ws: WebSocket,
  limits?: CapnpLimits,
  closeCodes: CapnpWebSocketCloseCodes = DEFAULT_WS_CLOSE_CODES,
  packed = false,
): CapnpConnectionTransport {
  const resolved = resolveCapnpLimits(limits);
  let frameHandler: ((frame: Uint8Array) => void) | undefined;
  let closeHandler: ((error?: Error) => void) | undefined;
  const queuedFrames: Uint8Array[] = [];
  let closed = false;

  const emitClose = (error?: Error) => {
    if (closed) return;
    closed = true;
    closeHandler?.(error);
  };

  ws.on("message", (rawData, isBinary) => {
    if (closed) return;
    if (!isBinary) {
      ws.close(closeCodes.unsupportedData, "Text frames are not allowed.");
      emitClose(new CapnpFramingError("malformed-frame", "Text frames are not allowed on Cap'n Proto WebSocket."));
      return;
    }
    const bytes = rawData instanceof Buffer
      ? new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength)
      : Array.isArray(rawData)
        ? new Uint8Array(Buffer.concat(rawData))
        : new Uint8Array(rawData);
    if (bytes.byteLength > resolved.maxMessageBytes) {
      ws.close(closeCodes.messageTooBig, "Message exceeds limit.");
      emitClose(new CapnpFramingError("message-too-big", `Cap'n Proto message exceeds ${resolved.maxMessageBytes} bytes.`));
      return;
    }
    let decodedFrame: Uint8Array;
    try {
      if (packed) {
        decodedFrame = unpackCapnpFrame(bytes, resolved.maxMessageBytes);
      } else {
        const expected = inspectCapnpFrameLength(bytes, resolved.maxMessageBytes);
        if (expected === undefined || expected !== bytes.byteLength) {
          ws.close(closeCodes.protocolError, "Malformed Cap'n Proto frame.");
          emitClose(new CapnpFramingError("malformed-frame", "Malformed Cap'n Proto frame."));
          return;
        }
        decodedFrame = bytes;
      }
    } catch (error) {
      const code = error instanceof CapnpFramingError && error.code === "message-too-big"
        ? closeCodes.messageTooBig
        : closeCodes.protocolError;
      ws.close(code, error instanceof Error ? error.message : "Framing error.");
      emitClose(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    if (frameHandler !== undefined) frameHandler(decodedFrame);
    else queuedFrames.push(decodedFrame);
  });

  ws.on("close", () => emitClose());
  ws.on("error", (error) => emitClose(error));

  return {
    send: (frame) => {
      if (closed || ws.readyState !== WebSocket.OPEN) return;
      ws.send(packed ? packCapnpFrame(frame) : frame, { binary: true });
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
      closed = true;
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(code, reason);
        }
      } finally {
        closeHandler?.();
      }
    },
  };
}
