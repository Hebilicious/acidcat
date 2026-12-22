import * as Verdict from "../src/Verdict.ts";
import { checkReport } from "../../../test-support/check-report.ts";
import { formatReport, formatViews } from "../../../test-support/format.ts";
import { callFailure, unavailable, AVAILABLE } from "@acid-cat/spec-ts";
import type { Availability } from "@acid-cat/spec-ts";
import { Context, Deferred, Effect, Layer, PubSub, Schema, Stream, SubscriptionRef } from "effect";

import * as App from "../src/App.ts";
import * as Capability from "../src/Capability.ts";
import * as Event from "../src/Event.ts";
import type * as Provider from "../src/Provider.ts";
import * as Remote from "../src/Remote.ts";
import * as Session from "../src/Session.ts";

export class Switch extends Context.Service<Switch, SubscriptionRef.SubscriptionRef<Availability>>()("fixture/Switch") {}

export class SwitchState extends Context.Service<SwitchState, SubscriptionRef.SubscriptionRef<{ readonly on: boolean }>>()("fixture/SwitchState") {}

export const position = (on: boolean): Availability => (on ? AVAILABLE : unavailable("The switch is off."));

export const switchStateLayer = Layer.effect(SwitchState, SubscriptionRef.make<{ readonly on: boolean }>({ on: true }));

export const switchLayer = Layer.merge(Layer.effect(Switch, SubscriptionRef.make(position(true))), switchStateLayer);

export class Holds extends Context.Service<
  Holds,
  {
    readonly hold: (key: string, marker: string | undefined) => Effect.Effect<void>;
    readonly held: Effect.Effect<ReadonlyArray<string>>;
    readonly release: (key: string) => Effect.Effect<void>;
  }
>()("fixture/Holds") {}

export interface Marker {
  readonly write: (path: string) => Effect.Effect<void>;
  readonly remove: (path: string) => Effect.Effect<void>;
}

export const holdsLayer = (marker?: Marker, { ignoreInterruption = false }: { readonly ignoreInterruption?: boolean } = {}) =>
  Layer.sync(Holds, () => {
    const holding = new Set<{ readonly key: string; readonly released: Deferred.Deferred<void> }>();
    const writeMarker = (path: string | undefined) => (path === undefined || marker === undefined ? Effect.void : marker.write(path));
    const holdOnAfterInterrupt = (path: string | undefined) => (released: Deferred.Deferred<void>) =>
      Deferred.await(released).pipe(
        Effect.interruptible,
        Effect.onInterrupt(() => writeMarker(path === undefined ? undefined : `${path}.cancelled`)),
        Effect.exit,
        Effect.andThen(Deferred.await(released)),
      );
    const hold = (key: string, path: string | undefined, wait: (released: Deferred.Deferred<void>) => Effect.Effect<void> = Deferred.await) =>
      Effect.acquireUseRelease(
        Effect.map(Deferred.make<void>(), (released) => {
          const entry = { key, released };
          holding.add(entry);
          return entry;
        }),
        (entry) => Effect.andThen(writeMarker(path), wait(entry.released)),
        (entry) =>
          Effect.andThen(
            Effect.sync(() => holding.delete(entry)),
            path === undefined || marker === undefined ? Effect.void : marker.remove(path),
          ),
      );
    return {
      hold: ignoreInterruption ? (key, path) => Effect.uninterruptible(hold(key, path, holdOnAfterInterrupt(path))) : (key, path) => hold(key, path),
      held: Effect.sync(() => [...holding].map((entry) => entry.key)),
      release: (key) =>
        Effect.forEach(
          [...holding].filter((entry) => entry.key === key),
          (entry) => Deferred.succeed(entry.released, undefined),
          { discard: true },
        ),
    };
  });

export class Watchers extends Context.Service<
  Watchers,
  {
    readonly watch: (key: string, marker: string | undefined) => Stream.Stream<string>;
    readonly watching: Effect.Effect<ReadonlyArray<string>>;
    readonly signal: (key: string, value: string) => Effect.Effect<number>;
  }
>()("fixture/Watchers") {}

