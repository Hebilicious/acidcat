import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");

function parseInlineArray(source: string, pattern: RegExp, label: string): readonly string[] {
  const match = source.match(pattern);
  if (match?.[1] === undefined) throw new Error(`Could not find ${label}.`);
  return [...match[1].matchAll(/"([^"]+)"/gu)].map((entry) => entry[1] ?? "").filter((entry) => entry.length > 0);
}

const moonYml = readFileSync(join(ROOT, "moon.yml"), "utf8");
const verifySection = moonYml.slice(moonYml.indexOf("\n  verify:\n"));
const verifyDeps = parseInlineArray(verifySection, /\bdeps:\s*\[([^\]]+)\]/u, "verify deps in moon.yml");

const coreSuiteMoonYml = readFileSync(join(ROOT, "packages/core-suite/moon.yml"), "utf8");
const coreSuiteTestSection = coreSuiteMoonYml.slice(coreSuiteMoonYml.indexOf("\n  test:\n"));
const coreSuiteTestDeps = parseInlineArray(coreSuiteTestSection, /\bdeps:\s*\[([^\]]+)\]/u, "core-suite:test deps")
  .map((dep) => `core-suite:${dep}`);

const expandedVerify = verifyDeps.flatMap((dep) => (dep === "core-suite:test" ? coreSuiteTestDeps : [dep]));

const ciYml = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
const ciTargets = new Set<string>();
for (const match of ciYml.matchAll(/run:\s*moon run\s+([^\n]+)/gu)) {
  const args = match[1]?.trim() ?? "";
  for (const token of args.split(/\s+/u)) {
    const cleaned = token.replaceAll(/^"|"$/gu, "");
    if (cleaned.length > 0) ciTargets.add(cleaned);
  }
}

const missingTargets = expandedVerify.filter((target) => !ciTargets.has(target));

const jobsBlock = ciYml.slice(ciYml.indexOf("\njobs:\n") + 7);
const allJobs = [...jobsBlock.matchAll(/^  ([a-z0-9-]+):$/gmu)]
  .map((match) => match[1] ?? "")
  .filter((name) => name.length > 0 && name !== "verify");

const verifyJobBlock = jobsBlock.slice(jobsBlock.indexOf("\n  verify:\n"));
const needsMatch = verifyJobBlock.match(/\n    needs:\n((?:      - [a-z0-9-]+\n)+)/u);
const verifyNeeds = new Set(
  [...(needsMatch?.[1] ?? "").matchAll(/^\s+-\s+([a-z0-9-]+)$/gmu)].map((match) => match[1] ?? ""),
);

const missingJobs = allJobs.filter((job) => !verifyNeeds.has(job));
const unknownNeeds = [...verifyNeeds].filter((job) => !allJobs.includes(job));

const problems: string[] = [];
if (missingTargets.length > 0) {
  problems.push(`moon.yml verify targets missing from .github/workflows/ci.yml:\n  ${missingTargets.join("\n  ")}`);
}
if (missingJobs.length > 0) {
  problems.push(`CI jobs missing from verify.needs:\n  ${missingJobs.join("\n  ")}`);
}
if (unknownNeeds.length > 0) {
  problems.push(`verify.needs lists unknown CI jobs:\n  ${unknownNeeds.join("\n  ")}`);
}

if (problems.length > 0) {
  console.error(problems.join("\n\n"));
  process.exitCode = 1;
} else {
  console.log(`ok: .github/workflows/ci.yml covers all ${expandedVerify.length} verify targets across ${allJobs.length} jobs.`);
}
