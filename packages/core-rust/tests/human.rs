use std::process::Command;
use std::sync::{Arc, Mutex};

use acid_cat_core::cli::{
    CliAliases, CliFormats, CliIo, CliOptions, CliOutput, OutputDefault, OutputForm, exit, run_cli,
};
use acid_cat_core::{App, Application, Capability, CapabilityDefinition, fail};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio_util::sync::CancellationToken;

#[derive(Deserialize, JsonSchema)]
struct Number {
    count: u32,
}

#[derive(Serialize, Deserialize)]
struct Count {
    #[serde(rename(serialize = "n", deserialize = "count"))]
    count: u32,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(tag = "_tag")]
enum Jammed {
    Jammed { at: u32 },
}

fn count() -> CapabilityDefinition<(), Number, Count> {
    Capability::new("probe.count", "Give the count.")
        .audience(["cli"])
        .input::<Number>()
        .output_schema::<Count>(json!({ "type": "object" }))
        .run(|Number { count }, _| async move { Ok(Count { count }) })
}

fn jam() -> CapabilityDefinition<(), acid_cat_core::NoInput, (), Jammed> {
    Capability::new("probe.jam", "Jam the probe.")
        .audience(["cli"])
        .failures::<Jammed>()
        .run(|(), _| async move { fail(Jammed::Jammed { at: 3 }) })
}

fn reset() -> CapabilityDefinition<(), acid_cat_core::NoInput, ()> {
    Capability::new("probe.reset", "Reset the probe.")
        .audience(["cli"])
        .run(|(), _| async { Ok(()) })
}

fn last() -> CapabilityDefinition<(), acid_cat_core::NoInput, Option<Count>> {
    Capability::new("probe.last", "Give the last count, or null.")
        .audience(["cli"])
        .output_schema::<Option<Count>>(json!({ "type": ["object", "null"] }))
        .run(|(), _| async { Ok(None) })
}

#[derive(Deserialize, JsonSchema)]
struct Text {
    text: String,
}

fn report() -> CapabilityDefinition<(), Text, String> {
    Capability::new("probe.report", "Give the text as a report.")
        .audience(["cli"])
        .input::<Text>()
        .output_schema::<String>(json!({ "type": "string", "contentMediaType": "text/plain" }))
        .run(|Text { text }, _| async move { Ok(text) })
}

fn quote() -> CapabilityDefinition<(), Text, String> {
    Capability::new("probe.quote", "Give the text.")
        .audience(["cli"])
        .input::<Text>()
        .output_schema::<String>(json!({ "type": "string" }))
        .run(|Text { text }, _| async move { Ok(text) })
}

fn probe() -> Arc<Application<()>> {
    App::new()
        .target("cli", ["cli"])
        .cli_aliases("cli", CliAliases::new().alias("--jammed", &jam()))
        .capability(count())
        .capability(jam())
        .capability(reset())
        .capability(last())
        .capability(report())
        .capability(quote())
        .build()
        .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"))
}

struct Ran {
    code: i32,
    stdout: String,
    stderr: String,
    document: String,
}

async fn run_with(
    output: Option<CliOutput>,
    args: &[&str],
    auto_form: Option<OutputForm>,
) -> Result<Ran, String> {
    let mut options = CliOptions::new("probe", "0.0.0");
    options.output = output;
    options.auto_form = auto_form;
    run_options(&options, args).await
}

async fn run_options(options: &CliOptions, args: &[&str]) -> Result<Ran, String> {
    let (stdout, stderr) = (
        Arc::new(Mutex::new(Vec::<String>::new())),
        Arc::new(Mutex::new(Vec::<String>::new())),
    );
    let document = Arc::new(Mutex::new(String::new()));
    let (out, err, written) = (stdout.clone(), stderr.clone(), document.clone());
    let mut io = CliIo {
        stdout: Box::new(move |text| out.lock().unwrap().push(text.to_owned())),
        stderr: Box::new(move |text| err.lock().unwrap().push(text.to_owned())),
        write: Box::new(move |text| written.lock().unwrap().push_str(text)),
        stdin: Box::new(|| Ok(Vec::new())),
        cancel: CancellationToken::new(),
    };
    let args: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
    let code = run_cli(&probe(), Arc::new(()), options, &args, &mut io).await?;
    let (stdout, stderr) = (
        stdout.lock().unwrap().join("\n"),
        stderr.lock().unwrap().join("\n"),
    );
    let document = document.lock().unwrap().clone();
    Ok(Ran {
        code,
        stdout,
        stderr,
        document,
    })
}

