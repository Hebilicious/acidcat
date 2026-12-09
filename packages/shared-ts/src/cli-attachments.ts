import { ATTACHMENT_DEFAULT_MEDIA_TYPE, attachmentMediaTypeForPath, sanitizeAttachmentName } from "@acid-cat/spec-ts";

import { DEFAULT_ATTACHMENT_OWNER, toByteStream } from "./attachments.ts";
import type { AttachmentStore, ClientAttachments } from "./attachments.ts";

export interface CliAttachmentFile {
  readonly name: string;
  readonly mediaType?: string | undefined;
  readonly body: ReadableStream<Uint8Array> | Uint8Array;
  readonly size?: number | undefined;
}

export class CliAttachmentOpenError extends Error {
  constructor(path: string) {
    super(`Cannot open attachment file ${path}.`);
    this.name = "CliAttachmentOpenError";
  }
}

export interface RegisterCliAttachmentOptions {
  readonly forwardedStore?: AttachmentStore | undefined;
  readonly sessionAttachments: ClientAttachments;
  readonly readStdin: () => Promise<Uint8Array>;
  readonly readFile: (path: string) => Promise<CliAttachmentFile | undefined>;
  readonly signal?: AbortSignal | undefined;
}

export async function registerCliAttachment(source: string, options: RegisterCliAttachmentOptions): Promise<string> {
  const put = async (file: {
    readonly name: string;
    readonly mediaType: string;
    readonly body: ReadableStream<Uint8Array> | Uint8Array;
    readonly size?: number | undefined;
  }): Promise<string> => {
    if (options.forwardedStore !== undefined) {
      const meta = await options.forwardedStore.put({
        owner: DEFAULT_ATTACHMENT_OWNER,
        retained: false,
        name: file.name,
        mediaType: file.mediaType,
        body: toByteStream(file.body),
        ...(file.size === undefined ? {} : { size: file.size }),
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      });
      return meta.handle;
    }
    const meta = await options.sessionAttachments.put({
      name: file.name,
      mediaType: file.mediaType,
      body: file.body,
      ...(file.size === undefined ? {} : { size: file.size }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    return meta.handle;
  };
  if (source === "-") {
    const bytes = await options.readStdin();
    return await put({ name: "stdin", mediaType: ATTACHMENT_DEFAULT_MEDIA_TYPE, body: bytes, size: bytes.byteLength });
  }
  const opened = await options.readFile(source);
  if (opened === undefined) throw new CliAttachmentOpenError(source);
  return await put({
    name: sanitizeAttachmentName(opened.name),
    mediaType: opened.mediaType ?? attachmentMediaTypeForPath(source),
    body: opened.body,
    size: opened.size,
  });
}

export async function nodeReadAttachmentFile(filePath: string): Promise<CliAttachmentFile | undefined> {
  if (typeof process === "undefined" || typeof process.getBuiltinModule !== "function") return undefined;
  const fs = process.getBuiltinModule("node:fs");
  const path = process.getBuiltinModule("node:path");
  if (fs === undefined || path === undefined) return undefined;
  try {
    const stat = await fs.promises.stat(filePath);
    if (!stat.isFile()) return undefined;
    const nodeStream = fs.createReadStream(filePath);
    const iterator = nodeStream[Symbol.asyncIterator]();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const next = await iterator.next();
        if (next.done === true) {
          controller.close();
          return;
        }
        const chunk: unknown = next.value;
        if (chunk instanceof Uint8Array) controller.enqueue(chunk);
        else if (typeof chunk === "string") controller.enqueue(new TextEncoder().encode(chunk));
      },
      async cancel() {
        nodeStream.destroy();
        await iterator.return?.();
      },
    });
    return {
      name: path.basename(filePath),
      mediaType: attachmentMediaTypeForPath(filePath),
      body,
      size: stat.size,
    };
  } catch {
    return undefined;
  }
}
