import assert from "node:assert/strict";
import { test } from "node:test";

import { decide, GATES } from "./ci-changes.mjs";

const allTrue = Object.fromEntries(GATES.map((gate) => [gate, true]));
const allFalse = Object.fromEntries(GATES.map((gate) => [gate, false]));

test("full mode and null file list fail open to every gate", () => {
  assert.deepEqual(decide(["site/src/index.ts"], true), allTrue);
  assert.deepEqual(decide(null), allTrue);
});

test("unknown or root config files fail open to every gate", () => {
  for (const file of [".github/workflows/ci.yml", "moon.yml", "pnpm-lock.yaml", ".prototools", "proto/blood.toml", "workspace.blood", "schemas/catalog.schema.json", "scripts/check-ci-verify.ts", "unknown-top-level.txt"]) {
    assert.deepEqual(decide([file]), allTrue, file);
  }
});

test("inert paths skip all gated jobs while checks still runs", () => {
  assert.deepEqual(decide(["explore/src/cli.rs", "benchmarks/run.ts", ".agents/skills/quadratique/SKILL.md"]), allFalse);
});

test("benchmark changes need only the unconditional checks", () => {
  for (const file of ["benchmarks/src/cores/driver.ts", "benchmarks/src/cores/main.go", "benchmarks/moon.yml", "benchmarks/capnp/bench_test.go"]) {
    assert.deepEqual(decide([file]), allFalse, file);
  }
});

test("native example manifests select example and site jobs", () => {
  for (const file of ["examples/aircon/core-rust/Cargo.lock", "examples/aircon/core-go/go.mod"]) {
    assert.deepEqual(decide([file]), { ...allFalse, examples: true, site: true, site_browsers: true }, file);
  }
});

test("site and spec docs run only site jobs", () => {
  assert.deepEqual(decide(["site/content/docs/index.md", "spec/invocation.md", "README.md"]), {
    ...allFalse,
    site: true,
    site_browsers: true,
  });
});

test("single-language core changes run only affected jobs", () => {
  assert.deepEqual(decide(["packages/catalog/blood/src/catalog.blood"]), {
    ...allFalse,
    blood: true,
    cli_generate: true,
    examples: true,
  });
  assert.deepEqual(decide(["packages/core-blood/src/app.blood"]), {
    ...allFalse,
    blood: true,
    cli_generate: true,
    examples: true,
  });
  assert.deepEqual(decide(["packages/core-rust/src/http.rs"]), {
    ...allFalse,
    cli_generate: true,
    core_rust: true,
    rust_packaging: true,
    examples: true,
  });
  assert.deepEqual(decide(["packages/core-go/session.go"]), {
    ...allFalse,
    cli_generate: true,
    core_go: true,
    examples: true,
  });
  assert.deepEqual(decide(["packages/core-effect/src/Cli.ts"]), {
    ...allFalse,
    npm: true,
    blood: true,
    cli_generate: true,
    core_suite_self: true,
    core_ts: true,
    core_effect: true,
    core_rust: true,
    core_go: true,
    examples: true,
  });
});

test("package manifests, core READMEs and test-support match all moon inputs", () => {
  assert.deepEqual(decide(["packages/core-suite/README.md"]), {
    ...allFalse,
    blood: true,
    cli_generate: true,
    core_suite_self: true,
    core_ts: true,
    core_effect: true,
    core_rust: true,
    core_go: true,
    site: true,
    site_browsers: true,
  });
  assert.deepEqual(decide(["packages/catalog/python/pyproject.toml"]), {
    ...allFalse,
    catalog_other: true,
    examples: true,
    site: true,
    site_browsers: true,
  });
  assert.deepEqual(decide(["packages/catalog/blood/package.blood"]), {
    ...allFalse,
    blood: true,
    cli_generate: true,
    examples: true,
    site: true,
    site_browsers: true,
  });
  assert.deepEqual(decide(["packages/core-blood/package.blood"]), {
    ...allFalse,
    blood: true,
    cli_generate: true,
    examples: true,
    site: true,
    site_browsers: true,
  });
  assert.deepEqual(decide(["packages/core-blood/src/facts_generated.blood"]), {
    ...allFalse,
    blood: true,
    cli_generate: true,
    examples: true,
    model: true,
  });
  assert.deepEqual(decide(["test-support/server-card-names.json"]), {
    ...allFalse,
    npm: true,
    blood: true,
    cli_generate: true,
    core_suite_self: true,
    core_ts: true,
    core_effect: true,
    core_rust: true,
    core_go: true,
    examples: true,
  });
});

test("model/lifecycle touches conform suites while model/src only runs model", () => {
  assert.deepEqual(decide(["model/src/session.qnt"]), {
    ...allFalse,
    model: true,
  });
  assert.deepEqual(decide(["model/lifecycle/Session.tla"]), {
    ...allFalse,
    model: true,
    blood: true,
    cli_generate: true,
    core_suite_self: true,
    core_ts: true,
    core_effect: true,
    core_rust: true,
    core_go: true,
    examples: true,
  });
});
