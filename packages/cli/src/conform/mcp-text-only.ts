import { isDeepStrictEqual } from "node:util";

import { isArrayOf, isObject, memberOf, parseJson } from "../json.ts";
import { Checks, negativeReport, expect, expectEqual, orStop } from "./check.ts";
import { httpChannel } from "./mcp.ts";
import type { Channel } from "./mcp.ts";
import { startRaw, stdioChannel } from "./mcp-stdio.ts";

const RULE = "spec/surfaces/mcp.md#tools";

async function checkTextOnly(checks: Checks, channel: Channel): Promise<void> {
  await checks.run("with textOnly, tools/list gives no outputSchema", RULE, async (signal) => {
    const message = await channel.request("tools/list", {}, signal);
    const tools = memberOf(memberOf(message, "result"), "tools");
    if (!isArrayOf(tools, isObject)) throw new Error(`tools/list must give a list of tools, got ${JSON.stringify(message)}`);
    expect(tools.some((tool) => tool.name === "fixture.echo"), `tools/list must include fixture.echo, got ${JSON.stringify(tools)}`);
    const withOutputSchema = tools.filter((tool) => "outputSchema" in tool).map((tool) => String(tool.name));
    expectEqual(withOutputSchema, [], "tools with outputSchema");
  });

  await checks.run("textOnly keeps a negative verdict and the report text", RULE, async (signal) => {
    const message = await channel.request("tools/call", { name: "fixture.check", arguments: { path: "bad" } }, signal);
    const result = memberOf(message, "result");
    expectEqual(memberOf(result, "isError"), true, "negative verdict");
    expectEqual(memberOf(result, "structuredContent"), undefined, "text only");
    const content = memberOf(result, "content");
    if (!isArrayOf(content, isObject) || typeof content[0]?.text !== "string") throw new Error("Expected a text report");
    expectEqual(parseJson(content[0].text), negativeReport, "report");
  });
  await checks.run("with textOnly, tools/call gives no structuredContent and returns JSON text", RULE, async (signal) => {
    const message = await channel.request("tools/call", { name: "fixture.echo", arguments: { text: "hi" } }, signal);
    const result = memberOf(message, "result");
    if (!isObject(result)) throw new Error(`tools/call must give a result object, got ${JSON.stringify(message)}`);
    expect(!("structuredContent" in result), `tools/call with textOnly must not include structuredContent, got ${JSON.stringify(result)}`);
    expect(result.isError !== true, `tools/call must not return isError: true, got ${JSON.stringify(result)}`);
    const expected = [{ type: "text", text: JSON.stringify({ text: "hi" }) }];
    expect(isDeepStrictEqual(result.content, expected), `content: expected ${JSON.stringify(expected)}, got ${JSON.stringify(result.content)}`);
  });
}

export async function checkMcpTextOnly(
  url: string,
  options: { readonly deadline: number; readonly signal?: AbortSignal | undefined },
): Promise<Checks> {
  const checks = new Checks("mcp text-only", options.deadline, options.signal);
  await checkTextOnly(checks, httpChannel(url));
  return checks;
}

export async function checkMcpStdioTextOnly(
  command: readonly string[],
  options: { readonly deadline: number; readonly signal?: AbortSignal | undefined },
): Promise<Checks> {
  const checks = new Checks("mcp-stdio text-only", options.deadline, options.signal);
  const controller = new AbortController();
  const server = startRaw(command, orStop(controller.signal, options.signal));
  try {
    await checkTextOnly(checks, stdioChannel(server));
  } finally {
    controller.abort();
  }
  return checks;
}
