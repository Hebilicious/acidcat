use std::sync::Arc;

use acid_cat_core::capnp::{
    CapnpMode, DialOptions, ServeOptions, Server, ServerOptions, dial, serve,
};
use acid_cat_core::{App, Call, Capability, Outcome};
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::json;
use tokio::sync::Notify;

#[derive(Serialize, JsonSchema)]
struct DoneOutput {
    done: String,
}

#[tokio::test]
async fn capnp_finish_after_cancel_delivers_clean_final_value() {
    let started = Arc::new(Notify::new());
    let app = App::<Notify>::new()
        .title("Capnp Rust Test")
        .target("api", ["capnp"])
        .capability(
            Capability::new("work.finish", "Finish cleanly after cancel.")
                .audience(["api"])
                .output::<DoneOutput>()
                .finish_after_cancel()
                .run(|_input: (), call: Call<Notify>| async move {
                    call.context().notify_one();
                    call.cancel_token().cancelled().await;
                    Ok(DoneOutput {
                        done: "clean-final".to_string(),
                    })
                }),
        )
        .build()
        .expect("build app");

    let srv = Server::new(
        app,
        ServerOptions {
            target: "api".to_string(),
            mode: CapnpMode::Direct,
            context: Some(started.clone()),
            ..Default::default()
        },
    );
    let served = serve(srv, ServeOptions::default()).await.expect("serve");
    let client = dial(DialOptions {
        address: Some(served.address.clone()),
        mode: CapnpMode::Direct,
        ..Default::default()
    })
    .await
    .expect("dial");

    let mut ac = client.start_call("work.finish", json!({})).expect("start");
    started.notified().await;
    ac.cancel();
    assert_eq!(
        ac.wait().await,
        Outcome::Value(json!({"done": "clean-final"}))
    );

    client.close().await;
    served.close().await;
}
