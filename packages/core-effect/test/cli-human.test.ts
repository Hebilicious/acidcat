import assert from "node:assert/strict";
import { test } from "node:test";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Cause, Console, Effect, Exit, Layer, Schema, Sink, Stdio, Stream } from "effect";
import { Command, Flag, GlobalFlag } from "effect/cli";

import { App, Capability, Cli, Event } from "../src/index.ts";

const Level = Schema.Struct({ level: Schema.Number });
const Empty = Schema.TaggedStruct("Empty", {});

const level = Capability.make({
  id: "probe.level",
  description: "Read the level.",
  audience: ["cli"],
  output: Level,
  failures: [Empty],
  run: () => Effect.succeed({ level: 3 }),
});

const fill = Capability.make({
  id: "probe.fill",
  description: "Fill the probe.",
  audience: ["cli"],
  input: Schema.Struct({ litres: Schema.Number }),
  failures: [Empty],
  run: ({ litres }) => (litres > 0 ? Effect.succeed(null) : Effect.fail(Empty.make({}))),
});

const last = Capability.make({ id: "probe.last", description: "Give the last level, or null.", audience: ["cli"], output: Schema.NullOr(Level), run: () => Effect.succeed(null) });

const report = Capability.make({
  id: "probe.report",
  description: "Give the text as a report.",
  audience: ["cli"],
  input: Schema.Struct({ text: Schema.String }),
  output: App.withJsonSchema(Schema.String, { type: "string", contentMediaType: "text/plain" }),
  run: ({ text }) => Effect.succeed(text),
});

const quote = Capability.make({ id: "probe.quote", description: "Give the text.", audience: ["cli"], input: Schema.Struct({ text: Schema.String }), output: Schema.String, run: ({ text }) => Effect.succeed(text) });

const tick = Event.make({ id: "probe.tick", description: "Give one tick, then end.", audience: ["cli"], subscribe: () => Stream.make({ data: {} }) });

const probe = App.make({ targets: { cli: { surfaces: ["cli"], cli: { aliases: { "--now": App.alias(level) } } } }, capabilities: [level, fill, last, report, quote], events: [tick] });

const runWithDocuments = (output: Cli.Output | undefined, args: readonly string[], stdoutIsTerminal = false) =>
  Effect.gen(function* () {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const documents: string[] = [];
    const captured = { ...console, log: (text: string) => stdout.push(text), error: (text: string) => stderr.push(text) };
    const written = (chunk: string | Uint8Array) => Effect.sync(() => documents.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk)));
    const stdio = Layer.effect(
      Stdio.Stdio,
      Effect.map(Effect.service(Stdio.Stdio), (stdio) => ({ ...stdio, args: Effect.succeed(args), stdout: () => Sink.forEach(written) })),
    );
    const before = process.exitCode;
    process.exitCode = 0;
    yield* Cli.run(probe, { name: "probe", version: "0.0.0", output }).pipe(
      Effect.provideService(Console.Console, captured),
      Effect.provideService(Cli.Terminal, { stdoutIsTerminal, environment: { NO_COLOR: "1" } }),
      Effect.provide(Layer.provideMerge(stdio, NodeServices.layer)),
    );
    const code = process.exitCode;
    process.exitCode = before;
    return { code, stdout: stdout.join("\n"), stderr: stderr.join("\n"), documents };
  });

const runWith = (output: Cli.Output | undefined, args: readonly string[], stdoutIsTerminal = false) =>
  Effect.map(runWithDocuments(output, args, stdoutIsTerminal), ({ code, stdout, stderr }) => ({ code, stdout, stderr }));

const runHuman = (formats: readonly App.Format[], ...args: string[]) => runWith({ default: "auto", formats }, args, true);

test("a formatter that throws, or a value that does not decode, gives the generic layout with the same exit code", async () => {
  const throws = App.format(level, () => {
    throw new Error("The formatter breaks.");
  });
  const otherSchema = App.format({ ...level, output: Schema.Struct({ name: Schema.String }) }, ({ name }) => name);
  const [thrown, notDecoded, formatted] = await Effect.runPromise(
    Effect.all([
      runHuman([throws], "probe", "level"),
      runHuman([otherSchema], "probe", "level"),
      runHuman([App.format(level, ({ level }) => `level ${level}`)], "probe", "level"),
    ]),
  );
  assert.deepEqual(thrown, { code: 0, stdout: "level  3", stderr: "" });
  assert.deepEqual(notDecoded, { code: 0, stdout: "level  3", stderr: "" });
  assert.deepEqual(formatted, { code: 0, stdout: "level 3", stderr: "" });
});

