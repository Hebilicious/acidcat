import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";

import { skillOf } from "@acid-cat/shared-ts/skill";
import { mcpSkills, mergeMcpCapabilities } from "@acid-cat/shared-ts/skills";
import { MCP_PROTOCOL_VERSION, MCP_SERVER_CARD_PATH } from "@acid-cat/spec-ts";
import type { CatalogDocument } from "@acid-cat/spec-ts";
import type { Transport } from "@modelcontextprotocol/client";

import { Checks } from "../src/conform/check.ts";
import { conform, serve } from "../src/conform/index.ts";
import { Sessions } from "../src/conform/lifecycle.ts";
import { McpTrace, recordTransport } from "../src/conform/mcp.ts";
import { checkSkills } from "../src/conform/mcp-skills.ts";
import type { Served } from "../src/conform/index.ts";
import { isArrayOf, isObject, memberOf, parseJson } from "../src/json.ts";
import { bundledProgram } from "./bundled-program.ts";

test("checks that run at the same time keep the order in which they are defined", async () => {
  const checks = new Checks("cli", 1_000);
  await checks.concurrently((check) => {
    check("slow", "rule", () => pause(50));
    check("fails", "rule", () => {
      throw new Error("refused");
    });
    check("fast", "rule", () => undefined);
  });
  assert.deepEqual(
    checks.results.map(({ name, passed, detail }) => [name, passed, detail]),
    [
      ["slow", true, undefined],
      ["fails", false, "refused"],
      ["fast", true, undefined],
    ],
  );
});

test("the end of a check stops the work that it started, also when one part of it fails first", async () => {
  const checks = new Checks("cli", 60_000);
  let started: AbortSignal | undefined;
  await checks.run("fails", "rule", async (signal) => {
    started = signal;
    await Promise.all([pause(60_000, undefined, { signal }), Promise.reject(new Error("refused"))]);
  });
  assert.equal(started?.aborted, true);
  assert.deepEqual(
    checks.results.map(({ name, passed, detail }) => [name, passed, detail]),
    [["fails", false, "refused"]],
  );
});

test("when the signal of conform aborts, the check that runs stops, and no other check starts", async () => {
  const stop = new AbortController();
  const checks = new Checks("cli", 60_000, stop.signal);
  let later = false;
  await checks.run("runs", "rule", async (signal) => {
    stop.abort();
    assert.equal(signal.aborted, true, "the signal of the check aborts with the signal of conform");
    throw new Error("aborted");
  });
  await checks.run("later", "rule", () => {
    later = true;
  });
  assert.equal(later, false);
  assert.deepEqual(
    checks.results.map(({ name, passed, detail }) => [name, passed, detail]),
    [
      ["runs", false, "conform stopped during the check: aborted"],
      ["later", false, "conform stopped before the check"],
    ],
  );
});

test("when the signal aborts in the cleanup after the last check, conform rejects with its reason", async () => {
  const stop = new AbortController();
  const reason = new Error("the test ended");
  const install = () => () => stop.abort(reason);
  await assert.rejects(conform({ webmcp: install, deadline: 10, signal: stop.signal }), (error) => error === reason);
});

/** An MCP server that answers only server/discover, so that conform reaches each check of the MCP surface, which fails. */
async function discoverOnly(onRequest: (path: string) => void): Promise<Served> {
  return serve(async (request) => {
    onRequest(new URL(request.url).pathname);
    if (request.headers.get("Mcp-Method") !== "server/discover") return new Response(null, { status: 404 });
    const message: unknown = await request.json();
    const id = isObject(message) ? message.id : null;
    return Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", supportedVersions: [MCP_PROTOCOL_VERSION], capabilities: {} } });
  });
}

test("when the signal aborts during the request for the Server Card, conform rejects with its reason and starts no later surface", async (t) => {
  const stop = new AbortController();
  const reason = new Error("the test ended");
  const server = await discoverOnly((path) => {
    if (path.endsWith(MCP_SERVER_CARD_PATH)) stop.abort(reason);
  });
  t.after(() => server.close());
  let installed = false;
  const install = () => {
    installed = true;
  };
  await assert.rejects(conform({ mcp: `${server.url}/mcp`, webmcp: install, signal: stop.signal }), (error) => error === reason);
  assert.equal(installed, false);
});

test("with no signal, conform gives the report of its checks", async () => {
  const checks = await conform({ webmcp: () => () => undefined, deadline: 10 });
  assert.deepEqual(
    checks.map(({ surface, name }) => `${surface}: ${name}`),
    [
      "webmcp: each available capability of the target is a tool",
      "webmcp: a tool has the description and the bundled input schema of its capability",
      "webmcp: tools have their hints",
      "webmcp: a tool has a bundled output schema for its outcome envelope",
      "webmcp: a value resolves as a result",
      "webmcp: a failure resolves as a result",
      "webmcp: a defect resolves with the call failure internal",
      "webmcp: invalid input resolves with the call failure invalid-input",
      "webmcp: per-capability unauthenticated resolves with the call failure unauthenticated",
      "webmcp: per-capability forbidden resolves with the call failure forbidden",
      "webmcp: per-capability rate-limited resolves with the call failure rate-limited and retryAfterSeconds",
      "webmcp: input is validated before a capability starts",
      "webmcp: the signal of the host cancels a call, as an AbortError",
      "webmcp: a tool is removed while its capability is unavailable, and registered again after",
      "webmcp: each session gives the steps of its calls and subscriptions in an order that the lifecycle model allows",
    ],
  );
});

