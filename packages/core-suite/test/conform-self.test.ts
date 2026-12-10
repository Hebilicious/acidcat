import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, describe, test } from "node:test";

import { conform } from "@acid-cat/cli";
import type { Check } from "@acid-cat/cli";

import { coreSuite } from "../src/index.ts";
import { CONTEXT_CALLER, CONTEXT_TOKEN, WEBHOOK_LIMITS } from "../../core-ts/test/fixture.ts";
import { ALLOWED_ORIGIN, startBrokenFixture } from "./broken-fixture.ts";
import type { BrokenFixture } from "./broken-fixture.ts";
import { bundledProgram } from "./bundled-program.ts";

const DEADLINE = 10_000;
const TIMEOUT = 120_000;
const DID_NOT_SETTLE = new RegExp(`^did not settle within ${DEADLINE} ms`);

const formatFailures = (results: readonly Check[]) =>
  results
    .filter((result) => !result.passed)
    .map((result) => `${result.surface}: ${result.name}: ${result.detail}`)
    .join("\n");

function assertFailedChecks(results: readonly Check[], expected: readonly string[]): readonly Check[] {
  const failed = results.filter((result) => !result.passed);
  assert.deepEqual(
    failed.map((result) => `${result.surface}: ${result.name}`).sort(),
    [...expected].sort(),
    formatFailures(failed),
  );
  assert.deepEqual(results.filter((result) => result.warning === true), []);
  return failed;
}

