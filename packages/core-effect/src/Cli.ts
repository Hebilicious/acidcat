import type { AttachmentStore } from "@acid-cat/shared-ts/attachments";
import { nodeReadAttachmentFile, registerCliAttachment } from "@acid-cat/shared-ts/cli-attachments";
import type { CliAttachmentFile } from "@acid-cat/shared-ts/cli-attachments";
import { checkCommandPaths, commandValueFlags, takenFlags } from "@acid-cat/shared-ts/cli-commands";
import type { ValueFlagsOf } from "@acid-cat/shared-ts/cli-commands";
import { outputErrors, outputFlagHelp, outputRun, programArguments, ui } from "@acid-cat/shared-ts/cli-output";
import type { ViewCommands } from "@acid-cat/shared-ts/cli-views";
import { viewCommands, viewMetadata, viewResult } from "@acid-cat/shared-ts/cli-views";
import { MESSAGES, PROGRAM_FLAGS } from "@acid-cat/shared-ts/cli-output.generated";
import {
  callFailureJson,
  CLI_EXIT_CODES,
  CLI_RESUME_FLAG_DESCRIPTIONS,
  CLI_WATCH_EXIT_CODES,
  cliAfterPage,
  cliAliases,
  cliAliasFlagNames,
  cliAliasFlagSets,
  cliAliasInput,
  cliAliasOfArgs,
  cliAliasSynopsis,
  cliAliasUsage,
  cliCheckFlagSets,
  cliCommandList,
  cliEventSynopsis,
  cliEventUsage,
  cliExitCode,
  cliFilterFields,
  cliFilters,
  cliFirstPage,
  cliFlagCase,
  cliFlagErrors,
  cliFlagName,
  cliFlagSetsOf,
  cliHelp,
  cliInputSchema,
  cliInvocation,
  cliJsonArray,
  cliNormalizeFlagArgs,
  cliOutputKind,
  cliPages,
  cliPositions,
  cliReadArguments,
  cliReconstructFlagSets,
  cliRepeatedItems,
  cliResolve,
  cliStandardInput,
  cliSynopsis,
  cliUsage,
  cliValueFlags,
  cliWritten,
  commandPath,
  isAttachmentSchema,
  isCallFailure,
  isJsonObject,
  MISSING_CAPABILITY_MESSAGE,
  ownMember,
  resolveCliFlagSets,
  targetCatalog,
  unavailable,
} from "@acid-cat/spec-ts";
import type { Availability, CallFailure, CliAlias, CliFilterField, CliFlagSets, CliPosition, CliStandardInput, JsonObject, Occurrence, Outcome, ResolvedCliFlagSet, Resume, ViewRequest } from "@acid-cat/spec-ts";
import { Console, Context, Effect, Exit, Logger, Option, Predicate, Schema, Scope, Stdio, Stream } from "effect";
import { Argument, CliConfig, CliError, CliOutput, Command, CommandSpec, Flag, Primitive } from "effect/cli";
import type { HelpDoc } from "effect/cli";

import * as App from "./App.ts";
import type { AnySchema } from "./Capability.ts";
import { KeepWrittenExitCode } from "./internal/exitCode.ts";
import { formOf, hasColor, layout } from "./internal/human.ts";
import type { Environment, Form, OutputFlag, Ui } from "./internal/human.ts";
import type * as Provider from "./Provider.ts";
import * as Session from "./Session.ts";

export { formOf, layout } from "./internal/human.ts";
export type { Environment, Form, OutputFlag, Ui } from "./internal/human.ts";
export type { CliAttachmentFile } from "@acid-cat/shared-ts/cli-attachments";

/** The human form of the output. Without it, the command line writes JSON only, and takes no output flag. */
export interface Output {
  /**
   * The flags that choose the form. They can be anywhere in the arguments. When the arguments give more than one, the
   * last one wins.
   */
  readonly flags?: readonly OutputFlag[] | undefined;
  /**
   * The form when the arguments give no output flag. The default is `"json"`. `"auto"` is the human form when standard
   * output is a terminal and no CI and no coding agent is detected (see `formOf`), and JSON in all other cases.
   */
  readonly default?: "auto" | "json" | undefined;
  /**
   * How the human form writes the outcomes of some capabilities and the occurrences of some events. Make each one with
   * `App.format`. Without a format, the human form writes the generic layout of the value. `command` throws if two
   * formats have the same id, or if the id of a format is not in the target `target`.
   */
  readonly formats?: readonly App.Format[] | undefined;
}

export interface Options {
  readonly name: string;
  readonly version: string;
  /** The target that the command line serves. The default is `"cli"`. */
  readonly target?: string | undefined;
  /**
   * The help text of the root command. The default is the description of the application, then its title, then
   * `name`.
   */
  readonly description?: string | undefined;
  /**
   * The human form of the output: its flags, its default and its formats. Without it, the command line writes JSON
   * only. `command` throws if the name of an output flag is not valid, is in two output flags, or is the name of
   * another flag: `--help`, `--version`, `--cursor`, `--max-age-ms`, a flag alias, or a flag of the input of a
   * capability or an event of the target.
   */
  readonly output?: Output | undefined;
  /**
   * The time in milliseconds that `NodeCli.main` gives the call or the subscription to end after an interrupt, before
   * the process exits with 130. The default is `INTERRUPT_GRACE_MS`.
   */
  readonly interruptGraceMs?: number | undefined;
  /** Pluggable attachment store for local attachment flags. Defaults to an in-memory store. */
  readonly attachments?: AttachmentStore | undefined;
}

export const AttachmentFiles = Context.Reference<(filePath: string) => Promise<CliAttachmentFile | undefined>>(
  "@acid-cat/core-effect/Cli/AttachmentFiles",
  { defaultValue: () => nodeReadAttachmentFile },
);

/**
 * Standard output, and the environment of the process, that decide the form of the output under `default: "auto"`
 * of `Output`, and the layout of the JSON form: one line, or many lines with an indent of 2 on a terminal. The
 * default is no terminal, so the form is JSON on one line. `NodeCli` gives the ones of the process.
 */
export interface Terminal {
  readonly stdoutIsTerminal: boolean;
  readonly environment: Environment;
}

export const Terminal = Context.Reference<Terminal>("@acid-cat/core-effect/Cli/Terminal", {
  defaultValue: () => ({ stdoutIsTerminal: false, environment: {} }),
});

interface Presentation {
  readonly view?: ViewRequest;
  readonly form: Form;
  readonly ui: Ui;
}

const Presentation = Context.Reference<Presentation>("@acid-cat/core-effect/Cli/Presentation", { defaultValue: () => ({ form: "json", ui: ui(false) }) });

const DocumentOutput = Context.Reference<Stdio.Stdio["stdout"] | undefined>("@acid-cat/core-effect/Cli/DocumentOutput", { defaultValue: () => undefined });

const writeDocument = (text: string) =>
  Effect.flatMap(DocumentOutput, (stdout) =>
    stdout === undefined ? Effect.die(new Error("Only runCommand can write a document.")) : Effect.orDie(Stream.run(Stream.make(text), stdout())),
  );

const StandardInput = Context.Reference<Stdio.Stdio["stdin"] | undefined>("@acid-cat/core-effect/Cli/StandardInput", { defaultValue: () => undefined });

const writeJson = (value: unknown) =>
  Effect.gen(function* () {
    const { stdoutIsTerminal } = yield* Terminal;
    yield* Console.log(stdoutIsTerminal ? JSON.stringify(value, null, 2) : JSON.stringify(value));
  });

const ViewedCommands = Context.Reference<ViewCommands | undefined>("@acid-cat/core-effect/Cli/ViewCommands", { defaultValue: () => undefined });

const CommandValueFlags = Context.Reference<ValueFlagsOf | undefined>("@acid-cat/core-effect/Cli/CommandValueFlags", { defaultValue: () => undefined });

const OutputSettings = Context.Reference<Output | undefined>("@acid-cat/core-effect/Cli/Output", { defaultValue: () => undefined });

