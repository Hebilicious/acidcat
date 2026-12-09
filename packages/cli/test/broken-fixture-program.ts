#!/usr/bin/env node
import { cliMain, mcpStdioMain, memoryAttachmentStore } from "../../core-ts/src/index.ts";
import { fileMarker } from "../../core-ts/test/file-marker.ts";
import { fixture } from "../../core-ts/test/fixture-skills.ts";
import { faultOptions, isFault } from "./broken-fixture.ts";

const [mode, fault, ...rest] = process.argv.slice(2);
if (fault === undefined || !isFault(fault)) throw new Error(`Unknown fault: ${fault ?? "(none)"}`);

if (mode === "cli") {
  cliMain(fixture, { name: "fixture", version: "0.0.0", ...faultOptions(fault, { marker: fileMarker }) }, rest);
} else if (mode === "mcp-stdio") {
  mcpStdioMain(fixture, { name: "fixture", version: "0.0.0", attachments: { store: memoryAttachmentStore() }, ...faultOptions(fault) });
} else {
  throw new Error(`Unknown mode: ${mode ?? "(none)"}`);
}
