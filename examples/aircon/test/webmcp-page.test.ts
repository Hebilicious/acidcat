import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { createTestHost } from "@acid-cat/cli";
import { serve } from "@acid-cat/core-ts/node";
import { webMcpOutputSchema } from "@acid-cat/spec-ts";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { z } from "zod";

import { pageHandler } from "../web/page.ts";
import { writtenText } from "./catalog-file.ts";
import { READINGS } from "./server.ts";

const catalog = z
  .object({
    $defs: z.record(z.string(), z.looseObject({})).optional(),
    capabilities: z.record(
      z.string(),
      z.object({
        description: z.string(),
        audience: z.array(z.string()),
        output: z.looseObject({}).optional(),
        failures: z.record(z.string(), z.looseObject({})).optional(),
      }),
    ),
  })
  .parse(JSON.parse(writtenText));

const expectedTools = Object.entries(catalog.capabilities)
  .filter(([, capability]) => capability.audience.includes("app"))
  .map(([name, capability]) => ({ name, description: capability.description }))
  .sort((a, b) => a.name.localeCompare(b.name));

const testHost = `
  window.__testHost = (${createTestHost.toString()})();
  Object.defineProperty(document, "modelContext", { value: window.__testHost.modelContext, configurable: true });
`;

const Annotations = z.strictObject({ readOnlyHint: z.boolean(), destructiveHint: z.boolean().optional(), idempotentHint: z.boolean().optional() });
const Tools = z.array(z.object({ name: z.string(), description: z.string(), inputSchema: z.looseObject({}), outputSchema: z.looseObject({}), annotations: Annotations }));
const ToolCall = z.union([
  z.object({ missing: z.literal(true) }),
  z.object({ resolved: z.unknown() }),
  z.object({ rejected: z.object({ name: z.string(), message: z.string() }) }),
]);

const toolsOf = async (page: Page) =>
  Tools.parse(await page.evaluate("window.__testHost.tools()")).sort((a, b) => a.name.localeCompare(b.name));

const call = async (page: Page, name: string, input: unknown) =>
  ToolCall.parse(await page.evaluate(`window.__testHost.call(${JSON.stringify(name)}, ${JSON.stringify(input)})`));

const waitForTool = (page: Page, name: string, present: boolean) =>
  page.waitForFunction(([tool, wanted]) => {
    const host: unknown = Reflect.get(window, "__testHost");
    const tools: unknown = typeof host === "object" && host !== null ? Reflect.get(host, "tools") : undefined;
    const names = typeof tools === "function" ? JSON.stringify(Reflect.apply(tools, host, [])) : "";
    return names.includes(`"name":"${String(tool)}"`) === wanted;
  }, [name, present] as const);

let browser: Browser;
before(async () => {
  browser = await chromium.launch();
});
after(() => browser.close());