export const watchersLayer = (marker?: Marker, { ignoreInterruption = false }: { readonly ignoreInterruption?: boolean } = {}) =>
  Layer.effect(
    Watchers,
    Effect.gen(function* () {
      const signals = yield* PubSub.unbounded<{ readonly key: string; readonly value: string }>();
      const watching = new Set<{ readonly key: string }>();
      return {
        watch: (key, path) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const subscription = yield* Effect.acquireRelease(
                Effect.map(PubSub.subscribe(signals), (subscription) => {
                  const entry = { key };
                  watching.add(entry);
                  return { subscription, entry };
                }),
                ({ entry }) => Effect.sync(() => watching.delete(entry)),
              );
              if (ignoreInterruption) {
                const mark = (suffix: string) => (path === undefined || marker === undefined ? Effect.void : marker.write(`${path}${suffix}`));
                const ignored = Effect.never.pipe(Effect.interruptible, Effect.onInterrupt(() => mark(".cancelled")), Effect.exit, Effect.andThen(Effect.never));
                return Stream.fromEffect(Effect.andThen(mark(""), ignored).pipe(Effect.uninterruptible));
              }
              if (path !== undefined && marker !== undefined) yield* Effect.acquireRelease(marker.write(path), () => marker.remove(path));
              return Stream.fromSubscription(subscription.subscription).pipe(
                Stream.filter((signal) => signal.key === key),
                Stream.map((signal) => signal.value),
              );
            }),
          ),
        watching: Effect.sync(() => [...watching].map((entry) => entry.key)),
        signal: (key, value) =>
          Effect.as(
            PubSub.publish(signals, { key, value }),
            [...watching].filter((entry) => entry.key === key).length,
          ),
      };
    }),
  );

export class Starts extends Context.Service<
  Starts,
  {
    readonly echo: Effect.Effect<void>;
    readonly ticks: Effect.Effect<void>;
    readonly counts: Effect.Effect<{ readonly echo: number; readonly ticks: number }>;
  }
>()("fixture/Starts") {}

export const startsLayer = Layer.sync(Starts, () => {
  const counts = { echo: 0, ticks: 0 };
  return {
    echo: Effect.sync(() => void (counts.echo += 1)),
    ticks: Effect.sync(() => void (counts.ticks += 1)),
    counts: Effect.sync(() => ({ echo: counts.echo, ticks: counts.ticks })),
  };
});

export interface ContextCounts {
  acquired: number;
  released: number;
}

export const ContextInfo = Context.Reference<{ readonly caller: string; readonly counts: ContextCounts }>("fixture/ContextInfo", {
  defaultValue: () => ({ caller: "", counts: { acquired: 0, released: 0 } }),
});

export const CONTEXT_TOKEN = "conform-token";
export const CONTEXT_CALLER = "conform-caller";

export function requestContextFixtureLayer() {
  const counts: ContextCounts = { acquired: 0, released: 0 };
  return Layer.effect(
    ContextInfo,
    Effect.gen(function* () {
      const request = yield* Remote.IncomingRequest;
      if (request.headers.get("Authorization") !== `Bearer ${CONTEXT_TOKEN}`) {
        return yield* Remote.refuse(401, "Give a valid token.", { "WWW-Authenticate": "Bearer" });
      }
      return yield* Effect.acquireRelease(
        Effect.sync(() => {
          counts.acquired += 1;
          return { caller: CONTEXT_CALLER, counts };
        }),
        () => Effect.sync(() => void (counts.released += 1)),
      );
    }),
  );
}

export const POLL = { bufferLimit: 5 } as const;

export const POLL_LEASE_MS = 1000;

export const WEBHOOK_LIMITS = { minTtlMs: 1000, maxSubscriptions: 3 } as const;

export const fixtureLayer = Layer.mergeAll(switchLayer, holdsLayer(), watchersLayer(), startsLayer);

export function countedFixtureLayer() {
  const counts = { built: 0, released: 0 };
  const counted = Layer.effect(
    Switch,
    Effect.acquireRelease(
      Effect.sync(() => counts.built++).pipe(Effect.andThen(SubscriptionRef.make(position(true)))),
      () => Effect.sync(() => counts.released++),
    ),
  );
  return { counts, layer: Layer.mergeAll(counted, switchStateLayer, holdsLayer(), watchersLayer(), startsLayer) };
}

