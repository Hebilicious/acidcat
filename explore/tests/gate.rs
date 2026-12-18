use std::time::Duration;

use acid_cat_explore::catalogs::{
    CatalogDrivers, catalog_size, catalog_spec_gen, is_valid_catalog_spec,
};
use acid_cat_explore::cli::{
    RustCliRunner, WorkerCliRunner, assert_cli_agreement, cli_command_gen, cli_size,
    is_valid_cli_command,
};
use acid_cat_explore::schedules::{
    EventMode, GuardKind, InProcessRustServer, Schedule, ScheduleAction, Transport,
    is_valid_schedule, run_schedule, schedule_gen, schedule_size,
};
use acid_cat_explore::workers::spawn_broken_server;
use ephyra::report::Status;
use ephyra::{Config, check, check_generator, check_mutator, check_shrinker};

fn verify_cfg(name: &str) -> Config {
    Config::default()
        .name(name)
        .seed(1)
        .tests(300)
        .no_regressions()
}

fn gate_cfg(name: &str, seed: u64, tests: u64, budget_secs: u64) -> Config {
    Config::default()
        .name(name)
        .seed(seed)
        .tests(tests)
        .budget(Duration::from_secs(budget_secs))
        .no_regressions()
}

#[test]
fn verify_cli_generator_and_shrinker() {
    check_generator(
        &verify_cfg("verify_cli_gen"),
        cli_command_gen(),
        is_valid_cli_command,
    )
    .assert_passed();
    check_shrinker(
        &verify_cfg("verify_cli_shrink"),
        cli_command_gen(),
        is_valid_cli_command,
        cli_size,
    )
    .assert_passed();
    check_mutator(
        &verify_cfg("verify_cli_mutate"),
        cli_command_gen(),
        is_valid_cli_command,
    )
    .assert_passed();
}

#[test]
fn verify_schedule_generator_and_shrinker() {
    check_generator(
        &verify_cfg("verify_schedule_gen"),
        schedule_gen(),
        is_valid_schedule,
    )
    .assert_passed();
    check_shrinker(
        &verify_cfg("verify_schedule_shrink"),
        schedule_gen(),
        is_valid_schedule,
        schedule_size,
    )
    .assert_passed();
    check_mutator(
        &verify_cfg("verify_schedule_mutate"),
        schedule_gen(),
        is_valid_schedule,
    )
    .assert_passed();
}

#[test]
fn verify_catalog_generator_and_shrinker() {
    check_generator(
        &verify_cfg("verify_catalog_gen"),
        catalog_spec_gen(),
        is_valid_catalog_spec,
    )
    .assert_passed();
    check_shrinker(
        &verify_cfg("verify_catalog_shrink"),
        catalog_spec_gen(),
        is_valid_catalog_spec,
        catalog_size,
    )
    .assert_passed();
    check_mutator(
        &verify_cfg("verify_catalog_mutate"),
        catalog_spec_gen(),
        is_valid_catalog_spec,
    )
    .assert_passed();
}

#[test]
fn gate_catches_cancel_other_call_http() {
    let server = spawn_broken_server("cancel-other-call");
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    let report = check(
        &gate_cfg("gate_cancel_other_call_http", 7, 250, 30),
        schedule_gen(),
        |schedule| {
            let res = rt.block_on(run_schedule(&schedule, Transport::Http, &server.http_url));
            assert!(res.is_ok(), "{}", res.unwrap_err());
        },
    );
    assert_eq!(
        report.status,
        Status::Failed,
        "expected explorer to catch cancel-other-call (HTTP), got {report}"
    );
    let failure = report.failure.as_ref().expect("failure detail");
    assert!(
        failure
            .message
            .as_deref()
            .is_some_and(|m| m.contains("everystate:") || m.contains("fixture.hold")),
        "unexpected failure message: {:?}",
        failure.message
    );
    eprintln!(
        "gate_catches_cancel_other_call_http caught and shrunk: {}",
        failure.counterexample().debug
    );
}

#[test]
fn gate_catches_cancel_other_call_mcp() {
    let server = spawn_broken_server("cancel-other-call");
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    let report = check(
        &gate_cfg("gate_cancel_other_call_mcp", 7, 250, 30),
        schedule_gen(),
        |schedule| {
            let res = rt.block_on(run_schedule(&schedule, Transport::Mcp, &server.mcp_url));
            assert!(res.is_ok(), "{}", res.unwrap_err());
        },
    );
    assert_eq!(
        report.status,
        Status::Failed,
        "expected explorer to catch cancel-other-call (MCP), got {report}"
    );
    let failure = report.failure.as_ref().expect("failure detail");
    assert!(
        failure
            .message
            .as_deref()
            .is_some_and(|m| m.contains("everystate:") || m.contains("fixture.hold")),
        "unexpected failure message: {:?}",
        failure.message
    );
    eprintln!(
        "gate_catches_cancel_other_call_mcp caught and shrunk: {}",
        failure.counterexample().debug
    );
}

