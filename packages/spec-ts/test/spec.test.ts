import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  bundle,
  byCodePoint,
  callFailure,
  canonicalJson,
  cliExitCode,
  cliFlagCase,
  cliFlagErrors,
  cliFlagName,
  cliFlagSpellings,
  cliFlags,
  cliNormalizeFlagArgs,
  cliAliasSynopsis,
  cliEventSynopsis,
  cliSynopsis,
  isCliFlagName,
  corsAllowHeaders,
  mergeVaryHeader,
  ownMember,
  inputPropertyAudienceFailure,
  resolveType,
  typesUsedBy,
  decodePollCursor,
  encodePollCursor,
  HTTP_CAPABILITIES_STREAM_PATH,
  HTTP_CAPABILITY_STATE_SUFFIX,
  HTTP_CAPABILITY_UPDATE_TYPES,
  HTTP_WS_PING,
  HTTP_WS_PONG,
  HTTP_WS_SUBPROTOCOL,
  httpCapabilityStateId,
  httpCapabilityStreamMessage,
  httpWsClientMessage,
  httpWsCloseCode,
  httpWsCloseReason,
  httpWsServerMessage,
  httpWsSubprotocol,
  isAllowedOrigin,
  isGloballyRoutable,
  isHttpWsProtectedHeader,
  isVersionRange,
  mergeHttpWsHeaders,
  parseCallFailure,
  parseCapabilityUpdate,
  parseHttpWsClientMessage,
  parseHttpWsServerMessage,
  parseListedCapability,
  screenRequest,
  mcpServerCard,
  mcpServerCardDescription,
  mcpServerCardIdentity,
  mcpServerCardName,
  mcpServerCardSettings,
  webhookGrantMs,
  webhookSecretBytes,
  webhookSignature,
  webhookSubscriptionId,
  whereMatches,
  cliJsonArray,
  cliUsage,
  cliCommandList,
  cliHelp,
  cliAliases,
  isOccurrence,
  isId,
  isJsonObject,
  MCP_TOOL_NAME_MAX_LENGTH,
  mcpCapabilityId,
  mcpToolName,
  mcpToolNameErrors,
  mcpToolResult,
  objectInput,
  occurrenceOf,
  ok,
  targetCatalog,
  webMcpOutputSchema,
  type CatalogDocument,
} from "../src/index.ts";

test("an id has two or more lowercase segments", () => {
  assert.ok(isId("aircon.power.set"));
  assert.ok(!isId("Aircon.power"));
  assert.ok(!isId("aircon"));
});

test("a repeated flag that occurs once with JSON text of an array gives that array", () => {
  assert.deepEqual(cliJsonArray(["[1,2]"]), [1, 2]);
  assert.deepEqual(cliJsonArray(["[]"]), []);
  assert.equal(cliJsonArray(["1"]), undefined);
  assert.equal(cliJsonArray(["mon"]), undefined);
  assert.equal(cliJsonArray(['{"a":1}']), undefined);
  assert.equal(cliJsonArray(["[1,2]", "3"]), undefined);
  assert.equal(cliJsonArray([]), undefined);
});

test("the usage of a command reads a $ref, and gives a required repeated flag, an array of $ref items, and JSON text for an array of arrays or with no items", () => {
  const input = {
    type: "object",
    required: ["speed", "levels"],
    properties: {
      speed: { $ref: "#/$defs/FanSpeed" },
      limits: { type: "array" },
      levels: { type: "array", items: { type: "integer" } },
      speeds: { type: "array", items: { $ref: "#/$defs/FanSpeed" } },
      pairs: { type: "array", items: { type: "array" } },
    },
    $defs: { FanSpeed: { enum: ["auto", "low"] } },
  };
  assert.equal(cliUsage("aircon", "aircon.fan.set", input), "aircon aircon fan set --levels <integer>... --speed <auto|low> [--limits <json>] [--pairs <json>] [--speeds <auto|low>...]");
});

