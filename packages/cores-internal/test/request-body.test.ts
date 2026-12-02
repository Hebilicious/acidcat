import assert from "node:assert/strict";
import { test } from "node:test";

import { readBounded } from "../src/request-body.ts";

test("a request body one byte over the limit is too large", async () => {
  const request = (body: string) => new Request("https://a.example/mcp", { method: "POST", body });
  assert.deepEqual(await readBounded(request("123456789"), 8), { rejection: "too-large" });
  assert.deepEqual(await readBounded(request("12345678"), 8), { text: "12345678" });
});
