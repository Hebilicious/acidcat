# `@acid-cat/nuxt`

Serve AcidCat catalogs in Nuxt 4.7 and Nuxt 5 apps with `@acid-cat/core-ts` or `@acid-cat/core-effect`.

`@acid-cat/nuxt` validates the catalog at build time, generates target-scoped client declarations behind `#acid-cat`, mounts portable HTTP and MCP server routes, forwards SSR calls in-process with cookies, provides reactive Vue composables, and installs WebMCP in the browser with activity tracking.

## Install

Install the module with one TypeScript core:

```sh
# Plain TypeScript core
pnpm add @acid-cat/nuxt @acid-cat/core-ts

# Effect core
pnpm add @acid-cat/nuxt @acid-cat/core-effect effect
```

## Configure

Add `@acid-cat/nuxt` to `nuxt.config.ts`:

```ts
export default defineNuxtConfig({
  modules: ["@acid-cat/nuxt"],
  acidCat: {
    catalog: "catalog.acidcat.json",
    core: "ts", // or "effect"
    server: "server/acidcat",
    http: { base: "/_acidcat" },
    mcp: { path: "/mcp" },
    allowedOrigins: "same-origin",
  },
});
```

### Options

| Option | Default | Description |
| --- | --- | --- |
| `catalog` | — | Path to the `.acidcat.json` file, relative to `rootDir` or absolute. |
| `core` | `"ts"` | TypeScript core: `"ts"` (`@acid-cat/core-ts`) or `"effect"` (`@acid-cat/core-effect`). |
| `server` | `"server/acidcat"` | Server entry that exports `defineAcidCatServer(...)`. |
| `http` | `{ base: "/_acidcat", serveCatalog: true, websocket: false }` | HTTP surface settings (`base`, `target`, `serveCatalog`, `websocket`), or `false` to disable. |
| `mcp` | `{ path: "/mcp" }` | MCP surface settings (`path`, `target`), or `false` to disable. |
| `webmcp` | Derived from catalog | WebMCP settings (`target`), or `false` to disable. |
| `client` | Derived from catalog | Target for `#acid-cat` declarations (`target`), or `false` to disable client codegen and plugins. |
| `allowedOrigins` | `"same-origin"` | `"same-origin"` or a list of allowed origins. Override at runtime with `NUXT_ACID_CAT_ALLOWED_ORIGINS`. |

The module derives `http.target`, `mcp.target`, `webmcp.target`, and `client.target` from `targets.*.surfaces` in the catalog when one target matches. When multiple targets declare the same surface, set the target explicitly. The build fails if the catalog is invalid or if the client target includes a capability or event missing from the HTTP target.

## Server entry

Create `server/acidcat.ts` and export `defineAcidCatServer(...)`. The module supplies `base`, `path`, `target`, `serveCatalog`, `allowedOrigins`, and `closing` so server routes and runtime config stay aligned.

### With `@acid-cat/core-ts`

```ts
import { httpHandler, mcpHandler } from "@acid-cat/core-ts";
import { defineAcidCatServer } from "@acid-cat/nuxt/server";
import { app, toJsonSchema } from "./app";

export default defineAcidCatServer({
  http: (settings) =>
    httpHandler(app, {
      ...settings,
      toJsonSchema,
      createContext: (request) => ({ cookie: request.headers.get("cookie") ?? "" }),
    }),
  mcp: (settings) =>
    mcpHandler(app, {
      ...settings,
      name: "my-app",
      version: "0.1.0",
      toJsonSchema,
      createContext: (request) => ({ cookie: request.headers.get("cookie") ?? "" }),
    }),
});
```

### With `@acid-cat/core-effect`

```ts
import { Http, Mcp } from "@acid-cat/core-effect";
import { defineAcidCatServer } from "@acid-cat/nuxt/server";
import { app, requestLayer } from "./app";

export default defineAcidCatServer({
  http: (settings) => Http.toWebHandler(app, requestLayer, { ...settings, services: "per-request" }),
  mcp: (settings) =>
    Mcp.toWebHandler(app, requestLayer, {
      ...settings,
      name: "my-app",
      version: "0.1.0",
      services: "per-request",
    }),
});
```

On server shutdown, the Nitro close plugin aborts `settings.closing` to end open SSE and WebSocket streams cleanly and disposes the MCP handler.

### Opt-in WebSocket events

Set `http: { websocket: true }` to serve WebSocket event subscriptions on `GET {base}/events` alongside plain HTTP `GET {base}/events` (the JSON event list). The module mounts Nitro v2 (`h3` v1) and Nitro v3 (`h3` v2) handlers via `addServerHandler({ handler: { nitro2, nitro3 } })`, enables `nitro.experimental.websocket` on Nitro v2, screens upgrades through `handler.screenWebSocket` (`Origin`, method, path, `Sec-WebSocket-Protocol: acidcat.events.v1`), preserves binary frames so the core closes them with `4400`, and switches browser `useEvent` subscriptions to WebSockets while keeping SSR on HTTP.

## Composables and `#acid-cat`

Import target-scoped capability and event declarations from `#acid-cat`. Capabilities belonging only to CLI or MCP targets never enter the browser bundle.

```vue
<script setup lang="ts">
import { counterChanged, counterIncrement, counterRead } from "#acid-cat";

const read = useCapability(counterRead);
const increment = useCapability(counterIncrement);
const changed = useEvent(counterChanged);
const webmcp = useWebMcp();
</script>
```

- `useCapability(declaration, input?, options?)` returns `{ status, value, failure, callFailure, available, reason, state, execute, abort }`. Capabilities with `readOnly: true` run automatically during SSR through Nitro's in-process fetch (forwarding request cookies) and hydrate from wire JSON in `useAsyncData`. Write capabilities never run automatically during SSR.
- `useEvent(declaration, input?, options?)` returns `{ status, occurrences, latest, callFailure, close, reconnect }`. It stays `"idle"` during SSR, subscribes over SSE in the browser (or multiplexed WebSockets when `http.websocket` is `true`), caps `occurrences` (default `100`), and resumes from `latest.cursor` on `reconnect()`.
- `useWebMcp()` returns `{ phase, message, activities, retry, remove, stop }`. The client plugin registers the WebMCP target on `document.modelContext` or `navigator.modelContext` through a proxy host that tracks live tool calls and lets the UI abort them with `stop(id?)`.
- `useAcidCatSession()` (with `core: "ts"`) returns the forwarded `core-ts` `Session`.
- `useEffectSession()` (with `core: "effect"`) returns `{ session, handles, runPromise }` backed by `@acid-cat/core-effect`.

## Conformance

`moon run nuxt:test` tests build-time validation, target derivation, WebSocket bridge screening for Nitro v2 and Nitro v3, SSR in-process fetch, cookie forwarding, Origin enforcement, SSE streaming, MCP endpoints, and both cores on Nuxt 4.7 and Nuxt 5 compatibility mode. `moon run nuxt:test-webmcp` runs `acid-cat conform` (HTTP including WebSocket events, MCP, and Chromium WebMCP) against real Nuxt fixture apps for both `@acid-cat/core-ts` and `@acid-cat/core-effect`.
