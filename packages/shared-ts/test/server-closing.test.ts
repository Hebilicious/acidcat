import assert from "node:assert/strict";
import { test } from "node:test";

import { closingSignal, servedUntil, serverClosing } from "../src/server-closing.ts";

test("a served request closes with its server, and closingSignal combines server and handler signals", () => {
  const server = new AbortController();
  const handler = new AbortController();
  const served = servedUntil(new Request("http://localhost/"), server.signal);
  const plain = new Request("http://localhost/");
  assert.equal(serverClosing(served), server.signal);
  assert.equal(serverClosing(plain), undefined);
  assert.equal(closingSignal(plain), undefined);
  assert.equal(closingSignal(plain, handler.signal), handler.signal);
  assert.equal(closingSignal(served), server.signal);
  const combined = closingSignal(served, handler.signal);
  assert.ok(combined !== undefined && !combined.aborted);
  handler.abort();
  assert.equal(combined.aborted, true);
});