interface AliasEntry {
  readonly name: string;
  readonly arguments: readonly string[];
  readonly usage: string;
  readonly synopsis: string;
  readonly help: string;
  readonly default: boolean;
  readonly flags: readonly string[];
  readonly positions: readonly CliPosition[];
  readonly valueFlags: readonly string[];
  readonly normalize: (args: readonly string[]) => { readonly args: readonly string[] } | { readonly error: string };
}

/**
 * The help of a capability or an event, or the command list of a shared prefix (spec/surfaces/cli.md#commands). The
 * help formatter writes it in place of the help of `effect/cli`.
 */
const HelpText = Context.Reference<string | undefined>("@acid-cat/core-effect/Cli/HelpText", { defaultValue: () => undefined });

const Aliases = Context.Reference<ReadonlyArray<AliasEntry>>("@acid-cat/core-effect/Cli/Aliases", { defaultValue: () => [] });

const pathKey = (words: readonly string[]): string => words.join(" ");

const SharedPrefixes = Context.Reference<ReadonlySet<string>>("@acid-cat/core-effect/Cli/SharedPrefixes", { defaultValue: () => new Set() });

const CommandPaths = Context.Reference<ReadonlyArray<ReadonlyArray<string>>>("@acid-cat/core-effect/Cli/CommandPaths", { defaultValue: () => [] });

interface ValueFlagsOfCommand {
  readonly path: readonly string[];
  readonly valueFlags: readonly string[];
  readonly normalize: (args: readonly string[]) => { readonly args: readonly string[] } | { readonly error: string };
}

const ValueFlagsOfCommands = Context.Reference<ReadonlyArray<ValueFlagsOfCommand>>("@acid-cat/core-effect/Cli/ValueFlagsOfCommands", { defaultValue: () => [] });

/**
 * `effect/cli` reads a flag alias such as `--on` as a flag, never as a command, and the arguments of a process cannot
 * contain NUL, so no user can give this name.
 */
const aliasSubcommandName = (name: string): string => `\u0000${name}`;

const UNKNOWN_EVENT = aliasSubcommandName("watchEvent");

const WatchEventName = Context.Reference<string | undefined>("@acid-cat/core-effect/Cli/WatchEventName", { defaultValue: () => undefined });

const withoutAliasMarks = (text: string): string => text.replaceAll("\u0000", "");

/** The formatter of `effect/cli` escapes the NUL of a command in an error, so the command loses it before. */
const withoutAliasMarksIn = (error: CliError.CliError): CliError.CliError =>
  error._tag === "UnrecognizedOption" && error.command !== undefined
    ? new CliError.UnrecognizedOption({ option: error.option, suggestions: error.suggestions, command: error.command.map(withoutAliasMarks) })
    : error;

const availabilityOf = (provider: Provider.Shape, ids: readonly string[]): Effect.Effect<ReadonlyArray<Availability>, Session.CallFailed> =>
  Effect.map(provider.capabilities, (listed) =>
    ids.map((id): Availability => {
      const entry = listed.find((each) => each.id === id);
      if (entry === undefined) return unavailable(MISSING_CAPABILITY_MESSAGE);
      return entry.available ? { available: true } : { available: false, reason: entry.reason };
    }),
  );

/**
 * The command line as an Effect. Exit codes follow spec/surfaces/cli.md. To run it as the main program of a Node.js
 * process, use `NodeCli.main` from `@acid-cat/core-effect/node`.
 */
export const run = <R>(app: App.App<R>, options: Options) =>
  runCommand(command(app, options), options);

/**
 * The default presenter of `effect/cli` writes the help of an invalid invocation to standard output, but standard
 * output must be empty for exit codes 2 and 3 (spec/surfaces/cli.md#outcomes).
 */
const usageErrorsOnStderr = (isSharedPrefix: (commandPath: readonly string[]) => boolean, watchEvent: string | undefined): CliOutput.Presenter => ({
  present: (event) =>
    event._tag === "InvalidInvocation"
      ? Effect.gen(function* () {
          const formatter = yield* CliOutput.Formatter;
          yield* Console.error(formatter.formatHelpDoc(event.helpDoc));
          if (!isSharedPrefix(event.commandPath)) yield* Console.error(formatter.formatErrors(event.errors));
        })
      : event._tag === "Help" && event.reason === "Implicit"
        ? Effect.gen(function* () {
            const usage = parentUsageError(event.commandPath, watchEvent);
            if (usage === undefined) return yield* CliOutput.defaultPresenter.present(event);
            const formatter = yield* CliOutput.Formatter;
            yield* Console.error(formatter.formatHelpDoc(event.helpDoc));
            if (Context.get(event.helpDoc.annotations, HelpText) === undefined) yield* Console.error(usage.message);
          })
        : CliOutput.defaultPresenter.present(event),
});

/**
 * `effect/cli` shows the help of a command that only contains other commands when it runs with no subcommand, as if the
 * help was asked for.
 */
function parentUsageError(commandPath: readonly string[], watchEvent: string | undefined): { readonly message: string; readonly code: number } | undefined {
  const words = commandPath.slice(1);
  if (words.length === 0) return undefined;
  return words.join(" ") === watchEvent
    ? { message: "Give the id of an event.", code: CLI_EXIT_CODES["invalid-input"] }
    : { message: `There is no command ${words.join(" ")}.`, code: CLI_EXIT_CODES["unknown-capability"] };
}

/**
 * Run a command that `command` made, after the application changed it: for example with its own flags
 * (`Command.withGlobalFlags`), or with services that depend on them (`Command.provide`). Usage errors set the exit
 * code with `exitCodeOf`. Other failures of the command stay in the error channel. Standard output carries only the
 * outcomes, so the logs and the usage errors go to standard error.
 *
 * When the first one or two arguments are the name of an alias (spec/surfaces/cli.md#aliases), and do not start with
 * the path of a command, the subcommand of the alias makes the call or the subscription, and `<alias> --help` writes
 * the usage of the alias. With a default alias, the program runs it when there is no argument, or when the first
 * argument starts with `--` and is not a flag alias or a global flag: then all the arguments are its flags. The help of
 * the root command ends with the aliases. The program stops with a defect when it starts if the name of a flag alias,
 * or of a flag of the default alias, is the name of a global flag: a flag of `effect/cli`, such as `--log-level`, or a
 * flag of the application. A `--` after the first argument is an argument.
 */