test("the formatter of an event with no payload schema gets an empty object, and an empty text writes nothing", async () => {
  const seen: unknown[] = [];
  const [ticked, empty] = await Effect.runPromise(
    Effect.all([
      runHuman(
        [
          App.format(tick, (payload) => {
            seen.push(payload);
            return "tick!";
          }),
        ],
        "watchEvent",
        "probe.tick",
      ),
      runHuman([App.format(level, () => "")], "probe", "level"),
    ]),
  );
  assert.deepEqual(ticked, { code: 0, stdout: "tick!", stderr: "" });
  assert.deepEqual(seen, [{}]);
  assert.deepEqual(empty, { code: 0, stdout: "", stderr: "" });
});

test("the command line stops when it starts if two formats have one id, or a format is not in the target", () => {
  const options = (formats: readonly App.Format[]) => ({ name: "probe", version: "0.0.0", output: { formats } });
  const format = App.format(level, ({ level }) => String(level));
  assert.throws(() => Cli.command(probe, options([format, format])), /There are two formats for probe.level/);
  const hidden = Capability.make({ id: "probe.hidden", description: "Hide.", audience: ["mcp"], run: () => Effect.succeed(null) });
  assert.throws(() => Cli.command(probe, options([App.format(hidden, () => "")])), /probe.hidden refers to a capability that is not in the target/);
  assert.throws(() => App.format(level, { failures: Object.fromEntries([["Bogus", () => "x"]]) }), /The capability probe.level has no failure Bogus\./);
});

test("the generic layout writes objects, tables and other arrays", () => {
  const value = {
    name: "unit",
    on: true,
    rooms: ["hall", "kitchen"],
    target: { celsius: 22, fan: null, empty: {} },
    readings: [
      { at: "07:00", celsius: 21.5 },
      { at: "08:00", humidity: 40 },
    ],
    events: [{ kind: "start", details: { by: "timer" } }, "stop", []],
    none: [],
    notes: [{ label: "a", note: null }],
  };
  const expected = [
    "name   unit",
    "on     true",
    "rooms  hall, kitchen",
    "target:",
    "  celsius  22",
    "  fan      null",
    "  empty:",
    "    (empty)",
    "readings:",
    "  at     celsius  humidity",
    "  07:00  21.5",
    "  08:00           40",
    "events:",
    "  - kind  start",
    "    details:",
    "      by  timer",
    "  - stop",
    "  - (none)",
    "none   (none)",
    "notes:",
    "  label  note",
    "  a      null",
  ].join("\n");
  assert.equal(Cli.layout(value), expected);
  assert.equal(Cli.layout(null), "");
});

const LEVEL_JSON = JSON.stringify({ level: 3 }, null, 2);

const LEVEL_TEXT = "level  3";

test("without the option output, the command line writes JSON, with an indent of 2 on a terminal, and --output is an unknown argument", async () => {
  const [json, unknown] = await Effect.runPromise(Effect.all([runWith(undefined, ["probe", "level"], true), runWith(undefined, ["--output", "human", "probe", "level"], true)]));
  assert.deepEqual(json, { code: 0, stdout: LEVEL_JSON, stderr: "" });
  assert.deepEqual([unknown.code, unknown.stdout], [2, ""]);
});

test("an output flag can take -h, an output flag with no value writes its error to standard error, and the help lists the output flags", async () => {
  const output: Cli.Output = {
    default: "json",
    flags: [
      { names: ["-h", "--human"], form: "human" },
      { names: ["--json", "--no-human"], form: "json" },
      { names: ["--format", "-f"], values: { text: "human", json: "json" } },
    ],
  };
  const [short, missing, help] = await Effect.runPromise(
    Effect.all([runWith(output, ["-h", "probe", "level"]), runWith(output, ["probe", "level", "-f"]), runWith(output, ["--help"])]),
  );
  assert.deepEqual(short, { code: 0, stdout: LEVEL_TEXT, stderr: "" });
  assert.deepEqual(missing, { code: 3, stdout: "", stderr: "The option -f must be json or text." });
  assert.equal(help.code, 0);
  assert.match(help.stdout, /USAGE/);
  assert.doesNotMatch(help.stdout, /--help, -h/);
  assert.match(
    help.stdout,
    /\n\nOUTPUT FLAGS\n {2}-h, --human {2}Write the human form\.\n {2}--json, --no-human {2}Write JSON\.\n {2}--format, -f <json\|text> {2}The form of the output: json is JSON and text is the human form\.$/,
  );
});

