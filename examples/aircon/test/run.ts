import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

export async function assertDashExport(t: Stoppable, folder: string, command: string, ...args: string[]): Promise<void> {
  await promisify(execFile)(command, [...args, "export", "-"], { cwd: folder, ...endsWith(t) });
  assert.partialDeepStrictEqual(JSON.parse(await readFile(join(folder, "-"), "utf-8")), { power: false });
}

export interface Run {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** The part of the context of a `node:test` test that a process uses: the process ends when the test ends. */
export interface Stoppable {
  readonly signal: AbortSignal;
}

/** The options of `spawn` that end the process when the test ends. */
export const endsWith = (t: Stoppable) => ({ signal: t.signal, killSignal: "SIGKILL" }) as const;

export function run(t: Stoppable, path: string, ...args: string[]): Promise<Run> {
  return runCommand(t, process.execPath, [path, ...args]);
}

export function runCommand(t: Stoppable, command: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env, input?: string): Promise<Run> {
  const child = spawn(command, args, { env, stdio: ["pipe", "pipe", "pipe"], ...endsWith(t) });
  child.stdin.end(input);
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf-8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding("utf-8").on("data", (chunk: string) => (stderr += chunk));
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}
