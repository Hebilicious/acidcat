import {
  HTTP_CAPNP_MEDIA_TYPE,
  HTTP_STATUS,
  HTTP_VERDICT_HEADER,
  normalizeRetryAfterSeconds,
  parseCallFailure,
} from "@acid-cat/spec-ts";
import type { CallFailure, Outcome } from "@acid-cat/spec-ts";

export interface HttpCapnpCodec {
  readonly maxMessageBytes: number;
  readonly hasCapability: (id: string) => boolean;
  readonly decodeInput: (
    id: string,
    bytes: Uint8Array,
  ) => { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly reason: string };
  readonly encodeInput: (id: string, input: unknown) => Uint8Array;
  readonly encodeOutcome: (id: string, outcome: Outcome<unknown, unknown>) => { readonly body: Uint8Array; readonly negative: boolean };
  readonly decodeOutcome: (id: string, bytes: Uint8Array, negative: boolean) => Outcome<unknown, unknown>;
  readonly encodeCallFailure: (failure: CallFailure) => Uint8Array;
  readonly decodeCallFailure: (bytes: Uint8Array) => CallFailure | undefined;
}

export function capnpMaxBytesForRequest(
  codec: HttpCapnpCodec | undefined,
  method: string,
  path: string | undefined,
  isTargetCapability: (id: string) => boolean,
): number | undefined {
  if (codec === undefined || method !== "POST" || path === undefined || !path.startsWith("/capabilities/")) {
    return undefined;
  }
  const encoded = path.slice("/capabilities/".length);
  if (encoded.length === 0 || encoded.includes("/")) return undefined;
  let id: string;
  try {
    id = decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
  if (isTargetCapability(id) && !codec.hasCapability(id)) return undefined;
  return codec.maxMessageBytes;
}

export function capnpOutcomeResponse(codec: HttpCapnpCodec, id: string, outcome: Outcome<unknown, unknown>): Response {
  const { body, negative } = codec.encodeOutcome(id, outcome);
  const headers: Record<string, string> = { "Content-Type": HTTP_CAPNP_MEDIA_TYPE };
  if (negative) headers[HTTP_VERDICT_HEADER] = "negative";
  return new Response(new Uint8Array(body), { status: 200, headers });
}

export function capnpCallFailureResponse(codec: HttpCapnpCodec, failure: CallFailure): Response {
  const body = codec.encodeCallFailure(failure);
  const headers: Record<string, string> = { "Content-Type": HTTP_CAPNP_MEDIA_TYPE };
  const retryAfter = normalizeRetryAfterSeconds(failure.kind, failure.retryAfterSeconds);
  if (retryAfter !== undefined) headers["Retry-After"] = String(retryAfter);
  return new Response(new Uint8Array(body), { status: HTTP_STATUS[failure.kind], headers });
}

export interface PreparedHttpInvoke {
  readonly useCapnp: boolean;
  readonly payload: string | Uint8Array;
  readonly contentType: string;
  readonly accept?: string | undefined;
}

export function prepareHttpCapnpInvoke(
  codec: HttpCapnpCodec | undefined,
  id: string,
  input: unknown,
): PreparedHttpInvoke {
  const useCapnp = codec !== undefined && codec.hasCapability(id);
  if (!useCapnp) {
    return { useCapnp: false, payload: JSON.stringify(input ?? {}), contentType: "application/json" };
  }
  const accept = `${HTTP_CAPNP_MEDIA_TYPE}, application/json;q=0.5`;
  try {
    return {
      useCapnp: true,
      payload: codec.encodeInput(id, input ?? {}),
      contentType: HTTP_CAPNP_MEDIA_TYPE,
      accept,
    };
  } catch {
    return {
      useCapnp: true,
      payload: JSON.stringify(input ?? {}),
      contentType: "application/json",
      accept,
    };
  }
}

export function decodeHttpCapnpResponse(
  codec: HttpCapnpCodec,
  id: string,
  status: number,
  bytes: Uint8Array,
  verdictHeader: string | null | undefined,
  retryAfterHeader: string | null | undefined,
  notAnAnswer: CallFailure,
): Outcome<unknown, unknown> {
  if (status !== 200) {
    const decoded = codec.decodeCallFailure(bytes);
    if (decoded === undefined) return notAnAnswer;
    if (decoded.retryAfterSeconds === undefined && retryAfterHeader !== null && retryAfterHeader !== undefined) {
      const withRetry = parseCallFailure({ kind: decoded.kind, message: decoded.message }, retryAfterHeader);
      if (withRetry !== undefined) return withRetry;
    }
    return decoded;
  }
  const negative = verdictHeader?.trim().toLowerCase() === "negative";
  return codec.decodeOutcome(id, bytes, negative);
}
