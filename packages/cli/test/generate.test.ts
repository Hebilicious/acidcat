import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { generate as generateSource, generateBlood, generateEffect, generateGo, generateRust, generateTs, GenerateError } from "../src/index.ts";
import type { Catalog } from "../src/index.ts";
import { KEYWORDS } from "../../toolkit/src/generate/keywords.ts";
import { bundledProgram } from "./bundled-program.ts";

function folderOf(t: TestContext) {
  const temporary = fileURLToPath(new URL("../../../.tmp/", import.meta.url));
  mkdirSync(temporary, { recursive: true });
  const folder = mkdtempSync(join(temporary, "generate-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return { folder, file: join(folder, "catalog.json"), out: join(folder, "declarations.ts") };
}

const generate = (file: string, core: string, out: string, ...flags: string[]) =>
  spawnSync(process.execPath, [bundledProgram("src/main.ts"), "generate", core, file, "--out", out, ...flags], { encoding: "utf-8" });

const filter = (field: string, values: object) => ({
  properties: { field: { const: field }, op: { enum: ["=", "!="] }, values: { items: values, minItems: 1, type: "array" } },
  required: ["field", "op", "values"],
  type: "object",
});

const runInExample = (source: string) =>
  spawnSync(process.execPath, ["--input-type=module-typescript"], { cwd: new URL("../../../examples/aircon/", import.meta.url), input: source, encoding: "utf-8" });

test("generate checks its output without writing and validates a JSON value that Effect cannot represent", (t) => {
  const { file, out } = folderOf(t);
  const closed = { type: "object", properties: { answer: { type: "string" } }, required: ["answer"], additionalProperties: false };
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    capabilities: { "store.save": {
      description: "Save an object with exactly one of the two keys.",
      audience: ["app"],
      input: { type: "object", oneOf: [{ required: ["a"] }, { required: ["b"] }], not: { required: ["reserved"] } },
    }, "store.ask": {
      description: "Give an answer.",
      audience: ["app"],
      output: closed,
      state: closed,
    } },
    events: { "store.asked": { description: "An answer was given.", audience: ["app"], payload: closed } },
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
import { App, Capability, Event, Session } from "@acid-cat/core-effect";
import { Effect, Exit, Stream, SubscriptionRef } from "effect";
const capability = Capability.make({ ...storeSave, run: () => Effect.succeed(null) });
const extra = { answer: "Yes.", extra: true };
const ask = Capability.make({ ...storeAsk, state: { schema: storeAsk.state.schema, value: SubscriptionRef.make(extra) }, run: () => Effect.succeed(extra) });
const asked = Event.make({ ...storeAsked, subscribe: () => Stream.make({ data: extra }) });
await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const session = yield* Session.make(App.make({ ...application, capabilities: [capability, ask], events: [asked] }), { target: "app" });
  assert.deepEqual(yield* session.invoke(storeSave.id, { b: 1 }), { ok: true, value: null });
  for (const input of [{ a: 1, b: 2 }, { a: 1, reserved: false }]) {
    assert.equal((yield* session.invoke(storeSave.id, input)).kind, "invalid-input");
  }
  assert.equal((yield* session.invoke(storeAsk.id, {})).kind, "internal");
  assert.ok(Exit.isFailure(yield* Effect.exit(Stream.runHead(session.state(storeAsk.id)))));
  assert.equal((yield* Effect.flip(Stream.runDrain(yield* session.subscribe(storeAsked.id, {})))).kind, "internal");
})));
`);
  assert.equal(program.status, 0, program.stderr);
  writeFileSync(out, "stale");
  const stale = generate(file, "effect", out, "--check");
  assert.equal(stale.status, 1);
  assert.equal(stale.stderr, "");
  assert.match(stale.stdout, /stale/u);
  assert.equal(readFileSync(out, "utf-8"), "stale");
});

const CONDITIONAL: unknown = JSON.parse('{ "if": { "type": "string" }, "then": { "minLength": 2 }, "else": { "type": "number" } }');

const KEYWORD_CASES = {
  type: { property: { type: "string" }, value: 1 },
  enum: { property: { enum: ["a", { b: [1] }] }, value: { b: [2] } },
  const: { property: { const: [1] }, value: [2] },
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
  multipleOf: { property: { multipleOf: 0.5 }, value: 1.2 },
  uniqueItems: { property: { uniqueItems: true }, value: [{ a: [1] }, { a: [1] }] },
  minProperties: { property: { minProperties: 1 }, value: {} },
  maxProperties: { property: { maxProperties: 1 }, value: { a: 1, b: 2 } },
  propertyNames: { property: { propertyNames: { pattern: "^[a-z]+$" } }, value: { Up: 1 }, at: "propertyNames.Up" },
  patternProperties: { property: { patternProperties: { "^n_": { type: "number" } }, additionalProperties: false }, value: { n_a: "1" }, at: "patternProperties.n_a" },
  prefixItems: { property: { type: "array", prefixItems: [{ type: "string" }], items: { type: "integer" } }, value: ["a", "b"], at: "prefixItems.1" },
  contains: { property: { contains: { type: "string" } }, value: [1] },
  minContains: { property: { contains: { type: "string" }, minContains: 2 }, value: ["a", 1] },
  maxContains: { property: { contains: { type: "string" }, maxContains: 1 }, value: ["a", "b"] },
  dependentRequired: { property: { dependentRequired: { a: ["b"] } }, value: { a: 1 } },
  dependentSchemas: { property: { dependentSchemas: { a: { required: ["b"] } } }, value: { a: 1 } },
  if: { property: CONDITIONAL, value: "a" },
  else: { property: CONDITIONAL, value: true },
};

test("generate ts and generate effect write a check for each keyword that they support, and a session of each core rejects a value that breaks it", (t) => {
  const { folder, file, out } = folderOf(t);
  const properties = Object.fromEntries(Object.entries(KEYWORD_CASES).map(([keyword, { property }]) => [keyword, property]));
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    $defs: { Word: { type: "string", minLength: 1, description: "A word.", title: "Word", examples: ["a"], "x-note": "annotations" } },
    capabilities: { "store.save": {
      description: "Save a value of each kind.",
      audience: ["app"],
      input: { type: "object", properties: { ...properties, since: { type: "string", format: "date-time" } } },
    }, "store.round": {
      description: "Save a price in tenths.",
      audience: ["app"],
      input: { type: "object", properties: { price: { type: "number", multipleOf: 0.1 } } },
    } },
  }));
  const written = generate(file, "ts", out);
  assert.equal(written.status, 0, written.stderr);
  const current = generate(file, "ts", out, "--check");
  assert.equal(current.status, 0, current.stderr);
  const used = new Set(Object.values(KEYWORD_CASES).flatMap(({ property }) => (typeof property === "object" && property !== null ? Object.keys(property) : [])));
  assert.deepEqual([...KEYWORDS].filter((keyword) => !used.has(keyword)), []);
  assert.match(readFileSync(out, "utf-8"), /readonly "prefixItems"\?: readonly \[string\?, \.\.\.number\[\]\];/u);
  const rust = generate(file, "rust", join(folder, "catalog.rs"));
  assert.equal(rust.status, 0, rust.stderr);
  const go = generate(file, "go", join(folder, "catalog.go"));
  assert.equal(go.status, 0, go.stderr);
  assert.match(readFileSync(join(folder, "catalog.go"), "utf-8"), /^package catalog$/mu);
  const goNamed = generate(file, "go", join(folder, "acidcatgen", "catalog.go"));
  assert.equal(goNamed.status, 0, goNamed.stderr);
  assert.match(readFileSync(join(folder, "acidcatgen", "catalog.go"), "utf-8"), /^package acidcatgen$/mu);
  const goKeywordDir = generate(file, "go", join(folder, "func", "catalog.go"));
  assert.equal(goKeywordDir.status, 0, goKeywordDir.stderr);
  assert.match(readFileSync(join(folder, "func", "catalog.go"), "utf-8"), /^package catalog$/mu);
  const cases = JSON.stringify(Object.entries(KEYWORD_CASES).map(([keyword, { value, ...rest }]) => ({ keyword, value, at: "at" in rest ? rest.at : keyword })));

  const effect = join(folder, "effect.ts");
  const writtenEffect = generate(file, "effect", effect);
  assert.equal(writtenEffect.status, 0, writtenEffect.stderr);
  const effectProgram = runInExample(readFileSync(effect, "utf-8") + `
import assert from "node:assert/strict";
import { App, Capability, Session } from "@acid-cat/core-effect";
import { Effect } from "effect";
const capability = Capability.make({ ...storeSave, run: () => Effect.succeed(null) });
const round = Capability.make({ ...storeRound, run: () => Effect.succeed(null) });
await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const session = yield* Session.make(App.make({ ...application, capabilities: [capability, round] }), { target: "app" });
  assert.deepEqual(yield* session.invoke(storeRound.id, { price: 0.5 }), { ok: true, value: null });
  assert.equal((yield* session.invoke(storeRound.id, { price: 0.3 })).kind, "invalid-input");
  assert.deepEqual(yield* session.invoke(storeSave.id, { since: "not a date", properties: { on: true } }), { ok: true, value: null });
  for (const { keyword, value } of ${cases}) {
    assert.equal((yield* session.invoke(storeSave.id, { [keyword]: value })).kind, "invalid-input", keyword);
  }
})));
`);
  assert.equal(effectProgram.status, 0, effectProgram.stderr);

  const program = runInExample(readFileSync(out, "utf-8") + `
