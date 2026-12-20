use std::collections::{BTreeMap, HashMap, HashSet};

use serde_json::{Map, Value, json};

use super::filters::{WHERE, filter_fields};
use super::output_generated::BAD_FLAG_NAME_MESSAGE;
use super::{
    Alias, AliasKind, FlagCase, cli_flag_name, cli_flag_spellings, filled, is_string_enum, is_word,
    object_at,
};
use crate::facts_generated::ATTACHMENT_FORMAT;
use crate::schema::{cli_input_schema, resolve};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct CliFlagSet {
    pub(super) primary: Option<String>,
}

pub(super) type CliFlagSets = BTreeMap<String, CliFlagSet>;

#[derive(Clone, Copy, Debug)]
pub(super) struct CliFlagConfig<'a> {
    pub(super) flag_case: FlagCase,
    pub(super) flag_sets: Option<&'a CliFlagSets>,
}

impl<'a> CliFlagConfig<'a> {
    pub(super) const fn new(flag_case: FlagCase, flag_sets: Option<&'a CliFlagSets>) -> Self {
        Self {
            flag_case,
            flag_sets,
        }
    }

    pub(super) const fn plain(flag_case: FlagCase) -> Self {
        Self {
            flag_case,
            flag_sets: None,
        }
    }
}

#[derive(Clone, Debug)]
pub(super) struct CliFlagSetChild {
    pub(super) property: String,
    pub(super) flag_name: String,
    pub(super) required: bool,
    pub(super) declared: Value,
    pub(super) resolved: Value,
}

#[derive(Clone, Debug)]
pub(super) struct ResolvedCliFlagSet {
    pub(super) property: String,
    pub(super) label: String,
    pub(super) required: bool,
    pub(super) children: Vec<CliFlagSetChild>,
}

fn sorted_keys(map: &Map<String, Value>) -> Vec<&String> {
    let mut keys: Vec<&String> = map.keys().collect();
    keys.sort();
    keys
}

fn non_empty_str<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str().filter(|s| !s.is_empty())
}

pub(super) fn required_set_of(schema: &Value) -> HashSet<&str> {
    schema
        .get("required")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect()
}

pub(super) fn target_has_cli_surface(declared: &Value) -> bool {
    declared
        .get("surfaces")
        .and_then(Value::as_array)
        .is_some_and(|surfaces| surfaces.iter().any(|surface| surface == "cli"))
}

fn raw_target_flag_sets<'a>(catalog: &'a Value, target: &str) -> Option<&'a Value> {
    catalog
        .get("targets")?
        .get(target)?
        .get("options")?
        .get("cli")?
        .get("flagSets")
}

fn is_exact_flag_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !name
            .chars()
            .any(|ch| ch.is_whitespace() || ch == '\u{feff}')
}

fn is_valid_cli_flag_segment(name: &str, flag_case: FlagCase) -> bool {
    if flag_case == FlagCase::Exact {
        is_exact_flag_name(name)
    } else {
        is_word(name)
    }
}

pub(super) fn flag_set_child_flag(
    prefix: &str,
    primary: Option<&str>,
    child: &str,
    flag_case: FlagCase,
) -> Result<String, String> {
    if primary.is_some_and(|name| !name.is_empty() && name == child) {
        return Ok(prefix.to_owned());
    }
    let slug = cli_flag_name(child, flag_case);
    is_valid_cli_flag_segment(&slug, flag_case)
        .then(|| format!("{prefix}-{slug}"))
        .ok_or(slug)
}

pub(super) fn flag_sets_of(catalog: &Value, target: &str, id: &str) -> Option<CliFlagSets> {
    catalog.get("capabilities")?.get(id)?;
    let entry = raw_target_flag_sets(catalog, target)?
        .get(id)?
        .as_object()?;
    let result: CliFlagSets = entry
        .iter()
        .filter_map(|(prop, raw)| {
            raw.as_object()?;
            let primary = non_empty_str(raw, "primary").map(str::to_owned);
            Some((prop.clone(), CliFlagSet { primary }))
        })
        .collect();
    (!result.is_empty()).then_some(result)
}

pub(super) fn alias_flag_sets(catalog: &Value, target: &str, alias: &Alias) -> Option<CliFlagSets> {
    if alias.kind != AliasKind::Capability {
        return None;
    }
    let sets = flag_sets_of(catalog, target, &alias.id)?;
    let Some(fixed) = &alias.fixed_input else {
        return Some(sets);
    };
    let rest: CliFlagSets = sets
        .into_iter()
        .filter(|(p, _)| !fixed.contains_key(p))
        .collect();
    (!rest.is_empty()).then_some(rest)
}

