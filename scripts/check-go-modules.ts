import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  checkGoModuleCompatibility,
  type GoModDocument,
  type GoModReplace,
  type GoModRequire,
  type ResolvedGoModule,
} from "./go-modules.ts";
import { isJsonObject, objectMember, parseObject, root, stringMember } from "./npm-packages.ts";

const REPO_MODULE_PREFIX = "github.com/Hebilicious/acidcat/";

const PUBLISHED_GO_MODULES = [
  "packages/catalog/go",
  "packages/core-go",
] as const;

function optionalStringMember(object: Readonly<Record<string, unknown>>, key: string, what: string): string | undefined {
  const value = object[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error(`${what}: "${key}" is not a string.`);
  return value;
}

function optionalObjectArrayMember(object: Readonly<Record<string, unknown>>, key: string, what: string): Readonly<Record<string, unknown>>[] {
  const value = object[key];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every(isJsonObject)) {
    throw new Error(`${what}: "${key}" is not an array of objects.`);
  }
  return value;
}

function readGoModDocument(moduleDir: string): GoModDocument {
  const output = execFileSync("go", ["-C", path.join(root, moduleDir), "mod", "edit", "-json"], {
    encoding: "utf-8",
  });
  const what = `go mod edit -json for ${moduleDir}`;
  const json = parseObject(output, what);
  const moduleObject = objectMember(json, "Module", what);
  const modulePath = stringMember(moduleObject, "Path", `${what}.Module`);
  const goVersion = stringMember(json, "Go", what);

  const requires: GoModRequire[] = optionalObjectArrayMember(json, "Require", what).map((entry, index) => ({
    path: stringMember(entry, "Path", `${what}.Require[${index}]`),
    version: stringMember(entry, "Version", `${what}.Require[${index}]`),
  }));

  const replaces: GoModReplace[] = optionalObjectArrayMember(json, "Replace", what).map((entry, index) => {
    const oldObj = objectMember(entry, "Old", `${what}.Replace[${index}]`);
    const newObj = objectMember(entry, "New", `${what}.Replace[${index}]`);
    const oldVersion = optionalStringMember(oldObj, "Version", `${what}.Replace[${index}].Old`);
    const newVersion = optionalStringMember(newObj, "Version", `${what}.Replace[${index}].New`);
    return {
      oldPath: stringMember(oldObj, "Path", `${what}.Replace[${index}].Old`),
      ...(oldVersion === undefined ? {} : { oldVersion }),
      newPath: stringMember(newObj, "Path", `${what}.Replace[${index}].New`),
      ...(newVersion === undefined ? {} : { newVersion }),
    };
  });

  return { modulePath, goVersion, requires, replaces };
}

function readResolvedModules(moduleDir: string): ResolvedGoModule[] {
  const output = execFileSync(
    "go",
    ["-C", path.join(root, moduleDir), "list", "-m", "-f", "{{.Path}}\t{{.Version}}\t{{.GoVersion}}\t{{if .Replace}}1{{end}}", "all"],
    { encoding: "utf-8" },
  );
  return output
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => {
      const [modPath = "", version = "", goVersion = "", replaced = ""] = line.split("\t");
      return {
        path: modPath,
        version,
        goVersion,
        replaced: replaced === "1",
      };
    });
}

function readTaggedGoMod(tag: string, filePath: string): string | undefined {
  try {
    return execFileSync("git", ["-C", root, "show", `${tag}:${filePath}`], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return undefined;
  }
}

function readLocalGoMod(moduleDir: string, relativeReplacePath: string): string | undefined {
  const target = path.resolve(root, moduleDir, relativeReplacePath, "go.mod");
  if (!existsSync(target)) return undefined;
  return readFileSync(target, "utf-8");
}

function readExternalModuleGoVersion(modulePath: string, version: string): string | undefined {
  try {
    return execFileSync("go", ["list", "-m", "-f", "{{.GoVersion}}", `${modulePath}@${version}`], {
      cwd: root,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return undefined;
  }
}

const problems: string[] = [];
for (const moduleDir of PUBLISHED_GO_MODULES) {
  const mod = readGoModDocument(moduleDir);
  const resolved = readResolvedModules(moduleDir);
  problems.push(
    ...checkGoModuleCompatibility(moduleDir, mod, resolved, {
      repoModulePrefix: REPO_MODULE_PREFIX,
      readTaggedGoMod,
      readLocalGoMod,
      readExternalModuleGoVersion,
    }),
  );
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
