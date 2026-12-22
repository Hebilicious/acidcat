import { App, Capability, Http, Mcp, Remote, Session } from "@acid-cat/core-effect";
import type { Provider } from "@acid-cat/core-effect";
import * as Capnp from "@acid-cat/core-effect/Capnp";
import * as NodeCapnp from "@acid-cat/core-effect/NodeCapnp";
import * as NodeServer from "@acid-cat/core-effect/NodeServer";
import * as Skill from "@acid-cat/core-effect/Skill";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeStdio from "@effect/platform-node/NodeStdio";
import { Console, Context, Effect, Layer, Option, SubscriptionRef } from "effect";

import airconBindingsJson from "../acidcatgen/aircon.bindings.json" with { type: "json" };
import * as catalog from "./acidcatgen/catalog.ts";
import { onlineStatus, RequestAuth, Unit, unitApp } from "./unit.ts";

export * from "./unit.ts";

export class Files extends Context.Service<Files, { readonly writeFile: (path: string, text: string) => Promise<void> }>()("aircon/Files") {}

const socket = process.env.AIRCON_SOCKET;

const written = (path: string, status: unknown) =>
  Effect.gen(function* () {
    const files = yield* Effect.serviceOption(Files);
    if (Option.isNone(files)) return yield* Effect.fail(catalog.FailureWriteFailed.make({ _tag: "WriteFailed" }));
    yield* Effect.tryPromise({ try: () => files.value.writeFile(path, JSON.stringify(status)), catch: () => catalog.FailureWriteFailed.make({ _tag: "WriteFailed" }) });
    return null;
  });

const statusExport = Capability.make({
  ...catalog.airconStatusExport,
  run: ({ path }) => Effect.flatMap(Effect.flatMap(onlineStatus, SubscriptionRef.get), (status) => written(path, status)),
});

const adminToken = process.env.AIRCON_ADMIN_TOKEN;
const powerLimitRaw = process.env.AIRCON_POWER_LIMIT;
const powerLimit = powerLimitRaw !== undefined && /^\d+$/.test(powerLimitRaw) ? Number(powerLimitRaw) : undefined;

export const requestAuthLayer = Layer.effect(
  RequestAuth,
  Remote.IncomingRequest.use((request) =>
    Effect.sync(() => {
      const auth = request.headers.get("Authorization") ?? "";
      return { role: auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : undefined };
    }),
  ),
);

export const requestPrincipal = (token: string | undefined) => () =>
  RequestAuth.use(({ role }) => Effect.succeed(token !== undefined && role === token ? Option.some("admin") : Option.none<string>()));

const httpCapnp = Capnp.httpCodec(Capnp.parseCapnpBindings(JSON.stringify(airconBindingsJson)), { target: "api" });

const serverRun = Capability.make({
  ...catalog.airconServerRun,
  finishAfterCancel: true,
  run: ({ admin, capnp, port }) =>
    Effect.gen(function* () {
      const resolvedAdminToken = admin?.token ?? adminToken;
      const resolvedPowerLimit = admin?.powerLimit ?? powerLimit;
      const application = yield* Session.Application;
      const unit = yield* Effect.serviceOption(Unit);
      const attachments = { store: Session.memoryAttachmentStore() };
      const services = resolvedAdminToken !== undefined && Option.isSome(unit)
        ? Layer.merge(Layer.succeed(Unit, { ...unit.value, adminToken: resolvedAdminToken, powerLimit: resolvedPowerLimit }), requestAuthLayer)
        : undefined;
      const rpc = capnp === undefined ? undefined : yield* NodeCapnp.serve(application, services ?? Layer.empty, {
        target: "api",
        port: capnp,
        services: "per-request",
        attachments,
      }).pipe(Effect.orDie);
      const api =
        services !== undefined
          ? Http.toWebHandler(
              aircon,
              services,
              {
                target: "api",
                base: "/api",
                capnp: httpCapnp,
                services: "per-request",
                attachments: { ...attachments, owner: requestPrincipal(resolvedAdminToken) },
                onResponse: ({ request, status, headers }) =>
                  Effect.sync(() => {
                    const requestId = request.headers.get("X-Request-Id");
                    if (requestId !== null) headers.set("X-Request-Id", requestId);
                    if (status === 401) headers.set("WWW-Authenticate", 'Bearer realm="aircon"');
                  }),
              },
            )
          : Http.toWebHandler(application, {
              target: "api",
              base: "/api",
              capnp: httpCapnp,
              attachments,
              onResponse: ({ request, headers }) =>
                Effect.sync(() => {
                  const requestId = request.headers.get("X-Request-Id");
                  if (requestId !== null) headers.set("X-Request-Id", requestId);
                }),
            });
      return yield* NodeServer.serveUntilCancelled(
        { "/api": api },
        {
          ...(socket === undefined ? { hostname: "0.0.0.0", port: port ?? 0 } : { path: socket }),
          listening: ({ url }) => Console.error(rpc === undefined ? `${url}/api` : `${url}/api\n${rpc.address}`),
        },
      );
    }).pipe(Effect.scoped),
});

const mcpServe = Capability.make({
  ...catalog.airconMcpServe,
  finishAfterCancel: true,
  run: ({ textOnly }) =>
    Effect.flatMap(Session.Application, (application) =>
      Mcp.serveStdio(application, { name: "aircon", version: "0.1.0", textOnly, attachments: { store: Session.memoryAttachmentStore() } }).pipe(Effect.provide(NodeStdio.layer), Effect.orDie, Effect.as(null)),
    ),
});

const skills: Skill.Skills = { aircon: await Effect.runPromise(Skill.read(new URL("./", import.meta.resolve("#mcp-skills/aircon/SKILL.md"))).pipe(Effect.provide(NodeServices.layer))) };

export const aircon: App.App<Unit> = { ...unitApp, capabilities: [...unitApp.capabilities, statusExport, serverRun, mcpServe], skills };

export function forwardedTo(provider: Provider.Shape): App.App<never> {
  const statusExportOfServer = Capability.make({
    ...catalog.airconStatusExport,
    run: ({ path }) =>
      Effect.gen(function* () {
        const status = yield* provider.invoke(catalog.airconStatusGet.id, {});
        if ("kind" in status) return yield* new Session.CallFailed(status);
        if (!status.ok) return yield* Effect.fail(catalog.FailureOffline.make({}));
        return yield* written(path, status.value);
      }),
  });
  const app = App.make({ ...catalog.application, resolveScopes: { admin: () => undefined }, capabilities: [statusExportOfServer, serverRun, mcpServe], skills });
  return App.forwardRest(app, catalog.declarations, Effect.succeed(provider));
}
