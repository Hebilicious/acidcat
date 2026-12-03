#!/usr/bin/env node
import { mcpStdioMain } from "../src/index.ts";
import { Holds, options, WatchersThatIgnoreCancellation } from "./fixture.ts";
import { fixture } from "./fixture-skills.ts";

mcpStdioMain(fixture, { name: "fixture", version: "0.0.0", ...options(new Holds(), new WatchersThatIgnoreCancellation()) });
