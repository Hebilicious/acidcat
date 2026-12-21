import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { availableParallelism } from "node:os";
import { setTimeout as pause } from "node:timers/promises";

import fixtureJson from "../../../cli/conformance/acidcatgen/fixture.acidcat.json" with { type: "json" };
import { CALL_FAILURE_KINDS, isOccurrence, targetCatalog } from "@acid-cat/spec-ts";
import type { CatalogDocument, Occurrence, Outcome } from "@acid-cat/spec-ts";
import { Schema, SchemaRepresentation } from "effect";
import type { JsonSchema } from "effect";

import { isObject, memberOf } from "../json.ts";

export interface Check {
  readonly surface: string;
  readonly name: string;
  /** The part of the specification that the check tests, for example `spec/surfaces/mcp.md#tools`. */
  readonly rule: string;
  readonly passed: boolean;
  /** `true` when the check tests a recommendation (SHOULD) that the implementation does not follow. The check still passes. */
  readonly warning?: boolean | undefined;
  readonly detail?: string | undefined;
}

/** The conformance fixture: the catalog that each implementation serves. */
export const fixture: CatalogDocument = fixtureJson;

export const isOutcome = (value: unknown): value is Outcome<unknown, unknown> => {
  if (!isObject(value)) return false;
  if (value.ok === true) return "value" in value && (value.verdict === undefined || value.verdict === "negative");
  if ("verdict" in value) return false;
  if (value.ok === false) return "error" in value;
  return !("ok" in value) && CALL_FAILURE_KINDS.some((kind) => kind === value.kind) && typeof value.message === "string";
};

export const pageItems = (
  first: number,
  last: number,
  keep: (n: number) => boolean = () => true,
): readonly { readonly n: number; readonly note: string | null; readonly parity: string; readonly tags: readonly string[] }[] =>
  Array.from({ length: last - first + 1 }, (_, index) => first + index)
    .filter(keep)
    .map((n) => ({
      n,
      note: n % 4 === 0 ? "four" : null,
      parity: n % 2 === 0 ? "even" : "odd",
      tags: [...(n % 3 === 0 ? ["three"] : []), ...(n % 5 === 0 ? ["five"] : [])],
    }));

export const isEven = (n: number): boolean => n % 2 === 0;

export const isFour = (n: number): boolean => n % 4 === 0;

export const isThreeOrFive = (n: number): boolean => n % 3 === 0 || n % 5 === 0;

export const EVEN_FILTER = [{ field: "parity", op: "=", values: ["even"] }] as const;

export const NOTE_FILTER = [{ field: "note", op: "=", values: ["four"] }] as const;

export const NULL_NOTE_FILTER = [{ field: "note", op: "=", values: [null] }] as const;

export const NON_NULL_NOTE_FILTER = [{ field: "note", op: "!=", values: [null] }] as const;

export const TAGS_FILTER = [{ field: "tags", op: "=", values: ["three", "five"] }] as const;

export const WHOLE_NUMBER_CHECK = "a whole number written as a decimal, such as 2.0, is an integer, and 2.5 is not";

export const WHOLE_NUMBER_RULE = "spec/catalog.md#schemas";

/** An input with each number written as a decimal. `JSON.parse` gives the same input with integers. */
export const WHOLE_DECIMAL_PAGES = '{"count": 25.0, "limit": 1.0, "where": [{"field": "n", "op": "=", "values": [2.0, 4.0]}]}';

export const WHOLE_NUMBER_PAGE = { items: pageItems(2, 2), nextCursor: "2" } as const;

export const FRACTION_PAGES = '{"count": 25, "limit": 2.5}';

export const negativeReport = { path: "bad", passed: false, line: 1 } as const;
export const checkCases = [
  { report: { path: "good", passed: true, line: 1 }, negative: false },
  { report: negativeReport, negative: true },
  { report: { ...negativeReport, path: "ordinary" }, negative: false },
] as const;

export const idsOf = (target: string): string[] => Object.keys(targetCatalog(fixture, target).capabilities).sort();

export const eventIdsOf = (target: string): string[] => Object.keys(targetCatalog(fixture, target).events ?? {}).sort();

const payloadChecks = new Map<string, (data: unknown) => boolean>();

function agreesWithPayload(id: string, data: unknown): boolean {
  let agrees = payloadChecks.get(id);
  if (agrees === undefined) {
    const payload = fixture.events?.[id]?.payload;
    if (payload === undefined) {
      agrees = (value) => isObject(value) && Object.keys(value).length === 0;
    } else {
      const definitions: JsonSchema.Definitions = fixture.$defs ?? {};
      const schema = SchemaRepresentation.fromJsonSchemaDocument({ dialect: "draft-2020-12", schema: payload, definitions }, { patterns: "apply" });
      agrees = Schema.is(Schema.toType(schema));
    }
    payloadChecks.set(id, agrees);
  }
  return agrees(data);
}

