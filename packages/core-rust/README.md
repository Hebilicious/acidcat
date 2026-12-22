# acid-cat-core

`acid-cat-core` is the AcidCat core for Rust, published on crates.io. It serves your application's capabilities and events through the [MCP](../../spec/surfaces/mcp.md), [HTTP](../../spec/surfaces/http.md), [Cap'n Proto](../../spec/surfaces/capnp.md) (`capnp` module under the `capnp` feature, enabled by default; disable with `default-features = false, features = ["native"]`) and [CLI](../../spec/surfaces/cli.md) surfaces, and to Rust code in the same process through the [Rust surface](../../spec/surfaces/rust.md). You declare everything in code, and the core writes the catalog from it. The core passes every `acid-cat conform` check for these four surfaces.

```sh
cargo add acid-cat-core
```

The core runs on [Tokio](https://tokio.rs) by default, and also builds for `wasm32-unknown-unknown` with `default-features = false` (see [Cargo features and WebAssembly](#cargo-features-and-webassembly)). Each input, value, failure and payload is a Rust type that derives `serde` and `schemars::JsonSchema`, and the core checks each one against that type's schema. A whole number with a zero fraction, such as `2.0`, decodes into an integer type such as `i64`, as JSON Schema counts it as an integer.

## HTTP client credential refresh

Chain `.dynamic_headers(read_headers).on_unauthorized(renew)` on the client. The closure takes an owned `String` and returns a future with a `bool` output. The hook gets the capability id after a 401. Return false for sign-in and renewal calls. Otherwise refresh the credentials and return true to retry once with the same input. The client reads the headers again. A second 401 ends the call. If concurrent calls share credentials, the hook can wait for the same renewal.

## Browser credentials

Pass `cors: remote::Cors { credentials: true, expose_headers: vec!["X-Request-Id".into()] }` in the HTTP or MCP server options. Allow only trusted origins. Enable credentials for browser requests that use cookies. Set the exposed header names to the ones the page reads. If you omit the list, the server exposes the standard AcidCat headers with credentials and `*` without them.

## OAuth discovery

Set `McpOptions.oauth` to `Some(OAuth { resource, authorization_servers })` on the MCP HTTP surface. Give the public HTTPS resource URL and the HTTPS issuer URLs. Route `/.well-known/oauth-protected-resource` and that path followed by the resource path to the same MCP handler. Check credentials in the request context. The handler serves public metadata and adds a Bearer challenge to 401 responses. It gets scopes from catalog access.

## Scopes and guards

Use `catalog::Scopes { admin: Arc::new(admin) }.apply(app)` for a catalog with an `admin` scope. Chain `.guard(id, check)` for each check. Each check takes a context reference and returns `Result<(), CallFailure>`.

The session resolves a scope on first use and keeps the result until the session closes. A denied capability is unavailable and absent from MCP tool lists. Return `unauthenticated` for missing credentials (HTTP 401) and `forbidden` for insufficient permission (HTTP 403). Guards run in order on every call or subscription. A call failure stops the chain before the handler runs.

## Example

```rust,no_run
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

[`examples/fixture/main.rs`](examples/fixture/main.rs), the conformance fixture, uses every surface.

## Capabilities

`Capability::new(id, description)` starts a capability. Chain these methods:

| Method | Use |
| --- | --- |
| `audience([...])` | The targets that can use the capability |
| `input_property_audience("strict", ["cli"])` | Only the target `cli` sees and can send the optional input property `strict`. Other targets omit it. Use `Option<bool>` or a Serde default for the omitted field. |
| `input::<T>()` | The input type. Without it, the work gets `()` |
| `output::<T>()` | The value type. Without it, the work returns `()` and the value is `null` |
| `failures::<T>()` | An enum with `#[serde(tag = "_tag")]`. Each variant is one failure, and its name is the tag |
| `read_only()`, `destructive(bool)`, `idempotent(bool)` | The [hints](../../spec/catalog.md#capabilities) |
| `availability(f)` | Returns a `watch::Receiver<Availability>` for each session, from the services |
| `state(f)` | The [state](../../spec/invocation.md#state): returns a `watch::Receiver<T>` for each session. `T` gives the state schema. Read it with `Session::state(id)` |
| `input_schema`, `output_schema`, `failure_schemas`, `state_schema` | Set a schema that you write yourself, for example with `serde_json::json!` or from a catalog file. The catalog has this schema unchanged |
| `declared_state(schema)`, `state_source(f)` | The state schema with no source, as for a capability that a provider runs, then its source. The generated declarations use them |
| `finish_after_cancel()` | After a cancellation, wait for the work, and end the call with its outcome. See below |
| `run(f)` | The work: `f(input, call)` returns a future of `Result<value, RunError<failure>>` |
| `check(f)` | A checker. The future gives `RunResult<Verdict<value>, failure>` |
| `forward(f)` | In place of `run`: [forward](#forward-to-a-provider) each call to the provider that `f(context)` gives |

The work returns `Ok(value)`, or `fail(failure)` for a failure. `fail_call(CallFailure::new(Kind::Unavailable, "The pump is starting."))` ends the call with that call failure, and each surface gives the client its kind and its message. `?` on an error that is a `CallFailure` does the same. Any other error (through `?` or a `Defect`) or a panic becomes the call failure `internal`, with no internal data in its message. `App::on_defect` records the cause; by default it writes to standard error.

On cancellation, the core drops the work's future and cancels `call.cancel_token()`. `call.context()` gives the services, `call.target()` the session's target, such as `mcp` or `cli`, and `call.application()` the session's application, for example to [serve another target](#run-some-capabilities-forward-the-others). A subscription has the same three methods.

With `finish_after_cancel()`, the core does not drop the future. The work sees the cancellation on `call.cancel_token()`, stops cleanly, and its outcome is the outcome of the call ([Cancellation](../../spec/invocation.md#cancellation-and-concurrency)). The work runs in its own Tokio task, so it also goes on to its end when the session closes, or when the client goes away and its surface drops the call. `Session::close` does not wait for the work. Use it for work that runs until a client stops it, such as a server:

```rust,ignore
Capability::new("app.serve", "Serve the API until the call is cancelled.")
    .audience(["cli"])
    .finish_after_cancel()
    .run(|(), call| async move {
        let server = start_server(call.context()).await?;
        call.cancel_token().cancelled().await;
        server.drain(Duration::from_secs(2)).await;
        Ok(())
    })
```

Through the command line, an interrupt then ends the call with the value of the work, with exit code 0. Give the command line enough time with `CliOptions::interrupt_grace`. `remote::serve_until_cancelled` does this work for a server, as [Run some capabilities, forward the others](#run-some-capabilities-forward-the-others) shows.

A capability that takes [filters](../../spec/extensions/filters.md) types `where` as a list of an enum with `#[serde(tag = "field")]` and one variant for each filterable field. Each variant has `op: FilterOp` and the values of the field, with at least one item in the schema. `FilterOp` is `OneOf` (`"="`) or `NoneOf` (`"!="`), and its schema is the `op` of the filter schema. `op.keeps(&values, &value)` tells if the filter keeps an item whose scalar field has `value`, and `op.keeps_list(&values, &items)` tells if the filter keeps an item whose array field has `items` (`OneOf` keeps at least one match; `NoneOf` keeps none):

```rust,ignore
#[derive(Deserialize, JsonSchema)]
#[serde(tag = "field", rename_all = "lowercase")]
enum Filter {
    Mode {
        op: FilterOp,
        #[schemars(length(min = 1))]
        values: Vec<Mode>,
    },
}

let keeps = |reading: &Reading| filters.iter().all(|filter| match filter {
    Filter::Mode { op, values } => op.keeps(values, &reading.mode),
});
```

schemars writes `oneOf` for this enum, and the command line reads it as well as the `anyOf` of the catalog libraries. [`acid-cat generate`](#declarations-from-a-catalog-file) writes this enum from a catalog file.

An optional `Option` field takes the value of its type, not `null`, so add `#[serde(skip_serializing_if = "Option::is_none")]` to such fields on value types. Integers and numbers have no `format` in the catalog.

## Events

`Event::new(id, description)` starts an event. `input::<T>()` and `payload::<T>()` give the schemas. `input_schema` and `payload_schema` set a schema that you write yourself. `subscribe(f)` sets the provider: `f(input, subscription)` returns a `Stream` of `Result<Emitted<P>, Defect>`.

- `Emitted::new(data)` is one occurrence. `event_id`, `timestamp`, `cursor` and `truncated` set its other members.
- The end of the stream completes the subscription. An `Err` item or a panic ends it with `internal`. The core drops the stream when the subscription is cancelled or the session closes. See [Ending](../../spec/events.md#ending).
- An `Err` item whose cause is a `CallFailure` (`Defect::from(failure)`) ends the subscription with `internal` and the message of that call failure, also before the first occurrence. `try_subscribe(f)` is `subscribe` for a provider that can refuse the subscription before it starts: `f` returns `Result<stream, CallFailure>`, and the client gets the `Err` call failure with its kind.
- `forward(f)`, in place of `subscribe`, [forwards](#forward-to-a-provider) each subscription to the provider that `f(context)` gives.
- `subscription.cursor()` and `subscription.max_age_ms()` tell the provider where to [resume](../../spec/events.md#resuming).

## The application

`App::new()` takes the targets, then the capabilities and events. Declare a target with `target(name, surfaces)`, or `target_with(name, Target { .. })` for a description or options.

`build()` checks the application and returns an `Arc<Application<C>>`, or the rules that it breaks. A schema that a type gives, with a `title`, or a failure that a type gives, that appears in more than one place becomes a shared type in `$defs`, named by its title or tag. A schema that you write stays where you put it. Give the types that it refers to with `r#type(name, schema)`.

To make the catalog equal a catalog file, give each declaration the schemas of the file with the `*_schema` methods, and each type of its `$defs` with `r#type`. The catalog then has these schemas unchanged.

### Declarations from a catalog file

When the catalog file has another owner, such as a Pkl module, generate the declarations from the file at build time. The program does not read the file when it runs.

```sh
acid-cat generate rust acidcatgen/aircon.acidcat.json --out src/acidcatgen/mod.rs
```

The generated module has a Rust type with `serde` for each schema, a function for each capability and each event, `declarations` with all of them for [`App::forward_rest`](#forward-to-a-provider), and `application`. Each function gives the id, the description, the audience, the hints and the schemas of the file through the `*_schema` methods. `application` gives the title, the description, the targets with their options, and each type of `$defs` through `r#type`. The program adds only the handlers, the state sources and the availability:

```rust,ignore
#[rustfmt::skip]
mod acidcatgen;
use acidcatgen as catalog;

let status_get = catalog::aircon_status_get(|unit: &Unit| unit.status.subscribe())
    .run(|(), call| async move { Ok(call.context().status.borrow().clone()) });
let app = catalog::application()
    .capability(status_get)
    .capability(
        catalog::aircon_power_set::<Unit>()
            .run(|catalog::AirconPowerSetInput { on }, call| async move { call.context().power(on) }),
    )
    .build()?;
```

Add the capabilities and the events in the order that the command line lists them. A capability or an event of the file that the program does not add or forward is missing from its catalog, so compare `render_catalog()` with the file in a test. A schema with no Rust form is `serde_json::Value`, and the core still checks each value against the schema of the file. The [README of the command line](../cli/README.md#generate) gives each rule of the module, and the [air conditioner](../../examples/aircon/core-rust/src/main.rs) is a full program.

`render_catalog()` returns the catalog in canonical form. Write it to a file at build time and run `acid-cat check` on it.

`Session::open(&app, target, context)` opens a session in the same process. It serves the [Rust surface](../../spec/surfaces/rust.md), which maps the [programmatic surface](../../spec/surfaces/programmatic.md):

| Method | Use |
| --- | --- |
| `capability_ids()`, `event_ids()`, `catalog()` | The capabilities and the events of the target |
| `invoke(id, input, &cancel)` | A call with an input that is not trusted. It gives an `Outcome`: `Value`, `Failure` or `CallFailure`. `cancel`, or dropping the future, cancels the call |
| `availability(id)`, `availability_changes()` | The latest availability of a capability, and a message after an availability changes. One message can stand for more than one change. The receiver gives `None` when the session closes, or when no availability of the session can change |
| `state(id)` | A `StateWatch`: `snapshot()` and `changed()` |
| `subscribe(id, input, options)` | The `Occurrences` of a subscription, or the call failure before the first occurrence. `next()` gives each occurrence, then the end. `cancel()`, or dropping it, cancels the subscription |
| `closing()`, `close()` | The token that is cancelled when the session starts to close, and the close itself |

## Surfaces

| Surface | Function |
| --- | --- |
| MCP through HTTP | `mcp::McpSurface::new(app, context, McpOptions::new(name, version))` |
| MCP through stdio | `mcp::serve_stdio(app, context, McpStdioOptions::new(name, version))`. It returns when standard input ends or `McpStdioOptions::cancel` is cancelled |
| HTTP | `http::HttpSurface::new(app, context, HttpOptions::default())` |
| CLI | `cli::cli_main(app, context, CliOptions::new(name, version))` |

MCP tools replace `.` with `_` in capability ids (for example `aircon.power.set` becomes `aircon_power_set`, max 64 characters; `mcp::tool_name` computes it). MCP through HTTP also accepts the [`initialize` handshake of earlier revisions](../../spec/surfaces/mcp.md#earlier-revisions-through-http). Poll delivery is on. `McpOptions::heartbeat` and `McpStdioOptions::heartbeat` (default 15 seconds) set the push heartbeat interval when the client suggests none. A client that suggests `heartbeatMs` in `events/stream` gets a grant from 1 to 60 seconds ([Push](../../spec/surfaces/mcp.md#push)). MCP through HTTP checks the [headers](../../spec/surfaces/mcp.md#headers) of each request of revision `2026-07-28` against its body: `Mcp-Method`, `Mcp-Name` (the underscore tool name for `tools/call`, the dotted event id for `events/*`, or `params.uri` for `resources/read`), and an `Mcp-Param-*` header for each property that has `x-mcp-header`. A mismatch gets 400 and `-32020`. To annotate a field, use `#[schemars(extend("x-mcp-header" = "Region"))]`. `McpOptions::webhooks` turns on webhook delivery, and `McpOptions::principal` gives the principal of each request. `McpOptions::text_only` and `McpStdioOptions::text_only` serve the tools as [text only](../../spec/surfaces/mcp.md#tools): no tool has `outputSchema`, and a tool result gives the value only as JSON text, with no `structuredContent`. The default is `false`.

### Server Card

`McpSurface` serves an [MCP Server Card](../../spec/surfaces/mcp.md#server-card) at the URL of the server and `/server-card`, for example `/mcp/server-card`. It is on by default: `McpOptions::new` sets `server_card: Some(ServerCard::default())`. `server_card: None` turns it off: a `GET` request to that URL then gets 404.

```rust,ignore
let options = McpOptions {
    server_card: Some(ServerCard::named("com.example/aircon")),
    webhooks: Some(WebhookOptions {
        signing_keys: vec![private_jwk],
        egress_ip_ranges: vec!["203.0.113.0/24".into()],
        ..WebhookOptions::default()
    }),
    ..McpOptions::new("aircon", "1.0.0")
};
```

| Option | Default | Use |
| --- | --- | --- |
| `ServerCard::named(name)`, `ServerCard::name` | From the host of the URL and `McpOptions::name` ([Default name](../../spec/surfaces/mcp.md#default-name)) | The name of the server in a registry. `McpOptions::name` stays the name that `server/discover` gives |
| `ServerCard::description` | The description of the application, else `McpOptions::instructions`, else `McpOptions::name` ([Default description](../../spec/surfaces/mcp.md#default-description)) | |
| `ServerCard::url` | The URL of the request, without `/server-card` | Give the `https` URL when a platform in front of the server ends TLS |
| `WebhookOptions::signing_keys` | None | Private Ed25519 JSON Web Keys that also [sign each webhook request](../../spec/surfaces/mcp.md#webhook). The card gives their public keys. To change keys, give the new key beside the old one |
| `WebhookOptions::egress_ip_ranges` | None | The CIDR ranges from which the server sends, for the card |

The card gives `McpOptions::version`, and the revisions of the `initialize` handshake if `McpOptions::handshake` is `true`. It gives the signing keys and the egress ranges only if webhook delivery is on.

`McpSurface::new` and `McpSurface::with_request_context` panic when an option breaks the [startup rules of the card](../../spec/surfaces/mcp.md#server-card) or of [webhook delivery](../../spec/surfaces/mcp.md#webhook), for example a version range with the card on, or signing keys with `server_card: None`. The defaults never make the surface panic.

### Skills

A target names its [skills](../../spec/surfaces/mcp.md#skills) in `options.mcp.skills`, and `App::skill` gives the files of each skill. `Skill::new(name).file(path, bytes)` gives one file: a path, relative to the directory of the skill, with `/` between the segments. `Skill::read_dir(name, directory)` reads each file below a directory. `McpSurface` and `serve_stdio` then serve `skills/list`, `skills/get`, `resources/list` and `resources/read` in revision `2026-07-28`. They parse the YAML frontmatter of each `SKILL.md` with the YAML 1.2 core schema, and give the SHA-256 digest of each file.

```rust,ignore
use acid_cat_core::{App, Skill, Target};
use serde_json::json;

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

`App::build` fails when a target has `options.mcp` without the surface `mcp`, names a skill that is not valid or is in the list two times, or registers two skills with the same name. `McpSurface::new`, `McpSurface::with_request_context`, `run_stdio`, and `serve_stdio` panic when a skill of their served target has no files, a path that is not valid, no `SKILL.md`, a frontmatter with no string `name` and `description`, a `name` that is not the name of the skill, more than 512 files, or more than 16 MiB of files. Non-MCP targets on the same application build and run without skill files for unserved MCP targets.

### Serving the remote surfaces

`McpSurface` and `HttpSurface` implement `remote::Handler`. When `allowed_origins` is configured on `HttpOptions` or `McpOptions`, both surfaces answer `OPTIONS` preflight requests from an allowed origin with 204 and `Access-Control-*` / `Vary` headers before running per-request context builders, emit `Access-Control-Allow-Origin`, `Access-Control-Expose-Headers`, and `Vary: Origin` on responses for allowed origins, and reject disallowed origins with 403. `remote::serve(address, routes)` serves handlers by path prefix with hyper, including HTTP/1.1 WebSocket upgrades on `GET {base}/events`. Like the Node.js servers of the TypeScript cores, it closes no idle connection and sends no `Keep-Alive` header, so a client never sends a request on a connection while the server closes it. The client or the proxy in front closes an idle connection. It sends each message of a stream at once (`TCP_NODELAY`). `close()` of the server stops it from accepting connections, as the Node.js servers of the TypeScript cores do. It ends each open subscription of `HttpSurface` and `McpSurface` as complete (`event: complete`, WebSocket `complete` and close code `1000`, or the result of `events/stream`), so that the client sees the normal end of the stream. It cuts no other request that the server accepted: a call in progress gets its answer. It ends each connection when both its request and its response are complete, and returns when each connection has ended. Another response that does not end keeps `close()` waiting. The poll leases and the webhook subscriptions of `McpSurface` are not requests: `McpSurface::close` ends them. To use another server, pass each request through `remote::request_body`, then to `handle`. When a handler drops the body of a request before its end, `request_body` reads the rest of the body and discards it, so that the request is complete when its response is.

`remote::serve_tls(address, tls, routes)` serves over TLS (including TLS 1.3 via `remote::TlsConfig::from_pem_tls13` and HTTP/2 ALPN alongside HTTP/1.1). `remote::serve_tcp_listener(listener, tls, routes)` and `remote::serve_listener(listener, url, tls, routes)` serve on a pre-bound `TcpListener` or any custom `remote::Listener` with optional `TlsConfig`.

`remote::serve_until_cancelled(listen, routes, cancel, listening)` is the work of a capability that serves handlers until its call is cancelled. `Listen` accepts `Address`, `Tls`, `UnixSocket`, or `TcpListener`. See [Run some capabilities, forward the others](#run-some-capabilities-forward-the-others).

`remote::serve_unix(path, routes)` serves the handlers on a new Unix socket at `path`, for example in a private data folder, so that only the users who can open the folder can connect. It fails when a file is at `path`. `close` stops the server and removes the socket file. The function exists on each system. On a system that is not Unix, it fails with an `io::Error` of kind `Unsupported`. Windows named pipes are not supported.

Each request gets its own session. With `new`, requests share one context.

### A context for each request

`HttpSurface::with_request_context(app, make, options)` and `McpSurface::with_request_context(app, make, options)` build a context for each request that passes screening. `make` gets the request head and returns a future of `Result<C, Refusal>`. Use it to authenticate callers:

```rust,ignore
let surface = HttpSurface::with_request_context(app, move |parts: &http::request::Parts| {
    let token = parts.headers.get("authorization").and_then(|value| value.to_str().ok()).map(str::to_owned);
    let accounts = accounts.clone();
    async move {
        match accounts.caller(token.as_deref()).await {
            Some(caller) => Ok(Services { caller, accounts }),
            None => Err(Refusal::new(401, "Give a valid token.").header("WWW-Authenticate", "Bearer")),
        }
    }
}, HttpOptions::default());
```

- A `Refusal` answers with its status, headers and the JSON body `{ "message" }`. No capability runs. `Refusal::new` panics when the status is outside 400 to 599.
- The core drops the context when the request's session ends. Release resources in `Drop`.
- Chain `.on_response(|parts, status, context, headers| ...)` on `HttpSurface` or `McpSurface` to stamp response headers (such as `x-d1-bookmark` or `WWW-Authenticate` on 401) after execution and before the context drops. Protocol `Content-Type` stays unchanged and `Vary` merges with CORS `Origin`. On mixed-visibility targets, resolve optional caller identity in `with_request_context` without refusing anonymous requests and return `fail_call(CallFailure::new(Kind::Unauthenticated | Kind::Forbidden | Kind::RateLimited, message).with_retry_after_seconds(seconds))` from protected capabilities or events; `retry_after_seconds` on `RateLimited` or `Unavailable` sets HTTP `Retry-After` automatically and flows through MCP, WebSocket, CLI and forwarding.
- Chain `.principal_from_context(|ctx| ctx.user_id.clone())` on the MCP surface and `.attachment_owner_from_context(|ctx| ctx.user_id.clone())` on the HTTP surface. Each function returns `Option<String>` and takes precedence over the header callback. MCP resolves the principal at most once per request and uses it as the attachment owner.
- An MCP poll lease or webhook subscription keeps the context of the request that started it until it ends ([Subscriptions that outlive a request](../../spec/surfaces/mcp.md#subscriptions-that-outlive-a-request)). Set `McpOptions::principal` from the same caller: without a principal, two callers that poll the same event with the same input share one [lease](../../spec/surfaces/mcp.md#poll).
- The command line and MCP through stdio have one context for the whole process.

## Command line

`cli_main` runs the command line and exits the process. `cli::run_cli_process` returns the exit code instead. Commands, help, exit codes and interrupts follow the [CLI surface](../../spec/surfaces/cli.md). The grace period after an interrupt is `cli::INTERRUPT_GRACE` (one second). `CliOptions::interrupt_grace(duration)` gives a different one. A call that ends in the grace period writes its outcome, and the process exits with the exit code of that outcome. The command line listens for interrupts on its own thread, so a call or a subscription that blocks every thread of the runtime cannot hold back an interrupt. A second interrupt exits at once, also when it comes while the cancellation of the first runs. When `run_cli_process` returns with no interrupt, the command line no longer listens for interrupts, and an interrupt acts on the program as it did before the call: a program with no handler of its own ends, and a handler of the program gets the interrupt. On Unix, while the command line listens, it takes the place of the default action of `SIGINT` with its own handler, and adds to a handler that the program has through `signal-hook-registry`, which Tokio also uses. When the application breaks a rule of the surface, for example two commands with the same path, both functions write the message to standard error. `run_cli_process` returns 5, and `cli_main` exits with 5.

### Aliases

`App::cli_aliases(target, CliAliases::new()...)` gives the target's [aliases](../../spec/surfaces/cli.md#aliases):

| Method | Alias |
| --- | --- |
| `.alias(name, &definition)` | An alias |
| `.alias_with(name, &definition, fixed)` | An alias with a fixed input |
| `.alias_default(name, &definition)` | The default alias |
| `.alias_default_with(name, &definition, fixed)` | The default alias with a fixed input |
| `.alias_arguments(name, &definition, ["path"])` | An alias that takes properties of the input as [positional arguments](../../spec/surfaces/cli.md#positional-arguments), in order |
| `.alias_arguments_with(name, &definition, ["path"], fixed)` | An alias with positional arguments and a fixed input |

```rust,ignore
.alias("fan", &fan_set)
.alias_with("fan high", &fan_set, Fan { speed: FanSpeed::High })
.alias_with("--on", &power_set, Power { on: true })
.alias("aircon power", &power_set) // the prefix default of `aircon power`
.alias_arguments("export", &status_export, ["path"]) // `aircon export status.json`
```

- Each method takes a `CapabilityDefinition<C, X>` or an `EventDefinition<C, X>`, where `X` is the input type. Bind the definition to a variable before you pass it to `App::capability` or `App::event`.
- The fixed input is a value of `X`. A property that serializes to `null`, such as an `Option` that is `None`, is not fixed and stays a flag. A required property is always fixed.
- A definition with no input has `X = NoInput`, so `alias_with` is a type error for it.
- `.untyped()` lets definitions with different inputs share one list.

In the air conditioner example, `export report` runs the two-word alias. Other paths fill the positional argument of `export`. Use `export --path report` for a file named `report`. The command `export -` writes a file named `-`. A positional `-` reads standard input for a document input. Plain strings and repeated paths keep the literal value.

### Flag sets

Set `options.cli.flagSets` on the `cli` target to flatten top-level object properties into command-line flags as [flag sets](../../spec/surfaces/cli.md#flag-sets) define. Each flag set renders its own `--help` section, checks required child flags before reading standard input, and reconstructs the nested object for the capability. `callCapability <id> '<json>'` keeps nested JSON directly.

### Generic commands

`options.cli.generic` of the `cli` target sets the [generic commands](../../spec/surfaces/cli.md#generic-commands): `false` removes the three, `{ "listCatalog": "ls", "watchEvent": false }` renames one and removes one, and `{ "help": false }` keeps them and leaves them out of root `--help`. The program stops when it starts if an event or a capability then has no command.

### Output for people

In the JSON form, a result, a failure and the output of `listCatalog` are one line of JSON when standard output is not a terminal, and have an indent of 2 on a terminal. `CliOptions::pretty` chooses the layout: with `None`, `run_cli` writes one line, and `cli_main` and `run_cli_process` choose from standard output.

By default the command line writes only JSON, even on a terminal, and takes no output flag. `CliOptions::output(CliOutput::new()...)` adds the human form:

| Method | Use |
| --- | --- |
| `.switch(names, form)` | A flag with no value, for example `.switch(["--json"], OutputForm::Json)` |
| `.values(names, values)` | A flag with a value, for example `.values(["--format", "-f"], [("text", OutputForm::Human), ("json", OutputForm::Json)])` |
| `.default_form(default)` | The form with no output flag: `OutputDefault::Json` (the default) or `OutputDefault::Auto` |
| `.formats(formats)` | The [formats](#formats) of the human form |

[Output flags](../../model/README.md#output-flags-and-the-automatic-form) has the rules for names, parsing and startup checks. The help lists the output flags under `Output:`.

With `OutputDefault::Auto`, the form is human when standard output is a terminal, `CI` is not truthy, and none of these variables is truthy: `AI_AGENT`, `CLAUDECODE`, `CODEX_THREAD_ID`, `CURSOR_AGENT`, `GEMINI_CLI`, `OPENCODE`, `AMP_CURRENT_THREAD_ID`, `AUGMENT_AGENT`, `QWEN_CODE_SESSION_ID`, `PI_CODING_AGENT`, `CRUSH`, `COPILOT_AGENT`. `cli::output_form(is_terminal, env)` makes this choice. `run_cli` takes the form from `CliOptions::auto_form` instead, and defaults to JSON.

The human form uses color only on a terminal with `NO_COLOR` unset or empty. Exit codes and streams do not change.

For a checker, use `Capability::check`. Return `Ok(Verdict::Positive(report))` or `Ok(Verdict::Negative(report))`. The core validates the same output type for both. A Rust call gives `Outcome::Value(report)` or `Outcome::Negative(report)`. A negative verdict makes the command write the report to standard output and exit with code 1. MCP sets `isError` and keeps the report in its text and, for object outputs, in its structured content. Text-only mode keeps only the text.

In each form, a capability with no output schema writes nothing for its value, also through an alias, `callCapability` or `Capability::forward`. A capability whose output schema allows `null` writes `null` in the JSON form.

A capability whose output schema is a string with `contentMediaType`, a [document output](../../spec/surfaces/cli.md#documents), writes its value as it is in each form, through `write` of `CliIo`: no quotes, no escapes and no line feed after it. A format of the human form does not apply to it, and `listCatalog` gives its `mediaType`. Give the keyword in the output schema: `.output_schema::<String>(json!({ "type": "string", "contentMediaType": "text/csv" }))`. `cli::output_kind` and `cli::written` make these choices.

Use `.views(json!({"source": {"select": "/text", "contentMediaType": "text/plain"}}))` to name a projection of the output. The command line lists the views and their order of preference in `listCatalog`. Set `cli.preferredViews` in the target options to try views in order for a capability. The first available view wins, even for an empty string. If none is available, the command writes the full JSON value. Use `--view source` to require the text, or `--json` for the full value. A text view writes the exact string. An `application/json` view writes the selected value as JSON.

A capability whose input has a string `cursor` and whose output has an array `items` and `nextCursor`, a [page output](../../spec/surfaces/cli.md#pages), writes every item in one value: the command line calls the capability again with the `nextCursor` of each page, until a page has no string `nextCursor`. `--limit` is the total number of items, and each call asks for the items that are still needed, up to the `maximum` of `limit`. `callCapability` and each alias do the same, also when the program forwards the capability. If any page has a negative verdict, the command writes the combined value and exits with code 1. MCP, HTTP and the Rust surface still give one page for each call. `cli::pages`, `cli::first_page` and `cli::after_page` make these choices.

The flag `--where` of the input property `where` of the [filters convention](../../spec/extensions/filters.md) is a [filter flag](../../spec/surfaces/cli.md#filters). Each value is one filter: `--where mode=cool,dry` keeps the items whose `mode` is one of the values, and `--where fan!=auto` the items whose `fan` is none of them. One value that is JSON text of an array gives all the filters. The usage is `[--where <filter>...]`. The help of a command, of an alias and of an event ends with the filter list: an empty line, `Filters (--where <field>=<value>,... or <field>!=<value>,...):`, and one line such as `  mode=<cool|heat>` for each field. An operator other than `=` and `!=`, a field that has no filter schema, no values, or a value that the field schema does not accept, such as a value above its `maximum`, stops the command with exit code 3. The message names the field, and the operator or the value. For a value that the field schema does not accept, it also gives the field schema. The value `-` is the text `-`. A page output gives the same `where` to each call.

The value `-` reads a value from [standard input](../../spec/surfaces/cli.md#standard-input): the value of a flag that takes JSON text, the value of the flag of a string property with `contentMediaType` (a document input, with the usage `<document>`), and the JSON input of `callCapability`, `watchEvent` and an alias. With schemars, give the keyword on the field: `#[schemars(extend("contentMediaType" = "text/plain"))]`. The command line reads the bytes through `stdin` of `CliIo`, only for such a value `-`. `CliIo::standard` reads the standard input of the process; a `CliIo` that a program builds itself gives `stdin`, for example `Box::new(|| Ok(Vec::new()))`. `cli::standard_input` makes this choice.

| Outcome | Human form |
| --- | --- |
| Value | Its format, or the generic layout. `null` writes nothing |
| Failure | Its format, or the generic layout |
| Call failure | `error (<kind>): <message>` on standard error |
| Occurrence | Its format, or the generic layout of `data`. With `truncated`, the line `(some occurrences were lost)` comes first |
| `listCatalog` | The sections `Capabilities` and `Events` |

### Formats

```rust,ignore
fn power(status: &Status, ui: &CliUi) -> String {
    ui.bold(if status.power { "on" } else { "off" })
}

let formats = CliFormats::new()
    .capability(&status_get, power)
    .failure_tag("Offline", |_: &OfflinePayload, ui| ui.error("offline"))
    .event(&status_changed, power);
let output = CliOutput::new()
    .values(["--format", "-f"], [("text", OutputForm::Human), ("json", OutputForm::Json)])
    .switch(["--json"], OutputForm::Json)
    .formats(formats);
cli_main(app, context, CliOptions::new("aircon", "1.0.0").output(output)).await;
```

- Each method takes a bound definition, which keeps the value, failure or payload type. `untyped()` removes them.
- `failure` takes one function for the whole failure enum of one capability; `failure_tag(tag, format)` registers a shared formatter for a failure tag across all capabilities in the target (per-capability `failure` takes precedence). Set `options.cli.flagCase` on the target to `"exact"` (default), `"kebab"`, or `"any"` to control CLI flag casing.
- The value is decoded with `serde_json::from_value`, so its type must derive `Deserialize`. If decoding fails or the format panics, the command line writes the generic layout.
- `CliUi` styles text with `bold`, `dim`, `ok` (green), `warn` (yellow) and `error` (red), and aligns columns with `table(header, rows)`.
- Two formats for one value, or a format outside the target, stop the command line at start.

The generic layout writes a string as it is and a number as JSON. An array of scalars is joined with `, ` (`(none)` when empty), an array of flat objects is a table, and any other array is a `- ` list. An object is one aligned `key  value` line per scalar member, and `key:` with an indented layout for other members. An empty object is `(empty)`.

### Forward to a provider

A [provider](../../spec/README.md#vocabulary) does the operations of a target. In code, a provider implements the trait `Provider`, with three required methods: `capabilities(cancel)` gives the availability of each capability, `invoke(id, input, cancel)` calls one, and `subscribe(id, input, options)` subscribes to an event with the cursor and `max_age_ms` of `SubscribeOptions`. A provider can also override default methods `state(id, cancel)`, `observe(cancel)` and `supports_observe()` to read capability JSON state and stream live availability and state updates. No method fails in another way than with a call failure. A `Session` is a provider, the client of a server (`HttpClient`) is a provider, and a type that the program writes is a provider.

To [forward](../../spec/invocation.md#forwarding) a capability or an event is to give its calls or its subscriptions to a provider:

- Input: the session validates the input with the input schema. The provider gets the input without change, or `{}` when the declaration has no input schema.
- Outcome: the outcome of the provider is the outcome of the call: the value with its verdict, the failure, or the call failure with its kind and its message. The session does not check the value or the failure against the schemas.
- Occurrences: a forwarded event gives the occurrences of the provider, with their cursors, and the session does not check them against the payload schema. The cursor and `max_age_ms` of the client go to the provider. If the `subscribe` of the provider gives `Err`, the client gets that call failure with its kind. If its stream gives an `Err` call failure, the client gets `internal` with its message. `Session::open_subscription`, which the surfaces use, waits until the provider accepts the subscription, so a refusal is the answer to the subscription. `Session::subscribe` gives the occurrences at once, and a refusal ends them with its call failure.
- Cancellation: the cancellation token of the call or the subscription goes to the provider.
- Availability: `Session::capabilities(cancel)`, `GET /capabilities` and `listCatalog` of the command line show the availability that the provider gives, and a capability that the provider does not serve is unavailable there. `Session::observe(cancel)` and `GET /capabilities/stream` follow live availability updates from providers where `supports_observe()` is true. A forwarded call delegates its availability check to the provider: if the provider refuses a call as `unavailable`, the call fails as `unavailable`. A forwarded capability has no availability of its own: `forward` drops an `availability` of the declaration.
- State: a forwarded capability keeps its state schema in the catalog. `Session::state_value(id, cancel)` and `GET /capabilities/{id}/state` read its JSON state from the provider, and `Session::observe(cancel)` / `GET /capabilities/stream` stream live state updates when the provider supports `observe`. Local typed watches use `Session::state(id)`, which gives `None` for forwarded capabilities.

`.forward(f)` in place of `.run(…)` or `.subscribe(…)` forwards one declaration to the provider that `f(context)` gives, so each session can have its own provider. `CapabilityDefinition::forward` and `EventDefinition::forward` do the same for a definition that already has its work, for example to serve a test application from a server and forward to it. `App::forward_rest(declarations, f)` forwards each capability and event of `declarations` that the application does not have yet: call it after the capabilities and the events that the program runs itself. A declaration needs no work: [`acid-cat generate`](#declarations-from-a-catalog-file) writes each declaration, and all of them in `declarations()`.

A program gives work to each capability and event that it runs itself, and forwards the rest with one call. This excerpt of [`examples/aircon/core-rust/src/main.rs`](../../examples/aircon/core-rust/src/main.rs) runs `aircon.status.export` and the servers in the program, and forwards each other declaration of the catalog:

```rust,ignore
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

An application that does not forward the rest has no capability for each declaration that it gives no work. Its catalog is then not the catalog file, so a test that compares the two byte for byte fails.

To connect on the first call, for example to start a server in the background, give `lazy_provider(connect)` to `forward_rest`. `connect` gives a future of `Result<Arc<dyn Provider>, CallFailure>`, runs at most one time, and its `Err` ends each call that needs the provider.

To give each call its own call failure, use `lazy_provider_with(connect, refuse)`. `connect` fails with an error of the program, and `refuse` makes the call failure of each call from that error and the call: a `ProviderCall`, which is `Capabilities`, `Invoke { id, input }`, `Subscribe { id, input }`, `State { id }` or `Observe`. `connect` still runs at most one time. For example, the refusal can tell an agent which tool to call instead:

```rust,ignore
let provider = lazy_provider_with(
    || async { start_server().await.map(|client| Arc::new(client) as Arc<dyn Provider>) },
    |reason: &String, call| {
        let instead = match call {
            ProviderCall::Invoke { id, .. } => format!(" Call the MCP tool `{}` instead.", mcp::tool_name(id)),
            _ => String::new(),
        };
        CallFailure::new(Kind::Unavailable, format!("Cannot reach the server: {reason}.{instead}"))
    },
);
```

A provider that you write implements `Provider`. It can wrap a client, for example to choose who calls, or to change the input of one capability:

```rust,ignore
struct Quiet(HttpClient);

impl Provider for Quiet {
    fn capabilities<'a>(&'a self, cancel: &'a CancellationToken) -> BoxFuture<'a, Result<Vec<(String, Availability)>, CallFailure>> {
        Provider::capabilities(&self.0, cancel)
    }

    fn invoke<'a>(&'a self, id: &'a str, input: Value, cancel: &'a CancellationToken) -> BoxFuture<'a, Outcome> {
        let input = if id == "aircon.fan.set" { json!({ "speed": "low" }) } else { input };
        Provider::invoke(&self.0, id, input, cancel)
    }

    fn subscribe<'a>(&'a self, id: &'a str, input: Value, options: SubscribeOptions) -> BoxFuture<'a, Result<OccurrenceStream, CallFailure>> {
        Provider::subscribe(&self.0, id, input, options)
    }
}
```

### Run some capabilities, forward the others

Each command of the command line is the command of a capability, an alias, `watchEvent` of an event, or `callCapability` and `listCatalog`. A program needs no other command: a server or an MCP server through stdio is a capability of the target `cli`. The commands, the flags and the help come from the catalog of the target in the program, also for the capabilities that it [forwards](#forward-to-a-provider) to a [server's HTTP surface](../../spec/surfaces/cli.md#server).

The [air conditioner](../../examples/aircon/README.md#serve-the-unit) adds a Cap'n Proto listener on loopback with `aircon serve --capnp 0`. The HTTP listener runs with or without that flag.

The server is a capability too, so `aircon serve` is a command of the catalog with its help, its flags and its entry in `listCatalog`. `remote::serve_until_cancelled(listen, routes, cancel, listening)` is its work: it serves the routes on `Listen::Address`, `Listen::Tls`, `Listen::UnixSocket`, or `Listen::TcpListener`, calls `listening` with the base URL when the server listens, waits for the token of the call, closes the server, and gives `Ok(())`. When the port is in use, it ends the call with the call failure `unavailable` and the message `The port <port> is in use.`, so the process exits with 4. With `finish_after_cancel()`, Ctrl+C cancels the token, the server closes, and the call ends with its value, so the process exits with 0. The close ends the open subscriptions at once, so the default grace period of one second is enough. `call.application()` gives the application of the session, which `HttpSurface`, `McpSurface`, `serve_stdio` and `Session::open` take, with `call.context_arc()` or another context. So the same capabilities serve the application that runs the capabilities and the application that forwards them. This excerpt of [`examples/aircon/core-rust/src/main.rs`](../../examples/aircon/core-rust/src/main.rs) adds the two servers, and serves the target `api`:

```rust,ignore
fn serving(app: App<Unit>) -> App<Unit> {
    use acid_cat_core::http::{HttpOptions, HttpSurface};
    use acid_cat_core::mcp::{McpStdioOptions, serve_stdio};
    use acid_cat_core::remote::{Listen, serve_until_cancelled};
    app.capability(
        catalog::aircon_server_run::<Unit>()
            .finish_after_cancel()
            .run(|AirconServerRunInput { port, .. }, call| async move {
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
            }),
    )
    .capability(
        catalog::aircon_mcp_serve::<Unit>().finish_after_cancel().run(|(), call| async move {
            let options = McpStdioOptions {
                cancel: call.cancel_token().clone(),
                ..McpStdioOptions::new("aircon", "0.1.0")
            };
            serve_stdio(call.application(), call.context_arc(), options).await;
            Ok(())
        }),
    )
}
```

With `AIRCON_URL` set, `main` forwards to the client of that server, through a lazy provider that asks the server for its capabilities on the first forwarded call:

```rust,ignore
let app = match std::env::var("AIRCON_URL") {
    Ok(url) => {
        let client = HttpClient::new(&url).unwrap_or_else(|problem| {
            eprintln!("AIRCON_URL: {problem}");
            std::process::exit(2);
        });
        let client = Arc::new(match std::env::var_os("AIRCON_SOCKET") {
            Some(socket) => client.unix_socket(socket),
            None => client,
        });
        forwarded_to(lazy_provider(move || async move {
            client.capabilities().await?;
            Ok::<Arc<dyn Provider>, CallFailure>(client)
        }))
    }
    Err(_) => local,
};
```

- The server serves the target `api`, which does not have `aircon.server.run`, so a client of the server cannot start a server on it.
- On `HttpClient`, chain `.dynamic_headers(|| vec![...])` to compute per-request and WebSocket headers dynamically, and `.on_response(|status, headers| ...)` to inspect every HTTP response status and headers before the call returns.
- A program can wrap a forwarded call with logic of its own: in [`examples/aircon/core-rust/src/main.rs`](../../examples/aircon/core-rust/src/main.rs), `aircon.status.export` reads the status through the client, and writes the file on the machine of the command line.
- `HttpClient::header(name, value)` adds a header to each request, for example `.header("Authorization", &format!("Bearer {token}"))?`. The command line never writes it to the output.
- `HttpClient::events(EventTransport::WebSocket)` multiplexes event subscriptions over one `GET {base}/events` WebSocket connection instead of server-sent events (`EventTransport::Sse` is the default). It reuses the client's headers (sent in `connection_init`), TLS trust settings and Unix socket transport.
- `HttpClient::trust_certificate(pem)` trusts a self-signed certificate for an `https` URL.
- `HttpClient::unix_socket(path)` connects to a server on a Unix socket, with plain HTTP/1.1. The base URL still gives the path and the `Host` header of each request: `HttpClient::new("http://localhost/api")?.unix_socket("/var/lib/aircon/aircon.sock")`. A socket that does not exist gives the call failure `unavailable`, as a server that does not answer. The method exists on each system. On a system that is not Unix, each call gives `unavailable`.

## Cap'n Proto

The default protocol serves any target through the [fixed schema](../../schemas/acidcat.capnp). For a typed service, generate the codec with the schema at build time.

```sh
acid-cat generate capnp aircon.acidcat.json --out aircon.capnp --bindings aircon.bindings.json
```

Pass the generated JSON to each peer. For example, use `include_str!("aircon.bindings.json")` if the file is next to the Rust source. The target selects its service, such as `ApiService` for `api`. For Gate, set `ServerOptions.authenticate` and `DialOptions.bearer_token`. Cancel the token at the deadline and await the outcome. Use direct mode on a trusted connection. The typed service supports calls, cancellation, state reads and events. Use the fixed protocol for gate authentication, discovery, capability watches and attachments. Both protocols preserve a negative verdict in the result of `wait`. Gate lists the typed calls that can use one RPC with a deadline. Other cancellable calls keep a handle so the client can receive the final outcome. Use `start_call` to request a handle. Set `batch_limit` on the server to limit each typed delivery to between 1 and 128 queued occurrences. An invalid value uses the default of 128. The client restores the event name, timestamp and cursor from each [compact typed occurrence](../../spec/surfaces/capnp.md#typed-occurrences).

Use `capnp::serve_tcp_listener` for a pre-bound `TcpListener`, `Server::serve_stream` (and `Client::from_stream`) for an already-accepted stream, or `capnp::serve_tls_alpn(server, routes, MuxOptions::new(address, tls))` to multiplex Cap'n Proto (`capnp::TLS_ALPN`, `"acidcat-capnp"`) alongside HTTP/2 (`h2`), HTTP/1.1, SSE, and WebSockets on one TLS 1.3 port with bounded concurrent handshakes. `capnp::dial` advertises `capnp::TLS_ALPN` automatically on TLS connections when `alpn_protocols` is empty.

```rust
use std::sync::Arc;
use acid_cat_core::Application;

# #[cfg(feature = "capnp")]
async fn read_status<C: Send + Sync + 'static>(
    app: Arc<Application<C>>,
    context: Arc<C>,
    source: &str,
) -> Result<serde_json::Value, Box<dyn std::error::Error>> {
    use acid_cat_core::capnp::{Bindings, CapnpMode, DialOptions, ServeOptions, Server, ServerOptions, dial, serve};

    let bindings = Bindings::parse(source, "api")?;
    let server = Server::new(app, ServerOptions {
        target: "api".into(),
        context: Some(context),
        mode: CapnpMode::Direct,
        bindings: Some(bindings.clone()),
        ..Default::default()
    });
    let listener = serve(server, ServeOptions::default()).await?;
    let client = dial(DialOptions {
        address: Some(listener.address.clone()),
        mode: CapnpMode::Direct,
        bindings: Some(bindings),
        ..Default::default()
    }).await?;
    let status = client.state_value("aircon.status.get").await;
    client.close().await;
    listener.close().await;
    Ok(status?)
}
```

Use the same framing on both peers. Set `packed: true` on both the listener and the client to enable packed Cap'n Proto messages. The default is unpacked.

On TCP, TLS or Unix sockets, set the same Zstandard option on both peers. Use `zstd: true` for stateless compression with word prediction on large messages. Use `zstd_stream: true` for streaming compression with a 64 KiB window in each direction. Select only one mode. Leave packing off. WebSocket supports neither mode. Avoid streaming compression when secrets and untrusted input share a connection. See [framing and limits](../../spec/surfaces/capnp.md#zstandard-framing).

To negotiate [stateless binary Cap'n Proto payloads](../../spec/surfaces/http.md#binary-capn-proto-payloads) (`Content-Type` / `Accept: application/capnp`) over HTTP/1.1 or HTTP/2 on `POST {base}/capabilities/{id}`, set `HttpOptions.capnp_bindings` (and optional `capnp_limits`) on `HttpSurface` and chain `.capnp_bindings(bindings)` (and optional `.capnp_limits(limits)`) on `HttpClient` (with the `capnp` Cargo feature). Both full RPC bindings and `--messages-only` bindings parsed with `Bindings::parse` work. Without the `capnp` feature or without bindings, `HttpSurface` rejects `application/capnp` cleanly with `415` or `406`.

## Attachments

Capabilities exchange large binary data out of band with opaque string handles whose schema has `"format": "acidcat-attachment"` ([spec](../../spec/extensions/attachments.md)).

- **Pluggable store.** Implement the streaming `AttachmentStore` trait (`put`, `get`, `head`, `delete`) over `AttachmentStream` (`Pin<Box<dyn Stream<Item = Result<Bytes, AttachmentError>> + Send>>`) to stream bytes directly to object storage without buffering full binaries in RAM. `MemoryAttachmentStore::new()` provides an in-memory default. Both work on native Tokio and `wasm32-unknown-unknown` (`default-features = false`).
- **Sessions and handlers.** Open a session with `Session::with_attachments` or `Session::with_attachments_options`. Inside `run`, `call.attachments()` gives `get`, `head`, `put` (retained by default), `keep`, and `release`. Unretained handles are released when the session closes.
- **HTTP.** Set `HttpOptions::attachments = Some(HttpAttachments::new(store))` (with optional `.maximum_bytes(...)` and `.owner(...)`) to serve `POST {base}/attachments`, `GET`/`HEAD {base}/attachments/{handle}`, and `DELETE {base}/attachments/{handle}`. `HttpClient::attachments()` streams uploads and downloads.
- **CLI.** Attachment flags display `<file>`, stream a local path or raw binary standard input (`-`) into the session or forwarded HTTP server, and exit with code 3 when a file is unreadable.
- **MCP.** Set `McpOptions::attachments` or `McpStdioOptions::attachments = Some(McpAttachments::new(store))` to serve `attachment://<handle>` through `resources/read`.

## Cargo features and WebAssembly

`acid-cat-core` enables `native` and `capnp` by default.

- **`capnp`** enables the Cap'n Proto client and server. It requires `native`.
- **`native`**: Enables the native Tokio runtime (`net`, `rt-multi-thread`, `signal`, `io-std`, `time`), the `hyper` server (`remote::serve`, `remote::serve_tls`, `remote::serve_listener`, `remote::serve_tcp_listener`, `remote::serve_unix`, `remote::serve_until_cancelled`), `http::HttpClient`, HTTP/1.1 WebSocket upgrades in `HttpSurface`, the `mcp` and `cli` modules, and `Session::availability_changes`.
- **`default-features = false`**: Builds without native networking, TLS, signals, or Tokio multi-thread tasks, including for `wasm32-unknown-unknown`:

```toml
acid-cat-core = { version = "0.18", default-features = false }
```

With `default-features = false`, the crate exposes `App`, `Application`, `Session` (`invoke`, `subscribe`, `open_subscription`, `availability`, `state`, `state_value`, `observe`, `close`), `Provider`, `lazy_provider`, `lazy_provider_with`, `FilterOp`, `Skill`, generated declarations from `acid-cat generate rust`, transport-agnostic `http::HttpSurface` (JSON capabilities, capability state snapshots, SSE capability stream and SSE events) with `remote::Handler`, `remote::Refusal`, `remote::request_body` and `remote::sse_message`, and transport-agnostic WebSocket event framing in `http::ws` (`SUBPROTOCOL`, `ACK`, `PING`, `PONG`, `close_codes`, `REFUSAL_CODE_OFFSET`, `CLOSE_REASON_MAX_BYTES`, `is_ws_upgrade`, `selected_subprotocol`, `is_protected_header`, `merge_init_headers`, `parse_client_message`, `parse_server_message`, `SubscribeRequest::subscribe_options`, `subscribed_frame`, `next_frame`, `complete_frame`, `error_frame`, `close_reason`). On `wasm32-unknown-unknown`, `uuid` and `js-sys` generate random event ids and UTC timestamps automatically.

## Tests

`moon run core-rust:test` runs the tests. It needs `pnpm install` at the repository root, and `openssl`. The tests run `acid-cat conform` against the fixture through every protocol surface, including poll and webhook delivery, the skills of the MCP surface, and a command line that forwards each capability and event to a server. `moon run core-rust:wasm` checks the `wasm32-unknown-unknown` build and runs the portable tests with `--no-default-features`.

The heartbeats, poll leases and webhook timers (lifetimes, retries and the wait for each answer) use the clock of Tokio. A test pauses it with `#[tokio::test(start_paused = true)]` and moves it with `tokio::time::advance`, or lets Tokio move it to the next timer when every task waits.