import assert from "node:assert/strict";
import { createSession, defineApp, defineCapability, ok } from "@acid-cat/core-ts";
const cases = ${cases};
const capability = defineCapability({ ...storeSave, run: () => ok(null) });
const round = defineCapability({ ...storeRound, run: () => ok(null) });
await using session = createSession(defineApp({ ...application, capabilities: [capability, round] }), { target: "app", context: {} });
assert.deepEqual(await session.invoke(storeRound.id, { price: 0.5 }), { ok: true, value: null });
const fraction = await session.invoke(storeRound.id, { price: 0.3 });
assert.equal("kind" in fraction && fraction.kind, "invalid-input");
assert.deepEqual(await session.invoke(storeSave.id, { since: "not a date", properties: { on: true } }), { ok: true, value: null });
const sparse = await session.invoke(storeSave.id, { const: Array(1) });
assert.equal("kind" in sparse && sparse.kind, "invalid-input");
for (const { keyword, value, at } of cases) {
  const outcome = await session.invoke(storeSave.id, { [keyword]: value });
  assert.equal("kind" in outcome && outcome.kind, "invalid-input", keyword);
  assert.ok("message" in outcome && outcome.message.startsWith(at + ": "), keyword);
}
`);
  assert.equal(program.status, 0, program.stderr);
});

test("generate ts and generate effect write a file that passes the strict type check for each form of schema and declaration", (t) => {
  const { folder, file } = folderOf(t);
  const closed = (properties: object, required: readonly string[]) => ({ type: "object", properties, required, additionalProperties: false });
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    $defs: {
      Note: { description: "A note with no keyword to check." },
      Tree: closed({ name: { type: "string" }, children: { type: "array", items: { $ref: "#/$defs/Tree" } } }, ["name"]),
      Value: { oneOf: [
        closed({}, []),
        closed({ fields: { type: "object", additionalProperties: { $ref: "#/$defs/Value" } } }, ["fields"]),
        { type: "array", items: { $ref: "#/$defs/Value" } },
      ] },
      Word: { type: "string", minLength: 1 },
      StoreSaveInput: { type: "integer" },
    },
    capabilities: {
      "store.save": {
        description: "Save a value of each form.",
        audience: ["app"],
        input: closed({
          note: { $ref: "#/$defs/Note" },
          tree: { $ref: "#/$defs/Tree" },
          value: { $ref: "#/$defs/Value" },
          word: { $ref: "#/$defs/Word", maxLength: 9 },
          alias: { $ref: "#/$defs/StoreSaveInput" },
          choice: { oneOf: [{ type: "string" }, { type: "integer" }] },
          either: { anyOf: [{ type: "boolean" }, { type: "null" }] },
          both: { allOf: [{ type: "number", minimum: 0, exclusiveMaximum: 10 }, { maximum: 9, exclusiveMinimum: -1 }] },
          other: { not: { type: "string" } },
          level: { enum: ["low", { high: [1] }] },
          fixed: { const: { a: [1, 2] } },
          list: { const: [1, "two"] },
          tags: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 3 },
          code: { type: "string", minLength: 2, maxLength: 8, pattern: "^[a-z]+$" },
          "max-age": { type: "integer" },
          "1st": { type: "boolean" },
          class: { type: "string" },
          default: { type: "number" },
          labels: { type: "object", additionalProperties: { description: "Any label." } },
          page: { type: "string", contentMediaType: "text/plain", contentEncoding: "base64", contentSchema: { type: "object" } },
          every: { allOf: Object.values(KEYWORD_CASES).map(({ property }) => property) },
        }, ["tree", "class"]),
        output: { not: {} },
        failures: { Busy: closed({ retryAfterSeconds: { type: "integer", minimum: 1 } }, ["retryAfterSeconds"]) },
        state: { $ref: "#/$defs/Tree" },
      },
      "store.ping": { description: "Check that the store answers.", audience: ["app"] },
    },
    events: { "store.saved": {
      description: "A value was saved.",
      audience: ["app"],
      input: { type: "object", properties: { since: { type: "string", format: "date-time" } } },
      payload: closed({ note: { $ref: "#/$defs/Note" } }, ["note"]),
    } },
  }));
  for (const core of ["ts", "effect"]) {
    const written = generate(file, core, join(folder, `${core}.ts`));
    assert.equal(written.status, 0, written.stderr);
  }
  symlinkSync(fileURLToPath(new URL("../../../examples/aircon/node_modules", import.meta.url)), join(folder, "node_modules"));
  writeFileSync(join(folder, "tsconfig.json"), JSON.stringify({ extends: fileURLToPath(new URL("../../../tsconfig.base.json", import.meta.url)), include: ["ts.ts", "effect.ts"] }));
  const compiler = spawnSync(process.execPath, [fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url)), "-p", folder], { encoding: "utf-8" });
  assert.equal(compiler.status, 0, compiler.stdout + compiler.stderr);
});

test("generate refuses the same keywords for each core, names the keyword and the place, and writes no file", (t) => {
  const { file, out } = folderOf(t);
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    capabilities: { "store.save": {
      description: "Save a list of different values.",
      audience: ["app"],
      input: { type: "object", properties: { values: { type: "array", prefixItems: [{}], unevaluatedItems: false } } },
    } },
  }));
  for (const core of ["ts", "effect", "rust", "go"]) {
    const result = generate(file, core, out);
    assert.equal(result.status, 1, core);
    assert.equal(result.stderr, "", core);
    assert.match(result.stdout, new RegExp(`store\\.save input: acid-cat generate ${core} cannot check the keyword unevaluatedItems`, "u"));
    assert.equal(existsSync(out), false, core);
  }
});

function runRust(folder: string, main: string) {
  const core = fileURLToPath(new URL("../../core-rust/", import.meta.url));
  copyFileSync(join(core, "Cargo.lock"), join(folder, "Cargo.lock"));
  writeFileSync(join(folder, "Cargo.toml"), `[package]
name = "generated"
version = "0.0.0"
edition = "2024"
publish = false

[dependencies]
acid-cat-core = { path = ${JSON.stringify(core)} }
bytes = "1"
http = "1"
http-body-util = "0.1"
serde = { version = "1", features = ["derive"] }
serde_json = { version = "1", features = ["preserve_order"] }
tokio = { version = "1", features = ["macros", "rt-multi-thread", "sync"] }
tokio-util = "0.7"

[workspace]
`);
  writeFileSync(join(folder, "src", "main.rs"), main);
  return spawnSync("cargo", ["run", "--quiet"], {
    cwd: folder,
    env: { ...process.env, CARGO_TARGET_DIR: join(core, "target") },
    encoding: "utf-8",
  });
}

test("generate rust gives a schema with no Rust form the type serde_json::Value, and core-rust still rejects a value that breaks it", (t) => {
  const { folder, file } = folderOf(t);
  const out = join(folder, "src", "catalog.rs");
  mkdirSync(join(folder, "src"));
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["rust"] } },
    capabilities: { "store.save": {
      description: "Save an object with exactly one of the two keys.",
      audience: ["app"],
      input: {
        type: "object",
        properties: {
          value: { type: "object", oneOf: [{ required: ["a"] }, { required: ["b"] }] },
          page: { type: "string", contentMediaType: "text/plain", contentEncoding: "base64", contentSchema: { type: "object" } },
        },
        required: ["value"],
      },
    } },
  }));
  const written = generate(file, "rust", out);
  assert.equal(written.status, 0, written.stderr);
  assert.match(readFileSync(out, "utf-8"), /pub value: serde_json::Value,/u);
  assert.match(readFileSync(out, "utf-8"), /pub page: Option<String>,/u);

  const program = runRust(folder, `mod catalog;

use std::sync::Arc;

use acid_cat_core::{Kind, Outcome, Session};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

#[tokio::main]
async fn main() {
    let save = catalog::store_save::<()>().run(|catalog::StoreSaveInput { value, .. }, _| async move {
        let _: Value = value;
        Ok(())
    });
    let app = catalog::application().capability(save).build().expect("the application conforms");
    let session = Session::open(&app, "app", Arc::new(()));
    let cancel = CancellationToken::new();
    assert_eq!(session.invoke("store.save", json!({ "value": { "b": 1 } }), &cancel).await, Outcome::Value(Value::Null));
    let Outcome::CallFailure(failure) = session.invoke("store.save", json!({ "value": { "a": 1, "b": 2 } }), &cancel).await else {
        panic!("a value that matches both schemas of oneOf is not valid");
    };
    assert_eq!(failure.kind, Kind::InvalidInput);
}
`);
  assert.equal(program.status, 0, program.stderr);
});

test("generate rust types the filters of where as an enum tagged by field, with the typed op and values of each field, and a valid name for each field", (t) => {
  const { folder, file } = folderOf(t);
  const out = join(folder, "src", "catalog.rs");
  mkdirSync(join(folder, "src"));
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["rust"] } },
    $defs: { Mode: { type: "string", enum: ["cool", "heat"] } },
    capabilities: { "rooms.count": {
      description: "Count the rooms that match where.",
      audience: ["app"],
      input: { type: "object", properties: { where: { type: "array", items: { anyOf: [
        filter("mode", { $ref: "#/$defs/Mode" }),
        filter("size", { type: "string", enum: ["small", "large"] }),
        filter("floor", { type: "integer" }),
        filter("self", { type: "boolean" }),
        filter("2nd", { type: "string" }),
        filter("tags", { type: "string" }),
      ] } } } },
      output: { type: "integer" },
    } },
  }));
  const written = generate(file, "rust", out);
  assert.equal(written.status, 0, written.stderr);
  assert.match(readFileSync(out, "utf-8"), /pub r#where: Option<Vec<RoomsCountInputWhereItem>>,/u);

  const program = runRust(folder, `mod catalog;

use std::sync::Arc;

use acid_cat_core::{Outcome, Session};
use catalog::{Mode, RoomsCountInputWhereItem, RoomsCountInputWhereItemSize};
use serde_json::json;
use tokio_util::sync::CancellationToken;

#[tokio::main]
async fn main() {
    let count = catalog::rooms_count::<()>().run(move |catalog::RoomsCountInput { r#where }, _| async move {
        let rooms: Vec<(Mode, RoomsCountInputWhereItemSize, i64, Vec<String>)> = vec![
            (Mode::Cool, RoomsCountInputWhereItemSize::Small, 1, vec!["corner".into()]),
            (Mode::Heat, RoomsCountInputWhereItemSize::Large, 2, vec!["quiet".into()]),
            (Mode::Cool, RoomsCountInputWhereItemSize::Large, 3, vec!["corner".into(), "quiet".into()]),
        ];
        let filters = r#where.unwrap_or_default();
        let keeps = |(mode, size, floor, tags): &(Mode, RoomsCountInputWhereItemSize, i64, Vec<String>)| filters.iter().all(|filter| match filter {
            RoomsCountInputWhereItem::Mode { op, values } => op.keeps(values, mode),
            RoomsCountInputWhereItem::Size { op, values } => op.keeps(values, size),
            RoomsCountInputWhereItem::Floor { op, values } => op.keeps(values, floor),
            RoomsCountInputWhereItem::Self2 { op, values } => op.keeps(values, &(*floor > 1)),
            RoomsCountInputWhereItem::Field2nd { op, values } => op.keeps(values, &floor.to_string()),
            RoomsCountInputWhereItem::Tags { op, values } => op.keeps_list(values, tags),
        });
        Ok(rooms.iter().filter(|room| keeps(room)).count() as i64)
    });
    let app = catalog::application().capability(count).build().expect("the application conforms");
    let session = Session::open(&app, "app", Arc::new(()));
    let cancel = CancellationToken::new();
    let filters = json!({ "where": [
        { "field": "mode", "op": "=", "values": ["cool"] },
        { "field": "size", "op": "!=", "values": ["small"] },
        { "field": "floor", "op": "=", "values": [2, 3] },
        { "field": "self", "op": "=", "values": [true] },
        { "field": "2nd", "op": "!=", "values": ["2"] },
        { "field": "tags", "op": "=", "values": ["quiet"] },
    ] });
    assert_eq!(session.invoke("rooms.count", filters, &cancel).await, Outcome::Value(json!(1)));
    assert_eq!(session.invoke("rooms.count", json!({}), &cancel).await, Outcome::Value(json!(3)));
}
`);
  assert.equal(program.status, 0, program.stderr);
});

test("generate ts and generate effect type the filters of where as a union by field, with the type of the values of each field", (t) => {
  const { folder, file } = folderOf(t);
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    $defs: { Mode: { type: "string", enum: ["cool", "heat"] } },
    capabilities: { "rooms.count": {
      description: "Count the rooms that match where.",
      audience: ["app"],
      input: { type: "object", properties: { where: { type: "array", items: { anyOf: [filter("mode", { $ref: "#/$defs/Mode" }), filter("floor", { type: "integer" }), filter("level", { type: "integer" })] } } } },
      output: { type: "integer" },
    } },
  }));
  for (const core of ["ts", "effect"]) {
    const written = generate(file, core, join(folder, `${core}.ts`));
    assert.equal(written.status, 0, written.stderr);
    writeFileSync(join(folder, `use-${core}.ts`), `import type { RoomsCountInput } from "./${core}.ts";

