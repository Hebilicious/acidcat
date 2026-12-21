use super::{CallFailure, Kind, Printer, UsageError, exit, usage_error};
use serde_json::Value;
use std::borrow::Cow;

pub(super) enum View<'a> {
    Standard,
    Json,
    Named(&'a Value),
    Preferred(&'a Value, &'a [Value]),
}

pub(super) enum Projection<'a> {
    Text(&'a str),
    Json(&'a Value),
}

fn invalid(message: &str) -> UsageError {
    usage_error(
        CallFailure::new(Kind::InvalidInput, message)
            .to_json()
            .to_string(),
        exit::INVALID_INPUT,
    )
}

impl Printer<'_> {
    pub(super) fn view_args<'a>(
        &self,
        id: &str,
        args: &'a [String],
        value_flags: &[String],
    ) -> Result<(View<'_>, Cow<'a, [String]>), UsageError> {
        let Some(views) = self.catalog["capabilities"][id].get("views") else {
            return Ok((View::Standard, Cow::Borrowed(args)));
        };
        let mut json = self.explicit_json;
        let mut selected = None;
        let mut inputs = Vec::new();
        let mut iter = args.iter();
        while let Some(word) = iter.next() {
            match word.as_str() {
                "--" => {
                    inputs.push(word.clone());
                    inputs.extend(iter.cloned());
                    break;
                }
                "--json" => json = true,
                "--view" => {
                    if selected.is_some() {
                        return Err(invalid("Give --view only once."));
                    }
                    let name = iter
                        .next()
                        .ok_or_else(|| invalid("Give a name after --view."))?;
                    selected = Some(
                        views
                            .get(name)
                            .ok_or_else(|| invalid(&format!("Unknown view {name}.")))?,
                    );
                }
                _ => {
                    inputs.push(word.clone());
                    if !word.contains('=') && value_flags.iter().any(|flag| flag == word) {
                        if let Some(next) = iter.next() {
                            inputs.push(next.clone());
                        }
                    }
                }
            }
        }
        let request = match (selected, json) {
            (Some(_), true) => return Err(invalid("Choose either --view or --json.")),
            (Some(view), false) => View::Named(view),
            (None, true) => View::Json,
            (None, false) => self.preferred_views[id]
                .as_array()
                .map_or(View::Standard, |names| View::Preferred(views, names)),
        };
        Ok((request, Cow::Owned(inputs)))
    }
}

impl View<'_> {
    pub(super) fn project<'a>(
        &self,
        output: &'a Value,
    ) -> Result<Option<Projection<'a>>, CallFailure> {
        let select = |view: &Value| {
            let value = output.pointer(view["select"].as_str()?)?;
            Some(if view["contentMediaType"] == "application/json" {
                Ok(Projection::Json(value))
            } else {
                value.as_str().map(Projection::Text).ok_or_else(|| {
                    CallFailure::new(Kind::Internal, "The view did not select text.")
                })
            })
        };
        match self {
            Self::Standard => Ok(None),
            Self::Json => Ok(Some(Projection::Json(output))),
            Self::Named(view) => select(view)
                .ok_or_else(|| {
                    CallFailure::new(Kind::InvalidInput, "The selected view is unavailable.")
                })?
                .map(Some),
            Self::Preferred(views, order) => order
                .iter()
                .find_map(|name| select(views.get(name.as_str()?)?))
                .unwrap_or(Ok(Projection::Json(output)))
                .map(Some),
        }
    }
}

#[test]
fn output_views_follow_the_model() {
    use serde_json::json;
    let views = json!({
        "first": {"select": "/a~1b~0c", "contentMediaType": "text/plain"},
        "second": {"select": "/second", "contentMediaType": "text/plain"},
    });
    let printer = Printer {
        types: &serde_json::Map::new(),
        form: super::OutputForm::Json,
        catalog: &json!({"capabilities": {"example": {"views": views}}}),
        preferred_views: &json!({"example": ["first", "second"]}),
        explicit_json: false,
        formats: &super::CliFormats::new(),
        ui: super::CliUi::new(false),
        pretty: false,
    };
    let cases: Vec<Value> =
        serde_json::from_str(include_str!("../../../../test-support/output-views.json")).unwrap();
    for case in cases {
        let mut value = json!({});
        if case["first"] == true {
            value["a/b~c"] = json!("");
        }
        if case["second"] == true {
            value["second"] = json!("two");
        }
        let args = match case["request"].as_str().unwrap() {
            "auto" => vec![],
            "json" => vec!["--json".into()],
            name => vec!["--view".into(), name.into()],
        };
        let (request, _) = match printer.view_args("example", &args, &[]) {
            Ok(parsed) => parsed,
            Err(error) => {
                assert_eq!(case["selected"], "error");
                assert_eq!(error.code, exit::INVALID_INPUT);
                continue;
            }
        };
        match (case["selected"].as_str().unwrap(), request.project(&value)) {
            ("full", Ok(Some(Projection::Json(full)))) => assert_eq!(full, &value),
            ("first", Ok(Some(Projection::Text(""))))
            | ("second", Ok(Some(Projection::Text("two")))) => {}
            ("error", Err(error)) => assert_eq!(error.kind, Kind::InvalidInput),
            _ => panic!("unexpected selection for {case}"),
        }
    }
}
