import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { check, generateEffect, isCatalog } from "@acid-cat/toolkit";

const packageDir = path.resolve(import.meta.dirname, "..");
const catalogPath = path.join(packageDir, "acidcatgen", "cli.acidcat.json");
const outPath = path.join(packageDir, "acidcatgen", "catalog.ts");
const checkOnly = process.argv.includes("--check");

const text = readFileSync(catalogPath, "utf8");
const parsed: unknown = JSON.parse(text);
const report = check(parsed, text);
if (report.errors.length > 0 || report.warnings.length > 0 || !isCatalog(parsed)) {
  const issues = [...report.errors, ...report.warnings];
  console.error(`${catalogPath}: ${issues.join("\n")}`);
  process.exit(1);
}

const source = generateEffect(parsed);
if (checkOnly) {
  let current: string | undefined;
  try {
    current = readFileSync(outPath, "utf8");
  } catch {
    current = undefined;
  }
  if (current !== source) {
    console.error(`${outPath}: stale; run moon run cli:generate`);
    process.exit(1);
  }
} else {
  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, source, "utf8");
}
