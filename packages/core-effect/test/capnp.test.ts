import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect, Layer, Schema } from "effect";

import * as App from "../src/App.ts";
import * as Capability from "../src/Capability.ts";
import * as NodeCapnp from "../src/NodeCapnp.ts";
import * as Session from "../src/Session.ts";

test("core-effect NodeCapnp.serve and NodeCapnp.connect preserve finishAfterCancel clean final Value", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const cleanHold = Capability.make({
          id: "unit.hold.clean",
          description: "Stop cleanly after cancel.",
          audience: ["api"],
          finishAfterCancel: true,
          output: Schema.Struct({ clean: Schema.Boolean }),
          run: () => Session.cancelled.pipe(Effect.as({ clean: true })),
        });

        const app = App.make({
          title: "Effect Capnp test",
          targets: { api: { surfaces: ["capnp"] } },
          capabilities: [cleanHold],
        });

        const served = yield* NodeCapnp.serve(app, Layer.empty, { target: "api", mode: "direct" });
        const client = yield* NodeCapnp.connect({ host: "127.0.0.1", port: served.port, mode: "direct" });

        const active = client.startCall("unit.hold.clean", {});
        yield* Effect.promise(() => active.cancel());
        assert.deepEqual(yield* Effect.promise(() => active.wait()), { ok: true, value: { clean: true } });
      }),
    ),
  );
});
