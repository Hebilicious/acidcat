import { createHash } from "node:crypto";

import { byCodePoint, MCP_HEADER_MISMATCH, MCP_MISSING_URI, MCP_SKILL_FILE, MCP_SKILLS_EXTENSION, mcpResourceNotFound, mcpSkillMediaType, mcpSkillUri, mcpTargetSkills } from "@acid-cat/spec-ts";
import type { CatalogDocument } from "@acid-cat/spec-ts";

import { isArrayOf, isObject, memberOf, readJson } from "../json.ts";
import type { JsonObject } from "../json.ts";
import { Checks, DEADLINE, expect, expectEqual } from "./check.ts";
import type { Check } from "./check.ts";
import { EVENTS_REVISION, httpChannel, META } from "./mcp.ts";
import type { Channel } from "./mcp.ts";

const RULE = "spec/surfaces/mcp.md#methods";
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

export interface McpSkillsOptions {
  /** The time, in milliseconds, that each check has to settle. The default is `DEADLINE`, 30 seconds. */
  readonly deadline?: number | undefined;
  /** When it aborts, each check that runs stops, and no other check starts. */
  readonly signal?: AbortSignal | undefined;
}

/**
 * Check the skills that an MCP server through HTTP serves for a target of a catalog (spec/surfaces/mcp.md#skills):
 * `server/discover`, `skills/list`, `skills/get`, `resources/list` and `resources/read`. The digest and the size of each
 * file must agree with the bytes that `resources/read` gives. A skill that another target of the catalog names gets the
 * same answer as a skill that does not exist.
 */
export async function checkMcpSkills(url: string, catalog: CatalogDocument, target: string, options: McpSkillsOptions = {}): Promise<readonly Check[]> {
  const checks = new Checks("mcp skills", options.deadline ?? DEADLINE, options.signal);
  await checkSkills(checks, httpChannel(url), catalog, target);
  if (mcpTargetSkills(catalog.targets[target]).length > 0) await checkNameHeader(checks, url, catalog, target);
  return checks.results;
}

interface Entry {
  readonly uri: string;
  readonly frontmatter: JsonObject;
  readonly resources: readonly Resource[];
}

interface Resource {
  readonly uri: string;
  readonly digest: string;
  readonly size: number;
}

const isResource = (value: unknown): value is Resource =>
  isObject(value) && typeof value.uri === "string" && typeof value.digest === "string" && typeof value.size === "number";

const isEntry = (value: unknown): value is Entry =>
  isObject(value) && typeof value.uri === "string" && isObject(value.frontmatter) && isArrayOf(value.resources, isResource);

const sha256 = (bytes: Uint8Array): string => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

function unknownSkillOf(catalog: CatalogDocument): string {
  const named = new Set(Object.values(catalog.targets).flatMap((each) => mcpTargetSkills(each)));
  let unknown = "no-such-skill";
  while (named.has(unknown)) unknown = `${unknown}-x`;
  return unknown;
}