const Text = Schema.Struct({ text: Schema.String });
const Reading = Schema.Struct({
  text: Schema.String.annotate({ contentMediaType: "text/plain" }),
  data: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
});
const Key = Schema.Struct({ key: Schema.String });
const Refused = Schema.TaggedStruct("Refused", { reason: Schema.String });
const Keys = Schema.Struct({ keys: Schema.Array(Schema.String) });
const Tick = Schema.Struct({ n: Schema.Int });
const Watched = Schema.Struct({ key: Schema.String, value: Schema.String });

const after = (cursor: string | undefined): number => {
  const position = Number(cursor);
  return Number.isInteger(position) && position >= 0 ? position + 1 : 1;
};

const Parity = Schema.Literals(["even", "odd"]);

const Tag = Schema.Literals(["three", "five"]);

const Position = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));

const NullableNote = Schema.NullOr(Schema.String);

const Numbered = Schema.Struct({ n: Position, note: NullableNote, parity: Parity, tags: Schema.Array(Tag) });

const filter = <const Field extends string, Value extends Schema.Top>(field: Field, values: Value) =>
  Schema.Struct({ field: Schema.Literal(field), op: Schema.Literals(["=", "!="]), values: Schema.Array(values).check(Schema.isMinLength(1)) });

const Pages = Schema.Struct({
  count: Schema.Number.annotate({ "x-mcp-header": "Count" }).check(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: 100 })),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 }))),
  cursor: Schema.optionalKey(Schema.String),
  where: Schema.optionalKey(
    Schema.Array(Schema.Union([filter("n", Position), filter("note", NullableNote), filter("parity", Parity), filter("tags", Tag)])).annotate({
      description: "Each filter keeps the items whose field is or contains one of the values (op =), or none of the values (op !=).",
    }),
  ),
});

const Page = Schema.Struct({ items: Schema.Array(Numbered).check(Schema.isMaxLength(10)), nextCursor: Schema.NullOr(Schema.String) });
const StartsOutput = Schema.Struct({ echo: Schema.Int, ticks: Schema.Int });
const Repeat = Schema.Struct({ items: Schema.Array(Schema.String) });
const ContextOutput = Schema.Struct({ caller: Schema.String, target: Schema.String, acquired: Schema.Int, released: Schema.Int });
const ContextPayload = Schema.Struct({ caller: Schema.String, target: Schema.String });

const page = ({ count, limit = 10, cursor, where }: typeof Pages.Type): typeof Page.Type => {
  const first = after(cursor);
  const matching = Array.from({ length: Math.max(0, count - first + 1) }, (_, index) => first + index)
    .map(
      (n): typeof Numbered.Type => ({
        n,
        note: n % 4 === 0 ? "four" : null,
        parity: n % 2 === 0 ? "even" : "odd",
        tags: [...(n % 3 === 0 ? (["three"] as const) : []), ...(n % 5 === 0 ? (["five"] as const) : [])],
      }),
    )
    .filter((item) => App.whereMatches(where, item));
  const items = matching.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: matching.length > limit && last !== undefined ? String(last.n) : null };
};

const Flags = Schema.Struct({
  mode: Schema.Literals(["fast", "slow"]),
  count: Schema.optionalKey(Schema.Int.annotate({ description: "Number of items.", default: 1048576 })),
  ratio: Schema.optionalKey(Schema.Finite),
  label: Schema.optionalKey(Schema.String.annotate({ description: "Display label." })),
  verbose: Schema.optionalKey(Schema.Boolean.annotate({ default: false })),
  extra: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  steps: Schema.optionalKey(Schema.Array(Schema.Int).annotate({ description: "Step numbers.", default: [] })),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
});
const Flagsets = Schema.Struct({
  label: Schema.optionalKey(Schema.String.annotate({ description: "Display label." })),
  note: Schema.optionalKey(Schema.String.annotate({ contentMediaType: "text/plain", description: "Plain-text note." })),
  endpoint: Schema.Struct({
    address: Schema.String.annotate({ description: "Target endpoint address." }),
    mode: Schema.optionalKey(Schema.Literals(["direct", "gate"]).annotate({ description: "Connection mode.", default: "direct" })),
  }).annotate({ title: "Endpoint" }),
  webhook: Schema.optionalKey(
    Schema.Struct({
      cert: Schema.String.annotate({ contentMediaType: "text/plain", description: "Client certificate path." }),
      key: Schema.String.annotate({ description: "Client key path." }),
      minTtlMs: Schema.optionalKey(Schema.Int.annotate({ description: "Minimum lease duration in milliseconds." })),
      tags: Schema.optionalKey(Schema.Array(Schema.String).annotate({ description: "Webhook tags." })),
    }),
  ),
});

