import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { generateCapnp, GenerateError, isCatalog, parseCapnpLockfile } from "../src/index.ts";
import type { Catalog } from "../src/index.ts";
import { bundledProgram } from "./bundled-program.ts";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const AIRCON_CATALOG = join(REPO_ROOT, "examples/aircon/acidcatgen/aircon.acidcat.json");
const SCHEMAS_DIR = join(REPO_ROOT, "schemas");

function folderOf(t: TestContext): string {
  const temporary = join(REPO_ROOT, ".tmp");
  mkdirSync(temporary, { recursive: true });
  const folder = mkdtempSync(join(temporary, "generate-capnp-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function hasCapnpCompiler(): boolean {
  const probe = spawnSync("capnp", ["--version"], { encoding: "utf-8" });
  return probe.status === 0;
}

function assertCapnpCompiles(file: string, includeDir?: string): void {
  if (!hasCapnpCompiler()) return;
  const args = ["compile", ...(includeDir === undefined ? [] : ["-I", includeDir]), "-o-", file];
  const result = spawnSync("capnp", args, { encoding: "utf-8" });
  assert.equal(result.status, 0, `capnp compile failed for ${file}:\n${result.stderr}`);
}

const runCli = (...args: string[]) =>
  spawnSync(process.execPath, [bundledProgram("src/main.ts"), ...args], { encoding: "utf-8" });

test("acid-cat generate capnp emits a valid aircon schema and lockfile that passes capnp compile and --check", (t) => {
  const folder = folderOf(t);
  const out = join(folder, "aircon.capnp");
  const lock = `${out}.lock.json`;

  const first = runCli("generate", "capnp", AIRCON_CATALOG, "--out", out);
  assert.equal(first.status, 0, first.stderr);
  assert.ok(existsSync(out));
  assert.ok(existsSync(lock));
  assertCapnpCompiles(out);

  const checkRun = runCli("generate", "capnp", AIRCON_CATALOG, "--out", out, "--check");
  assert.equal(checkRun.status, 0, checkRun.stderr);

  const parsedLock = parseCapnpLockfile(readFileSync(lock, "utf-8"), lock);
  assert.equal(parsedLock.version, 1);
  assert.match(parsedLock.fileId, /^0x[89a-f][0-9a-f]{15}$/u);
  assert.ok(parsedLock.types.Status !== undefined);
  assert.ok(parsedLock.types.ApiService !== undefined);

  const importedOut = join(folder, "aircon-imported.capnp");
  const importedRun = runCli("generate", "capnp", AIRCON_CATALOG, "--out", importedOut, "--acidcat-import", "/acidcat.capnp");
  assert.equal(importedRun.status, 0, importedRun.stderr);
  assertCapnpCompiles(importedOut, SCHEMAS_DIR);
});

test("typed bindings retain catalog keys, locked ordinals and compiler offsets, and --check detects stale codecs", (t) => {
  if (!hasCapnpCompiler()) return t.skip("capnp compiler required");
  const folder = folderOf(t);
  const bindings = join(folder, "api.json");
  const args = ["generate", "capnp", AIRCON_CATALOG, "--target", "api", "--out", join(folder, "api.capnp"), "--bindings", bindings];
  const result = runCli(...args);
  assert.equal(result.status, 0, result.stderr);
  const source = readFileSync(bindings, "utf8");
  assert.partialDeepStrictEqual(JSON.parse(source), {
    types: {
      AirconStatusChangedOccurrence: { words: 2, pointers: 4, fields: [
        { name: "eventId", offset: 0 },
        { name: "timestamp", offset: 1, optional: true },
        { name: "data", offset: 2 },
        { name: "cursor", offset: 3, optional: true },
        { name: "truncated", offset: 0 },
        { name: "timestampMs", type: "Int64", offset: 1, presence: 1, optional: true },
        { name: "cursorIsEventId", offset: 2 },
      ] },
      AirconPowerSetInput: { fields: [{ name: "onValue", key: "on", type: "Bool", offset: 0 }] },
      AirconReadingsListInput: { fields: [{ key: "limit", presence: 64 }] },
    },
    services: { api: { methods: [
      { id: "aircon.power.set", ordinal: 4, kind: "call" },
      { id: "aircon.power.set", kind: "invoke" },
      { id: "aircon.status.changed", kind: "batch" },
    ] } },
  });
  const check = runCli(...args, "--check");
  assert.equal(check.status, 0, check.stderr);
  writeFileSync(bindings, "{}");
  assert.equal(runCli(...args, "--check").status, 1);
  assert.equal(readFileSync(bindings, "utf8"), "{}");
});

test("typed occurrences reserve the old name ordinal and append compact fields", () => {
  const catalog: unknown = JSON.parse(readFileSync(AIRCON_CATALOG, "utf8"));
  assert.ok(isCatalog(catalog));
  const fresh = generateCapnp(catalog).lockfile;
  const type = fresh.types.AirconStatusChangedOccurrence;
  assert.ok(type?.kind === "struct");
  assert.deepEqual(Object.keys(type.fields), ["eventId", "timestamp", "data", "cursor", "truncated", "timestampMs", "hasTimestampMs", "cursorIsEventId"]);
  const legacy = {
    ...type, nextOrdinal: 6, fields: {
      eventId: { ordinal: 0, type: "Text" }, name: { ordinal: 1, type: "Text" },
      timestamp: { ordinal: 2, type: "Text" }, data: { ordinal: 3, type: "Status" },
      cursor: { ordinal: 4, type: "Text" }, truncated: { ordinal: 5, type: "Bool" },
    },
  };
  const lockfile = { ...fresh, types: { ...fresh.types, AirconStatusChangedOccurrence: legacy } };
  const migrated = generateCapnp(catalog, { lockfile });
  assert.match(migrated.schema, /obsolete1 @1 :Text;\s+timestamp @2 :Text;\s+data @3 :Status;\s+cursor @4 :Text;\s+truncated @5 :Bool;\s+timestampMs @6 :Int64;\s+hasTimestampMs @7 :Bool;\s+cursorIsEventId @8 :Bool;/u);
  assert.deepEqual(generateCapnp(catalog, { lockfile: migrated.lockfile }).lockfile, migrated.lockfile);
});

test("reordering object properties preserves @N field ordinals and adding/removing fields keeps wire layout stable", (t) => {
  const folder = folderOf(t);
  const baseCatalog: Catalog = {
    acidcat: "0.1",
    title: "Telemetry",
    targets: { api: { surfaces: ["capnp"] } },
    $defs: {
      Reading: {
        type: "object",
        required: ["alpha", "beta", "gamma"],
        properties: {
          alpha: { type: "number" },
          beta: { type: "string" },
          gamma: { type: "boolean" },
        },
      },
    },
    capabilities: {
      "telemetry.read": {
        description: "Read current telemetry.",
        audience: ["api"],
        output: { $ref: "#/$defs/Reading" },
      },
    },
  };

  const first = generateCapnp(baseCatalog);
  const previous = parseCapnpLockfile(JSON.stringify(first.lockfile).replaceAll(", negative :Bool)", ")"), "previous.lock.json");
  assert.deepEqual(generateCapnp(baseCatalog, { lockfile: previous }).lockfile, first.lockfile);
  const firstLock = first.lockfile.types.Reading;
  assert.ok(firstLock !== undefined && firstLock.kind === "struct");
  assert.equal(firstLock.fields.alpha?.ordinal, 0);
  assert.equal(firstLock.fields.beta?.ordinal, 1);
  assert.equal(firstLock.fields.gamma?.ordinal, 2);

  const reorderedCatalog: Catalog = {
    ...baseCatalog,
    $defs: {
      Reading: {
        type: "object",
        required: ["gamma", "beta", "alpha", "aardvark"],
        properties: {
          gamma: { type: "boolean" },
          aardvark: { type: "integer" },
          beta: { type: "string" },
          alpha: { type: "number" },
        },
      },
    },
  };

  const second = generateCapnp(reorderedCatalog, { lockfile: first.lockfile });
  const secondLock = second.lockfile.types.Reading;
  assert.ok(secondLock !== undefined && secondLock.kind === "struct");
  assert.equal(secondLock.id, firstLock.id);
  assert.equal(secondLock.fields.alpha?.ordinal, 0);
  assert.equal(secondLock.fields.beta?.ordinal, 1);
  assert.equal(secondLock.fields.gamma?.ordinal, 2);
  assert.equal(secondLock.fields.aardvark?.ordinal, 3);

  const removedCatalog: Catalog = {
    ...baseCatalog,
    $defs: {
      Reading: {
        type: "object",
        required: ["alpha", "gamma", "aardvark", "zeta"],
        properties: {
          alpha: { type: "number" },
          gamma: { type: "boolean" },
          aardvark: { type: "integer" },
          zeta: { type: "string" },
        },
      },
    },
  };

  const third = generateCapnp(removedCatalog, { lockfile: second.lockfile });
  const thirdLock = third.lockfile.types.Reading;
  assert.ok(thirdLock !== undefined && thirdLock.kind === "struct");
  assert.equal(thirdLock.fields.beta?.ordinal, 1);
  assert.equal(thirdLock.fields.beta?.removed, true);
  assert.equal(thirdLock.fields.zeta?.ordinal, 4);
  assert.match(third.schema, /obsolete1 @1 :Text;/u);
  assert.match(third.schema, /zeta @4 :Text;/u);

  const schemaPath = join(folder, "evolved.capnp");
  writeFileSync(schemaPath, third.schema);
  assertCapnpCompiles(schemaPath);
});

test("incompatible field type changes are rejected with a diagnostic naming the type and field", () => {
  const initial: Catalog = {
    acidcat: "0.1",
    title: "Unit",
    targets: { api: { surfaces: ["capnp"] } },
    $defs: {
      Status: {
        type: "object",
        required: ["celsius"],
        properties: { celsius: { type: "number" } },
      },
    },
    capabilities: {
      "unit.status.get": {
        description: "Get unit status.",
        audience: ["api"],
        output: { $ref: "#/$defs/Status" },
      },
    },
  };

  const locked = generateCapnp(initial).lockfile;
  const broken: Catalog = {
    ...initial,
    $defs: {
      Status: {
        type: "object",
        required: ["celsius"],
        properties: { celsius: { type: "string" } },
      },
    },
  };

  assert.throws(
    () => generateCapnp(broken, { lockfile: locked }),
    (error: unknown) => {
      assert.ok(error instanceof GenerateError);
      assert.match(error.message, /Status\.celsius/u);
      assert.match(error.message, /Float64/u);
      assert.match(error.message, /Text/u);
      return true;
    },
  );
});

test("maps recursive JSONValue, NonFiniteNumber, additionalProperties maps, nullable primitives, and tagged failures", (t) => {
  const folder = folderOf(t);
  const raw: unknown = {
    acidcat: "0.1",
    title: "Parcel sorting",
    targets: { "sorting-hub": { surfaces: ["capnp"] } },
    $defs: {
      JSONValue: {
        anyOf: [
          { type: "string" },
          { type: "number" },
          { type: "boolean" },
          { type: "null" },
          { type: "array", items: { $ref: "#/$defs/JSONValue" } },
          { type: "object", additionalProperties: { $ref: "#/$defs/JSONValue" } },
        ],
      },
      NonFiniteNumber: {
        anyOf: [
          { type: "number" },
          { enum: ["Infinity", "-Infinity", "NaN"] },
        ],
      },
      Metadata: {
        type: "object",
        additionalProperties: { $ref: "#/$defs/JSONValue" },
      },
      Session: {
        type: "object",
        required: ["token"],
        properties: {
          token: { type: "string" },
          weightKg: { type: ["number", "null"] },
          extra: { $ref: "#/$defs/Metadata" },
          metric: { $ref: "#/$defs/NonFiniteNumber" },
        },
      },
    },
    capabilities: {
      "parcel.sort.start": {
        description: "Start sorting a parcel.",
        audience: ["sorting-hub"],
        input: {
          type: "object",
          required: ["width", "height"],
          properties: {
            width: { type: "number" },
            height: { type: "number" },
            session: { $ref: "#/$defs/Session" },
          },
        },
        output: { $ref: "#/$defs/Session" },
        failures: {
          SorterOffline: { type: "object", properties: { reason: { type: "string" } } },
          InvalidState: { type: "object" },
        },
      },
    },
    events: {
      "parcel.sorted": {
        description: "A parcel leaves the sorter.",
        audience: ["sorting-hub"],
        payload: {
          type: "object",
          required: ["sequence"],
          properties: {
            sequence: { type: "integer" },
            metadata: { $ref: "#/$defs/Metadata" },
          },
        },
      },
    },
  };
  assert.ok(isCatalog(raw));
  const result = generateCapnp(raw);
  assert.match(result.schema, /struct JSONValue @0x/u);
  assert.match(result.schema, /struct NonFiniteNumber @0x/u);
  assert.match(result.schema, /struct Metadata @0x/u);
  assert.match(result.schema, /struct Session @0x/u);
  assert.match(result.schema, /interface SortingHubService @0x/u);
  assert.match(result.schema, /hasWeightKg @/u);
  assert.match(result.schema, /struct ParcelSortStartFailure @0x/u);

  const schemaPath = join(folder, "parcel-sample.capnp");
  writeFileSync(schemaPath, result.schema);
  assertCapnpCompiles(schemaPath);
});

test("acid-cat generate capnp --messages-only emits structs and enums without RPC interfaces, scopes with --target, and shares lockfiles cleanly", (t) => {
  const folder = folderOf(t);
  const fullOut = join(folder, "aircon-full.capnp");
  const sharedLock = join(folder, "aircon.capnp.lock.json");
  const messagesOut = join(folder, "aircon-messages.capnp");

  const fullRun = runCli("generate", "capnp", AIRCON_CATALOG, "--out", fullOut, "--lock", sharedLock);
  assert.equal(fullRun.status, 0, fullRun.stderr);
  const fullLockBefore = readFileSync(sharedLock, "utf-8");

  const msgRun = runCli("generate", "capnp", "--messages-only", AIRCON_CATALOG, "--out", messagesOut, "--lock", sharedLock);
  assert.equal(msgRun.status, 0, msgRun.stderr);
  const msgSchema = readFileSync(messagesOut, "utf-8");
  assert.doesNotMatch(msgSchema, /^\s*interface\s+/mu);
  assert.doesNotMatch(msgSchema, /AcidCatSubscriptionHandle|AcidCatSubscribeResult/u);
  assert.match(msgSchema, /struct AcidCatCallFailure\b/u);
  assert.match(msgSchema, /struct AcidCatJsonValue\b/u);
  assert.match(msgSchema, /struct Status @0x/u);
  assert.match(msgSchema, /struct AirconPowerSetInput @0x/u);
  assert.match(msgSchema, /struct AirconPowerSetOutcome @0x/u);
  assert.match(msgSchema, /struct AirconStatusChangedOccurrence @0x/u);
  assertCapnpCompiles(messagesOut);

  assert.equal(readFileSync(sharedLock, "utf-8"), fullLockBefore, "shared lockfile must remain byte-for-byte identical");
  const checkMsg = runCli("generate", "capnp", "--messages-only", AIRCON_CATALOG, "--out", messagesOut, "--lock", sharedLock, "--check");
  assert.equal(checkMsg.status, 0, checkMsg.stderr);
  const checkFull = runCli("generate", "capnp", AIRCON_CATALOG, "--out", fullOut, "--lock", sharedLock, "--check");
  assert.equal(checkFull.status, 0, checkFull.stderr);

  const scopedOut = join(folder, "taskbar-messages.capnp");
  const scopedRun = runCli("generate", "capnp", "--messages-only", "--target", "taskbar", AIRCON_CATALOG, "--out", scopedOut, "--lock", sharedLock);
  assert.equal(scopedRun.status, 0, scopedRun.stderr);
  const scopedSchema = readFileSync(scopedOut, "utf-8");
  assert.doesNotMatch(scopedSchema, /^\s*interface\s+/mu);
  assert.match(scopedSchema, /struct AirconPowerSetInput @0x/u);
  assert.match(scopedSchema, /struct Status @0x/u);
  assert.doesNotMatch(scopedSchema, /struct AirconFirmwareUpdateOutcome\b/u);
  assert.doesNotMatch(scopedSchema, /struct Schedule\b/u);
  assertCapnpCompiles(scopedOut);

  const fullLockParsed = parseCapnpLockfile(fullLockBefore, sharedLock);
  const statusId = fullLockParsed.types.Status?.id;
  const powerInputId = fullLockParsed.types.AirconPowerSetInput?.id;
  assert.ok(statusId && scopedSchema.includes(`struct Status @${statusId}`));
  assert.ok(powerInputId && scopedSchema.includes(`struct AirconPowerSetInput @${powerInputId}`));
});

test("acid-cat generate capnp --messages-only supports --bindings and rejects invalid flag combinations with exit code 3", (t) => {
  const folder = folderOf(t);

  const wrongCore = runCli("generate", "ts", AIRCON_CATALOG, "--messages-only", "--out", join(folder, "out.ts"));
  assert.equal(wrongCore.status, 3);
  assert.equal(wrongCore.stdout, "");
  assert.match(wrongCore.stderr, /--messages-only/u);

  const withImport = runCli("generate", "capnp", AIRCON_CATALOG, "--messages-only", "--acidcat-import", "/acidcat.capnp", "--out", join(folder, "bad.capnp"));
  assert.equal(withImport.status, 3);
  assert.equal(withImport.stdout, "");
  assert.match(withImport.stderr, /invalid-input/u);

  const bindingsWithImport = runCli("generate", "capnp", AIRCON_CATALOG, "--bindings", join(folder, "bad.json"), "--acidcat-import", "/acidcat.capnp", "--out", join(folder, "bad.capnp"));
  assert.equal(bindingsWithImport.status, 3);
  assert.equal(bindingsWithImport.stdout, "");
  assert.match(bindingsWithImport.stderr, /invalid-input/u);

  if (!hasCapnpCompiler()) return;
  const out = join(folder, "api-messages.capnp");
  const bindings = join(folder, "api-messages.bindings.json");
  const args = ["generate", "capnp", AIRCON_CATALOG, "--messages-only", "--target", "api", "--out", out, "--bindings", bindings];
  const res = runCli(...args);
  assert.equal(res.status, 0, res.stderr);
  const parsed: unknown = JSON.parse(readFileSync(bindings, "utf-8"));
  assert.partialDeepStrictEqual(parsed, {
    capabilities: {
      api: [
        { id: "aircon.diagnostics.attach", input: "AirconDiagnosticsAttachInput", result: "AirconDiagnosticsAttachOutcome" },
        { id: "aircon.diagnostics.capture", result: "AirconDiagnosticsCaptureOutcome" },
        { id: "aircon.fan.set", input: "AirconFanSetInput", result: "AirconFanSetOutcome" },
        { id: "aircon.mode.set", input: "AirconModeSetInput", result: "AirconModeSetOutcome" },
        { id: "aircon.power.set", input: "AirconPowerSetInput", result: "AirconPowerSetOutcome" },
        { id: "aircon.readings.list", input: "AirconReadingsListInput", result: "AirconReadingsListOutcome" },
        { id: "aircon.schedule.set", input: "AirconScheduleSetInput", result: "AirconScheduleSetOutcome" },
        { id: "aircon.status.get", result: "AirconStatusGetOutcome" },
        { id: "aircon.status.report", result: "AirconStatusReportOutcome" },
        { id: "aircon.status.restore", input: "AirconStatusRestoreInput", result: "AirconStatusRestoreOutcome" },
        { id: "aircon.temperature.check", input: "AirconTemperatureCheckInput", result: "AirconTemperatureCheckOutcome" },
        { id: "aircon.temperature.set", input: "AirconTemperatureSetInput", result: "AirconTemperatureSetOutcome" },
      ],
    },
    types: {
      AirconPowerSetInput: { fields: [{ name: "onValue", key: "on", type: "Bool", offset: 0 }] },
    },
  });
  assert.ok(typeof parsed === "object" && parsed !== null && !("services" in parsed) && !("handle" in parsed));
  assert.equal(runCli(...args, "--check").status, 0);
});

test("generateCapnp emits typed structs for constraint-only objects and falls back to AcidCatJsonValue for unsafe allOf", (t) => {
  const folder = folderOf(t);
  const raw: unknown = JSON.parse(`{
    "acidcat": "0.1",
    "title": "Constrained",
    "targets": { "api": { "surfaces": ["capnp"] } },
    "capabilities": {
      "job.run": {
        "description": "Run a constrained job.",
        "audience": ["api"],
        "input": {
          "type": "object",
          "properties": {
            "mode": { "enum": ["fast", "full"] },
            "token": { "type": "string" }
          },
          "if": { "properties": { "mode": { "const": "full" } }, "required": ["mode"] },
          "then": { "required": ["token"] }
        }
      },
      "job.extend": {
        "description": "Introduce undeclared property via allOf.",
        "audience": ["api"],
        "input": {
          "type": "object",
          "properties": { "a": { "type": "string" } },
          "allOf": [{ "type": "object", "properties": { "b": { "type": "integer" } } }]
        }
      }
    }
  }`);
  assert.ok(isCatalog(raw));
  const result = generateCapnp(raw);
  assert.match(result.schema, /struct JobRunInput @0x[\s\S]*mode @/u);
  assert.match(result.schema, /struct JobRunInput @0x[\s\S]*token @\d+ :Text;/u);
  assert.doesNotMatch(result.schema, /struct JobExtendInput\b/u);
  assert.match(result.schema, /jobExtend\w* @\d+ \(input :AcidCatJsonValue\)/u);

  const schemaPath = join(folder, "constrained.capnp");
  writeFileSync(schemaPath, result.schema);
  assertCapnpCompiles(schemaPath);
});
