import { check, isCatalog } from "@acid-cat/cli";
import type { CatalogDocument } from "@acid-cat/spec-ts";

export interface HttpModuleOption {
  readonly base?: string | undefined;
  readonly target?: string | undefined;
  readonly serveCatalog?: boolean | undefined;
  readonly websocket?: boolean | undefined;
}

export interface McpModuleOption {
  readonly path?: string | undefined;
  readonly target?: string | undefined;
}

export interface WebMcpModuleOption {
  readonly target?: string | undefined;
}

export interface ClientModuleOption {
  readonly target?: string | undefined;
}

export interface TargetResolutionOptions {
  readonly http?: HttpModuleOption | false | undefined;
  readonly mcp?: McpModuleOption | false | undefined;
  readonly webmcp?: WebMcpModuleOption | false | undefined;
  readonly client?: ClientModuleOption | false | undefined;
}

export interface ResolvedTargets {
  readonly http?: {
    readonly base: string;
    readonly target: string;
    readonly serveCatalog: boolean;
    readonly websocket: boolean;
  } | undefined;
  readonly mcp?: {
    readonly path: string;
    readonly target: string;
  } | undefined;
  readonly webmcp?: {
    readonly target: string;
  } | undefined;
  readonly clientTarget?: string | undefined;
}

export function normalizeRoutePath(routePath: string): string {
  const trimmed = routePath.trim();
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.length > 1 && withLeading.endsWith("/") ? withLeading.slice(0, -1) : withLeading;
}

export function joinBasePath(appBaseUrl: string, routePath: string): string {
  const normalizedRoute = normalizeRoutePath(routePath);
  const cleanAppBase = appBaseUrl.trim().replace(/\/+$/, "");
  if (cleanAppBase === "" || cleanAppBase === "/") return normalizedRoute;
  const prefixedAppBase = cleanAppBase.startsWith("/") ? cleanAppBase : `/${cleanAppBase}`;
  return normalizedRoute === "/" ? prefixedAppBase : `${prefixedAppBase}${normalizedRoute}`;
}

export function validateCatalogText(text: string, sourceLabel: string): {
  readonly catalog: CatalogDocument;
  readonly warnings: readonly string[];
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`@acid-cat/nuxt: ${sourceLabel} is not valid JSON: ${message}`);
  }
  const report = check(parsed, text);
  if (report.errors.length > 0) {
    throw new Error(`@acid-cat/nuxt: invalid catalog ${sourceLabel}:\n- ${report.errors.join("\n- ")}`);
  }
  if (!isCatalog(parsed)) {
    throw new Error(`@acid-cat/nuxt: ${sourceLabel} does not match the catalog document shape.`);
  }
  return { catalog: parsed, warnings: report.warnings };
}

function targetsWithSurface(catalog: CatalogDocument, surface: string): readonly string[] {
  return Object.entries(catalog.targets)
    .filter(([, target]) => target.surfaces.includes(surface))
    .map(([name]) => name);
}

function resolveSingleSurfaceTarget(
  catalog: CatalogDocument,
  surface: string,
  explicit: string | undefined,
  optionName: string,
  required: boolean,
): string | undefined {
  if (explicit !== undefined) {
    const target = catalog.targets[explicit];
    if (target === undefined) {
      throw new Error(`@acid-cat/nuxt: ${optionName}.target "${explicit}" is not defined in catalog.targets.`);
    }
    if (!target.surfaces.includes(surface)) {
      throw new Error(
        `@acid-cat/nuxt: ${optionName}.target "${explicit}" does not declare the "${surface}" surface (surfaces: ${target.surfaces.join(", ") || "none"}).`,
      );
    }
    return explicit;
  }
  const matches = targetsWithSurface(catalog, surface);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new Error(
      `@acid-cat/nuxt: multiple targets declare the "${surface}" surface (${matches.join(", ")}); set acidCat.${optionName}.target explicitly.`,
    );
  }
  if (required) {
    throw new Error(
      `@acid-cat/nuxt: no target in catalog declares the "${surface}" surface; set acidCat.${optionName}: false or add a "${surface}" target.`,
    );
  }
  return undefined;
}

