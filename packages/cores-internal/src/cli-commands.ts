import { CLI_GENERIC_COMMANDS, cliInputSchema, isJsonObject } from "@acid-cat/spec-ts";
import type { CatalogDocument } from "@acid-cat/spec-ts";

import { filled } from "./cli-output.ts";
import { MESSAGES, RESERVED_FLAGS } from "./cli-output.generated.ts";

/**
 * Throws when the first word of a command is a generic command, or when a command is the start of a longer command:
 * a shared prefix only contains other commands (spec/surfaces/cli.md).
 */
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

/** Each flag of the command line that is not an output flag, with what it is: a reserved flag, a flag alias, or a flag of an input. */
export function takenFlags(catalog: CatalogDocument, aliases: readonly { readonly name: string }[]): ReadonlyMap<string, string> {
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
    const properties = input === undefined ? undefined : cliInputSchema(input, types).properties;
    for (const property of Object.keys(isJsonObject(properties) ? properties : {})) take(`--${property}`, `a flag of the ${member} ${id}`);
  }
  return taken;
}
