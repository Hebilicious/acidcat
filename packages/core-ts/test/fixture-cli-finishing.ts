#!/usr/bin/env node
import { once } from "node:events";
import { writeFile } from "node:fs/promises";

import { z } from "zod";

import { cliMain, defineApp, defineCapability, verdict } from "../src/index.ts";
import { toJsonSchema } from "./fixture.ts";

const serve = defineCapability({
  id: "fixture.serve",
  description:
    "Write a file at the marker path, and serve until the call is cancelled. Then write a file at the marker path with .closed after it, and return closed. With stuck, never end.",
  audience: ["cli"],
  finishAfterCancel: true,
  input: z.object({ marker: z.string(), stuck: z.boolean().optional() }),
  output: z.object({ closed: z.boolean() }),
  run: async ({ marker, stuck }, { signal }) => {
    const serving = setInterval(() => {}, 60_000);
    await writeFile(marker, "");
    if (!signal.aborted) await once(signal, "abort");
    if (stuck === true) return new Promise<never>(() => {});
    clearInterval(serving);
    await writeFile(`${marker}.closed`, "");
    return verdict.positive({ closed: true });
  },
});

cliMain(defineApp({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [serve] }), {
  name: "fixture",
  version: "0.0.0",
  context: {},
  toJsonSchema,
  interruptGraceMs: Number(process.env.FIXTURE_INTERRUPT_GRACE_MS),
});
