import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";

import { z } from "zod";

import { createSession, defineApp, defineCapability, ok, runMcpStdio } from "../src/index.ts";
import { toJsonSchema } from "./fixture.ts";

const settings = { name: "test", version: "0.0.0", toJsonSchema };

const targets = { cli: { surfaces: ["cli"] }, mcp: { surfaces: ["mcp"] } } as const;

test("when the signal aborts, runMcpStdio cancels the calls in progress and resolves, also when its input is not a stream and never ends", async () => {
  const stop = new AbortController();
  const started = Promise.withResolvers<AbortSignal>();
  const hold = defineCapability({
    id: "test.hold",
    description: "Wait until the call is cancelled.",
    audience: ["mcp"],
    input: z.object({}),
    run: async (_input, { signal }) => {
      started.resolve(signal);
      await once(signal, "abort");
      return ok(null);
    },
  });
  const served = runMcpStdio(defineApp({ targets, capabilities: [hold] }), { ...settings, context: {}, signal: stop.signal }, {
    input: (async function* () {
      yield `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "test_hold", arguments: {} } })}\n`;
      await new Promise<never>(() => {});
    })(),
    write: () => {},
  });
  const call = await started.promise;
  stop.abort();
  await served;
  assert.equal(call.aborted, true);
});

test("with a signal that has aborted, runMcpStdio resolves for the application of a session, and reads no input", async () => {
  let reads = 0;
  const serve = defineCapability({
    id: "test.serve",
    description: "Serve the application through MCP.",
    audience: ["cli"],
    input: z.object({}),
    run: async (_input, { application }) => {
      await runMcpStdio(application, { ...settings, signal: AbortSignal.abort() }, {
        input: { [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => (reads += 1)) }) },
        write: () => {},
      });
      return ok(null);
    },
  });
  await using session = createSession(defineApp({ targets, capabilities: [serve] }), { target: "cli", context: {}, toJsonSchema });
  assert.deepEqual(await session.invoke("test.serve", {}), { ok: true, value: null });
  assert.equal(reads, 0);
});

test("after the signal aborts, runMcpStdio reads no more input, also when the read in progress returns a part of a line", async () => {
  const stop = new AbortController();
  const reading = Promise.withResolvers<void>();
  const chunk = Promise.withResolvers<string>();
  const closed = Promise.withResolvers<void>();
  let reads = 0;
  const served = runMcpStdio(defineApp({ targets, capabilities: [] }), { ...settings, context: {}, signal: stop.signal }, {
    input: (async function* () {
      try {
        reading.resolve();
        yield await chunk.promise;
        reads += 1;
      } finally {
        closed.resolve();
      }
    })(),
    write: () => {},
  });
  await reading.promise;
  stop.abort();
  await served;
  chunk.resolve("{");
  await closed.promise;
  assert.equal(reads, 0);
});
