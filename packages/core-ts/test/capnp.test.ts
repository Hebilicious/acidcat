import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";

import { defineApp, defineCapability, ok } from "../src/index.ts";
import type { ToJsonSchema } from "../src/index.ts";
import { connectCapnp, serveCapnp } from "../src/node-capnp.ts";
import { testCertificate } from "./webhook-receiver.ts";

const toJsonSchema: ToJsonSchema = (schema) => {
  if (!(schema instanceof z.ZodType)) throw new Error("Only Zod schemas.");
  return z.toJSONSchema(schema, { target: "draft-2020-12" });
};

test("core-ts serveCapnp and connectCapnp preserve finishAfterCancel clean final Value", async () => {
  const cleanHold = defineCapability({
    id: "unit.hold.clean",
    description: "Hold until cancelled and finish cleanly.",
    audience: ["api"],
    finishAfterCancel: true,
    output: z.object({ stopped: z.boolean() }),
    run: (_input, { signal }) =>
      new Promise((resolve) => {
        if (signal.aborted) resolve(ok({ stopped: true }));
        else signal.addEventListener("abort", () => resolve(ok({ stopped: true })), { once: true });
      }),
  });

  const app = defineApp({
    title: "Capnp test app",
    targets: { api: { surfaces: ["capnp"] } },
    capabilities: [cleanHold],
  });

  await using server = await serveCapnp(app, { target: "api", toJsonSchema, mode: "direct", context: {} });
  await using client = await connectCapnp({ host: "127.0.0.1", port: server.port, mode: "direct" });

  const clean = client.startCall("unit.hold.clean", {});
  await clean.cancel();
  assert.deepEqual(await clean.wait(), { ok: true, value: { stopped: true } });
});

test("core-ts serveCapnp and connectCapnp enforce TLS 1.3 and reject TLS 1.2", async () => {
  const ping = defineCapability({
    id: "tls.ping",
    description: "Ping over TLS 1.3.",
    audience: ["api"],
    output: z.object({ pong: z.boolean() }),
    run: () => ok({ pong: true }),
  });
  const app = defineApp({
    title: "Capnp TLS 1.3 test",
    targets: { api: { surfaces: ["capnp"] } },
    capabilities: [ping],
  });
  const certificate = testCertificate();

  await using server = await serveCapnp(app, {
    target: "api",
    toJsonSchema,
    mode: "direct",
    context: {},
    tls: { cert: certificate.cert, key: certificate.key },
  });
  assert.match(server.address, /^capnp\+tls:\/\//u);

  await using client = await connectCapnp({
    host: "127.0.0.1",
    port: server.port,
    mode: "direct",
    tls: { ca: certificate.cert, servername: "localhost" },
  });
  assert.deepEqual(await client.invoke("tls.ping", {}), { ok: true, value: { pong: true } });

  await assert.rejects(() =>
    connectCapnp({
      host: "127.0.0.1",
      port: server.port,
      mode: "direct",
      tls: { ca: certificate.cert, servername: "localhost", minVersion: "TLSv1.2", maxVersion: "TLSv1.2" },
    }),
  );
});
