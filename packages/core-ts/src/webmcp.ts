import { registerTools, registrationFailure, webMcpTool } from "@acid-cat/shared-ts/webmcp";
import type { McpToolAnnotations } from "@acid-cat/spec-ts";

import type { Observable } from "./app.ts";
import type { Session } from "./session.ts";

export interface ModelContextTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: object;
  readonly outputSchema: object;
  readonly annotations: McpToolAnnotations;
  readonly execute: (input: unknown, options?: { readonly signal?: AbortSignal }) => Promise<unknown>;
}

export interface ModelContext {
  readonly registerTool: (tool: ModelContextTool, options: { readonly signal: AbortSignal }) => unknown;
}

export type Phase = "loading" | "reconciling" | "ready" | "failed" | "closing" | "disposed";

export interface Status {
  readonly phase: Phase;
  readonly message: string | null;
}

export interface Installation {
  readonly status: Observable<Status>;
  /** Try the last failed update again. */
  readonly retry: () => void;
  /** Remove all tools, and wait for the calls in progress. */
  readonly dispose: () => Promise<void>;
}

export function findHost(): ModelContext | undefined {
  const scope: object = globalThis;
  const holders = ["document" in scope ? scope.document : undefined, "navigator" in scope ? scope.navigator : undefined];
  for (const holder of holders) {
    const candidate = typeof holder === "object" && holder !== null && "modelContext" in holder ? holder.modelContext : undefined;
    if (isModelContext(candidate)) return candidate;
  }
  return undefined;
}

function isModelContext(value: unknown): value is ModelContext {
  return typeof value === "object" && value !== null && "registerTool" in value && typeof value.registerTool === "function";
}

/** Register the capabilities of a session as tools. If there is no host, do nothing and return `undefined`. */
export function installWebMcp(session: Session, options: { readonly host?: ModelContext | undefined } = {}): Installation | undefined {
  const found = options.host ?? findHost();
  if (found === undefined) return undefined;
  const host: ModelContext = found;

  let status: Status = { phase: "loading", message: null };
  const listeners = new Set<(value: Status) => void>();
  const setStatus = (next: Status) => {
    status = next;
    listeners.forEach((listener) => listener(next));
  };

  const lifetime = new AbortController();
  const registered = new Map<string, AbortController>();
  const calls = new Set<Promise<unknown>>();
  let updating = false;
  let requestedDuringUpdate = false;

  const toolFor = (id: string): ModelContextTool =>
    webMcpTool(
      session.catalog,
      id,
      (input, callOptions) => session.invoke(id, input, { signal: AbortSignal.any([lifetime.signal, ...(callOptions?.signal ? [callOptions.signal] : [])]) }),
      calls,
    );

  async function pass(): Promise<void> {
    const wanted = new Set([...session.handles.values()].filter((handle) => handle.availability.getSnapshot().available).map((handle) => handle.id));
    await registerTools(host, wanted, registered, toolFor, { signals: [lifetime.signal] });
  }

  async function reconcile(): Promise<void> {
    if (lifetime.signal.aborted) return;
    if (updating) {
      requestedDuringUpdate = true;
      return;
    }
    updating = true;
    try {
      do {
        requestedDuringUpdate = false;
        setStatus({ phase: "reconciling", message: null });
        try {
          await pass();
          setStatus({ phase: "ready", message: null });
        } catch (error) {
          setStatus({ phase: "failed", message: registrationFailure(error) });
          requestedDuringUpdate = false;
        }
      } while (requestedDuringUpdate && !lifetime.signal.aborted);
    } finally {
      updating = false;
    }
  }

  const subscription = session.onChange(() => void reconcile());
  void reconcile();

  return {
    status: {
      getSnapshot: () => status,
      subscribe(listener) {
        listeners.add(listener);
        return { unsubscribe: () => listeners.delete(listener) };
      },
    },
    retry: () => void reconcile(),
    dispose: async () => {
      setStatus({ phase: "closing", message: null });
      subscription.unsubscribe();
      lifetime.abort();
      registered.clear();
      await Promise.allSettled(calls);
      setStatus({ phase: "disposed", message: null });
    },
  };
}