function idsForTarget(
  entries: Readonly<Record<string, { readonly audience?: readonly string[] | undefined }>> | undefined,
  target: string,
): readonly string[] {
  return entries === undefined
    ? []
    : Object.entries(entries)
        .filter(([, entry]) => entry.audience?.includes(target) === true)
        .map(([id]) => id);
}

export function resolveTargets(catalog: CatalogDocument, options: TargetResolutionOptions): ResolvedTargets {
  let http: ResolvedTargets["http"];
  if (options.http !== false) {
    const httpOption = options.http ?? {};
    const target = resolveSingleSurfaceTarget(catalog, "http", httpOption.target, "http", options.http !== undefined);
    if (target !== undefined) {
      http = {
        base: normalizeRoutePath(httpOption.base ?? "/_acidcat"),
        target,
        serveCatalog: httpOption.serveCatalog ?? true,
        websocket: httpOption.websocket ?? false,
      };
    }
  }

  let mcp: ResolvedTargets["mcp"];
  if (options.mcp !== false) {
    const mcpOption = options.mcp ?? {};
    const target = resolveSingleSurfaceTarget(catalog, "mcp", mcpOption.target, "mcp", options.mcp !== undefined);
    if (target !== undefined) {
      mcp = { path: normalizeRoutePath(mcpOption.path ?? "/mcp"), target };
    }
  }

  let webmcp: ResolvedTargets["webmcp"];
  if (options.webmcp !== false) {
    const webmcpOption = options.webmcp ?? {};
    const target = resolveSingleSurfaceTarget(catalog, "webmcp", webmcpOption.target, "webmcp", options.webmcp !== undefined);
    if (target !== undefined) {
      webmcp = { target };
    }
  }

  let clientTarget: string | undefined;
  if (options.client === false) {
    if (webmcp !== undefined) {
      throw new Error("@acid-cat/nuxt: cannot disable acidCat.client while WebMCP is enabled; set acidCat.webmcp: false as well.");
    }
  } else {
    const explicitClient = options.client?.target;
    if (explicitClient !== undefined) {
      if (catalog.targets[explicitClient] === undefined) {
        throw new Error(`@acid-cat/nuxt: client.target "${explicitClient}" is not defined in catalog.targets.`);
      }
      clientTarget = explicitClient;
    } else if (webmcp !== undefined) {
      clientTarget = webmcp.target;
    } else {
      clientTarget = resolveSingleSurfaceTarget(catalog, "typescript", undefined, "client", false);
    }
  }

  if (webmcp !== undefined) {
    if (http === undefined) {
      throw new Error(`@acid-cat/nuxt: WebMCP target "${webmcp.target}" requires an HTTP target for browser forwarding.`);
    }
    if (clientTarget !== webmcp.target) {
      throw new Error(
        `@acid-cat/nuxt: client.target "${clientTarget ?? ""}" must match webmcp.target "${webmcp.target}" so browser declarations cover WebMCP.`,
      );
    }
  }

  if (clientTarget !== undefined && http !== undefined) {
    const httpCaps = new Set(idsForTarget(catalog.capabilities, http.target));
    const httpEvents = new Set(idsForTarget(catalog.events, http.target));
    const missingCaps = idsForTarget(catalog.capabilities, clientTarget).filter((id) => !httpCaps.has(id));
    const missingEvents = idsForTarget(catalog.events, clientTarget).filter((id) => !httpEvents.has(id));
    if (missingCaps.length > 0 || missingEvents.length > 0) {
      const parts: string[] = [];
      if (missingCaps.length > 0) parts.push(`missing capabilities: ${missingCaps.join(", ")}`);
      if (missingEvents.length > 0) parts.push(`missing events: ${missingEvents.join(", ")}`);
      throw new Error(
        `@acid-cat/nuxt: browser target "${clientTarget}" cannot forward through HTTP target "${http.target}" (${parts.join("; ")}).`,
      );
    }
  }

  return { http, mcp, webmcp, clientTarget };
}
