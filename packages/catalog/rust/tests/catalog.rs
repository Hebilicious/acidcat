use acid_cat_catalog::{Capability, Catalog, Event, Target, canonical_json, canonical_text};
use serde_json::json;

#[path = "../examples/player.rs"]
mod player;

fn expected(path: &str) -> String {
    std::fs::read_to_string(format!("{}/{path}", env!("CARGO_MANIFEST_DIR")))
        .expect("the expected file exists")
}

fn testdata(name: &str) -> String {
    expected(&format!("../testdata/{name}"))
}

#[test]
fn writes_the_player_catalog_in_canonical_form() {
    let rendered = player::player_catalog()
        .render()
        .expect("the catalog conforms");
    assert_eq!(
        rendered,
        expected("examples/acidcatgen/player.acidcat.json")
    );
}

#[test]
fn writes_every_value_of_the_shared_test_catalog() {
    let catalog: serde_json::Value =
        serde_json::from_str(&testdata("canonical.json")).expect("the shared test catalog is JSON");
    assert_eq!(
        canonical_text(&catalog),
        testdata("acidcatgen/canonical.acidcat.json")
    );
}

#[test]
fn writes_the_hints_of_a_capability_in_canonical_order() {
    let mut catalog = Catalog::new(None, None);
    catalog
        .target(
            "agents",
            Target {
                surfaces: vec!["mcp".into()],
                ..Target::default()
            },
        )
        .capability(
            "notes.count.read",
            Capability {
                state: Some(json!({ "type": "integer" })),
                idempotent: Some(true),
                destructive: Some(false),
                read_only: true,
                audience: vec!["agents".into()],
                description: "Read the number of notes.".into(),
                ..Capability::default()
            },
        );
    assert_eq!(
        catalog.render().expect("the catalog conforms"),
        testdata("acidcatgen/hints.acidcat.json")
    );
}

#[test]
fn writes_the_filters_of_an_item_schema() {
    let mut catalog = Catalog::new(None, None);
    catalog.target(
        "agents",
        Target {
            surfaces: vec!["mcp".into()],
            ..Target::default()
        },
    );
    let size = catalog.r#type(
        "Size",
        json!({ "type": "string", "enum": ["small", "large"] }),
    );
    let sizes = catalog.r#type("Sizes", json!({ "type": "array", "items": size }));
    let nullable_count = catalog.r#type("NullableCount", json!({ "type": ["null", "integer"] }));
    let part = catalog.r#type(
        "Part",
        json!({
            "type": "object",
            "properties": {
                "name": { "type": "string" },
                "size": size,
                "sizes": sizes,
                "finish": { "enum": ["matte", "gloss"] },
                "count": { "type": "integer" },
                "weight": { "type": "number" },
                "stocked": { "type": "boolean" },
                "code": { "type": ["string", "null"] },
                "label": { "anyOf": [{ "type": "string" }, { "type": "null" }] },
                "rank": { "oneOf": [{ "type": "integer" }, { "type": "null" }] },
                "backupSize": { "anyOf": [size, { "type": "null" }] },
                "nullableFinish": { "enum": ["matte", "gloss", null] },
                "nullableCount": nullable_count,
                "dimensions": { "type": "object" },
                "meta": { "anyOf": [{ "type": "object" }, { "type": "null" }] },
                "mixed": { "type": ["string", "integer"] },
                "nothing": { "type": "null" },
                "tags": { "type": "array", "items": { "type": "string" } },
                "notes": { "type": "array", "items": { "type": "object" } },
                "matrix": { "type": "array", "items": { "type": "array", "items": { "type": "integer" } } }
            }
        }),
    );
    let filters = catalog.r#where(&part);
    catalog.capability(
        "parts.list",
        Capability {
            description: "List the parts that match the filters.".into(),
            audience: vec!["agents".into()],
            read_only: true,
            input: Some(json!({ "type": "object", "properties": { "where": filters } })),
            output: Some(json!({ "type": "array", "items": part })),
            ..Capability::default()
        },
    );
    assert_eq!(
        catalog.render().expect("the catalog conforms"),
        testdata("acidcatgen/where.acidcat.json")
    );
}

#[test]
fn refuses_filters_for_an_item_schema_with_no_filterable_field() {
    let mut catalog = Catalog::new(None, None);
    catalog.r#where(&json!({ "type": "object", "properties": { "tags": { "type": "array" } } }));
    let problems = catalog.render().expect_err("the catalog does not conform");
    assert!(
        problems
            .iter()
            .any(|problem| problem.contains("no filterable field"))
    );
}

fn string_list(value: Option<&serde_json::Value>) -> Vec<String> {
    value
        .and_then(serde_json::Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| item.as_str().expect("a string item").to_owned())
                .collect()
        })
        .unwrap_or_default()
}

