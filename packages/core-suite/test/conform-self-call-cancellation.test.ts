import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { conform } from "@acid-cat/toolkit";

import { assertFailedChecks, DEADLINE, DID_NOT_SETTLE, TIMEOUT, useBrokenFixture } from "./conform-self-support.ts";

describe("acid-cat conform fails call cancellation faults across surfaces, and returns", () => {
  const fixture = useBrokenFixture();

  test("ignore-call-cancellation fails only the call cancellation checks across surfaces, and returns", { timeout: TIMEOUT }, async (t) => {
    const server = fixture();
    const runs = await Promise.all([
      conform({ signal: t.signal, mcp: { url: server.mcpUrl("ignore-call-cancellation") }, deadline: DEADLINE }),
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
});
