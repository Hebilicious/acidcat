import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { cliFilters, isJsonObject } from "../src/index.ts";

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

const fixture: unknown = JSON.parse(readFileSync(new URL("fixtures/cli-filter-cases.json", import.meta.url), "utf8"));

test("cliFilters gives the filters or the error of the model in each case", () => {
  const fields = items(member(fixture, "fields")).map((each) => {
    const schema = member(each, "schema");
    if (!isJsonObject(schema)) throw new Error(`The field has no schema: ${JSON.stringify(each)}`);
    return { field: text(member(each, "field")), schema };
  });
  const cases = items(member(fixture, "cases"));
  assert.ok(cases.length > 0);
  for (const testCase of cases) {
    const expected = isJsonObject(testCase) && Object.hasOwn(testCase, "error") ? { error: testCase.error } : { filters: member(testCase, "filters") };
    assert.deepEqual(cliFilters(items(member(testCase, "texts")).map(text), fields), expected, JSON.stringify(testCase));
  }
});

test("cliFilters accepts a decimal multiple of a decimal multipleOf", () => {
  const fields = [{ field: "step", schema: { type: "number", multipleOf: 0.1 } }];
  assert.deepEqual(cliFilters(["step=0.3,0.7"], fields), { filters: [{ field: "step", op: "=", values: [0.3, 0.7] }] });
  assert.ok("error" in cliFilters(["step=0.35"], fields));
});
