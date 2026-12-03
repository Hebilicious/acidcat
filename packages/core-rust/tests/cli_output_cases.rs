use acid_cat_core::cli::{
    CliOutput, OutputDefault, OutputForm, OutputKind, PageStep, Pages, StandardInput, Written,
    after_page, first_page, output_form, output_kind, pages, standard_input, written,
};
use acid_cat_core::{CallFailure, Kind, Outcome};
use serde_json::{Value, json};

const CASES: &str = include_str!("fixtures/cli_output_cases.json");

fn cases() -> Value {
    serde_json::from_str(CASES).expect("the cases of the model are JSON")
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .expect("a list of strings")
        .iter()
        .map(|each| each.as_str().expect("a string").to_owned())
        .collect()
}

fn form(value: &Value) -> OutputForm {
    match value.as_str() {
        Some("human") => OutputForm::Human,
        Some("json") => OutputForm::Json,
        _ => panic!("{value} is not a form"),
    }
}

fn with_flag(output: CliOutput, flag: &Value) -> CliOutput {
    let names = strings(&flag["names"]);
    match flag.get("values").and_then(Value::as_array) {
        Some(values) => output.values(
            names,
            values.iter().map(|pair| {
                let value = pair[0].as_str().expect("a value").to_owned();
                (value, form(&pair[1]))
            }),
        ),
        None => output.switch(names, form(&flag["form"])),
    }
}

fn output_of(flags: &Value) -> CliOutput {
    flags
        .as_array()
        .expect("a list of output flags")
        .iter()
        .fold(CliOutput::new(), with_flag)
}

fn env_of(case: &Value) -> impl Fn(&str) -> Option<String> {
    let env = case["env"].as_object().expect("an environment").clone();
    move |name| env.get(name).and_then(Value::as_str).map(str::to_owned)
}

#[test]
fn the_automatic_form_gives_the_form_of_the_model_in_each_case() {
    for case in cases()["auto"].as_array().expect("a list of cases") {
        let actual = output_form(case["isTerminal"] == Value::Bool(true), env_of(case));
        assert_eq!(actual, form(&case["form"]), "{case}");
    }
}

#[test]
fn the_check_of_the_output_flags_gives_the_messages_of_the_model_in_each_case() {
    let cases = cases();
    let others: Vec<(String, String)> = cases["problems"]["others"]
        .as_array()
        .expect("a list of other flags")
        .iter()
        .map(|other| {
            let pair = strings(other);
            (pair[0].clone(), pair[1].clone())
        })
        .collect();
    for case in cases["problems"]["cases"]
        .as_array()
        .expect("a list of cases")
    {
        let output = output_of(&case["flags"]);
        assert_eq!(
            output.problems(&others),
            strings(&case["messages"]),
            "{case}"
        );
    }
}

#[test]
fn the_output_flags_in_the_arguments_give_the_form_the_arguments_or_the_error_of_the_model_in_each_case()
 {
    let cases = cases();
    let output = output_of(&cases["choices"]["flags"]);
    for case in cases["choices"]["cases"]
        .as_array()
        .expect("a list of cases")
    {
        let expected = match case.get("error").and_then(Value::as_str) {
            Some(error) => Err(error.to_owned()),
            None => Ok((
                case.get("form").filter(|form| !form.is_null()).map(form),
                strings(&case["rest"]),
            )),
        };
        assert_eq!(output.choose(&strings(&case["args"])), expected, "{case}");
    }
}

#[test]
fn the_output_flag_the_default_and_the_automatic_form_give_the_form_or_the_exit_code_of_the_model_in_each_case()
 {
    let cases = cases();
    let flags = &cases["decisions"]["flags"];
    for case in cases["decisions"]["cases"]
        .as_array()
        .expect("a list of cases")
    {
        let default = match case["default"].as_str() {
            Some("auto") => OutputDefault::Auto,
            _ => OutputDefault::Json,
        };
        let output = output_of(flags).default_form(default);
        let is_terminal = case["isTerminal"] == Value::Bool(true);
        let expected = match case.get("error").and_then(Value::as_str) {
            Some(error) => Err((
                i32::try_from(case["exitCode"].as_i64().expect("an exit code"))
                    .expect("an exit code of 32 bits"),
                error.to_owned(),
            )),
            None => Ok((form(&case["form"]), strings(&case["rest"]))),
        };
        let actual = output.decide(&strings(&case["args"]), || {
            output_form(is_terminal, env_of(case))
        });
        assert_eq!(actual, expected, "{case}");
    }
}

