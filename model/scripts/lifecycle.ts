import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isRecord } from "./record.ts";

const MODEL = join(import.meta.dirname, "..");
const LIFECYCLE = join(MODEL, "lifecycle");
const EVERYSTATE = join(MODEL, "node_modules", ".bin", "everystate");

const SUITES = ["Session", "FixtureSession", "Forwarding"] as const;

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

interface ConformResult {
  readonly status: string;
  readonly line: number | undefined;
  readonly matched: number | undefined;
  readonly message: string | undefined;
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

function readConformResult(stdout: string): ConformResult {
  const parsed: unknown = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
  if (!isRecord(parsed) || typeof parsed.status !== "string") {
    throw new Error(`everystate conform gave no result:\n${stdout}`);
  }
  return {
    status: parsed.status,
    line: typeof parsed.line === "number" ? parsed.line : undefined,
    matched: typeof parsed.matched === "number" ? parsed.matched : undefined,
    message: typeof parsed.message === "string" ? parsed.message : undefined,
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

function check(spec: string, config: string, workers?: string): Promise<Result> {
  const args = ["-json", ...(workers === undefined ? [] : ["-workers", workers]), "-config", config, spec];
  return new Promise((resolve, reject) => {
    execFile(EVERYSTATE, args, { cwd: LIFECYCLE }, (error, stdout, stderr) => {
      try {
        resolve(readResult(stdout));
      } catch (problem) {
        reject(error ?? new Error(`${String(problem)}\n${stderr}`));
      }
    });
  });
}

function checkTrace(spec: string, config: string, trace: string): Promise<ConformResult> {
  return new Promise((resolve, reject) => {
    execFile(EVERYSTATE, ["conform", "-json", "-config", config, "-trace", trace, spec], { cwd: LIFECYCLE }, (error, stdout, stderr) => {
      try {
        resolve(readConformResult(stdout));
      } catch (problem) {
        reject(error ?? new Error(`${String(problem)}\n${stderr}`));
      }
    });
  });
}

function brokenConfig(config: string, property: string): string {
  return config
    .replace(/^SPECIFICATION \w+$/mu, `SPECIFICATION Broken${property}`)
    .replace(/^(?:INVARIANT|PROPERTY) (\w+)\n/gmu, (line, name) => (name === property ? line : ""));
}

const problems: string[] = [];

const scratch = mkdtempSync(join(tmpdir(), "acid-cat-lifecycle-"));
try {
  const suites = SUITES.map((suite) => {
    const configFile = `${suite}.cfg`;
    const brokenFile = `${suite}Broken.tla`;
    const config = readFileSync(join(LIFECYCLE, configFile), "utf8");
    const properties = [...config.matchAll(/^(?:INVARIANT|PROPERTY) (\w+)$/gmu)].map((match) => match[1] ?? "");
    const broken = [...readFileSync(join(LIFECYCLE, brokenFile), "utf8").matchAll(/^Broken(\w+) ==/gmu)].map((match) => match[1] ?? "");
    for (const name of properties) {
      if (!broken.includes(name)) problems.push(`${name} has no Broken${name} in ${brokenFile}.`);
    }
    for (const name of broken) {
      if (!properties.includes(name)) problems.push(`Broken${name} in ${brokenFile} breaks no property of ${configFile}.`);
    }
    const variants = properties.filter((name) => broken.includes(name));
    for (const name of variants) writeFileSync(join(scratch, `${suite}-${name}.cfg`), brokenConfig(config, name));
    return { suite, configFile, brokenFile, variants };
  });

  const cancelOtherTrace = join(scratch, "cancel-other.jsonl");
  writeFileSync(
    cancelOtherTrace,
    [
      JSON.stringify({ action: "Call", params: ["c1"] }),
      JSON.stringify({ action: "Call", params: ["c2"] }),
      JSON.stringify({ action: "Cancel", params: ["c1"] }),
      JSON.stringify({ action: "CallEnds", params: ["c2", "cancelled"] }),
    ].join("\n") + "\n",
  );

  const validHoldTrace = join(scratch, "valid-hold.jsonl");
  writeFileSync(
    validHoldTrace,
    [
      JSON.stringify({ action: "Call", params: ["c1"] }),
      JSON.stringify({ action: "Call", params: ["c2"] }),
      JSON.stringify({ action: "Cancel", params: ["c1"] }),
      JSON.stringify({ action: "CallEnds", params: ["c1", "cancelled"] }),
      JSON.stringify({ action: "Release", params: ["c2"] }),
      JSON.stringify({ action: "CallEnds", params: ["c2", "value"] }),
    ].join("\n") + "\n",
  );

  const [suiteResults, cancelOtherResult, validHoldResult] = await Promise.all([
    Promise.all(
      suites.map(async ({ suite, configFile, brokenFile, variants }) => {
        const [main, brokenResults] = await Promise.all([
          check(`${suite}.tla`, configFile, suite === "Session" ? "auto" : undefined),
          Promise.all(variants.map(async (name) => ({ name, result: await check(brokenFile, join(scratch, `${suite}-${name}.cfg`)) }))),
        ]);
        return { suite, main, brokenResults };
      }),
    ),
    checkTrace("FixtureSession.tla", "FixtureSession.cfg", cancelOtherTrace),
    checkTrace("FixtureSession.tla", "FixtureSession.cfg", validHoldTrace),
  ]);

  for (const { suite, main, brokenResults } of suiteResults) {
    console.log(`${suite}: ${verdict(main)}`);
    if (main.status !== "ok") {
      problems.push(`${suite}.tla breaks ${main.name ?? "a property"}: ${main.status}.`);
      console.error(report(main));
    }
    for (const { name, result } of brokenResults) {
      console.log(`  Broken ${name}: ${verdict(result)}`);
      if (result.status === "ok" || result.name !== name) {
        problems.push(`everystate must reject Broken${name} in ${suite}Broken.tla for ${name}.`);
      }
    }
  }

  console.log(
    `FixtureSession trace [Call(c1), Call(c2), Cancel(c1), CallEnds(c2, "cancelled")]: ${cancelOtherResult.status}${cancelOtherResult.line === undefined ? "" : ` at line ${cancelOtherResult.line}`}.`,
  );
  if (cancelOtherResult.status !== "mismatch" || cancelOtherResult.line !== 4 || cancelOtherResult.matched !== 3) {
    problems.push(
      `FixtureSession.tla must reject [Call(c1), Call(c2), Cancel(c1), CallEnds(c2, "cancelled")] at line 4 (got ${JSON.stringify(cancelOtherResult)}).`,
    );
  }

  console.log(
    `FixtureSession trace [Call(c1), Call(c2), Cancel(c1), CallEnds(c1, "cancelled"), Release(c2), CallEnds(c2, "value")]: ${validHoldResult.status}.`,
  );
  if (validHoldResult.status !== "conforms" || validHoldResult.matched !== 6) {
    problems.push(`FixtureSession.tla must accept the valid held-call trace (got ${JSON.stringify(validHoldResult)}).`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
}
