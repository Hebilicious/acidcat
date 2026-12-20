import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  cliAliases, cliAliasFlagSets, cliCheckFlagSets, cliFlagErrors, cliHelp,
  cliInputSchema, cliNormalizeFlagArgs, cliReconstructFlagSets, cliSynopsis, cliUsage,
  isJsonObject, resolveCliFlagSets, targetCatalog,
} from "../src/index.ts";
import type { CatalogDocument, CliFlagCase, JsonObject } from "../src/index.ts";

const at = (v: unknown, k: string): unknown => { if (!isJsonObject(v) || !Object.hasOwn(v, k)) throw new Error(`Missing ${k}`); return v[k]; };
const list = (v: unknown): readonly unknown[] => { if (!Array.isArray(v)) throw new Error("Expected array"); return v; };
const bool = (v: unknown, k: string): boolean => { const x = at(v, k); if (typeof x !== "boolean") throw new Error(`Expected boolean ${k}`); return x; };
const str = (v: unknown, k: string): string => { const x = at(v, k); if (typeof x !== "string") throw new Error(`Expected string ${k}`); return x; };
const obj = (properties: Record<string, JsonObject>, required?: readonly string[]): JsonObject =>
  ({ type: "object", properties, ...(required === undefined ? {} : { required }) });

const fixture: unknown = JSON.parse(readFileSync(new URL("./fixtures/cli-flagsets-cases.json", import.meta.url), "utf8"));

test("Quint flagSets validation cases agree with cliFlagErrors and cliAliases", () => {
  for (const row of list(at(fixture, "validationCases"))) {
    const c = at(row, "input");
    const childProps: Record<string, JsonObject> = {
      address: { type: bool(c, "primaryIsBool") ? "boolean" : "string" },
      ...(bool(c, "hasForbiddenChild") ? { upload: { type: "string", format: "acidcat-attachment" } } : {}),
    };
    const propSchema: JsonObject = bool(c, "isObjectWithProps") ? obj(childProps, bool(c, "primaryRequired") ? ["address"] : undefined) : { type: "string" };
    const flagSet = bool(c, "hasPrimary") ? { primary: bool(c, "primaryInProps") ? "address" : "missing" } : {};
    const catalog: CatalogDocument = {
      acidcat: "0.1",
      targets: {
        cli: {
          surfaces: ["cli"],
          options: { cli: { flagCase: "kebab", flagSets: { "impl.run": { capnp: flagSet } }, ...(bool(c, "inAliasArguments") ? { aliases: { run: { capability: "impl.run", arguments: ["capnp"] } } } : {}) } },
        },
        other: { surfaces: ["http"] },
      },
      capabilities: {
        "impl.run": {
          description: "Run.",
          audience: bool(c, "inTarget") ? ["cli", "other"] : ["other"],
          ...(bool(c, "propVisible") ? {} : { inputPropertyAudience: { capnp: ["other"] } }),
          input: obj({ capnp: propSchema, ...(bool(c, "hasCollision") ? { capnpAddress: { type: "string" } } : {}) }),
        },
      },
    };
    const errors = [...cliFlagErrors(catalog, "cli"), ...cliAliases(catalog, "cli").errors];
    assert.equal(errors.length === 0, bool(row, "valid"), `case ${str(row, "reason")}: ${JSON.stringify(errors)}`);
  }
});

test("Quint flagSets runtime cases agree with cliCheckFlagSets and cliReconstructFlagSets", () => {
  for (const row of list(at(fixture, "runtimeCases"))) {
    const c = at(row, "input");
    const r = at(row, "result");
    const webhook: JsonObject = { ...obj({ cert: { type: "string" }, timeoutMs: { type: "integer" } }, bool(c, "hasRequiredChild") ? ["cert"] : undefined), title: "Webhook" };
    const schema = cliInputSchema(obj({ webhook }, bool(c, "topRequired") ? ["webhook"] : undefined), {});
    const resolved = resolveCliFlagSets(schema, { webhook: {} });
    const provided = new Set<string>();
    const values = new Map<string, unknown>();
    if (bool(c, "hasRequiredChild") && bool(c, "requiredChildGiven")) { provided.add("cert"); values.set("cert", "cert.pem"); }
    if (bool(c, "optionalChildGiven")) { provided.add("timeoutMs"); values.set("timeoutMs", 0); }
    const err = cliCheckFlagSets(resolved, provided.size > 0 ? new Map([["webhook", provided]]) : new Map());
    const outcome = str(r, "outcome");
    if (outcome === "missing-required") {
      assert.match(err ?? "", /--webhook-cert/);
    } else {
      assert.equal(err, undefined);
      const out = cliReconstructFlagSets(resolved, values.size > 0 ? new Map([["webhook", values]]) : new Map());
      assert.equal(out.has("webhook"), bool(r, "includeProperty"));
      if (outcome === "empty-object") assert.deepEqual(out.get("webhook"), {});
    }
  }
});

