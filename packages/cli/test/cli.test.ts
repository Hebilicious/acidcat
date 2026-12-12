import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { canonicalText } from "@acid-cat/catalog";

import { check, targetCatalog, type Catalog } from "../src/catalog.ts";
import { isObject, isStringArray } from "../src/json.ts";
import { bundledProgram } from "./bundled-program.ts";

test("strict catalog checks require explicit access and declared scopes at every depth", (t) => {
  const file = join(tempDir(t, "cli-scopes-"), "scopes.acidcat.json");
  const catalog = {
    acidcat: "0.1", targets: {}, scopes: ["user"],
    capabilities: { "test.get": { description: "Get a value." } },
    events: { "test.changed": { description: "The value changed.", access: { all: ["user", { any: ["missing", "public"] }] } } },
  };
  writeFileSync(file, canonicalText(catalog));
  assert.deepEqual(check(catalog).warnings, ["test.get: missing access", "test.changed: unknown scope missing"]);
  assert.equal(runCli("check", "--strict", file).status, 1);
  writeFileSync(file, canonicalText({ ...catalog, scopes: ["user", "missing"], capabilities: { "test.get": { description: "Get a value.", access: "public" } } }));
  assert.equal(runCli("check", "--strict", file).status, 0);
});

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

test("a verdict refers to a required boolean in the resolved output", () => {
  const report = { type: "object", "x-acidcat-verdict": "passed", properties: { passed: { type: "boolean" } } };
  const document = { acidcat: "0.1", targets: {}, capabilities: { "file.check": { description: "Check a file.", output: { $ref: "#/$defs/Report" } } } };
  const errors = (schema: object) => check({ ...document, $defs: { Report: schema } }).errors;
  const required = { ...report, required: ["passed"] };
  assert.deepEqual(errors(required), []);
  for (const schema of [report, { ...required, properties: { passed: { type: "string" } } }]) {
    assert.deepEqual(errors(schema), ["file.check: x-acidcat-verdict must name a required boolean output property"]);
  }
});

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

function tempDir(t: TestContext, prefix: string): string {
  const temporary = fileURLToPath(new URL("../../../.tmp/", import.meta.url));
  mkdirSync(temporary, { recursive: true });
  const folder = mkdtempSync(join(temporary, prefix));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

const runCli = (...args: string[]) =>
  spawnSync(process.execPath, [bundledProgram("src/main.ts"), ...args], { encoding: "utf-8" });

test("format prints canonical form on stdout without modifying the file, and rejects unreadable or non-JSON files", (t) => {
  const folder = tempDir(t, "cli-format-");
  const unformatted = `${JSON.stringify({ capabilities: bakery.capabilities, targets: bakery.targets, title: bakery.title, description: bakery.description, $defs: bakery.$defs, events: bakery.events, acidcat: bakery.acidcat })}\n`;
  const file = join(folder, "unformatted.acidcat.json");
  writeFileSync(file, unformatted, "utf-8");

  const formatted = runCli("format", file);
  assert.equal(formatted.status, 0, formatted.stderr);
  assert.equal(formatted.stderr, "");
  assert.equal(formatted.stdout, canonicalText(bakery));
  assert.equal(readFileSync(file, "utf-8"), unformatted);

  const missing = join(folder, "missing.acidcat.json");
  const unreadable = runCli("format", missing);
  assert.equal(unreadable.status, 1);
  assert.equal(unreadable.stdout, "");
  assert.match(unreadable.stderr, /the file cannot be read/);

  const badJson = join(folder, "broken.acidcat.json");
  writeFileSync(badJson, "{ not json", "utf-8");
  const invalid = runCli("format", badJson);
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /the file is not JSON/);
});

test("format --write rewrites the file in place to canonical form and prints nothing", (t) => {
  const folder = tempDir(t, "cli-format-write-");
  const file = join(folder, "compact.acidcat.json");
  writeFileSync(file, JSON.stringify(bakery), "utf-8");

  const written = runCli("format", "--write", file);
  assert.equal(written.status, 0, written.stderr);
  assert.equal(written.stdout, "");
  assert.equal(written.stderr, "");
  assert.equal(readFileSync(file, "utf-8"), canonicalText(bakery));
});

