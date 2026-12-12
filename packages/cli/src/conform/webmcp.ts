import { REFERENCE, targetCatalog, visitObjects } from "@acid-cat/spec-ts";
import { Schema, SchemaRepresentation } from "effect";
import type { JsonSchema } from "effect";

import { isArrayOf, isObject, isRecordOf, isStringArray, memberOf, parseJson } from "../json.ts";
import type { JsonObject } from "../json.ts";
import { abortable, Checks, expect, expectEqual, expectToolHints, fixture, isOutcome, negativeReport, sorted, startsOf, until } from "./check.ts";
import { callFailureKind, outcomeName, recordCall, Sessions } from "./lifecycle.ts";
import type { Session } from "./lifecycle.ts";
import { createNativeWebMcpClient } from "./webmcp-native-client.ts";

const RULE = "spec/surfaces/webmcp.md";

const TARGET = "app";

export interface RecordedTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: unknown;
  readonly outputSchema?: unknown;
  readonly annotations?: unknown;
}

export interface HostTool extends RecordedTool {
  execute(input: unknown, options: { readonly signal: AbortSignal }): Promise<unknown>;
}

export type ToolCall =
  | { readonly resolved: unknown }
  | { readonly rejected: { readonly name: string; readonly message: string } }
  | { readonly missing: true };

export interface TestHost {
  readonly modelContext: {
    registerTool(tool: HostTool, options: { readonly signal: AbortSignal }): unknown;
  };
  tools(): RecordedTool[];
  call(name: string, input: unknown, id?: string): Promise<ToolCall>;
  cancel(id: string): void;
  returnValueUsed(): boolean;
}

export function createTestHost(): TestHost {
  const registered = new Map<string, { readonly tool: HostTool; readonly inputSchema: object; readonly outputSchema?: object }>();
  const calls = new Map<string, AbortController>();
  let used = false;
  const stringifyJson = (value: unknown): string | undefined => {
    try {
      return JSON.stringify(value);
    } catch {
      return undefined;
    }
  };
  const serializeSchema = (schema: unknown, label: string): object => {
    const text = stringifyJson(schema);
    if (text === undefined) throw new TypeError(`The ${label} must serialize to JSON.`);
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new TypeError(`The ${label} must serialize as a JSON object.`);
    }
    return parsed;
  };
  return {
    modelContext: {
      registerTool(tool, options) {
        const entry = {
          tool,
          inputSchema: serializeSchema(tool.inputSchema, "inputSchema"),
          ...(tool.outputSchema === undefined ? {} : { outputSchema: serializeSchema(tool.outputSchema, "outputSchema") }),
        };
        registered.set(tool.name, entry);
        options.signal.addEventListener("abort", () => {
          if (registered.get(tool.name)?.tool === tool) registered.delete(tool.name);
        });
        return {
          unregister() {
            used = true;
          },
        };
      },
    },
    tools: () =>
      [...registered.values()].map(({ tool, inputSchema, outputSchema }) => ({
        name: tool.name,
        description: tool.description,
        inputSchema,
        ...(outputSchema === undefined ? {} : { outputSchema }),
        ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
      })),
    call(name, input, id) {
      const tool = registered.get(name)?.tool;
      if (tool === undefined) return Promise.resolve({ missing: true });
      const controller = new AbortController();
      if (id !== undefined) calls.set(id, controller);
      return new Promise<ToolCall>((resolve) => {
        let settled = false;
        const finish = (result: ToolCall) => {
          if (settled) return;
          settled = true;
          if (id !== undefined) calls.delete(id);
          resolve(result);
        };
        const operationError = (message: string) => finish({ rejected: { name: "OperationError", message } });
        controller.signal.addEventListener(
          "abort",
          () => {
            const reason: unknown = controller.signal.reason;
            const message = reason instanceof Error ? reason.message : "The call was aborted.";
            finish({ rejected: { name: "AbortError", message } });
          },
          { once: true },
        );
        let execution: Promise<unknown>;
        try {
          execution = Promise.resolve(tool.execute(input, { signal: controller.signal }));
        } catch {
          operationError("The tool rejected.");
          return;
        }
        void execution.then(
          (value) => {
            const serialized = stringifyJson(value);
            if (serialized === undefined) {
              operationError("The tool returned a value that is not JSON.");
              return;
            }
            const resolved: unknown = JSON.parse(serialized);
            finish({ resolved });
          },
          () => {
            operationError("The tool rejected.");
          },
        );
      });
    },
    cancel(id) {
      calls.get(id)?.abort();
    },
    returnValueUsed: () => used,
  };
}

