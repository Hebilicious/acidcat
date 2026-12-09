import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkMcpSkills } from "@acid-cat/cli";
import { build } from "esbuild";
import { z } from "zod";

import { catalogOf, defineApp, defineSkill, mcpHandler } from "../src/index.ts";
import type { Skills } from "../src/index.ts";
import { serve } from "../src/node.ts";
import { skill } from "../src/skills.ts";
import { readJson } from "./fixture.ts";

const SKILL_MD = "---\nname: guide\ndescription: How to use the tools.\n---\n# Guide\n";

const appWith = (skills: Skills | undefined, names: readonly string[] = ["guide"]) =>
  defineApp({ targets: { mcp: { surfaces: ["mcp"], ...(names.length === 0 ? {} : { options: { mcp: { skills: names } } }) } }, capabilities: [], skills });

const settings = { name: "skills", version: "0.0.0", context: undefined };

async function rpc(handler: (request: Request) => Promise<Response>, method: string, params: object = {}): Promise<unknown> {
  const uri = "uri" in params && typeof params.uri === "string" ? { "Mcp-Name": params.uri } : {};
  const response = await handler(
    new Request("https://skills.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": method, ...uri },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } }),
    }),
  );
  return (await readJson(response, z.object({ result: z.unknown() }))).result;
}

test("the MCP server fails to start when a skill of its target has no files", () => {
  assert.throws(() => mcpHandler(appWith(undefined), settings), /^TypeError: The skill guide of the target mcp: the application gives no files for it\.$/);
});

test("a change to a file of a skill changes its digest and what resources/read gives", async () => {
  const read = async (notes: string) => {
    const handler = mcpHandler(appWith({ guide: skill({ "SKILL.md": SKILL_MD, "notes.txt": notes }) }), settings);
    const listed = z.object({ skills: z.array(z.object({ resources: z.array(z.object({ uri: z.string(), digest: z.string() })) })) }).parse(await rpc(handler, "skills/list"));
    const digest = listed.skills[0]?.resources.find((resource) => resource.uri === "skill://guide/notes.txt")?.digest;
    const contents = z.object({ contents: z.array(z.object({ text: z.string() })) }).parse(await rpc(handler, "resources/read", { uri: "skill://guide/notes.txt" }));
    return { digest, text: contents.contents[0]?.text };
  };
  const before = await read("Call the tools in order.");
  const after = await read("Call the tools in any order.");
  assert.deepEqual([before.text, after.text], ["Call the tools in order.", "Call the tools in any order."]);
  assert.match(before.digest ?? "", /^sha256:[0-9a-f]{64}$/);
  assert.notEqual(before.digest, after.digest);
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

test("skills/get and resources/read without params.uri return -32602 with a clean message", async () => {
  const { mcpSkills } = await import("@acid-cat/shared-ts/skills");
  const app = appWith({ guide: defineSkill({ "SKILL.md": SKILL_MD }, { name: "guide", description: "How to use the tools." }) });
  const handler = mcpHandler(app, settings);
  const response = await handler(
    new Request("https://skills.example/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "skills/get" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "skills/get", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } }),
    }),
  );
  const body = await readJson(response, z.object({ error: z.object({ code: z.number(), message: z.string() }) }));
  assert.equal(body.error.code, -32602);
  assert.doesNotMatch(body.error.message, /\bundefined\b/u);
  assert.match(body.error.message, /uri/u);

  const served = mcpSkills("mcp", { surfaces: ["mcp"], options: { mcp: { skills: ["guide"] } } }, { guide: defineSkill({ "SKILL.md": SKILL_MD }, { name: "guide", description: "Guide." }) });
  assert.equal(served.ok, true);
  if (served.ok) {
    const readMissing = await served.value.answer("resources/read", {});
    assert.deepEqual(readMissing, { error: { code: -32602, message: body.error.message } });
  }
});
