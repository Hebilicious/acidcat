---
title: Surfaces
description: A surface is one way for clients to reach a target, such as MCP, WebMCP, the CLI, HTTP, Cap'n Proto or a language. AcidCat serves one catalog through many surfaces.
sidebar:
  order: 15
---

AcidCat serves one catalog through many **surfaces**: MCP, WebMCP, the command line (CLI), HTTP, Cap'n Proto, and languages such as TypeScript, Rust, Go or Blood. The clients of the CLI use commands, the clients of MCP use tools, and code uses handles. A core serves each surface by the rules of the [specification](/spec/surfaces/). A new capability or a new event needs no change to a surface.

MCP, WebMCP, the CLI, HTTP and Cap'n Proto are **protocol surfaces**: any language can implement them. Each language surface maps the **programmatic surface** to its language for code in the same process.

The specification defines these surfaces:

| Name | Kind | What clients use | Events |
| --- | --- | --- | --- |
| `cli` | Protocol | A command line | `watchEvent`, with one line of JSON for each occurrence |
| `mcp` | Protocol | An MCP server through HTTP, or through standard input and output | The MCP events extension |
| `http` | Protocol | JSON through HTTP | Server-sent events and multiplexed WebSockets |
| `capnp` | Protocol | Binary Cap'n Proto RPC over TCP+TLS 1.3 (ALPN `acidcat-capnp`), Unix sockets, or WebSocket (`acidcat.capnp.v1`) | `EventSink` streaming with bounded slow-client ring buffers |
| `webmcp` | Protocol | WebMCP tools in a web page | None |
| `typescript` | Language | Handles in TypeScript and JavaScript | Async iterables |
| `rust` | Language | The functions of a session in Rust | `Occurrences`, read with `next` |
| `go` | Language | The methods of a session in Go | `*Occurrences`, read with `Next` |
| `blood` | Language | The functions of a linear `Session` with `AppBackend` in Blood | `Occurrences`, read with `next` |

## HTTP client credential refresh

Pair dynamic request headers with `onUnauthorized` in TypeScript and Effect, `OnUnauthorized` in Go, `on_unauthorized` in Rust, or `HttpClientHooks.on_unauthorized` in Blood. The hook gets the capability id after a 401. Return false for sign-in and renewal calls. Otherwise refresh the credentials and return true to retry once with the same input. The client reads the headers again. A second 401 ends the call. If concurrent calls share credentials, the hook can wait for the same renewal.

## Browser credentials

Allow only trusted origins. Enable credentials for browser requests that use cookies. Set the exposed header names to the ones the page reads. If you omit the list, the server exposes the standard AcidCat headers with credentials and `*` without them.

## OAuth discovery

Give the public HTTPS resource URL and the HTTPS issuer URLs. Route `/.well-known/oauth-protected-resource` and that path followed by the resource path to the same MCP handler. Check credentials in the request context. The handler serves public metadata and adds a Bearer challenge to 401 responses. It gets scopes from catalog access.

## CLI

