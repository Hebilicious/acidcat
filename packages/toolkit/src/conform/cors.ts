import { CORS_CREDENTIAL_HEADERS, CORS_EXPOSE_HEADERS } from "@acid-cat/spec-ts";

import { expect, expectEqual, FORBIDDEN_ORIGIN } from "./check.ts";
import type { Checks } from "./check.ts";

export interface CorsActualRequest {
  readonly name: string;
  readonly status: number;
  readonly send: (signal: AbortSignal, headers: Record<string, string>) => Promise<Response>;
}

export interface CorsCheckOptions {
  readonly rule: string;
  readonly preflightUrl: string;
  readonly allowMethods: string;
  readonly allowOnNoOrigin?: string | undefined;
  readonly defaultAllowHeaders: string;
  readonly requestedHeaders: string;
  readonly allowedOrigin: string | undefined;
  readonly normalWithoutOrigin: (signal: AbortSignal) => Promise<Response>;
  readonly actualRequests: readonly CorsActualRequest[];
}

function varyTokens(response: Response): readonly string[] {
  const vary = response.headers.get("Vary");
  if (vary === null) return [];
  return vary
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry !== "");
}

function expectVaryIncludes(response: Response, required: readonly string[], what: string): void {
  const tokens = varyTokens(response);
  for (const name of required) {
    expect(tokens.includes(name.toLowerCase()), `${what}: Vary must include ${name}, got ${JSON.stringify(response.headers.get("Vary"))}`);
  }
}

export async function checkCors(checks: Checks, options: CorsCheckOptions): Promise<void> {
  await checks.run("OPTIONS from a disallowed origin is rejected with 403 and no Access-Control-Allow-Origin", options.rule, async (signal) => {
    const response = await fetch(options.preflightUrl, {
      method: "OPTIONS",
      headers: { Origin: FORBIDDEN_ORIGIN, "Access-Control-Request-Method": "POST" },
      signal,
    });
    try {
      expectEqual(response.status, 403, "status");
      expectEqual(response.headers.get("Cache-Control"), "no-store", "Cache-Control");
      expectEqual(response.headers.get("Access-Control-Allow-Origin"), null, "Access-Control-Allow-Origin");
    } finally {
      await response.body?.cancel();
    }
  });

  await checks.run("OPTIONS with no Origin header is rejected with 405", options.rule, async (signal) => {
    const response = await fetch(options.preflightUrl, { method: "OPTIONS", signal });
    try {
      expectEqual(response.status, 405, "status");
      expectEqual(response.headers.get("Allow"), options.allowOnNoOrigin ?? options.allowMethods, "Allow");
      expectEqual(response.headers.get("Cache-Control"), "no-store", "Cache-Control");
      expectEqual(response.headers.get("Access-Control-Allow-Origin"), null, "Access-Control-Allow-Origin");
    } finally {
      await response.body?.cancel();
    }
  });

  const { allowedOrigin } = options;
  if (allowedOrigin === undefined) return;

  await checks.run("OPTIONS preflight from an allowed origin answers 204 and echoes Access-Control-Request-Headers", options.rule, async (signal) => {
    const response = await fetch(options.preflightUrl, {
      method: "OPTIONS",
      headers: {
        Origin: allowedOrigin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": options.requestedHeaders,
      },
      signal,
    });
    expectEqual(response.status, 204, "status");
    expectEqual(await response.text(), "", "body");
    expectEqual(response.headers.get("Access-Control-Allow-Origin"), allowedOrigin, "Access-Control-Allow-Origin");
    expectEqual(response.headers.get("Access-Control-Allow-Methods"), options.allowMethods, "Access-Control-Allow-Methods");
    expectEqual(response.headers.get("Access-Control-Allow-Headers"), options.requestedHeaders, "Access-Control-Allow-Headers");
    expectEqual(response.headers.get("Access-Control-Expose-Headers"), CORS_EXPOSE_HEADERS, "Access-Control-Expose-Headers");
    expectEqual(response.headers.get("Access-Control-Allow-Credentials"), null, "default credentials");
    expectVaryIncludes(response, ["Origin", "Access-Control-Request-Headers"], "preflight");
  });

  await checks.run("OPTIONS preflight from an allowed origin with no Access-Control-Request-Headers answers 204 with default headers", options.rule, async (signal) => {
    const response = await fetch(options.preflightUrl, {
      method: "OPTIONS",
      headers: { Origin: allowedOrigin },
      signal,
    });
    expectEqual(response.status, 204, "status");
    expectEqual(await response.text(), "", "body");
    expectEqual(response.headers.get("Access-Control-Allow-Origin"), allowedOrigin, "Access-Control-Allow-Origin");
    expectEqual(response.headers.get("Access-Control-Allow-Methods"), options.allowMethods, "Access-Control-Allow-Methods");
    expectEqual(response.headers.get("Access-Control-Allow-Headers"), options.defaultAllowHeaders, "Access-Control-Allow-Headers");
    expectEqual(response.headers.get("Access-Control-Expose-Headers"), CORS_EXPOSE_HEADERS, "Access-Control-Expose-Headers");
    expectVaryIncludes(response, ["Origin", "Access-Control-Request-Headers"], "preflight without requested headers");
  });

  await checks.run("responses to an allowed origin echo Access-Control-Allow-Origin, Access-Control-Expose-Headers and Vary: Origin", options.rule, async (signal) => {
    for (const entry of options.actualRequests) {
      const response = await entry.send(signal, { Origin: allowedOrigin });
      try {
        expectEqual(response.status, entry.status, `status of ${entry.name}`);
        expectEqual(response.headers.get("Access-Control-Allow-Origin"), allowedOrigin, `Access-Control-Allow-Origin of ${entry.name}`);
        expectEqual(response.headers.get("Access-Control-Expose-Headers"), CORS_EXPOSE_HEADERS, `Access-Control-Expose-Headers of ${entry.name}`);
        expectEqual(response.headers.get("Access-Control-Allow-Credentials"), null, "default credentials");
        expectVaryIncludes(response, ["Origin"], entry.name);
      } finally {
        await response.body?.cancel();
      }
    }
  });

  await checks.run("a request with no Origin header gets Vary: Origin and no Access-Control-Allow-Origin when origins are allowed", options.rule, async (signal) => {
    const response = await options.normalWithoutOrigin(signal);
    try {
      expectEqual(response.headers.get("Access-Control-Allow-Origin"), null, "Access-Control-Allow-Origin");
      expectVaryIncludes(response, ["Origin"], "request without Origin");
    } finally {
      await response.body?.cancel();
    }
  });
}

