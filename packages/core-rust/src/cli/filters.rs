use std::sync::Arc;

use acid_cat_catalog::canonical_json;
use serde_json::{Map, Value, json};

use super::{UsageError, exit, filled, is_string_enum, number_value, object_at, usage_error};
use crate::facts_generated::filter_messages;
use crate::schema::{Validator, resolve};

/// The name of the input property that gives a filter flag (spec/surfaces/cli.md#filters).
pub(super) const WHERE: &str = "where";

pub(super) struct FilterField {
    name: String,
    schema: Value,
    validator: Option<Arc<Validator>>,
}

impl FilterField {
    #[cfg(test)]
    pub(super) fn new(name: &str, schema: Value) -> Self {
        let validator = Validator::new(&schema, &Map::new()).ok().map(Arc::new);
        FilterField {
            name: name.to_owned(),
            schema,
            validator,
        }
    }

    fn accepts(&self, value: &Value) -> bool {
        self.validator
            .as_ref()
            .is_none_or(|validator| validator.issues(value).is_none())
    }
}

fn field_name(field: &Value) -> Option<&str> {
    match field.get("const") {
        Some(name) => name.as_str(),
        None => match field.get("enum")?.as_array()?.as_slice() {
            [name] => name.as_str(),
            _ => None,
        },
    }
}

fn is_filter_field(schema: &Value) -> bool {
    is_string_enum(schema).is_some()
        || matches!(
            schema.get("type").and_then(Value::as_str),
            Some("string" | "integer" | "number" | "boolean")
        )
}

/// The filter fields of the property `where`, or `None` when the property is not a filter flag.
pub(super) fn filter_fields(
    property: &Value,
    definitions: &Map<String, Value>,
) -> Option<Vec<FilterField>> {
    let property = resolve(property, definitions);
    if property.get("type") != Some(&json!("array")) {
        return None;
    }
    let items = resolve(property.get("items")?, definitions);
    let filters = items
        .get("anyOf")
        .or_else(|| items.get("oneOf"))?
        .as_array()?;
    let mut fields = Vec::new();
    for filter in filters {
        let properties = resolve(filter, definitions).get("properties")?;
        let name = field_name(resolve(properties.get("field")?, definitions))?;
        let values = resolve(properties.get("values")?, definitions);
        if values.get("type") != Some(&json!("array")) {
            return None;
        }
        let schema = resolve(
            values.get("items").filter(|items| items.is_object())?,
            definitions,
        );
        if is_filter_field(schema) {
            fields.push(FilterField {
                name: name.to_owned(),
                schema: schema.clone(),
                validator: Validator::new(schema, definitions).ok().map(Arc::new),
            });
        }
    }
    Some(fields)
}

/// The filter fields of an input schema whose property `where` is a filter flag.
pub(super) fn input_filter_fields(input: &Value) -> Option<Vec<FilterField>> {
    filter_fields(
        object_at(input, "properties").get(WHERE)?,
        object_at(input, "$defs"),
    )
}

fn placeholder(schema: &Value) -> String {
    if let Some(strings) = is_string_enum(schema) {
        return strings.join("|");
    }
    match schema.get("type").and_then(Value::as_str) {
        Some("boolean") => "true|false".to_owned(),
        Some(kind) => kind.to_owned(),
        None => "json".to_owned(),
    }
}

/// The filter list of the help of a command whose input has a filter flag.
pub(super) fn filter_list(input: &Value) -> Option<String> {
    let fields = input_filter_fields(input)?;
    let lines = fields.iter().map(|field| {
        filled(
            filter_messages::HELP_LINE,
            &[
                ("field", &field.name),
                ("value", &placeholder(&field.schema)),
            ],
        )
    });
    Some(
        std::iter::once(filter_messages::HELP_HEADER.to_owned())
            .chain(lines)
            .collect::<Vec<_>>()
            .join("\n"),
    )
}

fn invalid(template: &str, parts: &[(&str, &str)]) -> UsageError {
    usage_error(filled(template, parts), exit::INVALID_INPUT)
}

fn filter_value(schema: &Value, text: &str) -> Value {
    match schema.get("type").and_then(Value::as_str) {
        Some("boolean") if text == "true" || text == "false" => json!(text == "true"),
        Some("integer" | "number") => number_value(text).unwrap_or_else(|| json!(text)),
        _ => json!(text),
    }
}

fn filter(fields: &[FilterField], text: &str) -> Result<Value, UsageError> {
    let is_operator = |character: char| "!<=>~".contains(character);
    let Some(start) = text.find(is_operator) else {
        return Err(invalid(filter_messages::NO_OPERATOR, &[("filter", text)]));
    };
    let field = &text[..start];
    let rest = &text[start..];
    let end = rest
        .find(|character| !is_operator(character))
        .unwrap_or(rest.len());
    let (op, list) = rest.split_at(end);
    if op != "=" && op != "!=" {
        return Err(invalid(
            filter_messages::OTHER_OPERATOR,
            &[("filter", text), ("operator", op), ("field", field)],
        ));
    }
    let Some(found) = fields.iter().find(|each| each.name == field) else {
        let names: Vec<&str> = fields.iter().map(|each| each.name.as_str()).collect();
        return Err(invalid(
            filter_messages::UNKNOWN_FIELD,
            &[
                ("filter", text),
                ("field", field),
                ("fields", &names.join(", ")),
            ],
        ));
    };
    if list.is_empty() {
        return Err(invalid(
            filter_messages::NO_VALUE,
            &[("filter", text), ("field", field)],
        ));
    }
    let values = list
        .split(',')
        .map(|value| {
            let parsed = filter_value(&found.schema, value);
            if found.accepts(&parsed) {
                Ok(parsed)
            } else {
                Err(invalid(
                    filter_messages::REFUSED_VALUE,
                    &[
                        ("value", value),
                        ("field", field),
                        ("filter", text),
                        ("schema", &canonical_json(&found.schema)),
                    ],
                ))
            }
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({ "field": field, "op": op, "values": values }))
}

/// The value of `where` from the values of each occurrence of the filter flag.
pub(super) fn filters(fields: &[FilterField], texts: &[String]) -> Result<Value, UsageError> {
    if let [only] = texts
        && let Ok(array @ Value::Array(_)) = serde_json::from_str::<Value>(only)
    {
        return Ok(array);
    }
    texts
        .iter()
        .map(|text| filter(fields, text))
        .collect::<Result<_, _>>()
        .map(Value::Array)
}
