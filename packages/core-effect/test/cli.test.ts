import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, watch } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Cause, Console, Effect, Exit, Layer, Schema, Stdio } from "effect";
import { Command, Flag, GlobalFlag } from "effect/cli";

import { App, Capability, Cli } from "../src/index.ts";
import { CliListing, decodeText } from "./decode.ts";
import { fixture } from "./fixture.ts";
import { run } from "./run.ts";
import type { Stoppable } from "./run.ts";
import { bundledProgram } from "./bundled-program.ts";
import { HOST_STILL_RUNNING, interruptedAfterTheRun } from "../../../test-support/interrupt-after-the-run.ts";
import { assertFinishesAfterTheInterrupt } from "../../../test-support/interrupt-while-serving.ts";

const commandLine = (file: string) => (t: Stoppable, ...args: string[]) => run(t, bundledProgram(file), ...args);

const cli = commandLine("test/fixture-cli.ts");
const cliWithFlag = commandLine("test/fixture-cli-flags.ts");

const cliWithRepeated = commandLine("test/fixture-cli-repeated.ts");

const cliWithInherited = commandLine("test/fixture-cli-inherited.ts");

const WITHOUT_GRACE = fileURLToPath(new URL("../../../test-support/without-interrupt-grace.ts", import.meta.url));

const toggle = (stdout: string) =>
  decodeText(CliListing, stdout)
    .flatMap((entry) => (entry.kind === "capability" ? [entry] : []))
    .find((entry) => entry.id === "fixture.toggle");

