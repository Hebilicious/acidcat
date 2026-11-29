import { readFileSync } from "node:fs";

type JsonObject = { readonly [key: string]: unknown };

const isJsonObject = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

export const carriedCatalog = readFileSync(new URL("carried-schemas.acidcat.json", import.meta.url), "utf-8");

const catalog: unknown = JSON.parse(carriedCatalog);

export function carriedSchema(...path: readonly string[]): JsonObject {
  let schema = catalog;
  for (const key of path) schema = isJsonObject(schema) ? schema[key] : undefined;
  if (!isJsonObject(schema) || !isJsonObject(catalog)) throw new Error(`The catalog has no schema at ${path.join(".")}.`);
  return { ...schema, $defs: catalog.$defs };
}
