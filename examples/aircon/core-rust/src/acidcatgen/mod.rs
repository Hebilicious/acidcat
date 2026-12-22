#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum Alert {
    #[serde(rename = "filter")]
    Filter,
    #[serde(rename = "frost")]
    Frost,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum Day {
    #[serde(rename = "mon")]
    Mon,
    #[serde(rename = "tue")]
    Tue,
    #[serde(rename = "wed")]
    Wed,
    #[serde(rename = "thu")]
    Thu,
    #[serde(rename = "fri")]
    Fri,
    #[serde(rename = "sat")]
    Sat,
    #[serde(rename = "sun")]
    Sun,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum FanSpeed {
    #[serde(rename = "auto")]
    Auto,
    #[serde(rename = "low")]
    Low,
    #[serde(rename = "medium")]
    Medium,
    #[serde(rename = "high")]
    High,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum Mode {
    #[serde(rename = "cool")]
    Cool,
    #[serde(rename = "heat")]
    Heat,
    #[serde(rename = "dry")]
    Dry,
    #[serde(rename = "fan")]
    Fan,
    #[serde(rename = "auto")]
    Auto,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Offline {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub since: Option<String>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Reading {
    pub alerts: Vec<Alert>,
    pub at: String,
    pub celsius: f64,
    pub fan: FanSpeed,
    pub mode: Mode,
    pub note: Option<String>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Schedule {
    pub days: Vec<Day>,
    pub hours: Vec<i64>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Status {
    pub fan: FanSpeed,
    pub mode: Mode,
    pub power: bool,
    #[serde(rename = "roomCelsius")]
    pub room_celsius: f64,
    #[serde(rename = "targetCelsius")]
    pub target_celsius: f64,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconDiagnosticsAttachInput {
    pub file: String,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconDiagnosticsAttachOutput {
    #[serde(rename = "mediaType")]
    pub media_type: String,
    pub name: String,
    pub sha256: String,
    pub size: i64,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconDiagnosticsCaptureOutput {
    pub file: String,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconFanSetInput {
    pub speed: FanSpeed,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconMcpServeInput {
    #[serde(rename = "textOnly")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_only: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconModeSetInput {
    pub mode: Mode,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconPowerSetInput {
    pub on: bool,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconReadingsListInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limit: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub r#where: Option<Vec<AirconReadingsListInputWhereItem>>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "field")]
pub enum AirconReadingsListInputWhereItem {
    #[serde(rename = "alerts")]
    Alerts {
        op: acid_cat_core::FilterOp,
        values: Vec<Alert>,
    },
    #[serde(rename = "at")]
    At {
        op: acid_cat_core::FilterOp,
        values: Vec<String>,
    },
    #[serde(rename = "celsius")]
    Celsius {
        op: acid_cat_core::FilterOp,
        values: Vec<f64>,
    },
    #[serde(rename = "fan")]
    Fan {
        op: acid_cat_core::FilterOp,
        values: Vec<FanSpeed>,
    },
    #[serde(rename = "mode")]
    Mode {
        op: acid_cat_core::FilterOp,
        values: Vec<Mode>,
    },
    #[serde(rename = "note")]
    Note {
        op: acid_cat_core::FilterOp,
        values: Vec<Option<String>>,
    },
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconReadingsListOutput {
    pub items: Vec<Reading>,
    #[serde(rename = "nextCursor")]
    pub next_cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconScheduleSetInput {
    pub days: Vec<Day>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hours: Option<Vec<i64>>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconServerRunInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub admin: Option<AirconServerRunInputAdmin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capnp: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub port: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconServerRunInputAdmin {
    #[serde(rename = "powerLimit")]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub power_limit: Option<i64>,
    pub token: String,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconStatusExportInput {
    pub path: String,
}

pub type AirconStatusReportOutput = String;

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconStatusRestoreInput {
    pub status: Status,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconTemperatureCheckInput {
    pub celsius: f64,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconTemperatureCheckOutput {
    pub celsius: f64,
    pub passed: bool,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconTemperatureSetInput {
    pub celsius: f64,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct AirconStatusChangedInput {}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "_tag")]
pub enum FailureAttachmentUnavailableOrOffline {
    AttachmentUnavailable {},
    Offline(Offline),
}

impl From<Offline> for FailureAttachmentUnavailableOrOffline {
    fn from(failure: Offline) -> Self {
        FailureAttachmentUnavailableOrOffline::Offline(failure)
    }
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "_tag")]
pub enum FailureOffline {
    Offline(Offline),
}

impl From<Offline> for FailureOffline {
    fn from(failure: Offline) -> Self {
        FailureOffline::Offline(failure)
    }
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "_tag")]
pub enum FailureOfflineOrUpToDate {
    Offline(Offline),
    UpToDate {
        version: String,
    },
}

impl From<Offline> for FailureOfflineOrUpToDate {
    fn from(failure: Offline) -> Self {
        FailureOfflineOrUpToDate::Offline(failure)
    }
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "_tag")]
pub enum FailureOfflineOrPoweredOff {
    Offline(Offline),
    PoweredOff {},
}

impl From<Offline> for FailureOfflineOrPoweredOff {
    fn from(failure: Offline) -> Self {
        FailureOfflineOrPoweredOff::Offline(failure)
    }
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "_tag")]
pub enum FailureOfflineOrWriteFailed {
    Offline(Offline),
    WriteFailed {},
}

impl From<Offline> for FailureOfflineOrWriteFailed {
    fn from(failure: Offline) -> Self {
        FailureOfflineOrWriteFailed::Offline(failure)
    }
}

fn schema0() -> serde_json::Value {
    serde_json::json!({
        "properties": {
            "file": {
                "format": "acidcat-attachment",
                "maxLength": 128,
                "minLength": 1,
                "type": "string"
            }
        },
        "required": [
            "file"
        ],
        "type": "object"
    })
}

fn schema1() -> serde_json::Value {
    serde_json::json!({
        "type": "object"
    })
}

fn schema2() -> serde_json::Value {
    serde_json::json!({
        "$ref": "#/$defs/Offline"
    })
}

pub fn aircon_diagnostics_attach<C>() -> acid_cat_core::Capability<C, AirconDiagnosticsAttachInput, AirconDiagnosticsAttachOutput, FailureAttachmentUnavailableOrOffline, AirconDiagnosticsAttachInput> {
    acid_cat_core::Capability::new("aircon.diagnostics.attach", "Attach a binary diagnostic bundle to the unit and return its metadata.")
        .access(serde_json::json!("public"))
        .audience(["app", "cli", "mcp", "api"])
        .input_schema::<AirconDiagnosticsAttachInput>(schema0())
        .output_schema::<AirconDiagnosticsAttachOutput>(serde_json::json!({
            "properties": {
                "mediaType": {
                    "type": "string"
                },
                "name": {
                    "type": "string"
                },
                "sha256": {
                    "type": "string"
                },
                "size": {
                    "minimum": 0,
                    "type": "integer"
                }
            },
            "required": [
                "name",
                "mediaType",
                "size",
                "sha256"
            ],
            "type": "object"
        }))
        .failure_schemas::<FailureAttachmentUnavailableOrOffline, &str>([
            ("AttachmentUnavailable", schema1()),
            ("Offline", schema2()),
        ])
}

pub fn aircon_diagnostics_capture<C>() -> acid_cat_core::Capability<C, (), AirconDiagnosticsCaptureOutput, FailureOffline, acid_cat_core::NoInput> {
    acid_cat_core::Capability::new("aircon.diagnostics.capture", "Capture a diagnostic snapshot as a retained attachment and return its handle.")
        .access(serde_json::json!("public"))
        .read_only()
        .audience(["app", "cli", "mcp", "api"])
        .output_schema::<AirconDiagnosticsCaptureOutput>(schema0())
        .failure_schemas::<FailureOffline, &str>([
            ("Offline", schema2()),
        ])
}

pub fn aircon_fan_set<C>() -> acid_cat_core::Capability<C, AirconFanSetInput, (), FailureOffline, AirconFanSetInput> {
    acid_cat_core::Capability::new("aircon.fan.set", "Set the fan speed.")
        .access(serde_json::json!("public"))
        .destructive(true)
        .idempotent(true)
        .audience(["app", "cli", "mcp", "api"])
        .input_schema::<AirconFanSetInput>(serde_json::json!({
            "properties": {
                "speed": {
                    "$ref": "#/$defs/FanSpeed"
                }
            },
            "required": [
                "speed"
            ],
            "type": "object"
        }))
        .failure_schemas::<FailureOffline, &str>([
            ("Offline", schema2()),
        ])
}

pub fn aircon_firmware_update<C>() -> acid_cat_core::Capability<C, (), (), FailureOfflineOrUpToDate, acid_cat_core::NoInput> {
    acid_cat_core::Capability::new("aircon.firmware.update", "Install the latest firmware. The unit restarts and is offline for about a minute.")
        .access(serde_json::json!("public"))
        .audience(["app"])
        .failure_schemas::<FailureOfflineOrUpToDate, &str>([
            ("Offline", schema2()),
            ("UpToDate", serde_json::json!({
                "properties": {
                    "version": {
                        "type": "string"
                    }
                },
                "required": [
                    "version"
                ],
                "type": "object"
            })),
        ])
}

pub fn aircon_mcp_serve<C>() -> acid_cat_core::Capability<C, AirconMcpServeInput, (), acid_cat_core::NoFailure, AirconMcpServeInput> {
    acid_cat_core::Capability::new("aircon.mcp.serve", "Serve the unit to one agent through standard input and output.")
        .access(serde_json::json!("public"))
        .audience(["cli"])
        .input_schema::<AirconMcpServeInput>(serde_json::json!({
            "properties": {
                "textOnly": {
                    "type": "boolean"
                }
            },
            "type": "object"
        }))
}

pub fn aircon_mode_set<C>() -> acid_cat_core::Capability<C, AirconModeSetInput, (), FailureOfflineOrPoweredOff, AirconModeSetInput> {
    acid_cat_core::Capability::new("aircon.mode.set", "Choose how the unit runs.")
        .access(serde_json::json!("public"))
        .destructive(true)
        .idempotent(true)
        .audience(["app", "cli", "mcp", "api"])
        .input_schema::<AirconModeSetInput>(serde_json::json!({
            "properties": {
                "mode": {
                    "$ref": "#/$defs/Mode"
                }
            },
            "required": [
                "mode"
            ],
            "type": "object"
        }))
        .failure_schemas::<FailureOfflineOrPoweredOff, &str>([
            ("Offline", schema2()),
            ("PoweredOff", serde_json::json!({
                "description": "The unit must be on before its mode can change.",
                "type": "object"
            })),
        ])
}

pub fn aircon_power_set<C>() -> acid_cat_core::Capability<C, AirconPowerSetInput, (), FailureOffline, AirconPowerSetInput> {
    acid_cat_core::Capability::new("aircon.power.set", "Turn the unit on or off.")
        .access(serde_json::json!("public"))
        .destructive(true)
        .idempotent(true)
        .audience(["app", "taskbar", "cli", "mcp", "api"])
        .input_schema::<AirconPowerSetInput>(serde_json::json!({
            "properties": {
                "on": {
                    "type": "boolean",
                    "x-mcp-header": "On"
                }
            },
            "required": [
                "on"
            ],
            "type": "object"
        }))
        .failure_schemas::<FailureOffline, &str>([
            ("Offline", schema2()),
        ])
}

pub fn aircon_readings_list<C>() -> acid_cat_core::Capability<C, AirconReadingsListInput, AirconReadingsListOutput, acid_cat_core::NoFailure, AirconReadingsListInput> {
    acid_cat_core::Capability::new("aircon.readings.list", "List the readings of the unit, one each hour of the last day, the oldest first.")
        .access(serde_json::json!("public"))
        .read_only()
        .audience(["app", "cli", "mcp", "api"])
        .input_schema::<AirconReadingsListInput>(serde_json::json!({
            "properties": {
                "cursor": {
                    "pattern": "^[0-9]+$",
                    "type": "string"
                },
                "limit": {
                    "maximum": 10,
                    "minimum": 1,
                    "type": "integer"
                },
                "where": {
                    "description": "Each filter keeps the items whose field is or contains one of the values (op =), or none of the values (op !=).",
                    "items": {
                        "anyOf": [
                            {
                                "properties": {
                                    "field": {
                                        "const": "alerts"
                                    },
                                    "op": {
                                        "enum": [
                                            "=",
                                            "!="
                                        ]
                                    },
                                    "values": {
                                        "items": {
                                            "$ref": "#/$defs/Alert"
                                        },
                                        "minItems": 1,
                                        "type": "array"
                                    }
                                },
                                "required": [
                                    "field",
                                    "op",
                                    "values"
                                ],
                                "type": "object"
                            },
                            {
                                "properties": {
                                    "field": {
                                        "const": "at"
                                    },
                                    "op": {
                                        "enum": [
                                            "=",
                                            "!="
                                        ]
                                    },
                                    "values": {
                                        "items": {
                                            "format": "date-time",
                                            "type": "string"
                                        },
                                        "minItems": 1,
                                        "type": "array"
                                    }
                                },
                                "required": [
                                    "field",
                                    "op",
                                    "values"
                                ],
                                "type": "object"
                            },
                            {
                                "properties": {
                                    "field": {
                                        "const": "celsius"
                                    },
                                    "op": {
                                        "enum": [
                                            "=",
                                            "!="
                                        ]
                                    },
                                    "values": {
                                        "items": {
                                            "type": "number"
                                        },
                                        "minItems": 1,
                                        "type": "array"
                                    }
                                },
                                "required": [
                                    "field",
                                    "op",
                                    "values"
                                ],
                                "type": "object"
                            },
                            {
                                "properties": {
                                    "field": {
                                        "const": "fan"
                                    },
                                    "op": {
                                        "enum": [
                                            "=",
                                            "!="
                                        ]
                                    },
                                    "values": {
                                        "items": {
                                            "$ref": "#/$defs/FanSpeed"
                                        },
                                        "minItems": 1,
                                        "type": "array"
                                    }
                                },
                                "required": [
                                    "field",
                                    "op",
                                    "values"
                                ],
                                "type": "object"
                            },
                            {
                                "properties": {
                                    "field": {
                                        "const": "mode"
                                    },
                                    "op": {
                                        "enum": [
                                            "=",
                                            "!="
                                        ]
                                    },
                                    "values": {
                                        "items": {
                                            "$ref": "#/$defs/Mode"
                                        },
                                        "minItems": 1,
                                        "type": "array"
                                    }
                                },
                                "required": [
                                    "field",
                                    "op",
                                    "values"
                                ],
                                "type": "object"
                            },
                            {
                                "properties": {
                                    "field": {
                                        "const": "note"
                                    },
                                    "op": {
                                        "enum": [
                                            "=",
                                            "!="
                                        ]
                                    },
                                    "values": {
                                        "items": {
                                            "type": [
                                                "string",
                                                "null"
                                            ]
                                        },
                                        "minItems": 1,
                                        "type": "array"
                                    }
                                },
                                "required": [
                                    "field",
                                    "op",
                                    "values"
                                ],
                                "type": "object"
                            }
                        ]
                    },
                    "type": "array"
                }
            },
            "type": "object"
        }))
        .output_schema::<AirconReadingsListOutput>(serde_json::json!({
            "properties": {
                "items": {
                    "items": {
                        "$ref": "#/$defs/Reading"
                    },
                    "maxItems": 10,
                    "type": "array"
                },
                "nextCursor": {
                    "type": [
                        "string",
                        "null"
                    ]
                }
            },
            "required": [
                "items",
                "nextCursor"
            ],
            "type": "object"
        }))
}

pub fn aircon_schedule_set<C>() -> acid_cat_core::Capability<C, AirconScheduleSetInput, Schedule, FailureOffline, AirconScheduleSetInput> {
    acid_cat_core::Capability::new("aircon.schedule.set", "Turn the unit on at each given hour, on each given day. The default hour is 7.")
        .access(serde_json::json!("admin"))
        .destructive(true)
        .idempotent(true)
        .input_property_audience("hours", ["app", "cli", "api"])
        .audience(["app", "cli", "mcp", "api"])
        .input_schema::<AirconScheduleSetInput>(serde_json::json!({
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
                "days"
            ],
            "type": "object"
        }))
        .output_schema::<Schedule>(serde_json::json!({
            "$ref": "#/$defs/Schedule"
        }))
        .failure_schemas::<FailureOffline, &str>([
            ("Offline", schema2()),
        ])
}

pub fn aircon_server_run<C>() -> acid_cat_core::Capability<C, AirconServerRunInput, (), acid_cat_core::NoFailure, AirconServerRunInput> {
    acid_cat_core::Capability::new("aircon.server.run", "Serve the unit to the command lines of other machines, until the program stops.")
        .access(serde_json::json!("public"))
        .audience(["cli"])
        .input_schema::<AirconServerRunInput>(serde_json::json!({
            "properties": {
                "admin": {
                    "properties": {
                        "powerLimit": {
                            "description": "Maximum power changes per session.",
                            "minimum": 1,
                            "type": "integer"
                        },
                        "token": {
                            "description": "Bearer token required for admin capabilities.",
                            "type": "string"
                        }
                    },
                    "required": [
                        "token"
                    ],
                    "title": "Admin",
                    "type": "object"
                },
                "capnp": {
                    "maximum": 65535,
                    "minimum": 0,
                    "type": "integer"
                },
                "port": {
                    "maximum": 65535,
                    "minimum": 0,
                    "type": "integer"
                }
            },
            "type": "object"
        }))
}

pub fn aircon_status_export<C>() -> acid_cat_core::Capability<C, AirconStatusExportInput, (), FailureOfflineOrWriteFailed, AirconStatusExportInput> {
    acid_cat_core::Capability::new("aircon.status.export", "Write the status to a JSON file. A cancelled call can still write the file.")
        .access(serde_json::json!("public"))
        .audience(["cli"])
        .input_schema::<AirconStatusExportInput>(serde_json::json!({
            "properties": {
                "path": {
                    "type": "string"
                }
            },
            "required": [
                "path"
            ],
            "type": "object"
        }))
        .failure_schemas::<FailureOfflineOrWriteFailed, &str>([
            ("Offline", schema2()),
            ("WriteFailed", schema1()),
        ])
}

fn schema3() -> serde_json::Value {
    serde_json::json!({
        "$ref": "#/$defs/Status"
    })
}

pub fn aircon_status_get<C>(
    state: impl Fn(&C) -> tokio::sync::watch::Receiver<Status> + Send + Sync + 'static,
) -> acid_cat_core::Capability<C, (), Status, FailureOffline, acid_cat_core::NoInput> {
    aircon_status_get_declared().state_source(state)
}

fn aircon_status_get_declared<C>() -> acid_cat_core::Capability<C, (), Status, FailureOffline, acid_cat_core::NoInput> {
    acid_cat_core::Capability::new("aircon.status.get", "Read the unit's power, mode, fan speed, target temperature and room temperature.")
        .access(serde_json::json!("public"))
        .views(serde_json::json!({
            "power": {
                "contentMediaType": "application/json",
                "select": "/power"
            }
        }))
        .read_only()
        .audience(["app", "taskbar", "cli", "mcp", "api"])
        .output_schema::<Status>(schema3())
        .failure_schemas::<FailureOffline, &str>([
            ("Offline", schema2()),
        ])
        .declared_state(schema3())
}

pub fn aircon_status_report<C>() -> acid_cat_core::Capability<C, (), AirconStatusReportOutput, FailureOffline, acid_cat_core::NoInput> {
    acid_cat_core::Capability::new("aircon.status.report", "Give the status as plain text, one setting on each line.")
        .access(serde_json::json!("public"))
        .views(serde_json::json!({
            "source": {
                "contentMediaType": "text/plain",
                "select": ""
            }
        }))
        .read_only()
        .audience(["cli", "api"])
        .output_schema::<AirconStatusReportOutput>(serde_json::json!({
            "contentMediaType": "text/plain",
            "type": "string"
        }))
        .failure_schemas::<FailureOffline, &str>([
            ("Offline", schema2()),
        ])
}

pub fn aircon_status_restore<C>() -> acid_cat_core::Capability<C, AirconStatusRestoreInput, (), FailureOffline, AirconStatusRestoreInput> {
    acid_cat_core::Capability::new("aircon.status.restore", "Set the power, mode, fan speed and target temperature from a status, such as the value of aircon.status.get.")
        .access(serde_json::json!("public"))
        .destructive(true)
        .idempotent(true)
        .audience(["cli", "api"])
        .input_schema::<AirconStatusRestoreInput>(serde_json::json!({
            "properties": {
                "status": {
                    "$ref": "#/$defs/Status"
                }
            },
            "required": [
                "status"
            ],
            "type": "object"
        }))
        .failure_schemas::<FailureOffline, &str>([
            ("Offline", schema2()),
        ])
}

pub fn aircon_temperature_check<C>() -> acid_cat_core::Capability<C, AirconTemperatureCheckInput, AirconTemperatureCheckOutput, acid_cat_core::NoFailure, AirconTemperatureCheckInput> {
    acid_cat_core::Capability::new("aircon.temperature.check", "Check whether the unit can use a target temperature.")
        .access(serde_json::json!("public"))
        .read_only()
        .audience(["app", "cli", "mcp", "api"])
        .input_schema::<AirconTemperatureCheckInput>(serde_json::json!({
            "properties": {
                "celsius": {
                    "type": "number"
                }
            },
            "required": [
                "celsius"
            ],
            "type": "object"
        }))
        .output_schema::<AirconTemperatureCheckOutput>(serde_json::json!({
            "properties": {
                "celsius": {
                    "type": "number"
                },
                "passed": {
                    "type": "boolean"
                }
            },
            "required": [
                "passed",
                "celsius"
            ],
            "type": "object"
        }))
}

pub fn aircon_temperature_set<C>() -> acid_cat_core::Capability<C, AirconTemperatureSetInput, (), FailureOffline, AirconTemperatureSetInput> {
    acid_cat_core::Capability::new("aircon.temperature.set", "Set the target temperature in degrees Celsius.")
        .access(serde_json::json!("public"))
        .destructive(true)
        .idempotent(true)
        .audience(["app", "cli", "mcp", "api"])
        .input_schema::<AirconTemperatureSetInput>(serde_json::json!({
            "properties": {
                "celsius": {
                    "maximum": 31,
                    "minimum": 16,
                    "type": "number"
                }
            },
            "required": [
                "celsius"
            ],
            "type": "object"
        }))
        .failure_schemas::<FailureOffline, &str>([
            ("Offline", schema2()),
        ])
}

pub fn aircon_status_changed<C>() -> acid_cat_core::Event<C, AirconStatusChangedInput, Status, AirconStatusChangedInput> {
    acid_cat_core::Event::new("aircon.status.changed", "The status of the unit changed.")
        .access(serde_json::json!("admin"))
        .audience(["app", "taskbar", "cli", "mcp", "api"])
        .input_schema::<AirconStatusChangedInput>(serde_json::json!({
            "properties": {},
            "type": "object"
        }))
        .payload_schema::<Status>(schema3())
}

pub fn declarations<C>() -> acid_cat_core::Declarations<C> {
    acid_cat_core::Declarations::new()
        .capability(aircon_diagnostics_attach())
        .capability(aircon_diagnostics_capture())
        .capability(aircon_fan_set())
        .capability(aircon_firmware_update())
        .capability(aircon_mcp_serve())
        .capability(aircon_mode_set())
        .capability(aircon_power_set())
        .capability(aircon_readings_list())
        .capability(aircon_schedule_set())
        .capability(aircon_server_run())
        .capability(aircon_status_export())
        .capability(aircon_status_get_declared())
        .capability(aircon_status_report())
        .capability(aircon_status_restore())
        .capability(aircon_temperature_check())
        .capability(aircon_temperature_set())
        .event(aircon_status_changed())
}

pub struct Scopes<C> {
    pub admin: acid_cat_core::Guard<C>,
}

impl<C: Send + Sync + 'static> Scopes<C> {
    pub fn apply(self, app: acid_cat_core::App<C>) -> acid_cat_core::App<C> {
        app
            .scope("admin", move |ctx| (self.admin)(ctx))
    }
}

pub fn application<C: Send + Sync + 'static>() -> acid_cat_core::App<C> {
    acid_cat_core::App::new()
        .scopes(["admin"])
        .title("Living-room air conditioner")
        .description("Control and monitor one split-unit air conditioner on the home network.")
        .target_with(
            "api",
            acid_cat_core::Target {
                surfaces: vec!["http".into(), "capnp".into()],
                description: Some("Home-automation systems and scripts.".into()),
                options: None,
            },
        )
        .target_with(
            "app",
            acid_cat_core::Target {
                surfaces: vec!["typescript".into(), "rust".into(), "go".into(), "webmcp".into(), "acme:swift".into(), "acme:kotlin".into()],
                description: Some("The phone, desktop and web apps that people use.".into()),
                options: None,
            },
        )
        .target_with(
            "cli",
            acid_cat_core::Target {
                surfaces: vec!["cli".into()],
                description: None,
                options: Some(serde_json::json!({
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
                })),
            },
        )
        .target_with(
            "mcp",
            acid_cat_core::Target {
                surfaces: vec!["mcp".into()],
                description: Some("Agents, through an MCP server.".into()),
                options: Some(serde_json::json!({
                    "mcp": {
                        "skills": [
                            "aircon"
                        ]
                    }
                })),
            },
        )
        .target_with(
            "taskbar",
            acid_cat_core::Target {
                surfaces: vec!["typescript".into()],
                description: Some("A desktop taskbar widget showing the status and a power toggle.".into()),
                options: None,
            },
        )
        .r#type("Alert", serde_json::json!({
            "enum": [
                "filter",
                "frost"
            ]
        }))
        .r#type("Day", serde_json::json!({
            "enum": [
                "mon",
                "tue",
                "wed",
                "thu",
                "fri",
                "sat",
                "sun"
            ]
        }))
        .r#type("FanSpeed", serde_json::json!({
            "enum": [
                "auto",
                "low",
                "medium",
                "high"
            ]
        }))
        .r#type("Mode", serde_json::json!({
            "enum": [
                "cool",
                "heat",
                "dry",
                "fan",
                "auto"
            ]
        }))
        .r#type("Offline", serde_json::json!({
            "properties": {
                "since": {
                    "format": "date-time",
                    "type": "string"
                }
            },
            "type": "object"
        }))
        .r#type("Reading", serde_json::json!({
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
        }))
        .r#type("Schedule", serde_json::json!({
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
        }))
        .r#type("Status", serde_json::json!({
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
        }))
}
