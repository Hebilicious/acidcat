#!/usr/bin/env node
import { cliMain, httpClient } from "@acid-cat/core-ts";
import type { App, HttpClient } from "@acid-cat/core-ts";
import { unixSocketFetch } from "@acid-cat/core-ts/node";
import { aircon, forwardedTo, output, Unit } from "./aircon.ts";
import type { Context } from "./aircon.ts";

const socket = process.env.AIRCON_SOCKET;

function clientOf(url: string): HttpClient {
  try {
    return httpClient(url, { fetch: socket === undefined ? undefined : unixSocketFetch(socket) });
  } catch (error) {
    process.stderr.write(`AIRCON_URL: ${error instanceof Error ? error.message : "The URL is not valid."}\n`);
    process.exit(2);
  }
}

const url = process.env.AIRCON_URL;
const app: App<Context> = url === undefined ? aircon : forwardedTo(clientOf(url));
cliMain(app, { name: "aircon", version: "0.1.0", context: { unit: new Unit() }, output, interruptGraceMs: 5000 });
