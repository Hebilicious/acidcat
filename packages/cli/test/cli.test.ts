import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { check, targetCatalog, type Catalog } from "../src/catalog.ts";
import { isObject, isStringArray } from "../src/json.ts";
import { bundledProgram } from "./bundled-program.ts";

interface CheckCase {
  readonly name: string;
  readonly document: unknown;
  readonly checkErrors: readonly string[];
}

function readInvalidCases(): readonly CheckCase[] {
  const raw: unknown = JSON.parse(readFileSync(new URL("../../catalog/testdata/invalid.json", import.meta.url), "utf-8"));
  if (!isObject(raw) || !Array.isArray(raw.cases)) throw new Error("packages/catalog/testdata/invalid.json has no cases array.");
  const cases: CheckCase[] = [];
  for (const entry of raw.cases) {
    if (!isObject(entry) || typeof entry.name !== "string") throw new Error("Each invalid case needs a string name.");
    if (entry.checkErrors === undefined) continue;
    if (!isStringArray(entry.checkErrors)) throw new Error(`Invalid checkErrors for ${entry.name}.`);
    cases.push({ name: entry.name, document: entry.document, checkErrors: entry.checkErrors });
  }
  return cases;
}

const isCatalog = (value: unknown): value is Catalog => check(value).errors.length === 0;

const bakeryText = readFileSync(new URL("./fixtures/bakery.acidcat.json", import.meta.url), "utf-8");
const bakery: Catalog = (() => {
  const parsed: unknown = JSON.parse(bakeryText);
  if (!isCatalog(parsed)) throw new Error("test/fixtures/bakery.acidcat.json is not a catalog.");
  return parsed;
})();

test("the catalog of each target conforms", () => {
  for (const target of Object.keys(bakery.targets)) assert.deepEqual(check(targetCatalog(bakery, target)), { errors: [], warnings: [] }, target);
});

const invalidCases = readInvalidCases();

for (const entry of invalidCases) {
  test(`check rejects ${entry.name}`, () => {
    assert.deepEqual(check(entry.document).errors, entry.checkErrors);
  });
}

test("target rejects a target name that only an object inherits, such as constructor", () => {
  const main = bundledProgram("src/main.ts");
  const fixture = fileURLToPath(new URL("./fixtures/bakery.acidcat.json", import.meta.url));
  const result = spawnSync(process.execPath, [main, "target", fixture, "constructor"], { encoding: "utf-8" });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /there is no target constructor/);
});

test("a first -- is not an argument", () => {
  const main = bundledProgram("src/main.ts");
  const fixture = fileURLToPath(new URL("./fixtures/bakery.acidcat.json", import.meta.url));
  const result = spawnSync(process.execPath, [main, "--", "check", fixture], { encoding: "utf-8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, "The catalog conforms.\n");
});

test("a catalog that does not match the catalog schema gets an error with its path", () => {
  const broken = { ...bakery, capabilities: { "a.b": { audience: [] } } };
  assert.deepEqual(check(broken).errors, ['["capabilities"]["a.b"]["description"]: Missing key']);
});

test("an unknown member of the catalog, an event or options.cli without an x- prefix gets a warning, and other members of options get none", () => {
  const events = { "bakery.order.ready": { description: "x", audience: ["shop"], "x-icon": "bell", icon: "bell" } };
  const cli = { aliases: { start: { capability: "bakery.oven.start" } }, default: "start", "x-color": "red", defualt: "start" };
  const kitchen = { ...bakery.targets.kitchen, options: { cli, http: { color: "red" } } };
  const extended = { ...bakery, "x-logo": "wheat", logo: "wheat", events, targets: { ...bakery.targets, kitchen } };
  assert.deepEqual(check(extended), {
    errors: [],
    warnings: [
      "the catalog: unknown member logo; give extensions an x- prefix",
      "target kitchen options.cli: unknown member defualt; give extensions an x- prefix",
      "bakery.order.ready: unknown member icon; give extensions an x- prefix",
    ],
  });
});

test("a file in canonical form gets no warning, and a file that is not gets a warning", () => {
  assert.deepEqual(check(bakery, bakeryText), { errors: [], warnings: [] });
  const report = check(bakery, JSON.stringify(bakery));
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.warnings, ["the file is not in canonical form: run `acid-cat format --write`"]);
});

test("check with --output json writes the report of each catalog, also one that cannot be read, to standard output, and keeps the exit code", (t) => {
  const main = bundledProgram("src/main.ts");
  const fixture = fileURLToPath(new URL("./fixtures/bakery.acidcat.json", import.meta.url));
  const outputBoolean = invalidCases.find((entry) => entry.name === "output-boolean");
  assert.ok(outputBoolean !== undefined, "invalid.json has an output-boolean case");
  const temporary = fileURLToPath(new URL("../../../.tmp/", import.meta.url));
  mkdirSync(temporary, { recursive: true });
  const folder = mkdtempSync(join(temporary, "cli-check-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const rejected = join(folder, "output-boolean.json");
  const rejectedText = `${JSON.stringify(outputBoolean.document, null, 2)}\n`;
  writeFileSync(rejected, rejectedText, "utf-8");
  const missing = fileURLToPath(new URL("./fixtures/missing.acidcat.json", import.meta.url));
  const result = spawnSync(process.execPath, [main, "check", "--output", "json", fixture, rejected, missing], { encoding: "utf-8" });
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "");
  const report: unknown = JSON.parse(result.stdout);
  assert.deepEqual(report, {
    conforms: false,
    catalogs: [
      { file: fixture, errors: [], warnings: [] },
      { file: rejected, ...check(outputBoolean.document, rejectedText) },
      { file: missing, errors: [`the file cannot be read: NotFound: FileSystem.readFile (${missing})`], warnings: [] },
    ],
  });
});
