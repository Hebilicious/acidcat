import {
  callFailureJson,
  CORS_CREDENTIAL_HEADERS,
  CORS_EXPOSE_HEADERS,
  corsAllowHeaders,
  HTTP_ATTACHMENTS_CORS_ALLOW_METHODS,
  HTTP_ATTACHMENTS_CORS_DEFAULT_ALLOW_HEADERS,
  HTTP_CAPNP_MEDIA_TYPE,
  HTTP_CORS_ALLOW_METHODS,
  HTTP_CORS_DEFAULT_ALLOW_HEADERS,
  HTTP_STATUS,
  httpRejectionStatus,
  isAllowedOrigin,
  isHttpToken,
  MCP_CORS_ALLOW_METHODS,
  MCP_CORS_DEFAULT_ALLOW_HEADERS,
  MCP_REJECTIONS,
  mergeVaryHeader,
  negotiateHttpCapabilityAccept,
  normalizeRetryAfterSeconds,
  parseMediaType,
  screenRequest,
} from "@acid-cat/spec-ts";
import type { AllowedOrigins, CallFailure, CatalogDocument, Rejection } from "@acid-cat/spec-ts";

import { perCatalog } from "./catalog.ts";
import { readBounded, readBoundedBytes } from "./request-body.ts";

const jsonTextResponse = (status: number, text: string): Response =>
  new Response(text, { status, headers: { "Content-Type": "application/json" } });

export const jsonResponse = (status: number, body: unknown): Response => jsonTextResponse(status, JSON.stringify(body));

const catalogText = new WeakMap<CatalogDocument, string>();

export const catalogResponse = (catalog: CatalogDocument): Response => jsonTextResponse(200, perCatalog(catalogText, catalog, JSON.stringify));

export function callFailureResponse(failure: CallFailure): Response {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const retryAfter = normalizeRetryAfterSeconds(failure.kind, failure.retryAfterSeconds);
  if (retryAfter !== undefined) headers["Retry-After"] = String(retryAfter);
  return new Response(JSON.stringify(callFailureJson(failure)), { status: HTTP_STATUS[failure.kind], headers });
}

export function pathUnder(pathname: string, base: string): string | undefined {
  if (pathname !== base && !pathname.startsWith(`${base}/`)) return undefined;
  return pathname.slice(base.length);
}

export function refusalResponse(refusal: { readonly status: number; readonly message: string; readonly headers: HeadersInit }): Response {
  const headers = new Headers(refusal.headers);
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify({ message: refusal.message }), { status: refusal.status, headers });
}

export interface CorsOptions {
  readonly credentials?: boolean | undefined;
  readonly exposeHeaders?: readonly string[] | undefined;
}

function corsHeaders(cors?: CorsOptions): Record<string, string> {
  const names = cors?.exposeHeaders?.filter((name) => name !== "*" && isHttpToken(name));
  return {
    "Access-Control-Expose-Headers": names?.length ? names.join(", ") : cors?.credentials ? CORS_CREDENTIAL_HEADERS : CORS_EXPOSE_HEADERS,
    ...(cors?.credentials ? { "Access-Control-Allow-Credentials": "true" } : {}),
  };
}

export interface Screening {
  readonly cors?: CorsOptions | undefined;
  readonly allowedOrigins?: AllowedOrigins | undefined;
  readonly maximumBytes?: number | undefined;
}

export function corsPreflight(
  surface: "http" | "mcp",
  request: Request,
  settings: Screening,
  options?: { readonly attachments?: boolean | undefined },
): Response | undefined {
  if (request.method !== "OPTIONS") return undefined;
  const origin = request.headers.get("Origin");
  if (origin === null) return undefined;
  const allowed = settings.allowedOrigins ?? [];
  if (!isAllowedOrigin(origin, request, allowed)) return new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } });
  const allowMethods =
    surface === "mcp"
      ? MCP_CORS_ALLOW_METHODS
      : options?.attachments === true
        ? HTTP_ATTACHMENTS_CORS_ALLOW_METHODS
        : HTTP_CORS_ALLOW_METHODS;
  const defaultHeaders =
    surface === "mcp"
      ? MCP_CORS_DEFAULT_ALLOW_HEADERS
      : options?.attachments === true
        ? HTTP_ATTACHMENTS_CORS_DEFAULT_ALLOW_HEADERS
        : HTTP_CORS_DEFAULT_ALLOW_HEADERS;
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": allowMethods,
      "Access-Control-Allow-Headers": corsAllowHeaders(request.headers.get("Access-Control-Request-Headers"), defaultHeaders),
      ...corsHeaders(settings.cors),
      Vary: "Origin, Access-Control-Request-Headers",
    },
  });
}

