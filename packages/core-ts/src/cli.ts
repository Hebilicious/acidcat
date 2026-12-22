import {
  CallFailureError,
  callFailureJson,
  CLI_EXIT_CODES,
  CLI_WATCH_EXIT_CODES,
  cliAfterPage,
  cliAliases,
  cliAliasFlagSets,
  cliAliasOfArgs,
  cliAliasInput,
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
  INTERRUPT_GRACE_MS,
  isAttachmentSchema,
  isCallFailure,
  isJsonObject,
  normalizeCallFailure,
  ownMember,
  MISSING_CAPABILITY_MESSAGE,
  resolveCliFlagSets,
  unavailable,
} from "@acid-cat/spec-ts";
import type { Availability, CallFailure, CatalogCapability, CatalogDocument, CliAlias, CliFilterField, CliFlagCase, CliFlagSets, CliGeneric, JsonObject, Outcome, ResolvedCliFlagSet } from "@acid-cat/spec-ts";

import type { AttachmentStore } from "@acid-cat/shared-ts/attachments";
import { CliAttachmentOpenError, nodeReadAttachmentFile, registerCliAttachment } from "@acid-cat/shared-ts/cli-attachments";
import type { CliAttachmentFile } from "@acid-cat/shared-ts/cli-attachments";
import { checkCommandPaths, commandValueFlags, takenFlags } from "@acid-cat/shared-ts/cli-commands";

export type { CliAttachmentFile } from "@acid-cat/shared-ts/cli-attachments";
import { autoForm, outputErrors, outputFlagHelp, outputRun, ui as cliUi } from "@acid-cat/shared-ts/cli-output";
import type { OutputRun } from "@acid-cat/shared-ts/cli-output";
import { viewCommands, viewMetadata, viewResult } from "@acid-cat/shared-ts/cli-views";
import { MESSAGES, PROGRAM_FLAGS } from "@acid-cat/shared-ts/cli-output.generated";

import { cliFormatErrors, cliLayout, cliListText } from "./cli-human.ts";
import type { CliForm, CliFormat, CliOutput, CliOutputFlag, CliRender } from "./cli-human.ts";
import { catalogOf } from "./app.ts";
import type { App, ToJsonSchema } from "./app.ts";
import { createSession } from "./session.ts";

export interface CliOptions<Context> {
  readonly name: string;
  readonly version: string;
  readonly context: Context;
  readonly toJsonSchema?: ToJsonSchema | undefined;
  /** The target that the command line serves. The default is `"cli"`. */
  readonly target?: string | undefined;
  /**
   * The text at the top of the help. The default is the description of the application, then its title, then `name`.
   */
  readonly description?: string | undefined;
  /**
   * The human form of the output: its flags, its default and its formatters. Without it, the command line writes JSON
   * only. The program stops with an error when it starts if the name of an output flag is not valid, is in two output
   * flags, or is the name of another flag: `--help`, `--version`, `--cursor`, `--max-age-ms`, a flag alias, or a flag
   * of the input of a capability or an event of the target.
   */
  readonly output?: CliOutput | undefined;
  /**
   * The time in milliseconds that `main` gives the call or the subscription to end after an interrupt, before it exits
   * with 130. The default is `INTERRUPT_GRACE_MS`.
   */
  readonly interruptGraceMs?: number | undefined;
  /** Pluggable attachment store for local attachment flags. Defaults to an in-memory store. */
  readonly attachments?: AttachmentStore | undefined;
}

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /**
   * Write a document to standard output as it is, with no line feed after it (spec/surfaces/cli.md#documents). The
   * default is `stdout`.
   */
  readonly write?: ((text: string) => void) | undefined;
  /**
   * The bytes of standard input, up to its end. The command line reads them only for a value `-` that reads standard
   * input (spec/surfaces/cli.md#standard-input). The default is no bytes.
   */
  readonly stdin?: (() => Promise<Uint8Array>) | undefined;
  /** Open a local file for an attachment flag (`format: "acidcat-attachment"`). */
  readonly readFile?: ((filePath: string) => Promise<CliAttachmentFile | undefined>) | undefined;
  readonly signal?: AbortSignal | undefined;
  /** The form that `default: "auto"` of the option `output` gives. The default is `"json"`. */
  readonly output?: CliForm | undefined;
  /** Style the human form with ANSI colors. The default is `false`. */
  readonly color?: boolean | undefined;
  /**
   * Write a result, a failure and the output of `listCatalog` in the JSON form on many lines with an indent of 2. The default
   * is `false`: one line of JSON. `main` sets it when standard output is a terminal.
   */
  readonly pretty?: boolean | undefined;
}

const isHelp = (args: readonly string[]): boolean => args.includes("--help") || args.includes("-h");

const NO_FLAGS: JsonObject = { type: "object", properties: {} };

class UsageError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode: number) {
    super(message);
    this.exitCode = exitCode;
  }
}

/**
 * Run the command line as the main program of the process. An interrupt (`SIGINT`) cancels the call or the subscription.
 * If the run has not ended `interruptGraceMs` after the interrupt, or at a second interrupt, the process exits with
 * code 130. When the run ends with no interrupt, the process no longer listens for interrupts. The default arguments are the arguments of the process. With `default: "auto"` in the option `output`, the
 * form is human when standard output is a terminal and no CI and no coding agent is detected, and JSON in all other
 * cases.
 */
