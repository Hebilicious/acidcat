use std::collections::BTreeSet;

use serde_json::{Map, Value};

use super::{Alias, AliasKind, filled, object_at};
use crate::facts_generated::generic_messages;
use crate::schema::resolve;

const CALL_CAPABILITY: &str = "callCapability";
const LIST_CATALOG: &str = "listCatalog";
const WATCH_EVENT: &str = "watchEvent";

pub(super) struct Generic {
    pub(super) call: Option<String>,
    pub(super) list: Option<String>,
    pub(super) watch: Option<String>,
    pub(super) help: bool,
}

impl Default for Generic {
    fn default() -> Self {
        Generic {
            call: Some(CALL_CAPABILITY.into()),
            list: Some(LIST_CATALOG.into()),
            watch: Some(WATCH_EVENT.into()),
            help: true,
        }
    }
}

impl Generic {
    pub(super) fn help_lines(&self, has_events: bool) -> Vec<String> {
        if !self.help {
            return Vec::new();
        }
        let call = self
            .call
            .as_ref()
            .map(|name| format!("  {name} <id> [input]"));
        let list = self.list.as_ref().map(|name| format!("  {name}"));
        let watch = self.watch.as_ref().filter(|_| has_events).map(|name| {
            format!("  {name} <id> [flags] [--cursor <string>] [--max-age-ms <integer>]")
        });
        [call, list, watch].into_iter().flatten().collect()
    }

    pub(super) fn invocation(&self, aliases: &[Alias], kind: AliasKind, id: &str) -> String {
        let name = match kind {
            AliasKind::Capability => &self.call,
            AliasKind::Event => &self.watch,
        };
        match name {
            Some(name) => format!("{name} {id}"),
            None => first_alias(aliases, kind, id)
                .map_or(id, |alias| &alias.name)
                .to_owned(),
        }
    }
}

fn first_alias<'a>(aliases: &'a [Alias], kind: AliasKind, id: &str) -> Option<&'a Alias> {
    aliases
        .iter()
        .find(|alias| alias.kind == kind && alias.id == id)
}

fn is_name(name: &str) -> bool {
    name.starts_with(|first: char| first.is_ascii_alphabetic() || first == '_')
        && name
            .chars()
            .all(|letter| letter.is_ascii_alphanumeric() || letter == '_' || letter == '-')
}

pub(super) fn read_generic(
    catalog: &Value,
    target: &str,
    aliases: &[Alias],
) -> (Generic, Vec<String>) {
    let mut errors = Vec::new();
    let Some(declared) = catalog.get("targets").and_then(|targets| {
        targets
            .get(target)?
            .get("options")?
            .get("cli")?
            .get("generic")
    }) else {
        return (Generic::default(), errors);
    };
    let place = format!("target {target}");
    let mut problem = |template: &str, parts: &[(&str, &str)]| {
        let mut parts = parts.to_vec();
        parts.push(("where", &place));
        errors.push(filled(template, &parts));
    };
    let removed: Map<String, Value> = [CALL_CAPABILITY, LIST_CATALOG, WATCH_EVENT]
        .map(|command| (command.to_owned(), Value::Bool(false)))
        .into_iter()
        .collect();
    let members = match declared {
        Value::Bool(false) => &removed,
        Value::Object(members) => members,
        _ => {
            problem(generic_messages::NOT_OBJECT, &[]);
            return (Generic::default(), errors);
        }
    };
    let unknown: Vec<&str> = members
        .keys()
        .map(String::as_str)
        .filter(|key| {
            !matches!(*key, CALL_CAPABILITY | LIST_CATALOG | WATCH_EVENT | "help")
                && !key.starts_with("x-")
        })
        .collect();
    if !unknown.is_empty() {
        problem(
            generic_messages::UNKNOWN_MEMBER,
            &[("members", &unknown.join(", "))],
        );
    }
    let help = members.get("help");
    if help.is_some_and(|help| !help.is_boolean()) {
        problem(generic_messages::BAD_HELP, &[]);
    }

    let capabilities = object_at(catalog, "capabilities");
    let taken: BTreeSet<&str> = capabilities
        .keys()
        .filter_map(|id| id.split('.').next())
        .chain(
            aliases
                .iter()
                .filter_map(|alias| alias.name.split(' ').next()),
        )
        .collect();
    let mut used: BTreeSet<&str> = BTreeSet::new();
    let [call, list, watch] = [CALL_CAPABILITY, LIST_CATALOG, WATCH_EVENT].map(|command| {
        let name = match members.get(command) {
            None => command,
            Some(Value::String(name)) => name,
            Some(Value::Bool(false)) => return None,
            Some(_) => {
                problem(generic_messages::BAD_VALUE, &[("command", command)]);
                return Some(command.to_owned());
            }
        };
        if !is_name(name) {
            problem(
                generic_messages::BAD_NAME,
                &[("name", name), ("command", command)],
            );
        } else if taken.contains(name) {
            problem(
                generic_messages::NAME_TAKEN,
                &[("name", name), ("command", command)],
            );
        } else if used.contains(name) {
            problem(generic_messages::NAME_TWICE, &[("name", name)]);
        }
        used.insert(name);
        Some(name.to_owned())
    });

    if call.is_none() {
        let types = object_at(catalog, "$defs");
        let mut json_only: Vec<&String> = capabilities
            .iter()
            .filter(|(_, capability)| {
                capability.get("input").is_some_and(|input| {
                    !resolve(input, types)
                        .get("properties")
                        .is_some_and(Value::is_object)
                })
            })
            .map(|(id, _)| id)
            .collect();
        json_only.sort();
        for id in json_only {
            if first_alias(aliases, AliasKind::Capability, id).is_none() {
                problem(generic_messages::CAPABILITY_UNREACHABLE, &[("id", id)]);
            }
        }
    }
    if watch.is_none() {
        let events = object_at(catalog, "events");
        let mut ids: Vec<&String> = events.keys().collect();
        ids.sort();
        for id in ids {
            if first_alias(aliases, AliasKind::Event, id).is_none() {
                problem(generic_messages::EVENT_UNREACHABLE, &[("id", id)]);
            }
        }
    }
    let generic = Generic {
        call,
        list,
        watch,
        help: help != Some(&Value::Bool(false)),
    };
    (generic, errors)
}
