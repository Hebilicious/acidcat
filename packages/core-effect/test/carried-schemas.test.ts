import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Schema, Stream, SubscriptionRef } from "effect";

import { App, Capability, Event, Session } from "../src/index.ts";
import { carriedCatalog, carriedSchema } from "../../../test-support/carried-schemas.ts";

const Mode = Schema.Literals(["off", "heat", "cool"]);
const Settings = Schema.Struct({
  mode: Mode,
  celsius: Schema.Number.check(Schema.isBetween({ minimum: 5, maximum: 35 })),
  owner: Schema.optionalKey(Schema.String),
});
const Busy = Schema.TaggedStruct("Busy", { retryAfterSeconds: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)) });

const settings = { mode: "heat", celsius: 20 } as const;

const set = Capability.make({
  id: "thermostat.settings.set",
  description: "Set the mode and the target temperature.",
  audience: ["agents"],
  idempotent: true,
  input: Settings.pipe(App.withJsonSchema(carriedSchema("capabilities", "thermostat.settings.set", "input"))),
  output: Settings.pipe(App.withJsonSchema(carriedSchema("capabilities", "thermostat.settings.set", "output"))),
  failures: [Busy.pipe(App.withJsonSchema(carriedSchema("capabilities", "thermostat.settings.set", "failures", "Busy")))],
  state: {
    schema: Settings.pipe(App.withJsonSchema(carriedSchema("capabilities", "thermostat.settings.set", "state"))),
    value: SubscriptionRef.make<typeof Settings.Type>(settings),
  },
  run: Effect.succeed,
});

const reset = Capability.make({
  id: "thermostat.settings.reset",
  description: "Set the mode and the target temperature to the factory values.",
  audience: ["agents"],
  destructive: true,
  output: App.withJsonSchema(Settings, carriedSchema("capabilities", "thermostat.settings.reset", "output")),
  failures: [App.withJsonSchema(Busy, carriedSchema("capabilities", "thermostat.settings.reset", "failures", "Busy"))],
  run: () => Effect.succeed(settings),
});

const changed = Event.make({
  id: "thermostat.mode.changed",
  description: "The mode changed, from a capability or from the panel of the thermostat.",
  audience: ["agents"],
  input: Schema.Struct({ mode: Schema.optionalKey(Mode) }).pipe(App.withJsonSchema(carriedSchema("events", "thermostat.mode.changed", "input"))),
  payload: Schema.Struct({ mode: Mode, at: Schema.optionalKey(Schema.String) }).pipe(App.withJsonSchema(carriedSchema("events", "thermostat.mode.changed", "payload"))),
  subscribe: () => Stream.empty,
});

const thermostat = App.make({
  title: "Thermostat",
  description: "One thermostat, with schemas that no schema library writes in this form.",
  targets: { agents: { surfaces: ["mcp", "http"] } },
  capabilities: [set, reset],
  events: [changed],
});

test("the catalog has the schemas that the declarations carry, unchanged", () => {
  assert.equal(App.render(thermostat), carriedCatalog);
});

test("an input that breaks a carried schema fails as invalid-input", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const session = yield* Session.make(thermostat, { target: "agents" });
        const outcome = yield* session.invoke("thermostat.settings.set", { mode: "dry", celsius: 20 });
        assert.equal("kind" in outcome ? outcome.kind : outcome, "invalid-input");
      }),
    ),
  ));

test("App.render and App.format read the tag of a failure wrapped with Schema.declare and Schema.decodeTo", () => {
  const inner = Schema.Struct({ _tag: Schema.Literal("NotFound"), id: Schema.String });
  const wrapped = Schema.declare(Schema.is(Schema.toEncoded(inner))).pipe(
    Schema.decodeTo(inner),
    App.withJsonSchema({
      type: "object",
      properties: { _tag: { const: "NotFound" }, id: { type: "string" } },
      required: ["_tag", "id"],
      additionalProperties: false,
    }),
  );
  const get = Capability.make({
    id: "items.get",
    description: "Get one item.",
    audience: ["agents"],
    failures: [wrapped],
    run: () => Effect.fail({ _tag: "NotFound" as const, id: "a" }),
  });
  const app = App.make({ targets: { agents: { surfaces: ["http"] } }, capabilities: [get] });
  assert.match(App.render(app), /"NotFound"/u);
  const format = App.format(get, { failures: { NotFound: ({ id }) => `missing ${id}` } });
  assert.equal(format.id, "items.get");
});