export const runCommand = <Name extends string, Input, ContextInput, E, R>(
  command: Command.Command<Name, Input, ContextInput, E, R>,
  options: { readonly version: string },
): Effect.Effect<void | number, Exclude<E, CliError.CliError>, R | Command.Environment> => {
  const aliases = Context.get(command.annotations, Aliases);
  const paths = Context.get(command.annotations, CommandPaths);
  const watchEvent = Context.get(command.annotations, WatchEventName);
  const valueFlagsOfCommands = Context.get(command.annotations, ValueFlagsOfCommands);
  const withValuesOfTheCommand = (args: readonly string[]): { readonly args: readonly string[] } | { readonly error: string } => {
    const [first, id] = args;
    const found = valueFlagsOfCommands.find(({ path }) => path.every((word, index) => args[index] === word));
    if (first === watchEvent && id !== undefined && !id.startsWith("-") && found === undefined) return { args: [UNKNOWN_EVENT, id] };
    if (found === undefined) return { args };
    if (isHelp(args)) return { args: args.filter((arg) => arg !== "--") };
    const normalized = found.normalize(args.slice(found.path.length));
    if ("error" in normalized) return normalized;
    return { args: [...found.path, ...withFlagValuesJoined(normalized.args, found.valueFlags)] };
  };
  const settings = Context.get(command.annotations, OutputSettings);
  const views = Context.get(command.annotations, ViewedCommands);
  const valueFlagsOf = Context.get(command.annotations, CommandValueFlags);
  const claimed = new Set(settings?.flags?.flatMap(({ names }) => names) ?? []);
  const sharedPrefixes = Context.get(command.annotations, SharedPrefixes);
  const isSharedPrefix = (commandPath: readonly string[]) => sharedPrefixes.has(pathKey(commandPath.slice(1)));
  const isInvalidSharedPrefix = (error: CliError.CliError) => error._tag === "ShowHelp" && error.errors.length > 0 && isSharedPrefix(error.commandPath);
  const dispatch = (args: readonly string[]) =>
    Effect.gen(function* () {
    const run = Command.runWith(command, { version: options.version });
    const runWith = (prepared: readonly string[]) => run(dashesAsArguments(prepared));
    const runPrepared = (prepared: { readonly args: readonly string[] } | { readonly error: string }) =>
      "error" in prepared ? invalidInput(prepared.error) : runWith(prepared.args);
    const { builtIns } = yield* CliConfig.CliConfig;
    if (aliases.length === 0) return yield* runPrepared(withValuesOfTheCommand(args));
    const taken = new Set(globalFlagsOfEveryCommand(command, builtIns).flatMap(flagNames));
    const clash = aliases.find(({ name }) => name.startsWith("--") && taken.has(name.slice(2)));
    if (clash !== undefined) return yield* Effect.die(new Error(`The alias ${clash.name} has the name of a flag of the command line.`));
    const fallback = aliases.find((alias) => alias.default);
    const shadowed = fallback?.flags.find((flag) => taken.has(flag));
    if (fallback !== undefined && shadowed !== undefined) {
      return yield* Effect.die(new Error(`The default alias ${fallback.name} has the flag --${shadowed}, which is a flag of the command line.`));
    }
    const runAlias = (alias: AliasEntry, rest: readonly string[]) =>
      Effect.gen(function* () {
        if (isHelp(rest)) return yield* Console.log(alias.help);
        const normalized = alias.normalize(rest);
        if ("error" in normalized) return yield* invalidInput(normalized.error);
        const subcommand = aliasSubcommandName(alias.name);
        if (alias.positions.length === 0) return yield* runWith([subcommand, ...withFlagValuesJoined(normalized.args, alias.valueFlags)]);
        const read = cliReadArguments(normalized.args, alias.positions, alias.valueFlags);
        if ("missingValue" in read) {
          yield* Console.error(`The flag ${read.missingValue} needs a value.`);
          process.exitCode = CLI_EXIT_CODES["invalid-input"];
          return;
        }
        return yield* runWith([subcommand, ...read.args]);
      });
    const named = cliAliasOfArgs(aliases, paths, args);
    if (named !== undefined && "unknownCommand" in named) {
      yield* Console.error(`There is no command ${named.unknownCommand.join(" ")}.`);
      process.exitCode = CLI_EXIT_CODES["unknown-capability"];
      return;
    }
    if (named !== undefined) return yield* runAlias(named.alias, named.rest);
    const [first] = args;
    const startsDefault = first === undefined || (first.startsWith("--") && !taken.has(longFlagName(first)));
    if (fallback !== undefined && startsDefault) return yield* runAlias(fallback, args);
    return yield* runPrepared(withValuesOfTheCommand(args));
  });
  const program = Effect.gen(function* () {
    const args = yield* (yield* Stdio.Stdio).args;
    if (settings === undefined && views === undefined) return yield* dispatch(programArguments(args));
    const { builtIns } = yield* CliConfig.CliConfig;
    const clashes = outputErrors(settings?.flags ?? [], flagsOfCommandLine(command, builtIns));
    if (clashes.length > 0) return yield* Effect.die(new Error(clashes.join("\n")));
    const terminal = yield* Terminal;
    const chosen = outputRun(
      settings?.flags ?? [],
      args,
      settings?.default,
      () => formOf(terminal.stdoutIsTerminal, terminal.environment),
      views,
      valueFlagsOf,
    );
    if (chosen.exitCode !== undefined) {
      yield* Console.error(chosen.error);
      process.exitCode = chosen.exitCode;
      return;
    }
    const { form } = chosen;
    const presentation: Presentation = { form, view: chosen.view, ui: ui(hasColor(form, terminal.stdoutIsTerminal, terminal.environment)) };
    return yield* Effect.provideService(dispatch(chosen.args), Presentation, presentation);
  });
  const withDocumentOutput = Effect.flatMap(Effect.service(Stdio.Stdio), (stdio) =>
    program.pipe(
      Effect.provideService(DocumentOutput, (options) => stdio.stdout(options)),
      Effect.provideService(StandardInput, stdio.stdin),
    ),
  );
  return Effect.catchIf(
    withDocumentOutput,
    CliError.isCliError,
    (error) => Effect.sync(() => (process.exitCode = isInvalidSharedPrefix(error) ? CLI_EXIT_CODES["unknown-capability"] : exitCodeOf(error, watchEvent))),
    Effect.fail,
  ).pipe(
    Effect.updateService(
      CliOutput.Formatter,
      (formatter): CliOutput.Formatter => ({
        formatHelpDoc: (doc) => Context.get(doc.annotations, HelpText) ?? withOutputFlags(withAliases(withoutAliasMarks(formatter.formatHelpDoc(withoutClaimedAliases(doc, claimed))), doc), doc),
        formatCliError: (error) => formatter.formatCliError(withoutAliasMarksIn(error)),
        formatError: (error) => formatter.formatError(error),
        formatVersion: (name, version) => formatter.formatVersion(name, version),
        formatErrors: (errors) => formatter.formatErrors(errors.map(withoutAliasMarksIn)),
      }),
    ),
    Effect.provideService(Logger.LogToStderr, true),
    Effect.provideService(CliOutput.Presenter, usageErrorsOnStderr(isSharedPrefix, watchEvent)),
  );
};

type BuiltIns = CliConfig.CliConfig.Service["builtIns"];

const globalFlagsOfSpec = (spec: CommandSpec.Spec): readonly CommandSpec.Flag[] => spec.flags.filter(({ scope }) => scope._tag === "Global");

function globalFlagsOfEveryCommand(command: Command.Command.Any, builtIns: BuiltIns): readonly CommandSpec.Flag[] {
  const flags: CommandSpec.Flag[] = [];
  const visit = (at: readonly string[]): void => {
    const spec = CommandSpec.resolve(command, at, { builtIns });
    if (Option.isNone(spec)) return;
    flags.push(...globalFlagsOfSpec(spec.value));
    for (const subcommand of spec.value.subcommands) visit([...at, subcommand.name]);
  };
  visit([command.name]);
  return flags;
}

const isHelp = (args: readonly string[]): boolean => args.includes("--help") || args.includes("-h");

const flagNames = (flag: CommandSpec.Flag): readonly string[] => [flag.name, ...flag.aliases, ...(flag.negation === undefined ? [] : [flag.negation])];

const longFlagName = (arg: string): string => arg.slice(2).split("=", 1)[0] ?? "";

/**
 * `effect/cli` reads a `--` as the end of the flags (spec/surfaces/cli.md: after the first argument, it is an
 * argument). The values of the flags are joined before, so a `--` that is left is no value: a second `--` goes before
 * it, so that `effect/cli` reads it as a positional argument.
 */
function dashesAsArguments(args: readonly string[]): readonly string[] {
  const index = args.indexOf("--");
  return index === -1 ? args : [...args.slice(0, index), "--", ...args.slice(index)];
}

/**
 * `effect/cli` reads each argument that starts with `-`, other than a negative number, as a flag, so it never takes it
 * as the value of the flag before it (spec/surfaces/cli.md#commands).
 */
function withFlagValuesJoined(args: readonly string[], valueFlags: readonly string[]): readonly string[] {
  const result: string[] = [];
  let pending: string | undefined;
  for (const [index, arg] of args.entries()) {
    if (pending !== undefined) {
      result.push(`${pending}=${arg}`);
      pending = undefined;
    } else if (arg === "--") return [...result, ...args.slice(index)];
    else if (valueFlags.includes(arg) && index + 1 < args.length) pending = arg;
    else result.push(arg);
  }
  return result;
}

const ACTIONS_OF_THE_ROOT = new Set(PROGRAM_FLAGS.map((flag) => flag.slice("--".length)));

