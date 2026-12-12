import { withJsonSchema } from "@acid-cat/core-ts";
import type { StandardSchemaV1 } from "@acid-cat/core-ts";
import type { JsonObject } from "@acid-cat/spec-ts";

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

function withoutTag(value: unknown): unknown {
  if (!isJsonObject(value)) return value;
  const { _tag: _, ...data } = value;
  return data;
}

type Check<T> = (value: unknown, path: Path, issues: Issues) => value is T;

function standard<T>(check: Check<T>, jsonSchema: JsonObject) {
  const schema: StandardSchemaV1<T> = {
    "~standard": {
      version: 1,
      vendor: "acid-cat",
      validate: (value) => {
        const issues: Issues = [];
        return check(value, [], issues) ? { value } : { issues };
      },
    },
  };
  return withJsonSchema(schema, jsonSchema);
}

function failure<T>(check: Check<T>, jsonSchema: JsonObject) {
  const schema: StandardSchemaV1<T> = {
    "~standard": {
      version: 1,
      vendor: "acid-cat",
      validate: (value) => {
        const issues: Issues = [];
        const data = withoutTag(value);
        return check(data, [], issues) ? { value: data } : { issues };
      },
    },
  };
  return withJsonSchema(schema, jsonSchema);
}

const $def_Alert = {
  "enum": [
    "filter",
    "frost"
  ]
} as const;

const $def_Day = {
  "enum": [
    "mon",
    "tue",
    "wed",
    "thu",
    "fri",
    "sat",
    "sun"
  ]
} as const;

const $def_FanSpeed = {
  "enum": [
    "auto",
    "low",
    "medium",
    "high"
  ]
} as const;

const $def_Mode = {
  "enum": [
    "cool",
    "heat",
    "dry",
    "fan",
    "auto"
  ]
} as const;

const $def_Offline = {
  "properties": {
    "since": {
      "format": "date-time",
      "type": "string"
    }
  },
  "type": "object"
} as const;

const $def_Reading = {
  "properties": {
    "alerts": {
      "items": {
        "$ref": "#/$defs/Alert"
      },
      "type": "array"
    },
    "at": {
      "format": "date-time",
      "type": "string"
    },
    "celsius": {
      "type": "number"
    },
    "fan": {
      "$ref": "#/$defs/FanSpeed"
    },
    "mode": {
      "$ref": "#/$defs/Mode"
    },
    "note": {
      "type": [
        "string",
        "null"
      ]
    }
  },
  "required": [
    "at",
    "celsius",
    "mode",
    "fan",
    "alerts",
    "note"
  ],
  "type": "object"
} as const;

const $def_Schedule = {
  "properties": {
    "days": {
      "items": {
        "$ref": "#/$defs/Day"
      },
      "type": "array"
    },
    "hours": {
      "items": {
        "maximum": 23,
        "minimum": 0,
        "type": "integer"
      },
      "type": "array"
    }
  },
  "required": [
    "days",
    "hours"
  ],
  "type": "object"
} as const;

const $def_Status = {
  "properties": {
    "fan": {
      "$ref": "#/$defs/FanSpeed"
    },
    "mode": {
      "$ref": "#/$defs/Mode"
    },
    "power": {
      "type": "boolean"
    },
    "roomCelsius": {
      "type": "number"
    },
    "targetCelsius": {
      "type": "number"
    }
  },
  "required": [
    "power",
    "mode",
    "fan",
    "targetCelsius",
    "roomCelsius"
  ],
  "type": "object"
} as const;

export const $defs = {
  "Alert": $def_Alert,
  "Day": $def_Day,
  "FanSpeed": $def_FanSpeed,
  "Mode": $def_Mode,
  "Offline": $def_Offline,
  "Reading": $def_Reading,
  "Schedule": $def_Schedule,
  "Status": $def_Status,
} as const;

export type Alert = "filter" | "frost";
function checkAlert(value: unknown, path: Path, issues: Issues): value is Alert {
  const count = issues.length;
  if (!equalsOneOf(value, ["filter","frost"])) report(issues, path, "must be one of \"filter\", \"frost\"");
  return issues.length === count;
}
export const Alert = standard(checkAlert, { "$ref":"#/$defs/Alert", $defs: { "Alert": $def_Alert } });

export type Day = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
function checkDay(value: unknown, path: Path, issues: Issues): value is Day {
  const count = issues.length;
  if (!equalsOneOf(value, ["mon","tue","wed","thu","fri","sat","sun"])) report(issues, path, "must be one of \"mon\", \"tue\", \"wed\", \"thu\", \"fri\", \"sat\", \"sun\"");
  return issues.length === count;
}
export const Day = standard(checkDay, { "$ref":"#/$defs/Day", $defs: { "Day": $def_Day } });

export type FanSpeed = "auto" | "low" | "medium" | "high";
function checkFanSpeed(value: unknown, path: Path, issues: Issues): value is FanSpeed {
  const count = issues.length;
  if (!equalsOneOf(value, ["auto","low","medium","high"])) report(issues, path, "must be one of \"auto\", \"low\", \"medium\", \"high\"");
  return issues.length === count;
}
export const FanSpeed = standard(checkFanSpeed, { "$ref":"#/$defs/FanSpeed", $defs: { "FanSpeed": $def_FanSpeed } });

export type Mode = "cool" | "heat" | "dry" | "fan" | "auto";
function checkMode(value: unknown, path: Path, issues: Issues): value is Mode {
  const count = issues.length;
  if (!equalsOneOf(value, ["cool","heat","dry","fan","auto"])) report(issues, path, "must be one of \"cool\", \"heat\", \"dry\", \"fan\", \"auto\"");
  return issues.length === count;
}
export const Mode = standard(checkMode, { "$ref":"#/$defs/Mode", $defs: { "Mode": $def_Mode } });

export type Offline = { readonly "since"?: string };
function checkOffline(value: unknown, path: Path, issues: Issues): value is Offline {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (Object.hasOwn(value, "since")) {
      const value1 = value["since"];
      if (!(typeof value1 === "string")) report(issues, [...path, "since"], "must be a string");
    }
  }
  return issues.length === count;
}
export const Offline = standard(checkOffline, { "$ref":"#/$defs/Offline", $defs: { "Offline": $def_Offline } });

