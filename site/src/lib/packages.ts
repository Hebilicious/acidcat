import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig, type PackageConfig } from "@kazix/core/node";

export type Registry = "npm" | "crates.io" | "PyPI" | "Go" | "Pkl" | "Blood";

export interface KazixPackageEntry {
  readonly key: string;
  readonly directory: string;
  readonly registry: Registry;
  readonly component?: string;
}

export interface PublishedPackage {
  readonly name: string;
  readonly title: string;
  readonly registry: Registry;
  readonly directory: string;
  readonly version: string;
  readonly description: string;
  readonly install: string;
  readonly url: string;
  readonly latest: string;
  readonly kind: "tool" | "catalog" | "core" | "library";
}

const repository = "https://github.com/Hebilicious/acidcat";
const goModulePrefix = "github.com/Hebilicious/acidcat";
const pklPackage = "pkg.pkl-lang.org/github.com/Hebilicious/acidcat";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const readJson = async (path: string): Promise<Record<string, unknown>> => {
  const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isRecord(parsed)) throw new Error(`${path} is not a JSON object.`);
  return parsed;
};

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

const tomlField = async (path: string, field: string): Promise<string | undefined> => {
  const source = await readFile(path, "utf8");
  return new RegExp(`^${field}\\s*=\\s*"([^"]*)"`, "m").exec(source)?.[1];
};

const bloodField = async (path: string, field: string): Promise<string | undefined> => {
  const source = await readFile(path, "utf8");
  return new RegExp(`^\\s*${field}:\\s*"([^"]*)"`, "m").exec(source)?.[1];
};

const changelogVersion = async (path: string): Promise<string | undefined> => {
  const source = await readFile(path, "utf8");
  return /^##\s+\[?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?(?:\(|\s|$)/m.exec(source)?.[1];
};

const readmeUses = async (root: string): Promise<Map<string, string>> => {
  const source = await readFile(join(root, "packages/README.md"), "utf8");
  const uses = new Map<string, string>();
  for (const match of source.matchAll(/^\| [^|]+ \| \[`[^`]+`\]\(([^)]+)\) \| [^|]+ \| (.+) \|$/gm)) {
    const [, directory, use] = match;
    if (directory !== undefined && use !== undefined) uses.set(`packages/${directory}`, use.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/`/g, "").trim());
  }
  return uses;
};

const kindOf = (directory: string): PublishedPackage["kind"] => {
  if (directory.includes("/catalog/")) return "catalog";
  if (directory.includes("core-")) return "core";
  if (directory.endsWith("/cli")) return "tool";
  return "library";
};

const goEscape = (path: string): string => path.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);

const entryFromKazix = (key: string, pkg: PackageConfig): KazixPackageEntry | undefined => {
  if (pkg.version === undefined || pkg.version === null) return undefined;
  for (const file of pkg.version.files) {
    if (file.format === "json" && file.path.endsWith("/package.json")) {
      return { key, directory: file.path.slice(0, -"/package.json".length), registry: "npm" };
    }
    if (file.format === "toml" && file.path.endsWith("/Cargo.toml")) {
      return { key, directory: file.path.slice(0, -"/Cargo.toml".length), registry: "crates.io" };
    }
    if (file.format === "toml" && file.path.endsWith("/pyproject.toml")) {
      return { key, directory: file.path.slice(0, -"/pyproject.toml".length), registry: "PyPI" };
    }
    if (file.format === "pattern" && file.path.endsWith("/version.txt")) {
      const directory = file.path.slice(0, -"/version.txt".length);
      const tag = pkg.tag ?? undefined;
      const component = tag !== undefined && tag.endsWith("@{version}") ? tag.slice(0, -"@{version}".length) : undefined;
      return component === undefined ? { key, directory, registry: "Pkl" } : { key, directory, registry: "Pkl", component };
    }
    if (file.format === "pattern" && file.path.endsWith("/package.blood")) {
      return { key, directory: file.path.slice(0, -"/package.blood".length), registry: "Blood" };
    }
  }
  if (pkg.version.files.length === 0 && typeof pkg.tag === "string" && pkg.tag.endsWith("/v{version}")) {
    return { key, directory: pkg.tag.slice(0, -"/v{version}".length), registry: "Go" };
  }
  throw new Error(`Cannot determine registry and directory for versioned package "${key}" in kazix.pkl.`);
};

export const readKazixPackages = (root: string): KazixPackageEntry[] => {
  const entries: KazixPackageEntry[] = [];
  for (const [key, pkg] of Object.entries(loadConfig(root).packages)) {
    const entry = entryFromKazix(key, pkg);
    if (entry !== undefined) entries.push(entry);
  }
  return entries;
};

