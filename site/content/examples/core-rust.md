---
title: The air conditioner on the Rust core
description: The air conditioner on acid-cat-core, with generated declarations, as one Rust program with the subcommands cli, mcp-stdio and serve.
sidebar:
  order: 4
  label: Rust core
tableOfContents: false
---

<FileLink file="core-rust/src/main.rs" /> adds the handlers to the declarations of <FileLink file="core-rust/src/catalog.generated.rs" />, which `acid-cat generate --core rust` writes from the catalog, and serves the application as one program. Its tests open the `app` target through the Rust surface.

Run it from `examples/aircon`. `cargo run` builds the program first:

<ExampleBlock section="The command line" match="core-rust/" />

Build the program once with `cargo build --manifest-path core-rust/Cargo.toml`. Then serve the command line to another process, and send a call to it:

<ExampleBlock section="Control a unit in another process" match="8082" />

Give this command to an MCP client, with the root of the repository as its working directory:

<ExampleBlock section="MCP server through stdio" match="core-rust/" />

<CodeExplorer open="core-rust/src/main.rs" />

See [Serve with the Rust core](/docs/guides/serve-with-core-rust/).
