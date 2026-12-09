import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect, Layer, Schema } from "effect";

import { App, Capability, Handles, Session } from "../src/index.ts";

const AttachmentHandle = Schema.String.annotate({ format: "acidcat-attachment" }).check(Schema.isMinLength(1), Schema.isMaxLength(128));
const AttachmentUnavailable = Schema.TaggedStruct("AttachmentUnavailable", {});

function makeApp() {
  const inspect = Capability.make({
    id: "blob.inspect",
    description: "Inspect an uploaded attachment.",
    audience: ["app"],
    input: Schema.Struct({ file: AttachmentHandle, keep: Schema.optionalKey(Schema.Boolean) }),
    output: Schema.Struct({ name: Schema.String, size: Schema.Number }),
    failures: [AttachmentUnavailable],
    run: ({ file, keep }) =>
      Effect.gen(function* () {
        const attachments = yield* Session.Attachments;
        const opened = yield* Effect.promise(() => attachments.get(file));
        if (opened === undefined) return yield* Effect.fail(AttachmentUnavailable.make({}));
        const size = yield* Effect.promise(async () => (await new Response(opened.body).arrayBuffer()).byteLength);
        if (keep === true) yield* Effect.promise(() => attachments.keep(file));
        else yield* Effect.promise(() => attachments.release(file));
        return { name: opened.name, size };
      }),
  });

  const produce = Capability.make({
    id: "blob.produce",
    description: "Produce a binary output attachment.",
    audience: ["app"],
    input: Schema.Struct({ text: Schema.String }),
    output: Schema.Struct({ file: AttachmentHandle }),
    run: ({ text }) =>
      Effect.gen(function* () {
        const attachments = yield* Session.Attachments;
        const stored = yield* Effect.promise(() =>
          attachments.put({ name: "out.txt", mediaType: "text/plain", body: new TextEncoder().encode(text) }),
        );
        return { file: stored.handle };
      }),
  });

  return {
    inspect,
    produce,
    app: App.make({ title: "Blob Effect app", targets: { app: { surfaces: ["typescript"] } }, capabilities: [inspect, produce] }),
  };
}

test("custom streaming AttachmentStore receives chunks incrementally and enforces Effect session lifecycle", async () => {
  const chunkSizes: number[] = [];
  const backing = new Map<string, { name: string; mediaType: string; bytes: Uint8Array; owner: string; retained: boolean }>();
  const customStore: Session.AttachmentStore = {
    async put(input) {
      const reader = input.body.getReader();
      const parts: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunkSizes.push(value.byteLength);
        parts.push(new Uint8Array(value));
        size += value.byteLength;
      }
      const bytes = new Uint8Array(size);
      let off = 0;
      for (const part of parts) {
        bytes.set(part, off);
        off += part.byteLength;
      }
      const handle = `r2-${backing.size + 1}`;
      backing.set(handle, { name: input.name, mediaType: input.mediaType, bytes, owner: input.owner, retained: input.retained });
      return { handle, name: input.name, mediaType: input.mediaType, size };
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
  const s1 = await Handles.open(app, Layer.empty, { target: "app", attachments: customStore });
  const s2 = await Handles.open(app, Layer.empty, { target: "app", attachments: customStore });

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new Uint8Array([1, 2, 3]));
      c.enqueue(new Uint8Array([4, 5]));
      c.close();
    },
  });
  const temp = await s1.attachments.put({ name: "m31.fits", mediaType: "application/fits", body: stream });
  assert.deepEqual(chunkSizes, [3, 2]);

  const denied = await s2.call(inspect, { file: temp.handle });
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.equal(denied.error._tag, "AttachmentUnavailable");

  const kept = await s1.attachments.put({ name: "kept.fits", mediaType: "application/fits", body: new Uint8Array([5, 6]) });
  assert.equal((await s1.call(inspect, { file: kept.handle, keep: true })).ok, true);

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
