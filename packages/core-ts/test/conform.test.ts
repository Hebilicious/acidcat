import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { conform } from "@acid-cat/toolkit";
import type { Check } from "@acid-cat/toolkit";
import { coreSuite } from "@acid-cat/core-suite";

import { httpHandler, mcpHandler, mcpHandshake, memoryAttachmentStore, refuse } from "../src/index.ts";
import type { McpHandler } from "../src/index.ts";
import { serve, webhookDelivery } from "../src/node.ts";
import { serveCapnp } from "../src/node-capnp.ts";
import type { Served } from "../src/node.ts";
import { fileMarker } from "./file-marker.ts";
import { CONTEXT_CALLER, CONTEXT_TOKEN, contextFixture, Holds, options, POLL, POLL_LEASE_MS, principalOf, requestContextOptions, Watchers, WEBHOOK_LIMITS } from "./fixture.ts";
import { fixture } from "./fixture-skills.ts";
import { testCertificate, testSigningKey } from "./webhook-receiver.ts";
import { bundledProgram } from "./bundled-program.ts";

const TASK_TEST_TIMEOUT_MS = 60_000;
const timeout = 2 * TASK_TEST_TIMEOUT_MS;

function assertConforms(results: readonly Check[], minimum: number) {
  const failed = results.filter((result) => !result.passed);
  assert.deepEqual(failed, [], failed.map((result) => `${result.surface}: ${result.name}: ${result.detail}`).join("\n"));
  assert.deepEqual(results.filter((result) => result.warning === true), []);
  assert.ok(results.length >= minimum, `${results.length} checks, expected ${minimum} or more`);
}

const ALLOWED_ORIGIN = "https://allowed.acid-cat.invalid";

