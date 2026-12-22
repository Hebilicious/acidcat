---
title: Serve with the Rust core
description: Write capabilities and events in Rust with acid-cat-core, and serve them through the MCP, HTTP, Cap'n Proto and CLI surfaces on Tokio.
sidebar:
  order: 24
  label: Rust core
---

`acid-cat-core` is the core for Rust, on [Tokio](https://tokio.rs). It serves capabilities and events through the Rust, MCP, HTTP, Cap'n Proto and CLI surfaces, and passes every `acid-cat conform` check for these surfaces. You declare everything in code, and the core writes the catalog from it.

```sh
cargo add acid-cat-core
```

Each input, value, failure and payload is a Rust type that derives `serde` and `schemars::JsonSchema`. The core checks each one against the schema of its type.

The Rust core has no WebMCP surface, because WebMCP runs in a web page. Rust code in the same process opens a `Session` with `Session::open(&app, target, context)`, which serves the Rust surface.

## HTTP client credential refresh

Chain `.dynamic_headers(read_headers).on_unauthorized(renew)` on the client. The closure takes an owned `String` and returns a future with a `bool` output. The hook gets the capability id after a 401. Return false for sign-in and renewal calls. Otherwise refresh the credentials and return true to retry once with the same input. The client reads the headers again. A second 401 ends the call. If concurrent calls share credentials, the hook can wait for the same renewal.

## Browser credentials

Pass `cors: remote::Cors { credentials: true, expose_headers: vec!["X-Request-Id".into()] }` in the HTTP or MCP server options. Allow only trusted origins. Enable credentials for browser requests that use cookies. Set the exposed header names to the ones the page reads. If you omit the list, the server exposes the standard AcidCat headers with credentials and `*` without them.

## OAuth discovery

Set `McpOptions.oauth` to `Some(OAuth { resource, authorization_servers })` on the MCP HTTP surface. Give the public HTTPS resource URL and the HTTPS issuer URLs. Route `/.well-known/oauth-protected-resource` and that path followed by the resource path to the same MCP handler. Check credentials in the request context. The handler serves public metadata and adds a Bearer challenge to 401 responses. It gets scopes from catalog access.

## Scopes and guards

Use `catalog::Scopes { admin: Arc::new(admin) }.apply(app)` for a catalog with an `admin` scope. Chain `.guard(id, check)` for each check. Each check takes a context reference and returns `Result<(), CallFailure>`.

The session resolves a scope on first use and keeps the result until the session closes. A denied capability is unavailable and absent from MCP tool lists. Return `unauthenticated` for missing credentials (HTTP 401) and `forbidden` for insufficient permission (HTTP 403). Guards run in order on every call or subscription. A call failure stops the chain before the handler runs.

## A complete example

This program serves one capability and one event as an MCP server through stdio:

```rust title="main.rs"
use std::sync::Arc;

use acid_cat_core::{App, Availability, Emitted, fail};
use acid_cat_core::mcp::{McpStdioOptions, serve_stdio};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

/// The services of the application.
struct Aircon {
    online: watch::Sender<Availability>,
}

// The capabilities and the events get the services of the application.
type Capability = acid_cat_core::Capability<Aircon>;
type Event = acid_cat_core::Event<Aircon>;

#[derive(Deserialize, JsonSchema)]
struct Temperature {
    #[schemars(range(min = 16, max = 31))]
    celsius: f64,
}

#[derive(Serialize, JsonSchema)]
#[serde(tag = "_tag")]
enum Failures {
    Offline {},
}

#[derive(Serialize, JsonSchema)]
struct Status {
    power: bool,
}

#[tokio::main]
async fn main() {
    let app = App::new()
        .title("Living-room air conditioner")
        .target("mcp", ["mcp"])
        .capability(
            Capability::new("aircon.temperature.set", "Set the target temperature in degrees Celsius.")
                .audience(["mcp"])
                .input::<Temperature>()
                .failures::<Failures>()
                .availability(|aircon: &Aircon| aircon.online.subscribe())
                .run(|Temperature { celsius }, _call| async move {
                    if celsius > 30.0 {
                        return fail(Failures::Offline {});
                    }
                    Ok(())
                }),
        )
        .event(
            Event::new("aircon.status.changed", "The status of the unit changed.")
                .audience(["mcp"])
                .payload::<Status>()
                .subscribe(|(), _subscription| futures::stream::iter([Ok(Emitted::new(Status { power: true }))])),
        )
        .build()
        .expect("the application conforms");

    let aircon = Arc::new(Aircon { online: watch::Sender::new(Availability::Available) });
    serve_stdio(app, aircon, McpStdioOptions::new("aircon", "1.0.0")).await;
}
```

## Capabilities

`Capability::new(id, description)` starts a capability. Chain these methods:

| Method | Use |
| --- | --- |
| `audience([...])` | The targets that can use the capability |
| `input::<T>()` | The input type. Without it, the work gets `()` |
| `output::<T>()` | The value type. Without it, the value is `null` |
| `failures::<T>()` | An enum with `#[serde(tag = "_tag")]`. Each variant is one failure, and its name is the tag |
| `read_only()`, `destructive(bool)`, `idempotent(bool)` | The hints |
| `availability(f)` | Returns a `watch::Receiver<Availability>` for each session |
| `state(f)` | Returns a `watch::Receiver<T>` for each session |
| `run(f)` | The work: `f(input, call)` returns a future of a `Result` |
| `forward(f)` | In place of `run`: forward each call to the provider that `f(context)` gives |

The work returns `Ok(value)`, or `fail(failure)` for a failure. `fail_call(CallFailure::new(Kind::Unavailable, "The pump is starting."))` ends the call with that call failure, and each surface gives the client its kind and its message. Any other error or a panic becomes the call failure `internal`, with no internal data in its message.

On cancellation, the core drops the future of the work and cancels `call.cancel_token()`. Release resources in `Drop`. With `finish_after_cancel()`, the core waits for the work instead: it stops on `call.cancel_token()`, and its outcome is the outcome of the call.

## Events

`Event::new(id, description)` starts an event. `input::<T>()` and `payload::<T>()` give the schemas. `subscribe(f)` returns a `Stream` of `Result<Emitted<P>, Defect>`. The end of the stream completes the subscription. An `Err` item or a panic ends it with `internal`. An `Err` item whose cause is a `CallFailure` ends it with `internal` and its message. `try_subscribe(f)` can also refuse the subscription before it starts, with the kind of its call failure.

## The application and its catalog

`App::new()` takes the targets, then the capabilities and the events. `build()` checks the application and returns the rules that it breaks, if any.

`render_catalog()` returns the catalog in canonical form. Write it to a file at build time, and run `acid-cat check` on it. A test of the air conditioner compares it with the catalog file. This excerpt of `examples/aircon/core-rust/src/main.rs` shows the test:

```rust title="main.rs"
#[test]
fn the_program_writes_the_catalog_of_the_pkl_module_byte_for_byte() {
    assert_eq!(
        aircon().0.render_catalog(),
        include_str!("../../acidcatgen/aircon.acidcat.json")
    );
}
```

When the catalog file has another owner, such as a Pkl module, generate the declarations from the file with `acid-cat generate rust acidcatgen/aircon.acidcat.json --out src/acidcatgen/mod.rs`. The generated module has a type for each schema, a function for each capability and each event, and `declarations()`, and `application()`, which returns the `App` with its targets and types. The program adds the handlers, the state sources and the availability, then adds each capability and event to the `App`. The air conditioner does this: its catalog equals the Pkl catalog byte for byte. See the [README of acid-cat-core](https://github.com/Hebilicious/acidcat/blob/main/packages/core-rust/README.md#declarations-from-a-catalog-file).

## Serve each surface

| Surface | Function |
| --- | --- |
| MCP through HTTP | `mcp::McpSurface::new(app, context, McpOptions::new(name, version))` |
| MCP through stdio | `mcp::serve_stdio(app, context, McpStdioOptions::new(name, version))`. It returns when standard input ends or the field `cancel` of the options is cancelled |
| HTTP | `http::HttpSurface::new(app, context, HttpOptions::default())` |
| CLI | `cli::cli_main(app, context, CliOptions::new(name, version))` |

The field `text_only` of `McpOptions` and of `McpStdioOptions` serves the tools as [text only](/spec/surfaces/mcp/#tools): no tool has `outputSchema`, and a tool result gives its value once, as JSON text, with no `structuredContent`. This costs an agent fewer tokens. It is `false` by default.

The MCP server of a target serves the [skills](/spec/surfaces/mcp/#skills) that the target names in `options.mcp.skills`. `App::skill` gives the files of each skill: `Skill::read_dir(name, directory)` reads the files of a directory, and `Skill::new(name).file(path, bytes)` gives one file. `McpSurface::new`, `McpSurface::with_request_context`, `run_stdio`, and `serve_stdio` validate the served target's skills when the MCP server starts and panic when a skill has no files, no `SKILL.md`, a frontmatter name that is not the name of the skill, or files that break another rule of the surface. Non-MCP targets on the same application build and run without skill files for unserved MCP targets.

```rust
let app = App::new()
    .target_with("mcp", Target {
        surfaces: vec!["mcp".into()],
        options: Some(json!({ "mcp": { "skills": ["aircon"] } })),
        ..Target::default()
    })
    .skill(Skill::read_dir("aircon", "skills/aircon")?)
    .capability(status_get)
    .build();
```

`McpSurface` and `HttpSurface` are handlers. Set `HttpOptions::attachments` (`HttpAttachments::new(store)`) and `McpOptions::attachments` (`McpAttachments::new(store)`) to enable streaming [attachments](/spec/extensions/attachments/) with `MemoryAttachmentStore` or a custom `AttachmentStore`. When `allowed_origins` is configured on `HttpOptions` or `McpOptions`, both surfaces answer `OPTIONS` preflight requests from allowed origins with 204 and emit `Access-Control-*` and `Vary: Origin` headers on responses. `remote::serve(address, routes)`, `remote::serve_tls(address, tls, routes)` (supporting TLS 1.3 via `TlsConfig::from_pem_tls13` and HTTP/2 ALPN), `remote::serve_tcp_listener`, and `remote::serve_listener` serve them by path prefix. A capability that serves until its call is cancelled has `remote::serve_until_cancelled(listen, routes, cancel, listening)` as its work: `Listen` accepts `Address`, `Tls`, `UnixSocket`, or `TcpListener`, calls `listening` with the base URL, waits for the token of the call, and closes the server. A port in use ends the call with the call failure `unavailable`, so the program exits with 4. The air conditioner serves the HTTP surface of its `api` target this way, in its capability `aircon.server.run`. `call.application()` gives the application of the session, which each surface takes. This excerpt is from `examples/aircon/core-rust/src/main.rs`:

```rust title="main.rs"
let options = HttpOptions {
    target: "api".into(),
    base: "/api".into(),
    ..HttpOptions::default()
};
let api = HttpSurface::new(call.application(), call.context_arc(), options);
let listen = match std::env::var_os("AIRCON_SOCKET") {
    Some(socket) => Listen::UnixSocket(socket.into()),
    None => {
        Listen::Address(([0, 0, 0, 0], u16::try_from(port.unwrap_or(0))?).into())
    }
};
let routes = vec![("/api".into(), Arc::new(api) as _)];
serve_until_cancelled(listen, routes, call.cancel_token(), |url| {
    eprintln!("{url}/api")
})
.await
```

The close ends each open subscription as complete, and answers each call in progress before it returns.

Each request gets its own session. `HttpSurface::with_request_context` and `McpSurface::with_request_context` build a context for each request, and can refuse a request with a `Refusal` or resolve optional caller identity for mixed-visibility targets where protected capabilities return `fail_call(CallFailure::new(Kind::Unauthenticated | Kind::Forbidden | Kind::RateLimited, ...).with_retry_after_seconds(seconds))` (HTTP 401/403/429, with `Retry-After` set automatically from `retry_after_seconds`) without blocking public capabilities or `tools/list`. Chain `.on_response(|parts, status, context, headers| ...)` on `HttpSurface` or `McpSurface` to stamp response headers (such as `x-d1-bookmark` or `WWW-Authenticate` on 401) after execution and before the context drops; on `HttpClient`, chain `.dynamic_headers(...)` and `.on_response(...)` for dynamic per-request headers and response header inspection.

Chain `.principal_from_context(|ctx| ctx.user_id.clone())` on the MCP surface and `.attachment_owner_from_context(|ctx| ctx.user_id.clone())` on the HTTP surface. Each function returns `Option<String>` and takes precedence over the header callback. MCP resolves the principal at most once per request and uses it as the attachment owner.

## The command line

The generated declarations keep the catalog’s [output views](/docs/concepts/surfaces/#output-views). Return the complete value from the handler. The CLI selects a view after validation.

`cli_main` runs the command line and exits the process. `App::cli_aliases(target, CliAliases::new()...)` gives the aliases of a target:

```rust
.alias("fan", &fan_set)
.alias_with("fan high", &fan_set, Fan { speed: FanSpeed::High })
.alias_with("--on", &power_set, Power { on: true })
.alias("aircon power", &power_set) // the prefix default of `aircon power`
.alias_arguments("export", &status_export, ["path"]) // `aircon export status.json`
```

`CliOptions::output(CliOutput::new()...)` adds a human form. A capability whose output schema is a string with `contentMediaType` writes its value as it is in each form: a [document output](/spec/surfaces/cli/#documents), such as `aircon report` in the example. A capability whose input has a string `cursor` and whose output has an array `items` and `nextCursor` writes every item of every page in one value, and `--limit` caps the total, such as `aircon readings --limit 13`: a [page output](/spec/surfaces/cli/#pages). The flag `--where` of the input property `where` is a [filter flag](/spec/surfaces/cli/#filters): `aircon readings --where mode=cool --where fan!=auto` keeps the readings whose mode is `cool` and whose fan speed is not `auto`, the help lists the fields that a filter can use, a filter that is not valid stops with exit code 3, and a page output gives the same `where` to each call. The value `-` of a flag that takes JSON text, or of a string input property with `contentMediaType`, reads [standard input](/spec/surfaces/cli/#standard-input) through `stdin` of `CliIo`, such as `aircon restore --status - < status.json`. Each command comes from the catalog: a server, or an MCP server through stdio, is a capability of the `cli` target with an alias, such as `aircon serve` (add `--capnp 0` for a Cap'n Proto listener on loopback) and `aircon mcp` in [the example](/examples/core-rust/). The server above has `finish_after_cancel()`, so after Ctrl+C it closes and ends the call with its value, and the program exits with 0.

A program can also run some capabilities and events itself, and [forward](/spec/invocation/#forwarding) the others to a provider: the code that does the operations of a target. A `Session` implements the trait `Provider`, and so does the client of a server, `HttpClient`. `.forward(f)` in place of `.run(…)` forwards one declaration to the provider that `f` gives for the context of each session. `App::forward_rest(declarations, f)` forwards each declaration that the application does not have yet. A program gives work to each capability that it runs itself, and forwards the rest with one call. This excerpt of [`examples/aircon/core-rust/src/main.rs`](https://github.com/Hebilicious/acidcat/blob/main/examples/aircon/core-rust/src/main.rs) runs `aircon.status.export` and the servers in the program, and forwards each other declaration of the catalog:

```rust
fn forwarded_to(provider: Arc<dyn Provider>) -> Arc<Application<Unit>> {
    let to = provider.clone();
    let app = catalog::application().capability(catalog::aircon_status_export::<Unit>().run(
        move |AirconStatusExportInput { path }, call| {
            let provider = provider.clone();
            async move {
                let id = "aircon.status.get";
                match provider.invoke(id, json!({}), call.cancel_token()).await {
                    Outcome::Value(status) | Outcome::Negative(status) => written(call.context(), path, &status),
                    Outcome::Failure(_) => fail(OFFLINE.into()),
                    Outcome::CallFailure(failure) => fail_call(failure),
                }
            }
        },
    ));
    serving(app)
        .forward_rest(catalog::declarations(), move |_| to.clone())
        .build()
        .unwrap_or_else(|problems| panic!("the air conditioner does not conform: {problems:?}"))
}
```

The client gets the outcome of the server without change: the value, the failure, or the call failure with its kind and its message. A forwarded event gives the occurrences of the server, with their cursors. `listCatalog` shows the availability that the server gives. The [README of the core](https://github.com/Hebilicious/acidcat/blob/main/packages/core-rust/README.md#forward-to-a-provider) tells the whole model of providers and forwarding.

Run the air conditioner on the Rust core from `examples/aircon`:

```sh
cargo run --manifest-path core-rust/Cargo.toml -- aircon fan set --speed high
cargo run --manifest-path core-rust/Cargo.toml -- --off
```

## Cargo features and WebAssembly

`acid-cat-core` enables its `native` and `capnp` features by default. `native` includes the Tokio runtime, `hyper` servers, `HttpClient`, MCP and CLI surfaces, and `Session::availability_changes`. `capnp` adds the `capnp` surface (`capnp::serve`, `capnp::serve_tcp_listener`, `Server::serve_stream`, `capnp::serve_tls_alpn`, `capnp::dial`, and `capnp::Client` over TCP, TLS 1.3 with ALPN `acidcat-capnp` and single-port HTTP/2 + Cap'n Proto multiplexing, Unix sockets, or WebSocket binary framing); disable it with `default-features = false, features = ["native"]` to build without `capnp` or `capnp-rpc`.

To compile for `wasm32-unknown-unknown` (such as Cloudflare Workers and Durable Objects) without native networking, TLS, signals, or Tokio tasks, turn off default features:

```toml title="Cargo.toml"
acid-cat-core = { version = "0.18", default-features = false }
```

With `default-features = false`, the crate exposes `App`, `Application`, `Session`, generated catalog declarations, `FilterOp`, `Skill`, transport-agnostic `http::HttpSurface` (JSON capabilities and SSE events) with `remote::Handler` and `remote::Refusal`, and transport-agnostic WebSocket event framing in `http::ws` (`SUBPROTOCOL`, `ACK`, `PING`, `PONG`, `close_codes`, `merge_init_headers`, `parse_client_message`, `parse_server_message`, `SubscribeRequest::subscribe_options`, `subscribed_frame`, `next_frame`, `complete_frame`, `error_frame`, `close_reason`).

## Read more

- The full [`acid-cat-core` README](https://github.com/Hebilicious/acidcat/blob/main/packages/core-rust/README.md): state, per-request context, output for people, formats, and webhook delivery.
- [The air conditioner on the Rust core](/examples/core-rust/), in a code explorer.

## Serve Cap'n Proto

On TCP, TLS or Unix sockets, set the same Zstandard option on both peers. Use `zstd: true` for stateless compression with word prediction on large messages. Use `zstd_stream: true` for streaming compression with a 64 KiB window in each direction. Select only one mode. Leave packing off. WebSocket supports neither mode. Avoid streaming compression when secrets and untrusted input share a connection. See [framing and limits](/spec/surfaces/capnp/#zstandard-framing).

Set `bearer_token` on the client for Gate authentication. For a typed service, run [`acid-cat generate capnp`](/docs/reference/cli/) with `--bindings api.bindings.json`. Call `Bindings::parse(text, "api")`. Set `bindings: Some(bindings)` and `mode: CapnpMode::Gate` in the server and dial options. Gate lists the typed calls that can use one RPC with a deadline. Other cancellable calls keep a handle so the client can receive the final outcome. Use `start_call` to request a handle. Set `batch_limit` on the server to limit each typed delivery to between 1 and 128 queued occurrences. An invalid value uses the default of 128. Both peers use the same bindings for [compact typed occurrences](/spec/surfaces/capnp/#typed-occurrences).

To negotiate [stateless binary Cap'n Proto payloads](/spec/surfaces/http/#binary-capn-proto-payloads) (`Content-Type` / `Accept: application/capnp`) over HTTP/1.1 or HTTP/2 on `POST {base}/capabilities/{id}`, set `HttpOptions.capnp_bindings` (and optional `capnp_limits`) on `HttpSurface` and chain `.capnp_bindings(bindings)` (and optional `.capnp_limits(limits)`) on `HttpClient` (under the `capnp` Cargo feature). Both full RPC bindings and `--messages-only` bindings parsed with `Bindings::parse` work.
