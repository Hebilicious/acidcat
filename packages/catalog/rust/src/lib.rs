//! Write an AcidCat catalog in Rust, and render it to the JSON document the toolchain checks.

mod canonical;
mod views;

pub use canonical::{canonical_json, canonical_text};

use std::collections::{BTreeMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value, json};

/// A JSON Schema 2020-12 schema, written with `serde_json::json!`.
pub type Schema = Value;

static ID: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)+$").unwrap()
});
static NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[a-z][a-z0-9-]*(:[a-z][a-z0-9-]*)?$").unwrap());
static TYPE_NAME: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[A-Za-z][A-Za-z0-9_]*$").unwrap());
static REFERENCE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^#/\$defs/([A-Za-z][A-Za-z0-9_]*)$").unwrap());

const FILTERABLE_TYPES: [&str; 4] = ["string", "integer", "number", "boolean"];

#[derive(Clone, Debug, Default)]
pub struct Target {
    /// The surfaces that serve the target, such as `"typescript"` and `"webmcp"`.
    pub surfaces: Vec<String>,
    pub description: Option<String>,
    /// Settings for the surfaces, in a form each surface defines.
    pub options: Option<Value>,
}

#[derive(Clone, Debug, Default)]
pub struct Capability {
    /// What the capability does for its caller, written for people and agents.
    pub description: String,
    /// The targets the capability is offered to. Empty means no target.
    pub audience: Vec<String>,
    pub access: Option<Value>,
    /// The input schema. It must describe an object. `None` means an empty object.
    pub input: Option<Schema>,
    /// The schema of a successful call's value. `None` means `null`.
    pub output: Option<Schema>,
    pub views: Option<Value>,
    /// The failures, keyed by tag, in the order they are written.
    pub failures: Vec<(String, Schema)>,
    /// `true` when a call changes nothing anyone can observe. A hint for clients.
    pub read_only: bool,
    /// `Some(true)` when a call can delete or overwrite something that a client can see, `Some(false)` when a call
    /// only adds. A hint for clients.
    pub destructive: Option<bool>,
    /// `Some(true)` when a second call with the same input has no further effect that a client can see. A hint for
    /// clients.
    pub idempotent: Option<bool>,
    /// The schema of a value that clients can observe.
    pub state: Option<Schema>,
    pub input_property_audience: BTreeMap<String, Vec<String>>,
}

#[derive(Clone, Debug, Default)]
pub struct Event {
    /// What happens, and when the provider sends an occurrence, written for people and agents.
    pub description: String,
    /// The targets the event is offered to. Empty means no target.
    pub audience: Vec<String>,
    pub access: Option<Value>,
    /// The input schema of a subscription, for example a filter. It must describe an object. `None` means an empty
    /// object.
    pub input: Option<Schema>,
    /// The schema of the data of each occurrence. It must describe an object. `None` means an empty object.
    pub payload: Option<Schema>,
}

#[derive(Debug, Default)]
pub struct Catalog {
    scopes: Option<Vec<String>>,
    title: Option<String>,
    description: Option<String>,
    targets: Vec<(String, Target)>,
    types: Vec<(String, Schema)>,
    capabilities: Vec<(String, Capability)>,
    events: Vec<(String, Event)>,
    duplicates: Vec<String>,
}

impl Catalog {
    pub fn new(title: Option<&str>, description: Option<&str>) -> Self {
        Self {
            title: title.map(str::to_owned),
            description: description.map(str::to_owned),
            ..Self::default()
        }
    }

    pub fn scopes(&mut self, names: impl IntoIterator<Item = impl Into<String>>) -> &mut Self {
        self.scopes = Some(names.into_iter().map(Into::into).collect());
        self
    }

    pub fn target(&mut self, name: &str, target: Target) -> &mut Self {
        if self.targets.iter().any(|(existing, _)| existing == name) {
            self.duplicates
                .push(format!("the target {name} is declared twice"));
        }
        self.targets.push((name.to_owned(), target));
        self
    }

