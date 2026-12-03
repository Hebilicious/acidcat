import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { MCP_SKILL_NAME_MAX_LENGTH, MCP_SKILL_NAME_PATTERN } from "../src/facts.generated.ts";
import { isJsonObject, isMcpSkillName, mcpOptionsErrors, mcpResourceNotFound, mcpSkillFrontmatterText, mcpSkillMediaType, mcpSkillPathError, mcpSkillUri, mcpTargetSkills } from "../src/index.ts";

test("a skill name has 1 to 64 characters: lowercase letters and digits, with single hyphens between them", () => {
  for (const name of ["a", "aircon", "pdf-processing", "a1-b2", "x".repeat(64)]) assert.equal(isMcpSkillName(name), true, name);
  for (const name of ["", "-a", "a-", "a--b", "Aircon", "a_b", "a.b", "x".repeat(65), 1]) assert.equal(isMcpSkillName(name), false, String(name));
});

test("the catalog schema gives a skill name the pattern and the maximum length of the model", () => {
  const schema: unknown = JSON.parse(readFileSync(new URL("../../../schemas/catalog.schema.json", import.meta.url), "utf8"));
  const name = ["$defs", "mcpOptions", "properties", "skills", "items"].reduce<unknown>((value, key) => (isJsonObject(value) ? value[key] : undefined), schema);
  assert.ok(isJsonObject(name));
  assert.deepEqual([name.pattern, name.minLength, name.maxLength], [MCP_SKILL_NAME_PATTERN, 1, MCP_SKILL_NAME_MAX_LENGTH]);
});

test("options.mcp needs the surface mcp, and names each skill one time with a valid name", () => {
  assert.deepEqual(mcpOptionsErrors("cli", { surfaces: ["cli"] }), []);
  assert.deepEqual(mcpOptionsErrors("mcp", { surfaces: ["mcp"], options: { mcp: { skills: ["guide", "other"] } } }), []);
  assert.deepEqual(mcpOptionsErrors("cli", { surfaces: ["cli"], options: { mcp: {} } }), ["target cli: has options.mcp, but not the surface mcp"]);
  assert.deepEqual(mcpOptionsErrors("mcp", { surfaces: ["mcp"], options: { mcp: { skills: ["guide", "Guide", "guide"] } } }), [
    'target mcp: the skill name "Guide" must have 1 to 64 characters, with the letters a-z, the digits 0-9 and single hyphens between them',
    "target mcp: the skill guide is in options.mcp.skills two times",
  ]);
  assert.deepEqual(mcpTargetSkills({ surfaces: ["mcp"], options: { mcp: { skills: ["b", "a"] } } }), ["b", "a"]);
  assert.deepEqual(mcpTargetSkills({ surfaces: ["mcp"] }), []);
});

test("a path of a file of a skill has segments that are not empty, . or .., and have no backslash", () => {
  for (const path of ["SKILL.md", "references/guide.md", "a/b/c.bin", ".hidden"]) assert.equal(mcpSkillPathError(path), undefined, path);
  for (const path of ["", "/SKILL.md", "a//b", "a/", "./a", "a/../b", "a\\b"]) assert.notEqual(mcpSkillPathError(path), undefined, path);
});

test("the URI, the media type and the frontmatter of the files of a skill", () => {
  assert.equal(mcpSkillUri("guide"), "skill://guide/SKILL.md");
  assert.equal(mcpSkillUri("guide", "references/a.md"), "skill://guide/references/a.md");
  assert.equal(mcpSkillMediaType("SKILL.md", true), "text/markdown");
  assert.equal(mcpSkillMediaType("notes.txt", true), "text/plain");
  assert.equal(mcpSkillMediaType("logo.bin", false), "application/octet-stream");
  assert.equal(mcpSkillFrontmatterText("---\nname: a\n---\n# A\n"), "name: a\n");
  assert.equal(mcpSkillFrontmatterText("---\r\nname: a\r\n---\r\n"), "name: a\r\n");
  assert.equal(mcpSkillFrontmatterText("# A\n---\nname: a\n---\n"), undefined);
  assert.equal(mcpSkillFrontmatterText("---\nname: a\n"), undefined);
  assert.equal(mcpResourceNotFound("skill://x/$&"), "Resource not found: skill://x/$&");
});
