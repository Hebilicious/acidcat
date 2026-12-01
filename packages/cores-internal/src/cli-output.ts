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

/** The automatic form: human when standard output is a terminal and the environment shows no CI and no coding agent, else JSON. */
export function autoForm(stdoutIsTerminal: boolean, environment: { readonly [name: string]: string | undefined }): Form {
  if (!stdoutIsTerminal || isTruthy(environment[CI_VARIABLE]) || AGENT_VARIABLES.some((name) => isTruthy(environment[name]))) return "json";
  return "human";
}

const LONG_NAME = /^--[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

const SHORT_NAME = /^-[A-Za-z0-9]$/;

/** The problems of the output flags. `otherFlags` gives what each other flag of the command line is. */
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

/** The line of an output flag in the help. */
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

/** The form that the output flags in the arguments choose, and the other arguments. The last output flag wins. */
export function outputChoice(flags: readonly OutputFlag[], args: readonly string[]): OutputChoice {
  const rest: string[] = [];
  let form: Form | undefined;
  const items = programArguments(args).values();
  for (const arg of items) {
    if (arg === "--") {
      rest.push(arg, ...items);
      break;
    }
    const [name = arg, inline] = arg.startsWith("--") ? arg.split(/=(.*)/s, 2) : [arg];
    const flag = flags.find(({ names }) => names.includes(name));
    if (flag === undefined || (flag.values === undefined && inline !== undefined)) {
      rest.push(arg);
      continue;
    }
    if (flag.values === undefined) {
      form = flag.form;
      continue;
    }
    const value = inline ?? items.next().value;
    const chosen = value === undefined || !Object.hasOwn(flag.values, value) ? undefined : flag.values[value];
    if (chosen === undefined) return { error: filled(MESSAGES.badValue, { name, values: joined(sortedValues(flag.values).map(([each]) => each), OR_WORD) }) };
    form = chosen;
  }
  return { form, args: rest };
}

export type OutputRun = { readonly form: Form; readonly args: readonly string[]; readonly exitCode?: undefined } | { readonly exitCode: number; readonly error: string };

/** The form of a run and the other arguments, or the exit code and the error of a bad output flag. */
export function outputRun(flags: readonly OutputFlag[], args: readonly string[], fallback: "auto" | "json" | undefined, auto: () => Form): OutputRun {
  const chosen = outputChoice(flags, args);
  if (chosen.error !== undefined) return { exitCode: INVALID_INPUT_EXIT_CODE, error: chosen.error };
  return { form: chosen.form ?? (fallback === "auto" ? auto() : "json"), args: chosen.args };
}

const style =
  (color: boolean, open: number, close: number) =>
  (text: string): string =>
    color ? `\u001B[${open}m${text}\u001B[${close}m` : text;

/** The styles and the table that a formatter of the command line gets. */
export const ui = (color: boolean) => ({
  bold: style(color, 1, 22),
  dim: style(color, 2, 22),
  ok: style(color, 32, 39),
  warn: style(color, 33, 39),
  error: style(color, 31, 39),
  table,
});

/** A table: the header, then one line for each row. The columns are separated by two spaces and padded to the widest cell. */
export function table(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const lines = [header, ...rows];
  const widths = header.map((_, column) => Math.max(...lines.map((line) => (line[column] ?? "").length)));
  return lines.map((line) => widths.map((width, column) => (line[column] ?? "").padEnd(width)).join("  ").trimEnd()).join("\n");
}
