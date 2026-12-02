#!/usr/bin/env node
import { writeFile } from "node:fs/promises";

import { Http, Provider } from "@acid-cat/core-effect";
import { NodeCli } from "@acid-cat/core-effect/node";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { Effect, Layer } from "effect";

import { aircon, Files, forwardedTo, unitLayer } from "./aircon.ts";
import { output } from "./output.ts";

const socket = process.env.AIRCON_SOCKET;

function clientOf(url: string): Http.Client {
  try {
    return Http.client(url, { layer: socket === undefined ? undefined : NodeHttpClient.layerUndiciOptions({ connect: { socketPath: socket } }) });
  } catch (error) {
    console.error(`AIRCON_URL: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}

const layer = Layer.merge(unitLayer, Layer.succeed(Files, { writeFile }));
const options = { name: "aircon", version: "0.1.0", output, interruptGraceMs: 5000 };
const url = process.env.AIRCON_URL;
if (url === undefined) NodeCli.main(aircon, layer, options);
else {
  const client = clientOf(url);
  NodeCli.main(forwardedTo(Effect.runSync(Provider.lazy(Effect.as(client.capabilities, client)))), layer, options);
}
