use serde_json::{Value, json};

use super::filters::{FilterField, filters};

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
