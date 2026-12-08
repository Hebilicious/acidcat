import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { cliFilterList, cliFilters, cliInputFilterFields, isJsonObject } from "../src/index.ts";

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

test("cliInputFilterFields, cliFilterList and cliFilters accept nullable scalar fields and skip non-filterable ones", () => {
  const filterOf = (field: string, items: Record<string, unknown>) => ({
    type: "object",
    required: ["field", "op", "values"],
    properties: { field: { const: field }, op: { enum: ["=", "!="] }, values: { type: "array", minItems: 1, items } },
  });
  const input = {
    type: "object",
    $defs: { Size: { type: "string", enum: ["small", "large"] }, NullableCount: { type: ["null", "integer"], maximum: 10 } },
    properties: {
      where: {
        type: "array",
        items: {
          anyOf: [
            filterOf("active", { type: ["boolean", "null"] }),
            filterOf("backupSize", { anyOf: [{ $ref: "#/$defs/Size" }, { type: "null" }] }),
            filterOf("code", { type: ["string", "null"], maxLength: 4 }),
            filterOf("count", { $ref: "#/$defs/NullableCount" }),
            filterOf("finish", { enum: ["matte", "gloss", null] }),
            filterOf("label", { anyOf: [{ type: "string" }, { type: "null" }] }),
            filterOf("meta", { anyOf: [{ type: "object" }, { type: "null" }] }),
            filterOf("mixed", { type: ["string", "integer"] }),
            filterOf("nothing", { type: "null" }),
            filterOf("rank", { oneOf: [{ type: "integer", minimum: 1 }, { type: "null" }] }),
          ],
        },
      },
    },
  };
  const fields = cliInputFilterFields(input);
  assert.ok(fields !== undefined);
  assert.deepEqual(fields.map((each) => each.field), ["active", "backupSize", "code", "count", "finish", "label", "rank"]);
  assert.equal(
    cliFilterList(fields),
    [
      "Filters (--where <field>=<value>,... or <field>!=<value>,...):",
      "  active=<true|false>",
      "  backupSize=<small|large>",
      "  code=<string>",
      "  count=<integer>",
      "  finish=<matte|gloss>",
      "  label=<string>",
      "  rank=<integer>",
    ].join("\n"),
  );
  assert.deepEqual(
    cliFilters(["active=true", "backupSize=small", "code=null", "count=5", "finish!=gloss", "label=hi", "rank=2,3"], fields),
    {
      filters: [
        { field: "active", op: "=", values: [true] },
        { field: "backupSize", op: "=", values: ["small"] },
        { field: "code", op: "=", values: ["null"] },
        { field: "count", op: "=", values: [5] },
        { field: "finish", op: "!=", values: ["gloss"] },
        { field: "label", op: "=", values: ["hi"] },
        { field: "rank", op: "=", values: [2, 3] },
      ],
    },
  );
  for (const invalid of ["active=null", "backupSize=medium", "code=12345", "count=11", "count=null", "finish=satin", "rank=0"]) {
    assert.ok("error" in cliFilters([invalid], fields), `${invalid} must be refused`);
  }
});
