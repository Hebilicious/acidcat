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
| 🤖 MCP server | the tool `aircon.power.set` |
| 🌐 WebMCP | a tool that a browser agent calls in your web page, as the signed-in user |
| 🔌 HTTP | `POST /capabilities/aircon.power.set` |
| 🧩 Your language | a handle, for example `execute({ on: true })` in TypeScript, or `session.invoke("aircon.power.set", input, &cancel)` in Rust |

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

The catalog file (`*.acidcat.json`) is the contract, and the input of the build of each program.

1. One owner writes the catalog file: the code of one core, a [Pkl](packages/catalog/pkl) module, or a [catalog library](packages/catalog). In the code of a core, the declarations are the catalog, and the core writes the file.
2. With one program in one language, you write nothing two times: the types of each handler come from the declarations of the core, as in the example above.
3. Each other program takes its declarations and its types from the catalog file with `acid-cat generate`, at build time. Its author writes only the handlers. Programs in more than one language share one catalog in this way. Do not declare the capabilities again with a schema library and compare two catalogs: each schema library writes JSON Schema in its own way.
4. The build fails when a program and the catalog file disagree. A test compares the catalog that the program writes with the file, byte for byte, and `acid-cat generate --check` fails for a stale generated file.
5. No program reads the catalog file when it runs. The generated file holds the schemas as code.

