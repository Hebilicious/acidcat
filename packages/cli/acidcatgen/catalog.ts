import * as app from "@acid-cat/core-effect/App";
import * as Schema from "effect/Schema";

type Path = readonly PropertyKey[];

type Issues = { readonly message: string; readonly path: Path }[];

function report(issues: Issues, path: Path, message: string): void {
  issues.push({ message, path });
}

function isJsonObject(value: unknown): value is { readonly [key: string]: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function equalJson(left: unknown, right: unknown): boolean {
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) if (!equalJson(left[index], right[index])) return false;
    return true;
  }
  if (!isJsonObject(left)) return left === right;
  const prototype: unknown = Object.getPrototypeOf(left);
  if (!isJsonObject(right) || (prototype !== null && !(isJsonObject(prototype) && prototype.constructor === Object))) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && equalJson(left[key], right[key]));
}

function equalsOneOf(value: unknown, values: readonly unknown[]): boolean {
  return values.some((each) => equalJson(value, each));
}

function checked<S extends Schema.Top>(schema: S, check: (value: unknown, path: Path, issues: Issues) => boolean) {
  const filter = Schema.makeFilter((value) => {
    const issues: Issues = [];
    check(value, [], issues);
    return issues.map(({ path, message }) => ({ path, issue: message }));
  });
  return Schema.declare(Schema.is(Schema.toEncoded(schema))).check(filter).pipe(Schema.decodeTo(schema.check(filter)));
}

const $def_CatalogReport = {
  "properties": {
    "errors": {
      "items": {
        "type": "string"
      },
      "type": "array"
    },
    "file": {
      "type": "string"
    },
    "warnings": {
      "items": {
        "type": "string"
      },
      "type": "array"
    }
  },
  "required": [
    "file",
    "errors",
    "warnings"
  ],
  "type": "object"
} as const;

const $def_ConformanceCheck = {
  "properties": {
    "detail": {
      "type": "string"
    },
    "name": {
      "type": "string"
    },
    "passed": {
      "type": "boolean"
    },
    "rule": {
      "type": "string"
    },
    "surface": {
      "type": "string"
    },
    "warning": {
      "type": "boolean"
    }
  },
  "required": [
    "surface",
    "name",
    "rule",
    "passed"
  ],
  "type": "object"
} as const;

const $def_FileError = {
  "properties": {
    "file": {
      "type": "string"
    },
    "reason": {
      "type": "string"
    }
  },
  "required": [
    "file",
    "reason"
  ],
  "type": "object"
} as const;

const $def_InvalidCatalog = {
  "properties": {
    "errors": {
      "items": {
        "type": "string"
      },
      "type": "array"
    },
    "file": {
      "type": "string"
    }
  },
  "required": [
    "file",
    "errors"
  ],
  "type": "object"
} as const;

const $def_UnknownTarget = {
  "properties": {
    "file": {
      "type": "string"
    },
    "target": {
      "type": "string"
    }
  },
  "required": [
    "file",
    "target"
  ],
  "type": "object"
} as const;

export const $defs = {
  "CatalogReport": $def_CatalogReport,
  "ConformanceCheck": $def_ConformanceCheck,
  "FileError": $def_FileError,
  "InvalidCatalog": $def_InvalidCatalog,
  "UnknownTarget": $def_UnknownTarget,
} as const;

function checkCatalogCapnpGenerateInput(value: unknown, path: Path, issues: Issues): boolean {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  {
    const issues1: Issues = [];
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "bindings")) report(issues1, path, "must have the property \"bindings\"");
      if (!Object.hasOwn(value, "acidcatImport")) report(issues1, path, "must have the property \"acidcatImport\"");
    }
    if (issues1.length === 0) report(issues, path, "must not match the schema of not");
  }
  {
    const issues2: Issues = [];
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "messagesOnly")) report(issues2, path, "must have the property \"messagesOnly\"");
      if (!Object.hasOwn(value, "acidcatImport")) report(issues2, path, "must have the property \"acidcatImport\"");
      if (Object.hasOwn(value, "messagesOnly")) {
        const value3 = value["messagesOnly"];
        if (!equalsOneOf(value3, [true])) report(issues2, [...path, "messagesOnly"], "must be true");
      }
    }
    if (issues2.length === 0) report(issues, path, "must not match the schema of not");
  }
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "catalog")) report(issues, path, "must have the property \"catalog\"");
    if (Object.hasOwn(value, "acidcatImport")) {
      const value4 = value["acidcatImport"];
      if (!(typeof value4 === "string")) report(issues, [...path, "acidcatImport"], "must be a string");
      if (typeof value4 === "string") {
        if (Array.from(value4).length < 1) report(issues, [...path, "acidcatImport"], "must have at least 1 characters");
      }
    }
    if (Object.hasOwn(value, "bindings")) {
      const value5 = value["bindings"];
      if (!(typeof value5 === "string")) report(issues, [...path, "bindings"], "must be a string");
      if (typeof value5 === "string") {
        if (Array.from(value5).length < 1) report(issues, [...path, "bindings"], "must have at least 1 characters");
      }
    }
    if (Object.hasOwn(value, "catalog")) {
      const value6 = value["catalog"];
      if (!(typeof value6 === "string")) report(issues, [...path, "catalog"], "must be a string");
      if (typeof value6 === "string") {
        if (Array.from(value6).length < 1) report(issues, [...path, "catalog"], "must have at least 1 characters");
      }
    }
    if (Object.hasOwn(value, "check")) {
      const value7 = value["check"];
      if (!(typeof value7 === "boolean")) report(issues, [...path, "check"], "must be a boolean");
    }
    if (Object.hasOwn(value, "lock")) {
      const value8 = value["lock"];
      if (!(typeof value8 === "string")) report(issues, [...path, "lock"], "must be a string");
      if (typeof value8 === "string") {
        if (Array.from(value8).length < 1) report(issues, [...path, "lock"], "must have at least 1 characters");
      }
    }
    if (Object.hasOwn(value, "messagesOnly")) {
      const value9 = value["messagesOnly"];
      if (!(typeof value9 === "boolean")) report(issues, [...path, "messagesOnly"], "must be a boolean");
    }
    if (Object.hasOwn(value, "out")) {
      const value10 = value["out"];
      if (!(typeof value10 === "string")) report(issues, [...path, "out"], "must be a string");
      if (typeof value10 === "string") {
        if (Array.from(value10).length < 1) report(issues, [...path, "out"], "must have at least 1 characters");
      }
    }
    if (Object.hasOwn(value, "target")) {
      const value11 = value["target"];
      if (!Array.isArray(value11)) report(issues, [...path, "target"], "must be an array");
      if (Array.isArray(value11)) {
        for (const [index12, item13] of value11.entries()) {
          if (!(typeof item13 === "string")) report(issues, [...path, "target", index12], "must be a string");
          if (typeof item13 === "string") {
            if (Array.from(item13).length < 1) report(issues, [...path, "target", index12], "must have at least 1 characters");
          }
        }
      }
    }
  }
  return issues.length === count;
}