#[test]
fn the_help_of_each_output_flag_is_the_line_of_the_model() {
    for case in cases()["help"].as_array().expect("a list of cases") {
        let output = with_flag(CliOutput::new(), &case["flag"]);
        assert_eq!(
            output.help_lines(),
            vec![case["line"].as_str().expect("a line").to_owned()],
            "{case}"
        );
    }
}

#[test]
fn the_output_schema_and_the_end_of_each_call_give_what_the_command_line_writes_as_in_the_model() {
    for case in cases()["results"].as_array().expect("a list of cases") {
        let outcome = match case["end"].as_str() {
            Some("value") => Outcome::Value(Value::Null),
            Some("failure") => Outcome::Failure(json!({ "_tag": "Busy" })),
            Some("call-failure") => {
                Outcome::CallFailure(CallFailure::new(Kind::Internal, "The call failed."))
            }
            _ => panic!("{case} has no end"),
        };
        let types = case["$defs"].as_object().expect("the types of the case");
        let kind = output_kind(case.get("output"), types);
        let expected_kind = match (case["kind"].as_str(), case["mediaType"].as_str()) {
            (Some("none"), None) => OutputKind::None,
            (Some("document"), Some(media_type)) => OutputKind::Document(media_type.to_owned()),
            (Some("other"), None) => OutputKind::Other,
            _ => panic!("{case} has no kind"),
        };
        let expected = match case["written"].as_str() {
            Some("nothing") => Written::Nothing,
            Some("form") => Written::Form,
            Some("document") => Written::Document,
            _ => panic!("{case} has nothing written"),
        };
        assert_eq!(kind, expected_kind, "{case}");
        assert_eq!(written(&outcome, &kind), expected, "{case}");
    }
}

#[test]
fn the_schema_of_each_property_tells_what_the_value_dash_reads_from_standard_input_as_in_the_model()
{
    for case in cases()["inputs"].as_array().expect("a list of cases") {
        let definitions = case["$defs"].as_object().expect("the types");
        let expected = match case["reads"].as_str() {
            Some("none") => StandardInput::None,
            Some("document") => StandardInput::Document,
            Some("json") => StandardInput::Json,
            _ => panic!("{case} reads nothing that the test knows"),
        };
        assert_eq!(
            standard_input(&case["property"], definitions),
            expected,
            "{case}"
        );
    }
}

fn pages_of(value: &Value) -> Pages {
    match (value["limit"].as_str(), value["maximum"].as_i64()) {
        (Some("none"), None) => Pages::NoLimit,
        (Some("any"), None) => Pages::AnyLimit,
        (Some("up-to"), Some(maximum)) => Pages::LimitUpTo(maximum),
        _ => panic!("{value} is not a rule of pages"),
    }
}

#[test]
fn the_input_and_the_output_schemas_of_each_capability_tell_if_its_output_is_a_page_output_as_in_the_model()
 {
    for case in cases()["pagings"].as_array().expect("a list of cases") {
        let types = case["$defs"].as_object().expect("the types of the case");
        let expected = (!case["pages"].is_null()).then(|| pages_of(&case["pages"]));
        assert_eq!(
            pages(case.get("input"), case.get("output"), types),
            expected,
            "{case}"
        );
    }
}

#[test]
fn the_first_call_of_a_page_output_sends_the_limit_of_the_model() {
    for case in cases()["firstPages"].as_array().expect("a list of cases") {
        assert_eq!(
            first_page(pages_of(&case["pages"]), &case["input"]),
            case["sent"],
            "{case}"
        );
    }
}

#[test]
fn each_page_gives_the_value_to_write_or_the_next_call_of_the_model() {
    for case in cases()["pageSteps"].as_array().expect("a list of cases") {
        let items = case["items"].as_array().expect("the items so far").clone();
        let expected = match case.get("last") {
            Some(last) => PageStep::Last(last.clone()),
            None => PageStep::Next {
                input: case["next"].clone(),
                gathered: case["gathered"].as_array().expect("the items").clone(),
            },
        };
        assert_eq!(
            after_page(
                pages_of(&case["pages"]),
                &case["input"],
                items,
                case["page"].clone()
            ),
            expected,
            "{case}"
        );
    }
}
