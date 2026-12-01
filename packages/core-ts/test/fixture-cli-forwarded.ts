#!/usr/bin/env node
import { cliMain, httpClient } from "../src/index.ts";
import { forwardedFixture, options } from "./fixture.ts";

const [url = "", ...args] = process.argv.slice(2);
cliMain(forwardedFixture(httpClient(url)), { name: "fixture", version: "0.0.0", ...options() }, args);