function checkImplementationConformInput(value: unknown, path: Path, issues: Issues): boolean {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  let matched1 = 0;
  {
    let valid2 = true;
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "mcp")) valid2 = false;
    }
    if (valid2) matched1 += 1;
  }
  {
    let valid3 = true;
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "mcpOauth")) valid3 = false;
    }
    if (valid3) matched1 += 1;
  }
  {
    let valid4 = true;
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "corsCredentials")) valid4 = false;
    }
    if (valid4) matched1 += 1;
  }
  {
    let valid5 = true;
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "mcpStdio")) valid5 = false;
    }
    if (valid5) matched1 += 1;
  }
  {
    let valid6 = true;
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "mcpTextOnly")) valid6 = false;
    }
    if (valid6) matched1 += 1;
  }
  {
    let valid7 = true;
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "mcpStdioTextOnly")) valid7 = false;
    }
    if (valid7) matched1 += 1;
  }
  {
    let valid8 = true;
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "http")) valid8 = false;
    }
    if (valid8) matched1 += 1;
  }
  {
    let valid9 = true;
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "capnp")) valid9 = false;
    }
    if (valid9) matched1 += 1;
  }
  {
    let valid10 = true;
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "cli")) valid10 = false;
    }
    if (valid10) matched1 += 1;
  }
  {
    let valid11 = true;
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "cliTargets")) valid11 = false;
    }
    if (valid11) matched1 += 1;
  }
  {
    let valid12 = true;
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "webmcp")) valid12 = false;
    }
    if (valid12) matched1 += 1;
  }
  {
    let valid13 = true;
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "stopServer")) valid13 = false;
    }
    if (valid13) matched1 += 1;
  }
  {
    let valid14 = true;
    if (isJsonObject(value)) {
      if (!Object.hasOwn(value, "pollLease")) valid14 = false;
    }
    if (valid14) matched1 += 1;
  }
  if (matched1 === 0) report(issues, path, "must match at least one schema of anyOf");
  if (isJsonObject(value)) {
    if (Object.hasOwn(value, "allowedOrigin")) {
      const value15 = value["allowedOrigin"];
      if (!(typeof value15 === "string")) report(issues, [...path, "allowedOrigin"], "must be a string");
    }
    if (Object.hasOwn(value, "capnp")) {
      const value16 = value["capnp"];
      if (!isJsonObject(value16)) report(issues, [...path, "capnp"], "must be an object");
      {
        const issues17: Issues = [];
        if (isJsonObject(value16)) {
          if (!Object.hasOwn(value16, "address")) report(issues17, [...path, "capnp"], "must have the property \"address\"");
          if (!Object.hasOwn(value16, "compression")) report(issues17, [...path, "capnp"], "must have the property \"compression\"");
          if (Object.hasOwn(value16, "address")) {
            const value18 = value16["address"];
            if (!(typeof value18 === "string")) report(issues17, [...path, "capnp", "address"], "must be a string");
            if (typeof value18 === "string") {
              if (!new RegExp("^wss?://", "u").test(value18)) report(issues17, [...path, "capnp", "address"], "must match the pattern ^wss?://");
            }
          }
        }
        if (issues17.length === 0) report(issues, [...path, "capnp"], "must not match the schema of not");
      }
      if (isJsonObject(value16)) {
        if (!Object.hasOwn(value16, "address")) report(issues, [...path, "capnp"], "must have the property \"address\"");
        if (Object.hasOwn(value16, "address")) {
          const value19 = value16["address"];
          if (!(typeof value19 === "string")) report(issues, [...path, "capnp", "address"], "must be a string");
        }
        if (Object.hasOwn(value16, "bufferLimit")) {
          const value20 = value16["bufferLimit"];
          if (!Number.isInteger(value20)) report(issues, [...path, "capnp", "bufferLimit"], "must be an integer");
          if (typeof value20 === "number") {
            if (value20 < 1) report(issues, [...path, "capnp", "bufferLimit"], "must be at least 1");
          }
        }
        if (Object.hasOwn(value16, "compression")) {
          const value21 = value16["compression"];
          if (!(typeof value21 === "string")) report(issues, [...path, "capnp", "compression"], "must be a string");
          if (!(value21 === "zstd" || value21 === "zstd-stream")) report(issues, [...path, "capnp", "compression"], "must be one of \"zstd\", \"zstd-stream\"");
        }
        if (Object.hasOwn(value16, "mode")) {
          const value22 = value16["mode"];
          if (!(typeof value22 === "string")) report(issues, [...path, "capnp", "mode"], "must be a string");
          if (!(value22 === "direct" || value22 === "gate")) report(issues, [...path, "capnp", "mode"], "must be one of \"direct\", \"gate\"");
        }
        if (Object.hasOwn(value16, "token")) {
          const value23 = value16["token"];
          if (!(typeof value23 === "string")) report(issues, [...path, "capnp", "token"], "must be a string");
        }
      }
    }
    if (Object.hasOwn(value, "capnpBindings")) {
      const value24 = value["capnpBindings"];
      if (!(typeof value24 === "string")) report(issues, [...path, "capnpBindings"], "must be a string");
    }
    if (Object.hasOwn(value, "cli")) {
      const value25 = value["cli"];
      if (!(typeof value25 === "string")) report(issues, [...path, "cli"], "must be a string");
    }
    if (Object.hasOwn(value, "cliTargets")) {
      const value26 = value["cliTargets"];
      if (!(typeof value26 === "string")) report(issues, [...path, "cliTargets"], "must be a string");
    }
    if (Object.hasOwn(value, "corsCredentials")) {
      const value27 = value["corsCredentials"];
      if (!(typeof value27 === "string")) report(issues, [...path, "corsCredentials"], "must be a string");
    }
    if (Object.hasOwn(value, "deadline")) {
      const value28 = value["deadline"];
      if (!Number.isInteger(value28)) report(issues, [...path, "deadline"], "must be an integer");
      if (typeof value28 === "number") {
        if (value28 < 1) report(issues, [...path, "deadline"], "must be at least 1");
      }
    }
    if (Object.hasOwn(value, "http")) {
      const value29 = value["http"];
      if (!(typeof value29 === "string")) report(issues, [...path, "http"], "must be a string");
    }
    if (Object.hasOwn(value, "maxBytes")) {
      const value30 = value["maxBytes"];
      if (!Number.isInteger(value30)) report(issues, [...path, "maxBytes"], "must be an integer");
      if (typeof value30 === "number") {
        if (value30 < 1) report(issues, [...path, "maxBytes"], "must be at least 1");
      }
    }
    if (Object.hasOwn(value, "mcp")) {
      const value31 = value["mcp"];
      if (!isJsonObject(value31)) report(issues, [...path, "mcp"], "must be an object");
      if (isJsonObject(value31)) {
        if (!Object.hasOwn(value31, "url")) report(issues, [...path, "mcp"], "must have the property \"url\"");
        if (Object.hasOwn(value31, "handshake")) {
          const value32 = value31["handshake"];
          if (!(typeof value32 === "boolean")) report(issues, [...path, "mcp", "handshake"], "must be a boolean");
        }
        if (Object.hasOwn(value31, "url")) {
          const value33 = value31["url"];
          if (!(typeof value33 === "string")) report(issues, [...path, "mcp", "url"], "must be a string");
        }
      }
    }
    if (Object.hasOwn(value, "mcpHeartbeatMs")) {
      const value34 = value["mcpHeartbeatMs"];
      if (!Number.isInteger(value34)) report(issues, [...path, "mcpHeartbeatMs"], "must be an integer");
      if (typeof value34 === "number") {
        if (value34 < 1) report(issues, [...path, "mcpHeartbeatMs"], "must be at least 1");
      }
    }
    if (Object.hasOwn(value, "mcpOauth")) {
      const value35 = value["mcpOauth"];
      if (!(typeof value35 === "string")) report(issues, [...path, "mcpOauth"], "must be a string");
    }
    if (Object.hasOwn(value, "mcpStdio")) {
      const value36 = value["mcpStdio"];
      if (!(typeof value36 === "string")) report(issues, [...path, "mcpStdio"], "must be a string");
    }
    if (Object.hasOwn(value, "mcpStdioTextOnly")) {
      const value37 = value["mcpStdioTextOnly"];
      if (!(typeof value37 === "string")) report(issues, [...path, "mcpStdioTextOnly"], "must be a string");
    }
    if (Object.hasOwn(value, "mcpTextOnly")) {
      const value38 = value["mcpTextOnly"];
      if (!(typeof value38 === "string")) report(issues, [...path, "mcpTextOnly"], "must be a string");
    }
    if (Object.hasOwn(value, "pollBuffer")) {
      const value39 = value["pollBuffer"];
      if (!Number.isInteger(value39)) report(issues, [...path, "pollBuffer"], "must be an integer");
      if (typeof value39 === "number") {
        if (value39 < 1) report(issues, [...path, "pollBuffer"], "must be at least 1");
        if (value39 > 97) report(issues, [...path, "pollBuffer"], "must be at most 97");
      }
    }
    if (Object.hasOwn(value, "pollLease")) {
      const value40 = value["pollLease"];
      if (!isJsonObject(value40)) report(issues, [...path, "pollLease"], "must be an object");
      if (isJsonObject(value40)) {
        if (!Object.hasOwn(value40, "mcp")) report(issues, [...path, "pollLease"], "must have the property \"mcp\"");
        if (!Object.hasOwn(value40, "ms")) report(issues, [...path, "pollLease"], "must have the property \"ms\"");
        if (Object.hasOwn(value40, "mcp")) {
          const value41 = value40["mcp"];
          if (!(typeof value41 === "string")) report(issues, [...path, "pollLease", "mcp"], "must be a string");
        }
        if (Object.hasOwn(value40, "ms")) {
          const value42 = value40["ms"];
          if (!Number.isInteger(value42)) report(issues, [...path, "pollLease", "ms"], "must be an integer");
          if (typeof value42 === "number") {
            if (value42 < 1) report(issues, [...path, "pollLease", "ms"], "must be at least 1");
          }
        }
      }
    }
    if (Object.hasOwn(value, "stopServer")) {
      const value43 = value["stopServer"];
      if (!(typeof value43 === "string")) report(issues, [...path, "stopServer"], "must be a string");
    }
    if (Object.hasOwn(value, "webhook")) {
      const value44 = value["webhook"];
      if (!isJsonObject(value44)) report(issues, [...path, "webhook"], "must be an object");
      if (isJsonObject(value44)) {
        if (!Object.hasOwn(value44, "principal")) report(issues, [...path, "webhook"], "must have the property \"principal\"");
        if (!Object.hasOwn(value44, "cert")) report(issues, [...path, "webhook"], "must have the property \"cert\"");
        if (!Object.hasOwn(value44, "key")) report(issues, [...path, "webhook"], "must have the property \"key\"");
        if (Object.hasOwn(value44, "cert")) {
          const value45 = value44["cert"];
          if (!(typeof value45 === "string")) report(issues, [...path, "webhook", "cert"], "must be a string");
        }
        if (Object.hasOwn(value44, "key")) {
          const value46 = value44["key"];
          if (!(typeof value46 === "string")) report(issues, [...path, "webhook", "key"], "must be a string");
        }
        if (Object.hasOwn(value44, "maxSubscriptions")) {
          const value47 = value44["maxSubscriptions"];
          if (!Number.isInteger(value47)) report(issues, [...path, "webhook", "maxSubscriptions"], "must be an integer");
          if (typeof value47 === "number") {
            if (value47 < 1) report(issues, [...path, "webhook", "maxSubscriptions"], "must be at least 1");
          }
        }
        if (Object.hasOwn(value44, "maxTtlMs")) {
          const value48 = value44["maxTtlMs"];
          if (!Number.isInteger(value48)) report(issues, [...path, "webhook", "maxTtlMs"], "must be an integer");
          if (typeof value48 === "number") {
            if (value48 < 1) report(issues, [...path, "webhook", "maxTtlMs"], "must be at least 1");
          }
        }
        if (Object.hasOwn(value44, "minTtlMs")) {
          const value49 = value44["minTtlMs"];
          if (!Number.isInteger(value49)) report(issues, [...path, "webhook", "minTtlMs"], "must be an integer");
          if (typeof value49 === "number") {
            if (value49 < 1) report(issues, [...path, "webhook", "minTtlMs"], "must be at least 1");
          }
        }
        if (Object.hasOwn(value44, "otherPrincipal")) {
          const value50 = value44["otherPrincipal"];
          if (!(typeof value50 === "string")) report(issues, [...path, "webhook", "otherPrincipal"], "must be a string");
        }
        if (Object.hasOwn(value44, "principal")) {
          const value51 = value44["principal"];
          if (!(typeof value51 === "string")) report(issues, [...path, "webhook", "principal"], "must be a string");
        }
      }
    }
    if (Object.hasOwn(value, "webmcp")) {
      const value52 = value["webmcp"];
      if (!(typeof value52 === "string")) report(issues, [...path, "webmcp"], "must be a string");
    }
  }
  return issues.length === count;
}