export function main<Context>(app: App<Context>, options: CliOptions<Context>, args: readonly string[] = process.argv.slice(2)): void {
  const interrupt = new AbortController();
  const onInterrupt = () => {
    if (interrupt.signal.aborted) process.exit(CLI_EXIT_CODES.cancelled);
    interrupt.abort();
    setTimeout(() => process.exit(CLI_EXIT_CODES.cancelled), options.interruptGraceMs ?? INTERRUPT_GRACE_MS).unref();
  };
  process.on("SIGINT", onInterrupt);
  void runCli(app, options, args, {
    stdout: (text) => process.stdout.write(`${text}\n`),
    stderr: (text) => process.stderr.write(`${text}\n`),
    write: (text) => process.stdout.write(text),
    stdin: async () => Buffer.concat(await Array.fromAsync(process.stdin)),
    readFile: nodeReadAttachmentFile,
    signal: interrupt.signal,
    output: autoForm(process.stdout.isTTY, process.env),
    color: process.stdout.isTTY && (process.env.NO_COLOR ?? "") === "",
    pretty: process.stdout.isTTY,
  })
    .then(
      (code) => {
        process.exitCode = code;
      },
      (problem: unknown) => {
        process.stderr.write(`${problem instanceof Error ? problem.message : String(problem)}\n`);
        process.exitCode = CLI_EXIT_CODES.internal;
      },
    )
    .finally(() => {
      if (!interrupt.signal.aborted) process.removeListener("SIGINT", onInterrupt);
    });
}

const listedAvailability = (served: ReadonlyMap<string, Availability>, id: string): Availability => served.get(id) ?? unavailable(MISSING_CAPABILITY_MESSAGE);