describe("the command line of an application", () => {
  test("a repeated flag with a $ref enum item parses its value and shows the enum in usage", async (t) => {
    const [parsed, list] = await Promise.all([
      cliWithRepeated(t, "probe", "plan", "--days", "mon"),
      cliWithRepeated(t, "listCatalog"),
    ]);
    assert.deepEqual(JSON.parse(parsed.stdout), { days: ["mon"] });
    assert.match(list.stdout, /"usage":"probe probe plan --days <mon\|tue>\.\.\. \[--hours <integer>\.\.\.\]"/);
  });

  test("a flag of the application decides the services of the capabilities, and the commands keep their exit codes", async (t) => {
    const [on, off, echo, unknown, missing] = await Promise.all([
      cliWithFlag(t, "listCatalog"),
      cliWithFlag(t, "--switch", "false", "listCatalog"),
      cliWithFlag(t, "--switch", "false", "fixture", "echo", "--text", "hi"),
      cliWithFlag(t, "--switch", "false", "nope"),
      cliWithFlag(t, "--switch", "false", "fixture", "echo"),
    ]);
    assert.equal(toggle(on.stdout)?.available, true);
    assert.equal(toggle(off.stdout)?.available, false);
    assert.deepEqual([echo.code, unknown.code, missing.code], [0, 2, 3]);
  });

  test("callCapability with input that is not JSON gives unavailable before invalid-input", async (t) => {
    const [unavailable, invalid] = await Promise.all([
      cliWithFlag(t, "--switch", "false", "callCapability", "fixture.toggle", "{bad"),
      cliWithFlag(t, "callCapability", "fixture.echo", "{bad"),
    ]);
    assert.deepEqual([unavailable.code, invalid.code], [4, 3]);
  });

  test("an interrupt as soon as a call holds cancels the call with exit code 130, and writes cancelled to standard error", async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "core-effect-cli-"));
    const interrupted = async (run: number) => {
      const marker = join(directory, `held-${run}`);
      const child = spawn(process.execPath, ["--import", WITHOUT_GRACE, bundledProgram("test/fixture-cli.ts"), "fixture", "hold", "--key", "k", "--marker", marker], { signal: t.signal, killSignal: "SIGKILL" });
      child.on("error", () => {});
      let stderr = "";
      child.stderr.setEncoding("utf-8").on("data", (chunk: string) => (stderr += chunk));
      const watcher = watch(directory, (_, name) => {
        if (name !== `held-${run}`) return;
        watcher.close();
        child.kill("SIGINT");
      });
      const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((resolve) => child.on("close", (...exit) => resolve(exit)));
      watcher.close();
      return { code, signal, stderr };
    };
    try {
      const runs = await Promise.all(Array.from({ length: 10 }, (_, run) => interrupted(run)));
      const cancelled = JSON.stringify({ kind: "cancelled", message: "The call was cancelled." });
      assert.deepEqual(runs, Array.from({ length: 10 }, () => ({ code: 130, signal: null, stderr: `${cancelled}\n` })));
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("a capability that finishes after a cancellation closes after the interrupt and exits with the code of its value, or with 130 at the end of the grace period of the program", async (t) => {
    await assertFinishesAfterTheInterrupt(t, bundledProgram("test/fixture-cli-finishing.ts"));
  });

  test("after the run of NodeCli.main has ended, an interrupt does not exit the process through the core", async (t) => {
    const ended = await interruptedAfterTheRun(t, [bundledProgram("test/fixture-cli.ts"), "fixture", "echo", "--text", "hi"]);
    assert.deepEqual(ended, { code: 0, signal: null, stderr: HOST_STILL_RUNNING });
  });

  test("a -- after the first argument is an argument", async (t) => {
    const [extra, value] = await Promise.all([
      cli(t, "fixture", "echo", "--text", "hi", "--"),
      cli(t, "fixture", "echo", "--text", "--"),
    ]);
    assert.deepEqual([extra.code, extra.stdout], [3, ""]);
    assert.deepEqual([value.code, JSON.parse(value.stdout)], [0, { text: "--" }]);
  });

  test("the help lists the aliases concisely, and a flag alias with --help gives the help of the alias", async (t) => {
    const [help, helloHelp] = await Promise.all([cli(t, "--help"), cli(t, "--hello", "--help")]);
    assert.match(help.stdout, /\nALIASES\n {2}--hello\n {2}broken-ticks \[flags\]\n {2}check <path> \[flags\]\n {2}echoes '<json>' \[--cursor <string>\] \[--max-age-ms <integer>\]\n {2}fixed-note \[flags\]\n {2}fixture \[flags\]\n {2}flagsets --endpoint <string> \[flags\]\n {2}flagsets-fixed \[flags\]\n {2}fmt <items>\.\.\.\n {2}format <text> \[flags\]\n {2}held-keys\n {2}list --count <integer> \[flags\]\n {2}notes '<json>'\n {2}notes add --text <string> \[flags\]\n {2}notes loud --text <string>\n {2}page <text>\n {2}pages --count <integer> \[flags\]\n {2}pick <fast\|slow> \[<label>\] \[flags\]\n {2}quick \[flags\]\n {2}raw '<json>'\n {2}read <text> \[flags\]\n {2}release --key <string>\n {2}review \[<label>\] \[flags\]\n {2}review record <text>\n {2}say --text <string>\n {2}shout hello\n {2}steps \[<steps>\.\.\.\] \[flags\]\n {2}ticks \[flags\]\n {2}ticks-to <count> \[flags\]\n$/);
    assert.doesNotMatch(help.stdout, /alias --hello/);
    assert.equal(helloHelp.stdout, "Usage: fixture --hello\n\nReturn the input text.\n");
  });

  test("a usage error of a flag alias shows the alias as the user gives it, and no other name selects the alias", async (t) => {
    const [unknownFlag, otherName] = await Promise.all([cli(t, "--hello", "--text", "x"), cli(t, "alias --hello")]);
    assert.equal(unknownFlag.code, 3);
    assert.equal(unknownFlag.stdout, "");
    assert.match(unknownFlag.stderr, /\nUSAGE\n {2}fixture --hello \[flags\]\n/);
    assert.match(unknownFlag.stderr, /Unrecognized flag: --text in command fixture --hello\n/);
    assert.equal(otherName.code, 2);
    assert.match(otherName.stderr, /Unknown subcommand "alias --hello" for "fixture"/);
  });

  test("a flag is a property of the input itself, not a name that every object inherits", async (t) => {
    const [fixed, changed, alias, command, missing] = await Promise.all([
      cliWithInherited(t, "go"),
      cliWithInherited(t, "go", "--constructor", '"changed"'),
      cliWithInherited(t, "go", "--toString", "x"),
      cliWithInherited(t, "probe", "name", "--constructor", "own", "--toString", "x"),
      cliWithInherited(t, "probe", "name", "--text", "no constructor"),
    ]);
    assert.deepEqual(JSON.parse(fixed.stdout), { constructor: "fixed" });
    assert.equal(changed.code, 3);
    assert.equal(alias.code, 3);
    assert.equal(command.code, 3);
    assert.equal(missing.code, 3);
  });

  test("a usage error writes the help and the error to standard error, and -h and --version go to standard output", async (t) => {
    const [unknownFlag, rootShort, commandShort, version] = await Promise.all([
      cli(t, "fixture", "echo", "--nope", "x"),
      cli(t, "-h"),
      cli(t, "fixture", "echo", "-h"),
      cli(t, "--version"),
    ]);
    assert.deepEqual([unknownFlag.code, unknownFlag.stdout], [3, ""]);
    assert.match(unknownFlag.stderr, /^Usage: fixture fixture echo --text <string>\n[\s\S]*Unrecognized flag: --nope/);
    assert.equal(rootShort.code, 0);
    assert.match(rootShort.stdout, /USAGE/);
    assert.equal(commandShort.code, 0);
    assert.match(commandShort.stdout, /^Usage: fixture fixture echo --text <string>\n/);
    assert.equal(version.code, 0);
    assert.match(version.stdout, /0\.0\.0/);
  });
});

