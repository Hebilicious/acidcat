# @acid-cat/cli

The AcidCat command line, published on npm as `@acid-cat/cli`. It gives the `acid-cat` command, which checks catalogs and tests implementations. Run it at build time, in CI or by hand. Do not use it in an application at run time.

```sh
acid-cat check [--strict] [--output human|json | --json] <catalog.json ...>  # check catalogs
acid-cat format <catalog.json ...>                                           # print catalogs in canonical form
acid-cat format write <catalog.json ...>                                     # rewrite catalogs in canonical form
acid-cat generate <effect|ts|rust|go|blood> <catalog.json> --out <file> [--namespace <name>] [--target <name> ...] [--check]  # write declarations for a core
acid-cat generate capnp <catalog.json> [--out <file>] [--lock <file>] [--messages-only] [--acidcat-import <path> | --bindings <file>] [--target <name> ...] [--check]  # write a typed Cap'n Proto schema
acid-cat generate proto <catalog.json> [--out <file>] [--lock <file>] [--proto-package <name>] [--nanopb] [--target <name> ...] [--check]  # write a Protobuf3 + nanopb schema
acid-cat target <catalog.json> <target>                                      # write the catalog of one target
acid-cat conform --mcp <url> [--mcp-handshake] [--mcp-text-only <url>] [--mcp-heartbeat-ms <ms>] --mcp-stdio "<command>" [--mcp-stdio-text-only "<command>"] --http <url> [--capnp <address> [--capnp-mode direct|gate] [--capnp-token <token>] [--capnp-buffer-limit <n>] [--capnp-compression zstd|zstd-stream]] [--capnp-bindings <file>] --cli "<command>" [--cli-targets "<command>"] --webmcp <url> [--allowed-origin <origin>] [--deadline <ms>] [--max-bytes <n>] [--output human|json | --json]  # test an implementation
  [--stop-server "<command>"] [--poll-buffer <n>] [--poll-lease-mcp <url> --poll-lease-ms <ms>] [--webhook-principal <name> --webhook-cert <file> --webhook-key <file>]
  [--webhook-other-principal <name>] [--webhook-min-ttl-ms <ms>] [--webhook-max-ttl-ms <ms>] [--webhook-max-subscriptions <n>]
```

## OAuth discovery

Run `acid-cat conform --mcp-oauth http://localhost:8787/oauth-mcp` on the protected context fixture. The checks compare both discovery paths, the Server Card and the scopes in HTTP 401 challenges.

## Access

Declare `scopes` in the catalog. Set `access` on each capability and event to `"public"`, a scope name or a nested `all` or `any` expression. Run `acid-cat check --strict` to find missing access and unknown scopes. The core generators write a typed `Scopes` contract for the resolvers.

## Install

Install it as a development dependency, and run it with `pnpm exec acid-cat …`:

```sh
pnpm add -D @acid-cat/cli
```

