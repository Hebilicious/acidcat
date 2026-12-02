use std::sync::Arc;

use acid_cat_core::mcp::{McpOptions, McpStdioOptions, McpSurface, PROTOCOL_VERSION, run_stdio};
use acid_cat_core::remote::request_body;
use acid_cat_core::{App, Capability};
use http_body_util::{BodyExt, Full};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

#[derive(serde::Serialize, serde::Deserialize, schemars::JsonSchema)]
struct Echo {
    text: String,
}

fn app() -> Arc<acid_cat_core::Application<()>> {
    App::new()
        .target("mcp", ["mcp"])
        .capability(
            Capability::<()>::new("probe.echo", "Echo the text.")
                .audience(["mcp"])
                .input::<Echo>()
                .output::<Echo>()
                .run(|echo: Echo, _| async move { Ok(echo) }),
        )
        .build()
        .expect("the application conforms")
}

fn messages() -> [Value; 2] {
    let meta = json!({ "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION });
    [
        json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": { "_meta": meta } }),
        json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "probe.echo", "arguments": { "text": "hi" }, "_meta": meta } }),
    ]
}

fn assert_text_only(list: &Value, call: &Value) {
    let tools = list["result"]["tools"].as_array().expect("a list of tools");
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0]["name"], "probe.echo");
    assert!(tools[0].get("outputSchema").is_none(), "{list}");
    assert!(call["result"].get("structuredContent").is_none(), "{call}");
    assert_eq!(
        call["result"]["content"],
        json!([{ "type": "text", "text": r#"{"text":"hi"}"# }])
    );
}

#[tokio::test]
async fn with_text_only_the_mcp_surface_through_http_lists_no_output_schema_and_gives_each_value_only_as_json_text()
 {
    let options = McpOptions {
        text_only: true,
        ..McpOptions::new("probe", "0.0.0")
    };
    let surface = McpSurface::new(app(), Arc::new(()), options);
    let mut answers = Vec::new();
    for message in messages() {
        let method = message["method"].as_str().expect("a method").to_owned();
        let mut request = http::Request::post("/")
            .header("content-type", "application/json")
            .header("accept", "application/json, text/event-stream")
            .header("mcp-protocol-version", PROTOCOL_VERSION)
            .header("mcp-method", &method);
        if let Some(name) = message["params"]["name"].as_str() {
            request = request.header("mcp-name", name);
        }
        let request = request
            .body(Full::new(bytes::Bytes::from(message.to_string())))
            .expect("a request");
        let response = surface.handle(request_body(request)).await;
        let bytes = response
            .into_body()
            .collect()
            .await
            .expect("the body")
            .to_bytes();
        answers.push(serde_json::from_slice::<Value>(&bytes).expect("JSON"));
    }
    assert_text_only(&answers[0], &answers[1]);
}

#[tokio::test]
async fn with_text_only_the_mcp_surface_through_stdio_lists_no_output_schema_and_gives_each_value_only_as_json_text()
 {
    let options = McpStdioOptions {
        text_only: true,
        ..McpStdioOptions::new("probe", "0.0.0")
    };
    let (mut client_input, server_input) = tokio::io::duplex(4096);
    let (server_output, client_output) = tokio::io::duplex(4096);
    let served = tokio::spawn(run_stdio(
        app(),
        Arc::new(()),
        options,
        server_input,
        server_output,
    ));
    let mut lines = BufReader::new(client_output).lines();
    let mut answers = Vec::new();
    for message in messages() {
        client_input
            .write_all(format!("{message}\n").as_bytes())
            .await
            .expect("the server reads");
        let line = lines
            .next_line()
            .await
            .expect("the server writes")
            .expect("an answer");
        answers.push(serde_json::from_str::<Value>(&line).expect("JSON"));
    }
    drop(client_input);
    served.await.expect("the server ends");
    assert_text_only(&answers[0], &answers[1]);
}