function flagsOfCommandLine(command: Command.Command.Any, builtIns: BuiltIns): ReadonlyMap<string, string> {
  const flags = globalFlagsOfEveryCommand(command, builtIns).filter(({ name }) => !ACTIONS_OF_THE_ROOT.has(name));
  return new Map(flags.flatMap(flagNames).map((name) => [name.length === 1 ? `-${name}` : `--${name}`, "a flag of the command line"]));
}

function withoutClaimedAliases(doc: HelpDoc.HelpDoc, claimed: ReadonlySet<string>): HelpDoc.HelpDoc {
  if (doc.globalFlags === undefined || claimed.size === 0) return doc;
  return { ...doc, globalFlags: doc.globalFlags.map((flag) => ({ ...flag, aliases: flag.aliases.filter((alias) => !claimed.has(alias)) })) };
}

function withOutputFlags(help: string, doc: { readonly annotations: Context.Context<never> }): string {
  const flags = Context.get(doc.annotations, OutputSettings)?.flags ?? [];
  if (flags.length === 0) return help;
  return [help, "", "OUTPUT FLAGS", ...flags.map((flag) => `  ${outputFlagHelp(flag)}`)].join("\n");
}

function withAliases(help: string, doc: { readonly annotations: Context.Context<never> }): string {
  const aliases = Context.get(doc.annotations, Aliases);
  if (aliases.length === 0) return help;
  return [help, "", "ALIASES", ...aliases.map(({ synopsis }) => `  ${synopsis.slice(synopsis.indexOf(" ") + 1)}`)].join("\n");
}

/**
 * The exit code for a usage error (spec/surfaces/cli.md#exit-codes). `effect/cli` shows the help for each usage error,
 * and gives the errors in the `errors` of `ShowHelp`. Help with no errors is a request for help, or a command that only contains other commands with no subcommand.
 */
export function exitCodeOf(error: CliError.CliError, watchEvent = "watchEvent"): number {
  if (error._tag === "ShowHelp" && error.errors.length === 0) return parentUsageError(error.commandPath, watchEvent)?.code ?? CLI_EXIT_CODES.value;
  const errors: readonly CliError.CliError[] = error._tag === "ShowHelp" ? error.errors : [error];
  return errors.some((inner) => inner._tag === "UnknownSubcommand")
    ? CLI_EXIT_CODES["unknown-capability"]
    : CLI_EXIT_CODES["invalid-input"];
}

export type AppCommand<R, E = never> = Command.Command<string, {}, {}, E, R>;

/**
 * `command` throws if the path of a capability is the start of the path of another capability.
 */
