import assert from "node:assert/strict";
import { test } from "node:test";

import { CallFailureError, callFailure } from "@acid-cat/spec-ts";

import { createTestHost } from "../src/index.ts";

test("createTestHost emulates the W3C browser boundary for rejections, JSON serialization and abort", async () => {
  const host = createTestHost();
  const lifetime = new AbortController();
  let aborted = false;

  host.modelContext.registerTool(
    {
      name: "probe.reject",
      description: "Reject with CallFailureError.",
      inputSchema: { type: "object" },
      execute: () => Promise.reject(new CallFailureError(callFailure("invalid-input", "secret detail"))),
    },
    { signal: lifetime.signal },
  );
  host.modelContext.registerTool(
    {
      name: "probe.nonjson",
      description: "Resolve with undefined.",
      inputSchema: { type: "object" },
      execute: () => Promise.resolve(undefined),
    },
    { signal: lifetime.signal },
  );
  host.modelContext.registerTool(
    {
      name: "probe.json",
      description: "Resolve with a value that has an undefined property.",
      inputSchema: { type: "object" },
      execute: () => Promise.resolve({ ok: true, value: { kept: 1, dropped: undefined } }),
    },
    { signal: lifetime.signal },
  );
  host.modelContext.registerTool(
    {
      name: "probe.hold",
      description: "Hold until aborted.",
      inputSchema: { type: "object" },
      execute: (_input, { signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            resolve({ kind: "cancelled", message: "The call was cancelled." });
          });
        }),
    },
    { signal: lifetime.signal },
  );

  const rejected = await host.call("probe.reject", {});
  assert.deepEqual(rejected, { rejected: { name: "OperationError", message: "The tool rejected." } });

  const nonJson = await host.call("probe.nonjson", {});
  assert.deepEqual(nonJson, { rejected: { name: "OperationError", message: "The tool returned a value that is not JSON." } });

  const rounded = await host.call("probe.json", {});
  assert.deepEqual(rounded, { resolved: { ok: true, value: { kept: 1 } } });

  const held = host.call("probe.hold", {}, "c1");
  host.cancel("c1");
  const cancelled = await held;
  assert.ok("rejected" in cancelled);
  assert.equal(cancelled.rejected.name, "AbortError");
  assert.equal(aborted, true);

  const schemaWithDropped = { type: "object", dropped: undefined };
  host.modelContext.registerTool(
    {
      name: "probe.schema",
      description: "Has outputSchema.",
      inputSchema: { type: "object" },
      outputSchema: schemaWithDropped,
      execute: () => Promise.resolve({ ok: true, value: null }),
    },
    { signal: lifetime.signal },
  );
  assert.deepEqual(
    host.tools().find((tool) => tool.name === "probe.schema")?.outputSchema,
    { type: "object" },
  );
  const circular: Record<string, unknown> = {};
  circular.self = circular;
  for (const [name, outputSchema] of [
    ["probe.bad-output", ["not-an-object"]],
    ["probe.circular-output", circular],
  ] as const) {
    assert.throws(
      () =>
        host.modelContext.registerTool(
          {
            name,
            description: "Invalid outputSchema.",
            inputSchema: { type: "object" },
            outputSchema,
            execute: () => Promise.resolve({ ok: true, value: null }),
          },
          { signal: lifetime.signal },
        ),
      TypeError,
    );
  }

  lifetime.abort();
});
