import { readFileSync } from "node:fs";

import { isJsonObject } from "../packages/spec-ts/src/index.ts";
import type { JsonObject } from "../packages/spec-ts/src/index.ts";

export const carriedCatalog = readFileSync(new URL("acidcatgen/carried-schemas.acidcat.json", import.meta.url), "utf-8");

const catalog: unknown = JSON.parse(carriedCatalog);

export function carriedSchema(...path: readonly string[]): JsonObject {
  let schema = catalog;
  for (const key of path) schema = isJsonObject(schema) ? schema[key] : undefined;
  if (!isJsonObject(schema) || !isJsonObject(catalog)) throw new Error(`The catalog has no schema at ${path.join(".")}.`);
  return { ...schema, $defs: catalog.$defs };
}
