---
title: Serve with the Blood core
description: Write capabilities and events in Blood with acidcat.core, and serve them through the Blood, MCP, HTTP, Cap'n Proto and CLI surfaces.
sidebar:
  order: 26
  label: Blood core
---

`acidcat.core` (`packages/core-blood`) is the core for Blood. It serves capabilities and events through the Blood, MCP, HTTP, Cap'n Proto and CLI surfaces, and passes every `acid-cat conform` check for these surfaces. Build the catalog with `acidcat.catalog` or generate declarations from a catalog file with `acid-cat generate blood`.

::: caution Pre-alpha on Blood 0.0.21
`acidcat.core` targets Blood `0.0.21`, which is pre-alpha. `std.crypto` and the Blood `tls` / `tls.io` packages have not had an independent security audit, so terminate production TLS at a vetted proxy or load balancer. Blood `0.0.21` also does not catch runtime traps inside a handler; report handler defects explicitly with `HandlerOutcome.Defect`.
:::

```blood title="package.blood"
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

`acidcat.core` has no WebMCP surface, because WebMCP runs in a web page. Blood code in the same process opens a linear `Session` with `Session.open(app, target, opts)` and provides an `AppBackend` shareable service layer.

## HTTP client credential refresh

Provide an `HttpClientHooks` layer around `HttpClient` calls. Implement `dynamic_headers(client_id)` to attach current headers, `on_unauthorized(client_id, capability_id)` to refresh credentials after a 401 and return `true` to retry once, and `on_response(client_id, status, headers)` to inspect response headers. Return `false` for sign-in and renewal calls. For clients that need no hooks, provide `NoopClientHooks`.

## Browser credentials

Set `cors: CorsOptions { credentials: true, expose_headers: ["X-Request-Id"] }` with `allowed_origins` on `HttpSurfaceOptions` or `McpHttpOptions`. Allow only trusted origins. Enable credentials for browser requests that use cookies. Set the exposed header names to the ones the page reads. If you omit the list, the server exposes the standard AcidCat headers with credentials and `*` without them.

## OAuth discovery

Set `oauth: .Some(McpOAuthOptions { resource, authorization_servers })` on `McpHttpOptions`. Give the public HTTPS resource URL and the HTTPS issuer URLs. Route `/.well-known/oauth-protected-resource` and that path followed by the resource path to the same MCP handler. Check credentials in `HttpRequestContext`. The handler serves public metadata and adds a Bearer challenge to 401 responses. It gets scopes from catalog access.

## Scopes and guards

Implement `resolve_scope(backend_id, scope)` and `run_guards(backend_id, id)` on your `AppBackend` layer. Return `.None` to allow or `.Some(CallFailure)` to deny.

The session resolves a scope on first use and keeps the result until the session closes. A denied capability is unavailable and absent from MCP tool lists. Return `CallFailureKind.Unauthenticated` for missing credentials (HTTP 401) and `CallFailureKind.Forbidden` for insufficient permission (HTTP 403). Guards run in order on every call or subscription. A call failure stops the chain before the handler runs.

## A complete example

This program builds a catalog with `acidcat.catalog`, compiles it with `App.from_catalog`, provides an `AppBackend` layer, and serves the `cli` target:

```blood title="main.blood"
namespace home

