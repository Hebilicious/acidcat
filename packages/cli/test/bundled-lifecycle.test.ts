import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { isArrayOf, isObject, memberOf, parseJson } from "@acid-cat/toolkit/conform-primitives";
import { MCP_PROTOCOL_VERSION } from "@acid-cat/spec-ts";

import { serve } from "../src/index.ts";
import type { Served } from "../src/index.ts";
import { bundledProgram } from "./bundled-program.ts";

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
