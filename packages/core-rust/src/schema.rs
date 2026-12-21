use std::collections::HashSet;

use schemars::JsonSchema;
use schemars::generate::SchemaSettings;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};

pub(crate) fn schema_of<T: JsonSchema>() -> (Value, Map<String, Value>) {
    let mut generator = SchemaSettings::draft2020_12()
        .with(|settings| settings.meta_schema = None)
        .into_generator();
    let mut schema = generator.root_schema_for::<T>().to_value();
    let types = match schema
        .as_object_mut()
        .and_then(|object| object.remove("$defs"))
    {
        Some(Value::Object(types)) => types,
        _ => Map::new(),
    };
    tidy(&mut schema);
    let types = types
        .into_iter()
        .map(|(name, mut schema)| {
            tidy(&mut schema);
            (name, schema)
        })
        .collect();
    (schema, types)
}

fn tidy(schema: &mut Value) {
    match schema {
        Value::Object(object) => {
            if matches!(
                object.get("type").and_then(Value::as_str),
                Some("integer" | "number")
            ) {
                object.remove("format");
            }
            let required: Vec<String> = object
                .get("required")
                .and_then(Value::as_array)
                .map(|names| {
                    names
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            if let Some(Value::Object(properties)) = object.get_mut("properties") {
                for (name, property) in properties.iter_mut() {
                    if !required.contains(name) {
                        without_null(property);
                    }
                }
            }
            for value in object.values_mut() {
                tidy(value);
            }
        }
        Value::Array(items) => items.iter_mut().for_each(tidy),
        _ => {}
    }
}

fn without_null(property: &mut Value) {
    let Some(object) = property.as_object_mut() else {
        return;
    };
    if let Some(Value::Array(types)) = object.get("type") {
        let rest: Vec<Value> = types
            .iter()
            .filter(|each| *each != "null")
            .cloned()
            .collect();
        let replacement = if rest.len() == 1 {
            rest[0].clone()
        } else {
            Value::Array(rest)
        };
        object.insert("type".into(), replacement);
    }
    if let Some(Value::Array(members)) = object.get("anyOf") {
        let rest: Vec<Value> = members
            .iter()
            .filter(|each| **each != json!({ "type": "null" }))
            .cloned()
            .collect();
        if rest.len() == 1 {
            if object.len() == 1 {
                *property = rest[0].clone();
            } else if let Some(inner) = rest[0].as_object()
                && object.keys().all(|key| {
                    key == "anyOf"
                        || key.starts_with("x-")
                        || matches!(
                            key.as_str(),
                            "title"
                                | "description"
                                | "default"
                                | "examples"
                                | "deprecated"
                                | "readOnly"
                                | "writeOnly"
                                | "$comment"
                        )
                })
            {
                object.remove("anyOf");
                for (key, value) in inner {
                    object.entry(key.clone()).or_insert_with(|| value.clone());
                }
            } else {
                object.insert("anyOf".into(), Value::Array(rest));
            }
        } else {
            object.insert("anyOf".into(), Value::Array(rest));
        }
    }
}

pub(crate) fn reference_name(schema: &Value) -> Option<&str> {
    schema.get("$ref")?.as_str()?.strip_prefix("#/$defs/")
}

pub(crate) fn resolve<'a>(schema: &'a Value, types: &'a Map<String, Value>) -> &'a Value {
    reference_name(schema)
        .and_then(|name| types.get(name))
        .unwrap_or(schema)
}

pub(crate) fn types_used_by(schema: &Value, types: &Map<String, Value>) -> Map<String, Value> {
    fn collect(node: &Value, types: &Map<String, Value>, used: &mut Map<String, Value>) {
        match node {
            Value::Object(object) => {
                if let Some(name) = reference_name(node)
                    && let Some(found) = types.get(name)
                    && !used.contains_key(name)
                {
                    used.insert(name.to_owned(), found.clone());
                    collect(found, types, used);
                }
                object
                    .values()
                    .for_each(|value| collect(value, types, used));
            }
            Value::Array(items) => items.iter().for_each(|item| collect(item, types, used)),
            _ => {}
        }
    }
    let mut used = Map::new();
    collect(schema, types, &mut used);
    used
}

#[cfg(feature = "native")]
pub(crate) fn bundle(schema: &Value, types: &Map<String, Value>) -> Value {
    let base = match schema.as_object() {
        Some(object) if object.len() == 1 => resolve(schema, types).clone(),
        _ => schema.clone(),
    };
    let used = types_used_by(&base, types);
    if used.is_empty() {
        return base;
    }
    let mut bundled = base;
    if let Some(object) = bundled.as_object_mut() {
        object.insert("$defs".into(), Value::Object(used));
    }
    bundled
}

/// The input schema that the CLI surface reads (spec/surfaces/cli.md#commands): the bundled type that the `$ref` of the
/// schema refers to, whatever other keys the schema has. The flags, the usage and the choice of JSON text come from it.
#[cfg(feature = "native")]
pub(crate) fn cli_input_schema(schema: &Value, types: &Map<String, Value>) -> Value {
    bundle(resolve(schema, types), types)
}

pub(crate) fn without_properties(input: &Value, names: &[String]) -> Value {
    let Some(properties) = input
        .get("properties")
        .and_then(Value::as_object)
        .filter(|_| !names.is_empty())
    else {
        return input.clone();
    };
    let kept: Map<String, Value> = properties
        .iter()
        .filter(|(name, _)| !names.contains(name))
        .map(|(name, property)| (name.clone(), property.clone()))
        .collect();
    let required: Vec<Value> = input
        .get("required")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|name| {
            name.as_str()
                .is_some_and(|name| !names.iter().any(|each| each == name))
        })
        .cloned()
        .collect();
    let mut schema = input.as_object().cloned().unwrap_or_default();
    schema.remove("required");
    schema.insert("properties".into(), Value::Object(kept));
    if !required.is_empty() {
        schema.insert("required".into(), Value::Array(required));
    }
    Value::Object(schema)
}

fn project_target_flag_sets(declared: &Value, capabilities: &Map<String, Value>) -> Value {
    let mut projected = declared.clone();
    let Some(cli_opts) = projected
        .as_object_mut()
        .and_then(|obj| obj.get_mut("options"))
        .and_then(Value::as_object_mut)
        .and_then(|opts| opts.get_mut("cli"))
        .and_then(Value::as_object_mut)
    else {
        return projected;
    };
    let Some(flag_sets) = cli_opts.get("flagSets").and_then(Value::as_object) else {
        return projected;
    };
    let kept: Map<String, Value> = flag_sets
        .iter()
        .filter(|(id, _)| capabilities.contains_key(*id))
        .map(|(id, val)| (id.clone(), val.clone()))
        .collect();
    if kept.is_empty() {
        cli_opts.shift_remove("flagSets");
    } else {
        cli_opts.insert("flagSets".into(), Value::Object(kept));
    }
    projected
}

pub(crate) fn target_catalog(catalog: &Value, target: &str) -> Value {
    let empty = Map::new();
    let types = catalog
        .get("$defs")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let mut used = Map::new();
    let listed = |targets: &Value| {
        targets
            .as_array()
            .is_some_and(|names| names.iter().any(|name| name == target))
    };
    let mut filter = |member: &str, schemas: &dyn Fn(&Value) -> Vec<Value>| -> Map<String, Value> {
        let mut kept = Map::new();
        for (id, entry) in catalog
            .get(member)
            .and_then(Value::as_object)
            .unwrap_or(&empty)
        {
            if !listed(&entry["audience"]) {
                continue;
            }
            let mut entry = entry.clone();
            if let Some(Value::Object(fields)) = entry
                .as_object_mut()
                .and_then(|obj| obj.shift_remove("inputPropertyAudience"))
            {
                let hidden: Vec<_> = fields
                    .into_iter()
                    .filter(|(_, targets)| !listed(targets))
                    .map(|(name, _)| name)
                    .collect();
                if !hidden.is_empty() {
                    let input = &entry["input"];
                    let mut projected = without_properties(resolve(input, types), &hidden);
                    if let Some(description) =
                        input.get("description").filter(|value| value.is_string())
                    {
                        projected["description"] = description.clone();
                    }
                    entry["input"] = projected;
                }
            }
            for schema in schemas(&entry) {
                used.extend(types_used_by(&schema, types));
            }
            entry["audience"] = json!([target]);
            kept.insert(id.clone(), entry);
        }
        kept
    };
    let capabilities = filter("capabilities", &|capability| {
        let mut schemas: Vec<Value> = ["input", "output", "state"]
            .iter()
            .filter_map(|member| capability.get(*member).cloned())
            .collect();
        if let Some(failures) = capability.get("failures").and_then(Value::as_object) {
            schemas.extend(failures.values().cloned());
        }
        schemas
    });
    let events = filter("events", &|event| {
        ["input", "payload"]
            .iter()
            .filter_map(|member| event.get(*member).cloned())
            .collect()
    });

    let mut filtered = Map::new();
    for (member, value) in catalog.as_object().unwrap_or(&empty) {
        match member.as_str() {
            "targets" => {
                let mut targets = Map::new();
                if let Some(declared) = value.get(target) {
                    targets.insert(
                        target.to_owned(),
                        project_target_flag_sets(declared, &capabilities),
                    );
                }
                filtered.insert("targets".into(), Value::Object(targets));
            }
            "$defs" | "events" => {}
            "capabilities" => {
                if !used.is_empty() {
                    filtered.insert("$defs".into(), Value::Object(used.clone()));
                }
                filtered.insert("capabilities".into(), Value::Object(capabilities.clone()));
                if !events.is_empty() {
                    filtered.insert("events".into(), Value::Object(events.clone()));
                }
            }
            _ => {
                filtered.insert(member.clone(), value.clone());
            }
        }
    }
    Value::Object(filtered)
}

pub(crate) struct Validator(jsonschema::Validator);

impl Validator {
    pub(crate) fn new(schema: &Value, types: &Map<String, Value>) -> Result<Self, String> {
        let mut bundled = schema.clone();
        let used = types_used_by(schema, types);
        if !used.is_empty()
            && let Some(object) = bundled.as_object_mut()
        {
            object.insert("$defs".into(), Value::Object(used));
        }
        jsonschema::draft202012::new(&bundled)
            .map(Validator)
            .map_err(|error| error.to_string())
    }

    pub(crate) fn issues(&self, value: &Value) -> Option<String> {
        let issues: Vec<String> = self
            .0
            .iter_errors(value)
            .map(|error| {
                let path = error.instance_path().to_string();
                format!(
                    "{}: {}",
                    if path.is_empty() {
                        "input".to_owned()
                    } else {
                        path
                    },
                    error
                )
            })
            .collect();
        if issues.is_empty() {
            None
        } else {
            Some(issues.join("; "))
        }
    }
}

pub(crate) struct FailureValidator {
    validator: Validator,
    declares_tag: bool,
}

impl FailureValidator {
    pub(crate) fn new(schema: &Value, types: &Map<String, Value>) -> Result<Self, String> {
        Ok(Self {
            validator: Validator::new(schema, types)?,
            declares_tag: declares_tag(schema, types, &mut HashSet::new()),
        })
    }

    pub(crate) fn issues(&self, failure: &Value) -> Option<String> {
        if self.declares_tag {
            return self.validator.issues(failure);
        }
        let Some(object) = failure.as_object() else {
            return self.validator.issues(failure);
        };
        let mut stripped = object.clone();
        stripped.shift_remove("_tag");
        self.validator.issues(&Value::Object(stripped))
    }
}

fn declares_tag<'a>(
    schema: &'a Value,
    types: &'a Map<String, Value>,
    seen: &mut HashSet<&'a str>,
) -> bool {
    let Some(obj) = schema.as_object() else {
        return false;
    };
    if let Some(name) = reference_name(schema)
        && seen.insert(name)
        && types
            .get(name)
            .is_some_and(|target| declares_tag(target, types, seen))
    {
        return true;
    }
    obj.get("properties")
        .and_then(Value::as_object)
        .is_some_and(|properties| properties.contains_key("_tag"))
        || obj
            .get("required")
            .and_then(Value::as_array)
            .is_some_and(|required| required.iter().any(|name| name.as_str() == Some("_tag")))
        || ["allOf", "anyOf", "oneOf"].iter().any(|keyword| {
            obj.get(*keyword)
                .and_then(Value::as_array)
                .is_some_and(|members| members.iter().any(|s| declares_tag(s, types, seen)))
        })
}

