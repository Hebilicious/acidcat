use std::sync::Arc;

use acid_cat_core::http::{HttpOptions, HttpSurface};
use acid_cat_core::mcp::{McpOptions, McpSurface, PROTOCOL_VERSION};
use acid_cat_core::remote::serve;
use acid_cat_core::{App, Application, Event};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

struct Services;

fn application() -> Arc<Application<Services>> {
    App::new()
        .target("api", ["http"])
        .target("mcp", ["mcp"])
        .event(
            Event::new("test.quiet", "Never give an occurrence.")
                .audience(["api", "mcp"])
                .subscribe(|(), _| futures::stream::pending()),
        )
        .build()
        .unwrap_or_else(|problems| panic!("the application does not conform: {problems:?}"))
}

struct Stream {
    socket: TcpStream,
    text: String,
}

impl Stream {
    async fn open(address: std::net::SocketAddr, path: &str, headers: &str, body: &str) -> Self {
        let mut socket = TcpStream::connect(address)
            .await
            .expect("the client connects");
        let request = format!(
            "POST {path} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\n{headers}Content-Length: {}\r\n\r\n{body}",
            body.len()
        );
        socket
            .write_all(request.as_bytes())
            .await
            .expect("the request is sent");
        Stream {
            socket,
            text: String::new(),
        }
    }

    async fn until(&mut self, part: &str) {
        while !self.text.contains(part) {
            let mut buffer = [0; 1024];
            let read = self
                .socket
                .read(&mut buffer)
                .await
                .expect("the client reads");
            assert_ne!(read, 0, "the stream ended before {part}: {}", self.text);
            self.text
                .push_str(&String::from_utf8_lossy(&buffer[..read]));
        }
    }

    async fn rest(mut self) -> String {
        self.socket
            .read_to_string(&mut self.text)
            .await
            .expect("the server ends the stream with no error");
        self.text
    }
}

#[tokio::test]
async fn a_server_that_closes_ends_its_open_subscriptions_as_complete_through_http_and_mcp() {
    let app = application();
    let http = HttpSurface::new(
        app.clone(),
        Arc::new(Services),
        HttpOptions {
            base: "/api".into(),
            ..HttpOptions::default()
        },
    );
    let mcp = McpSurface::new(app, Arc::new(Services), McpOptions::new("quiet", "0.0.0"));
    let served = serve(
        "127.0.0.1:0".parse().expect("the address parses"),
        vec![
            ("/api".into(), Arc::new(http)),
            ("/mcp".into(), Arc::new(mcp)),
        ],
    )
    .await
    .expect("the server listens");

    let mut events = Stream::open(served.address, "/api/events/test.quiet", "", "{}").await;
    events.until("HTTP/1.1 200").await;
    let message = json!({
        "jsonrpc": "2.0",
        "id": 7,
        "method": "events/stream",
        "params": {
            "name": "test.quiet",
            "arguments": {},
            "_meta": { "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION },
        },
    });
    let headers = format!(
        "Accept: application/json, text/event-stream\r\nMCP-Protocol-Version: {PROTOCOL_VERSION}\r\nMcp-Method: events/stream\r\nMcp-Name: test.quiet\r\n"
    );
    let mut stream = Stream::open(served.address, "/mcp", &headers, &message.to_string()).await;
    stream.until("notifications/events/active").await;

    served.close().await;
    assert!(
        events.rest().await.contains("event: complete\ndata:\n\n"),
        "the HTTP stream ends as complete"
    );
    let rest = stream.rest().await;
    assert!(
        rest.contains(r#""id":7"#) && rest.contains(r#""resultType":"complete""#),
        "the MCP stream ends with the result of events/stream: {rest}"
    );
}
