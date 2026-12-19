import { Checks, DEADLINE, fixture, orStop } from "./check.ts";
import type { Check } from "./check.ts";
import { checkCredentials } from "./cors.ts";
import { checkCapnp } from "./capnp.ts";
import { checkCli } from "./cli.ts";
import { checkHttp } from "./http.ts";
import { checkMcp, checkMcpOAuth, httpChannel } from "./mcp.ts";
import { checkMcpStdio } from "./mcp-stdio.ts";
import { checkMcpSkills } from "./mcp-skills.ts";
import { checkMcpStdioTextOnly, checkMcpTextOnly } from "./mcp-text-only.ts";
import { checkProperties, httpInvoke, mcpInvoke } from "./properties.ts";
import { browserDriver, checkWebMcp, processDriver } from "./webmcp.ts";
import type { WebMcpInstall } from "./webmcp.ts";
import { checkPollLease } from "./poll.ts";
import type { PollSettings } from "./poll.ts";
import { checkServerStop } from "./server-stop.ts";
import type { ServerStop } from "./server-stop.ts";
import type { WebhookSettings } from "./webhook.ts";

export type { Check } from "./check.ts";
export { DEADLINE, fixture } from "./check.ts";
export { checkMcpSkills } from "./mcp-skills.ts";
export type { McpSkillsOptions } from "./mcp-skills.ts";
export { serve } from "./serve.ts";
export type { Routes, Served, WebHandler } from "./serve.ts";
export { createNativeWebMcpClient } from "./webmcp-native-client.ts";
export { createTestHost } from "./webmcp.ts";
export type { TestHost, WebMcpInstall } from "./webmcp.ts";
export type { PollSettings } from "./poll.ts";
export type { ServerStop, StoppableServer } from "./server-stop.ts";
export type { WebhookSettings } from "./webhook.ts";

export interface ConformOptions {
  /** The URL of the MCP server, for example `http://localhost:8787/mcp`. */
  readonly mcp?: string | undefined;
  readonly corsCredentials?: string | undefined;
  readonly mcpOAuth?: string | undefined;
  /**
   * Check the `initialize` handshake of revision 2025-11-25 through the MCP server too
   * (spec/surfaces/mcp.md#earlier-revisions-through-http). The default is `false`.
   */
  readonly mcpHandshake?: boolean | undefined;
  /**
   * The command that starts the MCP server through standard input and standard output, for example
   * `["node", "fixture-mcp-stdio.ts"]`. Each check starts its own process.
   */
  readonly mcpStdio?: readonly string[] | undefined;
  /** The URL of an MCP server mounted with `textOnly: true`. */
  readonly mcpTextOnly?: string | undefined;
  /** The command that starts the MCP server over stdio with `textOnly: true`. */
  readonly mcpStdioTextOnly?: readonly string[] | undefined;
  /** The default heartbeat interval of the MCP server, in milliseconds. Defaults to 15000. */
  readonly mcpHeartbeatMs?: number | undefined;
  /** The base URL of the HTTP API, before `/capabilities`. */
  readonly http?: string | undefined;
  /** The address of the Cap'n Proto surface (`capnp://host:port`, `unix:///path`, or `ws://host:port/path`). */
  readonly capnp?: string | undefined;
  /** Cap'n Proto bootstrap mode (`direct` or `gate`). Defaults to `direct`. */
  readonly capnpMode?: "gate" | "direct" | undefined;
  /** Bearer token sent to `Gate.authenticate` when `capnpMode` is `gate`. */
  readonly capnpToken?: string | undefined;
  /** Optional server ring-buffer limit to test slow-client `truncated: true` behavior on Cap'n Proto. */
  readonly capnpBufferLimit?: number | undefined;
  /** Enable stateless Zstandard framing checks on `--capnp` (TCP or Unix socket only). */
  readonly capnpZstd?: boolean | undefined;
  /** Enable connection-scoped streaming Zstandard framing checks on `--capnp` (TCP or Unix socket only). */
  readonly capnpZstdStream?: boolean | undefined;
  /** JSON text of Cap'n Proto bindings from `acid-cat generate --capnp --bindings` to test Layer 2 typed calls and occurrences. */
  readonly capnpBindings?: string | undefined;
  /** The command that starts the command line, for example `["node", "fixture-cli.ts"]`. */
  readonly cli?: readonly string[] | undefined;
  /**
   * The WebMCP surface: the URL of a page that serves the `app` target, or a function that installs the implementation
   * on a host in the same process. A page runs in Chromium, through Playwright.
   */
  readonly webmcp?: string | WebMcpInstall | undefined;
  /**
   * The poll settings of the deployment, for MCP through HTTP and through stdio. With `bufferLimit`, conform tests a
   * cursor older than the buffer. The lease time of the deployment must be longer than the deadline.
   */
  readonly poll?: PollSettings | undefined;
  /**
   * An MCP server through HTTP whose lease time is `leaseMs`, shorter than the deadline. conform tests there that a lease
   * with no poll ends.
   */
  readonly pollLease?: { readonly mcp: string; readonly leaseMs: number } | undefined;
  /**
   * Test webhook delivery through `mcp`. conform runs an HTTPS receiver on 127.0.0.1 with this certificate and key. The
   * deployment trusts the certificate, allows deliveries to 127.0.0.1, and gives the principal to each request with the
   * header `Authorization: Bearer <principal>`.
   */
  readonly webhook?: WebhookSettings | undefined;
  /**
   * Test that stopping a server ends open subscriptions as complete before closing connections
   * (spec/surfaces/README.md#remote-surfaces). Give a function that starts a fresh server per check, or a command
   * that prints one JSON line `{"http":"...","mcp":"..."}` and stops gracefully on `SIGTERM` or `SIGINT`.
   */
  readonly serverStop?: ServerStop | undefined;
  /** The body limit of the remote surfaces, in bytes. The default is 1 MiB. */
  readonly maximumBytes?: number | undefined;
  /** An origin that the remote surfaces allow. When set, conform checks CORS preflight and response headers for it. */
  readonly allowedOrigin?: string | undefined;
  /**
   * The time, in milliseconds, that each check has to settle. A check that does not settle in this time fails. The
   * default is `DEADLINE`, 30 seconds.
   */
  readonly deadline?: number | undefined;
  /**
   * When it aborts, conform stops: each check that runs stops as at its deadline and cleans up, no other check and no
   * other surface starts, and the promise rejects with the reason of the signal. A test gives its own signal, so that
   * conform ends with the test.
   */
  readonly signal?: AbortSignal | undefined;
}

