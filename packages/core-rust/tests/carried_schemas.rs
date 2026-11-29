use std::sync::Arc;

use acid_cat_core::{
    App, Application, Capability, Defect, Emitted, Event, Kind, NoFailure, Outcome, RunResult,
    Session,
};
use futures::stream;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

const CATALOG: &str = include_str!("../../../test-support/carried-schemas.acidcat.json");

#[derive(Clone, Serialize, Deserialize)]
struct Settings {
    mode: String,
    celsius: f64,
}

#[derive(Deserialize)]
struct Filter {}

#[derive(Serialize)]
struct ModeChanged {
    mode: String,
}

fn thermostat() -> Arc<Application<()>> {
    let catalog: Value = serde_json::from_str(CATALOG).expect("the catalog is JSON");
    let schema = |pointer: &str| {
        catalog
            .pointer(pointer)
            .cloned()
            .unwrap_or_else(|| panic!("the catalog has no {pointer}"))
    };
    let factory = Settings {
        mode: "heat".into(),
        celsius: 20.0,
    };
    let (_, state) = watch::channel(factory.clone());
    App::new()
        .title("Thermostat")
        .description("One thermostat, with schemas that no schema library writes in this form.")
        .target("agents", ["mcp", "http"])
        .r#type("Mode", schema("/$defs/Mode"))
        .r#type("Settings", schema("/$defs/Settings"))
        .capability(
            Capability::new(
                "thermostat.settings.set",
                "Set the mode and the target temperature.",
            )
            .audience(["agents"])
            .idempotent(true)
            .input_schema::<Settings>(schema("/capabilities/thermostat.settings.set/input"))
            .output_schema::<Settings>(schema("/capabilities/thermostat.settings.set/output"))
            .failure_schemas::<NoFailure, _>([(
                "Busy",
                schema("/capabilities/thermostat.settings.set/failures/Busy"),
            )])
            .state_schema(
                schema("/capabilities/thermostat.settings.set/state"),
                move |_| state.clone(),
            )
            .run(|settings, _| async move { Ok(settings) }),
        )
        .capability(
            Capability::new(
                "thermostat.settings.reset",
                "Set the mode and the target temperature to the factory values.",
            )
            .audience(["agents"])
            .destructive(true)
            .output_schema::<Settings>(schema("/capabilities/thermostat.settings.reset/output"))
            .failure_schemas::<NoFailure, _>([(
                "Busy",
                schema("/capabilities/thermostat.settings.reset/failures/Busy"),
            )])
            .run(move |(), _| {
                let factory = factory.clone();
                async move { RunResult::<Settings, NoFailure>::Ok(factory) }
            }),
        )
        .event(
            Event::new(
                "thermostat.mode.changed",
                "The mode changed, from a capability or from the panel of the thermostat.",
            )
            .audience(["agents"])
            .input_schema::<Filter>(schema("/events/thermostat.mode.changed/input"))
            .payload_schema::<ModeChanged>(schema("/events/thermostat.mode.changed/payload"))
            .subscribe(|_, _| stream::empty::<Result<Emitted<ModeChanged>, Defect>>()),
        )
        .build()
        .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"))
}

#[test]
fn the_catalog_has_the_schemas_that_the_declarations_carry_unchanged() {
    assert_eq!(thermostat().render_catalog(), CATALOG);
}

#[tokio::test]
async fn an_input_that_breaks_a_carried_schema_fails_as_invalid_input() {
    let session = Session::open(&thermostat(), "agents", Arc::new(()));
    let outcome = session
        .invoke(
            "thermostat.settings.set",
            json!({ "mode": "dry", "celsius": 20 }),
            &CancellationToken::new(),
        )
        .await;
    let Outcome::CallFailure(failure) = outcome else {
        panic!("the call did not fail: {outcome:?}");
    };
    assert_eq!(failure.kind, Kind::InvalidInput, "{}", failure.message);
}
