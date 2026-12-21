use super::{Capability, Catalog, Target};
use regex::Regex;
use serde_json::Value;
use std::{collections::HashSet, sync::LazyLock};

static NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[a-z][a-z0-9-]*$").unwrap());
static POINTER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(?:/(?:[^~]|~[01])*)?$").unwrap());
static TEXT: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^text/[A-Za-z0-9!#$%&'*+.^_`|~-]+$").unwrap());

impl Catalog {
    pub(super) fn check_preferences(
        &self,
        name: &str,
        target: &Target,
        problems: &mut Vec<String>,
    ) {
        if let Some(flag_case) = target
            .options
            .as_ref()
            .and_then(|v| v.pointer("/cli/flagCase"))
        {
            let valid = target.surfaces.iter().any(|surface| surface == "cli")
                && matches!(flag_case.as_str(), Some("exact" | "kebab" | "any"));
            if !valid {
                problems.push(format!("target {name} has invalid flagCase"));
            }
        }
        let Some(preferred) = target
            .options
            .as_ref()
            .and_then(|v| v.pointer("/cli/preferredViews"))
        else {
            return;
        };
        let Some(entries) = preferred.as_object() else {
            problems.push(format!("target {name} has invalid preferredViews"));
            return;
        };
        for (id, order) in entries {
            let views = self
                .capabilities
                .iter()
                .find(|(key, cap)| key == id && cap.audience.iter().any(|t| t == name))
                .and_then(|(_, cap)| cap.views.as_ref());
            let mut seen = HashSet::new();
            if !target.surfaces.iter().any(|surface| surface == "cli")
                || !order.as_array().is_some_and(|list| {
                    !list.is_empty()
                        && list.iter().all(|item| {
                            item.as_str().is_some_and(|key| {
                                seen.insert(key) && views.and_then(|v| v.get(key)).is_some()
                            })
                        })
                })
            {
                problems.push(format!("target {name} has invalid preferredViews for {id}"));
            }
        }
    }

    pub(super) fn check_views(&self, id: &str, cap: &Capability, problems: &mut Vec<String>) {
        let Some(views) = &cap.views else { return };
        let Some(entries) = views.as_object().filter(|v| {
            !v.is_empty()
                && v.values().all(|view| {
                    view.as_object().is_some_and(|obj| obj.len() == 2)
                        && view["select"].is_string()
                        && view["contentMediaType"].is_string()
                })
        }) else {
            problems.push(format!("{id} has invalid views"));
            return;
        };
        for (name, view) in entries {
            let label = format!("{id} view {name}");
            if !NAME.is_match(name) {
                problems.push(format!("{label} is invalid"));
            }
            let Some(pointer) = view["select"].as_str().filter(|s| POINTER.is_match(s)) else {
                problems.push(format!("{label} has an invalid pointer"));
                continue;
            };
            let Some(schema) = cap
                .output
                .as_ref()
                .and_then(|s| self.selected_schema(s, pointer))
            else {
                problems.push(format!("{label} selects an unknown path"));
                continue;
            };
            let media = view["contentMediaType"].as_str().unwrap_or_default();
            if media != "application/json" && !(TEXT.is_match(media) && string_schema(schema)) {
                problems.push(format!("{label} has an incompatible media type"));
            }
        }
    }

    fn selected_schema<'a>(&'a self, output: &'a Value, pointer: &str) -> Option<&'a Value> {
        let mut schema = self.view_type(output)?;
        for part in pointer.split('/').skip(1) {
            let token = part.replace("~1", "/").replace("~0", "~");
            let child = if schema["type"] == "array" {
                let index = token.parse::<u64>().ok()?;
                if index.to_string() != token
                    || index > 9_007_199_254_740_991
                    || schema["maxItems"]
                        .as_f64()
                        .is_some_and(|max| index as f64 >= max)
                {
                    return None;
                }
                schema.get("items")?
            } else {
                schema.get("properties")?.get(&token)?
            };
            schema = self.view_type(child)?;
        }
        Some(schema)
    }

    fn view_type<'a>(&'a self, mut schema: &'a Value) -> Option<&'a Value> {
        for _ in 0..=self.types.len() {
            if schema.get("$ref").is_none() {
                return schema.is_object().then_some(schema);
            }
            schema = self.resolve(schema);
        }
        None
    }
}

fn string_schema(schema: &Value) -> bool {
    schema["type"] == "string"
        || (schema.get("type").is_none()
            && schema["enum"]
                .as_array()
                .is_some_and(|items| !items.is_empty() && items.iter().all(Value::is_string)))
}
