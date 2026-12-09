import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { fetch as nuxtFetch, setup, useTestContext } from "@nuxt/test-utils/e2e";
import { describe, expect, it } from "vite-plus/test";

const playgroundDir = fileURLToPath(new URL("../playground", import.meta.url));

describe("@acid-cat/nuxt with @acid-cat/core-ts", async () => {
  await setup({
    rootDir: playgroundDir,
    nuxtConfig: {
      devtools: { enabled: false },
      future: { compatibilityVersion: 5 },
    },
  });

  it("generates target-scoped #acid-cat declarations excluding MCP-only capabilities", () => {
    const buildDir = useTestContext().nuxt?.options.buildDir ?? path.join(playgroundDir, ".nuxt");
    const generated = readFileSync(path.join(buildDir, "acid-cat", "catalog.ts"), "utf-8");
    expect(generated).toContain("counterRead");
    expect(generated).toContain("counterIncrement");
    expect(generated).toContain("counterChanged");
    expect(generated).not.toContain("counter.mcp-only");
    expect(generated).not.toContain("counterMcpOnly");
  });

  it("SSR auto-runs readOnly capabilities via in-process fetch with cookies and leaves writes and events idle", async () => {
    const response = await nuxtFetch("/", {
      headers: {
        cookie: "session=ssr-token-42",
        origin: "https://external-referrer.example",
      },
    });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<p data-testid="read-status">value</p>');
    expect(html).toContain('<p data-testid="read-count">7</p>');
    expect(html).toContain('<p data-testid="read-cookie">session=ssr-token-42</p>');
    expect(html).toContain('<p data-testid="increment-status">idle</p>');
    expect(html).toContain('<p data-testid="event-status">idle</p>');
    expect(html).toContain('<p data-testid="webmcp-phase">no-host</p>');
  });
});