test("cliFlagName, cliFlagSpellings, cliNormalizeFlagArgs and cliFlagErrors respect options.cli.flagCase", () => {
  assert.equal(cliFlagName("retryAfterSeconds"), "retryAfterSeconds");
  assert.equal(cliFlagName("retryAfterSeconds", "exact"), "retryAfterSeconds");
  assert.equal(cliFlagName("retryAfterSeconds", "kebab"), "retry-after-seconds");
  assert.equal(cliFlagName("retry_after_seconds", "kebab"), "retry-after-seconds");
  assert.equal(cliFlagName("mediaType", "kebab"), "media-type");
  assert.equal(cliFlagName("textOnly", "kebab"), "text-only");
  assert.equal(cliFlagName("maxAgeMs", "kebab"), "max-age-ms");
  assert.equal(cliFlagName("HTTPPort", "kebab"), "http-port");
  assert.equal(cliFlagName("already-kebab", "kebab"), "already-kebab");
  assert.equal(isCliFlagName("retry-after-seconds"), true);
  assert.equal(isCliFlagName("snake_case"), false);
  assert.equal(isCliFlagName("1bad"), false);

  assert.deepEqual(cliFlagSpellings("retryAfterSeconds", "exact"), ["retryAfterSeconds"]);
  assert.deepEqual(cliFlagSpellings("retryAfterSeconds", "kebab"), ["retry-after-seconds"]);
  assert.deepEqual(cliFlagSpellings("retryAfterSeconds", "any"), ["retry-after-seconds", "retryAfterSeconds", "retry_after_seconds"]);
  assert.deepEqual(cliFlagSpellings("HTTPPort", "any"), ["http-port", "httpPort", "http_port", "HTTPPort"]);

  const normSchema = {
    type: "object",
    properties: {
      retryAfterSeconds: { type: "integer" },
      myTags: { type: "array", items: { type: "string" } },
      key: { type: "string" },
    },
  };
  assert.deepEqual(
    cliNormalizeFlagArgs(["--key", "--retryAfterSeconds", "--retry_after_seconds", "5", "--myTags", "a", "--my-tags", "b", "--my_tags=c"], normSchema, "any"),
    { args: ["--key", "--retryAfterSeconds", "--retry-after-seconds", "5", "--my-tags", "a", "--my-tags", "b", "--my-tags=c"] },
  );
  const dup = cliNormalizeFlagArgs(["--retry-after-seconds", "1", "--retryAfterSeconds", "2"], normSchema, "any");
  assert.ok("error" in dup && dup.error.includes("--retry-after-seconds"));

  assert.deepEqual(
    cliFlags({ type: "object", properties: { a1: { type: "boolean" }, aZ: { type: "boolean" } } }, "kebab"),
    ["[--a-z]", "[--a1]"],
  );
  assert.deepEqual(
    cliFlags({ type: "object", properties: { a1: { type: "boolean" }, aZ: { type: "boolean" } } }, "exact"),
    ["[--a1]", "[--aZ]"],
  );

  const exactCatalog: CatalogDocument = {
    acidcat: "0.1",
    targets: { cli: { surfaces: ["cli"] }, api: { surfaces: ["http"] } },
    capabilities: {
      "probe.exact": {
        description: "Exact.",
        audience: ["cli"],
        input: { type: "object", properties: { _leading: { type: "string" }, maxAge: { type: "integer" }, "max-age": { type: "integer" } } },
      },
      "probe.http": {
        description: "HTTP only.",
        audience: ["api"],
        input: { type: "object", properties: { _http_ok: { type: "string" } } },
      },
    },
    events: {
      "probe.ev": {
        description: "Event.",
        audience: ["cli"],
        input: { type: "object", properties: { maxAgeMs: { type: "integer" }, cursor: { type: "string" } } },
      },
    },
  };
  assert.equal(cliFlagCase(exactCatalog, "cli"), "exact");
  assert.deepEqual(cliFlagErrors(exactCatalog, "api"), []);
  assert.deepEqual(cliFlagErrors(exactCatalog, "cli"), [
    "The input of the event probe.ev has a property cursor, which is a flag of watchEvent.",
  ]);

  const kebabCatalog: CatalogDocument = {
    acidcat: "0.1",
    targets: { cli: { surfaces: ["cli"], options: { cli: { flagCase: "kebab" } } } },
    capabilities: {
      "probe.bad": {
        description: "Bad.",
        audience: ["cli"],
        input: {
          type: "object",
          properties: {
            _leading: { type: "string" },
            maxAge: { type: "integer" },
            max_age: { type: "integer" },
          },
        },
      },
    },
    events: {
      "probe.ev": {
        description: "Event.",
        audience: ["cli"],
        input: { type: "object", properties: { maxAgeMs: { type: "integer" } } },
      },
    },
  };
  assert.equal(cliFlagCase(kebabCatalog, "cli"), "kebab");
  assert.deepEqual(cliFlagErrors(kebabCatalog, "cli"), [
    "The input property _leading of probe.bad gives the CLI flag ---leading, which is not a valid flag name.",
    "The input properties maxAge and max_age of probe.bad both give the CLI flag --max-age.",
    "The input of the event probe.ev has a property maxAgeMs, which is a flag of watchEvent.",
  ]);

  for (const flagCase of ["kebab", "any"] as const) {
    const reservedCatalog: CatalogDocument = {
      acidcat: "0.1",
      targets: { cli: { surfaces: ["cli"], options: { cli: { flagCase } } } },
      capabilities: {
        "probe.reserved": {
          description: "Reserved.",
          audience: ["cli"],
          input: {
            type: "object",
            properties: {
              Help: { type: "boolean" },
              Version: { type: "string" },
            },
          },
        },
      },
    };
    assert.deepEqual(cliFlagErrors(reservedCatalog, "cli"), [
      "target cli: the input property Help of probe.reserved gives the CLI flag --help, which is a reserved flag",
      "target cli: the input property Version of probe.reserved gives the CLI flag --version, which is a reserved flag",
    ]);
  }
});

