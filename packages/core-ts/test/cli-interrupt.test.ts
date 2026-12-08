import assert from "node:assert/strict";
import { test } from "node:test";

import { bundledProgram } from "./bundled-program.ts";
import { HOST_STILL_RUNNING, interruptedAfterTheRun } from "../../../test-support/interrupt-after-the-run.ts";
import { assertFinishesAfterTheInterrupt } from "../../../test-support/interrupt-while-serving.ts";

test("in a process, after the run of cliMain has ended, an interrupt does not exit the process through the core", async (t) => {
  const ended = await interruptedAfterTheRun(t, [bundledProgram("test/fixture-cli.ts"), "fixture", "echo", "--text", "hi"]);
  assert.deepEqual(ended, { code: 0, signal: null, stderr: HOST_STILL_RUNNING });
});

test("in a process, a capability that finishes after a cancellation closes after the interrupt and exits with the code of its value, or with 130 at the end of the grace period of the program", async (t) => {
  await assertFinishesAfterTheInterrupt(t, bundledProgram("test/fixture-cli-finishing.ts"));
});
