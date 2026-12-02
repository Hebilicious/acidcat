import assert from "node:assert/strict";
import { test } from "node:test";

import { servedUntil, serverClosing } from "../src/server-closing.ts";

test("a served request closes with its server, and another request with no server", () => {
  const closing = new AbortController().signal;
  assert.equal(serverClosing(servedUntil(new Request("http://localhost/"), closing)), closing);
  assert.equal(serverClosing(new Request("http://localhost/")), undefined);
});
