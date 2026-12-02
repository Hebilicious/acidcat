import type { CatalogDocument, JsonObject } from "@acid-cat/spec-ts";

import { catalogSchemas } from "../catalog.ts";
import { unknownKeyword } from "./keywords.ts";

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
  const unique = uniqueNames(reserved);
  const schemas = new Map<string, NamedSchema>();
  const register = (name: string, schema: JsonObject, extra: { readonly definition?: string; readonly tag?: string }) => {
    const key = JSON.stringify([schema, extra.tag]);
    const known = schemas.get(key);
    if (known !== undefined) return known.name;
    const named = { name: extra.definition ?? unique(name), schema, ...extra };
    schemas.set(key, named);
    return named.name;
  };
  for (const name of Object.keys(definitions)) {
    if (unique(name) !== name) throw new GenerateError(`type ${name}: the generated file uses this name for its own code; give the type another name`);
  }
  for (const name of Object.keys(definitions)) register(name, { $ref: `#/$defs/${name}` }, { definition: name });

  const members = new Map<string, [string, string][]>();
  const failures = new Map<string, [string, string][]>();
  for (const [id, member, schema] of catalogSchemas(catalog)) {
    const tag = member.startsWith("failure ") ? member.slice("failure ".length) : undefined;
    if (tag === undefined) {
      const name = register(words(id) + upperFirst(member), schema, {});
      members.set(id, [...(members.get(id) ?? []), [member, name]]);
    } else {
      const name = register(`Failure${words(tag)}`, schema, { tag });
      failures.set(id, [...(failures.get(id) ?? []), [tag, name]]);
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
  const { title, description, targets } = catalog;
  return { definitions, schemas: [...schemas.values()], declarations, application: { title, description, targets } };
}
