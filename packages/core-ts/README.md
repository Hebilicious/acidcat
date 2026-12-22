# @acid-cat/core-ts

`@acid-cat/core-ts` is an AcidCat core in plain TypeScript. You define capabilities and events once, and the package serves them through the TypeScript, HTTP, Cap'n Proto (opt-in `@acid-cat/core-ts/capnp` and `@acid-cat/core-ts/node-capnp` with optional peer `capnp-es`), MCP, CLI and WebMCP surfaces. It is one implementation of the [AcidCat specification](../../spec/README.md).

Use it if you want AcidCat without Effect. A capability is an async function, and an event is an async iterable. Validate inputs with any [Standard Schema](https://standardschema.dev) library, such as Zod, Valibot or ArkType. The application writes its own catalog from its code.

```sh
pnpm add @acid-cat/core-ts
pnpm add ws yaml  # only for the Node.js entries and @acid-cat/core-ts/skills
```

`ws` and `yaml` are optional peer dependencies. Install `ws` for `@acid-cat/core-ts/node` and `@acid-cat/core-ts/node-capnp`. Install `yaml` for `@acid-cat/core-ts/node` and `@acid-cat/core-ts/skills`. The main entry needs neither, so a CLI, a stdio MCP server or a Worker that imports only `@acid-cat/core-ts` does not install them.

## HTTP client credential refresh

Use `httpClient(url, { headers: readHeaders, onUnauthorized: async (id) => id !== "auth.renew" && await renew() })`. Make `renew` update the token that `readHeaders` reads. The hook gets the capability id after a 401. Return false for sign-in and renewal calls. Otherwise refresh the credentials and return true to retry once with the same input. The client reads the headers again. A second 401 ends the call. If concurrent calls share credentials, the hook can wait for the same renewal.

## Browser credentials

Pass `cors: { credentials: true, exposeHeaders: ["X-Request-Id"] }` in the HTTP or MCP server options. Allow only trusted origins. Enable credentials for browser requests that use cookies. Set the exposed header names to the ones the page reads. If you omit the list, the server exposes the standard AcidCat headers with credentials and `*` without them.

## OAuth discovery

Set `oauth: { resource, authorizationServers }` on the MCP HTTP surface. Give the public HTTPS resource URL and the HTTPS issuer URLs. Route `/.well-known/oauth-protected-resource` and that path followed by the resource path to the same MCP handler. Check credentials in the request context. The handler serves public metadata and adds a Bearer challenge to 401 responses. It gets scopes from catalog access.

## Scopes and guards

Pass the generated `Scopes<Context>` as `resolveScopes` to `defineApp`. Set `guards` to a map from id to an array of checks. A check returns a `CallFailure` or `undefined`.

The session resolves a scope on first use and keeps the result until the session closes. A denied capability is unavailable and absent from MCP tool lists. Return `unauthenticated` for missing credentials (HTTP 401) and `forbidden` for insufficient permission (HTTP 403). Guards run in order on every call or subscription. A call failure stops the chain before the handler runs.

## Quick start

A command line with one command:

```ts
import { cliMain, defineApp, defineCapability, ok } from "@acid-cat/core-ts";
import type { ToJsonSchema } from "@acid-cat/core-ts";
import { z } from "zod";

const lamp = { on: false };

const powerSet = defineCapability({
  id: "lamp.power.set",
  description: "Turn the lamp on or off.",
  audience: ["cli"],
  input: z.object({ on: z.boolean() }),
  output: z.object({ on: z.boolean() }),
  run: ({ on }) => {
    lamp.on = on;
    return ok({ on });
  },
});

const app = defineApp({
  title: "Desk lamp",
  targets: { cli: { surfaces: ["cli"] } },
  capabilities: [powerSet],
});

const toJsonSchema: ToJsonSchema = (schema) => {
  if (!(schema instanceof z.ZodType)) throw new Error("Only Zod schemas.");
  return z.toJSONSchema(schema, { target: "draft-2020-12" });
};

cliMain(app, { name: "lamp", version: "0.1.0", context: {}, toJsonSchema });
```

```sh
$ node lamp.ts lamp power set --on
{
  "on": true
}
```

To serve the same app over HTTP or MCP, add those surfaces to a target and pass the app to `httpHandler` or `mcpHandler`. See [Serve capabilities and events](#serve-capabilities-and-events).

## Write capabilities

```ts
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

No type parameter is required: the types come from the schemas. The only one you may give is the context type, when capabilities need a service from outside, such as `unit` in the example above. `capabilitiesFor<Context>()` sets it once for all capabilities, and the same `Context` goes to `defineApp<Context>`. The context itself comes from the `context` option of `cliMain`, `httpHandler` and the other entry points.

- For a checker, return `ok(report)` when the check passes and `ok(report, { verdict: "negative" })` when it finds a problem. Both use the declared output schema. A [negative verdict](../../spec/invocation.md#verdicts) keeps the report on standard output with exit code 1 and in the MCP result with `isError: true`.
- With `input: z.object({ path: z.string(), strict: z.boolean().optional() })`, set `inputPropertyAudience: { strict: ["cli"] }` to offer `strict` only to the `cli` target. Every target of the capability can send `path`. Other targets omit `strict`. A call that supplies a hidden property fails with `invalid-input` before decoding.
- `run(input, { signal, context, target })` gets the decoded input (`{}` without an input schema), an `AbortSignal`, the context, and the session's target.
- When the call is cancelled, the signal aborts, and the call ends as `cancelled` at once. With `finishAfterCancel: true`, the session waits for `run` instead, and the call ends with the outcome of `run` ([Cancellation](../../spec/invocation.md#cancellation-and-concurrency)). This is also true when the session closes, or when the client goes away. Use it for work that runs until a client stops it, such as a server:

  ```ts
  const serveApi = capability({
    ...catalog.appServe,
    finishAfterCancel: true,
    run: async (_input, { context, signal }) => {
      const server = await context.startServer();
      if (!signal.aborted) await once(signal, "abort");
      await server.close();
      return ok(null);
    },
  });
  ```

  The signal can abort while the server starts. `once` does not see an abort that came before it, so check `signal.aborted` first. On Node.js, `serveUntilCancelled` does this work for a server, as [Run some capabilities, forward the others](#run-some-capabilities-forward-the-others) shows.
- `run` returns `ok(value)`, `ok(report, { verdict: "negative" })` or `fail(failure)`. The types check the value against the output schema and the failure against `failures`. A failure schema describes the whole object, `_tag` included. If `run` throws, the call fails as `internal`.
- `run` can also return a call failure, `callFailure(kind, message)`, for example `callFailure("unavailable", "The pump is starting.")`. Each surface gives the client that kind and that message.
- `readOnly`, `destructive` and `idempotent` are optional [hints](../../spec/catalog.md#capabilities).
- `availability` is an optional function that returns an observable. The session reads it with `getSnapshot` when a call arrives, and subscribes only while something listens.
- `state` is an optional `{ schema, source }` for [state](../../spec/invocation.md#state). The handle exposes it as `snapshot`.
- `run`, `availability` and `state` get the same `Context`.
- A capability that takes [filters](../../spec/extensions/filters.md) has the input property `where`. Write its schema with a catalog library, such as `catalog.where(reading)` of `@acid-cat/catalog`, and [generate the declarations](#generate-the-declarations-from-a-catalog-file): the type of `where` is an array of a union with one member for each field, such as `{ field: "mode"; op: "=" | "!="; values: ReadonlyArray<Mode> }`. `whereMatches(where, item)` tells whether an item matches each filter, so a handler can filter a list before it takes a page:

  ```ts
  run: ({ limit = 10, cursor = "0", where }) => {
    const matching = READINGS.filter((reading) => whereMatches(where, reading));
    const first = Number(cursor);
    return ok({ items: matching.slice(first, first + limit), nextCursor: first + limit < matching.length ? String(first + limit) : null });
  },
  ```

  A provider that reads a database gives the filters to its query. The type `Filter` is one filter of any field.
- The second argument of `run` has the `context`, the `signal`, the `target` of the session, and `application`: the application of the session. Give `application` to `httpHandler`, `mcpHandler` or `runMcpStdio` in place of an application and its context: the surface serves the application of the session with the context of the session, for example to [serve another target](#run-some-capabilities-forward-the-others). For another function that takes an application, such as `createSession`, `application.use((app, context) => …)` gives it the application and the context of the session. The context has the type of the application, which a capability does not know, so a capability can give only the context of the session. The `subscribe` of an event also gets `target` and `application`.
- `defineCapability` and `capabilitiesFor` keep the literal type of `id`. An application lists only capabilities made by them.

## Write events

An [event](../../spec/events.md) is a kind of thing that happens, which clients can follow. `subscribe` returns an async iterable with one value per occurrence.

```ts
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

export const aircon = defineApp<{ unit: Unit }>({ targets, capabilities: [powerSet], events: [statusChanged] });
```

- `subscribe(input, { signal, context, target, cursor, maxAgeMs })`. The signal aborts when the subscription ends, however it ends. Release resources then.
- Each value is `{ data }`, with optional `eventId`, `timestamp`, `cursor` and `truncated`. The session fills in a missing `eventId` and `timestamp` as [Occurrences](../../spec/events.md#occurrences) says. With no payload schema, `data` is `{}`.
- If `subscribe` or the iterable throws, or `data` does not match the payload schema, the subscription fails as `internal` and the details go to `onDefect`.
- `subscribe` can return a call failure, `callFailure(kind, message)`, or throw a `CallFailureError`, to refuse the subscription before it starts. The client gets that call failure with its kind. The iterable can throw a `CallFailureError` to end a subscription that started: the client gets `internal` with its message, also before the first occurrence ([Ending](../../spec/events.md#ending)).
- The session asks for the first value before the `subscribe` promise resolves, so an async generator runs to its first `await` or `yield` first. Register a listener on the source before that point to see every change after `subscribe` resolves.
- To support [resuming](../../spec/events.md#resuming), give a `cursor` with each value and honor the `cursor` and `maxAgeMs` you receive.
- `defineEvent` and `eventsFor` keep the literal type of `id`. Capabilities and events share one set of ids.

## Write the catalog

```ts
import { writeFile } from "node:fs/promises";
import { renderCatalog } from "@acid-cat/core-ts";

const toJsonSchema = (schema) => z.toJSONSchema(schema, { target: "draft-2020-12" });
await writeFile("acidcat.catalog.json", renderCatalog(aircon, { toJsonSchema })); // canonical form
```

The catalog takes the JSON Schema of each schema from one of these, in this order:

1. A schema that `withJsonSchema` made: its JSON Schema, unchanged.
2. The option `toJsonSchema`, when you give it. Pass your schema library's converter.
3. A schema that gives its own JSON Schema through [Standard JSON Schema](https://standardschema.dev/json-schema), for example a Zod schema, in draft 2020-12. The catalog takes its input JSON Schema for capability and event `input` schemas, and its output JSON Schema for `output`, `failures`, `state` and `payload` schemas.

A schema that none of these gives makes `catalogOf` and `renderCatalog` throw an error that tells you to give `toJsonSchema`. Each surface takes the same optional `toJsonSchema`. A surface writes the catalog the first time that it needs it, and gives the error then. For example, the HTTP surface gives it when a client asks for `GET /catalog`, not when the server starts. To find the error before you serve, call `renderCatalog` in a test.

### Carry a JSON Schema that you write

`withJsonSchema(schema, jsonSchema)` makes a schema that validates with `schema`, any Standard Schema, and gives `jsonSchema` to the catalog unchanged. Put the types that `jsonSchema` refers to in its `$defs`. The catalog moves them to its own `$defs`.

```ts
import { withJsonSchema } from "@acid-cat/core-ts";

const input = withJsonSchema(z.object({ speed: FanSpeed }), {
  type: "object",
  properties: { speed: { $ref: "#/$defs/FanSpeed" } },
  required: ["speed"],
  $defs: { FanSpeed: { enum: ["auto", "low", "medium", "high"] } },
});
```

To carry the schemas of a catalog file, generate the declarations from the file, as the next section tells. A program does not read the catalog file when it runs.

### Generate the declarations from a catalog file

When a catalog file is the source, for example a Pkl catalog that several programs share, let `acid-cat generate` write the declarations at build time:

```sh
acid-cat generate ts acidcatgen/aircon.acidcat.json --out acidcatgen/catalog.ts
```

The generated module has a declaration for each capability and each event, with every member except the handler. Its schemas carry the JSON Schema of the file through `withJsonSchema`, and check each value with code in the module, so the program needs no schema library and no `toJsonSchema`. The module imports only `@acid-cat/core-ts` and `@acid-cat/spec-ts`. `declarations` lists all of them, for [`forwardRest`](#forward-to-a-provider). Spread each declaration, and add the handler, the state source and the availability:

```ts
import { capabilitiesFor, defineApp, ok } from "@acid-cat/core-ts";
import * as catalog from "./acidcatgen/catalog.ts";

const capability = capabilitiesFor<Context>();

export const powerSet = capability({
  ...catalog.airconPowerSet,
  run: ({ on }, { context }) => context.unit.setPower(on),
});

export const aircon = defineApp<Context>({ ...catalog.application, capabilities: [powerSet] });
```

`renderCatalog(aircon)` then gives the catalog file byte for byte. Compare the two in a test. Commit the generated file, and run the command with `--check` in CI. See [`acid-cat generate`](../cli/README.md#generate) for the keywords that the checks support, and the [air conditioner](../../examples/aircon/core-ts/aircon.ts) for a full program.

## Serve capabilities and events

| Function | Surface | Result |
| --- | --- | --- |
| `createSession(app, options)` | [TypeScript](../../spec/surfaces/typescript.md), which maps the [programmatic surface](../../spec/surfaces/programmatic.md) | A session with a handle per capability and an event handle per event |
| `mcpHandler(app, options)` | [MCP](../../spec/surfaces/mcp.md#http) over HTTP | `(request: Request) => Promise<Response>` |
| `mcpHandshake(handler)` | [MCP](../../spec/surfaces/mcp.md#earlier-revisions-through-http), earlier revisions | The handler, plus the `initialize` handshake. From [`@acid-cat/mcp-handshake`](../mcp-handshake) |
| `mcpStdioMain(app, options)`, `runMcpStdio(…)` | [MCP](../../spec/surfaces/mcp.md#stdio) over stdio | The process's MCP server, or a promise that resolves when the input ends or the option `signal` aborts |
| `httpHandler(app, options)` | [HTTP](../../spec/surfaces/http.md) | `(request: Request) => Promise<Response>` |
| `cliMain(app, options)`, `runCli(…)` | [CLI](../../spec/surfaces/cli.md) | The process's command line, or an exit code |
| `httpClient(url, options)` | [CLI](../../spec/surfaces/cli.md#server) | A client for a server's HTTP surface. It is a [provider](#forward-to-a-provider) |
| `installWebMcp(session)` | [WebMCP](../../spec/surfaces/webmcp.md) | Tools in the page, with a status |
| `serve(handler, options)` from `@acid-cat/core-ts/node` | MCP and HTTP | A Node.js server. See [Serve on Node.js](#serve-on-nodejs) |
| `serveUntilCancelled(handler, options)` from `@acid-cat/core-ts/node` | MCP and HTTP | The work of a capability that serves until its call is cancelled. See [Run some capabilities, forward the others](#run-some-capabilities-forward-the-others) |

`textOnly: true` of `mcpHandler` and `runMcpStdio` serves the tools as [text only](../../spec/surfaces/mcp.md#tools): no tool has `outputSchema`, and a tool result gives the value only as JSON text, with no `structuredContent`. An agent then reads each value once. The default is `false`.

Options that tune event delivery:

| Option | Of | Default | Meaning |
| --- | --- | --- | --- |
| `bufferLimit` | `createSession`, `httpHandler`, `mcpHandler`, `runMcpStdio` | 256 | Occurrences kept per subscription for a [slow client](../../spec/events.md#slow-clients) |
| `keepaliveMs` | `httpHandler` | 15 seconds | Idle time before a comment line on a server-sent events stream, or a `ping` frame on a WebSocket (`0` disables unsolicited WebSocket pings for hibernating runtimes) |
| `connectionInitTimeoutMs` | `httpHandler` | 5 seconds | Maximum wait for `connection_init` after a WebSocket upgrades (`0` disables the timeout) |
| `heartbeatMs` | `mcpHandler`, `runMcpStdio` | 15 seconds | Heartbeat interval of `events/stream` when the request suggests none. A suggestion in `params.heartbeatMs` gets a grant from 1 to 60 seconds ([Push](../../spec/surfaces/mcp.md#push)) |
| `clock` | `mcpHandler`, `runMcpStdio`, `webhookDelivery` | System clock | Time and timers for leases, heartbeats, lifetimes, retries and the wait for each webhook answer. Tests pass their own |

### MCP headers

MCP tools replace `.` with `_` in capability ids (for example `aircon.power.set` becomes `aircon_power_set`, max 64 characters). `mcpHandler` checks the [headers](../../spec/surfaces/mcp.md#headers) of each request of revision `2026-07-28` against its body: `Mcp-Method`, `Mcp-Name` (the underscore tool name for `tools/call`, the dotted event id for `events/*`, or `params.uri` for `resources/read`), and an `Mcp-Param-*` header for each property of the input schema of the tool or the event that has `x-mcp-header`. A mismatch gets 400 and `-32020`. To annotate a property with Zod, use `.meta({ "x-mcp-header": "Region" })`.

### MCP poll and webhook delivery

`mcpHandler` and `runMcpStdio` serve [poll](../../spec/surfaces/mcp.md#poll) delivery. Over HTTP, a lease's session gets the context of the request that started it; over stdio, the process's context. Leases live in memory. `handler.close()` (or `await using`) ends every lease and webhook subscription; over stdio, the end of the server does.

| `poll` option | Default | Meaning |
| --- | --- | --- |
| `leaseMs` | 5 minutes | Time without a poll before a lease ends |
| `bufferLimit` | 1000 | Occurrences each lease keeps |
| `maxEvents` | 100 | Occurrences per result when the request gives no `maxEvents` |
| `nextPollMs` | 2000 | The `nextPollMs` of each result |

The `principal(request)` option of `mcpHandler` returns the client's identity, such as a verified token's subject, or `undefined`. It is part of each lease key and webhook subscription key, so one client cannot read another's lease. Over stdio, leases have no principal.

[Webhook](../../spec/surfaces/mcp.md#webhook) delivery is off by default and works only over HTTP. Enable it with the `webhooks` option and `webhookDelivery(options)` from `@acid-cat/core-ts/node`. It needs `principal`.

```ts
import { mcpHandler } from "@acid-cat/core-ts";
import { serve, webhookDelivery } from "@acid-cat/core-ts/node";

const mcp = mcpHandler(aircon, {
  name: "aircon",
  version: "1.0.0",
  allowedOrigins: [],
  toJsonSchema,
  context: { unit },
  principal: (request) => verifiedSubject(request), // string | undefined
  webhooks: webhookDelivery({ maxTtlMs: 3_600_000 }),
});
await serve({ "/mcp": mcp });
```

| `webhookDelivery` option | Default | Meaning |
| --- | --- | --- |
| `allow(url)` | None | The allowlist. A URL for which it returns `true` skips verification |
| `allowPrivateNetworks` | `false` | Also connect to addresses that are not globally routable. For tests and private networks only |
| `ca` | None | Extra certificate authorities to trust, in PEM form |
| `maxTtlMs`, `minTtlMs` | 1 hour, 1 minute | Bounds on the granted lifetime |
| `maxSubscriptions` | 100 | Webhook subscriptions per principal |
| `attempts`, `retryWindowMs` | 5, 15 minutes | Attempts per delivery, and their time window |
| `retryDelayMs(attempt)` | 10 s, 30 s, 90 s, 270 s | The wait before the next attempt |
| `timeoutMs` | 5 seconds | Wait for each response |
| `rotationGraceMs` | 5 minutes | How long the old secret still signs after a new one |
| `signingKeys` | None | Ed25519 keys, as private JWKs, that also [sign each request](../../spec/surfaces/mcp.md#webhook). To change keys, give the new key beside the old one |
| `egressIpRanges` | None | The IP ranges from which the server sends, as CIDR text, for the Server Card |

`webhookDelivery` throws a `TypeError` for a signing key or an egress range that breaks the rules of [webhook delivery](../../spec/surfaces/mcp.md#webhook).

Verifications are kept in memory while the process runs. The server checks the endpoint's TLS certificate, never logs or returns a secret, and never passes on the endpoint's response text: `lastError` and `CallbackEndpointError` carry only a category such as `http_4xx`.

### MCP skills

A target names its [skills](../../spec/surfaces/mcp.md#skills) in `options.mcp.skills`, and the `skills` member of the application gives each skill, by skill name. `skill(files)` from `@acid-cat/core-ts/skills` makes a skill from its files: each path, relative to the directory of the skill, with its bytes or its text. It reads the YAML frontmatter of the `SKILL.md`. `readSkill(directory)` from `@acid-cat/core-ts/node` reads the skill in a directory. `mcpHandler` and `runMcpStdio` then serve `skills/list`, `skills/get`, `resources/list` and `resources/read` in revision `2026-07-28`. They compute the SHA-256 digest of each file with Web Crypto.

Only `@acid-cat/core-ts/skills` and `@acid-cat/core-ts/node` contain a YAML parser. The main entry, `@acid-cat/core-ts`, has no YAML parser and no Node.js module, and the package sets `"sideEffects": false`, so a bundle holds only the code that the program imports. In a Cloudflare Worker or other edge runtime, pass pre-parsed frontmatter to `defineSkill(files, frontmatter)` from `@acid-cat/core-ts` to register a skill without bundling `yaml`, or parse YAML at run time with `skill(files)` from `@acid-cat/core-ts/skills`:

```ts
import { defineSkill } from "@acid-cat/core-ts";
import skillMd from "./skills/aircon/SKILL.md";

const skills = {
  aircon: defineSkill({ "SKILL.md": skillMd }, { name: "aircon", description: "Control the air conditioner." }),
};
```

On Node.js, read the directory:

```ts
import { defineApp, mcpHandler } from "@acid-cat/core-ts";
import { readSkill } from "@acid-cat/core-ts/node";

const aircon = defineApp({
  targets: { mcp: { surfaces: ["mcp"], options: { mcp: { skills: ["aircon"] } } } },
  capabilities: [statusGet, powerSet],
  skills: { aircon: await readSkill(new URL("./skills/aircon/", import.meta.url)) },
});
```

`mcpHandler` and `runMcpStdio` throw a `TypeError` when a skill of their target has no files, a path that is not valid, no `SKILL.md`, a frontmatter with no string `name` and `description`, a `name` that is not the name of the skill, more than 512 files, or more than 16 MiB of files.

### MCP Server Card

`mcpHandler` serves an MCP [Server Card](../../spec/surfaces/mcp.md#server-card) at the URL of the server and `/server-card`, for example `/mcp/server-card`. It is on by default. `serverCard: false` turns it off.

| Option | Default | Use |
| --- | --- | --- |
| `serverCard.name` | From the host of the URL and `name` ([Default name](../../spec/surfaces/mcp.md#default-name)) | The name of the server in a registry. `name` stays the name that `server/discover` gives |
| `serverCard.description` | The description of the catalog, else `instructions`, else `name` ([Default description](../../spec/surfaces/mcp.md#default-description)) | |
| `serverCard.url` | The URL of the request, without `/server-card` | Give the `https` URL when a platform in front of the server ends TLS |

With webhook delivery, the card also gives the public keys of `signingKeys` and the `egressIpRanges`. `mcpHandshake` adds its revisions to the card. A setting that breaks the [startup rules of the card](../../spec/surfaces/mcp.md#server-card), such as a `version` range with the card on, makes `mcpHandler` throw a `TypeError`. The defaults never make it throw.

```ts
const mcp = mcpHandler(aircon, {
  name: "aircon",
  version: "1.0.0",
  allowedOrigins: [],
  toJsonSchema,
  context: { unit },
  serverCard: { name: "com.example/aircon" },
  principal: (request) => verifiedSubject(request),
  webhooks: webhookDelivery({ signingKeys: [signingJwk], egressIpRanges: ["203.0.113.0/24"] }),
});
await serve({ "/mcp": mcpHandshake(mcp) });
```

### Serve on Node.js

`@acid-cat/core-ts/node` serves web handlers on Node.js with `node:http` and no other dependency.

```ts
import { serve } from "@acid-cat/core-ts/node";

const mcp = mcpHandler(aircon, { name: "aircon", version: "1.0.0", toJsonSchema, context: { unit } });
const http = httpHandler(aircon, { toJsonSchema, context: { unit } });

const server = await serve({ "/mcp": mcp, "/": http }, { port: 3000 });
console.log(server.url); // http://127.0.0.1:3000
```

- `allowedOrigins` of `mcpHandler` and `httpHandler` accepts a list of origins or a predicate `(origin, request) => boolean`. When configured, both handlers answer `OPTIONS` preflight requests from an allowed origin with 204 and `Access-Control-*` / `Vary` headers (echoing valid `Access-Control-Request-Headers` tokens before authentication), emit `Access-Control-Allow-Origin`, `Access-Control-Expose-Headers`, and `Vary: Origin` on responses for allowed origins, and reject disallowed origins with 403. A request with no `Origin` header is accepted. The default is no origin.
- `closing` of `mcpHandler` and `httpHandler` takes an `AbortSignal` for embedded runtimes. When it aborts, open SSE, WebSocket, and `events/stream` subscriptions end as complete.

Set `principal: (_, context) => context.userId` for MCP and `attachments.owner` to the same function for HTTP. Both callbacks receive the request and its resolved context. MCP resolves the principal at most once per request and uses it as the attachment owner.
- `httpHandler` exposes `screenWebSocket(request)` and `webSocket(request, socket)` for hosts that manage WebSocket upgrades themselves: call `screenWebSocket(request)` before the upgrade to enforce method, `Origin`, path, upgrade headers, and the `acidcat.events.v1` subprotocol, then pass the upgraded socket to `webSocket(request, socket)`.
- `serve` takes one handler, or handlers by path prefix. The longest matching prefix wins, and `/` matches every path. The MCP handler answers on every path, so give it its own prefix. No match gets `404`; a handler that rejects gets `500`.
- `port` defaults to `3000`; `0` picks a free port (read it from `server.port`). `hostname` defaults to `127.0.0.1`; use `0.0.0.0` or `::` to accept network connections.
- `serve` resolves once the server listens. `server.close()` or `await using` stops it. A closed client connection aborts the request's signal, which cancels the call.
- `serve(handler, { path })` listens on a new Unix socket at `path` in place of a port, for example in a private data folder. It rejects when a file is at `path`. The result has `path`, and the `url` `http://localhost` to give with the socket. `close` removes the socket file. Windows named pipes are not supported.

`serve` serves plain HTTP/1.1 by default, and accepts `tls` (Node.js `https.ServerOptions`, including TLS 1.3 via `minVersion: "TLSv1.3"`) for HTTPS and `listener` for a pre-bound `node:net` server or file descriptor handle. It closes no idle connection and sends no `Keep-Alive` header, as hyper and Go's `net/http` do by default. The client or the proxy in front closes an idle connection. A client that sends a request on an idle connection at the moment when the server closes it gets `ECONNRESET`. Undici (the `fetch` of Node.js) keeps an idle connection for the `Keep-Alive` time of the server less 2 s, and proxies keep one for 60 s (AWS load balancers, nginx) to 90 s (Cloudflare Tunnel) or more, so every idle timeout of the server leaves this race open. `close()` stops the server from accepting connections, and ends each idle connection at once. It ends each open subscription of a handler of `httpHandler` or `mcpHandler` as complete (`event: complete`, or the result of `events/stream`), so that the client sees the normal end of the stream. It ends each other connection when both its request and its response are complete, so it cuts no request that the server accepted: a call in progress gets its answer. It resolves when every connection has ended, so another response that does not end keeps it waiting. The poll leases and the webhook subscriptions of `mcpHandler` are not requests: `close` of the handler ends them. For network clients behind a platform (a load balancer, a Kubernetes ingress, Cloudflare Tunnel), terminate TLS there and set `hostname` so the platform can connect; for direct TLS in the process, pass `tls`. For HTTP/2, middleware, or Bun and Deno, give the handler to a library such as [srvx](https://srvx.h3.dev). Check that it aborts the request's signal when the client disconnects, or calls are not cancelled.

### MCP over stdio

```ts
#!/usr/bin/env node
import { mcpStdioMain } from "@acid-cat/core-ts";

mcpStdioMain(aircon, { name: "aircon", version: "1.0.0", context: { unit }, toJsonSchema });
```

The process is one session with one `context`, and behaves as [Stdio](../../spec/surfaces/mcp.md#stdio) says. It also serves the `initialize` handshake of `2025-06-18`. Defects go to standard error, so never write to standard output from a capability. `runMcpStdio(app, options, { input, write })` runs the same server on any stream in any runtime: `input` is an async iterable of bytes or text, and `write` writes one line. With no third argument, it uses the standard input and output of the process.

The option `signal` stops the server before the input ends: the session closes, an input that is a Node.js stream is destroyed, and the promise resolves. A capability that serves MCP gives it the signal of its call:

```ts
const mcpServe = capability({
  ...catalog.airconMcpServe,
  finishAfterCancel: true,
  run: async (_input, { application, signal }) => {
    await runMcpStdio(application, { name: "aircon", version: "1.0.0", signal });
    return ok(null);
  },
});
```

With `finishAfterCancel: true`, Ctrl+C ends the call with its value, and the process exits with 0. Without it, the call ends as `cancelled`, and the process exits with 130. Without `signal`, the open standard input keeps the process running until the grace period of the interrupt ends.

### Typed calls and handles

`createSession` returns a `Session<Context>`, which is async-disposable. Both typed entry points take a local capability, a forwarded capability, or the generated declaration that the session forwarded from, so the types come from its schemas:

- `session.call(capability, input)` validates an untrusted input. A mismatch rejects as `invalid-input`.
- `session.handle(capability)` returns its [handle](../../spec/surfaces/typescript.md#handles): `availability`, `snapshot`, and `execute` for an input the types already check.

The session must serve that object, or have forwarded it from that declaration. Any other capability, even with the same id, rejects as `unknown-capability` and its handle is unavailable. `session.handles` maps ids to handles for surfaces; their input type is `never`, so call them with `invokeExternal`. `InputOf`, `OutputOf`, `FailuresOf`, `StateOf`, `PayloadOf`, `HandleOf` and `EventHandleOf` infer types from local definitions and generated declarations, defaulting omitted `input` to `EmptyInput` (`Record<string, never>`) and omitted `output` to `null`.

```ts
import { createSession } from "@acid-cat/core-ts";

await using session = createSession(aircon, { target: "app", context: { unit }, toJsonSchema });
const result = await session.call(powerSet, request.body); // Result<null, { readonly _tag: "Offline"; since?: string }>
if (!result.ok) console.log(result.error._tag); // "Offline"

const power = session.handle(powerSet);
power.availability.subscribe(render);
await power.execute({ on: true });
```

### Event handles

`session.eventHandle(event)` returns a typed [event handle](../../spec/surfaces/typescript.md#event-handles). It accepts a local event, a forwarded event, or the generated declaration that the session forwarded from. `session.eventHandles` maps ids to event handles for surfaces; call them with `subscribeExternal`. Failures reject with a `CallFailureError`.

```ts
const status = session.eventHandle(statusChanged);
for await (const occurrence of await status.subscribe({})) {
  render(occurrence.data); // { on: boolean; celsius: number }
}
```

For a GraphQL subscription, return the `subscribe` promise from the field's `subscribe` resolver:

```ts
subscription: { statusChanged: { subscribe: () => status.subscribe({}), resolve: (occurrence) => occurrence.data } }
```

### WebMCP

`installWebMcp(session, { host })` registers the session's available capabilities as [WebMCP](../../spec/surfaces/webmcp.md) tools, with `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`) from each capability's hints. Use a session whose target has the `webmcp` surface. Without `host`, it calls `findHost()`. With no host, it returns `undefined` and the page works without tools. Each tool registers a bundled `outputSchema` for its outcome envelope, and `execute` resolves with the JSON form of every outcome: a value, a failure, or a call failure.

```ts
const session = createSession(app, { target: "app", context, toJsonSchema });
const webmcp = installWebMcp(session);
webmcp?.status.subscribe(({ phase, message }) => console.log(phase, message));
```

The result has `status` (an observable of the [status](../../spec/surfaces/webmcp.md#status)), `retry()` for the last failed update, and `dispose()`, which removes all tools and waits for calls in progress. [`examples/aircon/core-ts/page.ts`](../../examples/aircon/core-ts/page.ts) is a page with tools; `acid-cat conform --webmcp <url>` tests a page that serves the conformance fixture.

### Context per request

`mcpHandler` and `httpHandler` take `context`, shared by all requests, or `createContext(request)`, which makes one per request. Use `createContext` when requests must not share objects, as on Cloudflare Workers. The handler disposes a context that has `Symbol.asyncDispose` or `Symbol.dispose` after the response, or after the stream ends. Over MCP, a context that started a poll lease or webhook subscription lives until those end too.

`createContext` can return `refuse(status, message, headers?)` instead, to reject the request before any session opens. Use it to authenticate:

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

- The response has the refusal's status and headers and the JSON body `{ "message" }`. Keep internal data out of the message.
- The status must be 400 to 599; otherwise `refuse` throws a `RangeError`. `isRefusal(value)` tests for a refusal.
- On `mcpHandler`, also set `principal` from the same caller. Without it, two callers that poll the same event with the same input share one lease.
- Pass `onResponse({ request, status, headers, context })` to `httpHandler` or `mcpHandler` to stamp response headers (such as `x-d1-bookmark`, `X-Request-Id`, or `WWW-Authenticate` on 401) after execution and before context disposal. Protocol `Content-Type` stays unchanged, `Vary` merges with CORS `Origin`, and `mcpHandshake` forwards custom headers. On mixed-visibility targets, resolve caller identity in `createContext` without refusing anonymous requests and return `callFailure("unauthenticated" | "forbidden" | "rate-limited", message, { retryAfterSeconds })` from protected capabilities or events; `retryAfterSeconds` on `rate-limited` or `unavailable` is emitted automatically as HTTP `Retry-After` and preserved across MCP, WebSocket, CLI and forwarding.
- The command line and MCP over stdio have one context for the whole program.

### Command line

`cliMain` builds the command line of the catalog of the `cli` target as the [CLI surface](../../spec/surfaces/cli.md) defines it: [commands, flags, usage and help](../../spec/surfaces/cli.md#commands), [`watchEvent`](../../spec/surfaces/cli.md#events), [exit codes](../../spec/surfaces/cli.md#outcomes) and [aliases](../../spec/surfaces/cli.md#aliases). `runCli` is the same without a process: it returns the exit code. A command line that breaks a surface rule makes `runCli` reject, and `cliMain` write the error and exit with 5.

```sh
node cli.ts aircon temperature set --celsius 22
node cli.ts aircon schedule set --days mon --days fri --hours 7 --hours 18
node cli.ts listCatalog
node cli.ts aircon power set --help
node cli.ts watchEvent aircon.status.changed --cursor 41 --max-age-ms 300000
```

After an interrupt (`SIGINT`), `cliMain` waits one second (`INTERRUPT_GRACE_MS` from `@acid-cat/spec-ts`) for the call or subscription to end, then exits with 130. The option `interruptGraceMs` gives a different time. A call that ends in this time writes its outcome, and the process exits with the exit code of that outcome. When the run ends with no interrupt, `cliMain` no longer listens for interrupts.

#### Each command comes from the catalog

Each command of the command line is the command of a capability, an alias, `watchEvent` of an event, or `callCapability` and `listCatalog`. A program needs no other command: a server or an MCP server through stdio is a capability of the target `cli`, as [Run some capabilities, forward the others](#run-some-capabilities-forward-the-others) shows. The `description` option sets the text at the top of the help; the default is the application's description, then its title, then the program name.

#### Generic commands

`cli: { generic: … }` on the `cli` target sets the [generic commands](../../spec/surfaces/cli.md#generic-commands): `false` removes the three, `{ listCatalog: "ls", watchEvent: false }` renames one and removes one, and `{ help: false }` keeps them and leaves them out of root `--help`. The program stops when it starts if an event or a capability then has no command.

#### Aliases

Declare [aliases](../../spec/surfaces/cli.md#aliases) in the `cli` member of the `cli` target. `cliAlias(capabilityOrEvent, fixedInput?)` types the fixed input from the input schema, and `cliAliasDefault(…)` makes the default alias. `cliAliasArguments(capabilityOrEvent, ["path"], fixedInput?)` makes an alias that takes properties of the input as [positional arguments](../../spec/surfaces/cli.md#positional-arguments), in order. Each name is a property of the input. The catalog writes them in `options.cli`.

In the air conditioner example, `export report` runs the two-word alias. Other paths fill the positional argument of `export`. Use `export --path report` for a file named `report`. The command `export -` writes a file named `-`. A positional `-` reads standard input for a document input. Plain strings and repeated paths keep the literal value.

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
      flagSets: {
        "aircon.server.run": {
          admin: { primary: "token" },
        },
      },
    },
  },
},
```

```sh
node cli.ts --on      # same as: node cli.ts aircon power set --on
node cli.ts status    # same as: node cli.ts aircon status get
node cli.ts fan high  # same as: node cli.ts aircon fan set --speed high
node cli.ts export status.json  # same as: node cli.ts aircon status export --path status.json
```

#### Named output views

Give the capability a `views` map, for example `views: { source: { select: "/text", contentMediaType: "text/plain" } }`. The JSON Pointer `/text` selects the `text` property of the validated result. A text view writes the string as it is. An `application/json` view writes the selected value as JSON.

#### Flag sets

Set `cli: { flagSets: { "aircon.server.run": { admin: { primary: "token" } } } }` (or `options.cli.flagSets`) on the `cli` target to flatten top-level object properties into command-line flags as [flag sets](../../spec/surfaces/cli.md#flag-sets) define. Each flag set renders its own `--help` section, verifies required child flags before reading standard input (`-`), and reconstructs the nested object for the capability. `callCapability <id> '<json>'` keeps nested JSON directly.

Set `cli: { preferredViews: { "file.format": ["source"] } }` on the target to use the first available view in the list. An empty string is available. If no preferred view is available, the command writes the full result as JSON.

Use `listCatalog` to find the views and their order. On a command, an alias or `callCapability`, use `--view source` to require that view or `--json` to get the full result. An unknown or unavailable view gives exit code 3. With a named or preferred view, a typed failure goes to standard error as JSON with exit code 1.

#### Human output

In the JSON form, a result, a failure and the output of `listCatalog` are one line of JSON when standard output is not a terminal, and have an indent of 2 on a terminal. `cliMain` sets `io.pretty` from standard output. `runCli` writes one line unless `io.pretty` is `true`.

The default form is JSON, even on a terminal. The `output` option adds a human form:

- `flags`: the output flags. Each has `names` (`--word`, or `-x` with one letter or digit) and either `form: "human" | "json"` for a switch, or `values` that map each value to a form. An output flag can appear anywhere before a later `--`. The last output flag wins. A missing or unknown value exits with 3.
- `default`: `"json"` (the default) or `"auto"`. With `"auto"`, `cliMain` picks the human form when standard output is a terminal, `CI` is not set, and no coding agent is detected. `runCli` takes the form from `io.output`.
- `formats`: formatters made by `cliFormat` and `cliFailureFormat`.

The agent variables are `AI_AGENT`, `CLAUDECODE`, `CODEX_THREAD_ID`, `CURSOR_AGENT`, `GEMINI_CLI`, `OPENCODE`, `AMP_CURRENT_THREAD_ID`, `AUGMENT_AGENT`, `QWEN_CODE_SESSION_ID`, `PI_CODING_AGENT`, `CRUSH` and `COPILOT_AGENT`. One counts as set unless it is empty, `0`, `false`, `no` or `off`.

An output flag name must be valid, unique, and not collide with `--help`, `--version`, `--cursor`, `--max-age-ms`, a flag alias, or an input flag in the target. `-h` is allowed: `--help` still prints the help. Colors appear only on a terminal without `NO_COLOR`.

In each form, a capability with no output schema prints nothing for its value, also through an alias, `callCapability` or `forwardCapability`. A capability whose output schema allows `null` prints `null` in the JSON form.

A capability whose output schema is a string with `contentMediaType`, a [document output](../../spec/surfaces/cli.md#documents), writes its value as it is in each form: no quotes, no escapes and no line feed after it. A formatter of the human form does not apply to it, and `listCatalog` gives its `mediaType`. With Zod, give the keyword with `meta`: `output: z.string().meta({ contentMediaType: "text/csv" })`. `main` writes the string with `process.stdout.write`; `runCli` writes it with `write` of `CliIo`, or with `stdout` when `write` is not given. `cliOutputKind` and `cliWritten` of `@acid-cat/spec-ts` make these choices.

A capability whose input has a string `cursor` and whose output has an array `items` and `nextCursor`, a [page output](../../spec/surfaces/cli.md#pages), writes every item in one value: the command line calls the capability again with the `nextCursor` of each page, until a page has no string `nextCursor`. `--limit` is the total number of items, and each call asks for the items that are still needed, up to the `maximum` of `limit`. `callCapability` and each alias do the same. MCP, HTTP and WebMCP still give one page for each call. `cliPages`, `cliFirstPage` and `cliAfterPage` of `@acid-cat/spec-ts` make these choices.

The flag `--where` of the input property `where` is a [filter flag](../../spec/surfaces/cli.md#filters). Each value is one filter: `--where mode=cool,dry` keeps the items whose `mode` is one of the values, and `--where fan!=auto` the items whose `fan` is none of them. All the filters apply. One value that is JSON text of an array gives all the filters. The usage is `[--where <filter>...]`, and the help of a command, of an alias and of an event ends with the filter list: `Filters (--where <field>=<value>,... or <field>!=<value>,...):`, then one line such as `  mode=<cool|heat>` for each field. An operator other than `=` and `!=`, a field that has no filter schema, no values, or a value that the field schema does not accept, such as a value above its `maximum`, stops the command with exit code 3. The message names the field, and the operator or the value. For a value that the field schema does not accept, it also gives the field schema. A page output gives the same `where` to each call. `cliInputFilterFields`, `cliFilters` and `cliFilterList` of `@acid-cat/spec-ts` make these choices.

The value `-` reads a value from [standard input](../../spec/surfaces/cli.md#standard-input): the value of a flag that takes JSON text, the value of the flag of a string property with `contentMediaType` (a document input, with the usage `<document>`), and the JSON input of `callCapability`, `watchEvent` and an alias. With Zod, give the keyword with `meta`: `text: z.string().meta({ contentMediaType: "text/plain" })`. `main` reads the standard input of the process; `runCli` reads `stdin` of `CliIo`, or no bytes when `stdin` is not given. The command line reads standard input only for such a value `-`. `cliStandardInput` of `@acid-cat/spec-ts` makes this choice.

The human form changes only how output looks; exit codes, streams, help and `--version` stay the same:

- A value or a failure goes through its formatter, or the generic layout. A `null` value prints nothing.
- A call failure prints `error (<kind>): <message>` on standard error.
- `watchEvent` prints one block per occurrence, preceded by `(some occurrences were lost)` when `truncated` is set.
- `listCatalog` prints each command with its description.
- The generic layout prints `key  value` lines for scalars, an indented block for nested members, arrays of scalars joined with `, `, arrays of flat objects as a table, and other arrays as a `- ` list.

`cliFormat(capabilityOrEvent, formatter)` types the value, each failure and the payload from the schemas. `cliFailureFormat(tag, schema?, formatter)` registers a shared failure formatter for a declared failure tag across all capabilities in the target; per-capability failure formatters in `cliFormat` take precedence. Each formatter gets the decoded value and `ui`: `bold`, `dim`, `ok`, `warn`, `error`, and `table(header, rows)`. If decoding fails or the formatter throws, the generic layout is used. Two formats for one id or failure tag, or a format outside the target, make `runCli` reject. Set `options.cli.flagCase` (or `cli: { flagCase }` on a target) to `"exact"` (default), `"kebab"`, or `"any"` to control CLI flag casing.

```ts
import { cliFailureFormat, cliFormat, cliMain } from "@acid-cat/core-ts";
import type { CliUi } from "@acid-cat/core-ts";

const statusText = (status: z.infer<typeof Status>, ui: CliUi) => `${ui.bold(status.power ? "on" : "off")} · ${status.mode}`;

cliMain(aircon, {
  name: "aircon",
  version: "0.1.0",
  context: { unit },
  toJsonSchema,
  output: {
    flags: [
      { names: ["--format", "-f"], values: { text: "human", json: "json" } },
      { names: ["--json"], form: "json" },
    ],
    formats: [
      cliFormat(statusGet, statusText),
      cliFailureFormat("Offline", Offline, (_, ui) => ui.error("offline")),
      cliFormat(statusChanged, statusText),
    ],
  },
});
```

```sh
node cli.ts aircon status get --format text   # off · cool
node cli.ts aircon status get --json          # {"power":false,"mode":"cool",…}
```

### Forward to a provider

A [provider](../../spec/README.md#vocabulary) does the operations of a target. In code, a `Provider` is an object with three required methods: `capabilities({ signal })` gives the availability of each capability, `invoke(id, input, { signal })` calls one, and `subscribe(id, input, { signal, cursor, maxAgeMs })` subscribes to an event. A provider can also implement optional `state(id, { signal })` to read a capability's JSON state and `observe({ signal })` to stream live availability and state updates. No method rejects: each returns the call failure. A session is a provider, the client of a server (`httpClient`) is a provider, and an object that the program writes is a provider.

To [forward](../../spec/invocation.md#forwarding) a capability or an event is to give its calls or its subscriptions to a provider:

- Input: the session validates the input with the input schema. The provider gets the input without change, or `{}` when the declaration has no input schema.
- Outcome: on external calls (`session.invoke` and `invokeExternal`), the outcome of the provider reaches the client without change: the value, the failure, or the call failure with its kind and its message. On typed calls (`session.handle(declaration).execute` and `session.call(declaration, input)`), the session validates the value and failures with the declaration's Standard Schemas (or checks `null` when `output` is omitted); a mismatch rejects as `internal`.
- Occurrences: on external subscriptions (`session.subscribe` and `subscribeExternal`), a forwarded event gives the occurrences of the provider with their cursors without payload checks. On typed subscriptions (`session.eventHandle(declaration).subscribe`), the session validates each payload with the declaration's payload schema (or checks `{}` when `payload` is omitted); a mismatch ends the iterator with `internal`. The cursor and `maxAgeMs` of the client go to the provider. A refusal of the provider refuses the subscription with its kind. If the occurrences end with a call failure, the client gets `internal` with its message.
- Cancellation: the signal of the call or the subscription goes to the provider.
- Availability: `session.capabilities()` and `listCatalog` of the command line show the availability that the provider gives, and a capability that the provider does not serve is unavailable there. When the provider implements `observe` (such as `httpClient` or a `Session`), `session.onChange`, `handle.availability`, `installWebMcp` and `GET /capabilities/stream` follow live availability updates from the provider, starting lazily when the first listener subscribes and stopping when the last unsubscribes. When the provider does not implement `observe`, handles show a forwarded capability as available. A forwarded call delegates its availability check to the provider: if the provider refuses a call as `unavailable`, the call fails as `unavailable`. A forwarded capability has no availability of its own: an `availability` of the declaration is dropped.
- State: a forwarded capability keeps its state schema in the catalog. When the provider implements `state` and `observe`, `session.state(id)` reads the current JSON state from the provider, and `handle.snapshot` streams detached JSON copies (returning `undefined` until the first state frame arrives).

`forwardCapability(declaration, provider)` and `forwardEvent(declaration, provider)` forward one declaration. `forwardRest(app, declarations, provider)` gives the application with each capability and event of `declarations` that the application does not have, forwarded. `provider` gets the context of the session, so each session can have its own provider. A declaration needs no `run` or `subscribe`: [`acid-cat generate`](#generate-the-declarations-from-a-catalog-file) writes each declaration, and all of them in `declarations`.

A program gives a handler to each capability and event that it runs itself, and forwards the rest with one call. This excerpt of [`examples/aircon/core-ts/aircon.ts`](../../examples/aircon/core-ts/aircon.ts) runs `aircon.status.export` and the servers in the program, and forwards each other declaration of the catalog:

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

An application that does not forward the rest has no capability for each declaration that it gives no handler. Its catalog is then not the catalog file, so a test that compares the two byte for byte fails.

To connect on the first call, for example to start a server in the background, give `lazyProvider(connect)` to `forwardRest`. `connect` resolves to a provider or to a call failure, runs at most one time, and its call failure ends each call that needs the provider.

To give each call its own call failure, use `lazyProviderWith(connect, refuse)`. `connect` resolves to a result: `ok(provider)`, or `{ ok: false, error }` with an error of the program. `refuse` makes the call failure of each call from that error and the call: a `ProviderCall`, which is `{ operation: "capabilities" | "observe" }`, `{ operation: "state", id }`, or `{ operation: "invoke" | "subscribe", id, input }`. `connect` still runs at most one time. For example, the refusal can tell an agent which tool to call instead:

```ts
const provider = lazyProviderWith(
  async () => {
    const started = await startServer();
    return started.ok ? ok(httpClient(started.url)) : { ok: false, error: started.reason };
  },
  (reason, call) => callFailure("unavailable", `Cannot reach the server: ${reason}.${call.operation === "invoke" ? ` Call the MCP tool \`${call.id.replaceAll(".", "_")}\` instead.` : ""}`),
);
```

A provider that you write is an object with the three methods. It can wrap a client, for example to choose who calls, or to change the input of one capability:

```ts
const quiet: Provider = {
  capabilities: (options) => server.capabilities(options),
  invoke: (id, input, options) => server.invoke(id, id === "aircon.fan.set" ? { speed: "low" } : input, options),
  subscribe: (id, input, options) => server.subscribe(id, input, options),
};
```

### Run some capabilities, forward the others

A program runs some capabilities itself, and [forwards](#forward-to-a-provider) the others to the HTTP surface of a server with `httpClient(url, { headers?, onResponse?, fetch?, events?, webSocket? })`. `headers` accepts a static object or a sync/async function evaluated before each request and WebSocket connection, and `onResponse({ status, headers })` inspects every HTTP response (including non-200 answers) before the call returns. Set `events: "websocket"` to multiplex subscriptions over one `GET {base}/events` WebSocket connection instead of server-sent events; `httpHandler` also serves `handler.webSocket(request, socket)` for runtimes that hand upgraded WebSockets to the handler directly (and upgrades via `WebSocketPair` on Cloudflare Workers and Durable Objects). The commands, the flags and the help come from the catalog of the target in the program, as [Server](../../spec/surfaces/cli.md#server) describes. `httpClient` throws if the URL is not `http` or `https`, or has credentials, a query or a fragment, or if a header is invalid; the error never contains a header value.

The [air conditioner](../../examples/aircon/README.md#serve-the-unit) adds a Cap'n Proto listener on loopback with `aircon serve --capnp 0`. The HTTP listener runs with or without that flag.

The server is a capability too, so `aircon serve` is a command of the catalog with its help, its flags and its entry in `listCatalog`. `serveUntilCancelled(handler, options)` from `@acid-cat/core-ts/node` is its work: it serves as `serve` does, calls `listening` with the server when it listens, waits until `signal` aborts, closes the server, and ends with the value `null`. When the port is in use, it ends the call with the call failure `unavailable` and the message `The port <port> is in use.`, so the process exits with 4. With `finishAfterCancel: true`, Ctrl+C cancels the call, the server closes, and the call ends with its value, so the process exits with 0. `close` ends the open subscriptions at once, so the default grace period of one second is enough. `httpHandler(application, settings)` serves the application of the session with the context of the session, so the same capability serves the application that runs the capabilities and the application that forwards them. This excerpt of [`examples/aircon/core-ts/aircon.ts`](../../examples/aircon/core-ts/aircon.ts) serves the target `api`:

```ts
const serverRun = capability({
  ...catalog.airconServerRun,
  finishAfterCancel: true,
  run: ({ port }, { signal, application }) =>
    serveUntilCancelled(
      { "/api": httpHandler(application, { target: "api", base: "/api" }) },
      { ...(socket === undefined ? { hostname: "0.0.0.0", port: port ?? 0 } : { path: socket }), signal, listening: ({ url }) => console.error(`${url}/api`) },
    ),
});
```

A web page imports [`examples/aircon/core-ts/unit.ts`](../../examples/aircon/core-ts/unit.ts): the unit, its capabilities and its event, with no module of Node.js. `aircon.ts` adds the capabilities that need Node.js, so the context has only the unit. [`examples/aircon/core-ts/cli.ts`](../../examples/aircon/core-ts/cli.ts) chooses the application: with `AIRCON_URL` set, it forwards to the client of that server, through a lazy provider that asks the server for its capabilities on the first forwarded call:

```ts
function connectedTo(url: string): Provider {
  const client = clientOf(url);
  return lazyProvider(async () => {
    const capabilities = await client.capabilities();
    return "kind" in capabilities ? capabilities : client;
  });
}

const url = process.env.AIRCON_URL;
const app: App<Context> = url === undefined ? aircon : forwardedTo(connectedTo(url));
cliMain(app, { name: "aircon", version: "0.1.0", context: { unit: new Unit() }, output, interruptGraceMs: 5000 });
```

The server serves the target `api`, which does not have `aircon.server.run`, so a client of the server cannot start a server on it. A program can also wrap a forwarded call with logic of its own: in [`examples/aircon/core-ts/aircon.ts`](../../examples/aircon/core-ts/aircon.ts), `aircon.status.export` reads the status through the client, and writes the file on the machine of the command line. The client also works alone, as a [provider](#forward-to-a-provider).

To reach a server on a Unix socket, give the fetch of `unixSocketFetch(path)` from `@acid-cat/core-ts/node`, and `webSocket: unixSocketWebSocket(path)` when `events` is `"websocket"`. It sends plain HTTP/1.1 through the socket, and the URL gives the path and the `Host` header. A socket that does not exist gives `unavailable`. With `AIRCON_SOCKET` set, the program of the example serves and connects this way:

```ts
import { unixSocketFetch } from "@acid-cat/core-ts/node";

// In the capability that serves.
serveUntilCancelled({ "/api": api }, { path: "/var/lib/aircon/aircon.sock", signal });

// In the program that forwards.
const server = httpClient("http://localhost/api", { fetch: unixSocketFetch("/var/lib/aircon/aircon.sock") });
```

## Attachments

Capabilities exchange large binary data out of band with opaque string handles whose schema has `"format": "acidcat-attachment"` ([spec](../../spec/extensions/attachments.md)).

- **Pluggable store.** Implement `AttachmentStore` (`put`, `get`, `head`, `delete`) using Web `ReadableStream<Uint8Array>` bodies to stream bytes directly to object storage such as Cloudflare R2 without buffering full binaries in memory. Use `memoryAttachmentStore()` for simple apps and tests.
- **Sessions and handlers.** Pass `{ attachments, attachmentOwner, releaseAttachmentsOnClose }` to `createSession`. Inside a capability's `run(input, { attachments })`, call `attachments.get(handle)`, `attachments.head(handle)`, `attachments.put(...)` (retained by default), `attachments.keep(handle)` (marks a client-registered handle as retained), and `attachments.release(handle)`. Unretained handles are released automatically when the session closes.
- **HTTP.** Pass `attachments: { store, maximumBytes, owner }` to `httpHandler` to serve `POST {base}/attachments` (raw binary upload with `X-Attachment-Name` and optional `X-Attachment-SHA256`), `GET`/`HEAD {base}/attachments/{handle}`, and idempotent `DELETE {base}/attachments/{handle}`. `httpClient` exposes `client.attachments` (`put`, `get`, `head`, `delete`).
- **CLI.** Attachment input flags display `<file>`, stream a local path or raw binary standard input (`-`) into the session or forwarded HTTP server, and exit with code 3 when a file is unreadable.
- **MCP.** Pass `attachments: { store, owner, maximumReadBytes }` to `mcpHandler` or `runMcpStdio` to serve `attachment://<handle>` through `resources/read`.

## Cap'n Proto

Install the optional peer `capnp-es`. Use the generic protocol for any catalog. To serve the generated service, use [`acid-cat generate capnp --bindings`](../cli/README.md#generate) at build time. Pass the generated bindings and the same target to both peers. In Gate mode, pass `bearerToken` to the client. Use `createContext` to check the bearer. Pass `AbortSignal.timeout(ms)` for a deadline. Direct mode requires a trusted connection. Gate lists the typed calls that can use one RPC with a deadline. Other cancellable calls keep a handle so the client can receive the final outcome. Use `startCall` to request a handle. Set `batchLimit` on the server to limit each typed delivery to between 1 and 128 queued occurrences. An invalid value uses the default of 128. The client restores the event name, timestamp and cursor from each [compact typed occurrence](../../spec/surfaces/capnp.md#typed-occurrences).

With the [air conditioner](../../examples/aircon/README.md) application and the generated bindings:

```ts
import { connectCapnp, serveCapnp } from "@acid-cat/core-ts/node-capnp";
import bindings from "./aircon.bindings.json" with { type: "json" };

const options = { bindings, mode: "direct", target: "api" } as const;
await using server = await serveCapnp(aircon, { ...options, context: { unit: new Unit() }, port: 0 });
await using client = await connectCapnp({ ...options, host: "127.0.0.1", port: server.port });
const status = await client.invoke("aircon.status.get", {});
```

Use `startCall` for cancellation, `subscribe` for events and `getState` for state. For bindings stored as text, use `parseCapnpBindings` from `@acid-cat/core-ts/capnp`. The same session serves discovery and attachments through the generic interface.

Use `serveCapnp` with `listener` for a pre-bound `node:net` server, `serveCapnpConnectionSocket` for an existing `Duplex` stream, or `serveTlsAlpn(app, routes, { tls, ... })` from `@acid-cat/core-ts/node-capnp` to multiplex Cap'n Proto (`CAPNP_TLS_ALPN`, `"acidcat-capnp"`) alongside HTTP/2 (`h2`), HTTP/1.1, SSE, and WebSockets on one TLS 1.3 port with bounded handshakes. `connectCapnp` advertises `CAPNP_TLS_ALPN` automatically on TLS connections.

Use the same framing on both peers. Set `packed: true` on both the listener and the client to enable packed Cap'n Proto messages. The default is unpacked.

On TCP, TLS or Unix sockets, set the same Zstandard option on both peers. Use `zstd: true` for stateless compression with word prediction on large messages. Use `zstdStream: true` for streaming compression with a 64 KiB window in each direction. Select only one mode. Leave packing off. WebSocket supports neither mode. Avoid streaming compression when secrets and untrusted input share a connection. See [framing and limits](../../spec/surfaces/capnp.md#zstandard-framing).

To negotiate [stateless binary Cap'n Proto payloads](../../spec/surfaces/http.md#binary-capn-proto-payloads) (`Content-Type` / `Accept: application/capnp`) over HTTP/1.1 or HTTP/2 on `POST {base}/capabilities/{id}`, pass `capnp: httpCapnpCodec(bindings, { target, limits })` from `@acid-cat/core-ts/capnp` to `httpHandler` and `httpClient`. Both full RPC bindings and `--messages-only` bindings work. Applications that do not import `@acid-cat/core-ts/capnp` keep zero `capnp-es` bundle cost.

## Examples and tests

- [`examples/aircon/core-ts`](../../examples/aircon/README.md) is an air conditioner built with this package. [`examples/aircon/apis`](../../examples/aircon/README.md#apis) builds GraphQL, Cap'n Web and Elysia APIs on it.
- `moon run core-ts:test` tests sessions, handles and every surface, and runs `acid-cat conform` against every protocol surface. The test applications are in `test/`:
  - [`test/fixture.ts`](test/fixture.ts) has one capability per behavior that `acid-cat conform` tests.
  - [`test/kettle.ts`](test/kettle.ts) is an in-memory kettle: catalog, named types, state, availability and typed handles.
  - [`test/sensors.ts`](test/sensors.ts) is a set of in-memory sensors: events through each surface, slow clients, cursors, and a GraphQL subscription.
