import { randomUUID } from "node:crypto";

import { isArrayOf, isObject, isStringArray, memberOf, parseJson, readJson } from "../json.ts";
import type { JsonObject } from "../json.ts";
import { Checks, EVEN_FILTER, eventIdsOf, expect, expectEqual, expectOccurrence, FORBIDDEN_ORIGIN, FRACTION_PAGES, idsOf, isEven, isOutcome, isThreeOrFive, pageItems, postChunked, sorted, startsOf, TAGS_FILTER, until, WHOLE_DECIMAL_PAGES, WHOLE_NUMBER_CHECK, WHOLE_NUMBER_PAGE, WHOLE_NUMBER_RULE } from "./check.ts";
import type { StartsCounts } from "./check.ts";
import { callFailureKind, outcomeName, recordCall, Sessions } from "./lifecycle.ts";
import type { Session } from "./lifecycle.ts";
import { sseReader } from "./sse.ts";
import { checkWebSocketEvents } from "./ws.ts";

const RULE = "spec/surfaces/http.md";

type Entry = JsonObject & { readonly id: string };

const isEntry = (value: unknown): value is Entry => isObject(value) && typeof value.id === "string";

async function entriesOf(response: Response): Promise<readonly Entry[]> {
  const list = await readJson(response);
  if (!isArrayOf(list, isEntry)) throw new Error(`GET /capabilities must give a list of objects with an id, got ${JSON.stringify(list)}`);
  return list;
}

