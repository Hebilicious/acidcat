import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

import { Message } from "capnp-es";
import { CodeGeneratorRequest } from "capnp-es/capnp/schema";

import { jsonTypes } from "./capnp.ts";
import type { GenerateCapnpResult } from "./capnp.ts";
import { GenerateError } from "./model.ts";

export function codecBindings(
  file: string,
  { declarations, capabilities, targets, messagesOnly, lockfile }: GenerateCapnpResult,
): string {
  const compiled = execFileSync("capnp", ["compile", "-o-", resolve(file)], { maxBuffer: 64 * 1024 * 1024 });
  const request = new Message(compiled, false).getRoot(CodeGeneratorRequest);
  const nodes = new Map(Array.from(request.nodes, (node) => [node.displayName.slice(node.displayNamePrefixLength), node]));
  const services = new Map<string, unknown>();
  const types = new Map<string, unknown>();
  const enums = new Map<string, string[]>();
  const all: GenerateCapnpResult["declarations"] = [...jsonTypes, ...declarations];
  for (const decl of all) {
    const node = nodes.get(decl.name);
    const locked = lockfile.types[decl.name];
    if (!node) throw new GenerateError(`Missing compiled type ${decl.name}`);
    if (decl.kind === "interface" && locked?.kind === "interface") {
      if (decl.target === undefined) continue;
      const methods = decl.methods.map(({ name, binding }) => {
        const method = locked.methods[name];
        if (!binding || !method) throw new GenerateError(`Missing method ${name}`);
        return { name, ...binding, ordinal: method.ordinal, iface: binding.iface && lockfile.types[binding.iface]?.id };
      });
      services.set(decl.target, { id: locked.id, methods });
    } else if (decl.kind === "enum") {
      const values = new Map(decl.enumerants.map((name, index) => [name, decl.values[index]]));
      enums.set(decl.name, Array.from(node.enum.enumerants, (item) => values.get(item.name) ?? ""));
    } else if (decl.kind === "struct" || decl.kind === "union") {
      const layout = node.struct;
      const slots = new Map(Array.from(layout.fields, (field) => [field.name, field]));
      const flags = new Set(decl.fields.map((field) => field.presence));
      const fields = decl.fields.filter((field) => !flags.has(field.name)).map((field) => {
        const slot = slots.get(field.name);
        if (!slot) throw new GenerateError(`Missing slot ${decl.name}.${field.name}`);
        return {
          ...field, key: field.key ?? field.name, offset: slot.slot.offset,
          arm: decl.kind === "union" ? slot.discriminantValue : undefined,
          presence: field.presence === undefined ? undefined : slots.get(field.presence)?.slot.offset,
        };
      });
      types.set(decl.name, {
        words: layout.dataWordCount, pointers: layout.pointerCount, mode: decl.mode,
        tag: decl.kind === "union" ? layout.discriminantOffset : undefined, fields,
      });
    }
  }
  if (messagesOnly) {
    const byTarget = Object.fromEntries(
      targets.map((targetName) => [
        targetName,
        capabilities
          .filter((cap) => cap.audience.includes(targetName))
          .map(({ id, input, result }) => ({ id, ...(input === undefined ? {} : { input }), result })),
      ]),
    );
    return JSON.stringify({
      capabilities: byTarget,
      types: Object.fromEntries(types),
      enums: Object.fromEntries(enums),
    }, null, 2) + "\n";
  }
  const handle = nodes.get("AcidCatSubscriptionHandle");
  if (!handle) throw new GenerateError("Bindings require the embedded protocol types.");
  return JSON.stringify({
    services: Object.fromEntries(services), handle: `0x${handle.id.toString(16)}`,
    types: Object.fromEntries(types), enums: Object.fromEntries(enums),
  }, null, 2) + "\n";
}
