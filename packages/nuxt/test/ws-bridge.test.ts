import { EventEmitter } from "node:events";

import { App, Http } from "@acid-cat/core-effect";
import { defineApp, httpHandler } from "@acid-cat/core-ts";
import { HTTP_WS_CLOSE_CODES, HTTP_WS_PING, HTTP_WS_SUBPROTOCOL } from "@acid-cat/spec-ts";
import { describe, expect, it } from "vite-plus/test";

import { attachCrossWsHooks, createCrossWsHooks, rebuildUpgradeRequest } from "../src/runtime/server/ws-bridge.ts";
import type { CrossWsPeerLike, CrossWsUpgradeRequestLike } from "../src/runtime/server/ws-bridge.ts";

const ALLOWED_ORIGIN = "https://allowed.example";

function createCoreTsHttp() {
  const app = defineApp({
    title: "WS Test",
    targets: { api: { surfaces: ["http"] } },
    capabilities: [],
    events: [],
  });
  return httpHandler(app, {
    target: "api",
    base: "/api",
    allowedOrigins: [ALLOWED_ORIGIN],
    context: {},
  });
}

function createCoreEffectHttp() {
  const app = App.make({
    title: "WS Test",
    targets: { api: { surfaces: ["http"] } },
    capabilities: [],
    events: [],
  });
  return Http.toWebHandler(app, {
    target: "api",
    base: "/api",
    allowedOrigins: [ALLOWED_ORIGIN],
  });
}

function makeUpgradeHeaders(extra: Record<string, string> = {}): Headers {
  return new Headers({
    host: "127.0.0.1:3000",
    upgrade: "websocket",
    connection: "Upgrade",
    "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
    "sec-websocket-version": "13",
    "sec-websocket-protocol": HTTP_WS_SUBPROTOCOL,
    origin: ALLOWED_ORIGIN,
    ...extra,
  });
}

function createFakePeer(request: CrossWsUpgradeRequestLike, context: Record<string, unknown> = {}) {
  const sent: string[] = [];
  const closed: { readonly code?: number | undefined; readonly reason?: string | undefined }[] = [];
  const peer: CrossWsPeerLike = {
    request,
    context,
    send(data) {
      if (typeof data === "string") sent.push(data);
    },
    close(code, reason) {
      closed.push({ code, reason });
    },
  };
  return { peer, sent, closed };
}

describe("rebuildUpgradeRequest", () => {
  it("rebuilds a real GET Request from a crossws NodeReqProxy lacking method and preserves cookies", () => {
    const proxy = {
      url: "http://127.0.0.1:3000/api/events",
      headers: makeUpgradeHeaders({ cookie: "session=abc" }),
      _req: {
        url: "/api/events",
        headers: { host: "127.0.0.1:3000", cookie: "session=abc" },
      },
    };
    const rebuilt = rebuildUpgradeRequest(proxy);
    expect(rebuilt.method).toBe("GET");
    expect(rebuilt.url).toBe("http://127.0.0.1:3000/api/events");
    expect(rebuilt.headers.get("cookie")).toBe("session=abc");
    expect(rebuilt.headers.get("origin")).toBe(ALLOWED_ORIGIN);
  });

  it("resolves relative URLs against Host and X-Forwarded-Proto", () => {
    const rebuilt = rebuildUpgradeRequest({
      url: "/api/events",
      headers: makeUpgradeHeaders({ host: "app.example", "x-forwarded-proto": "https" }),
    });
    expect(rebuilt.url).toBe("https://app.example/api/events");
  });
});

