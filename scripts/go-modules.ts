export interface ParsedGoVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly releaseRank: number;
  readonly prereleaseNumber: number;
}

const PRERELEASE_RANKS: Record<string, number> = {
  alpha: 0,
  beta: 1,
  rc: 2,
};

const FINAL_RELEASE_RANK = 3;

const GO_VERSION_PATTERN = /^(\d+)\.(\d+)(?:\.(\d+))?(?:(alpha|beta|rc)(\d+))?$/;
const GO_DIRECTIVE_PATTERN = /^\s*go\s+(\S+)\s*(?:\/\/.*)?$/;

export function parseGoVersion(version: string): ParsedGoVersion {
  const match = GO_VERSION_PATTERN.exec(version.trim());
  if (!match) {
    throw new Error(`Unsupported Go version syntax: "${version}".`);
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = match[3] === undefined ? 0 : Number(match[3]);
  const prereleaseKind = match[4];
  const releaseRank = prereleaseKind === undefined ? FINAL_RELEASE_RANK : (PRERELEASE_RANKS[prereleaseKind] ?? FINAL_RELEASE_RANK);
  const prereleaseNumber = match[5] === undefined ? 0 : Number(match[5]);
  return { major, minor, patch, releaseRank, prereleaseNumber };
}

export function compareGoVersions(left: string, right: string): number {
  const a = parseGoVersion(left);
  const b = parseGoVersion(right);
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.releaseRank !== b.releaseRank) return a.releaseRank - b.releaseRank;
  return a.prereleaseNumber - b.prereleaseNumber;
}

export function parseGoDirective(goModText: string, what: string): string {
  for (const line of goModText.split(/\r?\n/)) {
    const match = GO_DIRECTIVE_PATTERN.exec(line);
    if (match?.[1] !== undefined) return match[1];
  }
  throw new Error(`${what} does not declare a "go" directive.`);
}

export interface GoModRequire {
  readonly path: string;
  readonly version: string;
}

export interface GoModReplace {
  readonly oldPath: string;
  readonly oldVersion?: string;
  readonly newPath: string;
  readonly newVersion?: string;
}

export interface GoModDocument {
  readonly modulePath: string;
  readonly goVersion: string;
  readonly requires: readonly GoModRequire[];
  readonly replaces: readonly GoModReplace[];
}

export interface ResolvedGoModule {
  readonly path: string;
  readonly version: string;
  readonly goVersion: string;
  readonly replaced: boolean;
}

export interface GoModuleCheckDeps {
  readonly repoModulePrefix: string;
  readonly readTaggedGoMod: (tag: string, filePath: string) => string | undefined;
  readonly readLocalGoMod: (moduleDir: string, relativeReplacePath: string) => string | undefined;
  readonly readExternalModuleGoVersion: (modulePath: string, version: string) => string | undefined;
}

export function checkGoModuleCompatibility(
  moduleDir: string,
  mod: GoModDocument,
  resolved: readonly ResolvedGoModule[],
  deps: GoModuleCheckDeps,
): string[] {
  const problems: string[] = [];

  for (const entry of resolved) {
    if (entry.replaced || entry.goVersion === "" || entry.path === mod.modulePath) continue;
    if (compareGoVersions(entry.goVersion, mod.goVersion) > 0) {
      problems.push(
        `${moduleDir}/go.mod declares go ${mod.goVersion}, but requires ${entry.path} ${entry.version} which declares go ${entry.goVersion}.`,
      );
    }
  }

  for (const req of mod.requires) {
    const replacement = mod.replaces.find(
      (rep) => rep.oldPath === req.path && (rep.oldVersion === undefined || rep.oldVersion === req.version),
    );
    if (!replacement) continue;

    if (req.path.startsWith(deps.repoModulePrefix)) {
      const subdir = req.path.slice(deps.repoModulePrefix.length);
      const tag = `${subdir}/${req.version}`;
      const taggedFile = `${subdir}/go.mod`;
      const taggedMod = deps.readTaggedGoMod(tag, taggedFile);
      if (taggedMod === undefined) {
        problems.push(
          `${moduleDir}/go.mod requires ${req.path} ${req.version} (locally replaced by ${replacement.newPath}), but git tag ${tag} does not exist or has no ${taggedFile}.`,
        );
      } else {
        const taggedGo = parseGoDirective(taggedMod, `${tag}:${taggedFile}`);
        if (compareGoVersions(taggedGo, mod.goVersion) > 0) {
          problems.push(
            `${moduleDir}/go.mod declares go ${mod.goVersion}, but requires ${req.path} ${req.version} whose tagged go.mod (${tag}) declares go ${taggedGo}.`,
          );
        }
      }
    } else {
      const externalGo = deps.readExternalModuleGoVersion(req.path, req.version);
      if (externalGo === undefined) {
        problems.push(
          `${moduleDir}/go.mod requires ${req.path} ${req.version} (locally replaced by ${replacement.newPath}), whose published Go version could not be read.`,
        );
      } else if (externalGo !== "" && compareGoVersions(externalGo, mod.goVersion) > 0) {
        problems.push(
          `${moduleDir}/go.mod declares go ${mod.goVersion}, but requires ${req.path} ${req.version} which declares go ${externalGo}.`,
        );
      }
    }

    if (replacement.newVersion === undefined) {
      const localMod = deps.readLocalGoMod(moduleDir, replacement.newPath);
      if (localMod === undefined) {
        problems.push(
          `${moduleDir}/go.mod replaces ${req.path} with ${replacement.newPath}, which has no go.mod.`,
        );
      } else {
        const localGo = parseGoDirective(localMod, `${moduleDir}/${replacement.newPath}/go.mod`);
        if (compareGoVersions(localGo, mod.goVersion) > 0) {
          problems.push(
            `${moduleDir}/go.mod declares go ${mod.goVersion}, but its local replacement ${replacement.newPath} declares go ${localGo}.`,
          );
        }
      }
    }
  }

  return problems;
}
