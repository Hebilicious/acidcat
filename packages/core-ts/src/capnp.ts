import { memoryAttachmentStore } from "@acid-cat/shared-ts/attachments";
import type { AttachmentStore } from "@acid-cat/shared-ts/attachments";
import { encodeJsonBytes } from "@acid-cat/shared-ts/capnp/acidcat-schema";
import type { WireCapabilityInfo, WireCapabilityUpdate } from "@acid-cat/shared-ts/capnp/acidcat-schema";
import { bindService } from "@acid-cat/shared-ts/capnp/bindings";
import type { CapnpBindings } from "@acid-cat/shared-ts/capnp/bindings";
import { createHttpCapnpCodec } from "@acid-cat/shared-ts/capnp/http-codec";
import type { HttpCapnpCodecOptions } from "@acid-cat/shared-ts/capnp/http-codec";
import type { HttpCapnpCodec } from "@acid-cat/shared-ts/http-capnp";
import { CapnpClient } from "@acid-cat/shared-ts/capnp/client";
import type { CapnpActiveCallHandle, CapnpAuthStatus, CapnpClientOptions } from "@acid-cat/shared-ts/capnp/client";
import { memoryCapnpTransportPair, webSocketCapnpTransport } from "@acid-cat/shared-ts/capnp/framing";
import type { BinaryWebSocketLike, CapnpConnectionTransport, CapnpLimits } from "@acid-cat/shared-ts/capnp/framing";
import { capnpAttachmentAdapter, serveCapnpConnection } from "@acid-cat/shared-ts/capnp/server";
import type {
  CapnpAuthDecision,
  CapnpAuthRequest,
  CapnpConnectionServerOptions,
  CapnpServedConnection,
  CapnpSessionAdapter,
} from "@acid-cat/shared-ts/capnp/server";
import { CallFailureError, callFailure } from "@acid-cat/spec-ts";
import type { Availability, CapabilityUpdate, Occurrence } from "@acid-cat/spec-ts";

import type { App, ToJsonSchema } from "./app.ts";
import { openContext } from "./context.ts";
import type { ContextOption } from "./context.ts";
import type { Provider } from "./provider.ts";
import { createSession, maxAgeOf, subscribeWithMaxAge } from "./session.ts";
import type { Session } from "./session.ts";

export { parseCapnpBindings } from "@acid-cat/shared-ts/capnp/bindings";
export { createHttpCapnpCodec as httpCapnpCodec };
export { CapnpClient, memoryCapnpTransportPair, webSocketCapnpTransport };
export type {
  BinaryWebSocketLike,
  CapnpBindings,
  CapnpActiveCallHandle,
  CapnpAuthDecision,
  CapnpAuthRequest,
  CapnpAuthStatus,
  CapnpClientOptions,
  CapnpConnectionTransport,
  CapnpLimits,
  CapnpServedConnection,
  HttpCapnpCodec,
  HttpCapnpCodecOptions,
};

export interface CapnpAttachmentsOptions {
  readonly store?: AttachmentStore | undefined;
  readonly maximumBytes?: number | undefined;
  readonly owner?: ((auth: CapnpAuthRequest | undefined) => string | undefined | Promise<string | undefined>) | undefined;
}

export type CapnpOptions<Context> = ContextOption<Context> & {
  readonly bindings?: CapnpBindings | undefined;
  readonly target?: string | undefined;
  readonly toJsonSchema?: ToJsonSchema | undefined;
  readonly mode?: "gate" | "direct" | undefined;
  readonly limits?: CapnpLimits | undefined;
  readonly bufferLimit?: number | undefined;
  readonly batchLimit?: number | undefined;
  readonly authTimeoutMs?: number | undefined;
  readonly attachmentChunkBytes?: number | undefined;
  readonly closing?: AbortSignal | undefined;
  readonly attachments?: CapnpAttachmentsOptions | undefined;
};

function requestFromAuth(auth: CapnpAuthRequest | undefined): Request {
  const headers = new Headers();
  if (auth !== undefined) {
    if (auth.bearerToken.length > 0) headers.set("authorization", `Bearer ${auth.bearerToken}`);
    for (const h of auth.metadata) {
      if (h.name.length > 0) headers.append(h.name, h.value);
    }
  }
  return new Request("http://capnp.local/", { headers });
}

function wireCapabilitiesOf(session: Session, listed: ReadonlyMap<string, Availability>): WireCapabilityInfo[] {
  const catalogCaps = session.catalog.capabilities;
  return [...listed.entries()].map(([id, availability]) => {
    const decl = catalogCaps[id];
    return {
      id,
      availability,
      hasState: decl?.state !== undefined,
      readOnly: decl?.readOnly,
      destructive: decl?.destructive,
      idempotent: decl?.idempotent,
    };
  });
}

