import {
  byCodePoint,
  isJsonObject,
  MCP_MISSING_URI,
  MCP_SKILL_FILE,
  MCP_SKILL_MAX_BYTES,
  MCP_SKILL_MAX_FILES,
  MCP_SKILL_MESSAGES,
  MCP_SKILLS_EXTENSION,
  mcpOptionsErrors,
  mcpResourceNotFound,
  mcpSkillMediaType,
  mcpSkillNotFound,
  mcpSkillPathError,
  mcpSkillUri,
  mcpTargetSkills,
} from "@acid-cat/spec-ts";
import type { JsonObject, McpSkillEntry, McpSkillResource, Result } from "@acid-cat/spec-ts";
import { filled } from "./cli-output.ts";

/** The files of a skill: each path, relative to the directory of the skill, with its bytes, or its text as UTF-8. */
export type SkillFiles = { readonly [path: string]: Uint8Array | string };

export type SkillFrontmatter = McpSkillEntry["frontmatter"];

export interface Skill {
  readonly files: SkillFiles;
  readonly frontmatter: Result<SkillFrontmatter, string>;
}

export type Skills = { readonly [name: string]: Skill };

export function isJsonValue(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isJsonObject(value) && Object.getPrototypeOf(value) === Object.prototype && Object.values(value).every(isJsonValue);
}

export function validateFrontmatter(value: unknown): Result<SkillFrontmatter, string> {
  if (!isJsonObject(value) || !isJsonValue(value)) return { ok: false, error: MCP_SKILL_MESSAGES.notJsonMapping };
  const { name, description } = value;
  if (typeof name !== "string" || typeof description !== "string") return { ok: false, error: MCP_SKILL_MESSAGES.noNameOrDescription };
  return { ok: true, value: { ...value, name, description } };
}

export function copySkillFiles(given: SkillFiles): SkillFiles {
  return Object.fromEntries(Object.entries(given).map(([path, content]) => [path, typeof content === "string" ? content : new Uint8Array(content)]));
}

/**
 * Make a skill from its files and pre-parsed frontmatter, with no YAML parser. Use in edge runtimes when the
 * frontmatter is parsed at build time.
 */
export function skillFromFrontmatter(given: SkillFiles, frontmatter: SkillFrontmatter): Skill {
  const files = copySkillFiles(given);
  if (!Object.hasOwn(files, MCP_SKILL_FILE)) return { files, frontmatter: { ok: false, error: MCP_SKILL_MESSAGES.noSkillFile } };
  return { files, frontmatter: validateFrontmatter(frontmatter) };
}

interface SkillFile {
  readonly path: string;
  readonly uri: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly text: string | undefined;
  readonly mimeType: string;
}

interface ServedSkill {
  readonly name: string;
  readonly uri: string;
  readonly frontmatter: McpSkillEntry["frontmatter"];
  readonly files: readonly SkillFile[];
}

export type McpSkillAnswer = { readonly result: JsonObject } | { readonly error: { readonly code: number; readonly message: string } };

export interface McpSkills {
  readonly capabilities: JsonObject;
  readonly answer: (method: string, params: JsonObject) => Promise<McpSkillAnswer> | undefined;
}

const INVALID_PARAMS = -32602;

const METHODS: ReadonlySet<string> = new Set(["skills/list", "skills/get", "resources/list", "resources/read"]);

