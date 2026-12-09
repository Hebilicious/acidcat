import { fileURLToPath } from "node:url";

import { conform } from "@acid-cat/cli";
import { setup, url } from "@nuxt/test-utils/e2e";
import { describe, it } from "vite-plus/test";

import { ALLOWED_ORIGIN, assertConforms, WS_EVENTS_RULE } from "./conform-helpers.ts";

describe("@acid-cat/nuxt with core-effect passes acid-cat conform (HTTP SSE and MCP)", async () => {
  await setup({
    rootDir: fileURLToPath(new URL("fixtures/conform-effect", import.meta.url)),
  });

  it("passes HTTP (SSE, capabilities, state, properties) and MCP (tools, skills, server card) conform checks", async () => {
    const base = new URL(url("/")).origin;
    const results = await conform({
      http: `${base}/api`,
      mcp: `${base}/mcp`,
      allowedOrigin: ALLOWED_ORIGIN,
    });
    assertConforms(results, 70, { ignoreRules: [WS_EVENTS_RULE] });
  }, 120_000);
});
