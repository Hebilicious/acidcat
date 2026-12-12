import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { z } from "zod";

import { createSession, defineApp, defineCapability, fail, verdict, streamWithLimits } from "../src/index.ts";
import type { AttachmentStore, ToJsonSchema } from "../src/index.ts";

const toJsonSchema: ToJsonSchema = (schema) => {
  if (!(schema instanceof z.ZodType)) throw new Error("Only Zod schemas.");
  return z.toJSONSchema(schema, { target: "draft-2020-12" });
};

const attachmentHandleSchema = z.string().min(1).max(128).meta({ format: "acidcat-attachment" });

function makeApp() {
  const inspect = defineCapability({
    id: "blob.inspect",
    description: "Inspect an uploaded attachment.",
    audience: ["app"],
    input: z.object({ file: attachmentHandleSchema, keep: z.boolean().optional() }),
    output: z.object({ name: z.string(), mediaType: z.string(), size: z.number(), sha256: z.string() }),
    failures: { AttachmentUnavailable: z.object({ _tag: z.literal("AttachmentUnavailable") }) },
    run: async ({ file, keep }, call) => {
      const opened = await call.attachments.get(file);
      if (opened === undefined) return fail({ _tag: "AttachmentUnavailable" });
      const reader = opened.body.getReader();
      let size = 0;
      const hash = createHash("sha256");
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        hash.update(value);
      }
      if (keep === true) await call.attachments.keep(file);
      else await call.attachments.release(file);
      return verdict.positive({ name: opened.name, mediaType: opened.mediaType, size, sha256: hash.digest("hex") });
    },
  });

  const produce = defineCapability({
    id: "blob.produce",
    description: "Produce a binary output attachment.",
    audience: ["app"],
    input: z.object({ text: z.string() }),
    output: z.object({ file: attachmentHandleSchema }),
    run: async ({ text }, call) => {
      const stored = await call.attachments.put({ name: "out.txt", mediaType: "text/plain", body: new TextEncoder().encode(text) });
      return verdict.positive({ file: stored.handle });
    },
  });

  return {
    inspect,
    produce,
    app: defineApp({ title: "Blob app", targets: { app: { surfaces: ["typescript"] } }, capabilities: [inspect, produce] }),
  };
}

test("custom streaming AttachmentStore receives chunks incrementally and enforces session lifecycle", async () => {
  const chunkSizes: number[] = [];
  const backing = new Map<string, { name: string; mediaType: string; bytes: Uint8Array; owner: string; retained: boolean }>();
  const customStore: AttachmentStore = {
    async put(input) {
      const { stream, result } = streamWithLimits(input.body, { maxBytes: input.maxBytes, expectedSha256: input.expectedSha256 });
      const reader = stream.getReader();
      const parts: Uint8Array[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunkSizes.push(value.byteLength);
        parts.push(new Uint8Array(value));
      }
      const { size, sha256 } = await result;
      const bytes = new Uint8Array(size);
      let off = 0;
      for (const part of parts) {
        bytes.set(part, off);
        off += part.byteLength;
      }
      const handle = `r2-${backing.size + 1}`;
      backing.set(handle, { name: input.name, mediaType: input.mediaType, bytes, owner: input.owner, retained: input.retained });
      return { handle, name: input.name, mediaType: input.mediaType, size, etag: `"${sha256}"`, sha256 };
    },
    async get(handle, owner) {
      const entry = backing.get(handle);
      if (entry === undefined || entry.owner !== owner) return undefined;
      return {
        handle,
        name: entry.name,
        mediaType: entry.mediaType,
        size: entry.bytes.byteLength,
        body: new ReadableStream({
          start(c) {
            c.enqueue(entry.bytes);
            c.close();
          },
        }),
      };
    },
    async head(handle, owner) {
      const entry = backing.get(handle);
      if (entry === undefined || entry.owner !== owner) return undefined;
      return { handle, name: entry.name, mediaType: entry.mediaType, size: entry.bytes.byteLength };
    },
    async keep(handle, owner) {
      const entry = backing.get(handle);
      if (entry === undefined || entry.owner !== owner) return false;
      entry.retained = true;
      return true;
    },
    async delete(handle, owner, options) {
      const entry = backing.get(handle);
      if (entry === undefined || entry.owner !== owner) return;
      if (entry.retained && options?.force !== true) return;
      backing.delete(handle);
    },
  };

  const { app, inspect, produce } = makeApp();
  const s1 = createSession(app, { target: "app", context: {}, toJsonSchema, attachments: customStore });
  const s2 = createSession(app, { target: "app", context: {}, toJsonSchema, attachments: customStore });

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array([1, 2, 3]));
      controller.enqueue(new Uint8Array([4, 5]));
      controller.close();
    },
  });
  const stored = await s1.attachments.put({ name: "m31.fits", mediaType: "application/fits", body: stream });
  assert.deepEqual(chunkSizes, [3, 2]);

  assert.deepEqual(await s2.call(inspect, { file: stored.handle }), { ok: false, error: { _tag: "AttachmentUnavailable" } });

  const okRes = await s1.call(inspect, { file: stored.handle });
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.value.size, 5);
    assert.equal(okRes.value.name, "m31.fits");
  }
  assert.deepEqual(await s1.call(inspect, { file: stored.handle }), { ok: false, error: { _tag: "AttachmentUnavailable" } });

  const temp = await s1.attachments.put({ name: "temp.bin", body: new Uint8Array([9]) });
  const kept = await s1.attachments.put({ name: "kept.bin", body: new Uint8Array([8]) });
  await s1.call(inspect, { file: kept.handle, keep: true });
  const produced = await s1.call(produce, { text: "output-data" });
  assert.equal(produced.ok, true);
  const outHandle = produced.ok ? produced.value.file : "";
  await s1.attachments.release(outHandle);
  assert.equal(backing.has(outHandle), true);

  await s1.dispose();
  assert.equal(backing.has(temp.handle), false);
  assert.equal(backing.has(kept.handle), true);
  assert.equal(backing.has(outHandle), true);
  await s2.dispose();
});
