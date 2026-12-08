import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { Effect, Exit, Fiber, Option, Scope, Stream } from "effect";

import { Http } from "../src/index.ts";
import { occurrences } from "../src/internal/httpClient.ts";
import * as NodeServer from "../src/NodeServer.ts";
import { events, feedForPromises } from "./events-fixture.ts";

const bytes = (...chunks: string[]) => Stream.fromIterable(chunks.map((chunk) => new TextEncoder().encode(chunk)));

const occurrence = (eventId: string) => ({ eventId, name: "fixture.watch", timestamp: "2026-01-01T00:00:00.000Z", data: { value: eventId } });

test("a base that is not an http URL, that has credentials, a query or a fragment, or a header that is not valid, throws with no secret in the message", () => {
  assert.equal(Http.client("http://example.com/api/").base, "http://example.com/api");
  assert.throws(() => Http.client("ftp://example.com"), /not an http or https URL/);
  assert.throws(() => Http.client("not a url"), /not a URL/);
  assert.throws(
    () => Http.client("http://example.com", { headers: { Authorization: "Bearer a\nb" } }),
    (error: unknown) => error instanceof Error && error.message.includes("Authorization") && !error.message.includes("Bearer"),
  );
  const credentials = (error: unknown) => error instanceof Error && /user name or a password\. Give them in a header/.test(error.message) && !error.message.includes("TOKEN");
  assert.throws(() => Http.client("http://user:TOKEN@example.com/cli"), credentials);
  assert.throws(() => Http.client("http://TOKEN@example.com/cli"), credentials);
  assert.throws(() => Http.client("http://example.com/cli?k=v"), /must not have a query or a fragment/);
  assert.throws(() => Http.client("http://example.com/cli#part"), /must not have a query or a fragment/);
  assert.throws(() => Http.client("not a url TOKEN"), (error: unknown) => error instanceof Error && !error.message.includes("TOKEN"));
});

test("the reader of server-sent events reads comments, line ends, split chunks and lines of data", async () => {
  const first = JSON.stringify(occurrence("1"));
  const second = JSON.stringify(occurrence("2"));
  const read = await Effect.runPromise(
    Stream.runCollect(
      occurrences(
        bytes(
          ":\n\n",
          "retry: 10\nevent: other\ndata: x\n\n",
          `event: next\r\nid: 1\r\ndata: ${first.slice(0, 10)}`,
          `${first.slice(10)}\r\n\r\n`,
          // Server-sent events join two lines of data with a line feed, which is JSON white space.
          `event:next\rdata:${second.slice(0, second.indexOf(",") + 1)}\rdata: ${second.slice(second.indexOf(",") + 1)}\r\r`,
          "event: complete\ndata:\n\n",
          "event: next\ndata: not read\n\n",
        ),
      ),
    ),
  );
  assert.deepEqual(read, [occurrence("1"), occurrence("2")]);

  const failed = await Effect.runPromise(
    Stream.runCollect(occurrences(bytes(`event: next\ndata: ${first}\n\nevent: error\ndata: {"kind":"internal","message":"The provider failed."}\n\n`))).pipe(Effect.result),
  );
  assert.equal(failed._tag === "Failure" && failed.failure.message, "The provider failed.");

  const notAnOccurrence = await Effect.runPromise(Stream.runCollect(occurrences(bytes('event: next\ndata: {"a":1}\n\n'))).pipe(Effect.result));
  assert.equal(notAnOccurrence._tag === "Failure" && notAnOccurrence.failure.kind, "internal");
});

test("a client with the Undici layer of a socket path reaches a server on a Unix socket, and a missing socket is unavailable", async (context) => {
  const folder = await mkdtemp(join(tmpdir(), "acid-cat-"));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "server.sock");
  const feed = feedForPromises();
  const handler = Http.toWebHandler(events, feed.layer, { allowedOrigins: [], base: "/api" });
  const scope = Effect.runSync(Scope.make());
  context.after(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const served = await Effect.runPromise(NodeServer.serve({ "/api": handler }, { path }).pipe(Scope.provide(scope)));
  assert.deepEqual(served, { url: "http://localhost", path });
  const client = Http.client(`${served.url}/api`, { layer: NodeHttpClient.layerUndiciOptions({ connect: { socketPath: path } }) });

  const listed = await Effect.runPromise(client.capabilities);
  assert.deepEqual(listed, [{ id: "feed.publish", available: true }]);
  assert.deepEqual(await Effect.runPromise(client.invoke("feed.publish", { room: "hall", count: 0 })), { ok: true, value: null });
  const first = Effect.scoped(
    Effect.gen(function* () {
      const stream = yield* client.subscribe("feed.ticked", {});
      const taken = yield* Effect.forkScoped(Stream.runHead(stream));
      yield* Effect.promise(() => feed.following(1));
      yield* Effect.promise(() => feed.publish({ room: "hall", count: 1 }));
      return yield* Fiber.join(taken);
    }),
  );
  assert.deepEqual(Option.getOrThrow(await Effect.runPromise(first, { signal: context.signal })).data, { room: "hall", count: 1 });
  await feed.following(0);

  const missing = Http.client("http://localhost/api", { layer: NodeHttpClient.layerUndiciOptions({ connect: { socketPath: join(folder, "missing.sock") } }) });
  assert.equal((await Effect.runPromise(Effect.flip(missing.capabilities))).kind, "unavailable");
});