It needs Node.js 24 or later. `acid-cat conform --webmcp <url>` also needs [Playwright](https://playwright.dev) and Chromium.

`acid-cat` ignores a first argument `--`, which package runners such as `pnpm` and `npx` pass to it: `pnpm acid-cat -- check` is `acid-cat check`.

## Output

`acid-cat` follows the [CLI surface specification](../../spec/surfaces/cli.md#outcomes): on a terminal (without CI or an agent environment) it defaults to `--output human`; when standard output is not a terminal it defaults to `--output json`. Pass `--output human`, `--output json`, or `--json` to override. Human output is text for a person. JSON output is one JSON document on standard output, for a script or an agent, and nothing on standard error. The exit code is the same in both modes.

- `check`: `{ "conforms": boolean, "catalogs": [{ "file", "errors": [string], "warnings": [string] }] }`. `conforms` is `false` when the exit code is 1 (negative verdict). A file that cannot be read, or that is not JSON, is a catalog with one error.
- `conform`: `{ "passed": number, "failed": number, "warnings": number, "checks": [{ "surface", "name", "rule", "passed", "warning"?, "detail"? }] }`. A check with a warning has `"passed": true` and `"warning": true`, and counts in both `passed` and `warnings`. A run with any failed check exits with code 1 (negative verdict).

Declared failures (`UnreadableFile`, `UnwritableFile`, `InvalidCatalog`, `UnknownTarget`, `GenerateFailed`, `StaleFile`) go to standard output with exit code 1. Invalid flags, missing required flag-set siblings, or invalid input combinations write nothing to standard output, report the error to standard error, and exit with code 3 (`invalid-input`).

## check

`check` tests a catalog against [`schemas/catalog.schema.json`](../../schemas/catalog.schema.json) and against the [catalog rules](../../spec/conformance.md#catalog) that the schema cannot express. It reports two levels:

- An **error** is a broken rule. Examples: an audience that names an unknown target, an event payload that is not an object, or an id that is both a capability and an event.
- A **warning** is a broken recommendation. Examples: a file that is not in [canonical form](../../spec/catalog.md#canonical-form), or a member with no `x-` prefix.

It also checks each alias and [flag set](../../spec/surfaces/cli.md#flag-sets) in `options.cli` against the [alias rules](../../spec/surfaces/cli.md#aliases) (its [positional arguments](../../spec/surfaces/cli.md#positional-arguments) included) and flag-set rules, each capability in a target with the `mcp` surface against the 64-character [MCP tool name](../../spec/surfaces/mcp.md#tools) limit, each `x-mcp-header` member in an input schema against the [header annotation rules](../../spec/surfaces/mcp.md#header-annotations) of MCP, and `options.mcp` against the [skill rules](../../spec/surfaces/mcp.md#skills-of-a-target): the target has the surface `mcp`, and each skill name is valid and in the list one time. An error about `x-mcp-header` names the capability or the event, and the location of the member as a JSON pointer into the bundled input schema.

A one-word alias can declare positional arguments even when a two-word alias starts with that word. The exact two-word alias takes precedence.

The CLI conformance checks keep standard input open for plain strings in `fmt a - b` and `review record -`. They also check that `read -` reads the document from standard input.

The exit code is 1 with errors, and 0 otherwise. With `--strict`, warnings also give exit code 1.

For [output views](../../spec/catalog.md#output-views), `check` resolves the selected schema and checks each target’s preferences. `generate` keeps the views and their order. The CLI checks in `conform` exercise the formatter with standard input, an explicit view and the complete JSON value.

## format

`format` prints a catalog in [canonical form](../../spec/catalog.md#canonical-form). Use it for catalogs that no catalog library wrote: Pkl output, generated files, or unavoidable hand-written JSON. `format write` rewrites the files in place.

## generate

Use an emitted catalog IR (`acidcatgen/*.acidcat.json`) as the build input of a program ([the catalog file and the build](../../README.md#-the-catalog-file-and-the-build)). Always author the catalog in an expressive source (Pkl, a catalog library, or a core's code) rather than editing JSON directly. The subcommand chooses the core: `generate effect` writes a TypeScript module for `@acid-cat/core-effect`, `generate ts` writes a TypeScript module for `@acid-cat/core-ts`, `generate rust` writes a Rust module for `acid-cat-core`, `generate go` writes a Go package file (package name derived from the output directory when valid, `catalog` by default) for `packages/core-go`, and `generate blood` writes a Blood source file (namespace set by `--namespace`, defaulting to `acidcatgen`) for `packages/core-blood`. Pass `--target <name>` one or more times to emit only the capabilities, events, targets and transitively referenced `$defs` of those targets. The TypeScript module exports the types of the catalog (`$defs`), a schema and a type for each type and each other schema, a declaration for each capability and event, and the application title, description and targets. Each TypeScript and Effect schema carries only the `$defs` that it transitively references. The targets include the command-line aliases. A declaration has every member of a capability or an event except its handler: spread it into the function that makes the capability or the event, and add the handler, the state source and the availability. Each schema carries its JSON Schema from the catalog, so the core writes the catalog again byte for byte. The type of the input property `where` of the [filters convention](../../spec/extensions/filters.md) is an array of a union with one member for each filter schema, such as `{ field: "mode"; op: "=" | "!="; values: ReadonlyArray<Mode> }`. Thus a handler that tests `field` gets the type of the values.

The generators share repeated schemas and keep each declaration name. TypeScript and Effect reuse the validator for identical inline schemas. Go decodes each embedded schema once, on first use. Rust and Blood emit one function for each repeated schema. Go, Rust and Blood reuse filter types when the fields and value types match.

With `generate effect`, each schema is an Effect schema. The module imports only `effect` and `@acid-cat/core-effect`. Some schemas also get the check of the schema as code, the same check that `generate ts` writes: a schema that Effect cannot express, for example one with `oneOf` and `not`, and a schema with an object that has `additionalProperties: false`, because Effect removes the properties that a struct does not name. The Effect schema runs this check before the struct removes a property: on a value that it decodes, such as an input, and on a value that it encodes, such as an output, a failure, a state or a payload. It gives each issue with its message and its path. A schema that Effect cannot express has the type of a JSON value. Effect reads `contains`, `if`, `dependentRequired`, `dependentSchemas` and `patternProperties` with no equivalent, so a schema with one of them also gets a check. So does a schema with a `multipleOf` that is not an integer, because Effect divides decimal numbers there.

With `generate rust`, the module holds:

- A Rust type with `serde` for each type of `$defs` and each other schema: a struct for an object with `properties`, an enum for an `enum` of strings, `Vec` for an array, `std::collections::BTreeMap<String, V>` for an object map with `additionalProperties`, `Option` for an optional property or nullable schema (`type: [T, "null"]` or a two-branch `anyOf`/`oneOf` with `null`), `String`, `bool`, `i64` and `f64`, and the named type for a `$ref`. A property name that is not snake case gets `#[serde(rename)]`. A schema with no Rust form, for example one with `oneOf`, is `serde_json::Value`. The core checks each value against the JSON Schema of the catalog.
- An enum with `#[serde(tag = "_tag")]` for each different set of failures, for example `FailureOfflineOrPoweredOff`, with one variant for each tag. A failure that is a `$ref` to an object type is a variant that holds that type, and the enum implements `From` for it. Such a type is a struct, also when its schema has no `properties`, so each failure type is a different Rust type. The enum writes and reads the `_tag` member, so the Rust type of a failure has no `_tag` field: an inline failure and a type of `$defs` that a failure uses leave out a `_tag` property of their schema.
- For the input property `where` of the [filters convention](../../spec/extensions/filters.md), whose `items` has an `anyOf` of filter schemas, each with a `const` for `field`: `Vec` of an enum with `#[serde(tag = "field")]`, for example `AirconReadingsListInputWhereItem`. Each filter schema is one variant, such as `Mode { op: acid_cat_core::FilterOp, values: Vec<Mode> }`, and the values have the Rust type of the field. A field whose name does not give a valid variant name gets another name, and the tag stays the name of the field: `self` gives `Self2`, and `2nd` gives `Field2nd`.
- A function for each capability and each event, for example `aircon_status_get`, that returns a `Capability` or an `Event` with the id, the description, the audience, the hints and the schemas of the catalog. The function of a capability with state takes the state source. Add the availability, then the handler with `run` or `subscribe`.
- `application()`, which returns the `App` with the title, the description, the targets with their options and the types of `$defs`, and no capabilities. Add each capability and each event in the order that the command line lists them. A capability or an event that the program does not add is missing from its catalog, so the byte comparison with the catalog file finds it.

acid-cat-core cannot write a member of a capability, an event or a target that starts with `x-`, so for such a member the command writes no file and exits with 1. The module holds each schema as `serde_json::json!`. Generate it into `src/acidcatgen/mod.rs` and include it with `#[rustfmt::skip] mod acidcatgen;`, because `cargo fmt` formats the module in a different way. The program needs `serde`, `serde_json`, and `tokio` if a capability has state.

With `generate go`, the file (conventionally written to `acidcatgen/catalog.go` as `package acidcatgen`, defaulting to `package catalog`) holds:

- A Go type with `encoding/json` tags for each type of `$defs` and each other schema: a struct for an object with `properties`, a string type with typed constants for an `enum` of strings, a slice for an array, `map[string]V` for an object map with `additionalProperties`, a pointer for an optional scalar or struct property, `acidcat.Nullable[T]` (or `*T` for a recursive reference) for a nullable schema (`type: [T, "null"]` or a two-branch `anyOf`/`oneOf` with `null`), `string`, `bool`, `int64` and `float64`, and the named type for a `$ref`. A schema with no Go form, for example one with `oneOf`, is `any`. The core checks each value against the JSON Schema of the catalog.
- A sealed failure interface for each different set of failures, for example `FailureOfflineOrPoweredOff`, embedding `acidcat.Failure`, and a `DecodeFailure…` helper. Each failure struct leaves out `_tag` and implements `FailureTag() string`.
- For the input property `where` of the [filters convention](../../spec/extensions/filters.md), a slice of a wrapper struct whose `Filter` field holds a sealed interface of typed variant structs (each with `Op acidcat.FilterOp` and typed `Values`), with `UnmarshalJSON` and `MarshalJSON`.
- Generic constructors for each capability and each event, for example `AirconStatusGet[C any](state)` and `AirconPowerSet[C any]()`, carrying the metadata and JSON Schemas of the catalog, plus `Declarations[C any]()` and `Application[C any]()`.
- The generated file already matches `gofmt`.

With `generate blood`, the file (conventionally written to `acidcatgen/catalog.blood` with `--namespace <ns>`, defaulting to `acidcatgen`) holds:

- Constants for every scope (`SCOPE_*`), capability id (`CAP_*`) and event id (`EVENT_*`).
- A Blood type with `to_json` and `from_json` codecs for each type of `$defs` and each other schema: a `struct` for an object with `properties`, a `@derive(std.Eq, std.Show, Copy)` enum with `as_str`/`from_str` for an `enum` of strings, `Vec<T>` for an array, `Map<str, V>` for an object map with `additionalProperties`, `Option<T>` for an optional property or nullable schema, `Box<T>` for recursive `$ref` cycles, `str`, `bool`, `i64` and `f64`, and `std.json.Value` when a schema has no typed Blood form.
- A failure enum for each different set of failures (with `to_json` / `from_json` encoding `_tag`) and a `FilterOp` + filter enum for each input property `where` of the [filters convention](../../spec/extensions/filters.md).
- `build_catalog()`, which constructs an `acidcat.catalog.Catalog` with all targets, scopes, shared types, capabilities and events (sharing repeated schemas through helper functions); `build_app(opts)`, which calls `acidcat.core.App.from_catalog(build_catalog(), opts)`; and `catalog_json()`, which renders canonical JSON.

With `generate ts`, the module holds the check of each schema as code: a function that checks a JSON value and gives each issue with a message and a path. Each schema is a [Standard Schema](https://standardschema.dev) that calls this function. The module imports only `@acid-cat/core-ts` and `@acid-cat/spec-ts`. A failure schema that declares `_tag` checks the failure with its `_tag`; a failure schema that omits `_tag` checks the failure without its `_tag`.

The five cores accept the same keywords, and the checks of `generate ts` and `generate effect` know each of them:

| Kind | Keywords |
| --- | --- |
| Any value | `type`, `enum`, `const`, `$ref`, `allOf`, `anyOf`, `oneOf`, `not`, `if`, `then`, `else` |
| Number | `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf` (divides binary floating-point numbers, as core-rust does: 0.3 is not a multiple of 0.1) |
| String | `minLength`, `maxLength` (in code points), `pattern` (a regular expression with the `u` flag) |
| Object | `properties`, `patternProperties`, `additionalProperties`, `propertyNames`, `required`, `minProperties`, `maxProperties`, `dependentRequired`, `dependentSchemas` |
| Array | `items`, `prefixItems`, `minItems`, `maxItems`, `uniqueItems`, `contains`, `minContains`, `maxContains` |

The annotations `title`, `description`, `default`, `examples`, `deprecated`, `readOnly`, `writeOnly`, `$comment`, `$schema`, `contentMediaType`, `contentEncoding`, `contentSchema` and each member that starts with `x-` need no check. `format` is an annotation, as JSON Schema 2020-12 defines it by default: the check accepts a string in any format. The other cores also accept it. For any other keyword, for example `unevaluatedProperties`, `$dynamicRef` or `$id`, the command writes no file, names the keyword and the place in the catalog, and exits with 1, with each core.

To call a generated Cap'n Proto service, run `generate capnp` with the Cap'n Proto compiler (`capnp`) on your path.

```sh
acid-cat generate capnp catalog.acidcat.json --out api.capnp --bindings api.bindings.json
```

The compiler supplies the field offsets and union tags. The bindings map the catalog ids and property names to the wire methods and fields. All five cores use the same bindings. Give the server and the client the bindings for the same target. Use Gate authentication or a trusted direct connection. The generated service supports calls, cancellation, state reads and event subscriptions. Use the generic protocol for Gate authentication, discovery, watches and attachment transfers. The bindings use the embedded protocol types. Omit `--acidcat-import` when you request them. The `--check` flag compares all three files.

Commit generated files inside `acidcatgen/` (`*.acidcat.json` emitted from a source, generated core bindings, Cap'n Proto or Protobuf schemas and lockfiles) and add `**/acidcatgen/** linguist-generated=true` to `.gitattributes` (`--out` creates missing parent directories). Run the same command with `--check` in CI. It writes nothing and exits with 0 for the current file or 1 for a stale or missing file. With `acid-cat generate capnp`, `acid-cat` writes a typed Cap'n Proto schema (`*.capnp`) and deterministic ordinal/type-ID lockfile (`*.capnp.lock.json`, customizable with `--lock`, and optionally importing `schemas/acidcat.capnp` via `--acidcat-import`) that preserves wire-compatible `@N` ordinals across regenerations and rejects breaking field type changes. Pass `--messages-only` to `acid-cat generate capnp` (optionally with `--target`, `--lock` and `--bindings`, without `--acidcat-import`) to omit all RPC `interface` declarations and emit only pure data structs, unions and enums for `#![no_std]` or non-RPC consumers while sharing the same lockfile ordinals and type IDs. With `acid-cat generate proto`, `acid-cat` writes a self-contained `proto3` pure-message schema (`*.proto`, with no `service` or `rpc` blocks) and a deterministic field-number lockfile (`*.proto.lock.json`, customizable with `--lock`) that preserves field numbers across property reordering, emits `reserved` numbers and names for removed fields and enum values, and rejects incompatible field type changes. Pass `--proto-package <name>` to set the `package` identifier (otherwise derived from the catalog title or preserved from the lockfile). Pass `--nanopb` for C/C++ microcontrollers: the generator writes `<out-stem>.options` with `max_size` (`4 * maxLength + 1` for UTF-8 strings, exact UTF-8 byte length + 1 for `const` strings, plus fixed envelope bounds on `AcidCatCallFailure` and event occurrences) and `max_count` (`maxItems` / `maxProperties`), and exits with 1 if the scoped target has unbounded strings, unbounded arrays or maps, dynamic JSON fallback schemas, or recursive message cycles. With `--check`, `generate proto` verifies the `.proto`, `.proto.lock.json`, and (when `--nanopb` is set) `.options` files without writing. In build-time TypeScript tools, import `generate(catalog, core, options?)`, `generateTs`, `generateEffect`, `generateRust`, `generateGo`, `generateBlood`, `isBloodNamespace`, `generateCapnp`, `parseCapnpLockfile`, `generateProto`, `parseProtoLockfile`, `GenerateOptions`, `GenerateBloodOptions`, and `GenerateError` from `@acid-cat/cli`, passing `{ targets: ["web"] }` to scope the output to specific targets. See the [Effect example](../../examples/aircon/core-effect/aircon.ts), the [TypeScript example](../../examples/aircon/core-ts/aircon.ts), the [Rust example](../../examples/aircon/core-rust/src/main.rs), the [Go example](../../examples/aircon/core-go/main.go) and the [Blood example](../../examples/aircon/core-blood/src/main.blood) for the handlers. The generated service can return an outcome in one RPC when the caller does not need graceful cancellation. A typed sink can receive up to 128 queued occurrences in order.

Each [typed occurrence](../../spec/surfaces/capnp.md#typed-occurrences) takes its name from the event method. The schema uses signed milliseconds for exact UTC timestamps with three fractional digits. Other timestamps keep their original text. One bit marks a cursor equal to `eventId`. Keep the lockfile to reserve the ordinal of an earlier `name` field. Generate the schema and bindings together and use the same bindings on both peers.

## target

`target` writes the [catalog of one target](../../spec/catalog.md#the-catalog-of-a-target): the capabilities, events and types that the target can use.

## conform

`conform` tests a running implementation of the [conformance fixture](conformance/fixture.pkl) through its protocol surfaces. Each AcidCat core runs it in its tests (alongside the private contributor harness [`@acid-cat/core-suite`](../core-suite/README.md) for language surfaces, forwarding, blocking CLI interrupts, and per-request context).

### Options

Each flag has an equivalent option for `conform()` in code. Give one or more surfaces.

| Flag | In code | What it does |
| --- | --- | --- |
| `--mcp <url>` | `mcp: { url }` | Test the MCP surface through HTTP |
| `--mcp-handshake` | `mcp.handshake: true` | Also test the [`initialize` handshake of earlier revisions](../../spec/surfaces/mcp.md#earlier-revisions-through-http) through HTTP |
| `--mcp-oauth <url>` | `mcpOauth` | Test the protected MCP fixture with OAuth discovery |
| `--mcp-text-only <url>` | `mcpTextOnly` | Test an MCP HTTP server mounted with `textOnly` enabled |
| `--mcp-heartbeat-ms <ms>` | `mcpHeartbeatMs` | The default heartbeat interval of the MCP server, in milliseconds. The default is 15 000 |
| `--mcp-stdio "<command>"` | `mcpStdio` | Test the MCP surface through stdio. Each check starts the server as a process |
| `--mcp-stdio-text-only "<command>"` | `mcpStdioTextOnly` | Test an MCP stdio server started with `textOnly` enabled |
| `--http <url>` | `http` | Test the HTTP surface. The URL is the base URL, before `/capabilities` |
| `--capnp <address>` | `capnp: { address }` | Test the Cap'n Proto surface (`capnp://host:port`, `tcp://host:port`, `unix:///path`, `ws://...`, or `wss://...`) |
| `--capnp-mode <mode>` | `capnp.mode` | Bootstrap mode for `--capnp`: `direct` (default) or `gate` |
| `--capnp-token <token>` | `capnp.token` | Bearer token sent to `Gate.authenticate` when `--capnp-mode gate` |
| `--capnp-buffer-limit <n>` | `capnp.bufferLimit` | Server `EventSink` ring-buffer limit to test slow-client truncation |
| `--capnp-compression <mode>` | `capnp.compression` | Use Zstandard framing (`zstd` stateless or `zstd-stream` connection-scoped streaming) on `--capnp` (TCP or Unix stream) and check compression and malformed-frame rejection |
| `--capnp-bindings <file>` | `capnpBindings` | Bindings JSON from `acid-cat generate capnp --bindings` (JSON text in code) to test Layer 2 typed RPC calls, compact occurrences, and 128-event batching on `--capnp`, and binary `application/capnp` payloads on `--http` |
| `--cli "<command>"` | `cli` | Test the CLI surface |
| `--cli-targets "<command>"` | `cliTargets` | Test the [settings of the generic commands](../../spec/surfaces/cli.md#generic-commands). The command starts the command line of the fixture target that its next argument names |
| `--webmcp <url>` | `webmcp` | Test the WebMCP surface on a page that serves the `app` target. In code, `webmcp` can also be a function that installs the implementation on a host in the same process |
| `--deadline <ms>` | `deadline` | The deadline of each check. The default is 30 000 |
| `--max-bytes <n>` | `maxBytes` | The body limit of the remote surfaces, in bytes. The default is 1 048 576 |
| `--cors-credentials <base>` | `corsCredentials` | Check credentialed HTTP and MCP preflight and refusals on the context fixtures. Give `--allowed-origin`. |
| `--allowed-origin <origin>` | `allowedOrigin` | An origin that the remote surfaces allow. With it, conform checks CORS preflight and response headers |
| `--stop-server "<command>"` | `stopServer` | Start a fresh server that writes `{ "http": "...", "mcp": "..." }` to standard output and stops cleanly on `SIGTERM` or `SIGINT`, to test that server stop ends open subscriptions as complete. In code, `stopServer` can also be a function that returns `{ http?, mcp?, stop }` |
| `--poll-buffer <n>` | `pollBuffer` | The deployment's poll buffer size, from 1 to 97 |
| `--poll-lease-mcp <url>`, `--poll-lease-ms <ms>` | `pollLease: { mcp, ms }` | An MCP server through HTTP with a poll lease time shorter than the deadline, and that lease time. Give both together |
| `--webhook-principal <name>`, `--webhook-cert <file>`, `--webhook-key <file>` | `webhook: { principal, cert, key }`, with the PEM text | Test webhook delivery. Give all three together |
| `--webhook-min-ttl-ms <ms>`, `--webhook-max-ttl-ms <ms>` | `webhook.minTtlMs`, `webhook.maxTtlMs` | The deployment's webhook lifetimes. The defaults are the specification's: 60 000 and 3 600 000 |
| `--webhook-max-subscriptions <n>` | `webhook.maxSubscriptions` | The deployment's limit of webhook subscriptions for one principal |
| `--webhook-other-principal <name>` | `webhook.otherPrincipal` | A second principal, for `Authorization: Bearer <name>` |
| `--output json` | | Write the result as JSON (see [Output](#output)) |

### What the checks test

[`acid-cat conform`](../../spec/conformance.md#acid-cat-conform) lists every check. In short:

- MCP through HTTP and stdio: The official MCP client tests the tools and outcomes with revision `2026-07-28`, and with the `initialize` handshake of `2025-11-25` through stdio, or through HTTP with `--mcp-handshake`. Raw requests test rejections, including chunked request bodies over `--max-bytes` without `Content-Length`, and that invalid input never starts `fixture.echo` or `fixture.ticks`. Through stdio, raw lines also test version negotiation, lines that are not JSON, a clean standard output and the end of standard input.
- MCP and HTTP: A page output answers one page with its `nextCursor`. With [filters](../../spec/extensions/filters.md) in `where`, the page holds only the items that match. An input with `2.0` for an integer gives the same page as `2`, and `2.5` is refused. Both surfaces reject `OPTIONS` from a disallowed origin with 403 and `OPTIONS` with no `Origin` with 405; with `--allowed-origin`, conform checks `OPTIONS` preflight (204 with `Access-Control-*` and `Vary` headers, both echoing `Access-Control-Request-Headers` and falling back to defaults) and CORS response headers on normal responses, errors, streams and `--mcp-handshake` responses.
- [Verdicts](../../spec/invocation.md#verdicts) on `fixture.check` cover positive and negative reports, text-only MCP, invalid output, aliases and `callCapability`.
- HTTP and CLI: Each outcome, each kind of call failure, availability, rejections (including chunked bodies over `--max-bytes` without `Content-Length` and `406` on unsupported `Accept`), that invalid input never starts the operation, and through HTTP: capability state snapshots (`GET /capabilities/{id}/state`), live availability and state streams (`GET /capabilities/stream`), and binary `application/capnp` capability payloads with `--capnp-bindings` (or `415`/`406` rejection without bindings). For the CLI: each kind of flag (including required repeated flags on `fixture.repeat`), [flag sets](../../spec/surfaces/cli.md#flag-sets) on `fixture.flagsets` (flattened flag usage, grouped `--help` sections, primary and non-primary object reconstruction, `flagCase` spellings, and pre-stdin validation of missing required child flags), usage lines, help, shared prefixes, aliases and their positional arguments, [document outputs](../../spec/surfaces/cli.md#documents) written byte for byte, [page outputs](../../spec/surfaces/cli.md#pages) written as one value with the items of every page and a total from `--limit`, [filter flags](../../spec/surfaces/cli.md#filters) (`--where field=value,...` and `--where field!=value,...`, the filter list in the help, exit code 3 for a filter that is not valid, and the same `where` for each page), the value `-` that reads [standard input](../../spec/surfaces/cli.md#standard-input), interrupts with exit code 130, and `watchEvent --cursor`.
- WebMCP: Through `--webmcp <url>`, the checks open the page in Chromium with `--enable-features=WebMCP` through [Playwright](https://playwright.dev) and call the tools through native `document.modelContext`. In code (`webmcp` callback), they use `createTestHost()`, which emulates the W3C browser boundary (serializing `inputSchema` and `outputSchema` as JSON objects, JSON serialization of resolved values, collapsing rejections to `OperationError`, and rejecting caller-cancelled calls with `AbortError`). They verify invalid input never starts the capability, verify each tool has a bundled `outputSchema` for its outcome envelope (unconditionally in code, and in Chromium whenever the browser exposes `outputSchema`), and validate actual value, failure and call-failure outcomes against it. Install it first: `pnpm add -D playwright`, then `pnpm exec playwright install chromium`.
- Events: Through HTTP (server-sent events and WebSockets on `GET /events`), MCP and the CLI: the list of events, failures before the first occurrence, each occurrence against `schemas/occurrence.schema.json` and its payload schema, order, `truncated`, the cursor, each end, and cancellation. Through HTTP WebSockets, conform also checks forbidden-origin upgrade rejection, subprotocol negotiation (`acidcat.events.v1`), `ping`/`pong`, `connection_init`/`connection_ack`, protocol errors (`1009`, `4400`, `4401`, `4409`, `4429`), multiplexing two subscriptions on one connection, individual cancellation, fault isolation, and reusing a subscription id after it ends. With `--stop-server`, conform checks that stopping a server ends open HTTP SSE subscriptions, `GET /capabilities/stream`, HTTP WebSocket subscriptions and MCP HTTP `events/stream` subscriptions as complete. Through WebMCP, no event is a tool.
- [Poll delivery](../../spec/surfaces/mcp.md#poll): Through MCP, when `events/list` gives `poll`. Otherwise the check gives a warning and `events/poll` must answer `Unsupported`. `--poll-buffer` adds a cursor older than the buffer. The lease time of `--mcp` and `--mcp-stdio` must be longer than the deadline, because a check uses a lease for its whole time. `--poll-lease-mcp` with `--poll-lease-ms` adds the end of an unused lease. Serve it from a second MCP server with a lease time shorter than the deadline, for example 1000.
- [Webhook delivery](../../spec/surfaces/mcp.md#webhook): Through MCP over HTTP, with the three `--webhook-*` options. The checks run an HTTPS receiver on `127.0.0.1` with that certificate. Configure the deployment to trust the certificate, allow deliveries to private addresses, and give the principal `<name>` to a request with `Authorization: Bearer <name>`. The deadline must be longer than the deployment's first retry wait, and the maximum lifetime must be longer than the deadline. Give `--webhook-other-principal` with `--webhook-max-subscriptions`: the limit check then fills a principal that no other check uses. Without the webhook options, a server that does not list `webhook` must answer `Unsupported`.
- [Server Card](../../spec/surfaces/mcp.md#server-card): Through MCP over HTTP, when `<mcp>/server-card` gives 200. The card must pass the JSON Schema of the Server Card extension, have one remote with the URL of `--mcp`, the version of `server/discover` and the revisions that the server serves, the CORS and cache headers, 304 for its `ETag`, 204 for `OPTIONS`, public signing keys only, and egress ranges in CIDR text. With the webhook options and signing keys in the card, each webhook request must have one `v1a,` signature for each key, and each must verify. The JSON Schema is `conformance/server-card.schema.json`, from commit `28db12c` of [ext-server-card](https://github.com/modelcontextprotocol/ext-server-card), under the Apache License 2.0 in `conformance/server-card.LICENSE`.
- [Skills](../../spec/surfaces/mcp.md#skills): Through MCP with each transport, the `mcp` target of the fixture serves the skill `fixture-guide`. `server/discover` declares `resources` and the skills extension, `skills/list` gives the skill with its frontmatter, the `size` and the `digest` of each file agree with the bytes that `resources/read` gives, `skills/get` gives the same entry, and `resources/list` gives each file. `fixture-other`, the skill of the target `mcp-other`, gets the answer of a skill that does not exist. Through HTTP, `resources/read` with an `Mcp-Name` header that is not `params.uri` gets 400 and `-32020`. Through stdio, and through HTTP with `--mcp-handshake`, `initialize` declares no skills. The files of the skills of the fixture are in `conformance/mcp-skills/<name>/`.
- [Attachments](../../spec/extensions/attachments.md): Through HTTP (`POST`/`HEAD`/`GET`/`DELETE /attachments`, `fixture.attachment.inspect`, `fixture.attachment.produce`, SHA-256 mismatch 400, oversized upload 413, and provider-owned handles surviving client `DELETE`), CLI (usage `<file>`, local file upload, raw binary stdin `-`, missing file exit code 3, and forwarded CLI), and MCP over HTTP and stdio (`format: "acidcat-attachment"` in `tools/list`, `tools/call` produce and inspect, `resources/read` `attachment://` text and base64 binary blobs, and unknown handle errors).
- [Hints](../../spec/surfaces/mcp.md#tools): Each MCP tool's annotations match its capability's hints.
- [Heartbeat](../../spec/surfaces/mcp.md#push): Through MCP with each transport, each `notifications/events/active` grants a `heartbeatMs`. Absent and `null` suggestions grant the deployment default (`--mcp-heartbeat-ms`, 15 000 by default), suggestions are clamped between 1000 and 60 000, a heartbeat comes no sooner than the grant after the request and before the deadline ([why](../../spec/conformance.md#the-silence-before-a-heartbeat)), and invalid suggestions (`0`, `-1`, `1.5`, `"x"`) get `-32602` without opening a stream.
- Text-only MCP: With `--mcp-text-only` and `--mcp-stdio-text-only`, `tools/list` gives no `outputSchema`, and `tools/call` gives no `structuredContent` and returns the value only as JSON text.
- [Headers](../../spec/surfaces/mcp.md#headers): Through MCP over HTTP, a missing or wrong `Mcp-Method`, `Mcp-Name` or `Mcp-Param-*` header on `tools/call`, `events/stream`, `events/poll`, `events/subscribe` and `events/unsubscribe` (including integer `Mcp-Param-Count` on `fixture.pages`) gets 400 and `-32020`, and a value in the base64 form is decoded, with a leading U+FEFF kept. Every request of conform mirrors the annotated arguments of the fixture (`fixture.switch.set`, `fixture.pages` and `fixture.ticks`) into their headers, and the `params.uri` of `resources/read` into `Mcp-Name`.
- Properties: With fast-check, through MCP and HTTP: concurrent calls each get their own outcome, and a cancellation changes only its own call. Each run of a property has the deadline.
- [Lifecycle traces](../../spec/conformance.md#the-lifecycle-of-sessions): Across every protocol surface (MCP over HTTP and stdio, HTTP SSE and WebSockets, Cap'n Proto, CLI, WebMCP), conform records joint traces and checks them with everystate against `Session.tla`, `FixtureSession.tla`, `PollLease.tla` and `Webhook.tla` (bundled in `dist/lifecycle/`).

Each poll check uses a new key, so leases from an earlier run do not change the result.

### Waiting and deadlines

The checks wait for states they can observe, such as `fixture.held`, `fixture.watching` or a marker file, never for a fixed time. Each check has one deadline (`--deadline`, or `deadline` in code). A check that does not settle in time fails with "did not settle" and stops what it started, under a second deadline of the same length, so `conform` always returns. The deadline never makes a check pass.

### Result

A failed check of a SHOULD rule gives a warning, marked `!`, and passes. The exit code is 1 if a check fails.

### Use it in code

`conform()`, `serve()`, `createTestHost()`, `createNativeWebMcpClient()`, `check()`, `targetCatalog()`, `bundle()`, `generate()`, `generateTs()`, `generateEffect()`, `generateRust()`, `generateGo()`, `generateBlood()`, `isBloodNamespace()`, and `GenerateError` come from `@acid-cat/cli`. Give `conform()` the signal of the test as `signal`, so that it stops when the test ends: each check that runs stops and kills the processes that it started, no other check and no other surface starts, and the promise rejects with the reason of the signal. `createTestHost()` makes a W3C-faithful test WebMCP host for in-process testing (the same host that `conform({ webmcp: install })` uses), and `createNativeWebMcpClient()` drives a browser's native `document.modelContext` (`getTools` / `executeTool`) without replacing it. This `serve()` is for tests only: it listens on `127.0.0.1`, on a free port, with plain HTTP. Like the servers of the cores, it closes no idle connection, so that a client of a test never sends a request on a connection while the server closes it. Its `close()` ends each idle connection at once, and ends each other connection when both its request and its response are complete, so it cuts no request that the server accepted. It resolves when every connection has ended, so a response that does not end, such as an open event stream, keeps it waiting. To serve an application, use its core's server: `serve` from `@acid-cat/core-ts/node`, `NodeServer` from `@acid-cat/core-effect`, `remote::serve` from the crate `acid-cat-core`, `remote.Serve` from `packages/core-go/remote`, or `serve_http_until_cancelled` / `serve_capnp_until_cancelled` / `serve_tls_alpn_until_cancelled` from `packages/core-blood`.

`checkMcpSkills(url, catalog, target, { deadline, signal })` runs the skill checks against an MCP server through HTTP, for any catalog and target, and gives the checks. Use it in the tests of an application that serves skills. For a target with no skill, it checks that `server/discover` declares neither `resources` nor the skills extension, and that `skills/list` gets `-32601`.

```ts
import { checkMcpSkills } from "@acid-cat/cli";

const checks = await checkMcpSkills("http://127.0.0.1:3000/mcp", catalog, "mcp");
assert.deepEqual(checks.filter((check) => !check.passed), []);
```

## Implementation

The command line is an AcidCat application built with [`@acid-cat/core-effect`](../core-effect) from its own catalog ([`cli.pkl`](cli.pkl) -> [`acidcatgen/cli.acidcat.json`](acidcatgen/cli.acidcat.json)). Its declarations are generated into `acidcatgen/catalog.ts` by `scripts/generate-catalog.ts` (`moon run cli:generate`, checked by `moon run cli:check-generated`), and its capabilities use `options.cli.flagCase`, `options.cli.flagSets`, verdicts, and document outputs.

| File | Contents |
| --- | --- |
| `cli.pkl`, `acidcatgen/cli.acidcat.json` | The AcidCat catalog of `acid-cat` itself |
| `acidcatgen/catalog.ts` | Generated Effect declarations and schemas from `acidcatgen/cli.acidcat.json` |
| `src/app.ts`, `src/main.ts` | The AcidCat application, human formatters, and `NodeCli.main` entry point |
| `scripts/generate-catalog.ts` | Library-based bootstrap generator for `acidcatgen/catalog.ts` |
| `conformance/` | The conformance fixture, in Pkl and in JSON, and the files of its skills in `mcp-skills/` |
| `test/` | Tests. Run them with `moon run cli:test` |
| `test/fixtures/` | The test catalog: a bakery, in canonical form, with capabilities and an event |
| `../catalog/testdata/invalid.json` | Invalid catalogs that `check` and the catalog libraries must reject |

`acid-cat check` checks each [input property audience](../../spec/catalog.md#input-property-audience) against the resolved input properties and capability targets. `acid-cat target` omits hidden properties. Generated declarations keep the rules so that the core can reject hidden keys before decoding.
