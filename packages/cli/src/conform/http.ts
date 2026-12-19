import { createHash, randomUUID } from "node:crypto";

import {
  ATTACHMENT_NAME_HEADER,
  ATTACHMENT_SHA256_HEADER,
  HTTP_ATTACHMENTS_CORS_ALLOW_METHODS,
  HTTP_ATTACHMENTS_CORS_DEFAULT_ALLOW_HEADERS,
  HTTP_CAPABILITIES_STREAM_PATH,
  HTTP_CAPABILITY_STATE_SUFFIX,
  HTTP_CAPNP_MEDIA_TYPE,
  HTTP_CORS_ALLOW_METHODS,
  HTTP_VERDICT_HEADER,
  isCallFailure,
  parseCapabilityUpdate,
  parseMediaType,
} from "@acid-cat/spec-ts";
import { parseCapnpBindings } from "@acid-cat/shared-ts/capnp/bindings";
import { createHttpCapnpCodec } from "@acid-cat/shared-ts/capnp/http-codec";
import type { HttpCapnpCodec } from "@acid-cat/shared-ts/http-capnp";
import { isArrayOf, isObject, isStringArray, memberOf, parseJson, readJson } from "../json.ts";
import type { JsonObject } from "../json.ts";
import { Checks, negativeReport, EVEN_FILTER, eventIdsOf, expect, expectEqual, expectOccurrence, FORBIDDEN_ORIGIN, FRACTION_PAGES, idsOf, isEven, isFour, isOutcome, isThreeOrFive, NOTE_FILTER, NULL_NOTE_FILTER, pageItems, postChunked, sorted, startsOf, TAGS_FILTER, until, WHOLE_DECIMAL_PAGES, WHOLE_NUMBER_CHECK, WHOLE_NUMBER_PAGE, WHOLE_NUMBER_RULE } from "./check.ts";
import type { StartsCounts } from "./check.ts";
import { checkCors } from "./cors.ts";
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

