import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcessByStdio } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import { conform, fixture, generate, generateBlood } from "@acid-cat/toolkit";
import type { Check } from "@acid-cat/toolkit";

const WORKSPACE_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const MCP_SKILLS_DIR = fileURLToPath(new URL("../../cli/conformance/mcp-skills", import.meta.url));
const AIRCON_NODE_MODULES = fileURLToPath(new URL("../../../examples/aircon/node_modules", import.meta.url));
const RUST_HARNESS = fileURLToPath(new URL("./rust-harness", import.meta.url));
const BLOOD_HARNESS = fileURLToPath(new URL("./blood-harness", import.meta.url));
const CORE_GO = fileURLToPath(new URL("../../core-go/", import.meta.url));
const CATALOG_GO = fileURLToPath(new URL("../../catalog/go/", import.meta.url));

function tempFolder(t: TestContext, prefix: string): string {
  const temporary = fileURLToPath(new URL("../../../.tmp/", import.meta.url));
  mkdirSync(temporary, { recursive: true });
  const folder = mkdtempSync(join(temporary, prefix));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function generateFixture(core: "ts" | "effect" | "rust" | "go", out: string): void {
  writeFileSync(out, generate(fixture, core), "utf-8");
}

async function runBuild(command: string, args: readonly string[], cwd: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.setEncoding("utf-8");
    child.stderr.setEncoding("utf-8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      output += chunk;
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} failed (code=${code}, signal=${signal}):\n${output}`));
    });
  });
}

async function startServer(
  t: TestContext,
  command: string,
  args: readonly string[],
  cwd: string,
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  const child: ChildProcessByStdio<null, Readable, Readable> = spawn(command, args, {
    cwd,
    env: env === undefined ? process.env : { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf-8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 5_000);
        timer.unref();
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    child.stdout.destroy();
    child.stderr.destroy();
  });

  return await new Promise<string>((resolve, reject) => {
    const lines = createInterface({ input: child.stdout });
    const onLine = (line: string) => {
      cleanup();
      resolve(line.trim());
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      reject(new Error(`Server exited before writing URL (code=${code}, signal=${signal}):\n${stderr}`));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      lines.off("line", onLine);
      lines.close();
      child.off("exit", onExit);
      child.off("error", onError);
    };
    lines.once("line", onLine);
    child.once("exit", onExit);
    child.once("error", onError);
  });
}

function assertConforms(results: readonly Check[], core: string): void {
  const failed = results.filter((result) => !result.passed);
  assert.deepEqual(
    failed,
    [],
    `[${core}] conform failures:\n${failed.map((result) => `${result.surface}: ${result.name}: ${result.detail}`).join("\n")}`,
  );
  const warnings = results.filter((result) => result.warning === true);
  assert.deepEqual(warnings, [], `[${core}] conform warnings:\n${JSON.stringify(warnings)}`);
  const passed = results.filter((result) => result.passed).length;
  assert.ok(passed >= 20, `[${core}] expected >= 20 passing checks, got ${passed}`);
}

const TS_SERVER = `import {
  AVAILABLE,
  callFailure,
  capabilitiesFor,
  defineApp,
  defineCapability,
  defineEvent,
  eventsFor,
  fail,
  httpHandler,
  memoryAttachmentStore,
  ok,
  unavailable,
  whereMatches,
} from "@acid-cat/core-ts";
import type { Availability, Observable } from "@acid-cat/core-ts";
import { serve } from "@acid-cat/core-ts/node";
import * as catalog from "./declarations.ts";
import { checkReport } from "../../test-support/check-report.ts";
import { formatReport } from "../../test-support/format.ts";

class Switch implements Observable<Availability> {
  #on = true;
  readonly #listeners = new Set<(value: Availability) => void>();
  readonly #stateListeners = new Set<(value: catalog.FixtureSwitchSetState) => void>();
  readonly state: Observable<catalog.FixtureSwitchSetState> = {
    getSnapshot: () => ({ on: this.#on }),
    subscribe: (listener) => {
      this.#stateListeners.add(listener);
      return { unsubscribe: () => this.#stateListeners.delete(listener) };
    },
  };
  set(on: boolean) {
    this.#on = on;
    for (const listener of this.#listeners) listener(this.getSnapshot());
    for (const listener of this.#stateListeners) listener({ on: this.#on });
  }
  getSnapshot(): Availability {
    return this.#on ? AVAILABLE : unavailable("The switch is off.");
  }
  subscribe(listener: (value: Availability) => void) {
    this.#listeners.add(listener);
    return { unsubscribe: () => this.#listeners.delete(listener) };
  }
}

class Holds {
  readonly #holding = new Set<{ readonly key: string; readonly stop: () => void }>();
  async hold(key: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    const { promise, resolve } = Promise.withResolvers<void>();
    const entry = {
      key,
      stop: () => {
        this.#holding.delete(entry);
        resolve();
      },
    };
    this.#holding.add(entry);
    signal.addEventListener("abort", entry.stop, { once: true });
    try {
      await promise;
    } finally {
      signal.removeEventListener("abort", entry.stop);
    }
  }
  held(): string[] {
    return [...this.#holding].map((entry) => entry.key);
  }
  release(key: string): void {
    for (const entry of this.#holding) if (entry.key === key) entry.stop();
  }
}

class Watchers {
  readonly #watching = new Set<{ readonly key: string; readonly push: (value: string) => void }>();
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
    const stop = () => {
      this.#watching.delete(entry);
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
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      },
      return: async () => {
        stop();
        return { done: true, value: undefined };
      },
    };
    return { [Symbol.asyncIterator]: () => iterator };
  }
  watching(): string[] {
    return [...this.#watching].map((entry) => entry.key);
  }
  signal(key: string, value: string): number {
    let delivered = 0;
    for (const entry of this.#watching) {
      if (entry.key === key) {
        entry.push(value);
        delivered += 1;
      }
    }
    return delivered;
  }
}

interface Context {
  readonly switch: Switch;
  readonly holds: Holds;
  readonly watchers: Watchers;
  readonly starts: { echo: number; ticks: number };
}

const after = (cursor: string | undefined): number => {
  const position = Number(cursor);
  return Number.isInteger(position) && position >= 0 ? position + 1 : 1;
};

const page = ({ count, limit = 10, cursor, where }: catalog.FixturePagesInput): catalog.FixturePagesOutput => {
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

const capability = capabilitiesFor<Context>();
const event = eventsFor<Context>();

const app = defineApp<Context>({
  ...catalog.application,
  capabilities: [
    defineCapability({
      ...catalog.fixtureAttachmentInspect,
      run: async ({ file, keep }, { attachments, signal }) => {
        const attachment = await attachments.get(file, { signal });
        if (attachment === undefined) return fail({ _tag: "AttachmentUnavailable" });
        const bytes = new Uint8Array(await new Response(attachment.body).arrayBuffer());
        if (keep === true) await attachments.keep(file);
        return ok({ name: attachment.name, mediaType: attachment.mediaType, size: bytes.byteLength, sha256: attachment.sha256 ?? "" });
      },
    }),
    defineCapability({
      ...catalog.fixtureAttachmentProduce,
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
    defineCapability({
      ...catalog.fixtureCrash,
      run: () => {
        throw new Error("secret internal detail");
      },
    }),
    defineCapability({ ...catalog.fixtureCheck, run: (input) => { const result = checkReport(input); return result.negative ? ok(result.report, { verdict: "negative" }) : ok(result.report); } }),
    defineCapability({ ...catalog.fixtureDocument, run: ({ text }) => ok(text) }),
    capability({
      ...catalog.fixtureEcho,
      run: (input, { context }) => {
        context.starts.echo += 1;
        return ok(input);
      },
    }),
    defineCapability({ ...catalog.fixtureFlags, run: (input) => ok(input) }),
    defineCapability({ ...catalog.fixtureFlagsets, run: (input) => ok(input) }),
    defineCapability({
      ...catalog.fixtureGuard,
      run: ({ kind, retryAfterSeconds }) =>
        callFailure(kind, \`Guard rejected with \${kind}.\`, retryAfterSeconds === undefined ? undefined : { retryAfterSeconds }),
    }),
    capability({ ...catalog.fixtureHeld, run: (_, { context }) => ok({ keys: context.holds.held() }) }),
    defineCapability({ ...catalog.fixtureHidden, run: () => ok(null) }),
    ...[catalog.fixtureHold, catalog.fixtureFinish].map((definition) => capability({
      ...definition,
      finishAfterCancel: definition === catalog.fixtureFinish,
      run: async ({ key }, { context, signal }) => {
        await context.holds.hold(key, signal);
        return ok({ key });
      },
    })),
    defineCapability({ ...catalog.fixtureNote, run: (input) => ok(input) }),
    defineCapability({ ...catalog.fixturePages, run: (input) => ok(page(input)) }),
    defineCapability({ ...catalog.fixtureRaw, run: (input) => ok(input) }),
    defineCapability({
      ...catalog.fixtureFormat,
      run: (input) => input.path === "refuse" ? fail({ _tag: "Refused", reason: "Refused." }) : ok(formatReport(input)),
    }),
    defineCapability({ ...catalog.fixtureRead, run: (input) => ok(input) }),
    defineCapability({
      ...catalog.fixtureRefuse,
      run: () => fail({ _tag: "Refused", reason: "Refused." }),
    }),
    capability({
      ...catalog.fixtureRelease,
      run: ({ key }, { context }) => {
        context.holds.release(key);
        return ok(null);
      },
    }),
    defineCapability({ ...catalog.fixtureRepeat, run: (input) => ok(input) }),
    capability({
      ...catalog.fixtureSignal,
      run: ({ key, value }, { context }) => ok({ delivered: context.watchers.signal(key, value) }),
    }),
    capability({
      ...catalog.fixtureStarts,
      run: (_, { context }) => ok({ echo: context.starts.echo, ticks: context.starts.ticks }),
    }),
    capability({
      ...catalog.fixtureSwitchSet,
      state: { schema: catalog.fixtureSwitchSet.state.schema, source: (context) => context.switch.state },
      run: ({ on }, { context }) => {
        context.switch.set(on);
        return ok(null);
      },
    }),
    capability({
      ...catalog.fixtureToggle,
      availability: (context) => context.switch,
      run: () => ok(null),
    }),
    capability({ ...catalog.fixtureWatching, run: (_, { context }) => ok({ keys: context.watchers.watching() }) }),
  ],
  events: [
    defineEvent({
      ...catalog.fixtureBroken,
      subscribe: async function* () {
        yield { data: { n: 1 } };
        throw new Error("secret internal detail");
      },
    }),
    defineEvent({
      ...catalog.fixtureEchoes,
      subscribe: async function* (input) {
        yield { data: input };
      },
    }),
    defineEvent({
      ...catalog.fixtureGuarded,
      subscribe: ({ kind, retryAfterSeconds }) =>
        callFailure(kind, \`Guard rejected event with \${kind}.\`, retryAfterSeconds === undefined ? undefined : { retryAfterSeconds }),
    }),
    defineEvent({
      ...catalog.fixtureSecret,
      subscribe: async function* (_, { signal }) {
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      },
    }),
    event({
      ...catalog.fixtureTicks,
      subscribe: async function* ({ count, gap }, { context, cursor }) {
        context.starts.ticks += 1;
        for (let n = after(cursor); n <= count; n += 1) {
          yield {
            data: { n },
            eventId: String(n),
            cursor: String(n),
            ...(n === gap ? { truncated: true as const } : {}),
          };
        }
      },
    }),
    event({
      ...catalog.fixtureWatch,
      subscribe: async function* ({ key }, { context, signal }) {
        for await (const value of context.watchers.watch(key, signal)) {
          yield { data: { key, value } };
        }
      },
    }),
  ],
});

const context: Context = {
  switch: new Switch(),
  holds: new Holds(),
  watchers: new Watchers(),
  starts: { echo: 0, ticks: 0 },
};

const served = await serve(
  { "/api": httpHandler(app, { allowedOrigins: [], base: "/api", context, attachments: { store: memoryAttachmentStore(), maximumBytes: 1_048_576 } }) },
  { port: 0 },
);
process.stdout.write(served.url + "/api\\n");
const stop = () => {
  void served.close().then(() => process.exit(0));
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
`;

const EFFECT_SERVER = `import { App, Capability, Event, Http, Session, Verdict } from "@acid-cat/core-effect";
import * as NodeServer from "@acid-cat/core-effect/NodeServer";
import { AVAILABLE, callFailure, unavailable, whereMatches } from "@acid-cat/spec-ts";
import type { Availability } from "@acid-cat/spec-ts";
import { Deferred, Effect, Exit, Layer, PubSub, Scope, Stream, SubscriptionRef } from "effect";
import * as catalog from "./declarations.ts";
import { checkReport } from "../../test-support/check-report.ts";
import { formatReport } from "../../test-support/format.ts";

const after = (cursor: string | undefined): number => {
  const position = Number(cursor);
  return Number.isInteger(position) && position >= 0 ? position + 1 : 1;
};

const page = ({ count, limit = 10, cursor, where }: catalog.FixturePagesInput): catalog.FixturePagesOutput => {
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

const scope = Effect.runSync(Scope.make());

const served = await Effect.runPromise(
  Effect.gen(function* () {
    const availability = yield* SubscriptionRef.make<Availability>(AVAILABLE);
    const switchState = yield* SubscriptionRef.make<catalog.FixtureSwitchSetState>({ on: true });
    const holding = new Set<{ readonly key: string; readonly released: Deferred.Deferred<void> }>();
    const hold = (key: string) => Effect.acquireUseRelease(
      Effect.map(Deferred.make<void>(), (released) => {
        const entry = { key, released };
        holding.add(entry);
        return entry;
      }),
      (entry) => Deferred.await(entry.released),
      (entry) => Effect.sync(() => holding.delete(entry)),
    );
    const signals = yield* PubSub.unbounded<{ readonly key: string; readonly value: string }>();
    const watching = new Set<{ readonly key: string }>();
    const starts = { echo: 0, ticks: 0 };

    const app = App.make({
      ...catalog.application,
      capabilities: [
        Capability.make({
          ...catalog.fixtureAttachmentInspect,
          run: ({ file, keep }) =>
            Effect.gen(function* () {
              const attachments = yield* Session.Attachments;
              const attachment = yield* Effect.promise((signal) => attachments.get(file, { signal }));
              if (attachment === undefined) return yield* Effect.fail({ _tag: "AttachmentUnavailable" as const });
              const bytes = yield* Effect.promise(async () => new Uint8Array(await new Response(attachment.body).arrayBuffer()));
              if (keep === true) yield* Effect.promise(() => attachments.keep(file));
              return { name: attachment.name, mediaType: attachment.mediaType, size: bytes.byteLength, sha256: attachment.sha256 ?? "" };
            }),
        }),
        Capability.make({
          ...catalog.fixtureAttachmentProduce,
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
          ...catalog.fixtureCrash,
          run: () => Effect.die(new Error("secret internal detail")),
        }),
        Capability.make({ ...catalog.fixtureCheck, run: (input) => { const result = checkReport(input); return Effect.succeed(result.negative ? Verdict.negative(result.report) : Verdict.positive(result.report)); } }),
        Capability.make({ ...catalog.fixtureDocument, run: ({ text }) => Effect.succeed(text) }),
        Capability.make({
          ...catalog.fixtureEcho,
          run: (input) =>
            Effect.sync(() => {
              starts.echo += 1;
              return input;
            }),
        }),
        Capability.make({ ...catalog.fixtureFlags, run: (input) => Effect.succeed(input) }),
        Capability.make({ ...catalog.fixtureFlagsets, run: (input) => Effect.succeed(input) }),
        Capability.make({
          ...catalog.fixtureGuard,
          run: ({ kind, retryAfterSeconds }) =>
            Effect.fail(new Session.CallFailed(callFailure(kind, \`Guard rejected with \${kind}.\`, retryAfterSeconds === undefined ? undefined : { retryAfterSeconds }))),
        }),
        Capability.make({
          ...catalog.fixtureHeld,
          run: () => Effect.sync(() => ({ keys: [...holding].map((entry) => entry.key) })),
        }),
        Capability.make({ ...catalog.fixtureHidden, run: () => Effect.succeed(null) }),
        Capability.make({ ...catalog.fixtureHold, run: ({ key }) => hold(key).pipe(Effect.as({ key })) }),
        Capability.make({
          ...catalog.fixtureFinish,
          finishAfterCancel: true,
          run: ({ key }) => Effect.raceFirst(hold(key), Session.cancelled).pipe(Effect.as({ key })),
        }),
        Capability.make({ ...catalog.fixtureNote, run: (input) => Effect.succeed(input) }),
        Capability.make({ ...catalog.fixturePages, run: (input) => Effect.succeed(page(input)) }),
        Capability.make({ ...catalog.fixtureRaw, run: (input) => Effect.succeed(input) }),
        Capability.make({
          ...catalog.fixtureFormat,
          run: (input) => input.path === "refuse" ? Effect.fail({ _tag: "Refused" as const, reason: "Refused." }) : Effect.succeed(formatReport(input)),
        }),
        Capability.make({ ...catalog.fixtureRead, run: (input) => Effect.succeed(input) }),
        Capability.make({
          ...catalog.fixtureRefuse,
          run: () => Effect.fail({ _tag: "Refused" as const, reason: "Refused." }),
        }),
        Capability.make({
          ...catalog.fixtureRelease,
          run: ({ key }) =>
            Effect.forEach(
              [...holding].filter((entry) => entry.key === key),
              (entry) => Deferred.succeed(entry.released, undefined),
              { discard: true },
            ).pipe(Effect.as(null)),
        }),
        Capability.make({ ...catalog.fixtureRepeat, run: (input) => Effect.succeed(input) }),
        Capability.make({
          ...catalog.fixtureSignal,
          run: ({ key, value }) =>
            Effect.as(
              PubSub.publish(signals, { key, value }),
              { delivered: [...watching].filter((entry) => entry.key === key).length },
            ),
        }),
        Capability.make({
          ...catalog.fixtureStarts,
          run: () => Effect.sync(() => ({ echo: starts.echo, ticks: starts.ticks })),
        }),
        Capability.make({
          ...catalog.fixtureSwitchSet,
          state: { schema: catalog.fixtureSwitchSet.state.schema, value: Effect.succeed(switchState) },
          run: ({ on }) =>
            Effect.all([
              SubscriptionRef.set(availability, on ? AVAILABLE : unavailable("The switch is off.")),
              SubscriptionRef.set(switchState, { on }),
            ]).pipe(Effect.as(null)),
        }),
        Capability.make({
          ...catalog.fixtureToggle,
          availability: Effect.succeed(availability),
          run: () => Effect.succeed(null),
        }),
        Capability.make({
          ...catalog.fixtureWatching,
          run: () => Effect.sync(() => ({ keys: [...watching].map((entry) => entry.key) })),
        }),
      ],
      events: [
        Event.make({
          ...catalog.fixtureBroken,
          subscribe: () => Stream.concat(Stream.make({ data: { n: 1 } }), Stream.die(new Error("secret internal detail"))),
        }),
        Event.make({
          ...catalog.fixtureEchoes,
          subscribe: (input) => Stream.make({ data: input }),
        }),
        Event.make({
          ...catalog.fixtureGuarded,
          subscribe: ({ kind, retryAfterSeconds }) =>
            Effect.fail(new Session.CallFailed(callFailure(kind, \`Guard rejected event with \${kind}.\`, retryAfterSeconds === undefined ? undefined : { retryAfterSeconds }))),
        }),
        Event.make({
          ...catalog.fixtureSecret,
          subscribe: () => Stream.never,
        }),
        Event.make({
          ...catalog.fixtureTicks,
          subscribe: ({ count, gap }, { cursor }) =>
            Stream.unwrap(
              Effect.sync(() => {
                starts.ticks += 1;
                return Stream.range(after(cursor), count).pipe(
                  Stream.map((n) => {
                    const tick = { data: { n }, eventId: String(n), cursor: String(n) };
                    return n === gap ? { ...tick, truncated: true as const } : tick;
                  }),
                );
              }),
            ),
        }),
        Event.make({
          ...catalog.fixtureWatch,
          subscribe: ({ key }) =>
            Stream.unwrap(
              Effect.gen(function* () {
                const sub = yield* Effect.acquireRelease(
                  Effect.map(PubSub.subscribe(signals), (subscription) => {
                    const entry = { key };
                    watching.add(entry);
                    return { subscription, entry };
                  }),
                  ({ entry }) => Effect.sync(() => watching.delete(entry)),
                );
                return Stream.fromSubscription(sub.subscription).pipe(
                  Stream.filter((signal) => signal.key === key),
                  Stream.map((signal) => ({ data: { key, value: signal.value } })),
                );
              }),
            ),
        }),
      ],
    });

    const handler = Http.toWebHandler(app, Layer.empty, {
      allowedOrigins: [],
      base: "/api",
      attachments: { store: Session.memoryAttachmentStore(), maximumBytes: 1_048_576 },
    });
    return yield* NodeServer.serve({ "/api": handler }, { port: 0 });
  }).pipe(Scope.provide(scope)),
);

process.stdout.write(served.url + "/api\\n");
const stop = () => {
  void Effect.runPromise(Scope.close(scope, Exit.void)).then(() => process.exit(0));
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
`;

const GO_MAIN = `package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/cmd/fixture/formatter"
	"github.com/Hebilicious/acidcat/packages/core-go/httpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
	"generated/catalog"
	"github.com/Hebilicious/acidcat/packages/core-go/verdict"
)

type holdEntry struct {
	id      uint64
	key     string
	release chan struct{}
	once    sync.Once
}

func (h *holdEntry) stop() {
	h.once.Do(func() { close(h.release) })
}

type watchEntry struct {
	id   uint64
	key  string
	send chan string
}

type state struct {
	nextID       atomic.Uint64
	availability *acidcat.Watch[acidcat.Availability]
	switchState  *acidcat.Watch[catalog.FixtureSwitchSetState]
	mu           sync.Mutex
	holds        []*holdEntry
	watchers     []*watchEntry
	echoStarts   atomic.Int64
	ticksStarts  atomic.Int64
}

func newState() *state {
	return &state{
		availability: acidcat.NewWatch(acidcat.Available()),
		switchState:  acidcat.NewWatch(catalog.FixtureSwitchSetState{On: true}),
	}
}

func after(cursor string) int64 {
	if cursor == "" {
		return 1
	}
	v, err := strconv.ParseInt(cursor, 10, 64)
	if err != nil || v < 0 {
		return 1
	}
	return v + 1
}

func buildPage(in catalog.FixturePagesInput) catalog.FixturePagesOutput {
	cursor := ""
	if in.Cursor != nil {
		cursor = *in.Cursor
	}
	first := after(cursor)
	limit := 10
	if in.Limit != nil {
		limit = int(*in.Limit)
	}
	var matching []catalog.FixturePagesOutputItemsItem
	for n := first; n <= in.Count; n++ {
		parityIn := catalog.FixturePagesInputWhereItemParityOdd
		parityOut := catalog.FixturePagesOutputItemsItemParityOdd
		if n%2 == 0 {
			parityIn = catalog.FixturePagesInputWhereItemParityEven
			parityOut = catalog.FixturePagesOutputItemsItemParityEven
		}
		tagsIn := []catalog.FixturePagesInputWhereItemTags{}
		tagsOut := []catalog.FixturePagesOutputItemsItemTagsItem{}
		if n%3 == 0 {
			tagsIn = append(tagsIn, catalog.FixturePagesInputWhereItemTagsThree)
			tagsOut = append(tagsOut, catalog.FixturePagesOutputItemsItemTagsItemThree)
		}
		if n%5 == 0 {
			tagsIn = append(tagsIn, catalog.FixturePagesInputWhereItemTagsFive)
			tagsOut = append(tagsOut, catalog.FixturePagesOutputItemsItemTagsItemFive)
		}
		var note acidcat.Nullable[string]
		if n%4 == 0 {
			note = acidcat.Some("four")
		}
		keep := true
		for _, item := range in.Where {
			switch f := item.Filter.(type) {
			case catalog.FixturePagesInputWhereItemN:
				keep = keep && acidcat.Keeps(f.Op, f.Values, n)
			case catalog.FixturePagesInputWhereItemNote:
				keep = keep && acidcat.Keeps(f.Op, f.Values, note)
			case catalog.FixturePagesInputWhereItemParity2:
				keep = keep && acidcat.Keeps(f.Op, f.Values, parityIn)
			case catalog.FixturePagesInputWhereItemTags2:
				keep = keep && acidcat.KeepsList(f.Op, f.Values, tagsIn)
			}
		}
		if keep {
			matching = append(matching, catalog.FixturePagesOutputItemsItem{
				N:      n,
				Note:   note,
				Parity: parityOut,
				Tags:   tagsOut,
			})
		}
	}
	hasMore := len(matching) > limit
	items := matching
	if hasMore {
		items = matching[:limit]
	}
	if items == nil {
		items = []catalog.FixturePagesOutputItemsItem{}
	}
	var nextCursor acidcat.Nullable[string]
	if hasMore && len(items) > 0 {
		nextCursor = acidcat.Some(strconv.FormatInt(items[len(items)-1].N, 10))
	}
	return catalog.FixturePagesOutput{Items: items, NextCursor: nextCursor}
}

func loadSkill(name string) acidcat.Skill {
	skill, err := acidcat.ReadSkillDir(name, ${JSON.stringify(MCP_SKILLS_DIR)}+"/"+name)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	return skill
}

func hold(ctx context.Context, key string, call *acidcat.Call[*state, acidcat.NoFailure]) {
	s := call.Context()
	entry := &holdEntry{id: s.nextID.Add(1), key: key, release: make(chan struct{})}
	s.mu.Lock()
	s.holds = append(s.holds, entry)
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		for i, cur := range s.holds {
			if cur.id == entry.id {
		s.holds = append(s.holds[:i], s.holds[i+1:]...)
		break
			}
		}
		s.mu.Unlock()
	}()
	select {
	case <-entry.release:
	case <-ctx.Done():
	}
}

func main() {
	app, err := catalog.Application[*state]().
		Skill(loadSkill("fixture-guide")).
		Skill(loadSkill("fixture-other")).
		Capability(catalog.FixtureAttachmentInspect[*state]().Run(func(ctx context.Context, in catalog.FixtureAttachmentInspectInput, call *acidcat.Call[*state, catalog.FailureAttachmentUnavailable]) (catalog.FixtureAttachmentInspectOutput, error) {
			att, err := call.Attachments().Get(ctx, in.File)
			if err != nil {
				return catalog.FixtureAttachmentInspectOutput{}, err
			}
			if att == nil {
				return catalog.FixtureAttachmentInspectOutput{}, call.Fail(catalog.AttachmentUnavailable{})
			}
			data, err := att.ReadAll()
			if err != nil {
				return catalog.FixtureAttachmentInspectOutput{}, err
			}
			if in.Keep != nil && *in.Keep {
				if _, err := call.Attachments().Keep(ctx, in.File); err != nil {
					return catalog.FixtureAttachmentInspectOutput{}, err
				}
			}
			return catalog.FixtureAttachmentInspectOutput{
				Name:      att.Name,
				MediaType: att.MediaType,
				Size:      int64(len(data)),
				Sha256:    att.SHA256,
			}, nil
		})).
		Capability(catalog.FixtureAttachmentProduce[*state]().Run(func(ctx context.Context, in catalog.FixtureAttachmentProduceInput, call *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureAttachmentProduceOutput, error) {
			mediaType := "text/plain"
			if in.MediaType != nil && *in.MediaType != "" {
				mediaType = *in.MediaType
			}
			meta, err := call.Attachments().Put(ctx, acidcat.AttachmentPutInput{
				Name:      "output.txt",
				MediaType: mediaType,
				Body:      strings.NewReader(in.Text),
			})
			if err != nil {
				return catalog.FixtureAttachmentProduceOutput{}, err
			}
			return catalog.FixtureAttachmentProduceOutput{File: meta.Handle}, nil
		})).
		Capability(catalog.FixtureCheck[*state]().Run(func(_ context.Context, in catalog.FixtureCheckInput, _ *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureCheckOutput, error) {
			out := catalog.FixtureCheckOutput{Path: in.Path, Passed: in.Path == "good" || (in.Path == "warning" && (in.Strict == nil || !*in.Strict)), Line: 1}
			if in.Path == "invalid" {
				out.Line = 0
			}
			if !out.Passed && in.Path != "ordinary" {
				return verdict.Negative(out)
			}
			return verdict.Positive(out)
		})).
		Capability(catalog.FixtureCrash[*state]().Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[*state, acidcat.NoFailure]) (acidcat.NoOutput, error) {
			return acidcat.NoOutput{}, acidcat.NewDefect("secret internal detail")
		})).
		Capability(catalog.FixtureDocument[*state]().Run(func(_ context.Context, in catalog.FixtureDocumentInput, _ *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureDocumentOutput, error) {
			return in.Text, nil
		})).
		Capability(catalog.FixtureEcho[*state]().Run(func(_ context.Context, in catalog.FixtureEchoInput, call *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureEchoOutput, error) {
			call.Context().echoStarts.Add(1)
			return catalog.FixtureEchoOutput{Text: in.Text}, nil
		})).
		Capability(catalog.FixtureFlags[*state]().Run(func(_ context.Context, in catalog.FixtureFlagsInput, _ *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureFlagsOutput, error) {
			raw, err := json.Marshal(in)
			if err != nil {
				return catalog.FixtureFlagsOutput{}, err
			}
			var out catalog.FixtureFlagsOutput
			if err := json.Unmarshal(raw, &out); err != nil {
				return catalog.FixtureFlagsOutput{}, err
			}
			return out, nil
		})).
		Capability(catalog.FixtureFlagsets[*state]().Run(func(_ context.Context, in catalog.FixtureFlagsetsInput, _ *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureFlagsetsOutput, error) {
			raw, err := json.Marshal(in)
			if err != nil {
				return catalog.FixtureFlagsetsOutput{}, err
			}
			var out catalog.FixtureFlagsetsOutput
			if err := json.Unmarshal(raw, &out); err != nil {
				return catalog.FixtureFlagsetsOutput{}, err
			}
			return out, nil
		})).
		Capability(catalog.FixtureGuard[*state]().Run(func(_ context.Context, in catalog.FixtureGuardInput, _ *acidcat.Call[*state, acidcat.NoFailure]) (acidcat.NoOutput, error) {
			kind := acidcat.Kind(in.Kind)
			cf := acidcat.NewCallFailure(kind, "Guard rejected with "+string(kind)+".")
			if in.RetryAfterSeconds != nil {
				cf = cf.WithRetryAfterSeconds(uint64(*in.RetryAfterSeconds))
			}
			return acidcat.NoOutput{}, cf
		})).
		Capability(catalog.FixtureHeld[*state]().Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureHeldOutput, error) {
			s := call.Context()
			s.mu.Lock()
			keys := make([]string, 0, len(s.holds))
			for _, entry := range s.holds {
				keys = append(keys, entry.key)
			}
			s.mu.Unlock()
			return catalog.FixtureHeldOutput{Keys: keys}, nil
		})).
		Capability(catalog.FixtureHidden[*state]().Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[*state, acidcat.NoFailure]) (acidcat.NoOutput, error) {
			return acidcat.NoOutput{}, nil
		})).
		Capability(catalog.FixtureFinish[*state]().FinishAfterCancel().Run(func(ctx context.Context, in catalog.FixtureFinishInput, call *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureFinishOutput, error) {
			hold(ctx, in.Key, call)
			return catalog.FixtureFinishOutput{Key: in.Key}, nil
		})).
		Capability(catalog.FixtureHold[*state]().Run(func(ctx context.Context, in catalog.FixtureHoldInput, call *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureHoldOutput, error) {
			hold(ctx, in.Key, call)
			return catalog.FixtureHoldOutput{Key: in.Key}, nil
		})).
		Capability(catalog.FixtureNote[*state]().Run(func(_ context.Context, in catalog.FixtureNoteInput, _ *acidcat.Call[*state, acidcat.NoFailure]) (catalog.Note, error) {
			return in, nil
		})).
		Capability(catalog.FixturePages[*state]().Run(func(_ context.Context, in catalog.FixturePagesInput, _ *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixturePagesOutput, error) {
			return buildPage(in), nil
		})).
		Capability(catalog.FixtureRaw[*state]().Run(func(_ context.Context, in catalog.FixtureRawInput, _ *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureRawInput, error) {
			return in, nil
		})).
		Capability(catalog.FixtureRead[*state]().Run(func(_ context.Context, in catalog.FixtureReadInput, _ *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureReadOutput, error) {
			return catalog.FixtureReadOutput{Data: in.Data, Text: in.Text}, nil
		})).
		Capability(catalog.FixtureFormat[*state]().Run(func(_ context.Context, in catalog.FixtureFormatInput, call *acidcat.Call[*state, catalog.FailureRefused]) (catalog.FixtureFormatOutput, error) {
			changed, text, refused := formatter.Format(in.Text, in.Path, in.Check != nil && *in.Check)
			if refused {
				return catalog.FixtureFormatOutput{}, call.Fail(catalog.Refused{Reason: "Refused."})
			}
			return catalog.FixtureFormatOutput{Changed: changed, Text: text}, nil
		})).
		Capability(catalog.FixtureRefuse[*state]().Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*state, catalog.FailureRefused]) (acidcat.NoOutput, error) {
			return acidcat.NoOutput{}, call.Fail(catalog.Refused{Reason: "Refused."})
		})).
		Capability(catalog.FixtureRelease[*state]().Run(func(_ context.Context, in catalog.FixtureReleaseInput, call *acidcat.Call[*state, acidcat.NoFailure]) (acidcat.NoOutput, error) {
			s := call.Context()
			s.mu.Lock()
			for _, entry := range s.holds {
				if entry.key == in.Key {
					entry.stop()
				}
			}
			s.mu.Unlock()
			return acidcat.NoOutput{}, nil
		})).
		Capability(catalog.FixtureRepeat[*state]().Run(func(_ context.Context, in catalog.FixtureRepeatInput, _ *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureRepeatOutput, error) {
			return catalog.FixtureRepeatOutput{Items: in.Items}, nil
		})).
		Capability(catalog.FixtureSignal[*state]().Run(func(_ context.Context, in catalog.FixtureSignalInput, call *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureSignalOutput, error) {
			s := call.Context()
			s.mu.Lock()
			var delivered int64
			for _, entry := range s.watchers {
				if entry.key == in.Key {
					select {
					case entry.send <- in.Value:
						delivered++
					default:
					}
				}
			}
			s.mu.Unlock()
			return catalog.FixtureSignalOutput{Delivered: delivered}, nil
		})).
		Capability(catalog.FixtureStarts[*state]().Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureStartsOutput, error) {
			s := call.Context()
			return catalog.FixtureStartsOutput{Echo: s.echoStarts.Load(), Ticks: s.ticksStarts.Load()}, nil
		})).
		Capability(catalog.FixtureSwitchSet[*state](func(s *state) *acidcat.Watcher[catalog.FixtureSwitchSetState] {
			return s.switchState.Subscribe()
		}).Run(func(_ context.Context, in catalog.FixtureSwitchSetInput, call *acidcat.Call[*state, acidcat.NoFailure]) (acidcat.NoOutput, error) {
			s := call.Context()
			if in.On {
				s.availability.Set(acidcat.Available())
			} else {
				s.availability.Set(acidcat.Unavailable("The switch is off."))
			}
			s.switchState.Set(catalog.FixtureSwitchSetState{On: in.On})
			return acidcat.NoOutput{}, nil
		})).
		Capability(catalog.FixtureToggle[*state]().Availability(func(s *state) *acidcat.Watcher[acidcat.Availability] {
			return s.availability.Subscribe()
		}).Run(func(_ context.Context, _ catalog.FixtureToggleInput, _ *acidcat.Call[*state, acidcat.NoFailure]) (acidcat.NoOutput, error) {
			return acidcat.NoOutput{}, nil
		})).
		Capability(catalog.FixtureWatching[*state]().Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*state, acidcat.NoFailure]) (catalog.FixtureWatchingOutput, error) {
			s := call.Context()
			s.mu.Lock()
			keys := make([]string, 0, len(s.watchers))
			for _, entry := range s.watchers {
				keys = append(keys, entry.key)
			}
			s.mu.Unlock()
			return catalog.FixtureWatchingOutput{Keys: keys}, nil
		})).
		Event(catalog.FixtureBroken[*state]().Subscribe(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Subscription[*state], emit func(acidcat.Emitted[catalog.FixtureBrokenPayload]) error) error {
			if err := emit(acidcat.Emit(catalog.FixtureBrokenPayload{N: 1})); err != nil {
				return err
			}
			return acidcat.NewDefect("secret internal detail")
		})).
		Event(catalog.FixtureEchoes[*state]().Subscribe(func(_ context.Context, in catalog.FixtureRawInput, _ *acidcat.Subscription[*state], emit func(acidcat.Emitted[catalog.FixtureRawInput]) error) error {
			return emit(acidcat.Emit(in))
		})).
		Event(catalog.FixtureGuarded[*state]().TrySubscribe(func(_ context.Context, in catalog.FixtureGuardedInput, _ *acidcat.Subscription[*state]) (func(context.Context, func(acidcat.Emitted[acidcat.NoPayload]) error) error, error) {
			kind := acidcat.Kind(in.Kind)
			cf := acidcat.NewCallFailure(kind, "Guard rejected event with "+string(kind)+".")
			if in.RetryAfterSeconds != nil {
				cf = cf.WithRetryAfterSeconds(uint64(*in.RetryAfterSeconds))
			}
			return nil, cf
		})).
		Event(catalog.FixtureSecret[*state]().Subscribe(func(ctx context.Context, _ acidcat.NoInput, _ *acidcat.Subscription[*state], _ func(acidcat.Emitted[acidcat.NoPayload]) error) error {
			<-ctx.Done()
			return nil
		})).
		Event(catalog.FixtureTicks[*state]().Subscribe(func(_ context.Context, in catalog.FixtureTicksInput, sub *acidcat.Subscription[*state], emit func(acidcat.Emitted[catalog.FixtureTicksPayload]) error) error {
			sub.Context().ticksStarts.Add(1)
			cursor, _ := sub.Cursor()
			start := after(cursor)
			for n := start; n <= in.Count; n++ {
				emitted := acidcat.Emit(catalog.FixtureTicksPayload{N: n}).
					EventID(strconv.FormatInt(n, 10)).
					Cursor(strconv.FormatInt(n, 10))
				if in.Gap != nil && *in.Gap == n {
					emitted = emitted.Truncated()
				}
				if err := emit(emitted); err != nil {
					return err
				}
			}
			return nil
		})).
		Event(catalog.FixtureWatch[*state]().Subscribe(func(ctx context.Context, in catalog.FixtureWatchInput, sub *acidcat.Subscription[*state], emit func(acidcat.Emitted[catalog.FixtureWatchPayload]) error) error {
			s := sub.Context()
			entry := &watchEntry{id: s.nextID.Add(1), key: in.Key, send: make(chan string, 32)}
			s.mu.Lock()
			s.watchers = append(s.watchers, entry)
			s.mu.Unlock()
			defer func() {
				s.mu.Lock()
				for i, cur := range s.watchers {
					if cur.id == entry.id {
						s.watchers = append(s.watchers[:i], s.watchers[i+1:]...)
						break
					}
				}
				s.mu.Unlock()
			}()
			for {
				select {
				case <-ctx.Done():
					return nil
				case value := <-entry.send:
					if err := emit(acidcat.Emit(catalog.FixtureWatchPayload{Key: in.Key, Value: value})); err != nil {
						return err
					}
				}
			}
		})).
		Build()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}

	opts := httpapi.DefaultOptions()
	opts.Base = "/api"
	opts.Attachments = &httpapi.AttachmentsOptions{
		Store:        acidcat.NewMemoryAttachmentStore(),
		MaximumBytes: 1_048_576,
	}
	surface := httpapi.NewSurface(app, newState(), opts)
	served, err := remote.Serve("127.0.0.1:0", []remote.Route{{Prefix: "/api", Handler: surface}})
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println(served.URL() + "/api")
	select {}
}
`;

describe("generated fixture declarations pass conform over HTTP for every core", { concurrency: 5 }, () => {
  test("core-ts", async (t) => {
    const folder = tempFolder(t, "generate-conform-ts-");
    generateFixture("ts", join(folder, "declarations.ts"));
    symlinkSync(AIRCON_NODE_MODULES, join(folder, "node_modules"));
    writeFileSync(join(folder, "server.ts"), TS_SERVER);
    const url = await startServer(t, process.execPath, [join(folder, "server.ts")], folder);
    const results = await conform({ http: url, signal: t.signal });
    assertConforms(results, "ts");
  });

  test("core-effect", async (t) => {
    const folder = tempFolder(t, "generate-conform-effect-");
    generateFixture("effect", join(folder, "declarations.ts"));
    symlinkSync(AIRCON_NODE_MODULES, join(folder, "node_modules"));
    writeFileSync(join(folder, "server.ts"), EFFECT_SERVER);
    const url = await startServer(t, process.execPath, [join(folder, "server.ts")], folder);
    const results = await conform({ http: url, signal: t.signal });
    assertConforms(results, "effect");
  });

  test("core-rust", async (t) => {
    const generated = join(RUST_HARNESS, "src", "catalog.rs");
    generateFixture("rust", generated);
    t.after(() => rmSync(generated, { force: true }));
    await runBuild("cargo", ["build", "--quiet", "--locked"], RUST_HARNESS);
    const binary = join(
      RUST_HARNESS,
      "target",
      "debug",
      process.platform === "win32" ? "generated-conform.exe" : "generated-conform",
    );
    const url = await startServer(t, binary, [], RUST_HARNESS, { ACID_CAT_SKILLS_DIR: MCP_SKILLS_DIR });
    const results = await conform({ http: url, signal: t.signal });
    assertConforms(results, "rust");
  });

  test("core-go", async (t) => {
    const folder = tempFolder(t, "generate-conform-go-");
    mkdirSync(join(folder, "catalog"));
    generateFixture("go", join(folder, "catalog", "catalog_generated.go"));
    copyFileSync(join(CORE_GO, "go.sum"), join(folder, "go.sum"));
    writeFileSync(
      join(folder, "go.mod"),
      `module generated

go 1.26.0

require github.com/Hebilicious/acidcat/packages/core-go v0.0.0

replace (
\tgithub.com/Hebilicious/acidcat/packages/catalog/go => ${CATALOG_GO}
\tgithub.com/Hebilicious/acidcat/packages/core-go => ${CORE_GO}
)
`,
    );
    writeFileSync(join(folder, "main.go"), GO_MAIN);
    const binary = join(folder, process.platform === "win32" ? "server.exe" : "server");
    await runBuild("go", ["build", "-mod=mod", "-o", binary, "."], folder);
    const url = await startServer(t, binary, [], folder);
    const results = await conform({ http: url, signal: t.signal });
    assertConforms(results, "go");
  });

  test("core-blood", async (t) => {
    const folder = tempFolder(t, "generate-conform-blood-");
    const generated = join(BLOOD_HARNESS, "acidcatgen", "catalog.blood");
    const expected = generateBlood(fixture, { namespace: "acidcat.suite.blood_harness.acidcatgen" });
    assert.equal(
      readFileSync(generated, "utf-8"),
      expected,
      "packages/core-suite/test/blood-harness/acidcatgen/catalog.blood is out of date with generateBlood(fixture)",
    );
    const binary = join(folder, process.platform === "win32" ? "server.exe" : "server");
    await runBuild(
      "blood",
      ["--db", ".blood", "build", "acidcat.suite.blood_harness.main", "-o", binary],
      WORKSPACE_ROOT,
    );
    const url = await startServer(t, binary, [], folder);
    const results = await conform({ http: url, signal: t.signal });
    assertConforms(results, "blood");
  });
});
