---
title: The air conditioner on the Blood core
description: The air conditioner on acidcat.core, with generated declarations, as one Blood program whose commands all come from the catalog, with a server and an MCP server through stdio.
sidebar:
  order: 6
  label: Blood core
tableOfContents: false
---

<FileLink file="core-blood/src/main.blood" /> and <FileLink file="core-blood/src/unit.blood" /> provide the `AppBackend` layer for the declarations in <FileLink file="core-blood/acidcatgen/catalog.blood" />, which `acid-cat generate blood` writes from the catalog, and serve the application as one Blood program. Its tests in <FileLink file="core-blood/src/aircon_tests.blood" /> open the `app` target through the Blood surface.

Build the program once from the repository root with `blood --db .blood build aircon.core.main -o examples/aircon/core-blood/.out/aircon`, then run it from `examples/aircon`:

<ExampleBlock section="The command line" match="core-blood/" />

Try `status --view power` for a JSON boolean and `report --json` for the report as a JSON string. With no flags, `report` writes the [preferred text view](/docs/concepts/surfaces/#output-views).

Serve the unit with `aircon serve`, and control it from another process:

<ExampleBlock section="Serve the unit" match="8084" />

Add `--capnp 0` to `serve` to use [Cap'n Proto](/spec/surfaces/capnp/) alongside HTTP. Connect in Gate mode to the loopback address on the second line of standard error.

Give `aircon mcp` to an MCP client, with the root of the repository as its working directory:

<ExampleBlock section="MCP server through stdio" match="core-blood/" />

The MCP server also serves the [skill](/spec/surfaces/mcp/#skills) `aircon`, which the `mcp` target names in `options.mcp.skills`. Its files are in `examples/aircon/mcp-skills/aircon/`.

<CodeExplorer open="core-blood/src/main.blood" />

See [Serve with the Blood core](/docs/guides/serve-with-core-blood/).

## HTTP client credential refresh

The HTTP example test calls `aircon.schedule.set` without a token. Its `HttpClientHooks` layer refreshes credentials on 401 and supplies the test credentials through `dynamic_headers`. The client sees 401 and then 200 for the same schedule.

## Scopes and guards

With `AIRCON_ADMIN_TOKEN` set, the `admin` scope protects `aircon.schedule.set` and `aircon.status.changed`. The power tool stays visible. Its guard checks the caller on each call and the handler limits power changes.
