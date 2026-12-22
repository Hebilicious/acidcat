#!/usr/bin/env node
import { cliMain } from "../src/index.ts";
import { fixture, options } from "./fixture.ts";

const [target = "cli", ...args] = process.argv.slice(2);
cliMain(fixture, { name: "fixture", version: "0.0.0", target, ...options() }, args);
