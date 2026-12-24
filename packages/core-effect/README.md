# @acid-cat/core-effect

An AcidCat core for [Effect](https://effect.website) users. You declare capabilities and events in TypeScript, the package writes the catalog from them, and serves them through every surface: TypeScript handles, MCP, HTTP, Cap'n Proto (opt-in `@acid-cat/core-effect/Capnp` and `@acid-cat/core-effect/NodeCapnp` with optional peers `capnp-es` and `capnp-rpc`), CLI and WebMCP.

A capability is an Effect program with Effect Schema types, an event is a `Stream`, a session is a scope, services are layers, and a cancellation interrupts a fiber. Without Effect, use [`@acid-cat/core-ts`](../core-ts). This package is one implementation of the [specification](../../spec/README.md); every core has the same features and passes `acid-cat conform`.

```sh
pnpm add @acid-cat/core-effect effect
pnpm add @effect/platform-node  # only for NodeCli and NodeMcp, from @acid-cat/core-effect/node
pnpm add ws yaml  # only for the Node.js server entries and @acid-cat/core-effect/Skill
```

`effect` (version 4) and `@effect/platform-node` are peer dependencies, so the application and the core share one Effect.

`ws` and `yaml` are optional peer dependencies. Install `ws` for `@acid-cat/core-effect/node`, `@acid-cat/core-effect/NodeServer` and `@acid-cat/core-effect/NodeCapnp`. Install `yaml` for `@acid-cat/core-effect/Skill`. The main entry and `@acid-cat/core-effect/NodeCli` need neither.

## HTTP client credential refresh

Pass `headers` and `onUnauthorized: (id) => id === "auth.renew" ? Effect.succeed(false) : renew` to `Http.client`. The `renew` effect updates the token that the headers effect reads. The hook gets the capability id after a 401. Return false for sign-in and renewal calls. Otherwise refresh the credentials and return true to retry once with the same input. The client reads the headers again. A second 401 ends the call. If concurrent calls share credentials, the hook can wait for the same renewal.

## Browser credentials

Pass `cors: { credentials: true, exposeHeaders: ["X-Request-Id"] }` in the HTTP or MCP server options. Allow only trusted origins. Enable credentials for browser requests that use cookies. Set the exposed header names to the ones the page reads. If you omit the list, the server exposes the standard AcidCat headers with credentials and `*` without them.

## OAuth discovery

Set `oauth: { resource, authorizationServers }` on the MCP HTTP surface. Give the public HTTPS resource URL and the HTTPS issuer URLs. Route `/.well-known/oauth-protected-resource` and that path followed by the resource path to the same MCP handler. Check credentials in the request context. The handler serves public metadata and adds a Bearer challenge to 401 responses. It gets scopes from catalog access.

## Scopes and guards

Give `App.make` the generated `Scopes<Context.Context<Services>>` as `resolveScopes`. Set `guards` to a map from id to an array of checks. Each check reads the session services and returns a `CallFailure` or `undefined`.

The session resolves a scope on first use and keeps the result until the session closes. A denied capability is unavailable and absent from MCP tool lists. Return `unauthenticated` for missing credentials (HTTP 401) and `forbidden` for insufficient permission (HTTP 403). Guards run in order on every call or subscription. A call failure stops the chain before the handler runs.

## Quick start

```ts
// greeter.ts
import { App, Capability } from "@acid-cat/core-effect";
import { NodeCli } from "@acid-cat/core-effect/node";
import { Effect, Layer, Schema } from "effect";

const greet = Capability.make({
  id: "greeting.say",
  description: "Say hello to a person.",
  audience: ["cli"],
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ message: Schema.String }),
  run: ({ name }) => Effect.succeed({ message: `Hello, ${name}.` }),
});

export const greeter = App.make({
  title: "Greeter",
  targets: { cli: { surfaces: ["cli"] } },
  capabilities: [greet],
});

NodeCli.main(greeter, Layer.empty, { name: "greeter", version: "0.1.0" });
```

```sh
$ node greeter.ts greeting say --name Ada
{
  "message": "Hello, Ada."
}
```

To serve the same capability through MCP or HTTP, add a target with that surface and use a module from [Serve the capabilities](#serve-the-capabilities).

## Write capabilities

```ts
import { App, Capability } from "@acid-cat/core-effect";
import { Effect, Schema } from "effect";

const Offline = Schema.TaggedStruct("Offline", {});

export const aircon = App.make({
  title: "Living-room air conditioner",
  targets: { cli: { surfaces: ["cli"] }, mcp: { surfaces: ["mcp"] } },
  capabilities: [
    Capability.make({
      id: "aircon.power.set",
      description: "Turn the unit on or off.",
      audience: ["cli", "mcp"],
      input: Schema.Struct({ on: Schema.Boolean }),
      failures: [Offline],
      run: ({ on }) => Unit.setPower(on), // an Effect that can fail with Offline
    }),
  ],
});
```

`Capability.make` options:

- `input`: a `Schema.Struct`, or a `Schema.Union` of structs (written as an object schema). With no `input`, `run` gets the raw object as a `Capability.NoInput`.
- For a checker, import `Verdict` from `@acid-cat/core-effect`. Return `Effect.succeed(Verdict.positive(report))` when the check passes and `Effect.succeed(Verdict.negative(report))` when it finds a problem. Both use the declared output schema. Read the [verdict](../../spec/invocation.md#verdicts) with `session.outcome` for decoded input or `session.callOutcome` for external input.
- With `input: Schema.Struct({ path: Schema.String, strict: Schema.optionalKey(Schema.Boolean) })`, set `inputPropertyAudience: { strict: ["cli"] }` to offer `strict` only to the `cli` target. Every target of the capability can send `path`. Other targets omit `strict`. A call that supplies a hidden property fails with `invalid-input` before decoding.
- For numbers, use `Schema.Finite` or `Schema.Int`. `Schema.Number` accepts `Infinity` and `NaN`, which JSON cannot hold.
- `failures`: `Schema.TaggedStruct`s. The tag is the catalog's failure tag.
- `run` can also fail with a `Session.CallFailed`, for example `new Session.CallFailed({ kind: "unavailable", message: "The pump is starting." })`. Each surface gives the client that call failure, with its kind and its message.
- `readOnly`, `destructive`, `idempotent`: optional [hints](../../spec/catalog.md#capabilities).
- `availability`: an optional Effect that gives a `SubscriptionRef` of availability values. Without it, the capability is always available.
- `state`: an optional `{ schema, value }`, the [state](../../spec/invocation.md#state) schema and an Effect that gives a `SubscriptionRef`. The schema must encode synchronously, because a handle's `getSnapshot` is synchronous; otherwise `Handles.make` fails and names the capability.
- An `identifier` annotation on a shared type makes it a named type in `$defs`.
- A capability that takes [filters](../../spec/extensions/filters.md) has the input property `where`: an array of a union of filters, one for each filterable field of the items. Write its schema with a catalog library, such as `catalog.where(reading)` of `@acid-cat/catalog`, and [generate the declarations](#write-the-catalog): the input is then an Effect Schema with a union of structs, one for each field. `App.whereMatches(where, item)` tells whether an item matches each filter, so `run` can filter a list before it takes a page:

  ```ts
  ...catalog.airconReadingsList,
  run: ({ limit = 10, cursor = "0", where }) => {
    const matching = READINGS.filter((reading) => App.whereMatches(where, reading));
    const first = Number(cursor);
    return Effect.succeed({ items: matching.slice(first, first + limit), nextCursor: first + limit < matching.length ? String(first + limit) : null });
  },
  ```

  A provider that reads a database gives the filters to its query.

The result keeps the literal type of `id` (`typeof powerSet.id`), and requires the services that `run`, `availability` and `state` need.

### Read the session's target

`yield* Session.Target` gives the session's [target](../../spec/invocation.md#sessions) inside a capability, availability, state or event provider. The session provides it; outside a session it is the empty string.

`yield* Session.Application` gives the application of the session, with the services of the session. Each function that takes an application also takes it, for example to [serve another target](#run-some-capabilities-forward-the-others). It needs no services, so `Http.toWebHandler(application, options)` takes no layer. Services that you provide around the surface replace the services of the session. A session of this application takes the declarations of the program in a typed call, such as `session.execute` and `session.follow`. Outside a session, it is an application with no targets.

```ts
export const whoGet = Capability.make({
  id: "who.get",
  description: "Give the target of the call.",
  audience: ["api", "mcp"],
  output: Schema.Struct({ target: Schema.String }),
  run: () => Effect.map(Session.Target, (target) => ({ target })),
});
```

### Finish after a cancellation

A cancellation interrupts the fiber of `run`. Its finalizers run, and the session waits for them. Then the call ends as `cancelled`: an interrupted fiber gives no value. With `finishAfterCancel: true`, the session does not interrupt `run`. `Session.cancelled` ends when the call is cancelled or the session closes. `run` waits for it, stops its work, and ends the call with its own outcome ([Cancellation](../../spec/invocation.md#cancellation-and-concurrency)). Use it for work that runs until a client stops it, such as a server:

```ts
export const serveApi = Capability.make({
  ...catalog.appServe,
  finishAfterCancel: true,
  run: () => Effect.scoped(Effect.andThen(Api.serve, Session.cancelled)).pipe(Effect.as(null)),
});
```

Here the scope of the server closes after the cancellation, and the call ends with `null`. Through the command line, an interrupt then ends the call with exit code 0. On Node.js, `NodeServer.serveUntilCancelled` does this work for a server, as [Run some capabilities, forward the others](#run-some-capabilities-forward-the-others) shows.

### Availability and state

A session gets each ref once, when it opens, and starts no fiber. It reads availability on each call, so a call after `SubscriptionRef.set` sees the new value. `session.changes` and `session.state(id)` follow the refs only while they run; a handle follows them only while it has listeners.

Make each ref in a layer so all sessions share it. If the source is a `Stream`, fork its follower in that layer with `startImmediately: true`, so it subscribes before the layer is built and misses nothing (for example from a `PubSub`):

```ts
import { AVAILABLE } from "@acid-cat/spec-ts";
import type { Availability } from "@acid-cat/spec-ts";
import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect";

class Connection extends Context.Service<Connection, SubscriptionRef.SubscriptionRef<Availability>>()("app/Connection") {}

const connectionLayer = Layer.effect(
  Connection,
  Effect.gen(function* () {
    const ref = yield* SubscriptionRef.make<Availability>(AVAILABLE);
    // `connectionChanges` is a Stream<Availability>. The fiber subscribes to it now, and stops when the layer is released.
    yield* connectionChanges.pipe(
      Stream.runForEach((value) => SubscriptionRef.set(ref, value)),
      Effect.forkScoped({ startImmediately: true }),
    );
    return ref;
  }),
);

export const firmwareUpdate = Capability.make({
  id: "aircon.firmware.update",
  description: "Install the latest firmware.",
  audience: ["app"],
  availability: Connection,
  run: () => Effect.succeed(null),
});
```

## Write events

`Event.make` declares an [event](../../spec/events.md). Its `subscribe` gives a `Stream` of occurrences:

```ts
import { App, Event } from "@acid-cat/core-effect";
import { Schema, Stream } from "effect";

const Status = Schema.Struct({ power: Schema.Boolean, celsius: Schema.Int }).annotate({ identifier: "Status" });

export const statusChanged = Event.make({
  id: "aircon.status.changed",
  description: "The status of the unit changed.",
  audience: ["app", "mcp"],
  input: Schema.Struct({}),
  payload: Status,
  subscribe: () => Unit.statusChanges.pipe(Stream.map((status) => ({ data: status }))),
});

export const aircon = App.make({ targets, capabilities: [powerSet], events: [statusChanged] });
```

- `input`: a `Schema.Struct`, as for capabilities. `subscribe` gets the decoded input and `resume` (the client's `cursor` and `maxAgeMs`, see [Resuming](../../spec/events.md#resuming)).
- `payload`: an object schema. With none, each occurrence's data is `{}`.
- Each stream value is an `Emitted`: `data`, and optionally `eventId`, `timestamp`, `cursor` and `truncated`. Pass the source's `eventId` when it has one; the session fills in the rest.
- Put source problems in the payload (for example a union with a `_tag`). A defect or a payload that does not match ends the subscription with `internal`; details go to the log.
- `subscribe` can also give an Effect of the stream, which fails with a `Session.CallFailed` to refuse the subscription before it starts. The client gets that call failure with its kind. The stream can fail with a `Session.CallFailed` to end a subscription that started: the client gets `internal` with its message, also before the first occurrence ([Ending](../../spec/events.md#ending)).
- Release resources with `Stream.ensuring` or a scoped resource. The stream ends on completion, cancellation (fiber interrupted) or session close ([Ending](../../spec/events.md#ending)).
- The stream starts in a session fiber before `subscribe` returns and runs until it first waits. A stream that subscribes to a `PubSub` without waiting gets every value published after `subscribe` returns; one that waits first can miss values.
- Capabilities and events share one id space. `App.document` throws on a duplicate id or a non-object payload.

## Write the catalog

```ts
import { writeFile } from "node:fs/promises";
import { App } from "@acid-cat/core-effect";

await writeFile("acidcat.catalog.json", App.render(aircon)); // canonical form
```

For a shared catalog, run the generator at build time:

```sh
acid-cat generate effect acidcatgen/aircon.acidcat.json --out acidcatgen/catalog.ts
```

Import the generated declarations and add the operations of the program. For example:

```ts
import { Capability } from "@acid-cat/core-effect";
import { airconFanSet } from "./acidcatgen/catalog.ts";

const fanSet = Capability.make({ ...airconFanSet, run: ({ speed }) => unit.setFan(speed) });
```

Use `Event.make` with the event declaration and its `subscribe` function. For a capability with state, add `value` to the generated `state`. Pass the generated `application`, the capabilities and the events to `App.make`. The generated `declarations` lists all the declarations, for [`App.forwardRest`](#forward-to-a-provider). Compare `App.render(app)` with the catalog file in a test. Run the generator with `--check` to check the committed declarations.

The generated file imports only `effect` and `@acid-cat/core-effect`. When Effect cannot express a schema of the catalog, or the schema has an object with `additionalProperties: false`, the generated file also holds the check of that schema as code, and the Effect schema runs it on each value. See [`acid-cat generate`](../cli/README.md#generate) for the keywords that these checks know.

The catalog has the JSON Schema that Effect derives from each schema. `App.withJsonSchema(jsonSchema)` gives a schema a JSON Schema that the catalog has in place of the derived one, unchanged. The schema still decodes and encodes the values. Put the types that the JSON Schema refers to in its `$defs`. The catalog moves them to its own `$defs`. A failure is still a `Schema.TaggedStruct`, because its tag comes from the struct. The generated declarations use it to carry the schemas of a catalog file, so a program does not read the file when it runs.

```ts
const input = Schema.Struct({ speed: FanSpeed }).pipe(
  App.withJsonSchema({
    type: "object",
    properties: { speed: { $ref: "#/$defs/FanSpeed" } },
    required: ["speed"],
    $defs: { FanSpeed: { enum: ["auto", "low", "medium", "high"] } },
  }),
);
```

## Serve the capabilities

| Module | Surface | Entry point |
| --- | --- | --- |
| `Session` | [Invocation](../../spec/invocation.md), [Events](../../spec/events.md) | `Session.make(app, { target })` gives a `Session<R>`, where `R` is the application's services. It has `invoke` for untrusted input by id, [typed calls](#typed-calls) and [subscriptions](#follow-events) |
| `Handles` | [TypeScript](../../spec/surfaces/typescript.md), which maps the [programmatic surface](../../spec/surfaces/programmatic.md) | For code that does not use Effect, such as a user interface. `Handles.make(app, session)` gives handles with promises and observables. `Handles.makeEvents(app, session)` gives event handles with async iterables. `Handles.open(app, layer, { target, webmcp })` opens a session (see [Handles](#handles-for-code-without-effect)) |
| `Mcp` | [MCP](../../spec/surfaces/mcp.md) | Through HTTP: `Mcp.toWebHandler(app, layer, options)`, or `Mcp.makeHandle(app, options)` for a host that builds the services itself. `Mcp.withHandshake(handler)` also serves the [`initialize` handshake of earlier revisions](../../spec/surfaces/mcp.md#earlier-revisions-through-http), from [`@acid-cat/mcp-handshake`](../mcp-handshake). Through stdio: `Mcp.serveStdio(app, options)`, and `NodeMcp.main(app, layer, options)` from `@acid-cat/core-effect/node` (see [MCP through stdio](#mcp-through-stdio)). Both run on `effect/ai/McpServer`. |
| `Http` | [HTTP](../../spec/surfaces/http.md) | `Http.toWebHandler(app, layer, options)`, or `Http.toWebHandler(app, options)` for an application that needs no services. `Http.client(base, options)` is a client of the surface, and a [provider](#forward-to-a-provider) |
| `Provider` | [Forwarding](../../spec/invocation.md#forwarding) | `Provider.Shape`, the three operations of a target, and the service `Provider.Provider`. See [Forward to a provider](#forward-to-a-provider) |
| `Remote` | [Remote surfaces](../../spec/surfaces/README.md#remote-surfaces) | `Remote.IncomingRequest` (the request head, for per-request services) and `Remote.refuse(status, message, headers)`. See [Services for each request](#services-for-each-request) |
| `Cli` | [CLI](../../spec/surfaces/cli.md) | `Cli.run(app, options)`, on `effect/cli`. `NodeCli.main(app, layer, options, args?)` from `@acid-cat/core-effect/node` runs it as a Node.js process's main program. `args` defaults to `process.argv.slice(2)` |
| `WebMcp` | [WebMCP](../../spec/surfaces/webmcp.md) | `WebMcp.install(session)`. WebMCP serves no events |
| `NodeServer` | MCP and HTTP | `NodeServer.serve(handler, options)` and `NodeServer.layer(handler, options)` serve web handlers on Node.js. See [Serve on Node.js](#serve-on-nodejs). `NodeServer.serveUntilCancelled(handler, options)` is the work of a capability that serves until its call is cancelled. See [Run some capabilities, forward the others](#run-some-capabilities-forward-the-others) |
| `NodeWebhook` | MCP | `NodeWebhook.sender(options)` sends webhook delivery requests from Node.js. See [Webhook delivery](#webhook-delivery) |

`layer` gives the capabilities' services. A web handler is `(request: Request) => Promise<Response>` and runs on Node, Bun, Deno and Cloudflare Workers. An aborted request signal cancels that request's call.

### Serve on Node.js

`NodeServer` serves web handlers with `node:http` only.

```ts
import * as NodeServer from "@acid-cat/core-effect/NodeServer";
import { Effect, Layer } from "effect";

const mcp = Mcp.toWebHandler(aircon, unitLayer, mcpOptions);
const http = Http.toWebHandler(aircon, unitLayer, httpOptions);

Layer.launch(NodeServer.layer({ "/mcp": mcp, "/": http }, { port: 3000 })).pipe(Effect.runFork);
```

- `NodeServer.serve(handler, options)` needs a `Scope`, gives `url` and `port`, and closes with the scope. `NodeServer.layer` serves while the layer is built; `Layer.launch` runs it until interrupted.
- Both fail with `ServeError` when the server cannot listen.
- `allowedOrigins` of `Mcp.toWebHandler`, `Mcp.handle`, `Mcp.makeHandle`, `Mcp.withEvents`, `Http.toWebHandler` and `Http.handle` accepts a list of origins or a predicate `(origin, request) => boolean`. When configured, both surfaces answer `OPTIONS` preflight requests from an allowed origin with 204 and `Access-Control-*` / `Vary` headers (echoing valid `Access-Control-Request-Headers` tokens before per-request layers run), emit `Access-Control-Allow-Origin`, `Access-Control-Expose-Headers`, and `Vary: Origin` on responses for allowed origins, and reject disallowed origins with 403. A request with no `Origin` header is accepted. The default is no origin.
- `closing` of `Mcp.toWebHandler`, `Mcp.handle`, `Mcp.makeHandle`, `Mcp.withEvents`, `Http.toWebHandler`, `Http.handle`, and `Http.handleWebSocket` takes an `AbortSignal` for embedded runtimes. When it aborts, open SSE, WebSocket, and `events/stream` subscriptions end as complete.
- `Http.toWebHandler` exposes `screenWebSocket(request)` and `webSocket(request, socket)` for hosts that manage WebSocket upgrades themselves: call `screenWebSocket(request)` before the upgrade to enforce method, `Origin`, path, upgrade headers, and the `acidcat.events.v1` subprotocol, then pass the upgraded socket to `webSocket(request, socket)`.
- `handler` is one handler, or handlers by path prefix. The longest prefix wins and `/` matches everything. Give the MCP handler its own prefix, because it answers on all paths. No match gives `404`; a rejected handler gives `500`.
- A closed client connection aborts the request signal. Response headers go out before the first body chunk, so a server-sent events client sees the status early.

| Option | Default | Use |
| --- | --- | --- |
| `port` | `3000` | The port. With `0`, the system picks a free port |
| `hostname` | `127.0.0.1` | The address. The default accepts connections only from the same computer. Use `0.0.0.0` or `::` to accept connections from the network |
| `path` | none | The path of a new Unix socket, in place of `port` and `hostname`. The address is then `{ url: "http://localhost", path }`. Serving fails with `ServeError` when a file is at `path`, and the socket file goes away when the scope closes. Windows named pipes are not supported |

`@acid-cat/core-effect/NodeServer` needs `ws`. `@acid-cat/core-effect/node` also exports it, with `NodeWebhook`, `NodeCli` and `NodeMcp` (these last two need `@effect/platform-node`), so it needs `ws` too.

`NodeServer` serves plain HTTP/1.1 by default, and accepts `tls` (Node.js `https.ServerOptions`, including TLS 1.3 via `minVersion: "TLSv1.3"`) for HTTPS and `listener` for a pre-bound `node:net` server or file descriptor handle. It closes no idle connection and sends no `Keep-Alive` header, as hyper and Go's `net/http` do by default. The client or the proxy in front closes an idle connection. A client that sends a request on an idle connection at the moment when the server closes it gets `ECONNRESET`. Undici (the `fetch` of Node.js) keeps an idle connection for the `Keep-Alive` time of the server less 2 s, and proxies keep one for 60 s (AWS load balancers, nginx) to 90 s (Cloudflare Tunnel) or more, so every idle timeout of the server leaves this race open. When the scope closes, the server stops accepting connections, and ends each idle connection at once. It ends each open subscription of a handler of `Http.toWebHandler`, `Mcp.toWebHandler` or `Mcp.withEvents` as complete (`event: complete`, or the result of `events/stream`), so that the client sees the normal end of the stream. It ends each other connection when both its request and its response are complete, so it cuts no request that the server accepted: a call in progress gets its answer. The close of the scope ends when every connection has ended, so another response that does not end keeps it waiting. The poll leases and the webhook subscriptions of an MCP handler are not requests: `dispose` (or `await using`, through `Symbol.asyncDispose`) of the handler ends them. For network clients behind a platform (a load balancer, a Kubernetes ingress, Cloudflare Tunnel), end TLS there and set `hostname` to `0.0.0.0` or `::`; for direct TLS in the process, pass `tls`. For HTTP/2 or middleware, pass the handler to a library such as [srvx](https://srvx.h3.dev), and check that it aborts the request signal when the client disconnects; otherwise a closed connection does not cancel the call.

### MCP through stdio

`NodeMcp.main` serves MCP over a Node.js process's standard input and output, for clients that start the server as a local process:

```ts
#!/usr/bin/env node
import { NodeMcp } from "@acid-cat/core-effect/node";

NodeMcp.main(aircon, unitLayer, { name: "aircon", version: "1.0.0" });
```

The [stdio transport](../../spec/surfaces/mcp.md#stdio) defines sessions, revisions, `notifications/tools/list_changed` and cancellation. Package specifics:

- `Mcp.serveStdio(app, options)` runs on the `effect` `Stdio` service, for any runtime, and completes when standard input ends. In the `run` of a capability with `finishAfterCancel: true`, it also completes when the call is cancelled, so Ctrl+C ends the call with its value, and the process exits with 0. `Mcp.layerStdio(app, options)` is the same server as a layer.
- `textOnly: true` serves the tools as [text only](../../spec/surfaces/mcp.md#tools): no tool has `outputSchema`, and a tool result gives the value only as JSON text, with no `structuredContent`. `Mcp.toWebHandler`, `Mcp.makeHandle` and `Mcp.handle` take the same option. The default is `false`.
- Effect logs go to standard error. Do not write to standard output from a capability.
- Events: push and poll ([Events over MCP](#events-over-mcp)). The process has no principal, and webhook delivery answers `Unsupported`.

### MCP skills

A target names its [skills](../../spec/surfaces/mcp.md#skills) in `options.mcp.skills`, and the `skills` member of the application gives each skill, by skill name. The module `Skill`, from `@acid-cat/core-effect/Skill`, makes the skills. `Skill.make(files)` makes a skill from its files: each path, relative to the directory of the skill, with its bytes or its text. It reads the YAML frontmatter of the `SKILL.md`. `Skill.read(directory)` reads the skill in a directory with the `FileSystem` and `Path` services of `effect`, so provide the services of the runtime, for example `NodeServices.layer` of `@effect/platform-node`. `Mcp.toWebHandler`, `Mcp.handle`, `Mcp.makeHandle`, `Mcp.withEvents`, `Mcp.layerStdio` and `Mcp.serveStdio` then serve `skills/list`, `skills/get`, `resources/list` and `resources/read` in revision `2026-07-28`, and add `resources` and the extension `io.modelcontextprotocol/skills` to the capabilities of `server/discover`. They compute the SHA-256 digest of each file with Web Crypto.

Only `Skill` and the Node.js modules contain a YAML parser. The main entry, `@acid-cat/core-effect`, does not export `Skill`, and has no YAML parser and no Node.js module. In a Cloudflare Worker or other edge runtime, pass pre-parsed frontmatter to `App.skill(files, frontmatter)` to register a skill without bundling `yaml`: `skills: { aircon: App.skill({ "SKILL.md": skillMd }, { name: "aircon", description: "Control the air conditioner." }) }`. To parse YAML at run time, import `Skill.make` from `@acid-cat/core-effect/Skill`. On Node.js, read the directory:

```ts
import { App } from "@acid-cat/core-effect";
import * as Skill from "@acid-cat/core-effect/Skill";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";

const skill = await Effect.runPromise(Skill.read(new URL("./skills/aircon/", import.meta.url)).pipe(Effect.provide(NodeServices.layer)));

const aircon = App.make({
  targets: { mcp: { surfaces: ["mcp"], options: { mcp: { skills: ["aircon"] } } } },
  capabilities: [statusGet, powerSet],
  skills: { aircon: skill },
});
```

A skill of the target with no files, a path that is not valid, no `SKILL.md`, a frontmatter with no string `name` and `description`, a `name` that is not the name of the skill, more than 512 files, or more than 16 MiB of files stops the server when it starts. `Mcp.toWebHandler` and `Mcp.withEvents` throw a `TypeError`. `Mcp.handle`, `Mcp.makeHandle`, `Mcp.layerStdio` and `Mcp.serveStdio` die with that `TypeError` as a defect.

The skills of the application do not use `McpServer.skill` of `effect/ai`: its server serves `resources/directory/read`, takes the media type of a file from its extension only, and gives other error messages than the [surface](../../spec/surfaces/mcp.md#methods) tells. So the surface answers the methods of the skills itself, before the server of `effect/ai` reads the request.

### Typed calls

A typed call takes a local capability, a forwarded capability, or the generated declaration that the session forwarded from, and has its schemas' types. The session accepts only an object it serves or the declaration it forwarded from; another object with the same id is `unknown-capability`. `Capability.InputOf`, `Capability.OutputOf`, `Capability.FailureOf`, `Capability.StateOf`, `Event.InputOf`, `Event.PayloadOf`, `Handles.HandleOf` and `Handles.EventHandleOf` default omitted `input` to `{}` and omitted `output` to `null`.

| Effect `Session` | Input | Result |
| --- | --- | --- |
| `session.call(capability, input)` | Untrusted: the capability's input schema decodes it | `Effect<Value, Failure \| CallFailed>`. An input that does not decode is the call failure `invalid-input` |
| `session.execute(capability, input)` | Already decoded, with the input's type | `Effect<Value, Failure \| CallFailed>` |
| `session.outcome(capability, input)` | Already decoded, with the input's type | `Effect<Outcome<Value, Failure>>`, which never fails |

```ts
import { Session } from "@acid-cat/core-effect";

const program = Effect.scoped(
  Effect.gen(function* () {
    const session = yield* Session.make(aircon, { target: "mcp" });
    return yield* session.call(powerSet, { on: true }); // Effect<null, typeof Offline.Type | Session.CallFailed>
  }),
);
```

### Handles for code without Effect

`Handles.open` gives a promise-based session with the same method names ([TypeScript surface](../../spec/surfaces/typescript.md#handles)). Each typed method accepts a local definition, a forwarded definition, or the generated declaration that the session forwarded from:

- `session.call(capability, input)` decodes untrusted input and gives `Promise<Result<Value, Failure>>`. A call failure rejects with a `CallFailureError`.
- `session.handle(capability)` gives a typed handle. `execute` takes decoded input; `snapshot` gives the state in JSON form.
- `session.handles` gives the untyped handles by id, for surfaces.
- `await using` or `session.dispose()` closes the session.

```ts
import { Handles } from "@acid-cat/core-effect";

await using session = await Handles.open(aircon, unitLayer, { target: "app" });
const result = await session.call(powerSet, request.body); // Result<null, typeof Offline.Type>
const power = session.handle(powerSet); // Handles.HandleOf<typeof powerSet>
await power.execute({ on: true }); // Result<null, typeof Offline.Type>
```

With the `webmcp` option (a WebMCP host, for example `WebMcp.findHost()`), the session registers its tools on that host until it closes, with `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`) from each capability's hints. Otherwise `session.webmcp` is `undefined`. Each tool registers a bundled `outputSchema` for its outcome envelope, and `execute` resolves with the JSON form of every outcome: a value, a failure, or a call failure.

- `session.webmcp.status` observes the [status](../../spec/surfaces/webmcp.md#status).
- `session.webmcp.retry()` queues the last failed update again; watch `status` for the result.
- `session.webmcp.remove()` removes the tools while the session stays open ([Removal](../../spec/surfaces/webmcp.md#tools)). Calls in progress continue, so a capability can call it during its own call. `status` is `closing` until they end, then `disposed`. The `remove` effect of `WebMcp.install` is the same operation.

```ts
import { Handles, WebMcp } from "@acid-cat/core-effect";

await using session = await Handles.open(aircon, unitLayer, { target: "app", webmcp: WebMcp.findHost() });
session.webmcp?.status.subscribe((status) => render(status.phase));
```

### Follow events

Subscriptions follow the [events specification](../../spec/events.md), including the [failures before the first occurrence](../../spec/events.md#subscribing).

| Effect `Session` | Input | Result |
| --- | --- | --- |
| `session.subscribe(id, input, { cursor, maxAgeMs })` | Untrusted: the input schema decodes it | `Effect<Subscription<unknown>, CallFailed, Scope>`. Each `data` is in its JSON form |
| `session.follow(event, input, { cursor, maxAgeMs })` | Already decoded, with the input's type | `Effect<Subscription<Payload>, CallFailed, Scope>`. Each `data` is a copy, with the payload's type |

A `Subscription<Payload>` is a `Stream<Occurrence<Payload>, CallFailed>`. Closing the scope or interrupting the stream cancels it. As with typed calls, the session accepts only the exact event object it serves.

```ts
const program = Effect.scoped(
  Effect.gen(function* () {
    const session = yield* Session.make(aircon, { target: "app" });
    const changes = yield* session.follow(statusChanged, {}); // Stream<Occurrence<typeof Status.Type>, CallFailed>
    yield* Stream.runForEach(changes, (occurrence) => Console.log(occurrence.data.celsius));
  }),
);
```

The `eventBuffer` option (`Session.make`, `Handles.open`, the web handlers; default 1024) sets how many unread occurrences each subscription keeps before it drops the oldest ([Slow clients](../../spec/events.md#slow-clients)).

#### Event handles

`session.events` gives the [event handles](../../spec/surfaces/typescript.md#event-handles) by id, and `session.event(event)` gives one typed handle. `subscribe` resolves once the subscription has started; `subscribeExternal` validates untrusted input. A GraphQL `subscribe` resolver can return the promise directly (graphql-ws, GraphQL Yoga, graphql-sse):

```ts
const handle = session.event(statusChanged);
const Subscription = new GraphQLObjectType({
  name: "Subscription",
  fields: {
    statusChanged: {
      type: StatusType,
      subscribe: () => handle.subscribe({}),
      resolve: (occurrence: Occurrence<typeof Status.Type>) => occurrence.data,
    },
  },
});
```

#### Events over HTTP

`POST {base}/events/{id}` streams server-sent events, and `GET {base}/events` with `Upgrade: websocket` multiplexes subscriptions on one WebSocket connection, as the [HTTP surface](../../spec/surfaces/http.md#events) defines. `NodeServer` upgrades WebSocket connections automatically; for runtimes that hand upgraded sockets directly, call `handler.webSocket(request, socket)` or `Http.handleWebSocket(app, request, socket, options)` (and Cloudflare Workers `WebSocketPair` upgrades automatically). The `keepaliveMs` option (default 15 000) sets the keepalive interval (`0` disables unsolicited WebSocket pings for hibernating runtimes), and `connectionInitTimeoutMs` (default 5 000) sets the wait for `connection_init`.

#### Events over MCP

When the target has events, the MCP surface serves the [events extension](../../spec/surfaces/mcp.md#events) to `2026-07-28` clients: push (`events/stream`) through HTTP and stdio, [poll](#poll-delivery) through HTTP and stdio, and [webhook](#webhook-delivery) through HTTP when the `webhooks` option is set. The `heartbeatMs` option (default 15 000) sets the push heartbeat interval when the client suggests none. A client that suggests `heartbeatMs` in `events/stream` gets a grant from 1 000 to 60 000 ([Push](../../spec/surfaces/mcp.md#push)).

#### MCP headers

MCP tools replace `.` with `_` in capability ids (for example `aircon.power.set` becomes `aircon_power_set`, max 64 characters). Through HTTP, the MCP surface checks the [headers](../../spec/surfaces/mcp.md#headers) of each request of revision `2026-07-28` against its body: `Mcp-Method`, `Mcp-Name` (the underscore tool name for `tools/call`, the dotted event id for `events/*`, or `params.uri` for `resources/read`), and an `Mcp-Param-*` header for each property of the input schema of the tool or the event that has `x-mcp-header`. A mismatch gets 400 and `-32020`. `effect/ai` checks the tools, and the surface checks the events. To annotate a property, give its schema the annotation: `Schema.String.annotate({ "x-mcp-header": "Region" })`. The catalog keeps each annotation whose key starts with `x-`. Annotate the schema before a check such as `Schema.isBetween`: Effect writes the annotation of a checked schema in an `allOf`, where the [header annotation rules](../../spec/surfaces/mcp.md#header-annotations) forbid it. `Schema.Int` already has a check, so annotate an integer before `Schema.isInt`: `Schema.Number.annotate({ "x-mcp-header": "Count" }).check(Schema.isInt())`. An annotation of a `Schema.NullOr` member is in an `anyOf`, which the rules also forbid. `acid-cat check` rejects a catalog with an annotation at such a location.

#### Poll delivery

[Poll](../../spec/surfaces/mcp.md#poll) defines leases and cursors. The `poll` option sets the lease limits:

| `poll` option | Default | Use |
| --- | --- | --- |
| `leaseMs` | `300000` | A lease that gets no poll for this long ends, and its subscription is cancelled |
| `bufferLimit` | `1000` | How many occurrences a lease keeps. When the buffer is full, the lease drops the oldest, and a poll with an older cursor gets `truncated: true` |
| `maxEvents` | `100` | How many occurrences a result holds when the request gives no `maxEvents`. With more, the result has `hasMore: true` |
| `nextPollMs` | `2000` | The `nextPollMs` of each result |

The `principal` option of `Mcp.toWebHandler`, `(request: Request) => Effect<Option<string>>`, gives each request's client identity: check the credentials there. Leases are keyed by principal, so a client cannot read another principal's lease. With no principal, all clients with the same event and input share a lease.

Leases live in process memory and are lost on restart:

- A lease opens its session with the services of the request that started it. With `services: "per-request"`, those services stay open until the lease ends.
- `handler.dispose()` ends all leases and webhook subscriptions and releases the shared services.
- `Mcp.makeHandle(app, options)` answers each request like `Mcp.handle` and keeps leases and webhook subscriptions in its scope. `Mcp.handle` keeps no state, so it delivers by push only; `events/poll` and the webhook methods answer `Unsupported`.

#### Webhook delivery

The `webhooks` option turns on [webhook delivery](../../spec/surfaces/mcp.md#webhook), through HTTP only. It needs the `principal` option; a request with no principal gets `Forbidden`.

```ts
import * as NodeWebhook from "@acid-cat/core-effect/NodeWebhook";

const mcp = Mcp.toWebHandler(aircon, unitLayer, {
  ...mcpOptions,
  principal: (request) => verifyBearerToken(request), // Effect<Option<string>>
  webhooks: { sender: NodeWebhook.sender() },
});
```

The specification defines subscription, verification, signing, retries and network safety. The options:

| `webhooks` option | Default | Use |
| --- | --- | --- |
| `sender` | Required | Sends the requests. Use `NodeWebhook.sender(options)` on Node.js. A sender for another runtime is a function `(request) => Effect<WebhookResponse, WebhookSendError>` that follows the same network rules |
| `allow` | None | `(url: URL) => boolean`. The URLs that need no verification |
| `maxTtlMs` | `3600000` | The longest subscription lifetime |
| `minTtlMs` | `60000` | The shortest subscription lifetime |
| `maxSubscriptions` | `100` | The most subscriptions one principal can have. A new subscription over the limit gets `ResourceExhausted` (`-32025`) |
| `attempts` | `5` | The most attempts for one delivery |
| `retryWindowMs` | `900000` | After this long from a delivery's first attempt, the server makes no more attempts |
| `retryDelays` | 5 s, then 4 times longer each time | A `Schedule` of the waits between attempts |
| `timeoutMs` | `5000` | How long the server waits for each answer |
| `rotationGraceMs` | `300000` | How long after a secret change the server signs with both secrets |
| `signingKeys` | None | Ed25519 keys, as private JWKs, that also [sign each request](../../spec/surfaces/mcp.md#webhook). To change keys, give the new key beside the old one |
| `egressIpRanges` | None | The IP ranges from which the server sends, as CIDR text, for the Server Card |

A signing key or an egress range that breaks the rules of [webhook delivery](../../spec/surfaces/mcp.md#webhook) makes the server fail when it starts.

`NodeWebhook.sender` follows the spec's network safety rules: it resolves the host for each request, connects only to globally routable addresses (pinned, with the host name in `Host` and TLS), follows no redirects, and reads at most `maxResponseBytes`.

| `NodeWebhook.sender` option | Default | Use |
| --- | --- | --- |
| `allowPrivateNetworks` | `false` | Also connect to loopback, private, link-local and other addresses that are not globally routable. Use it only for tests, or when every endpoint is in a network that you control |
| `ca` | None | PEM certificate authorities to trust in addition to Node.js's own, for example a test endpoint's |
| `maxResponseBytes` | `65536` | The most bytes of an answer that the sender reads |

Subscriptions, verifications and limit counts live in process memory and are lost on restart.

#### Server Card

`Mcp.toWebHandler`, `Mcp.makeHandle` and `Mcp.handle` serve an MCP [Server Card](../../spec/surfaces/mcp.md#server-card) at the URL of the server and `/server-card`, for example `/mcp/server-card`. It is on by default. `serverCard: false` turns it off.

| Option | Default | Use |
| --- | --- | --- |
| `serverCard.name` | From the host of the URL and `name` ([Default name](../../spec/surfaces/mcp.md#default-name)) | The name of the server in a registry. `name` stays the name that `server/discover` gives |
| `serverCard.description` | The description of the catalog, else `instructions`, else `name` ([Default description](../../spec/surfaces/mcp.md#default-description)) | |
| `serverCard.url` | The URL of the request, without `/server-card` | Give the `https` URL when a platform in front of the server ends TLS |

With webhook delivery, the card also gives the public keys of `signingKeys` and the `egressIpRanges`. `Mcp.withHandshake` adds its revisions to the card. A setting that breaks the [startup rules of the card](../../spec/surfaces/mcp.md#server-card), such as a `version` range with the card on, makes the server fail when it starts. The defaults never make it fail.

```ts
const mcp = Mcp.withHandshake(
  Mcp.toWebHandler(aircon, unitLayer, {
    ...mcpOptions,
    serverCard: { name: "com.example/aircon" },
    webhooks: { sender: NodeWebhook.sender(), signingKeys: [signingJwk], egressIpRanges: ["203.0.113.0/24"] },
  }),
);
```

`Mcp.withEvents` also serves a card, for your own server, with the same `serverCard` option. For each `GET` request of the card, it sends `server/discover` of revision `2026-07-28` to your server, with no `Origin` and no credentials. The card takes the version, the revisions, the default name and the default description from that result, so it always agrees with your server. When the result cannot give a card, the request of the card gets 502 Bad Gateway, as the [surface](../../spec/surfaces/mcp.md#server-card) tells. A server that requires credentials answers `server/discover` with an error, so give it `serverCard: false`. `signingKeys` and `egressIpRanges` work with `Mcp.withEvents` too.

#### Events beside your own MCP server

`Mcp.withEvents(app, layer, server, options)` adds the application's events to your own `effect/ai/McpServer` web handler. It screens each request as `Mcp.toWebHandler` does, answers the events extension requests itself, and passes every other request to your server. Give your server `Mcp.eventsExtensions` as its `extensions`, so `server/discover` declares the extension. It also serves the [skills](#mcp-skills) of the target, and adds their capabilities to the answer of your server to `server/discover`.

```ts
const server = McpServer.toolkit(MyTools).pipe(
  Layer.provide(handlers),
  Layer.provideMerge(McpServer.layerHttp({ name: "aircon", version: "0.1.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28], extensions: Mcp.eventsExtensions })),
  Layer.provide(unit),
);
const application = HttpRouter.toWebHandler(server);
const mcp = Mcp.withEvents(aircon, unit, application.handler, { allowedOrigins: [] });
```

Options: `allowedOrigins`, `target`, `maximumBytes`, `services`, `heartbeatMs`, `eventBuffer`, `principal`, `poll`, `webhooks` and `serverCard` ([Server Card](#server-card)). `mcp.dispose()` ends leases and webhook subscriptions, not your server.

#### Events in other surfaces

The command line follows events with `watchEvent <id>` ([Follow an event](#follow-an-event)). WebMCP serves no events; the page uses the event handles.

### Services for each request

By default, a web handler builds `layer` once and all requests share it. With `services: "per-request"`, it builds the layer for each screened request and releases it after the response (or when a server-sent events stream ends). Use it when requests must not share objects (Cloudflare Workers) or a stateful service:

Use `services: "per-request"` to authenticate once in the layer. Both MCP `principal` and HTTP `attachments.owner` can read the resulting service, for example with `() => Caller.use(caller => Effect.succeed(Option.some(caller.id)))`. MCP resolves the principal at most once per request and uses it as the attachment owner.

```ts
const handler = Mcp.toWebHandler(app, makeLayer(env), { ...options, services: "per-request" });
```

A per-request layer can read the request head (method, URL, headers) from `Remote.IncomingRequest`, for example to find the caller. The types refuse it in a shared layer.

`Remote.refuse(status, message, headers?)` fails the layer with a `Remote.Refusal`. The handler answers with that status and headers and the JSON body `{ "message": message }`, and no session opens. The status must be an integer from 400 to 599 (otherwise `RangeError`). Keep internal data out of the message.

```ts
class Caller extends Context.Service<Caller, { readonly name: string }>()("app/Caller") {}

const callerLayer = Layer.effect(
  Caller,
  Effect.gen(function* () {
    const request = yield* Remote.IncomingRequest;
    const name = request.headers.get("Authorization")?.match(/^Bearer (.+)$/)?.[1];
    if (name === undefined) return yield* Remote.refuse(401, "Give a token.", { "WWW-Authenticate": "Bearer" });
    return { name };
  }),
);

const handler = Http.toWebHandler(app, callerLayer, { allowedOrigins, services: "per-request" });
```

A poll lease or webhook subscription keeps the services, and so the caller, of the request that started it. Set the MCP `principal` option from the same caller; otherwise two callers polling the same event and input share one lease and the second reads the first caller's session. `Mcp.withEvents` refuses only events extension requests; your own server authenticates the rest.

`Mcp.handle(app, request, options)` and `Http.handle(app, request, options)` answer one request for a host that builds the services itself. Give `Remote.IncomingRequest` the value `Remote.headOf(request)`. For poll and webhook delivery, use `Mcp.makeHandle` ([Poll delivery](#poll-delivery)).

Pass `onResponse: ({ request, status, headers }) => Effect.Effect<void, never, R>` to `Http.toWebHandler`, `Http.handle`, `Mcp.toWebHandler`, `Mcp.handle`, `Mcp.makeHandle`, or `Mcp.withEvents` to stamp response headers (such as `x-d1-bookmark` or `WWW-Authenticate` on 401) from per-request services after execution and before the scope closes. Protocol `Content-Type` stays unchanged, `Vary` merges with CORS `Origin`, and `Mcp.withHandshake` forwards custom headers. On mixed-visibility targets, resolve optional caller identity in the per-request layer without refusing anonymous requests and fail protected capabilities or events with `new Session.CallFailed(callFailure("unauthenticated" | "forbidden" | "rate-limited", message, { retryAfterSeconds }))`; `retryAfterSeconds` on `rate-limited` or `unavailable` is emitted automatically as HTTP `Retry-After` and preserved across MCP, WebSocket, CLI and forwarding.

### Command line

The command line serves the catalog of the `cli` target as the [CLI surface](../../spec/surfaces/cli.md#commands) defines: command paths, flags, repeated flags, `callCapability`, `listCatalog`, usage, help and exit codes. Effect logs go to standard error.

For example, with the air conditioner's command line in [`examples/aircon/core-effect/cli.ts`](../../examples/aircon/core-effect/cli.ts):

```sh
node cli.ts aircon temperature set --celsius 22
node cli.ts aircon schedule set --days mon --days fri --hours 7 --hours 18   # {"days":["mon","fri"],"hours":[7,18]}
node cli.ts aircon schedule set --days '["mon","fri"]' --hours '[7,18]'      # the same input, as JSON text
node cli.ts aircon schedule set --days '[]'                                   # an empty array
node cli.ts listCatalog                                                             # the usage of each command
node cli.ts aircon power set --help                                          # Usage: aircon aircon power set --on, description, and Flags:
node cli.ts aircon status --help                                             # Commands:, then the usage of each command under aircon status
```

Package specifics:

- A command line that breaks a surface rule (a capability path that is a prefix of another, a duplicate path) fails at startup: `Cli.command` throws, `Cli.run` and `Cli.runCommand` die, and `NodeCli.main` and `NodeCli.runCommand` write the message to standard error and exit with 5.
- The surface's help replaces the `effect/cli` help for capability commands, aliases, events and shared prefixes. The root command, `callCapability`, `listCatalog` and `watchEvent` keep the `effect/cli` help.
- On `SIGINT`, `NodeCli` interrupts the fiber of the call or subscription. If it has not ended after `INTERRUPT_GRACE_MS` (1 second, from `@acid-cat/spec-ts`), the process exits with 130 and writes nothing more. The option `interruptGraceMs` of `NodeCli.main` and `NodeCli.runCommand` gives a different time. A call that ends in this time, for example a capability with `finishAfterCancel`, writes its outcome, and the process exits with the exit code of that outcome. A second interrupt exits at once. When the run ends with no interrupt, `NodeCli` no longer listens for interrupts.

#### Follow an event

`watchEvent <id>` subscribes and writes each occurrence as one line of JSON. `--cursor` and `--max-age-ms` resume; see [Events](../../spec/surfaces/cli.md#events) for the rules and exit codes.

```sh
node cli.ts watchEvent aircon.status.changed | jq .data.celsius
node cli.ts watchEvent aircon.status.changed --cursor "$(tail -n 1 status.jsonl | jq -r .cursor)" --max-age-ms 600000 >> status.jsonl
```

#### Aliases

The `cli` target's `cli` member declares [aliases](../../spec/surfaces/cli.md#aliases). `App.alias(capabilityOrEvent, fixedInput?)` makes one; the fixed input has the encoded type of the input schema. `App.aliasDefault` also makes it the default alias. `App.aliasArguments(capabilityOrEvent, ["path"], fixedInput?)` makes an alias that takes properties of the input as [positional arguments](../../spec/surfaces/cli.md#positional-arguments), in order; each name is a property of the encoded input. The catalog writes them in `options.cli`:

```ts
targets: {
  cli: {
    surfaces: ["cli"],
    cli: {
      aliases: {
        status: App.aliasDefault(statusGet),
        "--on": App.alias(powerSet, { on: true }),
        "--off": App.alias(powerSet, { on: false }),
        "aircon power": App.alias(powerSet),
        follow: App.alias(statusChanged),
        fan: App.alias(fanSet),
        "fan high": App.alias(fanSet, { speed: "high" }),
        export: App.aliasArguments(statusExport, ["path"]),
      },
    },
  },
},
```

```sh
node cli.ts --on      # the same call as: node cli.ts aircon power set --on
node cli.ts status    # the same call as: node cli.ts aircon status get
node cli.ts follow    # the same subscription as: node cli.ts watchEvent aircon.status.changed
node cli.ts           # the default alias: node cli.ts status
node cli.ts fan high  # the same call as: node cli.ts aircon fan set --speed high
node cli.ts fan --speed low
node cli.ts aircon power --on  # a prefix default: aircon power set --on
node cli.ts export status.json # the same call as: node cli.ts aircon status export --path status.json
```

The specification gives the naming, group, prefix default, dispatch and positional argument rules. An alias that breaks one makes `Cli.command` throw at startup. Before `effect/cli` parses the arguments of an alias with positional arguments, the command line puts each positional value in the flag form `--name=value`, so `effect/cli` reads the values as the flags of the alias. `effect/cli` reads each argument that starts with `-` as a flag, so for each command, alias and `watchEvent <id>`, the command line also joins a flag that takes a value and the next argument into `--name=value`: `--text -x` gives the value `-x`, as the specification tells. `Cli.runCommand` stops with a defect at startup when a flag of the default alias has the name of an `effect/cli` or application global flag.

In the air conditioner example, `export report` runs the two-word alias. Other paths fill the positional argument of `export`. Use `export --path report` for a file named `report`. The command `export -` writes a file named `-`. A positional `-` reads standard input for a document input. Plain strings and repeated paths keep the literal value.

#### Named output views

Give the capability a `views` map, for example `views: { source: { select: "/text", contentMediaType: "text/plain" } }`. The JSON Pointer `/text` selects the `text` property of the validated result. A text view writes the string as it is. An `application/json` view writes the selected value as JSON.

Set `cli: { preferredViews: { "file.format": ["source"] } }` on the target to use the first available view in the list. An empty string is available. If no preferred view is available, the command writes the full result as JSON.

Use `listCatalog` to find the views and their order. On a command, an alias or `callCapability`, use `--view source` to require that view or `--json` to get the full result. An unknown or unavailable view gives exit code 3. With a named or preferred view, a typed failure goes to standard error as JSON with exit code 1.

#### Flag sets

Set `cli: { flagSets: { "aircon.server.run": { admin: { primary: "token" } } } }` (or `options.cli.flagSets`) on the `cli` target to flatten top-level object properties into command-line flags as the [flag sets](../../spec/surfaces/cli.md#flag-sets) rules define. Each flag set renders its own `--help` section, verifies required child flags before reading standard input (`-`), and reconstructs the nested object for the capability. `callCapability <id> '<json>'` keeps nested JSON directly.

#### Generic commands

`cli: { generic: … }` on the `cli` target sets the [generic commands](../../spec/surfaces/cli.md#generic-commands): `false` removes the three, `{ listCatalog: "ls", watchEvent: false }` renames one and removes one, and `{ help: false }` keeps them and leaves them out of root `--help`. The program stops when it starts if an event or a capability then has no command.

#### Output for a person

The default form is JSON. A result, a failure and the output of `listCatalog` are one line of JSON when standard output is not a terminal, and have an indent of 2 on a terminal. The layout follows the `Cli.Terminal` reference, also without the `output` option.

The `output` option (a `Cli.Output`) adds a human form, which the [spec](../../spec/surfaces/cli.md#outcomes) leaves to each core. Without it, output is always JSON and there are no output flags.

- `flags`: the output flags. Each has `names` (`--word`, or `-x` with one letter or digit), and either `form` for a switch (`{ names: ["--json"], form: "json" }`) or `values` for a flag with a value (`{ names: ["--format", "-f"], values: { text: "human", json: "json" } }`).
  - An output flag can be anywhere before a later `--`; `runCommand` removes it before `effect/cli` parses.
  - The last output flag wins. A missing or unknown value exits with 3: `The option --format must be json or text.`
- `default`: `"json"` (the default) or `"auto"`. `"auto"` picks human only when standard output is a terminal, `CI` is not set, and no coding agent variable (such as `CLAUDECODE` or `CODEX_THREAD_ID`) is set. A variable is set unless empty, `0`, `false`, `no` or `off`. `Cli.formOf(stdoutIsTerminal, environment)` makes this decision. `Cli.run` and `Cli.runCommand` read the terminal from the `Cli.Terminal` reference (default: no terminal, so tests get JSON); `NodeCli` gives the real one.
- `formats`: the formatters (below).

The root help lists the output flags under `OUTPUT FLAGS`. An output flag may be named `-h`; `--help` still writes the help.

`Cli.command` throws at startup when an output flag's name is invalid, duplicated, or taken (`--help`, `--version`, `--cursor`, `--max-age-ms`, a flag alias, an input flag in the target). `runCommand` stops with a defect when it clashes with an `effect/cli` flag (such as `--log-level`) or an application global flag.

In the human form, exit codes and streams stay the same. Text has color only on a terminal without `NO_COLOR`. A call failure is `error (<kind>): <message>` on standard error, `listCatalog` is a table, and `watchEvent` writes one block per occurrence. Help, `--version` and usage errors do not change.

Without a formatter, `Cli.layout(value)` writes a generic layout: one line per object member, a table for an array of objects, comma-separated scalars.

`App.format` and `App.formatFailure` make formatters. Each formatter gets the value decoded with its schema (`Type` form) and `ui`: the styles `bold`, `dim`, `ok`, `warn`, `error`, and `table(header, rows)`. From [`examples/aircon/core-effect/output.ts`](../../examples/aircon/core-effect/output.ts):

```ts
const statusText = ({ power, mode, fan, targetCelsius, roomCelsius }: Status, ui: Cli.Ui) =>
  `${ui.bold(power ? "on" : "off")} · ${mode} · fan ${fan} · target ${targetCelsius}°C · room ${roomCelsius}°C`;

export const output: Cli.Output = {
  default: "auto",
  flags: [
    { names: ["--output", "-o"], values: { human: "human", json: "json" } },
    { names: ["--json"], form: "json" },
  ],
  formats: [
    App.format(statusGet, statusText),
    App.formatFailure(FailureOffline, ({ since }, ui) => `${ui.error("offline")}${since === undefined ? "" : ` since ${since}`}`),
    App.format(statusChanged, statusText),
  ],
};
```

```sh
node cli.ts status --output human   # off · cool · fan auto · target 22°C · room 25°C
node cli.ts status --json           # {"power": false, "mode": "cool", …}
```

- `App.format(capability, { value, failures })` takes optional formatters for the value and each failure tag; `App.format(capability, value)` and `App.format(event, payload)` take one. `App.formatFailure(failureSchema, format)` registers a shared formatter for a failure tag across all capabilities in the target; a per-capability failure formatter takes precedence. TypeScript checks the tags and types.
- Set `options.cli.flagCase` (or `cli: { flagCase }` on a target) to `"exact"` (default, verbatim property names), `"kebab"` (kebab-case only), or `"any"` (kebab-case in help/usage/errors, accepting kebab-case, camelCase, snake_case, and original property names on input).
- A `null` value writes nothing. If decoding or the formatter fails, the generic layout is written, with the same exit code.
- In each form, a capability with no output schema writes nothing for its value, also through an alias, `callCapability` or `Capability.forward`. A capability whose output schema allows `null` writes `null` in the JSON form.
- A capability whose output schema is a string with `contentMediaType`, a [document output](../../spec/surfaces/cli.md#documents), writes its value as it is in each form, through the standard output of `Stdio`: no quotes, no escapes and no line feed after it. A format of the human form does not apply to it, and `listCatalog` gives its `mediaType`. Give the keyword with `App.withJsonSchema(Schema.String, { type: "string", contentMediaType: "text/csv" })`.
- A capability whose input has a string `cursor` and whose output has an array `items` and `nextCursor`, a [page output](../../spec/surfaces/cli.md#pages), writes every item in one value: the command line calls the capability again with the `nextCursor` of each page, until a page has no string `nextCursor`. `--limit` is the total number of items, and each call asks for the items that are still needed, up to the `maximum` of `limit`. `callCapability` and each alias do the same. MCP, HTTP and WebMCP still give one page for each call.
- The flag `--where` of the input property `where` is a [filter flag](../../spec/surfaces/cli.md#filters). Each value is one filter: `--where mode=cool,dry` keeps the items whose `mode` is one of the values, and `--where fan!=auto` the items whose `fan` is none of them. All the filters apply. One value that is JSON text of an array gives all the filters. The usage is `[--where <filter>...]`, and the help of a command, of an alias and of an event ends with the filter list: `Filters (--where <field>=<value>,... or <field>!=<value>,...):`, then one line such as `  mode=<cool|heat>` for each field. An operator other than `=` and `!=`, a field that has no filter schema, no values, or a value that the field schema does not accept, such as a value above its `maximum`, stops the command with exit code 3. The message names the field, and the operator or the value. For a value that the field schema does not accept, it also gives the field schema. A page output gives the same `where` to each call.
- The value `-` reads a value from the standard input of `Stdio` ([standard input](../../spec/surfaces/cli.md#standard-input)): the value of a flag that takes JSON text, the value of the flag of a string property with `contentMediaType` (a document input, with the usage `<document>`), and the JSON input of `callCapability`, `watchEvent` and an alias. Give the keyword on a property with `Schema.String.annotate({ contentMediaType: "text/plain" })`. The command line reads standard input only for such a value `-`.
- `Cli.command` throws at startup on two formats for one id, or a format for an id outside the target.

#### Forward to a provider

A [provider](../../spec/README.md#vocabulary) does the operations of a target. In code, a provider is a `Provider.Shape`, with three required members: `capabilities` gives the availability of each capability, `invoke(id, input)` calls one, and `subscribe(id, input, resume)` subscribes to an event in a scope. A provider can also implement optional `readState(id)` to read a capability's JSON state and `observe` to stream live availability and state updates in a scope. A session is a provider, the client of a server (`Http.client`) is a provider, and a `Provider.Shape` that the program writes is a provider.

To [forward](../../spec/invocation.md#forwarding) a capability or an event is to give its calls or its subscriptions to a provider:

- Input: on external calls and `session.call`, the session validates the input with the input schema and sends the input without change, or `{}` when the declaration has no input schema. On typed calls (`session.execute`, `session.outcome`, `handle.execute`) and typed subscriptions (`session.follow`, `event.subscribe`), the session encodes the decoded input with the input Effect Schema before it sends it to the provider.
- Outcome: on external calls (`session.invoke` and `invokeExternal`), the outcome of the provider reaches the client without change: the value, the failure, or the call failure with its kind and its message. On typed calls (`session.execute`, `session.call`, `session.outcome`, `Handles.PromiseSession.handle` and `call`), the session decodes the value and failures with the declaration's Effect Schemas (or checks `null` when `output` is omitted); a mismatch fails as `internal`.
- Occurrences: on external subscriptions (`session.subscribe` and `subscribeExternal`), a forwarded event gives the occurrences of the provider with their cursors without payload checks. On typed subscriptions (`session.follow` and `Handles.PromiseSession.event`), the session decodes each payload with the declaration's Effect Schema (or checks `{}` when `payload` is omitted); a mismatch ends the stream with `internal`. The cursor and `maxAgeMs` of the client go to the provider. If the `subscribe` effect of the provider fails, the client gets that call failure with its kind. If its stream fails with a call failure, the client gets `internal` with its message. If the session closes while the provider opens the subscription, the subscription fails as `cancelled`.
- Cancellation: an interrupt of the call, or the end of the scope of the subscription, reaches the provider.
- Availability: `session.capabilities` and `listCatalog` of the command line show the availability that the provider gives, and a capability that the provider does not serve is unavailable there. When the provider implements `observe` (such as `Http.client` or a `Session`), `session.changes`, `session.availability(id)`, `WebMcp.install`, `Handles` and `GET /capabilities/stream` follow live availability updates from the provider, starting lazily when subscribed and stopping when the last consumer stops. When the provider does not implement `observe`, handles show a forwarded capability as available. A forwarded call delegates its availability check to the provider: if the provider refuses a call as `unavailable`, the call fails as `unavailable`. A forwarded capability has no availability of its own: an `availability` of the declaration is dropped.
- State: a forwarded capability keeps its state schema in the catalog. When the provider implements `readState` and `observe`, `session.readState(id)` reads the current JSON state from the provider, `session.state(id)` streams live detached JSON copies, and `handle.snapshot` exposes them (returning `undefined` until the first state frame arrives).

`Capability.forward(declaration)` and `Event.forward(declaration)` forward one declaration. `App.forwardRest(app, declarations)` gives the application with each capability and event of `declarations` that the application does not have, forwarded. Each one forwards to the service `Provider.Provider`: give it with a layer, and a per-request layer gives each session its own provider. An Effect that gives the provider replaces the service: the second argument of `Capability.forward` and `Event.forward`, and the third argument of `App.forwardRest`. A declaration needs no `run` or `subscribe`: [`acid-cat generate`](#write-the-catalog) writes each declaration, and all of them in `declarations`.

A program gives a `run` or a `subscribe` to each capability and event that it runs itself, and forwards the rest with one call. This excerpt of [`examples/aircon/core-effect/aircon.ts`](../../examples/aircon/core-effect/aircon.ts) runs `aircon.status.export` and the servers in the program, and forwards each other declaration of the catalog to the provider that it gets:

```ts
export function forwardedTo(provider: Provider.Shape): App.App<never> {
  const statusExportOfServer = Capability.make({
    ...catalog.airconStatusExport,
    run: ({ path }) =>
      Effect.gen(function* () {
        const status = yield* provider.invoke(catalog.airconStatusGet.id, {});
        if ("kind" in status) return yield* new Session.CallFailed(status);
        if (!status.ok) return yield* Effect.fail(catalog.FailureOffline.make({ _tag: "Offline" }));
        return yield* written(path, status.value);
      }),
  });
  const app = App.make({ ...catalog.application, capabilities: [statusExportOfServer, serverRun, mcpServe] });
  return App.forwardRest(app, catalog.declarations, Effect.succeed(provider));
}
```

An application that does not forward the rest has no capability for each declaration that it gives no `run`. Its catalog is then not the catalog file, so a test that compares the two byte for byte fails.

To connect on the first operation, for example to start a server in the background, give `Layer.effect(Provider.Provider, Provider.lazy(connect))`. `connect` gives a `Provider.Shape` or fails with `Session.CallFailed`, runs at most one time, and its failure ends each operation that needs the provider.

To give each operation its own call failure, use `Provider.lazyWith(connect, refuse)`. `connect` fails with an error of the program, and `refuse` makes the `Session.CallFailed` of each operation from that error and the operation: a `Provider.Call`, which is `{ operation: "capabilities" | "observe" }`, `{ operation: "state", id }`, or `{ operation: "invoke" | "subscribe", id, input }`. `connect` still runs at most one time. For example, the refusal can tell an agent which tool to call instead:

```ts
const provider = Provider.lazyWith(
  Effect.map(startServer, (started) => Http.client(started.url)),
  (reason, call) =>
    new Session.CallFailed({
      kind: "unavailable",
      message: `Cannot reach the server: ${reason}.${call.operation === "invoke" ? ` Call the MCP tool \`${call.id.replaceAll(".", "_")}\` instead.` : ""}`,
    }),
);
```

A provider that you write is a `Provider.Shape`. It can wrap a client, for example to choose who calls, or to change the input of one capability:

```ts
const client = Http.client("http://pi.local:8080/api");
const quiet: Provider.Shape = {
  capabilities: client.capabilities,
  invoke: (id, input) => client.invoke(id, id === "aircon.fan.set" ? { speed: "low" } : input),
  subscribe: client.subscribe,
};
```

#### Run some capabilities, forward the others

A program runs some capabilities itself, and [forwards](#forward-to-a-provider) the others to the HTTP surface of a server, as [Server](../../spec/surfaces/cli.md#server) defines. The commands, the flags and the help come from the catalog of the target in the program. `Http.client(base, options)` makes the client:

- `options.headers` go on each request and are never written to the output.
- `options.events` selects `"sse"` (default) or `"websocket"` to multiplex subscriptions over one `GET {base}/events` WebSocket connection. `options.webSocket` overrides the WebSocket factory (default `globalThis.WebSocket`).
- `options.headers` accepts a static object or a function returning `Effect.Effect<Readonly<Record<string, string>>>` evaluated before each request and WebSocket connection, and `options.onResponse` inspects `{ status, headers }` on every HTTP response before the call returns.
- `options.layer` gives the `effect/http` client. The default `FetchHttpClient.layer` uses `globalThis.fetch`; pass another, for example to trust a certificate. The client builds the layer for each request, and keeps it until the response is read.
- To reach a server on a Unix socket, pass `NodeHttpClient.layerUndiciOptions({ connect: { socketPath } })` from `@effect/platform-node/NodeHttpClient` (and `webSocket: NodeServer.unixSocketWebSocket(socketPath)` when `events` is `"websocket"`), with a base URL such as `http://localhost/api`. The URL gives the path and the `Host` header. A socket that does not exist gives `unavailable`. Serve with the option `path` of `NodeServer.serveUntilCancelled` or `NodeServer.serve`. With `AIRCON_SOCKET` set, [`examples/aircon/core-effect`](../../examples/aircon/core-effect/aircon.ts) does this.
- `Http.client` throws when `base` is not an `http` or `https` URL or a header is invalid. The message contains no header value.

The [air conditioner](../../examples/aircon/README.md#serve-the-unit) adds a Cap'n Proto listener on loopback with `aircon serve --capnp 0`. The HTTP listener runs with or without that flag.

The server is a capability too, so `aircon serve` is a command of the catalog with its help, its flags and its entry in `listCatalog`. `NodeServer.serveUntilCancelled(handler, options)` is its work: it serves as `NodeServer.serve` does, runs `listening` with the address when the server listens, waits for `Session.cancelled`, closes the server, and succeeds with `null`. When the port is in use, it fails with the call failure `unavailable` and the message `The port <port> is in use.`, so the process exits with 4. With `finishAfterCancel: true`, Ctrl+C cancels the call, the server closes, and the call ends with its value, so the process exits with 0. The close ends the open subscriptions at once, so the default grace period of one second is enough. `yield* Session.Application` gives the [application of the session](#read-the-sessions-target), so the same capability serves the application that runs the capabilities and the application that forwards them. This excerpt of [`examples/aircon/core-effect/aircon.ts`](../../examples/aircon/core-effect/aircon.ts) serves the target `api`:

```ts
const serverRun = Capability.make({
  ...catalog.airconServerRun,
  finishAfterCancel: true,
  run: ({ port }) =>
    Effect.flatMap(Session.Application, (application) =>
      NodeServer.serveUntilCancelled(
        { "/api": Http.toWebHandler(application, { target: "api", base: "/api" }) },
        { ...(socket === undefined ? { hostname: "0.0.0.0", port: port ?? 0 } : { path: socket }), listening: ({ url }) => Console.error(`${url}/api`) },
      ),
    ),
});
```

A web page imports [`examples/aircon/core-effect/unit.ts`](../../examples/aircon/core-effect/unit.ts): the unit, its capabilities and its event, with no module of Node.js. `aircon.ts` adds the capabilities that need Node.js, so the application needs no service for a server. With `AIRCON_URL` set, `cli.ts` runs the application that forwards to the client of that server, through a lazy provider that asks the server for its capabilities on the first forwarded call:

```ts
const url = process.env.AIRCON_URL;
if (url === undefined) NodeCli.main(aircon, layer, options);
else {
  const client = clientOf(url);
  NodeCli.main(forwardedTo(Effect.runSync(Provider.lazy(Effect.as(client.capabilities, client)))), layer, options);
}
```

The server serves the target `api`, which does not have `aircon.server.run`, so a client of the server cannot start a server on it. A program can also wrap a forwarded call with logic of its own: in [`examples/aircon/core-effect/aircon.ts`](../../examples/aircon/core-effect/aircon.ts), `aircon.status.export` reads the status through the client, and writes the file on the machine of the command line. Other Effect code can also call a server with an `Http.Client`, as a [provider](#forward-to-a-provider).

#### Application flags

`Cli.command(app, options)` gives the `effect/cli` command. Add flags with `effect/cli`, then run it with `Cli.runCommand` or `NodeCli.runCommand`, which set the surface's exit codes. `Cli.exitCodeOf(error)` gives a usage error's exit code. If the target gives `watchEvent` a new name, give that name as the second argument.

```ts
import { Cli } from "@acid-cat/core-effect";
import { NodeCli } from "@acid-cat/core-effect/node";
import { Effect, Layer } from "effect";
import { Command, Flag, GlobalFlag } from "effect/cli";

const historyFile = GlobalFlag.Setting("history-file")({ flag: Flag.String("history-file") });

// The services depend on the flag.
const services = Layer.unwrap(Effect.map(historyFile, (path) => historyLayer(path)));

const command = Cli.command(app, { name: "aircon", version: "0.1.0" }).pipe(
  Command.provide(services),
  Command.withGlobalFlags([historyFile]),
);

NodeCli.runCommand(command, { version: "0.1.0" });
```

#### Each command comes from the catalog

Each command of the command line is the command of a capability, an alias, `watchEvent` of an event, or `callCapability` and `listCatalog`. A program needs no other command: a server or an MCP server through stdio is a capability of the target `cli`, as [Run some capabilities, forward the others](#run-some-capabilities-forward-the-others) shows. The `description` option sets the top of the help; it defaults to the application's description, then its title, then the program name.

## Attachments

Capabilities exchange large binary data out of band with opaque string handles whose schema has `"format": "acidcat-attachment"` ([spec](../../spec/extensions/attachments.md)). When declaring an attachment schema directly in Effect Schema, annotate `format` before `.check(...)`: `Schema.String.annotate({ format: "acidcat-attachment" }).check(Schema.isMinLength(1), Schema.isMaxLength(128))`.

- **Pluggable store.** Implement `Session.AttachmentStore` (`put`, `get`, `head`, `delete`) with Web `ReadableStream<Uint8Array>` bodies to stream directly to object storage such as Cloudflare R2 without buffering full binaries in RAM. Use `Session.memoryAttachmentStore()` for simple apps and tests.
- **Sessions and handlers.** Pass `{ attachments, attachmentOwner, releaseAttachmentsOnClose }` to `Session.make`. Inside a capability, `const attachments = yield* Session.Attachments` gives `get`, `head`, `put` (retained by default), `keep`, and `release`. Unretained handles are released when the session's scope closes.
- **HTTP.** Pass `attachments: { store, maximumBytes, owner }` to `Http.toWebHandler` to enable `POST {base}/attachments`, `GET`/`HEAD {base}/attachments/{handle}`, and `DELETE {base}/attachments/{handle}`. `Http.client` exposes `client.attachments`.
- **CLI.** Attachment input flags display `<file>`, stream a local path or raw binary standard input (`-`) into the session or forwarded HTTP server, and exit with code 3 when a file is unreadable.
- **MCP.** Pass `attachments: { store, owner, maximumReadBytes }` to `Mcp.toWebHandler` or `Mcp.serveStdio` to serve `attachment://<handle>` through `resources/read`.

## Runtimes and bundles

The package runs everywhere, browsers included; only `/node`, `/NodeServer` and `/NodeWebhook` need Node.js. Each module also has its own entry point (`@acid-cat/core-effect/Session`). The package has no side effects, so a page that imports `Session`, `Handles` and `WebMcp` bundles no `Cli`, `Mcp`, `effect/cli` or `effect/ai`. Only `/Skill` and the Node.js entries bundle the YAML parser. `moon run npm-bundles` bundles each other entry for the browser, and fails when one of them holds a Node.js module or the YAML parser.

## Cap'n Proto

Install the optional peers `capnp-es` and `capnp-rpc`. Use the generic protocol for any catalog. To serve the generated service, use [`acid-cat generate capnp --bindings`](../cli/README.md#generate) at build time. Pass the generated bindings and the same target to both peers. In Gate mode, pass `bearerToken` to the client. Check the bearer in the per-request layer. Pass `AbortSignal.timeout(ms)` for a deadline. Direct mode requires a trusted connection. Gate lists the typed calls that can use one RPC with a deadline. Other cancellable calls keep a handle so the client can receive the final outcome. Set `batchLimit` on the server to limit each typed delivery to between 1 and 128 queued occurrences. An invalid value uses the default of 128. The client restores the event name, timestamp and cursor from each [compact typed occurrence](../../spec/surfaces/capnp.md#typed-occurrences).

With the [air conditioner](../../examples/aircon/README.md) application and the generated bindings:

```ts
import * as NodeCapnp from "@acid-cat/core-effect/NodeCapnp";
import { Effect } from "effect";
import bindings from "./aircon.bindings.json" with { type: "json" };

const options = { bindings, mode: "direct", target: "api" } as const;
const status = Effect.gen(function* () {
  const server = yield* NodeCapnp.serve(aircon, unitLayer, { ...options, port: 0 });
  const client = yield* NodeCapnp.connect({ ...options, host: "127.0.0.1", port: server.port });
  return yield* Effect.promise(() => client.invoke("aircon.status.get", {}));
}).pipe(Effect.scoped);
```

Use `startCall` for cancellation, `subscribe` for events and `getState` for state. For bindings stored as text, use `parseCapnpBindings` from `@acid-cat/core-effect/Capnp`. The same session serves discovery and attachments through the generic interface.

Use `NodeCapnp.serve` with `listener` for a pre-bound `node:net` server, `NodeCapnp.serveSocket` for an existing `Duplex` stream, or scoped `NodeCapnp.serveTlsAlpn(app, layer, routes, { tls, ... })` from `@acid-cat/core-effect/NodeCapnp` to multiplex Cap'n Proto (`CAPNP_TLS_ALPN`, `"acidcat-capnp"`) alongside HTTP/2 (`h2`), HTTP/1.1, SSE, and WebSockets on one TLS 1.3 port with bounded handshakes. `NodeCapnp.connect` advertises `CAPNP_TLS_ALPN` automatically on TLS connections.

Use the same framing on both peers. Set `packed: true` on both the listener and the client to enable packed Cap'n Proto messages. The default is unpacked.

On TCP, TLS or Unix sockets, set the same Zstandard option on both peers. Use `zstd: true` for stateless compression with word prediction on large messages. Use `zstdStream: true` for streaming compression with a 64 KiB window in each direction. Select only one mode. Leave packing off. WebSocket supports neither mode. Avoid streaming compression when secrets and untrusted input share a connection. See [framing and limits](../../spec/surfaces/capnp.md#zstandard-framing).

To negotiate [stateless binary Cap'n Proto payloads](../../spec/surfaces/http.md#binary-capn-proto-payloads) (`Content-Type` / `Accept: application/capnp`) over HTTP/1.1 or HTTP/2 on `POST {base}/capabilities/{id}`, pass `capnp: Capnp.httpCodec(bindings, { target, limits })` from `@acid-cat/core-effect/Capnp` to `Http.toWebHandler`, `Http.handle`, and `Http.client`. Both full RPC bindings and `--messages-only` bindings work. Applications that do not import `@acid-cat/core-effect/Capnp` keep zero `capnp-es` or `capnp-rpc` bundle cost.

## Examples and tests

- [`examples/aircon/core-effect`](../../examples/aircon/README.md): an air conditioner with its command line. [`examples/aircon/apis/mcp.ts`](../../examples/aircon/apis/mcp.ts) adds its own MCP tools beside the surface.
- `moon run core-effect:test` tests sessions, handles and every surface, and runs `acid-cat conform` against each protocol surface, with the apps in [`test/`](test/):
  - [`test/fixture.ts`](test/fixture.ts): one capability per `acid-cat conform` behavior. CLIs: [`test/fixture-cli.ts`](test/fixture-cli.ts), [`test/fixture-cli-forwarded.ts`](test/fixture-cli-forwarded.ts) (forwards each capability and event to a server).
  - [`test/events-fixture.ts`](test/events-fixture.ts): one event per subscription behavior (filters, cursors, a defect, a bad payload, an event outside the target). CLI: [`test/events-cli.ts`](test/events-cli.ts).
  - [`test/lamp.ts`](test/lamp.ts): a smart lamp with shared types, failures, state and availability. CLI: [`test/lamp-cli.ts`](test/lamp-cli.ts), run as a separate process.
- The heartbeats, poll leases and webhook timers of `Mcp.toWebHandler` (lifetimes, retries and the wait for each answer) use the `Clock` of its layer. A test gives a `TestClock` in the layer and moves it with `adjust`, as [`test/test-clock.ts`](test/test-clock.ts) does.
