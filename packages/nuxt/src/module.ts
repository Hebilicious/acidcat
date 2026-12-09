import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { generate } from "@acid-cat/cli";
import {
  addImportsDir,
  addNitroPlugin,
  addPlugin,
  addServerHandler,
  addServerTemplate,
  addTemplate,
  addTypeTemplate,
  createResolver,
  defineNuxtModule,
  resolvePath,
  useLogger,
} from "@nuxt/kit";

import { joinBasePath, resolveTargets, validateCatalogText } from "./catalog-config.ts";
import type { ClientModuleOption, HttpModuleOption, McpModuleOption, WebMcpModuleOption } from "./catalog-config.ts";
import type { ConfiguredAllowedOrigins } from "./runtime/server/define.ts";

export type { ClientModuleOption, HttpModuleOption, McpModuleOption, WebMcpModuleOption } from "./catalog-config.ts";
export type { ConfiguredAllowedOrigins } from "./runtime/server/define.ts";

export type AcidCatCore = "ts" | "effect";

export interface ModuleOptions {
  /** Path to the AcidCat catalog JSON file, relative to `rootDir` or absolute. */
  catalog?: string | undefined;
  /** Path to the server entry exporting `defineAcidCatServer(...)`. Defaults to `"server/acidcat"`. */
  server?: string | undefined;
  /** Which AcidCat TypeScript core the app uses. Defaults to `"ts"`. */
  core?: AcidCatCore | undefined;
  /** HTTP surface settings, or `false` to disable. Defaults to `{ base: "/_acidcat" }`. */
  http?: HttpModuleOption | false | undefined;
  /** MCP surface settings, or `false` to disable. Defaults to `{ path: "/mcp" }` when the catalog has an `mcp` target. */
  mcp?: McpModuleOption | false | undefined;
  /** WebMCP surface settings, or `false` to disable. Derived from the catalog when omitted. */
  webmcp?: WebMcpModuleOption | false | undefined;
  /** Browser client declaration target, or `false` to disable client codegen and plugins. Derived when omitted. */
  client?: ClientModuleOption | false | undefined;
  /** Allowed browser origins for HTTP/MCP POSTs and upgrades. Defaults to `"same-origin"`. */
  allowedOrigins?: ConfiguredAllowedOrigins | undefined;
}

export interface AcidCatPublicRuntimeConfig {
  readonly core: AcidCatCore;
  readonly httpBase: string | null;
  readonly httpWebsocket: boolean;
  readonly mcpPath: string | null;
  readonly clientTarget: string | null;
  readonly webmcpTarget: string | null;
  readonly ssrForwarding: boolean;
}

export interface AcidCatPrivateRuntimeConfig {
  readonly allowedOrigins?: string | readonly string[] | undefined;
}

declare module "nuxt/schema" {
  interface PublicRuntimeConfig {
    acidCat: AcidCatPublicRuntimeConfig;
  }
  interface RuntimeConfig {
    acidCat: AcidCatPrivateRuntimeConfig;
  }
}

function resolveCatalogPath(rootDir: string, catalogOption: string): string {
  return path.isAbsolute(catalogOption) ? catalogOption : path.resolve(rootDir, catalogOption);
}

