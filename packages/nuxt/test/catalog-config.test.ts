import { describe, expect, it } from "vite-plus/test";

import { joinBasePath, normalizeRoutePath, resolveTargets, validateCatalogText } from "../src/catalog-config.ts";
import { resolveAllowedOrigins } from "../src/runtime/server/define.ts";
import { createActivityHost } from "../src/runtime/shared/webmcp-host.ts";
import type { ActivityModelContextTool, WebMcpActivity } from "../src/runtime/shared/webmcp-host.ts";

const sampleCatalog = {
  acidcat: "0.1" as const,
  title: "Sample",
  targets: {
    api: { surfaces: ["http"] },
    app: { surfaces: ["typescript", "webmcp"] },
    mcp: { surfaces: ["mcp"] },
  },
  capabilities: {
    "demo.read": {
      description: "Read the current value.",
      audience: ["api", "app", "mcp"],
      readOnly: true,
    },
    "demo.admin": {
      description: "Run an MCP-only administrative capability.",
      audience: ["mcp"],
    },
  },
  events: {
    "demo.changed": {
      description: "Emit when the value changes.",
      audience: ["api", "app"],
    },
  },
};

describe("validateCatalogText", () => {
  it("accepts a valid catalog document", () => {
    const { catalog } = validateCatalogText(JSON.stringify(sampleCatalog), "sample.acidcat.json");
    expect(catalog.title).toBe("Sample");
  });

  it("rejects invalid JSON", () => {
    expect(() => validateCatalogText("{ not json", "broken.acidcat.json")).toThrow(/not valid JSON/);
  });

  it("rejects an invalid AcidCat catalog", () => {
    expect(() => validateCatalogText(JSON.stringify({ acidcat: "0.1", title: "Bad" }), "bad.acidcat.json")).toThrow(
      /invalid catalog/,
    );
  });
});

describe("resolveTargets", () => {
  it("derives http, mcp, webmcp, and clientTarget unambiguously from surfaces", () => {
    const resolved = resolveTargets(sampleCatalog, {});
    expect(resolved).toStrictEqual({
      http: { target: "api", base: "/_acidcat", serveCatalog: true, websocket: false },
      mcp: { target: "mcp", path: "/mcp" },
      webmcp: { target: "app" },
      clientTarget: "app",
    });
  });

  it("enables http.websocket only when opted in", () => {
    const enabled = resolveTargets(sampleCatalog, { http: { websocket: true } });
    expect(enabled.http?.websocket).toBe(true);
  });

  it("rejects ambiguous targets when multiple match a surface", () => {
    const multiHttp = {
      ...sampleCatalog,
      targets: {
        ...sampleCatalog.targets,
        api2: { surfaces: ["http"] },
      },
    };
    expect(() => resolveTargets(multiHttp, {})).toThrow(/multiple targets declare the "http" surface/);
  });

  it("rejects a configured target that does not list the surface", () => {
    expect(() => resolveTargets(sampleCatalog, { http: { target: "mcp" } })).toThrow(/does not declare the "http" surface/);
  });

  it("rejects a client target that has a capability missing from the http target", () => {
    const mismatched = {
      ...sampleCatalog,
      capabilities: {
        ...sampleCatalog.capabilities,
        "demo.app-only": {
          description: "Available only to app.",
          audience: ["app"],
        },
      },
    };
    expect(() => resolveTargets(mismatched, {})).toThrow(/missing capabilities: demo\.app-only/);
  });

  it("rejects webmcp when http is disabled", () => {
    expect(() => resolveTargets(sampleCatalog, { http: false, webmcp: { target: "app" } })).toThrow(/requires an HTTP target/);
  });

  it("allows disabling http, mcp, and webmcp independently", () => {
    const resolved = resolveTargets(sampleCatalog, { mcp: false, webmcp: false });
    expect(resolved.http?.target).toBe("api");
    expect(resolved.mcp).toBeUndefined();
    expect(resolved.webmcp).toBeUndefined();
    expect(resolved.clientTarget).toBe("app");
  });

  it("allows disabling client codegen when webmcp is off, and rejects client: false with webmcp", () => {
    const serverOnly = resolveTargets(sampleCatalog, { webmcp: false, client: false });
    expect(serverOnly.clientTarget).toBeUndefined();
    expect(() => resolveTargets(sampleCatalog, { client: false })).toThrow(/cannot disable acidCat\.client while WebMCP is enabled/);
  });
});

describe("path helpers", () => {
  it("joins app baseURL and route base cleanly", () => {
    expect(normalizeRoutePath("_acidcat/")).toBe("/_acidcat");
    expect(joinBasePath("/", "/_acidcat")).toBe("/_acidcat");
    expect(joinBasePath("/sub/", "/_acidcat")).toBe("/sub/_acidcat");
    expect(joinBasePath("/sub", "/mcp/")).toBe("/sub/mcp");
  });
});

describe("resolveAllowedOrigins", () => {
  const req = new Request("http://127.0.0.1:3000/_acidcat/capabilities/demo.read", { method: "POST" });

  it("allows same-origin by default and rejects cross-origin", () => {
    const check = resolveAllowedOrigins("same-origin");
    expect(typeof check).toBe("function");
    if (typeof check === "function") {
      expect(check("http://127.0.0.1:3000", req)).toBe(true);
      expect(check("https://evil.example", req)).toBe(false);
    }
  });

  it("applies runtime comma-separated overrides including same-origin", () => {
    const check = resolveAllowedOrigins([], "https://allowed.example, same-origin");
    expect(typeof check).toBe("function");
    if (typeof check === "function") {
      expect(check("https://allowed.example", req)).toBe(true);
      expect(check("http://127.0.0.1:3000", req)).toBe(true);
      expect(check("https://evil.example", req)).toBe(false);
    }
  });
});

describe("createActivityHost", () => {
  it("tracks running, completed, failed, and user-aborted tool calls", async () => {
    const registered = new Map<string, ActivityModelContextTool>();
    let snapshots: readonly WebMcpActivity[] = [];
    const proxy = createActivityHost(
      {
        registerTool(tool) {
          registered.set(tool.name, tool);
        },
      },
      (next) => {
        snapshots = next;
      },
    );

    const controller = new AbortController();
    proxy.host.registerTool(
      {
        name: "demo.ok",
        description: "Succeeds.",
        inputSchema: { type: "object" },
        outputSchema: { type: "object" },
        execute: async () => ({ ok: true, value: 1 }),
      },
      { signal: controller.signal },
    );

    proxy.host.registerTool(
      {
        name: "demo.hang",
        description: "Waits until aborted.",
        inputSchema: { type: "object" },
        outputSchema: { type: "object" },
        execute: (_input, options) =>
          new Promise((_resolve, reject) => {
            options?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          }),
      },
      { signal: controller.signal },
    );

    const okTool = registered.get("demo.ok");
    expect(okTool).toBeDefined();
    await okTool?.execute({});
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.status).toBe("completed");

    const hangTool = registered.get("demo.hang");
    const pending = hangTool?.execute({});
    expect(snapshots).toHaveLength(2);
    expect(snapshots[1]?.status).toBe("running");
    const runningId = snapshots[1]?.id;
    proxy.stop(runningId);
    await expect(pending).rejects.toThrow("aborted");
    expect(snapshots[1]?.status).toBe("aborted");
  });
});
