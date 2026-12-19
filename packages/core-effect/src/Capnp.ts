import { memoryAttachmentStore } from "@acid-cat/shared-ts/attachments";
import type { AttachmentStore } from "@acid-cat/shared-ts/attachments";
import { encodeJsonBytes } from "@acid-cat/shared-ts/capnp/acidcat-schema";
import type { WireCapabilityInfo, WireCapabilityUpdate } from "@acid-cat/shared-ts/capnp/acidcat-schema";
import { bindService } from "@acid-cat/shared-ts/capnp/bindings";
import type { CapnpBindings } from "@acid-cat/shared-ts/capnp/bindings";
import { createHttpCapnpCodec } from "@acid-cat/shared-ts/capnp/http-codec";
import type { HttpCapnpCodecOptions } from "@acid-cat/shared-ts/capnp/http-codec";
import type { HttpCapnpCodec } from "@acid-cat/shared-ts/http-capnp";
import { CapnpClient } from "@acid-cat/shared-ts/capnp/client";
import type { CapnpActiveCallHandle, CapnpAuthStatus, CapnpClientOptions } from "@acid-cat/shared-ts/capnp/client";
import { memoryCapnpTransportPair, webSocketCapnpTransport } from "@acid-cat/shared-ts/capnp/framing";
import type { BinaryWebSocketLike, CapnpConnectionTransport, CapnpLimits } from "@acid-cat/shared-ts/capnp/framing";
import { capnpAttachmentAdapter, serveCapnpConnection } from "@acid-cat/shared-ts/capnp/server";
import type {
  CapnpAuthDecision,
  CapnpAuthRequest,
  CapnpConnectionServerOptions,
  CapnpServedConnection,
  CapnpSessionAdapter,
} from "@acid-cat/shared-ts/capnp/server";
import { callFailure } from "@acid-cat/spec-ts";
import type { Availability, CapabilityUpdate, Occurrence, Outcome } from "@acid-cat/spec-ts";
import { Cause, Effect, Exit, Fiber, Layer, Option, Scope, Stream } from "effect";

import type * as App from "./App.ts";
import { answerWith } from "./internal/web.ts";
import type * as Provider from "./Provider.ts";
import type { IncomingRequest } from "./Remote.ts";
import * as Session from "./Session.ts";

export { parseCapnpBindings } from "@acid-cat/shared-ts/capnp/bindings";
export { createHttpCapnpCodec as httpCodec };
export { CapnpClient, memoryCapnpTransportPair, webSocketCapnpTransport };
export type {
  BinaryWebSocketLike,
  CapnpBindings,
  CapnpActiveCallHandle,
  CapnpAuthDecision,
  CapnpAuthRequest,
  CapnpAuthStatus,
  CapnpClientOptions,
  CapnpConnectionTransport,
  CapnpLimits,
  CapnpServedConnection,
  HttpCapnpCodec,
  HttpCapnpCodecOptions,
};

export interface AttachmentsOptions {
  readonly store?: AttachmentStore | undefined;
  readonly maximumBytes?: number | undefined;
  readonly owner?: ((auth: CapnpAuthRequest | undefined) => Effect.Effect<Option.Option<string>>) | undefined;
}

export interface Options {
  readonly bindings?: CapnpBindings | undefined;
  readonly target?: string | undefined;
  readonly mode?: "gate" | "direct" | undefined;
  readonly services?: "shared" | "per-request" | undefined;
  readonly limits?: CapnpLimits | undefined;
  readonly bufferLimit?: number | undefined;
  readonly batchLimit?: number | undefined;
  readonly eventBuffer?: number | undefined;
  readonly authTimeoutMs?: number | undefined;
  readonly attachmentChunkBytes?: number | undefined;
  readonly closing?: AbortSignal | undefined;
  readonly attachments?: AttachmentsOptions | undefined;
}

function requestFromAuth(auth: CapnpAuthRequest | undefined): Request {
  const headers = new Headers();
  if (auth !== undefined) {
    if (auth.bearerToken.length > 0) headers.set("authorization", `Bearer ${auth.bearerToken}`);
    for (const h of auth.metadata) {
      if (h.name.length > 0) headers.append(h.name, h.value);
    }
  }
  return new Request("http://capnp.local/", { headers });
}

function wireCapabilitiesOf<R>(
  session: Session.Session<R>,
  listed: ReadonlyArray<{ readonly id: string } & Availability>,
): WireCapabilityInfo[] {
  const catalogCaps = session.catalog.capabilities;
  return listed.map((item) => {
    const decl = catalogCaps[item.id];
    const availability: Availability = item.available ? { available: true } : { available: false, reason: item.reason };
    return {
      id: item.id,
      availability,
      hasState: decl?.state !== undefined,
      readOnly: decl?.readOnly,
      destructive: decl?.destructive,
      idempotent: decl?.idempotent,
    };
  });
}