/** Run the command line with arguments. The result is the exit code (spec/surfaces/cli.md#outcomes). */
export async function runCli<Context>(app: App<Context>, options: CliOptions<Context>, argv: readonly string[], io: CliIo): Promise<number> {
  const target = options.target ?? "cli";
  const session = createSession(app, {
    target,
    context: options.context,
    toJsonSchema: options.toJsonSchema,
    ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
  });
  const catalog = session.catalog;
  const availabilityOf = async (id: string): Promise<Availability> => listedAvailability(await session.capabilities({ signal: io.signal }), id);
  const types = catalog.$defs ?? {};
  const commands = Object.keys(catalog.capabilities).map((id) => ({ id, path: commandPath(id) }));
  checkCommandPaths(commands.map(({ path }) => path));
  const fullCatalog = catalogOf(app, { toJsonSchema: options.toJsonSchema });
  const cliFlagProblems = cliFlagErrors(fullCatalog, target);
  if (cliFlagProblems.length > 0) throw new Error(cliFlagProblems.join("\n"));
  const flagCase = cliFlagCase(catalog, target);
  const declared = cliAliases(catalog, target);
  const { aliases, default: defaultAlias, generic, errors: aliasErrors } = declared;
  if (aliasErrors.length > 0) throw new Error(aliasErrors.join("\n"));
  const flagSetsOf = (id: string): CliFlagSets | undefined => cliFlagSetsOf(catalog, target, id);
  const aliasFlagSets = (alias: CliAlias): CliFlagSets | undefined => cliAliasFlagSets(catalog, target, alias);
  const usageOf = (id: string): string => {
    const input = capabilityIn(catalog, id).input;
    return cliUsage(options.name, id, input === undefined ? undefined : cliInputSchema(input, types), flagCase, flagSetsOf(id), cliInvocation(declared, "capability", id));
  };
  const aliasUsage = (alias: CliAlias): string => cliAliasUsage(options.name, alias, cliAliasInput(catalog, alias), flagCase, aliasFlagSets(alias));
  const aliasSynopsis = (alias: CliAlias): string => cliAliasSynopsis(options.name, alias, cliAliasInput(catalog, alias), flagCase, aliasFlagSets(alias));
  const aliasUsages = (kind: CliAlias["kind"], id: string): readonly string[] =>
    aliases.filter((alias) => alias.kind === kind && alias.id === id).map(aliasUsage);

  const formats = options.output?.formats ?? [];
  const failureTags = [...new Set(Object.values(catalog.capabilities).flatMap((capability) => Object.keys(capability.failures ?? {})))];
  const formatErrors = cliFormatErrors(formats, Object.keys(catalog.capabilities), Object.keys(catalog.events ?? {}), failureTags);
  if (formatErrors.length > 0) throw new Error(formatErrors.join("\n"));
  const outputFlags = options.output?.flags ?? [];
  const flagErrors = outputErrors(outputFlags, takenFlags(catalog, aliases, flagCase));
  if (flagErrors.length > 0) throw new Error(flagErrors.join("\n"));
  const chosen: OutputRun = outputRun(
    outputFlags,
    argv,
    options.output?.default,
    () => io.output ?? "json",
    viewCommands(catalog, declared),
    commandValueFlags(catalog, declared, flagCase),
  );
  const args = chosen.exitCode === undefined ? chosen.args : [];
  const output: CliForm = chosen.exitCode === undefined ? chosen.form : "json";
  const formatOf = (id: string): CliFormat | undefined => formats.find((format) => format.member !== "failure" && format.id === id);
  const failureFormatOf = (tag: string): CliRender | undefined => formats.find((format) => format.member === "failure" && format.id === tag)?.value;
  const ui = cliUi(io.color === true);
  const jsonText = (value: unknown): string => (io.pretty === true ? JSON.stringify(value, null, 2) : JSON.stringify(value));
  const render = async (format: CliRender | undefined, json: unknown): Promise<string> => {
    try {
      return (await format?.(json, ui)) ?? cliLayout(json);
    } catch {
      return cliLayout(json);
    }
  };
  const show = async (format: CliRender | undefined, json: unknown): Promise<void> => {
    const text = await render(format, json);
    if (text !== "") io.stdout(text);
  };

  const printFailure = (failure: CallFailure) =>
    io.stderr(output === "human" ? `${ui.error("error")} (${failure.kind}): ${failure.message}` : JSON.stringify(callFailureJson(failure)));
  const printHuman = async (id: string, outcome: Exclude<Outcome<unknown, unknown>, CallFailure>): Promise<void> => {
    const format = formatOf(id);
    if (outcome.ok) {
      const value = jsonOf(outcome.value);
      if (value !== null) await show(format?.value, value);
      return;
    }
    const failure = jsonOf(outcome.error);
    const tag = isJsonObject(failure) && typeof failure._tag === "string" ? failure._tag : undefined;
    const renderFailure = tag === undefined ? undefined : (format?.failures.get(tag) ?? failureFormatOf(tag));
    await show(renderFailure, failure);
  };
  const outputKind = (id: string | undefined) => cliOutputKind(id === undefined ? undefined : ownMember(catalog.capabilities, id)?.output, types);
  const writeDocument = io.write ?? io.stdout;
  const print = async (outcome: Outcome<unknown, unknown>, id?: string): Promise<number> => {
    const selected = id === undefined || chosen.exitCode !== undefined ? undefined : viewResult(catalog, target, id, chosen.view, outcome);
    if (selected !== undefined) {
      if (selected.kind === "error") {
        printFailure({ kind: "invalid-input", message: selected.message });
        return CLI_EXIT_CODES["invalid-input"];
      }
      if (selected.kind === "failure") io.stderr(jsonText(selected.error));
      else if (selected.kind === "text") writeDocument(selected.text);
      else io.stdout(jsonText(selected.value));
      return cliExitCode(outcome);
    }
    const written = cliWritten(outcome, outputKind(id));
    if (written === "nothing") return cliExitCode(outcome);
    if (written === "document" && !isCallFailure(outcome) && outcome.ok && typeof outcome.value === "string") writeDocument(outcome.value);
    else if (isCallFailure(outcome)) printFailure(outcome);
    else if (output === "human" && id !== undefined) await printHuman(id, outcome);
    else io.stdout(jsonText(outcome.ok ? outcome.value : outcome.error));
    return cliExitCode(outcome);
  };
  const call = async (id: string, input: unknown): Promise<Outcome<unknown, unknown>> => {
    const capability = capabilityIn(catalog, id);
    const pages = cliPages(capability.input, capability.output, types);
    if (pages === undefined) return await session.invoke(id, input, { signal: io.signal });
    let request = cliFirstPage(pages, input);
    let gathered: readonly unknown[] = [];
    let negative = false;
    for (;;) {
      const outcome = await session.invoke(id, request, { signal: io.signal });
      if (isCallFailure(outcome) || !outcome.ok) return outcome;
      negative ||= outcome.verdict === "negative";
      const step = cliAfterPage(pages, input, gathered, outcome.value);
      if ("last" in step) return { ok: true, value: step.last, ...(negative ? { verdict: "negative" } : {}) };
      ({ next: request, gathered } = step);
    }
  };
  const invoke = async (id: string, input: unknown): Promise<number> => await print(await call(id, input), id);

  const standardInput = async (): Promise<string> => {
    const bytes = (await io.stdin?.()) ?? new Uint8Array();
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      throw new UsageError(MESSAGES.standardInputNotText, CLI_EXIT_CODES["invalid-input"]);
    }
  };
  const jsonInput = async (text: string): Promise<string> => (text === "-" ? await standardInput() : text);
  const forwardedStoreFor = (id: string | undefined): AttachmentStore | undefined => {
    if (id === undefined) return undefined;
    const cap = app.capabilities.find((each) => each.id === id && each.audience.includes(target));
    return cap?.forwardedTo?.(options.context).attachmentStore;
  };
  const registerAttachment = async (id: string | undefined, source: string): Promise<string> => {
    try {
      return await registerCliAttachment(source, {
        forwardedStore: forwardedStoreFor(id),
        sessionAttachments: session.attachments,
        readStdin: async () => (await io.stdin?.()) ?? new Uint8Array(),
        readFile: async (path) => await io.readFile?.(path),
        signal: io.signal,
      });
    } catch (error) {
      if (error instanceof CliAttachmentOpenError) {
        throw new UsageError(error.message, CLI_EXIT_CODES["invalid-input"]);
      }
      throw error;
    }
  };
  const flagsInput = async (args: readonly string[], schema: JsonObject, capabilityId?: string, flagSets?: CliFlagSets): Promise<Record<string, unknown>> => {
    const { input, flagSetValues, resolvedFlagSets, fromStandardInput, attachments } = parseFlags(args, schema, flagCase, flagSets);
    if (fromStandardInput !== undefined) {
      if (fromStandardInput.attachment) {
        input.set(fromStandardInput.name, await registerAttachment(capabilityId, "-"));
      } else {
        const value = valueOf(fromStandardInput.flagName, await standardInput(), fromStandardInput.type);
        if (fromStandardInput.flagSet !== undefined) {
          let values = flagSetValues.get(fromStandardInput.flagSet);
          if (values === undefined) {
            values = new Map<string, unknown>();
            flagSetValues.set(fromStandardInput.flagSet, values);
          }
          values.set(fromStandardInput.name, value);
        } else {
          input.set(fromStandardInput.name, value);
        }
      }
    }
    for (const binding of attachments) {
      if (binding.kind === "single") {
        input.set(binding.name, await registerAttachment(capabilityId, binding.path));
      } else {
        const handles: string[] = [];
        for (const path of binding.paths) handles.push(await registerAttachment(capabilityId, path));
        input.set(binding.name, handles);
      }
    }
    for (const [prop, value] of cliReconstructFlagSets(resolvedFlagSets, flagSetValues)) {
      input.set(prop, value);
    }
    return Object.fromEntries(input);
  };

  const printUnlessInterrupted = async (failure: CallFailure): Promise<number> => (io.signal?.aborted === true ? CLI_WATCH_EXIT_CODES.cancelled : await print(failure));

  const watch = async (first: string, rest: readonly string[]): Promise<number> => {
    const [id, ...args] = rest;
    if (id === undefined) throw new UsageError("Give the id of an event.", CLI_EXIT_CODES["invalid-input"]);
    const event = catalog.events === undefined ? undefined : ownMember(catalog.events, id);
    if (event === undefined) return await follow(id, {}, {});
    const eventSchema = event.input === undefined ? undefined : cliInputSchema(event.input, types);
    const schema = eventSchema ?? cliInputSchema({ type: "object" }, types);
    if (isHelp(args)) {
      io.stdout(cliHelp(cliEventSynopsis(options.name, id, eventSchema, flagCase, first), event.description, eventSchema, { event: true, flagCase }));
      return CLI_EXIT_CODES.value;
    }
    const normalized = cliNormalizeFlagArgs(args, schema, flagCase, { event: true });
    if ("error" in normalized) throw new UsageError(normalized.error, CLI_EXIT_CODES["invalid-input"]);
    const { flagArgs, resume } = resumeFlags(flagsAndValues({ kind: "event" }, schema, normalized.args, flagCase));
    if (schema.properties !== undefined) return await follow(id, await flagsInput(flagArgs, schema), resume);
    const [text = "{}", extra] = flagArgs;
    if (extra !== undefined) throw new UsageError(`Unexpected argument ${extra}.`, CLI_EXIT_CODES["invalid-input"]);
    const json = await jsonInput(text);
    let input: unknown;
    try {
      input = JSON.parse(json);
    } catch {
      return print({ kind: "invalid-input", message: "The input is not JSON." });
    }
    return await follow(id, input, resume);
  };

  const follow = async (id: string, input: unknown, resume: Resume): Promise<number> => {
    const subscribed = await session.subscribe(id, input, { signal: io.signal, ...resume });
    if ("kind" in subscribed) return printUnlessInterrupted(subscribed);
    try {
      for await (const occurrence of subscribed) {
        if (output === "json") {
          io.stdout(JSON.stringify(occurrence));
          continue;
        }
        if (occurrence.truncated === true) io.stdout("(some occurrences were lost)");
        await show(formatOf(id)?.value, jsonOf(occurrence.data));
      }
    } catch (error) {
      if (io.signal?.aborted === true) return CLI_WATCH_EXIT_CODES.cancelled;
      return await print(error instanceof CallFailureError ? normalizeCallFailure(error) : { kind: "internal", message: "The event failed." });
    }
    return io.signal?.aborted === true ? CLI_WATCH_EXIT_CODES.cancelled : CLI_WATCH_EXIT_CODES.complete;
  };

  const runAlias = async (alias: CliAlias, rest: readonly string[]): Promise<number> => {
    const entry = alias.kind === "event" ? catalog.events?.[alias.id] : catalog.capabilities[alias.id];
    if (entry === undefined) throw new Error(`The catalog of the session has no ${alias.kind} ${alias.id}.`);
    const currentFlagSets = aliasFlagSets(alias);
    if (isHelp(rest)) {
      const aliasSchema = cliAliasInput(catalog, alias);
      io.stdout(cliHelp(aliasSynopsis(alias), entry.description, aliasSchema, { event: alias.kind === "event", positional: alias.arguments, flagCase, flagSets: currentFlagSets }));
      return CLI_EXIT_CODES.value;
    }
    const schema = cliAliasInput(catalog, alias) ?? NO_FLAGS;
    const normalized = cliNormalizeFlagArgs(rest, schema, flagCase, { event: alias.kind === "event", flagSets: currentFlagSets });
    if ("error" in normalized) throw new UsageError(normalized.error, CLI_EXIT_CODES["invalid-input"]);
    const read = flagsAndValues(alias, schema, normalized.args, flagCase, currentFlagSets);
    const { flagArgs, resume } = alias.kind === "event" ? resumeFlags(read) : { flagArgs: read, resume: {} };
    const run = async (input: unknown): Promise<number> =>
      alias.kind === "event" ? await follow(alias.id, input, resume) : await invoke(alias.id, input);
    if (schema.properties !== undefined) {
      return await run({ ...alias.input, ...(await flagsInput(flagArgs, schema, alias.kind === "capability" ? alias.id : undefined, currentFlagSets)) });
    }
    const [text = "{}", extra] = flagArgs;
    if (extra !== undefined) throw new UsageError(`Unexpected argument ${extra}.`, CLI_EXIT_CODES["invalid-input"]);
    const json = await jsonInput(text);
    let input: unknown;
    try {
      input = JSON.parse(json);
    } catch {
      // unavailable comes before invalid-input (spec/invocation.md#call-failures).
      if (alias.kind === "capability") {
        const state = await availabilityOf(alias.id);
        if (!state.available) return print({ kind: "unavailable", message: state.reason });
      }
      return print({ kind: "invalid-input", message: "The input is not JSON." });
    }
    return await run(input);
  };

  const argsWithDefaultAlias = (): readonly string[] => {
    const [head] = args;
    if (defaultAlias === undefined) return args;
    const words = defaultAlias.name.split(" ");
    if (head === undefined) return words;
    const flagOfProgram = PROGRAM_FLAGS.includes(head) || aliases.some(({ name }) => name === head);
    return head.startsWith("--") && !flagOfProgram ? [...words, ...args] : args;
  };

  try {
    if (chosen.exitCode !== undefined) {
      io.stderr(chosen.error);
      return chosen.exitCode;
    }
    const [first, ...rest] = argsWithDefaultAlias();
    if (first === undefined || first === "--help" || first === "-h") {
      const description = options.description ?? app.description ?? app.title ?? options.name;
      const aliasLines = aliases.map((alias) => aliasSynopsis(alias).slice(options.name.length + 1));
      io.stdout(help(options.name, description, commands.map(({ path }) => path.join(" ")), genericLines(generic, Object.keys(catalog.events ?? {}).length > 0), aliasLines, outputFlags));
      return CLI_EXIT_CODES.value;
    }
    if (first === "--version" || first === "-v") {
      io.stdout(options.version);
      return CLI_EXIT_CODES.value;
    }
    if (first === generic.listCatalog) {
      const availability = await session.capabilities({ signal: io.signal });
      if (io.signal?.aborted === true) return print({ kind: "cancelled", message: "The call was cancelled." });
      if (output === "human") {
        io.stdout(
          cliListText(
            Object.entries(catalog.capabilities).map(([id, capability]) => {
              const state = listedAvailability(availability, id);
              return { id, description: capability.description, unavailable: state.available ? undefined : state.reason };
            }),
            Object.entries(catalog.events ?? {}).map(([id, event]) => ({ command: cliInvocation(declared, "event", id), description: event.description })),
          ),
        );
        return CLI_EXIT_CODES.value;
      }
      io.stdout(
        jsonText([
          ...Object.entries(catalog.capabilities).map(([id, capability]) => {
            const usages = aliasUsages("capability", id);
            const result = outputKind(id);
            return {
              kind: "capability",
              id,
              description: capability.description,
              ...listedAvailability(availability, id),
              usage: usageOf(id),
              ...(result.kind === "document" ? { mediaType: result.mediaType } : {}),
              ...viewMetadata(catalog, target, id),
              ...(usages.length > 0 ? { aliases: usages } : {}),
            };
          }),
          ...Object.entries(catalog.events ?? {}).map(([id, event]) => {
            const usages = aliasUsages("event", id);
            return {
              kind: "event",
              id,
              description: event.description,
              usage:
                generic.watchEvent === undefined
                  ? usages[0]
                  : cliEventUsage(options.name, id, event.input === undefined ? undefined : cliInputSchema(event.input, types), flagCase, generic.watchEvent),
              ...(usages.length > 0 ? { aliases: usages } : {}),
            };
          }),
        ]),
      );
      return CLI_EXIT_CODES.value;
    }
    if (first === generic.callCapability) {
      const [id, text = "{}"] = rest;
      if (id === undefined) throw new UsageError("Give the id of a capability.", CLI_EXIT_CODES["invalid-input"]);
      // The call failures of the id come before invalid-input (spec/invocation.md#call-failures).
      if (ownMember(catalog.capabilities, id) === undefined) return print({ kind: "unknown-capability", message: `There is no capability ${id}.` });
      const json = await jsonInput(text);
      let input: unknown;
      try {
        input = JSON.parse(json);
      } catch {
        const state = await availabilityOf(id);
        if (!state.available) return print({ kind: "unavailable", message: state.reason });
        return print({ kind: "invalid-input", message: "The input is not JSON." });
      }
      return await invoke(id, input);
    }
    if (first === generic.watchEvent) return await watch(first, rest);
    const named = cliAliasOfArgs(
      aliases,
      commands.map(({ path }) => path),
      [first, ...rest],
    );
    if (named !== undefined && "unknownCommand" in named) throw new UsageError(`There is no command ${named.unknownCommand.join(" ")}.`, CLI_EXIT_CODES["unknown-capability"]);
    if (named !== undefined) return await runAlias(named.alias, named.rest);

    const match = commands
      .filter(({ path }) => path.every((word, index) => args[index] === word))
      .sort((a, b) => b.path.length - a.path.length)[0];
    if (match === undefined) {
      const usages = commands.map(({ id }) => ({ id, usage: usageOf(id) }));
      for (let length = args.length; length > 0; length--) {
        const list = cliCommandList(args.slice(0, length), usages);
        if (list === undefined) continue;
        if (!isHelp(args.slice(length))) throw new UsageError(list, CLI_EXIT_CODES["unknown-capability"]);
        io.stdout(list);
        return CLI_EXIT_CODES.value;
      }
      throw new UsageError(`There is no command ${args.filter((arg) => !arg.startsWith("-")).join(" ")}.`, CLI_EXIT_CODES["unknown-capability"]);
    }

    const capability = capabilityIn(catalog, match.id);
    const capabilityInput = capability.input === undefined ? undefined : cliInputSchema(capability.input, types);
    const schema = capabilityInput ?? cliInputSchema({ type: "object" }, types);
    const capFlagSets = flagSetsOf(match.id);
    const flagArgs = args.slice(match.path.length);
    if (isHelp(flagArgs)) {
      io.stdout(cliHelp(cliSynopsis(options.name, match.id, capabilityInput, flagCase, capFlagSets, cliInvocation(declared, "capability", match.id)), capability.description, capabilityInput, { flagCase, flagSets: capFlagSets }));
      return CLI_EXIT_CODES.value;
    }
    const normalized = cliNormalizeFlagArgs(flagArgs, schema, flagCase, { flagSets: capFlagSets });
    if ("error" in normalized) throw new UsageError(normalized.error, CLI_EXIT_CODES["invalid-input"]);
    return await invoke(match.id, await flagsInput(normalized.args, schema, match.id, capFlagSets));
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    io.stderr(error.message);
    return error.exitCode;
  } finally {
    await session.dispose();
  }
}

