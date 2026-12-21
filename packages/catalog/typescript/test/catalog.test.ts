import { isOutputViews } from "@acid-cat/spec-ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Catalog, canonicalText, type Schema } from "../src/index.ts";
import { libraryCatalog } from "../examples/library.ts";

function expected(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf-8");
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => value !== null && typeof value === "object" && !Array.isArray(value);

const isStringArray = (value: unknown): value is readonly string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

const isSchemaOrBoolean = (value: unknown): value is Schema | boolean => isRecord(value) || typeof value === "boolean";

type BuilderOp =
  | { readonly kind: "target"; readonly name: string; readonly surfaces: readonly string[] }
  | { readonly kind: "type"; readonly name: string; readonly schema: Schema | boolean }
  | { readonly kind: "capability"; readonly name: string; readonly description: string; readonly audience?: readonly string[] }
  | { readonly kind: "event"; readonly name: string; readonly description: string; readonly audience?: readonly string[] };

interface InvalidCase {
  readonly name: string;
  readonly document?: Readonly<Record<string, unknown>>;
  readonly ops?: readonly BuilderOp[];
  readonly libraryErrors: readonly string[];
}

function parseOp(value: unknown): BuilderOp {
  if (!isRecord(value) || typeof value.kind !== "string" || typeof value.name !== "string") throw new Error("Invalid op");
  if (value.kind === "target" && isStringArray(value.surfaces)) return { kind: "target", name: value.name, surfaces: value.surfaces };
  if (value.kind === "type" && isSchemaOrBoolean(value.schema)) return { kind: "type", name: value.name, schema: value.schema };
  if ((value.kind === "capability" || value.kind === "event") && typeof value.description === "string") {
    const audience = value.audience === undefined ? undefined : isStringArray(value.audience) ? value.audience : undefined;
    return audience === undefined
      ? { kind: value.kind, name: value.name, description: value.description }
      : { kind: value.kind, name: value.name, description: value.description, audience };
  }
  throw new Error(`Unsupported op: ${value.kind}`);
}

function readInvalidCases(): readonly InvalidCase[] {
  const raw: unknown = JSON.parse(expected("../testdata/invalid.json"));
  if (!isRecord(raw) || !Array.isArray(raw.cases)) throw new Error("invalid.json has no cases array");
  const cases: InvalidCase[] = [];
  for (const entry of raw.cases) {
    if (!isRecord(entry) || typeof entry.name !== "string" || entry.libraryErrors === undefined) continue;
    if (!isStringArray(entry.libraryErrors)) throw new Error(`Invalid libraryErrors for ${entry.name}`);
    const libraryErrors = entry.libraryErrors.map((message) => message.replaceAll("{typeFn}", "type()"));
    if (Array.isArray(entry.ops)) {
      cases.push({ name: entry.name, ops: entry.ops.map(parseOp), libraryErrors });
    } else if (isRecord(entry.document)) {
      cases.push({ name: entry.name, document: entry.document, libraryErrors });
    }
  }
  return cases;
}

function buildCatalog(document: Readonly<Record<string, unknown>>): Catalog {
  const catalog = new Catalog();
  if (isRecord(document.targets)) {
    for (const [name, target] of Object.entries(document.targets)) {
      if (!isRecord(target) || !isStringArray(target.surfaces)) throw new Error(`Invalid target ${name}`);
      catalog.target(name, { surfaces: target.surfaces, ...(isRecord(target.options) ? { options: target.options } : {}) });
    }
  }
  if (isRecord(document.$defs)) {
    for (const [name, schema] of Object.entries(document.$defs)) {
      if (!isSchemaOrBoolean(schema)) throw new Error(`Invalid type ${name}`);
      if (isRecord(schema)) {
        catalog.type(name, schema);
      } else {
        // @ts-expect-error A schema in a catalog is an object, not a boolean.
        catalog.type(name, schema);
      }
    }
  }
  if (isRecord(document.capabilities)) {
    for (const [id, entry] of Object.entries(document.capabilities)) {
      if (!isRecord(entry) || typeof entry.description !== "string") throw new Error(`Invalid capability ${id}`);
      const audience = isStringArray(entry.audience) ? entry.audience : undefined;
      const input = entry.input !== undefined && isSchemaOrBoolean(entry.input) ? entry.input : undefined;
      const output = entry.output !== undefined && isSchemaOrBoolean(entry.output) ? entry.output : undefined;
      const state = entry.state !== undefined && isSchemaOrBoolean(entry.state) ? entry.state : undefined;
      let failures: Record<string, Schema | boolean> | undefined;
      if (isRecord(entry.failures)) {
        failures = {};
        for (const [tag, schema] of Object.entries(entry.failures)) {
          if (!isSchemaOrBoolean(schema)) throw new Error(`Invalid failure ${tag}`);
          failures[tag] = schema;
        }
      }
      const inputPropertyAudience: Record<string, readonly string[]> = {};
      if (isRecord(entry.inputPropertyAudience)) {
        for (const [field, targets] of Object.entries(entry.inputPropertyAudience)) {
          if (!isStringArray(targets)) throw new Error(`Invalid audience for ${field}`);
          inputPropertyAudience[field] = targets;
        }
      }
      const options = {
        inputPropertyAudience,
        description: entry.description,
        ...(audience !== undefined ? { audience } : {}),
        ...(input !== undefined ? { input } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(isOutputViews(entry.views) ? { views: entry.views } : {}),
        ...(state !== undefined ? { state } : {}),
        ...(failures !== undefined ? { failures } : {}),
      };
      // @ts-expect-error A schema in a catalog is an object, not a boolean.
      catalog.capability(id, options);
    }
  }
  if (isRecord(document.events)) {
    for (const [id, entry] of Object.entries(document.events)) {
      if (!isRecord(entry) || typeof entry.description !== "string") throw new Error(`Invalid event ${id}`);
      const audience = isStringArray(entry.audience) ? entry.audience : undefined;
      const input = entry.input !== undefined && isSchemaOrBoolean(entry.input) ? entry.input : undefined;
      const payload = entry.payload !== undefined && isSchemaOrBoolean(entry.payload) ? entry.payload : undefined;
      const options = {
        description: entry.description,
        ...(audience !== undefined ? { audience } : {}),
        ...(input !== undefined ? { input } : {}),
        ...(payload !== undefined ? { payload } : {}),
      };
      // @ts-expect-error A schema in a catalog is an object, not a boolean.
      catalog.event(id, options);
    }
  }
  return catalog;
}

function applyOps(ops: readonly BuilderOp[]): Catalog {
  const catalog = new Catalog();
  for (const op of ops) {
    if (op.kind === "target") {
      catalog.target(op.name, { surfaces: op.surfaces });
    } else if (op.kind === "type") {
      if (isRecord(op.schema)) {
        catalog.type(op.name, op.schema);
      } else {
        // @ts-expect-error A schema in a catalog is an object, not a boolean.
        catalog.type(op.name, op.schema);
      }
    } else if (op.kind === "capability") {
      catalog.capability(op.name, { description: op.description, ...(op.audience !== undefined ? { audience: op.audience } : {}) });
    } else {
      catalog.event(op.name, { description: op.description, ...(op.audience !== undefined ? { audience: op.audience } : {}) });
    }
  }
  return catalog;
}

test("the library writes the lending-library catalog in canonical form", () => {
  assert.equal(libraryCatalog().render(), expected("examples/acidcatgen/library.acidcat.json"));
});

test("the canonical form writes every value of the shared test catalog", () => {
  const input: unknown = JSON.parse(expected("../testdata/canonical.json"));
  assert.equal(canonicalText(input), expected("../testdata/acidcatgen/canonical.acidcat.json"));
});

test("the library writes the hints of a capability in canonical order", () => {
  const catalog = new Catalog().target("agents", { surfaces: ["mcp"] }).capability("notes.count.read", {
    state: { type: "integer" },
    idempotent: true,
    destructive: false,
    readOnly: true,
    audience: ["agents"],
    description: "Read the number of notes.",
  });
  assert.equal(catalog.render(), expected("../testdata/acidcatgen/hints.acidcat.json"));
});

test("the library writes the filters of an item schema", () => {
  const catalog = new Catalog().target("agents", { surfaces: ["mcp"] });
  const size = catalog.type("Size", { type: "string", enum: ["small", "large"] });
  const sizes = catalog.type("Sizes", { type: "array", items: size });
  const nullableCount = catalog.type("NullableCount", { type: ["null", "integer"] });
  const part = catalog.type("Part", {
    type: "object",
    properties: {
      name: { type: "string" },
      size,
      sizes,
      finish: { enum: ["matte", "gloss"] },
      count: { type: "integer" },
      weight: { type: "number" },
      stocked: { type: "boolean" },
      code: { type: ["string", "null"] },
      label: { anyOf: [{ type: "string" }, { type: "null" }] },
      rank: { oneOf: [{ type: "integer" }, { type: "null" }] },
      backupSize: { anyOf: [size, { type: "null" }] },
      nullableFinish: { enum: ["matte", "gloss", null] },
      nullableCount,
      dimensions: { type: "object" },
      meta: { anyOf: [{ type: "object" }, { type: "null" }] },
      mixed: { type: ["string", "integer"] },
      nothing: { type: "null" },
      tags: { type: "array", items: { type: "string" } },
      notes: { type: "array", items: { type: "object" } },
      matrix: { type: "array", items: { type: "array", items: { type: "integer" } } },
    },
  });
  catalog.capability("parts.list", {
    description: "List the parts that match the filters.",
    audience: ["agents"],
    readOnly: true,
    input: { type: "object", properties: { where: catalog.where(part) } },
    output: { type: "array", items: part },
  });
  assert.equal(catalog.render(), expected("../testdata/acidcatgen/where.acidcat.json"));
});

test("the library refuses filters for an item schema with no filterable field", () => {
  const catalog = new Catalog();
  assert.throws(() => catalog.where({ type: "object", properties: { tags: { type: "array" } } }), /no filterable field/);
});

test("the library writes options.cli.flagSets in canonical form", () => {
  const catalog = new Catalog()
    .target("cli", {
      surfaces: ["cli"],
      options: {
        cli: {
          flagSets: {
            "implementation.conform": {
              webhook: {},
              capnp: { primary: "address" },
            },
          },
        },
      },
    })
    .capability("implementation.conform", {
      description: "Run conformance checks.",
      audience: ["cli"],
      input: {
        type: "object",
        properties: {
          capnp: {
            type: "object",
            title: "Cap'n Proto",
            required: ["address"],
            properties: { address: { type: "string" }, tls: { type: "boolean" } },
          },
          webhook: {
            type: "object",
            title: "Webhook",
            required: ["cert"],
            properties: { cert: { type: "string" }, minTtlMs: { type: "integer" } },
          },
        },
      },
    });
  assert.equal(catalog.render(), expected("../testdata/acidcatgen/flagsets.acidcat.json"));
});

for (const entry of readInvalidCases()) {
  test(`the library rejects ${entry.name}`, () => {
    if (entry.ops !== undefined) {
      const ops = entry.ops;
      const first = entry.libraryErrors[0];
      assert.ok(first !== undefined);
      assert.throws(() => applyOps(ops), { message: `${first.slice(0, 1).toUpperCase()}${first.slice(1)}` });
      return;
    }
    assert.ok(entry.document !== undefined);
    const catalog = buildCatalog(entry.document);
    assert.deepEqual(catalog.validate(), entry.libraryErrors);
    assert.throws(() => catalog.render(), /does not conform/);
  });
}