export function command<R>(app: App.App<R>, options: Options): AppCommand<R> {
  const target = options.target ?? "cli";
  const openSession: Effect.Effect<Session.Session<R>, never, R | Scope.Scope> = Session.make(app, {
    target,
    ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
  });
  const openProvider: Effect.Effect<Provider.Shape, never, R | Scope.Scope> = openSession;
  const fullCatalog = App.document(app);
  const cliFlagProblems = cliFlagErrors(fullCatalog, target);
  if (cliFlagProblems.length > 0) throw new Error(cliFlagProblems.join("\n"));
  const catalog = targetCatalog(fullCatalog, target);
  const types = catalog.$defs ?? {};
  const flagCase = cliFlagCase(catalog, target);
  const flagSetsOf = (id: string): CliFlagSets | undefined => cliFlagSetsOf(catalog, target, id);
  const declared = cliAliases(catalog, target);
  const { aliases, default: defaultAlias, generic, errors: aliasErrors } = declared;
  if (aliasErrors.length > 0) throw new Error(aliasErrors.join("\n"));
  const aliasFlagSets = (alias: CliAlias): CliFlagSets | undefined => cliAliasFlagSets(catalog, target, alias);

  const formats = new Map<string, App.Format>();
  const failureFormats = new Map<string, App.Format>();
  const declaredFailureTags = new Set(Object.values(catalog.capabilities).flatMap((capability) => Object.keys(capability.failures ?? {})));
  for (const format of options.output?.formats ?? []) {
    if (format.member === "failure") {
      if (failureFormats.has(format.id)) throw new Error(`There are two failure formats for ${format.id}.`);
      if (!declaredFailureTags.has(format.id)) throw new Error(`The failure format of ${format.id} refers to a failure that is not in the target ${target}.`);
      failureFormats.set(format.id, format);
      continue;
    }
    if (formats.has(format.id)) throw new Error(`There are two formats for ${format.id}.`);
    const members = format.member === "event" ? (catalog.events ?? {}) : catalog.capabilities;
    if (ownMember(members, format.id) === undefined) throw new Error(`The format of ${format.id} refers to a ${format.member} that is not in the target ${target}.`);
    formats.set(format.id, format);
  }

  const outputKind = (id: string) => cliOutputKind(ownMember(catalog.capabilities, id)?.output, types);

  const write = (id: string, outcome: Outcome<unknown, unknown>) =>
    Effect.gen(function* () {
      const { form, ui } = yield* Presentation;
      const written = cliWritten(outcome, outputKind(id));
      if (written === "nothing") return;
      if (written === "document" && !isCallFailure(outcome) && outcome.ok && typeof outcome.value === "string") yield* writeDocument(outcome.value);
      else if (isCallFailure(outcome)) yield* writeCallFailure(outcome);
      else if (form === "json") yield* writeJson(outcome.ok ? outcome.value : outcome.error);
      else if (outcome.ok) yield* writeText(humanValue(formats.get(id), outcome.value, ui));
      else yield* writeText(humanFailure(formats.get(id), failureFormats, outcome.error, ui));
    });

  const print = (id: string, outcome: Outcome<unknown, unknown>, keep = false) =>
    Effect.gen(function* () {
      const selected = viewResult(catalog, target, id, (yield* Presentation).view, outcome);
      let code = cliExitCode(outcome);
      if (selected === undefined) yield* write(id, outcome);
      else if (selected.kind === "error") {
        yield* writeCallFailure({ kind: "invalid-input", message: selected.message });
        code = CLI_EXIT_CODES["invalid-input"];
      } else if (selected.kind === "failure") yield* Console.error(JSON.stringify(selected.error));
      else if (selected.kind === "text") yield* writeDocument(selected.text);
      else yield* writeJson(selected.value);
      process.exitCode = code;
      if (keep) (yield* KeepWrittenExitCode)(code);
    });

  // Effect ends an interrupted fiber as interrupted. The session gives the outcome of a call after an interrupt, so the
  // command line writes it in a region that an interrupt does not stop.
  const keepTheOutcomeOfASessionAfterAnInterrupt = Effect.uninterruptible;

  const cancelledByInterrupt = Effect.onInterrupt(() => printFailure({ kind: "cancelled", message: "The call was cancelled." }, CLI_EXIT_CODES.cancelled));

  const invokePages = (provider: Provider.Shape, id: string, input: unknown): Effect.Effect<Outcome<unknown, unknown>> => {
    const capability = ownMember(catalog.capabilities, id);
    const pages = cliPages(capability?.input, capability?.output, types);
    if (pages === undefined) return provider.invoke(id, input);
    const page = (request: unknown, gathered: readonly unknown[], negative = false): Effect.Effect<Outcome<unknown, unknown>> =>
      Effect.flatMap(provider.invoke(id, request), (outcome) => {
        if (isCallFailure(outcome) || !outcome.ok) return Effect.succeed(outcome);
        const step = cliAfterPage(pages, input, gathered, outcome.value);
        const failed = negative || outcome.verdict === "negative";
        return "last" in step ? Effect.succeed({ ok: true, value: step.last, ...(failed ? { verdict: "negative" as const } : {}) }) : page(step.next, step.gathered, failed);
      });
    return page(cliFirstPage(pages, input), []);
  };

  const forwardedStoreFor = (id: string): Effect.Effect<AttachmentStore | undefined, never, R> => {
    const cap = app.capabilities.find((each) => each.id === id && each.audience.includes(target));
    if (cap?.forwardedTo === undefined) return Effect.succeed(undefined);
    return Effect.map(cap.forwardedTo, (provider) => provider.attachmentStore);
  };

  const resolveAttachmentsAndInvoke = (id: string, input: Record<string, unknown>) =>
    withStandardInput(input, (withStd) => {
      const invokeWithBindings = Effect.scoped(
        Effect.gen(function* () {
          const session = yield* openSession;
          const forwardedStore = yield* forwardedStoreFor(id);
          const readFile = yield* AttachmentFiles;
          const registerSource = (source: string) =>
            Effect.gen(function* () {
              const stdinBytes = source === STANDARD_INPUT ? yield* standardInputBytes : undefined;
              return yield* Effect.tryPromise({
                try: () =>
                  registerCliAttachment(source, {
                    forwardedStore,
                    sessionAttachments: session.attachments,
                    readStdin: async () => stdinBytes ?? new Uint8Array(),
                    readFile,
                  }),
                catch: (error) => (error instanceof Error ? error.message : String(error)),
              });
            });

          const entries: [string, unknown][] = [];
          for (const [key, value] of Object.entries(withStd)) {
            if (value instanceof FromAttachment) {
              if (value.repeated) {
                const handles: string[] = [];
                for (const path of value.paths) handles.push(yield* registerSource(path));
                entries.push([key, handles]);
              } else {
                const [first = ""] = value.paths;
                entries.push([key, yield* registerSource(first)]);
              }
            } else {
              entries.push([key, value]);
            }
          }
          return yield* invokePages(session, id, Object.fromEntries(entries));
        }),
      );
      return keepTheOutcomeOfASessionAfterAnInterrupt(
        Effect.flatMap(Effect.result(invokeWithBindings), (settled) =>
          settled._tag === "Failure" ? invalidInput(settled.failure) : print(id, settled.success, true),
        ),
      );
    });

  const invoke = (id: string, input: unknown) => {
    const called = Effect.scoped(Effect.flatMap(openProvider, (provider) => invokePages(provider, id, input)));
    return keepTheOutcomeOfASessionAfterAnInterrupt(Effect.flatMap(called, (outcome) => print(id, outcome, true)));
  };

  const flagsOf = (input: JsonObject | undefined, flagSets?: CliFlagSets) =>
    flagsOfBundled(cliInputSchema(input ?? { type: "object" }, types), flagSets);

  const flagsOfBundled = (schema: JsonObject, flagSets?: CliFlagSets) => {
    const properties = schemasIn(schema.properties);
    const required = new Set(isStrings(schema.required) ? schema.required : []);
    const definitions = isJsonObject(schema.$defs) ? schema.$defs : {};
    const resolvedSets = resolveCliFlagSets(schema, flagSets, flagCase);
    const flagSetProps = new Set(resolvedSets.map((fs) => fs.property));
    const entries: [string, Flag.Flag<unknown> | Record<string, Flag.Flag<unknown>>][] = [];
    for (const [name, property] of Object.entries(properties)) {
      if (flagSetProps.has(name)) continue;
      entries.push([name, flagFor(name, cliFlagName(name, flagCase), property, definitions, required.has(name))]);
    }
    for (const fs of resolvedSets) {
      const childFlags = Object.fromEntries(
        fs.children.map((child) => [
          child.property,
          flagFor(child.property, child.flagName, child.declared, definitions, fs.required && child.required, fs.property),
        ]),
      );
      entries.push([fs.property, childFlags]);
    }
    return Object.fromEntries(entries);
  };

  const usageOf = (id: string, input: JsonObject | undefined) =>
    cliUsage(options.name, id, input === undefined ? undefined : cliInputSchema(input, types), flagCase, flagSetsOf(id), cliInvocation(declared, "capability", id));
  const usages = Object.entries(catalog.capabilities).map(([id, capability]) => ({ id, usage: usageOf(id, capability.input) }));

  const leaves = Object.entries(catalog.capabilities).map(([id, capability]) => {
    const capFlagSets = flagSetsOf(id);
    const inputSchema = capability.input === undefined ? undefined : cliInputSchema(capability.input, types);
    const resolvedSets = resolveCliFlagSets(inputSchema, capFlagSets, flagCase);
    const flags = flagsOf(capability.input, capFlagSets);
    const path = commandPath(id);
    const name = path.at(-1);
    if (name === undefined) throw new Error(`The capability id ${id} has no words.`);
    const leaf: AppCommand<R> = Command.make(name, flags, (parsed: Record<string, unknown>) => {
      const prepared = prepareFlagSetInput(parsed, resolvedSets);
      return prepared.ok ? resolveAttachmentsAndInvoke(id, prepared.input) : invalidInput(prepared.error);
    }).pipe(
      Command.withDescription(capability.description),
      Command.annotate(HelpText, cliHelp(cliSynopsis(options.name, id, inputSchema, flagCase, capFlagSets, cliInvocation(declared, "capability", id)), capability.description, inputSchema, { flagCase, flagSets: capFlagSets })),
    );
    const valueFlags = cliValueFlags({ kind: "capability" }, inputSchema, flagCase, capFlagSets);
    const normalize = (args: readonly string[]) => cliNormalizeFlagArgs(args, inputSchema, flagCase, { flagSets: capFlagSets });
    return { path, leaf, valueFlags, normalize };
  });

  // The call failures of the id come before invalid-input (spec/invocation.md#call-failures).
  const invokeJson = (id: string, given: string) =>
    ownMember(catalog.capabilities, id) === undefined
      ? print(id, { kind: "unknown-capability", message: `There is no capability ${id}.` })
      : withJsonText(given, (text) => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(text);
          } catch {
            return Effect.scoped(
              Effect.gen(function* () {
                const provider = yield* openProvider;
                const availability = yield* Effect.result(availabilityOf(provider, [id]));
                if (availability._tag === "Failure") return yield* print(id, availability.failure);
                const [state] = availability.success;
                if (state !== undefined && !state.available) return yield* print(id, { kind: "unavailable", message: state.reason });
                return yield* print(id, { kind: "invalid-input", message: "The input is not JSON." });
              }),
            );
          }
          return invoke(id, parsed);
        });

  const jsonInput = { input: Argument.String("input").pipe(Argument.withDescription("The input as JSON"), Argument.withDefault("{}")) };

  const call = Command.make(
    generic.callCapability ?? "callCapability",
    {
      id: Argument.String("id").pipe(Argument.withDescription("The id of the capability")),
      ...jsonInput,
    },
    ({ id, input }) => invokeJson(id, input),
  ).pipe(Command.withDescription("Call a capability by its id, with its input as JSON."));

  const aliasUsages = (kind: "capability" | "event", id: string): readonly string[] =>
    aliasCommands.flatMap((alias) => (alias.kind === kind && alias.id === id ? [alias.entry.usage] : []));

  const list = Command.make(generic.listCatalog ?? "listCatalog", {}, () =>
    Effect.scoped(
      Effect.gen(function* () {
        const provider = yield* openProvider;
        const capabilities = Object.entries(catalog.capabilities);
        const availability = yield* Effect.result(availabilityOf(provider, capabilities.map(([id]) => id)));
        if (availability._tag === "Failure") return yield* print("", availability.failure);
        if ((yield* Presentation).form === "human") {
          const listed = capabilities.map(([id, capability], index) => {
            const state = availability.success[index];
            const reason = state === undefined || state.available ? "" : ` (unavailable: ${state.reason})`;
            return [commandPath(id).join(" "), `${capability.description}${reason}`] as const;
          });
          const events = Object.entries(catalog.events ?? {}).map(([id, event]) => [cliInvocation(declared, "event", id), event.description] as const);
          return yield* Console.log([...section("Capabilities", listed), ...(events.length === 0 ? [] : section("Events", events))].join("\n"));
        }
        const entries = [];
        for (const [index, [id, capability]] of capabilities.entries()) {
          const aliases = aliasUsages("capability", id);
          const result = outputKind(id);
          entries.push({
            kind: "capability",
            id,
            description: capability.description,
            ...availability.success[index],
            usage: usageOf(id, capability.input),
            ...(result.kind === "document" ? { mediaType: result.mediaType } : {}),
            ...viewMetadata(catalog, target, id),
            ...(aliases.length > 0 ? { aliases } : {}),
          });
        }
        for (const [id, event] of Object.entries(catalog.events ?? {})) {
          const usages = aliasUsages("event", id);
          const usage =
            generic.watchEvent === undefined
              ? usages[0]
              : cliEventUsage(options.name, id, event.input === undefined ? undefined : cliInputSchema(event.input, types), flagCase, generic.watchEvent);
          entries.push({ kind: "event", id, description: event.description, usage, ...(usages.length > 0 ? { aliases: usages } : {}) });
        }
        yield* writeJson(entries);
      }),
    ).pipe(cancelledByInterrupt),
  ).pipe(Command.withDescription("List the capabilities, with their availability, and the events."));

  const follow = (id: string, input: unknown, resume: Resume) =>
    Effect.scoped(
      Effect.gen(function* () {
        const provider = yield* openProvider;
        const started = yield* Effect.result(provider.subscribe(id, input, resume));
        if (started._tag === "Failure") return yield* printFailure(started.failure, CLI_EXIT_CODES[started.failure.kind]);
        const { form, ui } = yield* Presentation;
        const write = (occurrence: Occurrence) =>
          form === "json"
            ? Console.log(JSON.stringify(occurrence))
            : writeText([...(occurrence.truncated === true ? [LOST] : []), humanValue(formats.get(id), occurrence.data, ui)].join("\n"));
        const ended = yield* Effect.result(Stream.runForEach(started.success, write));
        if (ended._tag === "Failure") return yield* printFailure(ended.failure, CLI_EXIT_CODES[ended.failure.kind]);
        process.exitCode = CLI_WATCH_EXIT_CODES.complete;
      }),
    ).pipe(Effect.onInterrupt(() => Effect.sync(() => (process.exitCode = CLI_WATCH_EXIT_CODES.cancelled))));

  const resumeFlags = {
    cursor: Flag.String("cursor").pipe(Flag.withDescription(CLI_RESUME_FLAG_DESCRIPTIONS.cursor), Flag.optional),
    "max-age-ms": Flag.Int("max-age-ms").pipe(Flag.withDescription(CLI_RESUME_FLAG_DESCRIPTIONS["max-age-ms"]), Flag.optional),
  };

  const followWith = (id: string, input: unknown, cursor: Option.Option<string>, maxAgeMs: Option.Option<number>) =>
    Effect.suspend(() => {
      if (Option.isSome(maxAgeMs) && maxAgeMs.value < 0) {
        return printFailure({ kind: "invalid-input", message: "--max-age-ms must not be negative." }, CLI_EXIT_CODES["invalid-input"]);
      }
      return follow(id, input, {
        ...(Option.isSome(cursor) ? { cursor: cursor.value } : {}),
        ...(Option.isSome(maxAgeMs) ? { maxAgeMs: maxAgeMs.value } : {}),
      });
    });

  type Finish = <Input>(made: Command.Command<string, Input, {}, never, R>) => Command.Command<string, Input, {}, never, R>;

  const followCommand = (name: string, id: string, schema: JsonObject | undefined, fixed: JsonObject | undefined, finish: Finish) =>
    schema !== undefined && schema.properties === undefined
      ? finish(
          Command.make(name, { ...jsonInput, ...resumeFlags }, ({ input, cursor, "max-age-ms": maxAgeMs }) =>
            withJsonText(input, (text) =>
              isJsonText(text)
                ? followWith(id, JSON.parse(text), cursor, maxAgeMs)
                : printFailure({ kind: "invalid-input", message: "The input is not JSON." }, CLI_EXIT_CODES["invalid-input"]),
            ),
          ),
        )
      : finish(
          Command.make(name, { input: flagsOfBundled(schema ?? { type: "object" }), ...resumeFlags }, ({ input, cursor, "max-age-ms": maxAgeMs }) =>
            withStandardInput(Object.fromEntries(inputFrom(input)), (flags) => followWith(id, { ...fixed, ...flags }, cursor, maxAgeMs)),
          ),
        );

  const watchName = generic.watchEvent ?? "watchEvent";
  const watchers = Object.entries(catalog.events ?? {}).map(([id, event]) => {
    const schema = event.input === undefined ? undefined : cliInputSchema(event.input, types);
    const help = cliHelp(cliEventSynopsis(options.name, id, schema, flagCase, watchName), event.description, schema, { event: true, flagCase });
    const watcher = followCommand(id, id, schema, undefined, (made) => made.pipe(Command.withDescription(event.description), Command.annotate(HelpText, help)));
    const normalize = (args: readonly string[]) => cliNormalizeFlagArgs(args, schema, flagCase, { event: true });
    return { watcher, path: [watchName, id], valueFlags: cliValueFlags({ kind: "event" }, schema, flagCase), normalize };
  });
  const watchUnknownEvent = Command.make(UNKNOWN_EVENT, { id: Argument.String("id") }, ({ id }) => follow(id, {}, {})).pipe(Command.unlisted);
  const watchBase = Command.make(watchName).pipe(
    Command.withDescription(
      options.output === undefined
        ? "Follow an event by its id. Each occurrence goes to standard output as one line of JSON."
        : "Follow an event by its id. Each occurrence goes to standard output, as one line of JSON or in the human form.",
    ),
    Command.withSubcommands(watchers.map(({ watcher }) => watcher)),
  );
  const watch = watchers.length === 0 ? watchBase.pipe(Command.unlisted) : watchBase;
  const inHelp = <Input, Requirements>(made: Command.Command<string, Input, {}, never, Requirements>) => (generic.help ? made : Command.unlisted(made));
  const genericCommands = [
    ...(generic.callCapability === undefined ? [] : [inHelp(call)]),
    ...(generic.listCatalog === undefined ? [] : [inHelp(list)]),
    ...(generic.watchEvent === undefined ? [] : [inHelp(watch)]),
  ];

  const aliasCommands = aliases.map((alias) => {
    const described = alias.kind === "event" ? catalog.events?.[alias.id] : catalog.capabilities[alias.id];
    if (described === undefined) throw new Error(`The alias ${alias.name} refers to ${alias.id}, which is not in the target.`);
    const schema = cliAliasInput(catalog, alias);
    const currentFlagSets = aliasFlagSets(alias);
    const resolvedSets = resolveCliFlagSets(schema, currentFlagSets, flagCase);
    const synopsis = cliAliasSynopsis(options.name, alias, schema, flagCase, currentFlagSets);
    const entry: AliasEntry = {
      name: alias.name,
      arguments: alias.arguments ?? [],
      usage: cliAliasUsage(options.name, alias, schema, flagCase, currentFlagSets),
      synopsis,
      help: cliHelp(synopsis, described.description, schema, { event: alias.kind === "event", positional: alias.arguments, flagCase, flagSets: currentFlagSets }),
      default: alias.name === defaultAlias?.name,
      flags: cliAliasFlagNames(catalog, alias, flagCase, target),
      positions: cliPositions(alias, schema, flagCase),
      valueFlags: cliValueFlags(alias, schema, flagCase, currentFlagSets),
      normalize: (args) => cliNormalizeFlagArgs(args, schema, flagCase, { event: alias.kind === "event", flagSets: currentFlagSets }),
    };
    const finish: Finish = (made) => made.pipe(Command.withDescription(described.description), Command.unlisted);
    const name = aliasSubcommandName(alias.name);
    const subcommand =
      alias.kind === "event"
        ? followCommand(name, alias.id, schema, alias.input, finish)
        : schema !== undefined && schema.properties === undefined
          ? finish(Command.make(name, jsonInput, ({ input }) => invokeJson(alias.id, input)))
          : finish(
              Command.make(name, flagsOfBundled(schema ?? { type: "object" }, currentFlagSets), (parsed: Record<string, unknown>) => {
                const prepared = prepareFlagSetInput(parsed, resolvedSets);
                return prepared.ok
                  ? resolveAttachmentsAndInvoke(alias.id, { ...alias.input, ...prepared.input })
                  : invalidInput(prepared.error);
              }),
            );
    return { kind: alias.kind, id: alias.id, entry, subcommand };
  });

  checkCommandPaths(leaves.map(({ path }) => path));
  const errors = outputErrors(options.output?.flags ?? [], takenFlags(catalog, aliases, flagCase));
  if (errors.length > 0) throw new Error(errors.join("\n"));

  return Command.make(options.name).pipe(
    Command.withDescription(options.description ?? app.description ?? app.title ?? options.name),
    Command.withSubcommands([
      ...group(leaves, [], usages),
      ...aliasCommands.map(({ subcommand }) => subcommand),
      watchUnknownEvent,
      ...(genericCommands.length === 0 ? [] : [{ group: "Generic commands", commands: genericCommands }]),
    ]),
    Command.annotate(
      Aliases,
      aliasCommands.map(({ entry }) => entry),
    ),
    Command.annotate(SharedPrefixes, new Set(leaves.flatMap(({ path }) => path.slice(1).map((_, index) => pathKey(path.slice(0, index + 1)))))),
    Command.annotate(
      CommandPaths,
      leaves.map(({ path }) => path),
    ),
    Command.annotate(
      ValueFlagsOfCommands,
      [...leaves, ...(generic.watchEvent === undefined ? [] : watchers)].map(({ path, valueFlags, normalize }) => ({ path, valueFlags, normalize })),
    ),
    Command.annotate(OutputSettings, options.output),
    Command.annotate(WatchEventName, generic.watchEvent),
    Command.annotate(ViewedCommands, viewCommands(catalog, declared)),
    Command.annotate(CommandValueFlags, commandValueFlags(catalog, declared, flagCase)),
  );
}

