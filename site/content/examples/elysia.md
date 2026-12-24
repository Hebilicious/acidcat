---
title: An Elysia API
description: A REST API on a session of the TypeScript core, with Elysia, server-sent events and a WebSocket.
sidebar:
  order: 10
  label: Elysia
tableOfContents: false
---

<FileLink file="apis/elysia.ts" /> serves `GET /status`, `PATCH /status`, `GET /readings` (one page of readings, with the [filters](/spec/extensions/filters/) as JSON text in `where`, such as `?where=[{"field":"mode","op":"=","values":["cool"]}]` with URL encoding), `POST /diagnostics/attach` and `GET /diagnostics/capture` for binary [attachments](/spec/extensions/attachments/), `GET /status/changes` through server-sent events, and the WebSocket `/status/follow`. A failure is status 409. It mounts the HTTP surface (including `/api/attachments`) at `/api`.

When you set `adminToken`, the HTTP surface at `/api` reads the caller from the request context. Only the admin can read attachments that the admin created.

Run it from `examples/aircon` with the name `elysia`. It listens on `http://127.0.0.1:3000`:

<ExampleBlock section="Run an API" match="apis/main.ts" />

Follow the changes in one terminal, through server-sent events or the WebSocket, and change the unit in another:

<ExampleBlock section="Run an API" match="3000/status" />

<CodeExplorer open="apis/elysia.ts" />

## HTTP client credential refresh

The HTTP example test calls `aircon.schedule.set` without a token. Its `onUnauthorized` hook checks the capability id and supplies the test credentials through dynamic headers. The client sees 401 and then 200 for the same schedule.

## Browser credentials

Pass `cors: { credentials: true, exposeHeaders: ["X-Request-Id"] }` with `allowedOrigins` to the API. The browser can then send cookies and read the request ID on the AcidCat surface.