export async function checkHttp(
  base: string,
  options: {
    readonly maximumBytes: number;
    readonly deadline: number;
    readonly signal?: AbortSignal | undefined;
    readonly allowedOrigin?: string | undefined;
    readonly capnpBindings?: string | undefined;
  },
): Promise<Checks> {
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
  await checks.run("a negative verdict is a value with status 200", `${RULE}#requests`, async (signal) => {
    const response = await post(signal, "fixture.check", { path: "bad" });
    expectEqual(response.status, 200, "status");
    expectEqual(await readJson(response), { ok: true, value: negativeReport, verdict: "negative" }, "report");
  });
  await checks.run("output views keep the entire value over HTTP", `${RULE}#requests`, async (signal) => {
    const response = await post(signal, "fixture.format", { text: "\t" });
    expectEqual(await readJson(response), { ok: true, value: { changed: ["-"], text: "  " } }, "report");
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
    const noted = await post(signal, "fixture.pages", { count: 25, where: NOTE_FILTER });
    expectEqual(await readJson(noted), { ok: true, value: { items: pageItems(1, 25, isFour), nextCursor: null } }, "body with nullable scalar filter");
    const unnoted = await post(signal, "fixture.pages", { count: 25, where: NULL_NOTE_FILTER });
    expectEqual(await readJson(unnoted), { ok: true, value: { items: pageItems(1, 13, (n) => !isFour(n)), nextCursor: "13" } }, "body with null filter");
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
    ["an unauthenticated capability call has the status 401", "fixture.guard", { kind: "unauthenticated" }, 401, "unauthenticated"],
    ["a forbidden capability call has the status 403", "fixture.guard", { kind: "forbidden" }, 403, "forbidden"],
    ["a rate-limited capability call has the status 429", "fixture.guard", { kind: "rate-limited" }, 429, "rate-limited"],
    ["a defect has the status 500", "fixture.crash", {}, 500, "internal"],
  ] as const) {
    await checks.run(name, `${RULE}#requests`, async (signal) => {
      const response = await post(signal, id, input);
      expectEqual(response.status, status, "status");
      expectEqual(await kindOf(response), kind, "kind");
    });
  }
  await checks.run("a rate-limited capability call with retryAfterSeconds sets Retry-After and includes retryAfterSeconds", `${RULE}#requests`, async (signal) => {
    const response = await post(signal, "fixture.guard", { kind: "rate-limited", retryAfterSeconds: 60 });
    expectEqual(response.status, 429, "status");
    expectEqual(response.headers.get("retry-after"), "60", "Retry-After header");
    const body = await readJson(response);
    expectEqual(memberOf(body, "kind"), "rate-limited", "kind");
    expectEqual(memberOf(body, "retryAfterSeconds"), 60, "retryAfterSeconds");
  });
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
    const response = await post(signal, "fixture.echo", { text: "x" }, { Origin: FORBIDDEN_ORIGIN });
    await status(response, 403);
    expectEqual(response.headers.get("Access-Control-Allow-Origin"), null, "Access-Control-Allow-Origin");
  });
  await checks.run("a media type other than JSON is rejected with 415", `${RULE}#requests`, async (signal) => {
    await status(await post(signal, "fixture.echo", { text: "x" }, { "Content-Type": "text/plain" }), 415);
  });
  await checks.run("an Accept header excluding supported media types is rejected with 406", `${RULE}#binary-capn-proto-payloads`, async (signal) => {
    await status(await post(signal, "fixture.echo", { text: "x" }, { Accept: "text/plain" }), 406);
  });
  if (options.capnpBindings === undefined) {
    await checks.run("application/capnp is rejected with 415 and 406 when bindings are not configured", `${RULE}#binary-capn-proto-payloads`, async (signal) => {
      await status(await post(signal, "fixture.echo", new Uint8Array(0), { "Content-Type": HTTP_CAPNP_MEDIA_TYPE }), 415);
      await status(await post(signal, "fixture.echo", { text: "x" }, { Accept: HTTP_CAPNP_MEDIA_TYPE }), 406);
      const fallback = await post(signal, "fixture.echo", { text: "fallback" }, { Accept: `${HTTP_CAPNP_MEDIA_TYPE}, application/json;q=0.5` });
      expectEqual(fallback.status, 200, "fallback status");
      expectEqual(parseMediaType(fallback.headers.get("Content-Type")), "application/json", "fallback Content-Type");
      expectEqual(await readJson(fallback), { ok: true, value: { text: "fallback" } }, "fallback body");
    });
  }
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

  await checkCors(checks, {
    rule: `${RULE}#requests`,
    preflightUrl: `${base}/capabilities/fixture.echo`,
    allowMethods: HTTP_ATTACHMENTS_CORS_ALLOW_METHODS,
    allowOnNoOrigin: HTTP_CORS_ALLOW_METHODS,
    defaultAllowHeaders: HTTP_ATTACHMENTS_CORS_DEFAULT_ALLOW_HEADERS,
    requestedHeaders: "Authorization, X-API-Key, x-d1-bookmark, Content-Type",
    allowedOrigin: options.allowedOrigin,
    normalWithoutOrigin: (signal) => fetch(`${base}/capabilities`, { signal }),
    actualRequests: [
      { name: "GET /capabilities", status: 200, send: (signal, headers) => fetch(`${base}/capabilities`, { headers, signal }) },
      { name: "POST /capabilities/fixture.echo", status: 200, send: (signal, headers) => post(signal, "fixture.echo", { text: "cors" }, headers) },
      { name: "POST /capabilities/fixture.echo (invalid-input)", status: 422, send: (signal, headers) => post(signal, "fixture.echo", { text: 1 }, headers) },
      {
        name: "POST /events/fixture.ticks (SSE)",
        status: 200,
        send: (signal, headers) =>
          fetch(`${base}/events/fixture.ticks`, {
            method: "POST",
            headers: { "Content-Type": "application/json", ...headers },
            body: JSON.stringify({ count: 1 }),
            signal,
          }),
      },
    ],
  });

  await checkAvailabilityAndState(checks, base, options.deadline, post, kindOf);
  await checkAttachments(checks, base, options.maximumBytes, post);
  if (options.capnpBindings !== undefined) {
    const codec = createHttpCapnpCodec(parseCapnpBindings(options.capnpBindings), { target: "api" });
    await checkHttpCapnp(checks, base, codec, options.maximumBytes, options.deadline, post, starts, sessions);
  }
  await checkEvents(checks, base, post, starts, options.maximumBytes, sessions);
  await sessions.check(checks);
  return checks;
}

const HTTP_CAPNP = `${RULE}#binary-capn-proto-payloads`;

