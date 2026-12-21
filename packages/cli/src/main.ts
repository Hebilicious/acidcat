#!/usr/bin/env node
import * as NodeCli from "@acid-cat/core-effect/NodeCli";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";

import packageJson from "../package.json" with { type: "json" };
import { acidCatApp, acidCatOutput } from "./app.ts";

NodeCli.main(acidCatApp, NodeFileSystem.layer, {
  name: "acid-cat",
  version: packageJson.version,
  output: acidCatOutput,
  interruptGraceMs: 10_000,
});
