import { writeFile } from "node:fs/promises";

import { capabilitiesFor, cliFailureFormat, cliFormat, defineApp, fail, forwardRest, httpHandler, memoryAttachmentStore, ok, runMcpStdio } from "@acid-cat/core-ts";
import type { App, CliOutput, CliUi, Provider } from "@acid-cat/core-ts";
import { httpCapnpCodec, parseCapnpBindings } from "@acid-cat/core-ts/capnp";
import { readSkill, serveUntilCancelled } from "@acid-cat/core-ts/node";
import { serveCapnp } from "@acid-cat/core-ts/node-capnp";

import airconBindingsJson from "../acidcatgen/aircon.bindings.json" with { type: "json" };
import * as catalog from "./acidcatgen/catalog.ts";
import type { Status } from "./acidcatgen/catalog.ts";
import { statusChanged, statusGet, unitApp } from "./unit.ts";
import type { Context } from "./unit.ts";

export * from "./unit.ts";

const capability = capabilitiesFor<Context>();

const socket = process.env.AIRCON_SOCKET;

const written = (path: string, status: unknown) =>
  writeFile(path, JSON.stringify(status)).then(
    () => ok(null),
    () => fail({ _tag: "WriteFailed" }),
  );

const statusExport = capability({
  ...catalog.airconStatusExport,
  run: ({ path }, { context }) => {
    const { online, firmware: _firmware, ...status } = context.unit.state;
    return online ? written(path, status) : fail({ _tag: "Offline" });
  },
});

export const bearerToken = (request: Request): string | undefined => {
  const auth = request.headers.get("Authorization") ?? "";
  return auth.startsWith("Bearer ") ? auth.slice("Bearer ".length) : undefined;
};

const adminToken = process.env.AIRCON_ADMIN_TOKEN;
const powerLimitRaw = process.env.AIRCON_POWER_LIMIT;
const powerLimit = powerLimitRaw !== undefined && /^\d+$/.test(powerLimitRaw) ? Number(powerLimitRaw) : undefined;

export const attachmentOwner = (_request: Request, { unit, role }: Context) =>
  unit.adminToken !== undefined && role === unit.adminToken ? "admin" : undefined;

const httpCapnp = httpCapnpCodec(parseCapnpBindings(JSON.stringify(airconBindingsJson)), { target: "api" });

const serverRun = capability({
  ...catalog.airconServerRun,
  finishAfterCancel: true,
  run: async ({ admin, capnp, port }, { signal, application, context }) => {
    const resolvedAdminToken = admin?.token ?? adminToken;
    const resolvedPowerLimit = admin?.powerLimit ?? powerLimit;
    const attachments = { store: memoryAttachmentStore() };
    const createContext = (request: Request): Context => ({ unit: context.unit, role: bearerToken(request) });
    const api =
      resolvedAdminToken !== undefined
        ? (() => {
            context.unit.adminToken = resolvedAdminToken;
            context.unit.powerLimit = resolvedPowerLimit;
            return httpHandler(aircon, {
              target: "api",
              base: "/api",
              capnp: httpCapnp,
              attachments: { ...attachments, owner: attachmentOwner },
              createContext,
              onResponse: ({ request, status, headers }) => {
                const requestId = request.headers.get("X-Request-Id");
                if (requestId !== null) headers.set("X-Request-Id", requestId);
                if (status === 401) headers.set("WWW-Authenticate", 'Bearer realm="aircon"');
              },
            });
          })()
        : httpHandler(application, {
            target: "api",
            base: "/api",
            capnp: httpCapnp,
            attachments,
            onResponse: ({ request, headers }) => {
              const requestId = request.headers.get("X-Request-Id");
              if (requestId !== null) headers.set("X-Request-Id", requestId);
            },
          });
    const rpcOptions = { target: "api", port: capnp, attachments };
    await using rpc = capnp === undefined ? undefined : await (
      resolvedAdminToken === undefined
        ? application.use((app, current) => serveCapnp(app, { ...rpcOptions, context: current }))
        : serveCapnp(aircon, { ...rpcOptions, createContext })
    );
    return await serveUntilCancelled(
      { "/api": api },
      {
        ...(socket === undefined ? { hostname: "0.0.0.0", port: port ?? 0 } : { path: socket }),
        signal,
        listening: ({ url }) => {
          console.error(`${url}/api`);
          if (rpc !== undefined) console.error(rpc.address);
        },
      },
    );
  },
});

const mcpServe = capability({
  ...catalog.airconMcpServe,
  finishAfterCancel: true,
  run: async ({ textOnly }, { application, signal }) => {
    await runMcpStdio(application, { name: "aircon", version: "0.1.0", textOnly, signal, attachments: { store: memoryAttachmentStore() } });
    return ok(null);
  },
});

const skills = { aircon: await readSkill(new URL("./", import.meta.resolve("#mcp-skills/aircon/SKILL.md"))) };

export const aircon: App<Context> = defineApp<Context>({ ...unitApp, capabilities: [...unitApp.capabilities, statusExport, serverRun, mcpServe], skills });

export function forwardedTo(provider: Provider): App<Context> {
  const statusExportOfServer = capability({
    ...catalog.airconStatusExport,
    run: async ({ path }, { signal }) => {
      const status = await provider.invoke(catalog.airconStatusGet.id, {}, { signal });
      if ("kind" in status) return status;
      return status.ok ? written(path, status.value) : fail({ _tag: "Offline" });
    },
  });
  const app = defineApp<Context>({ ...catalog.application, resolveScopes: unitApp.resolveScopes, capabilities: [statusExportOfServer, serverRun, mcpServe], skills });
  return forwardRest(app, catalog.declarations, () => provider);
}

const statusText = ({ power, mode, fan, targetCelsius, roomCelsius }: Status, ui: CliUi): string =>
  `${ui.bold(power ? "on" : "off")} · ${mode} · fan ${fan} · target ${targetCelsius}°C · room ${roomCelsius}°C`;

export const output: CliOutput = {
  default: "auto",
  flags: [
    { names: ["--output", "-o"], values: { human: "human", json: "json" } },
    { names: ["--json"], form: "json" },
  ],
  formats: [
    cliFormat(statusGet, statusText),
    cliFailureFormat("Offline", catalog.FailureOffline, ({ since }, ui) => `${ui.error("offline")}${since === undefined ? "" : ` since ${since}`}`),
    cliFormat(statusChanged, statusText),
  ],
};