async function checkHttpCapnp(
  checks: Checks,
  base: string,
  codec: HttpCapnpCodec,
  maximumBytes: number,
  deadline: number,
  postJson: (signal: AbortSignal, id: string, body: unknown, headers?: Record<string, string>) => Promise<Response>,
  starts: (signal: AbortSignal) => Promise<StartsCounts>,
  sessions: Sessions,
): Promise<void> {
  const sendCapnp = (
    signal: AbortSignal,
    id: string,
    body: Uint8Array | string,
    headers: Record<string, string> = {},
  ) =>
    recordCall(
      sessions.open("a binary HTTP Cap'n Proto request"),
      `POST /capabilities/${id} (capnp)`,
      signal,
      () =>
        fetch(`${base}/capabilities/${id}`, {
          method: "POST",
          headers: { "Content-Type": HTTP_CAPNP_MEDIA_TYPE, Accept: HTTP_CAPNP_MEDIA_TYPE, ...headers },
          body: typeof body === "string" ? body : new Blob([new Uint8Array(body)]),
          signal,
        }),
      async (response) => {
        if (parseMediaType(response.headers.get("Content-Type")) !== HTTP_CAPNP_MEDIA_TYPE) {
          const outcome = await readJson(response.clone()).catch(() => undefined);
          return isOutcome(outcome) ? outcomeName(outcome) : undefined;
        }
        const raw = new Uint8Array(await response.clone().arrayBuffer());
        if (response.status === 200) {
          const negative = response.headers.get(HTTP_VERDICT_HEADER)?.trim().toLowerCase() === "negative";
          const outcome = codec.decodeOutcome(id, raw, negative);
          return isCallFailure(outcome) ? outcome.kind : outcome.ok ? "value" : "failure";
        }
        return codec.decodeCallFailure(raw)?.kind;
      },
    );

  const readCapnpOutcome = async (id: string, response: Response) => {
    expectEqual(response.status, 200, "status");
    expectEqual(parseMediaType(response.headers.get("Content-Type")), HTTP_CAPNP_MEDIA_TYPE, "Content-Type");
    const raw = new Uint8Array(await response.arrayBuffer());
    const negative = response.headers.get(HTTP_VERDICT_HEADER)?.trim().toLowerCase() === "negative";
    return codec.decodeOutcome(id, raw, negative);
  };

  const readCapnpFailure = async (response: Response, expectedStatus: number) => {
    expectEqual(response.status, expectedStatus, "status");
    expectEqual(parseMediaType(response.headers.get("Content-Type")), HTTP_CAPNP_MEDIA_TYPE, "Content-Type");
    const raw = new Uint8Array(await response.arrayBuffer());
    const decoded = codec.decodeCallFailure(raw);
    expect(decoded !== undefined, "response body must decode as AcidCatCallFailure");
    return decoded;
  };

  await checks.run("binary Cap'n Proto request and response carry values, negative verdicts, failures, and filters", HTTP_CAPNP, async (signal) => {
    const echo = await sendCapnp(signal, "fixture.echo", codec.encodeInput("fixture.echo", { text: "binary-http" }));
    expectEqual(echo.headers.get(HTTP_VERDICT_HEADER), null, "positive verdict omits verdict header");
    expectEqual(await readCapnpOutcome("fixture.echo", echo), { ok: true, value: { text: "binary-http" } }, "echo outcome");

    const negative = await sendCapnp(signal, "fixture.check", codec.encodeInput("fixture.check", { path: "bad" }));
    expectEqual(negative.headers.get(HTTP_VERDICT_HEADER), "negative", "X-AcidCat-Verdict header");
    expectEqual(await readCapnpOutcome("fixture.check", negative), { ok: true, value: negativeReport, verdict: "negative" }, "negative verdict outcome");

    const refusedEmpty = await sendCapnp(signal, "fixture.refuse", new Uint8Array(0));
    const refusedEmptyOutcome = await readCapnpOutcome("fixture.refuse", refusedEmpty);
    expect(!isCallFailure(refusedEmptyOutcome) && !refusedEmptyOutcome.ok && memberOf(refusedEmptyOutcome.error, "_tag") === "Refused", "empty body parameterless failure");

    const refusedStruct = await sendCapnp(signal, "fixture.refuse", codec.encodeInput("fixture.refuse", {}));
    const refusedStructOutcome = await readCapnpOutcome("fixture.refuse", refusedStruct);
    expect(!isCallFailure(refusedStructOutcome) && !refusedStructOutcome.ok && memberOf(refusedStructOutcome.error, "_tag") === "Refused", "empty struct parameterless failure");

    const paged = await sendCapnp(signal, "fixture.pages", codec.encodeInput("fixture.pages", { count: 25, where: EVEN_FILTER }));
    expectEqual(await readCapnpOutcome("fixture.pages", paged), { ok: true, value: { items: pageItems(1, 20, isEven), nextCursor: "20" } }, "paged filter outcome");
  });

  await checks.run("mixed JSON and Cap'n Proto negotiation preserves JSON default on Accept */*", HTTP_CAPNP, async (signal) => {
    const capnpToJson = await sendCapnp(signal, "fixture.echo", codec.encodeInput("fixture.echo", { text: "capnp-to-json" }), { Accept: "application/json" });
    expectEqual(capnpToJson.status, 200, "capnp->json status");
    expectEqual(parseMediaType(capnpToJson.headers.get("Content-Type")), "application/json", "capnp->json Content-Type");
    expectEqual(await readJson(capnpToJson), { ok: true, value: { text: "capnp-to-json" } }, "capnp->json body");

    const capnpToWildcard = await sendCapnp(signal, "fixture.echo", codec.encodeInput("fixture.echo", { text: "wildcard" }), { Accept: "*/*" });
    expectEqual(capnpToWildcard.status, 200, "capnp->*/* status");
    expectEqual(parseMediaType(capnpToWildcard.headers.get("Content-Type")), "application/json", "capnp->*/* Content-Type");
    expectEqual(await readJson(capnpToWildcard), { ok: true, value: { text: "wildcard" } }, "capnp->*/* body");

    const jsonToCapnp = await sendCapnp(signal, "fixture.echo", JSON.stringify({ text: "json-to-capnp" }), { "Content-Type": "application/json", Accept: HTTP_CAPNP_MEDIA_TYPE });
    expectEqual(await readCapnpOutcome("fixture.echo", jsonToCapnp), { ok: true, value: { text: "json-to-capnp" } }, "json->capnp outcome");
  });

  await checks.run("call failures with Accept: application/capnp return AcidCatCallFailure with matching HTTP status and Retry-After", HTTP_CAPNP, async (signal) => {
    const hidden = await sendCapnp(signal, "fixture.hidden", new Uint8Array([0xff, 0x00, 0x01]));
    expectEqual((await readCapnpFailure(hidden, 404))?.kind, "unknown-capability", "404 kind");

    const unauth = await sendCapnp(signal, "fixture.guard", codec.encodeInput("fixture.guard", { kind: "unauthenticated" }));
    expectEqual((await readCapnpFailure(unauth, 401))?.kind, "unauthenticated", "401 kind");

    const forbidden = await sendCapnp(signal, "fixture.guard", codec.encodeInput("fixture.guard", { kind: "forbidden" }));
    expectEqual((await readCapnpFailure(forbidden, 403))?.kind, "forbidden", "403 kind");

    const rateLimited = await sendCapnp(signal, "fixture.guard", codec.encodeInput("fixture.guard", { kind: "rate-limited", retryAfterSeconds: 60 }));
    expectEqual(rateLimited.headers.get("retry-after"), "60", "Retry-After header");
    const rl = await readCapnpFailure(rateLimited, 429);
    expectEqual(rl?.kind, "rate-limited", "429 kind");
    expectEqual(rl?.retryAfterSeconds, 60, "retryAfterSeconds");

    const crash = await sendCapnp(signal, "fixture.crash", new Uint8Array(0));
    expectEqual((await readCapnpFailure(crash, 500))?.kind, "internal", "500 kind");

    await postJson(signal, "fixture.switch.set", { on: false });
    try {
      const unavail = await sendCapnp(signal, "fixture.toggle", new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
      expectEqual((await readCapnpFailure(unavail, 503))?.kind, "unavailable", "503 precedes malformed input");
    } finally {
      await postJson(AbortSignal.timeout(deadline), "fixture.switch.set", { on: true });
    }
  });

  await checks.run("malformed Cap'n Proto inputs, schema violations, oversized bodies, and event routes are rejected cleanly", HTTP_CAPNP, async (signal) => {
    const before = await starts(signal);

    const garbage = await sendCapnp(signal, "fixture.echo", new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
    expectEqual((await readCapnpFailure(garbage, 422))?.kind, "invalid-input", "garbage bytes -> 422");

    const validEcho = codec.encodeInput("fixture.echo", { text: "ok" });
    const trailing = new Uint8Array(validEcho.byteLength + 8);
    trailing.set(validEcho);
    const trailingRes = await sendCapnp(signal, "fixture.echo", trailing);
    expectEqual((await readCapnpFailure(trailingRes, 422))?.kind, "invalid-input", "trailing bytes -> 422");

    const nonEmptyForParameterless = await sendCapnp(signal, "fixture.refuse", validEcho);
    expectEqual((await readCapnpFailure(nonEmptyForParameterless, 422))?.kind, "invalid-input", "non-empty struct for parameterless -> 422");

    const schemaInvalid = await sendCapnp(signal, "fixture.pages", codec.encodeInput("fixture.pages", { count: 10, limit: 0 }));
    expectEqual((await readCapnpFailure(schemaInvalid, 422))?.kind, "invalid-input", "JSON Schema violation -> 422");

    expectEqual((await starts(signal)).echo, before.echo, "fixture.echo must not run on invalid binary input");

    const oversized = await sendCapnp(signal, "fixture.echo", new Uint8Array(maximumBytes + 1));
    expectEqual(oversized.status, 413, "oversized Content-Length -> 413");

    const streamedOver = await postChunked(`${base}/capabilities/fixture.echo`, maximumBytes + 1, { "Content-Type": HTTP_CAPNP_MEDIA_TYPE, Accept: HTTP_CAPNP_MEDIA_TYPE }, signal);
    expectEqual(streamedOver.status, 413, "oversized chunked -> 413");

    const eventCapnp = await fetch(`${base}/events/fixture.ticks`, {
      method: "POST",
      headers: { "Content-Type": HTTP_CAPNP_MEDIA_TYPE, Accept: HTTP_CAPNP_MEDIA_TYPE },
      body: new Uint8Array(0),
      signal,
    });
    expectEqual(eventCapnp.status, 415, "POST /events with application/capnp -> 415");
  });
}

const AVAILABILITY_AND_STATE = `${RULE}#availability-and-state`;

async function checkAvailabilityAndState(
  checks: Checks,
  base: string,
  deadline: number,
  post: (signal: AbortSignal, id: string, body: unknown, headers?: Record<string, string>) => Promise<Response>,
  kindOf: (response: Response) => Promise<unknown>,
): Promise<void> {
  await checks.run("GET /capabilities/{id}/state gives the current state of a stateful capability", AVAILABILITY_AND_STATE, async (signal) => {
    const response = await fetch(`${base}/capabilities/fixture.switch.set${HTTP_CAPABILITY_STATE_SUFFIX}`, { signal });
    expectEqual(response.status, 200, "status");
    expectEqual(await readJson(response), { on: true }, "initial state");
  });
  for (const [name, id] of [
    ["GET /capabilities/{id}/state for a capability with no state has the status 404", "fixture.echo"],
    ["GET /capabilities/{id}/state for a capability outside the target has the status 404", "fixture.hidden"],
  ] as const) {
    await checks.run(name, AVAILABILITY_AND_STATE, async (signal) => {
      const response = await fetch(`${base}/capabilities/${id}${HTTP_CAPABILITY_STATE_SUFFIX}`, { signal });
      expectEqual(response.status, 404, "status");
      expectEqual(await kindOf(response), "unknown-capability", "kind");
    });
  }
  await checks.run("GET /capabilities/stream rejects a forbidden origin with 403", AVAILABILITY_AND_STATE, async (signal) => {
    const response = await fetch(`${base}${HTTP_CAPABILITIES_STREAM_PATH}`, { headers: { Origin: FORBIDDEN_ORIGIN }, signal });
    expectEqual(response.status, 403, "status");
  });
  await checks.run("GET /capabilities/stream sends initial snapshots and live availability and state updates", AVAILABILITY_AND_STATE, async (signal) => {
    const controller = new AbortController();
    const response = await fetch(`${base}${HTTP_CAPABILITIES_STREAM_PATH}`, { signal: AbortSignal.any([signal, controller.signal]) });
    if (response.status !== 200) {
      controller.abort();
      throw new Error(`GET ${HTTP_CAPABILITIES_STREAM_PATH} must start a stream with status 200, got ${response.status}`);
    }
    expect(response.headers.get("Content-Type")?.startsWith("text/event-stream") === true, `the media type must be text/event-stream, got ${response.headers.get("Content-Type")}`);
    expectEqual(response.headers.get("Cache-Control"), "no-store", "Cache-Control");
    const reader = sseReader(response);
    const nextUpdate = async () => {
      const message = await reader.next();
      expect(message?.event === "next", `expected event: next, got ${JSON.stringify(message)}`);
      const update = parseCapabilityUpdate(parseJson(message.data));
      expect(update !== undefined, `invalid capability update: ${message.data}`);
      return update;
    };
    try {
      const first = await nextUpdate();
      expect(first.type === "availability", `first update must be availability, got ${JSON.stringify(first)}`);
      expectEqual(sorted(first.capabilities.map((entry) => entry.id)), idsOf("api"), "initial stream capability ids");
      const second = await nextUpdate();
      expectEqual(second, { type: "state", id: "fixture.switch.set", value: { on: true } }, "initial state update");

      const waitForSwitch = async (expectedOn: boolean) => {
        let sawAvailability = false;
        let sawState = false;
        while (!sawAvailability || !sawState) {
          const update = await nextUpdate();
          if (update.type === "availability") {
            const toggle = update.capabilities.find((entry) => entry.id === "fixture.toggle");
            if (toggle !== undefined && (expectedOn ? toggle.available : !toggle.available && typeof toggle.reason === "string")) {
              sawAvailability = true;
            }
          } else if (update.id === "fixture.switch.set" && isObject(update.value) && update.value.on === expectedOn) {
            sawState = true;
          }
        }
      };

      await post(signal, "fixture.switch.set", { on: false });
      await waitForSwitch(false);

      const offState = await fetch(`${base}/capabilities/fixture.switch.set${HTTP_CAPABILITY_STATE_SUFFIX}`, { signal });
      expectEqual(offState.status, 200, "state status after toggle off");
      expectEqual(await readJson(offState), { on: false }, "state body after toggle off");

      await post(signal, "fixture.switch.set", { on: true });
      await waitForSwitch(true);
    } finally {
      controller.abort();
      await post(AbortSignal.timeout(deadline), "fixture.switch.set", { on: true });
    }
  });
}

const ATTACHMENTS = `${RULE}#attachments`;

async function checkAttachments(
  checks: Checks,
  base: string,
  maximumBytes: number,
  post: (signal: AbortSignal, id: string, body: unknown, headers?: Record<string, string>) => Promise<Response>,
): Promise<void> {
  await checks.run("POST /attachments uploads binary bytes, HEAD and GET serve them, capabilities read them, and DELETE is idempotent", ATTACHMENTS, async (signal) => {
    const payload = new Uint8Array([0x00, 0x41, 0x43, 0x49, 0x44, 0xff, 0x0a]);
    const digest = createHash("sha256").update(payload).digest("hex");
    const upload = await fetch(`${base}/attachments`, {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        [ATTACHMENT_NAME_HEADER]: "frame.fits",
        [ATTACHMENT_SHA256_HEADER]: digest,
      },
      body: new Blob([payload]),
      signal,
    });
    expectEqual(upload.status, 201, "upload status");
    expectEqual(upload.headers.get("Cache-Control"), "no-store", "upload Cache-Control");
    const meta = await readJson(upload);
    const handle = memberOf(meta, "handle");
    expect(typeof handle === "string" && handle.length >= 1 && handle.length <= 128, `handle must be 1..128 chars, got ${JSON.stringify(meta)}`);
    expectEqual(memberOf(meta, "name"), "frame.fits", "name");
    expectEqual(memberOf(meta, "mediaType"), "application/octet-stream", "mediaType");
    expectEqual(memberOf(meta, "size"), payload.byteLength, "size");
    expectEqual(memberOf(meta, "sha256"), digest, "sha256");

    const head = await fetch(`${base}/attachments/${encodeURIComponent(handle)}`, { method: "HEAD", signal });
    expectEqual(head.status, 200, "HEAD status");
    expectEqual(head.headers.get("Content-Type"), "application/octet-stream", "HEAD Content-Type");
    expectEqual(head.headers.get("Content-Length"), String(payload.byteLength), "HEAD Content-Length");
    expectEqual(head.headers.get("Cache-Control"), "no-store", "HEAD Cache-Control");

    const get = await fetch(`${base}/attachments/${encodeURIComponent(handle)}`, { signal });
    expectEqual(get.status, 200, "GET status");
    const bytes = new Uint8Array(await get.arrayBuffer());
    expectEqual([...bytes], [...payload], "downloaded bytes");

    const inspected = await post(signal, "fixture.attachment.inspect", { file: handle });
    expectEqual(inspected.status, 200, "inspect status");
    expectEqual(await readJson(inspected), {
      ok: true,
      value: { name: "frame.fits", mediaType: "application/octet-stream", size: payload.byteLength, sha256: digest },
    }, "inspect body");

    const del1 = await fetch(`${base}/attachments/${encodeURIComponent(handle)}`, { method: "DELETE", signal });
    expectEqual(del1.status, 204, "first DELETE status");
    const del2 = await fetch(`${base}/attachments/${encodeURIComponent(handle)}`, { method: "DELETE", signal });
    expectEqual(del2.status, 204, "second DELETE status");
    const missing = await fetch(`${base}/attachments/${encodeURIComponent(handle)}`, { signal });
    expectEqual(missing.status, 404, "GET after DELETE status");

    const unavailable = await post(signal, "fixture.attachment.inspect", { file: handle });
    expectEqual(unavailable.status, 200, "inspect after DELETE status");
    expectEqual(await readJson(unavailable), { ok: false, error: { _tag: "AttachmentUnavailable" } }, "AttachmentUnavailable after DELETE");
  });

  await checks.run("a provider-owned attachment handle from a capability output can be downloaded and survives client DELETE", ATTACHMENTS, async (signal) => {
    const produced = await post(signal, "fixture.attachment.produce", { text: "diagnostic-output", mediaType: "text/plain" });
    expectEqual(produced.status, 200, "produce status");
    const body = await readJson(produced);
    const handle = memberOf(memberOf(body, "value"), "file");
    expect(typeof handle === "string" && handle.length >= 1, `expected output handle, got ${JSON.stringify(body)}`);

    const del = await fetch(`${base}/attachments/${encodeURIComponent(handle)}`, { method: "DELETE", signal });
    expectEqual(del.status, 204, "client DELETE status");
    const get = await fetch(`${base}/attachments/${encodeURIComponent(handle)}`, { signal });
    expectEqual(get.status, 200, "GET after client DELETE must still succeed");
    expectEqual(await get.text(), "diagnostic-output", "output attachment text");
  });

  await checks.run("POST /attachments rejects a SHA-256 mismatch with 400 and an oversized upload with 413", ATTACHMENTS, async (signal) => {
    const mismatch = await fetch(`${base}/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", [ATTACHMENT_SHA256_HEADER]: "0".repeat(64) },
      body: "abc",
      signal,
    });
    expectEqual(mismatch.status, 400, "SHA-256 mismatch status");
    const tooLarge = await fetch(`${base}/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Blob([new Uint8Array(maximumBytes + 1)]),
      signal,
    });
    expectEqual(tooLarge.status, 413, "oversized upload status");
  });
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
    ["an unauthenticated subscription has the status 401", "fixture.guarded", { kind: "unauthenticated" }, 401, "unauthenticated"],
    ["a forbidden subscription has the status 403", "fixture.guarded", { kind: "forbidden" }, 403, "forbidden"],
    ["a rate-limited subscription has the status 429", "fixture.guarded", { kind: "rate-limited" }, 429, "rate-limited"],
  ] as const) {
    await checks.run(name, EVENTS, async (signal) => {
      const { response } = await subscribe(signal, id, input);
      expectEqual(response.status, status, "status");
      const body = await readJson(response);
      expectEqual(memberOf(body, "kind"), kind, "kind");
      expect(typeof memberOf(body, "message") === "string", `the call failure must have a message, got ${JSON.stringify(body)}`);
    });
  }
  await checks.run("a rate-limited subscription with retryAfterSeconds sets Retry-After and includes retryAfterSeconds", EVENTS, async (signal) => {
    const { response } = await subscribe(signal, "fixture.guarded", { kind: "rate-limited", retryAfterSeconds: 60 });
    expectEqual(response.status, 429, "status");
    expectEqual(response.headers.get("retry-after"), "60", "Retry-After header");
    const body = await readJson(response);
    expectEqual(memberOf(body, "kind"), "rate-limited", "kind");
    expectEqual(memberOf(body, "retryAfterSeconds"), 60, "retryAfterSeconds");
  });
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
