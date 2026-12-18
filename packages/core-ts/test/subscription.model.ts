import { setup, types } from "xstate";

export const SUBSCRIPTION_BUFFER_LIMIT = 2;
export const STREAM_HEARTBEAT_MS = 1000;

export interface SubscriptionContext {
  readonly buffer: readonly number[];
  readonly dropped: boolean;
  readonly delivered: readonly { readonly n: number; readonly truncated: boolean }[];
  readonly terminal: "none" | "done" | "error";
  readonly ending: "none" | "complete" | "fail";
  readonly nextValue: number;
}

const initialSubContext: SubscriptionContext = {
  buffer: [],
  dropped: false,
  delivered: [],
  terminal: "none",
  ending: "none",
  nextValue: 1,
};

export const subscriptionModel = setup({
  schemas: {
    context: types<SubscriptionContext>(),
    events: {
      EMIT: types<Record<never, never>>(),
      PULL: types<Record<never, never>>(),
      COMPLETE: types<Record<never, never>>(),
      FAIL: types<Record<never, never>>(),
      CANCEL: types<Record<never, never>>(),
    },
  },
}).createMachine({
  id: "coreTsSubscription",
  context: initialSubContext,
  initial: "running",
  states: {
    running: {
      on: {
        EMIT: ({ context }) => {
          const appended = [...context.buffer, context.nextValue];
          const overflowed = appended.length > SUBSCRIPTION_BUFFER_LIMIT;
          return {
            context: {
              ...context,
              buffer: overflowed ? appended.slice(-SUBSCRIPTION_BUFFER_LIMIT) : appended,
              dropped: context.dropped || overflowed,
              nextValue: context.nextValue + 1,
            },
          };
        },
        PULL: ({ context }) => {
          const [head, ...rest] = context.buffer;
          if (head === undefined) return undefined;
          return {
            context: {
              ...context,
              buffer: rest,
              dropped: false,
              delivered: [...context.delivered, { n: head, truncated: context.dropped }],
            },
          };
        },
        COMPLETE: ({ context }) => ({
          target: "draining",
          context: { ...context, ending: "complete" },
        }),
        FAIL: ({ context }) => ({
          target: "draining",
          context: { ...context, ending: "fail" },
        }),
        CANCEL: ({ context }) => ({
          target: "closed",
          context: { ...context, buffer: [], dropped: false, terminal: "done" },
        }),
      },
    },
    draining: {
      on: {
        PULL: ({ context }) => {
          const [head, ...rest] = context.buffer;
          if (head !== undefined) {
            return {
              context: {
                ...context,
                buffer: rest,
                dropped: false,
                delivered: [...context.delivered, { n: head, truncated: context.dropped }],
              },
            };
          }
          return {
            target: "closed",
            context: {
              ...context,
              terminal: context.ending === "fail" ? "error" : "done",
            },
          };
        },
        CANCEL: ({ context }) => ({
          target: "closed",
          context: { ...context, buffer: [], dropped: false, terminal: "done" },
        }),
      },
    },
    closed: {},
  },
});

export interface HeartbeatContext {
  readonly lastCursor: string | null;
  readonly heartbeats: number;
  readonly activeNotices: number;
  readonly eventsDelivered: number;
  readonly endKind: "none" | "complete" | "terminated";
  readonly nextCursor: number;
}

const initialHeartbeatContext: HeartbeatContext = {
  lastCursor: null,
  heartbeats: 0,
  activeNotices: 0,
  eventsDelivered: 0,
  endKind: "none",
  nextCursor: 1,
};

export const mcpHeartbeatModel = setup({
  schemas: {
    context: types<HeartbeatContext>(),
    events: {
      PULL_ACTIVE: types<Record<never, never>>(),
      IDLE_HEARTBEAT: types<Record<never, never>>(),
      EMIT_EVENT: types<Record<never, never>>(),
      EMIT_TRUNCATED: types<Record<never, never>>(),
      COMPLETE: types<Record<never, never>>(),
      FAIL: types<Record<never, never>>(),
    },
  },
}).createMachine({
  id: "mcpEventStreamHeartbeat",
  context: initialHeartbeatContext,
  initial: "start",
  states: {
    start: {
      on: {
        PULL_ACTIVE: ({ context }) => ({
          target: "open",
          context: { ...context, activeNotices: context.activeNotices + 1 },
        }),
      },
    },
    open: {
      on: {
        IDLE_HEARTBEAT: ({ context }) => ({
          context: { ...context, heartbeats: context.heartbeats + 1 },
        }),
        EMIT_EVENT: ({ context }) => ({
          context: {
            ...context,
            lastCursor: `c${context.nextCursor}`,
            eventsDelivered: context.eventsDelivered + 1,
            nextCursor: context.nextCursor + 1,
          },
        }),
        EMIT_TRUNCATED: ({ context }) => ({
          context: {
            ...context,
            lastCursor: `c${context.nextCursor}`,
            activeNotices: context.activeNotices + 1,
            eventsDelivered: context.eventsDelivered + 1,
            nextCursor: context.nextCursor + 1,
          },
        }),
        COMPLETE: ({ context }) => ({
          target: "ended",
          context: { ...context, endKind: "complete" },
        }),
        FAIL: ({ context }) => ({
          target: "ended",
          context: { ...context, endKind: "terminated" },
        }),
      },
    },
    ended: {},
  },
});
