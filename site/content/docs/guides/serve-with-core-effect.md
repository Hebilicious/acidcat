---
title: Serve with the Effect core
description: Write capabilities as Effect programs with @acid-cat/core-effect, and serve them through the TypeScript, MCP, HTTP, Cap'n Proto, CLI and WebMCP surfaces.
sidebar:
  order: 23
  label: Effect core
---

`@acid-cat/core-effect` is a core for [Effect](https://effect.website) users. A capability is an Effect program with Effect Schema types, an event is a `Stream`, a session is a scope, services are layers, and a cancellation interrupts a fiber. The package writes the catalog from your declarations. Without Effect, use the [TypeScript core](/docs/guides/serve-with-core-ts/).

<PackageInstall packages="@acid-cat/core-effect effect" />

`NodeCli` and `NodeMcp`, from `@acid-cat/core-effect/node`, also need `@effect/platform-node`:

<PackageInstall packages="@effect/platform-node" />

`effect` (version 4) and `@effect/platform-node` are peer dependencies, so the application and the core share one Effect.

`ws` and `yaml` are optional peer dependencies. Install `ws` for `@acid-cat/core-effect/node`, `@acid-cat/core-effect/NodeServer` and `@acid-cat/core-effect/NodeCapnp`. Install `yaml` for `@acid-cat/core-effect/Skill`. The main entry and `@acid-cat/core-effect/NodeCli` need neither.

<PackageInstall packages="ws yaml" />

## HTTP client credential refresh

Pass `headers` and `onUnauthorized: (id) => id === "auth.renew" ? Effect.succeed(false) : renew` to `Http.client`. The `renew` effect updates the token that the headers effect reads. The hook gets the capability id after a 401. Return false for sign-in and renewal calls. Otherwise refresh the credentials and return true to retry once with the same input. The client reads the headers again. A second 401 ends the call. If concurrent calls share credentials, the hook can wait for the same renewal.

## Browser credentials

Pass `cors: { credentials: true, exposeHeaders: ["X-Request-Id"] }` in the HTTP or MCP server options. Allow only trusted origins. Enable credentials for browser requests that use cookies. Set the exposed header names to the ones the page reads. If you omit the list, the server exposes the standard AcidCat headers with credentials and `*` without them.

## OAuth discovery

Set `oauth: { resource, authorizationServers }` on the MCP HTTP surface. Give the public HTTPS resource URL and the HTTPS issuer URLs. Route `/.well-known/oauth-protected-resource` and that path followed by the resource path to the same MCP handler. Check credentials in the request context. The handler serves public metadata and adds a Bearer challenge to 401 responses. It gets scopes from catalog access.

## Scopes and guards

Give `App.make` the generated `Scopes<Context.Context<Services>>` as `resolveScopes`. Set `guards` to a map from id to an array of checks. Each check reads the session services and returns a `CallFailure` or `undefined`.

The session resolves a scope on first use and keeps the result until the session closes. A denied capability is unavailable and absent from MCP tool lists. Return `unauthenticated` for missing credentials (HTTP 401) and `forbidden` for insufficient permission (HTTP 403). Guards run in order on every call or subscription. A call failure stops the chain before the handler runs.

## A first command line

```ts title="greeter.ts"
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

## Write capabilities

```ts title="aircon.ts"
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

- `input` is a `Schema.Struct`, or a `Schema.Union` of structs.
- `failures` are `Schema.TaggedStruct`s. The tag is the failure tag of the catalog.
- `run` can also fail with `new Session.CallFailed({ kind: "unavailable", message: "The pump is starting." })`. Each surface gives the client that kind and that message.
- A cancellation interrupts `run`, its finalizers run, and the call ends as `cancelled`. With `finishAfterCancel: true`, `run` is not interrupted: it waits for `Session.cancelled`, stops its work, and ends the call with its own outcome.
- For numbers, use `Schema.Finite` or `Schema.Int`. `Schema.Number` accepts `Infinity` and `NaN`, which JSON cannot hold.
- An `identifier` annotation on a shared type makes it a named type in `$defs`.
- `availability` and `state` take a `SubscriptionRef`. Make each ref in a layer, so all sessions share it.

## Write events

This excerpt of `aircon.ts` declares an event:

```ts title="aircon.ts"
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
```

Put a problem of the source in the payload, for example as a union with a `_tag`. Release resources with `Stream.ensuring` or a scoped resource.

`subscribe` can give an Effect of the stream that fails with a `Session.CallFailed`, to refuse the subscription before it starts. The stream can fail with a `Session.CallFailed` to end the subscription: the client gets `internal` with its message.

## Write the catalog

```ts title="catalog.ts"
import { writeFile } from "node:fs/promises";
import { App } from "@acid-cat/core-effect";

await writeFile("acidcat.catalog.json", App.render(aircon));
```

When another owner writes the catalog file, generate the declarations from the file with `acid-cat generate effect`, as [Share the catalog file](/docs/quick-start/#share-the-catalog-file) tells.

## Serve each surface

| Module | Surface | Entry point |
| --- | --- | --- |
| `Session` | Invocation and events in Effect | `Session.make(app, { target })` |
| `Handles` | TypeScript, for code without Effect | `Handles.open(app, layer, { target, webmcp })` |
| `Mcp` | MCP through HTTP | `Mcp.toWebHandler(app, layer, options)` |
| `NodeMcp` | MCP through stdio | `NodeMcp.main(app, layer, options)` |
| `Http` | HTTP | `Http.toWebHandler(app, layer, options)` |
| `NodeCli` | CLI | `NodeCli.main(app, layer, options)` |
| `WebMcp` | WebMCP | `WebMcp.install(session)` |
| `NodeServer` | Serves the MCP and HTTP handlers on Node.js | `NodeServer.serve(handler, options)`, `NodeServer.layer(handler, options)` |

`layer` gives the services of the capabilities. A web handler runs on Node.js, Bun, Deno and Cloudflare Workers. An aborted request signal cancels the call of that request.

### On Node.js

```ts title="serve.ts"
import * as NodeServer from "@acid-cat/core-effect/NodeServer";
import { Effect, Layer } from "effect";

const mcp = Mcp.toWebHandler(aircon, unitLayer, mcpOptions);
const http = Http.toWebHandler(aircon, unitLayer, httpOptions);

Layer.launch(NodeServer.layer({ "/mcp": mcp, "/": http }, { port: 3000 })).pipe(Effect.runFork);
```

The options of `Mcp.toWebHandler` include `name`, `version`, `allowedOrigins`, `closing`, and `attachments`. The options of `Http.toWebHandler` include `allowedOrigins`, `closing`, and `attachments` (using `Session.memoryAttachmentStore()` or a custom streaming `Session.AttachmentStore` for [attachments](/spec/extensions/attachments/)). `allowedOrigins` accepts a list of origins or a predicate `(origin, request) => boolean`. When `allowedOrigins` is configured, both handlers answer `OPTIONS` preflight requests from allowed origins with 204 and emit `Access-Control-*` and `Vary: Origin` headers on responses. When `closing` aborts, open SSE, WebSocket, and `events/stream` subscriptions end as complete. `Http.toWebHandler` also exposes `screenWebSocket(request)` and `webSocket(request, socket)` for hosts that manage WebSocket upgrades themselves. `Mcp.toWebHandler` and `Mcp.withEvents` implement `AsyncDisposable`, so `await using` closes them. `hostname` is `127.0.0.1` by default. Use `0.0.0.0` or `::` to accept connections from the network. When the scope closes, the server ends each open subscription as complete, and answers each call in progress before it closes.

::: caution
`NodeServer` serves plain HTTP/1.1 by default, and accepts `tls` (Node.js `https.ServerOptions`, including TLS 1.3 via `minVersion: "TLSv1.3"`) for HTTPS and `listener` for a pre-bound `node:net` server or file descriptor handle. Behind a platform such as a load balancer or a Kubernetes ingress, end TLS on the platform.
:::

### MCP through stdio

```ts title="mcp.ts"
#!/usr/bin/env node
import { NodeMcp } from "@acid-cat/core-effect/node";

NodeMcp.main(aircon, unitLayer, { name: "aircon", version: "1.0.0" });
```

Effect logs go to standard error. Do not write to standard output from a capability.

With `textOnly: true`, the options of `Mcp.toWebHandler`, `NodeMcp.main` and `Mcp.serveStdio` serve the tools as [text only](/spec/surfaces/mcp/#tools): no tool has `outputSchema`, and a tool result gives its value once, as JSON text, with no `structuredContent`. This costs an agent fewer tokens. The option is off by default.

### Skills

The MCP server of a target serves the [skills](/spec/surfaces/mcp/#skills) that the target names in `options.mcp.skills`. The `skills` member of `App.make` gives each skill, by skill name. `Skill.read(directory)` from `@acid-cat/core-effect/Skill` reads the skill in a directory with the `FileSystem` and `Path` services of `effect`:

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

A skill of the target with no files, no `SKILL.md`, a frontmatter name that is not the name of the skill, or files that break another rule of the surface stops the MCP server when it starts. In a runtime with no file system, such as a Cloudflare Worker, pass pre-parsed frontmatter to `App.skill(files, frontmatter)` from `@acid-cat/core-effect` to avoid bundling a YAML parser (`skills: { aircon: App.skill({ "SKILL.md": skillMd }, { name: "aircon", description: "Control the air conditioner." }) }`), or parse YAML at run time with `Skill.make(files)` from `@acid-cat/core-effect/Skill`. Only `Skill` and the Node.js modules contain a YAML parser, so a bundle of the main entry has none.

### Typed calls

```ts
import { Session } from "@acid-cat/core-effect";

const program = Effect.scoped(
  Effect.gen(function* () {
    const session = yield* Session.make(aircon, { target: "mcp" });
    return yield* session.call(powerSet, { on: true });
  }),
);
```

For code without Effect, such as a user interface, `Handles.open` gives a session with promises:

```ts
import { Handles, WebMcp } from "@acid-cat/core-effect";

await using session = await Handles.open(aircon, unitLayer, { target: "app", webmcp: WebMcp.findHost() });
const power = session.handle(powerSet);
await power.execute({ on: true });
```

`session.call`, `session.execute`, `session.outcome`, `session.follow`, and the typed methods of `Handles.open` accept a local definition, a forwarded definition, or the generated declaration that the session forwarded from. With the `webmcp` option, the session registers its tools on that host until it closes.

### Services for each request

By default, a web handler builds `layer` one time, and all requests share it. With `services: "per-request"`, it builds the layer for each request, and releases it after the response. For mixed-visibility targets, resolve optional caller identity in the per-request layer and fail protected capabilities with `Session.CallFailed` (`unauthenticated` 401, `forbidden` 403, `rate-limited` 429 with optional `retryAfterSeconds` emitted automatically as `Retry-After`) without blocking public capabilities or `tools/list`. Pass `onResponse: ({ request, status, headers }) => Effect` to stamp response headers (such as `x-d1-bookmark` or `WWW-Authenticate` on 401) from per-request services after execution and before the scope closes; `Http.client(url, { headers, onResponse })` accepts a dynamic `headers` Effect function and an `onResponse` Effect hook. Use `services: "per-request"` when requests must not share objects, as on Cloudflare Workers:

Use `services: "per-request"` to authenticate once in the layer. Both MCP `principal` and HTTP `attachments.owner` can read the resulting service, for example with `() => Caller.use(caller => Effect.succeed(Option.some(caller.id)))`. MCP resolves the principal at most once per request and uses it as the attachment owner.

```ts
const handler = Mcp.toWebHandler(app, makeLayer(env), { ...options, services: "per-request" });
```

## The command line

The generated declarations keep the catalog’s [output views](/docs/concepts/surfaces/#output-views). Return the complete value from the handler. The CLI selects a view after validation.

`NodeCli.main` serves the catalog of the `cli` target. `App.alias(capabilityOrEvent, fixedInput?)` makes an alias, `App.aliasDefault` makes the default alias, and `App.aliasArguments(capabilityOrEvent, ["path"])` makes an alias that takes properties of the input as positional arguments:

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
node cli.ts follow    # the same subscription as: node cli.ts watchEvent aircon.status.changed
node cli.ts           # the default alias: node cli.ts status
node cli.ts export status.json  # the same call as: node cli.ts aircon status export --path status.json
```

A capability whose input has a string `cursor` and whose output has an array `items` and `nextCursor` writes every item of every page in one value, and `--limit` caps the total, such as `aircon readings --limit 13` in [the example](/examples/core-effect/) ([page outputs](/spec/surfaces/cli/#pages)). The flag `--where` of the input property `where` is a [filter flag](/spec/surfaces/cli/#filters): `aircon readings --where mode=cool --where fan!=auto` keeps the readings whose mode is `cool` and whose fan speed is not `auto`, the help lists the fields that a filter can use, a filter that is not valid stops with exit code 3, and a page output gives the same `where` to each call.

The value `-` of a flag that takes JSON text, or of a string input property with `contentMediaType`, reads the standard input of `Stdio` ([standard input](/spec/surfaces/cli/#standard-input)): `node cli.ts restore --status - < status.json`.

Each command comes from the catalog. A server, or an MCP server through stdio, is a capability of the `cli` target with an alias, such as `aircon serve` (add `--capnp 0` for a Cap'n Proto listener on loopback) and `aircon mcp` in [the example](/examples/core-effect/). A server is a capability with `finishAfterCancel: true`, and `NodeServer.serveUntilCancelled` is its work: it waits for `Session.cancelled`, and after Ctrl+C, it closes and ends the call with its value, so the program exits with 0. `Mcp.serveStdio` waits for `Session.cancelled` too. A port in use ends the call as `unavailable`. The capability gives `yield* Session.Application`, the application of its session with its services, to `Http.toWebHandler` or `Mcp.serveStdio`.

## Forward to a server

A program can run some capabilities and events itself, and [forward](/spec/invocation/#forwarding) the others to a provider: the code that does the operations of a target. A session is a provider, and so is the client of a server, `Http.client(url)`. `Capability.forward(declaration)` and `Event.forward(declaration)` forward one declaration. `App.forwardRest(app, declarations)` forwards each declaration that the application does not have. Each one forwards to the service `Provider.Provider`, or to the provider that a last argument gives as an Effect. A program gives a `run` to each capability that it runs itself, and forwards the rest with one call. This excerpt of [`examples/aircon/core-effect/aircon.ts`](https://github.com/Hebilicious/acidcat/blob/main/examples/aircon/core-effect/aircon.ts) runs `aircon.status.export` and the servers in the program, and forwards each other declaration of the catalog:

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

On external calls and subscriptions, the client gets the outcome and occurrences of the server without change: the value, the failure, or the call failure with its kind and its message. On typed calls (`session.execute`, `session.call`, `session.outcome`, `Handles.open`) and typed subscriptions (`session.follow`, `session.event`), the session accepts the generated declarations that were forwarded, encodes decoded inputs, and decodes remote values, failures and payloads with their Effect Schemas. `listCatalog` shows the availability that the server gives. The [README of the core](https://github.com/Hebilicious/acidcat/blob/main/packages/core-effect/README.md#forward-to-a-provider) tells the whole model of providers and forwarding.

## Serve Cap'n Proto

On TCP, TLS or Unix sockets, set the same Zstandard option on both peers. Use `zstd: true` for stateless compression with word prediction on large messages. Use `zstdStream: true` for streaming compression with a 64 KiB window in each direction. Select only one mode. Leave packing off. WebSocket supports neither mode. Avoid streaming compression when secrets and untrusted input share a connection. See [framing and limits](/spec/surfaces/capnp/#zstandard-framing).

Set `bearerToken` on the client for Gate authentication. For a typed service, run [`acid-cat generate capnp`](/docs/reference/cli/) with `--bindings api.bindings.json`. Import the generated JSON and pass `{ bindings, mode: "gate", target: "api" }` to the server and client. Gate lists the typed calls that can use one RPC with a deadline. Other cancellable calls keep a handle so the client can receive the final outcome. Set `batchLimit` on the server to limit each typed delivery to between 1 and 128 queued occurrences. An invalid value uses the default of 128. Both peers use the same bindings for [compact typed occurrences](/spec/surfaces/capnp/#typed-occurrences).

`@acid-cat/core-effect/Capnp` provides `serve`, `client`, and `provider`, and `@acid-cat/core-effect/NodeCapnp` provides scoped `serve`, `serveSocket`, `serveTlsAlpn`, and `connect` for the binary [Cap'n Proto surface](/spec/surfaces/capnp/) over TCP, TLS 1.3 (ALPN `acidcat-capnp`, with single-port HTTP/2 + HTTP/1.1 + Cap'n Proto multiplexing), Unix sockets, or WebSocket binary framing (`acidcat.capnp.v1`). Both subpath entries use `capnp-es` and `capnp-rpc` as optional peer dependencies so applications that do not use Cap'n Proto pay zero bundle or install cost.

To negotiate [stateless binary Cap'n Proto payloads](/spec/surfaces/http/#binary-capn-proto-payloads) (`Content-Type` / `Accept: application/capnp`) over HTTP/1.1 or HTTP/2 on `POST {base}/capabilities/{id}`, pass `capnp: Capnp.httpCodec(bindings, { target, limits })` from `@acid-cat/core-effect/Capnp` to `Http.toWebHandler`, `Http.handle`, and `Http.client`. Both full RPC bindings and `--messages-only` bindings work.

## Read more

- The full [`@acid-cat/core-effect` README](https://github.com/Hebilicious/acidcat/blob/main/packages/core-effect/README.md): availability and state, poll and webhook delivery, events beside your own MCP server, output for a person, and application flags.
- [`@hebilicious/acidcat-nuxt`](https://github.com/Hebilicious/acidcat-nuxt): Nuxt 4.7 and Nuxt 5 module for HTTP, MCP, SSR forwarding, reactive Vue composables, WebMCP, and opt-in WebSocket events.
- [The air conditioner on the Effect core](/examples/core-effect/), in a code explorer.
