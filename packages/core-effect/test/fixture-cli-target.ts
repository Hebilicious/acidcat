#!/usr/bin/env node
import { Layer } from "effect";

import * as NodeCli from "../src/NodeCli.ts";
import { fixture, holdsLayer, startsLayer, switchLayer, watchersLayer } from "./fixture.ts";

const [target = "cli", ...args] = process.argv.slice(2);
NodeCli.main(fixture, Layer.mergeAll(switchLayer, holdsLayer(), watchersLayer(), startsLayer), { name: "fixture", version: "0.0.0", target }, args);
