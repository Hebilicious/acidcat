import { readFileSync } from "node:fs";
import type { UserConfig } from "tsdown";

import { dependencies, manifestPaths, parseObject, publishedDependencies, sharedPackage } from "./npm-packages.ts";

export function npmPackageConfig(): UserConfig {
  const manifest = parseObject(readFileSync("package.json", "utf8"), "package.json");
  const sources = (member: "exports" | "bin") => Object.values(manifestPaths(manifest, member, "package.json")).filter((path) => path.startsWith("./src/"));
  return {
    entry: [...sources("exports"), ...sources("bin")],
    format: "esm",
    platform: "node",
    unbundle: true,
    dts: true,
    fixedExtension: false,
    deps: {
      neverBundle: true,
      alwaysBundle: [new RegExp(`^${sharedPackage}/`)],
      onlyImport: publishedDependencies.flatMap((member) => Object.keys(dependencies(manifest, member, "package.json"))),
    },
  };
}
