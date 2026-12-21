use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{Map, Value, json};
use tokio_util::sync::CancellationToken;

use super::flagsets::{CliFlagConfig, CliFlagSet, CliFlagSets};
use super::{CliIo, FlagCase, check_cli_flags, cli_aliases, parse_flags};
use crate::App;
use crate::schema::{cli_input_schema, target_catalog};
use crate::session::Session;

const CASES: &str = include_str!("../../../spec-ts/test/fixtures/cli-flagsets-cases.json");

#[test]
fn the_flag_set_validation_matches_the_model_in_each_case() {
    let fixture: Value = serde_json::from_str(CASES).expect("model cases JSON");
    let cases = fixture["validationCases"].as_array().expect("cases");
    assert_eq!(cases.len(), 11);
    for (index, row) in cases.iter().enumerate() {
        let input = &row["input"];
        let addr_type = if input["primaryIsBool"] == true {
            "boolean"
        } else {
            "string"
        };
        let mut child_props = Map::from_iter([("address".into(), json!({ "type": addr_type }))]);
        if input["hasForbiddenChild"] == true {
            child_props.insert(
                "upload".into(),
                json!({ "type": "string", "format": "acidcat-attachment" }),
            );
        }
        let prop_schema = if input["isObjectWithProps"] == true {
            let mut obj = Map::from_iter([
                ("type".into(), json!("object")),
                ("properties".into(), Value::Object(child_props)),
            ]);
            if input["primaryRequired"] == true {
                obj.insert("required".into(), json!(["address"]));
            }
            Value::Object(obj)
        } else {
            json!({ "type": "string" })
        };
        let mut top_props = Map::from_iter([("capnp".into(), prop_schema)]);
        if input["hasCollision"] == true {
            top_props.insert("capnpAddress".into(), json!({ "type": "string" }));
        }
        let mut def = Map::new();
        if input["hasPrimary"] == true {
            def.insert(
                "primary".into(),
                json!(if input["primaryInProps"] == true {
                    "address"
                } else {
                    "missing"
                }),
            );
        }
        let mut cli_opts = Map::from_iter([
            ("flagCase".into(), json!("kebab")),
            (
                "flagSets".into(),
                json!({ "impl.run": { "capnp": Value::Object(def) } }),
            ),
        ]);
        if input["inAliasArguments"] == true {
            cli_opts.insert(
                "aliases".into(),
                json!({ "run": { "capability": "impl.run", "arguments": ["capnp"] } }),
            );
        }
        let mut cap = json!({
            "description": "Run.",
            "audience": if input["inTarget"] == true { json!(["cli", "other"]) } else { json!(["other"]) },
            "input": { "type": "object", "properties": Value::Object(top_props) }
        });
        if input["propVisible"] != true {
            cap["inputPropertyAudience"] = json!({ "capnp": ["other"] });
        }
        let catalog = json!({
            "acidcat": "0.1",
            "targets": {
                "cli": { "surfaces": ["cli"], "options": { "cli": Value::Object(cli_opts) } },
                "other": { "surfaces": ["http"] }
            },
            "capabilities": { "impl.run": cap }
        });
        let mut all_errors = check_cli_flags(&catalog, "cli");
        all_errors.extend(cli_aliases(&target_catalog(&catalog, "cli"), "cli").errors);
        assert_eq!(
            all_errors.is_empty(),
            row["valid"].as_bool().unwrap(),
            "case {index} ({}): {all_errors:?}",
            row["reason"]
        );
    }
}

#[tokio::test]
async fn the_flag_set_runtime_matches_the_model_in_each_case() {
    let fixture: Value = serde_json::from_str(CASES).expect("model cases JSON");
    let cases = fixture["runtimeCases"].as_array().expect("cases");
    assert_eq!(cases.len(), 32);
    let app = App::<()>::new()
        .target("cli", ["cli"])
        .build()
        .expect("app builds");
    let session = Session::open(&app, "cli", Arc::new(()));
    let sets = CliFlagSets::from([("webhook".into(), CliFlagSet::default())]);

    for (index, row) in cases.iter().enumerate() {
        let (input, want) = (&row["input"], &row["result"]);
        let mut webhook = json!({
            "type": "object", "title": "Webhook",
            "properties": { "cert": { "type": "string" }, "timeoutMs": { "type": "integer" } }
        });
        if input["hasRequiredChild"] == true {
            webhook["required"] = json!(["cert"]);
        }
        let mut input_schema = json!({
            "type": "object",
            "properties": { "note": { "type": "string", "contentMediaType": "text/plain" }, "webhook": webhook }
        });
        if input["topRequired"] == true {
            input_schema["required"] = json!(["webhook"]);
        }
        let mut args = Vec::new();
        if input["stdinRequested"] == true {
            args.extend(["--note".into(), "-".into()]);
        }
        if input["hasRequiredChild"] == true && input["requiredChildGiven"] == true {
            args.extend(["--webhook-cert".into(), "cert.pem".into()]);
        }
        if input["optionalChildGiven"] == true {
            args.extend(["--webhook-timeout-ms".into(), "0".into()]);
        }
        let stdin_reads = Arc::new(AtomicUsize::new(0));
        let counter = stdin_reads.clone();
        let mut io = CliIo {
            stdout: Box::new(|_| {}),
            stderr: Box::new(|_| {}),
            write: Box::new(|_| {}),
            stdin: Box::new(move || {
                counter.fetch_add(1, Ordering::SeqCst);
                Ok(b"from-stdin".to_vec())
            }),
            cancel: CancellationToken::new(),
        };
        let schema = cli_input_schema(&input_schema, &Map::new());
        let parsed = parse_flags(
            &args,
            &schema,
            CliFlagConfig::new(FlagCase::Kebab, Some(&sets)),
            &mut io,
            &session,
            None,
        )
        .await;
        assert_eq!(
            stdin_reads.load(Ordering::SeqCst) > 0,
            want["readsStdin"] == true,
            "case {index}"
        );
        let outcome = want["outcome"].as_str().unwrap();
        if outcome == "missing-required" {
            let err = parsed.expect_err("expected missing-required error");
            assert_eq!(err.code, want["exitCode"].as_i64().unwrap() as i32);
            assert!(
                err.message.contains("--webhook-cert"),
                "case {index}: {}",
                err.message
            );
            continue;
        }
        let parsed = parsed.unwrap_or_else(|err| panic!("case {index}: {}", err.message));
        assert_eq!(
            parsed.contains_key("webhook"),
            want["includeProperty"] == true,
            "case {index}"
        );
        if outcome == "empty-object" {
            assert_eq!(parsed.get("webhook"), Some(&json!({})), "case {index}");
        }
    }
    session.close();
}