interface Leaf<R> {
  readonly path: readonly string[];
  readonly leaf: AppCommand<R>;
}

function group<R>(leaves: readonly Leaf<R>[], prefix: readonly string[], usages: readonly { readonly id: string; readonly usage: string }[]): AppCommand<R>[] {
  const commands: AppCommand<R>[] = [];
  const byWord = new Map<string, Leaf<R>[]>();
  for (const entry of leaves) {
    const [word, ...rest] = entry.path;
    if (word === undefined || rest.length === 0) {
      commands.push(entry.leaf);
      continue;
    }
    const children = byWord.get(word) ?? [];
    children.push({ path: rest, leaf: entry.leaf });
    byWord.set(word, children);
  }
  for (const [word, children] of byWord) {
    const path = [...prefix, word];
    commands.push(
      Command.make(word).pipe(
        Command.withDescription(`The ${path.join(".")} capabilities.`),
        Command.withSubcommands(group(children, path, usages)),
        Command.annotate(HelpText, cliCommandList(path, usages)),
      ),
    );
  }
  return commands;
}

const isStrings = Schema.is(Schema.Array(Schema.String));
const isStringEnum = Schema.is(Schema.NonEmptyArray(Schema.String));

function schemasIn(value: unknown): { readonly [name: string]: JsonObject } {
  if (!Predicate.isReadonlyObject(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([name, schema]) => [name, Predicate.isReadonlyObject(schema) ? schema : {}]));
}

