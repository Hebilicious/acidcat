import { callFailure, PUBLIC_ACCESS } from "@acid-cat/spec-ts";
import type { Access, CallFailure } from "@acid-cat/spec-ts";

export type Guard<C> = (context: C, id: string) => CallFailure | undefined;

export interface Authorization<C> {
  readonly scopes?: readonly string[] | undefined;
  readonly resolveScopes?: Readonly<Record<string, (context: C) => CallFailure | undefined>> | undefined;
  readonly guards?: Readonly<Record<string, readonly Guard<C>[]>> | undefined;
}

export function authorization<C>(app: Authorization<C>, context: C) {
  const cache = new Map<string, CallFailure | undefined>();
  const denied = () => callFailure("forbidden", "Access denied.");
  function evaluate(access: Access): CallFailure | undefined {
    if (typeof access === "string") {
      if (access === PUBLIC_ACCESS) return undefined;
      if (!cache.has(access)) {
        const resolve = app.resolveScopes?.[access];
        if (!app.scopes?.includes(access) || resolve === undefined || !Object.hasOwn(app.resolveScopes ?? {}, access)) return denied();
        cache.set(access, resolve(context));
      }
      return cache.get(access);
    }
    if ("all" in access) {
      if (access.all.length === 0) return denied();
      for (const child of access.all) {
        const failure = evaluate(child);
        if (failure !== undefined) return failure;
      }
      return undefined;
    }
    let failure: CallFailure | undefined;
    for (const child of access.any) {
      const result = evaluate(child);
      if (result === undefined) return undefined;
      if (failure === undefined || result.kind === "unauthenticated") failure = result;
    }
    return failure ?? denied();
  }
  return (access: Access | undefined, id?: string): CallFailure | undefined => {
    const failure = access === undefined ? (app.scopes === undefined ? undefined : denied()) : evaluate(access);
    if (failure !== undefined || id === undefined) return failure;
    if (app.guards === undefined || !Object.hasOwn(app.guards, id)) return undefined;
    for (const guard of app.guards[id] ?? []) {
      const result = guard(context, id);
      if (result !== undefined) return result;
    }
    return undefined;
  };
}