async function endsTwice(): Promise<Served> {
  return serve(async (request) => {
    const message: unknown = request.method === "POST" ? await request.json() : undefined;
    const id = memberOf(message, "id");
    const method = memberOf(message, "method");
    if (method === "server/discover") {
      return Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", supportedVersions: [MCP_PROTOCOL_VERSION], capabilities: { tools: {} } } });
    }
    if (method !== "tools/call") return Response.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    const value = memberOf(memberOf(message, "params"), "arguments");
    const result = { resultType: "complete", content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
    const event = `data: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`;
    return new Response(event + event, { headers: { "Content-Type": "text/event-stream" } });
  });
}

test("the bundled program finds the lifecycle model from an isolated directory: a call that ends two times fails with the report of everystate", async (t) => {
  const server = await endsTwice();
  t.after(() => server.close());
  const isolated = mkdtempSync(path.join(tmpdir(), "acid-cat-bundled-lifecycle-"));
  t.after(() => rmSync(isolated, { recursive: true, force: true }));
  const sourceBundle = bundledProgram("src/main.ts");
  const bundleDir = path.dirname(sourceBundle);
  cpSync(sourceBundle, path.join(isolated, "main.mjs"));
  cpSync(path.join(bundleDir, "lifecycle"), path.join(isolated, "lifecycle"), { recursive: true });
  symlinkSync(path.resolve(import.meta.dirname, "..", "node_modules"), path.join(isolated, "node_modules"), "dir");

  const child = spawn(process.execPath, [path.join(isolated, "main.mjs"), "conform", "--mcp", `${server.url}/mcp`, "--output", "json"], {
    cwd: isolated,
    signal: t.signal,
  });
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  assert.equal(code, 1);
  const checks = memberOf(parseJson(stdout), "checks");
  const check = (name: string) => (isArrayOf(checks, isObject) ? checks.find((each) => each.surface === "mcp" && each.name === name) : undefined);
  assert.equal(memberOf(check("a value is a tool result with structured content"), "passed"), true);
  const sessions = check("each session gives the steps of its calls and subscriptions in an order that the lifecycle model allows");
  assert.equal(memberOf(sessions, "passed"), false);
  assert.match(String(memberOf(sessions, "detail")), /^a request \(c1 = tools\/call fixture\.echo with the id \d+\):\n {2}1\. Call\(c1\)\n {2}2\. CallEnds\(c1, "value"\)\n> 3\. CallEnds\(c1, "value"\)\neverystate: mismatch: CallEnds cannot happen here: .*\nSteps that the model allows there: StartClosing\.$/m);
});

test("an MCP request that the client aborts through its request signal records Cancel", async () => {
  const session = new Sessions().open("a request");
  const transport: Transport = { start: async () => undefined, close: async () => undefined, send: async () => undefined };
  recordTransport(transport, new McpTrace(() => session));
  const request = new AbortController();
  await transport.send({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "fixture.hold", arguments: {} } }, { requestSignal: request.signal });
  request.abort();
  assert.deepEqual(session.steps.map((step) => step.action), ["Call", "Cancel"]);
});

test("the skill checks pass for a catalog that names a skill no-such-skill", async () => {
  const target = { surfaces: ["mcp"], options: { mcp: { skills: ["no-such-skill"] } } };
  const catalog: CatalogDocument = { acidcat: "0.1", targets: { mcp: target }, capabilities: {} };
  const served = mcpSkills("mcp", target, { "no-such-skill": skillOf({ "SKILL.md": "---\nname: no-such-skill\ndescription: A skill with the name of an unknown skill.\n---\n" }) });
  if (!served.ok) throw new Error(served.error);
  const skills = served.value;
  const checks = new Checks("mcp skills", 1_000);
  await checkSkills(
    checks,
    {
      request: async (method, params) => {
        const complete = { resultType: "complete", ttlMs: 0, cacheScope: "private" };
        if (method === "server/discover") return { result: { ...complete, capabilities: mergeMcpCapabilities({ tools: {} }, skills.capabilities) } };
        const answer = await skills.answer(method, params);
        if (answer === undefined) return { error: { code: -32601, message: `Method not found: ${method}` } };
        return "error" in answer ? { error: answer.error } : { result: { ...complete, ...answer.result } };
      },
      stream: () => Promise.reject(new Error("The skill checks open no stream.")),
    },
    catalog,
    "mcp",
  );
  assert.deepEqual(checks.results.filter((check) => !check.passed), []);
});