export function mcpSkills(targetName: string, target: JsonObject | undefined, given: Skills | undefined): Result<McpSkills, string> {
  const errors = target === undefined ? [] : mcpOptionsErrors(targetName, target);
  if (errors.length > 0) return { ok: false, error: `The catalog breaks a rule of the MCP surface: ${errors.join("; ")}.` };
  const skills: ServedSkill[] = [];
  for (const name of mcpTargetSkills(target)) {
    const skill = servedSkill(name, given !== undefined && Object.hasOwn(given, name) ? given[name] : undefined);
    if (typeof skill === "string") return { ok: false, error: `The skill ${name} of the target ${targetName}: ${skill}.` };
    skills.push(skill);
  }
  return { ok: true, value: servedSkills(skills) };
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function textOf(bytes: Uint8Array): string | undefined {
  try {
    return utf8.decode(bytes);
  } catch {
    return undefined;
  }
}

const skillFileBytes = (content: Uint8Array | string): Uint8Array<ArrayBuffer> => (typeof content === "string" ? new TextEncoder().encode(content) : new Uint8Array(content));

export const skillFileText = (content: Uint8Array | string): string | undefined => (typeof content === "string" ? content : textOf(content));

function servedSkill(name: string, skill: Skill | undefined): ServedSkill | string {
  const given = skill?.files;
  const paths = Object.keys(given ?? {}).sort(byCodePoint);
  if (given === undefined || paths.length === 0) return MCP_SKILL_MESSAGES.noFiles;
  if (paths.length > MCP_SKILL_MAX_FILES) return filled(MCP_SKILL_MESSAGES.tooManyFiles, { count: String(paths.length), most: String(MCP_SKILL_MAX_FILES) });
  const files: SkillFile[] = [];
  let size = 0;
  for (const path of paths) {
    const pathError = mcpSkillPathError(path);
    if (pathError !== undefined) return pathError;
    const content = given[path];
    if (content === undefined) return `the file ${path} has no bytes`;
    const bytes = skillFileBytes(content);
    size += bytes.byteLength;
    const text = textOf(bytes);
    files.push({ path, uri: mcpSkillUri(name, path), bytes, text, mimeType: mcpSkillMediaType(path, text !== undefined) });
  }
  if (size > MCP_SKILL_MAX_BYTES) return filled(MCP_SKILL_MESSAGES.tooManyBytes, { size: String(size), most: String(MCP_SKILL_MAX_BYTES) });
  const skillMd = files.find((file) => file.path === MCP_SKILL_FILE);
  if (skillMd === undefined || skill === undefined) return MCP_SKILL_MESSAGES.noSkillFile;
  if (!skill.frontmatter.ok) return skill.frontmatter.error;
  const frontmatter = skill.frontmatter.value;
  if (frontmatter.name !== name) return filled(MCP_SKILL_MESSAGES.otherName, { name: JSON.stringify(frontmatter.name) });
  return { name, uri: skillMd.uri, frontmatter, files };
}

function servedSkills(skills: readonly ServedSkill[]): McpSkills {
  if (skills.length === 0) return { capabilities: {}, answer: () => undefined };
  const files = new Map(skills.flatMap((skill) => skill.files.map((file) => [file.uri, file] as const)));
  let entries: Promise<readonly McpSkillEntry[]> | undefined;
  const entriesOf = () => (entries ??= Promise.all(skills.map(entryOf)));
  const answers: { readonly [method: string]: (params: JsonObject) => Promise<McpSkillAnswer> } = {
    "skills/list": async () => ({ result: { skills: await entriesOf() } }),
    "skills/get": async ({ uri }) => {
      if (typeof uri !== "string") return { error: { code: INVALID_PARAMS, message: MCP_MISSING_URI } };
      const skill = (await entriesOf()).find((entry) => entry.uri === uri);
      return skill === undefined ? { error: { code: INVALID_PARAMS, message: mcpSkillNotFound(uri) } } : { result: { skill } };
    },
    "resources/list": async () => ({ result: { resources: skills.flatMap(resourcesOf) } }),
    "resources/read": async ({ uri }) => {
      if (typeof uri !== "string") return { error: { code: INVALID_PARAMS, message: MCP_MISSING_URI } };
      const file = files.get(uri);
      if (file === undefined) return { error: { code: INVALID_PARAMS, message: mcpResourceNotFound(uri) } };
      const content = file.text === undefined ? { blob: base64Of(file.bytes) } : { text: file.text };
      return { result: { contents: [{ uri: file.uri, mimeType: file.mimeType, ...content }] } };
    },
  };
  return {
    capabilities: { resources: {}, extensions: { [MCP_SKILLS_EXTENSION]: {} } },
    answer: (method, params) => (METHODS.has(method) ? answers[method]?.(params) : undefined),
  };
}

async function entryOf(skill: ServedSkill): Promise<McpSkillEntry> {
  const resources = await Promise.all(skill.files.map(async (file): Promise<McpSkillResource> => ({ uri: file.uri, digest: await digestOf(file.bytes), size: file.bytes.byteLength })));
  return { uri: skill.uri, frontmatter: skill.frontmatter, resources };
}

function resourcesOf(skill: ServedSkill): JsonObject[] {
  return skill.files.map((file) =>
    file.path === MCP_SKILL_FILE
      ? { uri: file.uri, name: skill.name, description: skill.frontmatter.description, mimeType: file.mimeType, size: file.bytes.byteLength }
      : { uri: file.uri, name: file.path, mimeType: file.mimeType, size: file.bytes.byteLength },
  );
}

async function digestOf(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `sha256:${Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

const BASE64_CHUNK = 0x8000;

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (let start = 0; start < bytes.length; start += BASE64_CHUNK) binary += String.fromCharCode(...bytes.subarray(start, start + BASE64_CHUNK));
  return btoa(binary);
}

export function mergeMcpCapabilities(...parts: readonly JsonObject[]): JsonObject {
  let merged: JsonObject = {};
  let extensions: JsonObject = {};
  for (const part of parts) {
    merged = { ...merged, ...part };
    if (isJsonObject(part["extensions"])) extensions = { ...extensions, ...part["extensions"] };
  }
  return Object.keys(extensions).length === 0 ? merged : { ...merged, extensions };
}