const Note = Schema.Struct({ text: Schema.String, loud: Schema.optionalKey(Schema.Boolean) }).annotate({ identifier: "Note" });
const AttachmentHandle = Schema.String.annotate({ format: "acidcat-attachment" }).check(Schema.isMinLength(1), Schema.isMaxLength(128));
const AttachmentInspectInput = Schema.Struct({ file: AttachmentHandle, keep: Schema.optionalKey(Schema.Boolean) });
const AttachmentInspectOutput = Schema.Struct({ name: Schema.String, mediaType: Schema.String, size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)), sha256: Schema.String });
const AttachmentUnavailable = Schema.TaggedStruct("AttachmentUnavailable", {});
const AttachmentProduceInput = Schema.Struct({ text: Schema.String, mediaType: Schema.optionalKey(Schema.String) });
const AttachmentProduceOutput = Schema.Struct({ file: AttachmentHandle });

const everywhere = ["app", "mcp", "cli", "api"];
const genericTargets = ["cli-renamed", "cli-hidden", "cli-bare"];

export const echo = Capability.make({
  id: "fixture.echo",
  description: "Return the input text.",
  audience: everywhere,
  readOnly: true,
  input: Text,
  output: Text,
  run: (input) => Starts.use((starts) => Effect.as(starts.echo, input)),
});

export const refuse = Capability.make({
  id: "fixture.refuse",
  description: "Always return the failure Refused.",
  audience: everywhere,
  failures: [Refused],
  run: () => Effect.fail(Refused.make({ reason: "No." })),
});

export const hidden = Capability.make({
  id: "fixture.hidden",
  description: "Only the app target can use this capability.",
  audience: ["app"],
  run: () => Effect.succeed(null),
});

