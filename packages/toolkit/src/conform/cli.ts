import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { CLI_EXIT_CODES, CLI_WATCH_EXIT_CODES } from "@acid-cat/spec-ts";

import { isArrayOf, isObject, memberOf, parseJson } from "../json.ts";
import type { JsonObject } from "../json.ts";
import { abortable, Checks, checkCases, fixture, negativeReport, EVEN_FILTER, eventIdsOf, expect, expectEqual, expectOccurrence, idsOf, isEven, isFour, isThreeOrFive, NON_NULL_NOTE_FILTER, NULL_NOTE_FILTER, orStop, pageItems, sorted, until } from "./check.ts";
import type { Define } from "./check.ts";
import { Sessions } from "./lifecycle.ts";
import type { SessionMode } from "./lifecycle.ts";

const RULE = "spec/surfaces/cli.md";
const VIEWS = `${RULE}#output-views`;

const USAGES: { readonly [id: string]: string } = {
  "fixture.attachment.inspect": "fixture attachment inspect --file <file> [--keep]",
  "fixture.attachment.produce": "fixture attachment produce --text <string> [--media-type <string>]",
  "fixture.check": "fixture check --path <string> [--strict]",
  "fixture.crash": "fixture crash",
  "fixture.format": "fixture format --text <document> [--check] [--path <string>]",
  "fixture.document": "fixture document --text <string>",
  "fixture.echo": "fixture echo --text <string>",
  "fixture.flags": "fixture flags --mode <fast|slow> [--count <integer>] [--extra <json>] [--label <string>] [--ratio <number>] [--steps <integer>...] [--tags <string>...] [--verbose]",
  "fixture.flagsets": "fixture flagsets --endpoint <string> [--endpoint-mode <direct|gate>] [--label <string>] [--note <document>] [--webhook-cert <document>] [--webhook-key <string>] [--webhook-min-ttl-ms <integer>] [--webhook-tags <string>...]",
  "fixture.guard": "fixture guard --kind <unauthenticated|forbidden|rate-limited> [--retry-after-seconds <integer>]",
  "fixture.held": "fixture held",
  "fixture.hold": "fixture hold --key <string> [--marker <string>]",
  "fixture.note": "fixture note --text <string> [--loud]",
  "fixture.pages": "fixture pages --count <integer> [--cursor <string>] [--limit <integer>] [--where <filter>...]",
  "fixture.raw": "callCapability fixture.raw '<json>'",
  "fixture.read": "fixture read --text <document> [--data <json>]",
  "fixture.refuse": "fixture refuse",
  "fixture.release": "fixture release --key <string>",
  "fixture.repeat": "fixture repeat --items <string>...",
  "fixture.signal": "fixture signal --key <string> --value <string>",
  "fixture.starts": "fixture starts",
  "fixture.switch.set": "fixture switch set --on",
  "fixture.toggle": "fixture toggle",
  "fixture.watching": "fixture watching",
};

const EVENT_USAGES: { readonly [id: string]: string } = {
  "fixture.broken": "watchEvent fixture.broken [--cursor <string>] [--max-age-ms <integer>]",
  "fixture.echoes": "watchEvent fixture.echoes '<json>' [--cursor <string>] [--max-age-ms <integer>]",
  "fixture.guarded": "watchEvent fixture.guarded --kind <unauthenticated|forbidden|rate-limited> [--retry-after-seconds <integer>] [--cursor <string>] [--max-age-ms <integer>]",
  "fixture.ticks": "watchEvent fixture.ticks --count <integer> [--gap <integer>] [--key <string>] [--cursor <string>] [--max-age-ms <integer>]",
  "fixture.watch": "watchEvent fixture.watch --key <string> [--marker <string>] [--cursor <string>] [--max-age-ms <integer>]",
};

const ALIAS_USAGES: { readonly [id: string]: readonly string[] } = {
  "fixture.check": ["check <path> [--strict]"],
  "fixture.format": ["format <text> [--check] [--path <string>]"],
  "fixture.document": ["page <text>"],
  "fixture.echo": ["--hello", "review record <text>", "say --text <string>", "shout hello"],
  "fixture.flags": [
    "fixture [--count <integer>] [--extra <json>] [--label <string>] [--ratio <number>] [--steps <integer>...] [--tags <string>...] [--verbose]",
    "pick <fast|slow> [<label>] [--count <integer>] [--extra <json>] [--ratio <number>] [--steps <integer>...] [--tags <string>...] [--verbose]",
    "quick [--count <integer>] [--extra <json>] [--label <string>] [--ratio <number>] [--steps <integer>...] [--tags <string>...] [--verbose]",
    "review [<label>] [--count <integer>] [--extra <json>] [--ratio <number>] [--steps <integer>...] [--tags <string>...] [--verbose]",
    "steps [<steps>...] [--count <integer>] [--extra <json>] [--label <string>] [--ratio <number>] [--tags <string>...] [--verbose]",
  ],
  "fixture.flagsets": [
    "flagsets --endpoint <string> [--endpoint-mode <direct|gate>] [--label <string>] [--note <document>] [--webhook-cert <document>] [--webhook-key <string>] [--webhook-min-ttl-ms <integer>] [--webhook-tags <string>...]",
    "flagsets-fixed [--webhook-cert <document>] [--webhook-key <string>] [--webhook-min-ttl-ms <integer>] [--webhook-tags <string>...]",
  ],
  "fixture.held": ["held-keys"],
  "fixture.pages": [
    "list --count <integer> [--cursor <string>] [--limit <integer>] [--where <filter>...]",
    "pages --count <integer> [--cursor <string>] [--limit <integer>] [--where <filter>...]",
  ],
  "fixture.note": ["fixed-note [--loud]", "notes add --text <string> [--loud]", "notes loud --text <string>"],
  "fixture.raw": ["notes '<json>'", "raw '<json>'"],
  "fixture.read": ["read <text> [--data <json>]"],
  "fixture.release": ["release --key <string>"],
  "fixture.repeat": ["fmt <items>..."],
};

const EVENT_ALIAS_USAGES: { readonly [id: string]: readonly string[] } = {
  "fixture.broken": ["broken-ticks [--cursor <string>] [--max-age-ms <integer>]"],
  "fixture.echoes": ["echoes '<json>' [--cursor <string>] [--max-age-ms <integer>]"],
  "fixture.ticks": [
    "ticks [--gap <integer>] [--key <string>] [--cursor <string>] [--max-age-ms <integer>]",
    "ticks-to <count> [--gap <integer>] [--key <string>] [--cursor <string>] [--max-age-ms <integer>]",
  ],
};

const ALIASES = `${RULE}#aliases`;
const DOCUMENTS = `${RULE}#documents`;
const FLAG_SETS = `${RULE}#flag-sets`;
const PAGES = `${RULE}#pages`;
const FILTERS = `${RULE}#filters`;
const FILTER_LIST = "Filters (--where <field>=<value>,... or <field>!=<value>,...):\n  n=<integer>\n  note=<string>\n  parity=<even|odd>\n  tags=<three|five>";
const STANDARD_INPUT = `${RULE}#standard-input`;

const DOCUMENT = 'a "quote", a \\ backslash,\na second line: été, 日本';
const POSITIONAL_ARGUMENTS = `${RULE}#positional-arguments`;

type Entry = JsonObject & { readonly id: string };

const isEntry = (value: unknown): value is Entry => isObject(value) && typeof value.id === "string";

export function entriesOf(stdout: string): readonly Entry[] {
  const list = parseJson(stdout);
  if (!isArrayOf(list, isEntry)) throw new Error(`listCatalog must give a list of objects with an id, got ${JSON.stringify(list)}`);
  return list;
}

export interface Run {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

type Stdin = "empty" | Uint8Array | "open";

interface Recorded {
  readonly sessions: Sessions;
  readonly watch: boolean;
  readonly mode?: SessionMode | undefined;
}

const UNSEEN_SUBSCRIPTION_START = 1;

const OUTCOME_OF_EXIT = new Map<number | null, string>(Object.entries(CLI_EXIT_CODES).map(([outcome, code]) => [code, outcome]));

function recordedSession(record: Recorded, args: readonly string[]) {
  const label = JSON.stringify(args.join(" "));
  if (record.watch) {
    const session = record.sessions.open("a process of the command line", { hidden: UNSEEN_SUBSCRIPTION_START });
    const watch = session.watch(label);
    let occurrences = 0;
    return {
      line: () => {
        occurrences += 1;
        watch.occurrence();
      },
      interrupt: () => watch.cancel(),
      exit: (code: number | null) => {
        if (code !== null) {
          if (code === CLI_WATCH_EXIT_CODES.complete) watch.ended("complete");
          else if (code === CLI_WATCH_EXIT_CODES.internal && occurrences > 0) watch.ended("internal");
          else if (code === CLI_WATCH_EXIT_CODES.internal || code === CLI_WATCH_EXIT_CODES.cancelled) watch.endedUnseen(OUTCOME_OF_EXIT.get(code) ?? "internal");
          else watch.failed(OUTCOME_OF_EXIT.get(code));
        }
        session.closes();
      },
    };
  }
  const session = record.sessions.open("a process of the command line", { mode: record.mode });
  const call = session.startCall(label);
  return {
    line: () => undefined,
    interrupt: () => call.cancel(),
    exit: (code: number | null) => {
      if (code !== null) call.ended(OUTCOME_OF_EXIT.get(code));
      session.closes();
    },
  };
}

/**
 * The rejection is observed here too, so that a check that stops waiting first, for example at the deadline, records a
 * failure and does not end the process with an unhandled rejection.
 */
function start(command: readonly string[], args: readonly string[], signal: AbortSignal, stdin: Stdin = "empty", record?: Recorded) {
  const [program, ...programArgs] = command;
  if (program === undefined) throw new Error("the command that starts the command line is empty");
  const recorded = record === undefined ? undefined : recordedSession(record, args);
  const child = spawn(program, [...programArgs, ...args], { stdio: ["pipe", "pipe", "pipe"], signal, killSignal: "SIGKILL" });
  child.stdin.on("error", () => undefined);
  if (stdin !== "open") child.stdin.end(stdin === "empty" ? undefined : stdin);
  const run = new Promise<Run>((resolve, reject) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => {
      if (record?.watch === true) {
        const lines = chunk.toString().split("\n").length - 1;
        for (let line = 0; line < lines; line += 1) recorded?.line();
      }
      stdout.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", (error) => reject(signal.aborted ? new Error(`waiting until the command line exits: ${args.join(" ")}`) : error));
    child.on("close", (code, exitSignal) => {
      child.stdin.destroy();
      recorded?.exit(code);
      resolve({ code, signal: exitSignal, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() });
    });
  });
  run.catch(() => undefined);
  const interrupt = () => {
    recorded?.interrupt();
    child.kill("SIGINT");
  };
  return { child, run, interrupt };
}

export function runners(command: readonly string[], sessions: Sessions) {
  const runner = (record?: Recorded) => (signal: AbortSignal, ...args: string[]) => start(command, args, signal, "empty", record).run;
  const stdinRunner = (record?: Recorded) => (signal: AbortSignal, stdin: Stdin, ...args: string[]) => start(command, args, signal, stdin, record).run;
  return {
    run: runner(),
    call: runner({ sessions, watch: false }),
    watch: runner({ sessions, watch: true }),
    callStdin: stdinRunner({ sessions, watch: false }),
    watchStdin: stdinRunner({ sessions, watch: true }),
  };
}

async function expectUsageError(result: Promise<Run>, code: number): Promise<void> {
  const { code: actual, stdout } = await result;
  expectEqual(actual, code, "exit code");
  expectEqual(stdout, "", "standard output");
}

export function genericCommandsOf(help: string): readonly string[] {
  const lines = help.split("\n");
  const title = lines.indexOf("Generic commands:");
  if (title === -1) return [];
  const end = lines.indexOf("", title);
  return lines.slice(title + 1, end === -1 ? undefined : end).map((line) => line.trim().split(" ")[0] ?? "");
}

export function occurrencesIn(stdout: string, id: string) {
  return stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => expectOccurrence(parseJson(line), id));
}

