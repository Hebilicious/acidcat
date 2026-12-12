---
title: An MCP API with Effect
description: Hand-written MCP tools with effect/ai on a session of the Effect core, with the MCP events extension, a skill and a Server Card.
sidebar:
  order: 10
  label: MCP with Effect
tableOfContents: false
---

<FileLink file="apis/mcp.ts" /> serves five tools at `/mcp`: `get_status`, `set_controls`, `list_readings` (which takes `limit`, `cursor` and the [filters](/spec/extensions/filters/) in `where`, and gives one page of readings with its `nextCursor`), `attach_diagnostics`, and `capture_diagnostics` (which share binary [attachments](/spec/extensions/attachments/) with the MCP surface). `Mcp.withEvents` from `@acid-cat/core-effect` adds the [MCP events extension](/spec/surfaces/mcp/#events) for `aircon.status.changed`, and the [skill](/spec/surfaces/mcp/#skills) `aircon` of the `mcp` target. The API also serves the MCP surface (including `attachment://` resources) at `/capabilities/mcp` and `/capabilities/mcp-legacy`, and as [text only](/spec/surfaces/mcp/#tools) at `/capabilities/mcp-text`.

When you set `adminToken`, the MCP surface at `/capabilities/mcp` reads the caller from the request context. Only the admin can read attachments that the admin created.

Run it from `examples/aircon` with the name `mcp`. It listens on `http://127.0.0.1:3000`:

<ExampleBlock section="Run an API" match="apis/main.ts" />

Follow `aircon.status.changed` through `events/stream`:

<ExampleBlock section="Run an API" match="3000/mcp" />

<CodeExplorer open="apis/mcp.ts" />

## Browser credentials

Pass `cors: { credentials: true, exposeHeaders: ["X-Request-Id"] }` with `allowedOrigins` to the API. The browser can then send cookies and read the request ID on the AcidCat surface.

## OAuth discovery

Pass `oauth: { resource: "https://aircon.example.org/capabilities/mcp", authorizationServers: ["https://auth.example.org"] }` to `mcpApi`. The example routes public metadata to the capability surface. The `admin` scope comes from the catalog.

## Access

With `AIRCON_ADMIN_TOKEN` set, the `admin` scope protects `aircon.schedule.set` and `aircon.status.changed`. The power tool stays visible. Its guard checks the caller on each call and the handler limits power changes.