test("the help of a command, and the command list of a shared prefix, in the order of the capabilities", () => {
  const powerInput = { type: "object", required: ["on"], properties: { on: { type: "boolean", description: "Power state." } } };
  assert.equal(
    cliHelp(cliSynopsis("aircon", "aircon.power.set", powerInput), "Turn the unit on or off.", powerInput),
    "Usage: aircon aircon power set --on\n\nTurn the unit on or off.\n\nFlags:\n  --on\n      Power state.",
  );
  const annotatedInput = {
    type: "object",
    required: ["targetPath"],
    properties: {
      targetPath: { type: "string" },
      maxBytes: { type: "integer", description: "Maximum size.", default: 1048576 },
      strictMode: { type: "boolean", default: false },
    },
  };
  assert.equal(
    cliSynopsis("tool", "tool.check", annotatedInput),
    "tool tool check --targetPath <string> [flags]",
  );
  assert.equal(
    cliSynopsis("tool", "tool.check", annotatedInput, "kebab"),
    "tool tool check --target-path <string> [flags]",
  );
  assert.equal(
    cliHelp(cliSynopsis("tool", "tool.check", annotatedInput, "kebab"), "Check files.", annotatedInput, { flagCase: "kebab" }),
    [
      "Usage: tool tool check --target-path <string> [flags]",
      "",
      "Check files.",
      "",
      "Flags:",
      "  --target-path <string>",
      "  [--max-bytes <integer>]",
      "      Maximum size. (default: 1048576)",
      "  [--strict-mode]",
      "      Default: false",
    ].join("\n"),
  );
  assert.equal(
    cliAliasSynopsis("tool", { name: "check", kind: "capability", arguments: ["targetPath"] }, annotatedInput, "kebab"),
    "tool check <target-path> [flags]",
  );
  const aliasInput = {
    type: "object",
    $defs: {
      Mode: { type: "string", enum: ["fast", "slow"], description: "Run mode." },
      Count: { type: "integer", default: 10 },
    },
    required: ["targetPath"],
    properties: {
      targetPath: { type: "string", description: "File to check." },
      mode: { $ref: "#/$defs/Mode" },
      maxCount: { $ref: "#/$defs/Count" },
      strictMode: { type: "boolean", default: false },
    },
  };
  assert.equal(
    cliHelp(
      cliAliasSynopsis("tool", { name: "check", kind: "capability", arguments: ["targetPath", "mode", "maxCount"] }, aliasInput, "kebab"),
      "Check files.",
      aliasInput,
      { positional: ["targetPath", "mode", "maxCount"], flagCase: "kebab" },
    ),
    [
      "Usage: tool check <target-path> [<fast|slow>] [<max-count>] [flags]",
      "",
      "Check files.",
      "",
      "Arguments:",
      "  <target-path>",
      "      File to check.",
      "  [<fast|slow>]",
      "      Run mode.",
      "  [<max-count>]",
      "      Default: 10",
      "",
      "Flags:",
      "  [--strict-mode]",
      "      Default: false",
    ].join("\n"),
  );
  assert.equal(
    cliEventSynopsis("tool", "tool.tick", undefined),
    "tool watchEvent tool.tick [flags]",
  );
  const capabilities = [
    { id: "aircon.status.get", usage: "aircon aircon status get" },
    { id: "aircon.power.set", usage: "aircon aircon power set --on" },
    { id: "aircon.status.export", usage: "aircon aircon status export --path <string>" },
  ];
  assert.equal(cliCommandList(["aircon", "status"], capabilities), "Commands:\n  aircon aircon status get\n  aircon aircon status export --path <string>");
  assert.equal(cliCommandList(["aircon"], capabilities), "Commands:\n  aircon aircon status get\n  aircon aircon power set --on\n  aircon aircon status export --path <string>");
  assert.equal(cliCommandList(["aircon", "power", "set"], capabilities), undefined);
  assert.equal(cliCommandList(["aircon", "fan"], capabilities), undefined);
  assert.equal(cliCommandList([], capabilities), undefined);
});

test("a value of a tool with no output schema has no structured content", () => {
  assert.deepEqual(mcpToolResult(ok(null), false), { content: [{ type: "text", text: "null" }] });
});

test("the model of diagnostic verdicts agrees with CLI and MCP", () => {
  const cases: unknown = JSON.parse(readFileSync(new URL("../../../test-support/verdict.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(cases) && cases.length > 0);
  for (const row of cases) {
    assert.ok(isJsonObject(row) && typeof row.negative === "boolean" && typeof row.exitCode === "number" && typeof row.isError === "boolean");
    const report = { diagnostics: ["unknown component"] };
    const result = row.negative ? ok(report, { verdict: "negative" }) : ok(report);
    assert.equal(cliExitCode(result), row.exitCode);
    assert.equal(mcpToolResult(result, false).isError === true, row.isError);
  }
});

test("the model of input property audiences agrees with discovery and calls", () => {
  const cases: unknown = JSON.parse(readFileSync(new URL("../../../test-support/input-property-audience.json", import.meta.url), "utf8"));
  assert.ok(Array.isArray(cases) && cases.length > 0);
  for (const row of cases) {
    assert.ok(isJsonObject(row) && typeof row.restricted === "boolean" && typeof row.listed === "boolean" && typeof row.visible === "boolean");
    const inputPropertyAudience = row.restricted ? { strict: row.listed ? ["cli"] : [] } : undefined;
    const input = { type: "object", properties: { strict: { type: "boolean", default: false } } };
    const check = { description: "Check a file.", audience: ["cli"], input: { $ref: "#/$defs/Input" }, ...(inputPropertyAudience === undefined ? {} : { inputPropertyAudience }) };
    const catalog = targetCatalog({ acidcat: "0.1", targets: { cli: { surfaces: ["cli"] } }, $defs: { Input: input }, capabilities: { "file.check": check } }, "cli");
    const projected = catalog.capabilities["file.check"];
    assert.ok(projected?.input !== undefined);
    assert.equal(projected.inputPropertyAudience, undefined);
    assert.deepEqual(bundle(projected.input, catalog.$defs ?? {}), row.visible ? input : { type: "object", properties: {} });
    assert.equal(inputPropertyAudienceFailure(inputPropertyAudience, "cli", { strict: false })?.kind, row.visible ? undefined : "invalid-input");
  }
});

test("the catalog of a target keeps one target, and bundles keep the types they use", () => {
  const catalog: CatalogDocument = {
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] }, mcp: { surfaces: ["mcp"] } },
    $defs: { Mode: { enum: ["cool", "heat"] }, Status: { type: "object", properties: { mode: { $ref: "#/$defs/Mode" } } }, Hidden: { type: "string" } },
    capabilities: {
      "a.status": { description: "x", audience: ["app", "mcp"], output: { $ref: "#/$defs/Status" } },
      "a.hidden": { description: "y", audience: ["app"], output: { $ref: "#/$defs/Hidden" } },
    },
  };
  const filtered = targetCatalog(catalog, "mcp");
  assert.deepEqual(Object.keys(filtered.capabilities), ["a.status"]);
  assert.deepEqual(filtered.capabilities["a.status"]?.audience, ["mcp"]);
  assert.deepEqual(Object.keys(filtered.$defs ?? {}).sort(), ["Mode", "Status"]);
  assert.ok(catalog.$defs !== undefined);
  const bundled = bundle({ $ref: "#/$defs/Status" }, catalog.$defs);
  assert.equal(bundled.type, "object");
  assert.ok(isJsonObject(bundled.$defs));
  assert.deepEqual(Object.keys(bundled.$defs), ["Mode"]);
  const list = { type: "object", properties: { modes: { type: "array", items: { $ref: "#/$defs/Mode" } } } };
  const bundledList = bundle(list, catalog.$defs);
  assert.deepEqual(bundledList.properties, list.properties);
  assert.ok(isJsonObject(bundledList.$defs));
  assert.deepEqual(Object.keys(bundledList.$defs), ["Mode"]);
});