export async function checkHttp(base: string, options: { readonly maximumBytes: number; readonly deadline: number; readonly signal?: AbortSignal | undefined }): Promise<Checks> {
  const checks = new Checks("http", options.deadline, options.signal);
  const sessions = new Sessions();
  const post = (signal: AbortSignal, id: string, body: unknown, headers: Record<string, string> = {}) =>
    recordCall(
      sessions.open("a request"),
      `POST /capabilities/${id}`,
      signal,
      () =>
        fetch(`${base}/capabilities/${id}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: typeof body === "string" ? body : body instanceof Uint8Array ? new Blob([new Uint8Array(body)]) : JSON.stringify(body),
          signal,
        }),
      async (response) => {
        const outcome = await readJson(response.clone()).catch(() => undefined);
        return isOutcome(outcome) ? outcomeName(outcome) : undefined;
      },
    );
  const kindOf = async (response: Response) => memberOf(await readJson(response), "kind");
  const starts = async (signal: AbortSignal): Promise<StartsCounts> => {
    const response = await post(signal, "fixture.starts", {});
    expectEqual(response.status, 200, "status of fixture.starts");
    return startsOf(memberOf(await readJson(response), "value"));
  };

  await checks.run("GET /capabilities lists the capabilities of the target with their availability", `${RULE}#requests`, async (signal) => {
    const list = await entriesOf(await fetch(`${base}/capabilities`, { signal }));
    expectEqual(sorted(list.map((entry) => entry.id)), idsOf("api"), "ids");
    expect(list.every((entry) => typeof entry.available === "boolean"), "each entry must have available");
  });
  await checks.run("a value has the status 200", `${RULE}#requests`, async (signal) => {
    const response = await post(signal, "fixture.echo", { text: "hello" });
    expectEqual(response.status, 200, "status");
    expectEqual(await readJson(response), { ok: true, value: { text: "hello" } }, "body");
  });
  await checks.run("a page output answers one page with its next cursor", "spec/extensions/pagination.md", async (signal) => {
    const response = await post(signal, "fixture.pages", { count: 25 });
    expectEqual(await readJson(response), { ok: true, value: { items: pageItems(1, 10), nextCursor: "10" } }, "body");
  });
  await checks.run("a page output with filters answers one page of the items that match", "spec/extensions/filters.md", async (signal) => {
    const response = await post(signal, "fixture.pages", { count: 25, where: EVEN_FILTER });
    expectEqual(await readJson(response), { ok: true, value: { items: pageItems(1, 20, isEven), nextCursor: "20" } }, "body");
    const tagged = await post(signal, "fixture.pages", { count: 25, where: TAGS_FILTER });
    expectEqual(await readJson(tagged), { ok: true, value: { items: pageItems(1, 21, isThreeOrFive), nextCursor: "21" } }, "body with list filter");
  });
  await checks.run(WHOLE_NUMBER_CHECK, WHOLE_NUMBER_RULE, async (signal) => {
    const expected = { ok: true, value: WHOLE_NUMBER_PAGE };
    expectEqual(await readJson(await post(signal, "fixture.pages", parseJson(WHOLE_DECIMAL_PAGES))), expected, "body with integers");
    expectEqual(await readJson(await post(signal, "fixture.pages", WHOLE_DECIMAL_PAGES)), expected, "body with decimals");
    const fraction = await post(signal, "fixture.pages", FRACTION_PAGES);
    expectEqual(fraction.status, 422, "status with 2.5");
    expectEqual(await kindOf(fraction), "invalid-input", "kind with 2.5");
  });
  await checks.run("a failure has the status 200 and ok: false", `${RULE}#requests`, async (signal) => {
    const response = await post(signal, "fixture.refuse", {});
    const body = await readJson(response);
    expectEqual(response.status, 200, "status");
    expect(memberOf(body, "ok") === false && memberOf(memberOf(body, "error"), "_tag") === "Refused", `got ${JSON.stringify(body)}`);
  });
  for (const [name, id, input, status, kind] of [
    ["invalid input has the status 422", "fixture.echo", { text: 1 }, 422, "invalid-input"],
    ["a capability without an input schema rejects a non-object JSON input with 422", "fixture.crash", [], 422, "invalid-input"],
    ["a capability outside the target has the status 404", "fixture.hidden", {}, 404, "unknown-capability"],
    ["a defect has the status 500", "fixture.crash", {}, 500, "internal"],
  ] as const) {
    await checks.run(name, `${RULE}#requests`, async (signal) => {
      const response = await post(signal, id, input);
      expectEqual(response.status, status, "status");
      expectEqual(await kindOf(response), kind, "kind");
    });
  }
  await checks.run("an unavailable capability has the status 503", `${RULE}#requests`, async (signal) => {
    await post(signal, "fixture.switch.set", { on: false });
    try {
      const list = await entriesOf(await fetch(`${base}/capabilities`, { signal }));
      const toggle = list.find((entry) => entry.id === "fixture.toggle");
      expect(toggle?.available === false && typeof toggle.reason === "string", "fixture.toggle must be unavailable, with a reason");
      const response = await post(signal, "fixture.toggle", {});
      expectEqual(response.status, 503, "status");
      expectEqual(await kindOf(response), "unavailable", "kind");
    } finally {
      await post(AbortSignal.timeout(options.deadline), "fixture.switch.set", { on: true });
    }
  });

  const status = async (response: Response, expected: number) => expectEqual(response.status, expected, "status");
  await checks.run("a method that is not accepted is rejected with 405", `${RULE}#requests`, async (signal) => {
    await status(await fetch(`${base}/capabilities`, { method: "PUT", signal }), 405);
  });
  await checks.run("an origin that is not allowed is rejected with 403", `${RULE}#requests`, async (signal) => {
    await status(await post(signal, "fixture.echo", { text: "x" }, { Origin: FORBIDDEN_ORIGIN }), 403);
  });
  await checks.run("a media type other than JSON is rejected with 415", `${RULE}#requests`, async (signal) => {
    await status(await post(signal, "fixture.echo", { text: "x" }, { "Content-Type": "text/plain" }), 415);
  });
  await checks.run("a body over the limit is rejected with 413", `${RULE}#requests`, async (signal) => {
    await status(await post(signal, "fixture.echo", " ".repeat(options.maximumBytes + 1)), 413);
  });
  await checks.run("a streamed body with no Content-Length over the limit is rejected with 413", "spec/surfaces/README.md#remote-surfaces", async (signal) => {
    const response = await postChunked(`${base}/capabilities/fixture.echo`, options.maximumBytes + 1, {}, signal);
    expectEqual(response.status, 413, "status");
  });
  await checks.run("a body that is not UTF-8 is rejected with 400", `${RULE}#requests`, async (signal) => {
    await status(await post(signal, "fixture.echo", new Uint8Array([0x7b, 0xff, 0x7d])), 400);
  });
  await checks.run("input is validated before a capability starts", "spec/invocation.md#call-failures", async (signal) => {
    const before = await starts(signal);
    const response = await post(signal, "fixture.echo", { text: 0 });
    expectEqual(response.status, 422, "status");
    expectEqual(await kindOf(response), "invalid-input", "kind");
    expectEqual((await starts(signal)).echo, before.echo, "fixture.echo start count after invalid input");
  });

  await checkEvents(checks, base, post, starts, options.maximumBytes, sessions);
  await sessions.check(checks);
  return checks;
}

const EVENTS = `${RULE}#events`;

interface Stream {
  readonly response: Response;
  readonly reader: ReturnType<typeof sseReader>;
  close(): void;
}

type Post = (signal: AbortSignal, id: string, body: unknown) => Promise<Response>;

const END_OF_MESSAGE: { readonly [event: string]: string } = { complete: "complete", error: "internal" };

