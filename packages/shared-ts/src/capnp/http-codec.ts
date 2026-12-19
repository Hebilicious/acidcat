import { Message, Pointer, PointerType, utils } from "capnp-es";
import { callFailure, isCallFailure, isJsonObject } from "@acid-cat/spec-ts";

import type { HttpCapnpCodec } from "../http-capnp.ts";
import {
  initStructAtPtr,
  readCallFailure,
  readRootStruct,
  SIZE,
  writeCallFailure,
} from "./acidcat-schema.ts";
import {
  layoutSize,
  readOutcomeStruct,
  readStruct,
  resolveCapabilityEntries,
  writeOutcomeStruct,
  writeStruct,
} from "./bindings.ts";
import type { CapnpBindings, CapnpCapabilityEntry } from "./bindings.ts";
import { decodeCapnpMessage, encodeCapnpFrame, resolveCapnpLimits } from "./framing.ts";
import type { CapnpLimits, ResolvedCapnpLimits } from "./framing.ts";

export interface HttpCapnpCodecOptions {
  readonly target?: string | undefined;
  readonly limits?: CapnpLimits | undefined;
}

function buildCodecForTarget(
  bindings: CapnpBindings,
  target: string,
  limits: ResolvedCapnpLimits,
): HttpCapnpCodec {
  const entries = resolveCapabilityEntries(bindings, target);
  const byId = new Map<string, CapnpCapabilityEntry>(entries.map((entry) => [entry.id, entry]));

  const inputLayoutOf = (entry: CapnpCapabilityEntry) => {
    if (entry.input === undefined) return undefined;
    return bindings.types[entry.input] ?? bindings.types.AcidCatJsonValue;
  };

  const outcomeLayoutOf = (entry: CapnpCapabilityEntry) => {
    const layout = bindings.types[entry.result];
    if (layout === undefined) throw new TypeError(`Missing outcome layout ${entry.result}.`);
    return layout;
  };

  return {
    maxMessageBytes: limits.maxMessageBytes,
    hasCapability: (id) => byId.has(id),

    decodeInput(id, bytes) {
      const entry = byId.get(id);
      if (entry === undefined) return { ok: false, reason: "Unknown capability binding." };
      if (bytes.byteLength === 0) return { ok: true, value: {} };
      try {
        const message = decodeCapnpMessage(bytes, limits);
        const rootPtr = new Pointer(message.getSegment(0), 0, limits.nestingLimit);
        utils.validate(PointerType.STRUCT, rootPtr);
        if (entry.input === undefined) {
          const structSize = utils.getTargetStructSize(rootPtr);
          if (structSize.dataByteLength !== 0 || structSize.pointerLength !== 0) {
            return { ok: false, reason: "Expected empty input." };
          }
          return { ok: true, value: {} };
        }
        const layout = inputLayoutOf(entry);
        if (layout === undefined) return { ok: false, reason: "Missing input layout." };
        const value = readStruct(bindings, readRootStruct(rootPtr), layout);
        return { ok: true, value };
      } catch {
        return { ok: false, reason: "Malformed Cap'n Proto input." };
      }
    },

    encodeInput(id, input) {
      const entry = byId.get(id);
      if (entry === undefined) throw new TypeError(`No Cap'n Proto binding for capability ${id}.`);
      const message = new Message();
      const rootPtr = new Pointer(message.getSegment(0), 0);
      if (entry.input === undefined) {
        if (!isJsonObject(input) || Object.keys(input).length > 0) {
          throw new TypeError("Expected empty input.");
        }
        initStructAtPtr(rootPtr, SIZE.Empty);
        return encodeCapnpFrame(message);
      }
      const layout = inputLayoutOf(entry);
      if (layout === undefined) throw new TypeError(`Missing input layout for capability ${id}.`);
      const root = initStructAtPtr(rootPtr, layoutSize(layout));
      writeStruct(bindings, root, layout, input);
      return encodeCapnpFrame(message);
    },

    encodeOutcome(id, outcome) {
      const entry = byId.get(id);
      if (entry === undefined) throw new TypeError(`No Cap'n Proto binding for capability ${id}.`);
      const layout = outcomeLayoutOf(entry);
      const message = new Message();
      const root = initStructAtPtr(new Pointer(message.getSegment(0), 0), layoutSize(layout));
      writeOutcomeStruct(bindings, layout, root, outcome);
      const negative = !isCallFailure(outcome) && outcome.ok && outcome.verdict === "negative";
      return { body: encodeCapnpFrame(message), negative };
    },

    decodeOutcome(id, bytes, negative) {
      const entry = byId.get(id);
      if (entry === undefined) return callFailure("internal", "Unknown capability binding.");
      try {
        const layout = outcomeLayoutOf(entry);
        const message = decodeCapnpMessage(bytes, limits);
        const rootPtr = new Pointer(message.getSegment(0), 0, limits.nestingLimit);
        utils.validate(PointerType.STRUCT, rootPtr);
        const outcome = readOutcomeStruct(bindings, layout, readRootStruct(rootPtr));
        if (!isCallFailure(outcome) && outcome.ok && negative) {
          return { ok: true, value: outcome.value, verdict: "negative" };
        }
        return outcome;
      } catch {
        return callFailure("internal", "The server gave an invalid Cap'n Proto outcome.");
      }
    },

    encodeCallFailure(failure) {
      const message = new Message();
      const root = initStructAtPtr(new Pointer(message.getSegment(0), 0), SIZE.CallFailure);
      writeCallFailure(root, failure);
      return encodeCapnpFrame(message);
    },

    decodeCallFailure(bytes) {
      try {
        const message = decodeCapnpMessage(bytes, limits);
        const rootPtr = new Pointer(message.getSegment(0), 0, limits.nestingLimit);
        utils.validate(PointerType.STRUCT, rootPtr);
        return readCallFailure(readRootStruct(rootPtr));
      } catch {
        return undefined;
      }
    },
  };
}

export function createHttpCapnpCodec(bindings: CapnpBindings, options?: HttpCapnpCodecOptions): HttpCapnpCodec {
  return buildCodecForTarget(bindings, options?.target ?? "api", resolveCapnpLimits(options?.limits));
}