export const filters: RoomsCountInput = { where: [{ field: "mode", op: "=", values: ["cool"] }, { field: "floor", op: "!=", values: [1, 2] }] };
// @ts-expect-error The values of the field mode are modes, not numbers.
export const wrongValue: RoomsCountInput = { where: [{ field: "mode", op: "=", values: [1] }] };
// @ts-expect-error The op of a filter is = or !=.
export const wrongOp: RoomsCountInput = { where: [{ field: "floor", op: ">=", values: [1] }] };
`);
  }
  const effect = readFileSync(join(folder, "effect.ts"), "utf8");
  assert.equal(effect.split('Schema.Literals(["=", "!="])').length - 1, 1, "the three fields share the operator schema");
  assert.equal(effect.split("Schema.Array(Schema.Int)").length - 1, 1, "floor and level share the integer values schema");
  const program = runInExample(readFileSync(join(folder, "ts.ts"), "utf8") + `
import assert from "node:assert/strict";
const validate = (field, value) => RoomsCountInput["~standard"].validate({ where: [{ field, op: "=", values: [value] }] });
for (const field of ["level", "floor"]) {
  assert.ok("value" in validate(field, 2));
  assert.ok("issues" in validate(field, "cool"));
}
assert.ok("issues" in validate("mode", 2));
assert.ok("issues" in validate("unknown", 2));
assert.ok("issues" in RoomsCountInput["~standard"].validate({ where: [{ op: "=", values: [2] }] }));
assert.ok("issues" in RoomsCountInput["~standard"].validate({ where: [{ field: "level", op: ">=", values: [2] }] }));
`);
  assert.equal(program.status, 0, program.stderr);
  symlinkSync(fileURLToPath(new URL("../../../examples/aircon/node_modules", import.meta.url)), join(folder, "node_modules"));
  writeFileSync(join(folder, "tsconfig.json"), JSON.stringify({ extends: fileURLToPath(new URL("../../../tsconfig.base.json", import.meta.url)), include: ["ts.ts", "effect.ts", "use-ts.ts", "use-effect.ts"] }));
  const compiler = spawnSync(process.execPath, [fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url)), "-p", folder], { encoding: "utf-8" });
  assert.equal(compiler.status, 0, compiler.stdout + compiler.stderr);
});

test("generate rust leaves out the _tag property of a failure schema, inline and through $defs, gives each empty failure type its own struct, and the failures keep their _tag", (t) => {
  const { folder, file } = folderOf(t);
  const out = join(folder, "src", "catalog.rs");
  mkdirSync(join(folder, "src"));
  const tagged = (tag: string, properties: object, required: readonly string[]) =>
    ({ type: "object", properties: { _tag: { type: "string", const: tag }, ...properties }, required: ["_tag", ...required] });
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["rust"] } },
    $defs: { HumanOnly: tagged("HumanOnly", { reason: { type: "string" } }, ["reason"]), Paused: { type: "object" }, Stopped: { type: "object" } },
    capabilities: { "store.save": {
      description: "Save a value, or tell why not.",
      audience: ["app"],
      input: { type: "object", properties: { busy: { type: "boolean" } }, required: ["busy"] },
      failures: { Busy: tagged("Busy", { retryAfter: { type: "integer" } }, ["retryAfter"]), HumanOnly: { $ref: "#/$defs/HumanOnly" } },
    }, "store.stop": {
      description: "Stop the store, or tell why not.",
      audience: ["app"],
      failures: { Paused: { $ref: "#/$defs/Paused" }, Stopped: { $ref: "#/$defs/Stopped" } },
    } },
  }));
  const written = generate(file, "rust", out);
  assert.equal(written.status, 0, written.stderr);

  const program = runRust(folder, `mod catalog;

use std::sync::Arc;

use acid_cat_core::{Outcome, Session, fail};
use catalog::{FailureBusyOrHumanOnly, FailurePausedOrStopped, HumanOnly, Paused, Stopped};
use serde_json::json;
use tokio_util::sync::CancellationToken;

#[tokio::main]
async fn main() {
    let save = catalog::store_save::<()>().run(|catalog::StoreSaveInput { busy }, _| async move {
        if busy {
            fail(FailureBusyOrHumanOnly::Busy { retry_after: 3 })
        } else {
            fail(HumanOnly { reason: "Ask a person.".into() }.into())
        }
    });
    let stop = catalog::store_stop::<()>().run(|(), _| async move { fail(Stopped {}.into()) });
    let app = catalog::application().capability(save).capability(stop).build().expect("the application conforms");
    let session = Session::open(&app, "app", Arc::new(()));
    let cancel = CancellationToken::new();
    assert_eq!(session.invoke("store.stop", json!({}), &cancel).await, Outcome::Failure(json!({ "_tag": "Stopped" })));
    assert_eq!(FailurePausedOrStopped::from(Paused {}), FailurePausedOrStopped::Paused(Paused {}));
    let busy = json!({ "_tag": "Busy", "retryAfter": 3 });
    let human = json!({ "_tag": "HumanOnly", "reason": "Ask a person." });
    assert_eq!(session.invoke("store.save", json!({ "busy": true }), &cancel).await, Outcome::Failure(busy.clone()));
    assert_eq!(session.invoke("store.save", json!({ "busy": false }), &cancel).await, Outcome::Failure(human.clone()));
    for failure in [busy, human] {
        let read: FailureBusyOrHumanOnly = serde_json::from_value(failure.clone()).expect("the failure reads");
        assert_eq!(serde_json::to_value(read).expect("the failure writes"), failure);
    }
}
`);
  assert.equal(program.status, 0, program.stderr);
});

function runGo(folder: string, main: string) {
  const core = fileURLToPath(new URL("../../core-go/", import.meta.url));
  const catalogGo = fileURLToPath(new URL("../../catalog/go/", import.meta.url));
  copyFileSync(join(core, "go.sum"), join(folder, "go.sum"));
  writeFileSync(join(folder, "go.mod"), `module generated

go 1.26.0

require github.com/Hebilicious/acidcat/packages/core-go v0.0.0

replace (
	github.com/Hebilicious/acidcat/packages/catalog/go => ${catalogGo}
	github.com/Hebilicious/acidcat/packages/core-go => ${core}
)
`);
  writeFileSync(join(folder, "main.go"), main);
  return spawnSync("go", ["run", "-mod=mod", "."], { cwd: folder, encoding: "utf-8" });
}

test("generate go gives a schema with no Go form the type any, passes gofmt, and core-go still rejects a value that breaks it", (t) => {
  const { folder, file } = folderOf(t);
  const out = join(folder, "catalog", "catalog_generated.go");
  mkdirSync(join(folder, "catalog"));
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["go"] } },
    capabilities: { "store.save": {
      description: "Save an object with exactly one of the two keys.",
      audience: ["app"],
      input: {
        type: "object",
        properties: {
          value: { type: "object", oneOf: [{ required: ["a"] }, { required: ["b"] }] },
          page: { type: "string", contentMediaType: "text/plain", contentEncoding: "base64", contentSchema: { type: "object" } },
        },
        required: ["value"],
      },
    } },
  }));
  const written = generate(file, "go", out);
  assert.equal(written.status, 0, written.stderr);
  const formatted = spawnSync("gofmt", ["-l", out], { encoding: "utf-8" });
  assert.equal(formatted.status, 0, formatted.stderr);
  assert.equal(formatted.stdout.trim(), "", "generated Go file is already gofmt-formatted");
  const source = readFileSync(out, "utf-8");
  assert.match(source, /Value any\s+`json:"value"`/u);
  assert.match(source, /Page\s+\*string\s+`json:"page,omitempty"`/u);

  const program = runGo(folder, `package main

import (
	"context"
	"fmt"
	"os"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"generated/catalog"
)