export interface WebMcpDriver {
  readonly requireOutputSchema: boolean;
  readonly requireWriteHints: boolean;
  tools(signal: AbortSignal): Promise<RecordedTool[]>;
  call(name: string, input: unknown, options?: { readonly signal?: AbortSignal; readonly cancel?: AbortSignal }): Promise<ToolCall>;
  returnValueUsed(signal: AbortSignal): Promise<boolean>;
  close(): Promise<void>;
}

function toolsOf(value: unknown): RecordedTool[] {
  const isTool = (tool: unknown): tool is JsonObject & { readonly name: string; readonly description: string } =>
    isObject(tool) && typeof tool.name === "string" && typeof tool.description === "string";
  if (!isArrayOf(value, isTool)) throw new Error(`the host must give a list of tools, got ${JSON.stringify(value)}`);
  return value.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    ...("outputSchema" in tool ? { outputSchema: tool.outputSchema } : {}),
    ...("annotations" in tool ? { annotations: tool.annotations } : {}),
  }));
}

function toolCallOf(value: unknown): ToolCall {
  if (isObject(value)) {
    if (value.missing === true) return { missing: true };
    if ("resolved" in value) return { resolved: value.resolved };
    const rejected = value.rejected;
    if (isObject(rejected) && typeof rejected.name === "string" && typeof rejected.message === "string") {
      return { rejected: { name: rejected.name, message: rejected.message } };
    }
  }
  throw new Error(`the host must give a tool call, got ${JSON.stringify(value)}`);
}

interface HostAccess {
  tools(): Promise<RecordedTool[]>;
  call(name: string, input: unknown, id: string): Promise<ToolCall>;
  cancel(id: string): Promise<void>;
  returnValueUsed(): Promise<boolean>;
  close(): Promise<void>;
}

let lastCall = 0;

function driverOf(
  host: HostAccess,
  options: { readonly requireOutputSchema: boolean; readonly requireWriteHints: boolean },
): WebMcpDriver {
  return {
    requireOutputSchema: options.requireOutputSchema,
    requireWriteHints: options.requireWriteHints,
    tools: (signal) => abortable(host.tools(), signal),
    call: (name, input, { signal, cancel } = {}) => {
      const id = String(++lastCall);
      const stop = () => void host.cancel(id).catch(() => undefined);
      signal?.addEventListener("abort", stop, { once: true });
      cancel?.addEventListener("abort", stop, { once: true });
      const call = host.call(name, input, id).finally(() => {
        signal?.removeEventListener("abort", stop);
        cancel?.removeEventListener("abort", stop);
      });
      return signal === undefined ? call : abortable(call, signal);
    },
    returnValueUsed: (signal) => abortable(host.returnValueUsed(), signal),
    close: () => host.close(),
  };
}

function webMcpOutcome(call: ToolCall): string | undefined {
  if ("missing" in call) return "unknown-capability";
  if ("rejected" in call) return call.rejected.name === "AbortError" ? "cancelled" : "internal";
  if (isOutcome(call.resolved)) return outcomeName(call.resolved);
  return callFailureKind(memberOf(call.resolved, "kind"));
}