export type CatalogReport = { readonly "errors": globalThis.ReadonlyArray<string>, readonly "file": string, readonly "warnings": globalThis.ReadonlyArray<string> } & { readonly [x: string]: Schema.Json };
export const CatalogReport = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "errors": Schema.Array(Schema.String), "file": Schema.String, "warnings": Schema.Array(Schema.String) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "identifier": "CatalogReport" }),
  { "$ref":"#/$defs/CatalogReport", $defs: { "CatalogReport": $def_CatalogReport } },
);

export type ConformanceCheck = { readonly "detail"?: string, readonly "name": string, readonly "passed": boolean, readonly "rule": string, readonly "surface": string, readonly "warning"?: boolean } & { readonly [x: string]: Schema.Json };
export const ConformanceCheck = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "detail": Schema.optionalKey(Schema.String), "name": Schema.String, "passed": Schema.Boolean, "rule": Schema.String, "surface": Schema.String, "warning": Schema.optionalKey(Schema.Boolean) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "identifier": "ConformanceCheck" }),
  { "$ref":"#/$defs/ConformanceCheck", $defs: { "ConformanceCheck": $def_ConformanceCheck } },
);

export type FileError = { readonly "file": string, readonly "reason": string } & { readonly [x: string]: Schema.Json };
export const FileError = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "file": Schema.String, "reason": Schema.String }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "identifier": "FileError" }),
  { "$ref":"#/$defs/FileError", $defs: { "FileError": $def_FileError } },
);

