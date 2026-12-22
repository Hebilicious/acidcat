# @acid-cat/core-suite

Private contributor multi-core test harness for AcidCat's own cores (`core-ts`, `core-effect`, `core-rust`, `core-go`). It is not published to npm.

External implementers use [`acid-cat conform`](../cli/README.md#conform) from `@acid-cat/cli` to test pure protocol conformance against [`fixture.pkl`](../cli/conformance/fixture.pkl). `@acid-cat/core-suite` holds the repository-internal checks that span AcidCat's four cores without expanding the published CLI or the public conformance fixture:

- **Language surfaces (`--language`):** drives a JSON-lines language-surface adapter over standard input and standard output (`typescript`, `rust`, or `go`) to check target catalog isolation, call outcomes and call failures, validation and pre-cancellation before running, TypeScript handle error names (`TypeError`, `AbortError`), availability and state snapshots and change notifications, concurrent calls, cancellation, session closing, subscriptions (start failures, `maxAgeMs`, ordering, cursors, gaps, defects, concurrent isolation, cancellation while waiting, session closing, slow-consumer truncation), property-based concurrency and cancellation isolation, and joint lifecycle traces checked with everystate against `Session.tla` and `FixtureSession.tla` ([adapter protocol](../../spec/conformance.md#language-surfaces)).
- **Forwarded CLI (`--forwarded-cli`):** starts a controlled upstream HTTP server and invokes `<command> <upstream-url> <args...>` with `FIXTURE_AUTHORIZATION` when testing header forwarding. Checks closed upstream (`unavailable`, exit 4), broken HTTP/SSE upstream answers (`internal`, exit 5), header forwarding and secrecy, unlisted capabilities marked unavailable in `listCatalog`, interrupt propagation (exit 130, upstream request aborted), and invalid cursor rejection (`invalid-input`, exit 3, zero requests).
- **Blocking CLI interrupts (`--cli-blocking`):** tests the interrupt grace period and second-interrupt rule on Unix with a blocking CLI fixture (honoring `FIXTURE_INTERRUPT_GRACE_MS` and writing `<marker>.cancelled`).
- **Per-request context (`--context-http`, `--context-mcp`, `--context-token`, `--context-caller`):** tests a dedicated two-item context fixture (`fixture.context` and `fixture.context.stream`) for caller and target propagation, 401/4401 refusals without acquiring context, and context release after calls, SSE streams, WebSocket connections, and MCP streams end.
- **Broken-fixture self-tests (`moon run core-suite:self-test`):** runs `acid-cat conform` and `core-suite` against intentionally broken fixtures (`test/broken-fixture.ts`) to verify every check catches the fault it guards.
- **Cross-language Cap'n Proto interop (`moon run core-suite:capnp-interop`):** builds the native fixtures before the timed test, then runs Go, Rust, and TypeScript Cap'n Proto clients against all four cores' Cap'n Proto servers over TCP+Gate, Unix sockets, and WebSocket binary framing. Each client also calls the generated API service on each core over TCP with Gate authentication and in direct mode. The typed checks cover calls, event names, timestamps, cursors, truncation, validation, declared failures, state reads, cancellation of a single RPC and final results after cancellation.

  The stateless Zstandard cases check word prediction, lengths and frame boundaries. The streaming cases run each client against each core over TCP and Unix sockets. The checks cover incompatible options, large windows, dictionaries, skippable frames, trailing bytes and oversized messages.
- **Generated-code conformance (`moon run core-suite:generate-conform`):** runs `acid-cat generate` on `fixture.acidcat.json` for all four cores (`ts`, `effect`, `rust`, `go`), builds each server, and runs `acid-cat conform --http` against it. The checker fixture returns a report as a value over HTTP even when its verdict is negative.

The generated fixtures serve `fixture.format`. They return formatted text and changed paths together so the HTTP checks can verify that [CLI views](../../spec/surfaces/cli.md#output-views) leave the result intact.

## Usage

From the repository root:

```sh
pnpm exec core-suite \
  --forwarded-cli "<command>" \
  --cli-blocking "<command>" \
  --language "<command>" \
  --context-http <url> --context-mcp <url> \
  --context-token <token> --context-caller <name> \
  [--deadline <ms>] [--output json]
```

In TypeScript tests (`core-ts` and `core-effect`), import `coreSuite` from `@acid-cat/core-suite`:

```ts
import { coreSuite } from "@acid-cat/core-suite";

const checks = await coreSuite({
  signal: t.signal,
  language: [process.execPath, "fixture-language.mjs"],
});
```

## Moon tasks

| Task | What it runs |
| --- | --- |
| `moon run core-suite:test-programs` | Bundles `src/main.ts` and `test/broken-fixture-program.ts` into `.out/programs/` |
| `moon run core-suite:self-test` | Runs `test/conform-self-*.test.ts` (broken-fixture self-tests and `core-suite` flag validation) |
| `moon run core-suite:capnp-interop` | Runs `test/capnp-interop.test.ts` (cross-language Go/Rust/TS Cap'n Proto interop matrix) |
| `moon run core-suite:generate-conform` | Runs `test/generate-conform.test.ts` (four-core generated code through `acid-cat conform`) |
| `moon run core-suite:test` | Runs both `self-test` and `generate-conform` |
| `moon run core-suite:typecheck` | Type-checks `src/` and `test/` |
