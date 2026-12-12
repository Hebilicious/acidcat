---
title: A GraphQL API
description: A GraphQL API on a session of the TypeScript core, with Pothos, GraphQL Yoga and subscriptions through server-sent events and WebSockets.
sidebar:
  order: 7
  label: GraphQL
tableOfContents: false
---

<FileLink file="apis/graphql.ts" /> is application code on a session: `query { status }`, `query { readings(limit, cursor, where) }` for one page of readings, with [filters](/spec/extensions/filters/) such as `where: [{ mode: { op: ONE_OF, values: [cool] } }]` (the `@oneOf` input `ReadingFilter`, and the enum `FilterOp`: `ONE_OF` for `=`, `NONE_OF` for `!=`), `query { captureDiagnostics }` and `mutation { attachDiagnostics(file) }` for binary [attachments](/spec/extensions/attachments/), mutations that return the new status, and `subscription { statusChanged }`. A failure is a member of a union, for example `Status | Offline | PoweredOff`. <FileLink file="apis/schema.graphql" /> is the schema. The API also serves the HTTP surface (including `/api/attachments`) at `/api`.

When you set `adminToken`, the HTTP surface at `/api` reads the caller from the request context. Only the admin can read attachments that the admin created.

Run it from `examples/aircon` with the name `graphql`. It listens on `http://127.0.0.1:3000`:

<ExampleBlock section="Run an API" match="apis/main.ts" />

Follow the changes in one terminal, and change the unit in another:

<ExampleBlock section="Run an API" match="3000/graphql" />

<CodeExplorer open="apis/graphql.ts" />

## HTTP client credential refresh

The HTTP example test calls `aircon.schedule.set` without a token. Its `onUnauthorized` hook checks the capability id and supplies the test credentials through dynamic headers. The client sees 401 and then 200 for the same schedule.

## Browser credentials

Pass `cors: { credentials: true, exposeHeaders: ["X-Request-Id"] }` with `allowedOrigins` to the API. The browser can then send cookies and read the request ID on the AcidCat surface.
