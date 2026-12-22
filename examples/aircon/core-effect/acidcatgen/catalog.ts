import * as app from "@acid-cat/core-effect/App";
import * as Schema from "effect/Schema";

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
export const Alert = app.withJsonSchema(
  Schema.Literals(["filter", "frost"]).annotate({ "identifier": "Alert" }),
  { "$ref":"#/$defs/Alert", $defs: { "Alert": $def_Alert } },
);

export type Day = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export const Day = app.withJsonSchema(
  Schema.Literals(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]).annotate({ "identifier": "Day" }),
  { "$ref":"#/$defs/Day", $defs: { "Day": $def_Day } },
);

export type FanSpeed = "auto" | "low" | "medium" | "high";
export const FanSpeed = app.withJsonSchema(
  Schema.Literals(["auto", "low", "medium", "high"]).annotate({ "identifier": "FanSpeed" }),
  { "$ref":"#/$defs/FanSpeed", $defs: { "FanSpeed": $def_FanSpeed } },
);

export type Mode = "cool" | "heat" | "dry" | "fan" | "auto";
export const Mode = app.withJsonSchema(
  Schema.Literals(["cool", "heat", "dry", "fan", "auto"]).annotate({ "identifier": "Mode" }),
  { "$ref":"#/$defs/Mode", $defs: { "Mode": $def_Mode } },
);

export type Offline = { readonly "since"?: string } & { readonly [x: string]: Schema.Json };
export const Offline = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "since": Schema.optionalKey(Schema.String.annotate({ "format": "date-time" })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "identifier": "Offline" }),
  { "$ref":"#/$defs/Offline", $defs: { "Offline": $def_Offline } },
);

export type Reading = { readonly "alerts": globalThis.ReadonlyArray<Alert>, readonly "at": string, readonly "celsius": number, readonly "fan": FanSpeed, readonly "mode": Mode, readonly "note": string | null } & { readonly [x: string]: Schema.Json };
export const Reading = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "alerts": Schema.Array(Alert), "at": Schema.String.annotate({ "format": "date-time" }), "celsius": Schema.Finite, "fan": FanSpeed, "mode": Mode, "note": Schema.Union([Schema.String, Schema.Null]) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "identifier": "Reading" }),
  { "$ref":"#/$defs/Reading", $defs: { "Alert": $def_Alert, "FanSpeed": $def_FanSpeed, "Mode": $def_Mode, "Reading": $def_Reading } },
);

export type Schedule = { readonly "days": globalThis.ReadonlyArray<Day>, readonly "hours": globalThis.ReadonlyArray<number> } & { readonly [x: string]: Schema.Json };
export const Schedule = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "days": Schema.Array(Day), "hours": Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0).annotate({ "expected": "a value greater than or equal to 0" })).check(Schema.isLessThanOrEqualTo(23).annotate({ "expected": "a value less than or equal to 23" }))) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "identifier": "Schedule" }),
  { "$ref":"#/$defs/Schedule", $defs: { "Day": $def_Day, "Schedule": $def_Schedule } },
);

export type Status = { readonly "fan": FanSpeed, readonly "mode": Mode, readonly "power": boolean, readonly "roomCelsius": number, readonly "targetCelsius": number } & { readonly [x: string]: Schema.Json };
export const Status = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "fan": FanSpeed, "mode": Mode, "power": Schema.Boolean, "roomCelsius": Schema.Finite, "targetCelsius": Schema.Finite }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "identifier": "Status" }),
  { "$ref":"#/$defs/Status", $defs: { "FanSpeed": $def_FanSpeed, "Mode": $def_Mode, "Status": $def_Status } },
);

const $member0 = Schema.Literals(["=", "!="]);

export const AirconDiagnosticsAttachInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "file": Schema.String.annotate({ "format": "acidcat-attachment" }).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })).check(Schema.isMaxCodePoints(128).annotate({ "expected": "a string with at most 128 code points" })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"file":{"format":"acidcat-attachment","maxLength":128,"minLength":1,"type":"string"}},"required":["file"],"type":"object"},
);
export type AirconDiagnosticsAttachInput = typeof AirconDiagnosticsAttachInput.Type;

