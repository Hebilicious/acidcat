# `acidcat.core` (Blood)

Pure-Blood core runtime for AcidCat (`packages/core-blood`).

Implements the AcidCat session lifecycle, schema validation, access evaluation, observable availability and state watches, bounded event subscriptions, attachment storage, MCP Skills, language surface, command-line surface, HTTP surface (JSON, stateless binary `application/capnp` capability payloads, SSE, WebSockets, attachments, CORS, request context, graceful shutdown), HTTP client (TCP and Unix domain sockets, dynamic headers, response inspection, 401 credential refresh, SSE streaming), HTTP forwarding, MCP surface over HTTP and stdio (MCP `2026-07-28`, `2025-11-25` `initialize` handshake, push `events/stream`, poll `events/poll` leases, HTTPS webhooks over `tls`/`tls.io` with `v1,` HMAC-SHA256 and `v1a,` Ed25519 signatures, OAuth protected-resource discovery, MCP Skills, `attachment://` resources, and Server Card), and Cap'n Proto surface (Layer 1 `Gate`/`Session`/`ActiveCall`/`EventSink`/`CapabilityWatchSink`/attachments, Layer 2 typed RPC bindings from `acid-cat generate capnp --bindings`, single-RPC `invoke`, 1..128 `occurrences` batching with compact typed timestamps, TCP, Unix domain sockets, TLS 1.3 with ALPN `acidcat-capnp`, single-port TLS 1.3 ALPN mux sharing `acidcat-capnp` and `http/1.1`, WebSocket binary framing with subprotocol `acidcat.capnp.v1`, packed, stateless Zstd, streaming Zstd, and the Blood `CapnpClient`) on top of `acidcat.catalog`, [`jsonschema`](https://github.com/Hebilicious/jsonschema-blood), and [`capnp`](https://github.com/Hebilicious/capnp-blood).

## Package layout

- `packages/core-blood/src/` — core runtime (`App`, `Session`, `AppBackend`, `Outcome`, `AvailabilityWatch`, `StateWatch`, `Occurrences`, `AttachmentStore`, `Skill`, `Access`, `CliOptions`, `run_cli_process`, `HttpRoute`, `HttpSurfaceOptions`, `HttpRequestContext`, `HttpClient`, `HttpClientHooks`, `HttpProviderBackend`, `McpSurface`, `McpHttpOptions`, `McpStdioOptions`, `run_mcp_stdio`, `CapnpBindings`, `CapnpServerOptions`, `CapnpAuthenticator`, `CapnpListen`, `CapnpTlsConfig`, `serve_capnp_until_cancelled`, `serve_tls_alpn_until_cancelled`, `CapnpClient`, `CapnpDialOptions`, generated model facts, and unit/model-case tests).
- `packages/core-blood/fixture/` — conformance fixture (`acidcat.core.fixture`) verified against `acid-cat check --strict`, `acid-cat conform`, and `core-suite`.

## Commands

```sh
moon run core-blood:test
blood --db .blood test acidcat.core
blood --db .blood/lint lint acidcat.core acidcat.core.fixture
```