layer HomeBackend: acidcat.core.AppBackend {
    fn invoke(
        _backend_id: u64,
        _target: str,
        id: str,
        input: std.json.Value,
        _attachments: acidcat.core.SessionAttachments,
        _cancel: acidcat.core.CallCancel,
    ) -> acidcat.core.HandlerOutcome {
        if id == "aircon.temperature.set" {
            let celsius = acidcat.core.json_get_f64(input, "celsius") ?? 0.0
            if celsius > 30.0 {
                return acidcat.core.HandlerOutcome.failure(
                    acidcat.core.json_object([("_tag", acidcat.core.json_str("Offline"))]),
                )
            }
            return acidcat.core.HandlerOutcome.value(acidcat.core.json_null())
        }
        acidcat.core.HandlerOutcome.call_failure(
            acidcat.core.CallFailure.new(acidcat.core.CallFailureKind.UnknownCapability, "Unknown capability."),
        )
    }
    fn start_subscription(_b: u64, _c: acidcat.core.SubContext, _id: str, _in: std.json.Value, _e: acidcat.core.OccurrenceEmitter, _x: acidcat.core.CallCancel) -> acidcat.core.SubscribeStart {
        acidcat.core.SubscribeStart.Refused {
            failure: acidcat.core.CallFailure.new(acidcat.core.CallFailureKind.UnknownCapability, "No events."),
        }
    }
    fn run_subscription(_b: u64, _c: acidcat.core.SubContext, _id: str, _in: std.json.Value, _e: acidcat.core.OccurrenceEmitter, _x: acidcat.core.CallCancel) {}
    fn availability(_b: u64, _id: str) -> Option<acidcat.core.AvailabilitySubscription> { .None }
    fn state(_b: u64, _id: str) -> Option<acidcat.core.StateSubscription> { .None }
    fn resolve_scope(_b: u64, _scope: str) -> Option<acidcat.core.CallFailure> { .None }
    fn run_guards(_b: u64, _id: str) -> Option<acidcat.core.CallFailure> { .None }
    fn on_defect(_b: u64, _id: str, _msg: str) {}
    fn is_forwarded(_b: u64, _id: str) -> bool { false }
    fn forwarded_capabilities(_b: u64, _c: acidcat.core.CancelToken) -> Result<Vec<acidcat.core.CapabilityAvailability>, acidcat.core.CallFailure> { .Ok([]) }
    fn forwarded_invoke(_b: u64, _c: acidcat.core.CancelToken, _id: str, _in: std.json.Value) -> acidcat.core.Outcome {
        acidcat.core.Outcome.call_failure(acidcat.core.CallFailure.new(acidcat.core.CallFailureKind.Internal, "Not forwarded."))
    }
    fn forwarded_attachment_store(_b: u64, _id: str) -> Option<acidcat.core.AttachmentStore> { .None }
    fn forwarded_attachment_put(_b: u64, _id: str, _in: acidcat.core.AttachmentPutInput) -> Option<Result<acidcat.core.AttachmentMeta, acidcat.core.AttachmentError>> { .None }
}

pub fn main() -> u8 {
    provide { std.sys.Host, std.tasks.PoolTasks } {
        let cat = acidcat.catalog.Catalog.new(.Some("Living-room air conditioner"), .None)
        cat.target("cli", acidcat.catalog.Target { surfaces: ["cli"] })
        let offline = cat.def_type("Offline", acidcat.catalog.json_object([("type", acidcat.catalog.json_str("object"))]))
        cat.capability("aircon.temperature.set", acidcat.catalog.Capability {
            description: "Set the target temperature in degrees Celsius.",
            audience: ["cli"],
            input: .Some(acidcat.catalog.json_object([
                ("type", acidcat.catalog.json_str("object")),
                ("required", acidcat.catalog.json_strings(["celsius"])),
                ("properties", acidcat.catalog.json_object([
                    ("celsius", acidcat.catalog.json_object([
                        ("type", acidcat.catalog.json_str("number")),
                        ("minimum", acidcat.catalog.json_int(16i64)),
                        ("maximum", acidcat.catalog.json_int(31i64)),
                    ])),
                ])),
            ])),
            failures: acidcat.catalog.schema_map([("Offline", offline)]),
        })
        let .Ok(app) = acidcat.core.App.from_catalog(cat, acidcat.core.AppBuildOptions {}) else { return 1u8 }
        let code = provide { HomeBackend } {
            acidcat.core.run_cli_process(app, acidcat.core.CliOptions { name: "home", version: "1.0.0" }, [])
        }
        code.to_u8()
    }
}
```

## Application options and linear handles

`App.from_catalog(cat, opts)` and `App.from_json(json, opts)` compile every schema once with [`jsonschema`](https://github.com/Hebilicious/jsonschema-blood). `AppBuildOptions` configures:

| Field | Use |
| --- | --- |
| `finish_after_cancel` | Capability ids whose handlers run to completion after cancellation and return their own outcome |
| `capability_order` | Explicit order of capability ids in `Session.capability_ids`, `GET /capabilities`, `tools/list` and `listCatalog` (remaining ids follow in sorted order) |

`Session`, `CancelToken`, `CallCancel`, `AvailabilityWatch`, `StateWatch`, `Occurrences`, `OccurrenceEmitter` and `AttachmentStore` are `linear struct` handles. Share a handle with `.share()` and free each handle with `.release()`.

`AppBackend.invoke` returns `HandlerOutcome.value(val)`, `HandlerOutcome.negative_value(report)`, `HandlerOutcome.failure(err)`, `HandlerOutcome.call_failure(cf)` or `HandlerOutcome.defect(message)`. `Session.invoke` validates inputs and outputs against the compiled schemas and turns defects into `CallFailureKind.Internal`.

## Events

`AppBackend.start_subscription` returns `SubscribeStart.Ready` (if occurrences are pushed immediately or from a background task), `SubscribeStart.NeedsRunner` (so the caller invokes `Session.run_subscription` on a task), or `SubscribeStart.Refused { failure }`. Inside the subscription runner, validate payloads with `build_occurrence`, deliver each item with `emitter.push(occ)`, and finish with `emitter.end_complete()` or `emitter.end_failure(cf)`.

## The application and its catalog

`app.render_catalog()` returns the catalog in canonical form. Compare it byte for byte against the committed catalog file in a test:

```blood title="aircon_tests.blood"
test "generated catalog matches aircon.acidcat.json byte for byte" {
    provide { std.sys.Host } {
        let want = try {
            std.sys.Fs.read_text("examples/aircon/acidcatgen/aircon.acidcat.json")?
        } catch {
            std.sys.IoError { .. } | std.Malformed { .. } => { assert(false); "" },
        }
        let .Ok(app) = aircon_app() else { assert(false); return }
        assert(app.render_catalog() == want)
    }
}
```

When the catalog file has another owner, such as a Pkl module, generate the declarations from the file:

```sh
acid-cat generate blood acidcatgen/aircon.acidcat.json \
  --out core-blood/acidcatgen/catalog.blood \
  --namespace aircon.core.acidcatgen
