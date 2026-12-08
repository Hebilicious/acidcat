#!/usr/bin/env node
import { cliMain, httpClient } from "../src/index.ts";
import { forwardedFixture, options } from "./fixture.ts";

const [url = "", ...args] = process.argv.slice(2);
const authorization = process.env["FIXTURE_AUTHORIZATION"];
const headers = authorization !== undefined && authorization !== "" ? { Authorization: authorization } : undefined;
cliMain(forwardedFixture(httpClient(url, headers === undefined ? undefined : { headers })), { name: "fixture", version: "0.0.0", ...options() }, args);
