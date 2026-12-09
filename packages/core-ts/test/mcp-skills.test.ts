import assert from "node:assert/strict";
import { test } from "node:test";

import { checkMcpSkills } from "@acid-cat/cli";

import { catalogOf, defineApp, mcpHandler } from "../src/index.ts";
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