function buildServerTemplate(params: {
  readonly serverImport: string;
  readonly defineImport: string;
  readonly httpBase: string | null;
  readonly httpTarget: string | null;
  readonly serveCatalog: boolean;
  readonly mcpPath: string | null;
  readonly mcpTarget: string | null;
  readonly allowedOrigins: ConfiguredAllowedOrigins;
}): string {
  return `import serverDefinition from ${JSON.stringify(params.serverImport)};
import { disposeMcpHandler, resolveAllowedOrigins } from ${JSON.stringify(params.defineImport)};
import { useRuntimeConfig } from "nuxt/server";

const CONFIGURED_ORIGINS = ${JSON.stringify(params.allowedOrigins)};
const HTTP_BASE = ${JSON.stringify(params.httpBase)};
const HTTP_TARGET = ${JSON.stringify(params.httpTarget)};
const SERVE_CATALOG = ${JSON.stringify(params.serveCatalog)};
const MCP_PATH = ${JSON.stringify(params.mcpPath)};
const MCP_TARGET = ${JSON.stringify(params.mcpTarget)};

let closingController = new AbortController();
let httpInstance;
let mcpInstance;

function currentAllowedOrigins() {
  const runtime = useRuntimeConfig();
  return resolveAllowedOrigins(CONFIGURED_ORIGINS, runtime.acidCat?.allowedOrigins);
}

export function getAcidCatHttp() {
  if (HTTP_BASE === null || HTTP_TARGET === null || typeof serverDefinition?.http !== "function") {
    return undefined;
  }
  if (httpInstance === undefined) {
    httpInstance = serverDefinition.http({
      base: HTTP_BASE,
      target: HTTP_TARGET,
      serveCatalog: SERVE_CATALOG,
      allowedOrigins: currentAllowedOrigins(),
      closing: closingController.signal,
    });
  }
  return httpInstance;
}

export function getAcidCatMcp() {
  if (MCP_PATH === null || MCP_TARGET === null || typeof serverDefinition?.mcp !== "function") {
    return undefined;
  }
  if (mcpInstance === undefined) {
    mcpInstance = serverDefinition.mcp({
      path: MCP_PATH,
      target: MCP_TARGET,
      allowedOrigins: currentAllowedOrigins(),
      closing: closingController.signal,
    });
  }
  return mcpInstance;
}

export async function closeAcidCatServer() {
  closingController.abort();
  const mcp = mcpInstance;
  httpInstance = undefined;
  mcpInstance = undefined;
  closingController = new AbortController();
  await disposeMcpHandler(mcp);
}
`;
}