test("webMcpOutputSchema builds the bundled outcome envelope with value, optional failures and call failure branches", () => {
  const defs = {
    Mode: { enum: ["cool", "heat"] },
    Status: { type: "object", properties: { mode: { $ref: "#/$defs/Mode" } } },
    Offline: { type: "object", required: ["_tag"], properties: { _tag: { const: "Offline" } } },
    Unused: { type: "string" },
  };
  const callFailureBranch = {
    type: "object",
    required: ["kind", "message"],
    properties: {
      kind: { enum: ["cancelled", "unknown-capability", "unavailable", "invalid-input", "unauthenticated", "forbidden", "rate-limited", "internal"] },
      message: { type: "string" },
      retryAfterSeconds: { type: "integer", minimum: 0 },
    },
    additionalProperties: false,
  };
  const poweredOff = { type: "object", required: ["_tag"], properties: { _tag: { const: "PoweredOff" } } };
  assert.deepEqual(webMcpOutputSchema({}, defs), {
    type: "object",
    oneOf: [
      { type: "object", required: ["ok", "value"], properties: { ok: { const: true }, verdict: { const: "negative" }, value: { type: "null" } }, additionalProperties: false },
      callFailureBranch,
    ],
  });
  assert.deepEqual(
    webMcpOutputSchema(
      {
        output: { $ref: "#/$defs/Status" },
        failures: { PoweredOff: poweredOff, Offline: { $ref: "#/$defs/Offline" } },
      },
      defs,
    ),
    {
      type: "object",
      oneOf: [
        { type: "object", required: ["ok", "value"], properties: { ok: { const: true }, verdict: { const: "negative" }, value: { $ref: "#/$defs/Status" } }, additionalProperties: false },
        {
          type: "object",
          required: ["ok", "error"],
          properties: { ok: { const: false }, error: { oneOf: [{ $ref: "#/$defs/Offline" }, poweredOff] } },
          additionalProperties: false,
        },
        callFailureBranch,
      ],
      $defs: { Status: defs.Status, Mode: defs.Mode, Offline: defs.Offline },
    },
  );
  assert.deepEqual(webMcpOutputSchema({ failures: {} }, defs), webMcpOutputSchema({}, defs));
});

test("inherited names, such as constructor and toString, are not targets or types", () => {
  const catalog: CatalogDocument = {
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] } },
    capabilities: { "a.status": { description: "x", audience: ["app"], output: { $ref: "#/$defs/toString" } } },
  };
  const filtered = targetCatalog(catalog, "constructor");
  assert.deepEqual(filtered.targets, {});
  assert.deepEqual(filtered.capabilities, {});
  assert.equal(typesUsedBy({ $ref: "#/$defs/toString" }, {}).size, 0);
  assert.equal(targetCatalog(catalog, "app").$defs, undefined);
  assert.equal(ownMember({}, "constructor"), undefined);
  assert.deepEqual(bundle({ $ref: "#/$defs/valueOf" }, {}), { $ref: "#/$defs/valueOf" });
  assert.deepEqual(resolveType({ $ref: "#/$defs/hasOwnProperty" }, {}), { $ref: "#/$defs/hasOwnProperty" });
});

test("a schema resolves to the type that its $ref refers to, whatever other keys it has", () => {
  const types = { Item: { type: "object" } };
  assert.equal(resolveType({ $ref: "#/$defs/Item", title: "GetItemInput" }, types), types.Item);
  assert.equal(resolveType({ $ref: "#/$defs/Item" }, types), types.Item);
  const plain = { type: "string" };
  assert.equal(resolveType(plain, types), plain);
});

test("an input that is a union of objects becomes an object schema", () => {
  const types = { ById: { type: "object", properties: { id: { type: "integer" } } }, Name: { type: "string" } };
  const union = { anyOf: [{ type: "object", properties: { name: { type: "string" } } }, { $ref: "#/$defs/ById" }] };
  assert.deepEqual(objectInput(union, types), { type: "object", ...union });
  assert.deepEqual(objectInput({ oneOf: union.anyOf }, types), { type: "object", oneOf: union.anyOf });
  assert.deepEqual(objectInput({ $ref: "#/$defs/Lookup" }, { ...types, Lookup: union }), { type: "object", $ref: "#/$defs/Lookup" });

  const notObjects = { anyOf: [{ $ref: "#/$defs/ById" }, { $ref: "#/$defs/Name" }] };
  assert.equal(objectInput(notObjects, types), notObjects);
  const object = { type: "object" };
  assert.equal(objectInput(object, types), object);
  const reference = { $ref: "#/$defs/ById" };
  assert.equal(objectInput(reference, types), reference);
});

