import {
  byCodePoint,
  isJsonObject,
  MCP_SKILL_MAX_BYTES,
  MCP_SKILL_MAX_FILES,
  MCP_SKILLS_EXTENSION,
  mcpOptionsErrors,
  mcpResourceNotFound,
  mcpSkillFrontmatterText,
  mcpSkillMediaType,
  mcpSkillNotFound,
  mcpSkillPathError,
  mcpSkillUri,
  mcpTargetSkills,
} from "@acid-cat/spec-ts";
import type { JsonObject, McpSkillEntry, McpSkillResource, Result } from "@acid-cat/spec-ts";
import { parseDocument } from "yaml";

/** The files of a skill: each path, relative to the directory of the skill, with its bytes, or its text as UTF-8. */
export type SkillFiles = { readonly [path: string]: Uint8Array | string };

export type Skills = { readonly [name: string]: SkillFiles };

interface SkillFile {
  readonly path: string;
  readonly uri: string;
  readonly bytes: Uint8Array;
  readonly text: string | undefined;
  readonly mimeType: string;
}

interface Skill {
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
  const skills: Skill[] = [];
  for (const name of mcpTargetSkills(target)) {
    const files = given !== undefined && Object.hasOwn(given, name) ? given[name] : undefined;
    const skill = readSkill(name, files);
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

function readSkill(name: string, given: SkillFiles | undefined): Skill | string {
  const paths = Object.keys(given ?? {}).sort(byCodePoint);
  if (given === undefined || paths.length === 0) return "the application gives no files for it";
  if (paths.length > MCP_SKILL_MAX_FILES) return `it has ${paths.length} files, more than ${MCP_SKILL_MAX_FILES}`;
  const files: SkillFile[] = [];
  let size = 0;
  for (const path of paths) {
    const pathError = mcpSkillPathError(path);
    if (pathError !== undefined) return pathError;
    const content = given[path];
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    if (bytes === undefined) return `the file ${path} has no bytes`;
    size += bytes.byteLength;
    const text = textOf(bytes);
    files.push({ path, uri: mcpSkillUri(name, path), bytes, text, mimeType: mcpSkillMediaType(path, text !== undefined) });
  }
  if (size > MCP_SKILL_MAX_BYTES) return `its files have ${size} bytes, more than ${MCP_SKILL_MAX_BYTES}`;
  const skillMd = files.find((file) => file.path === "SKILL.md");
  if (skillMd === undefined) return "it has no file SKILL.md";
  const frontmatter = frontmatterOf(skillMd.text);
  if (typeof frontmatter === "string") return frontmatter;
  if (frontmatter.name !== name) return `the name in the frontmatter of its SKILL.md is ${JSON.stringify(frontmatter.name)}, not the name of the skill`;
  return { name, uri: skillMd.uri, frontmatter, files };
}

function frontmatterOf(text: string | undefined): McpSkillEntry["frontmatter"] | string {
  const yaml = text === undefined ? undefined : mcpSkillFrontmatterText(text);
  if (yaml === undefined) return "its SKILL.md does not start with YAML frontmatter between two lines ---";
  const document = parseDocument(yaml, { version: "1.2", schema: "core" });
  const [error] = document.errors;
  if (error !== undefined) return `the frontmatter of its SKILL.md is not valid YAML: ${error.message}`;
  const value: unknown = document.toJS();
  if (!isJsonObject(value) || !isJson(value)) return "the frontmatter of its SKILL.md is not a mapping of JSON values";
  const { name, description } = value;
  if (typeof name !== "string" || typeof description !== "string") return "the frontmatter of its SKILL.md does not have a string name and a string description";
  return { ...value, name, description };
}

function isJson(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJson);
  return isJsonObject(value) && Object.getPrototypeOf(value) === Object.prototype && Object.values(value).every(isJson);
}

function servedSkills(skills: readonly Skill[]): McpSkills {
  if (skills.length === 0) return { capabilities: {}, answer: () => undefined };
  const files = new Map(skills.flatMap((skill) => skill.files.map((file) => [file.uri, file] as const)));
  let entries: Promise<readonly McpSkillEntry[]> | undefined;
  const entriesOf = () => (entries ??= Promise.all(skills.map(entryOf)));
  const answers: { readonly [method: string]: (params: JsonObject) => Promise<McpSkillAnswer> } = {
    "skills/list": async () => ({ result: { skills: await entriesOf() } }),
    "skills/get": async ({ uri }) => {
      const skill = (await entriesOf()).find((entry) => entry.uri === uri);
      return skill === undefined ? { error: { code: INVALID_PARAMS, message: mcpSkillNotFound(uriText(uri)) } } : { result: { skill } };
    },
    "resources/list": async () => ({ result: { resources: skills.flatMap(resourcesOf) } }),
    "resources/read": async ({ uri }) => {
      const file = typeof uri === "string" ? files.get(uri) : undefined;
      if (file === undefined) return { error: { code: INVALID_PARAMS, message: mcpResourceNotFound(uriText(uri)) } };
      const content = file.text === undefined ? { blob: base64Of(file.bytes) } : { text: file.text };
      return { result: { contents: [{ uri: file.uri, mimeType: file.mimeType, ...content }] } };
    },
  };
  return {
    capabilities: { resources: {}, extensions: { [MCP_SKILLS_EXTENSION]: {} } },
    answer: (method, params) => (METHODS.has(method) ? answers[method]?.(params) : undefined),
  };
}

const uriText = (uri: unknown): string => (typeof uri === "string" ? uri : String(JSON.stringify(uri)));

async function entryOf(skill: Skill): Promise<McpSkillEntry> {
  const resources = await Promise.all(skill.files.map(async (file): Promise<McpSkillResource> => ({ uri: file.uri, digest: await digestOf(file.bytes), size: file.bytes.byteLength })));
  return { uri: skill.uri, frontmatter: skill.frontmatter, resources };
}

function resourcesOf(skill: Skill): JsonObject[] {
  return skill.files.map((file) =>
    file.path === "SKILL.md"
      ? { uri: file.uri, name: skill.name, description: skill.frontmatter.description, mimeType: file.mimeType, size: file.bytes.byteLength }
      : { uri: file.uri, name: file.path, mimeType: file.mimeType, size: file.bytes.byteLength },
  );
}

async function digestOf(bytes: Uint8Array): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes)));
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
