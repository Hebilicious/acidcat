import { isJsonObject, ownMember, viewErrors } from "@acid-cat/spec-ts";
import type { CatalogCapability, CatalogDocument, CatalogEvent, JsonObject } from "@acid-cat/spec-ts";

interface Alias {
  readonly member: "capability" | "event";
  readonly id: string;
  readonly input?: JsonObject | undefined;
  readonly arguments?: readonly string[] | undefined;
  readonly isDefault: boolean;
}

export interface CliSettings<A> {
  readonly aliases?: Readonly<Record<string, A>> | undefined;
  readonly preferredViews?: Readonly<Record<string, readonly string[]>> | undefined;
}

interface Target {
  readonly surfaces: readonly string[];
  readonly description?: string | undefined;
  readonly options?: JsonObject | undefined;
  readonly cli?: CliSettings<Alias> | undefined;
}

type Aliased = { readonly id: string } & ({ readonly run: unknown } | { readonly subscribe: unknown });

export function aliasOf(of: Aliased, input: unknown, isDefault: boolean, positional: readonly string[] = []): Alias {
  if (input !== undefined && !isJsonObject(input)) throw new Error(`The fixed input of an alias of ${of.id} must be a JSON object.`);
  return {
    member: "run" in of ? "capability" : "event",
    id: of.id,
    ...(input === undefined ? {} : { input }),
    ...(positional.length === 0 ? {} : { arguments: positional }),
    isDefault,
  };
}

export function moveDefinitions(schema: JsonObject, types: Record<string, JsonObject>, where: string): JsonObject {
  const { $defs, ...rest } = schema;
  for (const [name, definition] of Object.entries(isJsonObject($defs) ? $defs : {})) {
    if (!isJsonObject(definition)) throw new Error(`${where}: the type ${name} is not an object. Give each type as an object.`);
    const existing = ownMember(types, name);
    if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(definition)) {
      throw new Error(`${where}: two different schemas have the name ${name}. Give each one its own name.`);
    }
    types[name] = definition;
  }
  return rest;
}

interface Written {
  readonly types: { readonly [name: string]: JsonObject };
  readonly capabilities: { readonly [id: string]: CatalogCapability };
  readonly events: { readonly [id: string]: CatalogEvent };
}

export function catalogDocument(
  app: { readonly scopes?: readonly string[] | undefined; readonly title?: string | undefined; readonly description?: string | undefined; readonly targets: { readonly [name: string]: Target } },
  { types, capabilities, events }: Written,
): CatalogDocument {
  const catalog: CatalogDocument = {
    acidcat: "0.1",
    ...(app.scopes === undefined ? {} : { scopes: app.scopes }),
    ...(app.title === undefined ? {} : { title: app.title }),
    ...(app.description === undefined ? {} : { description: app.description }),
    targets: Object.fromEntries(
      Object.entries(app.targets).map(([name, target]) => [
        name,
        {
          surfaces: target.surfaces,
          ...(target.description === undefined ? {} : { description: target.description }),
          ...optionsOf(name, target),
        },
      ]),
    ),
    ...(Object.keys(types).length === 0 ? {} : { $defs: types }),
    capabilities,
    ...(Object.keys(events).length === 0 ? {} : { events }),
  };
  const errors = viewErrors(catalog);
  if (errors.length > 0) throw new Error(errors.join("\n"));
  return catalog;
}

function optionsOf(name: string, target: Target): { readonly options?: JsonObject } {
  if (target.cli === undefined) return target.options === undefined ? {} : { options: target.options };
  if (target.options?.cli !== undefined) throw new Error(`Target ${name}: give the command line settings in cli or in options.cli, not in both.`);
  const aliases: Record<string, JsonObject> = {};
  const defaults: string[] = [];
  for (const [alias, { member, id, input, arguments: positional, isDefault }] of Object.entries(target.cli.aliases ?? {})) {
    aliases[alias] = { [member]: id, ...(input === undefined ? {} : { input }), ...(positional === undefined ? {} : { arguments: positional }) };
    if (isDefault) defaults.push(alias);
  }
  const [defaultAlias, ...others] = defaults;
  if (others.length > 0) throw new Error(`Target ${name}: the aliases ${defaults.join(", ")} are all default aliases. Give one at most.`);
  if (defaultAlias?.startsWith("--") === true) throw new Error(`Target ${name}: the default alias ${defaultAlias} is a flag alias. Make it a command alias.`);
  return {
    options: {
      ...target.options,
      cli: {
        ...(target.cli.aliases === undefined ? {} : { aliases }),
        ...(defaultAlias === undefined ? {} : { default: defaultAlias }),
        ...(target.cli.preferredViews === undefined ? {} : { preferredViews: target.cli.preferredViews }),
      },
    },
  };
}
