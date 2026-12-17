import { compose, Transform, type Duplex } from "node:stream";
import { constants, createZstdCompress, createZstdDecompress, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { CAPNP_ZSTD_DELTA_BITS, CAPNP_ZSTD_DELTA_HASH, CAPNP_ZSTD_DELTA_MIN_BYTES, CAPNP_ZSTD_DELTA_FLAG, CAPNP_ZSTD_HEADER_BYTES, CAPNP_ZSTD_STREAM_WINDOW_BYTES } from "@acid-cat/spec-ts";

import { CapnpFramingError, inspectCapnpFrameLength } from "./framing.ts";

function malformed() {
  return new CapnpFramingError("malformed-frame", "Malformed Zstandard Cap'n Proto frame.");
}

function readHeader(bytes: Uint8Array, maxMessageBytes: number) {
  const header = new DataView(bytes.buffer, bytes.byteOffset, CAPNP_ZSTD_HEADER_BYTES);
  const body = header.getUint32(0, true);
  const length = header.getUint32(4, true);
  const delta = length & CAPNP_ZSTD_DELTA_FLAG;
  const plain = length - delta;
  if (plain > maxMessageBytes) {
    throw new CapnpFramingError("message-too-big", `Cap'n Proto message exceeds ${maxMessageBytes} bytes.`);
  }
  if (plain < 16 || plain % 8 !== 0 || body === 0 || body > plain || (delta && body === plain)) throw malformed();
  return { body, plain, delta };
}

function inspect(bytes: Uint8Array, maxMessageBytes: number): number | undefined {
  if (bytes.byteLength < CAPNP_ZSTD_HEADER_BYTES) return undefined;
  const { body } = readHeader(bytes, maxMessageBytes);
  return CAPNP_ZSTD_HEADER_BYTES + body;
}

function wordDeltas(frame: Uint8Array, inverse: boolean): Uint8Array {
  const result = inverse ? frame : new Uint8Array(frame.byteLength);
  const input = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const output = new DataView(result.buffer, result.byteOffset, result.byteLength);
  const original = inverse ? output : input;
  const last = new Uint32Array(1 << CAPNP_ZSTD_DELTA_BITS);
  let stride = 0;
  for (let i = 0; i < frame.byteLength; i += 8) {
    const low = input.getUint32(i, true);
    const high = input.getUint32(i + 4, true);
    const prevLow = stride === 0 ? 0 : original.getUint32(i - stride, true);
    const prevHigh = stride === 0 ? 0 : original.getUint32(i - stride + 4, true);
    const nextLow = inverse ? low + prevLow : low - prevLow;
    const carry = Math.floor(nextLow / 0x1_0000_0000);
    output.setUint32(i, nextLow, true);
    output.setUint32(i + 4, (inverse ? high + prevHigh : high - prevHigh) + carry, true);
    const a = original.getUint32(i, true);
    const b = original.getUint32(i + 4, true);
    const slot = Math.imul(a ^ b, CAPNP_ZSTD_DELTA_HASH) >>> (32 - CAPNP_ZSTD_DELTA_BITS);
    const prior = (last[slot] ?? 0) - 1;
    if (prior >= 0 && (a | b) !== 0 && original.getUint32(prior, true) === a && original.getUint32(prior + 4, true) === b) {
      stride = i - prior;
    }
    last[slot] = i + 1;
  }
  return result;
}

function encode(frame: Uint8Array, maxMessageBytes: number): Uint8Array {
  if (frame.byteLength > maxMessageBytes || frame.byteLength > 0xffff_ffff) {
    throw new CapnpFramingError("message-too-big", "Cap'n Proto message exceeds the Zstandard frame limit.");
  }
  const source = frame.byteLength >= CAPNP_ZSTD_DELTA_MIN_BYTES ? wordDeltas(frame, false) : frame;
  const compressed = frame.byteLength < 512 ? frame : zstdCompressSync(source, {
    params: { [constants.ZSTD_c_compressionLevel]: 1 },
    pledgedSrcSize: frame.byteLength,
  });
  const body = compressed.byteLength < frame.byteLength ? compressed : frame;
  const wire = Buffer.allocUnsafe(CAPNP_ZSTD_HEADER_BYTES + body.byteLength);
  wire.writeUInt32LE(body.byteLength, 0);
  const flag = body !== frame && source !== frame ? CAPNP_ZSTD_DELTA_FLAG : 0;
  wire.writeUInt32LE(frame.byteLength + flag, 4);
  wire.set(body, CAPNP_ZSTD_HEADER_BYTES);
  return wire;
}

function checkHeader(bytes: Buffer, maxWindow: number, plain?: number) {
  if (bytes.readUInt32LE(0) !== 0xfd2fb528) throw malformed();
  const descriptor = bytes.readUInt8(4);
  if (descriptor & 8) throw malformed();
  const single = (descriptor & 32) !== 0;
  let pos = 5;
  if (!single) {
    const window = bytes.readUInt8(pos++);
    const base = 2 ** (10 + (window >>> 3));
    if (base + (base / 8) * (window & 7) > maxWindow) throw malformed();
  }
  const dictFlag = descriptor & 3;
  if (dictFlag !== 0) {
    const size = 2 ** (dictFlag - 1);
    if (bytes.readUIntLE(pos, size) !== 0) throw malformed();
    pos += size;
  }
  const sizeFlag = descriptor >>> 6;
  if (sizeFlag !== 0 || single) {
    const size = 2 ** sizeFlag;
    const declared = size === 8 ? Number(bytes.readBigUInt64LE(pos)) : bytes.readUIntLE(pos, size);
    const length = declared + (size === 2 ? 256 : 0);
    if ((single && length > maxWindow) || (plain !== undefined && length !== plain)) throw malformed();
    pos += size;
  }
  return pos;
}

function blockSize(block: number) {
  const type = (block >>> 1) & 3;
  if (type === 3) throw malformed();
  return type === 1 ? 1 : block >>> 3;
}

function checkZstdFrame(body: Uint8Array, plain: number, maxMessageBytes: number) {
  const bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  let pos = checkHeader(bytes, Math.max(1024, maxMessageBytes), plain);
  for (;;) {
    const block = bytes.readUIntLE(pos, 3);
    pos += 3 + blockSize(block);
    if ((block & 1) !== 0) break;
  }
  if (pos + (bytes.readUInt8(4) & 4) !== body.byteLength) throw malformed();
}

// Node accepts concatenated frames. Track RFC 8878 block boundaries across socket reads.
function singleFrame() {
  const header = Buffer.alloc(18);
  let needed = 5;
  let filled = 0;
  let remaining = 0;
  let checksum = 0;
  let last = false;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      try {
        let pos = 0;
        let start = 0;
        while (pos < chunk.length) {
          if (remaining > 0) {
            const take = Math.min(remaining, chunk.length - pos);
            remaining -= take;
            pos += take;
            continue;
          }
          if (last) throw malformed();
          const take = Math.min(needed - filled, chunk.length - pos);
          chunk.copy(header, filled, pos, pos + take);
          pos += take;
          filled += take;
          if (filled < needed) break;
          if (needed === 5) {
            const descriptor = header.readUInt8(4);
            const single = (descriptor & 32) !== 0;
            const dict = descriptor & 3;
            const size = descriptor >>> 6;
            needed += (single ? 0 : 1) + (dict === 0 ? 0 : 2 ** (dict - 1)) + (size || single ? 2 ** size : 0);
            checksum = descriptor & 4;
            continue;
          }
          if (needed === 3) {
            const block = header.readUIntLE(0, 3);
            last = (block & 1) !== 0;
            remaining = blockSize(block) + (last ? checksum : 0);
          } else {
            checkHeader(header, CAPNP_ZSTD_STREAM_WINDOW_BYTES);
            this.push(Buffer.from(header.subarray(0, needed)));
            start = pos;
            needed = 3;
          }
          filled = 0;
        }
        if (needed === 3) done(null, chunk.subarray(start));
        else done();
      } catch {
        done(malformed());
      }
    },
  });
}

