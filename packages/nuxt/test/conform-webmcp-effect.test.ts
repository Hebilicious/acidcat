import { fileURLToPath } from "node:url";

import { conform } from "@acid-cat/cli";
import { setup, url } from "@nuxt/test-utils/e2e";
import { afterAll, describe, it } from "vite-plus/test";

import { assertConforms, createWebMcpConformCatalog } from "./conform-helpers.ts";

const generated = createWebMcpConformCatalog("core-effect");

describe("@acid-cat/nuxt with core-effect passes acid-cat conform through WebMCP in Chromium", async () => {
  await setup({
    rootDir: fileURLToPath(new URL("fixtures/conform-effect", import.meta.url)),
    nuxtConfig: {
      acidCat: {
        catalog: generated.catalogPath,
        http: { target: "app", base: "/api" },
        mcp: false,
        webmcp: { target: "app" },
        client: { target: "app" },
        allowedOrigins: "same-origin",
      },
    },
  });

  afterAll(() => {
    generated.cleanup();
  });

  it("passes every WebMCP conformance check in real Chromium", async () => {
    const results = await conform({
      webmcp: url("/"),
    });
    assertConforms(results, 9);
  }, 120_000);
});
