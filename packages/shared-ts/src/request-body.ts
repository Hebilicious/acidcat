import type { Rejection } from "@acid-cat/spec-ts";

export async function readBoundedBytes(
  request: Request,
  maximumBytes: number,
): Promise<{ readonly bytes: Uint8Array } | { readonly rejection: "too-large" }> {
  if (request.body === null) return { bytes: new Uint8Array(0) };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > maximumBytes) {
      await reader.cancel().catch(() => undefined);
      return { rejection: "too-large" };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes };
}

export async function readBounded(
  request: Request,
  maximumBytes: number,
): Promise<{ readonly text: string } | { readonly rejection: Rejection }> {
  const raw = await readBoundedBytes(request, maximumBytes);
  if ("rejection" in raw) return raw;
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(raw.bytes) };
  } catch {
    return { rejection: "not-utf8" };
  }
}