async fn run(formats: CliFormats, args: &[&str]) -> Result<(i32, String), String> {
    let output = CliOutput::new()
        .default_form(OutputDefault::Auto)
        .formats(formats);
    let ran = run_with(Some(output), args, Some(OutputForm::Human)).await?;
    Ok((ran.code, format!("{}{}", ran.stdout, ran.stderr)))
}

const IN_CHILD: &str = "ACID_CAT_HUMAN_TEST_CHILD";

/// The default panic hook writes to standard error of the process, and the test harness captures it. So the test runs
/// again in a child process, and the parent reads standard error of the child.
#[test]
fn a_value_that_does_not_decode_and_a_format_that_panics_give_the_generic_layout() {
    let name = "a_value_that_does_not_decode_and_a_format_that_panics_give_the_generic_layout";
    if std::env::var_os(IN_CHILD).is_none() {
        let output = Command::new(std::env::current_exe().expect("the path of the test program"))
            .args(["--exact", name, "--nocapture"])
            .env(IN_CHILD, "1")
            .output()
            .expect("the test program runs");
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(output.status.success(), "the child test fails: {stderr}");
        assert!(
            !stderr.contains("the format fails"),
            "standard error: {stderr}"
        );
        return;
    }
    let formats = || {
        CliFormats::new()
            .capability(&count(), |count: &Count, _| {
                format!("count {}", count.count)
            })
            .failure(&jam(), |_: &Jammed, _| panic!("the format fails"))
    };
    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("a runtime");
    assert_eq!(
        runtime.block_on(run(formats(), &["probe", "count", "--count", "2"])),
        Ok((exit::VALUE, "n  2".into()))
    );
    assert_eq!(
        runtime.block_on(run(formats(), &["probe", "jam"])),
        Ok((exit::FAILURE, "_tag  Jammed\nat    3".into()))
    );
}

#[tokio::test]
async fn two_formats_for_one_value_stop_the_command_line_when_it_starts() {
    let formats = CliFormats::new()
        .capability(&count(), |_: &Count, _| "one".into())
        .capability(&count(), |_: &Count, _| "two".into());
    assert_eq!(
        run(formats, &["listCatalog"]).await,
        Err("The command line has two formats for the value of probe.count.".into())
    );
}

const COUNT_JSON: &str = r#"{"n":2}"#;

const COUNT_TEXT: &str = "n  2";

#[tokio::test]
async fn without_the_option_output_the_command_line_writes_json_also_when_auto_gives_the_human_form()
 {
    let json = run_with(
        None,
        &["probe", "count", "--count", "2"],
        Some(OutputForm::Human),
    )
    .await
    .unwrap();
    assert_eq!((json.code, json.stdout.as_str()), (exit::VALUE, COUNT_JSON));
}

