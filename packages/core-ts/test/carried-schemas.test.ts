import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { createSession, defineApp, defineCapability, defineEvent, verdict, renderCatalog, withJsonSchema } from "../src/index.ts";
import { carriedCatalog, carriedSchema } from "../../../test-support/carried-schemas.ts";

const Mode = z.enum(["off", "heat", "cool"]);
const Settings = z.object({ mode: Mode, celsius: z.number().min(5).max(35), owner: z.email().optional() });
const Busy = z.object({ retryAfterSeconds: z.number().int().min(1) });

const settings = { mode: "heat", celsius: 20 } as const;
const busy = { Busy: withJsonSchema(Busy, carriedSchema("capabilities", "thermostat.settings.set", "failures", "Busy")) };

const set = defineCapability({
  id: "thermostat.settings.set",
  description: "Set the mode and the target temperature.",
  audience: ["agents"],
  idempotent: true,
  input: withJsonSchema(Settings, carriedSchema("capabilities", "thermostat.settings.set", "input")),
  output: withJsonSchema(Settings, carriedSchema("capabilities", "thermostat.settings.set", "output")),
  failures: busy,
  state: {
    schema: withJsonSchema(Settings, carriedSchema("capabilities", "thermostat.settings.set", "state")),
    source: () => ({ getSnapshot: () => settings, subscribe: () => ({ unsubscribe: () => {} }) }),
  },
  run: (input) => verdict.positive(input),
});

const reset = defineCapability({
  id: "thermostat.settings.reset",
  description: "Set the mode and the target temperature to the factory values.",
  audience: ["agents"],
  destructive: true,
  output: withJsonSchema(Settings, carriedSchema("capabilities", "thermostat.settings.reset", "output")),
  failures: busy,
  run: () => verdict.positive(settings),
});

const changed = defineEvent({
  id: "thermostat.mode.changed",
  description: "The mode changed, from a capability or from the panel of the thermostat.",
  audience: ["agents"],
  input: withJsonSchema(z.object({ mode: Mode.optional() }), carriedSchema("events", "thermostat.mode.changed", "input")),
  payload: withJsonSchema(z.object({ mode: Mode, at: z.iso.datetime().optional() }), carriedSchema("events", "thermostat.mode.changed", "payload")),
  subscribe: async function* () {},
});

const thermostat = defineApp({
  title: "Thermostat",
  description: "One thermostat, with schemas that no schema library writes in this form.",
  targets: { agents: { surfaces: ["mcp", "http"] } },
  capabilities: [set, reset],
  events: [changed],
});

test("the catalog has the schemas that the declarations carry, unchanged, with or without a converter", () => {
  assert.equal(renderCatalog(thermostat), carriedCatalog);
  const converter = () => {
    throw new Error("The schemas carry their JSON Schema.");
  };
  assert.equal(renderCatalog(thermostat, { toJsonSchema: converter }), carriedCatalog);
});

test("an input that breaks a carried schema fails as invalid-input", async () => {
  await using session = createSession(thermostat, { target: "agents", context: undefined });
  const outcome = await session.invoke("thermostat.settings.set", { mode: "dry", celsius: 20 });
  assert.equal("kind" in outcome ? outcome.kind : outcome, "invalid-input");
});

test("a schema that gives no JSON Schema needs the option toJsonSchema", () => {
  const plain = { "~standard": { version: 1, vendor: "probe", validate: (value: unknown) => ({ value }) } } as const;
  const app = defineApp({ targets: {}, capabilities: [defineCapability({ id: "probe.plain", description: "Do nothing.", audience: [], output: plain, run: () => verdict.positive(null) })] });
  assert.throws(() => renderCatalog(app), /probe\.plain: a schema does not give its own JSON Schema/);
});
