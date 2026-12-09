import assert from "node:assert/strict";
import { test } from "node:test";

import { conform, serve } from "@acid-cat/cli";

import { createSession, httpHandler, installWebMcp, mcpHandler, memoryAttachmentStore } from "../src/index.ts";
import { deadline, didNotSettle, failures, timeout } from "./deadline.ts";
import { HoldsThatIgnoreCancellation, options } from "./fixture.ts";
import { fixture } from "./fixture-skills.ts";
import { bundledProgram } from "./bundled-program.ts";

const ignoring = () => options(new HoldsThatIgnoreCancellation());

test("acid-cat conform fails only the cancellation checks of an implementation that ignores cancellation, and returns", { timeout }, async (t) => {
  const mcp = mcpHandler(fixture, { name: "fixture", version: "0.0.0", allowedOrigins: [], attachments: { store: memoryAttachmentStore() }, ...ignoring() });
  const served = await serve({
    "/mcp": mcp,
    "/api": httpHandler(fixture, { allowedOrigins: [], base: "/api", attachments: { store: memoryAttachmentStore(), maximumBytes: 1_048_576 }, ...ignoring() }),
  });
  try {
    const runs = await Promise.all([
      conform({ signal: t.signal, mcp: `${served.url}/mcp`, deadline }),
      conform({ signal: t.signal, http: `${served.url}/api`, deadline }),
      conform({ signal: t.signal, cli: [process.execPath, bundledProgram("test/fixture-cli-ignoring-cancellation.ts")], deadline }),
      conform({
        signal: t.signal,
        webmcp: (modelContext) => {
          const session = createSession(fixture, { target: "app", ...ignoring() });
          const installation = installWebMcp(session, { host: modelContext });
          assert.ok(installation !== undefined);
          return async () => {
            await installation.dispose();
            await session.dispose();
          };
        },
        deadline,
      }),
    ]);
    const failed = runs.flat().filter((result) => !result.passed);
    assert.deepEqual(failed.map((result) => `${result.surface}: ${result.name}`).sort(), [
      "cli: an interrupt cancels the call with exit code 130",
      "http properties: cancelling a call affects only that call",
      "mcp properties: cancelling a call affects only that call",
      "webmcp: the signal of the host cancels a call, as an AbortError",
    ], failures(failed));
    for (const result of failed) assert.match(result.detail ?? "", didNotSettle);
  } finally {
    await served.close();
    await mcp.close();
  }
});