    /// Declare a shared type, and get the schema that references it.
    pub fn r#type(&mut self, name: &str, schema: Schema) -> Schema {
        if self.type_named(name).is_some() {
            self.duplicates
                .push(format!("the type {name} is declared twice"));
        }
        self.types.push((name.to_owned(), schema));
        json!({ "$ref": format!("#/$defs/{name}") })
    }

    /// The schema of the input property `where` (spec/extensions/filters.md): one filter schema for each filterable
    /// field of the item schema, in code point order. The item schema, and each of its properties, can reference a type
    /// declared before. When the item schema has no filterable field, `validate` and `render` report it.
    pub fn r#where(&mut self, item: &Schema) -> Schema {
        let mut fields: Vec<(&String, &Value)> = self
            .resolve(item)
            .get("properties")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .filter_map(|(field, schema)| {
                self.filter_value_schema(schema)
                    .map(|values| (field, values))
            })
            .collect();
        fields.sort_by_key(|(field, _)| *field);
        let filters: Vec<Value> = fields
            .into_iter()
            .map(|(field, schema)| {
                json!({
                    "properties": {
                        "field": { "const": field },
                        "op": { "enum": ["=", "!="] },
                        "values": { "items": schema, "minItems": 1, "type": "array" }
                    },
                    "required": ["field", "op", "values"],
                    "type": "object"
                })
            })
            .collect();
        if filters.is_empty() {
            self.duplicates.push(
                "the item schema of r#where has no filterable field: an enum of strings, a string, an integer, a number, a boolean, or an array of one of them"
                    .to_owned(),
            );
        }
        json!({
            "description": "Each filter keeps the items whose field is or contains one of the values (op =), or none of the values (op !=).",
            "items": { "anyOf": filters },
            "type": "array"
        })
    }

    fn filter_value_schema<'a>(&'a self, schema: &'a Value) -> Option<&'a Value> {
        if self.is_filterable_scalar(schema) {
            return Some(schema);
        }
        let resolved = self.resolve(schema);
        let items = resolved.get("items").filter(|items| items.is_object())?;
        (resolved.get("type") == Some(&json!("array")) && self.is_filterable_scalar(items))
            .then_some(items)
    }

    fn is_scalar_filter_schema(&self, schema: &Value) -> bool {
        let resolved = self.resolve(schema);
        let enum_of_strings = resolved
            .get("enum")
            .and_then(Value::as_array)
            .is_some_and(|values| !values.is_empty() && values.iter().all(Value::is_string));
        let filterable_type = resolved
            .get("type")
            .and_then(Value::as_str)
            .is_some_and(|kind| FILTERABLE_TYPES.contains(&kind));
        enum_of_strings || filterable_type
    }

    fn is_null_schema(&self, schema: &Value) -> bool {
        self.resolve(schema).get("type").and_then(Value::as_str) == Some("null")
    }

    fn is_filterable_scalar(&self, schema: &Value) -> bool {
        if self.is_scalar_filter_schema(schema) {
            return true;
        }
        let resolved = self.resolve(schema);
        let nullable_enum = resolved
            .get("enum")
            .and_then(Value::as_array)
            .is_some_and(|values| {
                !values.is_empty()
                    && values.iter().all(|v| v.is_string() || v.is_null())
                    && values.iter().any(Value::is_string)
            });
        if nullable_enum {
            return true;
        }
        let nullable_type = resolved
            .get("type")
            .and_then(Value::as_array)
            .is_some_and(|types| {
                types.len() == 2
                    && types.iter().any(|kind| kind.as_str() == Some("null"))
                    && types.iter().any(|kind| {
                        kind.as_str()
                            .is_some_and(|name| FILTERABLE_TYPES.contains(&name))
                    })
            });
        if nullable_type {
            return true;
        }
        let union = match (resolved.get("anyOf"), resolved.get("oneOf")) {
            (Some(branches), None) | (None, Some(branches)) => branches.as_array(),
            _ => None,
        };
        union.is_some_and(|branches| {
            let [first, second] = branches.as_slice() else {
                return false;
            };
            first.is_object()
                && second.is_object()
                && ((self.is_null_schema(first) && self.is_scalar_filter_schema(second))
                    || (self.is_null_schema(second) && self.is_scalar_filter_schema(first)))
        })
    }

    pub fn capability(&mut self, id: &str, capability: Capability) -> &mut Self {
        if self.capabilities.iter().any(|(existing, _)| existing == id) {
            self.duplicates
                .push(format!("the capability {id} is declared twice"));
        }
        self.capabilities.push((id.to_owned(), capability));
        self
    }

    pub fn event(&mut self, id: &str, event: Event) -> &mut Self {
        if self.events.iter().any(|(existing, _)| existing == id) {
            self.duplicates
                .push(format!("the event {id} is declared twice"));
        }
        self.events.push((id.to_owned(), event));
        self
    }

    /// The catalog rules this catalog breaks. Empty when it conforms.
    pub fn validate(&self) -> Vec<String> {
        let mut problems = self.duplicates.clone();
        for (name, target) in &self.targets {
            if !NAME.is_match(name) {
                problems.push(format!("the target name {name} is malformed"));
            }
            self.check_preferences(name, target, &mut problems);
            if target.surfaces.is_empty() {
                problems.push(format!("the target {name} has no surfaces"));
            }
            if has_repeat(&target.surfaces) {
                problems.push(format!("the target {name} repeats a surface"));
            }
            for surface in target
                .surfaces
                .iter()
                .filter(|surface| !NAME.is_match(surface))
            {
                problems.push(format!(
                    "the target {name} names the malformed surface {surface}"
                ));
            }
        }
        for (name, schema) in &self.types {
            if !TYPE_NAME.is_match(name) {
                problems.push(format!("the type name {name} is malformed"));
            }
            if !schema.is_object() {
                problems.push(format!("the type {name} is not a JSON object"));
            }
            for problem in self.reference_problems(schema) {
                problems.push(format!("the type {name} {problem}"));
            }
        }
        for (id, capability) in &self.capabilities {
            let members = [
                ("input", &capability.input),
                ("output", &capability.output),
                ("state", &capability.state),
            ];
            let members = members.into_iter().filter_map(|(member, schema)| {
                schema.as_ref().map(|schema| (member.to_owned(), schema))
            });
            let failures = capability
                .failures
                .iter()
                .map(|(tag, schema)| (format!("failure {tag}"), schema));
            problems.extend(schema_problems(id, members.chain(failures)));
            problems.extend(self.entry_problems(
                id,
                &capability.description,
                &capability.audience,
                capability.input.as_ref(),
            ));
            let input = capability.input.as_ref().map(|schema| self.resolve(schema));
            for (field, targets) in &capability.input_property_audience {
                if !input.is_some_and(|schema| schema["properties"].get(field).is_some())
                    || input
                        .and_then(|schema| schema["required"].as_array())
                        .is_some_and(|required| required.iter().any(|name| name == field))
                {
                    problems.push(format!(
                        "{id} inputPropertyAudience needs an optional property {field}"
                    ));
                }
                if has_repeat(targets) || targets.iter().any(|t| !capability.audience.contains(t)) {
                    problems.push(format!(
                        "{id} inputPropertyAudience.{field} must name distinct targets in the audience"
                    ));
                }
            }
            self.check_views(id, capability, &mut problems);
            let schemas = [&capability.input, &capability.output, &capability.state];
            let failures = capability.failures.iter().map(|(_, schema)| schema);
            for schema in schemas.into_iter().flatten().chain(failures) {
                for problem in self.reference_problems(schema) {
                    problems.push(format!("{id} {problem}"));
                }
            }
        }
        for (id, event) in &self.events {
            if self.capabilities.iter().any(|(existing, _)| existing == id) {
                problems.push(format!("{id} is both a capability and an event"));
            }
            let members = [("input", &event.input), ("payload", &event.payload)];
            problems.extend(schema_problems(
                id,
                members.into_iter().filter_map(|(member, schema)| {
                    schema.as_ref().map(|schema| (member.to_owned(), schema))
                }),
            ));
            problems.extend(self.entry_problems(
                id,
                &event.description,
                &event.audience,
                event.input.as_ref(),
            ));
            if let Some(payload) = &event.payload
                && payload.is_object()
                && !self.is_object(payload)
            {
                problems.push(format!("{id} payload does not describe an object"));
            }
            for schema in [&event.input, &event.payload].into_iter().flatten() {
                for problem in self.reference_problems(schema) {
                    problems.push(format!("{id} {problem}"));
                }
            }
        }
        problems
    }

    fn entry_problems(
        &self,
        id: &str,
        description: &str,
        audience: &[String],
        input: Option<&Schema>,
    ) -> Vec<String> {
        let mut problems = Vec::new();
        if id.len() > 128 || !ID.is_match(id) {
            problems.push(format!("the id {id} is malformed"));
        }
        if description.trim().is_empty() {
            problems.push(format!("{id} has no description"));
        }
        if has_repeat(audience) {
            problems.push(format!("{id} repeats a target in its audience"));
        }
        for target in audience {
            if !self.targets.iter().any(|(name, _)| name == target) {
                problems.push(format!("{id} names the undeclared target {target}"));
            }
        }
        if let Some(input) = input
            && input.is_object()
            && !self.is_object(input)
        {
            problems.push(format!("{id} input does not describe an object"));
        }
        problems
    }

    fn is_object(&self, schema: &Schema) -> bool {
        self.resolve(schema).get("type") == Some(&json!("object"))
    }

    pub fn to_json(&self) -> Result<Value, Vec<String>> {
        let problems = self.validate();
        if !problems.is_empty() {
            return Err(problems);
        }
        let mut document = Map::new();
        document.insert("acidcat".into(), json!("0.1"));
        insert_some(&mut document, "title", self.title.clone().map(Value::from));
        insert_some(
            &mut document,
            "description",
            self.description.clone().map(Value::from),
        );

        let mut targets = Map::new();
        for (name, target) in &self.targets {
            let mut out = Map::new();
            out.insert("surfaces".into(), json!(target.surfaces));
            insert_some(
                &mut out,
                "description",
                target.description.clone().map(Value::from),
            );
            insert_some(&mut out, "options", target.options.clone());
            targets.insert(name.clone(), Value::Object(out));
        }
        document.insert("targets".into(), Value::Object(targets));
        if let Some(scopes) = &self.scopes {
            document.insert("scopes".into(), json!(scopes));
        }

        if !self.types.is_empty() {
            let types = self
                .types
                .iter()
                .map(|(name, schema)| (name.clone(), schema.clone()))
                .collect();
            document.insert("$defs".into(), Value::Object(types));
        }

        let mut capabilities = Map::new();
        for (id, capability) in &self.capabilities {
            let mut out = Map::new();
            out.insert("description".into(), json!(capability.description));
            out.insert("audience".into(), json!(capability.audience));
            insert_some(&mut out, "access", capability.access.clone());
            insert_some(&mut out, "input", capability.input.clone());
            insert_some(&mut out, "output", capability.output.clone());
            insert_some(&mut out, "views", capability.views.clone());
            if !capability.failures.is_empty() {
                let failures = capability
                    .failures
                    .iter()
                    .map(|(tag, schema)| (tag.clone(), schema.clone()))
                    .collect();
                out.insert("failures".into(), Value::Object(failures));
            }
            if capability.read_only {
                out.insert("readOnly".into(), json!(true));
            }
            if let Some(destructive) = capability.destructive {
                out.insert("destructive".into(), json!(destructive));
            }
            if let Some(idempotent) = capability.idempotent {
                out.insert("idempotent".into(), json!(idempotent));
            }
            insert_some(&mut out, "state", capability.state.clone());
            if !capability.input_property_audience.is_empty() {
                out.insert(
                    "inputPropertyAudience".into(),
                    json!(capability.input_property_audience),
                );
            }
            capabilities.insert(id.clone(), Value::Object(out));
        }
        document.insert("capabilities".into(), Value::Object(capabilities));

        if !self.events.is_empty() {
            let mut events = Map::new();
            for (id, event) in &self.events {
                let mut out = Map::new();
                out.insert("description".into(), json!(event.description));
                out.insert("audience".into(), json!(event.audience));
                insert_some(&mut out, "access", event.access.clone());
                insert_some(&mut out, "input", event.input.clone());
                insert_some(&mut out, "payload", event.payload.clone());
                events.insert(id.clone(), Value::Object(out));
            }
            document.insert("events".into(), Value::Object(events));
        }
        Ok(Value::Object(document))
    }

    /// The catalog as JSON text in canonical form, ready to write to `acidcat.catalog.json`, or the rules it breaks.
    pub fn render(&self) -> Result<String, Vec<String>> {
        Ok(canonical_text(&self.to_json()?))
    }

    fn type_named(&self, name: &str) -> Option<&Schema> {
        self.types
            .iter()
            .find(|(existing, _)| existing == name)
            .map(|(_, schema)| schema)
    }

    fn resolve<'a>(&'a self, schema: &'a Schema) -> &'a Schema {
        schema
            .get("$ref")
            .and_then(Value::as_str)
            .and_then(|reference| REFERENCE.captures(reference))
            .and_then(|captures| self.type_named(&captures[1]))
            .unwrap_or(schema)
    }

    fn reference_problems(&self, schema: &Value) -> Vec<String> {
        let mut problems = Vec::new();
        visit(schema, &mut |node| {
            if node.contains_key("$defs") {
                problems
                    .push("carries its own $defs; declare shared types with r#type()".to_owned());
            }
            if let Some(reference) = node.get("$ref") {
                let known = reference
                    .as_str()
                    .and_then(|text| REFERENCE.captures(text))
                    .is_some_and(|captures| self.type_named(&captures[1]).is_some());
                if !known {
                    let text = reference
                        .as_str()
                        .map_or_else(|| reference.to_string(), str::to_owned);
                    problems.push(format!("references {text}, which is not a type"));
                }
            }
        });
        problems
    }
}

fn schema_problems<'a>(
    id: &str,
    schemas: impl Iterator<Item = (String, &'a Schema)>,
) -> Vec<String> {
    schemas
        .filter(|(_, schema)| !schema.is_object())
        .map(|(member, _)| format!("{id} {member} is not a JSON object"))
        .collect()
}

fn insert_some(object: &mut Map<String, Value>, key: &str, value: Option<Value>) {
    if let Some(value) = value {
        object.insert(key.to_owned(), value);
    }
}

fn has_repeat(values: &[String]) -> bool {
    let mut seen = HashSet::new();
    values.iter().any(|value| !seen.insert(value))
}

fn visit(value: &Value, on_object: &mut impl FnMut(&Map<String, Value>)) {
    match value {
        Value::Object(object) => {
            on_object(object);
            object.values().for_each(|inner| visit(inner, on_object));
        }
        Value::Array(items) => items.iter().for_each(|item| visit(item, on_object)),
        _ => {}
    }
}
