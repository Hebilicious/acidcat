import { closingSignal, servedUntil, serverClosing } from "@acid-cat/shared-ts/server-closing";
import { SSE_MEDIA_TYPE } from "@acid-cat/spec-ts";
import { Cause, Effect, Exit, Layer, ManagedRuntime, Scope } from "effect";

import { headOf, IncomingRequest, Refusal, refusalResponse } from "../Remote.ts";
import type { ResponseDecoration } from "../Remote.ts";

export type Keep = (holder: Scope.Scope) => Effect.Effect<void>;

export const keepNothing: Keep = () => Effect.void;

export function servedLike(copy: Request, request: Request): Request {
  const closing = serverClosing(request);
  return closing === undefined ? copy : servedUntil(copy, closing);
}

export function answerWith<R, E>(layer: Layer.Layer<R, E, IncomingRequest>, services: "shared" | "per-request" | undefined) {
  const runtime = services === "per-request" ? undefined : ManagedRuntime.make(Layer.provide(layer, Layer.succeed(IncomingRequest, noRequest)));
  const buildPerRequest = async (request: Request) => {
    const servicesScope = Effect.runSync(Scope.make());
    const built = await Effect.runPromiseExit(Layer.buildWithScope(layer, servicesScope).pipe(Effect.provideService(IncomingRequest, headOf(request))));
    if (Exit.isFailure(built)) {
      await Effect.runPromise(Scope.close(servicesScope, built));
      const failure = Cause.findErrorOption(built.cause);
      if (failure._tag === "Some" && failure.value instanceof Refusal) return { _tag: "refusal", refusal: failure.value } as const;
      return { _tag: "cause", cause: built.cause } as const;
    }
    return { _tag: "ok", servicesScope, context: built.value } as const;
  };
  const answer = async <AE>(request: Request, answer: (scope: Scope.Closeable, keep: Keep) => Effect.Effect<Response, AE, R>): Promise<Response> => {
    const scope = Effect.runSync(Scope.make());
    if (runtime !== undefined) return runtime.runPromise(answer(scope, keepNothing));
    const opened = await buildPerRequest(request);
    if (opened._tag === "refusal") {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      return refusalResponse(opened.refusal);
    }
    if (opened._tag === "cause") {
      await Effect.runPromise(Scope.close(scope, Exit.failCause(opened.cause)));
      return Effect.runPromise(Effect.failCause(opened.cause));
    }
    let holders = 1;
    const release = Effect.suspend(() => {
      holders -= 1;
      return holders === 0 ? Scope.close(opened.servicesScope, Exit.void) : Effect.void;
    });
    Effect.runSync(Scope.addFinalizer(scope, release));
    const keep: Keep = (holder) =>
      Effect.suspend(() => {
        holders += 1;
        return Scope.addFinalizer(holder, release);
      });
    return Effect.runPromise(Effect.provideContext(answer(scope, keep), opened.context));
  };
  const openContext = async (
    request: Request,
  ): Promise<{ readonly refusal: Refusal } | { readonly run: <A, AE>(effect: Effect.Effect<A, AE, R>) => Promise<A>; readonly release: () => Promise<void> }> => {
    if (runtime !== undefined) {
      return {
        run: (effect) => runtime.runPromise(effect),
        release: () => Promise.resolve(),
      };
    }
    const opened = await buildPerRequest(request);
    if (opened._tag === "refusal") return { refusal: opened.refusal };
    if (opened._tag === "cause") return Effect.runPromise(Effect.failCause(opened.cause));
    return {
      run: (effect) => Effect.runPromise(Effect.provideContext(effect, opened.context)),
      release: () => Effect.runPromise(Scope.close(opened.servicesScope, Exit.void)),
    };
  };
  const dispose = async (): Promise<void> => {
    if (runtime !== undefined) await runtime.dispose();
  };
  return { answer, openContext, dispose };
}

const noRequest = { method: "", url: "", headers: new Headers() };

export interface Streaming {
  readonly streaming: Response;
}

export const decorateResponse =
  <R>(onResponse: ((response: ResponseDecoration) => Effect.Effect<void, never, R>) | undefined, request: Request) =>
  (answer: Response | Streaming): Effect.Effect<Response | Streaming, never, R> => {
    if (onResponse === undefined) return Effect.succeed(answer);
    const response = "streaming" in answer ? answer.streaming : answer;
    return Effect.gen(function* () {
      const contentType = response.headers.get("Content-Type");
      const headers = new Headers(response.headers);
      yield* onResponse({ request, status: response.status, headers });
      if (contentType !== null) headers.set("Content-Type", contentType);
      const decorated = new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      return "streaming" in answer ? { streaming: decorated } : decorated;
    });
  };

export const closeUnlessStreaming =
  (scope: Scope.Closeable) =>
  <E, R>(answer: Effect.Effect<Response | Streaming, E, R>): Effect.Effect<Response, E, R> =>
    answer.pipe(
      Effect.onExit((exit) => (Exit.isSuccess(exit) && "streaming" in exit.value ? Effect.void : Scope.close(scope, Exit.void))),
      Effect.map((each) => ("streaming" in each ? each.streaming : each)),
    );

/** A subscription that has not started fails as `cancelled`, and one that started ends as complete (spec/surfaces/README.md#remote-surfaces). */
export const closeWithServer = (request: Request, scope: Scope.Closeable, handlerClosing?: AbortSignal): Effect.Effect<void> =>
  Effect.suspend(() => {
    const closing = closingSignal(request, handlerClosing);
    if (closing === undefined) return Effect.void;
    if (closing.aborted) return Scope.close(scope, Exit.void);
    const close = () => Effect.runFork(Scope.close(scope, Exit.void));
    closing.addEventListener("abort", close, { once: true });
    return Scope.addFinalizer(scope, Effect.sync(() => closing.removeEventListener("abort", close)));
  });

export function eventStream(body: ReadableStream<Uint8Array>, request: Request, scope: Scope.Closeable): Streaming {
  request.signal.addEventListener("abort", () => Effect.runFork(Scope.close(scope, Exit.void)), { once: true });
  return { streaming: new Response(body, { status: 200, headers: { "Content-Type": SSE_MEDIA_TYPE, "Cache-Control": "no-store" } }) };
}