pub(super) fn resolve_cli_flag_sets(
    input: Option<&Value>,
    cfg: CliFlagConfig<'_>,
) -> Vec<ResolvedCliFlagSet> {
    let (Some(input), Some(flag_sets)) = (input, cfg.flag_sets.filter(|s| !s.is_empty())) else {
        return Vec::new();
    };
    let Some(props) = input.get("properties").and_then(Value::as_object) else {
        return Vec::new();
    };
    let flag_case = cfg.flag_case;
    let (defs, top_req) = (object_at(input, "$defs"), required_set_of(input));
    let mut sorted_props: Vec<&String> = flag_sets
        .keys()
        .filter(|p| props.contains_key(*p))
        .collect();
    sorted_props.sort_by(|a, b| {
        cli_flag_name(a, flag_case)
            .cmp(&cli_flag_name(b, flag_case))
            .then_with(|| a.cmp(b))
    });

    let mut resolved = Vec::with_capacity(sorted_props.len());
    for prop in sorted_props {
        let declared = &props[prop];
        let resolved_prop = resolve(declared, defs);
        let Some(child_props) = resolved_prop
            .get("properties")
            .and_then(Value::as_object)
            .filter(|_| resolved_prop.get("type").and_then(Value::as_str) == Some("object"))
        else {
            continue;
        };
        let (child_req, prefix) = (
            required_set_of(resolved_prop),
            cli_flag_name(prop, flag_case),
        );
        let primary = flag_sets[prop]
            .primary
            .as_deref()
            .filter(|name| !name.is_empty() && child_props.contains_key(*name));
        let mut children: Vec<CliFlagSetChild> = child_props
            .iter()
            .map(|(child, child_decl)| {
                let flag_name = if primary == Some(child.as_str()) {
                    prefix.clone()
                } else {
                    format!("{prefix}-{}", cli_flag_name(child, flag_case))
                };
                CliFlagSetChild {
                    property: child.clone(),
                    flag_name,
                    required: child_req.contains(child.as_str()),
                    declared: child_decl.clone(),
                    resolved: resolve(child_decl, defs).clone(),
                }
            })
            .collect();
        children.sort_by(|a, b| {
            b.required
                .cmp(&a.required)
                .then_with(|| a.flag_name.cmp(&b.flag_name))
                .then_with(|| a.property.cmp(&b.property))
        });
        let label = non_empty_str(declared, "title")
            .or_else(|| non_empty_str(resolved_prop, "title"))
            .unwrap_or(&prefix)
            .to_owned();
        resolved.push(ResolvedCliFlagSet {
            property: prop.clone(),
            label,
            required: top_req.contains(prop.as_str()),
            children,
        });
    }
    resolved
}

pub(super) fn input_flag_names(input: &Value, cfg: CliFlagConfig<'_>) -> Vec<String> {
    let Some(props) = input.get("properties").and_then(Value::as_object) else {
        return Vec::new();
    };
    let sets = resolve_cli_flag_sets(Some(input), cfg);
    let set_props: HashSet<&str> = sets.iter().map(|fs| fs.property.as_str()).collect();
    sorted_keys(props)
        .into_iter()
        .filter(|prop| !set_props.contains(prop.as_str()))
        .flat_map(|prop| cli_flag_spellings(prop, cfg.flag_case))
        .chain(sets.iter().flat_map(|fs| {
            fs.children
                .iter()
                .flat_map(|c| cli_flag_spellings(&c.flag_name, cfg.flag_case))
        }))
        .collect()
}

pub(super) fn check_flag_sets(
    flag_sets: &[ResolvedCliFlagSet],
    provided_by_flag_set: &HashMap<String, HashSet<String>>,
) -> Option<String> {
    for fs in flag_sets {
        let provided = provided_by_flag_set.get(&fs.property);
        if !fs.required && !provided.is_some_and(|set| !set.is_empty()) {
            continue;
        }
        for child in &fs.children {
            if child.required && !provided.is_some_and(|set| set.contains(&child.property)) {
                return Some(if fs.required {
                    format!("The flag --{} is required.", child.flag_name)
                } else {
                    format!(
                        "The flag --{} is required when setting {}.",
                        child.flag_name, fs.label
                    )
                });
            }
        }
    }
    None
}

pub(super) fn reconstruct_flag_sets(
    flag_sets: &[ResolvedCliFlagSet],
    values_by_flag_set: &HashMap<String, Map<String, Value>>,
) -> Map<String, Value> {
    let mut result = Map::new();
    for fs in flag_sets {
        if let Some(vals) = values_by_flag_set.get(&fs.property)
            && !vals.is_empty()
        {
            result.insert(fs.property.clone(), Value::Object(vals.clone()));
        } else if fs.required {
            result.insert(fs.property.clone(), Value::Object(Map::new()));
        }
    }
    result
}

pub(super) fn is_cli_attachment_schema(declared: &Value, definitions: &Map<String, Value>) -> bool {
    if !declared.is_object() {
        return false;
    }
    let resolved = resolve(declared, definitions);
    is_string_enum(resolved).is_none()
        && resolved.get("type").and_then(Value::as_str) == Some("string")
        && (declared.get("format").and_then(Value::as_str) == Some(ATTACHMENT_FORMAT)
            || resolved.get("format").and_then(Value::as_str) == Some(ATTACHMENT_FORMAT))
}