#[tokio::test]
async fn the_json_form_writes_a_value_a_failure_and_the_list_on_one_line_and_pretty_writes_an_indent_of_2()
 {
    let failure = run_with(None, &["probe", "jam"], None).await.unwrap();
    assert_eq!(
        (failure.code, failure.stdout.as_str()),
        (exit::FAILURE, r#"{"_tag":"Jammed","at":3}"#)
    );
    let list = run_with(None, &["listCatalog"], None).await.unwrap();
    let entries: serde_json::Value = serde_json::from_str(&list.stdout).unwrap();
    assert_eq!(list.stdout, entries.to_string());
    let mut options = CliOptions::new("probe", "0.0.0");
    options.pretty = Some(true);
    let pretty = run_options(&options, &["probe", "count", "--count", "2"])
        .await
        .unwrap();
    assert_eq!(pretty.stdout, "{\n  \"n\": 2\n}");
}

#[tokio::test]
async fn an_output_flag_can_take_h() {
    let output = CliOutput::new().switch(["-h"], OutputForm::Human);
    let ran = run_with(
        Some(output),
        &["-h", "probe", "count", "--count", "2"],
        None,
    )
    .await
    .unwrap();
    assert_eq!(
        (ran.code, ran.stdout.as_str(), ran.stderr.as_str()),
        (exit::VALUE, COUNT_TEXT, "")
    );
}

#[tokio::test]
async fn auto_gives_the_human_form_only_when_the_options_give_it() {
    let stdout = async |auto_form: Option<OutputForm>| {
        let output = CliOutput::new().default_form(OutputDefault::Auto);
        run_with(Some(output), &["probe", "count", "--count", "2"], auto_form)
            .await
            .unwrap()
            .stdout
    };
    assert_eq!(stdout(Some(OutputForm::Human)).await, COUNT_TEXT);
    assert_eq!(stdout(None).await, COUNT_JSON);
}

#[tokio::test]
async fn the_command_line_stops_when_it_starts_if_an_output_flag_has_the_name_of_a_flag_of_watch_an_alias_or_an_input()
 {
    let fails = async |names: &[&str]| {
        let output = CliOutput::new().switch(names.iter().copied(), OutputForm::Json);
        run_with(Some(output), &["listCatalog"], None).await.err()
    };
    let expected = [
        (
            &["--cursor"][..],
            "The output flag --cursor has the same name as the flag --cursor of watch.",
        ),
        (
            &["--jammed"],
            "The output flag --jammed has the same name as the flag alias --jammed.",
        ),
        (
            &["--count"],
            "The output flag --count has the same name as a flag of the capability probe.count.",
        ),
    ];
    for (names, message) in expected {
        assert_eq!(fails(names).await, Some(message.to_owned()), "{names:?}");
    }
}

#[tokio::test]
async fn a_capability_with_no_output_schema_writes_nothing_in_each_form_and_one_whose_output_schema_allows_null_writes_null()
 {
    for args in [&["probe", "reset"][..], &["-h", "probe", "reset"]] {
        let output = CliOutput::new().switch(["-h"], OutputForm::Human);
        let ran = run_with(Some(output), args, None).await.unwrap();
        assert_eq!(
            (ran.code, ran.stdout.as_str(), ran.stderr.as_str()),
            (exit::VALUE, "", "")
        );
    }
    let null = run_with(None, &["probe", "last"], None).await.unwrap();
    assert_eq!((null.code, null.stdout.as_str()), (exit::VALUE, "null"));
}

const DOCUMENT: &str = "say \"hi\" \\ to\nété 日本";

#[tokio::test]
async fn a_document_is_written_as_it_is_in_each_form_and_a_string_with_no_media_type_is_json() {
    let human = || {
        let formats = CliFormats::new().capability(&report(), |_: &String, _| "formatted".into());
        CliOutput::new()
            .switch(["-h"], OutputForm::Human)
            .formats(formats)
    };
    for text in [DOCUMENT, ""] {
        for form in [&[][..], &["-h"]] {
            let args: Vec<&str> = [form, &["probe", "report", "--text", text]].concat();
            let ran = run_with(Some(human()), &args, None).await.unwrap();
            assert_eq!(
                (
                    ran.code,
                    ran.document.as_str(),
                    ran.stdout.as_str(),
                    ran.stderr.as_str()
                ),
                (exit::VALUE, text, "", ""),
                "{args:?}"
            );
        }
    }
    let quoted = run_with(None, &["probe", "quote", "--text", DOCUMENT], None)
        .await
        .unwrap();
    assert_eq!(
        (quoted.stdout, quoted.document),
        (serde_json::to_string(DOCUMENT).unwrap(), String::new())
    );
}
