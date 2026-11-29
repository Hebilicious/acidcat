import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { bundledProgram } from "./bundled-program.ts";

function folderOf(t: TestContext) {
  const temporary = fileURLToPath(new URL("../../../.tmp/", import.meta.url));
  mkdirSync(temporary, { recursive: true });
  const folder = mkdtempSync(join(temporary, "generate-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return { file: join(folder, "catalog.json"), out: join(folder, "declarations.ts") };
}

const generate = (file: string, core: string, out: string, ...flags: string[]) =>
  spawnSync(process.execPath, [bundledProgram("src/main.ts"), "generate", file, "--core", core, "--out", out, ...flags], { encoding: "utf-8" });

const runInExample = (source: string) =>
  spawnSync(process.execPath, ["--input-type=module-typescript"], { cwd: new URL("../../../examples/aircon/", import.meta.url), input: source, encoding: "utf-8" });

test("generate checks its output without writing and validates a JSON value that Effect cannot represent", (t) => {
  const { file, out } = folderOf(t);
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    capabilities: { "store.save": {
      description: "Save an object with exactly one of the two keys.",
      audience: ["app"],
      input: { type: "object", oneOf: [{ required: ["a"] }, { required: ["b"] }], not: { required: ["reserved"] } },
    } },
  }));
  const written = generate(file, "effect", out);
  assert.equal(written.status, 0, written.stderr);
  const time = statSync(out, { bigint: true }).mtimeNs;
  const current = generate(file, "effect", out, "--check");
  assert.equal(current.status, 0, current.stderr);
  assert.equal(statSync(out, { bigint: true }).mtimeNs, time);

  const source = readFileSync(out, "utf-8");
  assert.match(source, /checked\(\s*Schema\.Json\b/u);
  const program = runInExample(source + `
import assert from "node:assert/strict";
import { App, Capability, Session } from "@acid-cat/core-effect";
import { Effect } from "effect";
const capability = Capability.make({ ...storeSave, run: () => Effect.succeed(null) });
await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const session = yield* Session.make(App.make({ ...application, capabilities: [capability] }), { target: "app" });
  assert.deepEqual(yield* session.invoke(storeSave.id, { b: 1 }), { ok: true, value: null });
  for (const input of [{ a: 1, b: 2 }, { a: 1, reserved: false }]) {
    assert.equal((yield* session.invoke(storeSave.id, input)).kind, "invalid-input");
  }
})));
`);
  assert.equal(program.status, 0, program.stderr);
  writeFileSync(out, "stale");
  const stale = generate(file, "effect", out, "--check");
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /stale/u);
  assert.equal(readFileSync(out, "utf-8"), "stale");
});

const KEYWORD_CASES = {
  type: { property: { type: "string" }, value: 1 },
  enum: { property: { enum: ["a", { b: [1] }] }, value: { b: [2] } },
  const: { property: { const: 1 }, value: 2 },
  minimum: { property: { minimum: 0 }, value: -1 },
  maximum: { property: { maximum: 9 }, value: 10 },
  exclusiveMinimum: { property: { exclusiveMinimum: 0 }, value: 0 },
  exclusiveMaximum: { property: { exclusiveMaximum: 9 }, value: 9 },
  minLength: { property: { minLength: 2 }, value: "é" },
  maxLength: { property: { maxLength: 2 }, value: "abc" },
  pattern: { property: { pattern: "^a+$" }, value: "ab" },
  properties: { property: { properties: { on: { type: "boolean" } } }, value: { on: "yes" }, at: "properties.on" },
  required: { property: { required: ["on"] }, value: {} },
  additionalProperties: { property: { properties: { on: {} }, additionalProperties: false }, value: { on: 1, off: 2 }, at: "additionalProperties.off" },
  items: { property: { items: { type: "integer" } }, value: [1, 1.5], at: "items.1" },
  minItems: { property: { minItems: 1 }, value: [] },
  maxItems: { property: { maxItems: 1 }, value: [1, 2] },
  ref: { property: { $ref: "#/$defs/Word" }, value: "" },
  allOf: { property: { allOf: [{ minimum: 0 }, { maximum: 9 }] }, value: 10 },
  anyOf: { property: { anyOf: [{ type: "string" }, { type: "boolean" }] }, value: 1 },
  oneOf: { property: { oneOf: [{ minimum: 0 }, { maximum: 9 }] }, value: 5 },
  not: { property: { not: { type: "null" } }, value: null },
};

test("generate --core ts writes a check for each keyword that it supports, and a session of core-ts rejects a value that breaks it", (t) => {
  const { file, out } = folderOf(t);
  const properties = Object.fromEntries(Object.entries(KEYWORD_CASES).map(([keyword, { property }]) => [keyword, property]));
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    $defs: { Word: { type: "string", minLength: 1, description: "A word.", title: "Word", examples: ["a"], "x-note": "annotations" } },
    capabilities: { "store.save": {
      description: "Save a value of each kind.",
      audience: ["app"],
      input: { type: "object", properties: { ...properties, since: { type: "string", format: "date-time" } } },
    } },
  }));
  const written = generate(file, "ts", out);
  assert.equal(written.status, 0, written.stderr);
  const current = generate(file, "ts", out, "--check");
  assert.equal(current.status, 0, current.stderr);

  const program = runInExample(readFileSync(out, "utf-8") + `
import assert from "node:assert/strict";
import { createSession, defineApp, defineCapability, ok } from "@acid-cat/core-ts";
const cases = ${JSON.stringify(Object.entries(KEYWORD_CASES).map(([keyword, { value, ...rest }]) => ({ keyword, value, at: "at" in rest ? rest.at : keyword })))};
const capability = defineCapability({ ...storeSave, run: () => ok(null) });
await using session = createSession(defineApp({ ...application, capabilities: [capability] }), { target: "app", context: {} });
assert.deepEqual(await session.invoke(storeSave.id, { since: "not a date", properties: { on: true } }), { ok: true, value: null });
for (const { keyword, value, at } of cases) {
  const outcome = await session.invoke(storeSave.id, { [keyword]: value });
  assert.equal("kind" in outcome && outcome.kind, "invalid-input", keyword);
  assert.ok("message" in outcome && outcome.message.startsWith(at + ": "), keyword);
}
`);
  assert.equal(program.status, 0, program.stderr);
});

test("generate --core ts stops at a keyword that it cannot check, and writes no file", (t) => {
  const { file, out } = folderOf(t);
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    capabilities: { "store.save": {
      description: "Save a list of different values.",
      audience: ["app"],
      input: { type: "object", properties: { values: { type: "array", uniqueItems: true } } },
    } },
  }));
  const result = generate(file, "ts", out);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /store\.save input: .*uniqueItems/u);
  assert.equal(existsSync(out), false);
});
