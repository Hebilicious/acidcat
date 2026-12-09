import { defineNuxtPlugin, useNuxtApp, useRuntimeConfig } from "#app";
import { WebMcp } from "@acid-cat/core-effect";
import { Effect, Option, Scope, Stream, SubscriptionRef } from "effect";

import { createWebMcpController } from "../shared/composables";
import { createActivityHost } from "../shared/webmcp-host";
import type { AcidCatEffectContext } from "./plugin";

function getEffectContext(): AcidCatEffectContext | undefined {
  const nuxtApp = useNuxtApp();
  return nuxtApp.$acidCatEffect;
}

export default defineNuxtPlugin({
  name: "acid-cat:webmcp-effect",
  async setup() {
    const config = useRuntimeConfig().public.acidCat;
    let installation: WebMcp.Installation | undefined;
    let stopFn: (id?: string) => void = () => undefined;

    const context = getEffectContext();
    const webmcp = createWebMcpController({
      retry: () => {
        if (installation !== undefined && context !== undefined) {
          void context.runPromise(installation.retry);
        }
      },
      remove: async () => {
        if (installation !== undefined && context !== undefined) {
          await context.runPromise(installation.remove);
        }
      },
      stop: (id?: string) => {
        stopFn(id);
      },
    });

    if (context !== undefined && config.webmcpTarget !== null) {
      const nativeHost = WebMcp.findHost();
      if (nativeHost !== undefined) {
        const proxy = createActivityHost(nativeHost, webmcp.setActivities);
        stopFn = proxy.stop;
        const installed = await context.runPromise(
          WebMcp.install(context.session, { host: proxy.host }).pipe(Scope.provide(context.scope)),
        );
        if (Option.isSome(installed)) {
          installation = installed.value;
          const current = await context.runPromise(SubscriptionRef.get(installation.status));
          webmcp.setStatus(current.phase, current.message);
          await context.runPromise(
            SubscriptionRef.changes(installation.status).pipe(
              Stream.runForEach((next) =>
                Effect.sync(() => {
                  webmcp.setStatus(next.phase, next.message);
                }),
              ),
              Effect.forkIn(context.scope),
            ),
          );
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
