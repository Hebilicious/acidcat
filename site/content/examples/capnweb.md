---
title: A Cap'n Web API
description: A Cap'n Web API on a session of the TypeScript core, with typed methods over HTTP batches and WebSockets.
sidebar:
  order: 8
  label: Cap'n Web
tableOfContents: false
---

<FileLink file="apis/capnweb.ts" /> is a class with typed methods. `readings({ limit, cursor, where })` gives one page of readings. `where` holds the [filters](/spec/extensions/filters/), such as `[{ field: "fan", op: "!=", values: ["auto"] }]`. `attachDiagnostics(file)` and `captureDiagnostics()` exchange binary [attachments](/spec/extensions/attachments/) through the shared store served at `/api/attachments`. `followStatus(listener)` calls the function of the client with each new status, until the client disposes the result. A failure is `{ ok: false, error }`.

When you set `adminToken`, the HTTP surface at `/api` reads the caller from the request context. Only the admin can read attachments that the admin created.

Run it from `examples/aircon` with the name `capnweb`. It listens on `http://127.0.0.1:3000`, and on `ws://127.0.0.1:3001/rpc`:

<ExampleBlock section="Run an API" match="apis/main.ts" />

A client:

<ExampleBlock section="Run an API" language="ts" />

<CodeExplorer open="apis/capnweb.ts" />

## HTTP client credential refresh

The HTTP example test calls `aircon.schedule.set` without a token. Its `onUnauthorized` hook checks the capability id and supplies the test credentials through dynamic headers. The client sees 401 and then 200 for the same schedule.

## Browser credentials

Pass `cors: { credentials: true, exposeHeaders: ["X-Request-Id"] }` with `allowedOrigins` to the API. The browser can then send cookies and read the request ID on the AcidCat surface.
