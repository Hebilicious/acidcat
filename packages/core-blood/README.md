# `acidcat.core` (Blood)

Pure-Blood core runtime for AcidCat (`packages/core-blood`).

Implements the AcidCat session lifecycle, schema validation, access evaluation, observable availability and state watches, bounded event subscriptions, attachment storage, MCP Skills, language surface, command-line surface, HTTP surface (JSON, SSE, WebSockets, attachments, CORS, request context, graceful shutdown), HTTP client (TCP and Unix domain sockets, dynamic headers, response inspection, 401 credential refresh, SSE streaming), HTTP forwarding, and MCP surface over HTTP and stdio (MCP `2026-07-28`, `2025-11-25` `initialize` handshake, push `events/stream`, poll `events/poll` leases, HTTPS webhooks over `tls`/`tls.io` with `v1,` HMAC-SHA256 and `v1a,` Ed25519 signatures, OAuth protected-resource discovery, MCP Skills, `attachment://` resources, and Server Card) on top of `acidcat.catalog`, `acidcat.jsonschema`, and `acidcat.capnp`.

## Package layout

- `packages/core-blood/src/` — core runtime (`App`, `Session`, `AppBackend`, `Outcome`, `AvailabilityWatch`, `StateWatch`, `Occurrences`, `AttachmentStore`, `Skill`, `Access`, `CliOptions`, `run_cli_process`, `HttpRoute`, `HttpSurfaceOptions`, `HttpRequestContext`, `HttpClient`, `HttpClientHooks`, `HttpProviderBackend`, `McpSurface`, `McpHttpOptions`, `McpStdioOptions`, `run_mcp_stdio`, generated model facts, and model-case tests).
- `packages/core-blood/fixture/` — conformance fixture (`acidcat.core.fixture`) verified against `acid-cat check --strict`, `acid-cat conform`, and `core-suite`.

## Commands

```sh
moon run core-blood:test
blood --db .blood test acidcat.core
blood --db .blood/lint lint acidcat.core acidcat.core.fixture
```
