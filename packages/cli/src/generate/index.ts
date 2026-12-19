import type { CatalogDocument } from "@acid-cat/spec-ts";

import { generateCapnp, parseCapnpLockfile } from "./capnp.ts";
import type { CapnpCapabilityBinding, CapnpLockedEnum, CapnpLockedEnumerant, CapnpLockedField, CapnpLockedInterface, CapnpLockedMethod, CapnpLockedStruct, CapnpLockedType, CapnpLockfile, GenerateCapnpOptions, GenerateCapnpResult } from "./capnp.ts";
import { generateEffect } from "./effect.ts";
import { generateGo } from "./go.ts";
import { GenerateError } from "./model.ts";
import type { GenerateOptions } from "./model.ts";
import { generateRust } from "./rust.ts";
import { generateTs } from "./ts.ts";

export { generateCapnp, generateEffect, generateGo, generateRust, generateTs, GenerateError, parseCapnpLockfile };
export type {
  CapnpCapabilityBinding,
  CapnpLockedEnum,
  CapnpLockedEnumerant,
  CapnpLockedField,
  CapnpLockedInterface,
  CapnpLockedMethod,
  CapnpLockedStruct,
  CapnpLockedType,
  CapnpLockfile,
  GenerateCapnpOptions,
  GenerateCapnpResult,
  GenerateOptions,
};

const generators = {
  effect: generateEffect,
  ts: generateTs,
  rust: generateRust,
  go: generateGo,
  capnp: (catalog: CatalogDocument, options?: GenerateOptions) => generateCapnp(catalog, options).schema,
};

export type GenerateCore = keyof typeof generators;

export function generate(catalog: CatalogDocument, core: GenerateCore, options?: GenerateOptions): string {
  return generators[core](catalog, options);
}