test("the catalog of a target keeps the events of one target, and the types that they use", () => {
  const catalog: CatalogDocument = {
    acidcat: "0.1",
    targets: { app: { surfaces: ["typescript"] }, mcp: { surfaces: ["mcp"] } },
    $defs: { Status: { type: "object" }, Secret: { type: "object" } },
    capabilities: {},
    events: {
      "a.changed": { description: "x", audience: ["app", "mcp"], payload: { $ref: "#/$defs/Status" } },
      "a.secret": { description: "y", audience: ["app"], payload: { $ref: "#/$defs/Secret" } },
    },
  };
  const filtered = targetCatalog(catalog, "mcp");
  assert.deepEqual(Object.keys(filtered.events ?? {}), ["a.changed"]);
  assert.deepEqual(filtered.events?.["a.changed"]?.audience, ["mcp"]);
  assert.deepEqual(Object.keys(filtered.$defs ?? {}), ["Status"]);
  assert.equal("events" in targetCatalog({ ...catalog, events: { "a.secret": { description: "y", audience: ["app"] } } }, "mcp"), false);
});

test("an emitted value becomes an occurrence", () => {
  const now = () => new Date("2026-11-10T09:30:00.000Z");
  const occurrence = occurrenceOf("a.changed", { data: { n: 1 }, cursor: "1" }, () => "e1", now);
  assert.deepEqual(occurrence, { eventId: "e1", name: "a.changed", timestamp: "2026-11-10T09:30:00.000Z", data: { n: 1 }, cursor: "1" });
  assert.ok(isOccurrence(occurrence));
  assert.equal(occurrenceOf("a.changed", { data: {}, eventId: "x", truncated: true }, () => "e1", now).eventId, "x");
  assert.equal(isOccurrence({ ...occurrence, data: 1 }), false);
  assert.equal(isOccurrence({ ...occurrence, extra: 1 }), false);
  assert.equal(isOccurrence({ ...occurrence, truncated: false }), false);
});

test("canonical JSON sorts keys at all levels and has no spaces", () => {
  assert.equal(canonicalJson({ b: [1, { d: 0.5, c: "x" }], a: null }), '{"a":null,"b":[1,{"c":"x","d":0.5}]}');
  assert.equal(canonicalJson("é"), '"é"');
  // U+FF61 is after U+1F408 in UTF-16 code units, and before it in code points.
  assert.equal(canonicalJson({ "🐈": 1, "｡": 2, "10": 3, "9": 4 }), '{"10":3,"9":4,"｡":2,"🐈":1}');
  assert.ok(byCodePoint("｡", "🐈") < 0);
  assert.deepEqual(cliFlags({ type: "object", properties: { "🐈": { type: "boolean" }, "｡": { type: "boolean" } } }), ["[--｡]", "[--🐈]"]);
});

test("a poll cursor keeps its lease, position and provider cursor, and other text is not a poll cursor", () => {
  const position = { lease: "l1", position: 7, provider: "c/9" };
  assert.deepEqual(decodePollCursor(encodePollCursor(position)), position);
  assert.deepEqual(decodePollCursor(encodePollCursor({ lease: "l1", position: 0 })), { lease: "l1", position: 0 });
  assert.equal(decodePollCursor("7"), undefined);
  assert.equal(decodePollCursor("p1.!!"), undefined);
  assert.equal(decodePollCursor(`p1.${btoa(JSON.stringify(["l", -1]))}`), undefined);
});

test("webhook secrets, grants, signatures and subscription ids follow Standard Webhooks and the MCP surface", async () => {
  assert.equal(webhookSecretBytes("whsec_not base64!"), undefined);
  assert.equal(webhookGrantMs(120_000, { maxTtlMs: 3_600_000, minTtlMs: 60_000 }), 120_000);

  // The example of the Standard Webhooks specification.
  const signature = await webhookSignature(["whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"], "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}');
  assert.equal(signature, "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");

  const id = await webhookSubscriptionId("p", "https://h/x", "a.b", { y: 1, x: 2 });
  assert.match(id, /^sub_[0-9a-f]{16}$/);
  assert.equal(await webhookSubscriptionId("p", "https://h/x", "a.b", { x: 2, y: 1 }), id);
  assert.notEqual(await webhookSubscriptionId("q", "https://h/x", "a.b", { x: 2, y: 1 }), id);
});

test("only globally routable addresses are allowed for webhooks", () => {
  for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "2001:200::1", "3fff:1000::1"]) assert.ok(isGloballyRoutable(address), address);
  for (const address of [
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "192.0.2.1", "198.51.100.1", "203.0.113.1", "198.18.0.1", "::1", "::", "fe80::1", "fc00::1", "fd12::1", "ff02::1", "2001:db8::1",
    "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2001:1ff::1", "3fff:fff::1", "localhost", "1.2.3", "1.2.3.256",
  ]) {
    assert.equal(isGloballyRoutable(address), false, address);
  }
});

