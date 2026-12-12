mod catalog;
use acid_cat_core::{
    Outcome, Session,
    http::HttpSurface,
    mcp::{McpOptions, McpSurface},
    remote::{Routes, serve},
};
use serde_json::json;
use std::{sync::Arc, time::Instant};
use tokio_util::sync::CancellationToken;

#[tokio::main]
async fn main() {
    let init = Instant::now();
    let app = catalog::application::<()>()
        .capability(catalog::plot0_list().run(|_, _| async { Ok(()) }))
        .forward_rest(catalog::declarations(), |_| panic!("unexpected call"))
        .build()
        .unwrap();
    let start = Instant::now();
    let init_ms = init.elapsed().as_secs_f64() * 1000.;
    let rendered = app.render_catalog();
    let render_ms = start.elapsed().as_secs_f64() * 1000.;
    std::fs::write("rendered.json", rendered).unwrap();
    let ctx = Arc::new(());
    let start = Instant::now();
    for _ in 0..100 {
        Session::open(&app, "api", ctx.clone()).close();
    }
    let session_us = start.elapsed().as_secs_f64() * 1e4;
    let session = Session::open(&app, "api", ctx.clone());
    let input: serde_json::Value = serde_json::from_str(&std::env::args().nth(1).unwrap()).unwrap();
    let cancel = CancellationToken::new();
    let start = Instant::now();
    let invoke = || session.invoke("plot0.list", input.clone(), &cancel);
    assert!(matches!(invoke().await, Outcome::Value(_)));
    let first_ms = start.elapsed().as_secs_f64() * 1000.;
    let start = Instant::now();
    for _ in 0..100 {
        assert!(matches!(invoke().await, Outcome::Value(_)));
    }
    let where_us = start.elapsed().as_secs_f64() * 1e4;
    session.close();
    let mcp = McpSurface::new(app.clone(), ctx.clone(), McpOptions::new("seed", "1"));
    let http = HttpSurface::new(app, ctx, Default::default());
    let routes: Routes = vec![("/mcp".into(), Arc::new(mcp)), ("/".into(), Arc::new(http))];
    let served = serve(([127, 0, 0, 1], 0).into(), routes).await.unwrap();
    println!(
        "{}",
        json!({"url":served.url(),"initMs":init_ms,"firstCallMs":first_ms,"renderMs":render_ms,"sessionUs":session_us,"whereUs":where_us})
    );
    std::io::stdin().read_line(&mut String::new()).unwrap();
    served.close().await;
}
