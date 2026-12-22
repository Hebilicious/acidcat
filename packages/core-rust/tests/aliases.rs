use std::process::Command;
use std::sync::{Arc, Mutex};

use acid_cat_core::cli::{CliAliases, CliIo, CliOptions, CliOutput, OutputForm, exit, run_cli};
use acid_cat_core::{App, Application, CapabilityDefinition, Emitted, EventDefinition, Target};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

mod fixture_program;

use fixture_program::fixture;

type Capability = acid_cat_core::Capability<()>;
type Event = acid_cat_core::Event<()>;

fn fixture_cli(args: &[&str]) -> (i32, String) {
    let output = Command::new(fixture())
        .arg("cli")
        .args(args)
        .output()
        .expect("the fixture runs");
    let stdout = String::from_utf8(output.stdout).expect("the output is UTF-8");
    (output.status.code().unwrap_or(-1), stdout)
}

fn probe_with(
    settings: Value,
    capabilities: Vec<CapabilityDefinition<()>>,
    events: Vec<EventDefinition<()>>,
) -> Arc<Application<()>> {
    let mut app = App::new().title("Probe").target_with(
        "cli",
        Target {
            surfaces: vec!["cli".into()],
            options: Some(json!({ "cli": settings })),
            ..Target::default()
        },
    );
    for capability in capabilities {
        app = app.capability(capability);
    }
    for event in events {
        app = app.event(event);
    }
    app.build()
        .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"))
}

fn ping() -> CapabilityDefinition<()> {
    Capability::new("probe.ping", "Ping.")
        .audience(["cli"])
        .run(|(), _| async move { Ok(()) })
}

async fn run(
    app: &Arc<Application<()>>,
    options: CliOptions,
    args: &[&str],
) -> Result<(i32, String), String> {
    let written = Arc::new(Mutex::new(String::new()));
    let (stdout, stderr, document) = (written.clone(), written.clone(), written.clone());
    let mut io = CliIo {
        stdout: Box::new(move |text| stdout.lock().unwrap().push_str(text)),
        stderr: Box::new(move |text| stderr.lock().unwrap().push_str(text)),
        write: Box::new(move |text| document.lock().unwrap().push_str(text)),
        stdin: Box::new(|| Ok(Vec::new())),
        cancel: CancellationToken::new(),
    };
    let args: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
    let code = run_cli(app, Arc::new(()), &options, &args, &mut io).await?;
    let text = written.lock().unwrap().clone();
    Ok((code, text))
}

#[test]
fn the_help_lists_the_aliases() {
    let (_, help) = fixture_cli(&["--help"]);
    assert!(
        help.ends_with(
            "\nAliases:\n  --hello\n  broken-ticks [flags]\n  check <path> [flags]\n  echoes '<json>' [--cursor <string>] [--max-age-ms <integer>]\n  fixed-note [flags]\n  fixture [flags]\n  flagsets --endpoint <string> [flags]\n  flagsets-fixed [flags]\n  fmt <items>...\n  format <text> [flags]\n  held-keys\n  list --count <integer> [flags]\n  notes '<json>'\n  notes add --text <string> [flags]\n  notes loud --text <string>\n  page <text>\n  pages --count <integer> [flags]\n  pick <fast|slow> [<label>] [flags]\n  quick [flags]\n  raw '<json>'\n  read <text> [flags]\n  release --key <string>\n  review [<label>] [flags]\n  review record <text>\n  say --text <string>\n  shout hello\n  steps [<steps>...] [flags]\n  ticks [flags]\n  ticks-to <count> [flags]\n"
        ),
        "{help}"
    );
}