#[test]
fn gate_catches_occurrence_after_end_http() {
    let server = spawn_broken_server("occurrence-after-end");
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    let report = check(
        &gate_cfg("gate_occurrence_after_end_http", 3, 250, 30),
        schedule_gen(),
        |schedule| {
            let res = rt.block_on(run_schedule(&schedule, Transport::Http, &server.http_url));
            assert!(res.is_ok(), "{}", res.unwrap_err());
        },
    );
    assert_eq!(
        report.status,
        Status::Failed,
        "expected explorer to catch occurrence-after-end (HTTP), got {report}"
    );
    let failure = report.failure.as_ref().expect("failure detail");
    assert!(
        failure
            .message
            .as_deref()
            .is_some_and(|m| m.contains("everystate:")),
        "expected everystate mismatch for occurrence-after-end, got: {:?}",
        failure.message
    );
    eprintln!(
        "gate_catches_occurrence_after_end_http caught and shrunk: {}",
        failure.counterexample().debug
    );
}

#[test]
fn gate_catches_run_before_validate_http() {
    let server = spawn_broken_server("run-before-validate");
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    let report = check(
        &gate_cfg("gate_run_before_validate_http", 5, 250, 30),
        schedule_gen(),
        |schedule| {
            let res = rt.block_on(run_schedule(&schedule, Transport::Http, &server.http_url));
            assert!(res.is_ok(), "{}", res.unwrap_err());
        },
    );
    assert_eq!(
        report.status,
        Status::Failed,
        "expected explorer to catch run-before-validate (HTTP), got {report}"
    );
    let failure = report.failure.as_ref().expect("failure detail");
    eprintln!(
        "gate_catches_run_before_validate_http caught and shrunk: {}",
        failure.counterexample().debug
    );
}

#[test]
fn gate_catches_cli_optional_required_repeated_flag() {
    let rust_cli = RustCliRunner::new();
    let broken_cli = WorkerCliRunner::broken("optional-required-repeated-flag");
    let report = check(
        &gate_cfg("gate_cli_optional_required_repeated_flag", 11, 500, 30),
        cli_command_gen(),
        |cmd| {
            let args = cmd.to_args();
            let rust_res = rust_cli.run(&args);
            let broken_res = broken_cli.run(&args);
            assert_cli_agreement(&cmd, "core-rust", &rust_res, &[("broken-cli", &broken_res)]);
        },
    );
    assert_eq!(
        report.status,
        Status::Failed,
        "expected CLI explorer to catch optional-required-repeated-flag, got {report}"
    );
    let failure = report.failure.as_ref().expect("failure detail");
    eprintln!(
        "gate_catches_cli_optional_required_repeated_flag caught and shrunk: {}",
        failure.counterexample().debug
    );
}

#[test]
fn gate_catches_mutated_catalog_emitter() {
    let drivers = CatalogDrivers::new();
    let mutate = |text: String| text.replace("\"acidcat\": \"0.1\"", "\"acidcat\": \"0.2\"");
    let report = check(
        &gate_cfg("gate_mutated_catalog_emitter", 13, 100, 30),
        catalog_spec_gen(),
        |spec| {
            drivers.verify_spec_with_mutator(&spec, Some(&mutate));
        },
    );
    assert_eq!(
        report.status,
        Status::Failed,
        "expected catalogs explorer to catch mutated catalog emitter, got {report}"
    );
    let failure = report.failure.as_ref().expect("failure detail");
    eprintln!(
        "gate_catches_mutated_catalog_emitter caught and shrunk: {}",
        failure.counterexample().debug
    );
}

#[test]
fn gate_verifies_capnp_and_mcp_poll_traces() {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    let server = rt.block_on(InProcessRustServer::start());

    let capnp_schedule = Schedule {
        actions: vec![
            ScheduleAction::Echo {
                text: "capnp".into(),
            },
            ScheduleAction::State,
            ScheduleAction::Hold { slot: 0 },
            ScheduleAction::Hold { slot: 1 },
            ScheduleAction::CancelCall { slot: 0 },
            ScheduleAction::Release { slot: 1 },
            ScheduleAction::Watch {
                slot: 0,
                mode: EventMode::Sse,
            },
            ScheduleAction::Signal {
                slot: 0,
                value: "ping".into(),
            },
            ScheduleAction::CancelSub { slot: 0 },
            ScheduleAction::Ticks {
                count: 2,
                mode: EventMode::Sse,
            },
        ],
    };
    rt.block_on(run_schedule(
        &capnp_schedule,
        Transport::Capnp,
        &server.capnp_addr,
    ))
    .expect("Cap'n Proto schedule conforms to Session.tla and FixtureSession.tla");

    let poll_schedule = Schedule {
        actions: vec![
            ScheduleAction::PollOpen { slot: 0 },
            ScheduleAction::PollSignal {
                slot: 0,
                value: "a".into(),
            },
            ScheduleAction::PollRead { slot: 0 },
            ScheduleAction::PollTicks { count: 2 },
            ScheduleAction::PollBroken,
            ScheduleAction::PollFailStart {
                kind: GuardKind::Unauthenticated,
            },
        ],
    };
    rt.block_on(run_schedule(
        &poll_schedule,
        Transport::Mcp,
        &server.mcp_url,
    ))
    .expect("MCP poll schedule conforms to PollLease.tla");

    rt.block_on(server.close());
}
