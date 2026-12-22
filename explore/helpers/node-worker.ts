import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

import { Catalog, canonicalText } from "../../packages/catalog/typescript/src/index.ts";
import type { CapabilityOptions, EventOptions, Schema, TargetOptions } from "../../packages/catalog/typescript/src/index.ts";
import { check as checkCatalog } from "../../packages/toolkit/src/catalog.ts";
import { Checks } from "../../packages/toolkit/src/conform/check.ts";
import { PollLeaseTraces, Sessions } from "../../packages/toolkit/src/conform/lifecycle.ts";
import { faultOptions, isFault, startBrokenFixture } from "../../packages/core-suite/test/broken-fixture.ts";
import { httpHandler, mcpHandler, runCli } from "../../packages/core-ts/src/index.ts";
import { serve } from "../../packages/core-ts/src/node.ts";
import { serveCapnp } from "../../packages/core-ts/src/node-capnp.ts";
import { fileMarker } from "../../packages/core-ts/test/file-marker.ts";
import { fixture } from "../../packages/core-ts/test/fixture-skills.ts";
import { Holds, options as fixtureOptions, Watchers } from "../../packages/core-ts/test/fixture.ts";

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const stringOf = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const booleanOf = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined);
const schemaOf = (value: unknown): Schema | undefined => (isObject(value) ? value : undefined);

async function runCliBatch(brokenFault?: string): Promise<void> {
  if (brokenFault !== undefined && !isFault(brokenFault)) {
    throw new Error(`Unknown fault: ${brokenFault}`);
  }
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.trim() === "") continue;
    const parsed: unknown = JSON.parse(line);
    if (!isObject(parsed) || !isStringArray(parsed["args"])) {
      process.stdout.write(`${JSON.stringify({ error: "invalid request" })}\n`);
      continue;
    }
    let args: readonly string[] = parsed["args"];
    if (brokenFault === "optional-required-repeated-flag" && args.length === 2 && args[0] === "fixture" && args[1] === "repeat") {
      args = ["fixture", "repeat", "--items", "[]"];
    }
    if (
      brokenFault === "run-before-validate" &&
      args.length === 3 &&
      ((args[0] === "callCapability" && args[1] === "fixture.hold") || (args[0] === "watchEvent" && args[1] === "fixture.watch"))
    ) {
      try {
        const input: unknown = JSON.parse(args[2] ?? "");
        if (isObject(input) && typeof input["key"] !== "string" && typeof input["marker"] === "string") {
          writeFileSync(input["marker"], "");
        }
      } catch {}
    }
    const stdout: string[] = [];
    const stderr: string[] = [];
    const opts =
      brokenFault !== undefined && isFault(brokenFault)
        ? faultOptions(brokenFault, { marker: fileMarker })
        : fixtureOptions(new Holds(fileMarker), new Watchers(fileMarker));
    const code = await runCli(fixture, { name: "fixture", version: "0.0.0", ...opts }, args, {
      stdout: (text) => stdout.push(`${text}\n`),
      stderr: (text) => stderr.push(`${text}\n`),
      write: (text) => stdout.push(text),
      stdin: () => Promise.resolve(new Uint8Array()),
    });
    process.stdout.write(`${JSON.stringify({ code, stdout: stdout.join(""), stderr: stderr.join("") })}\n`);
  }
}

async function runServeTs(): Promise<void> {
  const shared = fixtureOptions();
  const mcp = mcpHandler(fixture, { name: "fixture", version: "0.0.0", allowedOrigins: [], ...shared });
  const http = httpHandler(fixture, { allowedOrigins: [], base: "/api", ...shared });
  const served = await serve({ "/mcp": mcp, "/api": http }, { port: 0 });
  const capnp = await serveCapnp(fixture, { ...shared, target: "api", mode: "direct", hostname: "127.0.0.1", port: 0 });
  process.stdout.write(`${JSON.stringify({ http: `${served.url}/api`, mcp: `${served.url}/mcp`, capnp: capnp.address })}\n`);
  await new Promise<void>((resolve) => {
    process.stdin.resume();
    process.stdin.once("end", resolve);
    process.stdin.once("close", resolve);
  });
  await capnp.close();
  await served.close();
  await mcp.close();
}

async function runServeBroken(fault: string | undefined): Promise<void> {
  if (fault === undefined || !isFault(fault)) throw new Error(`Unknown fault: ${fault ?? "(none)"}`);
  const broken = await startBrokenFixture();
  process.stdout.write(`${JSON.stringify({ http: broken.httpUrl(fault), mcp: broken.mcpUrl(fault) })}\n`);
  await new Promise<void>((resolve) => {
    process.stdin.resume();
    process.stdin.once("end", resolve);
    process.stdin.once("close", resolve);
  });
  await broken.close();
}

