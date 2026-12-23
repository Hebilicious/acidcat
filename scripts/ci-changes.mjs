import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** @type {readonly string[]} */
export const GATES = [
  "npm",
  "catalog_other",
  "blood",
  "model",
  "cli_generate",
  "core_suite_self",
  "core_ts",
  "core_effect",
  "core_rust",
  "rust_packaging",
  "core_go",
  "examples",
  "site",
  "site_browsers",
];

/** @type {readonly string[]} */
const ALL_TS_DOWNSTREAM = [
  "npm",
  "blood",
  "cli_generate",
  "core_suite_self",
  "core_ts",
  "core_effect",
  "core_rust",
  "core_go",
  "examples",
  "site",
  "site_browsers",
];

/** @type {readonly RegExp[]} */
const INERT_RULES = [
  /^benchmarks\//u,
  /^explore\//u,
  /^\.agents\//u,
  /^\.claude\//u,
  /^LICENSE$/u,
  /^\.gitignore$/u,
  /^\.editorconfig$/u,
];

/** @type {readonly (readonly [RegExp, readonly string[]])[]} */
const RULES = [
  [/^site\//u, ["site", "site_browsers"]],
  [/^spec\//u, ["site", "site_browsers"]],
  [/^skills\//u, ["site", "site_browsers"]],
  [/^README\.md$/u, ["site", "site_browsers"]],
  [/^packages\/README\.md$/u, ["site", "site_browsers"]],
  [/^model\/lifecycle\//u, ["model", "blood", "cli_generate", "core_suite_self", "core_ts", "core_effect", "core_rust", "core_go", "examples"]],
  [/^model\//u, ["model"]],
  [/^examples\//u, ["examples", "site", "site_browsers"]],
  [/^packages\/.*\/(package\.json|Cargo\.toml|pyproject\.toml|go\.mod|package\.blood)$/u, ["site", "site_browsers"]],
  [/^packages\/core-[^/]+\/README\.md$/u, ["site", "site_browsers"]],
  [/^packages\/catalog\/pkl\//u, ["catalog_other", "examples"]],
  [/^packages\/catalog\/python\//u, ["catalog_other", "examples"]],
  [/^packages\/catalog\/blood\//u, ["blood", "cli_generate", "examples"]],
  [/^packages\/core-blood\/src\/(?:facts|cli_output)_generated\.blood$/u, ["model"]],
  [/^packages\/core-blood\//u, ["blood", "cli_generate", "examples"]],
  [/^packages\/catalog\/rust\//u, ["cli_generate", "core_rust", "rust_packaging", "examples"]],
  [/^packages\/catalog\/go\//u, ["cli_generate", "core_go", "examples", "site", "site_browsers"]],
  [/^packages\/core-rust\//u, ["cli_generate", "core_rust", "rust_packaging", "examples"]],
  [/^packages\/core-go\//u, ["cli_generate", "core_go", "examples"]],
  [/^packages\/core-effect\//u, ["npm", "blood", "cli_generate", "core_suite_self", "core_ts", "core_effect", "core_rust", "core_go", "examples"]],
  [/^packages\/core-ts\//u, ["npm", "cli_generate", "core_suite_self", "core_ts", "core_effect", "examples", "site", "site_browsers"]],
  [/^packages\/core-suite\//u, ["blood", "cli_generate", "core_suite_self", "core_ts", "core_effect", "core_rust", "core_go"]],
  [/^packages\/toolkit\//u, ["npm", "blood", "cli_generate", "core_suite_self", "core_ts", "core_effect", "core_rust", "core_go", "examples"]],
  [/^packages\/cli\//u, ["npm", "blood", "cli_generate", "core_suite_self", "core_ts", "core_effect", "core_rust", "core_go", "examples"]],
  [/^packages\/(spec-ts|capnp-ts|shared-ts|mcp-handshake)\//u, ALL_TS_DOWNSTREAM],
  [/^packages\/catalog\/typescript\//u, ALL_TS_DOWNSTREAM],
  [/^test-support\//u, ["npm", "blood", "cli_generate", "core_suite_self", "core_ts", "core_effect", "core_rust", "core_go", "examples"]],
];

/**
 * @param {readonly string[] | null} files
 * @param {boolean} [full]
 * @returns {Record<string, boolean>}
 */
export function decide(files, full = false) {
  if (full || files === null) {
    return Object.fromEntries(GATES.map((gate) => [gate, true]));
  }
  /** @type {Set<string>} */
  const active = new Set();
  for (const raw of files) {
    const file = raw.trim();
    if (file.length === 0) continue;
    if (INERT_RULES.some((pattern) => pattern.test(file))) continue;
    const matched = RULES.filter(([pattern]) => pattern.test(file));
    if (matched.length === 0) {
      return Object.fromEntries(GATES.map((gate) => [gate, true]));
    }
    for (const [, gates] of matched) {
      for (const gate of gates) active.add(gate);
    }
  }
  return Object.fromEntries(GATES.map((gate) => [gate, active.has(gate)]));
}

function main() {
  const args = process.argv.slice(2);
  const full = args.includes("--full");
  const pathsIndex = args.indexOf("--paths");
  const files =
    pathsIndex === -1
      ? null
      : readFileSync(args[pathsIndex + 1] ?? "", "utf8")
          .split(/\r?\n/u)
          .filter((line) => line.length > 0);
  const outputs = decide(files, full);
  for (const [gate, enabled] of Object.entries(outputs)) {
    process.stdout.write(`${gate}=${enabled ? "true" : "false"}\n`);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
