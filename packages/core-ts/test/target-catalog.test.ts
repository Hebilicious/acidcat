import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { createSession, httpHandler } from "../src/index.ts";
import type { ToJsonSchema } from "../src/index.ts";
import { fixture, options, readJson, toJsonSchema } from "./fixture.ts";

function countedToJsonSchema() {
  const counts = { writes: 0 };
  const counted: ToJsonSchema = (schema) => {
    counts.writes += 1;
    return toJsonSchema(schema);
  };
  return { counts, toJsonSchema: counted };
}

test("a session and its handles open without writing JSON Schema, and the catalog of the target is written one time for each application", async () => {
  const { counts, toJsonSchema } = countedToJsonSchema();
  const session = createSession(fixture, { target: "app", ...options(), toJsonSchema });
  assert.equal(session.handles.get("fixture.echo")?.description, "Return the input text.");
  assert.deepEqual(session.handles.get("fixture.echo")?.audience, ["app"]);
  assert.deepEqual(await session.invoke("fixture.echo", { text: "hi" }), { ok: true, value: { text: "hi" } });
  assert.equal(counts.writes, 0);

  assert.ok("fixture.echo" in session.catalog.capabilities);
  const written = counts.writes;
  assert.ok(written > 0);
  assert.equal(session.catalog, session.catalog);

  const same = createSession(fixture, { target: "app", ...options(), toJsonSchema });
  assert.equal(same.catalog, session.catalog);
  await same.dispose();
  const other = createSession(fixture, { target: "mcp", ...options(), toJsonSchema });
  assert.ok("fixture.echo" in other.catalog.capabilities);
  assert.notEqual(other.catalog, session.catalog);
  assert.equal(counts.writes, written);
  await Promise.all([session.dispose(), other.dispose()]);
});

test("an HTTP call and GET /capabilities write no JSON Schema, and GET /catalog writes the catalog of the target", async () => {
  const { counts, toJsonSchema } = countedToJsonSchema();
  const handler = httpHandler(fixture, { allowedOrigins: [], ...options(), toJsonSchema });
  const call = await handler(
    new Request("https://fixture.example/capabilities/fixture.echo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    }),
  );
  assert.equal(call.status, 200);
  assert.equal((await handler(new Request("https://fixture.example/capabilities"))).status, 200);
  assert.equal(counts.writes, 0);

  const catalog = async () => readJson(await handler(new Request("https://fixture.example/catalog")), z.object({ capabilities: z.record(z.string(), z.unknown()) }));
  assert.ok("fixture.echo" in (await catalog()).capabilities);
  const written = counts.writes;
  assert.ok(written > 0);
  assert.ok("fixture.echo" in (await catalog()).capabilities);
  assert.equal(counts.writes, written);
});
