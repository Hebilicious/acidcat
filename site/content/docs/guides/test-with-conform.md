---
title: Test an implementation with acid-cat conform
description: Serve the conformance fixture with your core, then run acid-cat conform against each surface, from the shell or from your tests.
sidebar:
  order: 27
  label: Test with acid-cat conform
---

`acid-cat conform` tests a running implementation from the outside, through each surface. It does not read your code. It works for any core in any language, and for a surface that you write yourself. Each core in the repository runs it in its tests.

::: note
`acid-cat conform` tests an implementation of the **conformance fixture**, not of your own catalog. Use it when you write a new core or a new surface. To test your application, test its capabilities through a session, and each surface through its own clients.
:::

## Credentialed CORS

Use `--cors-credentials <base> --allowed-origin <origin>`. Enable credentials on `/context-api` with the default header list and on `/context-mcp` with `WWW-Authenticate, X-Request-Id`. The checks cover preflight, authentication refusals and disallowed origins.

## Run the checks

<Steps>

1. **Install the command line.**

   <PackageInstall packages="@acid-cat/cli" dev />

   It needs Node.js 24 or later. To test WebMCP, also install Playwright and Chromium:

   <PackageInstall packages="playwright" dev run="playwright install chromium" />

2. **Serve the conformance fixture.**

   The fixture is a catalog in which each capability and each event shows one behavior. Its source is [`packages/cli/conformance/fixture.pkl`](https://github.com/Hebilicious/acidcat/blob/main/packages/cli/conformance/fixture.pkl), and the package exports its JSON as `@acid-cat/cli/conformance/fixture.acidcat.json`.

   Implement each capability and each event with your core, as [The conformance fixture](/spec/conformance/#the-conformance-fixture) tells. For example:

   | Capability | Behavior |
   | --- | --- |
   | `fixture.echo` | Returns its input |
   | `fixture.refuse` | Returns the failure `Refused` |
   | `fixture.crash` | Fails with a defect |
   | `fixture.hold` | Holds until `fixture.release` releases its `key` |
   | `fixture.finish` | Returns its key even if the client cancels the call |
   | `fixture.toggle` | Available only while the switch is on |

   Then serve each surface that your core has. The fixture of each core in the repository is a working example, for example [`packages/core-ts/test/fixture.ts`](https://github.com/Hebilicious/acidcat/blob/main/packages/core-ts/test/fixture.ts), [`packages/core-rust/examples/fixture/main.rs`](https://github.com/Hebilicious/acidcat/blob/main/packages/core-rust/examples/fixture/main.rs), [`packages/core-go/cmd/fixture/main.go`](https://github.com/Hebilicious/acidcat/blob/main/packages/core-go/cmd/fixture/main.go) and [`packages/core-blood/fixture/src/main.blood`](https://github.com/Hebilicious/acidcat/blob/main/packages/core-blood/fixture/src/main.blood).

3. **Run conform against each surface.**

   Give one or more surfaces:

   ```sh
   acid-cat conform --mcp http://127.0.0.1:3000/mcp --http http://127.0.0.1:3000/api \
     --capnp tcp://127.0.0.1:3001 --cli "node cli.ts" --mcp-stdio "node mcp.ts" \
     --webmcp http://127.0.0.1:3000/page
   ```

   - `--mcp` and `--http` take the URL of a running server. For HTTP, give the base URL, before `/capabilities`. Pass `--capnp-bindings <file>` with `--http` to also check stateless binary `application/capnp` capability payloads.
   - `--capnp` takes a Cap'n Proto endpoint (`capnp://`, `tcp://`, `unix://`, `ws://`, or `wss://`), with optional `--capnp-mode gate`, `--capnp-token <token>`, `--capnp-compression zstd` or `--capnp-compression zstd-stream`, and `--capnp-bindings <file>`.
   - Set `--capnp-buffer-limit` to the server buffer limit to test slow clients.
   - `--cli` and `--mcp-stdio` take a command. `conform` starts the program as a process.
   - `--webmcp` takes a page that serves the `app` target. `conform` opens it in Chromium with WebMCP enabled (`--enable-features=WebMCP`) and drives native `document.modelContext`.

4. **Read the result.**

   The exit code is 1 if a check fails. A failed check of a SHOULD rule gives a warning, marked `!`, and passes. For a script or an agent, add `--output json`: the result is one JSON document on standard output, with the same exit code.

</Steps>

## What the checks test

- **Outcomes.** Each outcome and each kind of call failure has the form of its surface.
- **Targets.** Each surface lists only the capabilities and events of its target, and an id outside the target fails as unknown.
- **Validation.** An input that does not match its schema fails as `invalid-input`, and the operation does not start.
- **Cancellation.** A cancelled call ends with the cancellation of its surface, and its work stops. Through the CLI, the process exits with the code 130.
- **Events.** The list of events, the form and the order of occurrences, the cursor, each end of a subscription, and cancellation.
- **Rejections.** Remote surfaces reject the requests that the specification lists.
- **Properties.** Through MCP and HTTP, concurrent calls each get their own outcome, and the cancellation of one call does not change other calls.
- **Lifecycle traces.** Across every protocol surface (MCP over HTTP and stdio, HTTP SSE and WebSockets, Cap'n Proto, CLI, WebMCP, MCP poll leases and MCP webhooks), `conform` records joint traces and checks them against the TLA+ lifecycle models (`Session.tla`, `FixtureSession.tla`, `PollLease.tla` and `Webhook.tla`) with everystate.
- **Skills.** Through MCP, `server/discover` declares the skills extension only for a target with a skill. `skills/list`, `skills/get`, `resources/list` and `resources/read` give the skills of the target, and the size and the digest of each file agree with its bytes. A skill of another target gets the same error as a skill that does not exist.

The checks wait for states that they can observe, never for a fixed time. Each check has one deadline, 30 seconds by default (`--deadline`). A check that does not settle in time fails with "did not settle". The deadline never makes a check pass.

## Poll and webhook delivery

Through MCP, `conform` also tests poll delivery, and webhook delivery when you give the webhook options. Some rules depend on the settings of your deployment, so give those settings to `conform`:

| Flag | Gives |
| --- | --- |
| `--poll-buffer <n>` | The size of the poll buffer, from 1 to 97 |
| `--poll-lease-mcp <url>`, `--poll-lease-ms <ms>` | A second MCP server with a lease time shorter than the deadline, and that lease time |
| `--stop-server "<command>"` | Start a fresh server that writes `{ "http": "...", "mcp": "..." }` to standard output and stops cleanly on `SIGTERM` or `SIGINT`, to test that server stop ends open subscriptions as complete |
| `--mcp-text-only <url>`, `--mcp-stdio-text-only "<command>"` | Test MCP servers mounted with `textOnly` enabled (no `outputSchema` or `structuredContent`) |
| `--mcp-heartbeat-ms <ms>` | The default heartbeat interval of the MCP server, in milliseconds (15 000 by default) |
| `--webhook-principal <name>`, `--webhook-cert <file>`, `--webhook-key <file>` | Turn on the webhook checks. Give all three together |
| `--webhook-min-ttl-ms <ms>`, `--webhook-max-ttl-ms <ms>` | The webhook lifetimes of the deployment |
| `--webhook-max-subscriptions <n>` | The limit of webhook subscriptions for one principal |
| `--webhook-other-principal <name>` | A second principal, for the limit check |

Keep the lease time and the maximum webhook lifetime of the deployment longer than the deadline, because a check uses a lease or a subscription for its whole time. [The acid-cat command](/docs/reference/cli/#conform) lists every flag.

## Run conform in your tests

`conform()` from `@acid-cat/cli` runs the same checks in code. Each flag has an equivalent option. It returns the list of checks:

```ts title="conform.test.ts"
import assert from "node:assert/strict";
import { test } from "node:test";

import { conform } from "@acid-cat/cli";

test("the fixture passes acid-cat conform through HTTP", async (t) => {
  const checks = await conform({ http: "http://127.0.0.1:3000/api", signal: t.signal });
  const failed = checks.filter((check) => !check.passed);
  assert.deepEqual(failed, [], failed.map((check) => `${check.surface}: ${check.name}: ${check.detail}`).join("\n"));
});
```

Give `signal` the signal of the test, so that conform stops when the test ends, for example at its timeout: each check that runs stops and kills the processes that it started, no other check and no other surface starts, and the promise rejects with the reason of the signal. In code, `cli` and `mcpStdio` take the command as an array, for example `[process.execPath, "cli.js"]`. `webmcp` can also be a function that installs the implementation on a host in the same process.

### Test the skills of your application

`conform` tests the skills of the fixture. To test the skills of your own MCP server, give its URL, its catalog and its target to `checkMcpSkills` from `@acid-cat/cli`. It runs the skill checks through HTTP and returns the list of checks:

```ts title="skills.test.ts"
import assert from "node:assert/strict";
import { test } from "node:test";

import { checkMcpSkills } from "@acid-cat/cli";

test("the MCP server serves the skills of its target", async (t) => {
  const checks = await checkMcpSkills("http://127.0.0.1:3000/mcp", catalog, "mcp", { signal: t.signal });
  assert.deepEqual(checks.filter((check) => !check.passed), []);
});
```

::: caution
`serve()` from `@acid-cat/cli` is for tests only. It listens on `127.0.0.1`, on a free port, with plain HTTP. To serve an application, use the server of its core.
:::

## Read more

- [Conformance](/docs/concepts/conformance/)
- [Conformance](/spec/conformance/) in the specification: the fixture, its aliases and every check.