#[test]
fn an_unknown_flag_before_a_value_has_exit_code_3_and_names_the_flag_through_watch_and_through_an_alias_of_an_event()
 {
    for args in [
        &["watchEvent", "fixture.ticks", "--count", "1", "--nope", "x"][..],
        &["ticks", "--nope", "x"],
    ] {
        let output = Command::new(fixture())
            .arg("cli")
            .args(args)
            .output()
            .expect("the fixture runs");
        assert_eq!(output.status.code(), Some(exit::INVALID_INPUT), "{args:?}");
        assert_eq!(output.stdout, b"", "{args:?}");
        assert_eq!(
            String::from_utf8_lossy(&output.stderr),
            "Unknown flag --nope.\n",
            "{args:?}"
        );
    }
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct Reading {
    room: String,
}

fn readings() -> EventDefinition<()> {
    Event::new("probe.readings", "Give one reading of the room.")
        .audience(["cli"])
        .input::<Reading>()
        .payload::<Reading>()
        .subscribe(|reading: Reading, _| futures::stream::iter([Ok(Emitted::new(reading))]))
        .untyped()
}

#[tokio::test]
async fn the_command_line_stops_when_it_starts_if_an_alias_breaks_a_rule() {
    let start = |settings: Value| async move {
        run(
            &probe_with(settings, vec![ping()], vec![readings()]),
            CliOptions::new("probe", "0.0.0"),
            &["listCatalog"],
        )
        .await
    };
    assert_eq!(
        start(json!({ "aliases": { "--help": { "capability": "probe.ping" } } })).await,
        Err("target cli: the alias --help has the name of a flag of the command line".to_owned())
    );
    let (code, text) = start(json!({
        "aliases": { "hall": { "event": "probe.readings", "input": { "room": "hall" }, "x-note": "The hall." } },
        "default": "hall"
    }))
    .await
    .expect("the aliases follow the rules");
    assert_eq!(code, exit::VALUE, "{text}");
}

#[test]
fn cli_aliases_write_options_cli_with_one_default_command_alias_at_most() {
    let build = |aliases: fn(CliAliases, &CapabilityDefinition<()>) -> CliAliases| {
        let ping = ping();
        App::new()
            .target("cli", ["cli"])
            .cli_aliases("cli", aliases(CliAliases::new(), &ping))
            .capability(ping)
            .build()
    };
    let app = build(|aliases, ping| aliases.alias_default("ping", ping).alias("--ping", ping))
        .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"));
    assert_eq!(
        app.catalog()["targets"]["cli"]["options"],
        json!({ "cli": { "aliases": { "ping": { "capability": "probe.ping" }, "--ping": { "capability": "probe.ping" } }, "default": "ping" } })
    );
    let problems = |aliases| build(aliases).err().unwrap_or_default();
    assert_eq!(
        problems(|aliases, ping| aliases
            .alias_default("ping", ping)
            .alias_default("pong", ping)),
        ["target cli: the aliases ping, pong are all default aliases. Give one at most"]
    );
    assert_eq!(
        problems(|aliases, ping| aliases.alias_default("--ping", ping)),
        ["target cli: the default alias --ping is a flag alias. Make it a command alias"]
    );
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct Note {
    text: Option<String>,
    loud: Option<bool>,
}

#[test]
fn a_property_of_the_fixed_input_that_is_none_stays_a_flag_of_the_alias() {
    let note = Capability::new("probe.note", "Write a note.")
        .audience(["cli"])
        .input::<Note>()
        .run(|_: Note, _| async move { Ok(()) });
    let app = App::new()
        .target("cli", ["cli"])
        .cli_aliases(
            "cli",
            CliAliases::new().alias_with(
                "shout",
                &note,
                Note {
                    text: None,
                    loud: Some(true),
                },
            ),
        )
        .capability(note)
        .build()
        .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"));
    assert_eq!(
        app.catalog()["targets"]["cli"]["options"]["cli"]["aliases"]["shout"],
        json!({ "capability": "probe.note", "input": { "loud": true } })
    );
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct CopyPaths {
    #[serde(rename = "fromPath")]
    from_path: String,
    #[serde(rename = "toPath")]
    to_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    snake_name: Option<String>,
}

#[tokio::test]
async fn flag_case_exact_and_kebab_modes_and_startup_validation() {
    let make_copy = || {
        Capability::new("files.copy", "Copy a file.")
            .audience(["cli"])
            .input::<CopyPaths>()
            .output::<CopyPaths>()
            .run(|paths: CopyPaths, _| async move { Ok(paths) })
    };
    let exact_app = App::new()
        .target("cli", ["cli"])
        .capability(make_copy())
        .build()
        .unwrap();
    let (code, stdout) = run(
        &exact_app,
        CliOptions::new("files", "1.0.0"),
        &[
            "files",
            "copy",
            "--fromPath",
            "a",
            "--toPath",
            "b",
            "--snake_name",
            "s",
        ],
    )
    .await
    .unwrap();
    assert_eq!(code, exit::VALUE);
    assert_eq!(
        serde_json::from_str::<Value>(&stdout).unwrap(),
        json!({ "fromPath": "a", "toPath": "b", "snake_name": "s" })
    );

    let kebab_app = App::new()
        .target_with(
            "cli",
            acid_cat_core::Target {
                surfaces: vec!["cli".into()],
                description: None,
                options: Some(json!({ "cli": { "flagCase": "kebab" } })),
            },
        )
        .capability(make_copy())
        .build()
        .unwrap();
    let (code, stdout) = run(
        &kebab_app,
        CliOptions::new("files", "1.0.0"),
        &[
            "files",
            "copy",
            "--from-path",
            "a",
            "--to-path",
            "b",
            "--snake-name",
            "s",
        ],
    )
    .await
    .unwrap();
    assert_eq!(code, exit::VALUE);
    assert_eq!(
        serde_json::from_str::<Value>(&stdout).unwrap(),
        json!({ "fromPath": "a", "toPath": "b", "snake_name": "s" })
    );
    let (code, output) = run(
        &kebab_app,
        CliOptions::new("files", "1.0.0"),
        &["files", "copy", "--fromPath", "a", "--to-path", "b"],
    )
    .await
    .unwrap();
    assert_eq!(code, exit::INVALID_INPUT);
    assert!(output.contains("Unknown flag --fromPath."), "{output}");

    let colliding = Capability::new("bad.collide", "Collide.")
        .audience(["cli"])
        .input_schema::<Value>(json!({
            "type": "object",
            "properties": {
                "maxAge": { "type": "integer" },
                "max_age": { "type": "integer" }
            }
        }))
        .run(|_: Value, _| async move { Ok(()) });
    let bad_app = App::new()
        .target_with(
            "cli",
            acid_cat_core::Target {
                surfaces: vec!["cli".into()],
                description: None,
                options: Some(json!({ "cli": { "flagCase": "kebab" } })),
            },
        )
        .capability(colliding)
        .build()
        .unwrap();
    let err = run(&bad_app, CliOptions::new("bad", "1.0.0"), &["listCatalog"])
        .await
        .unwrap_err();
    assert!(err.contains("both give the CLI flag --max-age"), "{err}");

    for flag_case in ["kebab", "any"] {
        let reserved = Capability::new("bad.reserved", "Reserved.")
            .audience(["cli"])
            .input_schema::<Value>(json!({
                "type": "object",
                "properties": {
                    "Help": { "type": "boolean" },
                    "Version": { "type": "string" }
                }
            }))
            .run(|_: Value, _| async move { Ok(()) });
        let reserved_app = App::new()
            .target_with(
                "cli",
                acid_cat_core::Target {
                    surfaces: vec!["cli".into()],
                    description: None,
                    options: Some(json!({ "cli": { "flagCase": flag_case } })),
                },
            )
            .capability(reserved)
            .build()
            .unwrap();
        let err = run(
            &reserved_app,
            CliOptions::new("bad", "1.0.0"),
            &["listCatalog"],
        )
        .await
        .unwrap_err();
        assert!(
            err.contains("gives the CLI flag --help, which is a reserved flag")
                && err.contains("gives the CLI flag --version, which is a reserved flag"),
            "flagCase={flag_case}: {err}"
        );
    }
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(tag = "_tag")]
enum OfflineError {
    Offline { since: String },
}

#[derive(Serialize, Deserialize)]
struct OfflinePayload {
    since: String,
}

#[tokio::test]
async fn shared_failure_tag_formatters_and_startup_validation() {
    let first = Capability::new("probe.first", "First.")
        .audience(["cli"])
        .failures::<OfflineError>()
        .run(|(), _| async move {
            acid_cat_core::fail(OfflineError::Offline {
                since: "10:00".into(),
            })
        });
    let second = Capability::new("probe.second", "Second.")
        .audience(["cli"])
        .failures::<OfflineError>()
        .run(|(), _| async move {
            acid_cat_core::fail(OfflineError::Offline {
                since: "11:00".into(),
            })
        });
    let formats = acid_cat_core::cli::CliFormats::new()
        .failure_tag("Offline", |p: &OfflinePayload, _| {
            format!("shared-offline {}", p.since)
        })
        .failure(&second, |e: &OfflineError, _| match e {
            OfflineError::Offline { since } => format!("override-offline {since}"),
        });
    let app = App::new()
        .target("cli", ["cli"])
        .capability(first)
        .capability(second)
        .build()
        .unwrap();

    let output = acid_cat_core::cli::CliOutput::new()
        .switch(["--human"], acid_cat_core::cli::OutputForm::Human)
        .formats(formats);
    let (code, stdout) = run(
        &app,
        CliOptions::new("probe", "1.0.0").output(output.clone()),
        &["--human", "probe", "first"],
    )
    .await
    .unwrap();
    assert_eq!(code, exit::FAILURE);
    assert_eq!(stdout, "shared-offline 10:00");

    let (code, stdout) = run(
        &app,
        CliOptions::new("probe", "1.0.0").output(output),
        &["--human", "probe", "second"],
    )
    .await
    .unwrap();
    assert_eq!(code, exit::FAILURE);
    assert_eq!(stdout, "override-offline 11:00");

    let dup = acid_cat_core::cli::CliOutput::new().formats(
        acid_cat_core::cli::CliFormats::new()
            .failure_tag("Offline", |_: &OfflinePayload, _| "a".into())
            .failure_tag("Offline", |_: &OfflinePayload, _| "b".into()),
    );
    let err = run(
        &app,
        CliOptions::new("probe", "1.0.0").output(dup),
        &["listCatalog"],
    )
    .await
    .unwrap_err();
    assert!(
        err.contains("two formats for the failure of Offline"),
        "{err}"
    );

    let unknown = acid_cat_core::cli::CliOutput::new().formats(
        acid_cat_core::cli::CliFormats::new()
            .failure_tag("Unused", |_: &OfflinePayload, _| "x".into()),
    );
    let err = run(
        &app,
        CliOptions::new("probe", "1.0.0").output(unknown),
        &["listCatalog"],
    )
    .await
    .unwrap_err();
    assert!(
        err.contains("format for Unused, which is not a failure"),
        "{err}"
    );
}

#[tokio::test]
async fn flag_set_startup_rejects_unknown_event_and_output_flag_collisions() {
    let start = |flag_case: Option<&'static str>, flag_sets: Value, output: Option<CliOutput>| async move {
        let cap = Capability::new("probe.run", "Run.")
            .audience(["cli"])
            .input_schema::<Value>(json!({
                "type": "object",
                "properties": {
                    "webhook": { "type": "object", "properties": { "cert": { "type": "string" }, "minTtlMs": { "type": "integer" } } },
                    "emptyChild": { "type": "object", "properties": { "": { "type": "string" } } },
                    "dashChild": { "type": "object", "properties": { "-bad": { "type": "string" } } },
                    "spaceChild": { "type": "object", "properties": { "bad name": { "type": "string" } } }
                }
            }))
            .run(|_: Value, _| async move { Ok(()) });
        let ev = Event::new("probe.ticks", "Ticks.")
            .audience(["cli"])
            .input_schema::<Value>(json!({
                "type": "object",
                "properties": { "opts": { "type": "object", "properties": { "x": { "type": "string" } } } }
            }))
            .subscribe(|_: Value, _| futures::stream::empty());
        let mut cli_opts = serde_json::Map::from_iter([("flagSets".into(), flag_sets)]);
        if let Some(fc) = flag_case {
            cli_opts.insert("flagCase".into(), json!(fc));
        }
        let app = App::new()
            .target_with(
                "cli",
                Target {
                    surfaces: vec!["cli".into()],
                    options: Some(json!({ "cli": Value::Object(cli_opts) })),
                    ..Target::default()
                },
            )
            .capability(cap)
            .event(ev)
            .build()
            .unwrap();
        let mut opts = CliOptions::new("probe", "0.0.0");
        if let Some(output) = output {
            opts = opts.output(output);
        }
        run(&app, opts, &["listCatalog"]).await.unwrap_err()
    };
    assert!(
        start(None, json!({ "probe.missing": { "webhook": {} } }), None)
            .await
            .contains("not a capability")
    );
    assert!(
        start(None, json!({ "probe.ticks": { "opts": {} } }), None)
            .await
            .contains("not a capability")
    );
    for prop in ["emptyChild", "dashChild", "spaceChild"] {
        assert!(
            start(Some("exact"), json!({ "probe.run": { prop: {} } }), None)
                .await
                .contains("not a valid flag name")
        );
    }
    assert!(
        start(
            Some("any"),
            json!({ "probe.run": { "webhook": {} } }),
            Some(CliOutput::new().switch(["--webhookMinTtlMs"], OutputForm::Json)),
        )
        .await
        .contains("--webhookMinTtlMs")
    );
}

#[tokio::test]
async fn flag_sets_follow_exact_and_kebab_flag_case_modes() {
    let run_mode = |flag_case: Option<&str>, args: &[&str]| {
        let owned_args: Vec<String> = args.iter().map(|s| (*s).to_owned()).collect();
        let fc = flag_case.map(str::to_owned);
        async move {
            let cap = Capability::new("probe.run", "Run.")
                .audience(["cli"])
                .input_schema::<Value>(json!({
                    "type": "object",
                    "properties": {
                        "admin": {
                            "type": "object",
                            "properties": { "powerLimit": { "type": "integer" } }
                        }
                    }
                }))
                .output_schema::<Value>(json!({ "type": "object" }))
                .run(|input: Value, _| async move { Ok(input) });
            let mut cli_opts = serde_json::Map::from_iter([(
                "flagSets".into(),
                json!({ "probe.run": { "admin": {} } }),
            )]);
            if let Some(fc) = fc {
                cli_opts.insert("flagCase".into(), json!(fc));
            }
            let app = App::new()
                .target_with(
                    "cli",
                    Target {
                        surfaces: vec!["cli".into()],
                        options: Some(json!({ "cli": Value::Object(cli_opts) })),
                        ..Target::default()
                    },
                )
                .capability(cap)
                .build()
                .unwrap();
            let refs: Vec<&str> = owned_args.iter().map(String::as_str).collect();
            run(&app, CliOptions::new("probe", "0.0.0"), &refs)
                .await
                .unwrap()
        }
    };
    let want = json!({ "admin": { "powerLimit": 5 } });
    let (code, out) = run_mode(None, &["probe", "run", "--admin-powerLimit", "5"]).await;
    assert_eq!(code, exit::VALUE, "{out}");
    assert_eq!(serde_json::from_str::<Value>(&out).unwrap(), want);

    let (code, out) = run_mode(Some("kebab"), &["probe", "run", "--admin-power-limit", "5"]).await;
    assert_eq!(code, exit::VALUE, "{out}");
    assert_eq!(serde_json::from_str::<Value>(&out).unwrap(), want);

    let (code, out) = run_mode(Some("kebab"), &["probe", "run", "--admin-powerLimit", "5"]).await;
    assert_eq!(code, exit::INVALID_INPUT, "{out}");
    assert!(out.contains("--admin-powerLimit"), "{out}");
}
