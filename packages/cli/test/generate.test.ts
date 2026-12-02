import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bundledProgram } from "./bundled-program.ts";

test("generate checks its output without writing and validates a JSON value that Effect cannot represent", (t) => {
  const temporary = fileURLToPath(new URL("../../../.tmp/", import.meta.url));
  mkdirSync(temporary, { recursive: true });
  const folder = mkdtempSync(join(temporary, "generate-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "catalog.json");
  const out = join(folder, "declarations.ts");
  writeFileSync(file, JSON.stringify({
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    capabilities: { "store.save": {
      description: "Save an object with exactly one of the two keys.",
      audience: ["app"],
      input: { type: "object", oneOf: [{ required: ["a"] }, { required: ["b"] }], not: { required: ["reserved"] } },
    } },
  }));
  const generate = (...flags: string[]) => spawnSync(process.execPath, [
    bundledProgram("src/main.ts"), "generate", file, "--core", "effect", "--out", out, ...flags,
  ], { encoding: "utf-8" });
  const written = generate();
  assert.equal(written.status, 0, written.stderr);
  const time = statSync(out, { bigint: true }).mtimeNs;
  const current = generate("--check");
  assert.equal(current.status, 0, current.stderr);
  assert.equal(statSync(out, { bigint: true }).mtimeNs, time);

  const source = readFileSync(out, "utf-8");
  assert.match(source, /checked\(\s*Schema\.Json\b/u);
  const program = spawnSync(process.execPath, ["--input-type=module-typescript"], {
    cwd: new URL("../../../examples/aircon/", import.meta.url),
    input: source + `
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
`,
    encoding: "utf-8",
  });
  assert.equal(program.status, 0, program.stderr);
  writeFileSync(out, "stale");
  const stale = generate("--check");
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /stale/u);
  assert.equal(readFileSync(out, "utf-8"), "stale");
});