describe("acid-cat conform fails the expected checks of a broken implementation, and returns", () => {
  let broken: BrokenFixture | undefined;

  before(async () => {
    broken = await startBrokenFixture();
  });

  after(async () => {
    await broken?.close();
  });

  const fixture = (): BrokenFixture => {
    if (broken === undefined) throw new Error("the broken fixture did not start");
    return broken;
  };

  test("ignore-call-cancellation fails only the call cancellation checks across surfaces, and returns", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const runs = await Promise.all([
      conform({ signal: t.signal, mcp: server.mcpUrl("ignore-call-cancellation"), deadline: DEADLINE }),
      conform({ signal: t.signal, http: server.httpUrl("ignore-call-cancellation"), deadline: DEADLINE }),
      conform({ signal: t.signal, cli: server.cliArgs("ignore-call-cancellation"), deadline: DEADLINE }),
      conform({ signal: t.signal, webmcp: server.webmcp("ignore-call-cancellation"), deadline: DEADLINE }),
    ]);
    const failed = assertFailedChecks(runs.flat(), [
      "cli: an interrupt cancels the call with exit code 130",
      "http properties: cancelling a call affects only that call",
      "mcp properties: cancelling a call affects only that call",
      "webmcp: the signal of the host cancels a call, as an AbortError",
    ]);
    for (const result of failed) assert.match(result.detail ?? "", DID_NOT_SETTLE);
  });

  test("ignore-event-cancellation fails only the event cancellation checks across surfaces, and returns", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const runs = await Promise.all([
      conform({ signal: t.signal, mcp: server.mcpUrl("ignore-event-cancellation"), deadline: DEADLINE }),
      conform({ signal: t.signal, mcpStdio: server.mcpStdioArgs("ignore-event-cancellation"), deadline: DEADLINE }),
      conform({ signal: t.signal, http: server.httpUrl("ignore-event-cancellation"), deadline: DEADLINE }),
      conform({ signal: t.signal, cli: server.cliArgs("ignore-event-cancellation"), deadline: DEADLINE }),
    ]);
    const failed = assertFailedChecks(runs.flat(), [
      "cli: an interrupt cancels watch with exit code 130",
      "http: each subscription gets the things that happen, and closing one stream cancels only its subscription",
      "http: two WebSocket subscriptions share one connection, complete cancels only one, and closing cancels the rest",
      "mcp-stdio events: two subscriptions at the same time each get their own messages, and cancelling one leaves the other",
      "mcp: two subscriptions at the same time each get their own messages, and cancelling one leaves the other",
    ]);
    for (const result of failed) assert.match(result.detail ?? "", DID_NOT_SETTLE);
  });

  test("without-marker fails the CLI interrupt check with the marker wait detail, and goes on", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, cli: server.cliArgs("without-marker"), deadline: DEADLINE });
    const [interrupt] = assertFailedChecks(results, ["cli: an interrupt cancels the call with exit code 130"]);
    assert.ok(interrupt !== undefined);
    assert.match(interrupt.detail ?? "", new RegExp(`${DID_NOT_SETTLE.source}: waiting until the call writes its marker file`));
    const afterInterrupt = results.slice(results.indexOf(interrupt) + 1);
    assert.ok(afterInterrupt.length > 0, "the checks after the interrupt check run");
  });

  describe("isolated fault checks", { concurrency: 2 }, () => {
    test("cancel-other-call fails the call isolation property checks and lifecycle trace checks on HTTP and MCP", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const http = await conform({ signal: t.signal, http: server.httpUrl("cancel-other-call") });
    const mcp = await conform({ signal: t.signal, mcp: server.mcpUrl("cancel-other-call") });
    const failed = assertFailedChecks([...http, ...mcp], [
      "http properties: cancelling a call affects only that call",
      "http properties: each session gives the steps of its calls and subscriptions in an order that the lifecycle model allows",
      "mcp properties: cancelling a call affects only that call",
      "mcp properties: each session gives the steps of its calls and subscriptions in an order that the lifecycle model allows",
    ]);
    const lifecycleFailures = failed.filter((result) => result.name.includes("lifecycle model"));
    assert.equal(lifecycleFailures.length, 2);
    for (const result of lifecycleFailures) assert.match(result.detail ?? "", /everystate:/);
  });

  test("end-call-twice fails only the HTTP checks that invoke fixture.refuse", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, http: server.httpUrl("end-call-twice") });
    assertFailedChecks(results, [
      "http: a failure has the status 200 and ok: false",
      "http properties: concurrent calls each get exactly their own outcome",
    ]);
  });

  test("occurrence-after-end fails the HTTP SSE checks that stream fixture.ticks and the lifecycle trace check", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, http: server.httpUrl("occurrence-after-end") });
    const failed = assertFailedChecks(results, [
      "http: Last-Event-ID gives the cursor, and the subscription starts after it",
      "http: a subscription gives each occurrence as event: next, in order, then event: complete",
      "http: an occurrence after a gap has truncated: true, and the other occurrences have no truncated",
      "http: each session gives the steps of its calls and subscriptions in an order that the lifecycle model allows",
    ]);
    const lifecycle = failed.find((result) => result.name.includes("lifecycle model"));
    assert.match(lifecycle?.detail ?? "", /everystate:/);
  });

  test("wrong-heartbeat-grant fails only the MCP heartbeat grant checks", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, mcp: server.mcpUrl("wrong-heartbeat-grant") });
    assertFailedChecks(results, [
      "mcp: events/stream with absent or null heartbeatMs grants the default heartbeatMs of the deployment",
      "mcp: events/stream with heartbeatMs: 2500 grants heartbeatMs: 2500 on notifications/events/active",
      "mcp: events/stream with heartbeatMs: 5 grants heartbeatMs: 1000 on notifications/events/active, then sends heartbeats at that interval",
      "mcp: events/stream with heartbeatMs: 999999 grants heartbeatMs: 60000 on notifications/events/active",
    ]);
  });

  test("wrong-default-heartbeat fails only the default heartbeatMs grant check", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, mcp: server.mcpUrl("wrong-default-heartbeat") });
    assertFailedChecks(results, [
      "mcp: events/stream with absent or null heartbeatMs grants the default heartbeatMs of the deployment",
    ]);
  });

  test("abrupt-server-stop fails all server-stop checks", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, serverStop: server.serverStop("abrupt-server-stop") });
    assertFailedChecks(results, [
      "http: stopping the server ends an open SSE subscription with event: complete",
      "http: stopping the server ends an open WebSocket subscription with complete and closes with 1000",
      "http: stopping the server ends an open capability availability stream with event: complete",
      "mcp: stopping the server ends an open events/stream subscription with resultType: complete",
    ]);
  });

  test("trust-content-length fails only the streamed body limit checks on HTTP and MCP", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const http = await conform({ signal: t.signal, http: server.httpUrl("trust-content-length") });
    const mcp = await conform({ signal: t.signal, mcp: server.mcpUrl("trust-content-length") });
    assertFailedChecks([...http, ...mcp], [
      "http: a streamed body with no Content-Length over the limit is rejected with 413",
      "mcp: a streamed body with no Content-Length over the limit is rejected with 413 and -32600",
    ]);
  });

  test("run-before-validate fails only the validate-before-start checks across surfaces", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const http = await conform({ signal: t.signal, http: server.httpUrl("run-before-validate") });
    const mcp = await conform({ signal: t.signal, mcp: server.mcpUrl("run-before-validate") });
    const cli = await conform({ signal: t.signal, cli: server.cliArgs("run-before-validate") });
    const webmcp = await conform({ signal: t.signal, webmcp: server.webmcp("run-before-validate") });
    assertFailedChecks([...http, ...mcp, ...cli, ...webmcp], [
      "cli: input is validated before a capability or a subscription starts",
      "http: input is validated before a WebSocket subscription starts",
      "http: input is validated before a capability starts",
      "http: input is validated before a subscription starts",
      "mcp: input is validated before a capability starts",
      "mcp: input is validated before a subscription starts",
      "webmcp: input is validated before a capability starts",
    ]);
  });

  test("skip-mcp-name-poll fails only the events/poll Mcp-Name header check", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, mcp: server.mcpUrl("skip-mcp-name-poll") });
    assertFailedChecks(results, [
      "mcp: events/poll with no Mcp-Name header, or another name, gets 400 and HeaderMismatch",
    ]);
  });

  test("skip-integer-mcp-param fails only the integer Mcp-Param header check", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, mcp: server.mcpUrl("skip-integer-mcp-param") });
    assertFailedChecks(results, [
      "mcp: the Mcp-Param header of an annotated integer argument must agree with its decimal text",
    ]);
  });

  test("optional-required-repeated-flag fails only the required repeated CLI flag check", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, cli: server.cliArgs("optional-required-repeated-flag") });
    assertFailedChecks(results, [
      "cli: a required repeated flag must occur at least once, and gives its items",
    ]);
  });

  test("text-only-keeps-schema fails only the MCP textOnly checks over HTTP and stdio", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({
      signal: t.signal,
      mcpTextOnly: server.mcpTextOnlyUrl("text-only-keeps-schema"),
      mcpStdioTextOnly: server.mcpStdioTextOnlyArgs("text-only-keeps-schema"),
    });
    assertFailedChecks(results, [
      "mcp text-only: with textOnly, tools/call gives no structuredContent and returns JSON text",
      "mcp text-only: with textOnly, tools/list gives no outputSchema",
      "mcp-stdio text-only: with textOnly, tools/call gives no structuredContent and returns JSON text",
      "mcp-stdio text-only: with textOnly, tools/list gives no outputSchema",
    ]);
  });

  test("forwarded-bad-cursor-sends-request fails only the forwarded bad-cursor check", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await coreSuite({
      signal: t.signal,
      forwardedCli: server.forwardedCliArgs("forwarded-bad-cursor-sends-request"),
    });
    assertFailedChecks(results, [
      "cli forwarded: a cursor that cannot be a header value is invalid-input, with exit code 3, and sends no request",
    ]);
  });

  test("context-no-release fails all request-context release checks on HTTP and MCP", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await coreSuite({
      signal: t.signal,
      requestContext: {
        http: server.contextHttpUrl("context-no-release"),
        mcp: server.contextMcpUrl("context-no-release"),
        token: CONTEXT_TOKEN,
        caller: CONTEXT_CALLER,
      },
      deadline: 1_500,
    });
    assertFailedChecks(results, [
      "http request-context: a WebSocket connection reads the per-request caller and target, refuses missing credentials with 4401, and releases its context when closed",
      "http request-context: a capability reads the per-request caller and target, refuses missing credentials, and releases its context",
      "http request-context: an SSE subscription reads the per-request caller and target, refuses missing credentials, and releases its context when it ends",
      "mcp request-context: a tool reads the per-request caller and target, refuses missing credentials, and releases its context",
      "mcp request-context: events/stream reads the per-request caller and target, refuses missing credentials, and releases its context when it ends",
    ]);
  });

  test("blocking-ignores-second-interrupt fails only the second-interrupt checks", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await coreSuite({
      signal: t.signal,
      cliBlocking: server.cliBlockingArgs("blocking-ignores-second-interrupt"),
      deadline: DEADLINE,
    });
    assertFailedChecks(results, [
      "cli blocking: a blocking call exits immediately with 130 on a second interrupt",
      "cli blocking: a blocking watch exits immediately with 130 on a second interrupt",
    ]);
  });

  test("language-wrong-error-name fails only the external handle errorName checks", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await coreSuite({
      signal: t.signal,
      language: server.languageArgs("language-wrong-error-name"),
      deadline: DEADLINE,
    });
    assertFailedChecks(results, [
      "language: a subscription rejects unknown events, invalid input, invalid maxAgeMs and pre-cancelled starts before running",
      "language: external handle calls reject with TypeError for invalid-input and AbortError for cancelled",
    ]);
  });

  test("language-no-truncation fails only the slow-subscriber truncation check", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await coreSuite({
      signal: t.signal,
      language: server.languageArgs("language-no-truncation"),
      deadline: DEADLINE,
    });
    assertFailedChecks(results, [
      "language: a slow subscriber loses the oldest occurrences and sees truncated: true on the next occurrence",
    ]);
  });

  test("lease-expires-without-cancelling fails the poll lease expiry check and poll lifecycle trace check", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({
      signal: t.signal,
      pollLease: { mcp: server.pollLeaseUrl("lease-expires-without-cancelling"), leaseMs: server.pollLeaseMs },
      deadline: 2_000,
    });
    const failed = assertFailedChecks(results, [
      "mcp: a lease that gets no poll for the lease time ends, and cancels its subscription",
      "mcp: poll leases follow the poll lifecycle model",
    ]);
    const lifecycle = failed.find((result) => result.name === "poll leases follow the poll lifecycle model");
    assert.match(lifecycle?.detail ?? "", /everystate:/);
  });

  test("webhook-refuses-renewal-at-limit fails the webhook limit check and webhook lifecycle trace check", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({
      signal: t.signal,
      mcp: server.webhookUrl("webhook-refuses-renewal-at-limit"),
      webhook: { principal: "conform", otherPrincipal: "conform-other", ...server.webhookCertificate, ...WEBHOOK_LIMITS },
      deadline: DEADLINE,
    });
    const failed = assertFailedChecks(results, [
      "mcp: a new subscription over the limit of a principal is ResourceExhausted, and a renewal still works, and another principal can still subscribe",
      "mcp: webhook subscriptions follow the webhook lifecycle model",
    ]);
    const lifecycle = failed.find((result) => result.name === "webhook subscriptions follow the webhook lifecycle model");
    assert.match(lifecycle?.detail ?? "", /everystate:/);
  });

  test("cors-missing-origin fails only the CORS checks on HTTP and MCP", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const http = await conform({ signal: t.signal, http: server.httpUrl("cors-missing-origin"), allowedOrigin: ALLOWED_ORIGIN });
    const mcp = await conform({ signal: t.signal, mcp: server.mcpUrl("cors-missing-origin"), allowedOrigin: ALLOWED_ORIGIN });
    assertFailedChecks([...http, ...mcp], [
      "http: OPTIONS preflight from an allowed origin answers 204 and echoes Access-Control-Request-Headers",
      "http: OPTIONS preflight from an allowed origin with no Access-Control-Request-Headers answers 204 with default headers",
      "http: responses to an allowed origin echo Access-Control-Allow-Origin, Access-Control-Expose-Headers and Vary: Origin",
      "mcp: OPTIONS preflight from an allowed origin answers 204 and echoes Access-Control-Request-Headers",
      "mcp: OPTIONS preflight from an allowed origin with no Access-Control-Request-Headers answers 204 with default headers",
      "mcp: responses to an allowed origin echo Access-Control-Allow-Origin, Access-Control-Expose-Headers and Vary: Origin",
      "mcp: the card has the CORS and cache headers and an ETag, If-None-Match with the ETag gets 304 with the same headers and ETag, and OPTIONS gets 204 with no ETag",
    ]);
  });

  test("webmcp-rejects-call-failure fails only the WebMCP call-failure checks", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, webmcp: server.webmcp("webmcp-rejects-call-failure") });
    assertFailedChecks(results, [
      "webmcp: a defect resolves with the call failure internal",
      "webmcp: input is validated before a capability starts",
      "webmcp: invalid input resolves with the call failure invalid-input",
      "webmcp: per-capability forbidden resolves with the call failure forbidden",
      "webmcp: per-capability rate-limited resolves with the call failure rate-limited and retryAfterSeconds",
      "webmcp: per-capability unauthenticated resolves with the call failure unauthenticated",
    ]);
  });

  test("guard-drops-retry-after fails only the rate-limited retryAfterSeconds checks on HTTP, MCP and WebMCP", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const [http, mcp, webmcp] = await Promise.all([
      conform({ signal: t.signal, http: server.httpUrl("guard-drops-retry-after") }),
      conform({ signal: t.signal, mcp: server.mcpUrl("guard-drops-retry-after") }),
      conform({ signal: t.signal, webmcp: server.webmcp("guard-drops-retry-after") }),
    ]);
    assertFailedChecks([...http, ...mcp, ...webmcp], [
      "http: a rate-limited capability call with retryAfterSeconds sets Retry-After and includes retryAfterSeconds",
      "http: a rate-limited subscription with retryAfterSeconds sets Retry-After and includes retryAfterSeconds",
      "mcp: a failure before the first occurrence is a JSON-RPC error, and starts no lease",
      "mcp: a rate-limited capability call with retryAfterSeconds includes retryAfterSeconds in the tool result",
      "mcp: events/stream failing with rate-limited and retryAfterSeconds includes retryAfterSeconds in error.data",
      "webmcp: per-capability rate-limited resolves with the call failure rate-limited and retryAfterSeconds",
    ]);
  });

  test("skip-attachment-sha256 fails only the HTTP attachment SHA-256 integrity check", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, http: server.httpUrl("skip-attachment-sha256") });
    const failed = results.filter((result) => !result.passed);
    assert.equal(failed.length, 1, formatFailures(failed));
    assert.match(failed[0]?.name ?? "", /SHA-256|digest|attachment/i);
    assert.deepEqual(results.filter((result) => result.warning === true), []);
  });

  test("core-suite CLI flag validation rejects invalid flag combinations and unknown flags", () => {
    const main = bundledProgram("src/main.ts");
    const cases: readonly (readonly [args: readonly string[], pattern: RegExp])[] = [
      [[], /Give at least one check/],
      [["--context-http", "http://127.0.0.1:1/api"], /--context-token and --context-caller whenever --context-http or --context-mcp/],
      [["--context-token", "tok"], /--context-token and --context-caller need --context-http or --context-mcp/],
      [["--no-such-flag"], /--no-such-flag|Unrecognized|unknown/i],
    ];
    for (const [args, pattern] of cases) {
      const result = spawnSync(process.execPath, [main, ...args], { encoding: "utf-8" });
      assert.equal(result.status, 1, `expected exit 1 for ${args.join(" ")}, got ${result.status}`);
      assert.match(result.stderr, pattern, `unexpected stderr for ${args.join(" ")}: ${result.stderr}`);
    }
  });
  });
});