export type Reading = { readonly "alerts": ReadonlyArray<Alert>; readonly "at": string; readonly "celsius": number; readonly "fan": FanSpeed; readonly "mode": Mode; readonly "note": string | null };
function checkReading(value: unknown, path: Path, issues: Issues): value is Reading {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "at")) report(issues, path, "must have the property \"at\"");
    if (!Object.hasOwn(value, "celsius")) report(issues, path, "must have the property \"celsius\"");
    if (!Object.hasOwn(value, "mode")) report(issues, path, "must have the property \"mode\"");
    if (!Object.hasOwn(value, "fan")) report(issues, path, "must have the property \"fan\"");
    if (!Object.hasOwn(value, "alerts")) report(issues, path, "must have the property \"alerts\"");
    if (!Object.hasOwn(value, "note")) report(issues, path, "must have the property \"note\"");
    if (Object.hasOwn(value, "alerts")) {
      const value1 = value["alerts"];
      if (!Array.isArray(value1)) report(issues, [...path, "alerts"], "must be an array");
      if (Array.isArray(value1)) {
        for (const [index2, item3] of value1.entries()) {
          checkAlert(item3, [...path, "alerts", index2], issues);
        }
      }
    }
    if (Object.hasOwn(value, "at")) {
      const value4 = value["at"];
      if (!(typeof value4 === "string")) report(issues, [...path, "at"], "must be a string");
    }
    if (Object.hasOwn(value, "celsius")) {
      const value5 = value["celsius"];
      if (!Number.isFinite(value5)) report(issues, [...path, "celsius"], "must be a number");
    }
    if (Object.hasOwn(value, "fan")) {
      const value6 = value["fan"];
      checkFanSpeed(value6, [...path, "fan"], issues);
    }
    if (Object.hasOwn(value, "mode")) {
      const value7 = value["mode"];
      checkMode(value7, [...path, "mode"], issues);
    }
    if (Object.hasOwn(value, "note")) {
      const value8 = value["note"];
      if (!(typeof value8 === "string" || value8 === null)) report(issues, [...path, "note"], "must be a string or null");
    }
  }
  return issues.length === count;
}
export const Reading = standard(checkReading, { "$ref":"#/$defs/Reading", $defs: { "Alert": $def_Alert, "FanSpeed": $def_FanSpeed, "Mode": $def_Mode, "Reading": $def_Reading } });

export type Schedule = { readonly "days": ReadonlyArray<Day>; readonly "hours": ReadonlyArray<number> };
function checkSchedule(value: unknown, path: Path, issues: Issues): value is Schedule {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "days")) report(issues, path, "must have the property \"days\"");
    if (!Object.hasOwn(value, "hours")) report(issues, path, "must have the property \"hours\"");
    if (Object.hasOwn(value, "days")) {
      const value1 = value["days"];
      if (!Array.isArray(value1)) report(issues, [...path, "days"], "must be an array");
      if (Array.isArray(value1)) {
        for (const [index2, item3] of value1.entries()) {
          checkDay(item3, [...path, "days", index2], issues);
        }
      }
    }
    if (Object.hasOwn(value, "hours")) {
      const value4 = value["hours"];
      if (!Array.isArray(value4)) report(issues, [...path, "hours"], "must be an array");
      if (Array.isArray(value4)) {
        for (const [index5, item6] of value4.entries()) {
          if (!Number.isInteger(item6)) report(issues, [...path, "hours", index5], "must be an integer");
          if (typeof item6 === "number") {
            if (item6 < 0) report(issues, [...path, "hours", index5], "must be at least 0");
            if (item6 > 23) report(issues, [...path, "hours", index5], "must be at most 23");
          }
        }
      }
    }
  }
  return issues.length === count;
}
export const Schedule = standard(checkSchedule, { "$ref":"#/$defs/Schedule", $defs: { "Day": $def_Day, "Schedule": $def_Schedule } });

export type Status = { readonly "fan": FanSpeed; readonly "mode": Mode; readonly "power": boolean; readonly "roomCelsius": number; readonly "targetCelsius": number };
function checkStatus(value: unknown, path: Path, issues: Issues): value is Status {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "power")) report(issues, path, "must have the property \"power\"");
    if (!Object.hasOwn(value, "mode")) report(issues, path, "must have the property \"mode\"");
    if (!Object.hasOwn(value, "fan")) report(issues, path, "must have the property \"fan\"");
    if (!Object.hasOwn(value, "targetCelsius")) report(issues, path, "must have the property \"targetCelsius\"");
    if (!Object.hasOwn(value, "roomCelsius")) report(issues, path, "must have the property \"roomCelsius\"");
    if (Object.hasOwn(value, "fan")) {
      const value1 = value["fan"];
      checkFanSpeed(value1, [...path, "fan"], issues);
    }
    if (Object.hasOwn(value, "mode")) {
      const value2 = value["mode"];
      checkMode(value2, [...path, "mode"], issues);
    }
    if (Object.hasOwn(value, "power")) {
      const value3 = value["power"];
      if (!(typeof value3 === "boolean")) report(issues, [...path, "power"], "must be a boolean");
    }
    if (Object.hasOwn(value, "roomCelsius")) {
      const value4 = value["roomCelsius"];
      if (!Number.isFinite(value4)) report(issues, [...path, "roomCelsius"], "must be a number");
    }
    if (Object.hasOwn(value, "targetCelsius")) {
      const value5 = value["targetCelsius"];
      if (!Number.isFinite(value5)) report(issues, [...path, "targetCelsius"], "must be a number");
    }
  }
  return issues.length === count;
}
export const Status = standard(checkStatus, { "$ref":"#/$defs/Status", $defs: { "FanSpeed": $def_FanSpeed, "Mode": $def_Mode, "Status": $def_Status } });

