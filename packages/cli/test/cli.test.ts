import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { canonicalText } from "@acid-cat/catalog";
import * as App from "@acid-cat/core-effect/App";
import { isObject, isStringArray } from "@acid-cat/toolkit/conform-primitives";

import { acidCatApp } from "../src/app.ts";
import { check, targetCatalog, type Catalog } from "../src/index.ts";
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
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), { _tag: "UnknownTarget", file: fixture, target: "constructor" });
  const human = spawnSync(process.execPath, [main, "target", fixture, "constructor", "--output", "human"], { encoding: "utf-8" });
  assert.equal(human.status, 1);
  assert.equal(human.stderr, "");
  assert.match(human.stdout, /there is no target constructor/);
});

test("a first -- is not an argument", () => {
  const main = bundledProgram("src/main.ts");
  const fixture = fileURLToPath(new URL("./fixtures/bakery.acidcat.json", import.meta.url));
  const result = spawnSync(process.execPath, [main, "--", "check", fixture], { encoding: "utf-8" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { conforms: true, catalogs: [{ file: fixture, errors: [], warnings: [] }] });
  const human = spawnSync(process.execPath, [main, "--", "check", fixture, "--output", "human"], { encoding: "utf-8" });
  assert.equal(human.status, 0, human.stderr);
  assert.equal(human.stdout, "The catalog conforms.\n");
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
  assert.deepEqual(report.warnings, ["the file is not in canonical form: run `acid-cat format write`"]);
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
  assert.equal(unreadable.stderr, "");
  const unreadableFailure: unknown = JSON.parse(unreadable.stdout);
  assert.ok(isObject(unreadableFailure) && unreadableFailure._tag === "UnreadableFile" && unreadableFailure.file === missing);
  assert.match(String(unreadableFailure.reason), /the file cannot be read/);

  const badJson = join(folder, "broken.acidcat.json");
  writeFileSync(badJson, "{ not json", "utf-8");
  const invalid = runCli("format", badJson);
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stderr, "");
  const invalidFailure: unknown = JSON.parse(invalid.stdout);
  assert.ok(isObject(invalidFailure) && invalidFailure._tag === "UnreadableFile" && invalidFailure.file === badJson);
  assert.match(String(invalidFailure.reason), /the file is not JSON/);
});

test("format write rewrites the file in place to canonical form and prints nothing", (t) => {
  const folder = tempDir(t, "cli-format-write-");
  const file = join(folder, "compact.acidcat.json");
  writeFileSync(file, JSON.stringify(bakery), "utf-8");

  const written = runCli("format", "write", file);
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
  assert.equal(unknown.stderr, "");
  assert.deepEqual(JSON.parse(unknown.stdout), { _tag: "UnknownTarget", file: fixture, target: "nonexistent" });
});

