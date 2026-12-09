import { createSession, httpHandler } from "@acid-cat/core-ts";
import type { Session } from "@acid-cat/core-ts";

import { aircon } from "../core-ts/aircon.ts";
import type { Context, Unit } from "../core-ts/aircon.ts";

export interface ApiOptions {
  readonly unit: Unit;
  readonly allowedOrigins?: readonly string[] | undefined;
}

export const openSession = (options: ApiOptions): Session<Context> =>
  createSession(aircon, { target: "api", context: { unit: options.unit } });

export const httpSurface = (options: ApiOptions, base: string) =>
  httpHandler(aircon, {
    allowedOrigins: options.allowedOrigins ?? [],
    context: { unit: options.unit },
    base,
    onResponse: ({ request, headers }) => {
      const requestId = request.headers.get("X-Request-Id");
      if (requestId !== null) headers.set("X-Request-Id", requestId);
    },
  });

/** True if the request comes from an origin that the API does not allow (spec/surfaces/README.md#remote-surfaces). */
export function foreignOrigin(request: Request, options: ApiOptions): boolean {
  const origin = request.headers.get("Origin");
  return origin !== null && !(options.allowedOrigins ?? []).includes(origin);
}

export const forbidden = () => new Response(null, { status: 403 });
