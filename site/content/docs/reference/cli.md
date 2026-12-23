---
title: The acid-cat command
description: Reference for the acid-cat command line, from @acid-cat/cli. It checks and formats catalogs, generates the declarations of a catalog, prints the catalog of a target, and tests implementations.
sidebar:
  order: 31
  label: acid-cat command
---

The `acid-cat` command comes from the npm package `@acid-cat/cli`. It checks catalogs and tests implementations. Run it at build time, in CI or by hand. Do not use it in an application at run time.

```sh
acid-cat check [--strict] [--output human|json | --json] <catalog.json ...>
acid-cat format <catalog.json ...>
acid-cat format write <catalog.json ...>
acid-cat generate <effect|ts|rust|go|blood> <catalog.json> --out <file> [--namespace <name>] [--target <name> ...] [--check]
acid-cat generate capnp <catalog.json> [--out <file>] [--lock <file>] [--messages-only] [--bindings <file> | --acidcat-import <path>] [--target <name> ...] [--check]
acid-cat generate proto <catalog.json> [--out <file>] [--lock <file>] [--proto-package <name>] [--nanopb] [--target <name> ...] [--check]
acid-cat target <catalog.json> <target>
acid-cat conform --mcp <url> [--mcp-handshake] [--mcp-text-only <url>] [--mcp-heartbeat-ms <ms>] \
  --mcp-stdio "<command>" [--mcp-stdio-text-only "<command>"] --http <url> \
  --capnp <endpoint> [--capnp-mode direct|gate] [--capnp-token <token>] [--capnp-buffer-limit <n>] [--capnp-compression zstd|zstd-stream] [--capnp-bindings <file>] --cli "<command>" [--cli-targets "<command>"] --webmcp <url> \
  [--allowed-origin <origin>] [--deadline <ms>] [--max-bytes <n>] [--output human|json | --json] \
  [--stop-server "<command>"] [--poll-buffer <n>] [--poll-lease-mcp <url> --poll-lease-ms <ms>] \
  [--webhook-principal <name> --webhook-cert <file> --webhook-key <file>] \
  [--webhook-other-principal <name>] [--webhook-min-ttl-ms <ms>] [--webhook-max-ttl-ms <ms>] [--webhook-max-subscriptions <n>]
```

## OAuth discovery

Run `acid-cat conform --mcp-oauth http://localhost:8787/oauth-mcp` on the protected context fixture. The checks compare both discovery paths, the Server Card and the scopes in HTTP 401 challenges.

## Access

Declare `scopes` in the catalog. Set `access` on each capability and event to `"public"`, a scope name or a nested `all` or `any` expression. Run `acid-cat check --strict` to find missing access and unknown scopes. Generate the `Scopes` contract with the core declarations.

## Install

<PackageInstall packages="@acid-cat/cli" dev run="acid-cat check aircon.acidcat.json" />

