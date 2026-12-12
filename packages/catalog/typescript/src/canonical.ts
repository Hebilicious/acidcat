/**
 * The canonical form of a catalog (spec/catalog.md#canonical-form): the one way to write a catalog as text, so that
 * every tool and every catalog library produces the same bytes for the same catalog.
 */

type JsonObject = { readonly [key: string]: unknown };

const isObject = (value: unknown): value is JsonObject => value !== null && typeof value === "object";

const CATALOG_ORDER = ["acidcat", "title", "description", "targets", "scopes", "$defs", "capabilities", "events"];
const TARGET_ORDER = ["surfaces", "description", "options"];
const CAPABILITY_ORDER = ["description", "audience", "access", "input", "output", "views", "failures", "readOnly", "destructive", "idempotent", "state", "inputPropertyAudience"];
const EVENT_ORDER = ["description", "audience", "access", "input", "payload"];

export function canonicalText(catalog: unknown): string {
  return `${write(catalog, "", CATALOG_ORDER)}\n`;
}

function memberOrder(key: string) {
  if (key === "targets") return TARGET_ORDER;
  if (key === "capabilities") return CAPABILITY_ORDER;
  if (key === "events") return EVENT_ORDER;
  return undefined;
}

function keysOf(value: JsonObject, order: readonly string[] | undefined) {
  const keys = Object.keys(value);
  if (order === undefined) return keys.sort(byCodePoint);
  const known = order.filter((key) => Object.hasOwn(value, key));
  const others = keys.filter((key) => !order.includes(key)).sort(byCodePoint);
  return [...known, ...others];
}

/** Order strings by Unicode code point, as Python, Go and Rust compare them. */
export function byCodePoint(left: string, right: string): number {
  for (let i = 0; i < left.length && i < right.length; i++) {
    const first = left.codePointAt(i) ?? 0;
    const second = right.codePointAt(i) ?? 0;
    if (first !== second) return first - second;
    if (first > 0xffff) i++;
  }
  return left.length - right.length;
}

function write(value: unknown, indent: string, order?: readonly string[], entriesOrder?: readonly string[]): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const inner = `${indent}  `;
    return `[\n${value.map((item: unknown) => inner + write(item, inner)).join(",\n")}\n${indent}]`;
  }
  if (isObject(value)) {
    const keys = keysOf(value, order);
    if (keys.length === 0) return "{}";
    const inner = `${indent}  `;
    const members = keys.map((key) => {
      const entries = order === CATALOG_ORDER ? memberOrder(key) : undefined;
      return `${inner}${JSON.stringify(key)}: ${write(value[key], inner, entriesOrder, entries)}`;
    });
    return `{\n${members.join(",\n")}\n${indent}}`;
  }
  if (typeof value === "number" && !Number.isFinite(value)) throw new TypeError("A catalog holds only finite numbers");
  return JSON.stringify(value);
}