export type AirconDiagnosticsAttachInput = { readonly "file": string };
function checkAirconDiagnosticsAttachInput(value: unknown, path: Path, issues: Issues): value is AirconDiagnosticsAttachInput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "file")) report(issues, path, "must have the property \"file\"");
    if (Object.hasOwn(value, "file")) {
      const value1 = value["file"];
      if (!(typeof value1 === "string")) report(issues, [...path, "file"], "must be a string");
      if (typeof value1 === "string") {
        if (Array.from(value1).length < 1) report(issues, [...path, "file"], "must have at least 1 characters");
        if (Array.from(value1).length > 128) report(issues, [...path, "file"], "must have at most 128 characters");
      }
    }
  }
  return issues.length === count;
}
export const AirconDiagnosticsAttachInput = standard(checkAirconDiagnosticsAttachInput, {"properties":{"file":{"format":"acidcat-attachment","maxLength":128,"minLength":1,"type":"string"}},"required":["file"],"type":"object"});

export type AirconDiagnosticsAttachOutput = { readonly "mediaType": string; readonly "name": string; readonly "sha256": string; readonly "size": number };
function checkAirconDiagnosticsAttachOutput(value: unknown, path: Path, issues: Issues): value is AirconDiagnosticsAttachOutput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "name")) report(issues, path, "must have the property \"name\"");
    if (!Object.hasOwn(value, "mediaType")) report(issues, path, "must have the property \"mediaType\"");
    if (!Object.hasOwn(value, "size")) report(issues, path, "must have the property \"size\"");
    if (!Object.hasOwn(value, "sha256")) report(issues, path, "must have the property \"sha256\"");
    if (Object.hasOwn(value, "mediaType")) {
      const value1 = value["mediaType"];
      if (!(typeof value1 === "string")) report(issues, [...path, "mediaType"], "must be a string");
    }
    if (Object.hasOwn(value, "name")) {
      const value2 = value["name"];
      if (!(typeof value2 === "string")) report(issues, [...path, "name"], "must be a string");
    }
    if (Object.hasOwn(value, "sha256")) {
      const value3 = value["sha256"];
      if (!(typeof value3 === "string")) report(issues, [...path, "sha256"], "must be a string");
    }
    if (Object.hasOwn(value, "size")) {
      const value4 = value["size"];
      if (!Number.isInteger(value4)) report(issues, [...path, "size"], "must be an integer");
      if (typeof value4 === "number") {
        if (value4 < 0) report(issues, [...path, "size"], "must be at least 0");
      }
    }
  }
  return issues.length === count;
}
export const AirconDiagnosticsAttachOutput = standard(checkAirconDiagnosticsAttachOutput, {"properties":{"mediaType":{"type":"string"},"name":{"type":"string"},"sha256":{"type":"string"},"size":{"minimum":0,"type":"integer"}},"required":["name","mediaType","size","sha256"],"type":"object"});

export type FailureAttachmentUnavailable = JsonObject;
function checkFailureAttachmentUnavailable(value: unknown, path: Path, issues: Issues): value is FailureAttachmentUnavailable {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  return issues.length === count;
}
export const FailureAttachmentUnavailable = failure(checkFailureAttachmentUnavailable, {"type":"object"});

export type FailureOffline = Offline;
function checkFailureOffline(value: unknown, path: Path, issues: Issues): value is FailureOffline {
  const count = issues.length;
  checkOffline(value, path, issues);
  return issues.length === count;
}
export const FailureOffline = failure(checkFailureOffline, { "$ref":"#/$defs/Offline", $defs: { "Offline": $def_Offline } });

export type AirconDiagnosticsCaptureOutput = { readonly "file": string };
function checkAirconDiagnosticsCaptureOutput(value: unknown, path: Path, issues: Issues): value is AirconDiagnosticsCaptureOutput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "file")) report(issues, path, "must have the property \"file\"");
    if (Object.hasOwn(value, "file")) {
      const value1 = value["file"];
      if (!(typeof value1 === "string")) report(issues, [...path, "file"], "must be a string");
      if (typeof value1 === "string") {
        if (Array.from(value1).length < 1) report(issues, [...path, "file"], "must have at least 1 characters");
        if (Array.from(value1).length > 128) report(issues, [...path, "file"], "must have at most 128 characters");
      }
    }
  }
  return issues.length === count;
}
export const AirconDiagnosticsCaptureOutput = standard(checkAirconDiagnosticsCaptureOutput, {"properties":{"file":{"format":"acidcat-attachment","maxLength":128,"minLength":1,"type":"string"}},"required":["file"],"type":"object"});

export type AirconFanSetInput = { readonly "speed": FanSpeed };
function checkAirconFanSetInput(value: unknown, path: Path, issues: Issues): value is AirconFanSetInput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "speed")) report(issues, path, "must have the property \"speed\"");
    if (Object.hasOwn(value, "speed")) {
      const value1 = value["speed"];
      checkFanSpeed(value1, [...path, "speed"], issues);
    }
  }
  return issues.length === count;
}
export const AirconFanSetInput = standard(checkAirconFanSetInput, { "properties":{"speed":{"$ref":"#/$defs/FanSpeed"}},"required":["speed"],"type":"object", $defs: { "FanSpeed": $def_FanSpeed } });

export type FailureUpToDate = { readonly "version": string };
function checkFailureUpToDate(value: unknown, path: Path, issues: Issues): value is FailureUpToDate {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "version")) report(issues, path, "must have the property \"version\"");
    if (Object.hasOwn(value, "version")) {
      const value1 = value["version"];
      if (!(typeof value1 === "string")) report(issues, [...path, "version"], "must be a string");
    }
  }
  return issues.length === count;
}
export const FailureUpToDate = failure(checkFailureUpToDate, {"properties":{"version":{"type":"string"}},"required":["version"],"type":"object"});

export type AirconMcpServeInput = { readonly "textOnly"?: boolean };
function checkAirconMcpServeInput(value: unknown, path: Path, issues: Issues): value is AirconMcpServeInput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (Object.hasOwn(value, "textOnly")) {
      const value1 = value["textOnly"];
      if (!(typeof value1 === "boolean")) report(issues, [...path, "textOnly"], "must be a boolean");
    }
  }
  return issues.length === count;
}
export const AirconMcpServeInput = standard(checkAirconMcpServeInput, {"properties":{"textOnly":{"type":"boolean"}},"type":"object"});