test("target prints the canonical target catalog with only that target's capabilities and events, and rejects unknown targets", () => {
  const fixture = fileURLToPath(new URL("./fixtures/bakery.acidcat.json", import.meta.url));
  const shop = runCli("target", fixture, "shop");
  assert.equal(shop.status, 0, shop.stderr);
  assert.equal(shop.stderr, "");
  assert.equal(shop.stdout, canonicalText(targetCatalog(bakery, "shop")));
  const parsed: unknown = JSON.parse(shop.stdout);
  assert.ok(isObject(parsed) && isObject(parsed.targets) && isObject(parsed.capabilities) && isObject(parsed.events));
  assert.deepEqual(Object.keys(parsed.targets), ["shop"]);
  assert.deepEqual(Object.keys(parsed.capabilities), ["bakery.menu.list", "bakery.order.get", "bakery.order.place"]);
  assert.deepEqual(Object.keys(parsed.events), ["bakery.order.ready"]);

  const unknown = runCli("target", fixture, "nonexistent");
  assert.equal(unknown.status, 1);
  assert.equal(unknown.stdout, "");
  assert.match(unknown.stderr, /there is no target nonexistent/);
});

test("check --strict fails on warnings in both human and JSON output while plain check succeeds", (t) => {
  const folder = tempDir(t, "cli-check-strict-");
  const warned = join(folder, "warned.acidcat.json");
  writeFileSync(warned, JSON.stringify(bakery), "utf-8");

  const humanLoose = runCli("check", warned);
  assert.equal(humanLoose.status, 0, humanLoose.stderr);
  assert.equal(humanLoose.stdout, "The catalog conforms.\n");
  assert.match(humanLoose.stderr, /warning: the file is not in canonical form/);

  const humanStrict = runCli("check", "--strict", warned);
  assert.equal(humanStrict.status, 1);
  assert.equal(humanStrict.stdout, "");
  assert.match(humanStrict.stderr, /warning: the file is not in canonical form/);

  const jsonLoose = runCli("check", "--output", "json", warned);
  assert.equal(jsonLoose.status, 0, jsonLoose.stderr);
  assert.equal(jsonLoose.stderr, "");
  const looseReport: unknown = JSON.parse(jsonLoose.stdout);
  assert.ok(isObject(looseReport) && Array.isArray(looseReport.catalogs));
  assert.equal(looseReport.conforms, true);
  assert.equal(looseReport.catalogs.length, 1);

  const jsonStrict = runCli("check", "--strict", "--output", "json", warned);
  assert.equal(jsonStrict.status, 1);
  assert.equal(jsonStrict.stderr, "");
  const strictReport: unknown = JSON.parse(jsonStrict.stdout);
  assert.ok(isObject(strictReport) && Array.isArray(strictReport.catalogs));
  assert.equal(strictReport.conforms, false);
  assert.deepEqual(strictReport.catalogs, looseReport.catalogs);
});

test("conform flag validation rejects invalid flag combinations and unknown flags", () => {
  const cases: readonly (readonly [args: readonly string[], pattern: RegExp])[] = [
    [["--webhook-principal", "a"], /--webhook-principal, --webhook-cert and --webhook-key/],
    [["--webhook-max-ttl-ms", "5000"], /--webhook-\* options need --webhook-principal, --webhook-cert and --webhook-key/],
    [["--poll-lease-mcp", "http://127.0.0.1:1/mcp"], /--poll-lease-mcp and --poll-lease-ms together/],
    [["--no-such-flag"], /--no-such-flag|Unrecognized|unknown/i],
  ];
  for (const [args, pattern] of cases) {
    const result = runCli("conform", ...args);
    assert.equal(result.status, 1, `expected exit 1 for ${args.join(" ")}, got ${result.status}`);
    assert.match(result.stderr, pattern, `unexpected stderr for ${args.join(" ")}: ${result.stderr}`);
  }
});
