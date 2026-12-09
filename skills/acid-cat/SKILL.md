---
name: acid-cat
license: MIT
description: |
  Build an application with AcidCat: write its catalog (in Pkl, with a catalog library, or from the code of a core), implement its capabilities and events with a core (@acid-cat/core-ts, @acid-cat/core-effect, the Rust crate acid-cat-core, the Go module github.com/Hebilicious/acidcat/packages/core-go), serve them through surfaces (MCP through HTTP or stdio, HTTP, command line, WebMCP), and test them with acid-cat check and acid-cat conform. Use when a repository depends on @acid-cat/*, acid-cat-core, or packages/core-go, has a *.acidcat.json catalog or a Pkl module that amends Catalog.pkl, or when the user asks to add a capability, a target or a surface, to expose an application to agents through MCP or WebMCP, or to give it a command line or an HTTP API.
---

# AcidCat

AcidCat describes what an application can do in one document, the **catalog**, and serves that one catalog through many **surfaces**: MCP, WebMCP, the command line (CLI), HTTP, and languages such as TypeScript, Rust and Go. A **target** is a group of clients and what they can use. The catalog lists the surfaces of each target, and each surface serves only the catalog of its target. A **core** runs your providers and serves the surfaces of each target. `acid-cat conform` tests each protocol surface from outside, and tests each language surface through a JSON-lines adapter (`--language`).

The specification is at https://github.com/Hebilicious/acidcat/tree/main/spec. Read its vocabulary before you name things: https://github.com/Hebilicious/acidcat/blob/main/spec/README.md#vocabulary.

## Rules

- **The catalog is the contract.** Change the catalog first, then the code. A capability that is not in the catalog does not exist for a client.
- **Prefer a source to JSON by hand.** Write the catalog as a Pkl module that amends `Catalog.pkl`, a program with a catalog library, or the code of the application when a core writes the catalog, and let the tool write the JSON. A source finds errors, shares types and gives the canonical form. JSON by hand is allowed: then run `acid-cat check --strict` and `acid-cat format --write` after each change. When a catalog has a source, never change its JSON: change the source, and write the JSON again.
- **Ids are names, not versions.** An id is two or more segments with dots between them: `aircon.power.set`. Each segment matches `[a-z][a-z0-9]*(-[a-z0-9]+)*`. Do not change the meaning of an id. Give a new meaning a new id.
- **Each audience is explicit.** A capability or an event with no audience is available to no target. Give agents (`mcp` and WebMCP targets) only the capabilities that they must have.
- **Give the hints that are true.** `readOnly`: a call changes nothing. `destructive`: `true` if a call can delete or overwrite something, `false` if a call only adds things. `idempotent`: a second call with the same input has no more effect. Each hint is optional. The MCP and WebMCP surfaces give them as `readOnlyHint`, `destructiveHint` and `idempotentHint`, and agent clients use them to decide when to ask the user before a call.
- **A failure is data.** Declare each failure that a capability can return, by tag, in `failures`. A failure value has its tag in `_tag`. A defect (an exception) becomes the call failure `internal`, and its details stay on the server. To say that the call did not run, for example `unavailable` with a reason, end it with a call failure: each surface gives the client its kind and its message.
- **Inputs carry no identity.** No user id, token or credential in an input. The session holds the identity of the client.
- **Descriptions are for people and for agents.** In one sentence, tell what the capability does, or what the event is and when it happens. Add the effects that stay after a cancellation. Do not repeat the audience, the schemas or the failures.
- **The core validates each input.** Do not validate the input again in `run`. Put each constraint in the schema (`minimum`, `maxLength`, `enum`, …) so that the catalog, the agents and the validation agree.

## Where the catalog comes from

The catalog file (`*.acidcat.json`) is the input of the build of each program. One owner writes the file. Each other program generates its declarations from the file. No program reads the file when it runs.

With one program in one language, write nothing two times: the types of each handler come from the declarations of the core. Never declare the capabilities of a catalog file again with a schema library and compare two catalogs: each schema library writes JSON Schema in its own way.

| Owner of the catalog file | Command that writes the file |
| --- | --- |
| The code of one core: the core writes the catalog from its capabilities | `renderCatalog(app, { toJsonSchema })` (core-ts), `App.render(app)` (core-effect), `app.render_catalog()` (core-rust), `app.RenderCatalog()` (core-go) |
| A Pkl module | `pkl eval <module>`, then `acid-cat format --write` |
| A program with a catalog library | The program of the library |

Each program that does not own the file runs `acid-cat generate catalog.acidcat.json --core <core> --out <file>` at build time, with `--core effect` (core-effect), `--core ts` (core-ts), `--core rust` (core-rust) or `--core go` (core-go). The generated file holds a declaration for each capability and each event, with every member except the handler, the named types, and the settings of the application: the title, the description, the targets with their options, and the types of `$defs`. Each schema in the generated file carries the JSON Schema of the catalog, so the catalog that the program writes equals the file byte for byte. Commit the generated file. In CI, run the command with `--check`, and compare the catalog that the program writes with the file byte for byte.

- core-effect: spread each declaration and add the handler with `Capability.make` and `Event.make`. The generated file imports only `effect` and `@acid-cat/core-effect`. If Effect cannot express a schema, or the schema has an object with `additionalProperties: false`, the generated file checks the value with its own code, with the keywords of core-ts below.
- core-ts: spread each declaration and add the handler with `capabilitiesFor` and `eventsFor`. The generated file checks each value with its own code, needs no `toJsonSchema`, and imports only `@acid-cat/core-ts` and `@acid-cat/spec-ts`. It supports the keywords `type`, `enum`, `const`, `$ref`, `allOf`, `anyOf`, `oneOf`, `not`, `if`, `then`, `else`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`, `minLength`, `maxLength`, `pattern`, `properties`, `patternProperties`, `additionalProperties`, `propertyNames`, `required`, `minProperties`, `maxProperties`, `dependentRequired`, `dependentSchemas`, `items`, `prefixItems`, `minItems`, `maxItems`, `uniqueItems`, `contains`, `minContains` and `maxContains`, and treats `format`, `contentMediaType`, `contentEncoding` and `contentSchema` as annotations. For another keyword, every core writes no file and exits with 1.
- core-rust: include the file with `#[rustfmt::skip] #[path = "catalog.generated.rs"] mod catalog;`. Each declaration is a function that returns a `Capability` or an `Event`; a capability with state takes its state source as an argument. Add the availability and finish each one with `run` or `subscribe`. Add each one to `catalog::application()`, which returns the `App` with the title, the description, the targets and the types, in the order that the command line lists them. The byte comparison finds a capability that the program does not add. Each schema is a Rust type with `serde`: a struct, an enum of strings, `Vec`, `Option` for a property that is not required, or a named type for a `$ref`. A schema with no Rust form is `serde_json::Value`. The failures of a capability are one enum with `#[serde(tag = "_tag")]`, so the Rust type of a failure has no `_tag` field, even when its schema lists `_tag`. The core checks each value against the JSON Schema of the catalog, and decodes a whole number such as `2.0` into an integer field. The program needs `serde`, `serde_json`, and `tokio` for a state source.
- core-go: generate `package catalog` into a subdirectory such as `catalog/catalog_generated.go` (the output already matches `gofmt`). Each declaration is a generic constructor such as `catalog.AirconPowerSet[C]()` or `catalog.AirconStatusGet(stateFn)` that carries the JSON Schemas of the catalog. Add availability and finish each one with `.Run(...)`, `.Subscribe(...)` or `.TrySubscribe(...)`, then add each one to `catalog.Application[C]()` in the order that the command line lists them. Each schema is a Go struct, typed string constant enum, slice, pointer for optional fields, `acidcat.Nullable[T]` for nullable primitives, or `any` for schemas with no Go form. Failure sets are sealed interfaces embedding `acidcat.Failure`, with `FailureTag() string` on each struct and a `DecodeFailure…` helper.

A declaration can also carry a JSON Schema that you write. The core then writes the schema unchanged. In core-ts, `withJsonSchema(schema, jsonSchema)`. In core-effect, `App.withJsonSchema(jsonSchema)` on an Effect schema. In both, put the types that the JSON Schema refers to in its `$defs`. In core-rust, `input_schema`, `output_schema`, `failure_schemas`, `state_schema` and `payload_schema`, with each type of `$defs` in `App::r#type`. In core-go, `InputSchema`, `OutputSchema`, `FailureSchemas`, `DeclaredState`, `WithStateSchema` and `PayloadSchema`, with each type of `$defs` in `App.Type`.

Commit the source and the JSON together. Add a check to the build that writes the JSON again and fails when it differs.

## Choose a core

| Core | Package | Style |
| --- | --- | --- |
| TypeScript | npm `@acid-cat/core-ts` | A capability returns a promise. Schemas are any Standard Schema library, for example Zod |
| Effect | npm `@acid-cat/core-effect` | A capability is an Effect program with Effect Schema. Sessions are scopes, services are layers |
| Rust | crates.io `acid-cat-core` | A capability is an async function on Tokio (default `native` feature), or portable async on `wasm32-unknown-unknown` (`default-features = false`) with `Session`, `HttpSurface`, and `http::ws` framing. Schemas come from types that derive `serde` and `schemars::JsonSchema`. It serves MCP, HTTP and the CLI, not WebMCP |
| Go | Go `github.com/Hebilicious/acidcat/packages/core-go` | A capability is a Go function taking `context.Context`. Schemas come from Go types with `json` and `acidcat` tags, or carried JSON Schemas. It serves MCP, HTTP and the CLI, not WebMCP |

A core in another language follows the specification and passes `acid-cat conform`. It does not use these packages.

## Add a capability

1. Add it to the source of the catalog: id, description, audience, input, output, failures, `readOnly`, `destructive`, `idempotent`, `state`.
2. Implement it in the core. See [references/cores.md](references/cores.md) for each core.
3. Write the JSON of the catalog again, and run `acid-cat check --strict <catalog>`. Run `acid-cat generate` again for each program that generates its declarations.
4. Run the tests of the application, and `acid-cat conform` for each surface that the application serves.

## Add an event

An **event** is a thing that happens in the application, that clients follow, for example `aircon.status.changed`. A client subscribes with an input, and gets an **occurrence** each time that the thing happens. Use an event when clients must know about a change as it happens. Use a capability for a call that gives one result.

1. Add it to `events` in the source of the catalog: id, description, audience, input, payload. In Pkl: `events { ["aircon.status.changed"] { … } }`. In a catalog library: `event(id, …)`.
2. Obey the rules: the id is not also the id of a capability. The input and the payload are objects: `"type": "object"`, or a `$ref` to a type that is an object. Put a filter in the input, for example `{ "room": … }`. Put a failure of the source in the payload, as a union with a `_tag`.
3. Implement it in the core: in core-ts, `defineEvent` with a `subscribe` that gives an async iterable; in core-effect, `Event.make` with a `subscribe` that gives a `Stream`; in core-rust, `Event::new(…).subscribe(…)` that gives a `Stream`; in core-go, `acidcat.NewEvent(…).Subscribe(…)` or `.TrySubscribe(…)`. See [references/cores.md](references/cores.md).
4. Write the JSON of the catalog again, and run `acid-cat check --strict <catalog>`. The catalog of a target has the events whose audience has the target.

To keep old clients working, add members to a payload, and do not remove or change members. [spec/events.md](https://github.com/Hebilicious/acidcat/blob/main/spec/events.md) tells how subscriptions, occurrences and cursors work. The document of each surface tells how it serves them. The WebMCP surface does not serve events. To follow an event in your own API, with a GraphQL subscription, a Cap'n Web callback or an Elysia stream of server-sent events, see [references/surfaces.md](references/surfaces.md#graphql-subscription-from-an-event).

## Serve a surface

Each target of the catalog lists its surfaces. Each surface serves the **catalog of its target**: only the capabilities and the events whose audience has the target.

| Surface | Surface | core-ts | core-effect | core-rust | core-go |
| --- | --- | --- | --- | --- | --- |
| `typescript` | Handles in TypeScript code, for a user interface | `createSession` | `Session.make`, `Handles.make`, `Handles.makeEvents` | None | None |
| `rust` | The functions of a session in Rust code | None | None | `Session::open`, then `invoke`, `subscribe`, `availability`, `state` | None |
| `go` | The methods of a session in Go code | None | None | None | `acidcat.OpenSession`, then `Invoke`, `Subscribe`, `Availability`, `State` |
| `mcp` through HTTP | An MCP server at `/mcp` | `mcpHandler` | `Mcp.toWebHandler` | `mcp::McpSurface` | `mcp.NewSurface` |
| `mcp` through stdio | A local MCP server that a client starts | `mcpStdioMain` | `NodeMcp.main` | `mcp::serve_stdio` | `mcp.ServeStdio` |
| `http` | JSON at `POST /capabilities/<id>`, SSE at `POST /events/<id>`, WebSockets at `GET /events` | `httpHandler` | `Http.toWebHandler` | `http::HttpSurface` | `httpapi.NewSurface` |
| `cli` | A command for each capability, and the aliases of the target | `cliMain` | `NodeCli.main` | `cli::cli_main` | `cli.CLIMain` |
| `webmcp` | Tools of a web page for the agents of the browser | `installWebMcp` | `WebMcp.install` | None | None |

The `typescript`, `rust` and `go` surfaces are language surfaces. Each one maps the [programmatic surface](https://github.com/Hebilicious/acidcat/blob/main/spec/surfaces/programmatic.md): a session gives a handle for each capability and an event handle for each event of its target. A handle gives an external call, which validates an input that is not trusted, and can give a typed call. A result is data. A call failure has a `kind`. The client reads the latest availability and state, and the surface tells it after each one changes. The client can miss a value between two reads. In TypeScript, availability and state are `Observable` values. In Rust, `availability` and `state` read them, and `availability_changes` and `StateWatch::changed` tell that they changed. In Go, `Availability` and `State` read them, and `AvailabilityChanges()` and `StateWatch.Changed(ctx)` tell that they changed. The client can cancel each call and each subscription.

The MCP and HTTP surfaces give web handlers. On Node.js, the server of the core serves them: `serve` from `@acid-cat/core-ts/node`, or `NodeServer` from `@acid-cat/core-effect`. In Rust, `remote::serve` of `acid-cat-core` serves them. In Go, `remote.Serve` of `packages/core-go/remote` serves them. Each server can also listen on a Unix socket. It is plain HTTP. TLS ends in the platform, before it. These servers close no idle connection, so a client never sends a request on a connection while the server closes it: do not give them an idle timeout. When a server closes, it ends each open subscription as complete, and answers each call in progress. The client or the proxy closes an idle connection. See [references/surfaces.md](references/surfaces.md) for the options and the traps of each surface.

An MCP server can also serve **skills**, instructions for agents that go with its tools ([spec](https://github.com/Hebilicious/acidcat/blob/main/spec/surfaces/mcp.md#skills)). Name the skills of a target in `options.mcp.skills` of the catalog, for example `"options": { "mcp": { "skills": ["aircon"] } }` on a target with the surface `mcp`. Each skill is a directory with a `SKILL.md`, whose frontmatter `name` is the name in the catalog. Give the skills to the application: `skills: { aircon: await readSkill(url) }` of `defineApp` (core-ts, `readSkill` from `@acid-cat/core-ts/node`, or `skill(files)` from `@acid-cat/core-ts/skills` with no file system), `skills` of `App.make` with `Skill.read(url)` or `Skill.make(files)` from `@acid-cat/core-effect/Skill` (core-effect), `App::skill(Skill::read_dir("aircon", dir)?)` (core-rust), `app.Skill(acidcat.ReadSkillDir("aircon", dir))` (core-go). The catalog has the names, not the files. See "Skills" in [references/surfaces.md](references/surfaces.md).

## Test

```sh
acid-cat check --strict catalog.acidcat.json   # the catalog conforms, and is in canonical form
acid-cat target catalog.acidcat.json mcp        # the catalog of one target
acid-cat conform --mcp http://127.0.0.1:3000/mcp --http http://127.0.0.1:3000/api \
  --cli "node cli.ts" --mcp-stdio "node mcp.ts" \
  --language "node language.ts" \
  --webmcp http://127.0.0.1:3000/page            # each protocol and language surface of a running implementation
```

`acid-cat` is the npm package `@acid-cat/cli`. `acid-cat conform` tests an implementation of the conformance fixture, not of your catalog. It tests the capabilities and the events of the fixture through each protocol surface and, with `--language "<command>"`, through a JSON-lines language-surface adapter: outcomes, call failures, availability and state, occurrences, the ends of a subscription, and cancellation. Through WebMCP, it opens the page in Chromium with a test host (Playwright installs Chromium). Through MCP, it also tests poll delivery, the Server Card when `<mcp>/server-card` gives 200, and with `--webhook-principal`, `--webhook-cert` and `--webhook-key`, webhook delivery, with the `v1a,` signatures of the keys of the card. Give the deployment under test a small poll buffer, a short minimum webhook lifetime and a small limit of webhook subscriptions, and the same values to `--poll-buffer`, `--webhook-min-ttl-ms` and `--webhook-max-subscriptions`, so that conform tests them too. Keep its lease time and its maximum webhook lifetime longer than the deadline of conform: a check uses a lease or a subscription for its whole time. To test the end of a lease, serve a second MCP server with a short lease time, and give it to `--poll-lease-mcp` with `--poll-lease-ms`. To test that stopping a server ends open subscriptions as complete, give `--stop-server "<command>"` (or `serverStop` in code). Give `--mcp-text-only <url>` and `--mcp-stdio-text-only "<command>"` to test text-only MCP servers, `--forwarded-cli "<command>"` to test a forwarded CLI against a controlled upstream server, `--cli-blocking "<command>"` to test the interrupt grace period and second-interrupt rule, and `--context-http <url>` / `--context-mcp <url>` with `--context-token` and `--context-caller` to test per-request context and release. For webhooks, the deployment trusts the test certificate, allows private networks, and takes the principal from `Authorization: Bearer <principal>`. Through MCP, conform checks the default `heartbeatMs` grant (`--mcp-heartbeat-ms`, 15 000 by default) for absent and `null` suggestions, invalid suggestions (`-32602`), and that a heartbeat comes before the deadline and no sooner than `heartbeatMs` after its request; test the exact interval after the last message in your core, with a clock that the test controls. Each check has the deadline (`--deadline`), except a property-based check, whose each run has it. In a test, give `conform()` the signal of the test (`signal: t.signal`), so that conform and the processes that it starts end with the test. When the signal aborts, `conform()` rejects with its reason and gives no report. Run it in the tests of a new core or a new surface. To read the result in code or as an agent, give `--output json` to `check` or `conform`: the report is one JSON document on standard output, with the same exit code. Do not read the text of the human output. For an application, test the capabilities through a session, and each surface through its own clients. When its MCP server serves skills, run `checkMcpSkills(url, catalog, target)` of `@acid-cat/cli` against that server in a test: it runs the skill checks of conform with your catalog. In this repository, TLA+ lifecycle models for sessions, fixture held calls and forwarding live in `model/lifecycle/` and are checked by `moon run model:lifecycle`; `acid-cat conform` also records joint session traces across every protocol and language surface and checks them with everystate against `Session.tla` and `FixtureSession.tla`.

## Forward to another program

To run some capabilities and events in this program and the others in another program, such as a server, forward their declarations to a provider: the HTTP client of the core, or a provider that wraps it. A generated declaration works with no handler. Give a handler only to what the program runs itself, and forward the rest of the generated `declarations` with one call: `forwardRest` (core-ts), `App.forwardRest` (core-effect), `App::forward_rest` (core-rust), `app.ForwardRest` (core-go). Do not keep a command outside the catalog for this. See "Forward to a provider" in [references/cores.md](references/cores.md).

## Common mistakes

- A JSON catalog that has a source, changed by hand, so that the source no longer writes it.
- A schema that is `true` or `false`. Each input, output, failure, state, payload and type in `$defs` is a JSON object, and `acid-cat check` rejects a boolean schema there. Write `{}` for any value and `{ "not": {} }` for no value. A boolean inside a schema, such as `"additionalProperties": false`, is allowed.
- An `x-mcp-header` under `items`, `anyOf`, `allOf` or a `$ref`, on a `number` property, or with a value that is not an HTTP token. MCP clients through HTTP drop that tool or event, and `acid-cat check` rejects it ([surfaces](references/surfaces.md)).
- An event payload that is a string or an array. Wrap it in an object, so that it can get new members.
- A capability for agents with no `failures`: the agent cannot tell "the unit is offline" from a defect.
- A number schema with no limits for a value that has limits. The agent sends values that the operation cannot use.
- An input with a user id. Use the session instead.
- A TLS proxy written in front of the server of a core, or `serve` from `@acid-cat/cli` used to serve an application. End TLS in the platform, and serve with the server of the core.
- A server in a container that listens on `127.0.0.1`. Set `hostname` to `0.0.0.0`.
- Writing to standard output from a capability that an MCP server through stdio serves. Standard output carries only MCP messages.
- A long operation with no cancellation. Each core cancels the call when the client goes away. Stop the work when the signal (core-ts), the fiber (core-effect), or `ctx.Done()` (core-go) is cancelled. In core-rust, the core drops the future: release resources in `Drop`. For work that must stop cleanly and give its own outcome, such as a server, declare the capability with `finishAfterCancel` (`finish_after_cancel()` in core-rust, `FinishAfterCancel()` in core-go).
- A shell loop over `--cursor` to read a collection in pages. The command line follows each `nextCursor` of a [page output](https://github.com/Hebilicious/acidcat/blob/main/spec/surfaces/cli.md#pages) itself, and `--limit` caps the total. Give the input a string `cursor` and an integer `limit` with a `maximum`, and the output an array `items` with `nextCursor`.
- A client that reads every page to find a few items, or a filter input written by hand, such as `mode`, `status` or `labels` flags. Give the input the property `where` of the [filters convention](https://github.com/Hebilicious/acidcat/blob/main/spec/extensions/filters.md), written by the catalog library from the item schema: `module.where(item)` (Pkl), `c.where(item)` (TypeScript, Python), `c.Where(item)` (Go), `c.r#where(&item)` (Rust). Filterable fields include scalars (`enum` of strings, `string`, `integer`, `number`, `boolean`) and arrays of those scalars (`=` keeps any match, `!=` keeps none, repeated `--where` requires all). The provider applies the filters before it takes the page. The command line reads `--where mode=cool,dry` and `--where fan!=auto`, lists the filterable fields in the help, and gives the same `where` to each page; each other surface takes `where` as JSON.
- A command outside the catalog, such as `serve` or `mcp` written by hand. Each command of a program comes from the catalog. Make a server a capability of the `cli` target that finishes after a cancellation, give it an alias, and make its work the function of the core: `serveUntilCancelled` of `@acid-cat/core-ts/node`, `NodeServer.serveUntilCancelled` (core-effect), `remote::serve_until_cancelled` (core-rust), `remote.ServeUntilCancelled` (core-go). The capability gets the application of its session from the core (`httpHandler(application, …)` and `runMcpStdio(application, …)` in core-ts, `yield* Session.Application` in core-effect, `call.application()` in core-rust, `call.Application()` in core-go), and gives it to the surface: do not bind the application late, and do not build it again. Serve a target that does not have this capability, so that a client of the server cannot start a server on it.
