import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { fetch as nuxtFetch, setup, useTestContext } from "@nuxt/test-utils/e2e";
import { describe, expect, it } from "vite-plus/test";

const fixtureDir = fileURLToPath(new URL("fixtures/core-effect", import.meta.url));

describe("@acid-cat/nuxt with @acid-cat/core-effect", async () => {
  await setup({
    rootDir: fixtureDir,
    nuxtConfig: {
      future: { compatibilityVersion: 5 },
    },
  });

  it("generates target-scoped Effect declarations excluding MCP-only capabilities", () => {
    const buildDir = useTestContext().nuxt?.options.buildDir ?? path.join(fixtureDir, ".nuxt");
    const generated = readFileSync(path.join(buildDir, "acid-cat", "catalog.ts"), "utf-8");
    expect(generated).toContain("counterRead");
    expect(generated).toContain("counterIncrement");
    expect(generated).toContain("counterChanged");
    expect(generated).not.toContain("counter.mcp-only");
    expect(generated).not.toContain("counterMcpOnly");
  });

  it("SSR auto-runs readOnly Effect capability via in-process fetch with cookies and exposes useEffectSession", async () => {
    const response = await nuxtFetch("/", {
      headers: {
        cookie: "session=effect-cookie-9",
        origin: "https://external.example",
      },
    });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<p data-testid="read-status">value</p>');
    expect(html).toContain('<p data-testid="read-count">11</p>');
    expect(html).toContain('<p data-testid="read-cookie">session=effect-cookie-9</p>');
    expect(html).toContain('<p data-testid="increment-status">idle</p>');
    expect(html).toContain('<p data-testid="event-status">idle</p>');
    expect(html).toContain('<p data-testid="session-target">app</p>');
  });
});