const jsonOf = (value: unknown): unknown => {
  const text = JSON.stringify(value);
  return text === undefined ? null : JSON.parse(text);
};

type Resume = { cursor?: string; maxAgeMs?: number };

function flagsAndValues(command: Pick<CliAlias, "kind" | "arguments">, schema: JsonObject, args: readonly string[], flagCase: CliFlagCase, flagSets?: CliFlagSets): readonly string[] {
  const readsFlags = command.kind === "event" ? schema.properties !== undefined : command.arguments !== undefined;
  if (!readsFlags) return args;
  const read = cliReadArguments(args, cliPositions(command, schema, flagCase), cliValueFlags(command, schema, flagCase, flagSets));
  if ("missingValue" in read) throw new UsageError(`The flag ${read.missingValue} needs a value.`, CLI_EXIT_CODES["invalid-input"]);
  return read.args;
}

function resumeFlags(args: readonly string[]): { readonly flagArgs: string[]; readonly resume: Resume } {
  const flagArgs: string[] = [];
  const resume: Resume = {};
  const flagsAndValues = args.values();
  for (const arg of flagsAndValues) {
    const [name = "", inline] = arg.startsWith("--") ? arg.slice(2).split(/=(.*)/s, 2) : [];
    if (name !== "cursor" && name !== "max-age-ms") {
      flagArgs.push(arg);
      continue;
    }
    const text = inline ?? flagsAndValues.next().value;
    if (text === undefined) throw new UsageError(`The flag --${name} needs a value.`, CLI_EXIT_CODES["invalid-input"]);
    if (name === "cursor") {
      resume.cursor = text;
      continue;
    }
    const maxAgeMs = Number(text);
    if (!/^[0-9]+$/.test(text) || !Number.isSafeInteger(maxAgeMs)) throw new UsageError("The flag --max-age-ms must be a whole number of milliseconds.", CLI_EXIT_CODES["invalid-input"]);
    resume.maxAgeMs = maxAgeMs;
  }
  return { flagArgs, resume };
}

