import type { JsonObject } from "@acid-cat/spec-ts";

import type { Declaration, Declarations } from "./model.ts";

/** A `__proto__` key in an object literal sets the prototype. */
export function literal(value: unknown, indent?: number): string {
  return JSON.stringify(value, null, indent).replace(/"__proto__":/gu, '["__proto__"]:');
}

export const definitionsBlock = ({ definitions }: Declarations): string | undefined =>
  Object.keys(definitions).length === 0 ? undefined : `export const $defs = ${literal(definitions, 2)} as const;`;

export function carried({ definitions }: Declarations, schema: JsonObject): string {
  if (Object.keys(definitions).length === 0) return literal(schema);
  return `{ ${literal(schema).slice(1, -1)}${Object.keys(schema).length > 0 ? ", " : ""}$defs }`;
}

export function declarationBlock({ id, name, metadata, members, failures }: Declaration, failuresOf: (failures: Declaration["failures"]) => string): string {
  const fields = [`  id: ${literal(id)},`];
  for (const [key, value] of Object.entries(metadata)) fields.push(`  ${literal(key)}: ${literal(value)},`);
  for (const [member, schema] of members) fields.push(`  ${member}: ${member === "state" ? `{ schema: ${schema} }` : schema},`);
  if (failures.length > 0) fields.push(`  failures: ${failuresOf(failures)},`);
  return `export const ${name} = {\n${fields.join("\n")}\n} as const;`;
}

export function declarationsBlock({ declarations }: Declarations): string {
  const names = (member: Declaration["member"]) => declarations.filter((each) => each.member === member).map(({ name }) => name);
  const events = names("event");
  const members = [`  capabilities: [${names("capability").join(", ")}],`, ...(events.length === 0 ? [] : [`  events: [${events.join(", ")}],`])];
  return `export const declarations = {\n${members.join("\n")}\n} as const;`;
}

export const applicationBlock = ({ application }: Declarations): string => `export const application = ${literal(application, 2)} as const;`;

export const sourceOf = (imports: readonly string[], blocks: readonly (string | undefined)[]): string =>
  [...(imports.length > 0 ? [imports.join("\n")] : []), ...blocks.filter((block) => block !== undefined)].join("\n\n") + "\n";
