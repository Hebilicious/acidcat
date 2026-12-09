import type { CatalogDocument } from "@acid-cat/spec-ts";

import { generateEffect } from "./effect.ts";
import { generateGo } from "./go.ts";
import { GenerateError } from "./model.ts";
import type { GenerateOptions } from "./model.ts";
import { generateRust } from "./rust.ts";
import { generateTs } from "./ts.ts";

export { generateEffect, generateGo, generateRust, generateTs, GenerateError };
export type { GenerateOptions };

const generators = { effect: generateEffect, ts: generateTs, rust: generateRust, go: generateGo };

export type GenerateCore = keyof typeof generators;

export function generate(catalog: CatalogDocument, core: GenerateCore, options?: GenerateOptions): string {
  return generators[core](catalog, options);
}
