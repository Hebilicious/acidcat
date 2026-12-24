use acid_cat_explore::catalogs::{CatalogDrivers, catalog_spec_gen};
use acid_cat_explore::cli::{
    BloodCliRunner, GoCliRunner, RustCliRunner, WorkerCliRunner, assert_cli_agreement,
    cli_command_gen,
};
use acid_cat_explore::exploration_config;
use acid_cat_explore::schedules::{InProcessRustServer, Transport, run_schedule, schedule_gen};
use acid_cat_explore::workers::{ServerProcess, spawn_effect_server, spawn_ts_server};
use ephyra::{check, gens};

#[test]
fn explore_cli() {
    let rust_cli = RustCliRunner::new();
    let ts_cli = WorkerCliRunner::core_ts();
    let effect_cli = WorkerCliRunner::core_effect();
    let go_cli = GoCliRunner::new();
    let blood_cli = BloodCliRunner::new();

    let config = exploration_config("explore_cli", "acid_cat_core");
    let report = check(&config, cli_command_gen(), |cmd| {
        let args = cmd.to_args();
        let rust_res = rust_cli.run(&args);
        let ts_res = ts_cli.run(&args);
        let effect_res = effect_cli.run(&args);
        let go_res = go_cli.run(&args);
        let blood_res = blood_cli.run(&args);
        assert_cli_agreement(
            &cmd,
            "core-rust",
            &rust_res,
            &[
                ("core-ts", &ts_res),
                ("core-effect", &effect_res),
                ("core-go", &go_res),
                ("core-blood", &blood_res),
            ],
        );
    });
    println!("{report}");
    report.assert_passed();
}

#[test]
fn explore_schedules() {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("build tokio runtime");

    let rust_server = rt.block_on(InProcessRustServer::start());
    let ts_server = spawn_ts_server();
    let effect_server = spawn_effect_server();
    let go_server = ServerProcess::spawn_go_fixture();
    let blood_server = ServerProcess::spawn_blood_fixture();

    let targets: Vec<(&str, Transport, String)> = vec![
        ("core-rust", Transport::Http, rust_server.http_url.clone()),
        ("core-rust", Transport::Mcp, rust_server.mcp_url.clone()),
        (
            "core-rust",
            Transport::Capnp,
            rust_server.capnp_addr.clone(),
        ),
        ("core-ts", Transport::Http, ts_server.http_url.clone()),
        ("core-ts", Transport::Mcp, ts_server.mcp_url.clone()),
        ("core-ts", Transport::Capnp, ts_server.capnp_addr.clone()),
        (
            "core-effect",
            Transport::Http,
            effect_server.http_url.clone(),
        ),
        ("core-effect", Transport::Mcp, effect_server.mcp_url.clone()),
        (
            "core-effect",
            Transport::Capnp,
            effect_server.capnp_addr.clone(),
        ),
        ("core-go", Transport::Http, go_server.http_url.clone()),
        ("core-go", Transport::Mcp, go_server.mcp_url.clone()),
        ("core-go", Transport::Capnp, go_server.capnp_addr.clone()),
        ("core-blood", Transport::Http, blood_server.http_url.clone()),
        ("core-blood", Transport::Mcp, blood_server.mcp_url.clone()),
        (
            "core-blood",
            Transport::Capnp,
            blood_server.capnp_addr.clone(),
        ),
    ];

    let config = exploration_config("explore_schedules", "acid_cat_core");
    let report = check(
        &config,
        (gens::int(0usize..targets.len()), schedule_gen()),
        |(idx, schedule)| {
            let (core_name, transport, endpoint) = &targets[idx];
            let res = rt.block_on(run_schedule(&schedule, *transport, endpoint));
            assert!(
                res.is_ok(),
                "{core_name} ({transport:?}) failed schedule: {}",
                res.unwrap_err()
            );
        },
    );

    rt.block_on(rust_server.close());
    drop(ts_server);
    drop(effect_server);
    drop(go_server);
    drop(blood_server);

    println!("{report}");
    report.assert_passed();
}

#[test]
fn explore_catalogs() {
    let drivers = CatalogDrivers::new();
    let config = exploration_config("explore_catalogs", "acid_cat_catalog");
    let report = check(&config, catalog_spec_gen(), |spec| {
        drivers.verify_spec(&spec);
    });
    println!("{report}");
    report.assert_passed();
}
