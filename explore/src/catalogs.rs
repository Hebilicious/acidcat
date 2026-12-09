use std::collections::BTreeSet;
use std::ops::ControlFlow;
use std::process::Command;
use std::sync::Mutex;

use acid_cat_catalog::{Capability, Catalog, Event, Target};
use ephyra::{BoxGen, GenExt, Source};
use serde_json::{Map, Value, json};
use uuid::Uuid;

use crate::repo_root;
use crate::workers::{
    JsonLineWorker, spawn_catalog_go_worker, spawn_catalog_python_worker, spawn_node_worker,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CatalogMutation {
    None,
    DuplicateTarget,
    MalformedId,
    BlankDescription,
    UndeclaredAudienceTarget,
    NonObjectInput,
    NonObjectPayload,
    UnknownTypeRef,
    CapabilityEventCollision,
    EmptySurfaces,
}

impl CatalogMutation {
    fn rank(self) -> u64 {
        match self {
            CatalogMutation::None => 0,
            CatalogMutation::EmptySurfaces => 1,
            CatalogMutation::BlankDescription => 2,
            CatalogMutation::MalformedId => 3,
            CatalogMutation::DuplicateTarget => 4,
            CatalogMutation::UndeclaredAudienceTarget => 5,
            CatalogMutation::NonObjectInput => 6,
            CatalogMutation::NonObjectPayload => 7,
            CatalogMutation::UnknownTypeRef => 8,
            CatalogMutation::CapabilityEventCollision => 9,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TargetSpec {
    pub name: String,
    pub surfaces: Vec<String>,
    pub description: Option<String>,
    pub mcp_skills: Vec<String>,
    pub cli_aliases: Vec<CliAliasSpec>,
    pub cli_default: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CliAliasSpec {
    pub name: String,
    pub is_event: bool,
    pub target_id: String,
    pub fixed_input: Option<Map<String, Value>>,
    pub arguments: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TypeSpec {
    pub name: String,
    pub schema: Value,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FailureSpec {
    pub tag: String,
    pub schema: Value,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CapabilitySpec {
    pub id: String,
    pub description: String,
    pub audience: Vec<String>,
    pub input: Option<Value>,
    pub output: Option<Value>,
    pub failures: Vec<FailureSpec>,
    pub read_only: bool,
    pub destructive: Option<bool>,
    pub idempotent: Option<bool>,
    pub state: Option<Value>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EventSpec {
    pub id: String,
    pub description: String,
    pub audience: Vec<String>,
    pub input: Option<Value>,
    pub payload: Option<Value>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CatalogSpec {
    pub title: Option<String>,
    pub description: Option<String>,
    pub targets: Vec<TargetSpec>,
    pub types: Vec<TypeSpec>,
    pub capabilities: Vec<CapabilitySpec>,
    pub events: Vec<EventSpec>,
    pub mutation: CatalogMutation,
}

pub fn catalog_size(spec: &CatalogSpec) -> u64 {
    let mut size: u64 = spec.mutation.rank() * 100;
    if let Some(t) = &spec.title {
        size += 1 + t.len() as u64;
    }
    if let Some(d) = &spec.description {
        size += 1 + d.len() as u64;
    }
    for t in &spec.targets {
        size += 5
            + t.name.len() as u64
            + t.surfaces.len() as u64
            + t.description.as_ref().map_or(0, |d| 1 + d.len() as u64)
            + t.mcp_skills.len() as u64 * 2
            + t.cli_aliases.len() as u64 * 4
            + u64::from(t.cli_default.is_some());
    }
    for ty in &spec.types {
        size += 4 + ty.name.len() as u64;
    }
    for cap in &spec.capabilities {
        size += 10
            + cap.id.len() as u64
            + cap.audience.len() as u64
            + u64::from(cap.input.is_some()) * 2
            + u64::from(cap.output.is_some()) * 2
            + cap.failures.len() as u64 * 3
            + u64::from(cap.read_only)
            + u64::from(cap.destructive.is_some())
            + u64::from(cap.idempotent.is_some())
            + u64::from(cap.state.is_some()) * 2;
    }
    for ev in &spec.events {
        size += 10
            + ev.id.len() as u64
            + ev.audience.len() as u64
            + u64::from(ev.input.is_some()) * 2
            + u64::from(ev.payload.is_some()) * 2;
    }
    size
}

pub fn is_valid_catalog_spec(spec: &CatalogSpec) -> bool {
    if spec.targets.is_empty() || spec.targets.len() > 5 {
        return false;
    }
    if spec.capabilities.is_empty() || spec.capabilities.len() > 5 {
        return false;
    }
    if spec.events.len() > 3 || spec.types.len() > 4 {
        return false;
    }
    let target_names: BTreeSet<&str> = spec.targets.iter().map(|t| t.name.as_str()).collect();
    if target_names.len() != spec.targets.len() {
        return false;
    }
    let type_names: BTreeSet<&str> = spec.types.iter().map(|t| t.name.as_str()).collect();
    if type_names.len() != spec.types.len() {
        return false;
    }
    let cap_ids: BTreeSet<&str> = spec.capabilities.iter().map(|c| c.id.as_str()).collect();
    let ev_ids: BTreeSet<&str> = spec.events.iter().map(|e| e.id.as_str()).collect();
    if cap_ids.len() != spec.capabilities.len() || ev_ids.len() != spec.events.len() {
        return false;
    }
    if !cap_ids.is_disjoint(&ev_ids) {
        return false;
    }
    for cap in &spec.capabilities {
        if cap.description.trim().is_empty() {
            return false;
        }
        if !cap
            .audience
            .iter()
            .all(|a| target_names.contains(a.as_str()))
        {
            return false;
        }
    }
    for ev in &spec.events {
        if ev.description.trim().is_empty() {
            return false;
        }
        if !ev
            .audience
            .iter()
            .all(|a| target_names.contains(a.as_str()))
        {
            return false;
        }
    }
    for target in &spec.targets {
        if target.surfaces.is_empty() {
            return false;
        }
        for alias in &target.cli_aliases {
            if alias.is_event {
                if !ev_ids.contains(alias.target_id.as_str()) {
                    return false;
                }
            } else if !cap_ids.contains(alias.target_id.as_str()) {
                return false;
            }
        }
        if let Some(def) = &target.cli_default
            && !target.cli_aliases.iter().any(|a| &a.name == def)
        {
            return false;
        }
    }
    true
}

fn generate_catalog_spec(g: &mut Source) -> CatalogSpec {
    let title = if g.bool_with(0.6) {
        Some(["Thermostat", "Lamp", "Sensor Hub", "Garage"][g.index(4)].to_owned())
    } else {
        None
    };
    let description = if g.bool_with(0.6) {
        Some("Control a small device.".to_owned())
    } else {
        None
    };

    let mut targets = Vec::new();
    let include_cli = g.bool_with(0.75);
    let include_mcp = g.bool_with(0.75);
    let include_api = g.bool_with(0.65);
    let include_app = g.bool_with(0.5);

    if include_cli || (!include_mcp && !include_api && !include_app) {
        targets.push(TargetSpec {
            name: "cli".into(),
            surfaces: vec!["cli".into()],
            description: if g.bool_with(0.4) {
                Some("Operators on the command line.".into())
            } else {
                None
            },
            mcp_skills: vec![],
            cli_aliases: vec![],
            cli_default: None,
        });
    }
    if include_mcp {
        let mut mcp_skills = Vec::new();
        if g.bool_with(0.6) {
            mcp_skills.push("device-guide".into());
            if g.bool_with(0.4) {
                mcp_skills.push("safety-notes".into());
            }
        }
        targets.push(TargetSpec {
            name: "mcp".into(),
            surfaces: vec!["mcp".into()],
            description: None,
            mcp_skills,
            cli_aliases: vec![],
            cli_default: None,
        });
    }
    if include_api {
        targets.push(TargetSpec {
            name: "api".into(),
            surfaces: vec!["http".into()],
            description: None,
            mcp_skills: vec![],
            cli_aliases: vec![],
            cli_default: None,
        });
    }
    if include_app {
        let surfaces = if g.bool() {
            vec!["typescript".into(), "webmcp".into()]
        } else {
            vec!["rust".into()]
        };
        targets.push(TargetSpec {
            name: "app".into(),
            surfaces,
            description: None,
            mcp_skills: vec![],
            cli_aliases: vec![],
            cli_default: None,
        });
    }

    let mut types = Vec::new();
    let has_mode_type = g.bool_with(0.7);
    if has_mode_type {
        types.push(TypeSpec {
            name: "Mode".into(),
            schema: json!({
                "enum": ["auto", "cool", "heat"],
                "type": "string"
            }),
        });
    }
    let has_note_type = g.bool_with(0.6);
    if has_note_type {
        types.push(TypeSpec {
            name: "Note".into(),
            schema: json!({
                "properties": {
                    "loud": { "type": "boolean" },
                    "text": { "type": "string" }
                },
                "required": ["text"],
                "type": "object"
            }),
        });
    }
    let has_reading_type = g.bool_with(0.5);
    if has_reading_type {
        types.push(TypeSpec {
            name: "Reading".into(),
            schema: json!({
                "properties": {
                    "celsius": { "type": "number" },
                    "room": { "type": "string" }
                },
                "required": ["celsius", "room"],
                "type": "object"
            }),
        });
    }

    let target_names: Vec<String> = targets.iter().map(|t| t.name.clone()).collect();
    let pick_audience = |g: &mut Source| -> Vec<String> {
        let mut aud = Vec::new();
        for name in &target_names {
            if g.bool_with(0.65) {
                aud.push(name.clone());
            }
        }
        aud
    };

    let mut capabilities = Vec::new();

    let mode_aud = {
        let mut a = pick_audience(g);
        if a.is_empty() {
            a.push(target_names[0].clone());
        }
        a
    };
    let mode_prop = if has_mode_type {
        json!({ "$ref": "#/$defs/Mode" })
    } else if g.bool_with(0.5) {
        json!({ "enum": ["auto", "cool", "heat"], "type": "string", "x-mcp-header": "Mode" })
    } else {
        json!({ "enum": ["auto", "cool", "heat"], "type": "string" })
    };
    let mut mode_props = Map::new();
    mode_props.insert("mode".into(), mode_prop);
    if g.bool_with(0.5) {
        mode_props.insert(
            "level".into(),
            if g.bool_with(0.5) {
                json!({ "maximum": 10, "minimum": 1, "type": "integer", "x-mcp-header": "Level" })
            } else {
                json!({ "maximum": 10, "minimum": 1, "type": "integer" })
            },
        );
    }
    let mut failures = Vec::new();
    if g.bool_with(0.7) {
        failures.push(FailureSpec {
            tag: "Offline".into(),
            schema: json!({
                "properties": {
                    "_tag": { "const": "Offline" },
                    "reason": { "type": "string" }
                },
                "required": ["_tag", "reason"],
                "type": "object"
            }),
        });
    }
    let state = if g.bool_with(0.5) {
        Some(if has_mode_type {
            json!({
                "properties": { "mode": { "$ref": "#/$defs/Mode" } },
                "required": ["mode"],
                "type": "object"
            })
        } else {
            json!({
                "properties": { "on": { "type": "boolean" } },
                "required": ["on"],
                "type": "object"
            })
        })
    } else {
        None
    };
    capabilities.push(CapabilitySpec {
        id: "device.mode.set".into(),
        description: "Set the operating mode of the device.".into(),
        audience: mode_aud,
        input: Some(json!({
            "properties": Value::Object(mode_props),
            "required": ["mode"],
            "type": "object"
        })),
        output: if g.bool_with(0.5) {
            Some(json!({
                "properties": { "applied": { "type": "boolean" } },
                "required": ["applied"],
                "type": "object"
            }))
        } else {
            None
        },
        failures,
        read_only: false,
        destructive: if g.bool_with(0.5) {
            Some(g.bool())
        } else {
            None
        },
        idempotent: if g.bool_with(0.5) { Some(true) } else { None },
        state,
    });

    if g.bool_with(0.75) {
        capabilities.push(CapabilitySpec {
            id: "device.status".into(),
            description: "Read the current status of the device.".into(),
            audience: pick_audience(g),
            input: None,
            output: Some(if has_reading_type {
                json!({ "$ref": "#/$defs/Reading" })
            } else {
                json!({
                    "properties": { "ok": { "type": "boolean" } },
                    "required": ["ok"],
                    "type": "object"
                })
            }),
            failures: vec![],
            read_only: true,
            destructive: None,
            idempotent: None,
            state: None,
        });
    }

    if g.bool_with(0.6) {
        capabilities.push(CapabilitySpec {
            id: "device.note.send".into(),
            description: "Send a note to the device display.".into(),
            audience: pick_audience(g),
            input: Some(if has_note_type {
                json!({ "$ref": "#/$defs/Note" })
            } else {
                json!({
                    "properties": {
                        "loud": { "type": "boolean" },
                        "text": { "type": "string" }
                    },
                    "required": ["text"],
                    "type": "object"
                })
            }),
            output: Some(json!({ "type": "string" })),
            failures: vec![],
            read_only: false,
            destructive: Some(false),
            idempotent: Some(false),
            state: None,
        });
    }

    let mut events = Vec::new();
    if g.bool_with(0.7) {
        events.push(EventSpec {
            id: "device.readings".into(),
            description: "Emit a reading when the sensor reports a new value.".into(),
            audience: pick_audience(g),
            input: if g.bool_with(0.5) {
                Some(json!({
                    "properties": {
                        "room": { "type": "string", "x-mcp-header": "Room" }
                    },
                    "type": "object"
                }))
            } else {
                None
            },
            payload: Some(if has_reading_type {
                json!({ "$ref": "#/$defs/Reading" })
            } else {
                json!({
                    "properties": { "value": { "type": "integer" } },
                    "required": ["value"],
                    "type": "object"
                })
            }),
        });
    }

    if let Some(cli_target) = targets.iter_mut().find(|t| t.name == "cli") {
        let mode_in_cli = capabilities
            .iter()
            .any(|c| c.id == "device.mode.set" && c.audience.iter().any(|a| a == "cli"));
        if mode_in_cli && g.bool_with(0.65) {
            let mut fixed = Map::new();
            fixed.insert("mode".into(), json!("cool"));
            cli_target.cli_aliases.push(CliAliasSpec {
                name: "cool".into(),
                is_event: false,
                target_id: "device.mode.set".into(),
                fixed_input: Some(fixed),
                arguments: vec![],
            });
            if g.bool_with(0.5) {
                cli_target.cli_aliases.push(CliAliasSpec {
                    name: "set-mode".into(),
                    is_event: false,
                    target_id: "device.mode.set".into(),
                    fixed_input: None,
                    arguments: vec!["mode".into()],
                });
            }
            if g.bool_with(0.4) {
                cli_target.cli_default = Some("cool".into());
            }
        }
        let status_in_cli = capabilities
            .iter()
            .any(|c| c.id == "device.status" && c.audience.iter().any(|a| a == "cli"));
        if status_in_cli && g.bool_with(0.5) {
            cli_target.cli_aliases.push(CliAliasSpec {
                name: "--status".into(),
                is_event: false,
                target_id: "device.status".into(),
                fixed_input: None,
                arguments: vec![],
            });
        }
        let note_in_cli = capabilities
            .iter()
            .any(|c| c.id == "device.note.send" && c.audience.iter().any(|a| a == "cli"));
        if note_in_cli && g.bool_with(0.5) {
            cli_target.cli_aliases.push(CliAliasSpec {
                name: "note add".into(),
                is_event: false,
                target_id: "device.note.send".into(),
                fixed_input: None,
                arguments: vec!["text".into()],
            });
        }
        let readings_in_cli = events
            .iter()
            .any(|e| e.id == "device.readings" && e.audience.iter().any(|a| a == "cli"));
        if readings_in_cli && g.bool_with(0.5) {
            cli_target.cli_aliases.push(CliAliasSpec {
                name: "readings".into(),
                is_event: true,
                target_id: "device.readings".into(),
                fixed_input: None,
                arguments: vec![],
            });
        }
    }

    let mutation = if g.bool_with(0.2) {
        match g.int(0u8..=8) {
            0 => CatalogMutation::DuplicateTarget,
            1 => CatalogMutation::MalformedId,
            2 => CatalogMutation::BlankDescription,
            3 => CatalogMutation::UndeclaredAudienceTarget,
            4 => CatalogMutation::NonObjectInput,
            5 => CatalogMutation::NonObjectPayload,
            6 => CatalogMutation::UnknownTypeRef,
            7 => CatalogMutation::CapabilityEventCollision,
            _ => CatalogMutation::EmptySurfaces,
        }
    } else {
        CatalogMutation::None
    };

    CatalogSpec {
        title,
        description,
        targets,
        types,
        capabilities,
        events,
        mutation,
    }
}

fn shrink_catalog_spec(
    spec: &CatalogSpec,
    visit: &mut dyn FnMut(CatalogSpec) -> ControlFlow<()>,
) -> ControlFlow<()> {
    let orig_size = catalog_size(spec);
    let mut emit = |cand: CatalogSpec| -> ControlFlow<()> {
        if is_valid_catalog_spec(&cand) && catalog_size(&cand) < orig_size {
            visit(cand)?;
        }
        ControlFlow::Continue(())
    };

    if spec.mutation != CatalogMutation::None {
        let mut clean = spec.clone();
        clean.mutation = CatalogMutation::None;
        emit(clean)?;
    }
    if spec.title.is_some() {
        let mut next = spec.clone();
        next.title = None;
        emit(next)?;
    }
    if spec.description.is_some() {
        let mut next = spec.clone();
        next.description = None;
        emit(next)?;
    }
    if !spec.events.is_empty() {
        for i in 0..spec.events.len() {
            let mut next = spec.clone();
            let removed_id = next.events.remove(i).id;
            for target in &mut next.targets {
                target
                    .cli_aliases
                    .retain(|a| !(a.is_event && a.target_id == removed_id));
                if let Some(def) = &target.cli_default
                    && !target.cli_aliases.iter().any(|a| &a.name == def)
                {
                    target.cli_default = None;
                }
            }
            emit(next)?;
        }
    }
    if spec.capabilities.len() > 1 {
        for i in 0..spec.capabilities.len() {
            let mut next = spec.clone();
            let removed_id = next.capabilities.remove(i).id;
            for target in &mut next.targets {
                target
                    .cli_aliases
                    .retain(|a| !(!a.is_event && a.target_id == removed_id));
                if let Some(def) = &target.cli_default
                    && !target.cli_aliases.iter().any(|a| &a.name == def)
                {
                    target.cli_default = None;
                }
            }
            emit(next)?;
        }
    }
    for i in 0..spec.targets.len() {
        if spec.targets[i].cli_default.is_some() {
            let mut next = spec.clone();
            next.targets[i].cli_default = None;
            emit(next)?;
        }
        if !spec.targets[i].cli_aliases.is_empty() {
            let mut next = spec.clone();
            next.targets[i].cli_aliases.pop();
            if let Some(def) = &next.targets[i].cli_default
                && !next.targets[i].cli_aliases.iter().any(|a| &a.name == def)
            {
                next.targets[i].cli_default = None;
            }
            emit(next)?;
        }
        if !spec.targets[i].mcp_skills.is_empty() {
            let mut next = spec.clone();
            next.targets[i].mcp_skills.pop();
            emit(next)?;
        }
        if spec.targets[i].description.is_some() {
            let mut next = spec.clone();
            next.targets[i].description = None;
            emit(next)?;
        }
    }
    for i in 0..spec.capabilities.len() {
        if !spec.capabilities[i].failures.is_empty() {
            let mut next = spec.clone();
            next.capabilities[i].failures.clear();
            emit(next)?;
        }
        if spec.capabilities[i].state.is_some() {
            let mut next = spec.clone();
            next.capabilities[i].state = None;
            emit(next)?;
        }
        if spec.capabilities[i].output.is_some() {
            let mut next = spec.clone();
            next.capabilities[i].output = None;
            emit(next)?;
        }
    }
    ControlFlow::Continue(())
}

fn mutate_catalog_spec(spec: &CatalogSpec, g: &mut Source) -> CatalogSpec {
    let mut next = spec.clone();
    match g.int(0u8..=4) {
        0 => {
            next.title = if next.title.is_some() {
                None
            } else {
                Some("Mutated".into())
            };
        }
        1 => {
            next.description = if next.description.is_some() {
                None
            } else {
                Some("Mutated description.".into())
            };
        }
        2 => {
            next.mutation = match g.int(0u8..=4) {
                0 => CatalogMutation::None,
                1 => CatalogMutation::MalformedId,
                2 => CatalogMutation::BlankDescription,
                3 => CatalogMutation::UndeclaredAudienceTarget,
                _ => CatalogMutation::NonObjectInput,
            };
        }
        3 if !next.capabilities.is_empty() => {
            let idx = g.index(next.capabilities.len());
            next.capabilities[idx].read_only = !next.capabilities[idx].read_only;
        }
        _ => return generate_catalog_spec(g),
    }
    if is_valid_catalog_spec(&next) {
        next
    } else {
        generate_catalog_spec(g)
    }
}

pub fn catalog_spec_gen() -> BoxGen<CatalogSpec> {
    generate_catalog_spec
        .with_shrink(shrink_catalog_spec)
        .with_mutate(mutate_catalog_spec)
        .boxed()
}

fn materialize_wire_spec(spec: &CatalogSpec) -> Value {
    let mut targets: Vec<Value> = spec
        .targets
        .iter()
        .map(|t| {
            let mut options = Map::new();
            if !t.mcp_skills.is_empty() {
                options.insert("mcp".into(), json!({ "skills": t.mcp_skills }));
            }
            if !t.cli_aliases.is_empty() || t.cli_default.is_some() {
                let mut cli = Map::new();
                if !t.cli_aliases.is_empty() {
                    let mut aliases = Map::new();
                    for a in &t.cli_aliases {
                        let mut entry = Map::new();
                        if a.is_event {
                            entry.insert("event".into(), json!(a.target_id));
                        } else {
                            entry.insert("capability".into(), json!(a.target_id));
                        }
                        if let Some(fixed) = &a.fixed_input {
                            entry.insert("input".into(), Value::Object(fixed.clone()));
                        }
                        if !a.arguments.is_empty() {
                            entry.insert("arguments".into(), json!(a.arguments));
                        }
                        aliases.insert(a.name.clone(), Value::Object(entry));
                    }
                    cli.insert("aliases".into(), Value::Object(aliases));
                }
                if let Some(def) = &t.cli_default {
                    cli.insert("default".into(), json!(def));
                }
                options.insert("cli".into(), Value::Object(cli));
            }
            let mut obj = Map::new();
            obj.insert("name".into(), json!(t.name));
            obj.insert("surfaces".into(), json!(t.surfaces));
            if let Some(desc) = &t.description {
                obj.insert("description".into(), json!(desc));
            }
            if !options.is_empty() {
                obj.insert("options".into(), Value::Object(options));
            }
            Value::Object(obj)
        })
        .collect();

    let types: Vec<Value> = spec
        .types
        .iter()
        .map(|ty| json!({ "name": ty.name, "schema": ty.schema }))
        .collect();

    let mut capabilities: Vec<Value> = spec
        .capabilities
        .iter()
        .map(|c| {
            let mut obj = Map::new();
            obj.insert("id".into(), json!(c.id));
            obj.insert("description".into(), json!(c.description));
            obj.insert("audience".into(), json!(c.audience));
            if let Some(input) = &c.input {
                obj.insert("input".into(), input.clone());
            }
            if let Some(output) = &c.output {
                obj.insert("output".into(), output.clone());
            }
            if !c.failures.is_empty() {
                let fs: Vec<Value> = c
                    .failures
                    .iter()
                    .map(|f| json!({ "tag": f.tag, "schema": f.schema }))
                    .collect();
                obj.insert("failures".into(), Value::Array(fs));
            }
            if c.read_only {
                obj.insert("readOnly".into(), json!(true));
            }
            if let Some(d) = c.destructive {
                obj.insert("destructive".into(), json!(d));
            }
            if let Some(i) = c.idempotent {
                obj.insert("idempotent".into(), json!(i));
            }
            if let Some(state) = &c.state {
                obj.insert("state".into(), state.clone());
            }
            Value::Object(obj)
        })
        .collect();

    let mut events: Vec<Value> = spec
        .events
        .iter()
        .map(|e| {
            let mut obj = Map::new();
            obj.insert("id".into(), json!(e.id));
            obj.insert("description".into(), json!(e.description));
            obj.insert("audience".into(), json!(e.audience));
            if let Some(input) = &e.input {
                obj.insert("input".into(), input.clone());
            }
            if let Some(payload) = &e.payload {
                obj.insert("payload".into(), payload.clone());
            }
            Value::Object(obj)
        })
        .collect();

    match spec.mutation {
        CatalogMutation::None => {}
        CatalogMutation::DuplicateTarget => {
            if let Some(first) = targets.first().cloned() {
                targets.push(first);
            }
        }
        CatalogMutation::MalformedId => {
            if let Some(first) = capabilities.first_mut() {
                first["id"] = json!("BadId");
            }
        }
        CatalogMutation::BlankDescription => {
            if let Some(first) = capabilities.first_mut() {
                first["description"] = json!("   ");
            }
        }
        CatalogMutation::UndeclaredAudienceTarget => {
            if let Some(first) = capabilities.first_mut() {
                first["audience"] = json!(["ghost-target"]);
            }
        }
        CatalogMutation::NonObjectInput => {
            if let Some(first) = capabilities.first_mut() {
                first["input"] = json!({ "type": "string" });
            }
        }
        CatalogMutation::NonObjectPayload => {
            events.push(json!({
                "id": "device.bad-payload",
                "description": "An event with a non-object payload.",
                "audience": [],
                "payload": { "type": "integer" }
            }));
        }
        CatalogMutation::UnknownTypeRef => {
            if let Some(first) = capabilities.first_mut() {
                first["output"] = json!({ "$ref": "#/$defs/DoesNotExist" });
            }
        }
        CatalogMutation::CapabilityEventCollision => {
            let cap_id = capabilities[0]["id"].as_str().unwrap().to_owned();
            events.push(json!({
                "id": cap_id,
                "description": "Collides with capability.",
                "audience": []
            }));
        }
        CatalogMutation::EmptySurfaces => {
            if let Some(first) = targets.first_mut() {
                first["surfaces"] = json!([]);
            }
        }
    }

    let mut root = Map::new();
    if let Some(title) = &spec.title {
        root.insert("title".into(), json!(title));
    }
    if let Some(desc) = &spec.description {
        root.insert("description".into(), json!(desc));
    }
    root.insert("targets".into(), Value::Array(targets));
    root.insert("types".into(), Value::Array(types));
    root.insert("capabilities".into(), Value::Array(capabilities));
    root.insert("events".into(), Value::Array(events));
    Value::Object(root)
}

pub fn build_catalog_rust(wire: &Value) -> Result<String, String> {
    let mut catalog = Catalog::new(
        wire.get("title").and_then(Value::as_str),
        wire.get("description").and_then(Value::as_str),
    );
    if let Some(targets) = wire.get("targets").and_then(Value::as_array) {
        for t in targets {
            let name = t["name"].as_str().unwrap_or("");
            let surfaces = t["surfaces"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            catalog.target(
                name,
                Target {
                    surfaces,
                    description: t
                        .get("description")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                    options: t.get("options").cloned(),
                },
            );
        }
    }
    if let Some(types) = wire.get("types").and_then(Value::as_array) {
        for ty in types {
            let name = ty["name"].as_str().unwrap_or("");
            catalog.r#type(name, ty["schema"].clone());
        }
    }
    if let Some(caps) = wire.get("capabilities").and_then(Value::as_array) {
        for c in caps {
            let id = c["id"].as_str().unwrap_or("");
            let audience = c["audience"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            let failures = c
                .get("failures")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .map(|f| {
                            (
                                f["tag"].as_str().unwrap_or("").to_owned(),
                                f["schema"].clone(),
                            )
                        })
                        .collect()
                })
                .unwrap_or_default();
            catalog.capability(
                id,
                Capability {
                    description: c["description"].as_str().unwrap_or("").to_owned(),
                    audience,
                    input: c.get("input").cloned(),
                    output: c.get("output").cloned(),
                    failures,
                    read_only: c.get("readOnly").and_then(Value::as_bool).unwrap_or(false),
                    destructive: c.get("destructive").and_then(Value::as_bool),
                    idempotent: c.get("idempotent").and_then(Value::as_bool),
                    state: c.get("state").cloned(),
                },
            );
        }
    }
    if let Some(events) = wire.get("events").and_then(Value::as_array) {
        for e in events {
            let id = e["id"].as_str().unwrap_or("");
            let audience = e["audience"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            catalog.event(
                id,
                Event {
                    description: e["description"].as_str().unwrap_or("").to_owned(),
                    audience,
                    input: e.get("input").cloned(),
                    payload: e.get("payload").cloned(),
                },
            );
        }
    }
    catalog.render().map_err(|problems| problems.join("; "))
}

fn pkl_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

fn pkl_property_key(key: &str) -> String {
    const KEYWORDS: &[&str] = &[
        "abstract",
        "amends",
        "as",
        "class",
        "const",
        "else",
        "enum",
        "extends",
        "external",
        "false",
        "fixed",
        "for",
        "function",
        "hidden",
        "if",
        "import",
        "in",
        "is",
        "let",
        "local",
        "module",
        "new",
        "nothing",
        "null",
        "open",
        "out",
        "outer",
        "read",
        "super",
        "this",
        "throw",
        "trace",
        "true",
        "typealias",
        "when",
    ];
    let is_ident = !key.is_empty()
        && key
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if !is_ident {
        format!("[{}]", pkl_string(key))
    } else if KEYWORDS.contains(&key) {
        format!("`{key}`")
    } else {
        key.to_owned()
    }
}

fn json_to_pkl(value: &Value) -> String {
    match value {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => pkl_string(s),
        Value::Array(items) => {
            let inner: Vec<String> = items.iter().map(json_to_pkl).collect();
            format!("new Listing {{ {} }}", inner.join("; "))
        }
        Value::Object(map) => {
            let inner: Vec<String> = map
                .iter()
                .map(|(k, v)| format!("{} = {}", pkl_property_key(k), json_to_pkl(v)))
                .collect();
            format!("new Dynamic {{ {} }}", inner.join("; "))
        }
    }
}

fn render_pkl_source(wire: &Value) -> String {
    let catalog_pkl = repo_root().join("packages/catalog/pkl/Catalog.pkl");
    let mut lines = vec![format!(
        "amends {}",
        pkl_string(&catalog_pkl.to_string_lossy())
    )];

    if let Some(title) = wire.get("title").and_then(Value::as_str) {
        lines.push(format!("title = {}", pkl_string(title)));
    }
    if let Some(desc) = wire.get("description").and_then(Value::as_str) {
        lines.push(format!("description = {}", pkl_string(desc)));
    }

    lines.push("targets {".into());
    if let Some(targets) = wire.get("targets").and_then(Value::as_array) {
        for t in targets {
            let name = t["name"].as_str().unwrap_or("");
            lines.push(format!("  [{}] {{", pkl_string(name)));
            let surfaces: Vec<String> = t["surfaces"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(pkl_string)
                        .collect()
                })
                .unwrap_or_default();
            lines.push(format!("    surfaces {{ {} }}", surfaces.join("; ")));
            if let Some(desc) = t.get("description").and_then(Value::as_str) {
                lines.push(format!("    description = {}", pkl_string(desc)));
            }
            if let Some(opts) = t.get("options").and_then(Value::as_object) {
                let mut rest = opts.clone();
                if let Some(cli) = rest.remove("cli").and_then(|v| v.as_object().cloned()) {
                    lines.push("    cli {".into());
                    if let Some(aliases) = cli.get("aliases").and_then(Value::as_object) {
                        lines.push("      aliases {".into());
                        for (alias_name, alias_val) in aliases {
                            lines.push(format!("        [{}] {{", pkl_string(alias_name)));
                            if let Some(cap) = alias_val.get("capability").and_then(Value::as_str) {
                                lines.push(format!("          capability = {}", pkl_string(cap)));
                            }
                            if let Some(ev) = alias_val.get("event").and_then(Value::as_str) {
                                lines.push(format!("          event = {}", pkl_string(ev)));
                            }
                            if let Some(inp) = alias_val.get("input") {
                                lines.push(format!("          input = {}", json_to_pkl(inp)));
                            }
                            if let Some(args) = alias_val.get("arguments").and_then(Value::as_array)
                            {
                                let items: Vec<String> = args
                                    .iter()
                                    .filter_map(Value::as_str)
                                    .map(pkl_string)
                                    .collect();
                                lines.push(format!(
                                    "          arguments {{ {} }}",
                                    items.join("; ")
                                ));
                            }
                            lines.push("        }".into());
                        }
                        lines.push("      }".into());
                    }
                    if let Some(def) = cli.get("default").and_then(Value::as_str) {
                        lines.push(format!("      default = {}", pkl_string(def)));
                    }
                    lines.push("    }".into());
                }
                if !rest.is_empty() {
                    lines.push(format!(
                        "    options = {}",
                        json_to_pkl(&Value::Object(rest))
                    ));
                }
            }
            lines.push("  }".into());
        }
    }
    lines.push("}".into());

    if let Some(types) = wire.get("types").and_then(Value::as_array)
        && !types.is_empty()
    {
        lines.push("types {".into());
        for ty in types {
            let name = ty["name"].as_str().unwrap_or("");
            lines.push(format!(
                "  [{}] = {}",
                pkl_string(name),
                json_to_pkl(&ty["schema"])
            ));
        }
        lines.push("}".into());
    }

    lines.push("capabilities {".into());
    if let Some(caps) = wire.get("capabilities").and_then(Value::as_array) {
        for c in caps {
            let id = c["id"].as_str().unwrap_or("");
            let desc = c["description"].as_str().unwrap_or("");
            let aud: Vec<String> = c["audience"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(pkl_string)
                        .collect()
                })
                .unwrap_or_default();
            lines.push(format!("  [{}] {{", pkl_string(id)));
            lines.push(format!("    description = {}", pkl_string(desc)));
            lines.push(format!("    audience {{ {} }}", aud.join("; ")));
            if let Some(inp) = c.get("input") {
                lines.push(format!("    input = {}", json_to_pkl(inp)));
            }
            if let Some(out) = c.get("output") {
                lines.push(format!("    output = {}", json_to_pkl(out)));
            }
            if let Some(failures) = c.get("failures").and_then(Value::as_array)
                && !failures.is_empty()
            {
                lines.push("    failures {".into());
                for f in failures {
                    let tag = f["tag"].as_str().unwrap_or("");
                    lines.push(format!(
                        "      [{}] = {}",
                        pkl_string(tag),
                        json_to_pkl(&f["schema"])
                    ));
                }
                lines.push("    }".into());
            }
            if c.get("readOnly").and_then(Value::as_bool) == Some(true) {
                lines.push("    readOnly = true".into());
            }
            if let Some(d) = c.get("destructive").and_then(Value::as_bool) {
                lines.push(format!("    destructive = {d}"));
            }
            if let Some(i) = c.get("idempotent").and_then(Value::as_bool) {
                lines.push(format!("    idempotent = {i}"));
            }
            if let Some(state) = c.get("state") {
                lines.push(format!("    state = {}", json_to_pkl(state)));
            }
            lines.push("  }".into());
        }
    }
    lines.push("}".into());

    if let Some(events) = wire.get("events").and_then(Value::as_array)
        && !events.is_empty()
    {
        lines.push("events {".into());
        for e in events {
            let id = e["id"].as_str().unwrap_or("");
            let desc = e["description"].as_str().unwrap_or("");
            let aud: Vec<String> = e["audience"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(pkl_string)
                        .collect()
                })
                .unwrap_or_default();
            lines.push(format!("  [{}] {{", pkl_string(id)));
            lines.push(format!("    description = {}", pkl_string(desc)));
            lines.push(format!("    audience {{ {} }}", aud.join("; ")));
            if let Some(inp) = e.get("input") {
                lines.push(format!("    input = {}", json_to_pkl(inp)));
            }
            if let Some(payload) = e.get("payload") {
                lines.push(format!("    payload = {}", json_to_pkl(payload)));
            }
            lines.push("  }".into());
        }
        lines.push("}".into());
    }

    lines.join("\n") + "\n"
}

pub struct CatalogDrivers {
    ts: Mutex<JsonLineWorker>,
    python: Mutex<JsonLineWorker>,
    go: Mutex<JsonLineWorker>,
    scratch_dir: std::path::PathBuf,
}

impl Default for CatalogDrivers {
    fn default() -> Self {
        Self::new()
    }
}

impl CatalogDrivers {
    pub fn new() -> Self {
        let scratch_dir = repo_root()
            .join("explore/target/explore-pkl")
            .join(Uuid::new_v4().simple().to_string());
        std::fs::create_dir_all(&scratch_dir).expect("create pkl scratch dir");
        CatalogDrivers {
            ts: Mutex::new(spawn_node_worker(&["catalog-ts"])),
            python: Mutex::new(spawn_catalog_python_worker()),
            go: Mutex::new(spawn_catalog_go_worker()),
            scratch_dir,
        }
    }

    pub fn build_ts(&self, wire: &Value) -> Result<String, String> {
        let reply = self
            .ts
            .lock()
            .unwrap()
            .call(&json!({ "op": "build", "spec": wire }));
        if reply["ok"].as_bool() == Some(true) {
            Ok(reply["rendered"].as_str().unwrap_or("").to_owned())
        } else {
            Err(reply["error"].as_str().unwrap_or("ts error").to_owned())
        }
    }

    pub fn build_python(&self, wire: &Value) -> Result<String, String> {
        let reply = self.python.lock().unwrap().call(&json!({ "spec": wire }));
        if reply["ok"].as_bool() == Some(true) {
            Ok(reply["rendered"].as_str().unwrap_or("").to_owned())
        } else {
            Err(reply["error"].as_str().unwrap_or("python error").to_owned())
        }
    }

    pub fn build_go(&self, wire: &Value) -> Result<String, String> {
        let reply = self.go.lock().unwrap().call(&json!({ "spec": wire }));
        if reply["ok"].as_bool() == Some(true) {
            Ok(reply["rendered"].as_str().unwrap_or("").to_owned())
        } else {
            Err(reply["error"].as_str().unwrap_or("go error").to_owned())
        }
    }

    pub fn build_pkl(&self, wire: &Value) -> Result<String, String> {
        let pkl_file = self.scratch_dir.join("catalog.pkl");
        let source = render_pkl_source(wire);
        std::fs::write(&pkl_file, source).map_err(|err| format!("write pkl: {err}"))?;
        let output = Command::new("pkl")
            .args(["eval", "-f", "json"])
            .arg(&pkl_file)
            .output()
            .map_err(|err| format!("spawn pkl: {err}"))?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).into_owned());
        }
        let raw_json = String::from_utf8_lossy(&output.stdout).into_owned();
        let reply = self
            .ts
            .lock()
            .unwrap()
            .call(&json!({ "op": "format", "json": raw_json }));
        if reply["ok"].as_bool() == Some(true) {
            Ok(reply["rendered"].as_str().unwrap_or("").to_owned())
        } else {
            Err(reply["error"].as_str().unwrap_or("format error").to_owned())
        }
    }

    pub fn check_catalog(&self, rendered: &str) -> Result<(), Vec<String>> {
        let reply = self
            .ts
            .lock()
            .unwrap()
            .call(&json!({ "op": "check", "json": rendered }));
        if reply["ok"].as_bool() == Some(true) {
            Ok(())
        } else {
            let errors = reply["errors"]
                .as_array()
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_else(|| vec!["acid-cat check failed".to_owned()]);
            Err(errors)
        }
    }

    pub fn verify_spec(&self, spec: &CatalogSpec) {
        self.verify_spec_with_mutator(spec, None);
    }

    pub fn verify_spec_with_mutator(
        &self,
        spec: &CatalogSpec,
        mutate_rust_output: Option<&dyn Fn(String) -> String>,
    ) {
        let wire = materialize_wire_spec(spec);
        let rust_res = build_catalog_rust(&wire).map(|out| match mutate_rust_output {
            Some(f) => f(out),
            None => out,
        });
        let ts_res = self.build_ts(&wire);
        let py_res = self.build_python(&wire);
        let go_res = self.build_go(&wire);
        let pkl_res = self.build_pkl(&wire);

        if spec.mutation == CatalogMutation::None {
            let rust_json = rust_res.unwrap_or_else(|err| {
                panic!("catalog-rust rejected valid catalog: {err}\nspec: {spec:?}")
            });
            let ts_json = ts_res.unwrap_or_else(|err| {
                panic!("catalog-ts rejected valid catalog: {err}\nspec: {spec:?}")
            });
            let py_json = py_res.unwrap_or_else(|err| {
                panic!("catalog-python rejected valid catalog: {err}\nspec: {spec:?}")
            });
            let go_json = go_res.unwrap_or_else(|err| {
                panic!("catalog-go rejected valid catalog: {err}\nspec: {spec:?}")
            });
            let pkl_json = pkl_res.unwrap_or_else(|err| {
                panic!("catalog-pkl rejected valid catalog: {err}\nspec: {spec:?}")
            });

            assert_eq!(ts_json, rust_json, "catalog-ts differs from catalog-rust");
            assert_eq!(
                py_json, rust_json,
                "catalog-python differs from catalog-rust"
            );
            assert_eq!(go_json, rust_json, "catalog-go differs from catalog-rust");
            assert_eq!(pkl_json, rust_json, "catalog-pkl differs from catalog-rust");

            if let Err(errors) = self.check_catalog(&rust_json) {
                panic!(
                    "acid-cat check rejected valid catalog:\nerrors: {errors:?}\ncatalog:\n{rust_json}"
                );
            }
        } else {
            assert!(
                rust_res.is_err(),
                "catalog-rust accepted invalid catalog ({:?})",
                spec.mutation
            );
            assert!(
                ts_res.is_err(),
                "catalog-ts accepted invalid catalog ({:?})",
                spec.mutation
            );
            assert!(
                py_res.is_err(),
                "catalog-python accepted invalid catalog ({:?})",
                spec.mutation
            );
            assert!(
                go_res.is_err(),
                "catalog-go accepted invalid catalog ({:?})",
                spec.mutation
            );
            if let Ok(pkl_json) = pkl_res {
                assert!(
                    self.check_catalog(&pkl_json).is_err(),
                    "acid-cat check accepted invalid pkl catalog ({:?}):\n{pkl_json}",
                    spec.mutation
                );
            }
        }
    }
}

impl Drop for CatalogDrivers {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.scratch_dir);
    }
}