function streamToAsyncIterable<A>(
  stream: Stream.Stream<A, Session.CallFailed>,
  run: <T, E>(effect: Effect.Effect<T, E, never>) => Promise<T>,
  signal: AbortSignal,
): AsyncIterable<A> {
  return {
    [Symbol.asyncIterator]() {
      const queue: A[] = [];
      let done = false;
      let failed: Error | undefined;
      let wake: (() => void) | undefined;
      const notify = () => {
        const fn = wake;
        wake = undefined;
        fn?.();
      };

      void run(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            Stream.runForEach(stream, (item) =>
              Effect.sync(() => {
                queue.push(item);
                notify();
              }),
            ),
            { startImmediately: true },
          );
          const onAbort = () => {
            void Effect.runFork(Fiber.interrupt(fiber));
          };
          if (signal.aborted) {
            onAbort();
          } else {
            signal.addEventListener("abort", onAbort, { once: true });
          }
          const exit = yield* Fiber.await(fiber).pipe(
            Effect.ensuring(Effect.sync(() => signal.removeEventListener("abort", onAbort))),
          );
          if (Exit.isFailure(exit)) {
            const err = Cause.findErrorOption(exit.cause);
            if (err._tag === "Some") {
              failed = new Error(err.value.message);
            } else if (!Cause.hasInterruptsOnly(exit.cause)) {
              failed = new Error("Subscription failed.");
            }
          }
          done = true;
          notify();
        }),
      );

      return {
        next: async () => {
          while (queue.length === 0 && !done && failed === undefined) {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
          if (queue.length > 0) {
            const value = queue.shift();
            if (value !== undefined) return { value, done: false };
          }
          if (failed !== undefined) {
            const err = failed;
            failed = undefined;
            throw err;
          }
          return { value: undefined, done: true };
        },
      };
    },
  };
}

export function serverOptions<R, E>(
  app: App.App<R>,
  layer: Layer.Layer<R, E, IncomingRequest>,
  options: Options = {},
): CapnpConnectionServerOptions {
  const attachmentStore = options.attachments === undefined ? undefined : (options.attachments.store ?? memoryAttachmentStore());
  const mode = options.mode ?? "gate";
  const { openContext } = answerWith(layer, options.services);

  const openFor = async (auth: CapnpAuthRequest | undefined): Promise<CapnpAuthDecision> => {
    const req = requestFromAuth(auth);
    const opened = await openContext(req);
    if ("refusal" in opened) {
      return { refused: true, status: opened.refusal.status, message: opened.refusal.message };
    }
    const scope = Effect.runSync(Scope.make());
    const ownerOpt =
      attachmentStore === undefined || options.attachments?.owner === undefined
        ? Option.none<string>()
        : await Effect.runPromise(options.attachments.owner(auth));
    const owner = Option.isSome(ownerOpt) ? ownerOpt.value : undefined;

    const session = await opened.run(
      Session.make(app, {
        target: options.target ?? "api",
        ...(options.eventBuffer === undefined ? {} : { eventBuffer: options.eventBuffer }),
        ...(attachmentStore === undefined
          ? {}
          : {
              attachments: attachmentStore,
              ...(owner === undefined ? {} : { attachmentOwner: owner }),
              releaseAttachmentsOnClose: true,
            }),
      }).pipe(Scope.provide(scope)),
    );

    const run = <T, Err>(effect: Effect.Effect<T, Err, R>) => opened.run(effect);

    const adapter: CapnpSessionAdapter = {
      listCapabilities: async () => {
        const result = await run(Effect.result(session.capabilities));
        if (result._tag === "Failure") return [];
        return wireCapabilitiesOf(session, result.success);
      },
      listEvents: () => Object.keys(session.catalog.events ?? {}),
      invoke: async (id, input, signal) => {
        if (signal.aborted) return callFailure("cancelled", "The call was cancelled.");
        let settled: Outcome<unknown, unknown> | undefined;
        await run(
          Effect.gen(function* () {
            const fiber = yield* Effect.forkChild(
              Effect.uninterruptible(
                Effect.flatMap(
                  Effect.exit(session.invoke(id, input)),
                  (exit) =>
                    Effect.sync(() => {
                      if (Exit.isSuccess(exit)) settled = exit.value;
                    }),
                ),
              ),
              { startImmediately: true },
            );
            const onAbort = () => {
              void Effect.runFork(Fiber.interrupt(fiber));
            };
            signal.addEventListener("abort", onAbort, { once: true });
            yield* Fiber.await(fiber).pipe(
              Effect.ensuring(Effect.sync(() => signal.removeEventListener("abort", onAbort))),
            );
          }),
        );
        return settled ?? callFailure("cancelled", "The call was cancelled.");
      },
      subscribe: async (id, input, resume, signal) => {
        const subScope = Effect.runSync(Scope.make());
        const started = await run(Effect.result(session.subscribe(id, input, resume).pipe(Scope.provide(subScope))));
        if (started._tag === "Failure") {
          await Effect.runPromise(Scope.close(subScope, Exit.void));
          return { ok: false, failure: started.failure };
        }
        const rawStream = started.success.pipe(
          Stream.ensuring(Scope.close(subScope, Exit.void)),
        );
        return {
          ok: true,
          stream: streamToAsyncIterable<Occurrence>(rawStream, (eff) => run(eff), signal),
        };
      },
      getState: async (id) => {
        const result = await run(Effect.result(session.readState(id)));
        if (result._tag === "Failure") return { ok: false, failure: result.failure };
        return { ok: true, value: result.success };
      },
      watchCapabilities: async (signal) => {
        const watchScope = Effect.runSync(Scope.make());
        const started = await run(Effect.result(session.observe.pipe(Scope.provide(watchScope))));
        if (started._tag === "Failure") {
          await Effect.runPromise(Scope.close(watchScope, Exit.void));
          return { ok: false, failure: started.failure };
        }
        const mapped = started.success.pipe(
          Stream.map((update: CapabilityUpdate): WireCapabilityUpdate =>
            update.type === "availability"
              ? { tag: "availability", capabilities: wireCapabilitiesOf(session, update.capabilities) }
              : { tag: "state", id: update.id, valueBytes: encodeJsonBytes(update.value) },
          ),
          Stream.ensuring(Scope.close(watchScope, Exit.void)),
        );
        return {
          ok: true,
          stream: streamToAsyncIterable<WireCapabilityUpdate>(mapped, (eff) => run(eff), signal),
        };
      },
      attachments:
        session.attachments === undefined
          ? undefined
          : capnpAttachmentAdapter(session.attachments, options.attachments?.maximumBytes),
      close: async () => {
        await Effect.runPromise(Scope.close(scope, Exit.void));
        await opened.release();
      },
    };

    return { refused: false, session: adapter };
  };

  return {
    mode,
    service: bindService(options, app.capabilities),
    limits: options.limits,
    batchLimit: options.batchLimit,
    bufferLimit: options.bufferLimit ?? options.eventBuffer,
    authTimeoutMs: options.authTimeoutMs,
    attachmentChunkBytes: options.attachmentChunkBytes,
    closing: options.closing,
    authenticate: mode === "gate" ? (auth) => openFor(auth) : undefined,
    openDirectSession:
      mode === "direct"
        ? async () => {
            const decision = await openFor(undefined);
            if (decision.refused) throw new Error(decision.message);
            return decision.session;
          }
        : undefined,
  };
}