async function runEverystate(): Promise<void> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.trim() === "") continue;
    const parsed: unknown = JSON.parse(line);
    if (!isObject(parsed) || !Array.isArray(parsed["steps"])) {
      process.stdout.write(`${JSON.stringify({ ok: false, detail: "invalid trace request" })}\n`);
      continue;
    }
    const name = stringOf(parsed["name"]) ?? "schedule";
    if (parsed["mode"] === "poll") {
      const traces = new PollLeaseTraces();
      const trace = traces.open(name);
      for (const rawStep of parsed["steps"]) {
        if (!isObject(rawStep)) continue;
        const action = stringOf(rawStep["action"]);
        const id = stringOf(rawStep["id"]) ?? "";
        switch (action) {
          case "PollOpen":
            trace.open(id);
            break;
          case "PollFailStart":
            trace.failStart(id);
            break;
          case "PollRenew":
            trace.renew(id);
            break;
          case "SubCompletes":
            trace.subCompletes(id);
            break;
          case "SubFailsInternal":
            trace.subFailsInternal(id);
            break;
          case "PollReportsInternal":
            trace.reportsInternal(id);
            break;
          case "LeaseExpires":
            trace.expires(id, booleanOf(rawStep["cancelled"]) === true);
            break;
        }
      }
      const checks = new Checks("explore", 30_000);
      await traces.check(checks);
      const failed = checks.results.find((result) => !result.passed);
      process.stdout.write(
        `${JSON.stringify(failed === undefined ? { ok: true } : { ok: false, detail: failed.detail ?? "poll trace mismatch" })}\n`,
      );
      continue;
    }
    const mode = parsed["mode"] === "fixture" ? "fixture" : "session";
    const hidden = typeof parsed["hidden"] === "number" ? parsed["hidden"] : 0;
    const sessions = new Sessions();
    const session = sessions.open(name, { mode, hidden });
    const calls = new Map<string, ReturnType<typeof session.startCall>>();
    const watches = new Map<string, ReturnType<typeof session.watch>>();

    for (const rawStep of parsed["steps"]) {
      if (!isObject(rawStep)) continue;
      const action = stringOf(rawStep["action"]);
      const id = stringOf(rawStep["id"]) ?? "";
      const value = stringOf(rawStep["value"]);
      switch (action) {
        case "Call":
          calls.set(id, session.startCall(id));
          break;
        case "Release":
          calls.get(id)?.release();
          break;
        case "CancelCall":
          calls.get(id)?.cancel();
          break;
        case "CallEnds":
          calls.get(id)?.ended(value);
          break;
        case "Subscribe":
          watches.set(id, session.watch(id));
          break;
        case "SubscriptionStarts":
          watches.get(id)?.started();
          break;
        case "SubscriptionFails":
          watches.get(id)?.failed(value);
          break;
        case "Occurrence":
          watches.get(id)?.occurrence();
          break;
        case "SubscriptionEnds":
          if (value !== undefined) watches.get(id)?.ended(value);
          break;
        case "CancelSub":
          watches.get(id)?.cancel();
          break;
        case "StartClosing":
          session.startClosing();
          break;
        case "Close":
          session.close();
          break;
      }
    }

    const checks = new Checks("explore", 30_000);
    await sessions.check(checks);
    const failed = checks.results.find((result) => !result.passed);
    process.stdout.write(
      `${JSON.stringify(failed === undefined ? { ok: true } : { ok: false, detail: failed.detail ?? "trace mismatch" })}\n`,
    );
  }
}

