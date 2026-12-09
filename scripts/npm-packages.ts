import { execFileSync } from "node:child_process";
import path from "node:path";

export const root = path.resolve(import.meta.dirname, "..");

export type JsonObject = { readonly [key: string]: unknown };

export const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function parseObject(text: string, what: string): JsonObject {
  const value: unknown = JSON.parse(text);
  if (!isJsonObject(value)) throw new Error(`${what} is not a JSON object.`);
  return value;
}

export function objectMember(object: JsonObject, key: string, what: string): JsonObject {
  const value = object[key];
  if (!isJsonObject(value)) throw new Error(`${what}: "${key}" is not an object.`);
  return value;
}

export function stringMember(object: JsonObject, key: string, what: string): string {
  const value = object[key];
  if (typeof value !== "string") throw new Error(`${what}: "${key}" is not a string.`);
  return value;
}

export function objectArrayMember(object: JsonObject, key: string, what: string): JsonObject[] {
  const value = object[key];
  if (!Array.isArray(value) || !value.every(isJsonObject)) throw new Error(`${what}: "${key}" is not an array of objects.`);
  return value;
}

export function stringRecord(value: unknown, what: string): Record<string, string> {
  if (!isJsonObject(value)) throw new Error(`${what} is not an object.`);
  const record: Record<string, string> = {};
  for (const [key, member] of Object.entries(value)) {
    if (typeof member !== "string") throw new Error(`${what}: "${key}" is not a string.`);
    record[key] = member;
  }
  return record;
}

export function stringArrayRecord(text: string, what: string): Record<string, string[]> {
  const record: Record<string, string[]> = {};
  for (const [key, member] of Object.entries(parseObject(text, what))) {
    if (!Array.isArray(member) || !member.every((each) => typeof each === "string")) throw new Error(`${what}: "${key}" is not an array of strings.`);
    record[key] = member;
  }
  return record;
}

export function manifestPaths(manifest: JsonObject, member: "exports" | "bin", what: string): Record<string, string> {
  const value = manifest[member];
  if (value === undefined) return {};
  if (typeof value === "string") return { ".": value };
  if (!isJsonObject(value)) throw new Error(`${what}: ${member} is not an object.`);
  const record: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") {
      record[key] = entry;
      continue;
    }
    if (isJsonObject(entry)) {
      const target = typeof entry.default === "string" ? entry.default : typeof entry.import === "string" ? entry.import : undefined;
      if (target !== undefined) {
        record[key] = target;
        continue;
      }
    }
    throw new Error(`${what}: ${member}["${key}"] is not a string or export condition object.`);
  }
  return record;
}

export const publishedDependencies = ["dependencies", "peerDependencies", "optionalDependencies"] as const;

export function dependencies(manifest: JsonObject, member: (typeof publishedDependencies)[number] | "devDependencies", what: string): Record<string, string> {
  const value = manifest[member];
  return value === undefined ? {} : stringRecord(value, `${what}: ${member}`);
}

export interface NpmPackage {
  readonly name: string;
  readonly directory: string;
  readonly nuxtModule?: boolean;
}

export const npmPackages: readonly NpmPackage[] = [
  { name: "@acid-cat/spec-ts", directory: "packages/spec-ts" },
  { name: "@acid-cat/mcp-handshake", directory: "packages/mcp-handshake" },
  { name: "@acid-cat/catalog", directory: "packages/catalog/typescript" },
  { name: "@acid-cat/cli", directory: "packages/cli" },
  { name: "@acid-cat/core-effect", directory: "packages/core-effect" },
  { name: "@acid-cat/core-ts", directory: "packages/core-ts" },
  { name: "@acid-cat/nuxt", directory: "packages/nuxt", nuxtModule: true },
];

export const sharedPackage = "@acid-cat/shared-ts";
export const sharedDirectory = "packages/shared-ts";

export interface Packed {
  readonly name: string;
  readonly version: string;
  readonly tarball: string;
  readonly files: readonly string[];
}

/** pnpm applies `publishConfig` and replaces the `workspace:` and `catalog:` versions. */
export const pack = (npmPackage: NpmPackage, destination: string): Packed => {
  const output = execFileSync("pnpm", ["pack", "--json", "--pack-destination", destination], {
    cwd: path.join(root, npmPackage.directory),
    encoding: "utf-8",
  });
  const what = `The output of pnpm pack for ${npmPackage.name}`;
  const packed = parseObject(output, what);
  return {
    name: stringMember(packed, "name", what),
    version: stringMember(packed, "version", what),
    tarball: path.resolve(destination, path.basename(stringMember(packed, "filename", what))),
    files: objectArrayMember(packed, "files", what).map((file) => stringMember(file, "path", what)),
  };
};

