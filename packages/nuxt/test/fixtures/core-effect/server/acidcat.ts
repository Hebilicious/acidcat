import { App, Capability, Event, Http, Mcp, Remote } from "@acid-cat/core-effect";
import { Context, Effect, Layer, Schema, Stream } from "effect";

import { defineAcidCatServer } from "../../../../src/runtime/server/define.ts";

class RequestCookie extends Context.Service<RequestCookie, string>()("fixture/RequestCookie") {}

let count = 11;

const CountSchema = Schema.Struct({ count: Schema.Int });
const ReadSchema = Schema.Struct({ count: Schema.Int, cookie: Schema.String });
const IncrementInput = Schema.Struct({ by: Schema.optionalKey(Schema.Int) });
const LimitReached = Schema.TaggedStruct("LimitReached", { max: Schema.Int });

const counterRead = Capability.make({
  id: "counter.read",
  description: "Read the current counter value.",
  audience: ["api", "app", "mcp"],
  readOnly: true,
  output: ReadSchema,
  run: () =>
    Effect.gen(function* () {
      const cookie = yield* RequestCookie;
      return { count, cookie };
    }),
});

const counterIncrement = Capability.make({
  id: "counter.increment",
  description: "Add one to the counter.",
  audience: ["api", "app", "mcp"],
  input: IncrementInput,
  output: CountSchema,
  failures: [LimitReached],
  run: (input) =>
    Effect.gen(function* () {
      const next = count + (input.by ?? 1);
      if (next > 100) return yield* Effect.fail({ _tag: "LimitReached" as const, max: 100 });
      count = next;
      return { count };
    }),
});

const counterMcpOnly = Capability.make({
  id: "counter.mcp-only",
  description: "Perform an administrative action exposed only to MCP clients.",
  audience: ["mcp"],
  output: Schema.Struct({ ok: Schema.Boolean }),
  run: () => Effect.succeed({ ok: true }),
});

const counterChanged = Event.make({
  id: "counter.changed",
  description: "Emitted when the counter changes.",
  audience: ["api", "app"],
  payload: CountSchema,
  subscribe: () => Stream.make({ data: { count }, cursor: String(count) }),
});

const app = App.make({
  title: "Nuxt playground",
  description: "A small counter application served through @acid-cat/nuxt.",
  targets: {
    api: { surfaces: ["http"] },
    app: { surfaces: ["typescript", "webmcp"] },
    mcp: { surfaces: ["mcp"] },
  },
  capabilities: [counterRead, counterIncrement, counterMcpOnly],
  events: [counterChanged],
});

const requestLayer = Layer.effect(
  RequestCookie,
  Effect.map(Remote.IncomingRequest, (request) => request.headers.get("cookie") ?? ""),
);

export default defineAcidCatServer({
  http: (settings) => Http.toWebHandler(app, requestLayer, { ...settings, services: "per-request" }),
  mcp: (settings) =>
    Mcp.toWebHandler(app, requestLayer, { ...settings, name: "nuxt-core-effect-fixture", version: "0.1.0", services: "per-request" }),
});