for (const core of ["core-ts", "core-effect"]) {
  test(`the page of ${core} gives a browser agent one WebMCP tool for each available capability of the app target`, async () => {
    const handler = await pageHandler(new URL(`../${core}/page.ts`, import.meta.url));
    await using served = await serve({ "/": handler }, { port: 0 });
    const page = await browser.newPage();
    try {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(testHost);
      await page.goto(`${served.url}/`);

      await page.locator("#webmcp-phase", { hasText: "ready" }).waitFor();
      assert.equal(await page.locator("#core").textContent(), `@acid-cat/${core}`);
      assert.equal(await page.locator("#status-power").textContent(), "off");

      const tools = await toolsOf(page);
      assert.deepEqual(
        tools.map(({ name, description }) => ({ name, description })),
        expectedTools,
      );
      const toolByName = (name: string) => tools.find((tool) => tool.name === name);
      assert.deepEqual(toolByName("aircon.mode.set")?.inputSchema.$defs, {
        Mode: { enum: ["cool", "heat", "dry", "fan", "auto"] },
      });
      assert.deepEqual(toolByName("aircon.status.get")?.annotations, { readOnlyHint: true });
      assert.deepEqual(toolByName("aircon.readings.list")?.annotations, { readOnlyHint: true });
      assert.deepEqual(toolByName("aircon.power.set")?.annotations, {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
      });
      assert.deepEqual(toolByName("aircon.firmware.update")?.annotations, { readOnlyHint: false });
      for (const tool of tools) {
        const capability = catalog.capabilities[tool.name];
        assert.ok(capability !== undefined);
        assert.deepEqual(tool.outputSchema, webMcpOutputSchema(capability, catalog.$defs ?? {}));
      }
      assert.deepEqual(Object.keys(z.record(z.string(), z.unknown()).parse(toolByName("aircon.status.get")?.outputSchema.$defs)).sort(), ["FanSpeed", "Mode", "Offline", "Status"]);
      assert.equal(z.array(z.unknown()).parse(toolByName("aircon.readings.list")?.outputSchema.oneOf).length, 2);
      assert.equal(z.array(z.unknown()).parse(toolByName("aircon.firmware.update")?.outputSchema.oneOf).length, 3);

      assert.deepEqual(await call(page, "aircon.power.set", { on: true }), { resolved: { ok: true, value: null } });
      assert.deepEqual(await call(page, "aircon.temperature.set", { celsius: 24 }), { resolved: { ok: true, value: null } });
      await page.locator("#status-power", { hasText: "on" }).waitFor();
      await page.locator("#status-target", { hasText: "24 °C" }).waitFor();
      assert.deepEqual(await call(page, "aircon.status.get", {}), {
        resolved: { ok: true, value: { power: true, mode: "cool", fan: "auto", targetCelsius: 24, roomCelsius: 25 } },
      });
      assert.deepEqual(await call(page, "aircon.readings.list", { limit: 2 }), { resolved: { ok: true, value: { items: READINGS.slice(0, 2), nextCursor: "2" } } });
      const where = [{ field: "mode", op: "=", values: ["heat"] }];
      assert.deepEqual(await call(page, "aircon.readings.list", { where }), { resolved: { ok: true, value: { items: READINGS.filter(({ mode }) => mode === "heat"), nextCursor: null } } });
      const alerts = [{ field: "alerts", op: "=", values: ["filter"] }];
      assert.deepEqual(await call(page, "aircon.readings.list", { where: alerts }), {
        resolved: { ok: true, value: { items: READINGS.filter(({ alerts: list }) => list.includes("filter")), nextCursor: null } },
      });
      const note = [{ field: "note", op: "=", values: ["defrost"] }];
      assert.deepEqual(await call(page, "aircon.readings.list", { where: note }), {
        resolved: { ok: true, value: { items: READINGS.filter(({ note: text }) => text === "defrost"), nextCursor: null } },
      });

      assert.deepEqual(await call(page, "aircon.firmware.update", {}), { resolved: { ok: false, error: { _tag: "UpToDate", version: "1.0.0" } } });
      const invalid = await call(page, "aircon.temperature.set", { celsius: 40 });
      assert.ok("resolved" in invalid, `a temperature outside 16 to 31 resolves as a call failure, got ${JSON.stringify(invalid)}`);
      z.object({ kind: z.literal("invalid-input"), message: z.string().min(1) }).strict().parse(invalid.resolved);

      await page.locator("#fan").selectOption("high");
      await page.locator("#status-fan", { hasText: "high" }).waitFor();
      await page.locator("#result", { hasText: "Done." }).waitFor();

      await page.locator("#online").uncheck();
      await waitForTool(page, "aircon.firmware.update", false);
      await page.locator('#tools li[data-id="aircon.firmware.update"][data-available="false"]').waitFor();
      await page.locator("#webmcp-phase", { hasText: "ready" }).waitFor();
      assert.deepEqual(
        (await toolsOf(page)).map((tool) => tool.name),
        expectedTools.map((tool) => tool.name).filter((name) => name !== "aircon.firmware.update"),
      );
      assert.deepEqual(await call(page, "aircon.firmware.update", {}), { missing: true });
      assert.deepEqual(await call(page, "aircon.power.set", { on: false }), { resolved: { ok: false, error: { _tag: "Offline" } } });
      await page.locator("#online").check();
      await waitForTool(page, "aircon.firmware.update", true);
      await page.locator('#tools li[data-id="aircon.firmware.update"][data-available="true"]').waitFor();

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
}

for (const core of ["core-ts", "core-effect"]) {
  test(`the page of ${core} works, and tells it, when the browser has no WebMCP host`, async () => {
    const handler = await pageHandler(new URL(`../${core}/page.ts`, import.meta.url));
    await using served = await serve({ "/": handler }, { port: 0 });
    const page = await browser.newPage();
    try {
      await page.goto(`${served.url}/`);
      await page.locator("#webmcp-phase", { hasText: "no host" }).waitFor();
      await page.locator("#power").click();
      await page.locator("#status-power", { hasText: "on" }).waitFor();
    } finally {
      await page.close();
    }
  });
}