The CLI surface serves the catalog of a target as a command line. Each capability is a command, and the segments of its id give the path: `aircon.power.set` becomes `aircon power set`. Each top-level property of the input is a flag (named according to `options.cli.flagCase`: `"exact"` by default, `"kebab"`, or `"any"`), for example `--celsius 22`. The target can also declare **flag sets** in `options.cli.flagSets` to flatten nested object inputs into command-line flags with grouped `--help` sections and pre-stdin validation of required children ([flag sets](/spec/surfaces/cli/#flag-sets)), and **aliases**, such as `home --on` or `home fan high`. An alias can take properties of the input as positional arguments, such as `aircon export status.json`. The output is JSON, except the value of a **document output**, a string output schema with `contentMediaType` such as a text report: the command line writes it as it is. For a **page output**, a collection in pages with a `cursor` and `nextCursor`, the command line follows the cursors and writes every item in one value; `--limit` caps the total. The input property `where` of the [filters](/spec/extensions/filters/) convention is a **filter flag**: `--where mode=cool,dry` keeps the items whose `mode` is (or, for an array field, contains) one of the values, and `--where fan!=auto` the items whose `fan` is (or contains) none of them. The value `-` reads a large value from standard input: a flag that takes JSON text, the flag of a **document input**, a string input property with `contentMediaType`, an **attachment input** (`format: "acidcat-attachment"`, which displays `<file>` and streams a local path or raw binary `-`), and the JSON input of `callCapability`. Each outcome has its own exit code: 0 for a value with no negative verdict, 1 for a failure or a [negative verdict](/spec/invocation/#verdicts), 2 for an unknown command, and 130 after an interrupt. A capability that finishes after a cancellation, such as a server, can stop cleanly after the interrupt and exit with the code of its own outcome. See the [CLI surface](/spec/surfaces/cli/).

A two-word alias such as `export report` takes precedence over the positional path of `export`. Use `export --path report` for a file named `report`. In a group without positional arguments, an unknown word has exit code 2.

A positional `-` has the same meaning as `--name=-`. A document input reads standard input. A plain string or a repeated path keeps the literal `-`.

### Generic commands

`callCapability`, `listCatalog` and `watchEvent` work for each id of the target. Not each program needs them. Set `generic` in the target's `options.cli`:

| `generic` | Result |
| --- | --- |
| Not set | The three commands work, and `--help` lists them |
| `false` | The program does not have them |
| `{ "help": false }` | They work, and `--help` does not list them |
| `{ "listCatalog": "ls", "watchEvent": false }` | One has a new name, and one is removed |

`acid-cat check` rejects a setting that leaves an event or a capability with no command. Give it an [alias](/spec/surfaces/cli/#aliases). See the [rules](/spec/surfaces/cli/#generic-commands).

### Output views

A formatter can return changed paths and the formatted text in one result. An editor needs the text with its exact line endings. A script can use the paths. Declare both views on the capability.

```json
{
  "views": {
    "source": { "select": "/text", "contentMediaType": "text/plain" },
    "paths": { "select": "/changed", "contentMediaType": "application/json" }
  }
}
```

Set `"preferredViews": {"fixture.format": ["source"]}` in the target’s `options.cli` to prefer text. The [conformance fixture](/spec/conformance/) also declares a JSON view of the text. Run its `format` alias with a tab on standard input.

```sh
printf 'a\tb\n' | fixture format -
printf 'a\tb\n' | fixture format - --view paths
printf 'a\tb\n' | fixture format - --json
```

The first command writes `a`, two spaces, `b` and one line feed. The second writes `["-"]`. The third writes the full object with `changed` and `text`.

The CLI uses the first available preference. Empty text is available. File and check reports omit `text`, so the CLI writes the full JSON report. An explicit `--view source` then fails with exit code 3. Run `fixture listCatalog` to discover the [views and preferences](/spec/surfaces/cli/#output-views). HTTP and MCP always keep the full result.

Only commands with views reserve `--view` and `--json` for view selection. If an input has either name, [pass it in the JSON object for `callCapability`](/spec/surfaces/cli/#output-views).

## MCP

The MCP surface serves the catalog of a target as a Model Context Protocol server, through HTTP or through stdio. Each available capability is a tool whose name replaces each `.` in the id with `_` (for example `aircon_power_set`), with a maximum length of 64 characters (keep ids shorter when clients add a server prefix); `tools/call` accepts only the underscore name and rejects the dotted id with `-32602`. The tool gives the hints of the capability as `readOnlyHint`, `destructiveHint` and `idempotentHint`. A failure is a tool result with `isError: true`. A negative verdict also sets `isError: true` and keeps the report in the tool result. Events use the MCP events extension with their dotted event ids (for example `aircon.status.changed`), with push, poll and webhook delivery. A target can also serve **skills**, the instructions for agents that go with its tools, through the MCP Skills extension: the catalog names them in `options.mcp.skills`, and the application gives their files. Through HTTP, configuring allowed origins enables CORS preflight (`OPTIONS`) and `Access-Control-*` headers. When attachments are enabled, `resources/read` serves `attachment://<handle>` URIs. See the [MCP surface](/spec/surfaces/mcp/).

## HTTP

The HTTP surface serves the catalog of a target through HTTP, for any HTTP client. `GET {base}/capabilities` lists the capabilities, `POST {base}/capabilities/{id}` calls one with the input as the body, `GET {base}/capabilities/{id}/state` returns the current state of a stateful capability, and `GET {base}/capabilities/stream` streams live availability and state updates as server-sent events. Capability requests and responses default to JSON (`application/json`). When the server configures generated Cap'n Proto bindings (full or `--messages-only`), `POST {base}/capabilities/{id}` also negotiates stateless binary Cap'n Proto payloads (`Content-Type: application/capnp` and/or `Accept: application/capnp`) over HTTP/1.1 or HTTP/2 without `capnp-rpc` or Gate sessions, setting `X-AcidCat-Verdict: negative` on negative verdicts and enforcing the same message, traversal and nesting limits as the Cap'n Proto surface. A result has the status 200. Each kind of call failure has its own status: 401 for `unauthenticated`, 403 for `forbidden`, 404 for `unknown-capability`, 409 for `cancelled`, 422 for `invalid-input`, 429 for `rate-limited`, 500 for `internal` and 503 for `unavailable`; when `rate-limited` or `unavailable` carries `retryAfterSeconds`, the surface also sets the `Retry-After` response header. `POST {base}/events/{id}` subscribes to an event as a stream of server-sent events, and `GET {base}/events` with `Upgrade: websocket` multiplexes subscriptions over one WebSocket connection. When attachments are enabled, `POST {base}/attachments` streams binary uploads and `GET`/`HEAD`/`DELETE {base}/attachments/{handle}` serve and release handles. Configuring allowed origins enables CORS preflight (`OPTIONS`) and `Access-Control-*` headers. See the [HTTP surface](/spec/surfaces/http/).

## Cap'n Proto

Both peers use unpacked framing by default. Enable packed framing on both peers to compress runs of zero bytes.

For repetitive data, both peers can enable [Zstandard](/spec/surfaces/capnp/#zstandard-framing) on TCP, TLS or Unix sockets. Stateless compression uses word prediction for large messages. Streaming compression keeps a 64 KiB window in each direction. Select one mode per connection. Leave compression off when untrusted input and secrets can share the compression history.

The Cap'n Proto surface serves the catalog of a target over binary Level 1 two-party Cap'n Proto RPC (`schemas/acidcat.capnp`) over TCP (TLS 1.3 with ALPN `acidcat-capnp`, which also shares one TLS 1.3 port with HTTP/2, HTTP/1.1, SSE, and WebSockets), Unix domain sockets, or WebSocket binary framing (`acidcat.capnp.v1`). Gate lists typed calls that can use one RPC with a deadline. Other cancellable calls use a 1-RTT pipelined `ActiveCall` capability (`startCall` -> `wait` and `cancel`) so `finishAfterCancel: true` delivers its final outcome cleanly. Events push occurrences into a client-supplied `EventSink` with a bounded slow-client ring buffer (`truncated: true` when occurrences drop), and attachments stream through `AttachmentWriter` and `AttachmentReader` capabilities. For typed schemas without JSON envelopes, `acid-cat generate capnp` generates a catalog-specific `.capnp` schema with a deterministic `*.capnp.lock.json` ordinal and ID lockfile; pass `--messages-only` to omit RPC `interface` blocks and emit pure wire structs and enums for `#![no_std]` and non-RPC consumers. For pure C/C++ microcontrollers that use `nanopb`, `acid-cat generate proto --nanopb` generates pure-message `proto3` schemas, deterministic `*.proto.lock.json` field-number lockfiles, and static-bounds `.options` files. See the [Cap'n Proto surface](/spec/surfaces/capnp/) and [`acid-cat generate`](/docs/reference/cli/#generate).

Add `--bindings api.bindings.json` to generate the RPC codec bindings that each core uses. Gate sessions and direct connections can use the generated service for typed calls, cancellation, state reads and events. Use the generic protocol for Gate authentication, discovery, watches and attachment transfers. The generated service can return an outcome in one RPC when the caller does not need graceful cancellation. A typed sink can receive up to 128 queued occurrences in order.

A [typed occurrence](/spec/surfaces/capnp/#typed-occurrences) takes its name from the event method. The sender writes a UTC timestamp with exactly three fractional digits as signed milliseconds. It keeps other timestamps as text. A bit marks a cursor equal to `eventId`. The client restores all three fields.

## WebMCP

The WebMCP surface registers capabilities as WebMCP tools in a web page using their dotted capability ids (for example `aircon.power.set`); the browser host handles any provider-specific naming. Agents in the browser call these tools as the signed-in user. Each tool gives the hints of its capability as `readOnlyHint`, `destructiveHint` and `idempotentHint`. A capability is registered while it is available, and removed when it becomes unavailable. Each tool registers a bundled `inputSchema` and a bundled `outputSchema` for its outcome envelope, and resolves with the JSON form of every outcome: a value, a failure, or a call failure. The surface does not serve events. A page that uses it usually also uses the TypeScript surface. See the [WebMCP surface](/spec/surfaces/webmcp/).

## Language surfaces

The [programmatic surface](/spec/surfaces/programmatic/) is the contract of every language surface. It has no language. A session gives a **handle** for each capability in its target, with `execute`, its availability and its state, and an **event handle** for each event. A user interface uses the handles, and the protocol surfaces use the same handles. Each language surface tells how a handle, a call, an outcome, an observable value and a cancellation look in its language:

- The [TypeScript surface](/spec/surfaces/typescript/) uses objects, promises, `AbortSignal` and async iterables.
- The [Rust surface](/spec/surfaces/rust/) uses an `Outcome` enum, cancellation tokens and an async `next`.
- The [Go surface](/spec/surfaces/go/) uses an `Outcome` struct, `context.Context` and `Next`.
- The [Blood surface](/spec/surfaces/blood/) uses an `Outcome` enum, `AppBackend` shareable service, linear `Session`, `CancelToken` and `Occurrences.next`.

## Your own surfaces and APIs

You can write other surfaces to the same rules, for example for Swift, Kotlin or gRPC. A language surface for another language maps the programmatic surface. Give a new surface a prefixed name, such as `acme:swift`.

An API whose design you want to control, such as a GraphQL API, is application code. Build it on a session, with the library that you prefer, and keep the HTTP surface beside it for generic access. The air conditioner builds [GraphQL, Cap'n Web, Elysia and MCP APIs](https://github.com/Hebilicious/acidcat/blob/main/examples/aircon/README.md#apis) this way.

## Read more

- [Surfaces](/spec/surfaces/) in the specification: what each surface document tells, and the rules for remote surfaces.
- [Extensions](/spec/extensions/): optional conventions for [attachments](/spec/extensions/attachments/), [pagination](/spec/extensions/pagination/) and [filters](/spec/extensions/filters/).
