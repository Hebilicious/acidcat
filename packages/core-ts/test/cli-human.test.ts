import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";

import { cliLayout } from "../src/cli-human.ts";
import { cliAlias, cliFormat, defineApp, defineCapability, defineEvent, fail, verdict, runCli } from "../src/index.ts";
import type { CliForm, CliFormat, CliOutput, ToJsonSchema } from "../src/index.ts";

const Probe = z.object({ name: z.string(), celsius: z.number() });
const Broken = z.object({ _tag: z.literal("Broken"), part: z.string() });

const read = defineCapability({
  id: "probe.read",
  description: "Read the probe.",
  audience: ["cli"],
  input: z.object({ broken: z.boolean().optional() }),
  output: Probe,
  failures: { Broken },
  run: ({ broken }) => (broken === true ? fail({ _tag: "Broken", part: "sensor" }) : verdict.positive({ name: "attic", celsius: 21 })),
});

const clock = defineCapability({ id: "probe.clock", description: "Read the clock of the probe.", audience: ["cli"], output: z.date(), run: () => verdict.positive(new Date(0)) });

const reset = defineCapability({ id: "probe.reset", description: "Reset the probe.", audience: ["cli"], run: () => verdict.positive(null) });

const last = defineCapability({ id: "probe.last", description: "Give the last reading, or null.", audience: ["cli"], output: Probe.nullable(), run: () => verdict.positive(null) });

const report = defineCapability({
  id: "probe.report",
  description: "Give the text as a report.",
  audience: ["cli"],
  input: z.object({ text: z.string() }),
  output: z.string().meta({ contentMediaType: "text/plain" }),
  run: ({ text }) => verdict.positive(text),
});

const quote = defineCapability({ id: "probe.quote", description: "Give the text.", audience: ["cli"], input: z.object({ text: z.string() }), output: z.string(), run: ({ text }) => verdict.positive(text) });

const tick = defineEvent({
  id: "probe.tick",
  description: "A tick of the probe occurred.",
  audience: ["cli"],
  async *subscribe() {
    yield { data: {} };
  },
});

const app = defineApp({ targets: { cli: { surfaces: ["cli"], cli: { aliases: { "--now": cliAlias(clock) } } } }, capabilities: [read, clock, reset, last, report, quote], events: [tick] });

const toJsonSchema: ToJsonSchema = (schema) => {
  if (!(schema instanceof z.ZodType)) throw new Error("The probe has only Zod schemas.");
  return z.toJSONSchema(schema, { unrepresentable: "any" });
};

const runWith = async (output: CliOutput | undefined, args: readonly string[], terminal?: CliForm, pretty?: boolean) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(app, { name: "probe", version: "0.0.0", context: {}, toJsonSchema, output }, args, {
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
    output: terminal,
    pretty,
  });
  return { code, out, err };
};

const run = async (formats: readonly CliFormat[], args: readonly string[]) => await runWith({ default: "auto", formats }, args, "human");

const writes = async (formats: readonly CliFormat[], ...args: string[]) => (await run(formats, args)).out;

const cli = async (formats: readonly CliFormat[], ...args: string[]) => {
  const { code, out } = await run(formats, args);
  return { code, stdout: out.join("\n") };
};

test("a formatter that throws, and a value that does not decode, give the generic layout with the same exit code", async () => {
  const throwing = [
    cliFormat(read, {
      value: () => {
        throw new Error("The formatter failed.");
      },
      failures: {
        Broken: () => {
          throw new Error("The formatter failed.");
        },
      },
    }),
    cliFormat(clock, () => "a date"),
  ];
  assert.deepEqual(await cli(throwing, "probe", "read"), { code: 0, stdout: "name     attic\ncelsius  21" });
  assert.deepEqual(await cli(throwing, "probe", "read", "--broken"), { code: 1, stdout: "_tag  Broken\npart  sensor" });
  assert.deepEqual(await cli(throwing, "probe", "clock"), { code: 0, stdout: "1970-01-01T00:00:00.000Z" }, "the JSON form of a date is not a date");
});

