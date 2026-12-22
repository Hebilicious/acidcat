import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { cliAliases, cliReadArguments, isJsonObject } from "../src/index.ts";
import type { CatalogDocument, JsonObject } from "../src/index.ts";

const member = (value: unknown, key: string): unknown => {
  if (!isJsonObject(value) || !Object.hasOwn(value, key)) throw new Error(`The case has no member ${key}: ${JSON.stringify(value)}`);
  return value[key];
};

const items = (value: unknown): readonly unknown[] => {
  if (!Array.isArray(value)) throw new Error(`The case member is not a list: ${JSON.stringify(value)}`);
  return value;
};

const text = (value: unknown): string => {
  if (typeof value !== "string") throw new Error(`The case member is not a string: ${JSON.stringify(value)}`);
  return value;
};

const entries = (value: unknown, target: string) =>
  Object.fromEntries(
    items(value).map((entry) => {
      const input = member(entry, "input");
      return [
        text(member(entry, "id")),
        { description: "", audience: member(entry, "inTarget") === true ? [target] : [], ...(isJsonObject(input) ? { input } : {}) },
      ];
    }),
  );

const fixture: unknown = JSON.parse(readFileSync(new URL("fixtures/cli-alias-cases.json", import.meta.url), "utf8"));
const target = text(member(fixture, "target"));
const capabilities = entries(member(fixture, "capabilities"), target);
const events = entries(member(fixture, "events"), target);

test("cliAliases gives the errors and the generic commands of the model in each case", () => {
  const generic = member(fixture, "generic");
  const declared = { capabilities: entries(member(generic, "capabilities"), target), events: entries(member(generic, "events"), target) };
  const cases = items(member(generic, "cases"));
  assert.ok(cases.length > 0);
  for (const testCase of cases) {
    const options = { cli: member(testCase, "settings") };
    const result = cliAliases({ acidcat: "0.1", targets: { [target]: { surfaces: ["cli"], options } }, ...declared }, target);
    const errors = items(member(testCase, "errors"));
    assert.deepEqual(result.errors, errors, JSON.stringify(testCase));
    if (errors.length > 0) continue;
    const { help, ...commands } = result.generic;
    const names = Object.fromEntries(Object.entries(commands).map(([command, name]) => [command, name ?? null]));
    assert.deepEqual({ commands: names, help }, { commands: member(testCase, "commands"), help: member(testCase, "help") }, JSON.stringify(testCase));
  }
});

const catalogOf = (testCase: unknown): CatalogDocument => {
  const options: JsonObject = isJsonObject(testCase) && Object.hasOwn(testCase, "settings") ? { cli: testCase.settings } : {};
  const surfaces = member(testCase, "surface") === true ? ["cli"] : [];
  return { acidcat: "0.1", targets: { [target]: { surfaces, options } }, capabilities, events };
};

test("cliAliases gives the errors, the aliases and the default alias of the model in each case", () => {
  const cases = items(member(fixture, "cases"));
  assert.ok(cases.length > 0);
  for (const testCase of cases) {
    const result = cliAliases(catalogOf(testCase), target);
    const actual = { errors: result.errors, aliases: result.aliases, default: result.default?.name ?? null };
    const expected = { errors: member(testCase, "errors"), aliases: member(testCase, "aliases"), default: member(testCase, "default") };
    assert.deepEqual(actual, expected, JSON.stringify(testCase));
  }
});

test("cliReadArguments gives the arguments or the flag with no value of the model in each case", () => {
  const readings = member(fixture, "readings");
  const valueFlags = items(member(readings, "valueFlags")).map(text);
  const cases = items(member(readings, "cases"));
  assert.ok(cases.length > 0);
  for (const testCase of cases) {
    const positions = items(member(testCase, "positions")).map((position) => ({ name: text(member(position, "name")), repeated: member(position, "repeated") === true }));
    const args = items(member(testCase, "args")).map(text);
    const expected = !isJsonObject(testCase)
      ? undefined
      : Object.hasOwn(testCase, "read")
        ? { args: testCase.read }
        : { missingValue: member(testCase, "missingValue") };
    assert.deepEqual(cliReadArguments(args, positions, valueFlags), expected, JSON.stringify(testCase));
  }
});