function flagFor(
  propertyName: string,
  flagName: string,
  declared: JsonObject,
  definitions: JsonObject,
  required: boolean,
  flagSet?: string,
) {
  const property = cliResolve(declared, definitions);
  const items = cliRepeatedItems(property, definitions);
  const filterFields = flagSet === undefined ? cliFilterFields(propertyName, declared, definitions) : undefined;
  const reads = cliStandardInput(declared, definitions);
  const attachment = flagSet === undefined && isAttachmentSchema(declared, definitions);
  const attachmentArray = flagSet === undefined && items !== undefined && isAttachmentSchema(items, definitions);
  const read =
    filterFields !== undefined
      ? filterFlag(flagName, filterFields)
      : attachment
        ? Flag.String(flagName).pipe(Flag.map((text) => new FromAttachment(propertyName, [text], false)))
        : attachmentArray
          ? Flag.String(flagName).pipe(
              Flag.atLeast(1),
              Flag.map((values) => {
                const jsonArray = cliJsonArray(values);
                const paths =
                  jsonArray !== undefined && jsonArray.every((each): each is string => typeof each === "string") ? jsonArray : values;
                return new FromAttachment(propertyName, paths, true);
              }),
            )
          : items === undefined
            ? scalarFlag(propertyName, flagName, property, reads, flagSet)
            : repeatedFlag(flagName, items);
  const flag = describe(read, property);
  return required ? flag : flag.pipe(Flag.optional);
}

const STANDARD_INPUT = "-";

class FromStandardInput {
  readonly name: string;
  readonly flagName: string;
  readonly reads: Exclude<CliStandardInput, "none">;
  readonly flagSet?: string;

  constructor(name: string, flagName: string, reads: Exclude<CliStandardInput, "none">, flagSet?: string) {
    this.name = name;
    this.flagName = flagName;
    this.reads = reads;
    if (flagSet !== undefined) this.flagSet = flagSet;
  }
}

class FromAttachment {
  readonly name: string;
  readonly paths: readonly string[];
  readonly repeated: boolean;

  constructor(name: string, paths: readonly string[], repeated: boolean) {
    this.name = name;
    this.paths = paths;
    this.repeated = repeated;
  }
}

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));

function scalarFlag(propertyName: string, flagName: string, property: JsonObject, reads: CliStandardInput, flagSet?: string): Flag.Flag<unknown> {
  if (isStringEnum(property.enum)) return Flag.Literals(flagName, property.enum);
  if (property.type === "integer") return Flag.Int(flagName);
  if (property.type === "number") return Flag.Finite(flagName);
  if (property.type === "boolean") return Flag.Boolean(flagName);
  if (reads === "none") return Flag.String(flagName);
  if (reads === "document") return Flag.String(flagName).pipe(Flag.map((text) => (text === STANDARD_INPUT ? new FromStandardInput(propertyName, flagName, reads, flagSet) : text)));
  return Flag.String(flagName).pipe(
    Flag.mapEffect((text): Effect.Effect<unknown, CliError.CliError> =>
      text === STANDARD_INPUT
        ? Effect.succeed(new FromStandardInput(propertyName, flagName, reads, flagSet))
        : Effect.mapError(
            decodeJson(text),
            (error) => new CliError.InvalidValue({ option: flagName, value: text, expected: `Schema validation failed: ${error.message}`, kind: "flag" }),
          ),
    ),
  );
}

function repeatedFlag(name: string, items: JsonObject): Flag.Flag<unknown> {
  const primitive = itemPrimitive(items);
  const item = (value: string) =>
    primitive.parse(value).pipe(Effect.mapError((expected) => new CliError.InvalidValue({ option: name, value, expected, kind: "flag" })));
  return Flag.String(name).pipe(
    Flag.withMetavar(Primitive.getTypeName(primitive)),
    Flag.atLeast(1),
    Flag.mapEffect((values) => {
      const array = cliJsonArray(values);
      return array === undefined ? Effect.forEach(values, item) : Effect.succeed(array);
    }),
  );
}

function filterFlag(name: string, fields: readonly CliFilterField[]): Flag.Flag<unknown> {
  return Flag.String(name).pipe(
    Flag.withMetavar("filter"),
    Flag.atLeast(1),
    Flag.mapEffect((values) => {
      const read = cliFilters(values, fields);
      return "error" in read
        ? Effect.fail(new CliError.InvalidValue({ option: name, value: values.join(" "), expected: read.error, kind: "flag" }))
        : Effect.succeed(read.filters);
    }),
  );
}