test("the formatter of an event with no payload schema gets an empty object, and an empty text writes nothing", async () => {
  assert.deepEqual(await writes([cliFormat(tick, () => "tick!")], "watch", "probe.tick"), ["tick!"]);
  assert.deepEqual(await writes([cliFormat(read, () => "")], "probe", "read"), []);
});

test("two formats for one id, and a formatter of an unknown failure, are errors", async () => {
  await assert.rejects(cli([cliFormat(read, () => "one"), cliFormat(read, () => "two")], "probe", "read"), /Two formats are for probe\.read/);
  assert.throws(() => cliFormat(read, { failures: Object.fromEntries([["Bogus", () => "x"]]) }), /The capability probe\.read has no failure Bogus\./);
});

test("a formatter has the types of the value and the failures of its capability", () => {
  const wrong = () => [
    // @ts-expect-error probe.read has no failure Brokn.
    cliFormat(read, { failures: { Brokn: () => "" } }),
    // @ts-expect-error probe.clock has no failures.
    cliFormat(clock, { failures: { Bogus: () => "" } }),
    // @ts-expect-error The value of probe.read has no property kelvin.
    cliFormat(read, (probe) => String(probe.kelvin)),
  ];
  void wrong;
});

test("the generic layout writes nested objects, tables and other arrays", () => {
  const value = {
    name: "attic",
    on: true,
    tags: ["roof", "dry"],
    limits: { low: 5, high: null, alarms: [] },
    readings: [
      { at: "07:00", celsius: 18.5 },
      { at: "12:00", celsius: 24, note: ["sun", "open"] },
    ],
    log: [{ event: "start", detail: { by: "timer" } }, "restart"],
    extra: {},
    notes: [{ label: "a", note: null }],
  };
  assert.equal(
    cliLayout(value),
    [
      "name  attic",
      "on    true",
      "tags  roof, dry",
      "limits:",
      "  low     5",
      "  high    null",
      "  alarms  (none)",
      "readings:",
      "  at     celsius  note",
      "  07:00  18.5",
      "  12:00  24       sun, open",
      "log:",
      "  - event  start",
      "    detail:",
      "      by  timer",
      "  - restart",
      "extra:",
      "  (empty)",
      "notes:",
      "  label  note",
      "  a      null",
    ].join("\n"),
  );
  assert.equal(cliLayout(null), "");
});

const PROBE_JSON = JSON.stringify({ name: "attic", celsius: 21 });

const PROBE_TEXT = "name     attic\ncelsius  21";

test("without the option output, the command line writes JSON, also on a terminal, and --output is an unknown argument", async () => {
  assert.deepEqual(await runWith(undefined, ["probe", "read"], "human"), { code: 0, out: [PROBE_JSON], err: [] });
  assert.deepEqual(await runWith(undefined, ["--output", "human", "probe", "read"], "human"), { code: 2, out: [], err: ["There is no command human probe read."] });
});

