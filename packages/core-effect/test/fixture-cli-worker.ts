import { createInterface } from "node:readline";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect, Exit, Layer, Scope, Sink, Stdio, Stream } from "effect";

import { Cli, Http, Mcp } from "../src/index.ts";
import * as NodeCapnp from "../src/NodeCapnp.ts";
import * as NodeServer from "../src/NodeServer.ts";
import { fileMarker } from "./file-marker.ts";
import { fixture } from "./fixture-skills.ts";
import { fixtureLayer, holdsLayer, startsLayer, switchLayer, watchersLayer } from "./fixture.ts";

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

async function runCliBatch(): Promise<void> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.trim() === "") continue;
    const parsed: unknown = JSON.parse(line);
    if (!isObject(parsed) || !isStringArray(parsed["args"])) {
      process.stdout.write(`${JSON.stringify({ error: "invalid request" })}\n`);
      continue;
    }
    const args = parsed["args"];
    const stdout: string[] = [];
    const stderr: string[] = [];
    const captured = {
      ...console,
      log: (...items: readonly unknown[]) => {
        stdout.push(`${items.map(String).join(" ")}\n`);
      },
      error: (...items: readonly unknown[]) => {
        stderr.push(`${items.map(String).join(" ")}\n`);
      },
    };
    const writeChunk = (chunk: string | Uint8Array) =>
      Effect.sync(() => {
        stdout.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk));
      });
    const stdio = Layer.effect(
      Stdio.Stdio,
      Effect.map(Effect.service(Stdio.Stdio), (base) => ({
        ...base,
        args: Effect.succeed(args),
        stdin: Stream.empty,
        stdout: () => Sink.forEach(writeChunk),
      })),
    );
    const freshLayer = Layer.fresh(
      Layer.mergeAll(switchLayer, holdsLayer(fileMarker), watchersLayer(fileMarker), startsLayer),
    );
    process.exitCode = 0;
    const exit = await Effect.runPromiseExit(
      Cli.run(fixture, { name: "fixture", version: "0.0.0" }).pipe(
        Effect.provideService(Console.Console, captured),
        Effect.provideService(Cli.Terminal, { stdoutIsTerminal: false, environment: { NO_COLOR: "1" } }),
        Effect.provide(Layer.merge(freshLayer, Layer.provideMerge(stdio, NodeServices.layer))),
      ),
    );
    let code = typeof process.exitCode === "number" ? process.exitCode : 0;
    if (Exit.isFailure(exit) && code === 0) {
      code = 5;
      stderr.push(`${String(exit.cause)}\n`);
    }
    process.exitCode = 0;
    process.stdout.write(`${JSON.stringify({ code, stdout: stdout.join(""), stderr: stderr.join("") })}\n`);
  }
}

async function runServe(): Promise<void> {
  const shared = Layer.fresh(fixtureLayer);
  const mcp = Mcp.toWebHandler(fixture, shared, { name: "fixture", version: "0.0.0", allowedOrigins: [] });
  const http = Http.toWebHandler(fixture, shared, { allowedOrigins: [], base: "/api" });
  const scope = Effect.runSync(Scope.make());
  const served = await Effect.runPromise(
    NodeServer.serve({ "/mcp": mcp, "/api": http }, { port: 0 }).pipe(Scope.provide(scope)),
  );
  const capnp = await Effect.runPromise(
    NodeCapnp.serve(fixture, shared, { target: "api", mode: "direct", hostname: "127.0.0.1", port: 0 }).pipe(Scope.provide(scope)),
  );
  process.stdout.write(`${JSON.stringify({ http: `${served.url}/api`, mcp: `${served.url}/mcp`, capnp: capnp.address })}\n`);
  await new Promise<void>((resolve) => {
    process.stdin.resume();
    process.stdin.once("end", resolve);
    process.stdin.once("close", resolve);
  });
  await Effect.runPromise(Scope.close(scope, Exit.void));
  await mcp.dispose();
}

const mode = process.argv[2];
if (mode === "cli") {
  await runCliBatch();
} else if (mode === "serve") {
  await runServe();
} else {
  process.stderr.write(`Unknown mode: ${mode ?? "(none)"}\n`);
  process.exit(1);
}