test("cliFlagErrors, cliAliases, and targetCatalog enforce capability-only flagSet rules", () => {
  const filterProp: JsonObject = {
    type: "array",
    items: { anyOf: [obj({ field: { const: "m" }, op: { enum: ["=", "!="] }, values: { type: "array", items: { type: "string" } } }, ["field", "op", "values"])] },
  };
  const makeCatalog = (flagSets: unknown, aliases?: Record<string, unknown>, defaultAlias?: string, flagCase: CliFlagCase = "kebab"): CatalogDocument => ({
    acidcat: "0.1",
    $defs: { Capnp: obj({ address: { type: "string" }, tls: { type: "boolean" } }, ["address"]) },
    targets: {
      cli: { surfaces: ["cli"], options: { cli: { flagCase, flagSets, ...(aliases ? { aliases } : {}), ...(defaultAlias ? { default: defaultAlias } : {}) } } },
      api: { surfaces: ["http"] },
    },
    capabilities: {
      "impl.run": {
        description: "Run.",
        audience: ["cli", "api"],
        inputPropertyAudience: { hidden: ["api"] },
        views: { text: { select: "/out", contentMediaType: "text/plain" } },
        output: obj({ out: { type: "string" } }),
        input: obj({
          capnp: { $ref: "#/$defs/Capnp" },
          pollLease: obj({ mcp: { type: "string" }, tags: { type: "array", items: { type: "string" } } }, ["mcp"]),
          webhook: obj({ cert: { type: "string" }, minTtlMs: { type: "integer" } }, ["cert"]),
          emptyObj: obj({}),
          nullableObj: { type: ["object", "null"], properties: { a: { type: "string" } } },
          withFilter: obj({ where: filterProp }),
          withAttachArray: obj({ files: { type: "array", items: { type: "string", format: "acidcat-attachment" } } }),
          badChild: obj({ _weird: { type: "string" } }),
          emptyChild: obj({ "": { type: "string" } }),
          dashChild: obj({ "-bad": { type: "string" } }),
          spaceChild: obj({ "has space": { type: "string" } }),
          "-badPrefix": obj({ ok: { type: "string" } }),
          "space prefix": obj({ ok: { type: "string" } }),
          help: obj({ topic: { type: "string" } }, ["topic"]),
          view: obj({ name: { type: "string" } }, ["name"]),
          foo: obj({ barBaz: { type: "string" } }),
          fooBar: obj({ baz: { type: "string" } }),
          "webhook-minTtlMs": { type: "string" },
          hidden: obj({ secret: { type: "string" } }),
        }),
      },
      "impl.other": { description: "Other.", audience: ["api"], input: obj({ opts: obj({ x: { type: "string" } }) }) },
    },
    events: { "impl.ticks": { description: "Ticks.", audience: ["cli"], input: obj({ opts: obj({ x: { type: "string" } }) }) } },
  });

  assert.deepEqual(cliFlagErrors(makeCatalog({ "impl.run": { capnp: { primary: "address", "x-note": "ok" } } }, undefined, undefined, "exact"), "cli"), []);
  const cases: readonly (readonly [unknown, RegExp, CliFlagCase])[] = [
    ["bad", /must be an object/, "kebab"],
    [{ "no.such": { a: {} } }, /not a capability/, "kebab"],
    [{ "impl.ticks": { opts: {} } }, /not a capability/, "kebab"],
    [{ "impl.run": {} }, /non-empty object/, "kebab"],
    [{ "impl.run": { capnp: { unknownKey: true } } }, /unknown member unknownKey/, "kebab"],
    [{ "impl.run": { capnp: { primary: "" } } }, /non-empty string/, "kebab"],
    [{ "impl.run": { hidden: {} } }, /not a top-level input property/, "kebab"],
    [{ "impl.run": { nullableObj: {} } }, /type "object"/, "kebab"],
    [{ "impl.run": { emptyObj: {} } }, /non-empty properties/, "kebab"],
    [{ "impl.run": { withFilter: {} } }, /filter flag/, "kebab"],
    [{ "impl.run": { withAttachArray: {} } }, /attachment input/, "kebab"],
    [{ "impl.run": { badChild: {} } }, /not a valid flag name/, "kebab"],
    [{ "impl.run": { foo: {}, fooBar: {} } }, /--foo-bar-baz/, "kebab"],
    [{ "impl.run": { help: { primary: "topic" } } }, /reserved flag/, "kebab"],
    [{ "impl.run": { view: { primary: "name" } } }, /output view flags/, "kebab"],
    [{ "impl.run": { emptyChild: {} } }, /not a valid flag name/, "exact"],
    [{ "impl.run": { dashChild: {} } }, /not a valid flag name/, "exact"],
    [{ "impl.run": { spaceChild: {} } }, /not a valid flag name/, "exact"],
    [{ "impl.run": { "-badPrefix": {} } }, /not a valid flag name/, "exact"],
    [{ "impl.run": { "space prefix": {} } }, /not a valid flag name/, "exact"],
    [{ "impl.run": { webhook: {} } }, /--webhook-minTtlMs/, "exact"],
    [{ "impl.run": { webhook: {} } }, /--webhook-min-ttl-ms/, "any"],
  ];
  for (const [flagSets, pattern, flagCase] of cases) {
    assert.ok(cliFlagErrors(makeCatalog(flagSets, undefined, undefined, flagCase), "cli").some((e) => pattern.test(e)), `expected ${pattern} for ${flagCase} ${JSON.stringify(flagSets)}`);
  }

  const fsInput = cliInputSchema(obj({
    pollLease: { ...obj({ mcp: { type: "string" }, tags: { type: "array", items: { type: "string" } } }, ["mcp"]), title: "Poll lease" },
    webhook: obj({ cert: { type: "string" }, minTtlMs: { type: "integer" } }, ["cert"]),
  }), {});
  const sets = { pollLease: { primary: "mcp" }, webhook: {} };
  assert.equal(
    cliUsage("tool", "impl.run", fsInput, "exact", sets),
    "tool impl run [--pollLease <string>] [--pollLease-tags <string>...] [--webhook-cert <string>] [--webhook-minTtlMs <integer>]",
  );
  assert.equal(
    cliUsage("tool", "impl.run", fsInput, "kebab", sets),
    "tool impl run [--poll-lease <string>] [--poll-lease-tags <string>...] [--webhook-cert <string>] [--webhook-min-ttl-ms <integer>]",
  );
  assert.match(cliHelp(cliSynopsis("tool", "impl.run", fsInput, "any", sets), "Run.", fsInput, { flagCase: "any", flagSets: sets }), /Poll lease \(requires --poll-lease when set\):/);
  assert.deepEqual(
    cliNormalizeFlagArgs(["--pollLease", "http://a", "--webhookMinTtlMs", "5", "--webhook_cert=c.pem", "--pollLeaseTags", "a", "--poll_lease_tags=b"], fsInput, "any", { flagSets: sets }),
    { args: ["--poll-lease", "http://a", "--webhook-min-ttl-ms", "5", "--webhook-cert=c.pem", "--poll-lease-tags", "a", "--poll-lease-tags=b"] },
  );
  const dupChild = cliNormalizeFlagArgs(["--webhook-min-ttl-ms", "1", "--webhookMinTtlMs", "2"], fsInput, "any", { flagSets: sets });
  assert.ok("error" in dupChild && dupChild.error.includes("--webhook-min-ttl-ms"));
  const dupPrimary = cliNormalizeFlagArgs(["--poll-lease", "a", "--pollLease", "b"], fsInput, "any", { flagSets: sets });
  assert.ok("error" in dupPrimary && dupPrimary.error.includes("--poll-lease"));

  const withAliases = makeCatalog(
    { "impl.run": { capnp: { primary: "address" } }, "impl.other": { opts: {} }, "impl.ticks": { opts: {} } },
    { run: { capability: "impl.run" }, fixed: { capability: "impl.run", input: { capnp: { address: "a" } } }, "--capnp": { capability: "impl.run" } },
    "run",
  );
  const aliasRes = cliAliases(withAliases, "cli");
  assert.ok(aliasRes.errors.some((e) => e.includes("--capnp") && e.includes("default alias run")));
  const fixed = aliasRes.aliases.find((a) => a.name === "fixed");
  assert.ok(fixed !== undefined && cliAliasFlagSets(withAliases, "cli", fixed) === undefined);

  const projected = targetCatalog(withAliases, "cli");
  assert.deepEqual(at(at(projected.targets.cli?.options, "cli"), "flagSets"), { "impl.run": { capnp: { primary: "address" } } });
});
