import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { conform } from "@acid-cat/toolkit";
import type { Check } from "@acid-cat/toolkit";
import { coreSuite } from "@acid-cat/core-suite";

import { Effect, Exit, Layer, Option, Schedule, Scope } from "effect";

import { Http, Mcp, Remote, Session } from "../src/index.ts";
import * as NodeCapnp from "../src/NodeCapnp.ts";
import * as NodeServer from "../src/NodeServer.ts";
import * as NodeWebhook from "../src/NodeWebhook.ts";
import { fileMarker } from "./file-marker.ts";
import { CONTEXT_CALLER, CONTEXT_TOKEN, contextFixture, fixtureLayer, holdsLayer, POLL, POLL_LEASE_MS, requestContextFixtureLayer, startsLayer, switchLayer, watchersLayer, WEBHOOK_LIMITS } from "./fixture.ts";
import { fixture } from "./fixture-skills.ts";
import { testCertificate, testSigningKey } from "./webhook-receiver.ts";
import { bundledProgram } from "./bundled-program.ts";

const principalOf = (request: Request) => Effect.succeed(Option.fromNullishOr(/^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1]));

function assertConforms(results: readonly Check[], minimum: number) {
  const failed = results.filter((result) => !result.passed);
  assert.deepEqual(failed, [], failed.map((result) => `${result.surface}: ${result.name}: ${result.detail}`).join("\n"));
  assert.deepEqual(results.filter((result) => result.warning === true), []);
  assert.ok(results.length >= minimum, `${results.length} checks, expected ${minimum} or more`);
}

const TASK_TEST_TIMEOUT = Number(process.env.TEST_TIMEOUT_MS ?? Number.POSITIVE_INFINITY);
const CONFORM_TIMEOUT = 2 * TASK_TEST_TIMEOUT;

const ALLOWED_ORIGIN = "https://allowed.acid-cat.invalid";
const certificate = testCertificate();
const mcp = Mcp.toWebHandler(fixture, Layer.fresh(fixtureLayer), {
  name: "fixture",
  version: "0.0.0",
  allowedOrigins: [ALLOWED_ORIGIN],
  poll: POLL,
  principal: principalOf,
  attachments: { store: Session.memoryAttachmentStore() },
  webhooks: {
    sender: NodeWebhook.sender({ allowPrivateNetworks: true, ca: certificate.cert }),
    retryDelays: Schedule.spaced("50 millis"),
    ...WEBHOOK_LIMITS,
    signingKeys: [testSigningKey("fixture-1"), testSigningKey("fixture-2")],
    egressIpRanges: ["203.0.113.0/24", "2001:db8::/32"],
  },
});
const mcpLease = Mcp.toWebHandler(fixture, Layer.fresh(fixtureLayer), { name: "fixture", version: "0.0.0", path: "/mcp-lease", allowedOrigins: [], poll: { leaseMs: POLL_LEASE_MS } });
const mcpTextOnly = Mcp.toWebHandler(fixture, Layer.fresh(fixtureLayer), { name: "fixture", version: "0.0.0", path: "/mcp-text-only", allowedOrigins: [], textOnly: true });
const oauthMcp = Mcp.toWebHandler(contextFixture, requestContextFixtureLayer(), { name: "fixture", oauth: { resource: "https://mcp.example.org/oauth-mcp", authorizationServers: ["https://auth.example.org"] }, version: "0.0.0", path: "/oauth-mcp", allowedOrigins: [], services: "per-request" });
const contextMcp = Mcp.toWebHandler(contextFixture, requestContextFixtureLayer(), { name: "fixture", version: "0.0.0", path: "/context-mcp", allowedOrigins: [ALLOWED_ORIGIN], cors: { credentials: true, exposeHeaders: ["WWW-Authenticate", "X-Request-Id"] }, services: "per-request" });
const server = Effect.runSync(Scope.make());
let url = "";

before(async () => {
  const served = await Effect.runPromise(
    NodeServer.serve(
      {
        "/mcp": Mcp.withHandshake(mcp),
        "/mcp-lease": mcpLease,
        "/mcp-text-only": mcpTextOnly,
        "/oauth-mcp": oauthMcp,
        "/.well-known/oauth-protected-resource": oauthMcp,
        "/context-mcp": contextMcp,
        "/context-api": Http.toWebHandler(contextFixture, requestContextFixtureLayer(), { allowedOrigins: [ALLOWED_ORIGIN], cors: { credentials: true }, base: "/context-api", services: "per-request" }),
        "/api": Http.toWebHandler(fixture, Layer.fresh(fixtureLayer), {
          allowedOrigins: [ALLOWED_ORIGIN],
          base: "/api",
          attachments: { store: Session.memoryAttachmentStore(), maximumBytes: 1_048_576 },
        }),
        "/cli": Http.toWebHandler(fixture, Layer.fresh(Layer.mergeAll(switchLayer, holdsLayer(fileMarker), watchersLayer(fileMarker), startsLayer)), {
          allowedOrigins: [],
          base: "/cli",
          target: "cli",
          attachments: { store: Session.memoryAttachmentStore() },
        }),
      },
      { port: 0 },
    ).pipe(Scope.provide(server)),
  );
  url = served.url;
});