describe("createCrossWsHooks (Nitro v2 / crossws 0.3)", () => {
  it("rejects forbidden Origin with 403 and normalizes nodeReq subprotocol without duplicating headers", () => {
    const handler = createCoreTsHttp();
    const hooks = createCrossWsHooks(() => handler, { nitroVersion: 2 });

    const blocked = hooks.upgrade({
      url: "http://127.0.0.1:3000/api/events",
      headers: makeUpgradeHeaders({ origin: "https://evil.example" }),
      context: {},
    });
    expect(blocked).toBeInstanceOf(Response);
    if (blocked instanceof Response) {
      expect(blocked.status).toBe(403);
    }

    const nodeHeaders: Record<string, string> = {
      "sec-websocket-protocol": `other, ${HTTP_WS_SUBPROTOCOL}`,
    };
    const nodeProxy = Object.assign(
      {
        url: "http://127.0.0.1:3000/api/events",
        headers: makeUpgradeHeaders({ "sec-websocket-protocol": `other, ${HTTP_WS_SUBPROTOCOL}` }),
        context: {},
      },
      { _req: { method: "GET", url: "/api/events", headers: nodeHeaders } },
    );
    const upgraded = hooks.upgrade(nodeProxy);
    expect(upgraded).toBeUndefined();
    expect(nodeHeaders["sec-websocket-protocol"]).toBe(HTTP_WS_SUBPROTOCOL);
  });

  it("uses raw Node ws isBinary flag so text frames answer ping/pong and binary frames close with 4400", async () => {
    const handler = createCoreTsHttp();
    const hooks = createCrossWsHooks(() => handler, { nitroVersion: 2 });

    const emitter = new EventEmitter();
    const sent: string[] = [];
    const closed: { readonly code?: number | undefined; readonly reason?: string | undefined }[] = [];
    const rawWs = Object.assign(emitter, {
      send(data: string) {
        sent.push(data);
      },
      close(code?: number, reason?: string) {
        closed.push({ code, reason });
      },
    });

    const context: Record<string, unknown> = {};
    const upgradeReq = { url: "http://127.0.0.1:3000/api/events", headers: makeUpgradeHeaders(), context };
    hooks.upgrade(upgradeReq);

    const { peer } = createFakePeer(upgradeReq, context);
    Object.defineProperty(peer, "_internal", { value: { ws: rawWs } });

    hooks.open(peer);
    emitter.emit("message", Buffer.from(HTTP_WS_PING, "utf8"), false);
    expect(sent).toStrictEqual([JSON.stringify({ type: "pong" })]);

    emitter.emit("message", Buffer.from([1, 2, 3]), true);
    expect(closed[0]?.code).toBe(HTTP_WS_CLOSE_CODES.badRequest);
  });
});

describe("createCrossWsHooks (Nitro v3 / crossws 0.4) and attachCrossWsHooks", () => {
  it.each([
    ["core-ts", createCoreTsHttp],
    ["core-effect", createCoreEffectHttp],
  ])("screens Origin, negotiates subprotocol header, handles text frames, and closes binary frames with 4400 (%s)", async (_label, makeHandler) => {
    const handler = makeHandler();
    const hooks = createCrossWsHooks(() => handler, { nitroVersion: 3 });

    const request = new Request("http://127.0.0.1:3000/api/events", {
      method: "GET",
      headers: makeUpgradeHeaders(),
    });
    const upgradeResponse = attachCrossWsHooks(request, hooks);
    expect(upgradeResponse.status).toBe(426);
    expect(Reflect.get(upgradeResponse, "crossws")).toBe(hooks);
    expect(Reflect.get(request, Symbol.for("crossws.hooks"))).toBe(hooks);

    const blocked = hooks.upgrade({
      url: "http://127.0.0.1:3000/api/events",
      headers: makeUpgradeHeaders({ origin: "https://evil.example" }),
      context: {},
    });
    expect(blocked).toBeInstanceOf(Response);
    if (blocked instanceof Response) {
      expect(blocked.status).toBe(403);
    }

    const context: Record<string, unknown> = {};
    const upgradeReq: CrossWsUpgradeRequestLike = {
      url: "http://127.0.0.1:3000/api/events",
      headers: makeUpgradeHeaders(),
      context,
    };
    const negotiated = hooks.upgrade(upgradeReq);
    expect(negotiated).toStrictEqual({ headers: { "sec-websocket-protocol": HTTP_WS_SUBPROTOCOL } });

    const { peer, sent, closed } = createFakePeer(upgradeReq, context);
    hooks.open(peer);

    hooks.message(peer, {
      rawData: HTTP_WS_PING,
      uint8Array: () => new TextEncoder().encode(HTTP_WS_PING),
    });
    expect(sent).toStrictEqual([JSON.stringify({ type: "pong" })]);

    const binary = new Uint8Array([0x01, 0x02, 0x03]);
    hooks.message(peer, {
      rawData: binary,
      uint8Array: () => binary,
    });
    expect(closed[0]?.code).toBe(HTTP_WS_CLOSE_CODES.badRequest);
    hooks.close(peer, { code: HTTP_WS_CLOSE_CODES.badRequest, reason: "Expected a text frame." });
  });
});