test("cliAliases reads the input schema of a capability through $defs, and ignores a target that is not in the catalog", () => {
  const catalog = {
    acidcat: "0.1",
    targets: { cli: { surfaces: ["cli"], options: { cli: { aliases: { "--on": { capability: "aircon.power.set", input: { on: true } }, loud: { capability: "aircon.power.set", input: { volume: 1 } } } } } } },
    $defs: { Power: { type: "object", required: ["on"], properties: { on: { type: "boolean" } } } },
    capabilities: { "aircon.power.set": { description: "", audience: ["cli"], input: { $ref: "#/$defs/Power" } } },
  } as const;
  const generic = { callCapability: "callCapability", listCatalog: "listCatalog", watchEvent: "watchEvent", help: true };
  assert.deepEqual(cliAliases(catalog, "cli"), {
    generic,
    aliases: [{ name: "--on", kind: "capability", id: "aircon.power.set", input: { on: true } }],
    default: undefined,
    errors: ["target cli: the alias loud has the fixed input volume, which is not a property of the input of aircon.power.set"],
  });
  assert.deepEqual(cliAliases(catalog, "api"), { aliases: [], default: undefined, generic, errors: [] });
});

test("a version range is not a version of a Server Card", () => {
  for (const range of ["^1.2.3", "~1.2.3", ">=1.2.3", "<2", "=1.0.0", "1.x", "1.2.*", "*", "1 - 2", "1.2 || 1.3"]) assert.equal(isVersionRange(range), true, range);
  for (const version of ["1.2.3", "2.1.0-alpha", "1.0.0-next.1", "1.0.0+x", "0.0.0", "v1.2"]) assert.equal(isVersionRange(version), false, version);
});

test("the default name of a Server Card reverses the labels of the host, and falls back to local for an IP address", () => {
  const raw: unknown = JSON.parse(readFileSync(new URL("../../../test-support/server-card-names.json", import.meta.url), "utf-8"));
  assert.ok(Array.isArray(raw));
  assert.ok(raw.length > 0);
  for (const entry of raw) {
    assert.ok(isJsonObject(entry) && typeof entry.host === "string" && typeof entry.name === "string" && typeof entry.expected === "string");
    assert.equal(mcpServerCardName(entry.host, entry.name), entry.expected, `${entry.host} ${entry.name}`);
  }
});

test("a given URL of a Server Card is an absolute http or https URL with a host, and gives the default name with the host in ASCII", () => {
  const cases = [
    ["https://bücher.example/mcp", "example.xn--bcher-kva/aircon"],
    ["https://BÜCHER.Example:8443/mcp", "example.xn--bcher-kva/aircon"],
    ["http://0x7f.1/mcp", "local/aircon"],
    ["http://[::1]:3000/mcp", "local/aircon"],
    ["http://user:pw@host.example/x", "example.host/aircon"],
    ["http://%", undefined],
    ["https://a b/mcp", undefined],
    ["https://example.com/a b", undefined],
    ["ftp://example.com/mcp", undefined],
    ["mailto:a@b.c", undefined],
    ["file:///x", undefined],
    ["http://", undefined],
  ] as const;
  for (const [url, name] of cases) {
    if (name === undefined) {
      assert.throws(() => mcpServerCardSettings({ url }, false), /absolute http or https URL with a host/u, url);
      continue;
    }
    const identity = mcpServerCardIdentity({ url }, { name: "aircon", version: "1.0.0", descriptions: [] });
    const card = mcpServerCard(identity, "http://request.example/mcp", undefined);
    assert.equal(card["name"], name, url);
  }
});

test("the default description of a Server Card is the first text that is not empty, shortened to 100 characters", () => {
  assert.equal(mcpServerCardDescription(["The catalog.", "The instructions.", "aircon"]), "The catalog.");
  assert.equal(mcpServerCardDescription([undefined, "", "The instructions.", "aircon"]), "The instructions.");
  assert.equal(mcpServerCardDescription([undefined, undefined, "aircon"]), "aircon");
  assert.equal(mcpServerCardDescription([undefined, ""]), "MCP server");
  assert.equal(mcpServerCardDescription(["é".repeat(100)]), "é".repeat(100));
  assert.equal(mcpServerCardDescription(["🙂".repeat(101)]), `${"🙂".repeat(99)}…`);
});

test("whereMatches treats an absent field as matching != and not matching =", () => {
  assert.equal(whereMatches([{ field: "tags", op: "=", values: ["bug"] }], {}), false);
  assert.equal(whereMatches([{ field: "tags", op: "!=", values: ["bug"] }], {}), true);
});

