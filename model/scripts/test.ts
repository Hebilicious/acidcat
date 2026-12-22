import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { join } from "node:path";

const MODEL = join(import.meta.dirname, "..");
const QUINT = join(MODEL, "node_modules", ".bin", "quint");

const COMMANDS: readonly (readonly string[])[] = [
  ["test", "--backend=typescript", "cli-output.qnt"],
  ["test", "--backend=typescript", "cli-aliases.qnt"],
  ["test", "--backend=typescript", "cli-generic.qnt"],
  ["test", "--backend=typescript", "cli-filters.qnt"],
  ["test", "--backend=typescript", "cli-flagsets.qnt"],
  ["typecheck", "cli-output-properties.qnt"],
  ["typecheck", "cli-alias-properties.qnt"],
  ["typecheck", "cli-output-cases.qnt"],
  ["typecheck", "cli-alias-cases.qnt"],
  ["typecheck", "cli-generic-cases.qnt"],
  ["typecheck", "cli-filter-cases.qnt"],
  ["typecheck", "cli-flagsets-cases.qnt"],
  ["test", "--backend=typescript", "access-cases.qnt"],
  ["test", "--backend=typescript", "input-property-audience.qnt"],
  ["test", "--backend=typescript", "verdict.qnt"],
  ["test", "--backend=typescript", "http-refresh.qnt"],
  ["test", "--backend=typescript", "output-views.qnt"],
  ["typecheck", "facts.qnt"],
];

type CommandResult = {
  readonly args: readonly string[];
  readonly code: number;
  readonly output: string;
};

function runQuint(args: readonly string[]): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(QUINT, args, { cwd: MODEL, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      output += chunk;
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      resolve({ args, code: code ?? (signal === null ? 1 : 128), output });
    });
  });
}

const concurrency = Math.max(1, Math.min(availableParallelism(), COMMANDS.length));
const results: CommandResult[] = Array.from({ length: COMMANDS.length });
let next = 0;

async function worker(): Promise<void> {
  while (next < COMMANDS.length) {
    const index = next;
    next += 1;
    const args = COMMANDS[index];
    if (args === undefined) return;
    results[index] = await runQuint(args);
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()));

let failed = false;
for (const result of results) {
  if (result.output.length > 0) {
    const stream = result.code === 0 ? process.stdout : process.stderr;
    stream.write(result.output);
  }
  if (result.code !== 0) {
    process.stderr.write(`quint ${result.args.join(" ")} failed with exit code ${result.code}\n`);
    failed = true;
  }
}
if (failed) process.exitCode = 1;
