import assert from "node:assert/strict";
import { test } from "node:test";
import { Effect, Layer, Schema } from "effect";

import * as App from "../src/App.ts";
import * as Capability from "../src/Capability.ts";
import * as NodeCapnp from "../src/NodeCapnp.ts";
import * as Session from "../src/Session.ts";
import { testCertificate } from "./webhook-receiver.ts";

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

test("core-effect NodeCapnp.serve and NodeCapnp.connect enforce TLS 1.3 and reject TLS 1.2", async () => {
  const certificate = testCertificate();
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const ping = Capability.make({
          id: "tls.ping",
          description: "Ping over TLS 1.3.",
          audience: ["api"],
          output: Schema.Struct({ pong: Schema.Boolean }),
          run: () => Effect.succeed({ pong: true }),
        });
        const app = App.make({
          title: "Effect Capnp TLS 1.3 test",
          targets: { api: { surfaces: ["capnp"] } },
          capabilities: [ping],
        });

        const served = yield* NodeCapnp.serve(app, Layer.empty, {
          target: "api",
          mode: "direct",
          tls: { cert: certificate.cert, key: certificate.key },
        });
        assert.match(served.address, /^capnp\+tls:\/\//u);

        const client = yield* NodeCapnp.connect({
          host: "127.0.0.1",
          port: served.port,
          mode: "direct",
          tls: { ca: certificate.cert, servername: "localhost" },
        });
        assert.deepEqual(yield* Effect.promise(() => client.invoke("tls.ping", {})), { ok: true, value: { pong: true } });

        const tls12Result = yield* Effect.exit(
          NodeCapnp.connect({
            host: "127.0.0.1",
            port: served.port,
            mode: "direct",
            tls: { ca: certificate.cert, servername: "localhost", minVersion: "TLSv1.2", maxVersion: "TLSv1.2" },
          }),
        );
        assert.equal(tls12Result._tag, "Failure", "TLS 1.2 client must be rejected by TLS 1.3 server");
      }),
    ),
  );
});