export function expectOccurrence(value: unknown, id: string): Occurrence {
  expect(isOccurrence(value), `expected an occurrence, got ${JSON.stringify(value)}`);
  expectEqual(value.name, id, "the name of the occurrence");
  expect(agreesWithPayload(id, value.data), `the data of the occurrence must agree with the payload schema of ${id}, got ${JSON.stringify(value.data)}`);
  return value;
}

export const DEADLINE = 30_000;

/** A signal that aborts when `signal` aborts, or when `stop`, the signal that stops conform, aborts. */
export const orStop = (signal: AbortSignal, stop: AbortSignal | undefined): AbortSignal => (stop === undefined ? signal : AbortSignal.any([signal, stop]));

type Body = (signal: AbortSignal) => Promise<void> | void;

export type Define = (name: string, rule: string, body: Body) => void;

export class Checks {
  readonly results: Check[] = [];
  readonly surface: string;
  readonly deadline: number;
  /** When it aborts, each check that runs stops as at its deadline, and no other check starts. */
  readonly signal: AbortSignal | undefined;

  constructor(surface: string, deadline: number, signal?: AbortSignal) {
    this.surface = surface;
    this.deadline = deadline;
    this.signal = signal;
  }

  async run(name: string, rule: string, body: Body): Promise<void> {
    this.results.push(this.#result(name, rule, await this.#settle(body)));
  }

  /**
   * Run a check of several runs, such as the runs of a property. Each run has the deadline, so the number of runs that
   * fit in the check does not depend on the speed of the computer.
   */
  async runEach(name: string, rule: string, body: (each: (run: Body) => Promise<void>) => Promise<void>): Promise<void> {
    let late = false;
    const each = async (run: Body) => {
      const failure = await this.#settle(run);
      if (failure === undefined) return;
      late ||= failure.startsWith("did not settle");
      throw new Error(failure);
    };
    let failure: string | undefined;
    try {
      await body(each);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failure = late && !message.startsWith("did not settle") ? `did not settle within ${this.deadline} ms: ${message}` : message;
    }
    this.results.push(this.#result(name, rule, failure));
  }

  async concurrently(define: (check: Define) => void): Promise<void> {
    const defined: { readonly name: string; readonly rule: string; readonly body: Body }[] = [];
    define((name, rule, body) => defined.push({ name, rule, body }));
    const queue = defined.entries();
    const settled: (readonly [number, Check])[] = [];
    const worker = async () => {
      for (const [index, { name, rule, body }] of queue) settled.push([index, this.#result(name, rule, await this.#settle(body))]);
    };
    await Promise.all(Array.from({ length: availableParallelism() }, worker));
    this.results.push(...settled.sort(([a], [b]) => a - b).map(([, check]) => check));
  }

  #result(name: string, rule: string, failure: string | undefined): Check {
    return failure === undefined ? { surface: this.surface, name, rule, passed: true } : { surface: this.surface, name, rule, passed: false, detail: failure };
  }

  async should(name: string, rule: string, body: Body): Promise<void> {
    const failure = await this.#settle(body);
    this.results.push(failure === undefined ? { surface: this.surface, name, rule, passed: true } : { surface: this.surface, name, rule, passed: true, warning: true, detail: failure });
  }

  #stopped(): boolean {
    return this.signal?.aborted === true;
  }

  async #settle(body: Body): Promise<string | undefined> {
    if (this.#stopped()) return "conform stopped before the check";
    const controller = new AbortController();
    const stop = () => controller.abort();
    const timer = setTimeout(stop, this.deadline);
    this.signal?.addEventListener("abort", stop, { once: true });
    try {
      await body(controller.signal);
      return undefined;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (this.#stopped()) return `conform stopped during the check: ${message}`;
      return controller.signal.aborted ? `did not settle within ${this.deadline} ms: ${message}` : message;
    } finally {
      clearTimeout(timer);
      this.signal?.removeEventListener("abort", stop);
      controller.abort();
    }
  }
}

export async function until<T, Done extends T>(what: string, read: () => Promise<T>, done: (value: T) => value is Done, signal: AbortSignal): Promise<Done>;
export async function until<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean, signal: AbortSignal): Promise<T>;
export async function until<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean, signal: AbortSignal): Promise<T> {
  let last: T | undefined;
  try {
    for (;;) {
      last = await read();
      if (done(last)) return last;
      await pause(10, undefined, { signal });
    }
  } catch (error) {
    throw signal.aborted ? new Error(`waiting until ${what}; the last value was ${JSON.stringify(last)}`) : error;
  }
}

export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  const aborted = new Promise<never>((_, reject) => {
    signal.throwIfAborted();
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  return Promise.race([promise, aborted]);
}

export function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export interface AnnotatedTool {
  readonly name: string;
  readonly annotations?:
    | {
        readonly readOnlyHint?: unknown;
        readonly destructiveHint?: unknown;
        readonly idempotentHint?: unknown;
      }
    | undefined;
}

export function expectToolHints(
  tools: readonly AnnotatedTool[],
  target: string,
  options?: { readonly requireWriteHints?: boolean; readonly toolName?: (id: string) => string },
): void {
  const requireWriteHints = options?.requireWriteHints ?? true;
  const nameOf = options?.toolName ?? ((id: string) => id);
  for (const id of idsOf(target)) {
    const expectedName = nameOf(id);
    const tool = tools.find((entry) => entry.name === expectedName);
    expect(tool !== undefined, `missing tool ${expectedName}`);
    const capability = fixture.capabilities[id];
    expect(capability !== undefined, `the fixture has no capability ${id}`);
    const hints = tool.annotations;
    if (capability.readOnly === true) {
      expect(hints?.readOnlyHint === true, `${id} must have readOnlyHint: true`);
    } else {
      expect(hints?.readOnlyHint === undefined || hints.readOnlyHint === false, `${id} must not have readOnlyHint: true`);
    }
    if (capability.destructive !== undefined) {
      if (requireWriteHints || hints?.destructiveHint !== undefined) {
        expect(hints?.destructiveHint === capability.destructive, `${id} must have destructiveHint: ${String(capability.destructive)}`);
      }
    } else if (capability.readOnly !== true) {
      expect(hints?.destructiveHint === undefined || hints.destructiveHint === true, `${id} has no destructive member, so it must have no destructiveHint or the default true`);
    }
    if (capability.idempotent !== undefined) {
      if (requireWriteHints || hints?.idempotentHint !== undefined) {
        expect(hints?.idempotentHint === capability.idempotent, `${id} must have idempotentHint: ${String(capability.idempotent)}`);
      }
    } else if (capability.readOnly !== true) {
      expect(hints?.idempotentHint === undefined || hints.idempotentHint === false, `${id} has no idempotent member, so it must have no idempotentHint or the default false`);
    }
  }
}

function normalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeJson);
  if (isObject(value)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalizeJson(value[key])]));
  }
  return value;
}