export const fixture = App.make({
  title: "Fixture",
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
    Capability.make({
      id: "fixture.check",
      description: "Check a file and report the line of the finding.",
      audience: everywhere,
      inputPropertyAudience: { strict: ["cli"] },
      views: { line: { select: "/line", contentMediaType: "application/json" } },
      input: Schema.Struct({ path: Schema.String, strict: Schema.optionalKey(Schema.Boolean) }),
      output: Schema.Struct({ passed: Schema.Boolean, path: Schema.String, line: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)) }),
      run: (input) => {
        const result = checkReport(input);
        return Effect.succeed(result.negative ? Verdict.negative(result.report) : Verdict.positive(result.report));
      },
    }),
    echo,
    refuse,
    Capability.make({
      id: "fixture.crash",
      description: "Always fail with a defect.",
      audience: everywhere,
      run: () => Effect.die(new Error("secret internal detail")),
    }),
    Capability.make({
      id: "fixture.guard",
      description: "End with the requested call failure kind: unauthenticated, forbidden or rate-limited.",
      audience: everywhere,
      input: Schema.Struct({
        kind: Schema.Literals(["unauthenticated", "forbidden", "rate-limited"]),
        retryAfterSeconds: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
      }),
      run: ({ kind, retryAfterSeconds }) =>
        Effect.fail(new Session.CallFailed(callFailure(kind, `Guard rejected with ${kind}.`, retryAfterSeconds === undefined ? undefined : { retryAfterSeconds }))),
    }),
    Capability.make({
      id: "fixture.hold",
      description:
        "Hold until fixture.release releases the key, then return the key. While the call holds, fixture.held gives the key. With a marker, the call writes a file at that path when it starts to hold, and deletes the file when it ends.",
      audience: everywhere,
      input: Schema.Struct({ key: Schema.String, marker: Schema.optionalKey(Schema.String) }),
      output: Key,
      run: ({ key, marker }) => Holds.use((holds) => holds.hold(key, marker)).pipe(Effect.as({ key })),
    }),
    Capability.make({
      id: "fixture.finish",
      description: "Hold until cancelled or fixture.release releases the key, then return the key cleanly.",
      audience: ["api"],
      finishAfterCancel: true,
      input: Key,
      output: Key,
      run: ({ key }) => Effect.raceFirst(Holds.use((holds) => holds.hold(key, undefined)), Session.cancelled).pipe(Effect.as({ key })),
    }),
    Capability.make({
      id: "fixture.held",
      description: "Return the keys of the calls to fixture.hold that hold now.",
      audience: everywhere,
      readOnly: true,
      output: Keys,
      run: () => Holds.use((holds) => Effect.map(holds.held, (keys) => ({ keys }))),
    }),
    Capability.make({
      id: "fixture.release",
      description: "Release the calls to fixture.hold that hold the key.",
      audience: everywhere,
      input: Key,
      run: ({ key }) => Holds.use((holds) => holds.release(key)).pipe(Effect.as(null)),
    }),
    hidden,
    Capability.make({
      id: "fixture.toggle",
      description: "Available only while the switch is on.",
      audience: everywhere,
      input: Schema.Struct({}),
      availability: Switch,
      run: () => Effect.succeed(null),
    }),
    Capability.make({
      id: "fixture.switch.set",
      description: "Turn the switch on or off. The switch controls the availability of fixture.toggle.",
      audience: everywhere,
      destructive: true,
      idempotent: true,
      input: Schema.Struct({ on: Schema.Boolean.annotate({ "x-mcp-header": "On" }) }),
      state: { schema: Schema.Struct({ on: Schema.Boolean }), value: SwitchState },
      run: ({ on }) =>
        Effect.gen(function* () {
          yield* SubscriptionRef.set(yield* Switch, position(on));
          yield* SubscriptionRef.set(yield* SwitchState, { on });
          return null;
        }),
    }),
    Capability.make({
      id: "fixture.flags",
      description: "Return the input. The input has one property for each kind of command-line flag.",
      audience: ["cli"],
      input: Flags,
      output: Flags,
      run: (input) => Effect.succeed(input),
    }),
    Capability.make({
      id: "fixture.flagsets",
      description: "Return the input. The endpoint and webhook properties are command-line flag sets.",
      audience: ["cli"],
      input: Flagsets,
      output: Flagsets,
      run: (input) => Effect.succeed(input),
    }),
    Capability.make({
      id: "fixture.note",
      description: "Return the input. The input schema is a $ref with a description beside it.",
      audience: ["cli", "mcp"],
      inputPropertyAudience: { loud: ["cli"] },
      // Effect writes the description of a schema with an identifier into its type. The description of a suspended
      // schema stays beside the $ref.
      input: Schema.suspend(() => Note).annotate({ description: "The note." }),
      output: Note,
      run: (input) => Effect.succeed(input),
    }),
    Capability.make({
      id: "fixture.raw",
      description: "Return the input. The input schema has no top-level properties member.",
      audience: ["cli", ...genericTargets],
      input: Schema.Record(Schema.String, Schema.Unknown),
      output: Schema.Record(Schema.String, Schema.Unknown),
      run: (input) => Effect.succeed(input),
    }),
    Capability.make({
      id: "fixture.format",
      description: "Replace tabs with two spaces in source text.",
      audience: ["cli", "mcp", "api"],
      input: Schema.Struct({ text: Reading.fields.text, path: Schema.optionalKey(Schema.String), check: Schema.optionalKey(Schema.Boolean) }),
      output: Schema.Struct({ changed: Schema.Array(Schema.String), text: Schema.optionalKey(Schema.String) }),
      views: formatViews,
      failures: [Refused],
      run: (input) => input.path === "refuse" ? Effect.fail(Refused.make({ reason: "Refused." })) : Effect.succeed(formatReport(input)),
    }),
    Capability.make({
      id: "fixture.document",
      description: "Return the input text as a plain-text document.",
      audience: ["cli"],
      readOnly: true,
      input: Text,
      output: App.withJsonSchema(Schema.String, { type: "string", contentMediaType: "text/plain" }),
      run: ({ text }) => Effect.succeed(text),
    }),
    Capability.make({
      id: "fixture.read",
      description: "Return the input. The text is a plain-text document.",
      audience: ["cli"],
      readOnly: true,
      input: Reading,
      output: Reading,
      run: (input) => Effect.succeed(input),
    }),
    Capability.make({
      id: "fixture.pages",
      description: "Return the page of the items n = 1 to count that match where, after the cursor. A page has limit items, 10 by default. Its nextCursor is String(n) of its last item, or null on the last page.",
      audience: ["mcp", "cli", "api"],
      readOnly: true,
      input: Pages,
      output: Page,
      run: (input) => Effect.succeed(page(input)),
    }),
    Capability.make({
      id: "fixture.signal",
      description: "Give an occurrence of fixture.watch to each subscription that watches the key. Return the number of these subscriptions.",
      audience: everywhere,
      destructive: false,
      idempotent: false,
      input: Watched,
      output: Schema.Struct({ delivered: Schema.Int }),
      run: ({ key, value }) => Watchers.use((watchers) => Effect.map(watchers.signal(key, value), (delivered) => ({ delivered }))),
    }),
    Capability.make({
      id: "fixture.watching",
      description: "Return the keys of the subscriptions to fixture.watch that are active now.",
      audience: everywhere,
      readOnly: true,
      output: Keys,
      run: () => Watchers.use((watchers) => Effect.map(watchers.watching, (keys) => ({ keys }))),
    }),
    Capability.make({
      id: "fixture.attachment.inspect",
      description: "Read an attachment and return its metadata and SHA-256 digest.",
      audience: everywhere,
      readOnly: true,
      input: AttachmentInspectInput,
      output: AttachmentInspectOutput,
      failures: [AttachmentUnavailable],
      run: ({ file, keep }) =>
        Effect.gen(function* () {
          const attachments = yield* Session.Attachments;
          const attachment = yield* Effect.promise((signal) => attachments.get(file, { signal }));
          if (attachment === undefined) return yield* Effect.fail(AttachmentUnavailable.make({}));
          const bytes = yield* Effect.promise(async () => new Uint8Array(await new Response(attachment.body).arrayBuffer()));
          if (keep === true) yield* Effect.promise(() => attachments.keep(file));
          return { name: attachment.name, mediaType: attachment.mediaType, size: bytes.byteLength, sha256: attachment.sha256 ?? "" };
        }),
    }),
    Capability.make({
      id: "fixture.attachment.produce",
      description: "Store text as a retained attachment and return its handle.",
      audience: everywhere,
      input: AttachmentProduceInput,
      output: AttachmentProduceOutput,
      run: ({ text, mediaType }) =>
        Effect.gen(function* () {
          const attachments = yield* Session.Attachments;
          const meta = yield* Effect.promise((signal) =>
            attachments.put({
              name: "output.txt",
              mediaType: mediaType ?? "text/plain",
              body: new TextEncoder().encode(text),
              signal,
            }),
          );
          return { file: meta.handle };
        }),
    }),
    Capability.make({
      id: "fixture.starts",
      description: "Return how many times fixture.echo and fixture.ticks have started.",
      audience: everywhere,
      readOnly: true,
      output: StartsOutput,
      run: () => Starts.use((starts) => starts.counts),
    }),
    Capability.make({
      id: "fixture.repeat",
      description: "Return the input. The items property is a required repeated flag.",
      audience: ["cli"],
      input: Repeat,
      output: Repeat,
      run: (input) => Effect.succeed(input),
    }),
  ],
  events: [
    Event.make({
      id: "fixture.ticks",
      description: "Give the occurrences n = 1 to count, with the eventId and the cursor String(n), then end. With a cursor c, start at c + 1. With a gap g, the occurrence n = g has truncated: true, as if the source skipped occurrences before it. The key changes nothing: it gives the subscriptions of each test their own input.",
      audience: [...everywhere, ...genericTargets],
      input: Schema.Struct({
        count: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
        gap: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
        key: Schema.optionalKey(Schema.String.annotate({ "x-mcp-header": "Key" })),
      }),
      payload: Tick,
      subscribe: ({ count, gap }, { cursor }) =>
        Stream.unwrap(
          Starts.use((starts) =>
            Effect.as(
              starts.ticks,
              Stream.range(after(cursor), count).pipe(
                Stream.map((n) => {
                  const tick = { data: { n }, eventId: String(n), cursor: String(n) };
                  return n === gap ? { ...tick, truncated: true as const } : tick;
                }),
              ),
            ),
          ),
        ),
    }),
    Event.make({
      id: "fixture.watch",
      description: "Give an occurrence each time that fixture.signal gets the key. Never end. With a marker, write a file at that path when the subscription starts, and delete the file when it ends.",
      audience: everywhere,
      input: Schema.Struct({ key: Schema.String, marker: Schema.optionalKey(Schema.String) }),
      payload: Watched,
      subscribe: ({ key, marker }) =>
        Stream.unwrap(Watchers.use((watchers) => Effect.succeed(watchers.watch(key, marker)))).pipe(Stream.map((value) => ({ data: { key, value } }))),
    }),
    Event.make({
      id: "fixture.broken",
      description: "Give the occurrence n = 1, then fail with a defect.",
      audience: everywhere,
      payload: Tick,
      subscribe: () => Stream.concat(Stream.make({ data: { n: 1 } }), Stream.die(new Error("secret internal detail"))),
    }),
    Event.make({
      id: "fixture.guarded",
      description: "Refuse to start with the requested call failure kind: unauthenticated, forbidden or rate-limited.",
      audience: everywhere,
      input: Schema.Struct({
        kind: Schema.Literals(["unauthenticated", "forbidden", "rate-limited"]),
        retryAfterSeconds: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
      }),
      subscribe: ({ kind, retryAfterSeconds }) =>
        Effect.fail(new Session.CallFailed(callFailure(kind, `Guard rejected event with ${kind}.`, retryAfterSeconds === undefined ? undefined : { retryAfterSeconds }))),
    }),
    Event.make({
      id: "fixture.echoes",
      description: "Give one occurrence whose data is the input, then end.",
      audience: ["cli"],
      input: Schema.Record(Schema.String, Schema.Unknown),
      payload: Schema.Record(Schema.String, Schema.Unknown),
      subscribe: (input) => Stream.make({ data: input }),
    }),
    Event.make({
      id: "fixture.secret",
      description: "Only the app target can follow this event. It never gives an occurrence.",
      audience: ["app"],
      subscribe: () => Stream.never,
    }),
  ],
});

