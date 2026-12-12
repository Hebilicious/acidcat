import { execFileSync } from "node:child_process";
import { relative } from "node:path";

function output(command: string, ...args: string[]) {
  return execFileSync(command, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

const tracked = output("git", "ls-files", "-z").split("\0").filter(Boolean);
const linted = new Set(output("oxlint", "--debug=files", ".").trimEnd().split(/\r?\n/u));
const typed = new Set(output("tsc", "-p", "benchmarks", "--listFilesOnly").trimEnd().split(/\r?\n/u)
  .map((file) => relative(process.cwd(), file)));
const problems: string[] = [];

for (const file of tracked) {
  if (/\.(?:[cm]?[jt]sx?|vue|go|rs)\.(?:txt|text|tmpl|template|bak)$/iu.test(file)) {
    problems.push(`${file}: source hidden behind a second extension`);
    continue;
  }
  if (/\.(?:[cm]?[jt]sx?|vue)$/iu.test(file) && !linted.has(file)) {
    problems.push(`${file}: missing from Oxlint`);
  }
  if (file.startsWith("benchmarks/src/cores/") && !/\.(?:ts|go|rs)$/u.test(file)) {
    problems.push(`${file}: core drivers must use TypeScript, Go or Rust source files`);
  }
  if (/^benchmarks\/(?:src|test)\/.*\.ts$/u.test(file) && !typed.has(file)) {
    problems.push(`${file}: missing from the benchmark type check`);
  }
}
for (const core of ["ts", "effect"]) {
  const file = `benchmarks/.out/cores/${core}.ts`;
  if (!typed.has(file)) problems.push(`${file}: generated declarations missing from the benchmark type check`);
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
}