export async function checkSkills(checks: Checks, channel: Channel, catalog: CatalogDocument, target: string, transport: "http" | "stdio" = "http"): Promise<void> {
  const names = mcpTargetSkills(catalog.targets[target]);
  const others = Object.entries(catalog.targets)
    .filter(([name]) => name !== target)
    .flatMap(([, other]) => mcpTargetSkills(other))
    .filter((name) => !names.includes(name));
  const answer = async (method: string, params: JsonObject, signal: AbortSignal) => {
    const message = await channel.request(method, params, signal);
    const result = memberOf(message, "result");
    const error = memberOf(message, "error");
    expect(isObject(result) || isObject(error), `${method} must give a result or an error, got ${JSON.stringify(message)}`);
    return { result: isObject(result) ? result : undefined, error: isObject(error) ? error : undefined };
  };
  const resultOf = async (method: string, params: JsonObject, signal: AbortSignal) => {
    const { result, error } = await answer(method, params, signal);
    if (result === undefined) throw new Error(`${method} ${JSON.stringify(params)} must give a result, got the error ${JSON.stringify(error)}`);
    expectEqual([result.resultType, result.ttlMs, result.cacheScope], ["complete", 0, "private"], `the resultType, ttlMs and cacheScope of ${method}`);
    return result;
  };
  const errorOf = async (method: string, params: JsonObject, signal: AbortSignal) => {
    const { error, result } = await answer(method, params, signal);
    if (error === undefined) throw new Error(`${method} ${JSON.stringify(params)} must give an error, got ${JSON.stringify(result)}`);
    return { code: error.code, message: error.message };
  };

  await checks.run(
    names.length > 0 ? `server/discover declares resources and the extension ${MCP_SKILLS_EXTENSION}` : `server/discover declares neither resources nor the extension ${MCP_SKILLS_EXTENSION}, and skills/list is not a method`,
    RULE,
    async (signal) => {
      const capabilities = memberOf(await resultOf("server/discover", {}, signal), "capabilities");
      const declared = [memberOf(capabilities, "resources"), memberOf(memberOf(capabilities, "extensions"), MCP_SKILLS_EXTENSION)];
      if (names.length > 0) expect(declared.every(isObject), `the capabilities must have resources and the extension ${MCP_SKILLS_EXTENSION}, got ${JSON.stringify(capabilities)}`);
      else {
        expectEqual(declared, [undefined, undefined], `the resources and the extension ${MCP_SKILLS_EXTENSION} of the capabilities`);
        expectEqual((await errorOf("skills/list", {}, signal)).code, METHOD_NOT_FOUND, "the JSON-RPC error code of skills/list");
      }
    },
  );
  if (names.length === 0) return;

  let entries: readonly Entry[] = [];
  const mimeTypes = new Map<string, unknown>();
  await checks.run("skills/list gives each skill of the target, in the order of the catalog, with its frontmatter", RULE, async (signal) => {
    const result = await resultOf("skills/list", {}, signal);
    expect(!("nextCursor" in result), "the result of skills/list must have no nextCursor");
    const skills = result.skills;
    if (!isArrayOf(skills, isEntry)) throw new Error(`skills/list must give a list of skill entries, got ${JSON.stringify(result)}`);
    expectEqual(skills.map((entry) => entry.uri), names.map((name) => mcpSkillUri(name)), "the URIs of the skills");
    for (const [index, entry] of skills.entries()) {
      expectEqual(entry.frontmatter.name, names[index], `the name in the frontmatter of ${entry.uri}`);
      expect(typeof entry.frontmatter.description === "string", `the frontmatter of ${entry.uri} must have a string description`);
      const directory = mcpSkillUri(String(names[index]), "");
      expect(entry.resources.every((resource) => resource.uri.startsWith(directory)), `each file of ${entry.uri} must have a URI that starts with ${directory}`);
      const paths = entry.resources.map((resource) => resource.uri.slice(directory.length));
      expectEqual(paths, [...paths].sort(byCodePoint), `the paths of the files of ${entry.uri}, in code point order`);
      expect(paths.includes(MCP_SKILL_FILE), `the files of ${entry.uri} must have ${MCP_SKILL_FILE}`);
    }
    entries = skills;
  });

  await checks.run("the size and the digest of each file agree with the bytes that resources/read gives", RULE, async (signal) => {
    expect(entries.length > 0, "skills/list gave no skills");
    for (const entry of entries) {
      for (const resource of entry.resources) {
        const contents = (await resultOf("resources/read", { uri: resource.uri }, signal)).contents;
        const content = isArrayOf(contents, isObject) && contents.length === 1 ? contents[0] : undefined;
        expect(content !== undefined, `resources/read of ${resource.uri} must give one object in contents, got ${JSON.stringify(contents)}`);
        expectEqual(content.uri, resource.uri, `the uri of the content of ${resource.uri}`);
        const bytes = bytesOf(content, resource.uri);
        expectEqual(content.mimeType, mcpSkillMediaType(resource.uri, typeof content.text === "string"), `the mimeType of ${resource.uri}`);
        expectEqual(resource.size, bytes.byteLength, `the size of ${resource.uri}`);
        expectEqual(resource.digest, sha256(bytes), `the digest of ${resource.uri}`);
        mimeTypes.set(resource.uri, content.mimeType);
      }
    }
  });

  await checks.run("skills/get gives the entry that skills/list gives", RULE, async (signal) => {
    expect(entries.length > 0, "skills/list gave no skills");
    for (const entry of entries) expectEqual((await resultOf("skills/get", { uri: entry.uri }, signal)).skill, entry, `the skill of skills/get ${entry.uri}`);
  });

  await checks.run("resources/list gives each file of each skill, with its name, its media type and its size", RULE, async (signal) => {
    expect(mimeTypes.size > 0, "resources/read gave no files");
    const result = await resultOf("resources/list", {}, signal);
    expect(!("nextCursor" in result), "the result of resources/list must have no nextCursor");
    const expected = entries.flatMap((entry) => {
      const name = String(entry.frontmatter.name);
      return entry.resources.map((resource) => {
        const path = resource.uri.slice(mcpSkillUri(name, "").length);
        const mimeType = mimeTypes.get(resource.uri);
        return path === MCP_SKILL_FILE
          ? { uri: resource.uri, name, description: entry.frontmatter.description, mimeType, size: resource.size }
          : { uri: resource.uri, name: path, mimeType, size: resource.size };
      });
    });
    const resources = result.resources;
    expect(isArrayOf(resources, isObject), `resources/list must give a list of resources, got ${JSON.stringify(result)}`);
    expectEqual(resources.map(sortedKeys), expected.map(sortedKeys), "the resources");
  });

  await checks.run(
    others.length > 0 ? "a skill of another target is not served, and gets the answer of a skill that does not exist" : "a skill that does not exist gets the error -32602",
    `spec/surfaces/mcp.md#skills-of-a-target`,
    async (signal) => {
      const unknown = mcpSkillUri(unknownSkillOf(catalog));
      const read = await errorOf("resources/read", { uri: unknown }, signal);
      expectEqual(read, { code: INVALID_PARAMS, message: mcpResourceNotFound(unknown) }, `the error of resources/read ${unknown}`);
      const get = await errorOf("skills/get", { uri: unknown }, signal);
      expectEqual(get.code, INVALID_PARAMS, `the error code of skills/get ${unknown}`);
      for (const other of others) {
        const uri = mcpSkillUri(other);
        expect(!entries.some((entry) => entry.uri === uri), `skills/list must not give ${uri}`);
        const withOther = (error: { readonly code: unknown; readonly message: unknown }) => ({ code: error.code, message: typeof error.message === "string" ? error.message.replaceAll(unknown, uri) : error.message });
        expectEqual(await errorOf("resources/read", { uri }, signal), withOther(read), `the error of resources/read ${uri}`);
        expectEqual(await errorOf("skills/get", { uri }, signal), withOther(get), `the error of skills/get ${uri}`);
      }
      expectEqual(await errorOf("skills/get", {}, signal), { code: INVALID_PARAMS, message: MCP_MISSING_URI }, "the error of skills/get without uri");
      if (transport === "stdio") {
        expectEqual(await errorOf("resources/read", {}, signal), { code: INVALID_PARAMS, message: MCP_MISSING_URI }, "the error of resources/read without uri");
      }
    },
  );
}

