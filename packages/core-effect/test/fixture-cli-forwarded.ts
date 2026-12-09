#!/usr/bin/env node
import { Layer } from "effect";

import * as Http from "../src/Http.ts";
import * as NodeCli from "../src/NodeCli.ts";
import { forwardedFixture } from "./fixture.ts";

const [url, ...args] = process.argv.slice(2);
if (url === undefined) {
  console.error("Usage: fixture-cli-forwarded.ts <url> [arguments]");
  process.exit(2);
}

const authorization = process.env["FIXTURE_AUTHORIZATION"];
const headers = authorization !== undefined && authorization !== "" ? { Authorization: authorization } : {};

NodeCli.main(forwardedFixture(Http.client(url, { headers })), Layer.empty, { name: "fixture", version: "0.0.0" }, args);