function itemPrimitive(items: JsonObject): Primitive.Primitive<unknown> {
  if (isStringEnum(items.enum)) return Primitive.Choice(items.enum.map((value) => [value, value] as const));
  if (items.type === "integer") return Primitive.Int;
  if (items.type === "number") return Primitive.Finite;
  return Primitive.String;
}

const describe = (flag: Flag.Flag<unknown>, property: JsonObject): Flag.Flag<unknown> =>
  typeof property.description === "string" ? flag.pipe(Flag.withDescription(property.description)) : flag;

function inputFrom(parsed: Record<string, unknown>, excluded?: ReadonlySet<string>): [string, unknown][] {
  return Object.entries(parsed).flatMap(([name, value]): [string, unknown][] => {
    if (excluded?.has(name) === true) return [];
    if (Option.isOption(value)) return Option.isSome(value) ? [[name, value.value]] : [];
    return value === undefined ? [] : [[name, value]];
  });
}

function prepareFlagSetInput(
  parsed: Record<string, unknown>,
  resolvedSets: readonly ResolvedCliFlagSet[],
): { readonly ok: true; readonly input: Record<string, unknown> } | { readonly ok: false; readonly error: string } {
  if (resolvedSets.length === 0) return { ok: true, input: Object.fromEntries(inputFrom(parsed)) };
  const flagSetProps = new Set(resolvedSets.map((fs) => fs.property));
  const providedByFlagSet = new Map<string, Set<string>>();
  const valuesByFlagSet = new Map<string, Map<string, unknown>>();
  for (const fs of resolvedSets) {
    const rawGroup = ownMember(parsed, fs.property);
    if (!isJsonObject(rawGroup)) continue;
    const provided = new Set<string>();
    const values = new Map<string, unknown>();
    for (const child of fs.children) {
      const rawValue = ownMember(rawGroup, child.property);
      if (Option.isOption(rawValue)) {
        if (Option.isSome(rawValue)) {
          provided.add(child.property);
          values.set(child.property, rawValue.value);
        }
      } else if (rawValue !== undefined) {
        provided.add(child.property);
        values.set(child.property, rawValue);
      }
    }
    if (provided.size > 0) {
      providedByFlagSet.set(fs.property, provided);
      valuesByFlagSet.set(fs.property, values);
    }
  }
  const error = cliCheckFlagSets(resolvedSets, providedByFlagSet);
  if (error !== undefined) return { ok: false, error };
  const entries = inputFrom(parsed, flagSetProps);
  for (const [prop, value] of cliReconstructFlagSets(resolvedSets, valuesByFlagSet)) {
    entries.push([prop, value]);
  }
  return { ok: true, input: Object.fromEntries(entries) };
}

const invalidInput = (message: string) =>
  Effect.andThen(
    Console.error(message),
    Effect.sync(() => {
      process.exitCode = CLI_EXIT_CODES["invalid-input"];
    }),
  );

const standardInputBytes: Effect.Effect<Uint8Array, string> = Effect.gen(function* () {
  const stdin = yield* StandardInput;
  if (stdin === undefined) return yield* Effect.die(new Error("Only runCommand can read standard input."));
  const chunks = yield* Effect.orDie(Stream.runCollect(stdin));
  let total = 0;
  for (const chunk of chunks) total += chunk.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
});

const standardInputText = Effect.gen(function* () {
  const bytes = yield* standardInputBytes;
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  try {
    return decoder.decode(bytes);
  } catch {
    return yield* Effect.fail(MESSAGES.standardInputNotText);
  }
});

const orInvalidInput = <A, B, E, R>(read: Effect.Effect<A, string>, run: (value: A) => Effect.Effect<B, E, R>) =>
  Effect.flatMap(Effect.result(read), (result) => (result._tag === "Failure" ? invalidInput(result.failure) : run(result.success)));

const withJsonText = <A, E, R>(given: string, run: (text: string) => Effect.Effect<A, E, R>) =>
  given === STANDARD_INPUT ? orInvalidInput(standardInputText, run) : Effect.suspend(() => run(given));

const valueFromStandardInput = (from: FromStandardInput, text: string): Effect.Effect<unknown, string> =>
  from.reads === "document" ? Effect.succeed(text) : Effect.mapError(decodeJson(text), () => `The flag --${from.flagName} must be JSON.`);

const withStandardInput = <A, E, R>(input: Record<string, unknown>, run: (input: Record<string, unknown>) => Effect.Effect<A, E, R>) => {
  const reading: FromStandardInput[] = [];
  for (const value of Object.values(input)) {
    if (value instanceof FromStandardInput) reading.push(value);
    else if (isJsonObject(value)) {
      for (const nested of Object.values(value)) {
        if (nested instanceof FromStandardInput) reading.push(nested);
      }
    }
  }
  const attachmentStds = Object.values(input)
    .filter((value): value is FromAttachment => value instanceof FromAttachment)
    .reduce((count, item) => count + item.paths.filter((path) => path === STANDARD_INPUT).length, 0);
  if (reading.length + attachmentStds > 1) return invalidInput(MESSAGES.twoStandardInputs);
  const [from] = reading;
  if (from === undefined) return Effect.suspend(() => run(input));
  return orInvalidInput(
    Effect.flatMap(standardInputText, (text) => valueFromStandardInput(from, text)),
    (value) => {
      if (from.flagSet === undefined) {
        return run(Object.fromEntries([...Object.entries(input), [from.name, value]]));
      }
      const group = ownMember(input, from.flagSet);
      const updatedGroup = isJsonObject(group) ? Object.fromEntries([...Object.entries(group), [from.name, value]]) : { [from.name]: value };
      return run(Object.fromEntries([...Object.entries(input), [from.flagSet, updatedGroup]]));
    },
  );
};

function isJsonText(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

const writeCallFailure = (failure: CallFailure) =>
  Effect.gen(function* () {
    const { form, ui } = yield* Presentation;
    yield* Console.error(form === "json" ? JSON.stringify(callFailureJson(failure)) : `${ui.error("error")} (${failure.kind}): ${failure.message}`);
  });

const printFailure = (failure: CallFailure, code: number) =>
  Effect.gen(function* () {
    yield* writeCallFailure(failure);
    process.exitCode = code;
  });

const LOST = "(some occurrences were lost)";

const writeText = (text: string) => (text === "" ? Effect.void : Console.log(text));

function section(title: string, rows: readonly (readonly [string, string])[]): readonly string[] {
  const width = Math.max(...rows.map(([first]) => first.length));
  return [title, ...rows.map(([first, text]) => `  ${first.padEnd(width)}  ${text}`.trimEnd())];
}

const humanValue = (format: App.Format | undefined, json: unknown, ui: Ui): string =>
  json === null ? "" : formatted(json, format?.schema, format?.value, ui);

function humanFailure(format: App.Format | undefined, failureFormats: ReadonlyMap<string, App.Format>, json: unknown, ui: Ui): string {
  const tag = Predicate.hasProperty(json, "_tag") && typeof json._tag === "string" ? json._tag : undefined;
  const formatter = tag === undefined ? undefined : format?.failures?.[tag];
  if (formatter !== undefined) {
    const schemas = format?.failureSchemas ?? [];
    const tagged = (failure: unknown, ui: Ui) => {
      if (!Predicate.hasProperty(failure, "_tag") || failure._tag !== tag) throw new Error(`The failure does not decode to the tag ${tag}.`);
      return formatter(failure, ui);
    };
    return formatted(json, schemas.length === 0 ? undefined : Schema.Union(schemas), tagged, ui);
  }
  const shared = tag === undefined ? undefined : failureFormats.get(tag);
  return formatted(json, shared?.schema, shared?.value, ui);
}

function formatted(json: unknown, schema: AnySchema | undefined, formatter: ((value: unknown, ui: Ui) => string) | undefined, ui: Ui): string {
  if (formatter === undefined) return layout(json);
  const decoded = schema === undefined ? Exit.succeed(json) : Schema.decodeUnknownExit(schema)(json);
  if (Exit.isFailure(decoded)) return layout(json);
  try {
    return formatter(decoded.value, ui);
  } catch {
    return layout(json);
  }
}
