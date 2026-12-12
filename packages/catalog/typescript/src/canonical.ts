/**
 * The canonical form of a catalog (spec/catalog.md#canonical-form): the one way to write a catalog as text, so that
 * every tool and every catalog library produces the same bytes for the same catalog.
 */

type JsonObject = { readonly [key: string]: unknown };

const isObject = (value: unknown): value is JsonObject => value !== null && typeof value === "object";

const CATALOG_ORDER = ["acidcat", "title", "description", "targets", "scopes", "$defs", "capabilities", "events"];
const TARGET_ORDER = ["surfaces", "description", "options"];
const CAPABILITY_ORDER = ["description", "audience", "access", "input", "output", "views", "failures", "readOnly", "destructive", "idempotent", "state"];
const EVENT_ORDER = ["description", "audience", "access", "input", "payload"];

export function canonicalText(catalog: unknown): string {
  return `${write(canonicalCatalog(catalog), "")}\n`;
}

/**
 * Put a catalog's members in canonical order. Each object becomes a `Map`, not a plain object, because a plain object
 * puts integer-like keys such as "9" and "10" first, in numeric order, whatever order they were added in.
 */
function canonicalCatalog(catalog: unknown): unknown {
  return ordered(catalog, CATALOG_ORDER, (key, value) => {
    if (key === "targets") return byKey(value, (target) => ordered(target, TARGET_ORDER, sortedMember));
    if (key === "$defs") return byKey(value, sorted);
    if (key === "capabilities") {
      return byKey(value, (capability) =>
        ordered(capability, CAPABILITY_ORDER, (member, inner) => (member === "failures" ? byKey(inner, sorted) : sortedMember(member, inner))),
      );
    }
    if (key === "events") return byKey(value, (event) => ordered(event, EVENT_ORDER, sortedMember));
    return sortedMember(key, value);
  });
}

function ordered(value: unknown, order: readonly string[], each: (key: string, value: unknown) => unknown): unknown {
  if (!isObject(value) || Array.isArray(value)) return sorted(value);
  const known = order.filter((key) => Object.hasOwn(value, key));
  const others = Object.keys(value)
    .filter((key) => !order.includes(key))
    .sort(byCodePoint);
  return new Map([...known, ...others].map((key) => [key, each(key, value[key])]));
}

function byKey(value: unknown, each: (inner: unknown) => unknown): unknown {
  if (!isObject(value) || Array.isArray(value)) return sorted(value);
  return new Map(
    Object.keys(value)
      .sort(byCodePoint)
      .map((key) => [key, each(value[key])]),
  );
}

function sortedMember(_key: string, value: unknown): unknown {
  return sorted(value);
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item: unknown) => sorted(item));
  if (isObject(value)) return byKey(value, sorted);
  return value;
}

/** Order strings by Unicode code point, as Python, Go and Rust compare them. */
export function byCodePoint(left: string, right: string): number {
  const a = Array.from(left, (character) => character.codePointAt(0));
  const b = Array.from(right, (character) => character.codePointAt(0));
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const [first, second] = [a[i], b[i]];
    if (first !== undefined && second !== undefined && first !== second) return first - second;
  }
  return a.length - b.length;
}

function write(value: unknown, indent: string): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const inner = `${indent}  `;
    return `[\n${value.map((item: unknown) => inner + write(item, inner)).join(",\n")}\n${indent}]`;
  }
  if (value instanceof Map) {
    const entries: [unknown, unknown][] = [...value];
    if (entries.length === 0) return "{}";
    const inner = `${indent}  `;
    const members = entries.map(([key, member]) => `${inner}${JSON.stringify(key)}: ${write(member, inner)}`);
    return `{\n${members.join(",\n")}\n${indent}}`;
  }
  if (isObject(value)) return write(sorted(value), indent);
  if (typeof value === "number" && !Number.isFinite(value)) throw new TypeError("A catalog holds only finite numbers");
  return JSON.stringify(value);
}
