import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

test("source coverage rejects disguised drivers and real lint and compiler exclusions", (t) => {
  mkdirSync(".tmp", { recursive: true });
  const cwd = mkdtempSync(".tmp/coverage-");
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (file: string, contents: string) => writeFileSync(join(cwd, file), contents);
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  const check = () => spawnSync(process.execPath, [join(import.meta.dirname, "check-source-coverage.ts")], { cwd, encoding: "utf8" });
  git("init", "--quiet");
  mkdirSync(join(cwd, "benchmarks/src/cores"), { recursive: true });
  mkdirSync(join(cwd, "benchmarks/.out/cores"), { recursive: true });
  write("benchmarks/tsconfig.json", JSON.stringify({ include: ["src", ".out/cores"] }));
  write("benchmarks/.out/cores/ts.ts", "export {};");
  write("benchmarks/.out/cores/effect.ts", "export {};");
  write("benchmarks/src/cores/driver.ts", "export {};");
  git("add", "benchmarks/src");
  const clean = check();
  assert.equal(clean.status, 0, clean.stderr);

  write("benchmarks/src/cores/driver.mjs.txt", "export {};");
  write("benchmarks/src/cores/hidden.ts", "export {};");
  write(".oxlintrc.json", JSON.stringify({ ignorePatterns: ["**/hidden.ts"] }));
  write("benchmarks/tsconfig.json", JSON.stringify({ include: ["src", ".out/cores"], exclude: ["src/cores/driver.ts", ".out/cores/effect.ts"] }));
  git("add", "benchmarks/src");
  const broken = check();
  assert.equal(broken.status, 1, broken.stderr);
  assert.match(broken.stderr, /driver\.mjs\.txt: source hidden/u);
  assert.match(broken.stderr, /hidden\.ts: missing from Oxlint/u);
  assert.match(broken.stderr, /driver\.ts: missing from the benchmark type check/u);
  assert.match(broken.stderr, /effect\.ts: generated declarations missing/u);
});