export function recordedDriver(driver: WebMcpDriver, session: Session): WebMcpDriver {
  return {
    requireOutputSchema: driver.requireOutputSchema,
    requireWriteHints: driver.requireWriteHints,
    tools: (signal) => driver.tools(signal),
    call: (name, input, options = {}) => {
      const cancel = options.cancel === undefined || options.signal === undefined ? (options.cancel ?? options.signal) : AbortSignal.any([options.cancel, options.signal]);
      return recordCall(session, name, cancel, () => driver.call(name, input, options), webMcpOutcome);
    },
    returnValueUsed: (signal) => driver.returnValueUsed(signal),
    close: async () => {
      await driver.close();
      session.closes();
    },
  };
}

/**
 * Install the implementation on a host in the same process. Return a function that removes it, or nothing. The
 * implementation serves the `app` target of the fixture, with its switch on.
 */
export type WebMcpInstall = (
  modelContext: TestHost["modelContext"],
) => void | (() => void | Promise<void>) | Promise<void | (() => void | Promise<void>)>;

export async function processDriver(install: WebMcpInstall): Promise<WebMcpDriver> {
  const host = createTestHost();
  const remove = await install(host.modelContext);
  const copy = (value: unknown): unknown => parseJson(JSON.stringify(value));
  return driverOf(
    {
      tools: async () => toolsOf(copy(host.tools())),
      call: async (name, input, id) => toolCallOf(copy(await host.call(name, input, id))),
      cancel: async (id) => host.cancel(id),
      returnValueUsed: async () => host.returnValueUsed(),
      close: async () => {
        if (typeof remove === "function") await remove();
      },
    },
    { requireOutputSchema: true, requireWriteHints: true },
  );
}

export async function browserDriver(url: string): Promise<WebMcpDriver> {
  let playwright: typeof import("playwright");
  try {
    playwright = await import("playwright");
  } catch {
    throw new Error(
      "acid-cat conform --webmcp needs Playwright and Chromium: `pnpm add -D playwright`, then `pnpm exec playwright install chromium`.",
    );
  }
  const browser = await playwright.chromium.launch({ args: ["--enable-features=WebMCP"] });
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(`window.__acidCatConform = (${createNativeWebMcpClient.toString()})();`);
  await page.goto(url);
  const host = (method: string, ...args: unknown[]) =>
    page.evaluate<unknown>(`window.__acidCatConform.${method}(${args.map((arg) => JSON.stringify(arg) ?? "undefined").join(", ")})`);
  return driverOf(
    {
      tools: async () => {
        if (errors.length > 0) throw new Error(`The page has errors: ${errors.join("; ")}`);
        return toolsOf(await host("tools"));
      },
      call: async (name, input, id) => toolCallOf(await host("call", name, input, id)),
      cancel: async (id) => {
        await host("cancel", id);
      },
      returnValueUsed: async () => false,
      close: () => browser.close(),
    },
    { requireOutputSchema: false, requireWriteHints: false },
  );
}

function isBundled(schema: JsonObject): boolean {
  const types = isObject(schema.$defs) ? schema.$defs : {};
  let bundled = true;
  visitObjects(schema, (node) => {
    if (typeof node.$ref !== "string") return;
    const name = REFERENCE.exec(node.$ref)?.[1];
    if (name === undefined || !Object.hasOwn(types, name)) bundled = false;
  });
  return bundled;
}

const requiredOf = (schema: JsonObject): readonly string[] => (isStringArray(schema.required) ? schema.required : []);

function expectSameInputShape(tool: string, schema: JsonObject, input: JsonObject): void {
  expectEqual(schema.type, "object", `type of the input schema of ${tool}`);
  expectEqual(sorted(Object.keys(schema.properties ?? {})), sorted(Object.keys(input.properties ?? {})), `properties of ${tool}`);
  expectEqual(sorted(requiredOf(schema)), sorted(requiredOf(input)), `required properties of ${tool}`);
}

const names = async (driver: WebMcpDriver, signal: AbortSignal) => sorted((await driver.tools(signal)).map((tool) => tool.name));

async function heldKeys(driver: WebMcpDriver, signal: AbortSignal): Promise<readonly string[]> {
  const call = await driver.call("fixture.held", {}, { signal });
  expect("resolved" in call, `fixture.held gave ${JSON.stringify(call)}`);
  const keys = memberOf(memberOf(call.resolved, "value"), "keys");
  expect(isStringArray(keys), `fixture.held gave ${JSON.stringify(call)}, with no list of keys`);
  return keys;
}