function bytesOf(content: JsonObject, uri: string): Uint8Array {
  if (typeof content.text === "string") return new TextEncoder().encode(content.text);
  const blob = content.blob;
  expect(typeof blob === "string", `the content of ${uri} must have text or blob`);
  const bytes = Buffer.from(blob, "base64");
  expectEqual(bytes.toString("base64"), blob, `the blob of ${uri}, in base64`);
  return new Uint8Array(bytes);
}

const sortedKeys = (value: JsonObject): JsonObject => Object.fromEntries(Object.entries(value).sort(([a], [b]) => byCodePoint(a, b)));

async function checkNameHeader(checks: Checks, url: string, catalog: CatalogDocument, target: string): Promise<void> {
  const [name] = mcpTargetSkills(catalog.targets[target]);
  if (name === undefined) return;
  await checks.run("resources/read with an Mcp-Name header that is not params.uri gets 400 and HeaderMismatch", "spec/surfaces/mcp.md#headers", async (signal) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": EVENTS_REVISION, "Mcp-Method": "resources/read", "Mcp-Name": mcpSkillUri(unknownSkillOf(catalog)) },
      body: JSON.stringify({ jsonrpc: "2.0", id: "conform-skill-header", method: "resources/read", params: { uri: mcpSkillUri(name), _meta: META } }),
      signal,
    });
    expectEqual(response.status, 400, "the status");
    expectEqual(memberOf(memberOf(await readJson(response), "error"), "code"), MCP_HEADER_MISMATCH, "the JSON-RPC error code");
  });
}
