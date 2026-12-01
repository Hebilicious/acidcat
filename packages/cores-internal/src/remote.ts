import { MCP_REJECTIONS, readBounded, screenRequest } from "@acid-cat/spec-ts";
import type { Rejection } from "@acid-cat/spec-ts";

export const jsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** The path of a request under the base path of a surface, or `undefined` when the request is not under it. */
export function pathUnder(pathname: string, base: string): string | undefined {
  if (pathname !== base && !pathname.startsWith(`${base}/`)) return undefined;
  return pathname.slice(base.length);
}

/** The answer to a request that the code of an application refuses: the status, the headers, and the body `{ "message": message }`. */
export function refusalResponse(refusal: { readonly status: number; readonly message: string; readonly headers: HeadersInit }): Response {
  const headers = new Headers(refusal.headers);
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify({ message: refusal.message }), { status: refusal.status, headers });
}

export interface Screening {
  readonly allowedOrigins?: readonly string[] | undefined;
  readonly maximumBytes?: number | undefined;
}

/** The text of the body of a request to the HTTP or the MCP surface, or the response that rejects the request. */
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

const statuses: { readonly [R in Rejection]: number } = {
  method: 405,
  origin: 403,
  "media-type": 415,
  "too-large": 413,
  "not-utf8": 400,
};

function httpRejection(reason: Rejection): Response {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (reason === "method") headers.set("Allow", "GET, POST");
  return new Response(null, { status: statuses[reason], headers });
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
