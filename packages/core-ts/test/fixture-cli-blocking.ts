#!/usr/bin/env node
import { cliMain } from "../src/index.ts";
import { fileMarker } from "./file-marker.ts";
import { fixture, HoldsThatIgnoreCancellation, options, WatchersThatIgnoreCancellation } from "./fixture.ts";

const graceText = process.env["FIXTURE_INTERRUPT_GRACE_MS"];
const interruptGraceMs = graceText !== undefined && graceText !== "" ? Number(graceText) : undefined;

cliMain(fixture, {
  name: "fixture",
  version: "0.0.0",
  ...options(new HoldsThatIgnoreCancellation(fileMarker), new WatchersThatIgnoreCancellation(fileMarker, { keepAlive: true })),
  ...(interruptGraceMs === undefined ? {} : { interruptGraceMs }),
});