func main() {
	save := catalog.StoreSave[struct{}]().Run(func(_ context.Context, in catalog.StoreSaveInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (acidcat.NoOutput, error) {
		var _ any = in.Value
		return acidcat.NoOutput{}, nil
	})
	app, err := catalog.Application[struct{}]().Capability(save).Build()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	session := acidcat.OpenSession(app, "app", struct{}{})
	defer session.Close()
	okOut := session.Invoke(context.Background(), "store.save", map[string]any{"value": map[string]any{"b": 1}})
	if okOut.Kind != acidcat.OutcomeValue || okOut.Value != nil {
		fmt.Fprintf(os.Stderr, "expected nil value outcome, got %#v\\n", okOut)
		os.Exit(1)
	}
	badOut := session.Invoke(context.Background(), "store.save", map[string]any{"value": map[string]any{"a": 1, "b": 2}})
	if badOut.Kind != acidcat.OutcomeCallFailure || badOut.CallFailure.Kind != acidcat.KindInvalidInput {
		fmt.Fprintf(os.Stderr, "expected invalid-input, got %#v\\n", badOut)
		os.Exit(1)
	}
}
`);
  assert.equal(program.status, 0, program.stderr);
});

test("generate go types the filters of where and leaves out _tag on failures while keeping _tag on the wire", (t) => {
  const { folder, file } = folderOf(t);
  const out = join(folder, "catalog", "catalog_generated.go");
  mkdirSync(join(folder, "catalog"));
  const tagged = (tag: string, properties: object, required: readonly string[]) =>
    ({ type: "object", properties: { _tag: { type: "string", const: tag }, ...properties }, required: ["_tag", ...required] });
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["go"] } },
    $defs: {
      Mode: { type: "string", enum: ["cool", "heat"] },
      HumanOnly: tagged("HumanOnly", { reason: { type: "string" } }, ["reason"]),
      Paused: { type: "object" },
      Stopped: { type: "object" },
    },
    capabilities: {
      "rooms.count": {
        description: "Count the rooms that match where.",
        audience: ["app"],
        input: { type: "object", properties: { where: { type: "array", items: { anyOf: [
          filter("mode", { $ref: "#/$defs/Mode" }),
          filter("floor", { type: "integer" }),
          filter("2nd", { type: "string" }),
          filter("tags", { type: "string" }),
        ] } } } },
        output: { type: "integer" },
      },
      "store.save": {
        description: "Save a value, or tell why not.",
        audience: ["app"],
        input: { type: "object", properties: { busy: { type: "boolean" } }, required: ["busy"] },
        failures: { Busy: tagged("Busy", { retryAfter: { type: "integer" } }, ["retryAfter"]), HumanOnly: { $ref: "#/$defs/HumanOnly" } },
      },
      "store.restore": {
        description: "Restore the store from a backup.",
        audience: ["app"],
        failures: {
          BackupVersionIncompatibleWithCurrentStore: { type: "object" },
          BackupSignatureVerificationFailed: { type: "object" },
          BackupEncryptionKeyUnavailable: { type: "object" },
        },
      },
      "store.stop": {
        description: "Stop the store, or tell why not.",
        audience: ["app"],
        failures: { Paused: { $ref: "#/$defs/Paused" }, Stopped: { $ref: "#/$defs/Stopped" } },
      },
    },
  }));
  const written = generate(file, "go", out);
  assert.equal(written.status, 0, written.stderr);
  const formatted = spawnSync("gofmt", ["-l", out], { encoding: "utf-8" });
  assert.equal(formatted.status, 0, formatted.stderr);
  assert.equal(formatted.stdout.trim(), "", "generated Go file is already gofmt-formatted");

  const program = runGo(folder, `package main

import (
	"context"
	"fmt"
	"os"
	"strconv"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"generated/catalog"
)

func main() {
	type room struct {
		mode  catalog.Mode
		floor int64
		tags  []string
	}
	rooms := []room{
		{mode: catalog.ModeCool, floor: 1, tags: []string{"corner"}},
		{mode: catalog.ModeHeat, floor: 2, tags: []string{"quiet"}},
		{mode: catalog.ModeCool, floor: 3, tags: []string{"corner", "quiet"}},
	}
	count := catalog.RoomsCount[struct{}]().Run(func(_ context.Context, in catalog.RoomsCountInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (int64, error) {
		var matched int64
		for _, r := range rooms {
			keep := true
			for _, item := range in.Where {
				switch f := item.Filter.(type) {
				case catalog.RoomsCountInputWhereItemMode:
					keep = keep && acidcat.Keeps(f.Op, f.Values, r.mode)
				case catalog.RoomsCountInputWhereItemFloor:
					keep = keep && acidcat.Keeps(f.Op, f.Values, r.floor)
				case catalog.RoomsCountInputWhereItemField2nd:
					keep = keep && acidcat.Keeps(f.Op, f.Values, strconv.FormatInt(r.floor, 10))
				case catalog.RoomsCountInputWhereItemTags:
					keep = keep && acidcat.KeepsList(f.Op, f.Values, r.tags)
				}
			}
			if keep {
				matched++
			}
		}
		return matched, nil
	})
	save := catalog.StoreSave[struct{}]().Run(func(_ context.Context, in catalog.StoreSaveInput, call *acidcat.Call[struct{}, catalog.FailureBusyOrHumanOnly]) (acidcat.NoOutput, error) {
		if in.Busy {
			return acidcat.NoOutput{}, call.Fail(catalog.Busy{RetryAfter: 3})
		}
		return acidcat.NoOutput{}, call.Fail(catalog.HumanOnly{Reason: "Ask a person."})
	})
	stop := catalog.StoreStop[struct{}]().Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[struct{}, catalog.FailurePausedOrStopped]) (acidcat.NoOutput, error) {
		return acidcat.NoOutput{}, call.Fail(catalog.Stopped{})
	})
	app, err := catalog.Application[struct{}]().Capability(count).Capability(save).Capability(stop).Build()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	session := acidcat.OpenSession(app, "app", struct{}{})
	defer session.Close()

	filtered := session.Invoke(context.Background(), "rooms.count", map[string]any{
		"where": []any{
			map[string]any{"field": "mode", "op": "=", "values": []any{"cool"}},
			map[string]any{"field": "floor", "op": "=", "values": []any{2, 3}},
			map[string]any{"field": "2nd", "op": "!=", "values": []any{"2"}},
			map[string]any{"field": "tags", "op": "=", "values": []any{"quiet"}},
		},
	})
	if filtered.Kind != acidcat.OutcomeValue || !acidcat.JSONEqual(filtered.Value, 1) {
		fmt.Fprintf(os.Stderr, "expected 1, got %#v\\n", filtered)
		os.Exit(1)
	}
	all := session.Invoke(context.Background(), "rooms.count", map[string]any{})
	if all.Kind != acidcat.OutcomeValue || !acidcat.JSONEqual(all.Value, 3) {
		fmt.Fprintf(os.Stderr, "expected 3, got %#v\\n", all)
		os.Exit(1)
	}
	stopped := session.Invoke(context.Background(), "store.stop", map[string]any{})
	if stopped.Kind != acidcat.OutcomeFailure || !acidcat.JSONEqual(stopped.Failure, map[string]any{"_tag": "Stopped"}) {
		fmt.Fprintf(os.Stderr, "expected Stopped, got %#v\\n", stopped)
		os.Exit(1)
	}
	busy := session.Invoke(context.Background(), "store.save", map[string]any{"busy": true})
	if busy.Kind != acidcat.OutcomeFailure || !acidcat.JSONEqual(busy.Failure, map[string]any{"_tag": "Busy", "retryAfter": 3}) {
		fmt.Fprintf(os.Stderr, "expected Busy, got %#v\\n", busy)
		os.Exit(1)
	}
	decodedBusy, err := catalog.DecodeFailureBusyOrHumanOnly(busy.Failure)
	if err != nil || decodedBusy != (catalog.Busy{RetryAfter: 3}) {
		fmt.Fprintf(os.Stderr, "decode Busy failed: %#v, %v\\n", decodedBusy, err)
		os.Exit(1)
	}
	human := session.Invoke(context.Background(), "store.save", map[string]any{"busy": false})
	decodedHuman, err := catalog.DecodeFailureBusyOrHumanOnly(human.Failure)
	if err != nil || decodedHuman != (catalog.HumanOnly{Reason: "Ask a person."}) {
		fmt.Fprintf(os.Stderr, "decode HumanOnly failed: %#v, %v\\n", decodedHuman, err)
		os.Exit(1)
	}
}
`);
  assert.equal(program.status, 0, program.stderr);
});

test("generate handles closed failure schemas both declaring and omitting _tag consistently across ts, effect, rust and go", (t) => {
  const { folder, file } = folderOf(t);
  const closed = (properties: object, required: readonly string[]) => ({ type: "object", properties, required, additionalProperties: false });
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { api: { surfaces: ["http"] } },
    $defs: {
      Denied: closed({ _tag: { const: "Denied" }, reason: { type: "string" } }, ["_tag", "reason"]),
      Busy: closed({ retryAfter: { type: "integer" } }, ["retryAfter"]),
    },
    capabilities: {
      "items.get": {
        description: "Get an item or return a closed failure.",
        audience: ["api"],
        input: { type: "object", properties: { kind: { enum: ["NotFound", "Denied", "Busy", "ExtraTagged", "ExtraUntagged"] } }, required: ["kind"] },
        failures: {
          NotFound: closed({ _tag: { const: "NotFound" }, id: { type: "string" } }, ["_tag", "id"]),
          Denied: { $ref: "#/$defs/Denied" },
          Busy: { $ref: "#/$defs/Busy" },
        },
      },
    },
  }));
  assert.equal(spawnSync(process.execPath, [bundledProgram("src/main.ts"), "format", "write", file], { encoding: "utf-8" }).status, 0);
  const canonical = readFileSync(file, "utf-8");

  const tsOut = join(folder, "ts.ts");
  const effectOut = join(folder, "effect.ts");
  assert.equal(generate(file, "ts", tsOut).status, 0);
  assert.equal(generate(file, "effect", effectOut).status, 0);
  symlinkSync(fileURLToPath(new URL("../../../examples/aircon/node_modules", import.meta.url)), join(folder, "node_modules"));
  writeFileSync(join(folder, "tsconfig.json"), JSON.stringify({ extends: fileURLToPath(new URL("../../../tsconfig.base.json", import.meta.url)), include: ["ts.ts", "effect.ts"] }));
  const compiler = spawnSync(process.execPath, [fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url)), "-p", folder], { encoding: "utf-8" });
  assert.equal(compiler.status, 0, compiler.stdout + compiler.stderr);

  const cases = [
    ["NotFound", { _tag: "NotFound", id: "a" }],
    ["Denied", { _tag: "Denied", reason: "no" }],
    ["Busy", { _tag: "Busy", retryAfter: 3 }],
  ] as const;
  const post = (kind: string) => `new Request("http://example/capabilities/items.get", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: ${kind} }) })`;

  const tsProgram = runInExample(readFileSync(tsOut, "utf-8") + `
import assert from "node:assert/strict";
import { defineApp, defineCapability, fail, httpHandler, renderCatalog } from "@acid-cat/core-ts";

const cap = defineCapability({
  ...itemsGet,
  run: ({ kind }) =>
    kind === "NotFound" ? fail({ _tag: "NotFound", id: "a" })
    : kind === "Denied" ? fail({ _tag: "Denied", reason: "no" })
    : kind === "Busy" ? fail({ _tag: "Busy", retryAfter: 3 })
    : fail((kind === "ExtraTagged" ? { _tag: "NotFound", id: "a", extra: true } : { _tag: "Busy", retryAfter: 3, extra: true }) as never),
});
const app = defineApp({ ...application, capabilities: [cap] });
assert.equal(renderCatalog(app), ${JSON.stringify(canonical)});
const handle = httpHandler(app, { target: "api", context: {}, onDefect: () => {} });
for (const [kind, error] of ${JSON.stringify(cases)}) {
  const res = await handle(${post("kind")});
  assert.equal(res.status, 200, kind);
  assert.deepEqual(await res.json(), { ok: false, error }, kind);
}
for (const kind of ["ExtraTagged", "ExtraUntagged"]) assert.equal((await handle(${post("kind")})).status, 500, kind);
`);
  assert.equal(tsProgram.status, 0, tsProgram.stderr);

  const effectProgram = runInExample(readFileSync(effectOut, "utf-8") + `
import assert from "node:assert/strict";
import { App, Capability, Http } from "@acid-cat/core-effect";
import { Effect } from "effect";

const cap = Capability.make({
  ...itemsGet,
  run: ({ kind }) =>
    kind === "NotFound" ? Effect.fail({ _tag: "NotFound" as const, id: "a" })
    : kind === "Denied" ? Effect.fail({ _tag: "Denied" as const, reason: "no" })
    : kind === "Busy" ? Effect.fail({ _tag: "Busy" as const, retryAfter: 3 })
    : Effect.fail((kind === "ExtraTagged" ? { _tag: "NotFound", id: "a", extra: true } : { _tag: "Busy", retryAfter: 3, extra: true }) as never),
});
const built = App.make({ ...application, capabilities: [cap] });
assert.equal(App.render(built), ${JSON.stringify(canonical)});
await Effect.runPromise(Effect.gen(function* () {
  for (const [kind, error] of ${JSON.stringify(cases)}) {
    const res = yield* Http.handle(built, ${post("kind")}, { target: "api", onDefect: () => {} });
    assert.equal(res.status, 200, kind);
    assert.deepEqual(yield* Effect.promise(() => res.json()), { ok: false, error }, kind);
  }
  for (const kind of ["ExtraTagged", "ExtraUntagged"]) {
    assert.equal((yield* Http.handle(built, ${post("kind")}, { target: "api", onDefect: () => {} })).status, 500, kind);
  }
}));
`);
  assert.equal(effectProgram.status, 0, effectProgram.stderr);

  const rustFolder = join(folder, "rust");
  mkdirSync(join(rustFolder, "src"), { recursive: true });
  const rustOut = join(rustFolder, "src", "catalog.rs");
  assert.equal(generate(file, "rust", rustOut).status, 0);
  assert.doesNotMatch(readFileSync(rustOut, "utf-8"), /#\[serde\(rename = "_tag"\)\]/u);
  const rustProgram = runRust(rustFolder, `mod catalog;

use std::sync::Arc;
use acid_cat_core::http::{HttpOptions, HttpSurface};
use acid_cat_core::remote::request_body;
use acid_cat_core::fail;
use bytes::Bytes;
use catalog::{Busy, Denied, FailureBusyOrDeniedOrNotFound as Failure, ItemsGetInputKind as Kind};
use http::Request;
use http_body_util::{BodyExt, Full};
use serde_json::{Value, json};