export function serveTransport<R, E>(
  transport: CapnpConnectionTransport,
  app: App.App<R>,
  layer: Layer.Layer<R, E, IncomingRequest>,
  options: Options = {},
): CapnpServedConnection {
  return serveCapnpConnection(transport, serverOptions(app, layer, options));
}

export function connectTransport(
  transport: CapnpConnectionTransport,
  options?: CapnpClientOptions,
): Effect.Effect<CapnpClient, never, Scope.Scope> {
  return Effect.acquireRelease(
    Effect.sync(() => new CapnpClient(transport, options)),
    (client) => Effect.promise(() => client.close()),
  );
}

export function provider(client: CapnpClient): Provider.Shape {
  return {
    capabilities: Effect.tryPromise({
      try: async () => {
        const listed = await client.listCapabilities();
        return listed.map((c) => (c.availability.available ? { id: c.id, available: true as const } : { id: c.id, available: false as const, reason: c.availability.reason }));
      },
      catch: (error) => new Session.CallFailed(callFailure("unavailable", error instanceof Error ? error.message : String(error))),
    }),
    invoke: (id, input) =>
      Effect.promise((signal) => client.invoke(id, input, signal)),
    subscribe: (id, input, resume) =>
      Effect.acquireRelease(
        Effect.tryPromise({
          try: () => client.subscribe(id, input, resume),
          catch: (error) => new Session.CallFailed(callFailure("unavailable", error instanceof Error ? error.message : String(error))),
        }).pipe(
          Effect.flatMap((started) =>
            started.ok ? Effect.succeed(started) : Effect.fail(new Session.CallFailed(started.failure)),
          ),
        ),
        (started) => Effect.promise(() => started.cancel()),
      ).pipe(
        Effect.map((started) =>
          Stream.fromAsyncIterable(
            started.stream,
            (error) => new Session.CallFailed(callFailure("internal", error instanceof Error ? error.message : String(error))),
          ),
        ),
      ),
    readState: (id) =>
      Effect.tryPromise({
        try: () => client.getState(id),
        catch: (error) => new Session.CallFailed(callFailure("unavailable", error instanceof Error ? error.message : String(error))),
      }).pipe(
        Effect.flatMap((res) => (res.ok ? Effect.succeed(res.value) : Effect.fail(new Session.CallFailed(res.failure)))),
      ),
  };
}
