import { systemClock } from "./clock.ts";
import type { Clock } from "./clock.ts";

export type Pulled<Value> =
  | { readonly idle: true }
  | { readonly step: IteratorResult<Value, unknown> }
  | { readonly error: unknown };

export function idlePuller<Value>(iterator: AsyncIterator<Value, unknown>, idleMs: number, clock: Clock = systemClock): () => Promise<Pulled<Value>> {
  let nextKeptAcrossIdlePulls: Promise<Pulled<Value>> | undefined;
  return async () => {
    const next = (nextKeptAcrossIdlePulls ??= iterator.next().then(
      (step): Pulled<Value> => ({ step }),
      (error: unknown): Pulled<Value> => ({ error }),
    ));
    let cancel = () => {};
    const idle = new Promise<Pulled<Value>>((resolve) => {
      cancel = clock.schedule(() => resolve({ idle: true }), idleMs);
    });
    try {
      const pulled = await Promise.race([next, idle]);
      if (!("idle" in pulled)) nextKeptAcrossIdlePulls = undefined;
      return pulled;
    } finally {
      cancel();
    }
  };
}

export function textStream(produce: () => Promise<readonly string[] | undefined>, cancel: () => void, release: () => Promise<void>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let released = false;
  // A ReadableStream can call `cancel` while a `pull` still waits for `produce`.
  let cancelled = false;
  const releaseOnce = async () => {
    if (released) return;
    released = true;
    await release();
  };
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let messages: readonly string[] | undefined;
        try {
          messages = await produce();
        } catch (error) {
          if (!cancelled) controller.error(error);
          await releaseOnce();
          return;
        }
        if (cancelled) return;
        if (messages === undefined) {
          controller.close();
          await releaseOnce();
          return;
        }
        controller.enqueue(encoder.encode(messages.join("")));
      },
      async cancel() {
        cancelled = true;
        cancel();
        await releaseOnce();
      },
    },
    { highWaterMark: 0 },
  );
}