export type InvalidCatalog = { readonly "errors": globalThis.ReadonlyArray<string>, readonly "file": string } & { readonly [x: string]: Schema.Json };
export const InvalidCatalog = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "errors": Schema.Array(Schema.String), "file": Schema.String }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "identifier": "InvalidCatalog" }),
  { "$ref":"#/$defs/InvalidCatalog", $defs: { "InvalidCatalog": $def_InvalidCatalog } },
);

export type UnknownTarget = { readonly "file": string, readonly "target": string } & { readonly [x: string]: Schema.Json };
export const UnknownTarget = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "file": Schema.String, "target": Schema.String }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "identifier": "UnknownTarget" }),
  { "$ref":"#/$defs/UnknownTarget", $defs: { "UnknownTarget": $def_UnknownTarget } },
);

export const CatalogCapnpGenerateInput = app.withJsonSchema(
  checked(Schema.StructWithRest(Schema.Struct({ "acidcatImport": Schema.optionalKey(Schema.String.annotate({ "description": "Cap'n Proto import path for schemas/acidcat.capnp instead of embedding shared protocol types." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" }))), "bindings": Schema.optionalKey(Schema.String.annotate({ "description": "Write typed Cap'n Proto RPC codec bindings for all cores." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" }))), "catalog": Schema.String.annotate({ "description": "A catalog file." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })), "check": Schema.optionalKey(Schema.Boolean.annotate({ "description": "Check the generated files without writing them.", "default": false })), "lock": Schema.optionalKey(Schema.String.annotate({ "description": "Path to the Cap'n Proto ordinal lockfile (defaults to <out>.lock.json)." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" }))), "messagesOnly": Schema.optionalKey(Schema.Boolean.annotate({ "description": "Emit only Cap'n Proto structs and enums with no RPC interface blocks.", "default": false })), "out": Schema.optionalKey(Schema.String.annotate({ "description": "Path to the generated .capnp schema." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" }))), "target": Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" }))).annotate({ "description": "Keep only the capabilities, events, targets and types of these targets." })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]), checkCatalogCapnpGenerateInput),
  {"allOf":[{"not":{"required":["bindings","acidcatImport"]}},{"not":{"properties":{"messagesOnly":{"const":true}},"required":["messagesOnly","acidcatImport"]}}],"properties":{"acidcatImport":{"description":"Cap'n Proto import path for schemas/acidcat.capnp instead of embedding shared protocol types.","minLength":1,"type":"string"},"bindings":{"description":"Write typed Cap'n Proto RPC codec bindings for all cores.","minLength":1,"type":"string"},"catalog":{"description":"A catalog file.","minLength":1,"type":"string"},"check":{"default":false,"description":"Check the generated files without writing them.","type":"boolean"},"lock":{"description":"Path to the Cap'n Proto ordinal lockfile (defaults to <out>.lock.json).","minLength":1,"type":"string"},"messagesOnly":{"default":false,"description":"Emit only Cap'n Proto structs and enums with no RPC interface blocks.","type":"boolean"},"out":{"description":"Path to the generated .capnp schema.","minLength":1,"type":"string"},"target":{"description":"Keep only the capabilities, events, targets and types of these targets.","items":{"minLength":1,"type":"string"},"type":"array"}},"required":["catalog"],"type":"object"},
);
export type CatalogCapnpGenerateInput = typeof CatalogCapnpGenerateInput.Type;

export const FailureGenerateFailed = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "file": Schema.String, "reason": Schema.String, "_tag": Schema.tag("GenerateFailed") }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "$ref":"#/$defs/FileError", $defs: { "FileError": $def_FileError } },
);
export type FailureGenerateFailed = typeof FailureGenerateFailed.Type;

