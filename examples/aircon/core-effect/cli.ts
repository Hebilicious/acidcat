#!/usr/bin/env node
import { writeFile } from "node:fs/promises";

import { App, Capability, Event, Http, Provider } from "@acid-cat/core-effect";
import { NodeCli } from "@acid-cat/core-effect/node";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { Layer } from "effect";

import { aircon, Files, unitLayer } from "./aircon.ts";
import { output } from "./output.ts";

import * as catalog from "./catalog.generated.ts";

const url = process.env.AIRCON_URL;
const socket = process.env.AIRCON_SOCKET;
let remote: Http.Client | undefined;
if (url !== undefined) {
  try {
    remote = Http.client(url, { layer: socket === undefined ? undefined : NodeHttpClient.layerUndiciOptions({ connect: { socketPath: socket } }) });
  } catch (error) {
    console.error(`AIRCON_URL: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}

const options = { name: "aircon", version: "0.1.0", output };
if (remote === undefined) {
  NodeCli.main(aircon, Layer.merge(unitLayer, Layer.succeed(Files, { writeFile })), options);
} else {
  const app = App.make({
    ...catalog.application,
    capabilities: [
      Capability.forward(catalog.airconFanSet),
      Capability.forward(catalog.airconFirmwareUpdate),
      Capability.forward(catalog.airconModeSet),
      Capability.forward(catalog.airconPowerSet),
      Capability.forward(catalog.airconScheduleSet),
      Capability.forward(catalog.airconStatusExport),
      Capability.forward(catalog.airconStatusGet),
      Capability.forward(catalog.airconTemperatureSet),
    ],
    events: [Event.forward(catalog.airconStatusChanged)],
  });
  NodeCli.main(app, Layer.succeed(Provider.Provider, remote), options);
}