export async function applyResponseHook(response: Response, hook: (headers: Headers) => void | Promise<void>): Promise<Response> {
  const contentType = response.headers.get("Content-Type");
  const headers = new Headers(response.headers);
  await hook(headers);
  if (contentType !== null) headers.set("Content-Type", contentType);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function withCorsHeaders(request: Request, settings: Screening, response: Response): Response {
  const allowed = settings.allowedOrigins ?? [];
  if (typeof allowed !== "function" && allowed.length === 0) return response;
  const origin = request.headers.get("Origin");
  if (origin !== null && !isAllowedOrigin(origin, request, allowed)) return response;
  const headers = new Headers(response.headers);
  if (origin !== null) {
    headers.set("Access-Control-Allow-Origin", origin);
    for (const [name, value] of Object.entries(corsHeaders(settings.cors))) headers.set(name, value);
  }
  headers.set("Vary", mergeVaryHeader(headers.get("Vary"), ["Origin"]));
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export type AdmittedHttpBody =
  | { readonly format: "json"; readonly text: string; readonly responseFormat: "json" | "capnp" }
  | { readonly format: "capnp"; readonly bytes: Uint8Array; readonly responseFormat: "json" | "capnp" };

export async function admittedHttp(
  request: Request,
  options: Screening,
  path: string | undefined,
  capnpMaxMessageBytes?: number,
): Promise<Response | AdmittedHttpBody> {
  const maximumBytes = options.maximumBytes ?? 1_048_576;
  const isCapabilityPost = request.method === "POST" && path !== undefined && path.startsWith("/capabilities/");
  const hasCapnp = capnpMaxMessageBytes !== undefined;
  const mediaTypes = isCapabilityPost && hasCapnp ? ["application/json", HTTP_CAPNP_MEDIA_TYPE] : "application/json";
  const requestMediaType = request.method === "POST" ? parseMediaType(request.headers.get("Content-Type")) : "";
  const isCapnpRequest = isCapabilityPost && hasCapnp && requestMediaType === HTTP_CAPNP_MEDIA_TYPE;
  const effectiveMaxBytes = isCapnpRequest ? Math.min(maximumBytes, capnpMaxMessageBytes) : maximumBytes;

  const screened = screenRequest(request, {
    methods: ["GET", "POST"],
    allowedOrigins: options.allowedOrigins ?? [],
    mediaType: mediaTypes,
    maximumBytes: Number.POSITIVE_INFINITY,
  });
  if (screened !== undefined) return httpRejection(screened);

  let responseFormat: "json" | "capnp" = "json";
  if (isCapabilityPost) {
    const negotiated = negotiateHttpCapabilityAccept(request.headers.get("Accept"), hasCapnp);
    if (negotiated === undefined) return new Response(null, { status: 406, headers: { "Cache-Control": "no-store" } });
    responseFormat = negotiated;
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    const declared = Number(request.headers.get("Content-Length") ?? "");
    if (Number.isFinite(declared) && declared > effectiveMaxBytes) return httpRejection("too-large");
  }

  if (isCapnpRequest) {
    const raw = await readBoundedBytes(request, effectiveMaxBytes);
    return "rejection" in raw ? httpRejection(raw.rejection) : { format: "capnp", bytes: raw.bytes, responseFormat };
  }

  const body = await readBounded(request, effectiveMaxBytes);
  return "rejection" in body ? httpRejection(body.rejection) : { format: "json", text: body.text, responseFormat };
}

export async function admitted(surface: "http" | "mcp", request: Request, options: Screening): Promise<Response | { readonly text: string }> {
  const maximumBytes = options.maximumBytes ?? 1_048_576;
  const reject = surface === "http" ? httpRejection : mcpRejection;
  const screened = screenRequest(request, {
    methods: surface === "http" ? ["GET", "POST"] : ["POST"],
    allowedOrigins: options.allowedOrigins ?? [],
    mediaType: "application/json",
    maximumBytes,
  });
  if (screened !== undefined) return reject(screened);
  const body = await readBounded(request, maximumBytes);
  return "rejection" in body ? reject(body.rejection) : body;
}

function httpRejection(reason: Rejection): Response {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (reason === "method") headers.set("Allow", "GET, POST");
  return new Response(null, { status: httpRejectionStatus(reason), headers });
}

export function mcpRejection(reason: Rejection): Response {
  const { status, code } = MCP_REJECTIONS[reason];
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (reason === "method") headers.set("Allow", "POST");
  if (code === undefined) return new Response(null, { status, headers });
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code, message: messages[reason] } }), { status, headers });
}

const messages: { readonly [R in Rejection]: string } = {
  method: "Use POST.",
  origin: "This origin is not allowed.",
  "media-type": "Use application/json.",
  "too-large": "The request body is too large.",
  "not-utf8": "The request body is not UTF-8 JSON.",
};
