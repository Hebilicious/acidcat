import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const LIFECYCLE = join(import.meta.dirname, "..", "lifecycle");
const BROKEN = join(LIFECYCLE, "broken");
const EVERYSTATE = join(import.meta.dirname, "..", "node_modules", ".bin", "everystate");

interface Result {
  readonly status: string;
  readonly name: string | undefined;
  readonly distinct: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readResult(stdout: string): Result {
  const parsed: unknown = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
  if (!isRecord(parsed) || typeof parsed.status !== "string" || typeof parsed.distinct !== "number") {
    throw new Error(`everystate gave no result:\n${stdout}`);
  }
  return { status: parsed.status, name: typeof parsed.name === "string" ? parsed.name : undefined, distinct: parsed.distinct };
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

function properties(config: string): string[] {
  return [...readFileSync(join(LIFECYCLE, config), "utf8").matchAll(/^(?:INVARIANT|PROPERTY) (\w+)$/gmu)].map((match) => match[1] ?? "");
}

const checked = properties("Session.cfg");
const broken = readdirSync(BROKEN)
  .filter((file) => file.endsWith(".cfg"))
  .map((file) => file.slice(0, -".cfg".length));
const problems = [
  ...checked.filter((name) => !broken.includes(name)).map((name) => `${name} has no broken variant in lifecycle/broken/${name}.cfg.`),
  ...broken.filter((name) => !checked.includes(name)).map((name) => `lifecycle/broken/${name}.cfg breaks no property of Session.cfg.`),
  ...broken
    .filter((name) => properties(join("broken", `${name}.cfg`)).join() !== name)
    .map((name) => `lifecycle/broken/${name}.cfg must check only ${name}.`),
];

const [session, variants] = await Promise.all([
  check("Session.tla", "Session.cfg"),
  Promise.all(broken.map(async (name) => ({ name, result: await check("SessionBroken.tla", join("broken", `${name}.cfg`)) }))),
]);
console.log(`Session: ${session.status}, ${session.distinct} distinct states.`);
if (session.status !== "ok") problems.push(`Session.tla breaks ${session.name ?? "a property"}: ${session.status}.`);
for (const { name, result } of variants) {
  console.log(`Broken ${name}: ${result.status} ${result.name ?? ""}, ${result.distinct} distinct states.`);
  if (result.status === "ok" || result.name !== name) problems.push(`everystate must reject broken/${name}.cfg for ${name}.`);
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
}
