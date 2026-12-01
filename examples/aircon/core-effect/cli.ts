#!/usr/bin/env node
import { writeFile } from "node:fs/promises";

import { Http } from "@acid-cat/core-effect";
import { NodeCli } from "@acid-cat/core-effect/node";
import * as NodeServer from "@acid-cat/core-effect/NodeServer";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { Effect, Layer } from "effect";

import { aircon, Files, forwardedTo, Network, unitLayer } from "./aircon.ts";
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

const network = Layer.succeed(Network, {
  listen: (routes, port) => Effect.orDie(NodeServer.serve(routes, socket === undefined ? { hostname: "0.0.0.0", port: port ?? 0 } : { path: socket })),
});
const layer = Layer.mergeAll(unitLayer, Layer.succeed(Files, { writeFile }), network);
const options = { name: "aircon", version: "0.1.0", output, interruptGraceMs: 5000 };
const url = process.env.AIRCON_URL;
if (url === undefined) NodeCli.main(aircon, layer, options);
else NodeCli.main(forwardedTo(clientOf(url)), layer, options);
