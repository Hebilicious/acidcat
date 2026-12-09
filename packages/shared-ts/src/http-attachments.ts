import {
  ATTACHMENT_DEFAULT_NAME,
  ATTACHMENT_MAX_BYTES_DEFAULT,
  ATTACHMENT_NAME_HEADER,
  ATTACHMENT_SHA256_HEADER,
  attachmentContentDisposition,
  callFailure,
  isAllowedOrigin,
  isAttachmentHandle,
  isJsonObject,
  isSha256Hex,
  normalizeAttachmentMediaType,
  parseContentDispositionFilename,
  sanitizeAttachmentName,
} from "@acid-cat/spec-ts";
import type { AllowedOrigins } from "@acid-cat/spec-ts";

import { AttachmentError, toByteStream } from "./attachments.ts";
import type { AttachmentMeta, AttachmentStore } from "./attachments.ts";

export type AttachmentRoute = { readonly kind: "upload" } | { readonly kind: "item"; readonly handle: string | undefined };

export function matchAttachmentRoute(path: string | undefined): AttachmentRoute | undefined {
  if (path === undefined) return undefined;
  if (path === "/attachments") return { kind: "upload" };
  if (path.startsWith("/attachments/")) {
    const raw = path.slice("/attachments/".length);
    try {
      const handle = decodeURIComponent(raw);
      return { kind: "item", handle: isAttachmentHandle(handle) && !handle.includes("/") ? handle : undefined };
    } catch {
      return { kind: "item", handle: undefined };
    }
  }
  return undefined;
}

