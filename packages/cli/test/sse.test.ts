import assert from "node:assert/strict";
import { test } from "node:test";

import { sseReader } from "../src/conform/sse.ts";

const STREAM = ["event: next", "id: 1", "data: {\"n\":1}", "", ": heartbeat", "", "event: complete", "data:", "", ""];

async function messagesOf(chunks: readonly string[]) {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  const reader = sseReader(new Response(body));
  const messages = [];
  for (let message = await reader.next(); message !== undefined; message = await reader.next()) messages.push(message);
  return messages;
}

test("the SSE reader gives the same messages for lines that end with CRLF, LF or CR, also when a chunk splits CRLF", async () => {
  const expected = [{ event: "next", id: "1", data: "{\"n\":1}" }, { event: "complete", data: "" }];
  for (const ending of ["\r\n", "\n", "\r"]) {
    const text = STREAM.join(ending);
    assert.deepEqual(await messagesOf([text]), expected, JSON.stringify(ending));
    assert.deepEqual(await messagesOf(Array.from(text)), expected, `${JSON.stringify(ending)} one character in each chunk`);
  }
});
