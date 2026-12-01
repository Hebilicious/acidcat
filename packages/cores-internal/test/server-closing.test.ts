import assert from "node:assert/strict";
import { test } from "node:test";

import { servedLike, servedUntil, serverClosing } from "../src/server-closing.ts";

test("a copy of a served request closes with the server of the request", () => {
  const closing = new AbortController().signal;
  const request = servedUntil(new Request("http://localhost/"), closing);
  assert.equal(serverClosing(servedLike(new Request(request.url), request)), closing);
  assert.equal(serverClosing(servedLike(new Request(request.url), new Request(request.url))), undefined);
});
