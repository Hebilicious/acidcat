#!/usr/bin/env node
import { Layer } from "effect";

import * as NodeCli from "../src/NodeCli.ts";
import { fileMarker } from "./file-marker.ts";
import { fixture, holdsLayer, startsLayer, switchLayer, watchersLayer } from "./fixture.ts";

const holds = holdsLayer(fileMarker, { ignoreInterruption: true });
const graceText = process.env["FIXTURE_INTERRUPT_GRACE_MS"];
const interruptGraceMs = graceText !== undefined && graceText !== "" ? Number(graceText) : undefined;

NodeCli.main(
  fixture,
  Layer.mergeAll(switchLayer, holds, watchersLayer(fileMarker, { ignoreInterruption: true }), startsLayer),
  { name: "fixture", version: "0.0.0", ...(interruptGraceMs === undefined ? {} : { interruptGraceMs }) },
);
