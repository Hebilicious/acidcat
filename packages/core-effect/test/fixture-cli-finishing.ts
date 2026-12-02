#!/usr/bin/env node
import { writeFile } from "node:fs/promises";

import { Effect, Layer, Schema } from "effect";
import { Command, Flag } from "effect/cli";

import * as App from "../src/App.ts";
import * as Capability from "../src/Capability.ts";
import * as NodeCli from "../src/NodeCli.ts";
import * as Session from "../src/Session.ts";

const write = (path: string) => Effect.promise(() => writeFile(path, ""));

const serve = Capability.make({
  id: "fixture.serve",
  description:
    "Write a file at the marker path, and serve until the call is cancelled. Then write a file at the marker path with .closed after it, and return closed. With stuck, never end.",
  audience: ["cli"],
  finishAfterCancel: true,
  input: Schema.Struct({ marker: Schema.String, stuck: Schema.optionalKey(Schema.Boolean) }),
  output: Schema.Struct({ closed: Schema.Boolean }),
  run: ({ marker, stuck }) =>
    Effect.gen(function* () {
      yield* write(marker);
      yield* Session.cancelled;
      if (stuck === true) return yield* Effect.never;
      yield* write(`${marker}.closed`);
      return { closed: true };
    }),
});

const setExitCodeAndHold = Command.make("set-exit-code-and-hold", { marker: Flag.String("marker") }, ({ marker }) =>
  Effect.gen(function* () {
    process.exitCode = 7;
    yield* write(marker);
    return yield* Effect.never;
  }),
).pipe(Command.withDescription("Set the exit code of the process to 7, write a file at the marker path, and never end."));

NodeCli.main(App.make({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [serve] }), Layer.empty, {
  name: "fixture",
  version: "0.0.0",
  commands: [setExitCodeAndHold],
  interruptGraceMs: Number(process.env.FIXTURE_INTERRUPT_GRACE_MS),
});
