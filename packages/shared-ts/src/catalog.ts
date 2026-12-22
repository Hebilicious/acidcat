import { inputPropertyAudienceErrors, isJsonObject, ownMember, targetCatalog, viewErrors } from "@acid-cat/spec-ts";
import type { CatalogCapability, CatalogDocument, CatalogEvent, CliFlagCase, CliFlagSets, CliGenericSetting, JsonObject } from "@acid-cat/spec-ts";

export function perCatalog<T>(cache: WeakMap<CatalogDocument, T>, catalog: CatalogDocument, make: (catalog: CatalogDocument) => T): T {
  let result = cache.get(catalog);
  if (result === undefined) {
    result = make(catalog);
    cache.set(catalog, result);
  }
  return result;
}

export function toolCache<T>() {
  const full = new WeakMap<CatalogDocument, Map<string, T>>();
  const text = new WeakMap<CatalogDocument, Map<string, T>>();
  return (catalog: CatalogDocument, textOnly: boolean) => perCatalog(textOnly ? text : full, catalog, () => new Map<string, T>());
}

const targets = new WeakMap<CatalogDocument, Map<string, CatalogDocument>>();

export function sessionCatalog(catalog: CatalogDocument, target: string): CatalogDocument {
  if (!Object.hasOwn(catalog.targets, target)) return targetCatalog(catalog, target);
  const views = perCatalog(targets, catalog, () => new Map<string, CatalogDocument>());
  let view = views.get(target);
  if (view === undefined) {
    view = targetCatalog(catalog, target);
    views.set(target, view);
  }
  return view;
}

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
  readonly flagCase?: CliFlagCase | undefined;
  readonly flagSets?: Readonly<Record<string, CliFlagSets>> | undefined;
  readonly generic?: CliGenericSetting | undefined;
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
    if (existing !== undefined && existing !== definition && JSON.stringify(existing) !== JSON.stringify(definition)) {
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
  for (const [id, capability] of Object.entries(capabilities)) {
    const errors = inputPropertyAudienceErrors(id, capability, types);
    if (errors.length > 0) throw new Error(errors.join("\n"));
  }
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
        ...(target.cli.flagCase === undefined ? {} : { flagCase: target.cli.flagCase }),
        ...(target.cli.preferredViews === undefined ? {} : { preferredViews: target.cli.preferredViews }),
        ...(target.cli.flagSets === undefined ? {} : { flagSets: target.cli.flagSets }),
        ...(target.cli.generic === undefined ? {} : { generic: target.cli.generic }),
      },
    },
  };
}
