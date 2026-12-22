import { readFileSync } from "node:fs";
import path from "node:path";
import type { Rolldown, UserConfig } from "tsdown";

import { bundledWorkspacePackages, dependencies, manifestPaths, parseObject, publishedDependencies, root } from "./npm-packages.ts";

export function npmPackageConfig({ mainEntryInOneFile = false } = {}): UserConfig {
  const manifest = parseObject(readFileSync("package.json", "utf8"), "package.json");
  const sources = (member: "exports" | "bin") => Object.values(manifestPaths(manifest, member, "package.json")).filter((path) => path.startsWith("./src/"));
  const main = manifestPaths(manifest, "exports", "package.json")["."];
  return {
    entry: [...sources("exports"), ...sources("bin")],
    format: "esm",
    platform: "node",
    dts: true,
    ...(mainEntryInOneFile && main !== undefined ? { outputOptions: { codeSplitting: { groups: [mainEntryGroup(path.resolve(main))] } } } : {}),
    fixedExtension: false,
    deps: {
      neverBundle: true,
      alwaysBundle: bundledWorkspacePackages.map(({ name }) => new RegExp(`^${name}(?:/|$)`)),
      onlyImport: publishedDependencies.flatMap((member) => Object.keys(dependencies(manifest, member, "package.json"))),
    },
    plugins: [bundleOnlyOwnCode(process.cwd())],
  };
}

/**
 * Node resolves each import of each file again, so an entry that is split over many chunks starts slowly. This group
 * puts the modules of the main entry in one chunk. Modules that only another entry imports stay out of it, with the
 * optional peer dependencies that they import. Do not use it for a package with small entries for browsers: an entry
 * that shares one module with the main entry then loads all of it.
 */
function mainEntryGroup(main: string): Rolldown.CodeSplittingGroup {
  let modules: Set<string> | undefined;
  return {
    name(id, context) {
      if (modules === undefined) {
        modules = new Set([main]);
        for (const module of modules) for (const imported of context.getModuleInfo(module)?.importedIds ?? []) modules.add(imported);
      }
      return modules.has(id) ? "main" : null;
    },
  };
}

const isInside = (directory: string, file: string) => !path.relative(directory, file).startsWith("..");

const isJsonSchemaOfTheSpecification = (file: string) => isInside(path.join(root, "schemas"), file) && file.endsWith(".json");

function bundleOnlyOwnCode(packageDirectory: string): Rolldown.Plugin {
  const allowed = (file: string) =>
    isInside(packageDirectory, file)
    || bundledWorkspacePackages.some(({ directory }) => isInside(path.join(root, directory, "src"), file))
    || isJsonSchemaOfTheSpecification(file);
  return {
    name: "acid-cat:bundle-only-own-code",
    buildEnd() {
      const foreign = [...this.getModuleIds()]
        .map((id) => id.split("?")[0] ?? id)
        .filter((file) => path.isAbsolute(file) && isInside(root, file) && !file.split(path.sep).includes("node_modules") && !allowed(file));
      const allowedNames = bundledWorkspacePackages.map(({ name }) => name).join(", ");
      if (foreign.length > 0) this.error(`The build bundles files of another workspace package. It may bundle only the files of the package, the sources of ${allowedNames} and the JSON Schemas of the specification in schemas/. Import another package by its name:\n${foreign.join("\n")}`);
    },
  };
}
