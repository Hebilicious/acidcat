#!/usr/bin/env node
import { writeFileSync } from "node:fs";

import { cliMain, mcpStdioMain, memoryAttachmentStore } from "../../core-ts/src/index.ts";
import { fileMarker } from "../../core-ts/test/file-marker.ts";
import { fixture } from "../../core-ts/test/fixture-skills.ts";
import { isObject } from "../src/json.ts";
import { faultOptions, isFault } from "./broken-fixture.ts";

const [mode, fault, ...rest] = process.argv.slice(2);
if (fault === undefined || !isFault(fault)) throw new Error(`Unknown fault: ${fault ?? "(none)"}`);

function cliArguments(args: readonly string[]): readonly string[] {
  if (fault === "optional-required-repeated-flag" && args.length === 2 && args[0] === "fixture" && args[1] === "repeat") {
    return ["fixture", "repeat", "--items", "[]"];
  }
  if (fault === "run-before-validate" && args.length === 3 && ((args[0] === "call" && args[1] === "fixture.hold") || (args[0] === "watch" && args[1] === "fixture.watch"))) {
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
} else if (mode === "mcp-stdio") {
  mcpStdioMain(fixture, { name: "fixture", version: "0.0.0", attachments: { store: memoryAttachmentStore() }, ...faultOptions(fault) });
} else {
  throw new Error(`Unknown mode: ${mode ?? "(none)"}`);
}