export function screenAttachmentRequest(
  request: Request,
  route: AttachmentRoute,
  options: { readonly allowedOrigins?: AllowedOrigins | undefined; readonly maximumBytes?: number | undefined },
): Response | undefined {
  const allowedMethods = route.kind === "upload" ? ["POST"] : ["GET", "HEAD", "DELETE"];
  if (!allowedMethods.includes(request.method)) {
    return new Response(null, { status: 405, headers: { Allow: allowedMethods.join(", "), "Cache-Control": "no-store" } });
  }
  const origin = request.headers.get("Origin");
  if (origin !== null && !isAllowedOrigin(origin, request, options.allowedOrigins ?? [])) {
    return new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  if (route.kind === "upload") {
    const maximumBytes = options.maximumBytes ?? ATTACHMENT_MAX_BYTES_DEFAULT;
    const declared = request.headers.get("Content-Length");
    if (declared !== null) {
      const parsed = Number(declared);
      if (Number.isFinite(parsed) && parsed > maximumBytes) {
        return new Response(null, { status: 413, headers: { "Cache-Control": "no-store" } });
      }
    }
  }
  return undefined;
}

export async function handleAttachmentUpload(
  request: Request,
  store: AttachmentStore,
  owner: string,
  maximumBytes: number = ATTACHMENT_MAX_BYTES_DEFAULT,
): Promise<Response> {
  const expectedSha256Raw = request.headers.get(ATTACHMENT_SHA256_HEADER)?.trim();
  if (expectedSha256Raw !== undefined && expectedSha256Raw !== "" && !isSha256Hex(expectedSha256Raw)) {
    return new Response(
      JSON.stringify(callFailure("invalid-input", `${ATTACHMENT_SHA256_HEADER} must be 64 hexadecimal digits.`)),
      { status: 400, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } },
    );
  }
  const expectedSha256 = expectedSha256Raw !== undefined && expectedSha256Raw !== "" ? expectedSha256Raw.toLowerCase() : undefined;
  const rawName =
    request.headers.get(ATTACHMENT_NAME_HEADER) ??
    parseContentDispositionFilename(request.headers.get("Content-Disposition")) ??
    ATTACHMENT_DEFAULT_NAME;
  const name = sanitizeAttachmentName(rawName);
  const mediaType = normalizeAttachmentMediaType(request.headers.get("Content-Type"));
  const declared = request.headers.get("Content-Length");
  const sizeHint = declared !== null && /^[0-9]+$/.test(declared.trim()) ? Number(declared.trim()) : undefined;
  const body = request.body ?? toByteStream(new Uint8Array(0));

  try {
    const meta = await store.put({
      owner,
      retained: false,
      name,
      mediaType,
      body,
      ...(sizeHint === undefined ? {} : { size: sizeHint }),
      maxBytes: maximumBytes,
      ...(expectedSha256 === undefined ? {} : { expectedSha256 }),
      signal: request.signal,
    });
    const payload = {
      handle: meta.handle,
      name: meta.name,
      mediaType: meta.mediaType,
      size: meta.size,
      ...(meta.etag === undefined ? {} : { etag: meta.etag }),
      ...(meta.sha256 === undefined ? {} : { sha256: meta.sha256 }),
    };
    return new Response(JSON.stringify(payload), {
      status: 201,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof AttachmentError) {
      if (error.code === "too-large") return new Response(null, { status: 413, headers: { "Cache-Control": "no-store" } });
      if (error.code === "sha256-mismatch") {
        return new Response(JSON.stringify(callFailure("invalid-input", error.message)), {
          status: 400,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
        });
      }
    }
    return new Response(JSON.stringify(callFailure("internal", "Failed to store attachment.")), {
      status: 500,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
}

export async function handleAttachmentRead(
  method: "GET" | "HEAD",
  handle: string | undefined,
  store: AttachmentStore,
  owner: string,
  signal: AbortSignal,
): Promise<Response> {
  if (handle === undefined) return notFoundResponse(method);
  if (method === "HEAD") {
    const meta = await store.head(handle, owner, { signal });
    if (meta === undefined) return notFoundResponse("HEAD");
    return new Response(null, { status: 200, headers: attachmentHeaders(meta) });
  }
  const attachment = await store.get(handle, owner, { signal });
  if (attachment === undefined) return notFoundResponse("GET");
  return new Response(attachment.body, { status: 200, headers: attachmentHeaders(attachment) });
}

export async function handleAttachmentDelete(handle: string | undefined, store: AttachmentStore, owner: string): Promise<Response> {
  if (handle !== undefined) await store.delete(handle, owner, { force: false });
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

function notFoundResponse(method: "GET" | "HEAD"): Response {
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  if (method === "HEAD") return new Response(null, { status: 404, headers });
  return new Response(JSON.stringify(callFailure("unknown-capability", "Attachment not found.")), { status: 404, headers });
}

function attachmentHeaders(meta: AttachmentMeta): Headers {
  const headers = new Headers({
    "Content-Type": meta.mediaType,
    "Content-Length": String(meta.size),
    "Content-Disposition": attachmentContentDisposition(meta.name),
    "Cache-Control": "no-store",
  });
  if (meta.etag !== undefined) headers.set("ETag", meta.etag);
  if (meta.sha256 !== undefined) headers.set(ATTACHMENT_SHA256_HEADER, meta.sha256);
  return headers;
}

export function httpClientAttachmentStore(
  base: string,
  baseHeaders: Headers | (() => Headers | Promise<Headers>),
  send: typeof fetch,
): AttachmentStore {
  const resolveHeaders = async (): Promise<Headers> => new Headers(typeof baseHeaders === "function" ? await baseHeaders() : baseHeaders);
  return {
    async put(input) {
      const headers = await resolveHeaders();
      headers.set("Content-Type", input.mediaType);
      headers.set(ATTACHMENT_NAME_HEADER, sanitizeAttachmentName(input.name));
      if (input.expectedSha256 !== undefined) headers.set(ATTACHMENT_SHA256_HEADER, input.expectedSha256);
      if (input.size !== undefined) headers.set("Content-Length", String(input.size));
      // Node's undici fetch requires `duplex: "half"` when streaming a ReadableStream body.
      const init: RequestInit & { duplex?: "half" } = {
        method: "POST",
        headers,
        body: input.body,
        duplex: "half",
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      };
      const response = await send(`${base}/attachments`, init);
      if (response.status === 413) throw new AttachmentError("too-large", "Attachment exceeds server size limit.");
      if (response.status === 400) throw new AttachmentError("sha256-mismatch", "Attachment upload rejected by server.");
      if (response.status !== 201) throw new AttachmentError("store-error", `Attachment upload failed with status ${response.status}.`);
      const parsed: unknown = await response.json();
      if (
        !isJsonObject(parsed) ||
        typeof parsed.handle !== "string" ||
        typeof parsed.name !== "string" ||
        typeof parsed.mediaType !== "string" ||
        typeof parsed.size !== "number"
      ) {
        throw new AttachmentError("store-error", "Invalid attachment upload response.");
      }
      return {
        handle: parsed.handle,
        name: parsed.name,
        mediaType: parsed.mediaType,
        size: parsed.size,
        ...(typeof parsed.etag === "string" ? { etag: parsed.etag } : {}),
        ...(typeof parsed.sha256 === "string" ? { sha256: parsed.sha256 } : {}),
      };
    },

    async get(handle, _owner, options) {
      const headers = await resolveHeaders();
      const response = await send(`${base}/attachments/${encodeURIComponent(handle)}`, {
        method: "GET",
        headers,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      });
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined);
        return undefined;
      }
      if (response.status !== 200 || response.body === null) {
        await response.body?.cancel().catch(() => undefined);
        throw new AttachmentError("store-error", `Attachment download failed with status ${response.status}.`);
      }
      return { ...metaFromHeaders(handle, response.headers), body: response.body };
    },

    async head(handle, _owner, options) {
      const headers = await resolveHeaders();
      const response = await send(`${base}/attachments/${encodeURIComponent(handle)}`, {
        method: "HEAD",
        headers,
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      });
      if (response.status === 404) return undefined;
      if (response.status !== 200) throw new AttachmentError("store-error", `Attachment head failed with status ${response.status}.`);
      return metaFromHeaders(handle, response.headers);
    },

    async keep() {
      return false;
    },

    async delete(handle) {
      const headers = await resolveHeaders();
      await send(`${base}/attachments/${encodeURIComponent(handle)}`, { method: "DELETE", headers });
    },
  };
}

function metaFromHeaders(handle: string, headers: Headers): AttachmentMeta {
  const name = sanitizeAttachmentName(parseContentDispositionFilename(headers.get("Content-Disposition")));
  const mediaType = normalizeAttachmentMediaType(headers.get("Content-Type"));
  const length = Number(headers.get("Content-Length") ?? "0");
  const etag = headers.get("ETag") ?? undefined;
  const sha256 = headers.get(ATTACHMENT_SHA256_HEADER) ?? undefined;
  return {
    handle,
    name,
    mediaType,
    size: Number.isFinite(length) && length >= 0 ? length : 0,
    ...(etag === undefined ? {} : { etag }),
    ...(sha256 === undefined ? {} : { sha256 }),
  };
}
