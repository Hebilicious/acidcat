import { fileURLToPath } from "node:url";
import { readPublishedPackages } from "../lib/packages.ts";
import type { PublishedPackage } from "../lib/packages.ts";

export declare const data: readonly PublishedPackage[];

/** Every package of the release configuration, with its released version and its description. */
export default {
  watch: [
    "../../../kazix.pkl",
    "../../../packages/README.md",
    "../../../packages/**/package.json",
    "../../../packages/**/Cargo.toml",
    "../../../packages/**/pyproject.toml",
    "../../../packages/catalog/pkl/version.txt",
    "../../../packages/**/CHANGELOG.md",
  ],
  load: (): Promise<PublishedPackage[]> => readPublishedPackages(fileURLToPath(new URL("../../..", import.meta.url))),
};
