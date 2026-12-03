use crate::schema::resolve;
use serde_json::{Map, Value, json};

/// How the command line sets `limit` on each call of a page output (spec/surfaces/cli.md#pages).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pages {
    /// The input has no integer `limit`: each call keeps the `limit` of the input.
    NoLimit,
    /// The `limit` of the input has no `maximum`.
    AnyLimit,
    /// The `limit` of the input has this `maximum`.
    LimitUpTo(i64),
}

/// The pages of a capability, or `None` when its output is not a page output (spec/surfaces/cli.md#pages).
pub fn pages(
    input: Option<&Value>,
    output: Option<&Value>,
    types: &Map<String, Value>,
) -> Option<Pages> {
    let empty = Map::new();
    let properties_of = |schema: &Value| -> Map<String, Value> {
        resolve(schema, types)
            .get("properties")
            .and_then(Value::as_object)
            .unwrap_or(&empty)
            .clone()
    };
    let properties = properties_of(input?);
    let page = properties_of(output?);
    let type_of = |schemas: &Map<String, Value>, name: &str| -> Option<Value> {
        let property = schemas.get(name).filter(|property| property.is_object())?;
        resolve(property, types).get("type").cloned()
    };
    if type_of(&properties, "cursor") != Some(json!("string"))
        || type_of(&page, "items") != Some(json!("array"))
        || !page.contains_key("nextCursor")
    {
        return None;
    }
    let limit = properties
        .get("limit")
        .filter(|limit| limit.is_object())
        .map(|limit| resolve(limit, types));
    let Some(limit) = limit.filter(|limit| limit.get("type") == Some(&json!("integer"))) else {
        return Some(Pages::NoLimit);
    };
    let maximum = limit
        .get("maximum")
        .and_then(Value::as_f64)
        .filter(|maximum| maximum.fract() == 0.0 && *maximum >= 1.0);
    Some(match maximum {
        Some(maximum) => Pages::LimitUpTo(maximum as i64),
        None => Pages::AnyLimit,
    })
}

fn page_input(pages: Pages, input: &Value, gathered: usize) -> Value {
    let Value::Object(object) = input else {
        return input.clone();
    };
    let limit = match (pages, object.get("limit")) {
        (Pages::NoLimit, _) => None,
        (Pages::LimitUpTo(maximum), None) => Some(json!(maximum)),
        (_, Some(wanted)) if wanted.is_i64() => {
            let remaining = wanted.as_i64().unwrap_or_default() - gathered as i64;
            Some(match pages {
                Pages::LimitUpTo(maximum) => json!(remaining.min(maximum)),
                _ => json!(remaining),
            })
        }
        (_, Some(wanted)) if wanted.is_number() => {
            let remaining = wanted.as_f64().unwrap_or_default() - gathered as f64;
            Some(match pages {
                Pages::LimitUpTo(maximum) => json!(remaining.min(maximum as f64)),
                _ => json!(remaining),
            })
        }
        _ => None,
    };
    let mut sent = object.clone();
    if let Some(limit) = limit {
        sent.insert("limit".into(), limit);
    }
    Value::Object(sent)
}

/// The input of the first call of a page output: `input` with the `limit` of one page.
pub fn first_page(pages: Pages, input: &Value) -> Value {
    page_input(pages, input, 0)
}

/// After a page: the value to write, or the input of the next call with the items of the pages so far.
#[derive(Clone, Debug, PartialEq)]
pub enum PageStep {
    Last(Value),
    Next { input: Value, gathered: Vec<Value> },
}

pub fn after_page(pages: Pages, input: &Value, mut gathered: Vec<Value>, page: Value) -> PageStep {
    let Value::Object(mut page) = page else {
        return PageStep::Last(page);
    };
    if let Some(Value::Array(items)) = page.get("items") {
        gathered.extend(items.iter().cloned());
    }
    let reached = pages != Pages::NoLimit
        && input
            .get("limit")
            .and_then(Value::as_f64)
            .is_some_and(|wanted| gathered.len() as f64 >= wanted);
    match page.get("nextCursor").and_then(Value::as_str) {
        Some(cursor) if !reached => {
            let mut next = match page_input(pages, input, gathered.len()) {
                Value::Object(next) => next,
                _ => Map::new(),
            };
            next.insert("cursor".into(), json!(cursor));
            PageStep::Next {
                input: Value::Object(next),
                gathered,
            }
        }
        _ => {
            page.insert("items".into(), Value::Array(gathered));
            PageStep::Last(Value::Object(page))
        }
    }
}