test("the command line stops when it starts if an output flag has the name of a flag of effect/cli or of the application", async () => {
  const switchFlag = GlobalFlag.Setting("switch")({ flag: Flag.Boolean("switch") });
  const start = (name: string) => {
    const command = Cli.command(probe, { name: "probe", version: "0.0.0", output: { flags: [{ names: [name], form: "json" }] } }).pipe(Command.withGlobalFlags([switchFlag]));
    return Effect.runPromiseExit(Cli.runCommand(command, { version: "0.0.0" }).pipe(Effect.provide(NodeServices.layer)));
  };
  for (const name of ["--log-level", "--completions", "--switch", "--no-switch"]) {
    const exit = await start(name);
    assert.ok(Exit.isFailure(exit), `${name} stops the command line`);
    assert.match(Cause.pretty(exit.cause), new RegExp(`The output flag ${name} has the same name as a flag of the command line`));
  }
});

test("auto gives the human form only at a terminal", async () => {
  const results = await Effect.runPromise(Effect.all([runWith({ default: "auto" }, ["probe", "level"], true), runWith({ default: "auto" }, ["probe", "level"])]));
  assert.deepEqual(
    results.map(({ stdout }) => stdout),
    [LEVEL_TEXT, JSON.stringify({ level: 3 })],
  );
});

test("when standard output is not a terminal, the JSON form writes a value, a failure and the list on one line", async () => {
  const [value, failure, list] = await Effect.runPromise(Effect.all([runWith(undefined, ["probe", "level"]), runWith(undefined, ["probe", "fill", "--litres", "0"]), runWith(undefined, ["listCatalog"])]));
  assert.deepEqual(value, { code: 0, stdout: JSON.stringify({ level: 3 }), stderr: "" });
  assert.deepEqual(failure, { code: 1, stdout: JSON.stringify({ _tag: "Empty" }), stderr: "" });
  assert.equal(list.code, 0);
  assert.equal(list.stdout, JSON.stringify(JSON.parse(list.stdout)));
});

test("the command line stops when it starts if an output flag has the name of a flag of watchEvent, an alias or an input", () => {
  const fails = (names: readonly string[], message: string) =>
    assert.throws(() => Cli.command(probe, { name: "probe", version: "0.0.0", output: { flags: [{ names, form: "json" }] } }), { message });
  fails(["--cursor"], "The output flag --cursor has the same name as the flag --cursor of watch.");
  fails(["--now"], "The output flag --now has the same name as the flag alias --now.");
  fails(["--litres"], "The output flag --litres has the same name as a flag of the capability probe.fill.");
});

test("a capability with no output schema writes nothing in each form, and one whose output schema allows null writes null", async () => {
  const human: Cli.Output = { flags: [{ names: ["-h"], form: "human" }] };
  const [json, text, nullable] = await Effect.runPromise(
    Effect.all([runWith(human, ["probe", "fill", "--litres", "1"]), runWith(human, ["-h", "probe", "fill", "--litres", "1"]), runWith(undefined, ["probe", "last"])]),
  );
  assert.deepEqual(json, { code: 0, stdout: "", stderr: "" });
  assert.deepEqual(text, { code: 0, stdout: "", stderr: "" });
  assert.deepEqual(nullable, { code: 0, stdout: "null", stderr: "" });
});

const DOCUMENT = 'say "hi" \\ to\nété 日本';

test("a document is written as it is in each form, and a string with no media type is JSON", async () => {
  const output: Cli.Output = { flags: [{ names: ["-h"], form: "human" }], formats: [App.format(report, () => "formatted")] };
  for (const text of [DOCUMENT, ""]) {
    const results = await Effect.runPromise(
      Effect.all([runWithDocuments(output, ["probe", "report", "--text", text]), runWithDocuments(output, ["-h", "probe", "report", "--text", text])]),
    );
    for (const result of results) assert.deepEqual(result, { code: 0, stdout: "", stderr: "", documents: [text] });
  }
  const quoted = await Effect.runPromise(runWithDocuments(undefined, ["probe", "quote", "--text", DOCUMENT]));
  assert.deepEqual(quoted, { code: 0, stdout: JSON.stringify(DOCUMENT), stderr: "", documents: [] });
});
