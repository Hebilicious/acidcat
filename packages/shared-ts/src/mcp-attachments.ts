import {
  isTextAttachmentMediaType,
  MCP_ATTACHMENT_MAX_READ_BYTES,
  MCP_EVENT_ERRORS,
  mcpResourceNotFound,
  parseAttachmentUri,
} from "@acid-cat/spec-ts";

import { readAllBytes } from "./attachments.ts";
import type { AttachmentStore } from "./attachments.ts";

export type McpAttachmentReadResult =
  | { readonly ok: true; readonly content: { readonly uri: string; readonly mimeType: string; readonly text?: string; readonly blob?: string } }
  | { readonly ok: false; readonly code: number; readonly message: string; readonly data?: { readonly limit: string; readonly max: number; readonly size: number } };

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function encodeBase64(bytes: Uint8Array): string {
  let out = "";
  const len = bytes.byteLength;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = i + 1 < len ? (bytes[i + 1] ?? 0) : 0;
    const b2 = i + 2 < len ? (bytes[i + 2] ?? 0) : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(n >>> 18) & 63];
    out += BASE64_ALPHABET[(n >>> 12) & 63];
    out += i + 1 < len ? BASE64_ALPHABET[(n >>> 6) & 63] : "=";
    out += i + 2 < len ? BASE64_ALPHABET[n & 63] : "=";
  }
  return out;
}

export async function readMcpAttachmentResource(
  uri: string,
  store: AttachmentStore,
  owner: string,
  maxReadBytes: number = MCP_ATTACHMENT_MAX_READ_BYTES,
  signal?: AbortSignal,
): Promise<McpAttachmentReadResult> {
  const handle = parseAttachmentUri(uri);
  if (handle === undefined) {
    return { ok: false, code: MCP_EVENT_ERRORS.invalidParams, message: mcpResourceNotFound(uri) };
  }
  const meta = await store.head(handle, owner, { signal });
  if (meta === undefined) {
    return { ok: false, code: MCP_EVENT_ERRORS.invalidParams, message: mcpResourceNotFound(uri) };
  }
  if (meta.size > maxReadBytes) {
    return {
      ok: false,
      code: MCP_EVENT_ERRORS.resourceExhausted,
      message: `Attachment size ${meta.size} exceeds MCP inline read limit of ${maxReadBytes} bytes.`,
      data: { limit: "attachmentBytes", max: maxReadBytes, size: meta.size },
    };
  }
  const attachment = await store.get(handle, owner, { signal });
  if (attachment === undefined) {
    return { ok: false, code: MCP_EVENT_ERRORS.invalidParams, message: mcpResourceNotFound(uri) };
  }
  const bytes = await readAllBytes(attachment.body);
  if (bytes.byteLength > maxReadBytes) {
    return {
      ok: false,
      code: MCP_EVENT_ERRORS.resourceExhausted,
      message: `Attachment size ${bytes.byteLength} exceeds MCP inline read limit of ${maxReadBytes} bytes.`,
      data: { limit: "attachmentBytes", max: maxReadBytes, size: bytes.byteLength },
    };
  }
  if (isTextAttachmentMediaType(attachment.mediaType)) {
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return { ok: true, content: { uri, mimeType: attachment.mediaType, text } };
    } catch {
    }
  }
  return { ok: true, content: { uri, mimeType: attachment.mediaType, blob: encodeBase64(bytes) } };
}
