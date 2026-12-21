import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { createNativeWebMcpClient, createTestHost } from "@acid-cat/toolkit";
import { Session as EffectSession, WebMcp as EffectWebMcp } from "@acid-cat/core-effect";
import { createSession, installWebMcp } from "@acid-cat/core-ts";
import { serve } from "@acid-cat/core-ts/node";
import { webMcpOutputSchema } from "@acid-cat/spec-ts";
import { Effect, Exit, Layer, Option, Scope, Stream, SubscriptionRef } from "effect";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { z } from "zod";

import { unitApp as effectUnitApp, unitLayer } from "../core-effect/unit.ts";
import { Unit, unitApp as tsUnitApp } from "../core-ts/unit.ts";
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

const Annotations = z.looseObject({ readOnlyHint: z.boolean(), destructiveHint: z.boolean().optional(), idempotentHint: z.boolean().optional() });
const Tools = z.array(
  z.object({
    name: z.string(),
    description: z.string(),
    inputSchema: z.looseObject({}),
    outputSchema: z.looseObject({}).optional(),
    annotations: Annotations,
  }),
);
const ToolCall = z.union([
  z.object({ missing: z.literal(true) }),
  z.object({ resolved: z.unknown() }),
  z.object({ rejected: z.object({ name: z.string(), message: z.string() }) }),
]);

const toolsOf = async (page: Page) =>
  Tools.parse(await page.evaluate("window.__webmcp.tools()")).sort((a, b) => a.name.localeCompare(b.name));

const call = async (page: Page, name: string, input: unknown) =>
  ToolCall.parse(await page.evaluate(`window.__webmcp.call(${JSON.stringify(name)}, ${JSON.stringify(input)})`));

const waitForTool = (page: Page, name: string, present: boolean) =>
  page.waitForFunction(
    async ([toolName, wanted]) => {
      const client: unknown = Reflect.get(window, "__webmcp");
      const tools: unknown = typeof client === "object" && client !== null ? Reflect.get(client, "tools") : undefined;
      if (typeof tools !== "function") return false;
      const listed: unknown = await Reflect.apply(tools, client, []);
      if (!Array.isArray(listed)) return false;
      return listed.some((tool: unknown) => typeof tool === "object" && tool !== null && Reflect.get(tool, "name") === toolName) === wanted;
    },
    [name, present] as const,
  );

function assertToolMetadata(
  tools: readonly {
    readonly name: string;
    readonly outputSchema?: Record<string, unknown> | undefined;
    readonly annotations: { readonly readOnlyHint: boolean; readonly destructiveHint?: boolean | undefined; readonly idempotentHint?: boolean | undefined };
  }[],
  requireAll: boolean,
) {
  if (requireAll) {
    assert.deepEqual(
      tools.map(({ name }) => name).sort(),
      expectedTools.map(({ name }) => name),
    );
  }
  const toolByName = (name: string) => tools.find((tool) => tool.name === name);
  assert.equal(toolByName("aircon.status.get")?.annotations.readOnlyHint, true);
  assert.equal(toolByName("aircon.readings.list")?.annotations.readOnlyHint, true);
  assert.equal(toolByName("aircon.power.set")?.annotations.readOnlyHint, false);
  assert.equal(toolByName("aircon.firmware.update")?.annotations.readOnlyHint, false);
  if (requireAll) {
    assert.deepEqual(toolByName("aircon.status.get")?.annotations, { readOnlyHint: true });
    assert.deepEqual(toolByName("aircon.readings.list")?.annotations, { readOnlyHint: true });
    assert.deepEqual(toolByName("aircon.power.set")?.annotations, {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    });
    assert.deepEqual(toolByName("aircon.firmware.update")?.annotations, { readOnlyHint: false });
  }
  for (const tool of tools) {
    if (!requireAll && tool.outputSchema === undefined) continue;
    const capability = catalog.capabilities[tool.name];
    assert.ok(capability !== undefined);
    assert.deepEqual(tool.outputSchema, webMcpOutputSchema(capability, catalog.$defs ?? {}));
  }
  const statusOutput = toolByName("aircon.status.get")?.outputSchema;
  if (requireAll || statusOutput !== undefined) {
    assert.deepEqual(Object.keys(z.record(z.string(), z.unknown()).parse(statusOutput?.$defs)).sort(), ["FanSpeed", "Mode", "Offline", "Status"]);
    assert.equal(z.array(z.unknown()).parse(toolByName("aircon.readings.list")?.outputSchema?.oneOf).length, 2);
    assert.equal(z.array(z.unknown()).parse(toolByName("aircon.firmware.update")?.outputSchema?.oneOf).length, 3);
  }
}

