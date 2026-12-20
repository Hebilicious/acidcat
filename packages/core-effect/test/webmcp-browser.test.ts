import assert from "node:assert/strict";
import { test } from "node:test";

import { conform, serve } from "@acid-cat/toolkit";
import { build } from "esbuild";

import { Http } from "../src/index.ts";
import { fixture, fixtureLayer } from "./fixture.ts";

async function bundlePage(entry: string): Promise<string> {
  const bundled = await build({
    entryPoints: [new URL(entry, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
  });
  const [output] = bundled.outputFiles;
  assert.ok(output !== undefined, "esbuild wrote no file.");
  return output.text;
}

async function runWebMcpConform(
  signal: AbortSignal,
  entry: string,
  extraRoutes: Record<string, (request: Request) => Promise<Response>> = {},
): Promise<void> {
  const script = await bundlePage(entry);
  const served = await serve({
    ...extraRoutes,
    "/page": async (request) =>
      new URL(request.url).pathname === "/page/fixture.js"
        ? new Response(script, { headers: { "Content-Type": "text/javascript" } })
        : new Response('<!doctype html><script type="module" src="/page/fixture.js"></script>', {
            headers: { "Content-Type": "text/html" },
          }),
  });
  try {
    const results = await conform({ signal, webmcp: `${served.url}/page` });
    const failed = results.filter((result) => !result.passed);
    assert.deepEqual(failed, [], failed.map((result) => `${result.surface}: ${result.name}: ${result.detail}`).join("\n"));
    assert.ok(results.length >= 9);
  } finally {
    await served.close();
  }
}

test("the Effect core passes acid-cat conform through WebMCP in Chromium", async (t) => {
  await runWebMcpConform(t.signal, "./fixture-page.ts");
});

test("an HTTP-forwarded Effect page passes acid-cat conform through WebMCP in Chromium", async (t) => {
  let api: ((request: Request) => Promise<Response>) | undefined;
  await runWebMcpConform(t.signal, "./fixture-page-forwarded.ts", {
    "/api": async (request) => {
      api ??= Http.toWebHandler(fixture, fixtureLayer, { allowedOrigins: [new URL(request.url).origin], target: "app", base: "/api" });
      return api(request);
    },
  });
});
