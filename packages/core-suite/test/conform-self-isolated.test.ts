import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { conform } from "@acid-cat/toolkit";

import { coreSuite } from "../src/index.ts";
import { CONTEXT_CALLER, CONTEXT_TOKEN, WEBHOOK_LIMITS } from "../../core-ts/test/fixture.ts";
import { ALLOWED_ORIGIN } from "./broken-fixture.ts";
import { assertFailedChecks, DEADLINE, formatFailures, TIMEOUT, useBrokenFixture } from "./conform-self-support.ts";

describe("acid-cat conform fails isolated surface faults, and returns", () => {
  const fixture = useBrokenFixture();

  describe("isolated fault checks", { concurrency: 2 }, () => {
    test("cancel-other-call fails the call isolation property checks and lifecycle trace checks on HTTP and MCP", { timeout: TIMEOUT }, async (t) => {
      const server = fixture();
      const http = await conform({ signal: t.signal, http: server.httpUrl("cancel-other-call") });
      const mcp = await conform({ signal: t.signal, mcp: { url: server.mcpUrl("cancel-other-call") } });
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
      const results = await conform({ signal: t.signal, mcp: { url: server.mcpUrl("wrong-heartbeat-grant") } });
      assertFailedChecks(results, [
        "mcp: events/stream with absent or null heartbeatMs grants the default heartbeatMs of the deployment",
        "mcp: events/stream with heartbeatMs: 2500 grants heartbeatMs: 2500 on notifications/events/active",
        "mcp: events/stream with heartbeatMs: 5 grants heartbeatMs: 1000 on notifications/events/active, then sends heartbeats at that interval",
        "mcp: events/stream with heartbeatMs: 999999 grants heartbeatMs: 60000 on notifications/events/active",
      ]);
    });

    test("wrong-default-heartbeat fails only the default heartbeatMs grant check", { timeout: TIMEOUT }, async (t) => {
      const server = fixture();
      const results = await conform({ signal: t.signal, mcp: { url: server.mcpUrl("wrong-default-heartbeat") } });
      assertFailedChecks(results, [
        "mcp: events/stream with absent or null heartbeatMs grants the default heartbeatMs of the deployment",
      ]);
    });

    test("abrupt-server-stop fails all server-stop checks", { timeout: TIMEOUT }, async (t) => {
      const server = fixture();
      const results = await conform({ signal: t.signal, stopServer: server.serverStop("abrupt-server-stop") });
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
      const mcp = await conform({ signal: t.signal, mcp: { url: server.mcpUrl("trust-content-length") } });
      assertFailedChecks([...http, ...mcp], [
        "http: a streamed body with no Content-Length over the limit is rejected with 413",
        "mcp: a streamed body with no Content-Length over the limit is rejected with 413 and -32600",
      ]);
    });

    test("run-before-validate fails only the validate-before-start checks across surfaces", { timeout: TIMEOUT }, async (t) => {
      const server = fixture();
      const http = await conform({ signal: t.signal, http: server.httpUrl("run-before-validate") });
      const mcp = await conform({ signal: t.signal, mcp: { url: server.mcpUrl("run-before-validate") } });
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
      const results = await conform({ signal: t.signal, mcp: { url: server.mcpUrl("skip-mcp-name-poll") } });
      assertFailedChecks(results, [
        "mcp: events/poll with no Mcp-Name header, or another name, gets 400 and HeaderMismatch",
      ]);
    });

    test("skip-integer-mcp-param fails only the integer Mcp-Param header check", { timeout: TIMEOUT }, async (t) => {
      const server = fixture();
      const results = await conform({ signal: t.signal, mcp: { url: server.mcpUrl("skip-integer-mcp-param") } });
      assertFailedChecks(results, [
        "mcp: the Mcp-Param header of an annotated integer argument must agree with its decimal text",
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
        "mcp text-only: textOnly keeps a negative verdict and the report text",
        "mcp text-only: with textOnly, tools/call gives no structuredContent and returns JSON text",
        "mcp text-only: with textOnly, tools/list gives no outputSchema",
        "mcp-stdio text-only: textOnly keeps a negative verdict and the report text",
        "mcp-stdio text-only: with textOnly, tools/call gives no structuredContent and returns JSON text",
        "mcp-stdio text-only: with textOnly, tools/list gives no outputSchema",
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
        pollLease: { mcp: server.pollLeaseUrl("lease-expires-without-cancelling"), ms: server.pollLeaseMs },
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
        mcp: { url: server.webhookUrl("webhook-refuses-renewal-at-limit") },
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
      const mcp = await conform({ signal: t.signal, mcp: { url: server.mcpUrl("cors-missing-origin") }, allowedOrigin: ALLOWED_ORIGIN });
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
        conform({ signal: t.signal, mcp: { url: server.mcpUrl("guard-drops-retry-after") } }),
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
  });
});
