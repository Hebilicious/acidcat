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
    JsonLineWorker, spawn_catalog_blood_worker, spawn_catalog_go_worker,
    spawn_catalog_python_worker, spawn_node_worker,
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
    const ALL_MUTATED: [CatalogMutation; 9] = [
        CatalogMutation::DuplicateTarget,
        CatalogMutation::MalformedId,
        CatalogMutation::BlankDescription,
        CatalogMutation::UndeclaredAudienceTarget,
        CatalogMutation::NonObjectInput,
        CatalogMutation::NonObjectPayload,
        CatalogMutation::UnknownTypeRef,
        CatalogMutation::CapabilityEventCollision,
        CatalogMutation::EmptySurfaces,
    ];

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
    pub cli_flag_sets: Vec<CliFlagSetSpec>,
    pub cli_default: Option<String>,
    pub cli_generic: Option<Value>,
}

impl TargetSpec {
    fn new(name: &str, surfaces: &[&str]) -> Self {
        TargetSpec {
            name: name.into(),
            surfaces: surfaces.iter().map(|s| (*s).to_owned()).collect(),
            description: None,
            mcp_skills: vec![],
            cli_aliases: vec![],
            cli_flag_sets: vec![],
            cli_default: None,
            cli_generic: None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CliFlagSetSpec {
    pub target_id: String,
    pub property: String,
    pub primary: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CliAliasSpec {
    pub name: String,
    pub is_event: bool,
    pub target_id: String,
    pub fixed_input: Option<Map<String, Value>>,
    pub arguments: Vec<String>,
}

impl CliAliasSpec {
    fn new(name: &str, is_event: bool, target_id: &str, arguments: &[&str]) -> Self {
        CliAliasSpec {
            name: name.into(),
            is_event,
            target_id: target_id.into(),
            fixed_input: None,
            arguments: arguments.iter().map(|s| (*s).to_owned()).collect(),
        }
    }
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
    let opt_str = |s: &Option<String>| s.as_ref().map_or(0, |v| 1 + v.len() as u64);
    let mut size: u64 =
        spec.mutation.rank() * 100 + opt_str(&spec.title) + opt_str(&spec.description);
    for t in &spec.targets {
        size += 5
            + t.name.len() as u64
            + t.surfaces.len() as u64
            + opt_str(&t.description)
            + t.mcp_skills.len() as u64 * 2
            + t.cli_aliases.len() as u64 * 4
            + t.cli_flag_sets.len() as u64 * 4
            + u64::from(t.cli_default.is_some())
            + u64::from(t.cli_generic.is_some()) * 2;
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
    if spec.targets.is_empty()
        || spec.targets.len() > 5
        || spec.capabilities.is_empty()
        || spec.capabilities.len() > 5
        || spec.events.len() > 3
        || spec.types.len() > 4
    {
        return false;
    }
    let target_names: BTreeSet<&str> = spec.targets.iter().map(|t| t.name.as_str()).collect();
    let type_names: BTreeSet<&str> = spec.types.iter().map(|t| t.name.as_str()).collect();
    let cap_ids: BTreeSet<&str> = spec.capabilities.iter().map(|c| c.id.as_str()).collect();
    let ev_ids: BTreeSet<&str> = spec.events.iter().map(|e| e.id.as_str()).collect();
    if target_names.len() != spec.targets.len()
        || type_names.len() != spec.types.len()
        || cap_ids.len() != spec.capabilities.len()
        || ev_ids.len() != spec.events.len()
        || !cap_ids.is_disjoint(&ev_ids)
    {
        return false;
    }
    let valid_entry = |desc: &str, aud: &[String]| {
        !desc.trim().is_empty() && aud.iter().all(|a| target_names.contains(a.as_str()))
    };
    if !spec
        .capabilities
        .iter()
        .all(|c| valid_entry(&c.description, &c.audience))
        || !spec
            .events
            .iter()
            .all(|e| valid_entry(&e.description, &e.audience))
    {
        return false;
    }
    spec.targets.iter().all(|target| {
        !target.surfaces.is_empty()
            && target.cli_aliases.iter().all(|alias| {
                let ids = if alias.is_event { &ev_ids } else { &cap_ids };
                ids.contains(alias.target_id.as_str())
            })
            && target
                .cli_flag_sets
                .iter()
                .all(|fs| cap_ids.contains(fs.target_id.as_str()))
            && target
                .cli_default
                .as_ref()
                .is_none_or(|def| target.cli_aliases.iter().any(|a| &a.name == def))
    })
}

fn generate_catalog_spec(g: &mut Source) -> CatalogSpec {
    let title = g
        .bool_with(0.6)
        .then(|| ["Thermostat", "Lamp", "Sensor Hub", "Garage"][g.index(4)].to_owned());
    let description = g.bool_with(0.6).then(|| "Control a small device.".into());

    let mut targets = Vec::new();
    let (include_cli, include_mcp, include_api, include_app) = (
        g.bool_with(0.75),
        g.bool_with(0.75),
        g.bool_with(0.65),
        g.bool_with(0.5),
    );
    if include_cli || (!include_mcp && !include_api && !include_app) {
        let mut t = TargetSpec::new("cli", &["cli"]);
        t.description = g
            .bool_with(0.4)
            .then(|| "Operators on the command line.".into());
        targets.push(t);
    }
    if include_mcp {
        let mut t = TargetSpec::new("mcp", &["mcp"]);
        if g.bool_with(0.6) {
            t.mcp_skills.push("device-guide".into());
            if g.bool_with(0.4) {
                t.mcp_skills.push("safety-notes".into());
            }
        }
        targets.push(t);
    }
    if include_api {
        targets.push(TargetSpec::new("api", &["http"]));
    }
    if include_app {
        let surfaces: &[&str] = if g.bool() {
            &["typescript", "webmcp"]
        } else {
            &["rust"]
        };
        targets.push(TargetSpec::new("app", surfaces));
    }

    let mut types = Vec::new();
    let has_mode_type = g.bool_with(0.7);
    if has_mode_type {
        types.push(TypeSpec {
            name: "Mode".into(),
            schema: json!({ "enum": ["auto", "cool", "heat"], "type": "string" }),
        });
    }
    let has_note_type = g.bool_with(0.6);
    if has_note_type {
        types.push(TypeSpec {
            name: "Note".into(),
            schema: json!({
                "properties": { "loud": { "type": "boolean" }, "text": { "type": "string" } },
                "required": ["text"],
                "type": "object"
            }),
        });
    }
    let has_reading_type = g.bool_with(0.5);
    if has_reading_type {
        let mut reading_props = Map::from_iter([
            ("celsius".into(), json!({ "type": "number" })),
            ("room".into(), json!({ "type": "string" })),
        ]);
        if g.bool_with(0.5) {
            reading_props.insert("note".into(), json!({ "type": ["string", "null"] }));
        }
        types.push(TypeSpec {
            name: "Reading".into(),
            schema: json!({
                "properties": Value::Object(reading_props),
                "required": ["celsius", "room"],
                "type": "object"
            }),
        });
    }

    let target_names: Vec<String> = targets.iter().map(|t| t.name.clone()).collect();
    let pick_audience = |g: &mut Source| -> Vec<String> {
        target_names
            .iter()
            .filter(|_| g.bool_with(0.65))
            .cloned()
            .collect()
    };

    let mut mode_aud = pick_audience(g);
    if mode_aud.is_empty() {
        mode_aud.push(target_names[0].clone());
    }
    let mode_prop = if has_mode_type {
        json!({ "$ref": "#/$defs/Mode" })
    } else if g.bool_with(0.5) {
        json!({ "enum": ["auto", "cool", "heat"], "type": "string", "x-mcp-header": "Mode" })
    } else {
        json!({ "enum": ["auto", "cool", "heat"], "type": "string" })
    };
    let mut mode_props = Map::from_iter([("mode".into(), mode_prop)]);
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
    let has_tls_flag_set = g.bool_with(0.45);
    if has_tls_flag_set {
        mode_props.insert(
            "tls".into(),
            json!({
                "properties": {
                    "cert": { "type": "string" },
                    "key": { "type": "string" }
                },
                "required": ["cert"],
                "title": "TLS",
                "type": "object"
            }),
        );
    }
    let failures = if g.bool_with(0.7) {
        vec![FailureSpec {
            tag: "Offline".into(),
            schema: json!({
                "properties": { "_tag": { "const": "Offline" }, "reason": { "type": "string" } },
                "required": ["_tag", "reason"],
                "type": "object"
            }),
        }]
    } else {
        vec![]
    };
    let state = g.bool_with(0.5).then(|| {
        if has_mode_type {
            json!({ "properties": { "mode": { "$ref": "#/$defs/Mode" } }, "required": ["mode"], "type": "object" })
        } else {
            json!({ "properties": { "on": { "type": "boolean" } }, "required": ["on"], "type": "object" })
        }
    });

    let mut capabilities = vec![CapabilitySpec {
        id: "device.mode.set".into(),
        description: "Set the operating mode of the device.".into(),
        audience: mode_aud,
        input: Some(json!({ "properties": Value::Object(mode_props), "required": ["mode"], "type": "object" })),
        output: g.bool_with(0.5).then(|| {
            json!({ "properties": { "applied": { "type": "boolean" } }, "required": ["applied"], "type": "object" })
        }),
        failures,
        read_only: false,
        destructive: g.bool_with(0.5).then(|| g.bool()),
        idempotent: g.bool_with(0.5).then_some(true),
        state,
    }];

    if g.bool_with(0.75) {
        capabilities.push(CapabilitySpec {
            id: "device.status".into(),
            description: "Read the current status of the device.".into(),
            audience: pick_audience(g),
            input: None,
            output: Some(if has_reading_type {
                json!({ "$ref": "#/$defs/Reading" })
            } else {
                json!({ "properties": { "ok": { "type": "boolean" } }, "required": ["ok"], "type": "object" })
            }),
            failures: vec![],
            read_only: true,
            destructive: None,
            idempotent: None,
            state: None,
        });
    }

    if g.bool_with(0.6) {
        let note_input = if has_note_type {
            json!({ "$ref": "#/$defs/Note" })
        } else {
            let mut props = Map::from_iter([
                ("loud".into(), json!({ "type": "boolean" })),
                ("text".into(), json!({ "type": "string" })),
            ]);
            if g.bool_with(0.5) {
                props.insert(
                    "attachment".into(),
                    json!({
                        "format": "acidcat-attachment",
                        "maxLength": 128,
                        "minLength": 1,
                        "type": "string"
                    }),
                );
            }
            json!({
                "properties": Value::Object(props),
                "required": ["text"],
                "type": "object"
            })
        };
        capabilities.push(CapabilitySpec {
            id: "device.note.send".into(),
            description: "Send a note to the device display.".into(),
            audience: pick_audience(g),
            input: Some(note_input),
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
            input: g.bool_with(0.5).then(|| {
                json!({
                    "properties": { "room": { "type": "string", "x-mcp-header": "Room" } },
                    "type": "object"
                })
            }),
            payload: Some(if has_reading_type {
                json!({ "$ref": "#/$defs/Reading" })
            } else {
                json!({ "properties": { "value": { "type": "integer" } }, "required": ["value"], "type": "object" })
            }),
        });
    }

    if let Some(cli_target) = targets.iter_mut().find(|t| t.name == "cli") {
        let cap_in_cli = |id: &str| {
            capabilities
                .iter()
                .any(|c| c.id == id && c.audience.iter().any(|a| a == "cli"))
        };
        if cap_in_cli("device.mode.set") && g.bool_with(0.65) {
            let mut cool = CliAliasSpec::new("cool", false, "device.mode.set", &[]);
            cool.fixed_input = Some(Map::from_iter([("mode".into(), json!("cool"))]));
            cli_target.cli_aliases.push(cool);
            if g.bool_with(0.5) {
                cli_target.cli_aliases.push(CliAliasSpec::new(
                    "set-mode",
                    false,
                    "device.mode.set",
                    &["mode"],
                ));
            }
            if g.bool_with(0.4) {
                cli_target.cli_default = Some("cool".into());
            }
        }
        if cap_in_cli("device.mode.set") && has_tls_flag_set && g.bool_with(0.75) {
            cli_target.cli_flag_sets.push(CliFlagSetSpec {
                target_id: "device.mode.set".into(),
                property: "tls".into(),
                primary: g.bool_with(0.5).then(|| "cert".into()),
            });
        }
        if g.bool_with(0.4) {
            cli_target.cli_generic = Some(
                [
                    json!({ "help": false }),
                    json!({ "listCatalog": "ls" }),
                    json!({ "callCapability": "_call", "help": true, "listCatalog": false }),
                ][g.index(3)]
                .clone(),
            );
        }
        if cap_in_cli("device.status") && g.bool_with(0.5) {
            cli_target
                .cli_aliases
                .push(CliAliasSpec::new("--status", false, "device.status", &[]));
        }
        if cap_in_cli("device.note.send") && g.bool_with(0.5) {
            cli_target.cli_aliases.push(CliAliasSpec::new(
                "note add",
                false,
                "device.note.send",
                &["text"],
            ));
        }
        if events
            .iter()
            .any(|e| e.id == "device.readings" && e.audience.iter().any(|a| a == "cli"))
            && g.bool_with(0.5)
        {
            cli_target.cli_aliases.push(CliAliasSpec::new(
                "readings",
                true,
                "device.readings",
                &[],
            ));
        }
    }

    let mutation = if g.bool_with(0.2) {
        CatalogMutation::ALL_MUTATED[g.index(CatalogMutation::ALL_MUTATED.len())]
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

fn prune_target_aliases(target: &mut TargetSpec, removed_id: Option<(&str, bool)>) {
    if let Some((id, is_event)) = removed_id {
        target
            .cli_aliases
            .retain(|a| !(a.is_event == is_event && a.target_id == id));
        target.cli_flag_sets.retain(|fs| fs.target_id != id);
    }
    if let Some(def) = &target.cli_default
        && !target.cli_aliases.iter().any(|a| &a.name == def)
    {
        target.cli_default = None;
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
    let mut try_mut = |mutate: &dyn Fn(&mut CatalogSpec)| -> ControlFlow<()> {
        let mut next = spec.clone();
        mutate(&mut next);
        emit(next)
    };

    if spec.mutation != CatalogMutation::None {
        try_mut(&|s| s.mutation = CatalogMutation::None)?;
    }
    if spec.title.is_some() {
        try_mut(&|s| s.title = None)?;
    }
    if spec.description.is_some() {
        try_mut(&|s| s.description = None)?;
    }
    for i in 0..spec.events.len() {
        try_mut(&|s| {
            let id = s.events.remove(i).id;
            for t in &mut s.targets {
                prune_target_aliases(t, Some((&id, true)));
            }
        })?;
    }
    if spec.capabilities.len() > 1 {
        for i in 0..spec.capabilities.len() {
            try_mut(&|s| {
                let id = s.capabilities.remove(i).id;
                for t in &mut s.targets {
                    prune_target_aliases(t, Some((&id, false)));
                }
            })?;
        }
    }
    for i in 0..spec.targets.len() {
        if spec.targets[i].cli_default.is_some() {
            try_mut(&|s| s.targets[i].cli_default = None)?;
        }
        if !spec.targets[i].cli_aliases.is_empty() {
            try_mut(&|s| {
                s.targets[i].cli_aliases.pop();
                prune_target_aliases(&mut s.targets[i], None);
            })?;
        }
        if !spec.targets[i].cli_flag_sets.is_empty() {
            try_mut(&|s| {
                s.targets[i].cli_flag_sets.pop();
            })?;
        }
        if spec.targets[i].cli_generic.is_some() {
            try_mut(&|s| s.targets[i].cli_generic = None)?;
        }
        if !spec.targets[i].mcp_skills.is_empty() {
            try_mut(&|s| {
                s.targets[i].mcp_skills.pop();
            })?;
        }
        if spec.targets[i].description.is_some() {
            try_mut(&|s| s.targets[i].description = None)?;
        }
    }
    for i in 0..spec.capabilities.len() {
        if !spec.capabilities[i].failures.is_empty() {
            try_mut(&|s| s.capabilities[i].failures.clear())?;
        }
        if spec.capabilities[i].state.is_some() {
            try_mut(&|s| s.capabilities[i].state = None)?;
        }
        if spec.capabilities[i].output.is_some() {
            try_mut(&|s| s.capabilities[i].output = None)?;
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
            }
        }
        1 => {
            next.description = if next.description.is_some() {
                None
            } else {
                Some("Mutated description.".into())
            }
        }
        2 => {
            next.mutation = [
                CatalogMutation::None,
                CatalogMutation::MalformedId,
                CatalogMutation::BlankDescription,
                CatalogMutation::UndeclaredAudienceTarget,
                CatalogMutation::NonObjectInput,
            ][g.index(5)];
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

fn insert_opt(obj: &mut Map<String, Value>, key: &str, value: Option<Value>) {
    if let Some(v) = value {
        obj.insert(key.into(), v);
    }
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
            if !t.cli_aliases.is_empty()
                || !t.cli_flag_sets.is_empty()
                || t.cli_default.is_some()
                || t.cli_generic.is_some()
            {
                let mut cli = Map::new();
                if !t.cli_aliases.is_empty() {
                    let aliases = t
                        .cli_aliases
                        .iter()
                        .map(|a| {
                            let mut entry = Map::new();
                            entry.insert(
                                if a.is_event { "event" } else { "capability" }.into(),
                                json!(a.target_id),
                            );
                            insert_opt(
                                &mut entry,
                                "input",
                                a.fixed_input.clone().map(Value::Object),
                            );
                            if !a.arguments.is_empty() {
                                entry.insert("arguments".into(), json!(a.arguments));
                            }
                            (a.name.clone(), Value::Object(entry))
                        })
                        .collect();
                    cli.insert("aliases".into(), Value::Object(aliases));
                }
                if !t.cli_flag_sets.is_empty() {
                    let mut by_id: Map<String, Value> = Map::new();
                    for fs in &t.cli_flag_sets {
                        let entry = by_id
                            .entry(fs.target_id.clone())
                            .or_insert_with(|| Value::Object(Map::new()));
                        if let Some(props) = entry.as_object_mut() {
                            let mut def = Map::new();
                            if let Some(primary) = &fs.primary {
                                def.insert("primary".into(), json!(primary));
                            }
                            props.insert(fs.property.clone(), Value::Object(def));
                        }
                    }
                    cli.insert("flagSets".into(), Value::Object(by_id));
                }
                insert_opt(
                    &mut cli,
                    "default",
                    t.cli_default.as_ref().map(|d| json!(d)),
                );
                insert_opt(&mut cli, "generic", t.cli_generic.clone());
                options.insert("cli".into(), Value::Object(cli));
            }
            let mut obj = Map::from_iter([
                ("name".into(), json!(t.name)),
                ("surfaces".into(), json!(t.surfaces)),
            ]);
            insert_opt(
                &mut obj,
                "description",
                t.description.as_ref().map(|d| json!(d)),
            );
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
            let mut obj = Map::from_iter([
                ("id".into(), json!(c.id)),
                ("description".into(), json!(c.description)),
                ("audience".into(), json!(c.audience)),
            ]);
            insert_opt(&mut obj, "input", c.input.clone());
            insert_opt(&mut obj, "output", c.output.clone());
            if !c.failures.is_empty() {
                let fs = c
                    .failures
                    .iter()
                    .map(|f| json!({ "tag": f.tag, "schema": f.schema }))
                    .collect();
                obj.insert("failures".into(), Value::Array(fs));
            }
            if c.read_only {
                obj.insert("readOnly".into(), json!(true));
            }
            insert_opt(&mut obj, "destructive", c.destructive.map(|d| json!(d)));
            insert_opt(&mut obj, "idempotent", c.idempotent.map(|i| json!(i)));
            insert_opt(&mut obj, "state", c.state.clone());
            Value::Object(obj)
        })
        .collect();

    let mut events: Vec<Value> = spec
        .events
        .iter()
        .map(|e| {
            let mut obj = Map::from_iter([
                ("id".into(), json!(e.id)),
                ("description".into(), json!(e.description)),
                ("audience".into(), json!(e.audience)),
            ]);
            insert_opt(&mut obj, "input", e.input.clone());
            insert_opt(&mut obj, "payload", e.payload.clone());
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
        CatalogMutation::NonObjectPayload => events.push(json!({
            "id": "device.bad-payload",
            "description": "An event with a non-object payload.",
            "audience": [],
            "payload": { "type": "integer" }
        })),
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
    insert_opt(&mut root, "title", spec.title.as_ref().map(|t| json!(t)));
    insert_opt(
        &mut root,
        "description",
        spec.description.as_ref().map(|d| json!(d)),
    );
    root.insert("targets".into(), Value::Array(targets));
    root.insert("types".into(), Value::Array(types));
    root.insert("capabilities".into(), Value::Array(capabilities));
    root.insert("events".into(), Value::Array(events));
    Value::Object(root)
}

fn json_str_list(value: &Value, key: &str) -> Vec<String> {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

pub fn build_catalog_rust(wire: &Value) -> Result<String, String> {
    let mut catalog = Catalog::new(
        wire.get("title").and_then(Value::as_str),
        wire.get("description").and_then(Value::as_str),
    );
    if wire.get("scopes").is_some() {
        catalog.scopes(json_str_list(wire, "scopes"));
    }
    if let Some(targets) = wire.get("targets").and_then(Value::as_array) {
        for t in targets {
            catalog.target(
                t["name"].as_str().unwrap_or(""),
                Target {
                    surfaces: json_str_list(t, "surfaces"),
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
            catalog.r#type(ty["name"].as_str().unwrap_or(""), ty["schema"].clone());
        }
    }
    if let Some(caps) = wire.get("capabilities").and_then(Value::as_array) {
        for c in caps {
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
                c["id"].as_str().unwrap_or(""),
                Capability {
                    description: c["description"].as_str().unwrap_or("").to_owned(),
                    audience: json_str_list(c, "audience"),
                    input_property_audience: Default::default(),
                    access: c.get("access").cloned(),
                    input: c.get("input").cloned(),
                    output: c.get("output").cloned(),
                    views: c.get("views").cloned(),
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
            catalog.event(
                e["id"].as_str().unwrap_or(""),
                Event {
                    description: e["description"].as_str().unwrap_or("").to_owned(),
                    audience: json_str_list(e, "audience"),
                    access: e.get("access").cloned(),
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
    let is_ident = key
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

fn pkl_str_listing(value: &Value, key: &str) -> String {
    json_str_list(value, key)
        .iter()
        .map(|s| pkl_string(s))
        .collect::<Vec<_>>()
        .join("; ")
}

fn render_pkl_source(wire: &Value) -> String {
    let catalog_pkl = repo_root().join("packages/catalog/pkl/Catalog.pkl");
    let mut lines = vec![format!(
        "amends {}",
        pkl_string(&catalog_pkl.to_string_lossy())
    )];

    for key in ["title", "description"] {
        if let Some(val) = wire.get(key).and_then(Value::as_str) {
            lines.push(format!("{key} = {}", pkl_string(val)));
        }
    }

    lines.push("targets {".into());
    if let Some(targets) = wire.get("targets").and_then(Value::as_array) {
        for t in targets {
            lines.push(format!(
                "  [{}] {{",
                pkl_string(t["name"].as_str().unwrap_or(""))
            ));
            lines.push(format!(
                "    surfaces {{ {} }}",
                pkl_str_listing(t, "surfaces")
            ));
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
                            for k in ["capability", "event"] {
                                if let Some(v) = alias_val.get(k).and_then(Value::as_str) {
                                    lines.push(format!("          {k} = {}", pkl_string(v)));
                                }
                            }
                            if let Some(inp) = alias_val.get("input") {
                                lines.push(format!("          input = {}", json_to_pkl(inp)));
                            }
                            if alias_val
                                .get("arguments")
                                .and_then(Value::as_array)
                                .is_some()
                            {
                                lines.push(format!(
                                    "          arguments {{ {} }}",
                                    pkl_str_listing(alias_val, "arguments")
                                ));
                            }
                            lines.push("        }".into());
                        }
                        lines.push("      }".into());
                    }
                    if let Some(flag_sets) = cli.get("flagSets").and_then(Value::as_object) {
                        lines.push("      flagSets {".into());
                        for (cap_id, props) in flag_sets {
                            lines.push(format!("        [{}] {{", pkl_string(cap_id)));
                            if let Some(props) = props.as_object() {
                                for (prop_name, def) in props {
                                    if let Some(primary) =
                                        def.get("primary").and_then(Value::as_str)
                                    {
                                        lines.push(format!(
                                            "          [{}] {{ primary = {} }}",
                                            pkl_string(prop_name),
                                            pkl_string(primary)
                                        ));
                                    } else {
                                        lines.push(format!(
                                            "          [{}] {{}}",
                                            pkl_string(prop_name)
                                        ));
                                    }
                                }
                            }
                            lines.push("        }".into());
                        }
                        lines.push("      }".into());
                    }
                    if let Some(def) = cli.get("default").and_then(Value::as_str) {
                        lines.push(format!("      default = {}", pkl_string(def)));
                    }
                    if let Some(generic) = cli.get("generic").and_then(Value::as_object) {
                        let members: Vec<String> = generic
                            .iter()
                            .map(|(name, value)| match value.as_str() {
                                Some(text) => format!("{name} = {}", pkl_string(text)),
                                None => format!("{name} = {value}"),
                            })
                            .collect();
                        lines.push(format!("      generic {{ {} }}", members.join("; ")));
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
            lines.push(format!(
                "  [{}] = {}",
                pkl_string(ty["name"].as_str().unwrap_or("")),
                json_to_pkl(&ty["schema"])
            ));
        }
        lines.push("}".into());
    }

    lines.push("capabilities {".into());
    if let Some(caps) = wire.get("capabilities").and_then(Value::as_array) {
        for c in caps {
            lines.push(format!(
                "  [{}] {{",
                pkl_string(c["id"].as_str().unwrap_or(""))
            ));
            lines.push(format!(
                "    description = {}",
                pkl_string(c["description"].as_str().unwrap_or(""))
            ));
            lines.push(format!(
                "    audience {{ {} }}",
                pkl_str_listing(c, "audience")
            ));
            for k in ["input", "output"] {
                if let Some(v) = c.get(k) {
                    lines.push(format!("    {k} = {}", json_to_pkl(v)));
                }
            }
            if let Some(failures) = c.get("failures").and_then(Value::as_array)
                && !failures.is_empty()
            {
                lines.push("    failures {".into());
                for f in failures {
                    lines.push(format!(
                        "      [{}] = {}",
                        pkl_string(f["tag"].as_str().unwrap_or("")),
                        json_to_pkl(&f["schema"])
                    ));
                }
                lines.push("    }".into());
            }
            if c.get("readOnly").and_then(Value::as_bool) == Some(true) {
                lines.push("    readOnly = true".into());
            }
            for k in ["destructive", "idempotent"] {
                if let Some(b) = c.get(k).and_then(Value::as_bool) {
                    lines.push(format!("    {k} = {b}"));
                }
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
            lines.push(format!(
                "  [{}] {{",
                pkl_string(e["id"].as_str().unwrap_or(""))
            ));
            lines.push(format!(
                "    description = {}",
                pkl_string(e["description"].as_str().unwrap_or(""))
            ));
            lines.push(format!(
                "    audience {{ {} }}",
                pkl_str_listing(e, "audience")
            ));
            for k in ["input", "payload"] {
                if let Some(v) = e.get(k) {
                    lines.push(format!("    {k} = {}", json_to_pkl(v)));
                }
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
    blood: Mutex<JsonLineWorker>,
    scratch_dir: std::path::PathBuf,
}

impl Default for CatalogDrivers {
    fn default() -> Self {
        Self::new()
    }
}

fn call_rendered(
    worker: &Mutex<JsonLineWorker>,
    request: &Value,
    fallback_err: &str,
) -> Result<String, String> {
    let reply = worker.lock().unwrap().call(request);
    if reply["ok"].as_bool() == Some(true) {
        Ok(reply["rendered"].as_str().unwrap_or("").to_owned())
    } else {
        Err(reply["error"].as_str().unwrap_or(fallback_err).to_owned())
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
            blood: Mutex::new(spawn_catalog_blood_worker()),
            scratch_dir,
        }
    }

    pub fn build_ts(&self, wire: &Value) -> Result<String, String> {
        call_rendered(
            &self.ts,
            &json!({ "op": "build", "spec": wire }),
            "ts error",
        )
    }

    pub fn build_python(&self, wire: &Value) -> Result<String, String> {
        call_rendered(&self.python, &json!({ "spec": wire }), "python error")
    }

    pub fn build_go(&self, wire: &Value) -> Result<String, String> {
        call_rendered(&self.go, &json!({ "spec": wire }), "go error")
    }

    pub fn build_blood(&self, wire: &Value) -> Result<String, String> {
        call_rendered(&self.blood, &json!({ "spec": wire }), "blood error")
    }

    pub fn build_pkl(&self, wire: &Value) -> Result<String, String> {
        let pkl_file = self.scratch_dir.join("catalog.pkl");
        std::fs::write(&pkl_file, render_pkl_source(wire))
            .map_err(|err| format!("write pkl: {err}"))?;
        let output = Command::new("pkl")
            .args(["eval", "-f", "json"])
            .arg(&pkl_file)
            .output()
            .map_err(|err| format!("spawn pkl: {err}"))?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).into_owned());
        }
        let raw_json = String::from_utf8_lossy(&output.stdout).into_owned();
        call_rendered(
            &self.ts,
            &json!({ "op": "format", "json": raw_json }),
            "format error",
        )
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
            let errors = json_str_list(&reply, "errors");
            Err(if errors.is_empty() {
                vec!["acid-cat check failed".to_owned()]
            } else {
                errors
            })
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
        let others = [
            ("catalog-ts", self.build_ts(&wire)),
            ("catalog-python", self.build_python(&wire)),
            ("catalog-go", self.build_go(&wire)),
            ("catalog-blood", self.build_blood(&wire)),
        ];
        let pkl_res = self.build_pkl(&wire);

        if spec.mutation == CatalogMutation::None {
            let rust_json = rust_res.unwrap_or_else(|err| {
                panic!("catalog-rust rejected valid catalog: {err}\nspec: {spec:?}")
            });
            for (name, res) in others {
                let json = res.unwrap_or_else(|err| {
                    panic!("{name} rejected valid catalog: {err}\nspec: {spec:?}")
                });
                assert_eq!(json, rust_json, "{name} differs from catalog-rust");
            }
            let pkl_json = pkl_res.unwrap_or_else(|err| {
                panic!("catalog-pkl rejected valid catalog: {err}\nspec: {spec:?}")
            });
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
            for (name, res) in others {
                assert!(
                    res.is_err(),
                    "{name} accepted invalid catalog ({:?})",
                    spec.mutation
                );
            }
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