test("HTTP WebSocket protocol messages parse, format, merge headers safely and truncate close reasons by UTF-8 bytes", () => {
  assert.equal(HTTP_WS_PING, '{"type":"ping"}');
  assert.equal(HTTP_WS_PONG, '{"type":"pong"}');
  assert.equal(httpWsSubprotocol(`other, ${HTTP_WS_SUBPROTOCOL}`), HTTP_WS_SUBPROTOCOL);
  assert.equal(httpWsSubprotocol("other"), undefined);
  assert.equal(httpWsSubprotocol(null), undefined);

  assert.deepEqual(parseHttpWsClientMessage(httpWsClientMessage.connectionInit()), { type: "connection_init" });
  assert.deepEqual(parseHttpWsClientMessage(httpWsClientMessage.connectionInit({ Authorization: "Bearer tok" })), {
    type: "connection_init",
    headers: { Authorization: "Bearer tok" },
  });
  assert.equal(parseHttpWsClientMessage('{"type":"connection_init","headers":{"Bad Name":"x"}}'), undefined);
  assert.equal(parseHttpWsClientMessage('{"type":"connection_init","headers":{"Authorization":"bad\\nval"}}'), undefined);
  assert.equal(parseHttpWsClientMessage('{"type":"connection_init","headers":"nope"}'), undefined);

  assert.deepEqual(parseHttpWsClientMessage(httpWsClientMessage.subscribe("1", "a.b", undefined, { cursor: "c1", maxAgeMs: 1000 })), {
    type: "subscribe",
    id: "1",
    event: "a.b",
    input: {},
    cursor: "c1",
    maxAgeMs: 1000,
  });
  assert.equal(parseHttpWsClientMessage('{"type":"subscribe","id":"","event":"a.b"}'), undefined);
  assert.equal(parseHttpWsClientMessage('{"type":"complete","id":""}'), undefined);
  assert.equal(parseHttpWsClientMessage('{"type":"unknown"}'), undefined);
  assert.equal(parseHttpWsClientMessage("not json"), undefined);

  const occurrence = { eventId: "1", name: "a.b", timestamp: "2026-01-01T00:00:00.000Z", data: { n: 1 }, cursor: "1" };
  assert.deepEqual(parseHttpWsServerMessage(httpWsServerMessage.connectionAck()), { type: "connection_ack" });
  assert.deepEqual(parseHttpWsServerMessage(httpWsServerMessage.subscribed("1")), { type: "subscribed", id: "1" });
  assert.deepEqual(parseHttpWsServerMessage(httpWsServerMessage.next("1", occurrence)), { type: "next", id: "1", payload: occurrence });
  assert.deepEqual(parseHttpWsServerMessage(httpWsServerMessage.complete("1")), { type: "complete", id: "1" });
  assert.deepEqual(parseHttpWsServerMessage(httpWsServerMessage.error("1", { kind: "invalid-input", message: "Bad." })), {
    type: "error",
    id: "1",
    payload: { kind: "invalid-input", message: "Bad." },
  });
  assert.equal(parseHttpWsServerMessage('{"type":"next","id":"1","payload":{}}'), undefined);
  assert.equal(parseHttpWsServerMessage('{"type":"error","id":"1","payload":{"kind":"nope","message":"x"}}'), undefined);

  assert.equal(isHttpWsProtectedHeader("Origin"), true);
  assert.equal(isHttpWsProtectedHeader("Sec-WebSocket-Key"), true);
  assert.equal(isHttpWsProtectedHeader("Cookie"), true);
  assert.equal(isHttpWsProtectedHeader("Authorization"), false);

  const merged = mergeHttpWsHeaders(new Headers({ Origin: "https://a.example", "X-Proxy": "trusted" }), {
    Authorization: "Bearer tok",
    Origin: "https://evil.example",
    Cookie: "a=b",
    "Sec-WebSocket-Key": "spoof",
    "X-Proxy": "spoof",
  });
  assert.equal(merged.get("Authorization"), "Bearer tok");
  assert.equal(merged.get("Origin"), "https://a.example");
  assert.equal(merged.get("Cookie"), null);
  assert.equal(merged.get("Sec-WebSocket-Key"), null);
  assert.equal(merged.get("X-Proxy"), "trusted");

  assert.equal(httpWsCloseCode(401), 4401);
  assert.equal(httpWsCloseCode(403), 4403);
  const emoji = "🙂".repeat(40);
  const truncated = httpWsCloseReason(emoji);
  assert.ok(new TextEncoder().encode(truncated).byteLength <= 123);
  assert.equal(truncated, "🙂".repeat(30));
});

test("CORS header helpers filter invalid tokens and merge Vary without duplicates", () => {
  assert.equal(corsAllowHeaders(null, "Content-Type, Authorization"), "Content-Type, Authorization");
  assert.equal(corsAllowHeaders("  ", "Content-Type"), "Content-Type");
  assert.equal(corsAllowHeaders("Authorization, X-API-Key, bad header, x-d1-bookmark", "Content-Type"), "Authorization, X-API-Key, x-d1-bookmark");
  assert.equal(corsAllowHeaders("not valid, also/bad", "Content-Type"), "Content-Type");
  assert.equal(mergeVaryHeader(null, ["Origin"]), "Origin");
  assert.equal(mergeVaryHeader("Accept-Encoding, origin", ["Origin", "Access-Control-Request-Headers"]), "Accept-Encoding, origin, Access-Control-Request-Headers");
});

test("isAllowedOrigin and screenRequest accept an origin predicate", () => {
  const seen: string[] = [];
  const sameOrigin = (origin: string, request: Request) => {
    seen.push(`${origin}@${new URL(request.url).pathname}`);
    return origin === new URL(request.url).origin;
  };
  const matching = new Request("https://app.example/api/capabilities", { headers: { Origin: "https://app.example" } });
  const foreign = new Request("https://app.example/api/capabilities", { headers: { Origin: "https://evil.example" } });
  const absent = new Request("https://app.example/api/capabilities");
  const rules = { methods: ["GET", "POST"], allowedOrigins: sameOrigin, mediaType: "application/json", maximumBytes: 1024 };

  assert.equal(isAllowedOrigin("https://app.example", matching, sameOrigin), true);
  assert.equal(screenRequest(matching, rules), undefined);
  assert.equal(screenRequest(foreign, rules), "origin");
  assert.equal(screenRequest(absent, rules), undefined);
  assert.deepEqual(seen, [
    "https://app.example@/api/capabilities",
    "https://app.example@/api/capabilities",
    "https://evil.example@/api/capabilities",
  ]);
});