type Listed = (signal: AbortSignal) => Promise<readonly Entry[]>;

export async function checkCli(command: readonly string[], options: { readonly deadline: number; readonly signal?: AbortSignal | undefined }): Promise<Checks> {
  const checks = new Checks("cli", options.deadline, options.signal);
  const sessions = new Sessions();
  const { call, watch, callStdin } = runners(command, sessions);
  const listing = start(command, ["listCatalog"], orStop(AbortSignal.timeout(options.deadline), options.signal)).run.then((result) => entriesOf(result.stdout));
  listing.catch(() => undefined);
  const listed: Listed = (signal) => abortable(listing, signal);

  await checks.concurrently((check) => {
    check("a value goes to standard output with exit code 0", `${RULE}#outcomes`, async (signal) => {
      const result = await call(signal, "fixture", "echo", "--text", "hello");
      expectEqual(result.code, 0, "exit code");
      expectEqual(parseJson(result.stdout), { text: "hello" }, "standard output");
    });
    check("a value of a capability with no output schema writes nothing, with exit code 0", `${RULE}#outcomes`, async (signal) => {
      const calls = [["fixture", "release", "--key", "no-output"], ["callCapability", "fixture.release", '{"key":"no-output"}'], ["release", "--key", "no-output"]];
      for (const result of await Promise.all(calls.map((args) => call(signal, ...args)))) {
        expectEqual(result.code, 0, `exit code, with standard error ${JSON.stringify(result.stderr)}`);
        expectEqual(result.stdout, "", "standard output");
      }
    });
    check("listCatalog gives the named projections and ordered preferences", VIEWS, async (signal) => {
      const format = (await listed(signal)).find(({ id }) => id === "fixture.format");
      expectEqual(format?.views, fixture.capabilities["fixture.format"]?.views, "views");
      expectEqual(format?.preferredViews, ["source", "quoted"], "preference order");
    });
    check("the first available view writes source verbatim through the command, alias and callCapability", VIEWS, async (signal) => {
      const input = "\t" + DOCUMENT + "\n\n";
      const source = "  " + DOCUMENT + "\n\n";
      const calls = [
        callStdin(signal, Buffer.from(input), "format", "-"),
        call(signal, "fixture", "format", "--text", input),
        call(signal, "callCapability", "fixture.format", JSON.stringify({ text: input })),
        call(signal, "format", ""),
      ];
      for (const [index, result] of (await Promise.all(calls)).entries()) {
        expectEqual(result.code, 0, result.stderr);
        expectEqual(result.stdout, index === 3 ? "" : source, "source bytes");
        expectEqual(result.stderr, "", "standard error");
      }
    });
    check("file and check reports fall back to full JSON and explicit selections override preferences", VIEWS, async (signal) => {
      const cases = [
        { args: ["format", "\t", "--path", "file"], expected: { changed: ["file"] } },
        { args: ["fixture", "format", "--text", "a", "--check"], expected: { changed: [] } },
        { args: ["callCapability", "fixture.format", JSON.stringify({ text: "\t" }), "--json"], expected: { changed: ["-"], text: "  " } },
        { args: ["format", "a", "--view", "quoted"], expected: "a" },
        { args: ["fixture", "format", "--text", "\t", "--view", "paths"], expected: ["-"] },
      ];
      await Promise.all(cases.map(async ({ args, expected }) => {
        const result = await call(signal, ...args);
        expectEqual(result.code, 0, result.stderr);
        expectEqual(parseJson(result.stdout), expected, args.join(" "));
      }));
      const first = await call(signal, "callCapability", "fixture.format", JSON.stringify({ text: "\t", path: "file" }), "--view", "first");
      expectEqual(first.code, 0, first.stderr);
      expectEqual(first.stdout, "file", "array element");
    });
    check("value-taking flags on a capability with views consume --json and --view as flag values", VIEWS, async (signal) => {
      const [pathJson, pathView, textJson] = await Promise.all([
        call(signal, "fixture", "format", "--text", "\t", "--path", "--json"),
        call(signal, "fixture", "format", "--text", "\t", "--path", "--view"),
        call(signal, "fixture", "format", "--text", "--json"),
      ]);
      expectEqual(pathJson.code, 0, pathJson.stderr);
      expectEqual(parseJson(pathJson.stdout), { changed: ["--json"] }, "--path --json");
      expectEqual(pathView.code, 0, pathView.stderr);
      expectEqual(parseJson(pathView.stdout), { changed: ["--view"] }, "--path --view");
      expectEqual(textJson.code, 0, textJson.stderr);
      expectEqual(textJson.stdout, "--json", "--text --json");
    });
    check("projection errors and failures leave document stdout empty", VIEWS, async (signal) => {
      const invalid = [
        ["format", "text", "--check", "--view", "source"],
        ["fixture", "format", "--text", "text", "--view", "unknown"],
        ["format", "text", "--view"],
        ["format", "text", "--json", "--view", "source"],
        ["callCapability", "fixture.format", '{"text":false}'],
      ];
      await Promise.all(invalid.map(async (args) => {
        const result = await call(signal, ...args);
        expectEqual(result.code, 3, args.join(" "));
        expectEqual(result.stdout, "", "standard output");
        expect(result.stderr.length > 0, "missing diagnostic on standard error");
      }));
      const failure = await call(signal, "format", "text", "--path", "refuse");
      expectEqual(failure.code, 1, "failure exit code");
      expectEqual(failure.stdout, "", "standard output");
      expectEqual(memberOf(parseJson(failure.stderr), "_tag"), "Refused", "declared failure");
    });
    check("a document is written as it is, with exit code 0, through its command, an alias and callCapability", DOCUMENTS, async (signal) => {
      const calls = [DOCUMENT, ""].flatMap((text) => [["fixture", "document", "--text", text], ["callCapability", "fixture.document", JSON.stringify({ text })], ["page", text]].map((args) => ({ text, args })));
      for (const { text, result } of await Promise.all(calls.map(async ({ text, args }) => ({ text, result: await call(signal, ...args) })))) {
        expectEqual(result.code, 0, `exit code, with standard error ${JSON.stringify(result.stderr)}`);
        expectEqual(result.stdout, text, "standard output");
      }
    });
    check("listCatalog gives the media type of a capability whose output schema is a document, and only of it", DOCUMENTS, async (signal) => {
      for (const { id, mediaType } of await listed(signal)) expectEqual(mediaType, id === "fixture.document" ? "text/plain" : undefined, `the media type of ${id}`);
    });
    check("a page output writes one value with the items of every page, through its command, an alias and callCapability", PAGES, async (signal) => {
      const every = { items: pageItems(1, 25), nextCursor: null };
      const calls: readonly (readonly [readonly string[], unknown])[] = [
        [["fixture", "pages", "--count", "25"], every],
        [["pages", "--count", "25"], every],
        [["callCapability", "fixture.pages", '{"count":25}'], every],
        [["fixture", "pages", "--count", "25", "--limit", "7"], { items: pageItems(1, 7), nextCursor: "7" }],
        [["pages", "--count", "25", "--limit", "13"], { items: pageItems(1, 13), nextCursor: "13" }],
        [["callCapability", "fixture.pages", '{"count":25,"limit":13}'], { items: pageItems(1, 13), nextCursor: "13" }],
        [["fixture", "pages", "--count", "25", "--cursor", "20"], { items: pageItems(21, 25), nextCursor: null }],
      ];
      await Promise.all(
        calls.map(async ([args, expected]) => {
          const result = await call(signal, ...args);
          expectEqual(result.code, 0, `exit code of ${args.join(" ")}, with standard error ${JSON.stringify(result.stderr)}`);
          expectEqual(parseJson(result.stdout), expected, `standard output of ${args.join(" ")}`);
        }),
      );
    });
    check("each value of --where gives a filter, and the filters go with each page, through its command, an alias and callCapability", FILTERS, async (signal) => {
      const calls: readonly (readonly [readonly string[], readonly { readonly n: number }[]])[] = [
        [["fixture", "pages", "--count", "25", "--where", "parity=even"], pageItems(1, 25, isEven)],
        [["fixture", "pages", "--count", "25", "--where=parity!=even"], pageItems(1, 25, (n) => !isEven(n))],
        [["fixture", "pages", "--count", "25", "--where", "n=3,5"], pageItems(3, 5, (n) => n !== 4)],
        [["pages", "--count", "25", "--where", "parity=odd", "--where", "n!=1,3"], pageItems(5, 25, (n) => !isEven(n))],
        [["fixture", "pages", "--count", "25", "--where", "tags=three"], pageItems(1, 25, (n) => n % 3 === 0)],
        [["fixture", "pages", "--count", "25", "--where", "tags=three,five"], pageItems(1, 25, isThreeOrFive)],
        [["fixture", "pages", "--count", "25", "--where", "tags=three", "--where", "tags=five"], pageItems(1, 25, (n) => n % 15 === 0)],
        [["fixture", "pages", "--count", "25", "--where", "tags!=three"], pageItems(1, 25, (n) => n % 3 !== 0)],
        [["fixture", "pages", "--count", "25", "--where", "tags!=three,five"], pageItems(1, 25, (n) => !isThreeOrFive(n))],
        [["fixture", "pages", "--count", "25", "--where", "note=four"], pageItems(1, 25, isFour)],
        [["fixture", "pages", "--count", "25", "--where", "note!=four"], pageItems(1, 25, (n) => !isFour(n))],
        [["fixture", "pages", "--count", "25", "--where", JSON.stringify(NULL_NOTE_FILTER)], pageItems(1, 25, (n) => !isFour(n))],
        [["fixture", "pages", "--count", "25", "--where", JSON.stringify(NON_NULL_NOTE_FILTER)], pageItems(1, 25, isFour)],
        [["fixture", "pages", "--count", "25", "--where", JSON.stringify(EVEN_FILTER)], pageItems(1, 25, isEven)],
        [["callCapability", "fixture.pages", JSON.stringify({ count: 25, where: EVEN_FILTER })], pageItems(1, 25, isEven)],
      ];
      await Promise.all(
        calls.map(async ([args, items]) => {
          const result = await call(signal, ...args);
          expectEqual(result.code, 0, `exit code of ${args.join(" ")}, with standard error ${JSON.stringify(result.stderr)}`);
          expectEqual(parseJson(result.stdout), { items, nextCursor: null }, `standard output of ${args.join(" ")}`);
        }),
      );
    });
    check("a value of --where that is not valid writes nothing to standard output, names the field, the operator or the value on standard error, and exits with code 3", FILTERS, async (signal) => {
      const values: readonly (readonly [value: string, named: readonly string[]])[] = [
        ["color=red", ["color"]],
        ["n>=3", [">="]],
        ["parity=blue", ["parity", "blue"]],
        ["parity=", ["parity"]],
        ["n=200", ["n", "200"]],
        ["tags=seven", ["tags", "seven"]],
      ];
      await Promise.all(
        values.map(async ([value, named]) => {
          const result = await call(signal, "fixture", "pages", "--count", "25", "--where", value);
          await expectUsageError(Promise.resolve(result), 3);
          for (const each of named) expect(result.stderr.includes(each), `standard error of --where ${value} must name ${each}, got ${JSON.stringify(result.stderr)}`);
        }),
      );
    });
    check("attachment flags upload a local file, read raw binary stdin with -, and exit with code 3 for a missing file", `${RULE}#attachments`, async (signal) => {
      const directory = await mkdtemp(join(tmpdir(), "acid-cat-conform-att-"));
      try {
        const bytes = new Uint8Array([0x00, 0xfe, 0xff, 0x42, 0x0a]);
        const digest = createHash("sha256").update(bytes).digest("hex");
        const filePath = join(directory, "sample.bin");
        await writeFile(filePath, bytes);

        const [fromFile, fromStdin, missing] = await Promise.all([
          call(signal, "fixture", "attachment", "inspect", "--file", filePath),
          start(command, ["fixture", "attachment", "inspect", "--file", "-"], signal, bytes).run,
          call(signal, "fixture", "attachment", "inspect", "--file", join(directory, "missing.bin")),
        ]);
        expectEqual(fromFile.code, 0, `file exit code, stderr ${JSON.stringify(fromFile.stderr)}`);
        expectEqual(parseJson(fromFile.stdout), { name: "sample.bin", mediaType: "application/octet-stream", size: bytes.byteLength, sha256: digest }, "from file");
        expectEqual(fromStdin.code, 0, `stdin exit code, stderr ${JSON.stringify(fromStdin.stderr)}`);
        expectEqual(parseJson(fromStdin.stdout), { name: "stdin", mediaType: "application/octet-stream", size: bytes.byteLength, sha256: digest }, "from binary stdin");
        expectEqual(missing.code, 3, "missing file exit code");
        expectEqual(missing.stdout, "", "missing file stdout");
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
    check("a failure goes to standard output with exit code 1", `${RULE}#outcomes`, async (signal) => {
      const result = await call(signal, "fixture", "refuse");
      expectEqual(result.code, 1, "exit code");
      expectEqual(memberOf(parseJson(result.stdout), "_tag"), "Refused", "_tag");
    });
    check("a verdict sets the exit code and keeps the complete report on stdout", `${RULE}#outcomes`, async (signal) => {
      for (const { report, negative } of checkCases) {
        const args = [["check", report.path], ["fixture", "check", "--path", report.path], ["callCapability", "fixture.check", JSON.stringify({ path: report.path })]];
        for (const result of await Promise.all(args.map((argv) => call(signal, ...argv)))) {
          expectEqual(result.code, negative ? 1 : 0, "verdict exit code");
          expectEqual(parseJson(result.stdout), report, "report");
          expectEqual(result.stderr, "", "standard error");
        }
      }
      const strict = await call(signal, "check", "warning", "--strict", "--json");
      expectEqual(strict.code, 1, "strict exit code");
      expectEqual(parseJson(strict.stdout), { ...negativeReport, path: "warning" }, "strict report");
      const line = await call(signal, "check", "bad", "--view", "line");
      expectEqual(line.code, 1, "projected verdict exit code");
      expectEqual(parseJson(line.stdout), negativeReport.line, "projected line");
      for (const helpArgs of [
        ["check", "--view", "unknown", "--help"],
        ["check", "--view", "--help"],
        ["fixture", "check", "--view", "unknown", "--help"],
      ]) {
        const helpResult = await call(signal, ...helpArgs);
        expectEqual(helpResult.code, 0, `${helpArgs.join(" ")} exit code`);
        expect(helpResult.stdout.startsWith("Usage: "), `${helpArgs.join(" ")} writes usage`);
        expectEqual(helpResult.stderr, "", `${helpArgs.join(" ")} stderr`);
      }
      await expectUsageError(call(signal, "check", "invalid"), 5);
    });
    check("a defect goes to standard error with exit code 5", `${RULE}#outcomes`, async (signal) => {
      const result = await call(signal, "fixture", "crash");
      expectEqual(result.code, 5, "exit code");
      expect(/"kind":"internal"/.test(result.stderr), "standard error must contain the call failure");
    });
    for (const [kind, code] of [
      ["unauthenticated", 6],
      ["forbidden", 7],
      ["rate-limited", 8],
    ] as const) {
      check(`a ${kind} capability call goes to standard error with exit code ${code}`, `${RULE}#outcomes`, async (signal) => {
        const result = await call(signal, "fixture", "guard", "--kind", kind);
        expectEqual(result.code, code, "exit code");
        expectEqual(result.stdout, "", "standard output");
        expectEqual(memberOf(parseJson(result.stderr), "kind"), kind, "kind on standard error");
      });
    }
    check("a rate-limited capability call with retryAfterSeconds writes retryAfterSeconds on standard error with exit code 8", `${RULE}#outcomes`, async (signal) => {
      const result = await call(signal, "fixture", "guard", "--kind", "rate-limited", "--retry-after-seconds", "60");
      expectEqual(result.code, 8, "exit code");
      expectEqual(result.stdout, "", "standard output");
      const parsed = parseJson(result.stderr);
      expectEqual(memberOf(parsed, "kind"), "rate-limited", "kind on standard error");
      expectEqual(memberOf(parsed, "retryAfterSeconds"), 60, "retryAfterSeconds on standard error");
    });
    check("flagCase any accepts kebab-case, camelCase and snake_case spellings and rejects two spellings of a non-repeated flag", `${RULE}#commands`, async (signal) => {
      const [produced, camel, snake] = await Promise.all([
        call(signal, "fixture", "attachment", "produce", "--text", "hello", "--media-type", "text/markdown"),
        call(signal, "fixture", "guard", "--kind", "rate-limited", "--retryAfterSeconds", "45"),
        call(signal, "fixture", "guard", "--kind", "rate-limited", "--retry_after_seconds", "30"),
      ]);
      expectEqual(produced.code, 0, `exit code, stderr ${JSON.stringify(produced.stderr)}`);
      expect(typeof memberOf(parseJson(produced.stdout), "file") === "string", "attachment handle");
      expectEqual(camel.code, 8, "camelCase exit code");
      expectEqual(camel.stdout, "", "camelCase stdout");
      expectEqual(memberOf(parseJson(camel.stderr), "retryAfterSeconds"), 45, "camelCase retryAfterSeconds");
      expectEqual(snake.code, 8, "snake_case exit code");
      expectEqual(snake.stdout, "", "snake_case stdout");
      expectEqual(memberOf(parseJson(snake.stderr), "retryAfterSeconds"), 30, "snake_case retryAfterSeconds");
      await expectUsageError(call(signal, "fixture", "guard", "--kind", "rate-limited", "--retry-after-seconds", "1", "--retryAfterSeconds", "2"), 3);
    });
    for (const [name, args, code] of [
      ["an unknown command has exit code 2", ["nothing"], 2],
      ["call with no alias call is an unknown command with exit code 2", ["call", "fixture.echo", '{"text":"hello"}'], 2],
      ["watch with no alias watch is an unknown command with exit code 2", ["watch", "fixture.ticks", "--count", "1"], 2],
      ["an unknown word after an alias that is the default of a shared prefix has exit code 2", ["fixture", "nope"], 2],
      ["the first word of two-word aliases alone, with no one-word alias, has exit code 2", ["shout"], 2],
      ["an unknown second word after the first word of two-word aliases has exit code 2", ["shout", "nope"], 2],
      ["an unknown second word after a one-word alias with two-word aliases has exit code 2", ["notes", "nope"], 2],
      ["a capability outside the target has exit code 2", ["callCapability", "fixture.hidden"], 2],
      ["a capability outside the target with input that is not JSON has exit code 2", ["callCapability", "fixture.hidden", "{bad"], 2],
      ["a missing required flag has exit code 3", ["fixture", "echo"], 3],
      ["an unknown flag has exit code 3", ["fixture", "echo", "--text", "hello", "--nope", "x"], 3],
      ["a flag that takes a value, with no argument after it, has exit code 3", ["fixture", "echo", "--text"], 3],
      ["a flag that is not valid has exit code 3", ["fixture", "flags", "--mode", "fast", "--ratio", "soon"], 3],
      ["an item of a repeated flag that is not valid has exit code 3", ["fixture", "flags", "--mode", "fast", "--steps", "1", "--steps", "soon"], 3],
      ["an item of a repeated flag as JSON text that is not valid has exit code 3", ["fixture", "flags", "--mode", "fast", "--steps", '[1,"soon"]'], 3],
      ["invalid input through callCapability has exit code 3", ["callCapability", "fixture.echo", '{"text":1}'], 3],
      ["invalid input of a capability whose output schema is a document has exit code 3", ["callCapability", "fixture.document", '{"text":1}'], 3],
      ["a limit of a page output that the provider does not accept has exit code 3", ["fixture", "pages", "--count", "25", "--limit", "0"], 3],
    ] as const) {
      check(name, `${RULE}#outcomes`, async (signal) => {
        await expectUsageError(call(signal, ...args), code);
      });
    }
  });
  await checks.run("an interrupt cancels the call with exit code 130", `${RULE}#commands`, async (signal) => {
    const directory = await mkdtemp(join(tmpdir(), "acid-cat-conform-"));
    const marker = join(directory, "held");
    try {
      const { child, run: held, interrupt } = start(command, ["fixture", "hold", "--key", "interrupt", "--marker", marker], signal, "empty", { sessions, watch: false, mode: "fixture" });
      const ended = () => child.exitCode !== null || child.signalCode !== null;
      const state = await until("the call writes its marker file", async () => (existsSync(marker) ? "marked" : ended() ? "ended" : "waiting"), (each) => each !== "waiting", signal);
      if (state === "marked") interrupt();
      const result = await held;
      expect(state === "marked", `the call must hold before the interrupt, but the command line ended with ${result.code}: ${result.stderr}`);
      expect(result.signal === null, `the process must exit, not end by the signal ${result.signal}`);
      expectEqual(result.code, 130, "exit code");
      expectEqual(result.stdout, "", "standard output");
      await until("the call ends and deletes its marker file", async () => !existsSync(marker), (ended) => ended, signal);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  await checks.concurrently((check) => {
    check("each flag gives the value of its property, and a repeated flag gives one item for each occurrence", `${RULE}#commands`, async (signal) => {
      const scalars = ["--mode", "slow", "--count", "3", "--ratio=0.5", "--label", "x", "--verbose", "--extra", '{"a":1}'];
      const repeated = ["--steps", "2", "--tags", '["a"]', "--steps=1", "--tags", "b"];
      const result = await call(signal, "fixture", "flags", ...scalars, ...repeated);
      expectEqual(result.code, 0, "exit code");
      const expected = { mode: "slow", count: 3, ratio: 0.5, label: "x", verbose: true, extra: { a: 1 }, steps: [2, 1], tags: ['["a"]', "b"] };
      // The order of the members of an object has no meaning in JSON.
      const output = parseJson(result.stdout);
      expect(isDeepStrictEqual(output, expected), `standard output: expected ${JSON.stringify(expected)}, got ${JSON.stringify(output)}`);
    });
    check("a repeated flag that occurs once with JSON text of an array gives that array", `${RULE}#commands`, async (signal) => {
      const result = await call(signal, "fixture", "flags", "--steps", "[2,1]", "--mode", "fast", "--verbose", '--tags=["a","b"]');
      expectEqual(result.code, 0, "exit code");
      const expected = { mode: "fast", verbose: true, steps: [2, 1], tags: ["a", "b"] };
      const output = parseJson(result.stdout);
      expect(isDeepStrictEqual(output, expected), `standard output: expected ${JSON.stringify(expected)}, got ${JSON.stringify(output)}`);
    });
    check("an optional object or repeated flag given an empty JSON object or array keeps that value", `${RULE}#commands`, async (signal) => {
      const [flags, read] = await Promise.all([
        call(signal, "fixture", "flags", "--mode", "fast", "--extra", "{}", "--steps", "[]", "--tags", "[]"),
        call(signal, "fixture", "read", "--text", "ok", "--data", "{}"),
      ]);
      expectEqual(flags.code, 0, "fixture flags exit code");
      expectEqual(parseJson(flags.stdout), { mode: "fast", extra: {}, steps: [], tags: [] }, "fixture flags output");
      expectEqual(read.code, 0, "fixture read exit code");
      expectEqual(parseJson(read.stdout), { text: "ok", data: {} }, "fixture read output");
    });
    check("a required repeated flag must occur at least once, and gives its items", `${RULE}#commands`, async (signal) => {
      await expectUsageError(call(signal, "fixture", "repeat"), 3);
      const result = await call(signal, "fixture", "repeat", "--items", "a", "--items", "b");
      expectEqual(result.code, 0, `exit code, with standard error ${JSON.stringify(result.stderr)}`);
      expectEqual(parseJson(result.stdout), { items: ["a", "b"] }, "standard output");
    });
    check("input is validated before a capability or a subscription starts", "spec/invocation.md#call-failures", async (signal) => {
      const directory = await mkdtemp(join(tmpdir(), "acid-cat-conform-"));
      const callMarker = join(directory, "call");
      const watchMarker = join(directory, "watch");
      try {
        await expectUsageError(call(signal, "callCapability", "fixture.hold", JSON.stringify({ key: 123, marker: callMarker })), 3);
        expect(!existsSync(callMarker), "fixture.hold must not write its marker file when input is invalid");
        await expectUsageError(watch(signal, "watchEvent", "fixture.watch", JSON.stringify({ key: 123, marker: watchMarker })), 3);
        expect(!existsSync(watchMarker), "fixture.watch must not write its marker file when input is invalid");
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    });
    check("a capability or event without an input schema rejects a non-object JSON input", "spec/catalog.md#capabilities", async (signal) => {
      await expectUsageError(call(signal, "callCapability", "fixture.crash", "[]"), 3);
      await expectUsageError(watch(signal, "watchEvent", "fixture.broken", "[]"), 3);
    });
    check("a flag takes the next argument as its value, also when it starts with -", `${RULE}#commands`, async (signal) => {
      const result = await call(signal, "fixture", "echo", "--text", "-x");
      expectEqual(result.code, 0, `exit code, with standard error ${JSON.stringify(result.stderr)}`);
      expectEqual(parseJson(result.stdout), { text: "-x" }, "standard output");
    });
    check("a first argument -- is ignored", `${RULE}#commands`, async (signal) => {
      const result = await call(signal, "--", "fixture", "echo", "--text", "hello");
      expectEqual(result.code, 0, `exit code, with standard error ${JSON.stringify(result.stderr)}`);
      expectEqual(parseJson(result.stdout), { text: "hello" }, "standard output");
    });
    check("callCapability gives the value of a capability", `${RULE}#commands`, async (signal) => {
      const result = await call(signal, "callCapability", "fixture.echo", '{"text":"hello"}');
      expectEqual(result.code, 0, "exit code");
      expectEqual(parseJson(result.stdout), { text: "hello" }, "standard output");
    });
    check("listCatalog gives the capabilities of the target, then its events", `${RULE}#commands`, async (signal) => {
      const entries = await listed(signal);
      const ids = (kind: string) => entries.filter((entry) => entry.kind === kind).map((entry) => entry.id);
      expectEqual(sorted(ids("capability")), idsOf("cli"), "the ids of the items with kind: capability");
      expectEqual(sorted(ids("event")), eventIdsOf("cli"), "the ids of the items with kind: event");
      expectEqual(entries.length, ids("capability").length + ids("event").length, "the number of items with a kind");
      const firstEvent = entries.findIndex((entry) => entry.kind === "event");
      expect(firstEvent === -1 || entries.slice(firstEvent).every((entry) => entry.kind === "event"), "the events must come after the capabilities");
    });
    check("listCatalog gives the usage of each capability and each event, with its flags", `${RULE}#commands`, async (signal) => {
      const entries = await listed(signal);
      for (const { id, kind, usage } of entries) {
        expect(typeof usage === "string", `${id} must have a usage`);
        const [program, ...rest] = usage.split(" ");
        expect(program !== "" && rest.length > 0, `the usage of ${id} must start with the name of the program, got ${JSON.stringify(usage)}`);
        expectEqual(rest.join(" "), kind === "event" ? EVENT_USAGES[id] : USAGES[id], `usage of ${id} after the name of the program`);
      }
    });
    checkStandardInput(check, command, sessions);
    checkHelp(check, command, listed);
    checkAliases(check, command, listed, sessions);
    checkFlagSets(check, command, listed, sessions);
    checkWatch(check, command, sessions);
  });
  await checkWatchInterrupt(checks, command, sessions);
  await sessions.check(checks);
  return checks;
}

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

function checkStandardInput(check: Define, command: readonly string[], sessions: Sessions): void {
  const { callStdin: run, watchStdin: watch } = runners(command, sessions);
  const expectSame = (result: Run, inline: Run, what: string) => {
    expectEqual(result.code, inline.code, `exit code of ${what}, with standard error ${JSON.stringify(result.stderr)}`);
    expectEqual(result.stdout, inline.stdout, `standard output of ${what}`);
  };
  const expectOutput = (result: Run, expected: unknown, what: string) => {
    expectEqual(result.code, 0, `exit code of ${what}, with standard error ${JSON.stringify(result.stderr)}`);
    const output = parseJson(result.stdout);
    expect(isDeepStrictEqual(output, expected), `standard output of ${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(output)}`);
  };
  const json = '{"a":[1,"two"]}';

  check("the value - of a flag that takes JSON text reads the JSON text from standard input", STANDARD_INPUT, async (signal) => {
    const [inline, separate, joined] = await Promise.all([
      run(signal, "empty", "fixture", "flags", "--mode", "fast", "--extra", json),
      run(signal, bytes(json), "fixture", "flags", "--mode", "fast", "--extra", "-"),
      run(signal, bytes(json), "fixture", "flags", "--mode", "fast", "--extra=-"),
    ]);
    expectSame(separate, inline, "--extra -");
    expectSame(joined, inline, "--extra=-");
  });
  check("the value - of a document flag is the text of standard input, as it is", STANDARD_INPUT, async (signal) => {
    const reads = ['a "q" \\ \né', "x\n", ""].flatMap((text) => [["fixture", "read", "--text", "-"], ["read", "--text=-"], ["read", "-"]].map((args) => ({ text, args })));
    for (const { text, args, result } of await Promise.all(reads.map(async ({ text, args }) => ({ text, args, result: await run(signal, bytes(text), ...args) })))) {
      expectOutput(result, { text }, `${args.join(" ")} with ${JSON.stringify(text)}`);
    }
  });
  check("the value - of a plain string flag is the text -, and the program does not read standard input", STANDARD_INPUT, async (signal) => {
    for (const stdin of ["empty", "open"] as const) expectOutput(await run(signal, stdin, "fixture", "echo", "--text", "-"), { text: "-" }, `fixture echo --text - with standard input ${stdin}`);
  });
  check("a positional - stays literal for strings and repeated strings with standard input open", STANDARD_INPUT, async (signal) => {
    for (const [args, expected] of [
      [["review", "record", "-"], { text: "-" }],
      [["fmt", "-"], { items: ["-"] }],
      [["fmt", "a", "-", "b"], { items: ["a", "-", "b"] }],
    ] as const) {
      expectOutput(await run(signal, "open", ...args), expected, args.join(" "));
    }
  });
  check("a command with no value - does not wait for standard input", STANDARD_INPUT, async (signal) => {
    expectOutput(await run(signal, "open", "fixture", "echo", "--text", "hi"), { text: "hi" }, "fixture echo --text hi with standard input open");
  });
  check("the input - of callCapability and of an alias that takes JSON text reads the JSON text from standard input", STANDARD_INPUT, async (signal) => {
    const pairs = await Promise.all([["callCapability", "fixture.raw"], ["raw"], ["notes"]].map(async (args) => ({ args, runs: await Promise.all([run(signal, bytes(json), ...args, "-"), run(signal, "empty", ...args, json)]) })));
    for (const { args, runs: [result, inline] } of pairs) expectSame(result, inline, `${args.join(" ")} -`);
  });
  check("the input - of watchEvent and of an alias of an event that takes JSON text reads the JSON text from standard input", STANDARD_INPUT, async (signal) => {
    for (const args of [["watchEvent", "fixture.echoes"], ["echoes"]]) {
      const result = await watch(signal, bytes(json), ...args, "-");
      expectEqual(result.code, 0, `exit code of ${args.join(" ")} -, with standard error ${JSON.stringify(result.stderr)}`);
      expectEqual(occurrencesIn(result.stdout, "fixture.echoes").map((occurrence) => occurrence.data), [JSON.parse(json)], `the data of the occurrences of ${args.join(" ")} -`);
    }
  });
  check("a command line with an error beside the value - has the outcome of a valid value in place of -, and does not wait for standard input", STANDARD_INPUT, async (signal) => {
    const lines = [
      [["callCapability", "no.such.id"], ["-"], ["{}"], false],
      [["fixture", "read", "--data"], ["-"], ["{}"], false],
      [["fixture", "read", "--bogus", "x", "--text"], ["-"], ["t"], false],
      [["fixture", "flags", "--mode", "bad", "--extra"], ["-"], ["{}"], false],
      [["read", "--data"], ["-"], ["{}"], false],
      [["raw"], ["-", "extra"], ["{}", "extra"], false],
      [["watchEvent", "fixture.echoes"], ["-", "extra"], ["{}", "extra"], true],
      [["echoes"], ["-", "--max-age-ms", "x"], ["{}", "--max-age-ms", "x"], true],
    ] as const;
    await Promise.all(
      lines.map(async ([start, reading, valid, isWatch]) => {
        const exec = isWatch ? watch : run;
        const [result, inline] = await Promise.all([exec(signal, "open", ...start, ...reading), exec(signal, "empty", ...start, ...valid)]);
        expectSame(result, inline, [...start, ...reading].join(" "));
        expectEqual(result.stderr, inline.stderr, `standard error of ${[...start, ...reading].join(" ")}`);
      }),
    );
  });
  check("two values - in one call are invalid input, and the program does not call the capability", STANDARD_INPUT, async (signal) => {
    const result = await run(signal, "open", "fixture", "read", "--text", "-", "--data", "-");
    await expectUsageError(Promise.resolve(result), 3);
    expect(result.stderr !== "", "standard error must tell why the input is not valid");
  });
  check("standard input that is not JSON, for a value that takes JSON text, gives the outcome of the same text inline", STANDARD_INPUT, async (signal) => {
    const lines = [["fixture", "flags", "--mode", "fast", "--extra"], ["callCapability", "fixture.raw"], ["raw"]];
    const pairs = await Promise.all(lines.map(async (args) => ({ args, runs: await Promise.all([run(signal, bytes("not json"), ...args, "-"), run(signal, "empty", ...args, "not json")]) })));
    for (const { args, runs: [result, inline] } of pairs) expectSame(result, inline, `${args.join(" ")} - with not json`);
  });
  check("standard input that is not UTF-8 is invalid input", STANDARD_INPUT, async (signal) => {
    await expectUsageError(run(signal, new Uint8Array([0x61, 0xff, 0xfe]), "fixture", "read", "--text", "-"), 3);
  });
}

function checkHelp(check: Define, command: readonly string[], listed: Listed): void {
  const run = (signal: AbortSignal, ...args: string[]) => start(command, args, signal).run;
  const entry = (entries: readonly Entry[], id: string) => {
    const found = entries.find((each) => each.id === id);
    if (found === undefined || typeof found.usage !== "string" || typeof found.description !== "string") throw new Error(`listCatalog must give ${id} with its usage and its description`);
    const program = found.usage.split(" ")[0] ?? "";
    return { program, usage: found.usage, description: found.description, aliases: isArrayOf(found.aliases, (alias) => typeof alias === "string") ? found.aliases : [] };
  };
  const expectHelpText = (result: Run, expected: string, label: string) => {
    expectEqual(result.code, 0, `exit code of ${label}, with standard error ${JSON.stringify(result.stderr)}`);
    expectEqual(result.stdout, `${expected}\n`, `standard output of ${label}`);
    expectEqual(result.stderr, "", `standard error of ${label}`);
  };
  const commandList = (entries: readonly Entry[], prefix: string) =>
    ["Commands:", ...entries.filter((each) => each.kind === "capability" && each.id.startsWith(`${prefix}.`)).map((each) => `  ${String(each.usage)}`), ""].join("\n");

  const RESUME_FLAGS_HELP = [
    "  [--cursor <string>]",
    "      Resume after this cursor of an occurrence.",
    "  [--max-age-ms <integer>]",
    "      Do not replay occurrences older than this number of milliseconds.",
  ];

  const OPTIONAL_FLAGS_HELP = [
    "  [--count <integer>]",
    "      Number of items. (default: 1048576)",
    "  [--extra <json>]",
    "  [--label <string>]",
    "      Display label.",
    "  [--ratio <number>]",
    "  [--steps <integer>...]",
    "      Step numbers. (default: [])",
    "  [--tags <string>...]",
    "  [--verbose]",
    "      Default: false",
  ];

  check("--help after the path of a command writes the deterministic descriptive help of the capability", `${RULE}#commands`, async (signal) => {
    const entries = await listed(signal);
    const { program } = entry(entries, "fixture.echo");
    const cases: readonly (readonly [args: readonly string[], id: string, synopsis: string, flagLines: readonly string[]])[] = [
      [["fixture", "raw", "--help"], "fixture.raw", `${program} callCapability fixture.raw '<json>'`, []],
      [["fixture", "crash", "--help"], "fixture.crash", `${program} fixture crash`, []],
      [["fixture", "read", "--help"], "fixture.read", `${program} fixture read --text <document> [flags]`, ["  --text <document>", "  [--data <json>]"]],
      [["fixture", "switch", "set", "--help"], "fixture.switch.set", `${program} fixture switch set --on`, ["  --on"]],
      [["fixture", "flags", "--help"], "fixture.flags", `${program} fixture flags --mode <fast|slow> [flags]`, ["  --mode <fast|slow>", ...OPTIONAL_FLAGS_HELP]],
      [["fixture", "guard", "--help"], "fixture.guard", `${program} fixture guard --kind <unauthenticated|forbidden|rate-limited> [flags]`, ["  --kind <unauthenticated|forbidden|rate-limited>", "  [--retry-after-seconds <integer>]"]],
      [["fixture", "echo", "--text", "hello", "--help"], "fixture.echo", `${program} fixture echo --text <string>`, ["  --text <string>"]],
      [["fixture", "echo", "--text", "--help"], "fixture.echo", `${program} fixture echo --text <string>`, ["  --text <string>"]],
      [["fixture", "echo", "--", "--help"], "fixture.echo", `${program} fixture echo --text <string>`, ["  --text <string>"]],
    ];
    await Promise.all(
      cases.map(async ([args, id, synopsis, flagLines]) => {
        const { description } = entry(entries, id);
        const sections = [`Usage: ${synopsis}`, description, ...(flagLines.length > 0 ? [["Flags:", ...flagLines].join("\n")] : [])];
        expectHelpText(await run(signal, ...args), sections.join("\n\n"), args.join(" "));
      }),
    );
  });
  check("--help after the name of an alias writes the deterministic descriptive help of the alias", ALIASES, async (signal) => {
    const entries = await listed(signal);
    const { program } = entry(entries, "fixture.echo");
    const cases: readonly (readonly [
      args: readonly string[],
      id: string,
      synopsis: string,
      argLines: readonly string[],
      flagLines: readonly string[],
    ])[] = [
      [["say", "--help"], "fixture.echo", `${program} say --text <string>`, [], ["  --text <string>"]],
      [["fmt", "-", "--help"], "fixture.repeat", `${program} fmt <items>...`, ["  <items>..."], []],
      [
        ["review", "--help"],
        "fixture.flags",
        `${program} review [<label>] [flags]`,
        ["  [<label>]", "      Display label."],
        OPTIONAL_FLAGS_HELP.filter((line) => !line.includes("--label") && !line.includes("Display label.")),
      ],
      [["review", "record", "--help"], "fixture.echo", `${program} review record <text>`, ["  <text>"], []],
      [["notes", "add", "--help"], "fixture.note", `${program} notes add --text <string> [flags]`, [], ["  --text <string>", "  [--loud]"]],
      [["ticks", "--help"], "fixture.ticks", `${program} ticks [flags]`, [], ["  [--gap <integer>]", "  [--key <string>]", ...RESUME_FLAGS_HELP]],
      [
        ["ticks-to", "--help"],
        "fixture.ticks",
        `${program} ticks-to <count> [flags]`,
        ["  <count>"],
        ["  [--gap <integer>]", "  [--key <string>]", ...RESUME_FLAGS_HELP],
      ],
      [
        ["steps", "--help"],
        "fixture.flags",
        `${program} steps [<steps>...] [flags]`,
        ["  [<steps>...]", "      Step numbers. (default: [])"],
        OPTIONAL_FLAGS_HELP.filter((line) => !line.includes("--steps") && !line.includes("Step numbers.")),
      ],
      [
        ["pick", "slow", "--help"],
        "fixture.flags",
        `${program} pick <fast|slow> [<label>] [flags]`,
        ["  <fast|slow>", "  [<label>]", "      Display label."],
        OPTIONAL_FLAGS_HELP.filter((line) => !line.includes("--label") && !line.includes("Display label.")),
      ],
      [["--hello", "--help"], "fixture.echo", `${program} --hello`, [], []],
    ];
    await Promise.all(
      cases.map(async ([args, id, synopsis, argLines, flagLines]) => {
        const { description } = entry(entries, id);
        const sections = [
          `Usage: ${synopsis}`,
          description,
          ...(argLines.length > 0 ? [["Arguments:", ...argLines].join("\n")] : []),
          ...(flagLines.length > 0 ? [["Flags:", ...flagLines].join("\n")] : []),
        ];
        expectHelpText(await run(signal, ...args), sections.join("\n\n"), args.join(" "));
      }),
    );
  });
  check("the help of a command and of an alias with a filter flag includes Flags and ends with the filter list", FILTERS, async (signal) => {
    const entries = await listed(signal);
    const { program, description } = entry(entries, "fixture.pages");
    const pagesFlags = [
      "Flags:",
      "  --count <integer>",
      "  [--cursor <string>]",
      "  [--limit <integer>]",
      "  [--where <filter>...]",
      "      Each filter keeps the items whose field is or contains one of the values (op =), or none of the values (op !=).",
    ].join("\n");
    for (const [args, synopsis] of [
      [["fixture", "pages", "--help"], `${program} fixture pages --count <integer> [flags]`],
      [["pages", "--help"], `${program} pages --count <integer> [flags]`],
    ] as const) {
      expectHelpText(await run(signal, ...args), [`Usage: ${synopsis}`, description, pagesFlags, FILTER_LIST].join("\n\n"), args.join(" "));
    }
  });
  check("--help after watchEvent and the id of an event writes the deterministic descriptive help of the event", `${RULE}#events`, async (signal) => {
    const entries = await listed(signal);
    const { program, description: ticksDesc } = entry(entries, "fixture.ticks");
    const ticksExpected = [
      `Usage: ${program} watchEvent fixture.ticks --count <integer> [flags]`,
      ticksDesc,
      ["Flags:", "  --count <integer>", "  [--gap <integer>]", "  [--key <string>]", ...RESUME_FLAGS_HELP].join("\n"),
    ].join("\n\n");
    expectHelpText(await run(signal, "watchEvent", "fixture.ticks", "--help"), ticksExpected, "watchEvent fixture.ticks --help");
    expectHelpText(await run(signal, "watchEvent", "fixture.ticks", "--cursor", "--help"), ticksExpected, "watchEvent fixture.ticks --cursor --help");
    expectHelpText(await run(signal, "watchEvent", "fixture.ticks", "--", "--help"), ticksExpected, "watchEvent fixture.ticks -- --help");

    const { description: echoesDesc } = entry(entries, "fixture.echoes");
    const echoesExpected = [
      `Usage: ${program} watchEvent fixture.echoes '<json>' [--cursor <string>] [--max-age-ms <integer>]`,
      echoesDesc,
      ["Flags:", ...RESUME_FLAGS_HELP].join("\n"),
    ].join("\n\n");
    expectHelpText(await run(signal, "watchEvent", "fixture.echoes", "--help"), echoesExpected, "watchEvent fixture.echoes --help");

    const { description: brokenDesc } = entry(entries, "fixture.broken");
    const brokenExpected = [
      `Usage: ${program} watchEvent fixture.broken [flags]`,
      brokenDesc,
      ["Flags:", ...RESUME_FLAGS_HELP].join("\n"),
    ].join("\n\n");
    expectHelpText(await run(signal, "watchEvent", "fixture.broken", "--help"), brokenExpected, "watchEvent fixture.broken --help");
  });
  check("--help after a shared prefix writes its command list to standard output", `${RULE}#commands`, async (signal) => {
    const entries = await listed(signal);
    const result = await run(signal, "fixture", "switch", "--help");
    expectEqual(result.code, 0, `exit code, with standard error ${JSON.stringify(result.stderr)}`);
    expectEqual(result.stdout, commandList(entries, "fixture.switch"), "standard output of fixture switch --help");
    expectEqual(result.stderr, "", "standard error");
  });
  const expectUnknown = async (signal: AbortSignal, ...args: string[]) => {
    const entries = await listed(signal);
    const result = await run(signal, ...args);
    expectEqual(result.code, 2, "exit code");
    expectEqual(result.stdout, "", "standard output");
    expectEqual(result.stderr, commandList(entries, "fixture.switch"), "standard error");
  };
  check("a shared prefix alone writes its command list to standard error with exit code 2", `${RULE}#commands`, (signal) =>
    expectUnknown(signal, "fixture", "switch"),
  );
  check("a shared prefix and a flag that is not --help write its command list to standard error with exit code 2", `${RULE}#commands`, (signal) =>
    expectUnknown(signal, "fixture", "switch", "--on"),
  );
}

function checkAliases(check: Define, command: readonly string[], listed: Listed, sessions: Sessions): void {
  const { run: helpRun, call: run, watch } = runners(command, sessions);
  const expectOutput = (result: Run, expected: JsonObject) => {
    expectEqual(result.code, 0, `exit code, with standard error ${JSON.stringify(result.stderr)}`);
    const output = parseJson(result.stdout);
    expect(isDeepStrictEqual(output, expected), `standard output: expected ${JSON.stringify(expected)}, got ${JSON.stringify(output)}`);
  };

  check("a command alias calls its capability with the flags", ALIASES, async (signal) => {
    expectOutput(await run(signal, "say", "--text", "hi"), { text: "hi" });
  });
  check("a flag alias calls its capability with its fixed input", ALIASES, async (signal) => {
    expectOutput(await run(signal, "--hello"), { text: "hello" });
  });
  check("the input of an alias is its fixed input with the properties of the flags", ALIASES, async (signal) => {
    expectOutput(await run(signal, "quick", "--count", "2", "--steps", "1", "--steps", "2"), { mode: "fast", count: 2, steps: [1, 2] });
  });
  check("an alias of a capability whose input schema has no properties takes the input as JSON text", ALIASES, async (signal) => {
    expectOutput(await run(signal, "raw", '{"a":[1]}'), { a: [1] });
    expectOutput(await run(signal, "raw"), {});
  });
  check("the flags of an alias come from the type that the $ref of the input schema refers to, whatever other keys it has", ALIASES, async (signal) => {
    expectOutput(await run(signal, "fixed-note"), { text: "fixed" });
    expectOutput(await run(signal, "fixed-note", "--loud"), { text: "fixed", loud: true });
  });
  check("an alias of a capability with no input takes no argument", ALIASES, async (signal) => {
    const result = await run(signal, "held-keys");
    expectEqual(result.code, 0, `exit code, with standard error ${JSON.stringify(result.stderr)}`);
    expect(isArrayOf(memberOf(parseJson(result.stdout), "keys"), (key) => typeof key === "string"), `standard output must have the keys, got ${result.stdout}`);
  });
  check("a two-word alias calls its capability with the flags", ALIASES, async (signal) => {
    expectOutput(await run(signal, "notes", "add", "--text", "hi"), { text: "hi" });
  });
  check("the input of a two-word alias is its fixed input with the properties of the flags", ALIASES, async (signal) => {
    expectOutput(await run(signal, "notes", "loud", "--text", "hi"), { text: "hi", loud: true });
    expectOutput(await run(signal, "shout", "hello"), { text: "HELLO" });
  });
  check("a one-word alias runs when the second argument is not the second word of a two-word alias", ALIASES, async (signal) => {
    expectOutput(await run(signal, "notes"), {});
    expectOutput(await run(signal, "notes", '{"a":1}'), { a: 1 });
  });
  check("an alias that is the default of a shared prefix runs with the prefix alone, and with flags", ALIASES, async (signal) => {
    expectOutput(await run(signal, "fixture"), { mode: "slow" });
    expectOutput(await run(signal, "fixture", "--count", "2"), { mode: "slow", count: 2 });
  });
  check("a command under a shared prefix with a default alias keeps its path", ALIASES, async (signal) => {
    expectOutput(await run(signal, "fixture", "echo", "--text", "hi"), { text: "hi" });
  });
  const ticks = async (signal: AbortSignal, ...args: string[]) => {
    const result = await watch(signal, "ticks", ...args);
    expectEqual(result.code, 0, `exit code, with standard error ${JSON.stringify(result.stderr)}`);
    return occurrencesIn(result.stdout, "fixture.ticks");
  };
  const tickData = async (signal: AbortSignal, ...args: string[]) => (await ticks(signal, ...args)).map((occurrence) => occurrence.data);
  check("an alias of an event subscribes with its fixed input, and takes --cursor, --max-age-ms and a flag value in the form --name=value", ALIASES, async (signal) => {
    expectEqual(await tickData(signal), [{ n: 1 }, { n: 2 }], "the data of the occurrences");
    expectEqual(
      await tickData(signal, "--cursor", "1", "--max-age-ms", "60000", "--key=--cursor"),
      [{ n: 2 }],
      "the data of the occurrences after the cursor 1, with the key --cursor",
    );
    expectEqual(await tickData(signal, "--key", "--cursor", "--cursor", "1"), [{ n: 2 }], "the data of the occurrences with the key --cursor, after the cursor 1");
  });
  check("an alias of an event takes the flags of the input of its event", ALIASES, async (signal) => {
    expectEqual(
      (await ticks(signal, "--gap", "2")).map((occurrence) => [occurrence.data, occurrence.truncated ?? null]),
      [[{ n: 1 }, null], [{ n: 2 }, true]],
      "the data and truncated of the occurrences",
    );
  });
  check("an alias of an event whose input schema has no properties takes the input as JSON text", ALIASES, async (signal) => {
    const echoes = async (...args: string[]) => {
      const result = await watch(signal, "echoes", ...args);
      expectEqual(result.code, 0, `exit code, with standard error ${JSON.stringify(result.stderr)}`);
      return occurrencesIn(result.stdout, "fixture.echoes").map((occurrence) => occurrence.data);
    };
    expectEqual(await echoes('{"a":1}'), [{ a: 1 }], "the data of the occurrences");
    expectEqual(await echoes(), [{}], "the data of the occurrences with no input");
  });
  check("an alias of an event writes internal to standard error with exit code 5 after a defect", ALIASES, async (signal) => {
    const result = await watch(signal, "broken-ticks");
    expectEqual(result.code, 5, "exit code");
    expectEqual(occurrencesIn(result.stdout, "fixture.broken").map((occurrence) => occurrence.data), [{ n: 1 }], "the data of the occurrences");
    expect(/"kind":"internal"/.test(result.stderr), `standard error must contain the call failure internal, got ${JSON.stringify(result.stderr)}`);
  });
  check("an exact two-word alias wins before the group takes positional values", ALIASES, async (signal) => {
    expectOutput(await run(signal, "review", "record", "answers.json"), { text: "answers.json" });
    expectOutput(await run(signal, "review"), { mode: "fast" });
    expectOutput(await run(signal, "review", "kitchen"), { mode: "fast", label: "kitchen" });
    expectOutput(await run(signal, "review", "--verbose", "kitchen"), { mode: "fast", verbose: true, label: "kitchen" });
    expectOutput(await run(signal, "review", "./record"), { mode: "fast", label: "./record" });
    expectOutput(await run(signal, "review", "--label", "record"), { mode: "fast", label: "record" });
  });
  check("an alias takes its positional arguments in order, with flags before, between and after them", POSITIONAL_ARGUMENTS, async (signal) => {
    expectOutput(await run(signal, "pick", "slow", "note"), { mode: "slow", label: "note" });
    expectOutput(await run(signal, "pick", "--count", "2", "slow", "--verbose", "note"), { mode: "slow", count: 2, verbose: true, label: "note" });
    expectOutput(await run(signal, "pick", "slow", "note", "--count", "2"), { mode: "slow", label: "note", count: 2 });
  });
  check("a positional value fills the next positional argument whose property is not a flag", POSITIONAL_ARGUMENTS, async (signal) => {
    expectOutput(await run(signal, "pick", "--mode=slow", "note"), { mode: "slow", label: "note" });
    expectOutput(await run(signal, "pick", "--label=-note", "fast"), { mode: "fast", label: "-note" });
  });
  check("a flag of an alias with positional arguments takes the next argument as its value, also when it starts with -", POSITIONAL_ARGUMENTS, async (signal) => {
    expectOutput(await run(signal, "pick", "slow", "--label", "-x"), { mode: "slow", label: "-x" });
  });
  check("a repeated argument takes each value that remains", POSITIONAL_ARGUMENTS, async (signal) => {
    expectOutput(await run(signal, "steps", "1", "2", "3"), { mode: "fast", steps: [1, 2, 3] });
    expectOutput(await run(signal, "steps"), { mode: "fast" });
  });
  check("an alias of an event takes its positional arguments, and --cursor takes the next argument as its value", POSITIONAL_ARGUMENTS, async (signal) => {
    const data = async (...args: string[]) => {
      const result = await watch(signal, "ticks-to", ...args);
      expectEqual(result.code, 0, `exit code, with standard error ${JSON.stringify(result.stderr)}`);
      return occurrencesIn(result.stdout, "fixture.ticks").map((occurrence) => occurrence.data);
    };
    expectEqual(await data("2"), [{ n: 1 }, { n: 2 }], "the data of the occurrences with the count 2");
    expectEqual(await data("--cursor", "1", "3"), [{ n: 2 }, { n: 3 }], "the data of the occurrences after the cursor 1, with the count 3");
    expectEqual(await data("3", "--cursor", "1"), [{ n: 2 }, { n: 3 }], "the data of the occurrences with the count 3, after the cursor 1");
  });
  check("the default alias runs with no arguments", ALIASES, async (signal) => {
    expectOutput(await run(signal), { mode: "fast" });
  });
  check("the default alias takes the flags when the first argument is a flag", ALIASES, async (signal) => {
    expectOutput(await run(signal, "--count", "2", "--verbose"), { mode: "fast", count: 2, verbose: true });
  });
  check("--help writes the help, and does not run the default alias", ALIASES, async (signal) => {
    const result = await helpRun(signal, "--help");
    expectEqual(result.code, 0, `exit code, with standard error ${JSON.stringify(result.stderr)}`);
    expectEqual(result.stderr, "", "standard error");
    expect(result.stdout.trim() !== "", "standard output must have the help");
    expect(!result.stdout.trimStart().startsWith("{"), `standard output must be the help, not the output of the default alias, got ${JSON.stringify(result.stdout)}`);
  });
  check("root --help lists the generic commands in a section of their own", `${RULE}#commands`, async (signal) => {
    const { stdout } = await helpRun(signal, "--help");
    expectEqual(genericCommandsOf(stdout), ["callCapability", "listCatalog", "watchEvent"], "the first word of each line after the line Generic commands:");
  });
  check("an alias with the name list calls its capability", ALIASES, async (signal) => {
    expectOutput(await run(signal, "list", "--count", "3"), { items: pageItems(1, 3), nextCursor: null });
  });
  for (const [name, args, code, isWatch] of [
    ["a flag of a property of the fixed input has exit code 3", ["quick", "--mode", "slow"], 3, false],
    ["a flag of a property of the fixed input of an alias of an event has exit code 3", ["ticks", "--count", "3"], 3, true],
    ["a flag that the default alias does not have has exit code 3", ["--nothing"], 3, false],
    ["a missing required flag of an alias has exit code 3", ["say"], 3, false],
    ["an alias with input that is not JSON has exit code 3", ["raw", "{"], 3, false],
    ["an alias of an event with input that is not JSON has exit code 3", ["echoes", "{"], 3, true],
    ["JSON text to an alias of a capability whose input schema refers to a type with properties has exit code 3", ["fixed-note", '{"text":"override"}'], 3, false],
    ["an argument to an alias of a capability with no input has exit code 3", ["held-keys", "{}"], 3, false],
  ] as const) {
    check(name, ALIASES, async (signal) => {
      expectEqual((await (isWatch ? watch : run)(signal, ...args)).code, code, "exit code");
    });
  }
  for (const [name, args] of [
    ["a required positional argument with no value has exit code 3", ["pick"]],
    ["a positional value with no positional argument to fill has exit code 3", ["pick", "slow", "note", "more"]],
    ["a positional value that is not valid for its property has exit code 3", ["pick", "medium"]],
    ["a value of a repeated argument that is not valid for its items has exit code 3", ["steps", "1", "x"]],
    ["a short flag remains a flag and has exit code 3", ["pick", "-x"]],
    ["a second -- does not fill a positional argument", ["fmt", "--"]],
    ["a lone dash without a positional slot has exit code 3", ["say", "--text", "hi", "-"]],
  ] as const) {
    check(name, POSITIONAL_ARGUMENTS, async (signal) => {
      await expectUsageError(run(signal, ...args), 3);
    });
  }
  check("listCatalog gives the usage of the aliases of each capability", ALIASES, async (signal) => {
    const entries = await listed(signal);
    for (const { id, kind, aliases } of entries) {
      const expected = kind === "capability" ? ALIAS_USAGES[id] : EVENT_ALIAS_USAGES[id];
      if (expected === undefined) {
        expect(aliases === undefined, `${id} has no alias, so its item must not have aliases, got ${JSON.stringify(aliases)}`);
        continue;
      }
      expect(isArrayOf(aliases, (usage) => typeof usage === "string"), `the aliases of ${id} must be a list of strings, got ${JSON.stringify(aliases)}`);
      const rest = aliases.map((usage) => usage.split(" ").slice(1).join(" "));
      expectEqual(rest, expected, `the usage of the aliases of ${id} after the name of the program`);
    }
  });
}

const EVENTS = `${RULE}#events`;

function checkFlagSets(check: Define, command: readonly string[], listed: Listed, sessions: Sessions): void {
  const { run: helpRun, call: run, callStdin } = runners(command, sessions);
  const expectOutput = (result: Run, expected: JsonObject, label: string) => {
    expectEqual(result.code, 0, `exit code of ${label}, with standard error ${JSON.stringify(result.stderr)}`);
    const output = parseJson(result.stdout);
    expect(isDeepStrictEqual(output, expected), `standard output of ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(output)}`);
  };

  check("flag-set help renders Flags and each flag set section in code point order of its prefix", FLAG_SETS, async (signal) => {
    const entries = await listed(signal);
    const found = entries.find((each) => each.id === "fixture.flagsets");
    if (found === undefined || typeof found.usage !== "string" || typeof found.description !== "string") {
      throw new Error("listCatalog must give fixture.flagsets with its usage and its description");
    }
    const program = found.usage.split(" ")[0] ?? "";
    const topFlags = [
      "Flags:",
      "  [--label <string>]",
      "      Display label.",
      "  [--note <document>]",
      "      Plain-text note.",
    ].join("\n");
    const endpointSection = [
      "Endpoint:",
      "  --endpoint <string>",
      "      Target endpoint address.",
      "  [--endpoint-mode <direct|gate>]",
      '      Connection mode. (default: "direct")',
    ].join("\n");
    const webhookSection = [
      "webhook (requires --webhook-cert, --webhook-key when set):",
      "  [--webhook-cert <document>]",
      "      Client certificate path.",
      "  [--webhook-key <string>]",
      "      Client key path.",
      "  [--webhook-min-ttl-ms <integer>]",
      "      Minimum lease duration in milliseconds.",
      "  [--webhook-tags <string>...]",
      "      Webhook tags.",
    ].join("\n");

    for (const [args, synopsis, includeTopAndEndpoint] of [
      [["fixture", "flagsets", "--help"], `${program} fixture flagsets --endpoint <string> [flags]`, true],
      [["flagsets", "--help"], `${program} flagsets --endpoint <string> [flags]`, true],
      [["flagsets-fixed", "--help"], `${program} flagsets-fixed [flags]`, false],
    ] as const) {
      const expected = [
        `Usage: ${synopsis}`,
        found.description,
        ...(includeTopAndEndpoint ? [topFlags, endpointSection] : []),
        webhookSection,
      ].join("\n\n") + "\n";
      const result = await helpRun(signal, ...args);
      expectEqual(result.code, 0, `exit code of ${args.join(" ")}, with standard error ${JSON.stringify(result.stderr)}`);
      expectEqual(result.stdout, expected, `standard output of ${args.join(" ")}`);
      expectEqual(result.stderr, "", `standard error of ${args.join(" ")}`);
    }
  });

  check("flag sets omit absent optional sets, preserve falsy values, child stdin, repeated children, and flagCase spellings, apply fixed aliases, and accept nested JSON on call", FLAG_SETS, async (signal) => {
    const nestedJson = '{"endpoint":{"address":"tcp://a"},"webhook":{"cert":"c","key":"k","tags":["a","b"]}}';
    const [primaryOnly, emptyPrimary, primaryWithSibling, webhook, flagCaseAny, viaAlias, viaFixedAlias, childStdin, viaCall, viaCallStdin] = await Promise.all([
      run(signal, "fixture", "flagsets", "--endpoint", "tcp://a"),
      run(signal, "fixture", "flagsets", "--endpoint", ""),
      run(signal, "fixture", "flagsets", "--endpoint", "tcp://a", "--endpoint-mode", "gate"),
      run(signal, "fixture", "flagsets", "--endpoint", "tcp://a", "--webhook-cert", "c.pem", "--webhook-key", "k.pem", "--webhook-min-ttl-ms", "0", "--webhook-tags", "a", "--webhook-tags", "b"),
      run(signal, "fixture", "flagsets", "--endpoint", "tcp://a", "--webhookCert", "c.pem", "--webhook_key", "k.pem", "--webhookMinTtlMs", "0", "--webhookTags", "a", "--webhook_tags", "b"),
      run(signal, "flagsets", "--endpoint", "tcp://b", "--webhook-cert", "c.pem", "--webhook-key", "k.pem", "--webhook-tags", '["x","y"]'),
      run(signal, "flagsets-fixed"),
      callStdin(signal, bytes("pem-data"), "fixture", "flagsets", "--endpoint", "tcp://a", "--webhook-cert", "-", "--webhook-key", "k.pem"),
      run(signal, "callCapability", "fixture.flagsets", nestedJson),
      callStdin(signal, bytes(nestedJson), "callCapability", "fixture.flagsets", "-"),
    ]);
    expectOutput(primaryOnly, { endpoint: { address: "tcp://a" } }, "primary flag only with optional webhook omitted");
    expectOutput(emptyPrimary, { endpoint: { address: "" } }, "falsy empty primary string");
    expectOutput(primaryWithSibling, { endpoint: { address: "tcp://a", mode: "gate" } }, "primary flag with sibling");
    expectOutput(webhook, { endpoint: { address: "tcp://a" }, webhook: { cert: "c.pem", key: "k.pem", minTtlMs: 0, tags: ["a", "b"] } }, "non-primary flag set with falsy zero and repeated child");
    expectOutput(flagCaseAny, { endpoint: { address: "tcp://a" }, webhook: { cert: "c.pem", key: "k.pem", minTtlMs: 0, tags: ["a", "b"] } }, "flag-set children with camelCase and snake_case spellings under flagCase any");
    expectOutput(viaAlias, { endpoint: { address: "tcp://b" }, webhook: { cert: "c.pem", key: "k.pem", tags: ["x", "y"] } }, "flag sets via alias");
    expectOutput(viaFixedAlias, { label: "fixed", note: "fixed", endpoint: { address: "tcp://fixed" } }, "flag sets via fixed-input alias");
    expectOutput(childStdin, { endpoint: { address: "tcp://a" }, webhook: { cert: "pem-data", key: "k.pem" } }, "flag-set child reading standard input");
    expectOutput(viaCall, { endpoint: { address: "tcp://a" }, webhook: { cert: "c", key: "k", tags: ["a", "b"] } }, "call with nested JSON");
    expectOutput(viaCallStdin, { endpoint: { address: "tcp://a" }, webhook: { cert: "c", key: "k", tags: ["a", "b"] } }, "call with nested JSON on stdin");
  });

  check("missing required flag sets or children fail before reading standard input, and conflicting stdin, direct, duplicate-spelling, or fixed flags are rejected", FLAG_SETS, async (signal) => {
    const namesFlag = (stderr: string, flag: string) => new RegExp(`(?:^|[^A-Za-z0-9-])${flag}(?![A-Za-z0-9-])`).test(stderr);
    const [missingRequiredSet, missingEndpointPrimary, missingWebhookKeyChildStdin, falsyActivatesWebhook, conflictingStdin, directContainer, duplicateChildSpellings, fixedPrimary, fixedChild] = await Promise.all([
      callStdin(signal, "open", "fixture", "flagsets", "--label", "ok", "--note", "-"),
      callStdin(signal, "open", "fixture", "flagsets", "--endpoint-mode", "gate", "--note", "-"),
      callStdin(signal, "open", "fixture", "flagsets", "--endpoint", "tcp://a", "--webhook-cert", "-"),
      callStdin(signal, "open", "fixture", "flagsets", "--endpoint", "tcp://a", "--webhook-min-ttl-ms", "0", "--note", "-"),
      callStdin(signal, bytes("x"), "fixture", "flagsets", "--endpoint", "tcp://a", "--webhook-cert", "-", "--webhook-key", "k.pem", "--note", "-"),
      run(signal, "fixture", "flagsets", "--endpoint", "tcp://a", "--webhook", '{"cert":"c","key":"k"}'),
      run(signal, "fixture", "flagsets", "--endpoint", "tcp://a", "--webhook-cert", "c.pem", "--webhook-key", "k.pem", "--webhook-min-ttl-ms", "0", "--webhookMinTtlMs", "1"),
      run(signal, "flagsets-fixed", "--endpoint", "tcp://other"),
      run(signal, "flagsets-fixed", "--endpoint-mode", "gate"),
    ]);
    expectEqual(missingRequiredSet.code, 3, "missing required --endpoint exit code");
    expectEqual(missingRequiredSet.stdout, "", "missing required --endpoint stdout");
    expect(namesFlag(missingRequiredSet.stderr, "--endpoint"), `stderr must name --endpoint, got ${JSON.stringify(missingRequiredSet.stderr)}`);

    expectEqual(missingEndpointPrimary.code, 3, "missing --endpoint with sibling exit code");
    expectEqual(missingEndpointPrimary.stdout, "", "missing --endpoint with sibling stdout");
    expect(namesFlag(missingEndpointPrimary.stderr, "--endpoint"), `stderr must name --endpoint, got ${JSON.stringify(missingEndpointPrimary.stderr)}`);

    expectEqual(missingWebhookKeyChildStdin.code, 3, "missing --webhook-key with child stdin exit code");
    expectEqual(missingWebhookKeyChildStdin.stdout, "", "missing --webhook-key with child stdin stdout");
    expect(namesFlag(missingWebhookKeyChildStdin.stderr, "--webhook-key"), `stderr must name --webhook-key, got ${JSON.stringify(missingWebhookKeyChildStdin.stderr)}`);

    expectEqual(falsyActivatesWebhook.code, 3, "falsy --webhook-min-ttl-ms 0 exit code");
    expectEqual(falsyActivatesWebhook.stdout, "", "falsy --webhook-min-ttl-ms 0 stdout");
    expect(
      namesFlag(falsyActivatesWebhook.stderr, "--webhook-cert") || namesFlag(falsyActivatesWebhook.stderr, "--webhook-key"),
      `stderr must name a missing required webhook flag, got ${JSON.stringify(falsyActivatesWebhook.stderr)}`,
    );

    for (const [label, result] of [
      ["conflicting stdin requests", conflictingStdin],
      ["direct --webhook flag", directContainer],
      ["duplicate flag-set child spellings", duplicateChildSpellings],
      ["fixed --endpoint flag", fixedPrimary],
      ["fixed --endpoint-mode flag", fixedChild],
    ] as const) {
      expectEqual(result.code, 3, `${label} exit code`);
      expectEqual(result.stdout, "", `${label} stdout`);
    }
  });
}

function checkWatch(check: Define, command: readonly string[], sessions: Sessions): void {
  const { watch: run } = runners(command, sessions);
  check("watchEvent writes each occurrence as one line of JSON, and exits with 0 when the subscription is complete", EVENTS, async (signal) => {
    const result = await run(signal, "watchEvent", "fixture.ticks", "--count", "2");
    expectEqual(result.code, 0, "exit code");
    expectEqual(
      occurrencesIn(result.stdout, "fixture.ticks").map((occurrence) => occurrence.data),
      [{ n: 1 }, { n: 2 }],
      "the data of the occurrences",
    );
    expectEqual(result.stderr, "", "standard error");
  });
  check("watchEvent with --cursor starts after the cursor, and takes a flag value that starts with - in the form --name=value", EVENTS, async (signal) => {
    const result = await run(signal, "watchEvent", "fixture.ticks", "--count", "3", "--cursor", "1", "--max-age-ms", "60000", "--key=--cursor");
    expectEqual(result.code, 0, "exit code");
    expectEqual(
      occurrencesIn(result.stdout, "fixture.ticks").map((occurrence) => [occurrence.data, occurrence.cursor]),
      [[{ n: 2 }, "2"], [{ n: 3 }, "3"]],
      "the data and the cursor of the occurrences",
    );
  });
  check("watchEvent writes an occurrence after a gap with truncated: true", EVENTS, async (signal) => {
    const result = await run(signal, "watchEvent", "fixture.ticks", "--count", "3", "--gap", "2");
    expectEqual(result.code, 0, "exit code");
    expectEqual(
      occurrencesIn(result.stdout, "fixture.ticks").map((occurrence) => [occurrence.data, occurrence.truncated ?? null]),
      [[{ n: 1 }, null], [{ n: 2 }, true], [{ n: 3 }, null]],
      "the data and truncated of the occurrences",
    );
  });
  check("watchEvent writes internal to standard error with exit code 5 after a defect", EVENTS, async (signal) => {
    const result = await run(signal, "watchEvent", "fixture.broken");
    expectEqual(result.code, 5, "exit code");
    expectEqual(occurrencesIn(result.stdout, "fixture.broken").map((occurrence) => occurrence.data), [{ n: 1 }], "the data of the occurrences");
    expect(/"kind":"internal"/.test(result.stderr), `standard error must contain the call failure internal, got ${JSON.stringify(result.stderr)}`);
  });
  for (const [kind, code] of [
    ["unauthenticated", 6],
    ["forbidden", 7],
    ["rate-limited", 8],
  ] as const) {
    check(`watchEvent failing before start with ${kind} writes ${kind} to standard error with exit code ${code}`, EVENTS, async (signal) => {
      const result = await run(signal, "watchEvent", "fixture.guarded", "--kind", kind);
      expectEqual(result.code, code, "exit code");
      expectEqual(result.stdout, "", "standard output");
      expectEqual(memberOf(parseJson(result.stderr), "kind"), kind, "kind on standard error");
    });
  }
  check("watchEvent failing before start with rate-limited and retryAfterSeconds writes retryAfterSeconds on standard error with exit code 8", EVENTS, async (signal) => {
    const result = await run(signal, "watchEvent", "fixture.guarded", "--kind", "rate-limited", "--retry-after-seconds", "60");
    expectEqual(result.code, 8, "exit code");
    expectEqual(result.stdout, "", "standard output");
    const parsed = parseJson(result.stderr);
    expectEqual(memberOf(parsed, "kind"), "rate-limited", "kind on standard error");
    expectEqual(memberOf(parsed, "retryAfterSeconds"), 60, "retryAfterSeconds on standard error");
  });
  check("watchEvent of an event outside the target fails as unknown-capability with exit code 2, also with --help", EVENTS, async (signal) => {
    for (const args of [["watchEvent", "fixture.secret"], ["watchEvent", "fixture.secret", "--help"]]) {
      const result = await run(signal, ...args);
      expectEqual(result.code, 2, `exit code of ${args.join(" ")}`);
      expectEqual(result.stdout, "", `standard output of ${args.join(" ")}`);
      expect(/"kind":"unknown-capability"/.test(result.stderr), `standard error of ${args.join(" ")} must contain the call failure unknown-capability, got ${JSON.stringify(result.stderr)}`);
    }
  });
  check("watchEvent reads its arguments from left to right, so a flag that takes a value takes --cursor as its value", EVENTS, async (signal) => {
    const result = await run(signal, "watchEvent", "fixture.ticks", "--count", "3", "--key", "--cursor", "--cursor", "1");
    expectEqual(result.code, 0, `exit code, with standard error ${JSON.stringify(result.stderr)}`);
    expectEqual(
      occurrencesIn(result.stdout, "fixture.ticks").map((occurrence) => occurrence.data),
      [{ n: 2 }, { n: 3 }],
      "the data of the occurrences with the key --cursor, after the cursor 1",
    );
  });
  for (const [name, args, code] of [
    ["watchEvent with no event id has exit code 3", ["watchEvent"], 3],
    ["watchEvent with invalid input has exit code 3", ["watchEvent", "fixture.ticks", "--count", "101"], 3],
    ["watchEvent with a missing required flag has exit code 3", ["watchEvent", "fixture.ticks"], 3],
    ["watchEvent with an unknown flag has exit code 3", ["watchEvent", "fixture.ticks", "--count", "1", "--nope", "x"], 3],
    ["watchEvent with a -- after the value of a flag has exit code 3", ["watchEvent", "fixture.ticks", "--count", "1", "--key", "--cursor", "--"], 3],
    ["watchEvent with a --max-age-ms that is not an integer has exit code 3", ["watchEvent", "fixture.ticks", "--count", "1", "--max-age-ms", "soon"], 3],
    ["watchEvent with a --max-age-ms that is a fraction has exit code 3", ["watchEvent", "fixture.ticks", "--count", "1", "--max-age-ms", "1.5"], 3],
  ] as const) {
    check(name, EVENTS, async (signal) => {
      await expectUsageError(run(signal, ...args), code);
    });
  }
}

async function checkWatchInterrupt(checks: Checks, command: readonly string[], sessions: Sessions): Promise<void> {
  await checks.run("an interrupt cancels watch with exit code 130", EVENTS, async (signal) => {
    const directory = await mkdtemp(join(tmpdir(), "acid-cat-conform-"));
    const marker = join(directory, "watching");
    try {
      const { child, run: watched, interrupt } = start(command, ["watchEvent", "fixture.watch", "--key", "interrupt", "--marker", marker], signal, "empty", { sessions, watch: true });
      const ended = () => child.exitCode !== null || child.signalCode !== null;
      const state = await until("the subscription writes its marker file", async () => (existsSync(marker) ? "marked" : ended() ? "ended" : "waiting"), (each) => each !== "waiting", signal);
      if (state === "marked") interrupt();
      const result = await watched;
      expect(state === "marked", `the subscription must start before the interrupt, but the command line ended with ${result.code}: ${result.stderr}`);
      expect(result.signal === null, `the process must exit, not end by the signal ${result.signal}`);
      expectEqual(result.code, 130, "exit code");
      expectEqual(result.stdout, "", "standard output");
      expectEqual(result.stderr, "", "standard error");
      await until("the subscription ends and deletes its marker file", async () => !existsSync(marker), (ended) => ended, signal);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}
