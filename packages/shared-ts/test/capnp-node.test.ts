import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import { connectCapnpTransportNode, serveCapnpNode, streamCapnpTransport } from "../src/capnp/node-transport.ts";
import { zstdFraming } from "../src/capnp/zstd.ts";

test("Node rejects mixed Cap'n Proto framing options before opening a socket", async () => {
  for (const options of [{ zstd: true, packed: true }, { zstd: true, websocket: true, websocketUrl: "ws://localhost" }]) {
    await assert.rejects(serveCapnpNode({ mode: "gate" }, options), /Zstandard/u);
    await assert.rejects(connectCapnpTransportNode(options), /Zstandard/u);
  }
});

test("Node decodes fragmented and adjacent Zstandard stream frames in order", async () => {
  const stream = new PassThrough();
  const transport = streamCapnpTransport(stream, { maxMessageBytes: 4096 }, false, true);
  const frames: Uint8Array[] = [];
  transport.onFrame((frame) => frames.push(new Uint8Array(frame)));
  const closed = new Promise<void>((resolve, reject) => {
    transport.onClose((error) => error === undefined ? resolve() : reject(error));
  });
  const large = new Uint8Array(4096);
  new DataView(large.buffer).setUint32(4, 511, true);
  const small = new Uint8Array(16);
  new DataView(small.buffer).setUint32(4, 1, true);
  const compressed = zstdFraming.encode(large, 4096);
  const raw = zstdFraming.encode(small, 4096);
  assert.ok(compressed.byteLength < large.byteLength);
  for (const byte of compressed) stream.write(Uint8Array.of(byte));
  stream.end(Buffer.concat([raw, compressed]));
  await closed;
  assert.deepEqual(frames, [large, small, large]);
});
