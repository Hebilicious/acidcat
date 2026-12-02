// pnpm uses `publishConfig` when it packs or publishes the package.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { basename, isAbsolute, join, posix } from "node:path";
import { build } from "rolldown";
import { parseAst } from "rolldown/parseAst";

import { isJsonObject, objectArrayMember, parseObject, stringMember, stringRecord } from "./npm-packages.ts";
import type { JsonObject } from "./npm-packages.ts";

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

await build({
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

const packed = parseObject(execFileSync("pnpm", ["pack", "--dry-run", "--json"], { encoding: "utf8" }), "The output of pnpm pack --dry-run");
const packedFiles = new Set(objectArrayMember(packed, "files", "The output of pnpm pack --dry-run").map((file) => stringMember(file, "path", "pnpm pack --dry-run: files")));

const problems = [...packedFiles].flatMap((file) => [...namedBundles(file), ...unresolved(file)]);
if (problems.length > 0) {
  console.error(`${manifest.name}: a user who installs the package cannot use these files:\n${[...new Set(problems)].join("\n")}`);
  process.exit(1);
}

function namedBundles(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const published = file === "package.json" ? JSON.stringify({ ...parseObject(text, file), devDependencies: undefined }) : text;
  return manifest.bundled.filter((name) => published.includes(name)).map((name) => `${file} names ${name}, which the build bundles and which is not published`);
}

function unresolved(file: string): string[] {
  if (!/\.(?:[cm]?js|d\.[cm]?ts)$/.test(file)) return [];
  return specifiersOf(file).flatMap((specifier) => {
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      const target = posix.join(posix.dirname(file), specifier);
      const candidates = [target, target.replace(/\.([cm]?)js$/, ".d.$1ts"), `${target}.js`, `${target}.d.ts`, `${target}/index.js`, `${target}/index.d.ts`];
      return candidates.some((candidate) => packedFiles.has(candidate)) ? [] : [`${file} refers to ${specifier}, which is not a file of the package`];
    }
    if (isAbsolute(specifier) || (/^[a-z][a-z\d+.-]*:/i.test(specifier) && !specifier.startsWith("node:"))) return [`${file} refers to ${specifier}, which is not a file of the package`];
    const name = packageOf(specifier);
    if (isBuiltin(name) || name === manifest.name || manifest.declared.includes(name)) return [];
    return [`${file} imports ${name}, which is not in dependencies, peerDependencies or optionalDependencies`];
  });
}

function specifiersOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const references = [...text.matchAll(/^\s*\/\/\/\s*<reference\s[^>]*?\b(path|types)\s*=\s*(["'])(.*?)\2/gm)].map(([, kind, , value = ""]) =>
    kind === "path" && !value.startsWith(".") && !value.startsWith("/") ? `./${value}` : value,
  );
  const found: string[] = [];
  visit(parseAst(text, { lang: /\.[cm]?js$/.test(file) ? "js" : "dts" }, file), (node) => {
    const source = literalOf(node.source);
    if (source !== undefined && ["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration", "ImportExpression", "TSImportType"].includes(String(node.type))) found.push(source);
    const id = literalOf(node.id);
    if (node.type === "TSModuleDeclaration" && id !== undefined) found.push(id);
    const expression = literalOf(node.expression);
    if (node.type === "TSExternalModuleReference" && expression !== undefined) found.push(expression);
    const argument = Array.isArray(node.arguments) ? literalOf(node.arguments.at(0)) : undefined;
    if (node.type === "CallExpression" && isJsonObject(node.callee) && node.callee.name === "require" && argument !== undefined) found.push(argument);
  });
  return [...references, ...found];
}

function literalOf(node: unknown): string | undefined {
  return isJsonObject(node) && node.type === "Literal" && typeof node.value === "string" ? node.value : undefined;
}

function visit(node: unknown, onNode: (node: JsonObject) => void): void {
  if (Array.isArray(node)) return node.forEach((each) => visit(each, onNode));
  if (!isJsonObject(node)) return;
  onNode(node);
  Object.values(node).forEach((each) => visit(each, onNode));
}