const runInProcessWith = (app: App.App<never>, output: Cli.Output | undefined, ...args: string[]) =>
  Effect.gen(function* () {
    const stdout: string[] = [];
    const before = process.exitCode;
    process.exitCode = 0;
    yield* Cli.run(app, { name: "probe", version: "0.0.0", ...(output === undefined ? {} : { output }) }).pipe(
      Effect.provideService(Console.Console, { ...console, log: (text: string) => stdout.push(text) }),
      Effect.provide(Layer.provideMerge(Layer.effect(Stdio.Stdio, Effect.map(Effect.service(Stdio.Stdio), (stdio) => ({ ...stdio, args: Effect.succeed(args) }))), NodeServices.layer)),
    );
    const code = process.exitCode;
    process.exitCode = before;
    return { code, stdout: stdout.join("\n") };
  });

const runInProcess = (app: App.App<never>, ...args: string[]) => runInProcessWith(app, undefined, ...args);

test("the description of the command line is the option, else the description of the application, else its title", () => {
  const options = { name: "fixture", version: "0.0.0" };
  assert.equal(Cli.command(fixture, { ...options, description: "Own." }).description, "Own.");
  assert.equal(Cli.command(fixture, options).description, fixture.description);
  assert.equal(Cli.command({ ...fixture, description: undefined }, options).description, fixture.title);
});

test("App.alias writes options.cli, with one default command alias at most", () => {
  const ping = Capability.make({ id: "probe.ping", description: "Ping.", audience: ["cli"], run: () => Effect.succeed(null) });
  const write = (aliases: { readonly [name: string]: App.Alias }) =>
    App.document(App.make({ targets: { cli: { surfaces: ["cli"], cli: { aliases } } }, capabilities: [ping] })).targets.cli?.options;
  assert.deepEqual(write({ ping: App.aliasDefault(ping), "--ping": App.alias(ping) }), {
    cli: { aliases: { ping: { capability: "probe.ping" }, "--ping": { capability: "probe.ping" } }, default: "ping" },
  });
  assert.throws(() => write({ ping: App.aliasDefault(ping), pong: App.aliasDefault(ping) }), /the aliases ping, pong are all default aliases/);
  assert.throws(() => write({ "--ping": App.aliasDefault(ping) }), /the default alias --ping is a flag alias/);
});

