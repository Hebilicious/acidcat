import type { CatalogDocument } from "@acid-cat/spec-ts";

import { generateBlood, isBloodNamespace } from "./blood.ts";
import type { GenerateBloodOptions } from "./blood.ts";
import { generateCapnp, parseCapnpLockfile } from "./capnp.ts";
import type { CapnpCapabilityBinding, CapnpLockedEnum, CapnpLockedEnumerant, CapnpLockedField, CapnpLockedInterface, CapnpLockedMethod, CapnpLockedStruct, CapnpLockedType, CapnpLockfile, GenerateCapnpOptions, GenerateCapnpResult } from "./capnp.ts";
import { generateEffect } from "./effect.ts";
import { generateGo, isGoPackageName } from "./go.ts";
import type { GenerateGoOptions } from "./go.ts";
import { GenerateError } from "./model.ts";
import type { GenerateOptions } from "./model.ts";
import { generateProto, parseProtoLockfile } from "./proto.ts";
import type { GenerateProtoOptions, GenerateProtoResult, ProtoLockedEnum, ProtoLockedEnumValue, ProtoLockedField, ProtoLockedMessage, ProtoLockedType, ProtoLockfile } from "./proto.ts";
import { generateRust } from "./rust.ts";
import { generateTs } from "./ts.ts";

export { generateBlood, generateCapnp, generateEffect, generateGo, generateProto, generateRust, generateTs, GenerateError, isBloodNamespace, isGoPackageName, parseCapnpLockfile, parseProtoLockfile };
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
  GenerateBloodOptions,
  GenerateCapnpOptions,
  GenerateCapnpResult,
  GenerateGoOptions,
  GenerateOptions,
  GenerateProtoOptions,
  GenerateProtoResult,
  ProtoLockedEnum,
  ProtoLockedEnumValue,
  ProtoLockedField,
  ProtoLockedMessage,
  ProtoLockedType,
  ProtoLockfile,
};

const generators = {
  effect: generateEffect,
  ts: generateTs,
  rust: generateRust,
  go: generateGo,
  blood: generateBlood,
  capnp: (catalog: CatalogDocument, options?: GenerateOptions) => generateCapnp(catalog, options).schema,
  proto: (catalog: CatalogDocument, options?: GenerateOptions) => generateProto(catalog, options).schema,
};

export type GenerateCore = keyof typeof generators;

export function generate(catalog: CatalogDocument, core: GenerateCore, options?: GenerateOptions): string {
  return generators[core](catalog, options);
}