export const AirconDiagnosticsAttachOutput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "mediaType": Schema.String, "name": Schema.String, "sha256": Schema.String, "size": Schema.Int.check(Schema.isGreaterThanOrEqualTo(0).annotate({ "expected": "a value greater than or equal to 0" })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"mediaType":{"type":"string"},"name":{"type":"string"},"sha256":{"type":"string"},"size":{"minimum":0,"type":"integer"}},"required":["name","mediaType","size","sha256"],"type":"object"},
);
export type AirconDiagnosticsAttachOutput = typeof AirconDiagnosticsAttachOutput.Type;

export const FailureAttachmentUnavailable = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "_tag": Schema.tag("AttachmentUnavailable") }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"type":"object"},
);
export type FailureAttachmentUnavailable = typeof FailureAttachmentUnavailable.Type;

export const FailureOffline = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "since": Schema.optionalKey(Schema.String.annotate({ "format": "date-time" })), "_tag": Schema.tag("Offline") }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "$ref":"#/$defs/Offline", $defs: { "Offline": $def_Offline } },
);
export type FailureOffline = typeof FailureOffline.Type;

export const AirconFanSetInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "speed": FanSpeed }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "properties":{"speed":{"$ref":"#/$defs/FanSpeed"}},"required":["speed"],"type":"object", $defs: { "FanSpeed": $def_FanSpeed } },
);
export type AirconFanSetInput = typeof AirconFanSetInput.Type;

export const FailureUpToDate = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "version": Schema.String, "_tag": Schema.tag("UpToDate") }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"version":{"type":"string"}},"required":["version"],"type":"object"},
);
export type FailureUpToDate = typeof FailureUpToDate.Type;

export const AirconMcpServeInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "textOnly": Schema.optionalKey(Schema.Boolean) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"textOnly":{"type":"boolean"}},"type":"object"},
);
export type AirconMcpServeInput = typeof AirconMcpServeInput.Type;

export const AirconModeSetInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "mode": Mode }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "properties":{"mode":{"$ref":"#/$defs/Mode"}},"required":["mode"],"type":"object", $defs: { "Mode": $def_Mode } },
);
export type AirconModeSetInput = typeof AirconModeSetInput.Type;

export const FailurePoweredOff = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "_tag": Schema.tag("PoweredOff") }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "description": "The unit must be on before its mode can change." }),
  {"description":"The unit must be on before its mode can change.","type":"object"},
);
export type FailurePoweredOff = typeof FailurePoweredOff.Type;

export const AirconPowerSetInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "on": Schema.Boolean }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"on":{"type":"boolean","x-mcp-header":"On"}},"required":["on"],"type":"object"},
);
export type AirconPowerSetInput = typeof AirconPowerSetInput.Type;

