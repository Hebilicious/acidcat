---
title: Serve with Nuxt
description: Wire AcidCat catalogs, HTTP and MCP endpoints, SSR forwarding, Vue composables, and WebMCP in Nuxt 4.7 and Nuxt 5 apps.
sidebar:
  order: 5
  label: Serve with Nuxt
---

`@acid-cat/nuxt` integrates AcidCat into Nuxt 4.7 and Nuxt 5 apps. It works with both `@acid-cat/core-ts` and `@acid-cat/core-effect`.

## Install

Install `@acid-cat/nuxt` with your chosen TypeScript core:

<Tabs group="core">
<TabItem for="core-ts">
<PackageInstall packages="@acid-cat/nuxt @acid-cat/core-ts" />
</TabItem>
<TabItem for="core-effect">
<PackageInstall packages="@acid-cat/nuxt @acid-cat/core-effect effect" />
</TabItem>
</Tabs>

## Configure `nuxt.config.ts`

Point the module at the catalog file and the server entry:

```ts
export default defineNuxtConfig({
  modules: ["@acid-cat/nuxt"],
  acidCat: {
    catalog: "catalog.acidcat.json",
    core: "ts", // or "effect"
    server: "server/acidcat",
    http: { base: "/_acidcat", websocket: false },
    mcp: { path: "/mcp" },
    allowedOrigins: "same-origin",
  },
});
```

At build time, the module checks the catalog with `@acid-cat/cli`, verifies that each configured surface target lists that surface, verifies that the browser target is a subset of the HTTP target, and generates target-scoped declarations into `.nuxt/acid-cat/catalog.ts` behind `#acid-cat`. Capabilities outside the browser target (such as CLI-only or MCP-only capabilities) stay out of the client bundle.

Override `allowedOrigins` at run time with the `NUXT_ACID_CAT_ALLOWED_ORIGINS` environment variable (a comma-separated list of origins, optionally including `same-origin`).

Set `http: { websocket: true }` to enable WebSocket event subscriptions on `GET {base}/events` (supporting both Nitro v2 and Nitro v3 while keeping plain HTTP `GET {base}/events` for the event list). Upgrades enforce `Origin` and `Sec-WebSocket-Protocol: acidcat.events.v1` through `handler.screenWebSocket`, preserve binary frames so the core closes them with `4400`, and switch browser `useEvent` subscriptions from SSE to WebSockets.

## Export the server handlers

Export `defineAcidCatServer(...)` from `server/acidcat.ts`. The module passes `base`, `path`, `target`, `serveCatalog`, `allowedOrigins`, and `closing` into your handler factories so route mounts and handlers stay aligned.

<Tabs group="core">
<TabItem for="core-ts">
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
</TabItem>
<TabItem for="core-effect">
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
</TabItem>
</Tabs>

## Use capabilities, events, and WebMCP in Vue

Import declarations from `#acid-cat` and pass them to the auto-imported composables:

```vue
<script setup lang="ts">
import { counterChanged, counterIncrement, counterRead } from "#acid-cat";

const read = useCapability(counterRead);
const increment = useCapability(counterIncrement);
const changed = useEvent(counterChanged);
const webmcp = useWebMcp();
</script>
```

- **`useCapability`**: returns `status`, `value`, `failure`, `callFailure`, `available`, `reason`, `state`, `execute`, and `abort`. Capabilities with `readOnly: true` auto-run during SSR over Nitro's in-process fetch (forwarding request cookies) and hydrate from wire JSON in `useAsyncData`. Non-`readOnly` capabilities never run automatically during SSR.
- **`useEvent`**: stays `"idle"` during SSR, subscribes over SSE in the browser (or multiplexed WebSockets when `http.websocket` is `true`), caps `occurrences`, and resumes from `latest.cursor` when `reconnect()` is called.
- **`useWebMcp`**: exposes `phase`, `message`, `activities`, `retry`, `remove`, and `stop(id?)`. The client plugin registers tools on `document.modelContext` or `navigator.modelContext` directly so AcidCat's WebMCP outcome envelope and dynamic availability removal remain conforming.
- **`useAcidCatSession` / `useEffectSession`**: access the underlying forwarded `Session` (`core-ts`) or `{ session, handles, runPromise }` (`core-effect`).

## Read more

- The full [`@acid-cat/nuxt` README](https://github.com/Hebilicious/acidcat/blob/main/packages/nuxt/README.md).
- [Serve with core-ts](/docs/guides/serve-with-core-ts/) and [Serve with core-effect](/docs/guides/serve-with-core-effect/).
