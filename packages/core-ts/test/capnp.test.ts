import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";

import { defineApp, defineCapability, ok } from "../src/index.ts";
import type { ToJsonSchema } from "../src/index.ts";
import { connectCapnp, serveCapnp } from "../src/node-capnp.ts";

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