export async function conform(options: ConformOptions): Promise<readonly Check[]> {
  const maximumBytes = options.maximumBytes ?? 1_048_576;
  const deadline = options.deadline ?? DEADLINE;
  const poll = options.poll ?? {};
  const { signal } = options;
  const results: Check[] = [];
  signal?.throwIfAborted();
  if (options.mcp !== undefined) {
    results.push(
      ...(await checkMcp(options.mcp, {
        maximumBytes,
        deadline,
        signal,
        allowedOrigin: options.allowedOrigin,
        handshake: options.mcpHandshake === true,
        poll,
        webhook: options.webhook,
        heartbeatMs: options.mcpHeartbeatMs,
      })).results,
    );
    signal?.throwIfAborted();
    results.push(...(await checkMcpSkills(options.mcp, fixture, "mcp", { deadline, signal })));
    signal?.throwIfAborted();
    const mcp = await mcpInvoke(options.mcp, orStop(AbortSignal.timeout(deadline), signal)).catch(() => undefined);
    if (mcp !== undefined) {
      results.push(...(await checkProperties("mcp", mcp.invoke, deadline, signal)).results);
      await mcp.close();
    }
    signal?.throwIfAborted();
  }
  if (options.corsCredentials !== undefined) {
    const checks = new Checks("cors", deadline, signal);
    await checkCredentials(checks, options.corsCredentials, options.allowedOrigin);
    results.push(...checks.results);
  }
  if (options.mcpOAuth !== undefined) results.push(...(await checkMcpOAuth(options.mcpOAuth, deadline, signal)).results);
  if (options.mcpTextOnly !== undefined) {
    results.push(...(await checkMcpTextOnly(options.mcpTextOnly, { deadline, signal })).results);
    signal?.throwIfAborted();
  }
  if (options.pollLease !== undefined) {
    const checks = new Checks("mcp", deadline, signal);
    await checkPollLease(checks, httpChannel(options.pollLease.mcp), options.pollLease.leaseMs);
    results.push(...checks.results);
    signal?.throwIfAborted();
  }
  if (options.mcpStdio !== undefined) {
    for (const checks of await checkMcpStdio(options.mcpStdio, { deadline, signal, poll, heartbeatMs: options.mcpHeartbeatMs })) results.push(...checks.results);
    signal?.throwIfAborted();
  }
  if (options.mcpStdioTextOnly !== undefined) {
    results.push(...(await checkMcpStdioTextOnly(options.mcpStdioTextOnly, { deadline, signal })).results);
    signal?.throwIfAborted();
  }
  if (options.http !== undefined) {
    results.push(...(await checkHttp(options.http, { maximumBytes, deadline, signal, allowedOrigin: options.allowedOrigin, capnpBindings: options.capnpBindings })).results);
    results.push(...(await checkProperties("http", httpInvoke(options.http), deadline, signal)).results);
    signal?.throwIfAborted();
  }
  if (options.capnp !== undefined) {
    results.push(
      ...(await checkCapnp({
        address: options.capnp,
        mode: options.capnpMode,
        bearerToken: options.capnpToken,
        bufferLimit: options.capnpBufferLimit,
        zstd: options.capnpZstd,
        zstdStream: options.capnpZstdStream,
        bindings: options.capnpBindings,
        deadline,
        signal,
      })).results,
    );
    signal?.throwIfAborted();
  }
  if (options.cli !== undefined) {
    results.push(...(await checkCli(options.cli, { deadline, signal })).results);
    signal?.throwIfAborted();
  }
  if (options.webmcp !== undefined) {
    const driver = typeof options.webmcp === "string" ? await browserDriver(options.webmcp) : await processDriver(options.webmcp);
    try {
      results.push(...(await checkWebMcp(driver, { deadline, signal })).results);
    } finally {
      await driver.close();
    }
    signal?.throwIfAborted();
  }
  if (options.serverStop !== undefined) {
    results.push(...(await checkServerStop(options.serverStop, { deadline, signal })));
    signal?.throwIfAborted();
  }
  return results;
}
