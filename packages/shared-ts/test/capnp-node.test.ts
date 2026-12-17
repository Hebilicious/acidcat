import assert from "node:assert/strict";
import { duplexPair } from "node:stream";
import { test } from "node:test";
import { zstdCompressSync } from "node:zlib";

import { connectCapnpTransportNode, serveCapnpNode, streamCapnpTransport } from "../src/capnp/node-transport.ts";
import { zstdFraming } from "../src/capnp/zstd.ts";

test("Node rejects mixed Cap'n Proto framing options before opening a socket", async () => {
  const ws = { websocket: true, websocketUrl: "ws://localhost" };
  for (const options of [
    { zstd: true, packed: true }, { zstd: true, ...ws },
    { zstdStream: true, packed: true }, { zstdStream: true, ...ws }, { zstdStream: true, zstd: true },
  ]) {
    await assert.rejects(serveCapnpNode({ mode: "gate" }, options), /Zstandard/u);
    await assert.rejects(connectCapnpTransportNode(options), /Zstandard/u);
  }
});

async function decodeFragments(first: Uint8Array, rest: Uint8Array, streaming: boolean) {
  const [stream, peer] = duplexPair();
  const transport = streamCapnpTransport(stream, { maxMessageBytes: 4096 }, false, !streaming, streaming);
  const frames: Uint8Array[] = [];
  transport.onFrame((frame) => frames.push(new Uint8Array(frame)));
  const closed = new Promise<void>((resolve, reject) => {
    transport.onClose((error) => error === undefined ? resolve() : reject(error));
  });
  for (const byte of first) peer.write(Uint8Array.of(byte));
  peer.end(rest);
  await closed;
  return frames;
}

test("Node decodes fragmented and adjacent Zstandard stream frames in order", async () => {
  const large = new Uint8Array(4096);
  new DataView(large.buffer).setUint32(4, 511, true);
  const small = new Uint8Array(16);
  new DataView(small.buffer).setUint32(4, 1, true);
  const compressed = zstdFraming.encode(large, 4096);
  const raw = zstdFraming.encode(small, 4096);
  assert.ok(compressed.byteLength < large.byteLength);
  const expected = [large, small, large];
  assert.deepEqual(await decodeFragments(compressed, Buffer.concat([raw, compressed]), false), expected);
  const shared = zstdCompressSync(Buffer.concat(expected));
  assert.deepEqual(await decodeFragments(shared, Buffer.alloc(0), true), expected);
});
