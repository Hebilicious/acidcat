import { defineNuxtPlugin, useNuxtApp, useRuntimeConfig } from "#app";
import { findHost, installWebMcp } from "@acid-cat/core-ts";
import type { Installation } from "@acid-cat/core-ts";

import { createWebMcpController } from "../shared/composables";
import { createActivityHost } from "../shared/webmcp-host";
import type { AcidCatTsContext } from "./plugin";

function getTsContext(): AcidCatTsContext | undefined {
  const nuxtApp = useNuxtApp();
  const value: unknown = nuxtApp.$acidCat;
  if (typeof value === "object" && value !== null && "session" in value) {
    return nuxtApp.$acidCat;
  }
  return undefined;
}

export default defineNuxtPlugin({
  name: "acid-cat:webmcp-ts",
  setup() {
    const config = useRuntimeConfig().public.acidCat;
    let installation: Installation | undefined;
    let stopFn: (id?: string) => void = () => undefined;

    const webmcp = createWebMcpController({
      retry: () => {
        installation?.retry();
      },
      remove: async () => {
        await installation?.dispose();
      },
      stop: (id?: string) => {
        stopFn(id);
      },
    });

    const context = getTsContext();
    if (context !== undefined && config.webmcpTarget !== null) {
      const nativeHost = findHost();
      if (nativeHost !== undefined) {
        const proxy = createActivityHost(nativeHost, webmcp.setActivities);
        stopFn = proxy.stop;
        installation = installWebMcp(context.session, { host: proxy.host });
        if (installation !== undefined) {
          const snapshot = installation.status.getSnapshot();
          webmcp.setStatus(snapshot.phase, snapshot.message);
          installation.status.subscribe((next) => {
            webmcp.setStatus(next.phase, next.message);
          });
        }
      }
    }

    return {
      provide: {
        acidCatWebMcp: webmcp.controller,
      },
    };
  },
});
