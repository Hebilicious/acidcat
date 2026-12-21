import { isJsonObject } from "@acid-cat/spec-ts";

/** JSON Schema 2020-12 treats `format` as an annotation by default. */
export const ANNOTATIONS: ReadonlySet<string> = new Set([
  "$comment", "$schema", "contentEncoding", "contentMediaType", "contentSchema", "default", "deprecated", "description", "examples", "format",
  "readOnly", "title", "writeOnly",
]);

const SUBSCHEMA = ["not", "if", "then", "else", "items", "contains", "additionalProperties", "propertyNames"];
const SUBSCHEMA_LISTS = ["allOf", "anyOf", "oneOf", "prefixItems"];
const SUBSCHEMA_MAPS = ["properties", "patternProperties", "dependentSchemas"];
const ASSERTIONS = [
  "$ref", "type", "enum", "const",
  "multipleOf", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum",
  "minLength", "maxLength", "pattern",
  "required", "minProperties", "maxProperties", "dependentRequired",
  "minItems", "maxItems", "uniqueItems", "minContains", "maxContains",
];

export const KEYWORDS: ReadonlySet<string> = new Set([...ASSERTIONS, ...SUBSCHEMA, ...SUBSCHEMA_LISTS, ...SUBSCHEMA_MAPS]);

export function unknownKeyword(schema: unknown): string | undefined {
  if (!isJsonObject(schema)) return undefined;
  for (const [keyword, value] of Object.entries(schema)) {
    if (ANNOTATIONS.has(keyword) || keyword.startsWith("x-")) continue;
    if (!KEYWORDS.has(keyword)) return keyword;
    const children = SUBSCHEMA.includes(keyword)
      ? [value]
      : SUBSCHEMA_LISTS.includes(keyword) && Array.isArray(value)
        ? value
        : SUBSCHEMA_MAPS.includes(keyword) && isJsonObject(value)
          ? Object.values(value)
          : [];
    const found = children.map(unknownKeyword).find((each) => each !== undefined);
    if (found !== undefined) return found;
  }
  return undefined;
}
