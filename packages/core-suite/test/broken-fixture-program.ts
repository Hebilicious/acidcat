#!/usr/bin/env node
import { writeFileSync } from "node:fs";

import { isObject } from "@acid-cat/toolkit/conform-primitives";

import { cliMain, httpClient, mcpStdioMain, memoryAttachmentStore, runCli } from "../../core-ts/src/index.ts";
import { fileMarker } from "../../core-ts/test/file-marker.ts";
import { forwardedFixture, HoldsThatIgnoreCancellation, options, WatchersThatIgnoreCancellation } from "../../core-ts/test/fixture.ts";
import { fixture } from "../../core-ts/test/fixture-skills.ts";
import { runLanguageAdapter } from "../../core-ts/test/language-adapter.ts";
import { faultOptions, isFault } from "./broken-fixture.ts";

const [mode, fault, ...rest] = process.argv.slice(2);
if (fault === undefined || !isFault(fault)) throw new Error(`Unknown fault: ${fault ?? "(none)"}`);

function cliArguments(args: readonly string[]): readonly string[] {
  if (fault === "optional-required-repeated-flag" && args.length === 2 && args[0] === "fixture" && args[1] === "repeat") {
    return ["fixture", "repeat", "--items", "[]"];
  }
  if (fault === "run-before-validate" && args.length === 3 && ((args[0] === "callCapability" && args[1] === "fixture.hold") || (args[0] === "watchEvent" && args[1] === "fixture.watch"))) {
    try {
      const parsed: unknown = JSON.parse(args[2] ?? "");
      if (isObject(parsed) && typeof parsed.key !== "string" && typeof parsed.marker === "string") {
        writeFileSync(parsed.marker, "");
      }
    } catch {}
  }
  return args;
}

if (mode === "cli") {
  cliMain(fixture, { name: "fixture", version: "0.0.0", ...faultOptions(fault, { marker: fileMarker }) }, cliArguments(rest));
} else if (mode === "cli-forwarded") {
  const [url = "", ...args] = rest;
  const authorization = process.env["FIXTURE_AUTHORIZATION"];
  const headers = authorization !== undefined && authorization !== "" ? { Authorization: authorization } : undefined;
  const start = async () => {
    if (fault === "forwarded-bad-cursor-sends-request" && args.includes("--cursor")) {
      await fetch(url).catch(() => undefined);
    }
    cliMain(forwardedFixture(httpClient(url, headers === undefined ? undefined : { headers })), { name: "fixture", version: "0.0.0", ...options() }, args);
  };
  void start();
} else if (mode === "cli-blocking") {
  const graceText = process.env["FIXTURE_INTERRUPT_GRACE_MS"];
  const interruptGraceMs = graceText !== undefined && graceText !== "" ? Number(graceText) : undefined;
  const blockingOptions = options(new HoldsThatIgnoreCancellation(fileMarker), new WatchersThatIgnoreCancellation(fileMarker, { keepAlive: true }));
  if (fault === "blocking-ignores-second-interrupt" && interruptGraceMs !== undefined) {
    const controller = new AbortController();
    let interrupted = false;
    process.on("SIGINT", () => {
      if (interrupted) return;
      interrupted = true;
      controller.abort();
      setTimeout(() => process.exit(130), 5_500).unref();
    });
    void runCli(fixture, { name: "fixture", version: "0.0.0", ...blockingOptions }, rest, {
      stdout: (line) => process.stdout.write(`${line}\n`),
      stderr: (line) => process.stderr.write(`${line}\n`),
      signal: controller.signal,
    }).then((code) => {
      process.exitCode = code;
    });
  } else {
    cliMain(fixture, {
      name: "fixture",
      version: "0.0.0",
      ...blockingOptions,
      ...(interruptGraceMs === undefined ? {} : { interruptGraceMs }),
    }, rest);
  }
} else if (mode === "mcp-stdio") {
  mcpStdioMain(fixture, { name: "fixture", version: "0.0.0", attachments: { store: memoryAttachmentStore() }, ...faultOptions(fault) });
} else if (mode === "mcp-stdio-text-only") {
  mcpStdioMain(fixture, { name: "fixture", version: "0.0.0", attachments: { store: memoryAttachmentStore() }, ...faultOptions(fault), textOnly: fault !== "text-only-keeps-schema" });
} else if (mode === "language") {
  runLanguageAdapter({
    sessionOptions: faultOptions(fault),
    ignoreBufferLimit: fault === "language-no-truncation",
    ...(fault === "language-wrong-error-name" ? { overrideErrorName: "Error" } : {}),
  });
} else {
  throw new Error(`Unknown mode: ${mode ?? "(none)"}`);
}