export type AirconModeSetInput = { readonly "mode": Mode };
function checkAirconModeSetInput(value: unknown, path: Path, issues: Issues): value is AirconModeSetInput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "mode")) report(issues, path, "must have the property \"mode\"");
    if (Object.hasOwn(value, "mode")) {
      const value1 = value["mode"];
      checkMode(value1, [...path, "mode"], issues);
    }
  }
  return issues.length === count;
}
export const AirconModeSetInput = standard(checkAirconModeSetInput, { "properties":{"mode":{"$ref":"#/$defs/Mode"}},"required":["mode"],"type":"object", $defs: { "Mode": $def_Mode } });

export type FailurePoweredOff = JsonObject;
function checkFailurePoweredOff(value: unknown, path: Path, issues: Issues): value is FailurePoweredOff {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  return issues.length === count;
}
export const FailurePoweredOff = failure(checkFailurePoweredOff, {"description":"The unit must be on before its mode can change.","type":"object"});

export type AirconPowerSetInput = { readonly "on": boolean };
function checkAirconPowerSetInput(value: unknown, path: Path, issues: Issues): value is AirconPowerSetInput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "on")) report(issues, path, "must have the property \"on\"");
    if (Object.hasOwn(value, "on")) {
      const value1 = value["on"];
      if (!(typeof value1 === "boolean")) report(issues, [...path, "on"], "must be a boolean");
    }
  }
  return issues.length === count;
}
export const AirconPowerSetInput = standard(checkAirconPowerSetInput, {"properties":{"on":{"type":"boolean","x-mcp-header":"On"}},"required":["on"],"type":"object"});