test("a long flag with a one-letter name takes the next argument as its value, before or after a positional value", async () => {
  const Trial = Schema.Struct({ name: Schema.String, x: Schema.optionalKey(Schema.String) });
  const trial = Capability.make({ id: "probe.trial", description: "Give the input.", audience: ["cli"], input: Trial, output: Trial, run: Effect.succeed });
  const app = App.make({ targets: { cli: { surfaces: ["cli"], cli: { aliases: { trial: App.aliasArguments(trial, ["name"]) } } } }, capabilities: [trial] });
  const expected = { code: 0, stdout: JSON.stringify({ name: "a", x: "b" }) };
  assert.deepEqual(await Effect.runPromise(runInProcess(app, "trial", "--x", "b", "a")), expected);
  assert.deepEqual(await Effect.runPromise(runInProcess(app, "trial", "a", "--x", "b")), expected);
});

test("the command line calls a page output once for each page that --limit needs, and a failure on a page is the outcome", async () => {
  const limits: number[] = [];
  const Busy = Schema.TaggedStruct("Busy", {});
  const numbers = Capability.make({
    id: "probe.numbers",
    description: "List the numbers from 1, with no end.",
    audience: ["cli"],
    input: Schema.Struct({
      limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10 }))),
      cursor: Schema.optionalKey(Schema.String),
      refuse: Schema.optionalKey(Schema.String),
    }),
    output: Schema.Struct({ items: Schema.Array(Schema.Int), nextCursor: Schema.NullOr(Schema.String) }),
    failures: [Busy],
    run: ({ limit = 10, cursor = "0", refuse }) => {
      limits.push(limit);
      if (cursor === refuse) return Effect.fail(Busy.make({}));
      const last = Number(cursor) + limit;
      return Effect.succeed({ items: Array.from({ length: limit }, (_, index) => last - limit + index + 1), nextCursor: String(last) });
    },
  });
  const app = App.make({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [numbers] });
  const capped = await Effect.runPromise(runInProcess(app, "probe", "numbers", "--limit", "25"));
  assert.deepEqual(limits, [10, 10, 5]);
  assert.deepEqual(capped, { code: 0, stdout: JSON.stringify({ items: Array.from({ length: 25 }, (_, index) => index + 1), nextCursor: "25" }) });
  const refused = await Effect.runPromise(runInProcess(app, "probe", "numbers", "--limit", "25", "--refuse", "10"));
  assert.deepEqual(refused, { code: 1, stdout: JSON.stringify({ _tag: "Busy" }) });
});

test("the command line stops when it starts if an alias breaks a rule", () => {
  const ping = Capability.make({ id: "probe.ping", description: "Ping.", audience: ["cli"], run: () => Effect.succeed(null) });
  const appOf = (aliases: { readonly [name: string]: unknown }) =>
    App.make({ targets: { cli: { surfaces: ["cli"], options: { cli: { aliases } } } }, capabilities: [ping] });
  const options = { name: "probe", version: "0.0.0" };
  assert.throws(() => Cli.command(appOf({ "--help": { capability: "probe.ping" } }), options), /the alias --help has the name of a flag/);
  assert.throws(() => Cli.command(appOf({ "probe ping": { capability: "probe.ping" } }), options), /the alias probe ping has the path of the command of a capability/);
  assert.throws(() => Cli.command(appOf({ gone: { capability: "probe.gone" } }), options), /the alias gone refers to probe.gone/);
  assert.doesNotThrow(() => Cli.command(appOf({ ping: { capability: "probe.ping" } }), options));
  assert.doesNotThrow(() => Cli.command(appOf({ probe: { capability: "probe.ping" } }), options));
});

