import { HTTP_WS_CLOSE_CODES } from "@acid-cat/spec-ts";
import { setup, types } from "xstate";

export interface WsServerContext {
  readonly activeSubs: readonly string[];
  readonly closeCode: number | null;
  readonly pongs: number;
  readonly deliveredA: number;
  readonly completedByServer: readonly string[];
  readonly sessionClosed: boolean;
  readonly sessionReleased: boolean;
}

const initialWsServerContext: WsServerContext = {
  activeSubs: [],
  closeCode: null,
  pongs: 0,
  deliveredA: 0,
  completedByServer: [],
  sessionClosed: false,
  sessionReleased: false,
};

export const wsServerModel = setup({
  schemas: {
    context: types<WsServerContext>(),
    events: {
      PING: types<Record<never, never>>(),
      INIT_ACCEPT: types<Record<never, never>>(),
      INIT_REFUSE: types<Record<never, never>>(),
      SUBSCRIBE_A: types<Record<never, never>>(),
      SUBSCRIBE_B: types<Record<never, never>>(),
      EMIT_A: types<Record<never, never>>(),
      COMPLETE_SUB_A: types<Record<never, never>>(),
      COMPLETE_UNKNOWN: types<Record<never, never>>(),
      PROVIDER_COMPLETE_A: types<Record<never, never>>(),
      SERVER_CLOSE: types<Record<never, never>>(),
      CLIENT_CLOSE: types<Record<never, never>>(),
    },
  },
}).createMachine({
  id: "httpWsServer",
  context: initialWsServerContext,
  initial: "waitingInit",
  states: {
    waitingInit: {
      on: {
        PING: ({ context }) => ({
          context: { ...context, pongs: context.pongs + 1 },
        }),
        INIT_ACCEPT: { target: "ready" },
        INIT_REFUSE: ({ context }) => ({
          target: "closed",
          context: { ...context, closeCode: 4403 },
        }),
        SUBSCRIBE_A: ({ context }) => ({
          target: "closed",
          context: { ...context, closeCode: HTTP_WS_CLOSE_CODES.unauthorized },
        }),
        SUBSCRIBE_B: ({ context }) => ({
          target: "closed",
          context: { ...context, closeCode: HTTP_WS_CLOSE_CODES.unauthorized },
        }),
        COMPLETE_SUB_A: ({ context }) => ({
          target: "closed",
          context: { ...context, closeCode: HTTP_WS_CLOSE_CODES.unauthorized },
        }),
        COMPLETE_UNKNOWN: ({ context }) => ({
          target: "closed",
          context: { ...context, closeCode: HTTP_WS_CLOSE_CODES.unauthorized },
        }),
        SERVER_CLOSE: ({ context }) => ({
          target: "closed",
          context: { ...context, closeCode: HTTP_WS_CLOSE_CODES.normal },
        }),
        CLIENT_CLOSE: { target: "closed" },
      },
    },
    ready: {
      on: {
        PING: ({ context }) => ({
          context: { ...context, pongs: context.pongs + 1 },
        }),
        INIT_ACCEPT: ({ context }) => ({
          target: "closed",
          context: {
            ...context,
            activeSubs: [],
            closeCode: HTTP_WS_CLOSE_CODES.tooManyInits,
            sessionClosed: true,
            sessionReleased: true,
          },
        }),
        INIT_REFUSE: ({ context }) => ({
          target: "closed",
          context: {
            ...context,
            activeSubs: [],
            closeCode: HTTP_WS_CLOSE_CODES.tooManyInits,
            sessionClosed: true,
            sessionReleased: true,
          },
        }),
        SUBSCRIBE_A: ({ context }) =>
          context.activeSubs.includes("s1")
            ? {
                target: "closed",
                context: {
                  ...context,
                  activeSubs: [],
                  closeCode: HTTP_WS_CLOSE_CODES.subscriberAlreadyExists,
                  sessionClosed: true,
                  sessionReleased: true,
                },
              }
            : {
                context: { ...context, activeSubs: [...context.activeSubs, "s1"].sort() },
              },
        SUBSCRIBE_B: ({ context }) =>
          context.activeSubs.includes("s2")
            ? {
                target: "closed",
                context: {
                  ...context,
                  activeSubs: [],
                  closeCode: HTTP_WS_CLOSE_CODES.subscriberAlreadyExists,
                  sessionClosed: true,
                  sessionReleased: true,
                },
              }
            : {
                context: { ...context, activeSubs: [...context.activeSubs, "s2"].sort() },
              },
        EMIT_A: ({ context }) =>
          context.activeSubs.includes("s1")
            ? { context: { ...context, deliveredA: context.deliveredA + 1 } }
            : undefined,
        COMPLETE_SUB_A: ({ context }) =>
          context.activeSubs.includes("s1")
            ? { context: { ...context, activeSubs: context.activeSubs.filter((id) => id !== "s1") } }
            : undefined,
        COMPLETE_UNKNOWN: {},
        PROVIDER_COMPLETE_A: ({ context }) =>
          context.activeSubs.includes("s1")
            ? {
                context: {
                  ...context,
                  activeSubs: context.activeSubs.filter((id) => id !== "s1"),
                  completedByServer: [...context.completedByServer, "s1"].sort(),
                },
              }
            : undefined,
        SERVER_CLOSE: ({ context }) => ({
          target: "closed",
          context: {
            ...context,
            activeSubs: [],
            closeCode: HTTP_WS_CLOSE_CODES.normal,
            completedByServer: [...context.completedByServer, ...context.activeSubs].sort(),
            sessionClosed: true,
            sessionReleased: true,
          },
        }),
        CLIENT_CLOSE: ({ context }) => ({
          target: "closed",
          context: {
            ...context,
            activeSubs: [],
            closeCode: null,
            sessionClosed: true,
            sessionReleased: true,
          },
        }),
      },
    },
    closed: {},
  },
});