export const AirconReadingsListInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "cursor": Schema.optionalKey(Schema.String.check(Schema.isPattern(new globalThis.RegExp("^[0-9]+$", "u")).annotate({ "expected": "a string matching the RegExp ^[0-9]+$" }))), "limit": Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1).annotate({ "expected": "a value greater than or equal to 1" })).check(Schema.isLessThanOrEqualTo(10).annotate({ "expected": "a value less than or equal to 10" }))), "where": Schema.optionalKey(Schema.Array(Schema.Union([Schema.StructWithRest(Schema.Struct({ "field": Schema.Literal("alerts"), "op": $member0, "values": Schema.Array(Alert).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]), Schema.StructWithRest(Schema.Struct({ "field": Schema.Literal("at"), "op": $member0, "values": Schema.Array(Schema.String.annotate({ "format": "date-time" })).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]), Schema.StructWithRest(Schema.Struct({ "field": Schema.Literal("celsius"), "op": $member0, "values": Schema.Array(Schema.Finite).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]), Schema.StructWithRest(Schema.Struct({ "field": Schema.Literal("fan"), "op": $member0, "values": Schema.Array(FanSpeed).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]), Schema.StructWithRest(Schema.Struct({ "field": Schema.Literal("mode"), "op": $member0, "values": Schema.Array(Mode).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]), Schema.StructWithRest(Schema.Struct({ "field": Schema.Literal("note"), "op": $member0, "values": Schema.Array(Schema.Union([Schema.String, Schema.Null])).check(Schema.isMinLength(1).annotate({ "expected": "a value with a length of at least 1" })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))])])).annotate({ "description": "Each filter keeps the items whose field is or contains one of the values (op =), or none of the values (op !=)." })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "properties":{"cursor":{"pattern":"^[0-9]+$","type":"string"},"limit":{"maximum":10,"minimum":1,"type":"integer"},"where":{"description":"Each filter keeps the items whose field is or contains one of the values (op =), or none of the values (op !=).","items":{"anyOf":[{"properties":{"field":{"const":"alerts"},"op":{"enum":["=","!="]},"values":{"items":{"$ref":"#/$defs/Alert"},"minItems":1,"type":"array"}},"required":["field","op","values"],"type":"object"},{"properties":{"field":{"const":"at"},"op":{"enum":["=","!="]},"values":{"items":{"format":"date-time","type":"string"},"minItems":1,"type":"array"}},"required":["field","op","values"],"type":"object"},{"properties":{"field":{"const":"celsius"},"op":{"enum":["=","!="]},"values":{"items":{"type":"number"},"minItems":1,"type":"array"}},"required":["field","op","values"],"type":"object"},{"properties":{"field":{"const":"fan"},"op":{"enum":["=","!="]},"values":{"items":{"$ref":"#/$defs/FanSpeed"},"minItems":1,"type":"array"}},"required":["field","op","values"],"type":"object"},{"properties":{"field":{"const":"mode"},"op":{"enum":["=","!="]},"values":{"items":{"$ref":"#/$defs/Mode"},"minItems":1,"type":"array"}},"required":["field","op","values"],"type":"object"},{"properties":{"field":{"const":"note"},"op":{"enum":["=","!="]},"values":{"items":{"type":["string","null"]},"minItems":1,"type":"array"}},"required":["field","op","values"],"type":"object"}]},"type":"array"}},"type":"object", $defs: { "Alert": $def_Alert, "FanSpeed": $def_FanSpeed, "Mode": $def_Mode } },
);
export type AirconReadingsListInput = typeof AirconReadingsListInput.Type;

export const AirconReadingsListOutput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "items": Schema.Array(Reading).check(Schema.isMaxLength(10).annotate({ "expected": "a value with a length of at most 10" })), "nextCursor": Schema.Union([Schema.String, Schema.Null]) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "properties":{"items":{"items":{"$ref":"#/$defs/Reading"},"maxItems":10,"type":"array"},"nextCursor":{"type":["string","null"]}},"required":["items","nextCursor"],"type":"object", $defs: { "Alert": $def_Alert, "FanSpeed": $def_FanSpeed, "Mode": $def_Mode, "Reading": $def_Reading } },
);
export type AirconReadingsListOutput = typeof AirconReadingsListOutput.Type;

export const AirconScheduleSetInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "days": Schema.Array(Day), "hours": Schema.optionalKey(Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0).annotate({ "expected": "a value greater than or equal to 0" })).check(Schema.isLessThanOrEqualTo(23).annotate({ "expected": "a value less than or equal to 23" })))) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "properties":{"days":{"items":{"$ref":"#/$defs/Day"},"type":"array"},"hours":{"items":{"maximum":23,"minimum":0,"type":"integer"},"type":"array"}},"required":["days"],"type":"object", $defs: { "Day": $def_Day } },
);
export type AirconScheduleSetInput = typeof AirconScheduleSetInput.Type;

