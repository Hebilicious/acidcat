import { isJsonObject, MCP_SKILL_FILE, MCP_SKILL_MESSAGES, mcpSkillFrontmatterText } from "@acid-cat/spec-ts";
import type { McpSkillEntry, Result } from "@acid-cat/spec-ts";
import { parseDocument } from "yaml";
import { filled } from "./cli-output.ts";
import { skillFileText } from "./skills.ts";
import type { Skill, SkillFiles } from "./skills.ts";

export function skillOf(given: SkillFiles): Skill {
  const files = Object.fromEntries(Object.entries(given).map(([path, content]) => [path, typeof content === "string" ? content : new Uint8Array(content)]));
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
  const value: unknown = document.toJS();
  if (!isJsonObject(value) || !isJson(value)) return failed(MCP_SKILL_MESSAGES.notJsonMapping);
  const { name, description } = value;
  if (typeof name !== "string" || typeof description !== "string") return failed(MCP_SKILL_MESSAGES.noNameOrDescription);
  return { ok: true, value: { ...value, name, description } };
}

function isJson(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJson);
  return isJsonObject(value) && Object.getPrototypeOf(value) === Object.prototype && Object.values(value).every(isJson);
}
