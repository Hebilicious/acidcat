use std::sync::Arc;

use acid_cat_catalog::canonical_json;
use serde_json::{Map, Value, json};

use super::{UsageError, exit, filled, is_string_enum, number_value, object_at, usage_error};
use crate::facts_generated::filter_messages;
use crate::schema::{Validator, resolve};

/// The name of the input property that gives a filter flag (spec/surfaces/cli.md#filters).
pub(super) const WHERE: &str = "where";

#[derive(Clone, Debug, PartialEq, Eq)]
enum FilterScalar {
    Enum(Vec<String>),
    String,
    Integer,
    Number,
    Boolean,
}

pub(super) struct FilterField {
    name: String,
    schema: Value,
    scalar: FilterScalar,
    validator: Option<Arc<Validator>>,
}

impl FilterField {
    #[cfg(test)]
    pub(super) fn new(name: &str, schema: Value) -> Self {
        let defs = Map::new();
        let scalar = filterable_scalar(&schema, &defs).unwrap_or(FilterScalar::String);
        let validator = Validator::new(&schema, &defs).ok().map(Arc::new);
        FilterField {
            name: name.to_owned(),
            schema,
            scalar,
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

fn scalar_kind(name: &str) -> Option<FilterScalar> {
    match name {
        "string" => Some(FilterScalar::String),
        "integer" => Some(FilterScalar::Integer),
        "number" => Some(FilterScalar::Number),
        "boolean" => Some(FilterScalar::Boolean),
        _ => None,
    }
}

fn scalar_filter_schema(schema: &Value, definitions: &Map<String, Value>) -> Option<FilterScalar> {
    let resolved = resolve(schema, definitions);
    if let Some(strings) = is_string_enum(resolved) {
        return Some(FilterScalar::Enum(
            strings.into_iter().map(str::to_owned).collect(),
        ));
    }
    resolved
        .get("type")
        .and_then(Value::as_str)
        .and_then(scalar_kind)
}

fn is_null_schema(schema: &Value, definitions: &Map<String, Value>) -> bool {
    resolve(schema, definitions)
        .get("type")
        .and_then(Value::as_str)
        == Some("null")
}

fn filterable_scalar(schema: &Value, definitions: &Map<String, Value>) -> Option<FilterScalar> {
    if let Some(scalar) = scalar_filter_schema(schema, definitions) {
        return Some(scalar);
    }
    let resolved = resolve(schema, definitions);
    if let Some(values) = resolved.get("enum").and_then(Value::as_array)
        && !values.is_empty()
        && values.iter().all(|v| v.is_string() || v.is_null())
    {
        let strings: Vec<String> = values
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect();
        if !strings.is_empty() {
            return Some(FilterScalar::Enum(strings));
        }
    }
    if let Some(types) = resolved.get("type").and_then(Value::as_array)
        && types.len() == 2
        && types.iter().any(|kind| kind.as_str() == Some("null"))
    {
        for kind in types {
            if let Some(name) = kind.as_str().filter(|name| *name != "null")
                && let Some(scalar) = scalar_kind(name)
            {
                return Some(scalar);
            }
        }
    }
    let union = match (resolved.get("anyOf"), resolved.get("oneOf")) {
        (Some(branches), None) | (None, Some(branches)) => branches.as_array(),
        _ => None,
    };
    if let Some([first, second]) = union.map(Vec::as_slice)
        && first.is_object()
        && second.is_object()
    {
        if is_null_schema(first, definitions) {
            return scalar_filter_schema(second, definitions);
        }
        if is_null_schema(second, definitions) {
            return scalar_filter_schema(first, definitions);
        }
    }
    None
}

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
        if let Some(scalar) = filterable_scalar(schema, definitions) {
            fields.push(FilterField {
                name: name.to_owned(),
                schema: schema.clone(),
                scalar,
                validator: Validator::new(schema, definitions).ok().map(Arc::new),
            });
        }
    }
    Some(fields)
}

pub(super) fn input_filter_fields(input: &Value) -> Option<Vec<FilterField>> {
    filter_fields(
        object_at(input, "properties").get(WHERE)?,
        object_at(input, "$defs"),
    )
}

fn placeholder(scalar: &FilterScalar) -> String {
    match scalar {
        FilterScalar::Enum(strings) => strings.join("|"),
        FilterScalar::Boolean => "true|false".to_owned(),
        FilterScalar::String => "string".to_owned(),
        FilterScalar::Integer => "integer".to_owned(),
        FilterScalar::Number => "number".to_owned(),
    }
}

pub(super) fn filter_list(input: &Value) -> Option<String> {
    let fields = input_filter_fields(input)?;
    let lines = fields.iter().map(|field| {
        filled(
            filter_messages::HELP_LINE,
            &[
                ("field", &field.name),
                ("value", &placeholder(&field.scalar)),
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

fn filter_value(scalar: &FilterScalar, text: &str) -> Value {
    match scalar {
        FilterScalar::Boolean if text == "true" || text == "false" => json!(text == "true"),
        FilterScalar::Integer | FilterScalar::Number => {
            number_value(text).unwrap_or_else(|| json!(text))
        }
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
            let parsed = filter_value(&found.scalar, value);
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