pub(super) fn validate_target_flag_sets(
    catalog: &Value,
    target: &str,
    capabilities: &Map<String, Value>,
    types: &Map<String, Value>,
    flag_case: FlagCase,
    errors: &mut Vec<String>,
) -> HashMap<String, CliFlagSets> {
    let mut valid = HashMap::new();
    let Some(raw_flag_sets) = raw_target_flag_sets(catalog, target) else {
        return valid;
    };
    let Some(raw_map) = raw_flag_sets.as_object() else {
        errors.push(format!(
            "target {target}: options.cli.flagSets must be an object"
        ));
        return valid;
    };
    for id in sorted_keys(raw_map) {
        let Some(cap_entry) = capabilities.get(id) else {
            errors.push(format!(
                "target {target}: options.cli.flagSets refers to {id}, which is not a capability in the catalog of the target"
            ));
            continue;
        };
        let Some(entry_map) = raw_map[id].as_object().filter(|m| !m.is_empty()) else {
            errors.push(format!(
                "target {target}: options.cli.flagSets.{id} must be a non-empty object"
            ));
            continue;
        };
        let schema = cap_entry.get("input").map(|i| cli_input_schema(i, types));
        let props = schema
            .as_ref()
            .and_then(|s| s.get("properties"))
            .and_then(Value::as_object);
        let defs = object_at(schema.as_ref().unwrap_or(&Value::Null), "$defs");
        let mut entry_sets = CliFlagSets::new();
        for prop in sorted_keys(entry_map) {
            if let Some(fs) = validate_flag_set_prop(
                target,
                id,
                prop,
                &entry_map[prop],
                props,
                defs,
                flag_case,
                errors,
            ) {
                entry_sets.insert(prop.clone(), fs);
            }
        }
        if !entry_sets.is_empty() {
            valid.insert(id.clone(), entry_sets);
        }
    }
    valid
}

#[allow(clippy::too_many_arguments)]
fn validate_flag_set_prop(
    target: &str,
    id: &str,
    prop: &str,
    raw_def: &Value,
    properties: Option<&Map<String, Value>>,
    definitions: &Map<String, Value>,
    flag_case: FlagCase,
    errors: &mut Vec<String>,
) -> Option<CliFlagSet> {
    let at = format!("target {target}: flag set {id}.{prop}");
    let Some(def) = raw_def.as_object() else {
        errors.push(format!("{at} must be an object"));
        return None;
    };
    let mut unknown: Vec<&str> = def
        .keys()
        .map(String::as_str)
        .filter(|k| *k != "primary" && !k.starts_with("x-"))
        .collect();
    unknown.sort();
    if !unknown.is_empty() {
        errors.push(format!("{at} has unknown member {}", unknown.join(", ")));
        return None;
    }
    let primary = match def.get("primary") {
        None => None,
        Some(raw) => match raw.as_str().filter(|s| !s.is_empty()) {
            Some(s) => Some(s.to_owned()),
            None => {
                errors.push(format!("{at}: primary must be a non-empty string"));
                return None;
            }
        },
    };
    let Some(raw_prop) = properties.and_then(|props| props.get(prop)) else {
        errors.push(format!(
            "{at} is not a top-level input property of {id} in target {target}"
        ));
        return None;
    };
    let prefix = cli_flag_name(prop, flag_case);
    if !is_valid_cli_flag_segment(&prefix, flag_case) {
        errors.push(filled(
            BAD_FLAG_NAME_MESSAGE,
            &[("id", id), ("property", prop), ("flag", &prefix)],
        ));
        return None;
    }
    let resolved_prop = resolve(raw_prop, definitions);
    let Some(child_props) = resolved_prop
        .get("properties")
        .and_then(Value::as_object)
        .filter(|m| {
            !m.is_empty() && resolved_prop.get("type").and_then(Value::as_str) == Some("object")
        })
    else {
        errors.push(format!(
            "{at} must have type \"object\" and a non-empty properties object"
        ));
        return None;
    };
    if let Some(name) = &primary {
        let err = match child_props.get(name) {
            None => Some(format!("{at}: primary {name} is not a property of {prop}")),
            Some(_) if !required_set_of(resolved_prop).contains(name.as_str()) => {
                Some(format!("{at}: primary {name} must be in required"))
            }
            Some(raw_p) if resolve(raw_p, definitions).get("type") == Some(&json!("boolean")) => {
                Some(format!("{at}: primary {name} must not be a boolean"))
            }
            Some(_) => None,
        };
        if let Some(msg) = err {
            errors.push(msg);
            return None;
        }
    }
    let before = errors.len();
    for child in sorted_keys(child_props) {
        let declared = &child_props[child];
        if child == WHERE && filter_fields(declared, definitions).is_some() {
            errors.push(format!(
                "{at}: child property {child} must not be a filter flag"
            ));
        }
        let resolved_child = resolve(declared, definitions);
        let attach_array = resolved_child.get("type").and_then(Value::as_str) == Some("array")
            && resolved_child
                .get("items")
                .is_some_and(|i| is_cli_attachment_schema(i, definitions));
        if is_cli_attachment_schema(declared, definitions) || attach_array {
            errors.push(format!(
                "{at}: child property {child} must not be an attachment input"
            ));
        }
    }
    (errors.len() == before).then_some(CliFlagSet { primary })
}