after(async () => {
  await Effect.runPromise(Scope.close(server, Exit.void));
  await mcp.dispose();
  await mcpLease.dispose();
  await mcpTextOnly.dispose();
  await oauthMcp.dispose();
  await contextMcp.dispose();
});

describe("the Effect core passes acid-cat conform", { concurrency: 3 }, () => {
  test("through MCP over HTTP, with the handshake, poll and webhook delivery", { timeout: CONFORM_TIMEOUT }, async (t) => {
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

  test("through MCP over stdio", { timeout: CONFORM_TIMEOUT }, async (t) => {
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

  test("through HTTP", { timeout: CONFORM_TIMEOUT }, async (t) => {
    assertConforms(await conform({ signal: t.signal, corsCredentials: url, allowedOrigin: ALLOWED_ORIGIN }), 2);
    assertConforms(await conform({ signal: t.signal, http: `${url}/api`, allowedOrigin: ALLOWED_ORIGIN }), 20);
  });

  test("through Cap'n Proto", { timeout: CONFORM_TIMEOUT }, async (t) => {
    const sharedServices = Layer.fresh(fixtureLayer);
    const gateLayer = Layer.unwrap(
      Effect.gen(function* () {
        const request = yield* Remote.IncomingRequest;
        if (request.headers.get("authorization") !== "Bearer conform-token") {
          return yield* Remote.refuse(401, "Invalid token.");
        }
        return sharedServices;
      }),
    );
    const scope = Effect.runSync(Scope.make());
    const serveGate = (framing: { readonly zstd?: boolean; readonly zstdStream?: boolean } = {}) =>
      Effect.runPromise(
        NodeCapnp.serve(fixture, gateLayer, {
          target: "api",
          mode: "gate",
          bufferLimit: 4,
          services: "per-request",
          attachments: { store: Session.memoryAttachmentStore() },
          hostname: "127.0.0.1",
          port: 0,
          ...framing,
        }).pipe(Scope.provide(scope)),
      );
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
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
  });

  test("with per-request services through HTTP and MCP", { timeout: CONFORM_TIMEOUT }, async (t) => {
    assertConforms(
      await coreSuite({
        signal: t.signal,
        requestContext: { http: `${url}/context-api`, mcp: `${url}/context-mcp`, token: CONTEXT_TOKEN, caller: CONTEXT_CALLER },
      }),
      5,
    );
  });

  test("through the command line", { timeout: CONFORM_TIMEOUT }, async (t) => {
    assertConforms(await conform({ signal: t.signal, cli: [process.execPath, bundledProgram("test/fixture-cli.ts")] }), 20);
  });

  test("through the command lines that rename, hide or remove the generic commands", { timeout: CONFORM_TIMEOUT }, async (t) => {
    assertConforms(await conform({ signal: t.signal, cliTargets: [process.execPath, bundledProgram("test/fixture-cli-target.ts")] }), 4);
  });

  test("on repeated interrupts through the command line", { timeout: CONFORM_TIMEOUT }, async (t) => {
    assertConforms(await coreSuite({ signal: t.signal, cliBlocking: [process.execPath, bundledProgram("test/fixture-cli-ignoring-interruption.ts")] }), 2);
  });

  test("through the command line that forwards each capability and event to a server", { timeout: CONFORM_TIMEOUT }, async (t) => {
    assertConforms(await conform({ signal: t.signal, cli: [process.execPath, bundledProgram("test/fixture-cli-forwarded.ts"), `${url}/cli`] }), 20);
  });

  test("when forwarding through the command line to a controlled upstream", { timeout: CONFORM_TIMEOUT }, async (t) => {
    assertConforms(await coreSuite({ signal: t.signal, forwardedCli: [process.execPath, bundledProgram("test/fixture-cli-forwarded.ts")] }), 5);
  });

  test("through the language surface", { timeout: CONFORM_TIMEOUT }, async (t) => {
    assertConforms(
      await coreSuite({
        signal: t.signal,
        language: [process.execPath, bundledProgram("test/fixture-language.ts")],
      }),
      10,
    );
  });

  test("when the server stops, open subscriptions end as complete", { timeout: CONFORM_TIMEOUT }, async (t) => {
    assertConforms(
      await conform({
        signal: t.signal,
        stopServer: async () => {
          const scope = Effect.runSync(Scope.make());
          const shared = Layer.fresh(fixtureLayer);
          const stopMcp = Mcp.toWebHandler(fixture, shared, { name: "fixture", version: "0.0.0", allowedOrigins: [], poll: POLL });
          const stopHttp = Http.toWebHandler(fixture, shared, { allowedOrigins: [], base: "/api" });
          const stopServed = await Effect.runPromise(NodeServer.serve({ "/mcp": stopMcp, "/api": stopHttp }, { port: 0 }).pipe(Scope.provide(scope)));
          return {
            http: `${stopServed.url}/api`,
            mcp: `${stopServed.url}/mcp`,
            stop: async () => {
              await Effect.runPromise(Scope.close(scope, Exit.void));
              await stopMcp.dispose();
            },
          };
        },
      }),
      3,
    );
  });
});
