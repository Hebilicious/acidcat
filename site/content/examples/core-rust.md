---
title: The air conditioner on the Rust core
description: The air conditioner on acid-cat-core, with generated declarations, as one Rust program whose commands all come from the catalog, with a server and an MCP server through stdio.
sidebar:
  order: 4
  label: Rust core
tableOfContents: false
---

<FileLink file="core-rust/src/main.rs" /> adds the handlers to the declarations of <FileLink file="core-rust/src/catalog.generated.rs" />, which `acid-cat generate --core rust` writes from the catalog, and serves the application as one program. Its tests open the `app` target through the Rust surface.

Run it from `examples/aircon`. `cargo run` builds the program first:

<ExampleBlock section="The command line" match="core-rust/" />

Try `status --view power` for a JSON boolean and `report --json` for the report as a JSON string. With no flags, `report` writes the [preferred text view](/docs/concepts/surfaces/#output-views).

Build the program once with `cargo build --manifest-path core-rust/Cargo.toml`. Then serve the unit with `aircon serve`, and control it from another process:

<ExampleBlock section="Serve the unit" match="8082" />

Add `--capnp 0` to `serve` to use [Cap'n Proto](/spec/surfaces/capnp/) alongside HTTP. Connect in Gate mode to the loopback address on the second line of standard error.

Give `aircon mcp` to an MCP client, with the root of the repository as its working directory:

<ExampleBlock section="MCP server through stdio" match="core-rust/" />

The MCP server also serves the [skill](/spec/surfaces/mcp/#skills) `aircon`, which the `mcp` target names in `options.mcp.skills`. Its files are in `examples/aircon/mcp-skills/aircon/`.

<CodeExplorer open="core-rust/src/main.rs" />

See [Serve with the Rust core](/docs/guides/serve-with-core-rust/).

The Cap'n Proto tests also use the generated `ApiService` through Gate. Call `Bindings::parse(text, "api")`. Set `bindings: Some(bindings)` and `mode: CapnpMode::Gate` in the server and dial options.

The TCP tests select the same mode on the listener and client. They use `zstd: true` for stateless Zstandard and `zstd_stream: true` for streaming Zstandard. The command uses unpacked framing by default.

## HTTP client credential refresh

The HTTP example test calls `aircon.schedule.set` without a token. Its `onUnauthorized` hook checks the capability id and supplies the test credentials through dynamic headers. The client sees 401 and then 200 for the same schedule.

## Scopes and guards

With `AIRCON_ADMIN_TOKEN` set, the `admin` scope protects `aircon.schedule.set` and `aircon.status.changed`. The power tool stays visible. Its guard checks the caller on each call and the handler limits power changes.