/// Decodes a value that agrees with the schema of `T`. JSON Schema counts a number with a zero fraction, such as `2.0`,
/// as an integer, but serde refuses it for an integer type. When the value does not decode as it is, each whole number
/// becomes an integer, and the decode runs again.
pub(crate) fn decode<T: DeserializeOwned>(value: Value) -> serde_json::Result<T> {
    T::deserialize(&value).or_else(|_| serde_json::from_value(whole_numbers_as_integers(value)))
}

fn whole_numbers_as_integers(value: Value) -> Value {
    const I64_END: f64 = 9_223_372_036_854_775_808.0;
    const U64_END: f64 = 18_446_744_073_709_551_616.0;
    match value {
        Value::Number(number) => match number.as_f64() {
            Some(whole) if number.is_f64() && whole.fract() == 0.0 => {
                if (-I64_END..I64_END).contains(&whole) {
                    Value::from(whole as i64)
                } else if (0.0..U64_END).contains(&whole) {
                    Value::from(whole as u64)
                } else {
                    Value::Number(number)
                }
            }
            _ => Value::Number(number),
        },
        Value::Array(items) => {
            Value::Array(items.into_iter().map(whole_numbers_as_integers).collect())
        }
        Value::Object(members) => Value::Object(
            members
                .into_iter()
                .map(|(key, member)| (key, whole_numbers_as_integers(member)))
                .collect(),
        ),
        other => other,
    }
}
