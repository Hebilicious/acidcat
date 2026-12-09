import type { AllowedOrigins } from "@acid-cat/spec-ts";

export interface AcidCatHttpFactorySettings {
  readonly base: string;
  readonly target: string;
  readonly serveCatalog: boolean;
  readonly allowedOrigins: AllowedOrigins;
  readonly closing: AbortSignal;
}

export interface AcidCatMcpFactorySettings {
  readonly path: `/${string}`;
  readonly target: string;
  readonly allowedOrigins: AllowedOrigins;
  readonly closing: AbortSignal;
}

export type AcidCatWebHandler = (request: Request) => Promise<Response>;

export interface AcidCatHttpWebSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  addEventListener(type: "close", listener: (event: { readonly code: number; readonly reason: string }) => void): void;
  addEventListener(type: "error", listener: () => void): void;
}

export interface AcidCatHttpWebSocketUpgrade {
  readonly subprotocol?: string | undefined;
  readonly maximumBytes: number;
}

export interface AcidCatServerHttpHandler extends AcidCatWebHandler {
  readonly screenWebSocket?: ((request: Request) => Response | AcidCatHttpWebSocketUpgrade) | undefined;
  readonly webSocket?: ((request: Request, socket: AcidCatHttpWebSocket) => Promise<void>) | undefined;
}

export interface AcidCatServerMcpHandler extends AcidCatWebHandler {
  readonly close?: (() => Promise<void>) | undefined;
  readonly dispose?: (() => Promise<void>) | undefined;
  readonly [Symbol.asyncDispose]?: (() => Promise<void>) | undefined;
}

export interface AcidCatServerDefinition {
  readonly http?: ((settings: AcidCatHttpFactorySettings) => AcidCatServerHttpHandler) | undefined;
  readonly mcp?: ((settings: AcidCatMcpFactorySettings) => AcidCatServerMcpHandler) | undefined;
}

export function defineAcidCatServer(definition: AcidCatServerDefinition): AcidCatServerDefinition {
  return definition;
}

export type ConfiguredAllowedOrigins = readonly string[] | "same-origin";

function parseOriginList(override: unknown): readonly string[] | undefined {
  if (Array.isArray(override)) {
    const items = override.filter((item): item is string => typeof item === "string" && item.trim() !== "").map((item) => item.trim());
    return items.length > 0 ? items : undefined;
  }
  if (typeof override === "string" && override.trim() !== "") {
    return override
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== "");
  }
  return undefined;
}

export function resolveAllowedOrigins(configured: ConfiguredAllowedOrigins, runtimeOverride?: unknown): AllowedOrigins {
  const overrideList = parseOriginList(runtimeOverride);
  if (overrideList !== undefined) {
    const allowSameOrigin = overrideList.includes("same-origin");
    const exact = new Set(overrideList.filter((item) => item !== "same-origin"));
    return (origin, request) => exact.has(origin) || (allowSameOrigin && isSameOrigin(origin, request));
  }
  if (configured === "same-origin") {
    return (origin, request) => isSameOrigin(origin, request);
  }
  const exact = new Set(configured);
  return (origin) => exact.has(origin);
}

function isSameOrigin(origin: string, request: Request): boolean {
  try {
    return new URL(request.url).origin === origin;
  } catch {
    return false;
  }
}

export function missingHttpSurfaceResponse(): Response {
  return new Response(JSON.stringify({ kind: "unknown-capability", message: "The AcidCat HTTP surface is not configured." }), {
    status: 404,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

export async function serveHttpRequest(handler: AcidCatServerHttpHandler | undefined, request: Request): Promise<Response> {
  if (handler === undefined) return missingHttpSurfaceResponse();
  return await handler(request);
}

export async function disposeMcpHandler(handler: AcidCatServerMcpHandler | undefined): Promise<void> {
  if (handler === undefined) return;
  const asyncDispose = handler[Symbol.asyncDispose];
  if (typeof asyncDispose === "function") {
    await asyncDispose.call(handler);
    return;
  }
  if (typeof handler.close === "function") {
    await handler.close();
    return;
  }
  if (typeof handler.dispose === "function") {
    await handler.dispose();
  }
}
