import { readFileSync } from "node:fs";
import path from "node:path";

import { isJsonObject, npmPackages, objectArrayMember, parseObject, root } from "./npm-packages.ts";

const PUBLISHED_DEPENDENCIES = ["dependencies", "optionalDependencies", "peerDependencies"] as const;

const isPrivate = (directory: string, name: string) => {
  const file = path.join(root, directory, "node_modules", name, "package.json");
  return parseObject(readFileSync(file, "utf-8"), file).private === true;
};

const releaseConfig = parseObject(readFileSync(path.join(root, "release-please-config.json"), "utf-8"), "release-please-config.json");
const npmGroup = objectArrayMember(releaseConfig, "plugins", "release-please-config.json").find(
  (plugin) => plugin.type === "linked-versions" && plugin.groupName === "npm",
);
const linked = new Set(Array.isArray(npmGroup?.components) ? npmGroup.components : []);

const problems: string[] = [];
const published = new Set<string>();
for (const npmPackage of npmPackages) {
  const file = path.join(npmPackage.directory, "package.json");
  const manifest = parseObject(readFileSync(path.join(root, file), "utf-8"), file);
  for (const member of PUBLISHED_DEPENDENCIES) {
    const dependencies = manifest[member];
    if (!isJsonObject(dependencies)) continue;
    for (const [name, version] of Object.entries(dependencies)) {
      if (typeof version !== "string" || !version.startsWith("workspace:") || published.has(name)) continue;
      if (isPrivate(npmPackage.directory, name)) {
        problems.push(`${npmPackage.name} depends on ${name}, which is private: list it in devDependencies, so that the build bundles it`);
        continue;
      }
      problems.push(`${npmPackage.name} depends on ${name}, which npmPackages in scripts/npm-packages.ts does not list before it`);
    }
  }
  const devDependencies = manifest.devDependencies;
  for (const [name, version] of Object.entries(isJsonObject(devDependencies) ? devDependencies : {})) {
    if (typeof version !== "string" || !version.startsWith("workspace:") || !isPrivate(npmPackage.directory, name) || linked.has(name)) continue;
    problems.push(
      `${npmPackage.name} bundles ${name}, which the npm group of linked-versions in release-please-config.json does not list: a change to ${name} alone would release no npm package`,
    );
  }
  published.add(npmPackage.name);
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
