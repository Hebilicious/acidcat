import assert from "node:assert/strict";
import { test } from "node:test";

import { check } from "@acid-cat/cli";
import type { JsonObject } from "@acid-cat/spec-ts";
import { z } from "zod";

import { catalogOf, createSession, defineApp, defineCapability, defineEvent, verdict, renderCatalog } from "../src/index.ts";
import type { StandardJSONSchemaV1, StandardSchemaV1 } from "../src/index.ts";

function splitSchema<Value>(inputSchema: JsonObject, outputSchema: JsonObject) {
  const calls: string[] = [];
  const schema: StandardSchemaV1<Value, Value> & StandardJSONSchemaV1<Value, Value> = {
    "~standard": {
      version: 1,
      vendor: "probe",
      validate: () => ({ issues: [{ message: "Not validated." }] }),
      jsonSchema: {
        input(options) {
          assert.equal(options.target, "draft-2020-12");
          calls.push("input");
          return inputSchema;
        },
        output(options) {
          assert.equal(options.target, "draft-2020-12");
          calls.push("output");
          return outputSchema;
        },
      },
    },
  };
  return { schema, calls };
}

test("catalogOf uses jsonSchema.input for input schemas and jsonSchema.output for output, failures, state and payload", () => {
  const capabilityInput = splitSchema<{ readonly q?: string }>({ type: "object", properties: { q: { type: "string", default: "" } } }, { type: "object", properties: { q: { type: "string" } }, required: ["q"] });
  const capabilityOutput = splitSchema<{ readonly count: number }>({ type: "object", properties: { count: { type: "number" } } }, { type: "object", properties: { count: { type: "integer" } }, required: ["count"] });
  const failureSchema = splitSchema<{ readonly _tag: "Refused"; readonly retry: boolean }>(
    { type: "object", properties: { _tag: { const: "Refused" }, retry: { type: "boolean" } } },
    { type: "object", properties: { _tag: { const: "Refused" }, retry: { type: "boolean" } }, required: ["_tag", "retry"] },
  );
  const stateSchema = splitSchema<{ readonly ready: boolean }>({ type: "object", properties: { ready: { type: "boolean" } } }, { type: "object", properties: { ready: { type: "boolean" } }, required: ["ready"] });
  const eventInput = splitSchema<{ readonly topic?: string }>({ type: "object", properties: { topic: { type: "string", default: "all" } } }, { type: "object", properties: { topic: { type: "string" } }, required: ["topic"] });
  const eventPayload = splitSchema<{ readonly n: number }>({ type: "object", properties: { n: { type: "number" } } }, { type: "object", properties: { n: { type: "integer" } }, required: ["n"] });

  const app = defineApp({
    targets: { api: { surfaces: ["http"] } },
    capabilities: [
      defineCapability({
        id: "probe.query",
        description: "Run a query.",
        audience: ["api"],
        input: capabilityInput.schema,
        output: capabilityOutput.schema,
        failures: { Refused: failureSchema.schema },
        state: {
          schema: stateSchema.schema,
          source: () => ({ getSnapshot: () => ({ ready: true }), subscribe: () => ({ unsubscribe: () => {} }) }),
        },
        run: () => verdict.positive({ count: 0 }),
      }),
    ],
    events: [
      defineEvent({
        id: "probe.changed",
        description: "A value changed.",
        audience: ["api"],
        input: eventInput.schema,
        payload: eventPayload.schema,
        subscribe: async function* () {},
      }),
    ],
  });

  const catalog = catalogOf(app);
  assert.deepEqual(capabilityInput.calls, ["input"]);
  assert.deepEqual(capabilityOutput.calls, ["output"]);
  assert.deepEqual(failureSchema.calls, ["output"]);
  assert.deepEqual(stateSchema.calls, ["output"]);
  assert.deepEqual(eventInput.calls, ["input"]);
  assert.deepEqual(eventPayload.calls, ["output"]);

  assert.deepEqual(catalog.capabilities["probe.query"]?.input, { type: "object", properties: { q: { type: "string", default: "" } } });
  assert.deepEqual(catalog.capabilities["probe.query"]?.output, { type: "object", properties: { count: { type: "integer" } }, required: ["count"] });
  assert.deepEqual(catalog.capabilities["probe.query"]?.failures?.Refused, {
    type: "object",
    properties: { _tag: { const: "Refused" }, retry: { type: "boolean" } },
    required: ["_tag", "retry"],
  });
  assert.deepEqual(catalog.capabilities["probe.query"]?.state, { type: "object", properties: { ready: { type: "boolean" } }, required: ["ready"] });
  assert.deepEqual(catalog.events?.["probe.changed"]?.input, { type: "object", properties: { topic: { type: "string", default: "all" } } });
  assert.deepEqual(catalog.events?.["probe.changed"]?.payload, { type: "object", properties: { n: { type: "integer" } }, required: ["n"] });
});

test("Zod input schemas with .transform() and .default() emit input JSON Schema while output schemas emit output JSON Schema", async () => {
  const TrimmedId = z
    .string()
    .min(1)
    .transform((value) => value.trim());

  const app = defineApp({
    targets: { api: { surfaces: ["http"] } },
    capabilities: [
      defineCapability({
        id: "items.list",
        description: "List items for one owner.",
        audience: ["api"],
        input: z.object({ id: TrimmedId, limit: z.number().int().default(10) }),
        output: z.object({ id: z.string(), limit: z.number().int().default(10) }),
        failures: { Missing: z.object({ _tag: z.literal("Missing"), retry: z.boolean().default(false) }) },
        state: {
          schema: z.object({ ready: z.boolean().default(true) }),
          source: () => ({ getSnapshot: () => ({ ready: true }), subscribe: () => ({ unsubscribe: () => {} }) }),
        },
        run: ({ id, limit }) => verdict.positive({ id, limit }),
      }),
    ],
    events: [
      defineEvent({
        id: "items.changed",
        description: "An item changed.",
        audience: ["api"],
        input: z.object({ id: TrimmedId, limit: z.number().int().default(5) }),
        payload: z.object({ count: z.number().int().default(0) }),
        subscribe: async function* () {},
      }),
    ],
  });

  const text = renderCatalog(app);
  assert.deepEqual(check(JSON.parse(text), text), { errors: [], warnings: [] });

  const catalog = catalogOf(app);
  const list = catalog.capabilities["items.list"];
  assert.deepEqual(list?.input, {
    type: "object",
    properties: { id: { type: "string", minLength: 1 }, limit: { type: "integer", minimum: -9007199254740991, maximum: 9007199254740991, default: 10 } },
    required: ["id"],
  });
  assert.deepEqual(list?.output?.required, ["id", "limit"]);
  assert.deepEqual(list?.failures?.Missing?.required, ["_tag", "retry"]);
  assert.deepEqual(list?.state?.required, ["ready"]);

  const changed = catalog.events?.["items.changed"];
  assert.deepEqual(changed?.input, {
    type: "object",
    properties: { id: { type: "string", minLength: 1 }, limit: { type: "integer", minimum: -9007199254740991, maximum: 9007199254740991, default: 5 } },
    required: ["id"],
  });
  assert.deepEqual(changed?.payload?.required, ["count"]);

  await using session = createSession(app, { target: "api", context: undefined });
  assert.deepEqual(await session.invoke("items.list", { id: "  abc  " }), { ok: true, value: { id: "abc", limit: 10 } });
});