async function checkEvents(
  checks: Checks,
  base: string,
  post: Post,
  starts: (signal: AbortSignal) => Promise<StartsCounts>,
  maximumBytes: number,
  sessions: Sessions,
): Promise<void> {
  const subscribe = async (signal: AbortSignal, id: string, input: unknown, headers: Record<string, string> = {}, session: Session = sessions.open("a request")) => {
    const watch = session.watch(`POST /events/${id}`);
    const response = await fetch(`${base}/events/${id}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(input), signal });
    if (response.status === 200) watch.started();
    else watch.failed(callFailureKind(memberOf(await readJson(response.clone()).catch(() => undefined), "kind")));
    return { response, watch };
  };
  const open = async (signal: AbortSignal, id: string, input: unknown, headers: Record<string, string> = {}, session?: Session): Promise<Stream> => {
    const controller = new AbortController();
    const { response, watch } = await subscribe(AbortSignal.any([signal, controller.signal]), id, input, headers, session);
    if (response.status !== 200) {
      controller.abort();
      throw new Error(`POST /events/${id} must start a stream with the status 200, got ${response.status}`);
    }
    expect(response.headers.get("Content-Type")?.startsWith("text/event-stream") === true, `the media type must be text/event-stream, got ${response.headers.get("Content-Type")}`);
    expectEqual(response.headers.get("Cache-Control"), "no-store", "Cache-Control");
    const raw = sseReader(response);
    const reader: ReturnType<typeof sseReader> = {
      next: async () => {
        const message = await raw.next();
        if (message !== undefined && message.event !== undefined) {
          if (message.event === "next") watch.occurrence();
          else if (Object.hasOwn(END_OF_MESSAGE, message.event)) watch.ended(END_OF_MESSAGE[message.event] ?? message.event);
        }
        return message;
      },
      cancel: async () => {
        watch.cancel();
        await raw.cancel();
      },
    };
    const close = () => {
      watch.cancel();
      controller.abort();
    };
    return { response, reader, close };
  };
  const nextOccurrence = async (stream: Stream, id: string) => {
    const message = await stream.reader.next();
    expect(message?.event === "next", `expected event: next, got ${JSON.stringify(message)}`);
    const occurrence = expectOccurrence(parseJson(message.data), id);
    expectEqual(message.id, occurrence.cursor, "the SSE id of the message, which is the cursor of the occurrence");
    return occurrence;
  };
  const expectComplete = async (stream: Stream) => {
    const message = await stream.reader.next();
    expect(message?.event === "complete", `expected event: complete, got ${JSON.stringify(message)}`);
    expectEqual(message.data, "", "the data of event: complete");
    expectEqual(await stream.reader.next(), undefined, "the stream after event: complete");
  };
  const watching = async (signal: AbortSignal): Promise<readonly string[]> => {
    const response = await post(signal, "fixture.watching", {});
    const keys = memberOf(memberOf(await readJson(response), "value"), "keys");
    expect(isStringArray(keys), `fixture.watching must give a list of keys, got ${JSON.stringify(keys)}`);
    return keys;
  };
  const count = (keys: readonly string[], key: string) => keys.filter((each) => each === key).length;
  const signalKey = async (signal: AbortSignal, key: string, value: string) => {
    const response = await post(signal, "fixture.signal", { key, value });
    const delivered = memberOf(memberOf(await readJson(response), "value"), "delivered");
    expect(typeof delivered === "number", `fixture.signal must give the number of subscriptions, got ${JSON.stringify(delivered)}`);
    return delivered;
  };

  await checks.run("GET /events lists the events of the target", `${RULE}#requests`, async (signal) => {
    const list = await readJson(await fetch(`${base}/events`, { signal }));
    if (!isArrayOf(list, isEntry)) throw new Error(`GET /events must give a list of objects with an id, got ${JSON.stringify(list)}`);
    expectEqual(sorted(list.map((entry) => entry.id)), eventIdsOf("api"), "ids");
  });
  for (const [name, id, input, status, kind] of [
    ["a subscription to an event outside the target has the status 404", "fixture.secret", {}, 404, "unknown-capability"],
    ["a subscription to the id of a capability has the status 404", "fixture.echo", { text: "x" }, 404, "unknown-capability"],
    ["a subscription with invalid input has the status 422", "fixture.ticks", { count: 101 }, 422, "invalid-input"],
  ] as const) {
    await checks.run(name, EVENTS, async (signal) => {
      const { response } = await subscribe(signal, id, input);
      expectEqual(response.status, status, "status");
      const body = await readJson(response);
      expectEqual(memberOf(body, "kind"), kind, "kind");
      expect(typeof memberOf(body, "message") === "string", `the call failure must have a message, got ${JSON.stringify(body)}`);
    });
  }
  await checks.run("a subscription gives each occurrence as event: next, in order, then event: complete", EVENTS, async (signal) => {
    const stream = await open(signal, "fixture.ticks", { count: 3 });
    try {
      for (const n of [1, 2, 3]) {
        const occurrence = await nextOccurrence(stream, "fixture.ticks");
        expectEqual(occurrence.data, { n }, "data");
        expectEqual([occurrence.eventId, occurrence.cursor], [String(n), String(n)], "the eventId and the cursor");
      }
      await expectComplete(stream);
    } finally {
      stream.close();
    }
  });
  await checks.run("an occurrence after a gap has truncated: true, and the other occurrences have no truncated", EVENTS, async (signal) => {
    const stream = await open(signal, "fixture.ticks", { count: 3, gap: 2 });
    try {
      for (const n of [1, 2, 3]) {
        const occurrence = await nextOccurrence(stream, "fixture.ticks");
        expectEqual([occurrence.data, occurrence.truncated], [{ n }, n === 2 ? true : undefined], "the data and truncated");
      }
      await expectComplete(stream);
    } finally {
      stream.close();
    }
  });
  await checks.run("Last-Event-ID gives the cursor, and the subscription starts after it", EVENTS, async (signal) => {
    const stream = await open(signal, "fixture.ticks", { count: 3 }, { "Last-Event-ID": "1" });
    try {
      for (const n of [2, 3]) expectEqual((await nextOccurrence(stream, "fixture.ticks")).data, { n }, "data");
      await expectComplete(stream);
    } finally {
      stream.close();
    }
  });
  await checks.run("a defect after an occurrence ends the stream with event: error and internal", EVENTS, async (signal) => {
    const stream = await open(signal, "fixture.broken", {});
    try {
      expectEqual((await nextOccurrence(stream, "fixture.broken")).data, { n: 1 }, "data");
      const message = await stream.reader.next();
      expect(message?.event === "error", `expected event: error, got ${JSON.stringify(message)}`);
      const failure = parseJson(message.data);
      expect(memberOf(failure, "kind") === "internal" && typeof memberOf(failure, "message") === "string", `expected { kind: "internal", message }, got ${message.data}`);
      expect(!/\n\s+at /.test(String(memberOf(failure, "message"))), "the message must not contain a stack trace");
      expectEqual(await stream.reader.next(), undefined, "the stream after event: error");
    } finally {
      stream.close();
    }
  });
  await checks.run("each subscription gets the things that happen, and closing one stream cancels only its subscription", EVENTS, async (signal) => {
    const session = sessions.open("two concurrent SSE subscriptions");
    const key = randomUUID();
    const first = open(signal, "fixture.watch", { key }, {}, session);
    const second = open(signal, "fixture.watch", { key }, {}, session);
    first.catch(() => undefined);
    second.catch(() => undefined);
    try {
      await until("fixture.watching gives the key of both subscriptions", () => watching(signal), (keys) => count(keys, key) === 2, signal);
      const [cancelled, kept] = [await first, await second];
      expectEqual(await signalKey(signal, key, "both"), 2, "the subscriptions that fixture.signal reached");
      expectEqual((await nextOccurrence(cancelled, "fixture.watch")).data, { key, value: "both" }, "data of the first subscription");
      expectEqual((await nextOccurrence(kept, "fixture.watch")).data, { key, value: "both" }, "data of the second subscription");
      cancelled.close();
      await until("the cancelled subscription leaves fixture.watching", () => watching(signal), (keys) => count(keys, key) === 1, signal);
      expectEqual(await signalKey(signal, key, "after"), 1, "the subscriptions that fixture.signal reached");
      expectEqual((await nextOccurrence(kept, "fixture.watch")).data, { key, value: "after" }, "data");
    } finally {
      for (const stream of [first, second]) void stream.then((opened) => opened.close(), () => undefined);
    }
  });

  await checks.run("input is validated before a subscription starts", "spec/events.md#subscribing", async (signal) => {
    const before = await starts(signal);
    const { response } = await subscribe(signal, "fixture.ticks", { count: 101 });
    expectEqual(response.status, 422, "status");
    expectEqual(memberOf(await readJson(response), "kind"), "invalid-input", "kind");
    expectEqual((await starts(signal)).ticks, before.ticks, "fixture.ticks start count after invalid input");
  });
  await checkWebSocketEvents(checks, base, watching, signalKey, starts, maximumBytes, sessions);
}