function outputValidator(tool: RecordedTool): (value: unknown) => boolean {
  const schema = tool.outputSchema;
  expect(isObject(schema), `the output schema of ${tool.name} must be an object`);
  expect(isBundled(schema), `the output schema of ${tool.name} must be bundled`);
  const { $defs, ...root } = schema;
  expect($defs === undefined || isRecordOf($defs, isObject), `the $defs of the output schema of ${tool.name} must be an object of schemas`);
  const definitions: JsonSchema.Definitions = $defs === undefined ? {} : $defs;
  const representation = SchemaRepresentation.fromJsonSchemaDocument({ dialect: "draft-2020-12", schema: root, definitions }, { patterns: "apply" });
  return Schema.is(Schema.toType(representation));
}

export async function checkWebMcp(rawDriver: WebMcpDriver, options: { readonly deadline: number; readonly signal?: AbortSignal | undefined }): Promise<Checks> {
  const checks = new Checks("webmcp", options.deadline, options.signal);
  const sessions = new Sessions();
  const session = sessions.open("the WebMCP host");
  const driver = recordedDriver(rawDriver, session);
  const { capabilities } = targetCatalog(fixture, TARGET);
  const expected = sorted(Object.keys(capabilities));
  const validators = new Map<string, ((value: unknown) => boolean) | undefined>();
  const validatorForTool = (tool: RecordedTool): ((value: unknown) => boolean) | undefined => {
    if (!driver.requireOutputSchema && !("outputSchema" in tool)) {
      validators.set(tool.name, undefined);
      return undefined;
    }
    const validate = outputValidator(tool);
    validators.set(tool.name, validate);
    return validate;
  };
  const validatorFor = async (name: string, signal: AbortSignal): Promise<((value: unknown) => boolean) | undefined> => {
    if (validators.has(name)) return validators.get(name);
    const tool = (await driver.tools(signal)).find((each) => each.name === name);
    expect(tool !== undefined, `the host has no tool ${name}`);
    return validatorForTool(tool);
  };
  const checkOutcomeSchema = async (name: string, resolved: unknown, label: string, signal: AbortSignal): Promise<void> => {
    const validate = await validatorFor(name, signal);
    if (validate !== undefined) {
      expect(validate(resolved), `${label} of ${name} must agree with its outputSchema: ${JSON.stringify(resolved)}`);
    }
  };

  await checks.run("each available capability of the target is a tool", `${RULE}#tools`, async (signal) => {
    await until(`the tools are ${expected.join(", ")}`, () => names(driver, signal), (tools) => JSON.stringify(tools) === JSON.stringify(expected), signal);
  });
  await checks.run("a tool has the description and the bundled input schema of its capability", `${RULE}#tools`, async (signal) => {
    for (const tool of await driver.tools(signal)) {
      expectEqual(tool.description, capabilities[tool.name]?.description, `description of ${tool.name}`);
      const schema = tool.inputSchema;
      expect(isObject(schema), `the input schema of ${tool.name} must be an object`);
      expectSameInputShape(tool.name, schema, capabilities[tool.name]?.input ?? {});
      expect(isBundled(schema), `the input schema of ${tool.name} must be bundled`);
    }
  });
  await checks.run("tools have their hints", `${RULE}#tools`, async (signal) => {
    const tools = await driver.tools(signal);
    for (const tool of tools) {
      expect(tool.annotations === undefined || isObject(tool.annotations), `annotations of ${tool.name} must be an object`);
    }
    expectToolHints(
      tools.map((tool) => ({ name: tool.name, annotations: isObject(tool.annotations) ? tool.annotations : undefined })),
      TARGET,
      { requireWriteHints: driver.requireWriteHints },
    );
  });
  await checks.run("a tool has a bundled output schema for its outcome envelope", `${RULE}#tools`, async (signal) => {
    for (const tool of await driver.tools(signal)) {
      const validate = validatorForTool(tool);
      if (validate === undefined) continue;
      expect(!validate({ kind: "not-a-kind", message: "bad" }), `the output schema of ${tool.name} must reject an unknown call failure kind`);
      const capability = capabilities[tool.name];
      const hasFailures = capability?.failures !== undefined && Object.keys(capability.failures).length > 0;
      if (!hasFailures) {
        expect(!validate({ ok: false, error: { _tag: "Nope" } }), `the output schema of ${tool.name} must reject a failure when the capability declares none`);
      }
      if (capability?.output === undefined) {
        expect(validate({ ok: true, value: null }), `the output schema of ${tool.name} must accept a null value outcome`);
        expect(!validate(null), `the output schema of ${tool.name} must reject a bare null value`);
      }
      if (tool.name === "fixture.echo") {
        expect(!validate({ text: "hello" }), "the output schema of fixture.echo must reject a raw output without the outcome envelope");
        expect(!validate({ ok: true, value: { text: 1 } }), "the output schema of fixture.echo must reject an output that disagrees with its schema");
      }
      if (tool.name === "fixture.refuse") {
        expect(!validate({ ok: false, error: { _tag: "Other" } }), "the output schema of fixture.refuse must reject an undeclared failure");
      }
    }
  });
  await checks.run("a value resolves as a result", `${RULE}#tools`, async (signal) => {
    const call = await driver.call("fixture.echo", { text: "hello" }, { signal });
    expectEqual(call, { resolved: { ok: true, value: { text: "hello" } } }, "outcome");
    if ("resolved" in call) await checkOutcomeSchema("fixture.echo", call.resolved, "the value outcome", signal);
    const check = await driver.call("fixture.check", { path: "bad" }, { signal });
    expectEqual(check, { resolved: { ok: true, value: negativeReport, verdict: "negative" } }, "negative report");
    if ("resolved" in check) await checkOutcomeSchema("fixture.check", check.resolved, "the negative report", signal);
  });
  await checks.run("a failure resolves as a result", `${RULE}#tools`, async (signal) => {
    const call = await driver.call("fixture.refuse", {}, { signal });
    expect("resolved" in call, `the call must resolve, got ${JSON.stringify(call)}`);
    expectEqual(memberOf(memberOf(call.resolved, "error"), "_tag"), "Refused", "_tag");
    await checkOutcomeSchema("fixture.refuse", call.resolved, "the failure outcome", signal);
  });
  for (const [name, capability, input, kind, retryAfterSeconds] of [
    ["a defect resolves with the call failure internal", "fixture.crash", {}, "internal", undefined],
    ["invalid input resolves with the call failure invalid-input", "fixture.echo", { text: 1 }, "invalid-input", undefined],
    ["per-capability unauthenticated resolves with the call failure unauthenticated", "fixture.guard", { kind: "unauthenticated" }, "unauthenticated", undefined],
    ["per-capability forbidden resolves with the call failure forbidden", "fixture.guard", { kind: "forbidden" }, "forbidden", undefined],
    ["per-capability rate-limited resolves with the call failure rate-limited and retryAfterSeconds", "fixture.guard", { kind: "rate-limited", retryAfterSeconds: 42 }, "rate-limited", 42],
  ] as const) {
    await checks.run(name, `${RULE}#tools`, async (signal) => {
      const call = await driver.call(capability, input, { signal });
      expect("resolved" in call, `the call must resolve, got ${JSON.stringify(call)}`);
      expectEqual(memberOf(call.resolved, "kind"), kind, "kind");
      const message = memberOf(call.resolved, "message");
      expect(typeof message === "string" && message.length > 0, `expected a non-empty message, got ${JSON.stringify(call.resolved)}`);
      expect(!("ok" in (isObject(call.resolved) ? call.resolved : {})), `a call failure must not have ok, got ${JSON.stringify(call.resolved)}`);
      if (retryAfterSeconds !== undefined) expectEqual(memberOf(call.resolved, "retryAfterSeconds"), retryAfterSeconds, "retryAfterSeconds");
      await checkOutcomeSchema(capability, call.resolved, "the call failure", signal);
    });
  }
  await checks.run("input is validated before a capability starts", "spec/invocation.md#call-failures", async (signal) => {
    const readStarts = async () => {
      const call = await driver.call("fixture.starts", {}, { signal });
      expect("resolved" in call, `fixture.starts gave ${JSON.stringify(call)}`);
      return startsOf(memberOf(call.resolved, "value"));
    };
    const before = await readStarts();
    const invalid = await driver.call("fixture.echo", { text: 0 }, { signal });
    expect("resolved" in invalid, `invalid input must resolve with invalid-input, got ${JSON.stringify(invalid)}`);
    expectEqual(memberOf(invalid.resolved, "kind"), "invalid-input", "kind");
    expectEqual((await readStarts()).echo, before.echo, "fixture.echo start count after invalid input");
  });
  await checks.run("the signal of the host cancels a call, as an AbortError", `${RULE}#tools`, async (signal) => {
    expect((await names(rawDriver, signal)).includes("fixture.hold"), "fixture.hold must be registered");
    const cancelKey = "cancel";
    const keepKey = "keep";
    const fixtureSession = sessions.open("WebMCP held calls", { mode: "fixture" });
    const cancel = new AbortController();
    const cancelTrace = fixtureSession.startCall(`fixture.hold (${cancelKey})`);
    const keepTrace = fixtureSession.startCall(`fixture.hold (${keepKey})`);
    const cancelCall = rawDriver.call("fixture.hold", { key: cancelKey }, { signal, cancel: cancel.signal }).then((result) => {
      cancelTrace.ended(webMcpOutcome(result));
      return result;
    });
    const keepCall = rawDriver.call("fixture.hold", { key: keepKey }, { signal }).then((result) => {
      keepTrace.ended(webMcpOutcome(result));
      return result;
    });
    void cancelCall.catch(() => undefined);
    void keepCall.catch(() => undefined);
    sessions.wait(Promise.allSettled([cancelCall, keepCall]));
    const read = () => heldKeys(rawDriver, signal);
    try {
      await until(`fixture.held gives ${cancelKey} and ${keepKey}`, read, (held) => held.includes(cancelKey) && held.includes(keepKey), signal);
      cancelTrace.cancel();
      cancel.abort();
      const result = await cancelCall;
      expect("rejected" in result, `the call must reject, got ${JSON.stringify(result)}`);
      expectEqual(result.rejected.name, "AbortError", "name");
      const remaining = await until("the cancelled call stops holding", read, (held) => !held.includes(cancelKey), signal);
      expect(remaining.includes(keepKey), "a call that was not cancelled stopped holding");
      keepTrace.release();
      await rawDriver.call("fixture.release", { key: keepKey }, { signal });
      expectEqual(await keepCall, { resolved: { ok: true, value: { key: keepKey } } }, "outcome of the kept call");
    } finally {
      const cleanup = AbortSignal.timeout(options.deadline);
      for (const [trace, key] of [
        [cancelTrace, cancelKey],
        [keepTrace, keepKey],
      ] as const) {
        if (!trace.isEnded) trace.release();
        await rawDriver.call("fixture.release", { key }, { signal: cleanup }).catch(() => undefined);
      }
    }
  });
  await checks.run("a tool is removed while its capability is unavailable, and registered again after", `${RULE}#tools`, async (signal) => {
    const toggle = (present: boolean) => (tools: readonly string[]) => tools.includes("fixture.toggle") === present;
    await driver.call("fixture.switch.set", { on: false }, { signal });
    await until("fixture.toggle is removed", () => names(driver, signal), toggle(false), signal);
    expect(!(await driver.returnValueUsed(signal)), "the surface must remove tools by aborting the signal, not by using the return value of registerTool");
    await driver.call("fixture.switch.set", { on: true }, { signal });
    await until("fixture.toggle is registered again", () => names(driver, signal), toggle(true), signal);
  });

  session.closes();
  await sessions.check(checks);
  return checks;
}
