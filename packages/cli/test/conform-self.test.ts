import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { conform } from "../src/index.ts";
import type { Check } from "../src/index.ts";
import { startBrokenFixture } from "./broken-fixture.ts";
import type { BrokenFixture } from "./broken-fixture.ts";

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

  test("cancel-other-call fails only the call isolation property checks on HTTP and MCP", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const http = await conform({ signal: t.signal, http: server.httpUrl("cancel-other-call") });
    const mcp = await conform({ signal: t.signal, mcp: server.mcpUrl("cancel-other-call") });
    assertFailedChecks([...http, ...mcp], [
      "http properties: cancelling a call affects only that call",
      "mcp properties: cancelling a call affects only that call",
    ]);
  });

  test("end-call-twice fails only the HTTP checks that invoke fixture.refuse", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, http: server.httpUrl("end-call-twice") });
    assertFailedChecks(results, [
      "http: a failure has the status 200 and ok: false",
      "http properties: concurrent calls each get exactly their own outcome",
    ]);
  });

  test("occurrence-after-end fails only the HTTP SSE checks that stream fixture.ticks", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, http: server.httpUrl("occurrence-after-end") });
    assertFailedChecks(results, [
      "http: Last-Event-ID gives the cursor, and the subscription starts after it",
      "http: a subscription gives each occurrence as event: next, in order, then event: complete",
      "http: an occurrence after a gap has truncated: true, and the other occurrences have no truncated",
    ]);
  });

  test("wrong-heartbeat-grant fails only the MCP heartbeat grant checks", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const results = await conform({ signal: t.signal, mcp: server.mcpUrl("wrong-heartbeat-grant") });
    assertFailedChecks(results, [
      "mcp: events/stream with heartbeatMs: 2500 grants heartbeatMs: 2500 on notifications/events/active",
      "mcp: events/stream with heartbeatMs: 5 grants heartbeatMs: 1000 on notifications/events/active, then sends heartbeats at that interval",
      "mcp: events/stream with heartbeatMs: 999999 grants heartbeatMs: 60000 on notifications/events/active",
    ]);
  });
});
