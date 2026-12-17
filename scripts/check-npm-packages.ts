import { readFileSync } from "node:fs";
import path from "node:path";

import { loadConfig } from "@kazix/core/node";

import { bundledWorkspacePackageNames, dependencies, npmPackages, parseObject, publishedDependencies, root } from "./npm-packages.ts";

const isPrivate = (directory: string, name: string) => {
  const file = path.join(root, directory, "node_modules", name, "package.json");
  return parseObject(readFileSync(file, "utf-8"), file).private === true;
};

const npmGroup = loadConfig(root).groups["npm"];
if (npmGroup === undefined) throw new Error('kazix.pkl has no groups["npm"].');
const linked = new Set(npmGroup.packages);

const problems: string[] = [];
const published = new Set<string>();
for (const npmPackage of npmPackages) {
  if (!linked.has(npmPackage.name)) {
    problems.push(`${npmPackage.name} is not listed in groups["npm"].packages of kazix.pkl`);
  }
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
      `${npmPackage.name} bundles ${name}, which groups["npm"].packages in kazix.pkl does not list: a change to ${name} alone would release no npm package`,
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