export interface WsPoolContext {
  readonly activeSubs: readonly string[];
  readonly totalConnections: number;
  readonly receivedA: number;
  readonly receivedB: number;
  readonly failedDrops: number;
}

const initialPoolContext: WsPoolContext = {
  activeSubs: [],
  totalConnections: 0,
  receivedA: 0,
  receivedB: 0,
  failedDrops: 0,
};

export const wsPoolModel = setup({
  schemas: {
    context: types<WsPoolContext>(),
    events: {
      SUBSCRIBE_A: types<Record<never, never>>(),
      SUBSCRIBE_B: types<Record<never, never>>(),
      EMIT_A: types<Record<never, never>>(),
      EMIT_B: types<Record<never, never>>(),
      CANCEL_A: types<Record<never, never>>(),
      CANCEL_B: types<Record<never, never>>(),
      DROP_SOCKET: types<Record<never, never>>(),
    },
  },
}).createMachine({
  id: "httpWsPool",
  context: initialPoolContext,
  initial: "idle",
  states: {
    idle: {
      on: {
        SUBSCRIBE_A: ({ context }) => ({
          target: "connected",
          context: {
            ...context,
            activeSubs: ["a"],
            totalConnections: context.totalConnections + 1,
          },
        }),
        SUBSCRIBE_B: ({ context }) => ({
          target: "connected",
          context: {
            ...context,
            activeSubs: ["b"],
            totalConnections: context.totalConnections + 1,
          },
        }),
      },
    },
    connected: {
      on: {
        SUBSCRIBE_A: ({ context }) =>
          context.activeSubs.includes("a")
            ? undefined
            : { context: { ...context, activeSubs: [...context.activeSubs, "a"].sort() } },
        SUBSCRIBE_B: ({ context }) =>
          context.activeSubs.includes("b")
            ? undefined
            : { context: { ...context, activeSubs: [...context.activeSubs, "b"].sort() } },
        EMIT_A: ({ context }) =>
          context.activeSubs.includes("a")
            ? { context: { ...context, receivedA: context.receivedA + 1 } }
            : undefined,
        EMIT_B: ({ context }) =>
          context.activeSubs.includes("b")
            ? { context: { ...context, receivedB: context.receivedB + 1 } }
            : undefined,
        CANCEL_A: ({ context }) => {
          if (!context.activeSubs.includes("a")) return undefined;
          const remaining = context.activeSubs.filter((name) => name !== "a");
          return {
            target: remaining.length === 0 ? "idle" : "connected",
            context: { ...context, activeSubs: remaining },
          };
        },
        CANCEL_B: ({ context }) => {
          if (!context.activeSubs.includes("b")) return undefined;
          const remaining = context.activeSubs.filter((name) => name !== "b");
          return {
            target: remaining.length === 0 ? "idle" : "connected",
            context: { ...context, activeSubs: remaining },
          };
        },
        DROP_SOCKET: ({ context }) => ({
          target: "idle",
          context: {
            ...context,
            activeSubs: [],
            failedDrops: context.failedDrops + context.activeSubs.length,
          },
        }),
      },
    },
  },
});