- It needs Node.js 24 or later.
- `acid-cat conform --webmcp <url>` also needs [Playwright](https://playwright.dev) and Chromium.
- `acid-cat` ignores a first argument `--`, which package runners such as `pnpm` and `npx` pass to it. `pnpm acid-cat -- check` is `acid-cat check`.

## check

Tests catalogs against the JSON Schema of catalogs, and against the [catalog rules](/spec/conformance/#catalog) that the schema cannot express. It also checks each alias and [flag set](/spec/surfaces/cli/#flag-sets) in `options.cli` against the [alias rules](/spec/surfaces/cli/#aliases) (its [positional arguments](/spec/surfaces/cli/#positional-arguments) included) and flag-set rules, and `options.cli.generic` against the rules of the [generic commands](/spec/surfaces/cli/#generic-commands).

```sh
acid-cat check --strict aircon.acidcat.json
```

It reports two levels:

- An **error** is a broken rule. Examples: an audience that names an unknown target, an event payload that is not an object, or an id that is both a capability and an event.
- A **warning** is a broken recommendation. Examples: a file that is not in [canonical form](/spec/catalog/#canonical-form), or a member with no `x-` prefix.

| Flag | What it does |
| --- | --- |
| `--strict` | Warnings also give the exit code 1 |
| `--output json` | Write the result as JSON. See [Output](#output) |

The exit code is 1 with errors, and 0 otherwise.

## format

Writes catalogs in [canonical form](/spec/catalog/#canonical-form). Use it for catalogs that no catalog library wrote: Pkl output, generated files, or unavoidable hand-written JSON. Use `format` to print to standard output, or `format write` to rewrite files in place.

```sh
acid-cat format write greenhouse.acidcat.json
```

## generate

Writes the declarations and the types of an emitted catalog IR (`acidcatgen/*.acidcat.json`) for a core, as one TypeScript, Rust, Go or Blood module. Always author the catalog in an expressive source (Pkl, a catalog library, or a core's code) and emit `acidcatgen/*.acidcat.json`; avoid authoring or editing JSON directly unless unavoidable. Use `generate` when the catalog file is the input of the build of a program: with a Pkl source, or when programs in more than one language share the catalog. The author of the program writes only the handlers. The program does not read the catalog file when it runs.

```sh
acid-cat generate ts acidcatgen/aircon.acidcat.json --out acidcatgen/catalog.ts
```

| Subcommand or flag | What it does |
| --- | --- |
| `generate effect` | Write the module for `@acid-cat/core-effect`. Each schema is an Effect schema. A schema that Effect cannot express, or that has an object with `additionalProperties: false`, also gets its check as code, as with `generate ts` |
| `generate ts` | Write the module for `@acid-cat/core-ts`. The module holds the check of each schema as code |
| `generate rust` | Write the module for `acid-cat-core` (conventionally `src/acidcatgen/mod.rs`). Each schema is a Rust type with `serde`, or `serde_json::Value` when it has no Rust form. The core checks each value against the JSON Schema |
| `generate go` | Write the Go package for `core-go` (conventionally `acidcatgen/catalog.go` as `package acidcatgen`, defaulting to `package catalog`). Each schema is a Go type with `encoding/json` tags, or `any` when it has no Go form. The core checks each value against the JSON Schema |
| `generate blood` | Write the Blood source file for `core-blood` (conventionally `acidcatgen/catalog.blood`). Emits structs, string enums, filter enums, failure enums, `to_json`/`from_json` codecs, id constants, `build_catalog()`, `build_app(opts)` and `catalog_json()` |
| `--namespace <name>` | Set the Blood `namespace` declaration for `generate blood` (defaults to `acidcatgen`) |
| `generate capnp` | Write a typed Layer 2 schema for single calls, call handles and batches of [compact occurrences](/spec/surfaces/capnp/#typed-occurrences). Generates a Cap'n Proto schema (`.capnp`) and deterministic ordinal/ID lockfile (`*.capnp.lock.json`) for the catalog |
| `--messages-only` | Emit only pure data structs, unions and enums with no RPC `interface` blocks. Use with `generate capnp` (and optional `--target`, `--lock` and `--bindings`, without `--acidcat-import`) for `#![no_std]` or non-RPC consumers |
| `--bindings <file>` | Run `capnp compile` to write the codec bindings. Use with `generate capnp` and embedded protocol types (including `--messages-only` for capability message bindings). Use `--check` to check the bindings too. |
| `generate proto` | Write a self-contained `proto3` pure-message schema (`.proto`, with no `service` or `rpc` blocks) and a deterministic field-number lockfile (`*.proto.lock.json`) that preserves field numbers, emits `reserved` entries on removals, and rejects incompatible field type changes |
| `--proto-package <name>` | Override the `package` identifier for `generate proto` (defaults to a lower_snake_case name derived from the catalog title or preserved from the lockfile) |
| `--nanopb` | Validate static bounds for `nanopb` C/C++ microcontrollers (requiring `maxLength` on strings, `maxItems` on arrays, `maxProperties` and `propertyNames.maxLength` on maps, and no dynamic JSON fallback or recursive cycles) and write `<out-stem>.options` (`max_size` = `4 * maxLength + 1` for UTF-8 strings, exact byte length + 1 for `const` strings, and `max_count` from `maxItems`/`maxProperties`). Use with `generate proto` |
| `--lock <file>` | Override the lockfile path for `generate capnp` or `generate proto` (defaults to `<out>.lock.json`) |
| `--out <file>` | The file to write |
| `--target <name>` | Keep only the capabilities, events, targets and transitively referenced `$defs` of these targets. Repeat the flag to include more than one target |
| `--check` | Write nothing. The exit code is 0 when the file is up to date, and 1 when it is not |

The core generators share repeated schemas. Each declaration keeps its name. Go decodes each embedded schema on first use.

Each schema in the module carries the JSON Schema of the catalog (with only the `$defs` that it transitively references in TypeScript and Effect), so the catalog that the program writes equals the catalog file. Put generated files in `acidcatgen/` (`*.acidcat.json` emitted from a source, generated core bindings, Cap'n Proto or Protobuf schemas and lockfiles), add `**/acidcatgen/** linguist-generated=true` to `.gitattributes`, and run the command with `--check` in CI. The [README of the command line](https://github.com/Hebilicious/acidcat/blob/main/packages/cli/README.md#generate) lists the keywords that each core checks.

In code, `@acid-cat/cli` exports `generate(catalog, core, options?)`, `generateTs(catalog, options?)`, `generateEffect(catalog, options?)`, `generateRust(catalog, options?)`, `generateGo(catalog, options?)`, `generateBlood(catalog, options?)`, `isBloodNamespace(name)`, `generateCapnp(catalog, options?)`, `parseCapnpLockfile(text, source?)`, `generateProto(catalog, options?)`, `parseProtoLockfile(text, source?)`, `GenerateError`, `GenerateCore`, `GenerateOptions`, `GenerateBloodOptions`, `CapnpLockfile`, `GenerateCapnpResult`, `ProtoLockfile`, `GenerateProtoOptions`, and `GenerateProtoResult` for build plugins and scripts. Each function takes a parsed `Catalog` and an optional `{ targets }` filter and returns the generated module source (or `{ schema, lockfile, lockfileText, ... }` for `generateCapnp` and `generateProto`, with `optionsText` when `nanopb: true`).

## target

Writes the [catalog of one target](/spec/catalog/#the-catalog-of-a-target): the capabilities, events and types that the target can use.

```sh
acid-cat target aircon.acidcat.json mcp
```

## conform

Tests a running implementation of the [conformance fixture](/spec/conformance/#the-conformance-fixture) through its surfaces. Give one or more surfaces. Each AcidCat core runs it in its tests. [Test an implementation with acid-cat conform](/docs/guides/test-with-conform/) shows how to use it.

| Flag | In code | What it does |
| --- | --- | --- |
| `--mcp <url>` | `mcp: { url }` | Test the MCP surface through HTTP |
| `--mcp-handshake` | `mcp.handshake: true` | Also test the `initialize` handshake of earlier revisions through HTTP |
| `--mcp-oauth <url>` | `mcpOauth` | Test the protected MCP fixture with OAuth discovery |
| `--mcp-text-only <url>` | `mcpTextOnly` | Test an MCP HTTP server mounted with `textOnly` enabled |
| `--mcp-heartbeat-ms <ms>` | `mcpHeartbeatMs` | The default heartbeat interval of the MCP server, in milliseconds. The default is 15 000 |
| `--mcp-stdio "<command>"` | `mcpStdio` | Test the MCP surface through stdio. Each check starts the server as a process |
| `--mcp-stdio-text-only "<command>"` | `mcpStdioTextOnly` | Test an MCP stdio server started with `textOnly` enabled |
| `--http <url>` | `http` | Test the HTTP surface. The URL is the base URL, before `/capabilities` |
| `--capnp <endpoint>` | `capnp: { address }` | Test the Cap'n Proto surface (`tcp://host:port`, `tls://host:port`, `unix:///path`, `ws://...`, or `wss://...`) |
| `--capnp-mode <mode>` | `capnp.mode` | Bootstrap mode for `--capnp`: `direct` (default) or `gate` |
| `--capnp-token <token>` | `capnp.token` | Authentication credential sent to `Gate.authenticate` when `--capnp-mode gate` |
| `--capnp-buffer-limit <n>` | `capnp.bufferLimit` | Set this to the server buffer limit to check that a slow client gets the latest occurrence with a truncation indication |
| `--capnp-compression <mode>` | `capnp.compression` | Use Zstandard framing (`zstd` stateless or `zstd-stream` connection-scoped streaming) on `--capnp` (TCP or Unix stream) and check compression and malformed-frame rejection |
| `--capnp-bindings <file>` | `capnpBindings` | Bindings JSON from `acid-cat generate capnp --bindings` (JSON text in code) to check Layer 2 typed RPC calls, compact occurrences, and 128-event batching on `--capnp`, and binary `application/capnp` payloads on `--http` |
| `--cli "<command>"` | `cli` | Test the CLI surface |
| `--cli-targets "<command>"` | `cliTargets` | Test the [settings of the generic commands](/spec/surfaces/cli/#generic-commands). The command starts the command line of the fixture target that its next argument names |
| `--webmcp <url>` | `webmcp` | Test the WebMCP surface on a page that serves the `app` target. In code, `webmcp` can also be a function that installs the implementation on a host in the same process |
| `--deadline <ms>` | `deadline` | The deadline of each check. The default is 30 000 |
| `--max-bytes <n>` | `maxBytes` | The body limit of the remote surfaces, in bytes. The default is 1 048 576 |
| `--cors-credentials <base>` | `corsCredentials` | Check credentialed HTTP and MCP preflight and refusals on the context fixtures. Give `--allowed-origin`. |
| `--allowed-origin <origin>` | `allowedOrigin` | An origin that the remote surfaces allow. With it, conform checks CORS preflight and response headers |
| `--stop-server "<command>"` | `stopServer` | Start a fresh server that writes `{ "http": "...", "mcp": "..." }` to standard output and stops cleanly on `SIGTERM` or `SIGINT`, to test that server stop ends open subscriptions as complete. In code, `stopServer` can also be a function that returns `{ http?, mcp?, stop }` |
| `--poll-buffer <n>` | `pollBuffer` | The poll buffer size of the deployment, from 1 to 97 |
| `--poll-lease-mcp <url>`, `--poll-lease-ms <ms>` | `pollLease: { mcp, ms }` | An MCP server through HTTP with a poll lease time shorter than the deadline, and that lease time. Give both together |
| `--webhook-principal <name>`, `--webhook-cert <file>`, `--webhook-key <file>` | `webhook: { principal, cert, key }`, with the PEM text | Test webhook delivery. Give all three together |
| `--webhook-min-ttl-ms <ms>`, `--webhook-max-ttl-ms <ms>` | `webhook.minTtlMs`, `webhook.maxTtlMs` | The webhook lifetimes of the deployment. The defaults are 60 000 and 3 600 000 |
| `--webhook-max-subscriptions <n>` | `webhook.maxSubscriptions` | The limit of webhook subscriptions for one principal |
| `--webhook-other-principal <name>` | `webhook.otherPrincipal` | A second principal, for `Authorization: Bearer <name>` |
| `--output json` | | Write the result as JSON. See [Output](#output) |

A failed check of a SHOULD rule gives a warning, marked `!`, and passes. The exit code is 1 if a check fails.

Through `--mcp` and `--mcp-stdio`, `conform` also tests the [skills](/spec/surfaces/mcp/#skills) of the fixture.

`conform()`, `serve()`, `createTestHost()` and `createNativeWebMcpClient()` also come from `@acid-cat/cli`, for use in code. `createTestHost()` makes a W3C-faithful test WebMCP host for in-process testing (the same host that `conform({ webmcp: install })` uses), and `createNativeWebMcpClient()` drives a browser's native `document.modelContext` (`getTools` / `executeTool`) without replacing it. `checkMcpSkills(url, catalog, target)` runs the skill checks against any MCP server through HTTP, for a catalog and one of its targets. This `serve()` is for tests only: it listens on `127.0.0.1`, on a free port, with plain HTTP.

## Output

`acid-cat` follows the [CLI surface specification](/spec/surfaces/cli/#outcomes): on a terminal it defaults to `--output human`, and when standard output is not a terminal it defaults to `--output json`. Pass `--output human`, `--output json`, or `--json` to choose explicitly. Human output is text for a person. JSON output is one JSON document on standard output, for a script or an agent, and nothing on standard error. The exit code is the same in both modes.

`check` writes the first form below. In code, `check(document, text)` from `@acid-cat/cli` checks one catalog, and returns its errors and warnings. With `text`, it also checks the canonical form.

<Tabs sync-key="cli-or-code">
<TabItem label="Command line">

`acid-cat check --output json aircon.acidcat.json` writes:

```json
{ "conforms": false, "catalogs": [{ "file": "aircon.acidcat.json", "errors": ["…"], "warnings": [] }] }
```

</TabItem>
<TabItem label="TypeScript">

```ts title="check.ts"
import { readFile } from "node:fs/promises";
import { check } from "@acid-cat/cli";

const text = await readFile("aircon.acidcat.json", "utf8");
const report = check(JSON.parse(text), text);
console.log(report.errors, report.warnings);
```

</TabItem>
</Tabs>

`conforms` is `false` when the exit code is 1. A file that cannot be read, or that is not JSON, is a catalog with one error.

`conform` writes the first form below. In code, `conform(options)` returns the list of checks, with the same members.

<Tabs sync-key="cli-or-code">
<TabItem label="Command line">

`acid-cat conform --output json --http http://127.0.0.1:3000/api` writes:

```json
{ "passed": 0, "failed": 0, "warnings": 0, "checks": [{ "surface": "…", "name": "…", "rule": "…", "passed": true }] }
```

</TabItem>
<TabItem label="TypeScript">

```ts title="conform.ts"
import { conform } from "@acid-cat/cli";

const checks = await conform({ http: "http://127.0.0.1:3000/api" });
for (const check of checks) console.log(check.surface, check.name, check.passed, check.detail);
```

</TabItem>
</Tabs>

Each check can also have `warning` and `detail`. A check with a warning has `"passed": true` and `"warning": true`, and counts in both `passed` and `warnings`.

You get the JSON document only when the options are valid. With invalid flags, missing required flag-set siblings, or invalid input combinations, the exit code is 3 (`invalid-input`), standard output is empty, and standard error reports the error.

## Read more

- [Conformance](/docs/concepts/conformance/)
- [Conformance](/spec/conformance/) in the specification
- [`@acid-cat/cli` README](https://github.com/Hebilicious/acidcat/blob/main/packages/cli/README.md)