test("HTTP capability stream and state helpers parse routes and capability updates", () => {
  assert.equal(HTTP_CAPABILITIES_STREAM_PATH, "/capabilities/stream");
  assert.equal(HTTP_CAPABILITY_STATE_SUFFIX, "/state");
  assert.deepEqual(HTTP_CAPABILITY_UPDATE_TYPES, ["availability", "state"]);

  assert.equal(httpCapabilityStateId("/capabilities/aircon.status.get/state"), "aircon.status.get");
  assert.equal(httpCapabilityStateId("/capabilities/aircon%2Estatus.get/state"), "aircon.status.get");
  assert.equal(httpCapabilityStateId("/capabilities//state"), undefined);
  assert.equal(httpCapabilityStateId("/capabilities/a/b/state"), undefined);
  assert.equal(httpCapabilityStateId("/capabilities/%ZZ/state"), undefined);
  assert.equal(httpCapabilityStateId("/capabilities/aircon.status.get"), undefined);

  assert.deepEqual(parseListedCapability({ id: "a.b", available: true }), { id: "a.b", available: true });
  assert.deepEqual(parseListedCapability({ id: "a.b", available: false, reason: "Off." }), { id: "a.b", available: false, reason: "Off." });
  assert.equal(parseListedCapability({ id: "a.b", available: false }), undefined);
  assert.equal(parseListedCapability({ id: 1, available: true }), undefined);

  assert.deepEqual(parseCapabilityUpdate({ type: "availability", capabilities: [{ id: "a.b", available: true }] }), {
    type: "availability",
    capabilities: [{ id: "a.b", available: true }],
  });
  assert.deepEqual(parseCapabilityUpdate({ type: "state", id: "a.b", value: null }), { type: "state", id: "a.b", value: null });
  assert.equal(parseCapabilityUpdate({ type: "availability", capabilities: [{ id: "a.b", available: false }] }), undefined);
  assert.equal(parseCapabilityUpdate({ type: "state", id: "", value: 1 }), undefined);
  assert.equal(parseCapabilityUpdate({ type: "state", id: "a.b" }), undefined);
  assert.equal(parseCapabilityUpdate({ type: "other" }), undefined);

  assert.equal(
    httpCapabilityStreamMessage.availability([{ id: "a.b", available: true }]),
    'event: next\ndata: {"type":"availability","capabilities":[{"id":"a.b","available":true}]}\n\n',
  );
  assert.equal(httpCapabilityStreamMessage.state("a.b", { on: true }), 'event: next\ndata: {"type":"state","id":"a.b","value":{"on":true}}\n\n');
});

test("callFailure and parseCallFailure validate retryAfterSeconds and fall back to Retry-After headers", () => {
  assert.deepEqual(callFailure("rate-limited", "Slow down.", { retryAfterSeconds: 60 }), {
    kind: "rate-limited",
    message: "Slow down.",
    retryAfterSeconds: 60,
  });
  assert.deepEqual(callFailure("unavailable", "Starting.", { retryAfterSeconds: 0 }), {
    kind: "unavailable",
    message: "Starting.",
    retryAfterSeconds: 0,
  });
  assert.deepEqual(callFailure("forbidden", "No.", { retryAfterSeconds: 30 }), { kind: "forbidden", message: "No." });
  assert.throws(() => callFailure("rate-limited", "Bad.", { retryAfterSeconds: -1 }), RangeError);
  assert.throws(() => callFailure("rate-limited", "Bad.", { retryAfterSeconds: 1.5 }), RangeError);

  assert.deepEqual(parseCallFailure({ kind: "rate-limited", message: "Slow down." }, " 45 "), {
    kind: "rate-limited",
    message: "Slow down.",
    retryAfterSeconds: 45,
  });
  assert.deepEqual(parseCallFailure({ kind: "rate-limited", message: "Slow down." }, "Wed, 21 Oct 2015 07:28:00 GMT"), {
    kind: "rate-limited",
    message: "Slow down.",
  });
  assert.deepEqual(parseCallFailure({ kind: "forbidden", message: "No." }, "45"), { kind: "forbidden", message: "No." });
  assert.equal(parseCallFailure({ kind: "rate-limited", message: "Bad.", retryAfterSeconds: -1 }), undefined);
  assert.equal(parseCallFailure({ kind: "rate-limited", message: "Bad.", retryAfterSeconds: "60" }), undefined);
});

test("mcpCapabilityId ignores prototype keys and mcpToolNameErrors enforces the 64-character limit on mcp targets only", () => {
  assert.equal(mcpCapabilityId({ "aircon.power.set": {} }, "constructor"), undefined);
  const exact = `a.${"b".repeat(MCP_TOOL_NAME_MAX_LENGTH - 2)}`;
  const tooLong = `a.${"b".repeat(MCP_TOOL_NAME_MAX_LENGTH - 1)}`;
  const errors = mcpToolNameErrors({
    targets: { mcp: { surfaces: ["mcp"] }, cli: { surfaces: ["cli"] } },
    capabilities: {
      [exact]: { description: "Exact length.", audience: ["mcp"] },
      [tooLong]: { description: "Too long for MCP.", audience: ["mcp"] },
      [`c.${"d".repeat(MCP_TOOL_NAME_MAX_LENGTH)}`]: { description: "Long CLI-only id.", audience: ["cli"] },
    },
  });
  assert.deepEqual(errors, [`${tooLong}: the MCP tool name ${mcpToolName(tooLong)} must have at most 64 characters`]);
});
