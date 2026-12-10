import {
  CapnpFramingError,
  decodeCapnpMessage as decodeRawCapnpMessage,
  encodeCapnpFrame,
  inspectCapnpFrameLength,
  memoryCapnpTransportPair as createRawMemoryPair,
  resolveCapnpLimits as resolveRawCapnpLimits,
  StreamFrameDecoder as RawStreamFrameDecoder,
  webSocketCapnpTransport as createRawWebSocketTransport,
} from "@acid-cat/capnp-ts/framing";
import type {
  BinaryWebSocketLike,
  CapnpConnectionTransport,
  CapnpLimits,
  ResolvedCapnpLimits,
} from "@acid-cat/capnp-ts/framing";
import {
  CAPNP_MAX_MESSAGE_BYTES_DEFAULT,
  CAPNP_NESTING_LIMIT_DEFAULT,
  CAPNP_TRAVERSAL_LIMIT_WORDS_DEFAULT,
  CAPNP_WS_CLOSE_CODES,
} from "@acid-cat/spec-ts";

export { CapnpFramingError, encodeCapnpFrame, inspectCapnpFrameLength };
export type { BinaryWebSocketLike, CapnpConnectionTransport, CapnpLimits, ResolvedCapnpLimits };

const ACIDCAT_CAPNP_DEFAULTS: ResolvedCapnpLimits = {
  maxMessageBytes: CAPNP_MAX_MESSAGE_BYTES_DEFAULT,
  traversalLimitWords: CAPNP_TRAVERSAL_LIMIT_WORDS_DEFAULT,
  nestingLimit: CAPNP_NESTING_LIMIT_DEFAULT,
};

export function resolveCapnpLimits(limits?: CapnpLimits): ResolvedCapnpLimits {
  return resolveRawCapnpLimits(limits, ACIDCAT_CAPNP_DEFAULTS);
}

export function decodeCapnpMessage(frame: Uint8Array, limits?: CapnpLimits) {
  return decodeRawCapnpMessage(frame, resolveCapnpLimits(limits));
}

export class StreamFrameDecoder extends RawStreamFrameDecoder {
  constructor(maxMessageBytes: number = CAPNP_MAX_MESSAGE_BYTES_DEFAULT) {
    super(maxMessageBytes);
  }
}

/** Browser and WHATWG WebSocket binary transport adapter for `acidcat.capnp.v1`. */
export function webSocketCapnpTransport(socket: BinaryWebSocketLike, limits?: CapnpLimits, packed = false): CapnpConnectionTransport {
  return createRawWebSocketTransport(socket, resolveCapnpLimits(limits), CAPNP_WS_CLOSE_CODES, packed);
}

export function memoryCapnpTransportPair(limits?: CapnpLimits): readonly [CapnpConnectionTransport, CapnpConnectionTransport] {
  return createRawMemoryPair(resolveCapnpLimits(limits));
}