export type AirconReadingsListInput = { readonly "cursor"?: string; readonly "limit"?: number; readonly "where"?: ReadonlyArray<{ readonly "field": "alerts"; readonly "op": "=" | "!="; readonly "values": ReadonlyArray<Alert> } | { readonly "field": "at"; readonly "op": "=" | "!="; readonly "values": ReadonlyArray<string> } | { readonly "field": "celsius"; readonly "op": "=" | "!="; readonly "values": ReadonlyArray<number> } | { readonly "field": "fan"; readonly "op": "=" | "!="; readonly "values": ReadonlyArray<FanSpeed> } | { readonly "field": "mode"; readonly "op": "=" | "!="; readonly "values": ReadonlyArray<Mode> } | { readonly "field": "note"; readonly "op": "=" | "!="; readonly "values": ReadonlyArray<string | null> }> };
function checkAirconReadingsListInput(value: unknown, path: Path, issues: Issues): value is AirconReadingsListInput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (Object.hasOwn(value, "cursor")) {
      const value1 = value["cursor"];
      if (!(typeof value1 === "string")) report(issues, [...path, "cursor"], "must be a string");
      if (typeof value1 === "string") {
        if (!new RegExp("^[0-9]+$", "u").test(value1)) report(issues, [...path, "cursor"], "must match the pattern ^[0-9]+$");
      }
    }
    if (Object.hasOwn(value, "limit")) {
      const value2 = value["limit"];
      if (!Number.isInteger(value2)) report(issues, [...path, "limit"], "must be an integer");
      if (typeof value2 === "number") {
        if (value2 < 1) report(issues, [...path, "limit"], "must be at least 1");
        if (value2 > 10) report(issues, [...path, "limit"], "must be at most 10");
      }
    }
    if (Object.hasOwn(value, "where")) {
      const value3 = value["where"];
      if (!Array.isArray(value3)) report(issues, [...path, "where"], "must be an array");
      if (Array.isArray(value3)) {
        for (const [index4, item5] of value3.entries()) {
          let matched6 = 0;
          {
            const issues7: Issues = [];
            if (!isJsonObject(item5)) report(issues7, [...path, "where", index4], "must be an object");
            if (isJsonObject(item5)) {
              if (!Object.hasOwn(item5, "field")) report(issues7, [...path, "where", index4], "must have the property \"field\"");
              if (!Object.hasOwn(item5, "op")) report(issues7, [...path, "where", index4], "must have the property \"op\"");
              if (!Object.hasOwn(item5, "values")) report(issues7, [...path, "where", index4], "must have the property \"values\"");
              if (Object.hasOwn(item5, "field")) {
                const value8 = item5["field"];
                if (!equalsOneOf(value8, ["alerts"])) report(issues7, [...path, "where", index4, "field"], "must be \"alerts\"");
              }
              if (Object.hasOwn(item5, "op")) {
                const value9 = item5["op"];
                if (!equalsOneOf(value9, ["=","!="])) report(issues7, [...path, "where", index4, "op"], "must be one of \"=\", \"!=\"");
              }
              if (Object.hasOwn(item5, "values")) {
                const value10 = item5["values"];
                if (!Array.isArray(value10)) report(issues7, [...path, "where", index4, "values"], "must be an array");
                if (Array.isArray(value10)) {
                  if (value10.length < 1) report(issues7, [...path, "where", index4, "values"], "must have at least 1 items");
                  for (const [index11, item12] of value10.entries()) {
                    checkAlert(item12, [...path, "where", index4, "values", index11], issues7);
                  }
                }
              }
            }
            if (issues7.length === 0) matched6 += 1;
          }
          {
            const issues13: Issues = [];
            if (!isJsonObject(item5)) report(issues13, [...path, "where", index4], "must be an object");
            if (isJsonObject(item5)) {
              if (!Object.hasOwn(item5, "field")) report(issues13, [...path, "where", index4], "must have the property \"field\"");
              if (!Object.hasOwn(item5, "op")) report(issues13, [...path, "where", index4], "must have the property \"op\"");
              if (!Object.hasOwn(item5, "values")) report(issues13, [...path, "where", index4], "must have the property \"values\"");
              if (Object.hasOwn(item5, "field")) {
                const value14 = item5["field"];
                if (!equalsOneOf(value14, ["at"])) report(issues13, [...path, "where", index4, "field"], "must be \"at\"");
              }
              if (Object.hasOwn(item5, "op")) {
                const value15 = item5["op"];
                if (!equalsOneOf(value15, ["=","!="])) report(issues13, [...path, "where", index4, "op"], "must be one of \"=\", \"!=\"");
              }
              if (Object.hasOwn(item5, "values")) {
                const value16 = item5["values"];
                if (!Array.isArray(value16)) report(issues13, [...path, "where", index4, "values"], "must be an array");
                if (Array.isArray(value16)) {
                  if (value16.length < 1) report(issues13, [...path, "where", index4, "values"], "must have at least 1 items");
                  for (const [index17, item18] of value16.entries()) {
                    if (!(typeof item18 === "string")) report(issues13, [...path, "where", index4, "values", index17], "must be a string");
                  }
                }
              }
            }
            if (issues13.length === 0) matched6 += 1;
          }
          {
            const issues19: Issues = [];
            if (!isJsonObject(item5)) report(issues19, [...path, "where", index4], "must be an object");
            if (isJsonObject(item5)) {
              if (!Object.hasOwn(item5, "field")) report(issues19, [...path, "where", index4], "must have the property \"field\"");
              if (!Object.hasOwn(item5, "op")) report(issues19, [...path, "where", index4], "must have the property \"op\"");
              if (!Object.hasOwn(item5, "values")) report(issues19, [...path, "where", index4], "must have the property \"values\"");
              if (Object.hasOwn(item5, "field")) {
                const value20 = item5["field"];
                if (!equalsOneOf(value20, ["celsius"])) report(issues19, [...path, "where", index4, "field"], "must be \"celsius\"");
              }
              if (Object.hasOwn(item5, "op")) {
                const value21 = item5["op"];
                if (!equalsOneOf(value21, ["=","!="])) report(issues19, [...path, "where", index4, "op"], "must be one of \"=\", \"!=\"");
              }
              if (Object.hasOwn(item5, "values")) {
                const value22 = item5["values"];
                if (!Array.isArray(value22)) report(issues19, [...path, "where", index4, "values"], "must be an array");
                if (Array.isArray(value22)) {
                  if (value22.length < 1) report(issues19, [...path, "where", index4, "values"], "must have at least 1 items");
                  for (const [index23, item24] of value22.entries()) {
                    if (!Number.isFinite(item24)) report(issues19, [...path, "where", index4, "values", index23], "must be a number");
                  }
                }
              }
            }
            if (issues19.length === 0) matched6 += 1;
          }
          {
            const issues25: Issues = [];
            if (!isJsonObject(item5)) report(issues25, [...path, "where", index4], "must be an object");
            if (isJsonObject(item5)) {
              if (!Object.hasOwn(item5, "field")) report(issues25, [...path, "where", index4], "must have the property \"field\"");
              if (!Object.hasOwn(item5, "op")) report(issues25, [...path, "where", index4], "must have the property \"op\"");
              if (!Object.hasOwn(item5, "values")) report(issues25, [...path, "where", index4], "must have the property \"values\"");
              if (Object.hasOwn(item5, "field")) {
                const value26 = item5["field"];
                if (!equalsOneOf(value26, ["fan"])) report(issues25, [...path, "where", index4, "field"], "must be \"fan\"");
              }
              if (Object.hasOwn(item5, "op")) {
                const value27 = item5["op"];
                if (!equalsOneOf(value27, ["=","!="])) report(issues25, [...path, "where", index4, "op"], "must be one of \"=\", \"!=\"");
              }
              if (Object.hasOwn(item5, "values")) {
                const value28 = item5["values"];
                if (!Array.isArray(value28)) report(issues25, [...path, "where", index4, "values"], "must be an array");
                if (Array.isArray(value28)) {
                  if (value28.length < 1) report(issues25, [...path, "where", index4, "values"], "must have at least 1 items");
                  for (const [index29, item30] of value28.entries()) {
                    checkFanSpeed(item30, [...path, "where", index4, "values", index29], issues25);
                  }
                }
              }
            }
            if (issues25.length === 0) matched6 += 1;
          }
          {
            const issues31: Issues = [];
            if (!isJsonObject(item5)) report(issues31, [...path, "where", index4], "must be an object");
            if (isJsonObject(item5)) {
              if (!Object.hasOwn(item5, "field")) report(issues31, [...path, "where", index4], "must have the property \"field\"");
              if (!Object.hasOwn(item5, "op")) report(issues31, [...path, "where", index4], "must have the property \"op\"");
              if (!Object.hasOwn(item5, "values")) report(issues31, [...path, "where", index4], "must have the property \"values\"");
              if (Object.hasOwn(item5, "field")) {
                const value32 = item5["field"];
                if (!equalsOneOf(value32, ["mode"])) report(issues31, [...path, "where", index4, "field"], "must be \"mode\"");
              }
              if (Object.hasOwn(item5, "op")) {
                const value33 = item5["op"];
                if (!equalsOneOf(value33, ["=","!="])) report(issues31, [...path, "where", index4, "op"], "must be one of \"=\", \"!=\"");
              }
              if (Object.hasOwn(item5, "values")) {
                const value34 = item5["values"];
                if (!Array.isArray(value34)) report(issues31, [...path, "where", index4, "values"], "must be an array");
                if (Array.isArray(value34)) {
                  if (value34.length < 1) report(issues31, [...path, "where", index4, "values"], "must have at least 1 items");
                  for (const [index35, item36] of value34.entries()) {
                    checkMode(item36, [...path, "where", index4, "values", index35], issues31);
                  }
                }
              }
            }
            if (issues31.length === 0) matched6 += 1;
          }
          {
            const issues37: Issues = [];
            if (!isJsonObject(item5)) report(issues37, [...path, "where", index4], "must be an object");
            if (isJsonObject(item5)) {
              if (!Object.hasOwn(item5, "field")) report(issues37, [...path, "where", index4], "must have the property \"field\"");
              if (!Object.hasOwn(item5, "op")) report(issues37, [...path, "where", index4], "must have the property \"op\"");
              if (!Object.hasOwn(item5, "values")) report(issues37, [...path, "where", index4], "must have the property \"values\"");
              if (Object.hasOwn(item5, "field")) {
                const value38 = item5["field"];
                if (!equalsOneOf(value38, ["note"])) report(issues37, [...path, "where", index4, "field"], "must be \"note\"");
              }
              if (Object.hasOwn(item5, "op")) {
                const value39 = item5["op"];
                if (!equalsOneOf(value39, ["=","!="])) report(issues37, [...path, "where", index4, "op"], "must be one of \"=\", \"!=\"");
              }
              if (Object.hasOwn(item5, "values")) {
                const value40 = item5["values"];
                if (!Array.isArray(value40)) report(issues37, [...path, "where", index4, "values"], "must be an array");
                if (Array.isArray(value40)) {
                  if (value40.length < 1) report(issues37, [...path, "where", index4, "values"], "must have at least 1 items");
                  for (const [index41, item42] of value40.entries()) {
                    if (!(typeof item42 === "string" || item42 === null)) report(issues37, [...path, "where", index4, "values", index41], "must be a string or null");
                  }
                }
              }
            }
            if (issues37.length === 0) matched6 += 1;
          }
          if (matched6 === 0) report(issues, [...path, "where", index4], "must match at least one schema of anyOf");
        }
      }
    }
  }
  return issues.length === count;
}
export const AirconReadingsListInput = standard(checkAirconReadingsListInput, { "properties":{"cursor":{"pattern":"^[0-9]+$","type":"string"},"limit":{"maximum":10,"minimum":1,"type":"integer"},"where":{"description":"Each filter keeps the items whose field is or contains one of the values (op =), or none of the values (op !=).","items":{"anyOf":[{"properties":{"field":{"const":"alerts"},"op":{"enum":["=","!="]},"values":{"items":{"$ref":"#/$defs/Alert"},"minItems":1,"type":"array"}},"required":["field","op","values"],"type":"object"},{"properties":{"field":{"const":"at"},"op":{"enum":["=","!="]},"values":{"items":{"format":"date-time","type":"string"},"minItems":1,"type":"array"}},"required":["field","op","values"],"type":"object"},{"properties":{"field":{"const":"celsius"},"op":{"enum":["=","!="]},"values":{"items":{"type":"number"},"minItems":1,"type":"array"}},"required":["field","op","values"],"type":"object"},{"properties":{"field":{"const":"fan"},"op":{"enum":["=","!="]},"values":{"items":{"$ref":"#/$defs/FanSpeed"},"minItems":1,"type":"array"}},"required":["field","op","values"],"type":"object"},{"properties":{"field":{"const":"mode"},"op":{"enum":["=","!="]},"values":{"items":{"$ref":"#/$defs/Mode"},"minItems":1,"type":"array"}},"required":["field","op","values"],"type":"object"},{"properties":{"field":{"const":"note"},"op":{"enum":["=","!="]},"values":{"items":{"type":["string","null"]},"minItems":1,"type":"array"}},"required":["field","op","values"],"type":"object"}]},"type":"array"}},"type":"object", $defs: { "Alert": $def_Alert, "FanSpeed": $def_FanSpeed, "Mode": $def_Mode } });