function adaptSession(
  session: Session,
  releaseContext: () => Promise<void>,
  maxAttachmentBytes: number | undefined,
): CapnpSessionAdapter {
  const toWireUpdate = (update: CapabilityUpdate): WireCapabilityUpdate => {
    if (update.type === "availability") {
      const map = new Map<string, Availability>(
        update.capabilities.map((c) => [c.id, c.available ? { available: true } : { available: false, reason: c.reason }]),
      );
      return { tag: "availability", capabilities: wireCapabilitiesOf(session, map) };
    }
    return { tag: "state", id: update.id, valueBytes: encodeJsonBytes(update.value) };
  };

  return {
    listCapabilities: async () => wireCapabilitiesOf(session, await session.capabilities()),
    listEvents: () => [...session.eventHandles.keys()],
    invoke: (id, input, signal) => session.invoke(id, input, { signal }),
    subscribe: async (id, input, resume, signal) => {
      const maxAge = resume.maxAgeMs === undefined ? { kind: "absent" as const } : maxAgeOf(resume.maxAgeMs);
      const result = await subscribeWithMaxAge(session, id, input, {
        signal,
        cursor: resume.cursor,
        maxAge,
      });
      if ("kind" in result) return { ok: false, failure: result };
      return { ok: true, stream: result };
    },
    getState: async (id) => {
      const result = await session.state(id);
      if ("kind" in result) return { ok: false, failure: result };
      return { ok: true, value: result.value };
    },
    watchCapabilities: async (signal) => {
      const observed = await session.observe({ signal });
      if ("kind" in observed) return { ok: false, failure: observed };
      const stream = observed;
      async function* mapUpdates(): AsyncIterable<WireCapabilityUpdate> {
        for await (const item of stream) yield toWireUpdate(item);
      }
      return { ok: true, stream: mapUpdates() };
    },
    attachments: session.attachments === undefined ? undefined : capnpAttachmentAdapter(session.attachments, maxAttachmentBytes),
    close: async () => {
      await session.dispose();
      await releaseContext();
    },
  };
}

export function capnpServerOptions<Context>(
  app: App<Context>,
  options: CapnpOptions<Context>,
): CapnpConnectionServerOptions {
  const attachmentStore = options.attachments === undefined ? undefined : (options.attachments.store ?? memoryAttachmentStore());
  const mode = options.mode ?? "gate";

  const openFor = async (auth: CapnpAuthRequest | undefined): Promise<CapnpAuthDecision> => {
    const req = requestFromAuth(auth);
    const opened = await openContext<Context>(options, req);
    if ("refusal" in opened) {
      return { refused: true, status: opened.refusal.status, message: opened.refusal.message };
    }
    const owner = attachmentStore === undefined ? undefined : await options.attachments?.owner?.(auth);
    const session = createSession(app, {
      target: options.target ?? "api",
      context: opened.context,
      toJsonSchema: options.toJsonSchema,
      ...(options.bufferLimit === undefined ? {} : { bufferLimit: options.bufferLimit }),
      ...(attachmentStore === undefined
        ? {}
        : {
            attachments: attachmentStore,
            ...(owner === undefined ? {} : { attachmentOwner: owner }),
            releaseAttachmentsOnClose: true,
          }),
    });
    return {
      refused: false,
      session: adaptSession(session, opened.release, options.attachments?.maximumBytes),
    };
  };

  return {
    mode,
    service: bindService(options, app.capabilities),
    limits: options.limits,
    batchLimit: options.batchLimit,
    bufferLimit: options.bufferLimit,
    authTimeoutMs: options.authTimeoutMs,
    attachmentChunkBytes: options.attachmentChunkBytes,
    closing: options.closing,
    authenticate: mode === "gate" ? (auth) => openFor(auth) : undefined,
    openDirectSession:
      mode === "direct"
        ? async () => {
            const decision = await openFor(undefined);
            if (decision.refused) throw new Error(decision.message);
            return decision.session;
          }
        : undefined,
  };
}

export function serveCapnpTransport<Context>(
  transport: CapnpConnectionTransport,
  app: App<Context>,
  options: CapnpOptions<Context>,
): CapnpServedConnection {
  return serveCapnpConnection(transport, capnpServerOptions(app, options));
}

export function capnpClient(transport: CapnpConnectionTransport, options?: CapnpClientOptions): CapnpClient {
  return new CapnpClient(transport, options);
}

export function capnpProvider(client: CapnpClient): Provider {
  return {
    capabilities: async () => {
      try {
        const listed = await client.listCapabilities();
        return new Map(listed.map((c) => [c.id, c.availability]));
      } catch (error) {
        return callFailure("unavailable", error instanceof Error ? error.message : String(error));
      }
    },
    invoke: (id, input, options) => client.invoke(id, input, options?.signal),
    subscribe: async (id, input, options) => {
      try {
        const resume = {
          ...(options?.cursor === undefined ? {} : { cursor: options.cursor }),
          ...(options?.maxAgeMs === undefined ? {} : { maxAgeMs: options.maxAgeMs }),
        };
        const started = await client.subscribe(id, input, resume, options?.signal);
        if (!started.ok) return started.failure;
        const stream = started.stream;
        async function* wrap(): AsyncIterable<Occurrence> {
          try {
            for await (const occ of stream) yield occ;
          } catch (error) {
            throw new CallFailureError(callFailure("internal", error instanceof Error ? error.message : String(error)));
          }
        }
        return wrap();
      } catch (error) {
        return callFailure("unavailable", error instanceof Error ? error.message : String(error));
      }
    },
    state: async (id) => {
      try {
        const result = await client.getState(id);
        return result.ok ? result : result.failure;
      } catch (error) {
        return callFailure("unavailable", error instanceof Error ? error.message : String(error));
      }
    },
    observe: async (options) => {
      try {
        const started = await client.watchCapabilities(options?.signal);
        if (!started.ok) return started.failure;
        const stream = started.stream;
        async function* wrap(): AsyncIterable<CapabilityUpdate> {
          for await (const u of stream) {
            if (u.tag === "availability") {
              yield {
                type: "availability",
                capabilities: u.capabilities.map((c) => (c.availability.available ? { id: c.id, available: true } : { id: c.id, available: false, reason: c.availability.reason })),
              };
            } else {
              const text = new TextDecoder().decode(u.valueBytes);
              const parsed: unknown = JSON.parse(text);
              yield { type: "state", id: u.id, value: parsed };
            }
          }
        }
        return wrap();
      } catch (error) {
        return callFailure("unavailable", error instanceof Error ? error.message : String(error));
      }
    },
  };
}