export const readPackageVersion = async (root: string, directory: string, registry: Registry): Promise<string> => {
  if (registry === "npm") {
    const manifestJson = await readJson(join(root, directory, "package.json"));
    const version = text(manifestJson["version"]);
    if (version === undefined) throw new Error(`${directory}/package.json has no version.`);
    return version;
  }
  if (registry === "crates.io") {
    const version = await tomlField(join(root, directory, "Cargo.toml"), "version");
    if (version === undefined) throw new Error(`${directory}/Cargo.toml has no version.`);
    return version;
  }
  if (registry === "PyPI") {
    const version = await tomlField(join(root, directory, "pyproject.toml"), "version");
    if (version === undefined) throw new Error(`${directory}/pyproject.toml has no version.`);
    return version;
  }
  if (registry === "Pkl") {
    const version = (await readFile(join(root, directory, "version.txt"), "utf8")).trim();
    if (version === "") throw new Error(`${directory}/version.txt is empty.`);
    return version;
  }
  if (registry === "Blood") {
    const version = await bloodField(join(root, directory, "package.blood"), "version");
    if (version === undefined) throw new Error(`${directory}/package.blood has no version.`);
    return version;
  }
  const version = await changelogVersion(join(root, directory, "CHANGELOG.md"));
  if (version === undefined) throw new Error(`${directory}/CHANGELOG.md has no version heading.`);
  return version;
};

export const readPublishedPackages = async (root: string): Promise<PublishedPackage[]> => {
  const entries = readKazixPackages(root);
  const uses = await readmeUses(root);
  const packages = await Promise.all(
    entries.map(async (entry): Promise<PublishedPackage | undefined> => {
      const { directory, registry } = entry;
      const version = await readPackageVersion(root, directory, registry);
      const use = uses.get(directory) ?? "";
      const base = { directory, version, kind: kindOf(directory) };
      const short = (name: string): string => name.replace(/^@acid-cat\//, "").replace(/^package:\/\/.*\//, "").replace(/^github\.com\/Hebilicious\/acidcat\/packages\//, "");
      if (registry === "npm") {
        const manifestJson = await readJson(join(root, directory, "package.json"));
        if (manifestJson["private"] === true) return undefined;
        const name = text(manifestJson["name"]) ?? directory;
        return {
          ...base,
          name,
          title: short(name),
          registry: "npm",
          description: text(manifestJson["description"]) ?? use,
          install: `npm install ${name}`,
          url: `https://www.npmjs.com/package/${name}`,
          latest: `https://registry.npmjs.org/${name}/latest`,
        };
      }
      if (registry === "crates.io") {
        const cargo = join(root, directory, "Cargo.toml");
        const name = (await tomlField(cargo, "name")) ?? directory;
        return {
          ...base,
          name,
          title: short(name),
          registry: "crates.io",
          description: (await tomlField(cargo, "description")) ?? use,
          install: `cargo add ${name}`,
          url: `https://crates.io/crates/${name}`,
          latest: `https://crates.io/api/v1/crates/${name}`,
        };
      }
      if (registry === "PyPI") {
        const pyproject = join(root, directory, "pyproject.toml");
        const name = (await tomlField(pyproject, "name")) ?? directory;
        return {
          ...base,
          name,
          title: short(name),
          registry: "PyPI",
          description: (await tomlField(pyproject, "description")) ?? use,
          install: `pip install ${name}`,
          url: `https://pypi.org/project/${name}/`,
          latest: `https://pypi.org/pypi/${name}/json`,
        };
      }
      if (registry === "Go") {
        const name = `${goModulePrefix}/${directory}`;
        return {
          ...base,
          name,
          title: short(name),
          registry: "Go",
          description: use,
          install: `go get ${name}`,
          url: `https://pkg.go.dev/${name}`,
          latest: `https://proxy.golang.org/${goEscape(name)}/@latest`,
        };
      }
      if (registry === "Blood") {
        const manifest = join(root, directory, "package.blood");
        const name = (await bloodField(manifest, "name")) ?? directory;
        return {
          ...base,
          name,
          title: name,
          registry: "Blood",
          description: use,
          install: `Dep { name: "${name}", source: .Git { url: "${repository}.git", tag: "${directory}/v${version}", path: "${directory}" } }`,
          url: `${repository}/tree/main/${directory}`,
          latest: `https://api.github.com/repos/Hebilicious/acidcat/git/matching-refs/tags/${directory}/v`,
        };
      }
      const component = entry.component ?? directory;
      return {
        ...base,
        name: `package://${pklPackage}/${component}`,
        title: component,
        registry: "Pkl",
        description: use,
        install: `amends "package://${pklPackage}/${component}@${version}#/Catalog.pkl"`,
        url: `${repository}/tree/main/${directory}`,
        latest: `https://api.github.com/repos/Hebilicious/acidcat/git/matching-refs/tags/${component}@`,
      };
    }),
  );
  return packages.filter((entry): entry is PublishedPackage => entry !== undefined);
};
