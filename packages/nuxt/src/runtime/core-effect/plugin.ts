import { defineNuxtPlugin, useRuntimeConfig } from "#app";
import { application, declarations } from "#acid-cat/runtime-effect";
import { App, Handles, Http, Session } from "@acid-cat/core-effect";
import { Effect, Exit, Layer, Scope } from "effect";
import { FetchHttpClient } from "effect/http";

import { createForwardedFetch } from "../shared/fetch";

export interface AcidCatEffectContext {
  readonly session: Session.Session;
  readonly handles: ReadonlyMap<string, Handles.Handle>;
  readonly scope: Scope.Closeable;
  readonly ssrForwarding: boolean;
  readonly runPromise: <A, E>(effect: Effect.Effect<A, E>, options?: { readonly signal?: AbortSignal | undefined }) => Promise<A>;
  readonly dispose: () => Promise<void>;
}

export default defineNuxtPlugin({
  name: "acid-cat:core-effect",
  async setup(nuxtApp) {
    const config = useRuntimeConfig().public.acidCat;
    const httpBase: unknown = config?.httpBase;
    const clientTarget: unknown = config?.clientTarget;
    if (typeof httpBase !== "string" || typeof clientTarget !== "string") {
      return {};
    }

    const forwarded = createForwardedFetch(httpBase);
    const httpLayer = Layer.provide(FetchHttpClient.layer, Layer.succeed(FetchHttpClient.Fetch, forwarded.fetch));
    const client = Http.client(forwarded.baseUrl, {
      layer: httpLayer,
      ...(import.meta.client && config.httpWebsocket ? { events: "websocket" } : {}),
    });
    const app = App.forwardRest(
      App.make({
        ...application,
        capabilities: [],
        events: [],
      }),
      declarations,
      Effect.succeed(client),
    );

    const scope = Effect.runSync(Scope.make());
    const session = await Effect.runPromise(Session.make(app, { target: clientTarget }).pipe(Scope.provide(scope)));
    const handles = await Effect.runPromise(Handles.make(app, session).pipe(Scope.provide(scope)));

    let disposed = false;
    const dispose = async () => {
      if (disposed) return;
      disposed = true;
      await Effect.runPromise(Scope.close(scope, Exit.void));
    };

    if (import.meta.server) {
      const cleanup = () => {
        void dispose();
      };
      nuxtApp.hook("app:rendered", cleanup);
      nuxtApp.hook("app:error", cleanup);
    }

    const context: AcidCatEffectContext = {
      session,
      handles,
      scope,
      ssrForwarding: config.ssrForwarding,
      runPromise: (effect, options) => Effect.runPromise(effect, options),
      dispose,
    };

    return {
      provide: {
        acidCatEffect: context,
      },
    };
  },
});