test("the command line stops when it starts if a flag alias, or a flag of the default alias, has the name of a global flag", async () => {
  const Input = Schema.Struct({ switch: Schema.optionalKey(Schema.Boolean), text: Schema.optionalKey(Schema.String) });
  const ping = Capability.make({ id: "probe.ping", description: "Ping.", audience: ["cli"], input: Input, run: () => Effect.succeed(null) });
  const switchFlag = GlobalFlag.Setting("switch")({ flag: Flag.Boolean("switch") });
  const start = (cli: { readonly aliases: { readonly [name: string]: { readonly capability: string } }; readonly default?: string }) => {
    const app = App.make({ targets: { cli: { surfaces: ["cli"], options: { cli } } }, capabilities: [ping] });
    const command = Cli.command(app, { name: "probe", version: "0.0.0" }).pipe(Command.withGlobalFlags([switchFlag]));
    return Effect.runPromiseExit(Cli.runCommand(command, { version: "0.0.0" }).pipe(Effect.provide(NodeServices.layer)));
  };
  for (const name of ["--log-level", "--completions", "--switch", "--no-switch"]) {
    const exit = await start({ aliases: { [name]: { capability: "probe.ping" } } });
    assert.ok(Exit.isFailure(exit), `${name} stops the command line`);
    assert.match(Cause.pretty(exit.cause), new RegExp(`The alias ${name} has the name of a flag of the command line`));
  }
  const exit = await start({ aliases: { ping: { capability: "probe.ping" } }, default: "ping" });
  assert.ok(Exit.isFailure(exit), "the flag --switch of the default alias stops the command line");
  assert.match(Cause.pretty(exit.cause), /The default alias ping has the flag --switch, which is a flag of the command line/);
});

test("the path of a capability must not be the start of the path of another capability", () => {
  const capability = (id: string) => Capability.make({ id, description: id, audience: ["cli"], run: () => Effect.succeed(null) });
  const appOf = (...ids: string[]) => App.make({ targets: { cli: { surfaces: ["cli"] } }, capabilities: ids.map(capability) });
  const options = { name: "aircon", version: "0.0.0" };
  assert.throws(() => Cli.command(appOf("aircon.status", "aircon.status.get"), options), /The command aircon status is also the start of the command aircon status get/);
  assert.throws(() => Cli.command(appOf("aircon.status.get", "aircon"), options), /The command aircon is also the start of the command aircon status get/);
  assert.doesNotThrow(() => Cli.command(appOf("aircon.status.get", "aircon.statusbar.get", "aircon.power.set"), options));
});

test("root --help hides watchEvent when the target has no events, while watchEvent of an unknown event still exits with 2", async () => {
  const ping = Capability.make({ id: "probe.ping", description: "Ping.", audience: ["cli"], run: () => Effect.succeed(null) });
  const app = App.make({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [ping] });
  const help = await Effect.runPromise(runInProcess(app, "--help"));
  assert.equal(help.code, 0);
  assert.doesNotMatch(help.stdout, /\bwatchEvent\b/);
  const unknown = await Effect.runPromise(runInProcess(app, "watchEvent", "probe.missing"));
  assert.equal(unknown.code, 2);
});

test("flagCase exact keeps verbatim names while kebab converts camelCase/snake_case and validates collisions", async () => {
  const options = { name: "probe", version: "0.0.0" };
  const Input = Schema.Struct({ retryAfterSeconds: Schema.optionalKey(Schema.Int), snake_case: Schema.optionalKey(Schema.String) });
  const ping = Capability.make({
    id: "probe.ping",
    description: "Ping.",
    audience: ["cli"],
    input: Input,
    output: Input,
    run: (input) => Effect.succeed(input),
  });
  const exactApp = App.make({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [ping] });
  const exactOk = await Effect.runPromise(runInProcess(exactApp, "probe", "ping", "--retryAfterSeconds", "5", "--snake_case", "ok"));
  assert.deepEqual(exactOk, { code: 0, stdout: JSON.stringify({ retryAfterSeconds: 5, snake_case: "ok" }) });

  const kebabApp = App.make({ targets: { cli: { surfaces: ["cli"], options: { cli: { flagCase: "kebab" } } } }, capabilities: [ping] });
  const kebabOk = await Effect.runPromise(runInProcess(kebabApp, "probe", "ping", "--retry-after-seconds", "5", "--snake-case", "ok"));
  assert.deepEqual(kebabOk, { code: 0, stdout: JSON.stringify({ retryAfterSeconds: 5, snake_case: "ok" }) });
  const kebabReject = await Effect.runPromise(runInProcess(kebabApp, "probe", "ping", "--retryAfterSeconds", "5"));
  assert.deepEqual(kebabReject, { code: 3, stdout: "" });

  const badProp = Capability.make({
    id: "probe.bad",
    description: "Bad prop.",
    audience: ["cli"],
    input: Schema.Struct({ _leading: Schema.String }),
    run: () => Effect.succeed(null),
  });
  assert.throws(
    () => Cli.command(App.make({ targets: { cli: { surfaces: ["cli"], options: { cli: { flagCase: "kebab" } } } }, capabilities: [badProp] }), options),
    /_leading.*not a valid flag name/,
  );
  const colliding = Capability.make({
    id: "probe.collide",
    description: "Colliding props.",
    audience: ["cli"],
    input: Schema.Struct({ maxAge: Schema.optionalKey(Schema.Int), max_age: Schema.optionalKey(Schema.Int) }),
    run: () => Effect.succeed(null),
  });
  assert.throws(
    () => Cli.command(App.make({ targets: { cli: { surfaces: ["cli"], options: { cli: { flagCase: "kebab" } } } }, capabilities: [colliding] }), options),
    /both give the CLI flag --max-age/,
  );
});