let webMcpBrowser: Browser;
let plainBrowser: Browser;
before(async () => {
  [webMcpBrowser, plainBrowser] = await Promise.all([chromium.launch({ args: ["--enable-features=WebMCP"] }), chromium.launch()]);
});
after(async () => {
  await Promise.all([webMcpBrowser.close(), plainBrowser.close()]);
});

for (const core of ["core-ts", "core-effect"]) {
  test(`the page of ${core} gives a browser agent one WebMCP tool for each available capability of the app target`, async () => {
    const handler = await pageHandler(new URL(`../${core}/page.ts`, import.meta.url));
    await using served = await serve({ "/": handler }, { port: 0 });
    const page = await webMcpBrowser.newPage();
    try {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.addInitScript(`window.__webmcp = (${createNativeWebMcpClient.toString()})();`);
      await page.goto(`${served.url}/`);

      await page.locator("#webmcp-phase", { hasText: "ready" }).waitFor();
      assert.equal(await page.locator("#core").textContent(), `@acid-cat/${core}`);
      assert.equal(await page.locator("#status-power").textContent(), "off");

      const tools = await toolsOf(page);
      assert.deepEqual(
        tools.map(({ name, description }) => ({ name, description })),
        expectedTools,
      );
      assert.deepEqual(tools.find((tool) => tool.name === "aircon.mode.set")?.inputSchema.$defs, {
        Mode: { enum: ["cool", "heat", "dry", "fan", "auto"] },
      });
      assertToolMetadata(tools, false);

      assert.deepEqual(await call(page, "aircon.power.set", { on: true }), { resolved: { ok: true, value: null } });
      assert.deepEqual(await call(page, "aircon.temperature.check", { celsius: 40 }), { resolved: { ok: true, value: { celsius: 40, passed: false }, verdict: "negative" } });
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

test("both cores register the bundled outputSchema and hint annotations of every aircon app tool", async () => {
  const tsHost = createTestHost();
  await using tsSession = createSession(tsUnitApp, { target: "app", context: { unit: new Unit() } });
  const tsInstalled = installWebMcp(tsSession, { host: tsHost.modelContext });
  assert.ok(tsInstalled !== undefined);
  if (tsInstalled.status.getSnapshot().phase !== "ready") {
    await new Promise<void>((resolve) => {
      const subscription = tsInstalled.status.subscribe((status) => {
        if (status.phase !== "ready") return;
        subscription.unsubscribe();
        resolve();
      });
    });
  }
  assertToolMetadata(Tools.parse(tsHost.tools()), true);
  await tsInstalled.dispose();

  const effectHost = createTestHost();
  const scope = Effect.runSync(Scope.make());
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const session = yield* EffectSession.make(effectUnitApp, { target: "app" });
        const installed = Option.getOrThrow(yield* EffectWebMcp.install(session, { host: effectHost.modelContext }));
        if ((yield* SubscriptionRef.get(installed.status)).phase !== "ready") {
          yield* SubscriptionRef.changes(installed.status).pipe(
            Stream.filter((status) => status.phase === "ready"),
            Stream.take(1),
            Stream.runDrain,
          );
        }
      }).pipe(Scope.provide(scope), Effect.provide(Layer.fresh(unitLayer))),
    );
    assertToolMetadata(Tools.parse(effectHost.tools()), true);
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});

for (const core of ["core-ts", "core-effect"]) {
  test(`the page of ${core} works, and tells it, when the browser has no WebMCP host`, async () => {
    const handler = await pageHandler(new URL(`../${core}/page.ts`, import.meta.url));
    await using served = await serve({ "/": handler }, { port: 0 });
    const page = await plainBrowser.newPage();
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