#[tokio::main]
async fn main() {
    let get = catalog::items_get::<()>().run(|catalog::ItemsGetInput { kind }, _| async move {
        let f: Failure = match kind {
            Kind::NotFound => Failure::NotFound { id: "a".into() },
            Kind::Denied => Denied { reason: "no".into() }.into(),
            _ => Busy { retry_after: 3 }.into(),
        };
        fail(f)
    });
    let app = catalog::application().capability(get).build().expect("conforms");
    assert_eq!(app.render_catalog(), ${JSON.stringify(canonical)});
    let surface = HttpSurface::new(app, Arc::new(()), HttpOptions::default());
    for (kind, expected) in [("NotFound", json!({ "_tag": "NotFound", "id": "a" })), ("Denied", json!({ "_tag": "Denied", "reason": "no" })), ("Busy", json!({ "_tag": "Busy", "retryAfter": 3 }))] {
        let req = request_body(Request::builder().method("POST").uri("/capabilities/items.get").header("content-type", "application/json").body(Full::new(Bytes::from(json!({ "kind": kind }).to_string()))).unwrap());
        let res = surface.handle(req).await;
        assert_eq!(res.status(), 200, "{kind}");
        let parsed: Value = serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(parsed, json!({ "ok": false, "error": expected }), "{kind}");
        let raw = serde_json::to_string(&serde_json::from_value::<Failure>(expected.clone()).unwrap()).unwrap();
        assert_eq!(raw.matches("\\"_tag\\"").count(), 1, "{raw}");
    }
}
`);
  assert.equal(rustProgram.status, 0, rustProgram.stderr);

  const goFolder = join(folder, "go");
  mkdirSync(join(goFolder, "catalog"), { recursive: true });
  const goOut = join(goFolder, "catalog", "catalog_generated.go");
  assert.equal(generate(file, "go", goOut).status, 0);
  assert.equal(spawnSync("gofmt", ["-l", goOut], { encoding: "utf-8" }).stdout.trim(), "");
  const goProgram = runGo(goFolder, `package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/httpapi"
	"generated/catalog"
)

func main() {
	get := catalog.ItemsGet[struct{}]().Run(func(_ context.Context, in catalog.ItemsGetInput, call *acidcat.Call[struct{}, catalog.FailureBusyOrDeniedOrNotFound]) (acidcat.NoOutput, error) {
		switch in.Kind {
		case catalog.ItemsGetInputKindNotFound:
			return acidcat.NoOutput{}, call.Fail(catalog.NotFound{Id: "a"})
		case catalog.ItemsGetInputKindDenied:
			return acidcat.NoOutput{}, call.Fail(catalog.Denied{Reason: "no"})
		default:
			return acidcat.NoOutput{}, call.Fail(catalog.Busy{RetryAfter: 3})
		}
	})
	app, err := catalog.Application[struct{}]().Capability(get).Build()
	if err != nil || app.RenderCatalog() != ${JSON.stringify(canonical)} {
		fmt.Fprintf(os.Stderr, "build/catalog failed: %v\\n", err)
		os.Exit(1)
	}
	surface := httpapi.NewSurface(app, struct{}{}, httpapi.Options{Target: "api"})
	for _, tc := range []struct {
		kind     string
		expected map[string]any
		decoded  catalog.FailureBusyOrDeniedOrNotFound
	}{
		{"NotFound", map[string]any{"_tag": "NotFound", "id": "a"}, catalog.NotFound{Id: "a"}},
		{"Denied", map[string]any{"_tag": "Denied", "reason": "no"}, catalog.Denied{Reason: "no"}},
		{"Busy", map[string]any{"_tag": "Busy", "retryAfter": 3}, catalog.Busy{RetryAfter: 3}},
	} {
		body, _ := json.Marshal(map[string]any{"kind": tc.kind})
		req := httptest.NewRequest(http.MethodPost, "/capabilities/items.get", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		surface.ServeHTTP(rec, req)
		var parsed map[string]any
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &parsed) != nil || !acidcat.JSONEqual(parsed, map[string]any{"ok": false, "error": tc.expected}) {
			fmt.Fprintf(os.Stderr, "%s: status=%d body=%s\\n", tc.kind, rec.Code, rec.Body.String())
			os.Exit(1)
		}
		if decoded, err := catalog.DecodeFailureBusyOrDeniedOrNotFound(parsed["error"]); err != nil || decoded != tc.decoded {
			fmt.Fprintf(os.Stderr, "%s: decode=%#v err=%v\\n", tc.kind, decoded, err)
			os.Exit(1)
		}
	}
}
`);
  assert.equal(goProgram.status, 0, goProgram.stderr);
});

test("programmatic generate exports produce the declarations for each core and throw GenerateError on unsupported keywords", () => {
  const catalog: Catalog = {
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    capabilities: { "demo.ping": { description: "Ping.", audience: ["app"] } },
  };
  assert.equal(generateSource(catalog, "ts"), generateTs(catalog));
  assert.equal(generateSource(catalog, "effect"), generateEffect(catalog));
  assert.equal(generateSource(catalog, "rust"), generateRust(catalog));
  assert.equal(generateSource(catalog, "go"), generateGo(catalog));
  assert.match(generateGo(catalog), /^package catalog$/mu);
  assert.match(generateGo(catalog, { packageName: "acidcatgen" }), /^package acidcatgen$/mu);
  assert.throws(() => generateGo(catalog, { packageName: "func" }), GenerateError);
  assert.throws(() => generateGo(catalog, { packageName: "BadName" }), GenerateError);
  assert.match(generateTs(catalog), /export const demoPing\b/u);
  assert.match(generateEffect(catalog), /export const demoPing\b/u);

  const unsupported: Catalog = {
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    capabilities: {
      "demo.bad": {
        description: "Uses an unsupported keyword.",
        audience: ["app"],
        input: { type: "object", unevaluatedProperties: false },
      },
    },
  };
  assert.throws(() => generateTs(unsupported), GenerateError);
  assert.throws(() => generateEffect(unsupported), GenerateError);
});

test("generate types two-branch nullable $ref and additionalProperties maps across go, rust, ts and effect", (t) => {
  const { folder, file } = folderOf(t);
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript", "rust", "go"] } },
    $defs: {
      Meta: { type: "object", properties: { label: { type: "string" } }, required: ["label"] },
      Node: {
        type: "object",
        properties: {
          id: { type: "string" },
          next: { anyOf: [{ $ref: "#/$defs/Node" }, { type: "null" }] },
        },
        required: ["id", "next"],
      },
    },
    capabilities: {
      "items.put": {
        description: "Store nullable references and typed maps.",
        audience: ["app"],
        input: {
          type: "object",
          properties: {
            primary: { anyOf: [{ $ref: "#/$defs/Meta" }, { type: "null" }], description: "Primary metadata." },
            backup: { oneOf: [{ type: "null" }, { $ref: "#/$defs/Meta" }] },
            node: { anyOf: [{ $ref: "#/$defs/Node" }, { type: "null" }] },
            byKey: { type: "object", additionalProperties: { $ref: "#/$defs/Meta" } },
            counts: { type: "object", additionalProperties: { type: "integer" } },
            nullableByKey: { type: "object", additionalProperties: { anyOf: [{ $ref: "#/$defs/Meta" }, { type: "null" }] } },
          },
          required: ["primary", "byKey"],
        },
        output: { type: "object", additionalProperties: { $ref: "#/$defs/Meta" } },
      },
    },
  }));

  const goFolder = join(folder, "go");
  mkdirSync(join(goFolder, "catalog"), { recursive: true });
  const goOut = join(goFolder, "catalog", "catalog_generated.go");
  assert.equal(generate(file, "go", goOut).status, 0);
  assert.equal(spawnSync("gofmt", ["-l", goOut], { encoding: "utf-8" }).stdout.trim(), "");
  const goSource = readFileSync(goOut, "utf-8");
  assert.match(goSource, /Primary\s+acidcat\.Nullable\[Meta\]\s+`json:"primary"`/u);
  assert.match(goSource, /Backup\s+acidcat\.Nullable\[Meta\]\s+`json:"backup,omitempty"`/u);
  assert.match(goSource, /Next\s+\*Node\s+`json:"next"`/u);
  assert.match(goSource, /ByKey\s+map\[string\]Meta\s+`json:"byKey"`/u);
  assert.match(goSource, /Counts\s+map\[string\]int64\s+`json:"counts,omitempty"`/u);
  assert.match(goSource, /NullableByKey\s+map\[string\]acidcat\.Nullable\[Meta\]\s+`json:"nullableByKey,omitempty"`/u);
  assert.match(goSource, /type ItemsPutOutput = map\[string\]Meta/u);

  const goProgram = runGo(goFolder, `package main

import (
	"context"
	"fmt"
	"os"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"generated/catalog"
)

