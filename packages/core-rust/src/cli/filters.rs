use serde_json::{Map, Value, json};

use super::{UsageError, exit, is_string_enum, object_at, usage_error, value_of};
use crate::schema::resolve;

/// The name of the input property that gives a filter flag (spec/surfaces/cli.md#filters).
pub(super) const WHERE: &str = "where";

/// A field that a filter flag reads, with its resolved field schema.
#[derive(Clone, Debug)]
pub(super) struct FilterField {
    name: String,
    schema: Value,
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
    let lines = fields
        .iter()
        .map(|field| format!("  {}=<{}>", field.name, placeholder(&field.schema)));
    Some(
        std::iter::once(
            "Filters (--where <field>=<value>,... or <field>!=<value>,...):".to_owned(),
        )
        .chain(lines)
        .collect::<Vec<_>>()
        .join("\n"),
    )
}

fn invalid(message: String) -> UsageError {
    usage_error(message, exit::INVALID_INPUT)
}

fn filter_value(schema: &Value, text: &str) -> Option<Value> {
    if let Some(strings) = is_string_enum(schema) {
        return strings.contains(&text).then(|| json!(text));
    }
    match schema.get("type").and_then(Value::as_str) {
        Some("boolean") => match text {
            "true" => Some(json!(true)),
            "false" => Some(json!(false)),
            _ => None,
        },
        Some("integer" | "number") => value_of(WHERE, text, schema).ok(),
        _ => Some(json!(text)),
    }
}

fn value_kind(schema: &Value) -> String {
    if let Some(strings) = is_string_enum(schema) {
        return format!("one of: {}", strings.join(", "));
    }
    match schema.get("type").and_then(Value::as_str) {
        Some("boolean") => "true or false",
        Some("integer") => "an integer",
        _ => "a number",
    }
    .to_owned()
}

fn filter(fields: &[FilterField], text: &str) -> Result<Value, UsageError> {
    let is_operator = |character: char| "!<=>~".contains(character);
    let Some(start) = text.find(is_operator) else {
        return Err(invalid(format!(
            "The filter {text} of --where has no operator. Use = or !=."
        )));
    };
    let field = &text[..start];
    let rest = &text[start..];
    let end = rest
        .find(|character| !is_operator(character))
        .unwrap_or(rest.len());
    let (op, list) = rest.split_at(end);
    if op != "=" && op != "!=" {
        return Err(invalid(format!(
            "The filter {text} of --where has the operator {op} after the field {field}. Use = or !=."
        )));
    }
    let Some(found) = fields.iter().find(|each| each.name == field) else {
        let names: Vec<&str> = fields.iter().map(|each| each.name.as_str()).collect();
        return Err(invalid(format!(
            "The filter {text} of --where has the field {field}, which is not a filter field. The filter fields are: {}.",
            names.join(", ")
        )));
    };
    if list.is_empty() {
        return Err(invalid(format!(
            "The filter {text} of --where has no value for the field {field}."
        )));
    }
    let values = list
        .split(',')
        .map(|value| {
            filter_value(&found.schema, value).ok_or_else(|| {
                invalid(format!(
                    "The value {value} of the field {field} in the filter {text} of --where must be {}.",
                    value_kind(&found.schema)
                ))
            })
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