type AttachmentBinding =
  | { readonly kind: "single"; readonly name: string; readonly path: string }
  | { readonly kind: "array"; readonly name: string; readonly paths: readonly string[] };

interface ParsedFlags {
  readonly input: Map<string, unknown>;
  readonly flagSetValues: Map<string, Map<string, unknown>>;
  readonly resolvedFlagSets: readonly ResolvedCliFlagSet[];
  readonly fromStandardInput: { readonly flagSet?: string; readonly name: string; readonly flagName: string; readonly type: JsonObject; readonly attachment: boolean } | undefined;
  readonly attachments: readonly AttachmentBinding[];
}

type FlagTarget =
  | { readonly kind: "top"; readonly name: string; readonly declared: JsonObject; readonly resolved: JsonObject }
  | { readonly kind: "flagSet"; readonly flagSet: string; readonly name: string; readonly declared: JsonObject; readonly resolved: JsonObject };

function parseFlags(args: readonly string[], schema: JsonObject, flagCase: CliFlagCase, flagSets?: CliFlagSets): ParsedFlags {
  const properties = objectOrEmpty(schema.properties);
  const definitions = objectOrEmpty(schema.$defs);
  const resolvedFlagSets = resolveCliFlagSets(schema, flagSets, flagCase);
  const flagSetProps = new Set(resolvedFlagSets.map((fs) => fs.property));
  const targetByFlag = new Map<string, FlagTarget>();
  for (const property of Object.keys(properties)) {
    if (flagSetProps.has(property)) continue;
    const declared = objectOrEmpty(ownMember(properties, property));
    targetByFlag.set(cliFlagName(property, flagCase), { kind: "top", name: property, declared, resolved: cliResolve(declared, definitions) });
  }
  for (const fs of resolvedFlagSets) {
    for (const child of fs.children) {
      targetByFlag.set(child.flagName, { kind: "flagSet", flagSet: fs.property, name: child.property, declared: child.declared, resolved: child.resolved });
    }
  }
  // A map, not an object, so that a flag name such as `__proto__` or `constructor` is an ordinary key.
  const input = new Map<string, unknown>();
  const flagSetValues = new Map<string, Map<string, unknown>>();
  const flagSetProvided = new Map<string, Set<string>>();
  const markProvided = (fs: string, child: string) => {
    let set = flagSetProvided.get(fs);
    if (set === undefined) {
      set = new Set<string>();
      flagSetProvided.set(fs, set);
    }
    set.add(child);
  };
  const setFlagSetValue = (fs: string, child: string, value: unknown) => {
    let values = flagSetValues.get(fs);
    if (values === undefined) {
      values = new Map<string, unknown>();
      flagSetValues.set(fs, values);
    }
    values.set(child, value);
  };
  let fromStandardInput: ParsedFlags["fromStandardInput"];
  let stdinClaimed = false;
  const attachmentSingles = new Map<string, string>();
  const repeated = new Map<string, { readonly flagName: string; readonly items: JsonObject; readonly values: string[]; readonly attachment: boolean }>();
  const flagSetRepeated = new Map<string, { readonly flagSet: string; readonly name: string; readonly flagName: string; readonly items: JsonObject; readonly values: string[] }>();
  const filterValues: string[] = [];
  let filterFields: readonly CliFilterField[] | undefined;
  const flagsAndValues = args.values();
  for (const arg of flagsAndValues) {
    if (!arg.startsWith("--")) throw new UsageError(`Unexpected argument ${arg}.`, CLI_EXIT_CODES["invalid-input"]);
    const [flagName = "", inline] = arg.slice(2).split(/=(.*)/s, 2);
    const target = targetByFlag.get(flagName);
    if (target === undefined) throw new UsageError(`Unknown flag --${flagName}.`, CLI_EXIT_CODES["invalid-input"]);
    const { declared, resolved: type } = target;
    if (target.kind === "flagSet") {
      markProvided(target.flagSet, target.name);
      if (type.type === "boolean") {
        setFlagSetValue(target.flagSet, target.name, inline === undefined ? true : inline === "true");
        continue;
      }
      const text = inline ?? flagsAndValues.next().value;
      if (text === undefined) throw new UsageError(`The flag --${flagName} needs a value.`, CLI_EXIT_CODES["invalid-input"]);
      const items = cliRepeatedItems(type, definitions);
      if (text === "-" && cliStandardInput(declared, definitions) !== "none") {
        if (stdinClaimed) throw new UsageError(MESSAGES.twoStandardInputs, CLI_EXIT_CODES["invalid-input"]);
        stdinClaimed = true;
        fromStandardInput = { flagSet: target.flagSet, name: target.name, flagName, type, attachment: false };
        flagSetValues.get(target.flagSet)?.delete(target.name);
      } else if (items === undefined) {
        setFlagSetValue(target.flagSet, target.name, valueOf(flagName, text, type));
      } else {
        const key = `${target.flagSet}\u0000${target.name}`;
        const flag = flagSetRepeated.get(key) ?? { flagSet: target.flagSet, name: target.name, flagName, items, values: [] };
        flag.values.push(text);
        flagSetRepeated.set(key, flag);
      }
      continue;
    }
    const name = target.name;
    if (type.type === "boolean") {
      input.set(name, inline === undefined ? true : inline === "true");
      continue;
    }
    const text = inline ?? flagsAndValues.next().value;
    if (text === undefined) throw new UsageError(`The flag --${flagName} needs a value.`, CLI_EXIT_CODES["invalid-input"]);
    const fields = cliFilterFields(name, declared, definitions);
    if (fields !== undefined) {
      filterFields = fields;
      filterValues.push(text);
      continue;
    }
    const items = cliRepeatedItems(type, definitions);
    const isAttachment = isAttachmentSchema(declared, definitions);
    const isAttachmentArray = items !== undefined && isAttachmentSchema(items, definitions);
    if (text === "-" && (cliStandardInput(declared, definitions) !== "none" || isAttachment)) {
      if (stdinClaimed) throw new UsageError(MESSAGES.twoStandardInputs, CLI_EXIT_CODES["invalid-input"]);
      stdinClaimed = true;
      fromStandardInput = { name, flagName, type, attachment: isAttachment };
      input.delete(name);
      attachmentSingles.delete(name);
    } else if (isAttachment) {
      attachmentSingles.set(name, text);
      input.delete(name);
      if (fromStandardInput?.flagSet === undefined && fromStandardInput?.name === name) fromStandardInput = undefined;
    } else if (items === undefined) {
      input.set(name, valueOf(flagName, text, type));
    } else {
      if (isAttachmentArray && text === "-") {
        if (stdinClaimed) throw new UsageError(MESSAGES.twoStandardInputs, CLI_EXIT_CODES["invalid-input"]);
        stdinClaimed = true;
      }
      const flag = repeated.get(name) ?? { flagName, items, values: [], attachment: isAttachmentArray };
      flag.values.push(text);
      repeated.set(name, flag);
    }
  }
  const attachments: AttachmentBinding[] = [];
  for (const [name, path] of attachmentSingles) attachments.push({ kind: "single", name, path });
  for (const [name, { flagName, items, values, attachment }] of repeated) {
    if (attachment) {
      const jsonArray = cliJsonArray(values);
      if (jsonArray !== undefined && jsonArray.every((each): each is string => typeof each === "string")) {
        attachments.push({ kind: "array", name, paths: jsonArray });
      } else {
        attachments.push({ kind: "array", name, paths: values });
      }
    } else {
      input.set(name, cliJsonArray(values) ?? values.map((text) => valueOf(flagName, text, items)));
    }
  }
  for (const { flagSet, name, flagName, items, values } of flagSetRepeated.values()) {
    setFlagSetValue(flagSet, name, cliJsonArray(values) ?? values.map((text) => valueOf(flagName, text, items)));
  }
  if (filterFields !== undefined) {
    const read = cliFilters(filterValues, filterFields);
    if ("error" in read) throw new UsageError(read.error, CLI_EXIT_CODES["invalid-input"]);
    input.set("where", read.filters);
  }
  const attachmentNames = new Set(attachments.map((each) => each.name));
  const required = Array.isArray(schema.required) ? schema.required.filter((name): name is string => typeof name === "string") : [];
  for (const name of required) {
    if (flagSetProps.has(name)) continue;
    const isStdin = fromStandardInput?.flagSet === undefined && fromStandardInput?.name === name;
    if (!input.has(name) && !isStdin && !attachmentNames.has(name)) {
      throw new UsageError(`The flag --${cliFlagName(name, flagCase)} is required.`, CLI_EXIT_CODES["invalid-input"]);
    }
  }
  const flagSetError = cliCheckFlagSets(resolvedFlagSets, flagSetProvided);
  if (flagSetError !== undefined) throw new UsageError(flagSetError, CLI_EXIT_CODES["invalid-input"]);
  const stdinOverwritten =
    fromStandardInput !== undefined &&
    (fromStandardInput.flagSet === undefined
      ? input.has(fromStandardInput.name)
      : flagSetValues.get(fromStandardInput.flagSet)?.has(fromStandardInput.name) === true);
  return {
    input,
    flagSetValues,
    resolvedFlagSets,
    fromStandardInput: stdinOverwritten ? undefined : fromStandardInput,
    attachments,
  };
}