func main() {
	put := catalog.ItemsPut[struct{}]().Run(func(_ context.Context, in catalog.ItemsPutInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (catalog.ItemsPutOutput, error) {
		var _ acidcat.Nullable[catalog.Meta] = in.Primary
		var _ map[string]catalog.Meta = in.ByKey
		var _ map[string]int64 = in.Counts
		var _ map[string]acidcat.Nullable[catalog.Meta] = in.NullableByKey
		out := catalog.ItemsPutOutput{}
		for k, v := range in.ByKey {
			out[k] = v
		}
		if in.Primary.Valid {
			out["primary"] = in.Primary.Value
		}
		return out, nil
	})
	app, err := catalog.Application[struct{}]().Capability(put).Build()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	session := acidcat.OpenSession(app, "app", struct{}{})
	defer session.Close()
	res := session.Invoke(context.Background(), "items.put", map[string]any{
		"primary": map[string]any{"label": "main"},
		"backup":  nil,
		"node":    map[string]any{"id": "1", "next": map[string]any{"id": "2", "next": nil}},
		"byKey":   map[string]any{"a": map[string]any{"label": "alpha"}},
		"counts":  map[string]any{"x": 3},
	})
	if res.Kind != acidcat.OutcomeValue || !acidcat.JSONEqual(res.Value, map[string]any{"a": map[string]any{"label": "alpha"}, "primary": map[string]any{"label": "main"}}) {
		fmt.Fprintf(os.Stderr, "unexpected outcome: %#v\\n", res)
		os.Exit(1)
	}
}
`);
  assert.equal(goProgram.status, 0, goProgram.stderr);

  const rustFolder = join(folder, "rust");
  mkdirSync(join(rustFolder, "src"), { recursive: true });
  const rustOut = join(rustFolder, "src", "catalog.rs");
  assert.equal(generate(file, "rust", rustOut).status, 0);
  const rustSource = readFileSync(rustOut, "utf-8");
  assert.match(rustSource, /pub primary: Option<Meta>,/u);
  assert.match(rustSource, /pub backup: Option<Meta>,/u);
  assert.match(rustSource, /pub next: Option<Box<Node>>,/u);
  assert.match(rustSource, /pub by_key: std::collections::BTreeMap<String, Meta>,/u);
  assert.match(rustSource, /pub counts: Option<std::collections::BTreeMap<String, i64>>,/u);
  assert.match(rustSource, /pub nullable_by_key: Option<std::collections::BTreeMap<String, Option<Meta>>>,/u);
  assert.match(rustSource, /pub type ItemsPutOutput = std::collections::BTreeMap<String, Meta>;/u);

  const rustProgram = runRust(rustFolder, `mod catalog;

use std::collections::BTreeMap;
use std::sync::Arc;

use acid_cat_core::{Outcome, Session};
use serde_json::json;
use tokio_util::sync::CancellationToken;

#[tokio::main]
async fn main() {
    let put = catalog::items_put::<()>().run(|input: catalog::ItemsPutInput, _| async move {
        let mut out: BTreeMap<String, catalog::Meta> = input.by_key;
        if let Some(primary) = input.primary {
            out.insert("primary".into(), primary);
        }
        Ok(out)
    });
    let app = catalog::application().capability(put).build().expect("conforms");
    let session = Session::open(&app, "app", Arc::new(()));
    let cancel = CancellationToken::new();
    let res = session.invoke("items.put", json!({
        "primary": { "label": "main" },
        "backup": null,
        "node": { "id": "1", "next": { "id": "2", "next": null } },
        "byKey": { "a": { "label": "alpha" } },
        "counts": { "x": 3 },
    }), &cancel).await;
    assert_eq!(res, Outcome::Value(json!({ "a": { "label": "alpha" }, "primary": { "label": "main" } })));
}
`);
  assert.equal(rustProgram.status, 0, rustProgram.stderr);

  const tsOut = join(folder, "ts.ts");
  const effectOut = join(folder, "effect.ts");
  assert.equal(generate(file, "ts", tsOut).status, 0);
  assert.equal(generate(file, "effect", effectOut).status, 0);
  assert.match(readFileSync(tsOut, "utf-8"), /readonly "primary": Meta \| null;/u);
  assert.match(readFileSync(tsOut, "utf-8"), /readonly "byKey": \{ readonly \[key: string\]: Meta \};/u);
  assert.match(readFileSync(tsOut, "utf-8"), /export type ItemsPutOutput = \{ readonly \[key: string\]: Meta \};/u);

  for (const core of ["ts", "effect"]) {
    writeFileSync(join(folder, `check-${core}.ts`), `import type { ItemsPutInput, ItemsPutOutput, Meta } from "./${core}.ts";

export const valid: ItemsPutInput = {
  primary: null,
  backup: { label: "b" },
  byKey: { a: { label: "alpha" } },
  counts: { x: 1 },
  nullableByKey: { a: null, b: { label: "beta" } },
};
export const out: ItemsPutOutput = { a: { label: "alpha" } };
export const checkMeta: Meta | undefined = out.a;
// @ts-expect-error byKey values must be Meta, not strings.
export const badMap: ItemsPutOutput = { a: "wrong" };
// @ts-expect-error primary must be Meta | null, not a number.
export const badPrimary: ItemsPutInput = { primary: 42, byKey: {} };
`);
  }
  symlinkSync(fileURLToPath(new URL("../../../examples/aircon/node_modules", import.meta.url)), join(folder, "node_modules"));
  writeFileSync(join(folder, "tsconfig.json"), JSON.stringify({
    extends: fileURLToPath(new URL("../../../tsconfig.base.json", import.meta.url)),
    include: ["ts.ts", "effect.ts", "check-ts.ts", "check-effect.ts"],
  }));
  const compiler = spawnSync(process.execPath, [fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url)), "-p", folder], { encoding: "utf-8" });
  assert.equal(compiler.status, 0, compiler.stdout + compiler.stderr);
});

test("generate gives each capability and event its own stable schema type name when schemas are identical", () => {
  const uidSchema = { "x-note": "A shared identifier.", type: "object", properties: { uid: { type: "string" } }, required: ["uid"] };
  const base: Catalog = {
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript", "rust", "go"] } },
    $defs: { Status: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] } },
    capabilities: {
      "status.get": { description: "Read status.", audience: ["app"], output: { $ref: "#/$defs/Status" } },
      "shipment.route": { description: "Route a shipment.", audience: ["app"], output: uidSchema },
    },
    events: {
      "audit.logged": { description: "An audit entry was logged.", audience: ["app"], payload: uidSchema },
    },
  };
  const withEarlier: Catalog = {
    ...base,
    capabilities: {
      "label.print": { description: "Print a shipping label.", audience: ["app"], input: uidSchema },
      ...base.capabilities,
      "shipment.send": { description: "Route a shipment.", audience: ["app"], output: uidSchema },
    },
  };

  for (const core of ["ts", "effect", "rust", "go", "blood"] as const) {
    const before = generateSource(base, core);
    const after = generateSource(withEarlier, core);
    assert.equal(after.split("A shared identifier.").length - 1, 1, `${core} emits the shared wire schema once`);
    assert.match(before, /\bShipmentRouteOutput\b/u, `${core} before`);
    assert.match(after, /\bLabelPrintInput\b/u, `${core} after LabelPrintInput`);
    assert.match(after, /\bShipmentRouteOutput\b/u, `${core} after ShipmentRouteOutput`);
    assert.match(after, /\bAuditLoggedPayload\b/u, `${core} after AuditLoggedPayload`);
    if (core === "ts" || core === "effect") {
      assert.match(after, /shipmentRoute = \{\n[\s\S]*?output: ShipmentRouteOutput,/u, core);
      assert.match(after, /shipmentSend = \{ \.\.\.shipmentRoute, id: "shipment\.send" \}/u, core);
      assert.match(after, /labelPrint = \{\n[\s\S]*?input: LabelPrintInput,/u, core);
      assert.match(after, /auditLogged = \{\n[\s\S]*?payload: AuditLoggedPayload,/u, core);
      assert.match(after, /statusGet = \{\n[\s\S]*?output: Status,/u, core);
    } else if (core === "go") {
      assert.match(after, /func ShipmentRoute\[C any\]\(\) \*acidcat\.Capability\[C, acidcat\.NoInput, ShipmentRouteOutput, acidcat\.NoFailure\]/u);
      assert.match(after, /func LabelPrint\[C any\]\(\) \*acidcat\.Capability\[C, LabelPrintInput, acidcat\.NoOutput, acidcat\.NoFailure\]/u);
      assert.match(after, /func AuditLogged\[C any\]\(\) \*acidcat\.Event\[C, acidcat\.NoInput, AuditLoggedPayload\]/u);
      assert.match(after, /func StatusGet\[C any\]\(\) \*acidcat\.Capability\[C, acidcat\.NoInput, Status, acidcat\.NoFailure\]/u);
    } else if (core === "blood") {
      assert.match(after, /pub fn shipment_route_encode_output\(v: ShipmentRouteOutput\) -> std\.json\.Value/u);
      assert.match(after, /pub fn label_print_decode_input\(v: std\.json\.Value\) -> Result<LabelPrintInput, str>/u);
      assert.match(after, /pub fn audit_logged_encode_payload\(v: AuditLoggedPayload\) -> std\.json\.Value/u);
      assert.match(after, /pub fn status_get_encode_output\(v: Status\) -> std\.json\.Value/u);
    } else {
      assert.match(after, /pub fn shipment_route<C>\(\) -> acid_cat_core::Capability<C, \(\), ShipmentRouteOutput,/u);
      assert.match(after, /pub fn label_print<C>\(\) -> acid_cat_core::Capability<C, LabelPrintInput, \(\),/u);
      assert.match(after, /pub fn audit_logged<C>\(\) -> acid_cat_core::Event<C, \(\), AuditLoggedPayload,/u);
      assert.match(after, /pub fn status_get<C>\(\) -> acid_cat_core::Capability<C, \(\), Status,/u);
    }
  }
});

test("generate --target filters capabilities, events, targets and $defs across all four cores and trims $defs per schema in TS and Effect", (t) => {
  const { folder, file } = folderOf(t);
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: {
      web: { surfaces: ["typescript", "webmcp"] },
      mcp: { surfaces: ["mcp"] },
      cli: { surfaces: ["cli"] },
    },
    $defs: {
      SharedLeaf: { type: "string", minLength: 1 },
      WebType: { type: "object", properties: { leaf: { $ref: "#/$defs/SharedLeaf" } }, required: ["leaf"] },
      McpType: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
      CliType: { type: "object", properties: { flag: { type: "boolean" } }, required: ["flag"] },
    },
    capabilities: {
      "web.ping": {
        description: "Ping without references.",
        audience: ["web"],
        input: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
      },
      "web.read": {
        description: "Read a web object.",
        audience: ["web", "mcp"],
        output: { $ref: "#/$defs/WebType" },
      },
      "mcp.search": {
        description: "Search from MCP.",
        audience: ["mcp"],
        input: { $ref: "#/$defs/McpType" },
      },
      "cli.admin": {
        description: "Run an admin CLI command.",
        audience: ["cli"],
        input: { $ref: "#/$defs/CliType" },
      },
    },
    events: {
      "web.updated": {
        description: "A web item changed.",
        audience: ["web", "mcp"],
        payload: { type: "object", properties: { item: { $ref: "#/$defs/WebType" } }, required: ["item"] },
      },
      "cli.tick": {
        description: "A CLI tick fired.",
        audience: ["cli"],
        payload: { type: "object", properties: { info: { $ref: "#/$defs/CliType" } }, required: ["info"] },
      },
    },
  }));

  const missingTarget = generate(file, "ts", join(folder, "ghost.ts"), "--target", "ghost");
  assert.equal(missingTarget.status, 1);
  assert.equal(missingTarget.stderr, "");
  assert.match(missingTarget.stdout, /there is no target ghost/u);
  assert.equal(existsSync(join(folder, "ghost.ts")), false);

  for (const core of ["ts", "effect", "rust", "go", "blood"] as const) {
    const ext = core === "rust" ? "rs" : core === "go" ? "go" : "ts";
    const singleOut = join(folder, `web-${core}.${ext}`);
    const single = generate(file, core, singleOut, "--target", "web");
    assert.equal(single.status, 0, `${core}: ${single.stderr}`);
    const singleSource = readFileSync(singleOut, "utf-8");
    assert.match(singleSource, /\bWebType\b/u, `${core} keeps WebType`);
    assert.match(singleSource, /\bSharedLeaf\b/u, `${core} keeps transitive SharedLeaf`);
    assert.match(singleSource, /web\.ping/u, `${core} keeps web.ping`);
    assert.match(singleSource, /web\.read/u, `${core} keeps web.read`);
    assert.match(singleSource, /web\.updated/u, `${core} keeps web.updated`);
    assert.doesNotMatch(singleSource, /\bMcpType\b/u, `${core} drops McpType`);
    assert.doesNotMatch(singleSource, /\bCliType\b/u, `${core} drops CliType`);
    assert.doesNotMatch(singleSource, /mcp\.search/u, `${core} drops mcp.search`);
    assert.doesNotMatch(singleSource, /cli\.admin/u, `${core} drops cli.admin`);
    assert.doesNotMatch(singleSource, /cli\.tick/u, `${core} drops cli.tick`);
    assert.doesNotMatch(singleSource, /"mcp"/u, `${core} narrows audience and targets to web`);
    assert.doesNotMatch(singleSource, /"cli"/u, `${core} drops cli target`);
    if (core === "go") {
      assert.equal(spawnSync("gofmt", ["-l", singleOut], { encoding: "utf-8" }).stdout.trim(), "");
    }

    const multiOut = join(folder, `web-mcp-${core}.${ext}`);
    const multi = generate(file, core, multiOut, "--target", "web", "--target", "mcp");
    assert.equal(multi.status, 0, `${core} multi: ${multi.stderr}`);
    const multiSource = readFileSync(multiOut, "utf-8");
    assert.match(multiSource, /\bWebType\b/u);
    assert.match(multiSource, /\bSharedLeaf\b/u);
    assert.match(multiSource, /\bMcpType\b/u);
    assert.match(multiSource, /mcp\.search/u);
    assert.doesNotMatch(multiSource, /\bCliType\b/u);
    assert.doesNotMatch(multiSource, /cli\.admin/u);
    assert.doesNotMatch(multiSource, /cli\.tick/u);
  }

  const fullTsOut = join(folder, "full-ts.ts");
  const fullEffectOut = join(folder, "full-effect.ts");
  assert.equal(generate(file, "ts", fullTsOut).status, 0);
  assert.equal(generate(file, "effect", fullEffectOut).status, 0);
  for (const outPath of [fullTsOut, fullEffectOut]) {
    const source = readFileSync(outPath, "utf-8");
    const pingDecl = /export const WebPingInput =[\s\S]*?;\n/u.exec(source)?.[0] ?? "";
    assert.ok(pingDecl.length > 0, `found WebPingInput in ${outPath}`);
    assert.doesNotMatch(pingDecl, /\$defs/u, `WebPingInput carries no $defs in ${outPath}`);
    const updatedDecl = /export const WebUpdatedPayload =[\s\S]*?;\n/u.exec(source)?.[0] ?? "";
    assert.ok(updatedDecl.length > 0, `found WebUpdatedPayload in ${outPath}`);
    assert.match(updatedDecl, /\$def_SharedLeaf/u, `WebUpdatedPayload carries SharedLeaf in ${outPath}`);
    assert.match(updatedDecl, /\$def_WebType/u, `WebUpdatedPayload carries WebType in ${outPath}`);
    assert.doesNotMatch(updatedDecl, /\$def_McpType|\$def_CliType/u, `WebUpdatedPayload drops unrelated $defs in ${outPath}`);
  }

  symlinkSync(fileURLToPath(new URL("../../../examples/aircon/node_modules", import.meta.url)), join(folder, "node_modules"));
  writeFileSync(join(folder, "tsconfig.json"), JSON.stringify({
    extends: fileURLToPath(new URL("../../../tsconfig.base.json", import.meta.url)),
    include: ["web-ts.ts", "web-effect.ts", "web-mcp-ts.ts", "web-mcp-effect.ts", "full-ts.ts", "full-effect.ts"],
  }));
  const compiler = spawnSync(process.execPath, [fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url)), "-p", folder], { encoding: "utf-8" });
  assert.equal(compiler.status, 0, compiler.stdout + compiler.stderr);
});

test("generate --out creates missing parent directories and reports write errors without a raw stack trace", (t) => {
  const { folder, file } = folderOf(t);
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    capabilities: { "demo.ping": { description: "Ping.", audience: ["app"] } },
  }));

  const missingCheckDir = join(folder, "check-only", "nested");
  const missingCheckOut = join(missingCheckDir, "catalog.generated.ts");
  const checked = generate(file, "ts", missingCheckOut, "--check");
  assert.equal(checked.status, 1);
  assert.equal(existsSync(missingCheckDir), false);
  assert.equal(checked.stderr, "");
  assert.doesNotMatch(checked.stdout, /PlatformError|at file:\/\//u);

  const nestedOut = join(folder, "deep", "nested", "dir", "catalog.generated.ts");
  const written = generate(file, "ts", nestedOut);
  assert.equal(written.status, 0, written.stderr);
  assert.equal(existsSync(nestedOut), true);
  assert.match(readFileSync(nestedOut, "utf-8"), /export const demoPing\b/u);

  const existingDir = join(folder, "as-dir");
  mkdirSync(existingDir);
  const failed = generate(file, "ts", existingDir);
  assert.equal(failed.status, 1);
  assert.equal(failed.stderr, "");
  assert.match(failed.stdout, /the file cannot be written/u);
  assert.doesNotMatch(failed.stdout, /PlatformError|at file:\/\//u);
});

test("generate preserves typed structs for constraint-only objects and falls back safely when constraints introduce undeclared properties", (t) => {
  const { folder, file } = folderOf(t);
  writeFileSync(file, `{
    "acidcat": "0.1",
    "targets": { "app": { "surfaces": ["typescript", "rust", "go"] } },
    "$defs": { "Pair": { "type": "object", "properties": { "first": { "type": "string" }, "second": { "type": "integer" } }, "dependentRequired": { "first": ["second"] } } },
    "capabilities": {
      "job.run": {
        "description": "Run a constrained job.",
        "audience": ["app"],
        "input": {
          "type": "object",
          "properties": {
            "mode": { "enum": ["fast", "full"] }, "token": { "type": "string" }, "a": { "type": "string" }, "b": { "type": "string" },
            "pair": { "$ref": "#/$defs/Pair" },
            "note": { "anyOf": [{ "type": "string" }, { "type": "null" }] },
            "alt": { "oneOf": [{ "type": "integer" }, { "type": "null" }] }
          },
          "anyOf": [{ "required": ["a"] }, { "required": ["b"] }],
          "if": { "properties": { "mode": { "const": "full" } }, "required": ["mode"] }, "then": { "required": ["token"] }
        },
        "output": { "type": "object", "properties": { "summary": { "type": "string" } }, "required": ["summary"] }
      },
      "job.ext": {
        "description": "Extend with undeclared allOf key.",
        "audience": ["app"],
        "input": { "type": "object", "properties": { "a": { "type": "string" } }, "allOf": [{ "type": "object", "properties": { "b": { "type": "integer" } }, "required": ["b"] }] },
        "output": { "type": "object", "properties": { "seenB": { "type": "integer" } }, "required": ["seenB"] }
      }
    }
  }`);
  const valid = { mode: "full", token: "t", a: "a", pair: { first: "x", second: 2 }, note: null, alt: 7 };
  const bads = [{ mode: "fast" }, { mode: "full", a: "a" }, { a: "a", pair: { first: "x" } }];

  const effectOut = join(folder, "effect.ts");
  const tsOut = join(folder, "ts.ts");
  assert.equal(generate(file, "effect", effectOut).status, 0);
  assert.equal(generate(file, "ts", tsOut).status, 0);
  const effectSource = readFileSync(effectOut, "utf-8");
  const jobRunDecl = /export const JobRunInput =[\s\S]*?export type JobRunInput =/u.exec(effectSource)?.[0] ?? "";
  assert.match(jobRunDecl, /checked\([\s\S]*Schema\.Struct\(/u);
  assert.doesNotMatch(jobRunDecl, /Schema\.Union\(\[Schema\.Struct/u);
  assert.match(jobRunDecl, /"note": Schema\.optionalKey\(Schema\.Union\(\[Schema\.String, Schema\.Null\]\)\)/u);
  assert.match(jobRunDecl, /"alt": Schema\.optionalKey\(Schema\.Union\(\[Schema\.Int, Schema\.Null\], \{ mode: "oneOf" \}\)\)/u);
  assert.match(effectSource, /"b": Schema\.Int/u);

  const effectProgram = runInExample(effectSource + `
import assert from "node:assert/strict";
import { App, Capability, Session } from "@acid-cat/core-effect";
import { Effect } from "effect";
const runJob = Capability.make({ ...jobRun, run: (i) => Effect.succeed({ summary: \`\${i.a ?? i.b ?? ""}:\${i.pair?.first ?? ""}:\${i.note ?? ""}\` }) });
const extJob = Capability.make({ ...jobExt, run: (i) => Effect.succeed({ seenB: i.b }) });
await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const s = yield* Session.make(App.make({ ...application, capabilities: [runJob, extJob] }), { target: "app" });
  assert.deepEqual(yield* s.invoke(jobRun.id, ${JSON.stringify(valid)}), { ok: true, value: { summary: "a:x:" } });
  for (const bad of ${JSON.stringify(bads)}) assert.equal((yield* s.invoke(jobRun.id, bad)).kind, "invalid-input");
  assert.deepEqual(yield* s.invoke(jobExt.id, { a: "hi", b: 9 }), { ok: true, value: { seenB: 9 } });
})));
`);
  assert.equal(effectProgram.status, 0, effectProgram.stderr);

  const tsProgram = runInExample(readFileSync(tsOut, "utf-8") + `
import assert from "node:assert/strict";
import { createSession, defineApp, defineCapability, ok } from "@acid-cat/core-ts";
const app = defineApp({ ...application, capabilities: [
  defineCapability({ ...jobRun, run: (i) => ok({ summary: \`\${i.a ?? ""}:\${i.pair?.first ?? ""}\` }) }),
  defineCapability({ ...jobExt, run: (i) => ok({ seenB: i.b }) }),
] });
await using s = createSession(app, { target: "app", context: {} });
assert.deepEqual(await s.invoke(jobRun.id, ${JSON.stringify(valid)}), { ok: true, value: { summary: "a:x" } });
for (const bad of ${JSON.stringify(bads)}) { const r = await s.invoke(jobRun.id, bad); assert.equal("kind" in r && r.kind, "invalid-input"); }
assert.deepEqual(await s.invoke(jobExt.id, { a: "hi", b: 9 }), { ok: true, value: { seenB: 9 } });
`);
  assert.equal(tsProgram.status, 0, tsProgram.stderr);

  const rustFolder = join(folder, "rust");
  mkdirSync(join(rustFolder, "src"), { recursive: true });
  const rustOut = join(rustFolder, "src", "catalog.rs");
  assert.equal(generate(file, "rust", rustOut).status, 0);
  const rustSource = readFileSync(rustOut, "utf-8");
  for (const pat of [/pub struct Pair \{/u, /pub struct JobRunInput \{/u, /pub note: Option<String>,/u, /pub alt: Option<i64>,/u, /pub type JobExtInput = serde_json::Value;/u]) {
    assert.match(rustSource, pat);
  }
  const rustProgram = runRust(rustFolder, `mod catalog;
use std::sync::Arc;
use acid_cat_core::{Kind, Outcome, Session};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;
#[tokio::main]
async fn main() {
    let run = catalog::job_run::<()>().run(|i: catalog::JobRunInput, _| async move {
        Ok(catalog::JobRunOutput { summary: format!("{}:{}", i.a.unwrap_or_default(), i.pair.and_then(|p| p.first).unwrap_or_default()) })
    });
    let ext = catalog::job_ext::<()>().run(|i: catalog::JobExtInput, _| async move {
        Ok(catalog::JobExtOutput { seen_b: i["b"].as_i64().unwrap() })
    });
    let app = catalog::application().capability(run).capability(ext).build().unwrap();
    let (s, c) = (Session::open(&app, "app", Arc::new(())), CancellationToken::new());
    let valid: Value = serde_json::from_str(${JSON.stringify(JSON.stringify(valid))}).unwrap();
    assert_eq!(s.invoke("job.run", valid, &c).await, Outcome::Value(json!({ "summary": "a:x" })));
    let bads: Vec<Value> = serde_json::from_str(${JSON.stringify(JSON.stringify(bads))}).unwrap();
    for bad in bads {
        assert!(matches!(s.invoke("job.run", bad, &c).await, Outcome::CallFailure(f) if f.kind == Kind::InvalidInput));
    }
    assert_eq!(s.invoke("job.ext", json!({ "a": "hi", "b": 9 }), &c).await, Outcome::Value(json!({ "seenB": 9 })));
}`);
  assert.equal(rustProgram.status, 0, rustProgram.stderr);

  const goFolder = join(folder, "go");
  mkdirSync(join(goFolder, "catalog"), { recursive: true });
  const goOut = join(goFolder, "catalog", "catalog_generated.go");
  assert.equal(generate(file, "go", goOut).status, 0);
  assert.equal(spawnSync("gofmt", ["-l", goOut], { encoding: "utf-8" }).stdout.trim(), "");
  const goSource = readFileSync(goOut, "utf-8");
  for (const pat of [/type Pair struct \{/u, /type JobRunInput struct \{/u, /Note\s+acidcat\.Nullable\[string\]/u, /Alt\s+acidcat\.Nullable\[int64\]/u, /type JobExtInput = any/u]) {
    assert.match(goSource, pat);
  }
  const goProgram = runGo(goFolder, `package main
import (
	"context"
	"encoding/json"
	"os"
	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"generated/catalog"
)
func main() {
	run := catalog.JobRun[struct{}]().Run(func(_ context.Context, i catalog.JobRunInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (catalog.JobRunOutput, error) {
		a, p := "", ""
		if i.A != nil { a = *i.A }
		if i.Pair != nil && i.Pair.First != nil { p = *i.Pair.First }
		return catalog.JobRunOutput{Summary: a + ":" + p}, nil
	})
	ext := catalog.JobExt[struct{}]().Run(func(_ context.Context, i catalog.JobExtInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (catalog.JobExtOutput, error) {
		return catalog.JobExtOutput{SeenB: int64(i.(map[string]any)["b"].(float64))}, nil
	})
	app, err := catalog.Application[struct{}]().Capability(run).Capability(ext).Build()
	if err != nil { os.Exit(1) }
	s := acidcat.OpenSession(app, "app", struct{}{})
	defer s.Close()
	var valid map[string]any
	var bads []map[string]any
	_ = json.Unmarshal([]byte(${JSON.stringify(JSON.stringify(valid))}), &valid)
	_ = json.Unmarshal([]byte(${JSON.stringify(JSON.stringify(bads))}), &bads)
	if r := s.Invoke(context.Background(), "job.run", valid); r.Kind != acidcat.OutcomeValue || !acidcat.JSONEqual(r.Value, map[string]any{"summary": "a:x"}) { os.Exit(2) }
	for _, bad := range bads {
		if r := s.Invoke(context.Background(), "job.run", bad); r.Kind != acidcat.OutcomeCallFailure || r.CallFailure.Kind != acidcat.KindInvalidInput { os.Exit(3) }
	}
	if r := s.Invoke(context.Background(), "job.ext", map[string]any{"a": "hi", "b": 9}); r.Kind != acidcat.OutcomeValue || !acidcat.JSONEqual(r.Value, map[string]any{"seenB": 9}) { os.Exit(4) }
}`);
  assert.equal(goProgram.status, 0, goProgram.stderr);

  const undeclared: Catalog = {
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript", "rust", "go"] } },
    capabilities: {
      "job.const": { description: "Const extra key.", audience: ["app"], input: { type: "object", properties: { a: { type: "string" } }, allOf: [{ const: { a: "a", c: 1 } }] } },
      "job.enum": { description: "Enum extra key.", audience: ["app"], input: { type: "object", properties: { a: { type: "string" } }, allOf: [{ enum: [{ a: "a", c: 1 }] }] } },
    },
  };
  for (const name of ["JobConstInput", "JobEnumInput"]) {
    assert.match(generateGo(undeclared), new RegExp(`type ${name} = any`, "u"));
    assert.match(generateRust(undeclared), new RegExp(`pub type ${name} = serde_json::Value;`, "u"));
    assert.match(generateEffect(undeclared), new RegExp(`export const ${name} = app\\.withJsonSchema\\(\\s*checked\\(Schema\\.Json`, "u"));
  }
});

test("generate effect auto-fills _tag on failure .make() for plain, empty, checked, and checkedFailure schemas while requiring _tag on decode", (t) => {
  const { folder, file } = folderOf(t);
  const closed = (properties: object, required: readonly string[]) => ({ type: "object", properties, required, additionalProperties: false });
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    capabilities: {
      "files.read": {
        description: "Read a file.",
        audience: ["app"],
        failures: {
          UnreadableFile: {
            type: "object",
            properties: {
              file: { type: "string" },
              reason: { type: "string" },
              nested: { type: "object", properties: { _tag: { const: "UnreadableFile" } }, required: ["_tag"] },
            },
            required: ["file", "reason"],
          },
          Offline: { type: "object" },
          NotFound: closed({ _tag: { const: "NotFound" }, id: { type: "string" } }, ["_tag", "id"]),
          Busy: closed({ retryAfter: { type: "integer" } }, ["retryAfter"]),
        },
      },
    },
  }));
  assert.equal(spawnSync(process.execPath, [bundledProgram("src/main.ts"), "format", "write", file], { encoding: "utf-8" }).status, 0);
  const canonical = readFileSync(file, "utf-8");

  const effectOut = join(folder, "effect.ts");
  assert.equal(generate(file, "effect", effectOut).status, 0);
  const effectSource = readFileSync(effectOut, "utf-8");
  for (const tag of ["UnreadableFile", "Offline", "NotFound", "Busy"]) {
    assert.match(effectSource, new RegExp(`"_tag": Schema\\.tag\\("${tag}"\\)`, "u"));
  }
  assert.match(effectSource, /"nested": Schema\.optionalKey\([\s\S]*"_tag": Schema\.Literal\("UnreadableFile"\)/u);

  writeFileSync(join(folder, "use-effect.ts"), `import { FailureBusy, FailureNotFound, FailureOffline, FailureUnreadableFile } from "./effect.ts";

export const unreadable: FailureUnreadableFile = FailureUnreadableFile.make({ file: "a.json", reason: "ENOENT" });
export const unreadableTagged: FailureUnreadableFile = FailureUnreadableFile.make({ _tag: "UnreadableFile", file: "a.json", reason: "ENOENT" });
export const offline: FailureOffline = FailureOffline.make({});
export const offlineTagged: FailureOffline = FailureOffline.make({ _tag: "Offline" });
export const notFound: FailureNotFound = FailureNotFound.make({ id: "a" });
export const notFoundTagged: FailureNotFound = FailureNotFound.make({ _tag: "NotFound", id: "a" });
export const busy: FailureBusy = FailureBusy.make({ retryAfter: 3 });
export const busyTagged: FailureBusy = FailureBusy.make({ _tag: "Busy", retryAfter: 3 });
// @ts-expect-error UnreadableFile requires file and reason.
export const missingFields = FailureUnreadableFile.make({ file: "a.json" });
// @ts-expect-error NotFound rejects a wrong _tag.
export const wrongTag = FailureNotFound.make({ _tag: "Other", id: "a" });
`);
  symlinkSync(fileURLToPath(new URL("../../../examples/aircon/node_modules", import.meta.url)), join(folder, "node_modules"));
  writeFileSync(join(folder, "tsconfig.json"), JSON.stringify({
    extends: fileURLToPath(new URL("../../../tsconfig.base.json", import.meta.url)),
    include: ["effect.ts", "use-effect.ts"],
  }));
  const compiler = spawnSync(process.execPath, [fileURLToPath(new URL("../node_modules/typescript/bin/tsc", import.meta.url)), "-p", folder], { encoding: "utf-8" });
  assert.equal(compiler.status, 0, compiler.stdout + compiler.stderr);

  const program = runInExample(effectSource + `
import assert from "node:assert/strict";
import { App, Capability } from "@acid-cat/core-effect";
import { Effect } from "effect";

assert.deepEqual(FailureUnreadableFile.make({ file: "a.json", reason: "ENOENT" }), { _tag: "UnreadableFile", file: "a.json", reason: "ENOENT" });
assert.deepEqual(FailureUnreadableFile.make({ _tag: "UnreadableFile", file: "a.json", reason: "ENOENT" }), { _tag: "UnreadableFile", file: "a.json", reason: "ENOENT" });
assert.deepEqual(FailureOffline.make({}), { _tag: "Offline" });
assert.deepEqual(FailureOffline.make({ _tag: "Offline" }), { _tag: "Offline" });
assert.deepEqual(FailureNotFound.make({ id: "a" }), { _tag: "NotFound", id: "a" });
assert.deepEqual(FailureNotFound.make({ _tag: "NotFound", id: "a" }), { _tag: "NotFound", id: "a" });
assert.deepEqual(FailureBusy.make({ retryAfter: 3 }), { _tag: "Busy", retryAfter: 3 });
assert.deepEqual(FailureBusy.make({ _tag: "Busy", retryAfter: 3 }), { _tag: "Busy", retryAfter: 3 });

for (const [schema, valid, missing, wrong] of [
  [FailureUnreadableFile, { _tag: "UnreadableFile", file: "a.json", reason: "ENOENT" }, { file: "a.json", reason: "ENOENT" }, { _tag: "Other", file: "a.json", reason: "ENOENT" }],
  [FailureOffline, { _tag: "Offline" }, {}, { _tag: "Other" }],
  [FailureNotFound, { _tag: "NotFound", id: "a" }, { id: "a" }, { _tag: "Other", id: "a" }],
  [FailureBusy, { _tag: "Busy", retryAfter: 3 }, { retryAfter: 3 }, { _tag: "Other", retryAfter: 3 }],
] as const) {
  assert.deepEqual(Schema.decodeUnknownSync(schema)(valid), valid);
  assert.throws(() => Schema.decodeUnknownSync(schema)(missing));
  assert.throws(() => Schema.decodeUnknownSync(schema)(wrong));
}

const built = App.make({ ...application, capabilities: [Capability.make({ ...filesRead, run: () => Effect.fail(FailureUnreadableFile.make({ file: "a.json", reason: "ENOENT" })) })] });
assert.equal(App.render(built), ${JSON.stringify(canonical)});
`);
  assert.equal(program.status, 0, program.stderr);
});

test("generate blood supports --namespace, --check, --target, keyword/dollar escaping, and rejects invalid catalogs or namespaces", (t) => {
  const { folder, file } = folderOf(t);
  const out = join(folder, "catalog.blood");
  const doc: Catalog = {
    acidcat: "0.1",
    title: "Demo $1",
    targets: {
      api: { surfaces: ["http"] },
      cli: { surfaces: ["cli"] },
    },
    capabilities: {
      "demo.save": {
        description: "Save value matching ^[a-z]+$.",
        audience: ["api"],
        input: {
          type: "object",
          required: ["type", "region"],
          properties: {
            type: { type: "string", pattern: "^[a-z]+$" },
            region: { type: "string" },
          },
        },
      },
      "demo.cli": {
        description: "CLI only.",
        audience: ["cli"],
      },
    },
  };
  writeFileSync(file, JSON.stringify(doc));

  const written = generate(file, "blood", out, "--namespace", "demo.app.acidcatgen", "--target", "api");
  assert.equal(written.status, 0, written.stderr + written.stdout);
  const source = readFileSync(out, "utf-8");
  assert.ok(source.startsWith("// Generated by acid-cat generate blood. Do not edit.\n\nnamespace demo.app.acidcatgen\n"));
  assert.match(source, /pub r#type: str,/u);
  assert.match(source, /pub r#region: str,/u);
  assert.match(source, /Demo \$\$1/u);
  assert.match(source, /\^\[a-z\]\+\$\$/u);
  assert.doesNotMatch(source, /demo\.cli/u);
  assert.equal(source, generateBlood(doc, { namespace: "demo.app.acidcatgen", targets: ["api"] }));

  const mtimeBefore = statSync(out, { bigint: true }).mtimeNs;
  const checked = generate(file, "blood", out, "--namespace", "demo.app.acidcatgen", "--target", "api", "--check");
  assert.equal(checked.status, 0, checked.stderr + checked.stdout);
  assert.equal(statSync(out, { bigint: true }).mtimeNs, mtimeBefore);

  writeFileSync(out, "stale");
  const stale = generate(file, "blood", out, "--namespace", "demo.app.acidcatgen", "--target", "api", "--check");
  assert.equal(stale.status, 1);
  assert.match(stale.stdout, /stale/u);

  const badNs = generate(file, "blood", out, "--namespace", "Bad.Ns");
  assert.equal(badNs.status, 1);
  assert.match(badNs.stdout, /namespace Bad\.Ns/u);

  const invalidFile = join(folder, "invalid.json");
  writeFileSync(invalidFile, JSON.stringify({ acidcat: "0.1" }));
  const badCatalog = generate(invalidFile, "blood", out);
  assert.equal(badCatalog.status, 1);
  assert.match(badCatalog.stdout, /InvalidCatalog|targets/u);
});
