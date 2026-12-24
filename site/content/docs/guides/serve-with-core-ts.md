---
title: Serve with the TypeScript core
description: Write capabilities and events with @acid-cat/core-ts, and serve them through the TypeScript, MCP, HTTP, Cap'n Proto, CLI and WebMCP surfaces.
sidebar:
  order: 22
  label: TypeScript core
---

`@acid-cat/core-ts` is a core in plain TypeScript, with no Effect dependency. A capability is an async function, and an event is an async iterable. Schemas use any [Standard Schema](https://standardschema.dev) library, such as Zod, Valibot or ArkType. The application writes its own catalog from its code.

<PackageInstall packages="@acid-cat/core-ts" />

`ws` and `yaml` are optional peer dependencies. Install `ws` for `@acid-cat/core-ts/node` and `@acid-cat/core-ts/node-capnp`. Install `yaml` for `@acid-cat/core-ts/node` and `@acid-cat/core-ts/skills`. The main entry needs neither, so a CLI, a stdio MCP server or a Worker that imports only `@acid-cat/core-ts` does not install them.

<PackageInstall packages="ws yaml" />

The package needs Node.js 24 or later. Start with the [Quick start](/docs/quick-start/) if you have not used it before.

## HTTP client credential refresh

Use `httpClient(url, { headers: readHeaders, onUnauthorized: async (id) => id !== "auth.renew" && await renew() })`. Make `renew` update the token that `readHeaders` reads. The hook gets the capability id after a 401. Return false for sign-in and renewal calls. Otherwise refresh the credentials and return true to retry once with the same input. The client reads the headers again. A second 401 ends the call. If concurrent calls share credentials, the hook can wait for the same renewal.

## Browser credentials

Pass `cors: { credentials: true, exposeHeaders: ["X-Request-Id"] }` in the HTTP or MCP server options. Allow only trusted origins. Enable credentials for browser requests that use cookies. Set the exposed header names to the ones the page reads. If you omit the list, the server exposes the standard AcidCat headers with credentials and `*` without them.

## OAuth discovery

Set `oauth: { resource, authorizationServers }` on the MCP HTTP surface. Give the public HTTPS resource URL and the HTTPS issuer URLs. Route `/.well-known/oauth-protected-resource` and that path followed by the resource path to the same MCP handler. Check credentials in the request context. The handler serves public metadata and adds a Bearer challenge to 401 responses. It gets scopes from catalog access.

## Scopes and guards

Pass the generated `Scopes<Context>` as `resolveScopes` to `defineApp`. Set `guards` to a map from id to an array of checks. A check returns a `CallFailure` or `undefined`.

The session resolves a scope on first use and keeps the result until the session closes. A denied capability is unavailable and absent from MCP tool lists. Return `unauthenticated` for missing credentials (HTTP 401) and `forbidden` for insufficient permission (HTTP 403). Guards run in order on every call or subscription. A call failure stops the chain before the handler runs.

## Write capabilities with a context

A capability often needs a service from outside, such as the connection to the unit. Give its type one time with `capabilitiesFor<Context>()`, and give the same type to `defineApp<Context>`:

```ts title="aircon.ts"
import { capabilitiesFor, defineApp, fail, ok } from "@acid-cat/core-ts";
import { z } from "zod";

const Offline = z.object({ _tag: z.literal("Offline") });
const capability = capabilitiesFor<{ unit: Unit }>();

export const aircon = defineApp<{ unit: Unit }>({
  title: "Living-room air conditioner",
  targets: { cli: { surfaces: ["cli"] }, mcp: { surfaces: ["mcp"] } },
  capabilities: [
    capability({
      id: "aircon.power.set",
      description: "Turn the unit on or off.",
      audience: ["cli", "mcp"],
      input: z.object({ on: z.boolean() }),
      failures: { Offline },
      run: async ({ on }, { context, signal }) => ((await context.unit.setPower(on, signal)) ? ok(null) : fail({ _tag: "Offline" })),
    }),
  ],
});
```

- `run(input, { signal, context, target })` gets the decoded input, an `AbortSignal`, the context and the target of the session.
- A cancellation aborts the signal, and the call ends as `cancelled`. With `finishAfterCancel: true`, the session waits for `run`, and the call ends with its outcome, for example the value of a server that closed its connections.
- `run` returns `ok(value)`, `ok(report, { verdict: "negative" })` or `fail(failure)`. If `run` throws, the call fails as `internal`.
- `run` can also return a call failure, for example `callFailure("unavailable", "The pump is starting.")`. Each surface gives the client that kind and that message.
- The context comes from the `context` option of `cliMain`, `httpHandler` and the other entry points.
- `availability` and `state` are optional. They give observables that the session reads.

## Write events

`subscribe` returns an async iterable, with one value for each occurrence. This excerpt of `aircon.ts` declares an event:

```ts title="aircon.ts"
import { eventsFor } from "@acid-cat/core-ts";

const Status = z.object({ on: z.boolean(), celsius: z.number() }).meta({ id: "Status" });
const event = eventsFor<{ unit: Unit }>();

export const statusChanged = event({
  id: "aircon.status.changed",
  description: "The status of the unit changed.",
  audience: ["app", "mcp"],
  input: z.object({}),
  payload: Status,
  async *subscribe(_input, { context, signal }) {
    for await (const status of context.unit.changes(signal)) yield { data: status };
  },
});
```

The signal aborts when the subscription ends, however it ends. Release resources then.

`subscribe` can return `callFailure(kind, message)` to refuse the subscription before it starts. The iterable can throw a `CallFailureError` to end the subscription: the client gets `internal` with its message.

## Write the catalog

```ts title="catalog.ts"
import { writeFile } from "node:fs/promises";
import { renderCatalog } from "@acid-cat/core-ts";

await writeFile("acidcat.catalog.json", renderCatalog(aircon, { toJsonSchema }));
```

`toJsonSchema` is the converter of your schema library, for example `z.toJSONSchema`. It is optional: a schema that gives its own JSON Schema through Standard JSON Schema, such as a Zod schema, needs no converter. Without `toJsonSchema`, the catalog takes its input JSON Schema for `input` schemas, and its output JSON Schema for `output`, `failures`, `state` and `payload` schemas. A schema that `withJsonSchema(schema, jsonSchema)` made gives `jsonSchema` to the catalog unchanged, for example a schema of a catalog file.

When another owner writes the catalog file, generate the declarations from the file with `acid-cat generate ts`, as [Share the catalog file](/docs/quick-start/#share-the-catalog-file) tells.

## Serve each surface

| Function | Surface |
| --- | --- |
| `createSession(app, options)` | TypeScript: a handle for each capability and each event |
| `mcpHandler(app, options)` | MCP through HTTP: a web handler |
| `mcpStdioMain(app, options)` | MCP through stdio |
| `httpHandler(app, options)` | HTTP: a web handler |
| `cliMain(app, options)` | CLI |
| `installWebMcp(session)` | WebMCP tools in the page |
| `serve(handler, options)` from `@acid-cat/core-ts/node` | Serves the MCP and HTTP handlers on Node.js |

A web handler is a function from a `Request` to a `Response`.

### On Node.js

```ts title="serve.ts"
import { serve } from "@acid-cat/core-ts/node";

const mcp = mcpHandler(aircon, { name: "aircon", version: "1.0.0", allowedOrigins: [], toJsonSchema, context: { unit } });
const http = httpHandler(aircon, { allowedOrigins: [], toJsonSchema, context: { unit } });

const server = await serve({ "/mcp": mcp, "/": http }, { port: 3000 });
console.log(server.url); // http://127.0.0.1:3000
```

- `serve` takes one handler, or handlers by path prefix. The longest matching prefix wins. Give the MCP handler its own prefix, because it answers on every path.
- `allowedOrigins` lists the origins that can call `mcpHandler` and `httpHandler` (empty by default). When configured, both handlers answer `OPTIONS` preflight requests from allowed origins with 204 and emit `Access-Control-*` and `Vary: Origin` headers on responses.
- `hostname` is `127.0.0.1` by default. Use `0.0.0.0` or `::` to accept connections from the network.
- `server.close()` ends each open subscription as complete, and answers each call in progress before it resolves.
- `allowedOrigins` of `mcpHandler` and `httpHandler` accepts a list of origins or a predicate `(origin, request) => boolean`.
- `closing` of `mcpHandler` and `httpHandler` takes an `AbortSignal` for embedded runtimes. When it aborts, active SSE, WebSocket, and `events/stream` subscriptions end as complete.

Set `principal: (_, context) => context.userId` for MCP and `attachments.owner` to the same function for HTTP. Both callbacks receive the request and its resolved context. MCP resolves the principal at most once per request and uses it as the attachment owner.
- `httpHandler` exposes `screenWebSocket(request)` and `webSocket(request, socket)` for hosts that manage WebSocket upgrades themselves: `screenWebSocket` checks method, `Origin`, path, upgrade headers, and the `acidcat.events.v1` subprotocol, and returns a `Response` on rejection or `{ subprotocol, maximumBytes }` on acceptance before `webSocket` serves the connection.

::: caution
`serve` serves plain HTTP/1.1 by default, and accepts `tls` (Node.js `https.ServerOptions`, including TLS 1.3 via `minVersion: "TLSv1.3"`) for HTTPS and `listener` for a pre-bound `node:net` server or file descriptor handle. Behind a platform such as a load balancer or Cloudflare Tunnel, end TLS on the platform.
:::

### MCP through stdio

```ts title="mcp.ts"
#!/usr/bin/env node
import { mcpStdioMain } from "@acid-cat/core-ts";

mcpStdioMain(aircon, { name: "aircon", version: "1.0.0", context: { unit }, toJsonSchema });
```

The process is one session with one context. Defects go to standard error. Never write to standard output from a capability.

With `textOnly: true`, the options of `mcpHandler` and `mcpStdioMain` serve the tools as [text only](/spec/surfaces/mcp/#tools): no tool has `outputSchema`, and a tool result gives its value once, as JSON text, with no `structuredContent`. This costs an agent fewer tokens. The option is off by default.

### Skills

The MCP server of a target serves the [skills](/spec/surfaces/mcp/#skills) that the target names in `options.mcp.skills`. The `skills` member of the application gives each skill, by skill name. `readSkill(directory)` from `@acid-cat/core-ts/node` reads the skill in a directory:

```ts
import { defineApp } from "@acid-cat/core-ts";
import { readSkill } from "@acid-cat/core-ts/node";

const aircon = defineApp({
  targets: { mcp: { surfaces: ["mcp"], options: { mcp: { skills: ["aircon"] } } } },
  capabilities: [statusGet, powerSet],
  skills: { aircon: await readSkill(new URL("./skills/aircon/", import.meta.url)) },
});
```

`mcpHandler` and `runMcpStdio` throw a `TypeError` when a skill of their target has no files, no `SKILL.md`, a frontmatter name that is not the name of the skill, or files that break another rule of the surface. In a runtime with no file system, such as a Cloudflare Worker, pass pre-parsed frontmatter to `defineSkill(files, frontmatter)` from `@acid-cat/core-ts` to avoid bundling a YAML parser (`skills: { aircon: defineSkill({ "SKILL.md": skillMd }, { name: "aircon", description: "Control the air conditioner." }) }`), or parse YAML at run time with `skill(files)` from `@acid-cat/core-ts/skills`. Only `@acid-cat/core-ts/skills` and `@acid-cat/core-ts/node` contain a YAML parser, so a bundle of the main entry has none.

### Typed calls in code

```ts
import { createSession } from "@acid-cat/core-ts";

await using session = createSession(aircon, { target: "app", context: { unit }, toJsonSchema });
const result = await session.call(powerSet, request.body); // validates an untrusted input
if (!result.ok) console.log(result.error._tag); // "Offline"

const power = session.handle(powerSet);
power.availability.subscribe(render);
await power.execute({ on: true });
```

`session.handle`, `session.call` and `session.eventHandle` accept a local definition, a forwarded definition, or the generated declaration that the session forwarded from. `session.eventHandle(event)` gives a typed event handle whose `subscribe` gives an async iterable of occurrences.

### WebMCP

This excerpt of `page.ts` registers the tools of a session:

```ts title="page.ts"
const session = createSession(app, { target: "app", context, toJsonSchema });
const webmcp = installWebMcp(session);
webmcp?.status.subscribe(({ phase, message }) => console.log(phase, message));
```

Use a session whose target has the `webmcp` surface. With no WebMCP host in the browser, `installWebMcp` returns `undefined`, and the page works without tools.

### A context for each request

The options of `httpHandler` and `mcpHandler` also accept `attachments: { store, maximumBytes, owner }` to enable streaming [attachments](/spec/extensions/attachments/) over HTTP (`/attachments`) and MCP (`resources/read` for `attachment://<handle>`), backed by `memoryAttachmentStore()` or a custom `AttachmentStore` (such as Cloudflare R2).

`mcpHandler` and `httpHandler` take `context`, which all requests share, or `createContext(request)`, which makes one for each request. `createContext` can return `refuse(status, message, headers?)` to reject a request before any session opens, or resolve optional caller identity for mixed-visibility targets where protected capabilities return `callFailure("unauthenticated" | "forbidden" | "rate-limited", message, { retryAfterSeconds })` (HTTP 401/403/429, with `Retry-After` set automatically from `retryAfterSeconds`) without blocking public capabilities or `tools/list`. Pass `onResponse({ request, status, headers, context })` to stamp response headers (such as `x-d1-bookmark`, `X-Request-Id`, or `WWW-Authenticate` on 401) after execution and before context disposal; `httpClient(url, { headers, onResponse })` accepts a dynamic header function and a response header hook. Use `createContext` to authenticate:

```ts
import { httpHandler, refuse } from "@acid-cat/core-ts";

const handler = httpHandler(aircon, {
  allowedOrigins: [],
  toJsonSchema,
  createContext: async (request) => {
    const caller = await accounts.caller(request.headers.get("Authorization"));
    if (caller === undefined) return refuse(401, "Give a valid token.", { "WWW-Authenticate": "Bearer" });
    return { unit, caller };
  },
});
```

## The command line

The generated declarations keep the catalog’s [output views](/docs/concepts/surfaces/#output-views). Return the complete value from the handler. The CLI selects a view after validation.

`cliMain` builds the command line of the target of the `cli` target:

```sh
node cli.ts aircon temperature set --celsius 22
node cli.ts aircon schedule set --days mon --days fri --hours 7 --hours 18
node cli.ts listCatalog
node cli.ts aircon power set --help
node cli.ts watchEvent aircon.status.changed --cursor 41 --max-age-ms 300000
```

Declare aliases in the `cli` member of the `cli` target. `cliAlias(capabilityOrEvent, fixedInput?)` types the fixed input from the input schema, `cliAliasDefault(…)` makes the default alias, and `cliAliasArguments(capabilityOrEvent, ["path"])` makes an alias that takes properties of the input as positional arguments:

```ts
targets: {
  cli: {
    surfaces: ["cli"],
    cli: {
      aliases: {
        status: cliAlias(statusGet),
        "--on": cliAlias(powerSet, { on: true }),
        "--off": cliAlias(powerSet, { on: false }),
        fan: cliAlias(fanSet),
        "fan high": cliAlias(fanSet, { speed: "high" }),
        export: cliAliasArguments(statusExport, ["path"]),
      },
    },
  },
},
```

```sh
node cli.ts --on      # same as: node cli.ts aircon power set --on
node cli.ts fan high  # same as: node cli.ts aircon fan set --speed high
node cli.ts export status.json  # same as: node cli.ts aircon status export --path status.json
```

By default, the command line writes JSON only. The `output` option adds a human form, with output flags such as `--json` and formatters made by `cliFormat` and `cliFailureFormat` (for shared app-wide failure-tag formatters). Set `options.cli.flagCase` on the CLI target to `"exact"` (default), `"kebab"`, or `"any"` to control CLI flag naming. With `default: "auto"`, the human form is used on a terminal, and JSON in a pipe, in CI or under a coding agent. A capability whose output schema is a string with `contentMediaType`, such as `z.string().meta({ contentMediaType: "text/plain" })`, writes its value as it is in each form, so `aircon report > status.txt` writes a text file. See [document outputs](/spec/surfaces/cli/#documents). A capability whose input has a string `cursor` and whose output has an array `items` and `nextCursor` writes every item of every page in one value, and `--limit` caps the total, such as `aircon readings --limit 13`. See [page outputs](/spec/surfaces/cli/#pages). The flag `--where` of the input property `where` is a [filter flag](/spec/surfaces/cli/#filters): `aircon readings --where mode=cool --where fan!=auto` keeps the readings whose mode is `cool` and whose fan speed is not `auto`, the help lists the fields that a filter can use, a filter that is not valid stops with exit code 3, and a page output gives the same `where` to each call. In the other direction, the value `-` of a flag that takes JSON text, or of a string input property with `contentMediaType`, reads [standard input](/spec/surfaces/cli/#standard-input): `aircon restore --status - < status.json`.

Each command comes from the catalog. A server, or an MCP server through stdio, is a capability of the `cli` target with an alias, such as `aircon serve` (add `--capnp 0` for a Cap'n Proto listener on loopback) and `aircon mcp` in [the example](/examples/core-ts/). A server is a capability with `finishAfterCancel: true`, and `serveUntilCancelled` from `@acid-cat/core-ts/node` is its work: after Ctrl+C, it closes and ends the call with its value, so the program exits with 0. A port in use ends the call as `unavailable`. For an MCP server, give the signal of the call to the option `signal` of `runMcpStdio`: it stops the server and lets go of standard input. `httpHandler(application, settings)` and `runMcpStdio(application, settings)` serve the application of the session with the context of the session.

## Forward to a server

A program can run some capabilities and events itself, and [forward](/spec/invocation/#forwarding) the others to a provider: the code that does the operations of a target. A session is a provider, and so is the client of a server, `httpClient(url)`. `forwardCapability(declaration, provider)` and `forwardEvent(declaration, provider)` forward one declaration. `forwardRest(app, declarations, provider)` forwards each declaration that the application does not have. A program gives a handler to each capability that it runs itself, and forwards the rest with one call. This excerpt of [`examples/aircon/core-ts/aircon.ts`](https://github.com/Hebilicious/acidcat/blob/main/examples/aircon/core-ts/aircon.ts) runs `aircon.status.export` and the servers in the program, and forwards each other declaration of the catalog:

```ts
export function forwardedTo(provider: Provider): App<Context> {
  const statusExportOfServer = capability({
    ...catalog.airconStatusExport,
    run: async ({ path }, { signal }) => {
      const status = await provider.invoke(catalog.airconStatusGet.id, {}, { signal });
      if ("kind" in status) return status;
      return status.ok ? written(path, status.value) : fail({ _tag: "Offline" });
    },
  });
  const app = defineApp<Context>({ ...catalog.application, capabilities: [statusExportOfServer, serverRun, mcpServe] });
  return forwardRest(app, catalog.declarations, () => provider);
}
```

On external calls and subscriptions, the client gets the outcome and occurrences of the server without change: the value, the failure, or the call failure with its kind and its message. On typed calls (`session.handle` and `session.call`) and typed subscriptions (`session.eventHandle`), the session accepts the generated declarations that were forwarded and validates remote values, failures and payloads against their Standard Schemas. `listCatalog` shows the availability that the server gives. The [README of the core](https://github.com/Hebilicious/acidcat/blob/main/packages/core-ts/README.md#forward-to-a-provider) tells the whole model of providers and forwarding.

## Serve Cap'n Proto

On TCP, TLS or Unix sockets, set the same Zstandard option on both peers. Use `zstd: true` for stateless compression with word prediction on large messages. Use `zstdStream: true` for streaming compression with a 64 KiB window in each direction. Select only one mode. Leave packing off. WebSocket supports neither mode. Avoid streaming compression when secrets and untrusted input share a connection. See [framing and limits](/spec/surfaces/capnp/#zstandard-framing).

Set `bearerToken` on the client for Gate authentication. For a typed service, run [`acid-cat generate capnp`](/docs/reference/cli/) with `--bindings api.bindings.json`. Import the generated JSON and pass `{ bindings, mode: "gate", target: "api" }` to both `serveCapnp` and `connectCapnp`. Gate lists the typed calls that can use one RPC with a deadline. Other cancellable calls keep a handle so the client can receive the final outcome. Use `startCall` to request a handle. Set `batchLimit` on the server to limit each typed delivery to between 1 and 128 queued occurrences. An invalid value uses the default of 128. Both peers use the same bindings for [compact typed occurrences](/spec/surfaces/capnp/#typed-occurrences).

`@acid-cat/core-ts/capnp` serves the binary [Cap'n Proto surface](/spec/surfaces/capnp/) over Level 1 two-party Cap'n Proto RPC (`serveCapnpTransport`, `capnpClient`, and `capnpProvider`), and `@acid-cat/core-ts/node-capnp` provides `serveCapnp`, `serveCapnpConnectionSocket`, `serveTlsAlpn`, and `connectCapnp` over TCP, TLS 1.3 (ALPN `acidcat-capnp`, with single-port HTTP/2 + HTTP/1.1 + Cap'n Proto multiplexing), Unix sockets, or WebSocket binary framing (`acidcat.capnp.v1`). Both subpath entries use `capnp-es` and `capnp-rpc` as optional peer dependencies so applications that do not use Cap'n Proto pay zero bundle or install cost.

To negotiate [stateless binary Cap'n Proto payloads](/spec/surfaces/http/#binary-capn-proto-payloads) (`Content-Type` / `Accept: application/capnp`) over HTTP/1.1 or HTTP/2 on `POST {base}/capabilities/{id}`, pass `capnp: httpCapnpCodec(bindings, { target, limits })` from `@acid-cat/core-ts/capnp` to `httpHandler` and `httpClient`. Both full RPC bindings and `--messages-only` bindings work.

## Read more

- The full [`@acid-cat/core-ts` README](https://github.com/Hebilicious/acidcat/blob/main/packages/core-ts/README.md): every option, poll and webhook delivery, human output, and a server that is a capability of the command line.
- [`@hebilicious/acidcat-nuxt`](https://github.com/Hebilicious/acidcat-nuxt): Nuxt 4.7 and Nuxt 5 module for HTTP, MCP, SSR forwarding, reactive Vue composables, WebMCP, and opt-in WebSocket events.
- [The air conditioner on the TypeScript core](/examples/core-ts/), in a code explorer.
- [Surfaces](/docs/concepts/surfaces/) and [the TypeScript surface](/spec/surfaces/typescript/).
