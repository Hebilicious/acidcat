import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { until } from "./until.ts";
import type { Waiter } from "./until.ts";

export const CLOSED_AFTER_THE_INTERRUPT = { code: 0, signal: null, stdout: `${JSON.stringify({ closed: true })}\n`, stderr: "", closed: true };

export const EXITED_AT_THE_END_OF_THE_GRACE_PERIOD = { code: 130, signal: null, stdout: "", stderr: "", closed: false };

export async function interruptedWhileServing(t: Waiter, program: string, { graceMs, stuck }: { readonly graceMs: number; readonly stuck: boolean }) {
  const directory = mkdtempSync(join(tmpdir(), "acid-cat-serving-"));
  const marker = join(directory, "serving");
  const child = spawn(process.execPath, [program, "fixture", "serve", "--marker", marker, ...(stuck ? ["--stuck"] : [])], {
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
    await until(t, () => existsSync(marker) || ended !== undefined, Boolean, { what: "the marker file of the capability" });
    if (!existsSync(marker)) throw new Error(`The program exited before the capability wrote its marker file. ${stderr}`);
    const interrupted = Date.now();
    child.kill("SIGINT");
    const [code, signal] = await until(t, () => ended, (exit) => exit !== undefined, { next: () => exited, what: "the exit of the process" });
    return { ended: { code, signal, stdout, stderr, closed: existsSync(`${marker}.closed`) }, elapsed: Date.now() - interrupted };
  } finally {
    child.kill("SIGKILL");
    rmSync(directory, { recursive: true, force: true });
  }
}
