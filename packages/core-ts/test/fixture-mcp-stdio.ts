#!/usr/bin/env node
import { mcpStdioMain, memoryAttachmentStore } from "../src/index.ts";
import { options, POLL } from "./fixture.ts";
import { fixture } from "./fixture-skills.ts";

const textOnly = process.argv.includes("--text-only");
mcpStdioMain(fixture, { name: "fixture", version: "0.0.0", ...options(), poll: POLL, textOnly, attachments: { store: memoryAttachmentStore() } });
