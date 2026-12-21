import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkMcpSkills } from "@acid-cat/toolkit";
import { build } from "esbuild";

import { catalogOf, defineApp, defineSkill, mcpHandler } from "../src/index.ts";
import type { Skills } from "../src/index.ts";
import { serve } from "../src/node.ts";
import { skill } from "../src/skills.ts";

const SKILL_MD = "---\nname: guide\ndescription: How to use the tools.\n---\n# Guide\n";

const appWith = (skills: Skills | undefined, names: readonly string[] = ["guide"]) =>
  defineApp({ targets: { mcp: { surfaces: ["mcp"], ...(names.length === 0 ? {} : { options: { mcp: { skills: names } } }) } }, capabilities: [], skills });

const settings = { name: "skills", version: "0.0.0", context: undefined };

test("the MCP server fails to start when a skill of its target has no files", () => {
  assert.throws(() => mcpHandler(appWith(undefined), settings), /^TypeError: The skill guide of the target mcp: the application gives no files for it\.$/);
});

test("the MCP server of a target with no skill declares no skills, and passes the skill checks of acid-cat conform", async (t) => {
  const app = appWith({ guide: skill({ "SKILL.md": SKILL_MD }) }, []);
  await using served = await serve({ "/mcp": mcpHandler(app, settings) }, { port: 0 });
  const results = await checkMcpSkills(`${served.url}/mcp`, catalogOf(app), "mcp", { signal: t.signal });
  assert.deepEqual(results.filter((result) => !result.passed), []);
  assert.equal(results.length, 1);
});

test("defineSkill serves a pre-parsed skill and passes checkMcpSkills without bundling yaml", async (t) => {
  const preparsed = defineSkill(
    { "SKILL.md": "# Guide\nPlain markdown with pre-parsed frontmatter.\n", "notes.txt": "Call the tools." },
    { name: "guide", description: "How to use the tools.", license: "MIT" },
  );
  const app = appWith({ guide: preparsed });
  await using served = await serve({ "/mcp": mcpHandler(app, settings) }, { port: 0 });
  const results = await checkMcpSkills(`${served.url}/mcp`, catalogOf(app), "mcp", { signal: t.signal });
  assert.deepEqual(results.filter((result) => !result.passed), []);
  assert.ok(results.length > 1);

  assert.throws(
    () => mcpHandler(appWith({ guide: defineSkill({ "notes.txt": "no skill file" }, { name: "guide", description: "Missing." }) }), settings),
    /SKILL\.md/u,
  );
  assert.throws(
    () => mcpHandler(appWith({ guide: defineSkill({ "SKILL.md": "# Guide\n" }, { name: "other", description: "Wrong name." }) }), settings),
    /other/u,
  );
  assert.throws(
    () => mcpHandler(appWith({ guide: defineSkill({ "SKILL.md": "# Guide\n" }, { name: "guide", description: "Bad.", extra: Number.NaN }) }), settings),
    /JSON/u,
  );

  const packageRoot = fileURLToPath(new URL("../", import.meta.url));
  const bundled = await build({
    absWorkingDir: packageRoot,
    stdin: {
      contents: `import { defineApp, defineSkill, mcpHandler } from "./src/index.ts";
export const handler = mcpHandler(
  defineApp({
    targets: { mcp: { surfaces: ["mcp"], options: { mcp: { skills: ["guide"] } } } },
    capabilities: [],
    skills: { guide: defineSkill({ "SKILL.md": "# Guide\\n" }, { name: "guide", description: "Guide." }) },
  }),
  { name: "edge", version: "0.0.0", context: undefined },
);`,
      resolveDir: packageRoot,
      loader: "ts",
    },
    bundle: true,
    platform: "browser",
    format: "esm",
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  const inputs = Object.keys(bundled.metafile.inputs);
  assert.equal(inputs.some((input) => /(?:^|\/)node_modules\/yaml\//u.test(input)), false, `bundled yaml: ${inputs.join(", ")}`);
});
