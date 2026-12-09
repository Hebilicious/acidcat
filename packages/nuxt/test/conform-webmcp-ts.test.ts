import { fileURLToPath } from "node:url";

import { conform } from "@acid-cat/cli";
import { fetch as nuxtFetch, setup, url } from "@nuxt/test-utils/e2e";
import { afterAll, describe, expect, it } from "vite-plus/test";

import { assertConforms, createWebMcpConformCatalog } from "./conform-helpers.ts";

const generated = createWebMcpConformCatalog("core-ts");

describe("@acid-cat/nuxt with core-ts passes acid-cat conform through WebMCP in Chromium", async () => {
  await setup({
    rootDir: fileURLToPath(new URL("fixtures/conform-ts", import.meta.url)),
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
    const html = await (await nuxtFetch("/")).text();
    expect(html).toContain('webmcpTarget:"app"');
    const caps = await nuxtFetch("/api/capabilities");
    expect(caps.status).toBe(200);
    expect(await caps.text()).toContain("fixture.hidden");

    const results = await conform({
      webmcp: url("/"),
    });
    assertConforms(results, 9);
  }, 120_000);
});