export async function checkCredentials(checks: Checks, base: string, origin: string | undefined) {
  for (const [path, exposed] of [["/context-api/capabilities/fixture.context", CORS_CREDENTIAL_HEADERS], ["/context-mcp", "WWW-Authenticate, X-Request-Id"]] as const) {
    await checks.run(`credentialed preflight and refusal at ${path} expose explicit headers`, "spec/surfaces/README.md#remote-surfaces", async (signal) => {
      expect(origin !== undefined, "give --allowed-origin for --cors-credentials");
      for (const method of ["OPTIONS", "POST"]) {
        const response = await fetch(new URL(path, base), {
          method, signal,
          headers: { Origin: origin, "Content-Type": "application/json", "Access-Control-Request-Method": "POST" },
          ...(method === "POST" ? { body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }) } : {}),
        });
        await response.body?.cancel();
        expectEqual(response.status, method === "OPTIONS" ? 204 : 401, method);
        expectEqual(response.headers.get("Access-Control-Allow-Origin"), origin, method);
        expectEqual(response.headers.get("Access-Control-Allow-Credentials"), "true", method);
        expectEqual(response.headers.get("Access-Control-Expose-Headers"), exposed, method);
        expectVaryIncludes(response, ["Origin"], method);
      }
      const refused = await fetch(new URL(path, base), { method: "OPTIONS", headers: { Origin: FORBIDDEN_ORIGIN }, signal });
      await refused.body?.cancel();
      expectEqual(refused.status, 403, "disallowed origin");
      expectEqual(refused.headers.get("Access-Control-Allow-Credentials"), null, "disallowed credentials");
    });
  }
}
