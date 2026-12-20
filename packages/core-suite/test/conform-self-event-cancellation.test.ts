import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { conform } from "@acid-cat/toolkit";

import { assertFailedChecks, DEADLINE, DID_NOT_SETTLE, TIMEOUT, useBrokenFixture } from "./conform-self-support.ts";

describe("acid-cat conform fails event cancellation faults across surfaces, and returns", () => {
  const fixture = useBrokenFixture();

  test("ignore-event-cancellation fails only the event cancellation checks across surfaces, and returns", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const runs = await Promise.all([
      conform({ signal: t.signal, mcp: { url: server.mcpUrl("ignore-event-cancellation") }, deadline: DEADLINE }),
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
});