export const contextFixture = App.make({
  title: "AcidCat per-request context fixture",
  scopes: ["context:read", "unused"],
  resolveScopes: { "context:read": () => undefined, unused: () => undefined },
  targets: {
    mcp: { surfaces: ["mcp"] },
    api: { surfaces: ["http", "capnp"] },
  },
  capabilities: [
    Capability.make({
      id: "fixture.context",
      access: { all: ["public", "context:read"] },
      description: "Return the caller, target, and per-request context counts.",
      audience: ["mcp", "api"],
      readOnly: true,
      output: ContextOutput,
      run: () =>
        Effect.gen(function* () {
          const info = yield* ContextInfo;
          const target = yield* Session.Target;
          return { caller: info.caller, target, acquired: info.counts.acquired, released: info.counts.released };
        }),
    }),
  ],
  events: [
    Event.make({
      id: "fixture.context.stream",
      access: "public",
      description: "Give one occurrence with the caller and the target of the subscription, then end.",
      audience: ["mcp", "api"],
      payload: ContextPayload,
      subscribe: () =>
        Stream.fromEffect(
          Effect.gen(function* () {
            const info = yield* ContextInfo;
            const target = yield* Session.Target;
            return { data: { caller: info.caller, target } };
          }),
        ),
    }),
  ],
});