In the [air conditioner](examples/aircon/README.md#the-catalog), a Pkl module owns `catalog/aircon.acidcat.json`. The programs on core-ts, core-effect and core-rust generate their declarations from it, with `--core ts`, `--core effect` and `--core rust`:

```sh
acid-cat generate catalog/aircon.acidcat.json --core ts --out core-ts/catalog.generated.ts
```

The core-ts program spreads each generated declaration and adds its handler. An excerpt of [`core-ts/unit.ts`](examples/aircon/core-ts/unit.ts):

```ts
import * as catalog from "./catalog.generated.ts";
// …

const capability = capabilitiesFor<Context>();
// …

export const powerSet = capability({
  ...catalog.airconPowerSet,
  run: ({ on }, { context }) => change(context.unit, { power: on }),
});
```

The test of each program compares its catalog with `catalog/aircon.acidcat.json`, byte for byte. [`acid-cat generate`](packages/cli/README.md#generate) gives the rules of the generated file for each core.

## 🧭 How it works

| Part | What it is |
| --- | --- |
| Catalog | The contract, stored as JSON. Write it in the typed language of your choice: a core's code, a [catalog library](packages/catalog) for TypeScript, Python, Go or Rust, or [Pkl](packages/catalog/pkl). Checked at build time; programs do not read it at run time |
| Target | A group of clients, and what they can use, for example `cli` or `mcp`. The catalog lists the surfaces of each target. Each target sees only the part of the catalog that it can use, the catalog of the target |
| Surface | One way for clients to reach a target: MCP, WebMCP, the CLI, HTTP, or a language such as TypeScript or Rust. Defined in the [specification](spec/surfaces/README.md). Each language surface maps one contract with no language, the [programmatic surface](spec/surfaces/programmatic.md). The [vocabulary](spec/README.md#vocabulary) defines each term |
| Core | A library that runs your capabilities and serves the surfaces of each target |
| `acid-cat conform` | Tests a running program from the outside, through each protocol surface. The tests of each core test its language surface |

## 🧳 Features

- Each target sees only its own capabilities. A capability that writes a local file can belong to the `cli` target alone ([example](examples/aircon/README.md#command-line-only)).
- Failures are typed data, declared by tag. An unexpected error becomes the call failure `internal`, and its details stay on the server. A handler can also end a call with a call failure of its own, for example `unavailable` with a reason, and each surface gives the client that kind and that message.
- Events, such as `aircon.status.changed`, stream occurrences to subscribers over the CLI, MCP, HTTP (server-sent events and multiplexed WebSockets), TypeScript and Rust ([events](spec/events.md), [HTTP WebSocket events](spec/surfaces/http.md#websocket-events)). Through MCP, the events follow the Final text of the [MCP events extension](spec/surfaces/mcp.md#events), SEP-3415: push, poll and webhook delivery, and a heartbeat interval that the client suggests and the server grants.
- Through MCP over HTTP, an input property with `x-mcp-header` is mirrored into an `Mcp-Param-*` header, for a tool and for an event. Each server checks the `Mcp-Method`, `Mcp-Name` and `Mcp-Param-*` headers against the body, so a load balancer can route on them safely ([headers](spec/surfaces/mcp.md#headers)). `acid-cat check` rejects an `x-mcp-header` that the MCP transport forbids ([header annotations](spec/surfaces/mcp.md#header-annotations)).
- Through MCP over HTTP, each server publishes an MCP [Server Card](spec/surfaces/mcp.md#server-card) at `<MCP URL>/server-card`, so that a client can find how to connect before it connects. The card is on by default, with a name from the host and the name of the server (`com.example.aircon/aircon` for `aircon.example.com`) and the description of the catalog. The deployment can give its own name, description and URL, or turn the card off. In core-effect, `Mcp.withEvents` serves a card for your own MCP server too, with the version of its `server/discover`. A server with webhook delivery can also sign each delivery with Ed25519 keys (`v1a,` signatures beside the `v1,` HMAC), and the card gives the public keys and the egress IP ranges of the server, so that a gateway can check which server sent a delivery. Signing keys and egress ranges need the card, so a server with them and the card off fails when it starts.
- Each MCP server serves the [skills](spec/surfaces/mcp.md#skills) of its target through the MCP Skills extension, `io.modelcontextprotocol/skills`, in revision 2026-07-28, through HTTP and stdio. The catalog names the skills of a target in `options.mcp.skills`, and the application gives each skill: `skills` of `defineApp` with `skill(files)` from `@acid-cat/core-ts/skills` or `readSkill(directory)` from `@acid-cat/core-ts/node` in core-ts, `App.make({ skills })` with `Skill.make(files)` or `Skill.read(directory)` from `@acid-cat/core-effect/Skill` in core-effect, and `App::skill(Skill::read_dir(name, directory))` in core-rust. A client lists the skills with `skills/list`, with the SHA-256 digest of each file, and reads each file with `resources/read`. Each core fails before it serves when a skill has no files, no `SKILL.md`, or a frontmatter name that is not the name of the skill. `checkMcpSkills` of `@acid-cat/cli` tests the skills of a running MCP server. In the TypeScript cores, only the skill entries and the Node.js entries contain a YAML parser, so a bundle of a main entry for a browser or a Cloudflare Worker has none.
- Each MCP server can serve its tools as [text only](spec/surfaces/mcp.md#tools): with the option `textOnly` (`text_only` in core-rust), through HTTP and stdio, no tool has `outputSchema`, and a tool result gives each value once, as JSON text, with no `structuredContent`. An agent then reads each value once, which costs fewer tokens. The option is off by default.
- WebMCP lets a browser agent call your page's capabilities directly, with the user's session ([surface](spec/surfaces/webmcp.md)).
- The command line has aliases such as `home --on`, and aliases that take positional arguments, such as `aircon export status.json` ([positional arguments](spec/surfaces/cli.md#positional-arguments)), JSON or human output, and Ctrl+C cancellation. A capability that finishes after a cancellation, such as a server, stops cleanly after Ctrl+C and gives its own outcome, in a grace period that the program can set. In a pipe, it writes each result as one line of JSON, and nothing for the value of a capability with no output schema, so an agent or a script reads less text. A capability whose output schema is a string with `contentMediaType`, such as a text report, writes its value as it is, so `aircon report > status.txt` writes the file ([surface](spec/surfaces/cli.md), [document outputs](spec/surfaces/cli.md#documents)). A capability that gives a collection in pages, with a `cursor` and `nextCursor`, writes every item in one value: the command line follows the cursors itself, and `--limit` caps the total, so `aircon readings --limit 13` needs no shell loop ([page outputs](spec/surfaces/cli.md#pages)). MCP and HTTP still answer one page. A capability that takes [filters](spec/extensions/filters.md) in its input property `where` gets the flag `--where`: `aircon readings --where mode=cool --where fan!=auto --where alerts=filter,frost` keeps the readings whose `mode` is `cool`, whose `fan` is not `auto`, and whose `alerts` list contains `filter` or `frost` (repeat `--where` on a list field to require all of the values), the help lists the fields that a filter can use, and a mistyped field stops with exit code 3 ([filter flags](spec/surfaces/cli.md#filters)). Each other surface takes the same `where` as JSON, and each catalog library writes its schema from the item schema (`where` in Pkl). In the other direction, the value `-` reads a large value from standard input: a flag that takes JSON text, a string property with `contentMediaType`, and the JSON input of `call`, so `aircon status | aircon restore --status -` gives the status of one program to another. The flag keeps its own name, and `list` shows the values that accept `-` as `<json>` and `<document>` ([standard input](spec/surfaces/cli.md#standard-input)).
- A program can run some capabilities and events itself, and [forward](spec/invocation.md#forwarding) the others to a provider, the code that does the operations of a target. It gives a handler only to what it runs itself, and forwards the rest of the generated declarations with one call: `forwardRest` in core-ts, `App.forwardRest` in core-effect, and `App::forward_rest` in core-rust. One declaration forwards with `forwardCapability` and `forwardEvent` in core-ts, `Capability.forward` and `Event.forward` in core-effect, and `.forward(...)` in core-rust. The HTTP client of each core is a provider, and so is a session. The README of each core tells the model in its section "Forward to a provider". A provider that you write can wrap a client, for example to choose who calls or to change an input. A lazy provider connects on the first call, for example to start a server in the background, and can give each call its own call failure when it cannot connect. The client gets the outcome of the provider without change, and `list` shows the availability that the provider gives.
- Each command of a command line comes from the catalog, with its help, its flags and its entry in `list`. A server, or an MCP server through stdio, is a capability of the `cli` target: `aircon serve` and `aircon mcp` in the [example](examples/aircon/README.md#serve-the-unit). The handler of a capability gets the application of its session from the core, and gives it to a surface to serve another target. One function of each core is the work of a capability that serves until it is cancelled: it tells a port in use as `unavailable`, gives the URL when the server listens, and closes the server after Ctrl+C (`serveUntilCancelled` of `@acid-cat/core-ts/node`, `NodeServer.serveUntilCancelled` of `@acid-cat/core-effect`, `remote::serve_until_cancelled` of `acid-cat-core`). With the address of a server, the same program forwards the capabilities of the unit to that server, and still runs `serve` and `mcp` itself, so `aircon mcp` becomes an MCP server for a unit on another machine. The server can be on another machine, or on a Unix socket on the same machine, for example in a private data folder. Each core serves the MCP and HTTP surfaces on a port or on a Unix socket, and its HTTP client connects to both. Unix sockets work on Linux and macOS. In core-rust, the socket API exists on each system: on a system that is not Unix, the client gives `unavailable`, and `remote::serve_unix` fails with an error of kind `Unsupported`. Windows named pipes are not supported.
- In code, a session gives a handle for each capability and an event handle for each event. The [programmatic surface](spec/surfaces/programmatic.md) gives the rules of handles, outcomes, availability, state, cancellation and events for every language. The [TypeScript](spec/surfaces/typescript.md) and [Rust](spec/surfaces/rust.md) surfaces map it to their language.
- The HTTP server of each core (`serve` of `@acid-cat/core-ts/node`, `NodeServer` of `@acid-cat/core-effect`, `remote::serve` of `acid-cat-core`) closes no idle connection, so a client never sends a request on a connection at the moment when the server closes it. When a server closes, it ends each open subscription of the HTTP surface and of the MCP surface as complete, so the client sees the normal end of the stream. It cuts no other request that it accepted: a call in progress gets its answer, and the server ends each connection when both its request and its response are complete.
- `acid-cat generate` writes the declarations and the types of a catalog file for core-effect, core-ts and core-rust ([the catalog file and the build](#-the-catalog-file-and-the-build)). Each generated declaration carries the schemas of the file, and each core writes these schemas unchanged, so the catalog of each program equals the file byte for byte. A declaration that you write can also carry a JSON Schema: `withJsonSchema` in core-ts, `App.withJsonSchema` in core-effect, and the `*_schema` methods in core-rust.
- For an API you design yourself, such as GraphQL, call the same capabilities through a session ([examples](examples/aircon/README.md#apis)).

## 📚 Specification

AcidCat is a specification first. The packages here are one implementation of it.

| Document | Contents |
| --- | --- |
| [Overview and vocabulary](spec/README.md) | The terms used in every document |
| [Catalog](spec/catalog.md) | Targets, capabilities, events, types, the catalog of a target, canonical form |
| [Invocation](spec/invocation.md) | Outcomes, availability, sessions, cancellation |
| [Events](spec/events.md) | Subscriptions, occurrences, resuming |
| [Surfaces](spec/surfaces/README.md) | The programmatic surface and its TypeScript and Rust mappings, WebMCP, MCP, CLI, HTTP |
| [Extensions](spec/extensions/README.md) | Attachments, pagination, filters |
| [Conformance](spec/conformance.md) | How to test a catalog and an implementation |

## 📦 Packages

| Package | Use |
| --- | --- |
| [`@acid-cat/cli`](packages/cli) | 🛠️ `acid-cat check`, `format`, `generate`, `target` and `conform` |
| [`@acid-cat/core-ts`](packages/core-ts) | 🟦 Core in plain TypeScript, with any Standard Schema library |
| [`@acid-cat/core-effect`](packages/core-effect) | ⚡ Core in Effect, with Effect Schema |
| [`acid-cat-core`](packages/core-rust) | 🦀 Core in Rust, on Tokio. No WebMCP |
| [Catalog libraries](packages/catalog) | ✍️ Write a catalog in TypeScript, Python, Go, Rust or Pkl |

You do not need these packages: any program that follows the [specification](spec/README.md) and passes `acid-cat conform` is an implementation. [packages/README.md](packages/README.md) lists every package and compares the cores.

## 🤖 Agent skill

[`skills/acid-cat`](skills/acid-cat/SKILL.md) teaches coding agents to build with AcidCat:

```sh
gh skill install Hebilicious/acidcat acid-cat
```

The MCP server of the site, `https://acidcat.hebilicious.workers.dev/mcp`, also serves this skill through the MCP Skills extension.

## 🗺️ Roadmap

- [x] `acid-cat conform`: test a running implementation through each protocol surface
- [x] Cores in TypeScript: `@acid-cat/core-ts` and `@acid-cat/core-effect`
- [x] A core in Rust: `acid-cat-core`
- [ ] Cores in more languages
- [x] A site that publishes the documentation, the examples, the specification and the list of packages: [acidcat.hebilicious.workers.dev](https://acidcat.hebilicious.workers.dev), from [`site/`](site/README.md), built with [vaporpress](vaporpress/README.md), a framework for documentation sites in this repository: Markdown through Sätteri, Vue Vapor and Vue Router, with static pages that hydrate, and each image of a page in WebP at several widths, with its size. A click on a link changes the page in the browser, with no new document, and loads the page as a new document when a script of the page does not load. vaporpress also gives the logic of copy buttons, the table of contents and the keys of a search, with no markup and no styles. The search is a `JokiDialog` and a `JokiCommand` of joki-ui. The tabs of the docs are `JokiTabs` of joki-ui, and the groups with the same sync key keep the same choice from page to page. An inline script of `joki-ui/early` makes the tabs and the search dialog answer before the page hydrates. Each page of [Examples](https://acidcat.hebilicious.workers.dev/examples/) has a code explorer that reads the files of [`examples/`](examples/aircon/README.md) when the site is built. The site serves its own content to agents through AcidCat: an MCP server at `/mcp` that also serves the skill `acid-cat`, an HTTP API at `/api`, WebMCP tools in each page, each page as Markdown, `llms.txt`, and the `acid-cat` skill at `/.well-known/agent-skills/index.json`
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
| `moon run lint` | Lint all TypeScript, and check that all Rust has the format of `cargo fmt` |
| `moon run examples` | Write every catalog in canonical form |
| `moon run model:generate` | Write the cases of the [formal model](model/README.md) into each core |
| `moon run site:dev` | Serve the [site](site/README.md): the homepage, the documentation, the examples, the specification and the packages |
| `gh workflow run benchmark.yml` | Measure vaporpress against VitePress, Astro Starlight and Nuxt Docus on GitHub's runners, on one fixture and on the docs pages of the site. See [`benchmarks/`](benchmarks/README.md) |

Pull requests are squash-merged, with titles like `fix(catalog): reject duplicate ids`. Releases: see [Publishing](packages/README.md#publishing).