```

The generated file holds Blood structs, string enums, filter enums (`FilterOp`), failure enums, `to_json` / `from_json` codecs, capability/event/scope constants, `build_catalog()`, `build_app(opts)` and `catalog_json()`.

## Serve each surface

| Surface | Function |
| --- | --- |
| MCP through HTTP | `McpSurface.new(...)` mounted with `HttpRoute.mcp(prefix, surface)` |
| MCP through stdio | `run_mcp_stdio(app, opts, skills, store)` or `run_mcp_stdio_until_cancelled(app, opts, skills, store, external_stop)` |
| HTTP | `HttpRoute.surface(prefix, app, opts, store)` served with `serve_http_until_cancelled` |
| Cap'n Proto | `serve_capnp_until_cancelled` or `serve_tls_alpn_until_cancelled`, dialed with `CapnpClient.dial` |
| CLI | `run_cli_process` / `run_cli_process_formatted` (and `run_cli` / `run_cli_formatted` for tests) |

Set `text_only: true` on `McpHttpOptions` or `McpStdioOptions` to serve tools as [text only](/spec/surfaces/mcp/#tools). Pass skills read with `Skill.read_dir(name, dir)` or built with `Skill.new(name)` to `McpSurface.new` and `run_mcp_stdio_until_cancelled`.

Set `HttpSurfaceOptions.capnp_bindings` and `HttpClient.with_capnp_bindings(bindings)` (parsed with `CapnpBindings.parse(json_text, target)`) to negotiate [stateless binary Cap'n Proto payloads](/spec/surfaces/http/#binary-capn-proto-payloads) (`application/capnp`) on `POST {base}/capabilities/{id}`.

For Cap'n Proto RPC, pass `CapnpBindings.parse(text, "api")` to `CapnpServerOptions` and `CapnpDialOptions` for Layer 2 typed RPC calls, 1..128 batched [compact typed occurrences](/spec/surfaces/capnp/#typed-occurrences), and single-RPC invokes. Select `acidcat.capnp.FramingMode.Zstd` or `acidcat.capnp.FramingMode.ZstdStream` on TCP, TLS or Unix sockets. Use `serve_tls_alpn_until_cancelled` to multiplex `acidcat-capnp` and `http/1.1` on one TLS 1.3 port.

## Forwarding and the command line

To forward capabilities, events and attachments to a remote HTTP surface, build an `HttpClient.new(url)` (with `.with_unix_socket(path)` when using a Unix domain socket), wrap it with `new_http_provider_state(client)`, and delegate forwarded ids from `AppBackend` (`is_forwarded`, `forwarded_capabilities`, `forwarded_invoke`, `forwarded_attachment_put`).

Run the air conditioner on the Blood core from the repository root:

```sh
blood --db .blood build aircon.core.main -o examples/aircon/core-blood/.out/aircon
examples/aircon/core-blood/.out/aircon aircon fan set --speed high
examples/aircon/core-blood/.out/aircon --off
```

## Read more

- The full [`core-blood` README](https://github.com/Hebilicious/acidcat/blob/main/packages/core-blood/README.md).
- The [Blood surface specification](/spec/surfaces/blood/).
- [The air conditioner on the Blood core](/examples/core-blood/), in a code explorer.
