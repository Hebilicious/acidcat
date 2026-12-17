---
title: The air conditioner on the Effect core
description: The air conditioner on @acid-cat/core-effect, written in Effect, with generated declarations. One program whose commands all come from the catalog, with a server and an MCP server through stdio, and a web page.
sidebar:
  order: 3
  label: Effect core
tableOfContents: false
---

<FileLink file="core-effect/aircon.ts" /> adds the handlers to the declarations of <FileLink file="core-effect/catalog.generated.ts" />, which `acid-cat generate --core effect` writes from the catalog as Effect schemas. Capabilities are Effect programs, and the unit is a service. <FileLink file="core-effect/output.ts" /> formats the human output of the command line.

Run it from `examples/aircon`:

<ExampleBlock section="The command line" match="core-effect/" />

Try `status --view power` for a JSON boolean and `report --json` for the report as a JSON string. With no flags, `report` writes the [preferred text view](/docs/concepts/surfaces/#output-views).

Serve the unit with `aircon serve`, and control it from another process:

<ExampleBlock section="Serve the unit" match="8081" />

Add `--capnp 0` to `serve` to use [Cap'n Proto](/spec/surfaces/capnp/) alongside HTTP. Connect in Gate mode to the loopback address on the second line of standard error.

Give `aircon mcp` to an MCP client, with the root of the repository as its working directory:

<ExampleBlock section="MCP server through stdio" match="core-effect/" />

The MCP server also serves the [skill](/spec/surfaces/mcp/#skills) `aircon`, which the `mcp` target names in `options.mcp.skills`. Its files are in `examples/aircon/mcp-skills/aircon/`.

<CodeExplorer open="core-effect/aircon.ts" />

See [Serve with the Effect core](/docs/guides/serve-with-core-effect/).

The Cap'n Proto tests also use the generated `ApiService` through Gate. Import the generated JSON and pass `{ bindings, mode: "gate", target: "api" }` to the server and client.

The TCP tests select the same mode on the listener and client. They use `zstd: true` for stateless Zstandard and `zstdStream: true` for streaming Zstandard. The command uses unpacked framing by default.

## HTTP client credential refresh

The HTTP example test calls `aircon.schedule.set` without a token. Its `onUnauthorized` hook checks the capability id and supplies the test credentials through dynamic headers. The client sees 401 and then 200 for the same schedule.

## Scopes and guards

With `AIRCON_ADMIN_TOKEN` set, the `admin` scope protects `aircon.schedule.set` and `aircon.status.changed`. The power tool stays visible. Its guard checks the caller on each call and the handler limits power changes.
