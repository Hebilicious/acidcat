import { cliAliasOfArgs, commandPath, isCallFailure, ownMember, preferredViews, selectView } from "@acid-cat/spec-ts";
import type { CatalogDocument, CliAliases, Outcome, OutputViews, ViewRequest } from "@acid-cat/spec-ts";

import type { ValueFlagsOf } from "./cli-commands.ts";

export interface ViewCommands {
  readonly viewsOf: (args: readonly string[]) => OutputViews | undefined;
  readonly callCapability: string | undefined;
}

export function viewCommands(catalog: CatalogDocument, aliases: CliAliases): ViewCommands | undefined {
  if (!Object.values(catalog.capabilities).some(({ views }) => views !== undefined)) return undefined;
  const paths = Object.keys(catalog.capabilities).map(commandPath);
  const { callCapability } = aliases.generic;
  const viewsOfId = (id: string | undefined) => id === undefined ? undefined : ownMember(catalog.capabilities, id)?.views;
  const viewsOf = (args: readonly string[]) => {
    const [first, id] = args;
    if (first !== undefined && first === callCapability) return viewsOfId(id);
    const match = paths.find((path) => path.every((word, index) => args[index] === word));
    if (match !== undefined) return viewsOfId(match.join("."));
    const named = cliAliasOfArgs(aliases.aliases, paths, args);
    const alias = named !== undefined && "alias" in named ? named.alias : first?.startsWith("--") || first === undefined ? aliases.default : undefined;
    return alias?.kind === "capability" ? viewsOfId(alias.id) : undefined;
  };
  return { viewsOf, callCapability };
}

export function viewArguments(
  args: readonly string[],
  commands: ViewCommands,
  explicitJson: boolean,
  valueFlagsOf?: ValueFlagsOf,
) {
  if (args[0] !== commands.callCapability && (args.includes("--help") || args.includes("-h"))) return { args };
  const rest: string[] = [];
  let name: string | undefined;
  let error: string | undefined;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (arg === "--") {
      rest.push(...args.slice(index));
      break;
    }
    if (arg === "--json") explicitJson = true;
    else if (arg === "--view") {
      if (name !== undefined) error = "Give --view only once.";
      name = args[++index];
      if (!name) error = "Give a name after --view.";
    } else {
      rest.push(arg);
      if (!arg.includes("=") && valueFlagsOf !== undefined && valueFlagsOf(rest).includes(arg)) {
        const next = args[index + 1];
        if (next !== undefined) {
          rest.push(next);
          index += 1;
        }
      }
    }
  }
  const views = commands.viewsOf(rest);
  if (views === undefined) return { args };
  if (name !== undefined && explicitJson) error = "Use either --json or --view.";
  if (name !== undefined && !Object.hasOwn(views, name)) error = `Unknown output view ${name}.`;
  if (error !== undefined) return { error };
  const view: ViewRequest = name !== undefined ? { name } : explicitJson ? "json" : undefined;
  return { args: rest, view };
}

export function viewMetadata(catalog: CatalogDocument, target: string, id: string): { readonly views?: OutputViews; readonly preferredViews?: readonly string[] } {
  const views = ownMember(catalog.capabilities, id)?.views;
  if (views === undefined) return {};
  const order = preferredViews(catalog, target, id);
  return { views, ...(order === undefined ? {} : { preferredViews: order }) };
}

export function viewResult(catalog: CatalogDocument, target: string, id: string, request: ViewRequest, outcome: Outcome<unknown, unknown>) {
  if (isCallFailure(outcome)) return undefined;
  const { views, preferredViews: order } = viewMetadata(catalog, target, id);
  if (views === undefined || (request === undefined && order === undefined)) return undefined;
  if (!outcome.ok) return request === "json" ? undefined : { kind: "failure" as const, error: outcome.error };
  return selectView(outcome.value, views, order, request);
}