fn build_catalog_from_document(document: &serde_json::Value) -> Catalog {
    let mut catalog = Catalog::new(None, None);
    if let Some(scopes) = document.get("scopes") {
        catalog.scopes(string_list(Some(scopes)));
    }
    if let Some(targets) = document
        .get("targets")
        .and_then(serde_json::Value::as_object)
    {
        for (name, target) in targets {
            catalog.target(
                name,
                Target {
                    surfaces: string_list(target.get("surfaces")),
                    options: target.get("options").cloned(),
                    ..Target::default()
                },
            );
        }
    }
    if let Some(defs) = document.get("$defs").and_then(serde_json::Value::as_object) {
        for (name, schema) in defs {
            catalog.r#type(name, schema.clone());
        }
    }
    if let Some(capabilities) = document
        .get("capabilities")
        .and_then(serde_json::Value::as_object)
    {
        for (id, entry) in capabilities {
            let failures = entry
                .get("failures")
                .and_then(serde_json::Value::as_object)
                .map(|map| {
                    map.iter()
                        .map(|(tag, schema)| (tag.clone(), schema.clone()))
                        .collect()
                })
                .unwrap_or_default();
            catalog.capability(
                id,
                Capability {
                    description: entry["description"]
                        .as_str()
                        .expect("a capability description")
                        .to_owned(),
                    audience: string_list(entry.get("audience")),
                    input_property_audience: entry
                        .get("inputPropertyAudience")
                        .map(|fields| {
                            serde_json::from_value(fields.clone())
                                .expect("an input property audience")
                        })
                        .unwrap_or_default(),
                    access: entry.get("access").cloned(),
                    input: entry.get("input").cloned(),
                    output: entry.get("output").cloned(),
                    views: entry.get("views").cloned(),
                    state: entry.get("state").cloned(),
                    failures,
                    ..Capability::default()
                },
            );
        }
    }
    if let Some(events) = document
        .get("events")
        .and_then(serde_json::Value::as_object)
    {
        for (id, entry) in events {
            catalog.event(
                id,
                Event {
                    description: entry["description"]
                        .as_str()
                        .expect("an event description")
                        .to_owned(),
                    audience: string_list(entry.get("audience")),
                    access: entry.get("access").cloned(),
                    input: entry.get("input").cloned(),
                    payload: entry.get("payload").cloned(),
                },
            );
        }
    }
    catalog
}

fn build_catalog_from_ops(ops: &[serde_json::Value]) -> Catalog {
    let mut catalog = Catalog::new(None, None);
    for op in ops {
        let name = op["name"].as_str().expect("op name");
        match op["kind"].as_str().expect("op kind") {
            "target" => {
                catalog.target(
                    name,
                    Target {
                        surfaces: string_list(op.get("surfaces")),
                        ..Target::default()
                    },
                );
            }
            "type" => {
                catalog.r#type(name, op["schema"].clone());
            }
            "capability" => {
                catalog.capability(
                    name,
                    Capability {
                        description: op["description"]
                            .as_str()
                            .expect("op description")
                            .to_owned(),
                        audience: string_list(op.get("audience")),
                        ..Capability::default()
                    },
                );
            }
            "event" => {
                catalog.event(
                    name,
                    Event {
                        description: op["description"]
                            .as_str()
                            .expect("op description")
                            .to_owned(),
                        audience: string_list(op.get("audience")),
                        ..Event::default()
                    },
                );
            }
            kind => panic!("unsupported op kind: {kind}"),
        }
    }
    catalog
}

#[test]
fn reports_the_shared_invalid_catalog_cases() {
    let file: serde_json::Value =
        serde_json::from_str(&testdata("invalid.json")).expect("invalid.json is JSON");
    let cases = file["cases"].as_array().expect("cases is an array");
    for entry in cases {
        let Some(errors) = entry
            .get("libraryErrors")
            .and_then(serde_json::Value::as_array)
        else {
            continue;
        };
        let name = entry["name"].as_str().expect("case name");
        let expected: Vec<String> = errors
            .iter()
            .map(|error| {
                error
                    .as_str()
                    .expect("error string")
                    .replace("{typeFn}", "r#type()")
            })
            .collect();
        let catalog = if let Some(ops) = entry.get("ops").and_then(serde_json::Value::as_array) {
            build_catalog_from_ops(ops)
        } else {
            build_catalog_from_document(&entry["document"])
        };
        assert_eq!(catalog.validate(), expected, "{name}");
        assert!(catalog.render().is_err(), "{name}");
    }
}

#[test]
fn writes_canonical_json_with_no_spaces_and_every_key_sorted() {
    let value = json!({ "b": [1.0, "x\u{1}\"\n"], "a": { "d": null, "c": true } });
    assert_eq!(
        canonical_json(&value),
        r#"{"a":{"c":true,"d":null},"b":[1,"x\u0001\"\n"]}"#
    );
}

#[test]
fn writes_options_cli_flag_sets_in_canonical_form() {
    let mut catalog = Catalog::new(None, None);
    catalog
        .target(
            "cli",
            Target {
                surfaces: vec!["cli".into()],
                options: Some(json!({
                    "cli": {
                        "flagSets": {
                            "implementation.conform": {
                                "webhook": {},
                                "capnp": { "primary": "address" }
                            }
                        }
                    }
                })),
                ..Target::default()
            },
        )
        .capability(
            "implementation.conform",
            Capability {
                description: "Run conformance checks.".into(),
                audience: vec!["cli".into()],
                input: Some(json!({
                    "type": "object",
                    "properties": {
                        "capnp": {
                            "type": "object",
                            "title": "Cap'n Proto",
                            "required": ["address"],
                            "properties": {
                                "address": { "type": "string" },
                                "tls": { "type": "boolean" }
                            }
                        },
                        "webhook": {
                            "type": "object",
                            "title": "Webhook",
                            "required": ["cert"],
                            "properties": {
                                "cert": { "type": "string" },
                                "minTtlMs": { "type": "integer" }
                            }
                        }
                    }
                })),
                ..Capability::default()
            },
        );
    assert_eq!(
        catalog.render().expect("valid catalog"),
        testdata("acidcatgen/flagsets.acidcat.json")
    );
}