export default defineNuxtModule<ModuleOptions>({
  meta: {
    name: "@acid-cat/nuxt",
    configKey: "acidCat",
    compatibility: { nuxt: ">=4.7.0" },
  },
  defaults: {
    core: "ts",
    server: "server/acidcat",
    allowedOrigins: "same-origin",
  },
  async setup(options, nuxt) {
    const logger = useLogger("@acid-cat/nuxt");
    const resolver = createResolver(import.meta.url);
    const resolve = (targetPath: string) => resolver.resolve(targetPath);

    const core: AcidCatCore = options.core ?? "ts";
    const allowedOrigins: ConfiguredAllowedOrigins = options.allowedOrigins ?? "same-origin";
    const isGenerate = nuxt.options.nitro.static === true || ("_generate" in nuxt.options && nuxt.options._generate === true);

    if (options.catalog === undefined || options.catalog.trim() === "") {
      nuxt.options.runtimeConfig.public.acidCat = {
        core,
        httpBase: null,
        httpWebsocket: false,
        mcpPath: null,
        clientTarget: null,
        webmcpTarget: null,
        ssrForwarding: false,
      };
      nuxt.options.runtimeConfig.acidCat = {
        allowedOrigins: undefined,
      };
      return;
    }

    const catalogFile = resolveCatalogPath(nuxt.options.rootDir, options.catalog);
    if (!existsSync(catalogFile)) {
      throw new Error(`@acid-cat/nuxt: catalog file not found at ${catalogFile}.`);
    }

    const loadAndCheck = () => {
      const text = readFileSync(catalogFile, "utf-8");
      const { catalog, warnings } = validateCatalogText(text, catalogFile);
      for (const warning of warnings) {
        logger.warn(`@acid-cat/nuxt: ${warning}`);
      }
      return catalog;
    };

    const initialCatalog = loadAndCheck();
    const resolvedTargets = resolveTargets(initialCatalog, {
      http: options.http,
      mcp: options.mcp,
      webmcp: options.webmcp,
      client: options.client,
    });

    if (isGenerate && resolvedTargets.http !== undefined) {
      logger.warn("@acid-cat/nuxt: static generation (nuxt generate) has no AcidCat server; SSR forwarding is disabled.");
    }

    const appBaseUrl = nuxt.options.app.baseURL ?? "/";
    const httpBase = resolvedTargets.http === undefined ? null : joinBasePath(appBaseUrl, resolvedTargets.http.base);
    const mcpPath = resolvedTargets.mcp === undefined ? null : joinBasePath(appBaseUrl, resolvedTargets.mcp.path);
    const clientTarget = resolvedTargets.clientTarget ?? null;
    const webmcpTarget = resolvedTargets.webmcp?.target ?? null;

    const httpWebsocket = resolvedTargets.http?.websocket === true;

    nuxt.options.runtimeConfig.public.acidCat = {
      core,
      httpBase,
      httpWebsocket,
      mcpPath,
      clientTarget,
      webmcpTarget,
      ssrForwarding: !isGenerate && httpBase !== null,
    };
    nuxt.options.runtimeConfig.acidCat = {
      allowedOrigins: nuxt.options.runtimeConfig.acidCat?.allowedOrigins,
    };

    if (clientTarget !== null) {
      const catalogTemplate = addTemplate({
        filename: "acid-cat/catalog.ts",
        write: true,
        getContents: () => {
          const current = loadAndCheck();
          return generate(current, core, { targets: [clientTarget] });
        },
      });
      nuxt.options.alias["#acid-cat"] = catalogTemplate.dst;
      const runtimeAlias = core === "effect" ? "#acid-cat/runtime-effect" : "#acid-cat/runtime-ts";
      nuxt.options.alias[runtimeAlias] = catalogTemplate.dst;
    }

    const serverEntrySpec = options.server ?? "server/acidcat";
    const resolvedServerEntry = await resolvePath(serverEntrySpec, { cwd: nuxt.options.rootDir });
    const defineImport = resolve("./runtime/server/define");
    nuxt.options.alias["@acid-cat/nuxt/server"] = defineImport;
    nuxt.options.nitro.alias = {
      ...nuxt.options.nitro.alias,
      "@acid-cat/nuxt/server": defineImport,
    };

    if (resolvedTargets.http !== undefined || resolvedTargets.mcp !== undefined) {
      addServerTemplate({
        filename: "#acid-cat/server",
        getContents: () =>
          buildServerTemplate({
            serverImport: resolvedServerEntry,
            defineImport,
            httpBase,
            httpTarget: resolvedTargets.http?.target ?? null,
            serveCatalog: resolvedTargets.http?.serveCatalog ?? true,
            mcpPath,
            mcpTarget: resolvedTargets.mcp?.target ?? null,
            allowedOrigins,
          }),
      });
      addTypeTemplate(
        {
          filename: "types/acid-cat-server.d.ts",
          getContents: () =>
            `declare module "#acid-cat/server" {\n` +
            `  export function getAcidCatHttp(): import(${JSON.stringify(defineImport)}).AcidCatServerHttpHandler | undefined;\n` +
            `  export function getAcidCatMcp(): import(${JSON.stringify(defineImport)}).AcidCatServerMcpHandler | undefined;\n` +
            `  export function closeAcidCatServer(): Promise<void>;\n` +
            `}\n`,
        },
        { nitro: true, nuxt: true },
      );

      const closePlugin = resolve("./runtime/server/close");
      addNitroPlugin({ nitro2: closePlugin, nitro3: closePlugin });
    }

    if (resolvedTargets.http !== undefined) {
      const httpHandlerPath = resolve("./runtime/server/http");
      addServerHandler({
        route: resolvedTargets.http.base,
        handler: { nuxt: httpHandlerPath },
      });
      addServerHandler({
        route: `${resolvedTargets.http.base}/**`,
        handler: { nuxt: httpHandlerPath },
      });
      if (resolvedTargets.http.websocket) {
        nuxt.options.nitro.experimental = {
          ...nuxt.options.nitro.experimental,
          websocket: true,
        };
        addServerHandler({
          route: `${resolvedTargets.http.base}/events`,
          handler: {
            nitro2: resolve("./runtime/server/events.nitro2"),
            nitro3: resolve("./runtime/server/events.nitro3"),
          },
        });
      }
    }

    if (resolvedTargets.mcp !== undefined) {
      const mcpHandlerPath = resolve("./runtime/server/mcp");
      addServerHandler({
        route: resolvedTargets.mcp.path,
        handler: { nuxt: mcpHandlerPath },
      });
      addServerHandler({
        route: `${resolvedTargets.mcp.path}/server-card`,
        handler: { nuxt: mcpHandlerPath },
      });
    }

    if (clientTarget !== null && resolvedTargets.http !== undefined) {
      if (core === "effect") {
        addPlugin(resolve("./runtime/core-effect/plugin"), { append: true });
        addImportsDir(resolve("./runtime/core-effect/composables"));
        if (webmcpTarget !== null) {
          addPlugin({ src: resolve("./runtime/core-effect/webmcp.client"), mode: "client" }, { append: true });
        }
      } else {
        addPlugin(resolve("./runtime/core-ts/plugin"), { append: true });
        addImportsDir(resolve("./runtime/core-ts/composables"));
        if (webmcpTarget !== null) {
          addPlugin({ src: resolve("./runtime/core-ts/webmcp.client"), mode: "client" }, { append: true });
        }
      }
    }
  },
});
