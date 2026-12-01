// pnpm uses `publishConfig` when it packs or publishes the package.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { basename, isAbsolute, join } from "node:path";
import { build } from "rolldown";

import { isJsonObject, parseObject, stringMember, stringRecord } from "./npm-packages.ts";

type Exports = string | Record<string, string>;

interface Manifest {
  name: string;
  exports: Exports;
  bin?: Record<string, string>;
  publishConfig?: { exports?: unknown; bin?: unknown };
  bundled: readonly string[];
  declared: readonly string[];
}

const isPrivate = (name: string) => parseObject(readFileSync(join("node_modules", name, "package.json"), "utf8"), name).private === true;

function bundledPackages(devDependencies: unknown): string[] {
  if (devDependencies === undefined) return [];
  return Object.entries(stringRecord(devDependencies, "package.json: devDependencies"))
    .filter(([name, version]) => version.startsWith("workspace:") && isPrivate(name))
    .map(([name]) => name);
}

function readManifest(): Manifest {
  const json = parseObject(readFileSync("package.json", "utf8"), "package.json");
  const exports = typeof json.exports === "string" ? json.exports : stringRecord(json.exports, "package.json: exports");
  const publishConfig = json.publishConfig;
  if (publishConfig !== undefined && !isJsonObject(publishConfig)) throw new Error("package.json: publishConfig is not an object.");
  return {
    name: stringMember(json, "name", "package.json"),
    exports,
    ...(json.bin !== undefined && { bin: stringRecord(json.bin, "package.json: bin") }),
    ...(publishConfig !== undefined && { publishConfig }),
    bundled: bundledPackages(json.devDependencies),
    declared: ["dependencies", "peerDependencies", "optionalDependencies"].flatMap((member) =>
      json[member] === undefined ? [] : Object.keys(stringRecord(json[member], `package.json: ${member}`)),
    ),
  };
}

const manifest = readManifest();

const source = /^\.\/src\/([\w-]+)\.ts$/;

const publishedExport = (path: string) => {
  const match = source.exec(path);
  return match ? { types: `./dist/${match[1]}.d.ts`, default: `./dist/${match[1]}.js` } : path;
};

const publishedBin = (path: string) => {
  const match = source.exec(path);
  if (!match) throw new Error(`The bin ${path} is not a file in src/.`);
  return `./dist/${match[1]}.js`;
};

const exportPaths = typeof manifest.exports === "string" ? [manifest.exports] : Object.values(manifest.exports);
const entryPoints = [...exportPaths, ...Object.values(manifest.bin ?? {})].filter((path) => source.test(path));

const expected = {
  exports:
    typeof manifest.exports === "string"
      ? { ".": publishedExport(manifest.exports) }
      : Object.fromEntries(Object.entries(manifest.exports).map(([key, path]) => [key, publishedExport(path)])),
  ...(manifest.bin && {
    bin: Object.fromEntries(Object.entries(manifest.bin).map(([name, path]) => [name, publishedBin(path)])),
  }),
};

const actual = { exports: manifest.publishConfig?.exports, ...(manifest.bin && { bin: manifest.publishConfig?.bin }) };
if (!isDeepStrictEqual(actual, expected)) {
  console.error(`${manifest.name}: publishConfig must be:\n${JSON.stringify(expected, null, 2)}`);
  process.exit(1);
}

const isBundled = (id: string) => manifest.bundled.some((name) => id === name || id.startsWith(`${name}/`));

rmSync("dist", { recursive: true, force: true });

const bundle = await build({
  input: entryPoints,
  platform: "node",
  transform: { target: "node24" },
  external: (id) => !id.startsWith(".") && !isAbsolute(id) && !isBundled(id),
  output: {
    dir: "dist",
    format: "esm",
    preserveModules: true,
    preserveModulesRoot: "src",
    entryFileNames: (chunk) => (chunk.facadeModuleId?.endsWith(".json") ? `json/${basename(chunk.name)}.js` : "[name].js"),
  },
  logLevel: "warn",
});

execFileSync("pnpm", ["exec", "tsc", "-p", "tsconfig.build.json"], { stdio: "inherit" });

const relativeTsImport = /((?:from|import)\s*\(?\s*)(["'])(\.\.?\/[^"']+)\.ts\2/g;

for (const file of readdirSync("dist", { recursive: true, encoding: "utf8" })) {
  if (!file.endsWith(".d.ts")) continue;
  const path = join("dist", file);
  writeFileSync(path, readFileSync(path, "utf8").replace(relativeTsImport, "$1$2$3.js$2"));
}

const packageOf = (specifier: string) => specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/");
const isBuiltin = (name: string) => name.startsWith("node:") || builtinModules.includes(name);
const declarationImport = /(?:from|import)\s*\(?\s*["']([^"'.][^"']*)["']/g;

const imports = [
  ...bundle.output.flatMap((chunk) =>
    chunk.type === "chunk" ? [...chunk.imports, ...chunk.dynamicImports].map((id) => ({ file: chunk.fileName, id })) : [],
  ),
  ...readdirSync("dist", { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".d.ts"))
    .flatMap((file) => [...readFileSync(join("dist", file), "utf8").matchAll(declarationImport)].map((match) => ({ file, id: match[1] ?? "" }))),
];
const undeclared = imports
  .filter(({ id }) => !id.startsWith(".") && !isAbsolute(id) && !bundle.output.some((each) => each.fileName === id))
  .map(({ file, id }) => ({ file, name: packageOf(id) }))
  .filter(({ name }) => !isBuiltin(name) && !manifest.declared.includes(name))
  .map(({ file, name }) => `dist/${file} imports ${name}, which is not in dependencies, peerDependencies or optionalDependencies`);
if (undeclared.length > 0) {
  console.error(`${manifest.name}: a user who installs the package cannot resolve these imports:\n${[...new Set(undeclared)].join("\n")}`);
  process.exit(1);
}