export function heldApp() {
  const started = Deferred.makeUnsafe<void>();
  const interrupted = Deferred.makeUnsafe<void>();
  const app = App.make({
    targets: { mcp: { surfaces: ["mcp"] }, api: { surfaces: ["http"] } },
    capabilities: [
      Capability.make({
        id: "held.wait",
        description: "Wait until the call is cancelled.",
        audience: ["mcp", "api"],
        run: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
          ),
      }),
    ],
  });
  return { app, started, interrupted };
}

export function recordingApp() {
  const record = { ran: false };
  const app = App.make({
    targets: { mcp: { surfaces: ["mcp"] }, api: { surfaces: ["http"] } },
    capabilities: [
      Capability.make({
        id: "recorded.run",
        description: "Record that a call ran the capability.",
        audience: ["mcp", "api"],
        run: () => Effect.sync(() => void (record.ran = true)).pipe(Effect.as(null)),
      }),
    ],
  });
  return { app, record };
}

export const forwardedFixture = (provider: Provider.Shape) =>
  App.make({
    targets: fixture.targets,
    capabilities: fixture.capabilities.map(({ pipeline: _pipeline, availability: _availability, forwardedTo: _forwardedTo, ...declaration }) =>
      Capability.forward(declaration, Effect.succeed(provider)),
    ),
    events: (fixture.events ?? []).map(({ pipeline: _pipeline, ...declaration }) => Event.forward(declaration, Effect.succeed(provider))),
  });
