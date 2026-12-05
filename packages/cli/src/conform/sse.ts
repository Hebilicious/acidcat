export interface SseMessage {
  readonly event?: string;
  readonly id?: string;
  readonly data: string;
}

type SseFrame = { readonly type: "comment" } | { readonly type: "message"; readonly message: SseMessage };

export function sseReader(response: Response) {
  if (response.body === null) throw new Error("the response has no body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let pendingCr = false;
  const read = async (): Promise<SseFrame | undefined> => {
    for (;;) {
      const end = text.indexOf("\n\n");
      if (end !== -1) {
        const raw = text.slice(0, end);
        text = text.slice(end + 2);
        return parse(raw);
      }
      const chunk = await reader.read();
      if (chunk.done) {
        const rest = text + (pendingCr ? "\n" : "");
        text = "";
        pendingCr = false;
        return rest.trim() === "" ? undefined : parse(rest);
      }
      const decoded = (pendingCr ? "\r" : "") + decoder.decode(chunk.value, { stream: true });
      pendingCr = decoded.endsWith("\r");
      text += toLineFeeds(pendingCr ? decoded.slice(0, -1) : decoded);
    }
  };
  return {
    async next(): Promise<SseMessage | undefined> {
      for (;;) {
        const frame = await read();
        if (frame === undefined) return undefined;
        if (frame.type === "message") return frame.message;
      }
    },
    cancel: () => reader.cancel().catch(() => undefined),
  };
}

function parse(raw: string): SseFrame {
  const fields: { event?: string; id?: string; data: string[] } = { data: [] };
  const lines = raw.split("\n");
  if (lines.every((line) => line.startsWith(":"))) return { type: "comment" };
  for (const line of lines) {
    if (line.startsWith(":")) continue;
    const colon = line.indexOf(":");
    const name = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (name === "event") fields.event = value;
    else if (name === "id") fields.id = value;
    else if (name === "data") fields.data.push(value);
  }
  const message = { ...(fields.event === undefined ? {} : { event: fields.event }), ...(fields.id === undefined ? {} : { id: fields.id }), data: fields.data.join("\n") };
  return { type: "message", message };
}

/** An SSE line ends with CRLF, LF or CR. A CR at the end of a chunk waits for the next chunk, which can start with LF. */
function toLineFeeds(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}
