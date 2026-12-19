import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { generate, generateProto, GenerateError, isCatalog, parseProtoLockfile } from "../src/index.ts";
import type { Catalog } from "../src/index.ts";
import { bundledProgram } from "./bundled-program.ts";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const AIRCON_CATALOG = join(REPO_ROOT, "examples/aircon/catalog/aircon.acidcat.json");

function folderOf(t: TestContext): string {
  const temporary = join(REPO_ROOT, ".tmp");
  mkdirSync(temporary, { recursive: true });
  const folder = mkdtempSync(join(temporary, "generate-proto-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

type CompilerInvocation = { readonly command: string; readonly args: readonly string[] };

let cachedProtoc: CompilerInvocation | null | undefined;
function protocInvocation(): CompilerInvocation | null {
  if (cachedProtoc !== undefined) return cachedProtoc;
  if (spawnSync("protoc", ["--version"], { encoding: "utf-8" }).status === 0) {
    cachedProtoc = { command: "protoc", args: [] };
    return cachedProtoc;
  }
  const uvxArgs = ["--offline", "--from", "grpcio-tools", "python", "-m", "grpc_tools.protoc"];
  if (spawnSync("uvx", [...uvxArgs, "--version"], { encoding: "utf-8" }).status === 0) {
    cachedProtoc = { command: "uvx", args: uvxArgs };
    return cachedProtoc;
  }
  cachedProtoc = null;
  return cachedProtoc;
}

let cachedNanopb: CompilerInvocation | null | undefined;
function nanopbInvocation(): CompilerInvocation | null {
  if (cachedNanopb !== undefined) return cachedNanopb;
  if (spawnSync("nanopb_generator", ["--version"], { encoding: "utf-8" }).status === 0 && protocInvocation() !== null) {
    cachedNanopb = { command: "nanopb_generator", args: [] };
    return cachedNanopb;
  }
  const uvxArgs = ["--offline", "--from", "nanopb", "--with", "grpcio-tools", "nanopb_generator"];
  if (spawnSync("uvx", [...uvxArgs, "--version"], { encoding: "utf-8" }).status === 0) {
    cachedNanopb = { command: "uvx", args: uvxArgs };
    return cachedNanopb;
  }
  cachedNanopb = null;
  return cachedNanopb;
}

function assertProtocCompiles(file: string): void {
  const compiler = protocInvocation();
  if (compiler === null) return;
  const dir = dirname(file);
  const desc = join(dir, `${basename(file)}.desc`);
  const result = spawnSync(
    compiler.command,
    [...compiler.args, "-I", dir, `--descriptor_set_out=${desc}`, file],
    { encoding: "utf-8" },
  );
  assert.equal(result.status, 0, `protoc failed for ${file}:\n${result.stderr}`);
}

function assertNanopbGeneratesStaticC(protoFile: string, optionsFile: string): void {
  const generator = nanopbInvocation();
  if (generator === null) return;
  const dir = dirname(protoFile);
  const outDir = join(dir, "nanopb-out");
  mkdirSync(outDir, { recursive: true });
  const result = spawnSync(
    generator.command,
    [...generator.args, "--error-on-unmatched", "-I", dir, "-f", optionsFile, "-D", outDir, protoFile],
    { encoding: "utf-8" },
  );
  assert.equal(result.status, 0, `nanopb_generator failed for ${protoFile}:\n${result.stdout}\n${result.stderr}`);
  const stem = basename(protoFile, ".proto");
  const headerPath = join(outDir, `${stem}.pb.h`);
  const sourcePath = join(outDir, `${stem}.pb.c`);
  assert.ok(existsSync(headerPath), `expected ${headerPath}`);
  assert.ok(existsSync(sourcePath), `expected ${sourcePath}`);
  const header = readFileSync(headerPath, "utf-8");
  assert.doesNotMatch(header, /\bpb_callback_t\b/u, `generated nanopb header must not contain dynamic pb_callback_t:\n${header}`);
}

const runCli = (...args: string[]) =>
  spawnSync(process.execPath, [bundledProgram("src/main.ts"), ...args], { encoding: "utf-8" });

function makeMcuCatalog(): Catalog {
  const raw: unknown = {
    acidcat: "0.1",
    title: "Observatory Focuser",
    targets: {
      mcu: { surfaces: ["http"] },
      host: { surfaces: ["http"] },
    },
    $defs: {
      MotorState: { enum: ["idle", "moving", "fault"] },
      DeviceMode: { enum: ["idle", "auto", "manual"] },
      DeviceTag: { type: "string", maxLength: 16 },
      NullableNote: { type: ["string", "null"], maxLength: 40 },
      SensorLabels: {
        type: "object",
        maxProperties: 4,
        propertyNames: { type: "string", maxLength: 12 },
        additionalProperties: { type: "string", maxLength: 24 },
      },
      FocuserPosition: {
        type: "object",
        required: ["steps", "state", "mode", "recentSamples", "waypoints", "matrix"],
        properties: {
          steps: { type: "integer", minimum: 0, maximum: 100000 },
          temperatureC: { type: "number" },
          state: { $ref: "#/$defs/MotorState" },
          mode: { $ref: "#/$defs/DeviceMode" },
          note: { $ref: "#/$defs/NullableNote" },
          tag: { $ref: "#/$defs/DeviceTag" },
          labels: { $ref: "#/$defs/SensorLabels" },
          recentSamples: {
            type: "array",
            maxItems: 8,
            items: { type: "integer" },
          },
          waypoints: {
            type: "array",
            maxItems: 4,
            items: { type: "string", maxLength: 20 },
          },
          matrix: {
            type: "array",
            maxItems: 2,
            items: {
              type: "array",
              maxItems: 3,
              items: { type: "number" },
            },
          },
          optionalFlags: {
            type: ["array", "null"],
            maxItems: 3,
            items: { type: "boolean" },
          },
          switch: { type: "boolean" },
          default: { type: "string", maxLength: 10 },
        },
      },
      HostDebugDump: {
        type: "object",
        required: ["raw"],
        properties: {
          raw: { type: "string" },
          extra: {},
        },
      },
    },
    capabilities: {
      "focuser.move": {
        description: "Move the focuser to a target step count.",
        audience: ["mcu", "host"],
        input: {
          type: "object",
          required: ["targetSteps", "command"],
          properties: {
            targetSteps: { type: "integer", minimum: 0, maximum: 100000 },
            label: { type: "string", maxLength: 32 },
            command: {
              oneOf: [
                { title: "absolute", type: "integer" },
                { title: "named", type: "string", maxLength: 16 },
                { title: "steps", type: "array", maxItems: 4, items: { type: "integer" } },
              ],
            },
          },
        },
        output: { $ref: "#/$defs/FocuserPosition" },
        state: { $ref: "#/$defs/FocuserPosition" },
        failures: {
          LimitReached: {
            type: "object",
            required: ["_tag", "reason"],
            properties: {
              _tag: { const: "LimitReached" },
              reason: { type: "string", maxLength: 48 },
            },
          },
          MotorBusy: {
            type: "object",
            required: ["_tag"],
            properties: {
              _tag: { const: "MotorBusy" },
            },
          },
        },
      },
      "focuser.home": {
        description: "Return the focuser to its home switch.",
        audience: ["mcu"],
      },
      "host.debug.dump": {
        description: "Dump unbounded diagnostic text on the host only.",
        audience: ["host"],
        output: { $ref: "#/$defs/HostDebugDump" },
      },
    },
    events: {
      "focuser.position.changed": {
        description: "Emitted when the focuser finishes moving.",
        audience: ["mcu"],
        payload: { $ref: "#/$defs/FocuserPosition" },
      },
    },
  };
  assert.ok(isCatalog(raw));
  return raw;
}

test("acid-cat generate --proto emits valid proto3 messages and lockfile for aircon and passes --check", (t) => {
  const folder = folderOf(t);
  const out = join(folder, "aircon.proto");
  const lock = `${out}.lock.json`;

  const first = runCli("generate", "--proto", AIRCON_CATALOG, "--out", out);
  assert.equal(first.status, 0, first.stderr);
  assert.ok(existsSync(out));
  assert.ok(existsSync(lock));

  const schema = readFileSync(out, "utf-8");
  assert.match(schema, /^syntax = "proto3";$/mu);
  assert.match(schema, /^package living_room_air_conditioner;$/mu);
  assert.doesNotMatch(schema, /^\s*service\s+/mu);
  assert.doesNotMatch(schema, /^\s*rpc\s+/mu);
  assert.match(schema, /enum FanSpeed \{/u);
  assert.match(schema, /FAN_SPEED_AUTO = 1;/u);
  assert.match(schema, /MODE_AUTO = 5;/u);
  assert.match(schema, /message Status \{/u);
  assert.match(schema, /message AirconPowerSetInput \{/u);
  assert.match(schema, /message AirconPowerSetOutcome \{/u);
  assert.match(schema, /message AirconStatusChangedOccurrence \{/u);
  assertProtocCompiles(out);

  const checkRun = runCli("generate", "--proto", AIRCON_CATALOG, "--out", out, "--check");
  assert.equal(checkRun.status, 0, checkRun.stderr);

  const coreRun = runCli("generate", "--core", "proto", AIRCON_CATALOG, "--out", out, "--check");
  assert.equal(coreRun.status, 0, coreRun.stderr);

  const parsedLock = parseProtoLockfile(readFileSync(lock, "utf-8"), lock);
  assert.equal(parsedLock.version, 1);
  assert.equal(parsedLock.package, "living_room_air_conditioner");
  assert.ok(parsedLock.types.Status?.kind === "message");
  assert.ok(parsedLock.types.Mode?.kind === "enum");

  writeFileSync(out, `${schema}\n// drifted\n`);
  assert.equal(runCli("generate", "--proto", AIRCON_CATALOG, "--out", out, "--check").status, 1);
  assert.match(readFileSync(out, "utf-8"), /\/\/ drifted/u);
});

test("reordering properties preserves field numbers, removals emit reserved, and incompatible changes fail", (t) => {
  const folder = folderOf(t);
  const baseCatalog: Catalog = {
    acidcat: "0.1",
    title: "Telemetry",
    targets: { mcu: { surfaces: ["http"] } },
    $defs: {
      Mode: { enum: ["idle", "active", "sleep"] },
      Reading: {
        type: "object",
        required: ["alpha", "beta", "gamma"],
        properties: {
          alpha: { type: "number" },
          beta: { type: "string", maxLength: 16 },
          gamma: { type: "boolean" },
        },
      },
    },
    capabilities: {
      "telemetry.read": {
        description: "Read current telemetry.",
        audience: ["mcu"],
        output: { $ref: "#/$defs/Reading" },
      },
    },
  };

  const first = generateProto(baseCatalog);
  const firstLock = first.lockfile.types.Reading;
  assert.ok(firstLock?.kind === "message");
  assert.equal(firstLock.fields.alpha?.number, 1);
  assert.equal(firstLock.fields.beta?.number, 2);
  assert.equal(firstLock.fields.gamma?.number, 3);
  assert.equal(generate(baseCatalog, "proto"), first.schema);

  const reorderedCatalog: Catalog = {
    ...baseCatalog,
    $defs: {
      ...baseCatalog.$defs,
      Reading: {
        type: "object",
        required: ["gamma", "beta", "alpha", "aardvark"],
        properties: {
          gamma: { type: "boolean" },
          aardvark: { type: "integer" },
          beta: { type: "string", maxLength: 32 },
          alpha: { type: "number" },
        },
      },
    },
  };

  const second = generateProto(reorderedCatalog, { lockfile: first.lockfile });
  const secondLock = second.lockfile.types.Reading;
  assert.ok(secondLock?.kind === "message");
  assert.equal(secondLock.fields.alpha?.number, 1);
  assert.equal(secondLock.fields.beta?.number, 2);
  assert.equal(secondLock.fields.gamma?.number, 3);
  assert.equal(secondLock.fields.aardvark?.number, 4);

  const removedCatalog: Catalog = {
    ...baseCatalog,
    $defs: {
      Mode: { enum: ["idle", "sleep", "turbo"] },
      Reading: {
        type: "object",
        required: ["alpha", "gamma", "aardvark", "zeta"],
        properties: {
          alpha: { type: "number" },
          gamma: { type: "boolean" },
          aardvark: { type: "integer" },
          zeta: { type: "string", maxLength: 16 },
        },
      },
    },
  };

  const third = generateProto(removedCatalog, { lockfile: second.lockfile });
  const thirdLock = third.lockfile.types.Reading;
  assert.ok(thirdLock?.kind === "message");
  assert.equal(thirdLock.fields.beta?.number, 2);
  assert.equal(thirdLock.fields.beta?.removed, true);
  assert.equal(thirdLock.fields.zeta?.number, 5);
  assert.match(third.schema, /reserved 2;\n  reserved "beta";/u);
  assert.match(third.schema, /string zeta = 5;/u);
  assert.match(third.schema, /reserved 2;\n  reserved "MODE_ACTIVE";/u);
  assert.match(third.schema, /MODE_TURBO = 4;/u);

  const schemaPath = join(folder, "evolved.proto");
  writeFileSync(schemaPath, third.schema);
  assertProtocCompiles(schemaPath);

  const brokenCatalog: Catalog = {
    ...baseCatalog,
    $defs: {
      ...baseCatalog.$defs,
      Reading: {
        type: "object",
        required: ["alpha", "beta", "gamma"],
        properties: {
          alpha: { type: "string" },
          beta: { type: "string" },
          gamma: { type: "boolean" },
        },
      },
    },
  };

  assert.throws(
    () => generateProto(brokenCatalog, { lockfile: first.lockfile }),
    (error: unknown) => {
      assert.ok(error instanceof GenerateError);
      assert.match(error.message, /Reading\.alpha/u);
      assert.match(error.message, /double/u);
      assert.match(error.message, /string/u);
      return true;
    },
  );
});

test("acid-cat generate --proto --nanopb scopes with --target, derives .options, passes --check, and generates static C structs", (t) => {
  const folder = folderOf(t);
  const catalogPath = join(folder, "focuser.acidcat.json");
  writeFileSync(catalogPath, `${JSON.stringify(makeMcuCatalog(), null, 2)}\n`);

  const out = join(folder, "focuser.proto");
  const lock = `${out}.lock.json`;
  const options = join(folder, "focuser.options");

  const untargeted = runCli("generate", "--proto", "--nanopb", catalogPath, "--out", out);
  assert.equal(untargeted.status, 1);
  assert.match(untargeted.stderr, /HostDebugDump\.raw.*maxLength/u);
  assert.match(untargeted.stderr, /HostDebugDump\.extra.*dynamic JSON/u);
  assert.ok(!existsSync(out));
  assert.ok(!existsSync(options));

  const targeted = runCli(
    "generate",
    "--proto",
    "--nanopb",
    "--target",
    "mcu",
    "--proto-package",
    "observatory.focuser",
    catalogPath,
    "--out",
    out,
  );
  assert.equal(targeted.status, 0, targeted.stderr);
  assert.ok(existsSync(out));
  assert.ok(existsSync(lock));
  assert.ok(existsSync(options));

  const schema = readFileSync(out, "utf-8");
  const opts = readFileSync(options, "utf-8");
  assert.match(schema, /^package observatory\.focuser;$/mu);
  assert.doesNotMatch(schema, /HostDebugDump/u);
  assert.doesNotMatch(schema, /AcidCatJsonValue/u);
  assert.match(schema, /bool switch_value = /u);
  assert.match(schema, /optional string default_value = /u);

  assert.match(opts, /^observatory\.focuser\.AcidCatCallFailure\.message max_size:256$/mu);
  assert.match(opts, /^observatory\.focuser\.DeviceTag\.value max_size:65$/mu);
  assert.match(opts, /^observatory\.focuser\.NullableNote\.value max_size:161$/mu);
  assert.match(opts, /^observatory\.focuser\.SensorLabelsEntry\.key max_size:49$/mu);
  assert.match(opts, /^observatory\.focuser\.SensorLabelsEntry\.value max_size:97$/mu);
  assert.match(opts, /^observatory\.focuser\.SensorLabels\.entries max_count:4$/mu);
  assert.match(opts, /^observatory\.focuser\.FocuserPosition\.recent_samples max_count:8$/mu);
  assert.match(opts, /^observatory\.focuser\.FocuserPosition\.waypoints max_count:4 max_size:81$/mu);
  assert.match(opts, /^observatory\.focuser\.FocuserPosition\.matrix max_count:2$/mu);
  assert.match(opts, /^observatory\.focuser\.FocuserPositionMatrixItemList\.items max_count:3$/mu);
  assert.match(opts, /^observatory\.focuser\.FocuserPositionOptionalFlagsList\.items max_count:3$/mu);
  assert.match(opts, /^observatory\.focuser\.FocuserPosition\.default_value max_size:41$/mu);
  assert.match(opts, /^observatory\.focuser\.FocuserMoveInput\.label max_size:129$/mu);
  assert.match(opts, /^observatory\.focuser\.FocuserMoveInputCommand\.named max_size:65$/mu);
  assert.match(opts, /^observatory\.focuser\.FocuserMoveInputCommandStepsList\.items max_count:4$/mu);
  assert.match(opts, /^observatory\.focuser\.FocuserMoveFailureLimitReached\.reason max_size:193$/mu);
  assert.match(opts, /^observatory\.focuser\.FocuserMoveFailureLimitReached\.tag max_size:13$/mu);
  assert.match(opts, /^observatory\.focuser\.FocuserPositionChangedOccurrence\.event_id max_size:65$/mu);
  assert.match(opts, /^observatory\.focuser\.FocuserPositionChangedOccurrence\.timestamp max_size:33$/mu);
  assert.match(opts, /^observatory\.focuser\.FocuserPositionChangedOccurrence\.cursor max_size:65$/mu);

  assertProtocCompiles(out);
  assertNanopbGeneratesStaticC(out, options);

  const checkOk = runCli(
    "generate",
    "--proto",
    "--nanopb",
    "--target",
    "mcu",
    "--proto-package",
    "observatory.focuser",
    catalogPath,
    "--out",
    out,
    "--check",
  );
  assert.equal(checkOk.status, 0, checkOk.stderr);

  writeFileSync(options, "# stale\n");
  const checkStale = runCli(
    "generate",
    "--proto",
    "--nanopb",
    "--target",
    "mcu",
    "--proto-package",
    "observatory.focuser",
    catalogPath,
    "--out",
    out,
    "--check",
  );
  assert.equal(checkStale.status, 1);
  assert.equal(readFileSync(options, "utf-8"), "# stale\n");
});

test("generateProto --nanopb rejects unbounded strings, unbounded arrays, unbounded maps, and recursive cycles clearly", () => {
  const unboundedRaw: unknown = {
    acidcat: "0.1",
    title: "Broken MCU",
    targets: { mcu: { surfaces: ["http"] } },
    $defs: {
      Node: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string" },
          items: { type: "array", items: { type: "integer" } },
          kv: { type: "object", additionalProperties: { type: "integer" } },
          next: { $ref: "#/$defs/Node" },
        },
      },
    },
    capabilities: {
      "node.get": {
        description: "Read a node.",
        audience: ["mcu"],
        output: { $ref: "#/$defs/Node" },
      },
    },
  };
  assert.ok(isCatalog(unboundedRaw));

  const plain = generateProto(unboundedRaw);
  assert.match(plain.schema, /message Node \{/u);

  assert.throws(
    () => generateProto(unboundedRaw, { nanopb: true }),
    (error: unknown) => {
      assert.ok(error instanceof GenerateError);
      assert.match(error.message, /\$defs\.Node\.name.*maxLength/u);
      assert.match(error.message, /\$defs\.Node\.items.*maxItems/u);
      assert.match(error.message, /\$defs\.Node\.kv.*propertyNames\.maxLength/u);
      assert.match(error.message, /\$defs\.Node\.kv.*maxProperties/u);
      assert.match(error.message, /recursive message cycle \(Node -> Node\)/u);
      return true;
    },
  );
});

test("acid-cat generate rejects invalid --proto and --nanopb flag combinations", (t) => {
  const folder = folderOf(t);

  assert.equal(runCli("generate", AIRCON_CATALOG, "--capnp", "--proto", "--out", join(folder, "a.proto")).status, 1);
  assert.equal(runCli("generate", AIRCON_CATALOG, "--core", "ts", "--nanopb", "--out", join(folder, "a.ts")).status, 1);
  assert.equal(runCli("generate", AIRCON_CATALOG, "--core", "ts", "--proto-package", "foo", "--out", join(folder, "a.ts")).status, 1);
  assert.equal(runCli("generate", AIRCON_CATALOG, "--proto", "--messages-only", "--out", join(folder, "a.proto")).status, 1);
  assert.equal(runCli("generate", AIRCON_CATALOG, "--proto", "--bindings", join(folder, "b.json"), "--out", join(folder, "a.proto")).status, 1);
  assert.equal(runCli("generate", AIRCON_CATALOG, "--proto", "--acidcat-import", "/acidcat.capnp", "--out", join(folder, "a.proto")).status, 1);

  const badPkg = runCli("generate", AIRCON_CATALOG, "--proto", "--proto-package", "Bad-Pkg", "--out", join(folder, "a.proto"));
  assert.equal(badPkg.status, 1);
  assert.match(badPkg.stderr, /invalid proto package name/u);

  const collide = runCli("generate", AIRCON_CATALOG, "--proto", "--out", join(folder, "same.proto"), "--lock", join(folder, "same.proto"));
  assert.equal(collide.status, 1);
  assert.match(collide.stderr, /distinct file paths/u);
});

test("field numbers skip protobuf reserved range 19000..19999", () => {
  const catalog: Catalog = {
    acidcat: "0.1",
    title: "Skip",
    targets: { mcu: { surfaces: ["http"] } },
    $defs: {
      Item: {
        type: "object",
        required: ["a", "b"],
        properties: { a: { type: "integer" }, b: { type: "integer" } },
      },
    },
    capabilities: {
      "item.get": { description: "Get item.", audience: ["mcu"], output: { $ref: "#/$defs/Item" } },
    },
  };
  const seedLock = parseProtoLockfile(
    JSON.stringify({
      version: 1,
      package: "skip",
      types: {
        Item: { kind: "message", nextNumber: 18999, fields: {} },
      },
    }),
    "seed.lock.json",
  );
  const res = generateProto(catalog, { lockfile: seedLock });
  const item = res.lockfile.types.Item;
  assert.ok(item?.kind === "message");
  assert.equal(item.fields.a?.number, 18999);
  assert.equal(item.fields.b?.number, 20000);
  assert.equal(item.nextNumber, 20001);
});

test("shared lockfile stays byte-for-byte identical across full --proto and scoped --target --nanopb", () => {
  const catalog = makeMcuCatalog();
  const full = generateProto(catalog);
  const scoped = generateProto(catalog, { targets: ["mcu"], nanopb: true, lockfile: full.lockfile });
  assert.equal(scoped.lockfileText, full.lockfileText);
  assert.equal(scoped.lockfile.package, full.lockfile.package);
  assert.ok(scoped.optionsText !== undefined);
});

test("parseProtoLockfile rejects malformed JSON, wrong version, and reserved field numbers", () => {
  assert.throws(() => parseProtoLockfile("{bad", "bad.lock.json"), GenerateError);
  assert.throws(() => parseProtoLockfile(JSON.stringify({ version: 2, package: "a", types: {} })), GenerateError);
  assert.throws(
    () =>
      parseProtoLockfile(
        JSON.stringify({
          version: 1,
          package: "a",
          types: {
            Bad: { kind: "message", nextNumber: 19001, fields: { x: { number: 19000, type: "int64" } } },
          },
        }),
      ),
    GenerateError,
  );
});

