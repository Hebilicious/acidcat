import type { ViewRequest } from "@acid-cat/spec-ts";
import type { ValueFlagsOf } from "./cli-commands.ts";
import { viewArguments } from "./cli-views.ts";
import type { ViewCommands } from "./cli-views.ts";
import {
  AGENT_VARIABLES,
  AND_WORD,
  CI_VARIABLE,
  FALSE_VALUES,
  FORM_NAMES,
  INVALID_INPUT_EXIT_CODE,
  LIST_SEPARATOR,
  MESSAGES,
  NAME_SEPARATOR,
  OR_WORD,
  TRIM_CHARACTERS,
  VALUE_SEPARATOR,
} from "./cli-output.generated.ts";

type Form = "human" | "json";

type OutputFlag =
  | { readonly names: readonly string[]; readonly form: Form; readonly values?: undefined }
  | { readonly names: readonly string[]; readonly values: { readonly [value: string]: Form }; readonly form?: undefined };

function trimmed(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && TRIM_CHARACTERS.includes(value.charAt(start))) start += 1;
  while (end > start && TRIM_CHARACTERS.includes(value.charAt(end - 1))) end -= 1;
  return value.slice(start, end);
}

const asciiLowercase = (value: string): string => value.replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase());

const isTruthy = (value: string | undefined): boolean => value !== undefined && !FALSE_VALUES.includes(asciiLowercase(trimmed(value)));

export function autoForm(stdoutIsTerminal: boolean, environment: { readonly [name: string]: string | undefined }): Form {
  if (!stdoutIsTerminal || isTruthy(environment[CI_VARIABLE]) || AGENT_VARIABLES.some((name) => isTruthy(environment[name]))) return "json";
  return "human";
}

const LONG_NAME = /^--[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

const SHORT_NAME = /^-[A-Za-z0-9]$/;

export function outputErrors(flags: readonly OutputFlag[], otherFlags: ReadonlyMap<string, string>): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const flag of flags) {
    const [first] = flag.names;
    if (first === undefined) errors.push(MESSAGES.noName);
    for (const name of flag.names) {
      if (!LONG_NAME.test(name) && !SHORT_NAME.test(name)) {
        errors.push(filled(MESSAGES.badName, { name }));
        continue;
      }
      if (seen.has(name)) errors.push(filled(MESSAGES.sameAsOutputFlag, { name }));
      seen.add(name);
      const other = otherFlags.get(name);
      if (other !== undefined) errors.push(filled(MESSAGES.sameAsOther, { name, other }));
    }
    if (first !== undefined && flag.values !== undefined && Object.keys(flag.values).length === 0) errors.push(filled(MESSAGES.noValues, { name: first }));
  }
  return errors;
}

export const filled = (template: string, parts: { readonly [name: string]: string }): string =>
  template.replaceAll(/\{(\w+)\}/g, (placeholder, name: string) => parts[name] ?? placeholder);

const joined = (values: readonly string[], word: string): string =>
  values.length < 2 ? values.join("") : `${values.slice(0, -1).join(LIST_SEPARATOR)} ${word} ${values.at(-1) ?? ""}`;

const codePoints = (text: string): number[] => Array.from(text, (character) => character.codePointAt(0) ?? 0);

function byCodePoint(left: string, right: string): number {
  const others = codePoints(right);
  for (const [index, code] of codePoints(left).entries()) {
    const other = others[index];
    if (other === undefined) return 1;
    if (code !== other) return code - other;
  }
  return codePoints(left).length - others.length;
}

const sortedValues = (values: { readonly [value: string]: Form }): readonly (readonly [string, Form])[] =>
  Object.entries(values).sort(([left], [right]) => byCodePoint(left, right));

export function outputFlagHelp(flag: OutputFlag): string {
  const names = flag.names.join(NAME_SEPARATOR);
  if (flag.values === undefined) return filled(MESSAGES.switchHelp, { names, form: FORM_NAMES[flag.form] });
  const values = sortedValues(flag.values);
  const meanings = values.map(([value, form]) => filled(MESSAGES.meaning, { value, form: FORM_NAMES[form] }));
  return filled(MESSAGES.valuesHelp, { names, values: values.map(([value]) => value).join(VALUE_SEPARATOR), meanings: joined(meanings, AND_WORD) });
}

export type OutputChoice = { readonly form: Form | undefined; readonly args: readonly string[]; readonly error?: undefined } | { readonly error: string };