function valueOf(name: string, text: string, type: JsonObject): unknown {
  if (Array.isArray(type.enum) && type.enum.every((value) => typeof value === "string")) {
    if (!type.enum.includes(text)) throw new UsageError(`The flag --${name} must be one of: ${type.enum.join(", ")}.`, CLI_EXIT_CODES["invalid-input"]);
    return text;
  }
  if (type.type === "integer" || type.type === "number") {
    const number = Number(text);
    if (text.trim() === "" || !Number.isFinite(number) || (type.type === "integer" && !Number.isInteger(number))) {
      throw new UsageError(`The flag --${name} must be ${type.type === "integer" ? "an integer" : "a number"}.`, CLI_EXIT_CODES["invalid-input"]);
    }
    return number;
  }
  if (type.type === "string") return text;
  try {
    return JSON.parse(text);
  } catch {
    throw new UsageError(`The flag --${name} must be JSON.`, CLI_EXIT_CODES["invalid-input"]);
  }
}

const objectOrEmpty = (value: unknown): JsonObject => (isJsonObject(value) ? value : {});

function capabilityIn(catalog: CatalogDocument, id: string): CatalogCapability {
  const capability = ownMember(catalog.capabilities, id);
  if (capability === undefined) throw new Error(`The catalog of the session has no capability ${id}.`);
  return capability;
}

