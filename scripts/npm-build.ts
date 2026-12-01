import { readFileSync } from "node:fs";
import type { UserConfig } from "tsdown";

import { parseObject, sharedPackage, stringRecord } from "./npm-packages.ts";

const PUBLISHED_DEPENDENCIES = ["dependencies", "peerDependencies", "optionalDependencies"];

/** The tsdown config of the npm package in the current directory. Its entries are the sources of its `exports` and `bin`. */
export function npmPackageConfig(): UserConfig {
  const manifest = parseObject(readFileSync("package.json", "utf8"), "package.json");
  const record = (member: string) => (manifest[member] === undefined ? {} : typeof manifest[member] === "string" ? { ".": manifest[member] } : stringRecord(manifest[member], `package.json: ${member}`));
  const sources = (member: string) => Object.values(record(member)).filter((path) => path.startsWith("./src/"));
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
      onlyImport: PUBLISHED_DEPENDENCIES.flatMap((member) => Object.keys(record(member))),
    },
  };
}
