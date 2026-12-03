import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { MCP_SKILL_NAME_MAX_LENGTH, MCP_SKILL_NAME_PATTERN } from "../src/facts.generated.ts";
import { isJsonObject, mcpSkillPathError } from "../src/index.ts";

test("the catalog schema gives a skill name the pattern and the maximum length of the model", () => {
  const schema: unknown = JSON.parse(readFileSync(new URL("../../../schemas/catalog.schema.json", import.meta.url), "utf8"));
  const name = ["$defs", "mcpOptions", "properties", "skills", "items"].reduce<unknown>((value, key) => (isJsonObject(value) ? value[key] : undefined), schema);
  assert.ok(isJsonObject(name));
  assert.deepEqual([name.pattern, name.minLength, name.maxLength], [MCP_SKILL_NAME_PATTERN, 1, MCP_SKILL_NAME_MAX_LENGTH]);
});

test("a path of a file of a skill has segments that are not empty, . or .., and have no backslash", () => {
  for (const path of ["SKILL.md", "references/guide.md", "a/b/c.bin", ".hidden"]) assert.equal(mcpSkillPathError(path), undefined, path);
  for (const path of ["", "/SKILL.md", "a//b", "a/", "./a", "a/../b", "a\\b"]) assert.notEqual(mcpSkillPathError(path), undefined, path);
});