export function expectEqual(actual: unknown, expected: unknown, what: string): void {
  const a = JSON.stringify(normalizeJson(actual));
  const b = JSON.stringify(normalizeJson(expected));
  if (a !== b) throw new Error(`${what}: expected ${b}, got ${a}`);
}

export const sorted = (values: Iterable<string>): string[] => [...values].sort();

export const FORBIDDEN_ORIGIN = "https://not-allowed.acid-cat.invalid";

export interface StartsCounts {
  readonly echo: number;
  readonly ticks: number;
}

export function startsOf(value: unknown): StartsCounts {
  const echo = memberOf(value, "echo");
  const ticks = memberOf(value, "ticks");
  expect(
    typeof echo === "number" && Number.isSafeInteger(echo) && typeof ticks === "number" && Number.isSafeInteger(ticks),
    `fixture.starts must give integer echo and ticks counts, got ${JSON.stringify(value)}`,
  );
  return { echo, ticks };
}

export interface ChunkedResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly text: string;
}

const CHUNK_SIZE = 65_536;

export function postChunked(
  targetUrl: string,
  byteLength: number,
  headers: Readonly<Record<string, string>>,
  signal: AbortSignal,
): Promise<ChunkedResponse> {
  const parsed = new URL(targetUrl);
  const send = parsed.protocol === "https:" ? httpsRequest : httpRequest;
  return abortable(
    new Promise<ChunkedResponse>((resolve, reject) => {
      let responded = false;
      let stopped = false;
      const req = send(
        parsed,
        { method: "POST", headers: { "Content-Type": "application/json", "Transfer-Encoding": "chunked", ...headers } },
        (res) => {
          responded = true;
          stopped = true;
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            const responseHeaders = new Headers();
            for (let index = 0; index + 1 < res.rawHeaders.length; index += 2) {
              responseHeaders.append(res.rawHeaders[index] ?? "", res.rawHeaders[index + 1] ?? "");
            }
            resolve({ status: res.statusCode ?? 0, headers: responseHeaders, text: Buffer.concat(chunks).toString("utf8") });
          });
          res.on("error", reject);
        },
      );
      const onAbort = () => {
        stopped = true;
        req.destroy();
      };
      signal.addEventListener("abort", onAbort, { once: true });
      req.on("error", (error) => {
        stopped = true;
        if (!responded) reject(error);
      });
      req.on("close", () => signal.removeEventListener("abort", onAbort));

      const block = Buffer.alloc(CHUNK_SIZE, 0x20);
      let remaining = byteLength;
      const writeNext = () => {
        while (!stopped && remaining > 0) {
          const piece = remaining >= CHUNK_SIZE ? block : block.subarray(0, remaining);
          remaining -= piece.byteLength;
          if (!req.write(piece)) {
            req.once("drain", writeNext);
            return;
          }
        }
        if (!stopped) req.end();
      };
      writeNext();
    }),
    signal,
  );
}