function buildCatalogTs(spec: Readonly<Record<string, unknown>>): string {
  const title = stringOf(spec["title"]);
  const description = stringOf(spec["description"]);
  const catalog = new Catalog({
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
  });

  if (Array.isArray(spec["targets"])) {
    for (const rawTarget of spec["targets"]) {
      if (!isObject(rawTarget)) continue;
      const name = stringOf(rawTarget["name"]) ?? "";
      const surfaces = isStringArray(rawTarget["surfaces"]) ? rawTarget["surfaces"] : [];
      const targetDesc = stringOf(rawTarget["description"]);
      const targetOpts = schemaOf(rawTarget["options"]);
      const opts: TargetOptions = {
        surfaces,
        ...(targetDesc === undefined ? {} : { description: targetDesc }),
        ...(targetOpts === undefined ? {} : { options: targetOpts }),
      };
      catalog.target(name, opts);
    }
  }

  if (Array.isArray(spec["types"])) {
    for (const rawType of spec["types"]) {
      if (!isObject(rawType)) continue;
      const name = stringOf(rawType["name"]) ?? "";
      const schema = schemaOf(rawType["schema"]) ?? {};
      catalog.type(name, schema);
    }
  }

  if (Array.isArray(spec["capabilities"])) {
    for (const rawCap of spec["capabilities"]) {
      if (!isObject(rawCap)) continue;
      const id = stringOf(rawCap["id"]) ?? "";
      const capDesc = stringOf(rawCap["description"]) ?? "";
      const audience = isStringArray(rawCap["audience"]) ? rawCap["audience"] : [];
      const input = schemaOf(rawCap["input"]);
      const output = schemaOf(rawCap["output"]);
      const state = schemaOf(rawCap["state"]);
      const readOnly = booleanOf(rawCap["readOnly"]);
      const destructive = booleanOf(rawCap["destructive"]);
      const idempotent = booleanOf(rawCap["idempotent"]);
      let failures: Record<string, Schema> | undefined;
      if (Array.isArray(rawCap["failures"]) && rawCap["failures"].length > 0) {
        failures = {};
        for (const rawFailure of rawCap["failures"]) {
          if (!isObject(rawFailure)) continue;
          const tag = stringOf(rawFailure["tag"]) ?? "";
          const schema = schemaOf(rawFailure["schema"]) ?? {};
          failures[tag] = schema;
        }
      }
      const capOpts: CapabilityOptions = {
        description: capDesc,
        audience,
        ...(input === undefined ? {} : { input }),
        ...(output === undefined ? {} : { output }),
        ...(failures === undefined ? {} : { failures }),
        ...(readOnly === true ? { readOnly: true } : {}),
        ...(destructive === undefined ? {} : { destructive }),
        ...(idempotent === undefined ? {} : { idempotent }),
        ...(state === undefined ? {} : { state }),
      };
      catalog.capability(id, capOpts);
    }
  }

  if (Array.isArray(spec["events"])) {
    for (const rawEvent of spec["events"]) {
      if (!isObject(rawEvent)) continue;
      const id = stringOf(rawEvent["id"]) ?? "";
      const eventDesc = stringOf(rawEvent["description"]) ?? "";
      const audience = isStringArray(rawEvent["audience"]) ? rawEvent["audience"] : [];
      const input = schemaOf(rawEvent["input"]);
      const payload = schemaOf(rawEvent["payload"]);
      const eventOpts: EventOptions = {
        description: eventDesc,
        audience,
        ...(input === undefined ? {} : { input }),
        ...(payload === undefined ? {} : { payload }),
      };
      catalog.event(id, eventOpts);
    }
  }

  return catalog.render();
}

async function runCatalogTs(): Promise<void> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.trim() === "") continue;
    const parsed: unknown = JSON.parse(line);
    if (!isObject(parsed)) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: "invalid request" })}\n`);
      continue;
    }
    const op = stringOf(parsed["op"]);
    if (op === "build") {
      const spec = parsed["spec"];
      if (!isObject(spec)) {
        process.stdout.write(`${JSON.stringify({ ok: false, error: "missing spec" })}\n`);
        continue;
      }
      try {
        const rendered = buildCatalogTs(spec);
        process.stdout.write(`${JSON.stringify({ ok: true, rendered })}\n`);
      } catch (error) {
        process.stdout.write(`${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })}\n`);
      }
    } else if (op === "format") {
      const jsonText = stringOf(parsed["json"]) ?? "";
      try {
        const doc: unknown = JSON.parse(jsonText);
        process.stdout.write(`${JSON.stringify({ ok: true, rendered: canonicalText(doc) })}\n`);
      } catch (error) {
        process.stdout.write(`${JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) })}\n`);
      }
    } else if (op === "check") {
      const jsonText = stringOf(parsed["json"]) ?? "";
      try {
        const doc: unknown = JSON.parse(jsonText);
        const report = checkCatalog(doc, jsonText);
        process.stdout.write(`${JSON.stringify({ ok: report.errors.length === 0, errors: report.errors, warnings: report.warnings })}\n`);
      } catch (error) {
        process.stdout.write(`${JSON.stringify({ ok: false, errors: [error instanceof Error ? error.message : String(error)], warnings: [] })}\n`);
      }
    } else {
      process.stdout.write(`${JSON.stringify({ ok: false, error: `unknown op: ${op ?? "(none)"}` })}\n`);
    }
  }
}

const mode = process.argv[2];
switch (mode) {
  case "cli-ts":
    await runCliBatch();
    break;
  case "cli-broken":
    await runCliBatch(process.argv[3]);
    break;
  case "serve-ts":
    await runServeTs();
    break;
  case "serve-broken":
    await runServeBroken(process.argv[3]);
    break;
  case "everystate":
    await runEverystate();
    break;
  case "catalog-ts":
    await runCatalogTs();
    break;
  default:
    process.stderr.write(`Unknown mode: ${mode ?? "(none)"}\n`);
    process.exit(1);
}
