import { bundle, CallFailureError, isCallFailure, mcpToolAnnotations } from "@acid-cat/spec-ts";
import type { CatalogDocument, McpToolAnnotations, Outcome } from "@acid-cat/spec-ts";

type CallOptions = { readonly signal?: AbortSignal } | undefined;

interface Tool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: object;
  readonly annotations: McpToolAnnotations;
  readonly execute: (input: unknown, options?: CallOptions) => Promise<unknown>;
}

interface Host<T> {
  readonly registerTool: (tool: T, options: { readonly signal: AbortSignal }) => unknown;
}

export function webMcpTool(
  catalog: CatalogDocument,
  id: string,
  invoke: (input: unknown, options: CallOptions) => Promise<Outcome<unknown, unknown>>,
  calls: Set<Promise<unknown>>,
): Tool {
  const capability = catalog.capabilities[id];
  if (capability === undefined) throw new Error(`The catalog of the session has no capability ${id}.`);
  return {
    name: id,
    description: capability.description,
    inputSchema: bundle(capability.input ?? { type: "object" }, catalog.$defs ?? {}),
    annotations: mcpToolAnnotations(capability),
    execute: (input, options) => {
      const call = invoke(input, options).then((outcome) => {
        if (isCallFailure(outcome)) throw new CallFailureError(outcome);
        return outcome;
      });
      calls.add(call);
      void call.finally(() => calls.delete(call)).catch(() => undefined);
      return call;
    },
  };
}

export async function registerTools<T>(
  host: Host<T>,
  wanted: ReadonlySet<string>,
  registered: Map<string, AbortController>,
  toolFor: (id: string) => T,
  { signals, noMoreRegistrations }: { readonly signals: readonly AbortSignal[]; readonly noMoreRegistrations?: AbortSignal },
): Promise<void> {
  const added = new Map<string, AbortController>();
  try {
    for (const id of wanted) {
      if (registered.has(id)) continue;
      if (noMoreRegistrations?.aborted === true) break;
      const controller = new AbortController();
      added.set(id, controller);
      await host.registerTool(toolFor(id), { signal: AbortSignal.any([controller.signal, ...signals]) });
    }
  } catch (error) {
    for (const controller of added.values()) controller.abort();
    throw error;
  }
  for (const [id, controller] of added) registered.set(id, controller);
  for (const [id, controller] of registered) {
    if (!wanted.has(id)) {
      controller.abort();
      registered.delete(id);
    }
  }
}

export const registrationFailure = (error: unknown): string => (error instanceof Error ? error.message : "A tool could not be registered.");