export const AirconServerRunInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "admin": Schema.optionalKey(Schema.StructWithRest(Schema.Struct({ "powerLimit": Schema.optionalKey(Schema.Number.annotate({ "description": "Maximum power changes per session." }).check(Schema.isInt().annotate({ "expected": "an integer" })).check(Schema.isGreaterThanOrEqualTo(1).annotate({ "expected": "a value greater than or equal to 1" }))), "token": Schema.String.annotate({ "description": "Bearer token required for admin capabilities." }) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]).annotate({ "title": "Admin" })), "capnp": Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0).annotate({ "expected": "a value greater than or equal to 0" })).check(Schema.isLessThanOrEqualTo(65535).annotate({ "expected": "a value less than or equal to 65535" }))), "port": Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0).annotate({ "expected": "a value greater than or equal to 0" })).check(Schema.isLessThanOrEqualTo(65535).annotate({ "expected": "a value less than or equal to 65535" }))) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"admin":{"properties":{"powerLimit":{"description":"Maximum power changes per session.","minimum":1,"type":"integer"},"token":{"description":"Bearer token required for admin capabilities.","type":"string"}},"required":["token"],"title":"Admin","type":"object"},"capnp":{"maximum":65535,"minimum":0,"type":"integer"},"port":{"maximum":65535,"minimum":0,"type":"integer"}},"type":"object"},
);
export type AirconServerRunInput = typeof AirconServerRunInput.Type;

export const AirconStatusExportInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "path": Schema.String }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"path":{"type":"string"}},"required":["path"],"type":"object"},
);
export type AirconStatusExportInput = typeof AirconStatusExportInput.Type;

export const FailureWriteFailed = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "_tag": Schema.tag("WriteFailed") }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"type":"object"},
);
export type FailureWriteFailed = typeof FailureWriteFailed.Type;

export const AirconStatusReportOutput = app.withJsonSchema(
  Schema.String.annotate({ "contentMediaType": "text/plain" }),
  {"contentMediaType":"text/plain","type":"string"},
);
export type AirconStatusReportOutput = typeof AirconStatusReportOutput.Type;

export const AirconStatusRestoreInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "status": Status }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  { "properties":{"status":{"$ref":"#/$defs/Status"}},"required":["status"],"type":"object", $defs: { "FanSpeed": $def_FanSpeed, "Mode": $def_Mode, "Status": $def_Status } },
);
export type AirconStatusRestoreInput = typeof AirconStatusRestoreInput.Type;

export const AirconTemperatureCheckInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "celsius": Schema.Finite }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"celsius":{"type":"number"}},"required":["celsius"],"type":"object"},
);
export type AirconTemperatureCheckInput = typeof AirconTemperatureCheckInput.Type;

export const AirconTemperatureCheckOutput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "celsius": Schema.Finite, "passed": Schema.Boolean }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"celsius":{"type":"number"},"passed":{"type":"boolean"}},"required":["passed","celsius"],"type":"object"},
);
export type AirconTemperatureCheckOutput = typeof AirconTemperatureCheckOutput.Type;