describe("the TypeScript core passes acid-cat conform", { concurrency: 3 }, () => {
  const certificate = testCertificate();
  let mcp: McpHandler | undefined;
  let mcpLease: McpHandler | undefined;
  let mcpTextOnly: McpHandler | undefined;
  let oauthMcp: McpHandler | undefined;
  let contextMcp: McpHandler | undefined;
  let served: Served | undefined;
  let url = "";

  before(async () => {
    const webhooks = webhookDelivery({
      allowPrivateNetworks: true,
      ca: certificate.cert,
      retryDelayMs: () => 50,
      ...WEBHOOK_LIMITS,
      signingKeys: [testSigningKey("fixture-1"), testSigningKey("fixture-2")],
      egressIpRanges: ["203.0.113.0/24", "2001:db8::/32"],
    });
    const attachments = { store: memoryAttachmentStore(), maximumBytes: 1_048_576 };
    mcp = mcpHandler(fixture, { name: "fixture", version: "0.0.0", allowedOrigins: [ALLOWED_ORIGIN], ...options(), poll: POLL, principal: principalOf, webhooks, attachments: { store: memoryAttachmentStore() } });
    mcpLease = mcpHandler(fixture, { name: "fixture", version: "0.0.0", allowedOrigins: [ALLOWED_ORIGIN], ...options(), poll: { leaseMs: POLL_LEASE_MS } });
    mcpTextOnly = mcpHandler(fixture, { name: "fixture", version: "0.0.0", allowedOrigins: [], ...options(), textOnly: true });
    oauthMcp = mcpHandler(contextFixture, { name: "fixture", oauth: { resource: "https://mcp.example.org/oauth-mcp", authorizationServers: ["https://auth.example.org"] }, version: "0.0.0", allowedOrigins: [], ...requestContextOptions() });
    contextMcp = mcpHandler(contextFixture, { name: "fixture", version: "0.0.0", allowedOrigins: [ALLOWED_ORIGIN], cors: { credentials: true, exposeHeaders: ["WWW-Authenticate", "X-Request-Id"] }, ...requestContextOptions() });
    const contextApi = httpHandler(contextFixture, { allowedOrigins: [ALLOWED_ORIGIN], cors: { credentials: true }, base: "/context-api", ...requestContextOptions() });
    const cli = httpHandler(fixture, { allowedOrigins: [], target: "cli", base: "/cli", ...options(new Holds(fileMarker), new Watchers(fileMarker, { keepAlive: false })), attachments: { store: memoryAttachmentStore() } });
    served = await serve(
      {
        "/mcp": mcpHandshake(mcp),
        "/mcp-lease": mcpLease,
        "/mcp-text-only": mcpTextOnly,
        "/oauth-mcp": oauthMcp,
        "/.well-known/oauth-protected-resource": oauthMcp,
        "/context-mcp": contextMcp,
        "/context-api": contextApi,
        "/api": httpHandler(fixture, { allowedOrigins: [ALLOWED_ORIGIN], base: "/api", ...options(), attachments }),
        "/cli": cli,
      },
      { port: 0 },
    );
    url = served.url;
  });

  after(async () => {
    await served?.close();
    await mcp?.close();
    await mcpLease?.close();
    await mcpTextOnly?.close();
    await oauthMcp?.close();
    await contextMcp?.close();
  });

  test("through MCP over HTTP, with the handshake, poll and webhook delivery", { timeout }, async (t) => {
    const results = await conform({
      signal: t.signal,
      mcp: { url: `${url}/mcp`, handshake: true },
      mcpOauth: `${url}/oauth-mcp`,
      mcpTextOnly: `${url}/mcp-text-only`,
      allowedOrigin: ALLOWED_ORIGIN,
      pollBuffer: POLL.bufferLimit,
      pollLease: { mcp: `${url}/mcp-lease`, ms: POLL_LEASE_MS },
      webhook: { principal: "conform", otherPrincipal: "conform-other", ...certificate, ...WEBHOOK_LIMITS },
    });
    assertConforms(results, 60);
    assert.ok(results.some((result) => result.rule === "spec/surfaces/mcp.md#server-card"), "the default Server Card is checked");
  });

  test("through MCP over stdio", { timeout }, async (t) => {
    assertConforms(
      await conform({
        signal: t.signal,
        mcpStdio: [process.execPath, bundledProgram("test/fixture-mcp-stdio.ts")],
        mcpStdioTextOnly: [process.execPath, bundledProgram("test/fixture-mcp-stdio.ts"), "--text-only"],
        pollBuffer: POLL.bufferLimit,
      }),
      50,
    );
  });

  test("through HTTP", { timeout }, async (t) => {
    assertConforms(await conform({ signal: t.signal, corsCredentials: url, allowedOrigin: ALLOWED_ORIGIN }), 2);
    assertConforms(await conform({ signal: t.signal, http: `${url}/api`, allowedOrigin: ALLOWED_ORIGIN }), 20);
  });

  test("through Cap'n Proto", { timeout }, async (t) => {
    const capnpCtx = options();
    const serveGate = (framing: { readonly zstd?: boolean; readonly zstdStream?: boolean } = {}) =>
      serveCapnp(fixture, {
        toJsonSchema: capnpCtx.toJsonSchema,
        target: "api",
        mode: "gate",
        bufferLimit: 4,
        createContext: (request) =>
          request.headers.get("authorization") === "Bearer conform-token"
            ? capnpCtx.context
            : refuse(401, "Invalid token."),
        attachments: { store: memoryAttachmentStore() },
        hostname: "127.0.0.1",
        port: 0,
        ...framing,
      });
    const plain = await serveGate();
    const zstd = await serveGate({ zstd: true });
    const zstdStream = await serveGate({ zstdStream: true });
    try {
      const plainResults = await conform({
        signal: t.signal,
        capnp: {
          address: plain.address,
          mode: "gate",
          token: "conform-token",
          bufferLimit: 4,
        },
      });
      assertConforms(plainResults, 19);
      assert.ok(plainResults.some((result) => result.rule === "spec/invocation.md#sessions"), "Cap'n Proto lifecycle traces are checked");
      assertConforms(
        await conform({
          signal: t.signal,
          capnp: {
            address: zstd.address,
            mode: "gate",
            token: "conform-token",
            bufferLimit: 4,
            compression: "zstd",
          },
        }),
        21,
      );
      assertConforms(
        await conform({
          signal: t.signal,
          capnp: {
            address: zstdStream.address,
            mode: "gate",
            token: "conform-token",
            bufferLimit: 4,
            compression: "zstd-stream",
          },
        }),
        21,
      );
    } finally {
      await Promise.all([plain.close(), zstd.close(), zstdStream.close()]);
    }
  });

  test("with per-request contexts through HTTP and MCP", { timeout }, async (t) => {
    assertConforms(
      await coreSuite({
        signal: t.signal,
        requestContext: { http: `${url}/context-api`, mcp: `${url}/context-mcp`, token: CONTEXT_TOKEN, caller: CONTEXT_CALLER },
      }),
      5,
    );
  });

  test("through the command line", { timeout }, async (t) => {
    assertConforms(await conform({ signal: t.signal, cli: [process.execPath, bundledProgram("test/fixture-cli.ts")] }), 20);
  });

  test("through the command lines that rename, hide or remove the generic commands", { timeout }, async (t) => {
    assertConforms(await conform({ signal: t.signal, cliTargets: [process.execPath, bundledProgram("test/fixture-cli-target.ts")] }), 4);
  });

  test("on repeated interrupts through the command line", { timeout }, async (t) => {
    assertConforms(await coreSuite({ signal: t.signal, cliBlocking: [process.execPath, bundledProgram("test/fixture-cli-blocking.ts")] }), 2);
  });

  test("through the command line that forwards each capability and event to a server", { timeout }, async (t) => {
    assertConforms(await conform({ signal: t.signal, cli: [process.execPath, bundledProgram("test/fixture-cli-forwarded.ts"), `${url}/cli`] }), 20);
  });

  test("when forwarding through the command line to a controlled upstream", { timeout }, async (t) => {
    assertConforms(await coreSuite({ signal: t.signal, forwardedCli: [process.execPath, bundledProgram("test/fixture-cli-forwarded.ts")] }), 5);
  });

  test("through the language surface", { timeout }, async (t) => {
    assertConforms(
      await coreSuite({
        signal: t.signal,
        language: [process.execPath, bundledProgram("test/fixture-language.ts")],
      }),
      10,
    );
  });

  test("when the server stops, open subscriptions end as complete", { timeout }, async (t) => {
    assertConforms(
      await conform({
        signal: t.signal,
        stopServer: async () => {
          const shared = options();
          const stopMcp = mcpHandler(fixture, { name: "fixture", version: "0.0.0", allowedOrigins: [], ...shared, poll: POLL });
          const stopHttp = httpHandler(fixture, { allowedOrigins: [], base: "/api", ...shared });
          const stopServed = await serve({ "/mcp": stopMcp, "/api": stopHttp }, { port: 0 });
          return {
            http: `${stopServed.url}/api`,
            mcp: `${stopServed.url}/mcp`,
            stop: async () => {
              await stopServed.close();
              await stopMcp.close();
            },
          };
        },
      }),
      3,
    );
  });
});