export type AirconReadingsListOutput = { readonly "items": ReadonlyArray<Reading>; readonly "nextCursor": string | null };
function checkAirconReadingsListOutput(value: unknown, path: Path, issues: Issues): value is AirconReadingsListOutput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "items")) report(issues, path, "must have the property \"items\"");
    if (!Object.hasOwn(value, "nextCursor")) report(issues, path, "must have the property \"nextCursor\"");
    if (Object.hasOwn(value, "items")) {
      const value1 = value["items"];
      if (!Array.isArray(value1)) report(issues, [...path, "items"], "must be an array");
      if (Array.isArray(value1)) {
        if (value1.length > 10) report(issues, [...path, "items"], "must have at most 10 items");
        for (const [index2, item3] of value1.entries()) {
          checkReading(item3, [...path, "items", index2], issues);
        }
      }
    }
    if (Object.hasOwn(value, "nextCursor")) {
      const value4 = value["nextCursor"];
      if (!(typeof value4 === "string" || value4 === null)) report(issues, [...path, "nextCursor"], "must be a string or null");
    }
  }
  return issues.length === count;
}
export const AirconReadingsListOutput = standard(checkAirconReadingsListOutput, { "properties":{"items":{"items":{"$ref":"#/$defs/Reading"},"maxItems":10,"type":"array"},"nextCursor":{"type":["string","null"]}},"required":["items","nextCursor"],"type":"object", $defs: { "Alert": $def_Alert, "FanSpeed": $def_FanSpeed, "Mode": $def_Mode, "Reading": $def_Reading } });

export type AirconScheduleSetInput = { readonly "days": ReadonlyArray<Day>; readonly "hours"?: ReadonlyArray<number> };
function checkAirconScheduleSetInput(value: unknown, path: Path, issues: Issues): value is AirconScheduleSetInput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "days")) report(issues, path, "must have the property \"days\"");
    if (Object.hasOwn(value, "days")) {
      const value1 = value["days"];
      if (!Array.isArray(value1)) report(issues, [...path, "days"], "must be an array");
      if (Array.isArray(value1)) {
        for (const [index2, item3] of value1.entries()) {
          checkDay(item3, [...path, "days", index2], issues);
        }
      }
    }
    if (Object.hasOwn(value, "hours")) {
      const value4 = value["hours"];
      if (!Array.isArray(value4)) report(issues, [...path, "hours"], "must be an array");
      if (Array.isArray(value4)) {
        for (const [index5, item6] of value4.entries()) {
          if (!Number.isInteger(item6)) report(issues, [...path, "hours", index5], "must be an integer");
          if (typeof item6 === "number") {
            if (item6 < 0) report(issues, [...path, "hours", index5], "must be at least 0");
            if (item6 > 23) report(issues, [...path, "hours", index5], "must be at most 23");
          }
        }
      }
    }
  }
  return issues.length === count;
}
export const AirconScheduleSetInput = standard(checkAirconScheduleSetInput, { "properties":{"days":{"items":{"$ref":"#/$defs/Day"},"type":"array"},"hours":{"items":{"maximum":23,"minimum":0,"type":"integer"},"type":"array"}},"required":["days"],"type":"object", $defs: { "Day": $def_Day } });