export const AirconTemperatureSetInput = app.withJsonSchema(
  Schema.StructWithRest(Schema.Struct({ "celsius": Schema.Finite.check(Schema.isGreaterThanOrEqualTo(16).annotate({ "expected": "a value greater than or equal to 16" })).check(Schema.isLessThanOrEqualTo(31).annotate({ "expected": "a value less than or equal to 31" })) }), [Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" }))]),
  {"properties":{"celsius":{"maximum":31,"minimum":16,"type":"number"}},"required":["celsius"],"type":"object"},
);
export type AirconTemperatureSetInput = typeof AirconTemperatureSetInput.Type;

export const AirconStatusChangedInput = app.withJsonSchema(
  Schema.Record(Schema.String, Schema.Json.annotate({ "expected": "JSON value" })),
  {"properties":{},"type":"object"},
);
export type AirconStatusChangedInput = typeof AirconStatusChangedInput.Type;

export type AirconDiagnosticsCaptureOutput = AirconDiagnosticsAttachInput;
export const AirconDiagnosticsCaptureOutput = AirconDiagnosticsAttachInput;

export const airconDiagnosticsAttach = {
  id: "aircon.diagnostics.attach",
  "description": "Attach a binary diagnostic bundle to the unit and return its metadata.",
  "access": "public",
  "audience": ["app","cli","mcp","api"],
  input: AirconDiagnosticsAttachInput,
  output: AirconDiagnosticsAttachOutput,
  failures: [FailureAttachmentUnavailable, FailureOffline],
} as const;

export const airconDiagnosticsCapture = {
  id: "aircon.diagnostics.capture",
  "description": "Capture a diagnostic snapshot as a retained attachment and return its handle.",
  "access": "public",
  "readOnly": true,
  "audience": ["app","cli","mcp","api"],
  output: AirconDiagnosticsCaptureOutput,
  failures: [FailureOffline],
} as const;

export const airconFanSet = {
  id: "aircon.fan.set",
  "description": "Set the fan speed.",
  "access": "public",
  "destructive": true,
  "idempotent": true,
  "audience": ["app","cli","mcp","api"],
  input: AirconFanSetInput,
  failures: [FailureOffline],
} as const;

export const airconFirmwareUpdate = {
  id: "aircon.firmware.update",
  "description": "Install the latest firmware. The unit restarts and is offline for about a minute.",
  "access": "public",
  "audience": ["app"],
  failures: [FailureOffline, FailureUpToDate],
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
  failures: [FailureOffline, FailurePoweredOff],
} as const;

export const airconPowerSet = {
  id: "aircon.power.set",
  "description": "Turn the unit on or off.",
  "access": "public",
  "destructive": true,
  "idempotent": true,
  "audience": ["app","taskbar","cli","mcp","api"],
  input: AirconPowerSetInput,
  failures: [FailureOffline],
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
  "inputPropertyAudience": {"hours":["app","cli","api"]},
  "audience": ["app","cli","mcp","api"],
  input: AirconScheduleSetInput,
  output: Schedule,
  failures: [FailureOffline],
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
  failures: [FailureOffline, FailureWriteFailed],
} as const;

export const airconStatusGet = {
  id: "aircon.status.get",
  "description": "Read the unit's power, mode, fan speed, target temperature and room temperature.",
  "access": "public",
  "views": {"power":{"contentMediaType":"application/json","select":"/power"}},
  "readOnly": true,
  "audience": ["app","taskbar","cli","mcp","api"],
  output: Status,
  state: { schema: Status },
  failures: [FailureOffline],
} as const;

export const airconStatusReport = {
  id: "aircon.status.report",
  "description": "Give the status as plain text, one setting on each line.",
  "access": "public",
  "views": {"source":{"contentMediaType":"text/plain","select":""}},
  "readOnly": true,
  "audience": ["cli","api"],
  output: AirconStatusReportOutput,
  failures: [FailureOffline],
} as const;

export const airconStatusRestore = {
  id: "aircon.status.restore",
  "description": "Set the power, mode, fan speed and target temperature from a status, such as the value of aircon.status.get.",
  "access": "public",
  "destructive": true,
  "idempotent": true,
  "audience": ["cli","api"],
  input: AirconStatusRestoreInput,
  failures: [FailureOffline],
} as const;

export const airconTemperatureCheck = {
  id: "aircon.temperature.check",
  "description": "Check whether the unit can use a target temperature.",
  "access": "public",
  "readOnly": true,
  "audience": ["app","cli","mcp","api"],
  input: AirconTemperatureCheckInput,
  output: AirconTemperatureCheckOutput,
} as const;

export const airconTemperatureSet = {
  id: "aircon.temperature.set",
  "description": "Set the target temperature in degrees Celsius.",
  "access": "public",
  "destructive": true,
  "idempotent": true,
  "audience": ["app","cli","mcp","api"],
  input: AirconTemperatureSetInput,
  failures: [FailureOffline],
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
  capabilities: [airconDiagnosticsAttach, airconDiagnosticsCapture, airconFanSet, airconFirmwareUpdate, airconMcpServe, airconModeSet, airconPowerSet, airconReadingsList, airconScheduleSet, airconServerRun, airconStatusExport, airconStatusGet, airconStatusReport, airconStatusRestore, airconTemperatureCheck, airconTemperatureSet],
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
          "default": "status",
          "flagSets": {
            "aircon.server.run": {
              "admin": {
                "primary": "token"
              }
            }
          },
          "generic": {
            "help": false
          },
          "preferredViews": {
            "aircon.status.report": [
              "source"
            ]
          }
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
