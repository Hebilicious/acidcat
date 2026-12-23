import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";

import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

import { bundledProgram } from "./bundled-program.ts";
import { endsWith } from "./run.ts";
import { firstLine, startServer } from "./server.ts";

type Core = "core-ts" | "core-effect" | "core-rust" | "core-go" | "core-blood";

const rust = new URL("../core-rust/target/debug/aircon", import.meta.url).pathname;
const go = new URL("../core-go/.out/aircon", import.meta.url).pathname;
const blood = new URL("../core-blood/.out/aircon", import.meta.url).pathname;

const program = (core: Core): readonly [string, ...string[]] => {
  if (core === "core-rust") return [rust];
  if (core === "core-go") return [go];
  if (core === "core-blood") return [blood];
  return [process.execPath, bundledProgram(`${core}/cli.ts`)];
};

async function connect(core: Core, env: Record<string, string> = {}, flags: readonly string[] = []) {
  const [command, ...args] = program(core);
  const client = new Client({ name: "aircon-test", version: "0.0.0" });
  await client.connect(new StdioClientTransport({ command, args: [...args, "mcp", ...flags], env: { ...getDefaultEnvironment(), ...env }, stderr: "ignore" }));
  return client;
}

for (const core of ["core-ts", "core-effect", "core-rust", "core-go", "core-blood"] as const) {
  test(`aircon mcp of ${core} serves the mcp target through standard input and output`, async () => {
    const client = await connect(core);
    try {
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((tool) => tool.name).sort(), ["aircon_diagnostics_attach", "aircon_diagnostics_capture", "aircon_fan_set", "aircon_mode_set", "aircon_power_set", "aircon_readings_list", "aircon_schedule_set", "aircon_status_get", "aircon_temperature_check", "aircon_temperature_set"]);
      const report = await client.callTool({ name: "aircon_temperature_check", arguments: { celsius: 40 } });
      assert.equal(report.isError, true);
      assert.deepEqual(report.structuredContent, { celsius: 40, passed: false });
      const powerSet = tools.find((tool) => tool.name === "aircon_power_set");
      assert.equal(powerSet?.annotations?.destructiveHint, true);
      assert.deepEqual(powerSet?.inputSchema.properties?.["on"], { type: "boolean", "x-mcp-header": "On" });
      assert.equal(powerSet?.annotations?.idempotentHint, true);
      const poweredOff = await client.callTool({ name: "aircon_mode_set", arguments: { mode: "heat" } });
      assert.equal(poweredOff.isError, true);
      await client.callTool({ name: "aircon_power_set", arguments: { on: true } });
      const status = await client.callTool({ name: "aircon_status_get", arguments: {} });
      assert.deepEqual(status.structuredContent, { power: true, mode: "cool", fan: "auto", targetCelsius: 22, roomCelsius: 25 });
      const captured = await client.callTool({ name: "aircon_diagnostics_capture", arguments: {} });
      const capturedContent = captured.structuredContent;
      const file = typeof capturedContent === "object" && capturedContent !== null && "file" in capturedContent && typeof capturedContent.file === "string" ? capturedContent.file : "";
      assert.ok(file.length > 0);
      const resource = await client.readResource({ uri: `attachment://${file}` });
      const part = resource.contents[0];
      assert.ok(part !== undefined && "text" in part && part.text.startsWith("power: on\n"));
      const attached = await client.callTool({ name: "aircon_diagnostics_attach", arguments: { file } });
      assert.equal(attached.isError ?? false, false);
      const attachedContent = attached.structuredContent;
      assert.equal(typeof attachedContent === "object" && attachedContent !== null && "name" in attachedContent ? attachedContent.name : undefined, "diagnostics.txt");
    } finally {
      await client.close();
    }
  });
}

for (const core of ["core-ts", "core-effect", "core-rust", "core-go", "core-blood"] as const) {
  test(`aircon mcp --textOnly of ${core} lists no outputSchema, and gives each value only as JSON text`, async () => {
    const client = await connect(core, {}, ["--textOnly"]);
    try {
      const { tools } = await client.listTools();
      assert.deepEqual(tools.flatMap((tool) => (tool.outputSchema === undefined ? [] : [tool.name])), []);
      const status = await client.callTool({ name: "aircon_status_get", arguments: {} });
      assert.equal("structuredContent" in status, false);
      const [part, ...others] = status.content;
      assert.ok(part?.type === "text" && others.length === 0);
      assert.deepEqual(JSON.parse(part.text), { power: false, mode: "cool", fan: "auto", targetCelsius: 22, roomCelsius: 25 });
    } finally {
      await client.close();
    }
  });
}

for (const core of ["core-ts", "core-effect", "core-rust", "core-go", "core-blood"] as const) {
  test(`aircon mcp of ${core} writes only MCP messages on standard output, and exits with 0 when standard input ends`, async (t) => {
    const [command, ...args] = program(core);
    const child = spawn(command, [...args, "mcp"], { stdio: ["pipe", "pipe", "ignore"], ...endsWith(t) });
    let stdout = "";
    const answered = new Promise<void>((resolve) =>
      child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
        stdout += chunk;
        if (stdout.includes("\n")) resolve();
      }),
    );
    const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`);
    await answered;
    child.stdin.end();
    assert.equal(await exited, 0);
    const lines = stdout.split("\n").filter((line) => line !== "");
    assert.ok(lines.length > 0);
    for (const line of lines) assert.partialDeepStrictEqual(JSON.parse(line), { jsonrpc: "2.0" }, line);
  });

  test(`aircon mcp of ${core} closes after an interrupt while standard input is open, and exits with 0`, async (t) => {
    const [command, ...args] = program(core);
    const child = spawn(command, [...args, "mcp"], { stdio: ["pipe", "pipe", "pipe"], ...endsWith(t) });
    let stderr = "";
    child.stderr.setEncoding("utf-8").on("data", (chunk: string) => (stderr += chunk));
    const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
    const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28" };
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "events/stream", params: { _meta, name: "aircon.status.changed", arguments: {} } })}\n`);
    await firstLine(child, child.stdout, t);
    child.kill("SIGINT");
    assert.deepEqual({ code: await exited, stderr }, { code: 0, stderr: "" });
  });

  test(`with AIRCON_URL, aircon mcp of ${core} runs in the program and controls the unit of the server`, async (t) => {
    const server = await startServer(t, program(core));
    const client = await connect(core, { AIRCON_URL: server.url });
    try {
      await client.callTool({ name: "aircon_power_set", arguments: { on: true } });
    } finally {
      await client.close();
    }
    const status = await fetch(`${server.url}/capabilities/aircon.status.get`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.partialDeepStrictEqual(await status.json(), { ok: true, value: { power: true } });
  });
}
