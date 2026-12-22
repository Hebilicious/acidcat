import { checkReport } from "../../../test-support/check-report.ts";
import { formatReport, formatViews } from "../../../test-support/format.ts";
import { z } from "zod";

import { AVAILABLE, callFailure, capabilitiesFor, defineApp, defineCapability, eventsFor, fail, forwardCapability, forwardEvent, ok, refuse, unavailable, whereMatches } from "../src/index.ts";
import type { App, Availability, Observable, Provider, Refusal } from "../src/index.ts";

export class Switch implements Observable<Availability> {
  #on = true;
  readonly #listeners = new Set<(value: Availability) => void>();
  readonly #stateListeners = new Set<(value: { readonly on: boolean }) => void>();

  readonly state: Observable<{ readonly on: boolean }> = {
    getSnapshot: () => ({ on: this.#on }),
    subscribe: (listener) => {
      this.#stateListeners.add(listener);
      return { unsubscribe: () => this.#stateListeners.delete(listener) };
    },
  };

  set(on: boolean) {
    this.#on = on;
    this.#listeners.forEach((listener) => listener(this.getSnapshot()));
    this.#stateListeners.forEach((listener) => listener({ on: this.#on }));
  }

  getSnapshot(): Availability {
    return this.#on ? AVAILABLE : unavailable("The switch is off.");
  }

  subscribe(listener: (value: Availability) => void) {
    this.#listeners.add(listener);
    return { unsubscribe: () => this.#listeners.delete(listener) };
  }

  get subscribers(): number {
    return this.#listeners.size;
  }
}

export interface Marker {
  readonly write: (path: string) => Promise<void>;
  readonly remove: (path: string) => Promise<void>;
}

export class Holds {
  readonly #holding = new Set<{ readonly key: string; readonly stop: () => void }>();
  readonly #marker: Marker | undefined;

  constructor(marker?: Marker) {
    this.#marker = marker;
  }

  async hold(key: string, marker: string | undefined, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    const { promise: stopped, resolve } = Promise.withResolvers<void>();
    const entry = {
      key,
      stop: () => {
        this.#holding.delete(entry);
        resolve();
      },
    };
    this.#holding.add(entry);
    signal.addEventListener("abort", entry.stop, { once: true });
    // A promise alone does not keep a Node.js process running. The timer keeps the command line running while the call holds.
    const running = setInterval(() => undefined, 2 ** 30);
    try {
      if (marker !== undefined) await this.#marker?.write(marker);
      await stopped;
    } finally {
      clearInterval(running);
      signal.removeEventListener("abort", entry.stop);
      if (marker !== undefined) await this.#marker?.remove(marker);
    }
  }

  held(): string[] {
    return [...this.#holding].map((entry) => entry.key);
  }

  release(key: string): void {
    for (const entry of this.#holding) if (entry.key === key) entry.stop();
  }
}

export class HoldsThatIgnoreCancellation extends Holds {
  readonly #marker: Marker | undefined;

  constructor(marker?: Marker) {
    super(marker);
    this.#marker = marker;
  }

  override hold(key: string, marker: string | undefined, signal: AbortSignal): Promise<void> {
    if (marker !== undefined) signal.addEventListener("abort", () => void this.#marker?.write(`${marker}.cancelled`), { once: true });
    return super.hold(key, marker, new AbortController().signal);
  }
}

export class Watchers {
  readonly #watching = new Set<{ readonly key: string; readonly push: (value: string) => void }>();
  readonly #marker: Marker | undefined;
  readonly #keepAlive: boolean;

  constructor(marker?: Marker, { keepAlive = true }: { readonly keepAlive?: boolean } = {}) {
    this.#marker = marker;
    this.#keepAlive = keepAlive;
  }

  watch(key: string, signal: AbortSignal): AsyncIterable<string> {
    const queue: string[] = [];
    let wake = () => {};
    const entry = {
      key,
      push: (value: string) => {
        queue.push(value);
        wake();
      },
    };
    // A promise alone does not keep a Node.js process running. The timer keeps the command line running while the watch is active.
    const running = setInterval(() => undefined, 2 ** 30);
    if (!this.#keepAlive) running.unref();
    const stop = () => {
      this.#watching.delete(entry);
      clearInterval(running);
      signal.removeEventListener("abort", stop);
      wake();
    };
    this.#watching.add(entry);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    const iterator: AsyncIterator<string, undefined> = {
      next: async () => {
        for (;;) {
          if (!this.#watching.has(entry)) return { done: true, value: undefined };
          const value = queue.shift();
          if (value !== undefined) return { done: false, value };
          await new Promise<void>((resolve) => (wake = resolve));
        }
      },
      return: async () => {
        stop();
        return { done: true, value: undefined };
      },
    };
    return { [Symbol.asyncIterator]: () => iterator };
  }

  async mark(path: string, _signal: AbortSignal): Promise<void> {
    await this.#marker?.write(path);
  }

  async unmark(path: string): Promise<void> {
    await this.#marker?.remove(path);
  }

  watching(): string[] {
    return [...this.#watching].map((entry) => entry.key);
  }

  signal(key: string, value: string): number {
    const watches = [...this.#watching].filter((entry) => entry.key === key);
    for (const entry of watches) entry.push(value);
    return watches.length;
  }
}

export class WatchersThatIgnoreCancellation extends Watchers {
  constructor(marker?: Marker, { keepAlive = false }: { readonly keepAlive?: boolean } = {}) {
    super(marker, { keepAlive });
  }

  override watch(key: string): AsyncIterable<string> {
    const values = super.watch(key, new AbortController().signal)[Symbol.asyncIterator]();
    // A `for await` loop that ends calls `return` on its iterator. This iterator has none, so the watch does not stop.
    return { [Symbol.asyncIterator]: () => ({ next: () => values.next() }) };
  }

  override async mark(path: string, signal: AbortSignal): Promise<void> {
    signal.addEventListener("abort", () => void super.mark(`${path}.cancelled`, signal), { once: true });
    await super.mark(path, signal);
  }
}

export class Starts {
  echo = 0;
  ticks = 0;
}

export interface ContextCounts {
  acquired: number;
  released: number;
}

export interface Context {
  readonly switch: Switch;
  readonly holds: Holds;
  readonly watchers: Watchers;
  readonly starts: Starts;
}

export interface RequestContext {
  readonly caller: string;
  readonly contextCounts: ContextCounts;
}

export const toJsonSchema = (schema: unknown) => {
  if (!(schema instanceof z.ZodType)) throw new TypeError("The fixtures give only Zod schemas.");
  return z.toJSONSchema(schema, { target: "draft-2020-12" });
};

export const readJson = async <S extends z.ZodType>(response: Response, schema: S): Promise<z.output<S>> => schema.parse(await response.json());

const Text = z.object({ text: z.string() });
const Refused = z.object({ _tag: z.literal("Refused"), reason: z.string() });
const Reading = z.object({ text: z.string().meta({ contentMediaType: "text/plain" }), data: z.record(z.string(), z.unknown()).optional() });
const Key = z.object({ key: z.string() });
const Hold = z.object({ key: z.string(), marker: z.string().optional() });
const Keys = z.object({ keys: z.array(z.string()) });
const Tick = z.object({ n: z.number().int() });
const Watched = z.object({ key: z.string(), value: z.string() });
const Flags = z.object({
  mode: z.enum(["fast", "slow"]),
  count: z.number().int().meta({ description: "Number of items.", default: 1048576 }).optional(),
  ratio: z.number().optional(),
  label: z.string().meta({ description: "Display label." }).optional(),
  verbose: z.boolean().meta({ default: false }).optional(),
  extra: z.record(z.string(), z.unknown()).optional(),
  steps: z.array(z.number().int()).meta({ description: "Step numbers.", default: [] }).optional(),
  tags: z.array(z.string()).optional(),
});
const Flagsets = z.object({
  label: z.string().meta({ description: "Display label." }).optional(),
  note: z.string().meta({ contentMediaType: "text/plain", description: "Plain-text note." }).optional(),
  endpoint: z.object({
    address: z.string().meta({ description: "Target endpoint address." }),
    mode: z.enum(["direct", "gate"]).meta({ description: "Connection mode.", default: "direct" }).optional(),
  }).meta({ title: "Endpoint" }),
  webhook: z.object({
    cert: z.string().meta({ contentMediaType: "text/plain", description: "Client certificate path." }),
    key: z.string().meta({ description: "Client key path." }),
    minTtlMs: z.number().int().meta({ description: "Minimum lease duration in milliseconds." }).optional(),
    tags: z.array(z.string()).meta({ description: "Webhook tags." }).optional(),
  }).optional(),
});
const Tag = z.enum(["three", "five"]);
const Numbered = z.object({ n: z.number().int().min(1).max(100), note: z.string().nullable(), parity: z.enum(["even", "odd"]), tags: z.array(Tag) });
const filter = <const Field extends string>(field: Field, values: z.ZodType) => z.strictObject({ field: z.literal(field), op: z.enum(["=", "!="]), values: z.array(values).min(1) });
const Pages = z.object({
  count: z.number().int().min(0).max(100).meta({ "x-mcp-header": "Count" }),
  limit: z.number().int().min(1).max(10).optional(),
  cursor: z.string().optional(),
  where: z
    .array(z.union([filter("n", Numbered.shape.n), filter("note", Numbered.shape.note), filter("parity", Numbered.shape.parity), filter("tags", Tag)]))
    .meta({ description: "Each filter keeps the items whose field is or contains one of the values (op =), or none of the values (op !=)." })
    .optional(),
});
const Page = z.object({ items: z.array(Numbered).max(10), nextCursor: z.string().nullable() });
const StartsOutput = z.object({ echo: z.number().int(), ticks: z.number().int() });
const Repeat = z.object({ items: z.array(z.string()) });
const ContextOutput = z.object({ caller: z.string(), target: z.string(), acquired: z.number().int(), released: z.number().int() });
const ContextPayload = z.object({ caller: z.string(), target: z.string() });
const Note = z.object({ text: z.string(), loud: z.boolean().optional() }).meta({ id: "Note" });
const AttachmentHandle = z.string().min(1).max(128).meta({ format: "acidcat-attachment" });
const AttachmentInspectInput = z.object({ file: AttachmentHandle, keep: z.boolean().optional() });
const AttachmentInspectOutput = z.object({ name: z.string(), mediaType: z.string(), size: z.number().int().min(0), sha256: z.string() });
const AttachmentUnavailable = z.object({ _tag: z.literal("AttachmentUnavailable") });
const AttachmentProduceInput = z.object({ text: z.string(), mediaType: z.string().optional() });
const AttachmentProduceOutput = z.object({ file: AttachmentHandle });

const everywhere = ["app", "mcp", "cli", "api"];
const genericTargets = ["cli-renamed", "cli-hidden", "cli-bare"];
const capability = capabilitiesFor<Context>();
const event = eventsFor<Context>();

const after = (cursor: string | undefined): number => {
  const position = Number(cursor);
  return Number.isInteger(position) && position >= 0 ? position + 1 : 1;
};

const page = ({ count, limit = 10, cursor, where }: z.output<typeof Pages>): z.output<typeof Page> => {
  const first = after(cursor);
  const matching = Array.from({ length: Math.max(0, count - first + 1) }, (_, index) => first + index)
    .map((n) => ({
      n,
      note: n % 4 === 0 ? "four" : null,
      parity: n % 2 === 0 ? ("even" as const) : ("odd" as const),
      tags: [...(n % 3 === 0 ? (["three"] as const) : []), ...(n % 5 === 0 ? (["five"] as const) : [])],
    }))
    .filter((item) => whereMatches(where, item));
  const items = matching.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: matching.length > limit && last !== undefined ? String(last.n) : null };
};

export const fixture = defineApp<Context>({
  title: "AcidCat conformance fixture",
  description: "One capability or event for each behavior that acid-cat conform tests.",
  targets: {
    app: { surfaces: ["typescript", "webmcp"] },
    mcp: { surfaces: ["mcp"], options: { mcp: { skills: ["fixture-guide"] } } },
    "mcp-other": { surfaces: ["mcp"], options: { mcp: { skills: ["fixture-other"] } } },
    "cli-renamed": { surfaces: ["cli"], cli: { generic: { callCapability: "call", listCatalog: "ls", watchEvent: "follow" } } },
    "cli-hidden": { surfaces: ["cli"], options: { cli: { aliases: { ticks: { event: "fixture.ticks" } }, generic: { watchEvent: false, help: false } } } },
    "cli-bare": {
      surfaces: ["cli"],
      options: { cli: { aliases: { raw: { capability: "fixture.raw" }, ticks: { event: "fixture.ticks" } }, generic: false } },
    },
    cli: {
      surfaces: ["cli"],
      options: {
        cli: {
          flagCase: "any",
          preferredViews: { "fixture.format": ["source", "quoted"] },
          aliases: {
            check: { capability: "fixture.check", arguments: ["path"] },
            format: { capability: "fixture.format", arguments: ["text"] },
            say: { capability: "fixture.echo" },
            "--hello": { capability: "fixture.echo", input: { text: "hello" } },
            quick: { capability: "fixture.flags", input: { mode: "fast" } },
            fixture: { capability: "fixture.flags", input: { mode: "slow" } },
            raw: { capability: "fixture.raw" },
            release: { capability: "fixture.release" },
            "held-keys": { capability: "fixture.held" },
            "fixed-note": { capability: "fixture.note", input: { text: "fixed" } },
            ticks: { event: "fixture.ticks", input: { count: 2 } },
            "broken-ticks": { event: "fixture.broken" },
            echoes: { event: "fixture.echoes" },
            notes: { capability: "fixture.raw" },
            "notes add": { capability: "fixture.note" },
            "notes loud": { capability: "fixture.note", input: { loud: true } },
            "shout hello": { capability: "fixture.echo", input: { text: "HELLO" } },
            pick: { capability: "fixture.flags", arguments: ["mode", "label"] },
            steps: { capability: "fixture.flags", input: { mode: "fast" }, arguments: ["steps"] },
            "review": { capability: "fixture.flags", input: { mode: "fast" }, arguments: ["label"] },
            "review record": { capability: "fixture.echo", arguments: ["text"] },
            "fmt": { capability: "fixture.repeat", arguments: ["items"] },
            "ticks-to": { event: "fixture.ticks", arguments: ["count"] },
            page: { capability: "fixture.document", arguments: ["text"] },
            read: { capability: "fixture.read", arguments: ["text"] },
            pages: { capability: "fixture.pages" },
            list: { capability: "fixture.pages" },
            flagsets: { capability: "fixture.flagsets" },
            "flagsets-fixed": { capability: "fixture.flagsets", input: { label: "fixed", note: "fixed", endpoint: { address: "tcp://fixed" } } },
          },
          flagSets: {
            "fixture.flagsets": {
              endpoint: { primary: "address" },
              webhook: {},
            },
          },
          default: "quick",
        },
      },
    },
    api: { surfaces: ["http", "capnp"] },
  },
  capabilities: [
    defineCapability({
      id: "fixture.check",
      description: "Check a file and report the line of the finding.",
      audience: everywhere,
      inputPropertyAudience: { strict: ["cli"] },
      views: { line: { select: "/line", contentMediaType: "application/json" } },
      input: z.object({ path: z.string(), strict: z.boolean().optional() }),
      output: z.object({ passed: z.boolean(), path: z.string(), line: z.number().int().min(1) }),
      run: (input) => {
        const result = checkReport(input);
        return result.negative ? ok(result.report, { verdict: "negative" }) : ok(result.report);
      },
    }),
    capability({
      id: "fixture.echo",
      description: "Return the input text.",
      audience: everywhere,
      readOnly: true,
      input: Text,
      output: Text,
      run: (input, { context }) => {
        context.starts.echo += 1;
        return ok(input);
      },
    }),
    defineCapability({
      id: "fixture.refuse",
      description: "Always return the failure Refused.",
      audience: everywhere,
      failures: { Refused },
      run: () => fail({ _tag: "Refused", reason: "No." }),
    }),
    defineCapability({
      id: "fixture.crash",
      description: "Always fail with a defect.",
      audience: everywhere,
      run: () => {
        throw new Error("secret internal detail");
      },
    }),
    defineCapability({
      id: "fixture.guard",
      description: "End with the requested call failure kind: unauthenticated, forbidden or rate-limited.",
      audience: everywhere,
      input: z.object({ kind: z.enum(["unauthenticated", "forbidden", "rate-limited"]), retryAfterSeconds: z.number().int().min(0).optional() }),
      run: ({ kind, retryAfterSeconds }) => callFailure(kind, `Guard rejected with ${kind}.`, retryAfterSeconds === undefined ? undefined : { retryAfterSeconds }),
    }),
    capability({
      id: "fixture.hold",
      description:
        "Hold until fixture.release releases the key, then return the key. While the call holds, fixture.held gives the key. With a marker, the call writes a file at that path when it starts to hold, and deletes the file when it ends.",
      audience: everywhere,
      input: Hold,
      output: Key,
      run: async ({ key, marker }, { signal, context }) => {
        await context.holds.hold(key, marker, signal);
        return ok({ key });
      },
    }),
    capability({
      id: "fixture.finish",
      description: "Hold until cancelled or fixture.release releases the key, then return the key cleanly.",
      audience: ["api"],
      finishAfterCancel: true,
      input: Key,
      output: Key,
      run: async ({ key }, { signal, context }) => {
        await context.holds.hold(key, undefined, signal);
        return ok({ key });
      },
    }),
    capability({
      id: "fixture.held",
      description: "Return the keys of the calls to fixture.hold that hold now.",
      audience: everywhere,
      readOnly: true,
      output: Keys,
      run: (_, { context }) => ok({ keys: context.holds.held() }),
    }),
    capability({
      id: "fixture.release",
      description: "Release the calls to fixture.hold that hold the key.",
      audience: everywhere,
      input: Key,
      run: ({ key }, { context }) => {
        context.holds.release(key);
        return ok(null);
      },
    }),
    defineCapability({
      id: "fixture.hidden",
      description: "Only the app target can use this capability.",
      audience: ["app"],
      run: () => ok(null),
    }),
    capability({
      id: "fixture.toggle",
      description: "Available only while the switch is on.",
      audience: everywhere,
      input: z.object({}),
      availability: (context) => context.switch,
      run: () => ok(null),
    }),
    capability({
      id: "fixture.switch.set",
      description: "Turn the switch on or off. The switch controls the availability of fixture.toggle.",
      audience: everywhere,
      destructive: true,
      idempotent: true,
      input: z.object({ on: z.boolean().meta({ "x-mcp-header": "On" }) }),
      state: { schema: z.object({ on: z.boolean() }), source: (context) => context.switch.state },
      run: ({ on }, { context }) => {
        context.switch.set(on);
        return ok(null);
      },
    }),
    defineCapability({
      id: "fixture.flags",
      description: "Return the input. The input has one property for each kind of command-line flag.",
      audience: ["cli"],
      input: Flags,
      output: Flags,
      run: (input) => ok(input),
    }),
    defineCapability({
      id: "fixture.flagsets",
      description: "Return the input. The endpoint and webhook properties are command-line flag sets.",
      audience: ["cli"],
      input: Flagsets,
      output: Flagsets,
      run: (input) => ok(input),
    }),
    defineCapability({
      id: "fixture.note",
      description: "Return the input. The input schema is a $ref with a description beside it.",
      audience: ["cli", "mcp"],
      inputPropertyAudience: { loud: ["cli"] },
      input: Note.describe("The note."),
      output: Note,
      run: (input) => ok(input),
    }),
    defineCapability({
      id: "fixture.raw",
      description: "Return the input. The input schema has no top-level properties member.",
      audience: ["cli", ...genericTargets],
      input: z.record(z.string(), z.unknown()),
      output: z.record(z.string(), z.unknown()),
      run: (input) => ok(input),
    }),
    defineCapability({
      id: "fixture.format",
      description: "Replace tabs with two spaces in source text.",
      audience: ["cli", "mcp", "api"],
      input: z.object({ text: Reading.shape.text, path: z.string().optional(), check: z.boolean().optional() }),
      output: z.object({ changed: z.array(z.string()), text: z.string().optional() }),
      views: formatViews,
      failures: { Refused },
      run: (input) => input.path === "refuse" ? fail({ _tag: "Refused", reason: "Refused." }) : ok(formatReport(input)),
    }),
    defineCapability({
      id: "fixture.document",
      description: "Return the input text as a plain-text document.",
      audience: ["cli"],
      readOnly: true,
      input: Text,
      output: z.string().meta({ contentMediaType: "text/plain" }),
      run: ({ text }) => ok(text),
    }),
    defineCapability({
      id: "fixture.read",
      description: "Return the input. The text is a plain-text document.",
      audience: ["cli"],
      readOnly: true,
      input: Reading,
      output: Reading,
      run: (input) => ok(input),
    }),
    defineCapability({
      id: "fixture.pages",
      description: "Return the page of the items n = 1 to count that match where, after the cursor. A page has limit items, 10 by default. Its nextCursor is String(n) of its last item, or null on the last page.",
      audience: ["mcp", "cli", "api"],
      readOnly: true,
      input: Pages,
      output: Page,
      run: (input) => ok(page(input)),
    }),
    capability({
      id: "fixture.signal",
      description: "Give an occurrence of fixture.watch to each subscription that watches the key. Return the number of these subscriptions.",
      audience: everywhere,
      destructive: false,
      idempotent: false,
      input: Watched,
      output: z.object({ delivered: z.number().int() }),
      run: ({ key, value }, { context }) => ok({ delivered: context.watchers.signal(key, value) }),
    }),
    capability({
      id: "fixture.watching",
      description: "Return the keys of the subscriptions to fixture.watch that are active now.",
      audience: everywhere,
      readOnly: true,
      output: Keys,
      run: (_, { context }) => ok({ keys: context.watchers.watching() }),
    }),
    capability({
      id: "fixture.attachment.inspect",
      description: "Read an attachment and return its metadata and SHA-256 digest.",
      audience: everywhere,
      readOnly: true,
      input: AttachmentInspectInput,
      output: AttachmentInspectOutput,
      failures: { AttachmentUnavailable },
      run: async ({ file, keep }, { attachments, signal }) => {
        const attachment = await attachments.get(file, { signal });
        if (attachment === undefined) return fail({ _tag: "AttachmentUnavailable" });
        const bytes = new Uint8Array(await new Response(attachment.body).arrayBuffer());
        if (keep === true) await attachments.keep(file);
        return ok({ name: attachment.name, mediaType: attachment.mediaType, size: bytes.byteLength, sha256: attachment.sha256 ?? "" });
      },
    }),
    capability({
      id: "fixture.attachment.produce",
      description: "Store text as a retained attachment and return its handle.",
      audience: everywhere,
      input: AttachmentProduceInput,
      output: AttachmentProduceOutput,
      run: async ({ text, mediaType }, { attachments, signal }) => {
        const meta = await attachments.put({
          name: "output.txt",
          mediaType: mediaType ?? "text/plain",
          body: new TextEncoder().encode(text),
          signal,
        });
        return ok({ file: meta.handle });
      },
    }),
    capability({
      id: "fixture.starts",
      description: "Return how many times fixture.echo and fixture.ticks have started.",
      audience: everywhere,
      readOnly: true,
      output: StartsOutput,
      run: (_, { context }) => ok({ echo: context.starts.echo, ticks: context.starts.ticks }),
    }),
    defineCapability({
      id: "fixture.repeat",
      description: "Return the input. The items property is a required repeated flag.",
      audience: ["cli"],
      input: Repeat,
      output: Repeat,
      run: (input) => ok(input),
    }),
  ],
  events: [
    event({
      id: "fixture.ticks",
      description: "Give the occurrences n = 1 to count, with the eventId and the cursor String(n), then end. With a cursor c, start at c + 1. With a gap g, the occurrence n = g has truncated: true, as if the source skipped occurrences before it. The key changes nothing: it gives the subscriptions of each test their own input.",
      audience: [...everywhere, ...genericTargets],
      input: z.object({
        count: z.number().int().min(0).max(100),
        gap: z.number().int().min(1).max(100).optional(),
        key: z.string().meta({ "x-mcp-header": "Key" }).optional(),
      }),
      payload: Tick,
      subscribe({ count, gap }, { context, cursor }) {
        context.starts.ticks += 1;
        return (async function* () {
          for (let n = after(cursor); n <= count; n += 1) {
            const tick = { data: { n }, eventId: String(n), cursor: String(n) };
            yield n === gap ? { ...tick, truncated: true } : tick;
          }
        })();
      },
    }),
    event({
      id: "fixture.watch",
      description: "Give an occurrence each time that fixture.signal gets the key. Never end. With a marker, write a file at that path when the subscription starts, and delete the file when it ends.",
      audience: everywhere,
      input: z.object({ key: z.string(), marker: z.string().optional() }),
      payload: Watched,
      async *subscribe({ key, marker }, { context, signal }) {
        const values = context.watchers.watch(key, signal);
        if (marker !== undefined) await context.watchers.mark(marker, signal);
        try {
          for await (const value of values) yield { data: { key, value } };
        } finally {
          if (marker !== undefined) await context.watchers.unmark(marker);
        }
      },
    }),
    event({
      id: "fixture.broken",
      description: "Give the occurrence n = 1, then fail with a defect.",
      audience: everywhere,
      payload: Tick,
      async *subscribe() {
        yield { data: { n: 1 } };
        throw new Error("secret internal detail");
      },
    }),
    event({
      id: "fixture.guarded",
      description: "Refuse to start with the requested call failure kind: unauthenticated, forbidden or rate-limited.",
      audience: everywhere,
      input: z.object({ kind: z.enum(["unauthenticated", "forbidden", "rate-limited"]), retryAfterSeconds: z.number().int().min(0).optional() }),
      subscribe: ({ kind, retryAfterSeconds }) => callFailure(kind, `Guard rejected event with ${kind}.`, retryAfterSeconds === undefined ? undefined : { retryAfterSeconds }),
    }),
    event({
      id: "fixture.echoes",
      description: "Give one occurrence whose data is the input, then end.",
      audience: ["cli"],
      input: z.record(z.string(), z.unknown()),
      payload: z.record(z.string(), z.unknown()),
      async *subscribe(input) {
        yield { data: input };
      },
    }),
    event({
      id: "fixture.secret",
      description: "Only the app target can follow this event. It never gives an occurrence.",
      audience: ["app"],
      subscribe: (_, { signal }) => ({
        [Symbol.asyncIterator]: () => ({
          next: () =>
            new Promise<IteratorResult<never, undefined>>((resolve) => {
              const end = () => resolve({ done: true, value: undefined });
              if (signal.aborted) end();
              else signal.addEventListener("abort", end, { once: true });
            }),
        }),
      }),
    }),
  ],
});

const contextCapability = capabilitiesFor<RequestContext>();
const contextEvent = eventsFor<RequestContext>();

export const contextFixture: App<RequestContext> = defineApp<RequestContext>({
  title: "AcidCat per-request context fixture",
  scopes: ["context:read", "unused"],
  resolveScopes: { "context:read": () => undefined, unused: () => undefined },
  targets: {
    mcp: { surfaces: ["mcp"] },
    api: { surfaces: ["http", "capnp"] },
  },
  capabilities: [
    contextCapability({
      id: "fixture.context",
      access: { all: ["public", "context:read"] },
      description: "Return the caller, target, and per-request context counts.",
      audience: ["mcp", "api"],
      readOnly: true,
      output: ContextOutput,
      run: (_input, { context, target }) =>
        ok({
          caller: context.caller,
          target,
          acquired: context.contextCounts.acquired,
          released: context.contextCounts.released,
        }),
    }),
  ],
  events: [
    contextEvent({
      id: "fixture.context.stream",
      access: "public",
      description: "Give one occurrence with the caller and the target of the subscription, then end.",
      audience: ["mcp", "api"],
      payload: ContextPayload,
      async *subscribe(_input, { context, target }) {
        yield { data: { caller: context.caller, target } };
      },
    }),
  ],
});

export const POLL = { bufferLimit: 5 } as const;

export const POLL_LEASE_MS = 1000;

export const WEBHOOK_LIMITS = { minTtlMs: 1000, maxSubscriptions: 3 } as const;

export const principalOf = (request: Request): string | undefined => /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1];

export const options = (holds = new Holds(), watchers = new Watchers(), starts = new Starts()) => ({
  context: { switch: new Switch(), holds, watchers, starts },
  toJsonSchema,
  onDefect: () => undefined,
});

export const CONTEXT_TOKEN = "conform-token";
export const CONTEXT_CALLER = "conform-caller";

export function requestContextOptions(counts: ContextCounts = { acquired: 0, released: 0 }) {
  const createContext = (request: Request): (RequestContext & AsyncDisposable) | Refusal => {
    if (request.headers.get("Authorization") !== `Bearer ${CONTEXT_TOKEN}`) {
      return refuse(401, "Give a valid token.", { "WWW-Authenticate": "Bearer" });
    }
    counts.acquired += 1;
    return {
      caller: CONTEXT_CALLER,
      contextCounts: counts,
      [Symbol.asyncDispose]: async () => {
        counts.released += 1;
      },
    };
  };
  return { createContext, toJsonSchema, onDefect: () => undefined };
}

export const forwardedFixture = (provider: Provider): App<Context> =>
  defineApp<Context>({
    ...fixture,
    capabilities: fixture.capabilities.map((each) => forwardCapability(each, () => provider)),
    events: (fixture.events ?? []).map((each) => forwardEvent(each, () => provider)),
  });
