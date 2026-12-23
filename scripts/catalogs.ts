import { globSync, readFileSync } from "node:fs";
import path from "node:path";

export const root = path.resolve(import.meta.dirname, "..");

export const GENERATED_DIRECTORIES = ["**/node_modules/**", ".worktrees/**", ".moon/**", "**/target/**", "**/dist/**", "**/.out/**", "**/.blood/**"];
const REJECTED_TEST_INPUTS = ["**/rejected/**"];
const NON_CATALOG_PKL = ["kazix.pkl"];
const ignored = [...GENERATED_DIRECTORIES, ...REJECTED_TEST_INPUTS, ...NON_CATALOG_PKL];

export const pklSources = (): string[] =>
  globSync("**/*.pkl", { cwd: root, exclude: ignored })
    .filter((file) => /^amends\s/m.test(readFileSync(path.join(root, file), "utf-8")))
    .sort();

const RENDERED_PATHS: Readonly<Record<string, string>> = {
  "examples/aircon/catalog/aircon.pkl": "examples/aircon/acidcatgen/aircon.acidcat.json",
};

export const renderedPath = (source: string): string =>
  RENDERED_PATHS[source] ?? path.posix.join(path.posix.dirname(source), "acidcatgen", `${path.posix.basename(source, ".pkl")}.acidcat.json`);

export const catalogFiles = (): string[] => globSync("**/*.acidcat.json", { cwd: root, exclude: ignored }).sort();