export function zstdDuplex(socket: Duplex): Duplex {
  const windowLog = Math.log2(CAPNP_ZSTD_STREAM_WINDOW_BYTES);
  const writable = createZstdCompress({
    params: { [constants.ZSTD_c_windowLog]: windowLog, [constants.ZSTD_c_compressionLevel]: 1 },
    flush: constants.ZSTD_e_flush,
  });
  const readable = createZstdDecompress({
    params: { [constants.ZSTD_d_windowLogMax]: windowLog },
  });
  return compose(writable, socket, singleFrame(), readable);
}

function decompress(body: Uint8Array, plain: number, maxMessageBytes: number): Uint8Array {
  checkZstdFrame(body, plain, maxMessageBytes);
  return zstdDecompressSync(body, {
    maxOutputLength: plain,
    params: { [constants.ZSTD_d_windowLogMax]: Math.min(31, Math.max(10, Math.ceil(Math.log2(maxMessageBytes)))) },
  });
}

function decode(wire: Uint8Array, maxMessageBytes: number): Uint8Array {
  const { plain, delta } = readHeader(wire, maxMessageBytes);
  const body = wire.subarray(CAPNP_ZSTD_HEADER_BYTES);
  const frame = body.byteLength === plain ? body : decompress(body, plain, maxMessageBytes);
  if (frame.byteLength !== plain) throw malformed();
  if (delta) wordDeltas(frame, true);
  if (inspectCapnpFrameLength(frame, maxMessageBytes) !== plain) throw malformed();
  return frame;
}

export const zstdFraming = { inspect, encode, decode };
