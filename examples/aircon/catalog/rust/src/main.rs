use acid_cat_catalog::{Capability, Catalog, Event, Schema, Target};
use serde_json::json;

fn aircon_catalog() -> Catalog {
    let mut catalog = Catalog::new(
        Some("Living-room air conditioner"),
        Some("Control and monitor one split-unit air conditioner on the home network."),
    );

    catalog
        .target(
            "app",
            Target {
                description: Some("The phone, desktop and web apps that people use.".into()),
                surfaces: strings(&["typescript", "rust", "go", "webmcp", "acme:swift", "acme:kotlin"]),
                ..Target::default()
            },
        )
        .target(
            "taskbar",
            Target {
                description: Some(
                    "A desktop taskbar widget showing the status and a power toggle.".into(),
                ),
                surfaces: strings(&["typescript"]),
                ..Target::default()
            },
        )
        .target(
            "cli",
            Target {
                surfaces: strings(&["cli"]),
                options: Some(json!({
                    "cli": { "aliases": {
                        "status": { "capability": "aircon.status.get" },
                        "--on": { "capability": "aircon.power.set", "input": { "on": true } },
                        "--off": { "capability": "aircon.power.set", "input": { "on": false } },
                        "aircon power": { "capability": "aircon.power.set" },
                        "follow": { "event": "aircon.status.changed" },
                        "fan": { "capability": "aircon.fan.set" },
                        "fan auto": { "capability": "aircon.fan.set", "input": { "speed": "auto" } },
                        "fan high": { "capability": "aircon.fan.set", "input": { "speed": "high" } },
                        "serve": { "capability": "aircon.server.run" },
                        "mcp": { "capability": "aircon.mcp.serve" },
                        "export": { "capability": "aircon.status.export", "arguments": ["path"] },
                        "report": { "capability": "aircon.status.report" },
                        "export report": { "capability": "aircon.status.report" },
                        "restore": { "capability": "aircon.status.restore" },
                        "readings": { "capability": "aircon.readings.list" }
                    }, "default": "status", "generic": { "help": false }, "flagSets": {
                        "aircon.server.run": { "admin": { "primary": "token" } }
                    }, "preferredViews": { "aircon.status.report": ["source"] } }
                })),
                ..Target::default()
            },
        )
        .target(
            "mcp",
            Target {
                description: Some("Agents, through an MCP server.".into()),
                surfaces: strings(&["mcp"]),
                options: Some(json!({ "mcp": { "skills": ["aircon"] } })),
                ..Target::default()
            },
        )
        .target(
            "api",
            Target {
                description: Some("Home-automation systems and scripts.".into()),
                surfaces: strings(&["http", "capnp"]),
                ..Target::default()
            },
        );

    let mode = catalog.r#type(
        "Mode",
        json!({ "enum": ["cool", "heat", "dry", "fan", "auto"] }),
    );
    let fan_speed = catalog.r#type(
        "FanSpeed",
        json!({ "enum": ["auto", "low", "medium", "high"] }),
    );
    let day = catalog.r#type(
        "Day",
        json!({ "enum": ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] }),
    );
    let alert = catalog.r#type("Alert", json!({ "enum": ["filter", "frost"] }));
    let hour = json!({ "type": "integer", "minimum": 0, "maximum": 23 });
    let listen_port = json!({ "type": "integer", "minimum": 0, "maximum": 65535 });
    let attachment_handle = json!({ "type": "string", "minLength": 1, "maxLength": 128, "format": "acidcat-attachment" });
    let schedule = catalog.r#type(
        "Schedule",
        json!({
            "type": "object",
            "required": ["days", "hours"],
            "properties": {
                "days": { "type": "array", "items": day },
                "hours": { "type": "array", "items": hour }
            }
        }),
    );
    let status = catalog.r#type(
        "Status",
        json!({
            "type": "object",
            "required": ["power", "mode", "fan", "targetCelsius", "roomCelsius"],
            "properties": {
                "power": { "type": "boolean" },
                "mode": mode,
                "fan": fan_speed,
                "targetCelsius": { "type": "number" },
                "roomCelsius": { "type": "number" }
            }
        }),
    );
    let offline = catalog.r#type(
        "Offline",
        json!({
            "type": "object",
            "properties": { "since": { "type": "string", "format": "date-time" } }
        }),
    );

    let reading = catalog.r#type(
        "Reading",
        json!({
            "type": "object",
            "required": ["at", "celsius", "mode", "fan", "alerts", "note"],
            "properties": {
                "at": { "type": "string", "format": "date-time" },
                "celsius": { "type": "number" },
                "mode": mode,
                "fan": fan_speed,
                "alerts": { "type": "array", "items": alert },
                "note": { "type": ["string", "null"] }
            }
        }),
    );

    let reading_filters = catalog.r#where(&reading);

    let everywhere = strings(&["app", "taskbar", "cli", "mcp", "api"]);
    let controls = strings(&["app", "cli", "mcp", "api"]);
    let setting = |name: &str, property: Schema| json!({ "type": "object", "required": [name], "properties": { name: property } });
    let offline_only = || vec![("Offline".to_owned(), offline.clone())];

    catalog.scopes(["admin"])
        .capability("aircon.status.get", Capability {
            description: "Read the unit's power, mode, fan speed, target temperature and room temperature.".into(),
            audience: everywhere.clone(),
            access: Some(json!("public")),
            output: Some(status.clone()),
            views: Some(json!({ "power": { "select": "/power", "contentMediaType": "application/json" } })),
            failures: offline_only(),
            read_only: true,
            state: Some(status.clone()),
            ..Capability::default()
        })
        .capability("aircon.power.set", Capability {
            description: "Turn the unit on or off.".into(),
            audience: everywhere.clone(),
            access: Some(json!("public")),
            input: Some(setting("on", json!({ "type": "boolean", "x-mcp-header": "On" }))),
            failures: offline_only(),
            destructive: Some(true),
            idempotent: Some(true),
            ..Capability::default()
        })
        .capability("aircon.mode.set", Capability {
            description: "Choose how the unit runs.".into(),
            audience: controls.clone(),
            access: Some(json!("public")),
            input: Some(setting("mode", mode)),
            failures: vec![
                ("Offline".into(), offline.clone()),
                ("PoweredOff".into(), json!({
                    "type": "object",
                    "description": "The unit must be on before its mode can change."
                })),
            ],
            destructive: Some(true),
            idempotent: Some(true),
            ..Capability::default()
        })
        .capability("aircon.temperature.check", Capability {
            description: "Check whether the unit can use a target temperature.".into(),
            audience: controls.clone(),
            access: Some(json!("public")),
            read_only: true,
            input: Some(setting("celsius", json!({ "type": "number" }))),
            output: Some(json!({
                "type": "object", "required": ["passed", "celsius"],
                "properties": { "passed": { "type": "boolean" }, "celsius": { "type": "number" } }
            })),
            ..Capability::default()
        })
        .capability("aircon.temperature.set", Capability {
            description: "Set the target temperature in degrees Celsius.".into(),
            audience: controls.clone(),
            access: Some(json!("public")),
            input: Some(setting("celsius", json!({ "type": "number", "minimum": 16, "maximum": 31 }))),
            failures: offline_only(),
            destructive: Some(true),
            idempotent: Some(true),
            ..Capability::default()
        })
        .capability("aircon.fan.set", Capability {
            description: "Set the fan speed.".into(),
            audience: controls.clone(),
            access: Some(json!("public")),
            input: Some(setting("speed", fan_speed)),
            failures: offline_only(),
            destructive: Some(true),
            idempotent: Some(true),
            ..Capability::default()
        })
        .capability("aircon.schedule.set", Capability {
            input_property_audience: [("hours".into(), strings(&["app", "cli", "api"]))].into(),
            description: "Turn the unit on at each given hour, on each given day. The default hour is 7.".into(),
            audience: controls.clone(),
            access: Some(json!("admin")),
            input: Some(json!({
                "type": "object",
                "required": ["days"],
                "properties": {
                    "days": { "type": "array", "items": day },
                    "hours": { "type": "array", "items": hour }
                }
            })),
            output: Some(schedule),
            failures: offline_only(),
            destructive: Some(true),
            idempotent: Some(true),
            ..Capability::default()
        })
        .capability("aircon.status.export", Capability {
            description: "Write the status to a JSON file. A cancelled call can still write the file.".into(),
            audience: strings(&["cli"]),
            access: Some(json!("public")),
            input: Some(json!({ "type": "object", "required": ["path"], "properties": { "path": { "type": "string" } } })),
            failures: vec![("Offline".into(), offline.clone()), ("WriteFailed".into(), json!({ "type": "object" }))],
            ..Capability::default()
        })
        .capability("aircon.status.report", Capability {
            description: "Give the status as plain text, one setting on each line.".into(),
            audience: strings(&["cli", "api"]),
            access: Some(json!("public")),
            read_only: true,
            output: Some(json!({ "type": "string", "contentMediaType": "text/plain" })),
            views: Some(json!({ "source": { "select": "", "contentMediaType": "text/plain" } })),
            failures: vec![("Offline".into(), offline.clone())],
            ..Capability::default()
        })
        .capability("aircon.status.restore", Capability {
            description: "Set the power, mode, fan speed and target temperature from a status, such as the value of aircon.status.get.".into(),
            audience: strings(&["cli", "api"]),
            access: Some(json!("public")),
            input: Some(setting("status", status.clone())),
            failures: offline_only(),
            destructive: Some(true),
            idempotent: Some(true),
            ..Capability::default()
        })
        .capability("aircon.readings.list", Capability {
            description: "List the readings of the unit, one each hour of the last day, the oldest first.".into(),
            audience: controls.clone(),
            access: Some(json!("public")),
            read_only: true,
            input: Some(json!({
                "type": "object",
                "properties": {
                    "limit": { "type": "integer", "minimum": 1, "maximum": 10 },
                    "cursor": { "type": "string", "pattern": "^[0-9]+$" },
                    "where": reading_filters
                }
            })),
            output: Some(json!({
                "type": "object",
                "required": ["items", "nextCursor"],
                "properties": {
                    "items": { "type": "array", "maxItems": 10, "items": reading },
                    "nextCursor": { "type": ["string", "null"] }
                }
            })),
            ..Capability::default()
        })
        .capability("aircon.diagnostics.attach", Capability {
            description: "Attach a binary diagnostic bundle to the unit and return its metadata.".into(),
            audience: controls.clone(),
            access: Some(json!("public")),
            input: Some(json!({ "type": "object", "required": ["file"], "properties": { "file": attachment_handle } })),
            output: Some(json!({
                "type": "object",
                "required": ["name", "mediaType", "size", "sha256"],
                "properties": {
                    "name": { "type": "string" },
                    "mediaType": { "type": "string" },
                    "size": { "type": "integer", "minimum": 0 },
                    "sha256": { "type": "string" }
                }
            })),
            failures: vec![("AttachmentUnavailable".into(), json!({ "type": "object" })), ("Offline".into(), offline.clone())],
            ..Capability::default()
        })
        .capability("aircon.diagnostics.capture", Capability {
            description: "Capture a diagnostic snapshot as a retained attachment and return its handle.".into(),
            audience: controls,
            access: Some(json!("public")),
            read_only: true,
            output: Some(json!({ "type": "object", "required": ["file"], "properties": { "file": attachment_handle } })),
            failures: offline_only(),
            ..Capability::default()
        })
        .capability("aircon.server.run", Capability {
            description: "Serve the unit to the command lines of other machines, until the program stops.".into(),
            audience: strings(&["cli"]),
            access: Some(json!("public")),
            input: Some(json!({
                "type": "object",
                "properties": {
                    "admin": {
                        "type": "object",
                        "title": "Admin",
                        "required": ["token"],
                        "properties": {
                            "token": { "type": "string", "description": "Bearer token required for admin capabilities." },
                            "powerLimit": { "type": "integer", "minimum": 1, "description": "Maximum power changes per session." }
                        }
                    },
                    "capnp": listen_port,
                    "port": listen_port
                }
            })),
            ..Capability::default()
        })
        .capability("aircon.mcp.serve", Capability {
            description: "Serve the unit to one agent through standard input and output.".into(),
            audience: strings(&["cli"]),
            access: Some(json!("public")),
            input: Some(json!({ "type": "object", "properties": { "textOnly": { "type": "boolean" } } })),
            ..Capability::default()
        })
        .capability("aircon.firmware.update", Capability {
            description: "Install the latest firmware. The unit restarts and is offline for about a minute.".into(),
            audience: strings(&["app"]),
            access: Some(json!("public")),
            failures: vec![
                ("Offline".into(), offline.clone()),
                ("UpToDate".into(), json!({ "type": "object", "required": ["version"], "properties": { "version": { "type": "string" } } })),
            ],
            ..Capability::default()
        })
        .event("aircon.status.changed", Event {
            description: "The status of the unit changed.".into(),
            audience: everywhere,
            access: Some(json!("admin")),
            input: Some(json!({ "type": "object", "properties": {} })),
            payload: Some(status),
        });
    catalog
}

fn strings(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_owned()).collect()
}

fn main() {
    match aircon_catalog().render() {
        Ok(text) => print!("{text}"),
        Err(problems) => panic!("the catalog does not conform: {problems:?}"),
    }
}
