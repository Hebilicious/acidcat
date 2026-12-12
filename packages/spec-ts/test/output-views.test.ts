import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isJsonObject, selectView, viewErrors } from "../src/index.ts";

const views = {
  first: { select: "/a~1b~0c", contentMediaType: "text/plain" },
  second: { select: "/second", contentMediaType: "text/plain" },
};

test("selection follows the output view model, including present empty text", () => {
  const cases: unknown = JSON.parse(readFileSync(new URL("../../../test-support/output-views.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(cases) && cases.length > 0);
  for (const row of cases) {
    assert.ok(isJsonObject(row) && typeof row.request === "string" && typeof row.first === "boolean" && typeof row.second === "boolean");
    const report = { ...(row.first ? { "a/b~c": "" } : {}), ...(row.second ? { second: "two" } : {}) };
    const request = row.request === "auto" ? undefined : row.request === "json" ? "json" : { name: row.request };
    const result = selectView(report, views, ["first", "second"], request);
    if (row.selected === "error") assert.equal(result.kind, "error");
    else if (row.selected === "full") assert.deepEqual(result, { kind: "json", value: report });
    else assert.deepEqual(result, { kind: "text", text: row.selected === "first" ? "" : "two" });
  }
});

test("optional properties resolve through references and escaped names without changing the report", () => {
  const text = { $ref: "#/$defs/Text" };
  const report = { type: "object", properties: { "a/b~c": text, second: text } };
  assert.deepEqual(viewErrors({
    targets: {},
    $defs: { Report: report, Text: { type: "string" } },
    capabilities: { "files.format": { output: { $ref: "#/$defs/Report" }, views } },
  }), []);
  const json = { select: "/data/0", contentMediaType: "application/json" };
  assert.deepEqual(selectView({ data: [null] }, { json }, ["json"], undefined), { kind: "json", value: null });
});
