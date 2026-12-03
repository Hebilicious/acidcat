import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { z } from "zod";

import { cliAfterPage, cliFirstPage, cliOutputKind, cliPages, cliStandardInput, cliWritten } from "@acid-cat/spec-ts";
import type { Outcome } from "@acid-cat/spec-ts";

import { autoForm, outputChoice, outputErrors, outputFlagHelp, outputRun } from "../src/cli-output.ts";

const Form = z.enum(["human", "json"]);
const Words = z.array(z.string());
const Env = z.record(z.string(), z.string());
const Flag = z
  .union([z.object({ names: Words, form: Form }), z.object({ names: Words, values: z.array(z.tuple([z.string(), Form])) })])
  .transform((flag) => ("form" in flag ? flag : { names: flag.names, values: Object.fromEntries(flag.values) }));
const Pages = z.union([z.object({ limit: z.enum(["none", "any"]) }), z.object({ limit: z.literal("up-to"), maximum: z.number() })]);
const Cases = z.object({
  auto: z.array(z.object({ isTerminal: z.boolean(), env: Env, form: Form })),
  problems: z.object({ others: z.array(z.tuple([z.string(), z.string()])), cases: z.array(z.object({ flags: z.array(Flag), messages: Words })) }),
  choices: z.object({
    flags: z.array(Flag),
    cases: z.array(
      z.union([
        z.object({ args: Words, error: z.string() }),
        z.object({ args: Words, form: Form.nullable(), rest: Words }),
      ]),
    ),
  }),
  decisions: z.object({
    flags: z.array(Flag),
    cases: z.array(
      z.intersection(
        z.object({ default: z.enum(["auto", "json"]), isTerminal: z.boolean(), env: Env, args: Words }),
        z.union([z.object({ exitCode: z.number(), error: z.string() }), z.object({ form: Form, rest: Words })]),
      ),
    ),
  }),
  help: z.array(z.object({ flag: Flag, line: z.string() })),
  results: z.array(
    z.object({
      output: z.record(z.string(), z.unknown()).optional(),
      $defs: z.record(z.string(), z.record(z.string(), z.unknown())),
      kind: z.enum(["none", "document", "other"]),
      mediaType: z.string().optional(),
      end: z.enum(["value", "failure", "call-failure"]),
      written: z.enum(["nothing", "form", "document"]),
    }),
  ),
  inputs: z.array(
    z.object({
      property: z.record(z.string(), z.unknown()),
      $defs: z.record(z.string(), z.record(z.string(), z.unknown())),
      reads: z.enum(["none", "document", "json"]),
    }),
  ),
  pagings: z.array(
    z.object({
      input: z.record(z.string(), z.unknown()),
      output: z.record(z.string(), z.unknown()).optional(),
      $defs: z.record(z.string(), z.record(z.string(), z.unknown())),
      pages: Pages.nullable(),
    }),
  ),
  firstPages: z.array(z.object({ pages: Pages, input: z.unknown(), sent: z.unknown() })),
  pageSteps: z.array(
    z.intersection(
      z.object({ pages: Pages, input: z.unknown(), items: z.array(z.unknown()), page: z.unknown() }),
      z.union([z.object({ last: z.unknown() }), z.object({ next: z.unknown(), gathered: z.array(z.unknown()) })]),
    ),
  ),
});

const cases = Cases.parse(JSON.parse(readFileSync(new URL("fixtures/cli-output-cases.json", import.meta.url), "utf8")));

test("the automatic form gives the form of the model in each case", () => {
  for (const { isTerminal, env, form } of cases.auto) assert.equal(autoForm(isTerminal, env), form, JSON.stringify({ isTerminal, env }));
});

test("the check of the output flags gives the messages of the model in each case", () => {
  const others = new Map(cases.problems.others);
  for (const { flags, messages } of cases.problems.cases) assert.deepEqual(outputErrors(flags, others), messages, JSON.stringify(flags));
});

test("the output flags in the arguments give the form, the arguments or the error of the model in each case", () => {
  const { flags } = cases.choices;
  for (const expected of cases.choices.cases) {
    const wanted = "error" in expected ? { error: expected.error } : { form: expected.form ?? undefined, args: expected.rest };
    assert.deepEqual(outputChoice(flags, expected.args), wanted, JSON.stringify(expected));
  }
});

test("the output flag, the default and the automatic form give the form or the exit code of the model in each case", () => {
  const { flags } = cases.decisions;
  for (const expected of cases.decisions.cases) {
    const wanted = "error" in expected ? { exitCode: expected.exitCode, error: expected.error } : { form: expected.form, args: expected.rest };
    const actual = outputRun(flags, expected.args, expected.default, () => autoForm(expected.isTerminal, expected.env));
    assert.deepEqual(actual, wanted, JSON.stringify(expected));
  }
});

test("the help of each output flag is the line of the model", () => {
  for (const { flag, line } of cases.help) assert.equal(outputFlagHelp(flag), line, JSON.stringify(flag));
});

const ENDS: { readonly [end in "value" | "failure" | "call-failure"]: Outcome<unknown, unknown> } = {
  value: { ok: true, value: null },
  failure: { ok: false, error: { _tag: "Busy" } },
  "call-failure": { kind: "internal", message: "The call failed." },
};

test("the output schema and the end of each call give what the command line writes, as in the model", () => {
  for (const { output, $defs, kind, mediaType, end, written } of cases.results) {
    const actual = cliOutputKind(output, $defs);
    const where = JSON.stringify({ output, $defs, end });
    assert.deepEqual(actual, kind === "document" ? { kind, mediaType } : { kind }, where);
    assert.equal(cliWritten(ENDS[end], actual), written, where);
  }
});

test("the schema of each property tells what the value - reads from standard input, as in the model", () => {
  for (const { property, $defs, reads } of cases.inputs) assert.equal(cliStandardInput(property, $defs), reads, JSON.stringify({ property, $defs }));
});

test("the input and the output schemas of each capability tell if its output is a page output, as in the model", () => {
  for (const { input, output, $defs, pages } of cases.pagings) assert.deepEqual(cliPages(input, output, $defs), pages ?? undefined, JSON.stringify({ input, output, $defs }));
});

test("the first call of a page output sends the limit of the model", () => {
  for (const { pages, input, sent } of cases.firstPages) assert.deepEqual(cliFirstPage(pages, input), sent, JSON.stringify({ pages, input }));
});

test("each page gives the value to write or the next call of the model", () => {
  for (const { pages, input, items, page, ...step } of cases.pageSteps) {
    const expected = "last" in step ? { last: step.last } : { next: step.next, gathered: step.gathered };
    assert.deepEqual(cliAfterPage(pages, input, items, page), expected, JSON.stringify({ pages, input, items, page }));
  }
});
