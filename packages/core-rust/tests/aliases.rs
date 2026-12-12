use std::process::Command;
use std::sync::{Arc, Mutex};

use acid_cat_core::cli::{CliAliases, CliIo, CliOptions, exit, run_cli};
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
            "\nAliases:\n  --hello\n  broken-ticks [--cursor <string>] [--max-age-ms <integer>]\n  check <path> [--strict]\n  echoes '<json>' [--cursor <string>] [--max-age-ms <integer>]\n  fixed-note [--loud]\n  fixture [--count <integer>] [--extra <json>] [--label <string>] [--ratio <number>] [--steps <integer>...] [--tags <string>...] [--verbose]\n  fmt <items>...\n  format <text> [--check] [--path <string>]\n  held-keys\n  notes '<json>'\n  notes add --text <string> [--loud]\n  notes loud --text <string>\n  page <text>\n  pages --count <integer> [--cursor <string>] [--limit <integer>] [--where <filter>...]\n  pick <fast|slow> [<label>] [--count <integer>] [--extra <json>] [--ratio <number>] [--steps <integer>...] [--tags <string>...] [--verbose]\n  quick [--count <integer>] [--extra <json>] [--label <string>] [--ratio <number>] [--steps <integer>...] [--tags <string>...] [--verbose]\n  raw '<json>'\n  read <text> [--data <json>]\n  release --key <string>\n  review [<label>] [--count <integer>] [--extra <json>] [--ratio <number>] [--steps <integer>...] [--tags <string>...] [--verbose]\n  review record <text>\n  say --text <string>\n  shout hello\n  steps [<steps>...] [--count <integer>] [--extra <json>] [--label <string>] [--ratio <number>] [--tags <string>...] [--verbose]\n  ticks [--gap <integer>] [--key <string>] [--cursor <string>] [--max-age-ms <integer>]\n  ticks-to <count> [--gap <integer>] [--key <string>] [--cursor <string>] [--max-age-ms <integer>]\n"
        ),
        "{help}"
    );
}

#[test]
fn an_unknown_flag_before_a_value_has_exit_code_3_and_names_the_flag_through_watch_and_through_an_alias_of_an_event()
 {
    for args in [
        &["watch", "fixture.ticks", "--count", "1", "--nope", "x"][..],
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
            &["list"],
        )
        .await
    };
    assert_eq!(
        start(json!({ "aliases": { "list": { "capability": "probe.ping" } } })).await,
        Err(
            "target cli: the alias list has the name of a command or a flag of the command line"
                .to_owned()
        )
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
