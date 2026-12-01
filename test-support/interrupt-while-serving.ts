import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { until } from "./until.ts";
import type { Waiter } from "./until.ts";

/**
 * Runs the program with the arguments and `--marker <path>`, sends an interrupt when the file at the path exists, and
 * waits for the exit. `elapsed` is in milliseconds from just before the interrupt, so it is never longer than the time
 * that the program measures from the interrupt.
 */
export async function interruptedWhileServing(t: Waiter, program: string, { args, graceMs }: { readonly args: readonly string[]; readonly graceMs: number }) {
  const directory = mkdtempSync(join(tmpdir(), "acid-cat-serving-"));
  const marker = join(directory, "serving");
  const child = spawn(process.execPath, [program, ...args, "--marker", marker], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, FIXTURE_INTERRUPT_GRACE_MS: String(graceMs) },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf-8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding("utf-8").on("data", (chunk: string) => (stderr += chunk));
  const exited = new Promise<[number | null, NodeJS.Signals | null]>((resolve) => child.on("close", (...exit) => resolve(exit)));
  let ended: [number | null, NodeJS.Signals | null] | undefined;
  void exited.then((exit) => (ended = exit));
  try {
    await until(t, () => existsSync(marker) || ended !== undefined, Boolean, { what: "the marker file of the program" });
    if (!existsSync(marker)) throw new Error(`The program exited before it wrote its marker file. ${stderr}`);
    const interrupted = performance.now();
    child.kill("SIGINT");
    const [code, signal] = await until(t, () => ended, (exit) => exit !== undefined, { next: () => exited, what: "the exit of the process" });
    return { ended: { code, signal, stdout, stderr, closed: existsSync(`${marker}.closed`) }, elapsed: performance.now() - interrupted };
  } finally {
    child.kill("SIGKILL");
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * Interrupts `fixture serve` of the program, a capability that finishes after a cancellation. With a grace period
 * longer than the test, the capability closes, and the process writes its value and exits with 0. With `--stuck`, the
 * capability never ends, and the process exits with 130 at the end of the grace period that the program gives.
 */
export async function assertFinishesAfterTheInterrupt(t: Waiter, program: string) {
  const graceMs = 200;
  const [closed, stuck] = await Promise.all([
    interruptedWhileServing(t, program, { args: ["fixture", "serve"], graceMs: 60_000 }),
    interruptedWhileServing(t, program, { args: ["fixture", "serve", "--stuck"], graceMs }),
  ]);
  assert.deepEqual(closed.ended, { code: 0, signal: null, stdout: `${JSON.stringify({ closed: true })}\n`, stderr: "", closed: true });
  assert.deepEqual(stuck.ended, { code: 130, signal: null, stdout: "", stderr: "", closed: false });
  assert.ok(stuck.elapsed >= graceMs, `exited ${stuck.elapsed} ms after the interrupt, before the grace period`);
}