test("output flags are anywhere in the arguments, the last one wins, and an output flag can take -h", async () => {
  const output: CliOutput = {
    default: "json",
    flags: [
      { names: ["-h", "--human"], form: "human" },
      { names: ["--json", "--no-human"], form: "json" },
      { names: ["--format", "-f"], values: { text: "human", json: "json" } },
    ],
  };
  assert.deepEqual(await runWith(output, ["-h", "probe", "read"]), { code: 0, out: [PROBE_TEXT], err: [] });
  assert.deepEqual(await runWith(output, ["probe", "read", "--human", "--json"]), { code: 0, out: [PROBE_JSON], err: [] });
  assert.deepEqual(await runWith(output, ["probe", "read", "--format=text"]), { code: 0, out: [PROBE_TEXT], err: [] });
  assert.deepEqual(await runWith(output, ["probe", "read", "-f"]), { code: 3, out: [], err: ["The option -f must be json or text."] });
  const help = await runWith(output, ["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.out.join("\n"), /^Usage: probe <command> \[flags\]$/m);
  assert.match(
    help.out.join("\n"),
    /\n\nOutput:\n {2}-h, --human {2}Write the human form\.\n {2}--json, --no-human {2}Write JSON\.\n {2}--format, -f <json\|text> {2}The form of the output: json is JSON and text is the human form\.$/,
  );
});

test("auto gives the human form only on a terminal", async () => {
  assert.deepEqual(await runWith({ default: "auto" }, ["probe", "read"], "human"), { code: 0, out: [PROBE_TEXT], err: [] });
  assert.deepEqual(await runWith({ default: "auto" }, ["probe", "read"]), { code: 0, out: [PROBE_JSON], err: [] });
});

test("the JSON form writes a value, a failure and the list on one line, and on a terminal it writes the value with an indent of 2", async () => {
  assert.deepEqual(await runWith(undefined, ["probe", "read", "--broken"]), { code: 1, out: [JSON.stringify({ _tag: "Broken", part: "sensor" })], err: [] });
  const { code, out } = await runWith(undefined, ["list"]);
  assert.equal(code, 0);
  assert.equal(out.length, 1);
  assert.equal(out[0], JSON.stringify(JSON.parse(out[0] ?? "")));
  assert.deepEqual(await runWith(undefined, ["probe", "read"], undefined, true), { code: 0, out: ['{\n  "name": "attic",\n  "celsius": 21\n}'], err: [] });
});

test("the command line stops when it starts if an output flag has the name of a flag of watch, an alias or an input", async () => {
  const fails = (names: readonly string[], message: string) => assert.rejects(runWith({ flags: [{ names, form: "json" }] }, ["probe", "read"]), { message });
  await fails(["--cursor"], "The output flag --cursor has the same name as the flag --cursor of watch.");
  await fails(["--now"], "The output flag --now has the same name as the flag alias --now.");
  await fails(["--broken"], "The output flag --broken has the same name as a flag of the capability probe.read.");
});

test("a capability with no output schema writes nothing in each form, and one whose output schema allows null writes null", async () => {
  const human: CliOutput = { flags: [{ names: ["-h"], form: "human" }] };
  assert.deepEqual(await runWith(human, ["probe", "reset"]), { code: 0, out: [], err: [] });
  assert.deepEqual(await runWith(human, ["-h", "probe", "reset"]), { code: 0, out: [], err: [] });
  assert.deepEqual(await runWith(undefined, ["probe", "last"]), { code: 0, out: ["null"], err: [] });
});

const DOCUMENT = 'say "hi" \\ to\nété 日本';

test("a document is written as it is in each form, and a string with no media type is JSON", async () => {
  const output: CliOutput = { flags: [{ names: ["-h"], form: "human" }], formats: [cliFormat(report, { value: () => "formatted" })] };
  const written = async (args: readonly string[]) => {
    const documents: string[] = [];
    const out: string[] = [];
    const code = await runCli(app, { name: "probe", version: "0.0.0", context: {}, toJsonSchema, output }, args, {
      stdout: (text) => out.push(text),
      stderr: (text) => out.push(text),
      write: (text) => documents.push(text),
    });
    return { code, documents, out };
  };
  for (const text of [DOCUMENT, ""]) {
    assert.deepEqual(await written(["probe", "report", "--text", text]), { code: 0, documents: [text], out: [] });
    assert.deepEqual(await written(["-h", "probe", "report", "--text", text]), { code: 0, documents: [text], out: [] });
  }
  assert.deepEqual(await written(["probe", "quote", "--text", DOCUMENT]), { code: 0, documents: [], out: [JSON.stringify(DOCUMENT)] });
});
