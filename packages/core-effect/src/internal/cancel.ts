import { CallFailureError, callFailure } from "@acid-cat/spec-ts";
import type { CallFailure } from "@acid-cat/spec-ts";
import { Cause, Effect, Exit } from "effect";
import type { Context } from "effect";

const cancelled = callFailure("cancelled", "The call was cancelled.");

export const cancelOnAbort =
  (signal: AbortSignal) =>
  <A>(call: Effect.Effect<A>): Effect.Effect<A | CallFailure> =>
    Effect.suspend(() => (signal.aborted ? Effect.succeed(cancelled) : Effect.raceFirst(call, aborted(signal))));

const aborted = (signal: AbortSignal) =>
  Effect.callback<CallFailure>((resume) => {
    const cancel = () => resume(Effect.succeed(cancelled));
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", cancel));
  });

// Effect ends an interrupted fiber as interrupted, also when the session gives the outcome of a call that finished
// after the interrupt. The session waits for its calls in interruptible regions, so the runner takes the exit in a
// region that an interrupt does not stop.
export const runner =
  (lifetime: AbortSignal, context: Context.Context<never>) =>
  <A>(effect: Effect.Effect<A, unknown>, options: { readonly signal?: AbortSignal | undefined } | undefined): Promise<A> => {
    const signal = AbortSignal.any([lifetime, ...(options?.signal ? [options.signal] : [])]);
    if (signal.aborted) return Promise.reject(new CallFailureError(cancelled));
    return new Promise<A>((resolve, reject) => {
      const settle = (exit: Exit.Exit<A, unknown>) => {
        if (Exit.isSuccess(exit)) resolve(exit.value);
        else reject(Cause.hasInterruptsOnly(exit.cause) ? new CallFailureError(cancelled) : Cause.squash(exit.cause));
      };
      Effect.runForkWith(context)(Effect.uninterruptible(Effect.flatMap(Effect.exit(effect), (exit) => Effect.sync(() => settle(exit)))), { signal });
    });
  };
