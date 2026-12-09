#!/usr/bin/env node
import { mcpStdioMain, memoryAttachmentStore } from "../src/index.ts";
import { Holds, options, WatchersThatIgnoreCancellation } from "./fixture.ts";
import { fixture } from "./fixture-skills.ts";

mcpStdioMain(fixture, { name: "fixture", version: "0.0.0", attachments: { store: memoryAttachmentStore() }, ...options(new Holds(), new WatchersThatIgnoreCancellation()) });
