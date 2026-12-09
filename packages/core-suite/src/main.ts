#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Option } from "effect";
import { Command, Flag } from "effect/cli";

import packageJson from "../package.json" with { type: "json" };
import { coreSuite, DEADLINE } from "./index.ts";

const fail = Effect.sync(() => {
  process.exitCode = 1;
});

const printJson = (value: unknown) => Effect.sync(() => process.stdout.write(`${JSON.stringify(value)}\n`));

const url = (name: string, description: string) =>
  Flag.String(name).pipe(Flag.withDescription(description), Flag.optional);

const output = Flag.Literals("output", ["human", "json"]).pipe(
  Flag.withDescription("human: text for a person. json: one JSON document on standard output, for a script or an agent"),
  Flag.withDefault("human"),
);

const coreSuiteCommand = Command.make(
  "core-suite",
  {
    forwardedCli: url("forwarded-cli", "The command that starts the forwarded CLI, invoked as <command> <upstream-url> <args...>"),
    cliBlocking: url("cli-blocking", "The command that starts the blocking CLI fixture for interrupt grace and second-interrupt checks"),
    language: url("language", "The command that starts the language-surface JSON-lines adapter on standard input and output"),
    contextHttp: url("context-http", "The base URL of an HTTP API with per-request context authentication"),
    contextMcp: url("context-mcp", "The URL of an MCP server with per-request context authentication"),
    contextToken: url("context-token", "The bearer token accepted by --context-http and --context-mcp"),
    contextCaller: url("context-caller", "The caller name returned by fixture.context for --context-token"),
    deadline: Flag.Int("deadline").pipe(
      Flag.withDescription("The time, in milliseconds, that each check has to settle. A check that does not settle in this time fails"),
      Flag.withDefault(DEADLINE),
    ),
    output,
  },
  Effect.fn(function* (options) {
    const value = (option: Option.Option<string>) => (Option.isSome(option) ? option.value : undefined);
    const words = (option: Option.Option<string>) => value(option)?.split(/\s+/).filter((word) => word !== "");
    const hasContextSurface = Option.isSome(options.contextHttp) || Option.isSome(options.contextMcp);
    const hasContextAuth = Option.isSome(options.contextToken) && Option.isSome(options.contextCaller);
    if (hasContextSurface && !hasContextAuth) {
      yield* Console.error("Give --context-token and --context-caller whenever --context-http or --context-mcp is given.");
      return yield* fail;
    }
    if (!hasContextSurface && (Option.isSome(options.contextToken) || Option.isSome(options.contextCaller))) {
      yield* Console.error("--context-token and --context-caller need --context-http or --context-mcp.");
      return yield* fail;
    }
    const requestContext =
      hasContextSurface && Option.isSome(options.contextToken) && Option.isSome(options.contextCaller)
        ? {
            http: value(options.contextHttp),
            mcp: value(options.contextMcp),
            token: options.contextToken.value,
            caller: options.contextCaller.value,
          }
        : undefined;
    const results = yield* Effect.promise(() =>
      coreSuite({
        forwardedCli: words(options.forwardedCli),
        cliBlocking: words(options.cliBlocking),
        language: words(options.language),
        requestContext,
        deadline: options.deadline,
      }),
    );
    if (results.length === 0) {
      yield* Console.error("Give at least one check: --forwarded-cli, --cli-blocking, --language, --context-http or --context-mcp.");
      return yield* fail;
    }
    const failed = results.filter((result) => !result.passed).length;
    const warnings = results.filter((result) => result.warning === true).length;
    if (options.output === "json") {
      yield* printJson({ passed: results.length - failed, failed, warnings, checks: results });
      if (failed > 0) return yield* fail;
      return;
    }
    for (const result of results) {
      yield* Console.log(`${result.warning === true ? "!" : result.passed ? "✓" : "✗"} ${result.surface}: ${result.name} (${result.rule})${result.detail ? `\n    ${result.detail}` : ""}`);
    }
    yield* Console.log(`\n${results.length - failed} passed, ${failed} failed${warnings === 0 ? "" : `, ${warnings} with a warning`}.`);
    if (failed > 0) return yield* fail;
  }),
).pipe(Command.withDescription("Run AcidCat's internal contributor multi-core test harness."));

// Package runners, such as `pnpm` and `npx`, pass a `--` before the arguments of the program.
const args = process.argv.slice(2);
const programArguments = args[0] === "--" ? args.slice(1) : args;

Command.runWith(coreSuiteCommand, { version: packageJson.version })(programArguments).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
