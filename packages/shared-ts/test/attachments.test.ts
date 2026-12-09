import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import {
  AttachmentError,
  createSessionAttachmentRegistry,
  memoryAttachmentStore,
  readAllBytes,
  Sha256Hasher,
  streamWithLimits,
  toByteStream,
} from "../src/attachments.ts";
import { readMcpAttachmentResource } from "../src/mcp-attachments.ts";

test("Sha256Hasher matches Node crypto across empty, small, and multi-block chunked inputs", () => {
  for (const input of [new Uint8Array(0), new TextEncoder().encode("abc"), new Uint8Array(1000).map((_, i) => i & 0xff)]) {
    const hasher = new Sha256Hasher();
    for (let i = 0; i < input.length; i += 17) hasher.update(input.subarray(i, i + 17));
    const expected = createHash("sha256").update(input).digest("hex");
    assert.equal(hasher.digestHex(), expected);
  }
});

test("streamWithLimits counts bytes and checks sha256 incrementally without buffering", async () => {
  const payload = new TextEncoder().encode("hello streaming world");
  const expectedSha = createHash("sha256").update(payload).digest("hex");
  const { stream, result } = streamWithLimits(toByteStream(payload), { maxBytes: 100, expectedSha256: expectedSha });
  const read = await readAllBytes(stream);
  assert.deepEqual(read, payload);
  assert.deepEqual(await result, { size: payload.byteLength, sha256: expectedSha });

  const over = streamWithLimits(toByteStream(payload), { maxBytes: 5 });
  await assert.rejects(() => readAllBytes(over.stream), (error: unknown) => error instanceof AttachmentError && error.code === "too-large");

  const mismatch = streamWithLimits(toByteStream(payload), { expectedSha256: "0".repeat(64) });
  await assert.rejects(() => readAllBytes(mismatch.stream), (error: unknown) => error instanceof AttachmentError && error.code === "sha256-mismatch");
});

test("memoryAttachmentStore and session registry enforce owner isolation, keep, and release on close", async () => {
  const store = memoryAttachmentStore();
  const s1 = createSessionAttachmentRegistry(store, "session-1");
  const s2 = createSessionAttachmentRegistry(store, "session-2");

  const input = await s1.client.put({ name: "frame.fits", mediaType: "application/fits", body: new Uint8Array([1, 2, 3]) });
  const kept = await s1.client.put({ name: "kept.bin", mediaType: "application/octet-stream", body: new Uint8Array([4, 5]) });
  const output = await s1.call.put({ name: "out.png", mediaType: "image/png", body: new Uint8Array([6, 7, 8, 9]) });

  assert.equal(await s2.call.head(input.handle), undefined);
  assert.equal(await s2.call.get(input.handle), undefined);
  assert.equal(await s1.call.keep(kept.handle), true);

  await s1.client.release(output.handle);
  assert.notEqual(await s1.client.head(output.handle), undefined);

  await s1.close();
  assert.equal(await store.head(input.handle, "session-1"), undefined);
  assert.notEqual(await store.head(kept.handle, "session-1"), undefined);
  assert.notEqual(await store.head(output.handle, "session-1"), undefined);

  await s1.call.release(output.handle);
  await s1.call.release(output.handle);
  await s1.call.release("unknown-handle");
  assert.equal(await store.head(output.handle, "session-1"), undefined);
});

test("MCP attachment reader enforces maximumReadBytes and owner isolation", async () => {
  const store = memoryAttachmentStore();
  const bin = await store.put({ owner: "p1", retained: true, name: "a.bin", mediaType: "application/octet-stream", body: toByteStream(new Uint8Array([1, 2, 3, 255])) });

  const tooBig = await readMcpAttachmentResource(`attachment://${bin.handle}`, store, "p1", 2);
  assert.equal(tooBig.ok, false);
  if (!tooBig.ok) assert.equal(tooBig.code, -32025);

  const wrongOwner = await readMcpAttachmentResource(`attachment://${bin.handle}`, store, "p2", 1024);
  assert.equal(wrongOwner.ok, false);
  if (!wrongOwner.ok) assert.equal(wrongOwner.code, -32602);
});
