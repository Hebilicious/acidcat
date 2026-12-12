import { eventSchemasOf, schemasOf, typesUsedBy } from "@acid-cat/spec-ts";
import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";

import { catalogSchemas } from "../catalog.ts";
import { unknownKeyword } from "./keywords.ts";

export interface GenerateOptions {
  readonly targets?: readonly string[] | undefined;
}

export function scopeCatalog(catalog: CatalogDocument, options?: GenerateOptions): CatalogDocument {
  const requested = options?.targets;
  if (requested === undefined || requested.length === 0) return catalog;
  for (const target of requested) {
    if (!Object.hasOwn(catalog.targets, target)) throw new GenerateError(`there is no target ${target}`);
  }
  const selected = new Set(requested);
  const targets = Object.fromEntries(Object.entries(catalog.targets).filter(([name]) => selected.has(name)));
  const capabilities = Object.fromEntries(
    Object.entries(catalog.capabilities)
      .filter(([, capability]) => (capability.audience ?? []).some((target) => selected.has(target)))
      .map(([id, capability]) => {
        const audience = (capability.audience ?? []).filter((target) => selected.has(target));
        if (!capability.inputPropertyAudience) return [id, { ...capability, audience }];
        const inputPropertyAudience = Object.fromEntries(Object.entries(capability.inputPropertyAudience).map(([field, names]) => [field, names.filter((name) => selected.has(name))]));
        return [id, { ...capability, audience, inputPropertyAudience }];
      }),
  );
  const events = Object.fromEntries(
    Object.entries(catalog.events ?? {})
      .filter(([, event]) => (event.audience ?? []).some((target) => selected.has(target)))
      .map(([id, event]) => [id, { ...event, audience: (event.audience ?? []).filter((target) => selected.has(target)) }]),
  );
  const types = catalog.$defs ?? {};
  const used = new Set<string>();
  const schemas = [...Object.values(capabilities).flatMap(schemasOf), ...Object.values(events).flatMap(eventSchemasOf)];
  for (const [, schema] of schemas) for (const name of typesUsedBy(schema, types).keys()) used.add(name);
  const definitions = Object.fromEntries(Object.entries(types).filter(([name]) => used.has(name)));
  const { $defs: _, events: __, ...rest } = catalog;
  return {
    ...rest,
    targets,
    ...(Object.keys(definitions).length > 0 ? { $defs: definitions } : {}),
    capabilities,
    ...(Object.keys(events).length > 0 ? { events } : {}),
  };
}

export interface NamedSchema {
  readonly name: string;
  readonly schema: JsonObject;
  readonly definition?: string;
  readonly tag?: string;
}

export interface Declaration {
  readonly member: "capability" | "event";
  readonly id: string;
  readonly name: string;
  readonly metadata: JsonObject;
  readonly members: readonly (readonly [member: string, schema: string])[];
  readonly failures: readonly (readonly [tag: string, schema: string])[];
}

export interface Declarations {
  readonly definitions: { readonly [name: string]: JsonObject };
  readonly schemas: readonly NamedSchema[];
  readonly declarations: readonly Declaration[];
  readonly application: JsonObject;
}

export class GenerateError extends Error {}

export const upperFirst = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
export const words = (text: string) => text.split(/[^A-Za-z0-9]+/u).map(upperFirst).join("");
const camelCase = (id: string) => id.replace(/[.-]([a-z0-9])/gu, (_, next: string) => next.toUpperCase());

export function uniqueNames(reserved: readonly string[]) {
  const used = new Set(reserved);
  return (base: string) => {
    let name = base;
    for (let index = 2; used.has(name); index++) name = base + index;
    used.add(name);
    return name;
  };
}

function refuseUnknownKeywords(catalog: CatalogDocument, core: string): void {
  const schemas = [
    ...Object.entries(catalog.$defs ?? {}).map(([name, schema]) => [`type ${name}`, schema] as const),
    ...catalogSchemas(catalog).map(([id, member, schema]) => [`${id} ${member}`, schema] as const),
  ];
  for (const [where, schema] of schemas) {
    const keyword = unknownKeyword(schema);
    if (keyword !== undefined) throw new GenerateError(`${where}: acid-cat generate --core ${core} cannot check the keyword ${keyword}`);
  }
}

export function declarationsOf(catalog: CatalogDocument, core: string, reserved: readonly string[]): Declarations {
  refuseUnknownKeywords(catalog, core);
  const definitions = catalog.$defs ?? {};
  const unique = uniqueNames(catalog.scopes === undefined ? reserved : [...reserved, "Scopes"]);
  const schemas: NamedSchema[] = [];
  const definitionRefs = new Map<string, string>();
  const failureSchemas = new Map<string, NamedSchema>();
  for (const name of Object.keys(definitions)) {
    if (unique(name) !== name) throw new GenerateError(`type ${name}: the generated file uses this name for its own code; give the type another name`);
  }
  for (const name of Object.keys(definitions)) {
    const schema = { $ref: `#/$defs/${name}` };
    definitionRefs.set(JSON.stringify(schema), name);
    schemas.push({ name, schema, definition: name });
  }

  const members = new Map<string, [string, string][]>();
  const failures = new Map<string, [string, string][]>();
  for (const [id, member, schema] of catalogSchemas(catalog)) {
    const tag = member.startsWith("failure ") ? member.slice("failure ".length) : undefined;
    if (tag === undefined) {
      const knownDefinition = definitionRefs.get(JSON.stringify(schema));
      let name: string;
      if (knownDefinition !== undefined) {
        name = knownDefinition;
      } else {
        name = unique(words(id) + upperFirst(member));
        schemas.push({ name, schema });
      }
      members.set(id, [...(members.get(id) ?? []), [member, name]]);
    } else {
      const key = JSON.stringify([schema, tag]);
      let known = failureSchemas.get(key);
      if (known === undefined) {
        known = { name: unique(`Failure${words(tag)}`), schema, tag };
        failureSchemas.set(key, known);
        schemas.push(known);
      }
      failures.set(id, [...(failures.get(id) ?? []), [tag, known.name]]);
    }
  }

  const declaration = (member: Declaration["member"], id: string, metadata: JsonObject): Declaration => ({
    member,
    id,
    name: unique(camelCase(id)),
    metadata,
    members: members.get(id) ?? [],
    failures: failures.get(id) ?? [],
  });
  const declarations = [
    ...Object.entries(catalog.capabilities).map(([id, { input: _input, output: _output, failures: _failures, state: _state, audience = [], ...metadata }]) =>
      declaration("capability", id, { ...metadata, audience }),
    ),
    ...Object.entries(catalog.events ?? {}).map(([id, { input: _input, payload: _payload, audience = [], ...metadata }]) =>
      declaration("event", id, { ...metadata, audience }),
    ),
  ];
  const { title, description, targets, scopes } = catalog;
  return { definitions, schemas, declarations, application: { title, description, targets, scopes } };
}