test("check --strict fails on warnings in both human and JSON output while plain check succeeds", (t) => {
  const folder = tempDir(t, "cli-check-strict-");
  const warned = join(folder, "warned.acidcat.json");
  writeFileSync(warned, JSON.stringify(bakery), "utf-8");

  const humanLoose = runCli("check", "--output", "human", warned);
  assert.equal(humanLoose.status, 0, humanLoose.stderr);
  assert.equal(humanLoose.stderr, "");
  assert.match(humanLoose.stdout, /warning: the file is not in canonical form/);
  assert.match(humanLoose.stdout, /The catalog conforms\.\n$/);

  const humanStrict = runCli("check", "--strict", "--output", "human", warned);
  assert.equal(humanStrict.status, 1);
  assert.equal(humanStrict.stderr, "");
  assert.match(humanStrict.stdout, /warning: the file is not in canonical form/);
  assert.doesNotMatch(humanStrict.stdout, /The catalog conforms\./);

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

test("conform flag validation rejects invalid flag combinations and unknown flags with exit code 3", () => {
  const cases: readonly (readonly [args: readonly string[], pattern: RegExp])[] = [
    [["--webhook-principal", "a"], /--webhook-cert|--webhook-key/],
    [["--webhook-max-ttl-ms", "5000"], /--webhook-principal|--webhook-cert|--webhook-key/],
    [["--poll-lease-mcp", "http://127.0.0.1:1/mcp"], /--poll-lease-ms/],
    [["--capnp-mode", "gate"], /--capnp/],
    [["--capnp", "ws://127.0.0.1:1/capnp", "--capnp-compression", "zstd"], /invalid-input/],
    [["--capnp", "capnp://127.0.0.1:1", "--capnp-compression", "bogus"], /zstd|zstd-stream/],
    [[], /invalid-input/],
    [["--no-such-flag"], /--no-such-flag|Unrecognized|unknown/i],
  ];
  for (const [args, pattern] of cases) {
    const result = runCli("conform", ...args);
    assert.equal(result.status, 3, `expected exit 3 for ${args.join(" ")}, got ${result.status} (stderr: ${result.stderr})`);
    assert.equal(result.stdout, "", `expected empty stdout for ${args.join(" ")}`);
    assert.match(result.stderr, pattern, `unexpected stderr for ${args.join(" ")}: ${result.stderr}`);
  }
});

test("acid-cat catalog renders identically from acidCatApp, conforms strictly, and renders grouped flag-set help", () => {
  const catalogPath = fileURLToPath(new URL("../acidcatgen/cli.acidcat.json", import.meta.url));
  assert.equal(App.render(acidCatApp), readFileSync(catalogPath, "utf-8"));

  const strict = runCli("check", "--strict", catalogPath);
  assert.equal(strict.status, 0, strict.stderr);
  assert.equal(strict.stderr, "");
  assert.deepEqual(JSON.parse(strict.stdout), { conforms: true, catalogs: [{ file: catalogPath, errors: [], warnings: [] }] });

  const help = runCli("conform", "--help");
  assert.equal(help.status, 0, help.stderr);
  assert.equal(help.stderr, "");
  assert.match(help.stdout, /^Flags:\n/mu);
  assert.match(help.stdout, /--capnp-bindings <string>/u);
  assert.match(help.stdout, /^Cap'n Proto \(requires --capnp when set\):\n/mu);
  assert.match(help.stdout, /^MCP \(HTTP\) \(requires --mcp when set\):\n/mu);
  assert.match(help.stdout, /^Poll lease \(requires --poll-lease-mcp, --poll-lease-ms when set\):\n/mu);
  assert.match(help.stdout, /^Webhook \(requires --webhook-cert, --webhook-key, --webhook-principal when set\):\n/mu);
});

test("check --strict accepts valid JSON Schema 2020-12 keywords without warnings and rejects malformed schema keywords as errors", (t) => {
  const folder = tempDir(t, "cli-schema-meta-");
  const validCatalog: unknown = JSON.parse(`{
    "acidcat": "0.1",
    "targets": { "app": { "surfaces": ["typescript"] } },
    "$defs": {
      "Constrained": {
        "type": "object",
        "properties": {
          "mode": { "enum": ["a", "b"] },
          "detail": { "type": "string", "pattern": "^[a-z]+$" },
          "tags": { "type": "array", "items": { "type": "string" }, "contains": { "const": "core" }, "minContains": 1, "maxContains": 3 },
          "extra": { "type": "number", "multipleOf": 0.5 }
        },
        "if": { "properties": { "mode": { "const": "a" } }, "required": ["mode"] }, "then": { "required": ["detail"] }, "else": { "not": { "required": ["detail"] } },
        "dependentRequired": { "extra": ["detail"] }, "dependentSchemas": { "tags": { "required": ["mode"] } },
        "anyOf": [{ "required": ["mode"] }, { "required": ["tags"] }]
      }
    },
    "capabilities": { "demo.apply": { "description": "Apply.", "audience": ["app"], "input": { "$ref": "#/$defs/Constrained" } } },
    "events": { "demo.applied": { "description": "Applied.", "audience": ["app"], "payload": {
      "type": "object", "properties": { "tuple": { "type": "array", "prefixItems": [{ "type": "string" }, { "type": "integer" }], "items": false } },
      "oneOf": [{ "required": ["tuple"] }, { "not": { "required": ["tuple"] } }]
    } } }
  }`);
  const validFile = join(folder, "valid.acidcat.json");
  writeFileSync(validFile, canonicalText(validCatalog), "utf-8");
  assert.deepEqual(check(validCatalog), { errors: [], warnings: [] });
  const strictResult = runCli("check", "--strict", validFile);
  assert.equal(strictResult.status, 0, strictResult.stderr);
  assert.equal(strictResult.stderr, "");

  const badKeywords: readonly (readonly [string, unknown, string])[] = [
    ["type", "bogus", ": type must be a JSON Schema type"],
    ["required", ["a", "a"], ": required must be an array of unique strings"],
    ["dependentRequired", { a: 33 }, " at /dependentRequired/a: must be an array of unique strings"],
    ["properties", { a: 123 }, " at /properties/a: must be a JSON Schema object or boolean"],
    ["patternProperties", { "[unclosed": { type: "string" } }, " at /patternProperties/[unclosed: key must be a valid regular expression"],
    ["dependentSchemas", { a: "bad" }, " at /dependentSchemas/a: must be a JSON Schema object or boolean"],
    ["allOf", [], ": allOf must be a non-empty array of schemas"],
    ["anyOf", [123], " at /anyOf/0: must be a JSON Schema object or boolean"],
    ["oneOf", "bad", ": oneOf must be a non-empty array of schemas"],
    ["prefixItems", [], ": prefixItems must be a non-empty array of schemas"],
    ["minimum", "0", ": minimum must be a number"],
    ["multipleOf", 0, ": multipleOf must be a positive number"],
    ["minLength", -1, ": minLength must be a non-negative integer"],
    ["maxItems", 1.5, ": maxItems must be a non-negative integer"],
    ["pattern", "[unclosed", ": pattern must be a valid regular expression"],
    ["uniqueItems", "yes", ": uniqueItems must be a boolean"],
    ["additionalProperties", 42, " at /additionalProperties: must be a JSON Schema object or boolean"],
    ["$anchor", "1 bad", ": $anchor must be a valid anchor"],
    ["$dynamicAnchor", "bad anchor", ": $dynamicAnchor must be a valid anchor"],
    ["$id", "x#bad", ": $id must not contain a non-empty fragment or whitespace"],
  ];
  const report = check({
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    $defs: { Bad: Object.fromEntries(badKeywords.map(([key, value]) => [key, value])) },
    capabilities: { "demo.bad": { description: "Bad.", audience: ["app"], input: { type: "object", dependentRequired: { a: 33 }, properties: { x: { type: ["string", "string"] } } } } },
  });
  assert.equal(report.warnings.length, 0);
  const expected = [
    ...badKeywords.map(([, , suffix]) => `type Bad${suffix}`),
    "demo.bad input at /dependentRequired/a: must be an array of unique strings",
    "demo.bad input at /properties/x: type must be a JSON Schema type",
  ];
  for (const prefix of expected) assert.ok(report.errors.some((error) => error.startsWith(prefix)), `missing "${prefix}" in ${JSON.stringify(report.errors)}`);
});

test("check validates options.cli.flagCase and derived CLI flag errors from spec-ts", () => {
  const exact = {
    acidcat: "0.1",
    targets: { cli: { surfaces: ["cli"] } },
    capabilities: {
      "demo.flags": {
        description: "Demo flags.",
        audience: ["cli"],
        input: { type: "object", properties: { bad_prop: { type: "string" } } },
      },
    },
  };
  assert.deepEqual(check(exact), { errors: [], warnings: [] });

  const kebab = {
    acidcat: "0.1",
    targets: { cli: { surfaces: ["cli"], options: { cli: { flagCase: "kebab" } } } },
    capabilities: {
      "demo.flags": {
        description: "Demo flags.",
        audience: ["cli"],
        input: { type: "object", properties: { _leading: { type: "string" }, fooBar: { type: "string" }, foo_bar: { type: "string" } } },
      },
    },
  };
  assert.deepEqual(check(kebab), {
    errors: [
      "The input property _leading of demo.flags gives the CLI flag ---leading, which is not a valid flag name.",
      "The input properties fooBar and foo_bar of demo.flags both give the CLI flag --foo-bar.",
    ],
    warnings: [],
  });
});
