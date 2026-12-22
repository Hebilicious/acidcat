import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { abortable, Checks, expect, expectEqual, isObject, parseJson, until } from "@acid-cat/toolkit/conform-primitives";
import { INTERRUPT_GRACE_MS } from "@acid-cat/spec-ts";

const SECOND_INTERRUPT_MAX_MS = 5_000;
const LONG_GRACE_MS = 30_000;

interface RunResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly elapsed: number;
}

async function runBlocking(
  command: readonly string[],
  args: readonly string[],
  interrupts: 1 | 2,
  signal: AbortSignal,
): Promise<RunResult> {
  const [program, ...prefix] = command;
  if (program === undefined) throw new Error("the command that starts the blocking CLI is empty");
  const directory = await mkdtemp(join(tmpdir(), "acid-cat-conform-blocking-"));
  const marker = join(directory, "running");
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (interrupts === 2) env["FIXTURE_INTERRUPT_GRACE_MS"] = String(LONG_GRACE_MS);
  else delete env["FIXTURE_INTERRUPT_GRACE_MS"];

  const child = spawn(program, [...prefix, ...args, "--marker", marker], {
    stdio: ["ignore", "pipe", "pipe"],
    env,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));

  let ended: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | undefined;
  const exited = new Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, exitSignal) => {
      ended = { code, signal: exitSignal };
      resolve(ended);
    });
  });
  exited.catch(() => undefined);

  const waitForMarker = async (path: string, what: string) => {
    await until(what, async () => existsSync(path) || ended !== undefined, Boolean, signal);
    if (!existsSync(path)) {
      throw new Error(`process exited before ${what}: code=${String(ended?.code)} signal=${String(ended?.signal)} stderr=${JSON.stringify(stderr)}`);
    }
  };

  try {
    await waitForMarker(marker, "writing its marker file");
    let startedAt = Date.now();
    child.kill("SIGINT");
    if (interrupts === 2) {
      await waitForMarker(`${marker}.cancelled`, "writing its .cancelled marker file after the first interrupt");
      startedAt = Date.now();
      child.kill("SIGINT");
    }
    const result = await abortable(exited, signal);
    return { code: result.code, signal: result.signal, stdout, stderr, elapsed: Date.now() - startedAt };
  } finally {
    child.kill("SIGKILL");
    await rm(directory, { recursive: true, force: true });
  }
}

function expectBlockingOutput(result: RunResult, kind: "call" | "watch"): void {
  expectEqual(result.code, 130, "exit code");
  expectEqual(result.signal, null, "exit signal");
  expectEqual(result.stdout, "", "stdout");
  if (kind === "watch") {
    expectEqual(result.stderr, "", "stderr");
    return;
  }
  if (result.stderr === "") return;
  const parsed = parseJson(result.stderr);
  expect(
    isObject(parsed) && parsed.kind === "cancelled",
    `stderr of a blocking call must be empty or a cancelled failure, got ${JSON.stringify(result.stderr)}`,
  );
}

export async function checkCliBlocking(
  command: readonly string[],
  options: { readonly deadline: number; readonly signal?: AbortSignal | undefined },
): Promise<Checks> {
  const checks = new Checks("cli blocking", options.deadline, options.signal);
  if (process.platform === "win32") return checks;

  const cases = [
    { kind: "call", args: ["fixture", "hold", "--key", "k"], rule: "spec/surfaces/cli.md#commands" },
    { kind: "watch", args: ["watchEvent", "fixture.watch", "--key", "k"], rule: "spec/surfaces/cli.md#events" },
  ] as const;

  for (const { kind, args, rule } of cases) {
    await checks.run(`a blocking ${kind} exits with 130 after the interrupt grace period on one interrupt`, rule, async (signal) => {
      const result = await runBlocking(command, args, 1, signal);
      expectBlockingOutput(result, kind);
      expect(
        result.elapsed >= INTERRUPT_GRACE_MS - 1,
        `exited ${result.elapsed} ms after the interrupt, before the grace period of ${INTERRUPT_GRACE_MS} ms`,
      );
    });

    await checks.run(`a blocking ${kind} exits immediately with 130 on a second interrupt`, rule, async (signal) => {
      const result = await runBlocking(command, args, 2, signal);
      expectBlockingOutput(result, kind);
      expect(
        result.elapsed < SECOND_INTERRUPT_MAX_MS,
        `exited ${result.elapsed} ms after the second interrupt, expected less than ${SECOND_INTERRUPT_MAX_MS} ms`,
      );
    });
  }

  return checks;
}
