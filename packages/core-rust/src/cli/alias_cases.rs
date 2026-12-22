use serde_json::{Map, Value, json};

use super::{AliasKind, ArgumentsRead, Position, cli_aliases, read_arguments};

const CASES: &str = include_str!("../../tests/fixtures/cli_alias_cases.json");

fn target_entries(entries: &Value) -> Map<String, Value> {
    entries
        .as_array()
        .expect("a list of entries")
        .iter()
        .filter(|entry| entry["inTarget"] == Value::Bool(true))
        .map(|entry| {
            let id = entry["id"].as_str().expect("an id").to_owned();
            let input = &entry["input"];
            let mut definition = json!({ "description": "" });
            if input.is_object() {
                definition["input"] = input.clone();
            }
            (id, definition)
        })
        .collect()
}

#[test]
fn the_aliases_give_the_errors_the_aliases_and_the_default_of_the_model_in_each_case() {
    let fixture: Value = serde_json::from_str(CASES).expect("the cases of the model are JSON");
    let target = fixture["target"].as_str().expect("a target");
    let capabilities = target_entries(&fixture["capabilities"]);
    let events = target_entries(&fixture["events"]);
    let cases = fixture["cases"].as_array().expect("a list of cases");
    assert!(!cases.is_empty());
    for case in cases {
        let surfaces: Vec<&str> = if case["surface"] == Value::Bool(true) {
            vec!["cli"]
        } else {
            Vec::new()
        };
        let options = case
            .get("settings")
            .map_or_else(|| json!({}), |settings| json!({ "cli": settings }));
        let catalog = json!({
            "targets": { target: { "surfaces": surfaces, "options": options } },
            "capabilities": capabilities,
            "events": events,
        });
        let result = cli_aliases(&catalog, target);
        let aliases: Vec<Value> = result
            .aliases
            .iter()
            .map(|alias| {
                let kind = match alias.kind {
                    AliasKind::Capability => "capability",
                    AliasKind::Event => "event",
                };
                let mut each = json!({ "name": alias.name, "kind": kind, "id": alias.id });
                if let Some(input) = &alias.fixed_input {
                    each["input"] = Value::Object(input.clone());
                }
                if !alias.arguments.is_empty() {
                    each["arguments"] = json!(alias.arguments);
                }
                each
            })
            .collect();
        let actual = json!({
            "errors": result.errors,
            "aliases": aliases,
            "default": result.default.map(|alias| alias.name),
        });
        let expected = json!({
            "errors": case["errors"],
            "aliases": case["aliases"],
            "default": case["default"],
        });
        assert_eq!(actual, expected, "{case}");
    }
}

#[test]
fn the_aliases_give_the_errors_and_the_generic_commands_of_the_model_in_each_case() {
    let fixture: Value = serde_json::from_str(CASES).expect("the cases of the model are JSON");
    let target = fixture["target"].as_str().expect("a target");
    let capabilities = target_entries(&fixture["generic"]["capabilities"]);
    let events = target_entries(&fixture["generic"]["events"]);
    let cases = fixture["generic"]["cases"]
        .as_array()
        .expect("a list of cases");
    assert!(!cases.is_empty());
    for case in cases {
        let catalog = json!({
            "targets": { target: { "surfaces": ["cli"], "options": { "cli": case["settings"] } } },
            "capabilities": capabilities,
            "events": events,
        });
        let result = cli_aliases(&catalog, target);
        assert_eq!(json!(result.errors), case["errors"], "{case}");
        if !result.errors.is_empty() {
            continue;
        }
        let commands = json!({
            "callCapability": result.generic.call,
            "listCatalog": result.generic.list,
            "watchEvent": result.generic.watch,
        });
        assert_eq!(
            (&commands, &json!(result.generic.help)),
            (&case["commands"], &case["help"]),
            "{case}"
        );
    }
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .expect("a list")
        .iter()
        .map(|item| item.as_str().expect("a string").to_owned())
        .collect()
}

#[test]
fn reading_the_arguments_gives_the_arguments_or_the_flag_with_no_value_of_the_model_in_each_case() {
    let fixture: Value = serde_json::from_str(CASES).expect("the cases of the model are JSON");
    let readings = &fixture["readings"];
    let value_flags = strings(&readings["valueFlags"]);
    let cases = readings["cases"].as_array().expect("a list of cases");
    assert!(!cases.is_empty());
    for case in cases {
        let positions: Vec<Position> = case["positions"]
            .as_array()
            .expect("a list of positions")
            .iter()
            .map(|position| Position {
                name: position["name"].as_str().expect("a name").to_owned(),
                repeated: position["repeated"] == Value::Bool(true),
            })
            .collect();
        let expected = match case.get("read") {
            Some(read) => ArgumentsRead::Read(strings(read)),
            None => ArgumentsRead::MissingValue(
                case["missingValue"].as_str().expect("a flag").to_owned(),
            ),
        };
        assert_eq!(
            read_arguments(&strings(&case["args"]), &positions, &value_flags),
            expected,
            "{case}"
        );
    }
}
