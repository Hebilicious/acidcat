import { readFileSync } from "node:fs";
import path from "node:path";

import { bundledWorkspacePackageNames, dependencies, npmPackages, objectArrayMember, parseObject, publishedDependencies, root } from "./npm-packages.ts";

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
  for (const member of publishedDependencies) {
    for (const [name, version] of Object.entries(dependencies(manifest, member, file))) {
      if (!version.startsWith("workspace:") || published.has(name)) continue;
      if (isPrivate(npmPackage.directory, name)) {
        problems.push(`${npmPackage.name} depends on ${name}, which is private: list it in devDependencies, so that the build bundles it`);
        continue;
      }
      problems.push(`${npmPackage.name} depends on ${name}, which npmPackages in scripts/npm-packages.ts does not list before it`);
    }
  }
  for (const [name, version] of Object.entries(dependencies(manifest, "devDependencies", file))) {
    if (!version.startsWith("workspace:") || !bundledWorkspacePackageNames.has(name) || linked.has(name)) continue;
    problems.push(
      `${npmPackage.name} bundles ${name}, which the npm group of linked-versions in release-please-config.json does not list: a change to ${name} alone would release no npm package`,
    );
  }
  if (manifest.bin === undefined && manifest.sideEffects !== false) {
    problems.push(`${npmPackage.name} has no "sideEffects": false in its package.json: a bundler then keeps the modules of each entry that the program does not use`);
  }
  published.add(npmPackage.name);
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