export type AirconServerRunInput = { readonly "capnp"?: number; readonly "port"?: number };
function checkAirconServerRunInput(value: unknown, path: Path, issues: Issues): value is AirconServerRunInput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (Object.hasOwn(value, "capnp")) {
      const value1 = value["capnp"];
      if (!Number.isInteger(value1)) report(issues, [...path, "capnp"], "must be an integer");
      if (typeof value1 === "number") {
        if (value1 < 0) report(issues, [...path, "capnp"], "must be at least 0");
        if (value1 > 65535) report(issues, [...path, "capnp"], "must be at most 65535");
      }
    }
    if (Object.hasOwn(value, "port")) {
      const value2 = value["port"];
      if (!Number.isInteger(value2)) report(issues, [...path, "port"], "must be an integer");
      if (typeof value2 === "number") {
        if (value2 < 0) report(issues, [...path, "port"], "must be at least 0");
        if (value2 > 65535) report(issues, [...path, "port"], "must be at most 65535");
      }
    }
  }
  return issues.length === count;
}
export const AirconServerRunInput = standard(checkAirconServerRunInput, {"properties":{"capnp":{"maximum":65535,"minimum":0,"type":"integer"},"port":{"maximum":65535,"minimum":0,"type":"integer"}},"type":"object"});

export type AirconStatusExportInput = { readonly "path": string };
function checkAirconStatusExportInput(value: unknown, path: Path, issues: Issues): value is AirconStatusExportInput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "path")) report(issues, path, "must have the property \"path\"");
    if (Object.hasOwn(value, "path")) {
      const value1 = value["path"];
      if (!(typeof value1 === "string")) report(issues, [...path, "path"], "must be a string");
    }
  }
  return issues.length === count;
}
export const AirconStatusExportInput = standard(checkAirconStatusExportInput, {"properties":{"path":{"type":"string"}},"required":["path"],"type":"object"});

export type FailureWriteFailed = JsonObject;
function checkFailureWriteFailed(value: unknown, path: Path, issues: Issues): value is FailureWriteFailed {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  return issues.length === count;
}
export const FailureWriteFailed = failure(checkFailureWriteFailed, {"type":"object"});

export type AirconStatusReportOutput = string;
function checkAirconStatusReportOutput(value: unknown, path: Path, issues: Issues): value is AirconStatusReportOutput {
  const count = issues.length;
  if (!(typeof value === "string")) report(issues, path, "must be a string");
  return issues.length === count;
}
export const AirconStatusReportOutput = standard(checkAirconStatusReportOutput, {"contentMediaType":"text/plain","type":"string"});

export type AirconStatusRestoreInput = { readonly "status": Status };
function checkAirconStatusRestoreInput(value: unknown, path: Path, issues: Issues): value is AirconStatusRestoreInput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "status")) report(issues, path, "must have the property \"status\"");
    if (Object.hasOwn(value, "status")) {
      const value1 = value["status"];
      checkStatus(value1, [...path, "status"], issues);
    }
  }
  return issues.length === count;
}
export const AirconStatusRestoreInput = standard(checkAirconStatusRestoreInput, { "properties":{"status":{"$ref":"#/$defs/Status"}},"required":["status"],"type":"object", $defs: { "FanSpeed": $def_FanSpeed, "Mode": $def_Mode, "Status": $def_Status } });

export type AirconTemperatureSetInput = { readonly "celsius": number };
function checkAirconTemperatureSetInput(value: unknown, path: Path, issues: Issues): value is AirconTemperatureSetInput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  if (isJsonObject(value)) {
    if (!Object.hasOwn(value, "celsius")) report(issues, path, "must have the property \"celsius\"");
    if (Object.hasOwn(value, "celsius")) {
      const value1 = value["celsius"];
      if (!Number.isFinite(value1)) report(issues, [...path, "celsius"], "must be a number");
      if (typeof value1 === "number") {
        if (value1 < 16) report(issues, [...path, "celsius"], "must be at least 16");
        if (value1 > 31) report(issues, [...path, "celsius"], "must be at most 31");
      }
    }
  }
  return issues.length === count;
}
export const AirconTemperatureSetInput = standard(checkAirconTemperatureSetInput, {"properties":{"celsius":{"maximum":31,"minimum":16,"type":"number"}},"required":["celsius"],"type":"object"});

export type AirconStatusChangedInput = JsonObject;
function checkAirconStatusChangedInput(value: unknown, path: Path, issues: Issues): value is AirconStatusChangedInput {
  const count = issues.length;
  if (!isJsonObject(value)) report(issues, path, "must be an object");
  return issues.length === count;
}
export const AirconStatusChangedInput = standard(checkAirconStatusChangedInput, {"properties":{},"type":"object"});

export const airconDiagnosticsAttach = {
  id: "aircon.diagnostics.attach",
  "description": "Attach a binary diagnostic bundle to the unit and return its metadata.",
  "access": "public",
  "audience": ["app","cli","mcp","api"],
  input: AirconDiagnosticsAttachInput,
  output: AirconDiagnosticsAttachOutput,
  failures: { "AttachmentUnavailable": FailureAttachmentUnavailable, "Offline": FailureOffline },
} as const;

export const airconDiagnosticsCapture = {
  id: "aircon.diagnostics.capture",
  "description": "Capture a diagnostic snapshot as a retained attachment and return its handle.",
  "access": "public",
  "readOnly": true,
  "audience": ["app","cli","mcp","api"],
  output: AirconDiagnosticsCaptureOutput,
  failures: { "Offline": FailureOffline },
} as const;

export const airconFanSet = {
  id: "aircon.fan.set",
  "description": "Set the fan speed.",
  "access": "public",
  "destructive": true,
  "idempotent": true,
  "audience": ["app","cli","mcp","api"],
  input: AirconFanSetInput,
  failures: { "Offline": FailureOffline },
} as const;

export const airconFirmwareUpdate = {
  id: "aircon.firmware.update",
  "description": "Install the latest firmware. The unit restarts and is offline for about a minute.",
  "access": "public",
  "audience": ["app"],
  failures: { "Offline": FailureOffline, "UpToDate": FailureUpToDate },
} as const;

export const airconMcpServe = {
  id: "aircon.mcp.serve",
  "description": "Serve the unit to one agent through standard input and output.",
  "access": "public",
  "audience": ["cli"],
  input: AirconMcpServeInput,
} as const;

export const airconModeSet = {
  id: "aircon.mode.set",
  "description": "Choose how the unit runs.",
  "access": "public",
  "destructive": true,
  "idempotent": true,
  "audience": ["app","cli","mcp","api"],
  input: AirconModeSetInput,
  failures: { "Offline": FailureOffline, "PoweredOff": FailurePoweredOff },
} as const;

