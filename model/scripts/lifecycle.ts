import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRecord } from "./record.ts";

const LIFECYCLE = join(import.meta.dirname, "..", "lifecycle");
const EVERYSTATE = join(import.meta.dirname, "..", "node_modules", ".bin", "everystate");

interface Step {
  readonly action: string;
  readonly state: readonly (readonly [string, string])[];
}

interface Loop {
  readonly to: number;
  readonly action: string | undefined;
}

interface Result {
  readonly status: string;
  readonly name: string | undefined;
  readonly distinct: number;
  readonly trace: readonly Step[];
  readonly loop: Loop | undefined;
}

function readStep(value: unknown): Step {
  if (!isRecord(value) || !isRecord(value.state)) throw new Error(`everystate gave a step without a state: ${JSON.stringify(value)}`);
  return {
    action: typeof value.action === "string" ? value.action : "Init",
    state: Object.entries(value.state).map(([name, shown]) => [name, String(shown)] as const),
  };
}

function readLoop({ loopTo, loopAction }: { readonly [key: string]: unknown }): Loop | undefined {
  if (typeof loopTo !== "number") return undefined;
  return { to: loopTo, action: isRecord(loopAction) && typeof loopAction.name === "string" ? loopAction.name : undefined };
}

function readResult(stdout: string): Result {
  const parsed: unknown = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
  if (!isRecord(parsed) || typeof parsed.status !== "string" || typeof parsed.distinct !== "number") {
    throw new Error(`everystate gave no result:\n${stdout}`);
  }
  return {
    status: parsed.status,
    name: typeof parsed.name === "string" ? parsed.name : undefined,
    distinct: parsed.distinct,
    trace: Array.isArray(parsed.trace) ? parsed.trace.map(readStep) : [],
    loop: readLoop(parsed),
  };
}

function verdict({ status, name, distinct }: Result): string {
  return `${name === undefined ? status : `${status} ${name}`}, ${distinct} distinct states.`;
}

function ending(loop: Loop | undefined, length: number): string[] {
  if (loop === undefined) return [];
  if (loop.to < 0) return [`State ${length + 1}: Stuttering`];
  return [`Back to state ${loop.to + 1}${loop.action === undefined ? "" : `: ${loop.action}`}`];
}

function report({ trace, loop }: Result): string {
  return [
    ...trace.map(({ action, state }, index) => [`State ${index + 1}: ${action}`, ...state.map(([name, shown]) => `  ${name} = ${shown}`)].join("\n")),
    ...ending(loop, trace.length),
  ].join("\n");
}

function check(spec: string, config: string): Promise<Result> {
  return new Promise((resolve, reject) => {
    execFile(EVERYSTATE, ["-json", "-config", config, spec], { cwd: LIFECYCLE }, (error, stdout, stderr) => {
      try {
        resolve(readResult(stdout));
      } catch (problem) {
        reject(error ?? new Error(`${String(problem)}\n${stderr}`));
      }
    });
  });
}

const config = readFileSync(join(LIFECYCLE, "Session.cfg"), "utf8");
const properties = [...config.matchAll(/^(?:INVARIANT|PROPERTY) (\w+)$/gmu)].map((match) => match[1] ?? "");
const broken = [...readFileSync(join(LIFECYCLE, "SessionBroken.tla"), "utf8").matchAll(/^Broken(\w+) ==/gmu)].map((match) => match[1] ?? "");
const problems = [
  ...properties.filter((name) => !broken.includes(name)).map((name) => `${name} has no Broken${name} in SessionBroken.tla.`),
  ...broken.filter((name) => !properties.includes(name)).map((name) => `Broken${name} in SessionBroken.tla breaks no property of Session.cfg.`),
];

function brokenConfig(property: string): string {
  return config
    .replace(/^SPECIFICATION \w+$/mu, `SPECIFICATION Broken${property}`)
    .replace(/^(?:INVARIANT|PROPERTY) (\w+)\n/gmu, (line, name) => (name === property ? line : ""));
}

const scratch = mkdtempSync(join(tmpdir(), "acid-cat-lifecycle-"));
try {
  const variants = properties.filter((name) => broken.includes(name));
  for (const name of variants) writeFileSync(join(scratch, `${name}.cfg`), brokenConfig(name));
  const [session, results] = await Promise.all([
    check("Session.tla", "Session.cfg"),
    Promise.all(variants.map(async (name) => ({ name, result: await check("SessionBroken.tla", join(scratch, `${name}.cfg`)) }))),
  ]);
  console.log(`Session: ${verdict(session)}`);
  if (session.status !== "ok") {
    problems.push(`Session.tla breaks ${session.name ?? "a property"}: ${session.status}.`);
    console.error(report(session));
  }
  for (const { name, result } of results) {
    console.log(`Broken ${name}: ${verdict(result)}`);
    if (result.status === "ok" || result.name !== name) problems.push(`everystate must reject Broken${name} for ${name}.`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
}