// Package runners, such as `pnpm` and `npx`, pass a `--` before the arguments of the program.
export const programArguments = (args: readonly string[]): readonly string[] => (args[0] === "--" ? args.slice(1) : args);

const isHelpArgument = (arg: string, allowShortHelp: boolean): boolean =>
  arg === "--help" || (allowShortHelp && arg === "-h");

type ParsedOutputChoice =
  | { readonly form: Form | undefined; readonly args: readonly string[]; readonly explicitJson: boolean; readonly error?: undefined }
  | { readonly error: string };

function parseOutputChoice(flags: readonly OutputFlag[], args: readonly string[], valueFlagsOf?: ValueFlagsOf): ParsedOutputChoice {
  const rest: string[] = [];
  let form: Form | undefined;
  let explicitJson = false;
  const allowShortHelp = !flags.some(({ names }) => names.includes("-h"));
  const items = programArguments(args);
  for (let index = 0; index < items.length; index++) {
    const arg = items[index];
    if (arg === undefined) continue;
    if (arg === "--") {
      rest.push(...items.slice(index));
      break;
    }
    const [name = arg, inline] = arg.startsWith("--") ? arg.split(/=(.*)/s, 2) : [arg];
    const flag = flags.find(({ names }) => names.includes(name));
    if (flag === undefined || (flag.values === undefined && inline !== undefined)) {
      rest.push(arg);
      if (inline === undefined && valueFlagsOf !== undefined && valueFlagsOf(rest).includes(arg)) {
        const next = items[index + 1];
        if (next !== undefined && !isHelpArgument(next, allowShortHelp)) {
          rest.push(next);
          index += 1;
        }
      }
      continue;
    }
    if (flag.values === undefined) {
      form = flag.form;
      if (name === "--json") explicitJson = true;
      continue;
    }
    if (inline === undefined) {
      const next = items[index + 1];
      if (next !== undefined && isHelpArgument(next, allowShortHelp)) continue;
    }
    const value = inline ?? items[++index];
    const chosen = value === undefined || !Object.hasOwn(flag.values, value) ? undefined : flag.values[value];
    if (chosen === undefined) return { error: filled(MESSAGES.badValue, { name, values: joined(sortedValues(flag.values).map(([each]) => each), OR_WORD) }) };
    form = chosen;
  }
  return { form, args: rest, explicitJson };
}

export function outputChoice(flags: readonly OutputFlag[], args: readonly string[], valueFlagsOf?: ValueFlagsOf): OutputChoice {
  const parsed = parseOutputChoice(flags, args, valueFlagsOf);
  return parsed.error !== undefined ? { error: parsed.error } : { form: parsed.form, args: parsed.args };
}

export type OutputRun = { readonly view?: ViewRequest; readonly form: Form; readonly args: readonly string[]; readonly exitCode?: undefined } | { readonly exitCode: number; readonly error: string };

export function outputRun(
  flags: readonly OutputFlag[],
  args: readonly string[],
  fallback: "auto" | "json" | undefined,
  auto: () => Form,
  commands?: ViewCommands,
  valueFlagsOf?: ValueFlagsOf,
): OutputRun {
  const chosen = parseOutputChoice(flags, args, valueFlagsOf);
  if (chosen.error !== undefined) return { exitCode: INVALID_INPUT_EXIT_CODE, error: chosen.error };
  const form = chosen.form ?? (fallback === "auto" ? auto() : "json");
  if (commands === undefined) return { form, args: chosen.args };
  const selected = viewArguments(chosen.args, commands, chosen.explicitJson, valueFlagsOf);
  if (selected.error !== undefined) return { exitCode: INVALID_INPUT_EXIT_CODE, error: JSON.stringify({ kind: "invalid-input", message: selected.error }) };
  return { ...selected, form: selected.view === "json" ? "json" : form };
}

const style =
  (color: boolean, open: number, close: number) =>
  (text: string): string =>
    color ? `\u001B[${open}m${text}\u001B[${close}m` : text;

export const ui = (color: boolean) => ({
  bold: style(color, 1, 22),
  dim: style(color, 2, 22),
  ok: style(color, 32, 39),
  warn: style(color, 33, 39),
  error: style(color, 31, 39),
  table,
});

export function table(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const lines = [header, ...rows];
  const widths = header.map((_, column) => Math.max(...lines.map((line) => (line[column] ?? "").length)));
  return lines.map((line) => widths.map((width, column) => (line[column] ?? "").padEnd(width)).join("  ").trimEnd()).join("\n");
}