export const airconPowerSet = {
  id: "aircon.power.set",
  "description": "Turn the unit on or off.",
  "access": "public",
  "destructive": true,
  "idempotent": true,
  "audience": ["app","taskbar","cli","mcp","api"],
  input: AirconPowerSetInput,
  failures: { "Offline": FailureOffline },
} as const;

export const airconReadingsList = {
  id: "aircon.readings.list",
  "description": "List the readings of the unit, one each hour of the last day, the oldest first.",
  "access": "public",
  "readOnly": true,
  "audience": ["app","cli","mcp","api"],
  input: AirconReadingsListInput,
  output: AirconReadingsListOutput,
} as const;

export const airconScheduleSet = {
  id: "aircon.schedule.set",
  "description": "Turn the unit on at each given hour, on each given day. The default hour is 7.",
  "access": "admin",
  "destructive": true,
  "idempotent": true,
  "audience": ["app","cli","mcp","api"],
  input: AirconScheduleSetInput,
  output: Schedule,
  failures: { "Offline": FailureOffline },
} as const;

export const airconServerRun = {
  id: "aircon.server.run",
  "description": "Serve the unit to the command lines of other machines, until the program stops.",
  "access": "public",
  "audience": ["cli"],
  input: AirconServerRunInput,
} as const;

export const airconStatusExport = {
  id: "aircon.status.export",
  "description": "Write the status to a JSON file. A cancelled call can still write the file.",
  "access": "public",
  "audience": ["cli"],
  input: AirconStatusExportInput,
  failures: { "Offline": FailureOffline, "WriteFailed": FailureWriteFailed },
} as const;

export const airconStatusGet = {
  id: "aircon.status.get",
  "description": "Read the unit's power, mode, fan speed, target temperature and room temperature.",
  "access": "public",
  "readOnly": true,
  "audience": ["app","taskbar","cli","mcp","api"],
  output: Status,
  state: { schema: Status },
  failures: { "Offline": FailureOffline },
} as const;

export const airconStatusReport = {
  id: "aircon.status.report",
  "description": "Give the status as plain text, one setting on each line.",
  "access": "public",
  "readOnly": true,
  "audience": ["cli","api"],
  output: AirconStatusReportOutput,
  failures: { "Offline": FailureOffline },
} as const;

export const airconStatusRestore = {
  id: "aircon.status.restore",
  "description": "Set the power, mode, fan speed and target temperature from a status, such as the value of aircon.status.get.",
  "access": "public",
  "destructive": true,
  "idempotent": true,
  "audience": ["cli","api"],
  input: AirconStatusRestoreInput,
  failures: { "Offline": FailureOffline },
} as const;

export const airconTemperatureSet = {
  id: "aircon.temperature.set",
  "description": "Set the target temperature in degrees Celsius.",
  "access": "public",
  "destructive": true,
  "idempotent": true,
  "audience": ["app","cli","mcp","api"],
  input: AirconTemperatureSetInput,
  failures: { "Offline": FailureOffline },
} as const;

export const airconStatusChanged = {
  id: "aircon.status.changed",
  "description": "The status of the unit changed.",
  "access": "admin",
  "audience": ["app","taskbar","cli","mcp","api"],
  input: AirconStatusChangedInput,
  payload: Status,
} as const;

export const declarations = {
  capabilities: [airconDiagnosticsAttach, airconDiagnosticsCapture, airconFanSet, airconFirmwareUpdate, airconMcpServe, airconModeSet, airconPowerSet, airconReadingsList, airconScheduleSet, airconServerRun, airconStatusExport, airconStatusGet, airconStatusReport, airconStatusRestore, airconTemperatureSet],
  events: [airconStatusChanged],
} as const;

export const application = {
  "title": "Living-room air conditioner",
  "description": "Control and monitor one split-unit air conditioner on the home network.",
  "targets": {
    "api": {
      "surfaces": [
        "http",
        "capnp"
      ],
      "description": "Home-automation systems and scripts."
    },
    "app": {
      "surfaces": [
        "typescript",
        "rust",
        "go",
        "webmcp",
        "acme:swift",
        "acme:kotlin"
      ],
      "description": "The phone, desktop and web apps that people use."
    },
    "cli": {
      "surfaces": [
        "cli"
      ],
      "options": {
        "cli": {
          "aliases": {
            "--off": {
              "capability": "aircon.power.set",
              "input": {
                "on": false
              }
            },
            "--on": {
              "capability": "aircon.power.set",
              "input": {
                "on": true
              }
            },
            "aircon power": {
              "capability": "aircon.power.set"
            },
            "export": {
              "arguments": [
                "path"
              ],
              "capability": "aircon.status.export"
            },
            "export report": {
              "capability": "aircon.status.report"
            },
            "fan": {
              "capability": "aircon.fan.set"
            },
            "fan auto": {
              "capability": "aircon.fan.set",
              "input": {
                "speed": "auto"
              }
            },
            "fan high": {
              "capability": "aircon.fan.set",
              "input": {
                "speed": "high"
              }
            },
            "follow": {
              "event": "aircon.status.changed"
            },
            "mcp": {
              "capability": "aircon.mcp.serve"
            },
            "readings": {
              "capability": "aircon.readings.list"
            },
            "report": {
              "capability": "aircon.status.report"
            },
            "restore": {
              "capability": "aircon.status.restore"
            },
            "serve": {
              "capability": "aircon.server.run"
            },
            "status": {
              "capability": "aircon.status.get"
            }
          },
          "default": "status"
        }
      }
    },
    "mcp": {
      "surfaces": [
        "mcp"
      ],
      "description": "Agents, through an MCP server.",
      "options": {
        "mcp": {
          "skills": [
            "aircon"
          ]
        }
      }
    },
    "taskbar": {
      "surfaces": [
        "typescript"
      ],
      "description": "A desktop taskbar widget showing the status and a power toggle."
    }
  },
  "scopes": [
    "admin"
  ]
} as const;

export type Scopes<Context> = { readonly [Name in typeof application.scopes[number]]: (context: Context) => import("@acid-cat/spec-ts").CallFailure | undefined };