function genericLines(generic: CliGeneric, hasEvents: boolean): readonly string[] {
  if (!generic.help) return [];
  return [
    ...(generic.callCapability === undefined ? [] : [`${generic.callCapability} <id> [input]`]),
    ...(generic.listCatalog === undefined ? [] : [generic.listCatalog]),
    ...(generic.watchEvent === undefined || !hasEvents ? [] : [`${generic.watchEvent} <id> [flags] [--cursor <string>] [--max-age-ms <integer>]`]),
  ];
}

function help(
  name: string,
  description: string,
  paths: readonly string[],
  generic: readonly string[],
  aliases: readonly string[],
  outputFlags: readonly CliOutputFlag[],
): string {
  return [
    description,
    "",
    `Usage: ${name} <command> [flags]`,
    "",
    "Commands:",
    ...paths.map((path) => `  ${path}`),
    ...(generic.length > 0 ? ["", "Generic commands:", ...generic.map((line) => `  ${line}`)] : []),
    ...(aliases.length > 0 ? ["", "Aliases:", ...aliases.map((alias) => `  ${alias}`)] : []),
    ...(outputFlags.length > 0 ? ["", "Output:", ...outputFlags.map((flag) => `  ${outputFlagHelp(flag)}`)] : []),
  ].join("\n");
}
