import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { MCP_SKILL_MAX_BYTES, MCP_SKILL_MAX_FILES, MCP_SKILLS_EXTENSION } from "@acid-cat/spec-ts";

import { mcpSkills, mergeMcpCapabilities } from "../src/skills.ts";
import type { McpSkills, SkillFiles, Skills } from "../src/skills.ts";

const target = { surfaces: ["mcp"], options: { mcp: { skills: ["guide"] } } };
const skillMd = "---\nname: guide\ndescription: How to use the tools.\nmetadata:\n  version: 1.0\n---\n# Guide\n";

function served(given: Skills | undefined, declared: object = target): McpSkills {
  const result = mcpSkills("mcp", { ...declared }, given);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function startupError(files: SkillFiles | undefined): string {
  const result = mcpSkills("mcp", target, files === undefined ? {} : { guide: files });
  assert.equal(result.ok, false);
  return result.ok ? "" : result.error;
}

const sha256 = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

test("a change to the given bytes after startup changes neither the digest nor what resources/read gives", async () => {
  const binary = new Uint8Array([0xff, 0x00]);
  const skills = served({ guide: { "SKILL.md": skillMd, "a.bin": binary } });
  binary[0] = 0x01;
  assert.deepEqual(await skills.answer("resources/read", { uri: "skill://guide/a.bin" }), { result: { contents: [{ uri: "skill://guide/a.bin", mimeType: "application/octet-stream", blob: "/wA=" }] } });
  assert.match(JSON.stringify(await skills.answer("skills/list", {})), new RegExp(`"uri":"skill://guide/a.bin","digest":"${sha256(new Uint8Array([0xff, 0x00]))}"`));
});

test("a target with no skill adds no capability and answers no method of skills", () => {
  const skills = served({ guide: { "SKILL.md": skillMd } }, { surfaces: ["mcp"] });
  assert.deepEqual(skills.capabilities, {});
  assert.equal(skills.answer("skills/list", {}), undefined);
});

test("the entries, the resources and the contents of the skills of the target", async () => {
  const binary = new Uint8Array([0xff, 0x00, 0x80]);
  const skills = served({ guide: { "SKILL.md": skillMd, "references/b.txt": "b", "a.bin": binary }, other: { "SKILL.md": "---\nname: other\ndescription: x\n---\n" } });
  assert.deepEqual(skills.capabilities, { resources: {}, extensions: { [MCP_SKILLS_EXTENSION]: {} } });
  const entry = {
    uri: "skill://guide/SKILL.md",
    frontmatter: { name: "guide", description: "How to use the tools.", metadata: { version: 1 } },
    resources: [
      { uri: "skill://guide/SKILL.md", digest: sha256(new TextEncoder().encode(skillMd)), size: skillMd.length },
      { uri: "skill://guide/a.bin", digest: sha256(binary), size: 3 },
      { uri: "skill://guide/references/b.txt", digest: sha256(new TextEncoder().encode("b")), size: 1 },
    ],
  };
  assert.deepEqual(await skills.answer("skills/list", {}), { result: { skills: [entry] } });
  assert.deepEqual(await skills.answer("skills/get", { uri: entry.uri }), { result: { skill: entry } });
  assert.deepEqual(await skills.answer("resources/list", {}), {
    result: {
      resources: [
        { uri: "skill://guide/SKILL.md", name: "guide", description: "How to use the tools.", mimeType: "text/markdown", size: skillMd.length },
        { uri: "skill://guide/a.bin", name: "a.bin", mimeType: "application/octet-stream", size: 3 },
        { uri: "skill://guide/references/b.txt", name: "references/b.txt", mimeType: "text/plain", size: 1 },
      ],
    },
  });
  assert.deepEqual(await skills.answer("resources/read", { uri: "skill://guide/a.bin" }), { result: { contents: [{ uri: "skill://guide/a.bin", mimeType: "application/octet-stream", blob: "/wCA" }] } });
  assert.deepEqual(await skills.answer("resources/read", { uri: "skill://guide/references/b.txt" }), { result: { contents: [{ uri: "skill://guide/references/b.txt", mimeType: "text/plain", text: "b" }] } });
  for (const uri of ["skill://other/SKILL.md", "skill://guide/references/b.txt", "skill://guide"]) {
    assert.deepEqual(await skills.answer("skills/get", { uri }), { error: { code: -32602, message: `No skill is served at ${uri}` } });
  }
  assert.deepEqual(await skills.answer("resources/read", { uri: "skill://other/SKILL.md" }), { error: { code: -32602, message: "Resource not found: skill://other/SKILL.md" } });
});

test("the server fails at startup when the files of a skill of the target break a rule", () => {
  assert.match(startupError(undefined), /^The skill guide of the target mcp: the application gives no files for it\.$/);
  assert.match(startupError({}), /gives no files/);
  assert.match(startupError({ "README.md": "x" }), /has no file SKILL\.md/);
  assert.match(startupError({ "SKILL.md": skillMd, "a/../b": "x" }), /the segment "\.\."/);
  assert.match(startupError({ "SKILL.md": "# Guide\n" }), /does not start with YAML frontmatter/);
  assert.match(startupError({ "SKILL.md": "---\nname: [\n---\n" }), /not valid YAML/);
  assert.match(startupError({ "SKILL.md": "---\nname: guide\nname: guide\ndescription: x\n---\n" }), /not valid YAML/);
  assert.match(startupError({ "SKILL.md": "---\n- guide\n---\n" }), /not a mapping/);
  assert.match(startupError({ "SKILL.md": "---\nname: guide\ndescription: x\nsize: .inf\n---\n" }), /not a mapping of JSON values/);
  assert.match(startupError({ "SKILL.md": "---\nname: guide\ndescription: 1\n---\n" }), /a string name and a string description/);
  assert.match(startupError({ "SKILL.md": "---\nname: other\ndescription: x\n---\n" }), /is "other", not the name of the skill/);
  const many = Object.fromEntries(Array.from({ length: MCP_SKILL_MAX_FILES }, (_, index) => [`f${index}`, "x"]));
  assert.match(startupError({ "SKILL.md": skillMd, ...many }), /513 files, more than 512/);
  assert.match(startupError({ "SKILL.md": skillMd, big: new Uint8Array(MCP_SKILL_MAX_BYTES) }), /more than 16777216/);
  const badCatalog = mcpSkills("mcp", { surfaces: ["cli"], options: { mcp: { skills: ["guide"] } } }, {});
  assert.equal(!badCatalog.ok && badCatalog.error.includes("has options.mcp, but not the surface mcp"), true);
});

test("the frontmatter is YAML 1.2 with the core schema", async () => {
  const skills = served({ guide: { "SKILL.md": "---\nname: guide\ndescription: x\nyes: yes\noctal: 010\nempty: ~\n---\n" } });
  const got = await skills.answer("skills/get", { uri: "skill://guide/SKILL.md" });
  const skill = got !== undefined && "result" in got ? got.result["skill"] : undefined;
  assert.deepEqual(skill !== null && typeof skill === "object" && "frontmatter" in skill ? skill.frontmatter : undefined, { name: "guide", description: "x", yes: "yes", octal: 10, empty: null });
});

test("the extensions of the capabilities merge", () => {
  assert.deepEqual(mergeMcpCapabilities({ tools: {} }, { extensions: { a: {} } }, { resources: {}, extensions: { b: {} } }), { tools: {}, extensions: { a: {}, b: {} }, resources: {} });
  assert.deepEqual(mergeMcpCapabilities({ tools: {} }, {}), { tools: {} });
});
