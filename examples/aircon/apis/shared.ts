import { createSession, httpHandler, memoryAttachmentStore } from "@acid-cat/core-ts";
import type { AttachmentStore, HttpSettings, Session } from "@acid-cat/core-ts";

import { aircon, attachmentOwner } from "../core-ts/aircon.ts";
import type { Context, Unit } from "../core-ts/aircon.ts";

export interface ApiOptions {
  readonly cors?: HttpSettings["cors"];
  readonly unit: Unit;
  readonly allowedOrigins?: readonly string[] | undefined;
  readonly adminToken?: string | undefined;
  readonly powerLimit?: number | undefined;
  readonly attachments?: AttachmentStore | undefined;
}

const defaultStores = new WeakMap<Unit, AttachmentStore>();

export function attachmentStoreOf(options: ApiOptions): AttachmentStore {
  if (options.attachments !== undefined) return options.attachments;
  let store = defaultStores.get(options.unit);
  if (store === undefined) {
    store = memoryAttachmentStore();
    defaultStores.set(options.unit, store);
  }
  return store;
}

export const openSession = (options: ApiOptions): Session<Context> =>
  createSession(aircon, {
    target: "api",
    context: { unit: options.unit },
    attachments: attachmentStoreOf(options),
    attachmentOwner: "default",
    releaseAttachmentsOnClose: false,
  });

export const httpSurface = (options: ApiOptions, base: string) => {
  if (options.adminToken !== undefined) {
    options.unit.adminToken = options.adminToken;
    options.unit.powerLimit = options.powerLimit;
  }
  return httpHandler(aircon, {
    cors: options.cors,
    allowedOrigins: options.allowedOrigins ?? [],
    createContext: (request): Context => {
      const auth = request.headers.get("Authorization") ?? "";
      return { unit: options.unit, role: auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : undefined };
    },
    base,
    attachments: { store: attachmentStoreOf(options), owner: attachmentOwner },
    onResponse: ({ request, status, headers }) => {
      const requestId = request.headers.get("X-Request-Id");
      if (requestId !== null) headers.set("X-Request-Id", requestId);
      if (status === 401) headers.set("WWW-Authenticate", 'Bearer realm="aircon"');
    },
  });
};

/** True if the request comes from an origin that the API does not allow (spec/surfaces/README.md#remote-surfaces). */
export function foreignOrigin(request: Request, options: ApiOptions): boolean {
  const origin = request.headers.get("Origin");
  return origin !== null && !(options.allowedOrigins ?? []).includes(origin);
}

export const forbidden = () => new Response(null, { status: 403 });