export const FailureInvalidCatalog = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "errors": Schema.Array(Schema.String), "file": Schema.String, "_tag": Schema.tag("InvalidCatalog") }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "$ref":"#/$defs/InvalidCatalog", $defs: { "InvalidCatalog": $def_InvalidCatalog } },
);
export type FailureInvalidCatalog = typeof FailureInvalidCatalog.Type;

export const FailureStaleFile = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "file": Schema.String, "reason": Schema.String, "_tag": Schema.tag("StaleFile") }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "$ref":"#/$defs/FileError", $defs: { "FileError": $def_FileError } },
);
export type FailureStaleFile = typeof FailureStaleFile.Type;

export const FailureUnreadableFile = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "file": Schema.String, "reason": Schema.String, "_tag": Schema.tag("UnreadableFile") }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "$ref":"#/$defs/FileError", $defs: { "FileError": $def_FileError } },
);
export type FailureUnreadableFile = typeof FailureUnreadableFile.Type;

export const FailureUnwritableFile = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "file": Schema.String, "reason": Schema.String, "_tag": Schema.tag("UnwritableFile") }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "$ref":"#/$defs/FileError", $defs: { "FileError": $def_FileError } },
);
export type FailureUnwritableFile = typeof FailureUnwritableFile.Type;

export const CatalogCheckInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "catalog": Schema.Array(Schema.String.check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" }))).annotate({ "description": "A catalog file, such as aircon.acidcat.json." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })), "strict": Schema.optionalKey(Schema.Boolean.annotate({ "description": "Fail on warnings too.", "default": false })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"catalog":{"description":"A catalog file, such as aircon.acidcat.json.","items":{"minLength":1,"type":"string"},"minItems":1,"type":"array"},"strict":{"default":false,"description":"Fail on warnings too.","type":"boolean"}},"required":["catalog"],"type":"object"},
);
export type CatalogCheckInput = typeof CatalogCheckInput.Type;

export const CatalogCheckOutput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "catalogs": Schema.Array(CatalogReport), "conforms": Schema.Boolean }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "properties":{"catalogs":{"items":{"$ref":"#/$defs/CatalogReport"},"type":"array"},"conforms":{"type":"boolean"}},"required":["conforms","catalogs"],"type":"object", $defs: { "CatalogReport": $def_CatalogReport } },
);
export type CatalogCheckOutput = typeof CatalogCheckOutput.Type;

export const CatalogCodeGenerateInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "catalog": Schema.String.annotate({ "description": "A catalog file." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })), "check": Schema.optionalKey(Schema.Boolean.annotate({ "description": "Check the generated file without writing it.", "default": false })), "core": Schema.Literals(["effect", "ts", "rust", "go", "blood"]).annotate({ "description": "The core to generate declarations for." }), "namespace": Schema.optionalKey(Schema.String.annotate({ "description": "Blood namespace for generated declarations (defaults to acidcatgen)." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" }))), "out": Schema.String.annotate({ "description": "The output file path." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })), "target": Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" }))).annotate({ "description": "Keep only the capabilities, events, targets and types of these targets." })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"catalog":{"description":"A catalog file.","minLength":1,"type":"string"},"check":{"default":false,"description":"Check the generated file without writing it.","type":"boolean"},"core":{"description":"The core to generate declarations for.","enum":["effect","ts","rust","go","blood"],"type":"string"},"namespace":{"description":"Blood namespace for generated declarations (defaults to acidcatgen).","minLength":1,"type":"string"},"out":{"description":"The output file path.","minLength":1,"type":"string"},"target":{"description":"Keep only the capabilities, events, targets and types of these targets.","items":{"minLength":1,"type":"string"},"type":"array"}},"required":["catalog","core","out"],"type":"object"},
);
export type CatalogCodeGenerateInput = typeof CatalogCodeGenerateInput.Type;

export const CatalogFormatPrintInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "catalog": Schema.Array(Schema.String.check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" }))).annotate({ "description": "A catalog file, such as aircon.acidcat.json." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"catalog":{"description":"A catalog file, such as aircon.acidcat.json.","items":{"minLength":1,"type":"string"},"minItems":1,"type":"array"}},"required":["catalog"],"type":"object"},
);
export type CatalogFormatPrintInput = typeof CatalogFormatPrintInput.Type;

export const CatalogFormatPrintOutput = app.withJsonSchema(
  Schema.String.annotate({ "contentMediaType": "application/json" }),
  {"contentMediaType":"application/json","type":"string"},
);
export type CatalogFormatPrintOutput = typeof CatalogFormatPrintOutput.Type;

export const CatalogProtoGenerateInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "catalog": Schema.String.annotate({ "description": "A catalog file." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })), "check": Schema.optionalKey(Schema.Boolean.annotate({ "description": "Check the generated files without writing them.", "default": false })), "lock": Schema.optionalKey(Schema.String.annotate({ "description": "Path to the Protobuf field-number lockfile (defaults to <out>.lock.json)." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" }))), "nanopb": Schema.optionalKey(Schema.Boolean.annotate({ "description": "Validate static nanopb bounds and emit a companion .options file.", "default": false })), "out": Schema.optionalKey(Schema.String.annotate({ "description": "Path to the generated .proto schema." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" }))), "protoPackage": Schema.optionalKey(Schema.String.annotate({ "description": "Protobuf package name (defaults to a lower_snake_case name derived from the catalog title)." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" }))), "target": Schema.optionalKey(Schema.Array(Schema.String.check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" }))).annotate({ "description": "Keep only the capabilities, events, targets and types of these targets." })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"catalog":{"description":"A catalog file.","minLength":1,"type":"string"},"check":{"default":false,"description":"Check the generated files without writing them.","type":"boolean"},"lock":{"description":"Path to the Protobuf field-number lockfile (defaults to <out>.lock.json).","minLength":1,"type":"string"},"nanopb":{"default":false,"description":"Validate static nanopb bounds and emit a companion .options file.","type":"boolean"},"out":{"description":"Path to the generated .proto schema.","minLength":1,"type":"string"},"protoPackage":{"description":"Protobuf package name (defaults to a lower_snake_case name derived from the catalog title).","minLength":1,"type":"string"},"target":{"description":"Keep only the capabilities, events, targets and types of these targets.","items":{"minLength":1,"type":"string"},"type":"array"}},"required":["catalog"],"type":"object"},
);
export type CatalogProtoGenerateInput = typeof CatalogProtoGenerateInput.Type;

