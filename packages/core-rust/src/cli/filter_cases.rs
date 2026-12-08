use serde_json::{Value, json};

use super::filters::{FilterField, filter_list, filters, input_filter_fields};

const CASES: &str = include_str!("../../tests/fixtures/cli_filter_cases.json");

#[test]
fn the_filters_give_the_filters_or_the_error_of_the_model_in_each_case() {
    let fixture: Value = serde_json::from_str(CASES).expect("the cases of the model are JSON");
    let fields: Vec<FilterField> = fixture["fields"]
        .as_array()
        .expect("a list of fields")
        .iter()
        .map(|field| {
            FilterField::new(
                field["field"].as_str().expect("a field name"),
                field["schema"].clone(),
            )
        })
        .collect();
    let cases = fixture["cases"].as_array().expect("a list of cases");
    assert!(!cases.is_empty());
    for case in cases {
        let texts: Vec<String> = case["texts"]
            .as_array()
            .expect("a list of texts")
            .iter()
            .map(|text| text.as_str().expect("a text").to_owned())
            .collect();
        let actual = match filters(&fields, &texts) {
            Ok(read) => json!({ "filters": read }),
            Err(error) => json!({ "error": error.message }),
        };
        let mut expected = case.clone();
        if let Some(object) = expected.as_object_mut() {
            object.remove("texts");
        }
        assert_eq!(actual, expected, "{case}");
    }
}

#[test]
fn nullable_scalar_filters_are_recognized_listed_and_parsed() {
    let filter_of = |field: &str, items: Value| {
        json!({
            "type": "object",
            "required": ["field", "op", "values"],
            "properties": {
                "field": { "const": field },
                "op": { "enum": ["=", "!="] },
                "values": { "type": "array", "minItems": 1, "items": items }
            }
        })
    };
    let input = json!({
        "type": "object",
        "$defs": {
            "Size": { "type": "string", "enum": ["small", "large"] },
            "NullableCount": { "type": ["null", "integer"], "maximum": 10 }
        },
        "properties": {
            "where": {
                "type": "array",
                "items": {
                    "anyOf": [
                        filter_of("active", json!({ "type": ["boolean", "null"] })),
                        filter_of("backupSize", json!({ "anyOf": [{ "$ref": "#/$defs/Size" }, { "type": "null" }] })),
                        filter_of("code", json!({ "type": ["string", "null"], "maxLength": 4 })),
                        filter_of("count", json!({ "$ref": "#/$defs/NullableCount" })),
                        filter_of("finish", json!({ "enum": ["matte", "gloss", null] })),
                        filter_of("label", json!({ "anyOf": [{ "type": "string" }, { "type": "null" }] })),
                        filter_of("meta", json!({ "anyOf": [{ "type": "object" }, { "type": "null" }] })),
                        filter_of("mixed", json!({ "type": ["string", "integer"] })),
                        filter_of("nothing", json!({ "type": "null" })),
                        filter_of("rank", json!({ "oneOf": [{ "type": "integer", "minimum": 1 }, { "type": "null" }] }))
                    ]
                }
            }
        }
    });
    let fields = input_filter_fields(&input).expect("filter fields");
    assert_eq!(
        filter_list(&input).as_deref(),
        Some(
            "Filters (--where <field>=<value>,... or <field>!=<value>,...):\n  active=<true|false>\n  backupSize=<small|large>\n  code=<string>\n  count=<integer>\n  finish=<matte|gloss>\n  label=<string>\n  rank=<integer>"
        )
    );
    let parsed = filters(
        &fields,
        &[
            "active=true".into(),
            "backupSize=small".into(),
            "code=null".into(),
            "count=5".into(),
            "finish!=gloss".into(),
            "label=hi".into(),
            "rank=2,3".into(),
        ],
    )
    .unwrap_or_else(|error| panic!("valid filters failed: {}", error.message));
    assert_eq!(
        parsed,
        json!([
            { "field": "active", "op": "=", "values": [true] },
            { "field": "backupSize", "op": "=", "values": ["small"] },
            { "field": "code", "op": "=", "values": ["null"] },
            { "field": "count", "op": "=", "values": [5] },
            { "field": "finish", "op": "!=", "values": ["gloss"] },
            { "field": "label", "op": "=", "values": ["hi"] },
            { "field": "rank", "op": "=", "values": [2, 3] }
        ])
    );
    for invalid in [
        "active=null",
        "backupSize=medium",
        "code=12345",
        "count=11",
        "count=null",
        "finish=satin",
        "rank=0",
    ] {
        assert!(
            filters(&fields, &[invalid.into()]).is_err(),
            "{invalid} must be refused"
        );
    }
}
