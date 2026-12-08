import assert from "node:assert/strict";
import { test } from "node:test";

import { checkMcpSkills } from "@acid-cat/cli";
import { z } from "zod";

import { catalogOf, defineApp, mcpHandler } from "../src/index.ts";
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
