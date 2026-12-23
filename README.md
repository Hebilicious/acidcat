<div align="center">

# 🐱 AcidCat

**Describe what your application can do once. Serve it as a CLI, an MCP server, an HTTP API and typed client code.**

[![CI](https://github.com/Hebilicious/acidcat/actions/workflows/ci.yml/badge.svg)](https://github.com/Hebilicious/acidcat/actions/workflows/ci.yml)
![Specification](https://img.shields.io/badge/spec-0.1_draft-ff69b4)
![JSON Schema](https://img.shields.io/badge/JSON_Schema-2020--12-0a7bbb)
![MCP](https://img.shields.io/badge/MCP-2026--07--28-111111)
[![npm](https://img.shields.io/npm/v/@acid-cat/cli?label=%40acid-cat%2Fcli)](https://www.npmjs.com/package/@acid-cat/cli)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Python](https://img.shields.io/badge/Python-3776AB?logo=python&logoColor=white)
![Go](https://img.shields.io/badge/Go-00ADD8?logo=go&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-B7410E?logo=rust&logoColor=white)
![Blood](https://img.shields.io/badge/Blood-8B1E24)
![Pkl](https://img.shields.io/badge/Pkl-6B9543)
![Moon](https://img.shields.io/badge/monorepo-moon-6E56CF)

</div>

AcidCat stands for **A**pplication **C**apability **Id**entification **Cat**alog.

> [!WARNING]
> AcidCat is experimental. The specification is a draft, and the packages are `0.x`: any minor release can break their APIs. Pin exact versions.

## ✨ Why AcidCat

An application has many front doors: its UI, a command line, an MCP server for AI agents, an HTTP API. Each one usually reimplements the same operations with its own names, validation and errors, and they drift apart.

AcidCat lists those operations once, in a **catalog**, and serves that one catalog through many **surfaces**. Every surface takes the same input, returns the same failures and shows each client only what it is allowed to use.

| Surface | The capability `aircon.power.set` becomes |
| --- | --- |
| 💻 Command line | `home aircon power set --on` |
| 🤖 MCP server | the tool `aircon_power_set` |
| 🌐 WebMCP | the browser tool `aircon.power.set`, called in your web page as the signed-in user |
| 🔌 HTTP | `POST /capabilities/aircon.power.set` |
| ⚡ Cap'n Proto | `Session.startCall("aircon.power.set", …)` over binary RPC (or typed `ApiService.airconPowerSet(…)` from `acid-cat generate capnp`) |
| 🧩 Your language | a handle, for example `execute({ on: true })` in TypeScript, `session.invoke("aircon.power.set", input, &cancel)` in Rust, `session.Invoke(ctx, "aircon.power.set", input)` in Go, or `session.invoke(cancel, "aircon.power.set", input)` in Blood |

## 🌬️ Example

### 1. Write the catalog

Declare each capability in code: its schemas, its targets and the function that runs it. These declarations are the catalog. With the TypeScript core and Zod:

```ts
// aircon.ts
import { defineApp, defineCapability, fail, ok } from "@acid-cat/core-ts";
import type { ToJsonSchema } from "@acid-cat/core-ts";
import { z } from "zod";

const unit = { online: true, on: false };

const powerSet = defineCapability({
  id: "aircon.power.set",
  description: "Turn the unit on or off.",
  audience: ["cli", "mcp"],
  destructive: true,
  idempotent: true,
  input: z.object({ on: z.boolean() }),
  failures: { Offline: z.object({ _tag: z.literal("Offline") }) },
  run: ({ on }) => {
    if (!unit.online) return fail({ _tag: "Offline" });
    unit.on = on;
    return ok(null);
  },
});

export const aircon = defineApp({
  title: "Air conditioner",
  targets: { cli: { surfaces: ["cli"] }, mcp: { surfaces: ["mcp"] } },
  capabilities: [powerSet],
});

export const toJsonSchema: ToJsonSchema = (schema) => {
  if (!(schema instanceof z.ZodType)) throw new Error("Only Zod schemas.");
  return z.toJSONSchema(schema, { target: "draft-2020-12" });
};
```

At build time, write the catalog as JSON and check it:

```ts
// catalog.ts
import { writeFile } from "node:fs/promises";
import { renderCatalog } from "@acid-cat/core-ts";
import { aircon, toJsonSchema } from "./aircon.ts";

await writeFile("aircon.acidcat.json", renderCatalog(aircon, { toJsonSchema }));
```

```sh
node catalog.ts
acid-cat check aircon.acidcat.json
```

When a catalog file has another owner, such as a Pkl module or another program, see [The catalog file and the build](#-the-catalog-file-and-the-build).

### 2. Serve it

```ts
// cli.ts
import { cliMain } from "@acid-cat/core-ts";
import { aircon, toJsonSchema } from "./aircon.ts";

cliMain(aircon, { name: "home", version: "0.1.0", context: {}, toJsonSchema });
```

```sh
$ node cli.ts aircon power set --on
$ echo $?
0
```

`aircon.power.set` has no output schema, so the command line writes nothing for it. Pass the same `aircon` to `mcpStdioMain` for an MCP server, or to `httpHandler` for an HTTP API. MCP clients get `destructiveHint` and `idempotentHint`, so an agent knows to ask before it turns the unit off.

## 🧱 The catalog file and the build

The canonical catalog file (`*.acidcat.json`) is AcidCat's emitted intermediate representation (IR) and build-time contract. Every tool and generator reads it at build time.

1. Always author the catalog in one expressive source — a core's code, a [Pkl](packages/catalog/pkl) module, or a [catalog library](packages/catalog) in TypeScript, Python, Go, Rust or Blood — so types stay DRY, reusable and statically checked, then emit `acidcatgen/*.acidcat.json`. Avoid authoring or editing `*.acidcat.json` directly in JSON unless unavoidable (for example, negative JSON test inputs for `acid-cat check`).
2. With one program in one language, handler types come from the core's declarations, as in the example above.
3. Other programs generate their declarations and types from `*.acidcat.json` at build time with `acid-cat generate <core>`, and write only the handlers.
4. Put AcidCat-generated files in `acidcatgen/` (`*.acidcat.json` emitted from a source, generated core bindings, Cap'n Proto or Protobuf schemas and lockfiles) and add `**/acidcatgen/** linguist-generated=true` to `.gitattributes` so generated files stay separate from hand-written source.
5. The build fails when a program drifts from the catalog file: tests compare the rendered catalog byte for byte, and `acid-cat generate <core> … --check` catches stale generated files.
6. The [generators](packages/cli/README.md#generate) share repeated schemas and keep each declaration name.
7. No program reads the catalog file at run time.

In the [air conditioner example](examples/aircon/README.md#the-catalog), a Pkl module owns `acidcatgen/aircon.acidcat.json`, and the core-ts, core-effect, core-rust, core-go and core-blood programs generate their declarations into `acidcatgen/`:

```sh
acid-cat generate ts acidcatgen/aircon.acidcat.json --out core-ts/acidcatgen/catalog.ts
```

The core-ts program spreads each generated declaration and adds its handler ([`core-ts/unit.ts`](examples/aircon/core-ts/unit.ts)):

```ts
import * as catalog from "./acidcatgen/catalog.ts";
// …

const capability = capabilitiesFor<Context>();
// …

export const powerSet = capability({
  ...catalog.airconPowerSet,
  run: ({ on }, { context }) => change(context.unit, { power: on }),
});
```

See [`acid-cat generate`](packages/cli/README.md#generate) for the generated output of each core.

## 🧭 How it works

| Part | What it is |
| --- | --- |
| Catalog | The JSON contract, written from a core, a [catalog library](packages/catalog), or [Pkl](packages/catalog/pkl), and checked at build time |
| Target | A group of clients (such as `cli` or `mcp`), its surfaces, and the subset of the catalog it can use |
| Surface | One way for clients to reach a target: CLI, MCP, WebMCP, HTTP, Cap'n Proto, or a [programmatic surface](spec/surfaces/programmatic.md) in TypeScript, Rust, Go or Blood ([spec](spec/surfaces/README.md)) |
| Core | A library that runs capabilities and serves each target's surfaces |
| `acid-cat conform` | Conformance runner that tests a live program through each protocol surface and checks joint session traces against the TLA+ lifecycle models |

## 🧳 Features

- The [TypeScript catalog library](packages/catalog/typescript/README.md#standard-json-schema) accepts plain JSON Schema and Standard JSON Schema, including Zod 4.
- Each target sees only its own capabilities, [input properties](spec/catalog.md#input-property-audience) and events ([example](examples/aircon/README.md#command-line-only)).
- [Scopes and guards](spec/catalog.md#access) control availability, calls and subscriptions on every core.
- A checker can return a [negative verdict](spec/invocation.md#verdicts) with its full report, CLI exit code 1 and MCP `isError: true`.
- Failures are typed data declared by tag. Unexpected errors become `internal`, and handlers can return call failures such as `unavailable`, `unauthenticated` (HTTP 401), `forbidden` (HTTP 403) and `rate-limited` (HTTP 429, with optional `retryAfterSeconds` emitted as `Retry-After`) on mixed-visibility targets ([invocation](spec/invocation.md#call-failures), [HTTP](spec/surfaces/http.md#requests), [MCP](spec/surfaces/mcp.md#tools)).
- Events stream occurrences over the CLI, MCP (push, poll and webhook delivery), HTTP (SSE and WebSockets), Cap'n Proto (`EventSink -> stream` with bounded ring-buffer truncation), TypeScript, Rust, Go and Blood ([events](spec/events.md), [WebSockets](spec/surfaces/http.md#websocket-events), [Cap'n Proto](spec/surfaces/capnp.md#events)).
- The [HTTP surface](spec/surfaces/http.md#availability-and-state) serves capability state snapshots (`GET /capabilities/{id}/state`), a multiplexed SSE stream of live availability and state updates (`GET /capabilities/stream`), and optional [stateless binary Cap'n Proto payloads](spec/surfaces/http.md#binary-capn-proto-payloads) (`application/capnp`) on `POST /capabilities/{id}` across all five cores.
- The [Cap'n Proto surface](spec/surfaces/capnp.md) serves binary RPC with optional packed framing over TCP+TLS 1.3 (ALPN `acidcat-capnp`, with single-port HTTP/2 + HTTP/1.1 + Cap'n Proto TLS ALPN multiplexing), Unix domain sockets, and WebSocket binary framing (`acidcat.capnp.v1`) across all five cores with Gate-authenticated typed calls and events, cancellable single RPCs, [compact typed occurrences](spec/surfaces/capnp.md#typed-occurrences) in batches of up to 128, 1-RTT promise pipelining, `ActiveCall` cancellation (`finishAfterCancel`), streaming attachments, and `acid-cat generate capnp` typed schemas (including `--messages-only` for pure structs and enums without RPC interfaces) and [codec bindings](packages/cli/README.md#generate) with deterministic ordinal lockfiles ([schema](schemas/acidcat.capnp), [example](examples/aircon/README.md)).
- `acid-cat generate proto` writes pure-message `proto3` schemas with deterministic field-number lockfiles (`*.proto.lock.json`) and optional `--nanopb` static-bounds `.options` files for zero-`malloc` C/C++ microcontrollers ([CLI](packages/cli/README.md#generate)).
- TCP and Unix sockets support optional [stateless or streaming Zstandard compression](spec/surfaces/capnp.md#zstandard-framing) in all five cores.
- The [Go client](packages/core-go/README.md) decodes Cap'n Proto results with `InvokeInto` and event payloads with `SubscribeAs`.
- MCP over HTTP supports [OAuth discovery](spec/surfaces/mcp.md#oauth-discovery) with catalog scopes.
- MCP servers expose provider-safe underscore tool names (`aircon.power.set` → `aircon_power_set`, max 64 characters), and support [routing headers](spec/surfaces/mcp.md#headers), a [Server Card](spec/surfaces/mcp.md#server-card) with optional signed webhooks, and [text-only tool output](spec/surfaces/mcp.md#tools).
- HTTP and MCP servers support [CORS](spec/surfaces/README.md#remote-surfaces) with optional credentials and an explicit list of response headers.
- HTTP and MCP servers can use the [request context](packages/core-ts/README.md#context-per-request) for the MCP principal and attachment owner.
- HTTP clients can [refresh credentials](spec/surfaces/http.md#credential-refresh) and retry a capability once after a 401.
- HTTP and MCP handlers decorate response headers after execution and before context disposal (`onResponse` / `.on_response` / `.OnResponse` / `HttpRequestContext.on_response`), and HTTP clients support dynamic per-request headers and response header inspection ([core-ts](packages/core-ts/README.md#context-per-request), [core-effect](packages/core-effect/README.md#services-for-each-request), [core-rust](packages/core-rust/README.md#a-context-for-each-request), [core-go](packages/core-go/README.md#http-packagescore-gohttpapi-and-packagescore-goremote), [core-blood](packages/core-blood/README.md)).
- MCP servers serve a target's [skills](spec/surfaces/mcp.md#skills) over HTTP and stdio through the MCP Skills extension (`io.modelcontextprotocol/skills`), including zero-YAML pre-parsed skills for edge runtimes (`defineSkill` in [core-ts](packages/core-ts/README.md#mcp-skills), `App.skill` in [core-effect](packages/core-effect/README.md#mcp-skills)).
- [WebMCP](spec/surfaces/webmcp.md) lets browser agents call a page's capabilities directly with the user's session and capability hint annotations.
- [Output views](spec/surfaces/cli.md#output-views) let the CLI write part of a validated result as text or JSON.
- The CLI [generic commands](spec/surfaces/cli.md#commands) `callCapability`, `listCatalog` and `watchEvent` have names that no command or alias can have, and a target can [rename, remove or hide](spec/surfaces/cli.md#generic-commands) them.
- The [command line](spec/surfaces/cli.md) supports configurable `options.cli.flagCase` (`"exact"`, `"kebab"`, `"any"`), descriptive `--help` flag listings with canonical-JSON defaults, [flag sets](spec/surfaces/cli.md#flag-sets) for nested object inputs, [aliases with positional arguments and subcommands](spec/surfaces/cli.md#aliases), JSON or human output with shared failure-tag formatters, Ctrl+C cancellation, [document outputs](spec/surfaces/cli.md#documents), automatic [pagination](spec/surfaces/cli.md#pages), [`--where` filters](spec/surfaces/cli.md#filters), and positional `-` for literal paths or [standard input](spec/surfaces/cli.md#standard-input).
- A program can run some capabilities locally and [forward](spec/invocation.md#forwarding) the rest to another provider, such as an HTTP client, a session, or a lazy provider, including typed calls, handles and event subscriptions on generated declarations in TypeScript and Effect.
- Servers are CLI capabilities themselves (such as `aircon serve --capnp 0` for HTTP and Cap'n Proto and `aircon mcp` for stdio in the [example](examples/aircon/README.md#serve-the-unit)). They listen on a TCP port (plain HTTP or HTTPS with TLS 1.3), a Unix socket, or a custom listener, finish accepted calls on shutdown, and end open subscriptions as complete.
- TypeScript web handlers embed in frameworks and edge runtimes with public WebSocket upgrade screening (`screenWebSocket`), `closing` shutdown signals, origin predicates, and `await using` disposal ([core-ts](packages/core-ts/README.md#serve-on-nodejs), [core-effect](packages/core-effect/README.md#serve-on-nodejs), and [`@hebilicious/acidcat-nuxt`](https://github.com/Hebilicious/acidcat-nuxt) for Nuxt 4.7 and Nuxt 5).
- Sessions give capability and event handles through the [programmatic surface](spec/surfaces/programmatic.md) ([TypeScript](spec/surfaces/typescript.md), [Rust](spec/surfaces/rust.md), [Go](spec/surfaces/go.md), [Blood](spec/surfaces/blood.md)).
- The TypeScript cores keep `ws`, `yaml` and `capnp-es` as optional peer dependencies of the entries that use them, so an application installs only the ones that its entries import ([core-ts](packages/core-ts/README.md), [core-effect](packages/core-effect/README.md)).
- [Attachments](spec/extensions/attachments.md) pass binary data out of band through a streaming `AttachmentStore` across HTTP (`/attachments`), CLI file and stdin flags, MCP `attachment://` resources, and language sessions ([example](examples/aircon/README.md#attachments), [core-ts](packages/core-ts/README.md#attachments), [core-effect](packages/core-effect/README.md#attachments), [core-rust](packages/core-rust/README.md#attachments), [core-go](packages/core-go/README.md#attachments), [core-blood](packages/core-blood/README.md)).
- Custom APIs, such as GraphQL, call the same capabilities through a session ([examples](examples/aircon/README.md#apis)).

## 📚 Specification

AcidCat is a specification first. The packages here are one implementation of it.

| Document | Contents |
| --- | --- |
| [Overview and vocabulary](spec/README.md) | The terms used in every document |
| [Catalog](spec/catalog.md) | Targets, capabilities, events, types, the catalog of a target, canonical form |
| [Invocation](spec/invocation.md) | Outcomes, availability, sessions, cancellation |
| [Events](spec/events.md) | Subscriptions, occurrences, resuming |
| [Surfaces](spec/surfaces/README.md) | The programmatic surface and its TypeScript, Rust, Go and Blood mappings, WebMCP, MCP, CLI, HTTP, Cap'n Proto |
| [Extensions](spec/extensions/README.md) | Attachments, pagination, filters |
| [Conformance](spec/conformance.md) | How to test a catalog and an implementation |

## 📦 Packages

| Package | Use |
| --- | --- |
| [`@acid-cat/cli`](packages/cli) | 🛠️ `acid-cat check`, `format`, `generate`, `target` and `conform` |
| [`@acid-cat/core-ts`](packages/core-ts) | 🟦 Core in plain TypeScript, with any Standard Schema library |
| [`@acid-cat/core-effect`](packages/core-effect) | ⚡ Core in Effect, with Effect Schema |
| [`acid-cat-core`](packages/core-rust) | 🦀 Core in Rust, on Tokio or `wasm32-unknown-unknown` (`default-features = false`). No WebMCP |
| [`core-go`](packages/core-go) | 🐹 Core in Go. No WebMCP |
| [`acidcat.core`](packages/core-blood) | 🩸 Core in Blood (pre-alpha on Blood `0.0.20`). No WebMCP |
| [`acidcat.catalog`](packages/catalog/blood) | 🩸 Catalog library for Blood |
| [`acidcat.jsonschema`](packages/jsonschema-blood) | 🩸 JSON Schema 2020-12 validator for Blood |
| [`acidcat.capnp`](packages/capnp-blood) | 🩸 Cap'n Proto wire format, Zstandard framing and Level 1 RPC runtime for Blood |
| [Catalog libraries](packages/catalog) | ✍️ Write a catalog in TypeScript, Python, Go, Rust, Blood or Pkl |

You do not need these packages: any program that follows the [specification](spec/README.md) and passes `acid-cat conform` is an implementation. [packages/README.md](packages/README.md) lists every package and compares the cores.

## 🤖 Agent skill

[`skills/acid-cat`](skills/acid-cat/SKILL.md) teaches coding agents to build with AcidCat:

```sh
gh skill install Hebilicious/acidcat acid-cat
```

The MCP server of the site, `https://acidcat.hebilicious.workers.dev/mcp`, also serves this skill through the MCP Skills extension.

## 🗺️ Roadmap

- [x] `acid-cat conform`: test a running implementation through each protocol surface (plus the private [`@acid-cat/core-suite`](packages/core-suite/README.md) multi-core harness for language surfaces, forwarding, blocking CLI interrupts and per-request context)
- [x] TLA+ [lifecycle models](model/README.md#lifecycle-models) (`Session.tla`, `FixtureSession.tla`, `Forwarding.tla`, `PollLease.tla`, `Webhook.tla`), with `acid-cat conform` checking joint traces against them across every surface ([conformance](spec/conformance.md#the-lifecycle-of-sessions))
- [x] Cores in TypeScript: `@acid-cat/core-ts` and `@acid-cat/core-effect`
- [x] A core in Rust: `acid-cat-core`
- [x] A core in Go: `packages/core-go`
- [x] A core in Blood: `packages/core-blood`
- [x] [Cap'n Proto surface](spec/surfaces/capnp.md) across `core-ts`, `core-effect`, `core-rust`, `core-go` and `core-blood`, with `acid-cat generate capnp` and `acid-cat conform --capnp`
- [ ] Cores in more languages
- [x] Documentation site at [acidcat.hebilicious.workers.dev](https://acidcat.hebilicious.workers.dev) ([`site/`](site/README.md)), built with [vaporpress](vaporpress/README.md) and served to agents through AcidCat
- [ ] Move vaporpress to a repository of its own

## 🛠️ Development

[proto](https://moonrepo.dev/proto) installs the tools in `.prototools`, and [Moon](https://moonrepo.dev) runs the tasks:

```sh
proto install
pnpm install
moon run verify   # every check and test, as in CI
```

| Command | Use |
| --- | --- |
| `moon run :test` | Test all packages |
| `moon run lint` | Lint all TypeScript, check Rust formatting with `cargo fmt`, check Go formatting with `gofmt`, and check and lint all Blood packages |
| `moon run examples` | Write every catalog in canonical form |
| `moon run model:generate` | Write the cases of the [formal model](model/README.md) into each core |
| `moon run model:lifecycle` | Check the TLA+ [lifecycle models](model/README.md#lifecycle-models) (sessions, fixture holds, forwarding, poll leases and webhook subscriptions) with everystate |
| `moon run explore:run` | Run the on-demand Ephyra explorer over CLI, concurrent schedules and catalog libraries ([`explore/`](explore/README.md)) |
| `moon run site:dev` | Serve the [site](site/README.md) locally |
| `moon run benchmarks:cores` | Compare generated code and runtime costs across [four cores](benchmarks/README.md#core-benchmarks) |
| `gh workflow run benchmark.yml` | Benchmark vaporpress against VitePress, Astro Starlight and Nuxt Docus ([`benchmarks/`](benchmarks/README.md)) |

Pull requests are squash-merged, with titles like `fix(catalog): reject duplicate ids`. Releases: see [Publishing](packages/README.md#publishing).
