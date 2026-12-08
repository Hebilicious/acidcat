import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { httpClient } from "../src/index.ts";
import { SseParser } from "../src/http-client.ts";

describe("httpClient", () => {
  test("httpClient refuses a URL that is not http or https, trims a trailing slash, and does not write the value of a header that is not valid", () => {
    assert.equal(httpClient("http://example.com/api/").base, "http://example.com/api");
    assert.throws(() => httpClient("ftp://example.com"), /not an http or https URL/);
    assert.throws(() => httpClient("not a url"), /not a URL/);
    assert.throws(() => httpClient("http://user:password@example.com"), /user name or a password/);
    assert.throws(
      () => httpClient("http://example.com", { headers: { Authorization: "s3cr3t\nvalue" } }),
      (error: unknown) => error instanceof Error && error.message.includes("Authorization") && !error.message.includes("s3cr3t"),
    );
  });
});

describe("SseParser", () => {
  test("reads lines that end with CRLF, LF or CR, also split between chunks, and skips comments and other fields", () => {
    const parser = new SseParser();
    const text = "\ufeff: comment\r\nid: 7\r\nevent: next\r\ndata: one\r\ndata:two\r\n\r\nevent: complete\rdata\r\rretry: 10\n\n";
    const messages = Array.from({ length: text.length }, (_, index) => text.charAt(index)).flatMap((character) => parser.push(character));
    assert.deepEqual(messages, [
      { event: "next", data: "one\ntwo" },
      { event: "complete", data: "" },
    ]);
  });

  test("gives a message with no data line only when its event is complete", () => {
    const parser = new SseParser();
    assert.deepEqual(parser.push("event: next\n\nevent: complete\n\n\n"), [{ event: "complete", data: "" }]);
  });
});
