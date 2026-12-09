import { readFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";

import { isJsonObject, npmPackages, objectMember, parseObject, root, stringMember } from "./npm-packages.ts";

const NODE_ONLY_PACKAGES: ReadonlySet<string> = new Set(["ws"]);
const SKILL_PACKAGES: ReadonlySet<string> = new Set(["yaml"]);
const SKILL_ENTRIES: ReadonlySet<string> = new Set(["./skills", "./Skill"]);

const isNodeEntry = (entry: string, nuxtModule: boolean) =>
  entry === "./node" || /^\.\/Node[A-Z]/.test(entry) || (nuxtModule && (entry === "." || entry === "./server"));

const packageOf = (input: string): string | undefined => input.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\/(?!.*node_modules\/)/)?.[1];

const errorsOf = (error: unknown): readonly string[] => {
  if (!isJsonObject(error) || !Array.isArray(error.errors)) throw error;
  return error.errors.map((each: unknown) => (isJsonObject(each) && typeof each.text === "string" ? each.text : String(each)));
};

async function problemsOf(directory: string, entry: string, file: string, nuxtModule: boolean): Promise<readonly string[]> {
  try {
    const result = await build({
      absWorkingDir: directory,
      entryPoints: [file],
      bundle: true,
      platform: "browser",
      format: "esm",
      write: false,
      metafile: true,
      logLevel: "silent",
      ...(nuxtModule ? { external: ["#app", "#acid-cat", "#acid-cat/*", "nuxt/app", "nuxt/server", "vue"] } : {}),
    });
    const packages = new Set(Object.keys(result.metafile.inputs).flatMap((input) => packageOf(input) ?? []));
    return [...packages].flatMap((name) => {
      if (NODE_ONLY_PACKAGES.has(name)) return [`bundles ${name}, which runs only in Node.js`];
      if (SKILL_PACKAGES.has(name) && !SKILL_ENTRIES.has(entry)) return [`bundles ${name}, which only the Node.js entries and the skill entries (${[...SKILL_ENTRIES].join(", ")}) may bundle`];
      return [];
    });
  } catch (error) {
    return errorsOf(error).map((text) => `does not bundle for the browser: ${text}`);
  }
}

const problems: string[] = [];
for (const npmPackage of npmPackages) {
  const file = path.join(npmPackage.directory, "package.json");
  const manifest = parseObject(readFileSync(path.join(root, file), "utf-8"), file);
  if (manifest.bin !== undefined) continue;
  const exports = objectMember(objectMember(manifest, "publishConfig", file), "exports", file);
  for (const [entry, target] of Object.entries(exports)) {
    const isNuxt = npmPackage.nuxtModule === true;
    if (isNodeEntry(entry, isNuxt) || !isJsonObject(target)) continue;
    const built =
      typeof target.default === "string"
        ? target.default
        : stringMember(target, "import", `${file}: publishConfig.exports["${entry}"]`);
    if (!built.endsWith(".js") && !built.endsWith(".mjs")) continue;
    const directory = path.join(root, npmPackage.directory);
    for (const problem of await problemsOf(directory, entry, path.join(directory, built), isNuxt)) problems.push(`${npmPackage.name} ${entry}: ${problem}`);
  }
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
