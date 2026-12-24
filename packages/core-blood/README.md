# acidcat.core

The AcidCat core for Blood (`packages/core-blood`). Build an application from an `acidcat.catalog.Catalog` or generated declarations from `acid-cat generate blood`, and serve the [Blood surface](../../spec/surfaces/blood.md), the [MCP surface](../../spec/surfaces/mcp.md) (HTTP and stdio, with push, poll, webhook delivery, skills, headers, OAuth discovery and Server Card), the [HTTP surface](../../spec/surfaces/http.md) (JSON, stateless binary `application/capnp` capability payloads, server-sent events, multiplexed WebSockets, attachments and CORS), the [Cap'n Proto surface](../../spec/surfaces/capnp.md) (Layer 1 RPC, Layer 2 typed bindings, TLS 1.3 ALPN multiplexing, Unix sockets, WebSockets and Zstandard framing) and the [CLI surface](../../spec/surfaces/cli.md).

`acidcat.core` has no WebMCP surface, because WebMCP runs in a web page.

## Status and caveats

`acidcat.core` targets Blood `0.0.21`, which is pre-alpha:

- **Unaudited cryptography and TLS.** `std.crypto` and the Blood `tls` / `tls.io` packages have not undergone an independent security audit. Terminate production TLS at a vetted proxy or load balancer in front of `acidcat.core`.
- **Uncatchable runtime traps.** Blood `0.0.21` does not catch runtime traps (such as integer overflow or out-of-bounds panics) inside a handler. Handlers report defects explicitly with `HandlerOutcome.Defect { message }`, which the session reports to `AppBackend.on_defect` and converts into `CallFailureKind.Internal`.

## Install

Add `acidcat.core` to `package.blood` from Git:

```blood
Package {
    name: "home"
    deps: [
        Dep {
            name: "acidcat.core"
            source: .Git {
                url: "https://github.com/Hebilicious/acidcat.git"
                tag: "packages/core-blood/v0.1.0"
                path: "packages/core-blood"
            }
        }
    ]
}
```

Requires Blood `0.0.21`.

## Example

```blood
namespace home

pub fn main() -> u8 {
    provide { std.sys.Host, std.tasks.PoolTasks } {
        let cat = acidcat.catalog.Catalog.new(.Some("Air conditioner"), .None)
        cat.target("cli", acidcat.catalog.Target { surfaces: ["cli"] })
        cat.capability("aircon.power.set", acidcat.catalog.Capability {
            description: "Turn the unit on or off.",
            audience: ["cli"],
            input: .Some(acidcat.catalog.json_object([
                ("type", acidcat.catalog.json_str("object")),
                ("required", acidcat.catalog.json_strings(["on"])),
                ("properties", acidcat.catalog.json_object([
                    ("on", acidcat.catalog.json_object([("type", acidcat.catalog.json_str("boolean"))])),
                ])),
            ])),
            destructive: .Some(true),
            idempotent: .Some(true),
        })
        let .Ok(app) = acidcat.core.App.from_catalog(cat, acidcat.core.AppBuildOptions {}) else {
            return 1u8
        }
        let code = provide { HomeBackend } {
            acidcat.core.run_cli_process(app, acidcat.core.CliOptions { name: "home", version: "0.1.0" }, [])
        }
        code.to_u8()
    }
}
```

## Application and options

`App.from_catalog(cat, opts)` and `App.from_json(json, opts)` compile every JSON Schema in the catalog once using [`jsonschema`](https://github.com/Hebilicious/jsonschema-blood).

`AppBuildOptions` configures build-time behavior:

- `finish_after_cancel: Vec<str>`: capability ids whose handlers finish cleanly after cancellation instead of ending immediately with `CallFailureKind.Cancelled`.
- `capability_order: Vec<str>`: explicit ordering of capability ids returned by `App.target_capability_ids`, `Session.capability_ids`, `GET /capabilities`, `tools/list`, and `listCatalog`. Any remaining capabilities follow in sorted id order.

`App.render_catalog()` writes the catalog in canonical form.

## `AppBackend` and linear sessions

Handlers, availability sources, state sources, scope resolvers, guards, and forwarding run through the `AppBackend` shareable service. Provide a `layer` for `AppBackend` when opening a `Session` or starting any surface.

- `Session.open(app, target, opts)` opens a session with an in-memory `AttachmentStore`; `Session.open_with_store(app, target, move store, opts)` uses a shared `AttachmentStore`.
- `Session`, `CancelToken`, `CallCancel`, `AvailabilityWatch`, `AvailabilitySubscription`, `StateWatch`, `StateSubscription`, `Occurrences`, `OccurrenceEmitter`, `AttachmentStore` and `SessionAttachments` are shareable `linear struct` handles: share them with `.share()` and release each handle with `.release()`. `AvailabilityWatcher`, `CapabilityWatcher` and `SubscriptionRunner` are single-owner `linear struct` values released with `.release()`. `OpenedSubscription` is a single-owner `linear struct` consumed with `.into_parts()` or released with `.release()`.
- `Session.invoke(cancel, id, input)` validates `input` and returns `Outcome.Value { value, negative }`, `Outcome.Failure { error }`, or `Outcome.CallFailure { failure }`.
- `Session.subscribe(cancel, id, input, options)` starts an event subscription and returns `Result<OpenedSubscription, CallFailure>`. Call `Session.run_subscription` when `OpenedSubscription` carries a `SubscriptionRunner`.

See [spec/surfaces/blood.md](../../spec/surfaces/blood.md) for the complete Blood surface contract.

## Generate from a catalog file

Generate Blood types, JSON codecs, id constants, and `build_catalog()` / `build_app(opts)` from a catalog file:

```sh
acid-cat generate blood acidcatgen/aircon.acidcat.json \
  --out core-blood/acidcatgen/catalog.blood \
  --namespace aircon.core.acidcatgen
```

Run the same command with `--check` in CI. See [`examples/aircon/core-blood`](../../examples/aircon/core-blood).

## Surfaces

### Command line

- `run_cli_process(app, opts, args)` and `run_cli_process_formatted(app, opts, args)` run the CLI surface with signal handling (`SIGINT`), `CliOptions` (`name`, `version`, `output`, `interrupt_grace_ms`), aliases, flag sets, output views, document outputs, pages, `--where` filters, standard input `-`, and attachment file flags.
- `run_cli` and `run_cli_formatted` run against an injected `CliIo` service for tests.

### HTTP and HTTP client

- `HttpRoute.surface(prefix, app, opts, store_opt)` mounts the HTTP surface (JSON capabilities, stateless binary `application/capnp` payloads via `HttpSurfaceOptions.capnp_bindings`, `GET /capabilities/{id}/state`, `GET /capabilities/stream`, SSE and WebSocket events, attachments, CORS, and `HttpRequestContext` per-request auth/context and `on_response` header decoration).
- `serve_http_until_cancelled(listen, routes, cancel, on_listen)` serves `HttpRouteTable` over TCP or a Unix domain socket until `cancel` fires, completing open subscriptions and finishing accepted calls.
- `HttpClient.new(base)` connects to an HTTP surface with `.with_header(name, value)`, `.with_unix_socket(path)`, `.with_client_id(id)`, and `.with_capnp_bindings(bindings)` (for stateless binary `application/capnp` capability payloads over HTTP). Provide an `HttpClientHooks` layer for `dynamic_headers`, `on_unauthorized` 401 credential refresh, and `on_response` inspection, or provide `NoopClientHooks`.
- `new_http_provider_state(client)` and `HttpProviderBackend` forward capabilities, events, and attachments to a remote HTTP surface.

### MCP (HTTP and stdio)

- `McpSurface.new(...)` and `HttpRoute.mcp(prefix, surface)` serve MCP `2026-07-28` and the `2025-11-25` `initialize` handshake over HTTP with push `events/stream`, poll `events/poll` leases, HTTPS webhooks (`v1,` HMAC-SHA256 and `v1a,` Ed25519 signatures), OAuth protected-resource discovery, MCP Skills, `attachment://` resources, and Server Card.
- `run_mcp_stdio(app, options, skills, store_opt)` serves MCP over standard input and output until EOF.
- `run_mcp_stdio_until_cancelled(app, options, skills, store_opt, external_stop)` also stops cleanly when `external_stop: CancelToken` is cancelled (for CLI capabilities such as `aircon mcp` that declare `finish_after_cancel`).

### Cap'n Proto

- `CapnpBindings.parse(json_text, target)` loads bindings from `acid-cat generate capnp --bindings` for both Layer 2 Cap'n Proto RPC and stateless HTTP `application/capnp` payloads.
- `serve_capnp_until_cancelled` serves Cap'n Proto RPC over TCP, TLS 1.3 (ALPN `acidcat-capnp`), Unix domain sockets, or WebSocket binary framing (`acidcat.capnp.v1`) with unpacked, packed, stateless Zstandard, or streaming Zstandard framing via [`capnp`](https://github.com/Hebilicious/capnp-blood).
- `serve_tls_alpn_until_cancelled` multiplexes Cap'n Proto (`acidcat-capnp`) and HTTP (`http/1.1`) on one TLS 1.3 port.
- `CapnpClient.dial(opts)` dials direct or Gate-authenticated Cap'n Proto endpoints with Layer 1 and Layer 2 typed calls, cancellable `start_call`/`wait_call`/`cancel_call`, batched typed occurrences (1..128), capability watches, and streaming attachments.

## Package layout

- `packages/core-blood/src/` — core runtime (`app.blood`, `outcome.blood`, `occurrences.blood`, `sync.blood`, `access.blood`, `attachments.blood`, `forward.blood`, `skill.blood`, `cli/`, `http/`, `mcp/`, `capnp/`, generated model facts, and unit/model-case tests).
- `packages/core-blood/fixture/` — conformance fixture (`acidcat.core.fixture`) verified against `acid-cat check --strict`, `acid-cat conform`, and `core-suite`.

## Commands

```sh
moon run core-blood:test
blood --db .blood test acidcat.core
blood --db .blood/lint lint acidcat.core acidcat.core.fixture
```
