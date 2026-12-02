#!/usr/bin/env node
import { writeFile } from "node:fs/promises";

import { cliMain, defineApp, forwardCapability, forwardEvent, httpClient } from "@acid-cat/core-ts";
import type { HttpClient } from "@acid-cat/core-ts";
import { unixSocketFetch } from "@acid-cat/core-ts/node";
import { aircon, output, Unit } from "./aircon.ts";

import * as catalog from "./catalog.generated.ts";

let remote: HttpClient | undefined;
const url = process.env.AIRCON_URL;
const socket = process.env.AIRCON_SOCKET;
if (url !== undefined) {
  try {
    remote = httpClient(url, { fetch: socket === undefined ? undefined : unixSocketFetch(socket) });
  } catch (error) {
    process.stderr.write(`AIRCON_URL: ${error instanceof Error ? error.message : "The URL is not valid."}\n`);
    process.exit(2);
  }
}
const provider = remote;
const app = provider === undefined ? aircon : defineApp({
  ...catalog.application,
  capabilities: [
    forwardCapability(catalog.airconFanSet, () => provider),
    forwardCapability(catalog.airconFirmwareUpdate, () => provider),
    forwardCapability(catalog.airconModeSet, () => provider),
    forwardCapability(catalog.airconPowerSet, () => provider),
    forwardCapability(catalog.airconScheduleSet, () => provider),
    forwardCapability(catalog.airconStatusExport, () => provider),
    forwardCapability(catalog.airconStatusGet, () => provider),
    forwardCapability(catalog.airconTemperatureSet, () => provider),
  ],
  events: [forwardEvent(catalog.airconStatusChanged, () => provider)],
});
cliMain(app, { name: "aircon", version: "0.1.0", context: { unit: new Unit(), writeFile }, output });
