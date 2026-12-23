import {
  ATTACHMENT_DEFAULT_MEDIA_TYPE,
  ATTACHMENT_DEFAULT_NAME,
  normalizeAttachmentMediaType,
  sanitizeAttachmentName,
} from "@acid-cat/spec-ts";

export interface AttachmentMeta {
  readonly handle: string;
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly etag?: string | undefined;
  readonly sha256?: string | undefined;
}

export interface Attachment extends AttachmentMeta {
  readonly body: ReadableStream<Uint8Array>;
}

export interface AttachmentPutInput {
  readonly name?: string | undefined;
  readonly mediaType?: string | undefined;
  readonly body: ReadableStream<Uint8Array> | Uint8Array;
  readonly size?: number | undefined;
  readonly maxBytes?: number | undefined;
  readonly expectedSha256?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface StorePutInput {
  readonly owner: string;
  readonly retained: boolean;
  readonly name: string;
  readonly mediaType: string;
  readonly body: ReadableStream<Uint8Array>;
  readonly size?: number | undefined;
  readonly maxBytes?: number | undefined;
  readonly expectedSha256?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export type AttachmentErrorCode = "too-large" | "sha256-mismatch" | "store-error";

export class AttachmentError extends Error {
  readonly code: AttachmentErrorCode;

  constructor(code: AttachmentErrorCode, message: string) {
    super(message);
    this.name = "AttachmentError";
    this.code = code;
  }
}

export interface AttachmentStore {
  put(input: StorePutInput): Promise<AttachmentMeta>;
  get(handle: string, owner: string, options?: { readonly signal?: AbortSignal | undefined }): Promise<Attachment | undefined>;
  head(handle: string, owner: string, options?: { readonly signal?: AbortSignal | undefined }): Promise<AttachmentMeta | undefined>;
  keep(handle: string, owner: string): Promise<boolean>;
  delete(handle: string, owner: string, options?: { readonly force?: boolean | undefined }): Promise<void>;
}

export interface ClientAttachments {
  readonly put: (input: AttachmentPutInput) => Promise<AttachmentMeta>;
  readonly get: (handle: string, options?: { readonly signal?: AbortSignal | undefined }) => Promise<Attachment | undefined>;
  readonly head: (handle: string, options?: { readonly signal?: AbortSignal | undefined }) => Promise<AttachmentMeta | undefined>;
  readonly release: (handle: string) => Promise<void>;
}

export interface CallAttachments extends ClientAttachments {
  readonly keep: (handle: string) => Promise<boolean>;
}

export const DEFAULT_ATTACHMENT_OWNER = "default";

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export class Sha256Hasher {
  readonly #state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  readonly #block = new Uint8Array(64);
  readonly #words = new Uint32Array(64);
  #offset = 0;
  #totalLow = 0;
  #totalHigh = 0;

  update(chunk: Uint8Array): void {
    let pos = 0;
    const len = chunk.byteLength;
    const low = (this.#totalLow + len) >>> 0;
    if (low < this.#totalLow) this.#totalHigh = (this.#totalHigh + 1) >>> 0;
    this.#totalLow = low;

    while (pos < len) {
      const take = Math.min(64 - this.#offset, len - pos);
      this.#block.set(chunk.subarray(pos, pos + take), this.#offset);
      this.#offset += take;
      pos += take;
      if (this.#offset === 64) {
        this.#compress();
        this.#offset = 0;
      }
    }
  }

  digestHex(): string {
    const bitLow = (this.#totalLow << 3) >>> 0;
    const bitHigh = ((this.#totalHigh << 3) | (this.#totalLow >>> 29)) >>> 0;
    this.#block[this.#offset] = 0x80;
    this.#offset += 1;
    if (this.#offset > 56) {
      this.#block.fill(0, this.#offset, 64);
      this.#compress();
      this.#offset = 0;
    }
    this.#block.fill(0, this.#offset, 56);
    const view = new DataView(this.#block.buffer);
    view.setUint32(56, bitHigh, false);
    view.setUint32(60, bitLow, false);
    this.#compress();
    let hex = "";
    for (let i = 0; i < 8; i++) {
      hex += (this.#state[i] ?? 0).toString(16).padStart(8, "0");
    }
    return hex;
  }

  #compress(): void {
    const w = this.#words;
    const view = new DataView(this.#block.buffer);
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(i * 4, false);
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }

    let a = this.#state[0] ?? 0;
    let b = this.#state[1] ?? 0;
    let c = this.#state[2] ?? 0;
    let d = this.#state[3] ?? 0;
    let e = this.#state[4] ?? 0;
    let f = this.#state[5] ?? 0;
    let g = this.#state[6] ?? 0;
    let h = this.#state[7] ?? 0;

    for (let i = 0; i < 64; i++) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.#state[0] = ((this.#state[0] ?? 0) + a) >>> 0;
    this.#state[1] = ((this.#state[1] ?? 0) + b) >>> 0;
    this.#state[2] = ((this.#state[2] ?? 0) + c) >>> 0;
    this.#state[3] = ((this.#state[3] ?? 0) + d) >>> 0;
    this.#state[4] = ((this.#state[4] ?? 0) + e) >>> 0;
    this.#state[5] = ((this.#state[5] ?? 0) + f) >>> 0;
    this.#state[6] = ((this.#state[6] ?? 0) + g) >>> 0;
    this.#state[7] = ((this.#state[7] ?? 0) + h) >>> 0;
  }
}

export function toByteStream(body: ReadableStream<Uint8Array> | Uint8Array): ReadableStream<Uint8Array> {
  if (!(body instanceof Uint8Array)) return body;
  const copy = new Uint8Array(body);
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (copy.byteLength > 0) controller.enqueue(copy);
      controller.close();
    },
  });
}

export async function readAllBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export function streamWithLimits(
  body: ReadableStream<Uint8Array>,
  options?: { readonly maxBytes?: number | undefined; readonly expectedSha256?: string | undefined },
): { readonly stream: ReadableStream<Uint8Array>; readonly result: Promise<{ readonly size: number; readonly sha256: string }> } {
  const hasher = new Sha256Hasher();
  let size = 0;
  let resolveResult: (value: { readonly size: number; readonly sha256: string }) => void = () => undefined;
  let rejectResult: (reason: unknown) => void = () => undefined;
  const result = new Promise<{ readonly size: number; readonly sha256: string }>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  result.catch(() => undefined);

  const transform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (options?.maxBytes !== undefined && size > options.maxBytes) {
        const error = new AttachmentError("too-large", `Attachment exceeds maximum size of ${options.maxBytes} bytes.`);
        rejectResult(error);
        controller.error(error);
        return;
      }
      hasher.update(chunk);
      controller.enqueue(chunk);
    },
    flush(controller) {
      const sha256 = hasher.digestHex();
      if (options?.expectedSha256 !== undefined && sha256 !== options.expectedSha256.toLowerCase()) {
        const error = new AttachmentError("sha256-mismatch", "The attachment SHA-256 digest does not match X-Attachment-SHA256.");
        rejectResult(error);
        controller.error(error);
        return;
      }
      resolveResult({ size, sha256 });
    },
  });

  const stream = body.pipeThrough(transform);
  return { stream, result };
}

interface StoredEntry {
  readonly meta: AttachmentMeta;
  readonly owner: string;
  retained: boolean;
  readonly bytes: Uint8Array;
}

export function memoryAttachmentStore(): AttachmentStore {
  const entries = new Map<string, StoredEntry>();

  return {
    async put(input) {
      const hasher = new Sha256Hasher();
      const reader = input.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      const onAbort = () => {
        void reader.cancel().catch(() => undefined);
      };
      input.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        for (;;) {
          if (input.signal?.aborted === true) throw new AttachmentError("store-error", "Attachment upload aborted.");
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (input.maxBytes !== undefined && size > input.maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new AttachmentError("too-large", `Attachment exceeds maximum size of ${input.maxBytes} bytes.`);
          }
          hasher.update(value);
          chunks.push(new Uint8Array(value));
        }
      } finally {
        input.signal?.removeEventListener("abort", onAbort);
      }

      const sha256 = hasher.digestHex();
      if (input.expectedSha256 !== undefined && sha256 !== input.expectedSha256.toLowerCase()) {
        throw new AttachmentError("sha256-mismatch", "The attachment SHA-256 digest does not match X-Attachment-SHA256.");
      }

      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }

      const handle = crypto.randomUUID();
      const meta: AttachmentMeta = {
        handle,
        name: sanitizeAttachmentName(input.name),
        mediaType: normalizeAttachmentMediaType(input.mediaType),
        size,
        etag: `"${sha256}"`,
        sha256,
      };
      entries.set(handle, { meta, owner: input.owner, retained: input.retained, bytes });
      return meta;
    },

    async get(handle, owner) {
      const entry = entries.get(handle);
      if (entry === undefined || entry.owner !== owner) return undefined;
      return { ...entry.meta, body: toByteStream(entry.bytes) };
    },

    async head(handle, owner) {
      const entry = entries.get(handle);
      if (entry === undefined || entry.owner !== owner) return undefined;
      return entry.meta;
    },

    async keep(handle, owner) {
      const entry = entries.get(handle);
      if (entry === undefined || entry.owner !== owner) return false;
      entry.retained = true;
      return true;
    },

    async delete(handle, owner, options) {
      const entry = entries.get(handle);
      if (entry === undefined || entry.owner !== owner) return;
      if (entry.retained && options?.force !== true) return;
      entries.delete(handle);
    },
  };
}

export interface SessionAttachmentRegistry {
  readonly client: ClientAttachments;
  readonly call: CallAttachments;
  readonly hasPendingReleases: () => boolean;
  readonly close: () => Promise<void>;
}

/** `owner` can be a function: it runs one time, at the first operation. */
export function createSessionAttachmentRegistry(
  store: AttachmentStore,
  owner: string | (() => string),
  options?: { readonly releaseOnClose?: boolean | undefined },
): SessionAttachmentRegistry {
  let known: string | undefined;
  const ownerId = () => (known ??= typeof owner === "string" ? owner : owner());
  const tracked = new Set<string>();
  const releaseOnClose = options?.releaseOnClose !== false;

  const putWith = async (input: AttachmentPutInput, retained: boolean): Promise<AttachmentMeta> => {
    const meta = await store.put({
      owner: ownerId(),
      retained,
      name: sanitizeAttachmentName(input.name ?? ATTACHMENT_DEFAULT_NAME),
      mediaType: normalizeAttachmentMediaType(input.mediaType ?? ATTACHMENT_DEFAULT_MEDIA_TYPE),
      body: toByteStream(input.body),
      ...(input.size === undefined ? {} : { size: input.size }),
      ...(input.maxBytes === undefined ? {} : { maxBytes: input.maxBytes }),
      ...(input.expectedSha256 === undefined ? {} : { expectedSha256: input.expectedSha256 }),
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    });
    if (!retained && releaseOnClose) tracked.add(meta.handle);
    return meta;
  };

  const client: ClientAttachments = {
    put: (input) => putWith(input, false),
    get: (handle, getOptions) => store.get(handle, ownerId(), getOptions),
    head: (handle, headOptions) => store.head(handle, ownerId(), headOptions),
    release: async (handle) => {
      tracked.delete(handle);
      await store.delete(handle, ownerId(), { force: false });
    },
  };

  const call: CallAttachments = {
    put: (input) => putWith(input, true),
    get: (handle, getOptions) => store.get(handle, ownerId(), getOptions),
    head: (handle, headOptions) => store.head(handle, ownerId(), headOptions),
    keep: async (handle) => {
      const kept = await store.keep(handle, ownerId());
      if (kept) tracked.delete(handle);
      return kept;
    },
    release: async (handle) => {
      tracked.delete(handle);
      await store.delete(handle, ownerId(), { force: true });
    },
  };

  const hasPendingReleases = (): boolean => releaseOnClose && tracked.size > 0;

  const close = async (): Promise<void> => {
    if (!releaseOnClose || tracked.size === 0) return;
    const handles = [...tracked];
    tracked.clear();
    await Promise.allSettled(handles.map((handle) => store.delete(handle, ownerId(), { force: false })));
  };

  return { client, call, hasPendingReleases, close };
}