export const CatalogTargetInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "catalog": Schema.String.annotate({ "description": "A catalog file." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })), "target": Schema.String.annotate({ "description": "The name of a target in the catalog." }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"catalog":{"description":"A catalog file.","minLength":1,"type":"string"},"target":{"description":"The name of a target in the catalog.","minLength":1,"type":"string"}},"required":["catalog","target"],"type":"object"},
);
export type CatalogTargetInput = typeof CatalogTargetInput.Type;

export const FailureUnknownTarget = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "file": Schema.String, "target": Schema.String, "_tag": Schema.tag("UnknownTarget") }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "$ref":"#/$defs/UnknownTarget", $defs: { "UnknownTarget": $def_UnknownTarget } },
);
export type FailureUnknownTarget = typeof FailureUnknownTarget.Type;

export const ImplementationConformInput = app.withJsonSchema(
  checked(Schema.StructWithRest(Schema.Struct({ "allowedOrigin": Schema.optionalKey(Schema.String.annotate({ "description": "An origin that the remote surfaces allow for CORS preflight and response header checks." })), "capnp": Schema.optionalKey(Schema.StructWithRest(Schema.Struct({ "address": Schema.String.annotate({ "description": "The address of the Cap'n Proto surface (capnp://host:port, unix:///path, or ws://host:port/path)." }), "bufferLimit": Schema.optionalKey(Schema.Number.annotate({ "description": "Cap'n Proto server EventSink ring-buffer limit to test slow-client truncation." }).check(Schema.isInt().annotate({ "expected": "an integer" })).check(Schema.isGreaterThanOrEqualTo(1).annotate({ "expected": "a value greater than or equal to 1" }))), "compression": Schema.optionalKey(Schema.Literals(["zstd", "zstd-stream"]).annotate({ "description": "Zstandard wire framing mode for TCP or Unix streams." })), "mode": Schema.optionalKey(Schema.Literals(["direct", "gate"]).annotate({ "description": "Cap'n Proto bootstrap mode.", "default": "direct" })), "token": Schema.optionalKey(Schema.String.annotate({ "description": "Bearer token for Gate.authenticate when --capnp-mode gate." })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "title": "Cap'n Proto" })), "capnpBindings": Schema.optionalKey(Schema.String.annotate({ "description": "Path to Cap'n Proto bindings JSON from acid-cat generate capnp --bindings." })), "cli": Schema.optionalKey(Schema.String.annotate({ "description": "The command that starts the command line." })), "cliTargets": Schema.optionalKey(Schema.String.annotate({ "description": "The command that starts the command line of the fixture target that its next argument names." })), "corsCredentials": Schema.optionalKey(Schema.String.annotate({ "description": "The base URL of the context fixtures with credentialed CORS." })), "deadline": Schema.optionalKey(Schema.Number.annotate({ "description": "The time, in milliseconds, that each check has to settle.", "default": 30000 }).check(Schema.isInt().annotate({ "expected": "an integer" })).check(Schema.isGreaterThanOrEqualTo(1).annotate({ "expected": "a value greater than or equal to 1" }))), "http": Schema.optionalKey(Schema.String.annotate({ "description": "The base URL of the HTTP API, before /capabilities." })), "maxBytes": Schema.optionalKey(Schema.Number.annotate({ "description": "The body limit of the remote surfaces, in bytes.", "default": 1048576 }).check(Schema.isInt().annotate({ "expected": "an integer" })).check(Schema.isGreaterThanOrEqualTo(1).annotate({ "expected": "a value greater than or equal to 1" }))), "mcp": Schema.optionalKey(Schema.StructWithRest(Schema.Struct({ "handshake": Schema.optionalKey(Schema.Boolean.annotate({ "description": "Check the initialize handshake of MCP revision 2025-11-25 through --mcp too.", "default": false })), "url": Schema.String.annotate({ "description": "The URL of the MCP server." }) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "title": "MCP (HTTP)" })), "mcpHeartbeatMs": Schema.optionalKey(Schema.Number.annotate({ "description": "The default heartbeat interval of the MCP server, in milliseconds.", "default": 15000 }).check(Schema.isInt().annotate({ "expected": "an integer" })).check(Schema.isGreaterThanOrEqualTo(1).annotate({ "expected": "a value greater than or equal to 1" }))), "mcpOauth": Schema.optionalKey(Schema.String.annotate({ "description": "The URL of the protected MCP fixture with OAuth discovery." })), "mcpStdio": Schema.optionalKey(Schema.String.annotate({ "description": "The command that starts the MCP server through standard input and output." })), "mcpStdioTextOnly": Schema.optionalKey(Schema.String.annotate({ "description": "The command that starts the MCP stdio server with textOnly enabled." })), "mcpTextOnly": Schema.optionalKey(Schema.String.annotate({ "description": "The URL of an MCP server mounted with textOnly enabled." })), "pollBuffer": Schema.optionalKey(Schema.Number.annotate({ "description": "The number of occurrences that a poll lease keeps, from 1 to 97." }).check(Schema.isInt().annotate({ "expected": "an integer" })).check(Schema.isGreaterThanOrEqualTo(1).annotate({ "expected": "a value greater than or equal to 1" })).check(Schema.isLessThanOrEqualTo(97).annotate({ "expected": "a value less than or equal to 97" }))), "pollLease": Schema.optionalKey(Schema.StructWithRest(Schema.Struct({ "mcp": Schema.String.annotate({ "description": "The URL of an MCP server whose lease time is --poll-lease-ms." }), "ms": Schema.Number.annotate({ "description": "The lease time of the MCP server of --poll-lease-mcp, in milliseconds, shorter than the deadline." }).check(Schema.isInt().annotate({ "expected": "an integer" })).check(Schema.isGreaterThanOrEqualTo(1).annotate({ "expected": "a value greater than or equal to 1" })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "title": "Poll lease" })), "stopServer": Schema.optionalKey(Schema.String.annotate({ "description": "The command that starts a fresh server for each server-stop check and stops gracefully on SIGTERM or SIGINT." })), "webhook": Schema.optionalKey(Schema.StructWithRest(Schema.Struct({ "cert": Schema.String.annotate({ "description": "PEM certificate file for the local HTTPS receiver of the webhook tests." }), "key": Schema.String.annotate({ "description": "PEM private key file for --webhook-cert." }), "maxSubscriptions": Schema.optionalKey(Schema.Number.annotate({ "description": "Maximum number of webhook subscriptions of one principal." }).check(Schema.isInt().annotate({ "expected": "an integer" })).check(Schema.isGreaterThanOrEqualTo(1).annotate({ "expected": "a value greater than or equal to 1" }))), "maxTtlMs": Schema.optionalKey(Schema.Number.annotate({ "description": "Maximum lifetime of a webhook subscription in milliseconds.", "default": 3600000 }).check(Schema.isInt().annotate({ "expected": "an integer" })).check(Schema.isGreaterThanOrEqualTo(1).annotate({ "expected": "a value greater than or equal to 1" }))), "minTtlMs": Schema.optionalKey(Schema.Number.annotate({ "description": "Minimum lifetime of a webhook subscription in milliseconds, shorter than the deadline." }).check(Schema.isInt().annotate({ "expected": "an integer" })).check(Schema.isGreaterThanOrEqualTo(1).annotate({ "expected": "a value greater than or equal to 1" }))), "otherPrincipal": Schema.optionalKey(Schema.String.annotate({ "description": "Second principal for Authorization: Bearer <principal> in webhook limit checks." })), "principal": Schema.String.annotate({ "description": "Principal for Authorization: Bearer <principal> in webhook delivery tests through --mcp." }) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "title": "Webhook" })), "webmcp": Schema.optionalKey(Schema.String.annotate({ "description": "The URL of a web page that serves the app target, run in Chromium through Playwright." })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]), checkImplementationConformInput),
  {"anyOf":[{"required":["mcp"]},{"required":["mcpOauth"]},{"required":["corsCredentials"]},{"required":["mcpStdio"]},{"required":["mcpTextOnly"]},{"required":["mcpStdioTextOnly"]},{"required":["http"]},{"required":["capnp"]},{"required":["cli"]},{"required":["cliTargets"]},{"required":["webmcp"]},{"required":["stopServer"]},{"required":["pollLease"]}],"properties":{"allowedOrigin":{"description":"An origin that the remote surfaces allow for CORS preflight and response header checks.","type":"string"},"capnp":{"not":{"properties":{"address":{"pattern":"^wss?://","type":"string"}},"required":["address","compression"]},"properties":{"address":{"description":"The address of the Cap'n Proto surface (capnp://host:port, unix:///path, or ws://host:port/path).","type":"string"},"bufferLimit":{"description":"Cap'n Proto server EventSink ring-buffer limit to test slow-client truncation.","minimum":1,"type":"integer"},"compression":{"description":"Zstandard wire framing mode for TCP or Unix streams.","enum":["zstd","zstd-stream"],"type":"string"},"mode":{"default":"direct","description":"Cap'n Proto bootstrap mode.","enum":["direct","gate"],"type":"string"},"token":{"description":"Bearer token for Gate.authenticate when --capnp-mode gate.","type":"string"}},"required":["address"],"title":"Cap'n Proto","type":"object"},"capnpBindings":{"description":"Path to Cap'n Proto bindings JSON from acid-cat generate capnp --bindings.","type":"string"},"cli":{"description":"The command that starts the command line.","type":"string"},"cliTargets":{"description":"The command that starts the command line of the fixture target that its next argument names.","type":"string"},"corsCredentials":{"description":"The base URL of the context fixtures with credentialed CORS.","type":"string"},"deadline":{"default":30000,"description":"The time, in milliseconds, that each check has to settle.","minimum":1,"type":"integer"},"http":{"description":"The base URL of the HTTP API, before /capabilities.","type":"string"},"maxBytes":{"default":1048576,"description":"The body limit of the remote surfaces, in bytes.","minimum":1,"type":"integer"},"mcp":{"properties":{"handshake":{"default":false,"description":"Check the initialize handshake of MCP revision 2025-11-25 through --mcp too.","type":"boolean"},"url":{"description":"The URL of the MCP server.","type":"string"}},"required":["url"],"title":"MCP (HTTP)","type":"object"},"mcpHeartbeatMs":{"default":15000,"description":"The default heartbeat interval of the MCP server, in milliseconds.","minimum":1,"type":"integer"},"mcpOauth":{"description":"The URL of the protected MCP fixture with OAuth discovery.","type":"string"},"mcpStdio":{"description":"The command that starts the MCP server through standard input and output.","type":"string"},"mcpStdioTextOnly":{"description":"The command that starts the MCP stdio server with textOnly enabled.","type":"string"},"mcpTextOnly":{"description":"The URL of an MCP server mounted with textOnly enabled.","type":"string"},"pollBuffer":{"description":"The number of occurrences that a poll lease keeps, from 1 to 97.","maximum":97,"minimum":1,"type":"integer"},"pollLease":{"properties":{"mcp":{"description":"The URL of an MCP server whose lease time is --poll-lease-ms.","type":"string"},"ms":{"description":"The lease time of the MCP server of --poll-lease-mcp, in milliseconds, shorter than the deadline.","minimum":1,"type":"integer"}},"required":["mcp","ms"],"title":"Poll lease","type":"object"},"stopServer":{"description":"The command that starts a fresh server for each server-stop check and stops gracefully on SIGTERM or SIGINT.","type":"string"},"webhook":{"properties":{"cert":{"description":"PEM certificate file for the local HTTPS receiver of the webhook tests.","type":"string"},"key":{"description":"PEM private key file for --webhook-cert.","type":"string"},"maxSubscriptions":{"description":"Maximum number of webhook subscriptions of one principal.","minimum":1,"type":"integer"},"maxTtlMs":{"default":3600000,"description":"Maximum lifetime of a webhook subscription in milliseconds.","minimum":1,"type":"integer"},"minTtlMs":{"description":"Minimum lifetime of a webhook subscription in milliseconds, shorter than the deadline.","minimum":1,"type":"integer"},"otherPrincipal":{"description":"Second principal for Authorization: Bearer <principal> in webhook limit checks.","type":"string"},"principal":{"description":"Principal for Authorization: Bearer <principal> in webhook delivery tests through --mcp.","type":"string"}},"required":["principal","cert","key"],"title":"Webhook","type":"object"},"webmcp":{"description":"The URL of a web page that serves the app target, run in Chromium through Playwright.","type":"string"}},"type":"object"},
);
export type ImplementationConformInput = typeof ImplementationConformInput.Type;

export const ImplementationConformOutput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "checks": Schema.Array(ConformanceCheck), "failed": Schema.Int.check(Schema.isGreaterThanOrEqualTo(0).annotate({ "expected": "a value greater than or equal to 0" })), "passed": Schema.Int.check(Schema.isGreaterThanOrEqualTo(0).annotate({ "expected": "a value greater than or equal to 0" })), "warnings": Schema.Int.check(Schema.isGreaterThanOrEqualTo(0).annotate({ "expected": "a value greater than or equal to 0" })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "properties":{"checks":{"items":{"$ref":"#/$defs/ConformanceCheck"},"type":"array"},"failed":{"minimum":0,"type":"integer"},"passed":{"minimum":0,"type":"integer"},"warnings":{"minimum":0,"type":"integer"}},"required":["passed","failed","warnings","checks"],"type":"object", $defs: { "ConformanceCheck": $def_ConformanceCheck } },
);
export type ImplementationConformOutput = typeof ImplementationConformOutput.Type;

export type CatalogFormatWriteInput = CatalogFormatPrintInput;
export const CatalogFormatWriteInput = CatalogFormatPrintInput;

export type CatalogTargetOutput = CatalogFormatPrintOutput;
export const CatalogTargetOutput = CatalogFormatPrintOutput;

export const catalogCapnpGenerate = {
  id: "catalog.capnp.generate",
  "description": "Write a Cap'n Proto schema, lockfile and optional bindings from a catalog.",
  "idempotent": true,
  "audience": ["cli"],
  input: CatalogCapnpGenerateInput,
  failures: [FailureGenerateFailed, FailureInvalidCatalog, FailureStaleFile, FailureUnreadableFile, FailureUnwritableFile],
} as const;

export const catalogCheck = {
  id: "catalog.check",
  "description": "Check that catalogs conform to the specification.",
  "readOnly": true,
  "idempotent": true,
  "audience": ["cli"],
  input: CatalogCheckInput,
  output: CatalogCheckOutput,
} as const;

export const catalogCodeGenerate = {
  id: "catalog.code.generate",
  "description": "Write declarations and types from a catalog for a core.",
  "idempotent": true,
  "audience": ["cli"],
  input: CatalogCodeGenerateInput,
  failures: [FailureGenerateFailed, FailureInvalidCatalog, FailureStaleFile, FailureUnreadableFile, FailureUnwritableFile],
} as const;

export const catalogFormatPrint = {
  id: "catalog.format.print",
  "description": "Print catalogs in canonical form.",
  "readOnly": true,
  "idempotent": true,
  "audience": ["cli"],
  input: CatalogFormatPrintInput,
  output: CatalogFormatPrintOutput,
  failures: [FailureUnreadableFile],
} as const;

export const catalogFormatWrite = {
  id: "catalog.format.write",
  "description": "Rewrite catalogs in canonical form.",
  "idempotent": true,
  "audience": ["cli"],
  input: CatalogFormatWriteInput,
  failures: [FailureUnreadableFile, FailureUnwritableFile],
} as const;

export const catalogProtoGenerate = {
  id: "catalog.proto.generate",
  "description": "Write a Protobuf3 pure-message schema, lockfile and optional nanopb .options file from a catalog.",
  "idempotent": true,
  "audience": ["cli"],
  input: CatalogProtoGenerateInput,
  failures: [FailureGenerateFailed, FailureInvalidCatalog, FailureStaleFile, FailureUnreadableFile, FailureUnwritableFile],
} as const;

export const catalogTarget = {
  id: "catalog.target",
  "description": "Print the catalog of one target.",
  "readOnly": true,
  "idempotent": true,
  "audience": ["cli"],
  input: CatalogTargetInput,
  output: CatalogTargetOutput,
  failures: [FailureInvalidCatalog, FailureUnknownTarget, FailureUnreadableFile],
} as const;

export const implementationConform = {
  id: "implementation.conform",
  "description": "Test a running implementation of the conformance fixture through its surfaces.",
  "readOnly": true,
  "audience": ["cli"],
  input: ImplementationConformInput,
  output: ImplementationConformOutput,
  failures: [FailureUnreadableFile],
} as const;

export const declarations = {
  capabilities: [catalogCapnpGenerate, catalogCheck, catalogCodeGenerate, catalogFormatPrint, catalogFormatWrite, catalogProtoGenerate, catalogTarget, implementationConform],
} as const;

export const application = {
  "title": "AcidCat",
  "description": "Check and format AcidCat catalogs, generate declarations and schemas, print the catalog of a target, and test implementations.",
  "targets": {
    "cli": {
      "surfaces": [
        "cli"
      ],
      "options": {
        "cli": {
          "aliases": {
            "check": {
              "arguments": [
                "catalog"
              ],
              "capability": "catalog.check"
            },
            "conform": {
              "capability": "implementation.conform"
            },
            "format": {
              "arguments": [
                "catalog"
              ],
              "capability": "catalog.format.print"
            },
            "format write": {
              "arguments": [
                "catalog"
              ],
              "capability": "catalog.format.write"
            },
            "generate blood": {
              "arguments": [
                "catalog"
              ],
              "capability": "catalog.code.generate",
              "input": {
                "core": "blood"
              }
            },
            "generate capnp": {
              "arguments": [
                "catalog"
              ],
              "capability": "catalog.capnp.generate"
            },
            "generate effect": {
              "arguments": [
                "catalog"
              ],
              "capability": "catalog.code.generate",
              "input": {
                "core": "effect"
              }
            },
            "generate go": {
              "arguments": [
                "catalog"
              ],
              "capability": "catalog.code.generate",
              "input": {
                "core": "go"
              }
            },
            "generate proto": {
              "arguments": [
                "catalog"
              ],
              "capability": "catalog.proto.generate"
            },
            "generate rust": {
              "arguments": [
                "catalog"
              ],
              "capability": "catalog.code.generate",
              "input": {
                "core": "rust"
              }
            },
            "generate ts": {
              "arguments": [
                "catalog"
              ],
              "capability": "catalog.code.generate",
              "input": {
                "core": "ts"
              }
            },
            "target": {
              "arguments": [
                "catalog",
                "target"
              ],
              "capability": "catalog.target"
            }
          },
          "flagCase": "any",
          "flagSets": {
            "implementation.conform": {
              "capnp": {
                "primary": "address"
              },
              "mcp": {
                "primary": "url"
              },
              "pollLease": {},
              "webhook": {}
            }
          }
        }
      }
    }
  }
} as const;
