import { MCP_SKILL_FILE, MCP_SKILL_MESSAGES, mcpSkillFrontmatterText } from "@acid-cat/spec-ts";
import type { McpSkillEntry, Result } from "@acid-cat/spec-ts";
import { parseDocument } from "yaml";
import { filled } from "./cli-output.ts";
import { copySkillFiles, skillFileText, validateFrontmatter } from "./skills.ts";
import type { Skill, SkillFiles } from "./skills.ts";

export function skillOf(given: SkillFiles): Skill {
  const files = copySkillFiles(given);
  const content = Object.hasOwn(files, MCP_SKILL_FILE) ? files[MCP_SKILL_FILE] : undefined;
  if (content === undefined) return { files, frontmatter: { ok: false, error: MCP_SKILL_MESSAGES.noSkillFile } };
  const text = skillFileText(content);
  return { files, frontmatter: text === undefined ? { ok: false, error: MCP_SKILL_MESSAGES.noFrontmatter } : mcpSkillFrontmatter(text) };
}

export function mcpSkillFrontmatter(text: string): Result<McpSkillEntry["frontmatter"], string> {
  const failed = (error: string) => ({ ok: false, error }) as const;
  const yaml = mcpSkillFrontmatterText(text);
  if (yaml === undefined) return failed(MCP_SKILL_MESSAGES.noFrontmatter);
  const document = parseDocument(yaml, { version: "1.2", schema: "core" });
  const [error] = document.errors;
  if (error !== undefined) return failed(filled(MCP_SKILL_MESSAGES.badYaml, { error: error.message }));
  return validateFrontmatter(document.toJS());
}
