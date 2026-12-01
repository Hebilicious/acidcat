import { readFileSync } from "node:fs";
import path from "node:path";
import type { Rolldown, UserConfig } from "tsdown";

import { dependencies, manifestPaths, parseObject, publishedDependencies, root, sharedDirectory, sharedPackage } from "./npm-packages.ts";

export function npmPackageConfig(): UserConfig {
  const manifest = parseObject(readFileSync("package.json", "utf8"), "package.json");
  const sources = (member: "exports" | "bin") => Object.values(manifestPaths(manifest, member, "package.json")).filter((path) => path.startsWith("./src/"));
  return {
    entry: [...sources("exports"), ...sources("bin")],
    format: "esm",
    platform: "node",
    dts: true,
    fixedExtension: false,
    deps: {
      neverBundle: true,
      alwaysBundle: [new RegExp(`^${sharedPackage}/`)],
      onlyImport: publishedDependencies.flatMap((member) => Object.keys(dependencies(manifest, member, "package.json"))),
    },
    plugins: [bundleOnlyOwnCode(process.cwd())],
  };
}

const isInside = (directory: string, file: string) => !path.relative(directory, file).startsWith("..");

const isJsonSchemaOfTheSpecification = (file: string) => isInside(path.join(root, "schemas"), file) && file.endsWith(".json");

function bundleOnlyOwnCode(packageDirectory: string): Rolldown.Plugin {
  const allowed = (file: string) =>
    isInside(packageDirectory, file) || isInside(path.join(root, sharedDirectory, "src"), file) || isJsonSchemaOfTheSpecification(file);
  return {
    name: "acid-cat:bundle-only-own-code",
    buildEnd() {
      const foreign = [...this.getModuleIds()]
        .map((id) => id.split("?")[0] ?? id)
        .filter((file) => path.isAbsolute(file) && isInside(root, file) && !file.split(path.sep).includes("node_modules") && !allowed(file));
      if (foreign.length > 0) this.error(`The build bundles files of another workspace package. It may bundle only the files of the package, the sources of ${sharedPackage} and the JSON Schemas of the specification in schemas/. Import another package by its name:\n${foreign.join("\n")}`);
    },
  };
}
