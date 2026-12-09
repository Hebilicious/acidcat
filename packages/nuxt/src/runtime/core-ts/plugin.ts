import { defineNuxtPlugin, useRuntimeConfig } from "#app";
import { application, declarations } from "#acid-cat/runtime-ts";
import { createSession, defineApp, forwardRest, httpClient } from "@acid-cat/core-ts";
import type { Session } from "@acid-cat/core-ts";

import { createForwardedFetch } from "../shared/fetch";

export interface AcidCatTsContext {
  readonly session: Session;
  readonly ssrForwarding: boolean;
}

export default defineNuxtPlugin({
  name: "acid-cat:core-ts",
  setup(nuxtApp) {
    const config = useRuntimeConfig().public.acidCat;
    const httpBase: unknown = config?.httpBase;
    const clientTarget: unknown = config?.clientTarget;
    if (typeof httpBase !== "string" || typeof clientTarget !== "string") {
      return {};
    }

    const forwarded = createForwardedFetch(httpBase);
    const client = httpClient(forwarded.baseUrl, {
      fetch: forwarded.fetch,
      ...(import.meta.client && config.httpWebsocket ? { events: "websocket" } : {}),
    });
    const app = forwardRest(
      defineApp({
        ...application,
        capabilities: [],
        events: [],
      }),
      declarations,
      () => client,
    );
    const session = createSession(app, {
      target: clientTarget,
      context: {},
    });

    if (import.meta.server) {
      const cleanup = () => {
        void session.dispose();
      };
      nuxtApp.hook("app:rendered", cleanup);
      nuxtApp.hook("app:error", cleanup);
    }

    const context: AcidCatTsContext = {
      session,
      ssrForwarding: config.ssrForwarding,
    };

    return {
      provide: {
        acidCat: context,
      },
    };
  },
});
