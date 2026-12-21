import {
  CLI_GENERIC_COMMANDS,
  CLI_RESUME_FLAGS,
  cliAliasFlagSets,
  cliAliasInput,
  cliAliasOfArgs,
  cliFlagSetsOf,
  cliInputFlagNames,
  cliInputSchema,
  cliValueFlags,
  commandPath,
  ownMember,
} from "@acid-cat/spec-ts";
import type { CatalogDocument, CliAliases, CliFlagCase } from "@acid-cat/spec-ts";

import { filled } from "./cli-output.ts";
import { MESSAGES, PROGRAM_FLAGS, RESERVED_FLAGS } from "./cli-output.generated.ts";

export type ValueFlagsOf = (args: readonly string[]) => readonly string[];

const VIEW_FLAGS = new Set(["--json", "--view"]);

export function commandValueFlags(catalog: CatalogDocument, declared: CliAliases, flagCase: CliFlagCase = "exact"): ValueFlagsOf {
  const types = catalog.$defs ?? {};
  const withoutViews = (flags: readonly string[], hasViews: boolean): readonly string[] =>
    hasViews ? flags.filter((flag) => !VIEW_FLAGS.has(flag)) : flags;
  const capabilities = Object.entries(catalog.capabilities)
    .map(([id, capability]) => ({
      path: commandPath(id),
      flags: withoutViews(
        cliValueFlags(
          { kind: "capability" },
          capability.input === undefined ? undefined : cliInputSchema(capability.input, types),
          flagCase,
          cliFlagSetsOf(catalog, undefined, id),
        ),
        capability.views !== undefined,
      ),
    }))
    .sort((left, right) => right.path.length - left.path.length);
  const paths = capabilities.map(({ path }) => path);
  const events = new Map(
    Object.entries(catalog.events ?? {}).map(([id, event]) => [
      id,
      cliValueFlags({ kind: "event" }, event.input === undefined ? undefined : cliInputSchema(event.input, types), flagCase),
    ]),
  );
  const resumeOnly = CLI_RESUME_FLAGS.map((name) => `--${name}`);
  const aliasFlags = new Map(
    declared.aliases.map((alias) => {
      const hasViews = alias.kind === "capability" && ownMember(catalog.capabilities, alias.id)?.views !== undefined;
      return [alias.name, withoutViews(cliValueFlags(alias, cliAliasInput(catalog, alias), flagCase, cliAliasFlagSets(catalog, undefined, alias)), hasViews)] as const;
    }),
  );
  const defaultFlags = declared.default === undefined ? [] : (aliasFlags.get(declared.default.name) ?? []);
  const flagAliases = new Set(declared.aliases.filter(({ name }) => name.startsWith("--")).map(({ name }) => name));

  return (args) => {
    const [first, second] = args;
    if (first === undefined || first === "call" || first === "list") return [];
    if (first === "watch") return second === undefined ? [] : (events.get(second) ?? resumeOnly);
    const capability = capabilities.find(({ path }) => path.length <= args.length && path.every((word, index) => args[index] === word));
    if (capability !== undefined) return capability.flags;
    const named = cliAliasOfArgs(declared.aliases, paths, args);
    if (named !== undefined && "alias" in named) return aliasFlags.get(named.alias.name) ?? [];
    if (declared.default !== undefined && first.startsWith("--") && !PROGRAM_FLAGS.includes(first) && !flagAliases.has(first)) {
      return defaultFlags;
    }
    return [];
  };
}

export function checkCommandPaths(paths: readonly (readonly string[])[]): void {
  for (const path of paths) {
    const [first] = path;
    if (first !== undefined && CLI_GENERIC_COMMANDS.some((command) => command === first)) throw new Error(filled(MESSAGES.genericCommand, { command: path.join(" ") }));
  }
  for (const path of paths) {
    const longer = paths.find((other) => other.length > path.length && path.every((word, index) => other[index] === word));
    if (longer !== undefined) throw new Error(filled(MESSAGES.sharedPrefix, { command: path.join(" "), longer: longer.join(" ") }));
  }
}

export function takenFlags(catalog: CatalogDocument, aliases: readonly { readonly name: string }[], flagCase: CliFlagCase = "exact"): ReadonlyMap<string, string> {
  const taken = new Map<string, string>();
  const take = (name: string, what: string) => {
    if (!taken.has(name)) taken.set(name, what);
  };
  for (const [name, what] of RESERVED_FLAGS) take(name, what);
  for (const { name } of aliases) if (name.startsWith("--")) take(name, `the flag alias ${name}`);
  const types = catalog.$defs ?? {};
  const members = [
    ...Object.entries(catalog.capabilities).map(([id, { input }]) => ({ member: "capability", id, input })),
    ...Object.entries(catalog.events ?? {}).map(([id, { input }]) => ({ member: "event", id, input })),
  ];
  for (const { member, id, input } of members) {
    const schema = input === undefined ? undefined : cliInputSchema(input, types);
    for (const flag of cliInputFlagNames(schema, flagCase, member === "capability" ? cliFlagSetsOf(catalog, undefined, id) : undefined)) {
      take(`--${flag}`, `a flag of the ${member} ${id}`);
    }
  }
  return taken;
}