test("App.formatFailure shares failure formatting across capabilities, respects per-capability overrides, and validates startup errors", async () => {
  const Offline = Schema.TaggedStruct("Offline", { since: Schema.optionalKey(Schema.String) });
  const Unused = Schema.TaggedStruct("Unused", {});
  const first = Capability.make({
    id: "probe.first",
    description: "First.",
    audience: ["cli"],
    failures: [Offline],
    run: () => Effect.fail(Offline.make({ since: "10:00" })),
  });
  const second = Capability.make({
    id: "probe.second",
    description: "Second.",
    audience: ["cli"],
    failures: [Offline],
    run: () => Effect.fail(Offline.make({ since: "11:00" })),
  });
  const app = App.make({ targets: { cli: { surfaces: ["cli"] } }, capabilities: [first, second] });
  const shared = App.formatFailure(Offline, ({ since }, ui) => `${ui.error("shared-offline")} ${since ?? ""}`);
  const runHuman = (formats: readonly App.Format[], ...args: string[]) =>
    Effect.runPromise(runInProcessWith(app, { flags: [{ names: ["--human"], form: "human" }], formats }, "--human", ...args));

  const formats = [
    shared,
    App.format(second, { failures: { Offline: ({ since }) => `override-offline ${since ?? ""}` } }),
  ];
  assert.deepEqual(await runHuman(formats, "probe", "first"), { code: 1, stdout: "shared-offline 10:00" });
  assert.deepEqual(await runHuman(formats, "probe", "second"), { code: 1, stdout: "override-offline 11:00" });
  assert.throws(
    () => Cli.command(app, { name: "probe", version: "0.0.0", output: { formats: [shared, shared] } }),
    /two failure formats for Offline/,
  );
  assert.throws(
    () => Cli.command(app, { name: "probe", version: "0.0.0", output: { formats: [App.formatFailure(Unused, () => "unused")] } }),
    /failure format of Unused.*not in the target/,
  );
});

test("the command line stops at startup if a flag set is invalid or collides with an output flag", () => {
  const run = Capability.make({
    id: "probe.run",
    description: "Run.",
    audience: ["cli"],
    input: Schema.Struct({ webhook: Schema.optionalKey(Schema.Struct({ cert: Schema.String })) }),
    run: () => Effect.succeed(null),
  });
  const makeApp = (flagSets: Record<string, Record<string, { readonly primary?: string }>>) =>
    App.make({ targets: { cli: { surfaces: ["cli"], cli: { flagSets } } }, capabilities: [run] });
  assert.throws(() => Cli.command(makeApp({ "probe.missing": { webhook: {} } }), { name: "probe", version: "0.0.0" }), /not a capability/);
  assert.throws(
    () => Cli.command(makeApp({ "probe.run": { webhook: {} } }), { name: "probe", version: "0.0.0", output: { flags: [{ names: ["--webhook-cert"], form: "json" }] } }),
    /--webhook-cert/,
  );
});
