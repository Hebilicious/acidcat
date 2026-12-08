# Filters

A capability that returns a collection can take **filters** on the fields of its items. A filter keeps the items whose field is or contains one of the values, or none of the values. The provider applies the filters in its query, so a client does not read the whole collection to find a few items.

## Convention

The input schema has a top-level property `where`. Its value is an array of filters. Each filter is an object:

| Member | Value |
| --- | --- |
| `field` | The name of a property of the item schema |
| `op` | `"="`: for a scalar field, the item matches when its field equals one of `values`; for an array field, the item matches when its field contains at least one of `values`. `"!="`: for a scalar field, the item matches when its field equals none of `values`; for an array field, the item matches when its field contains none of `values` |
| `values` | One or more values of the field (or of the items of an array field) |

An item matches the input when it matches each filter. Thus, for an array field, one filter with two values matches an item that contains either value, and two filters on the same field match an item that contains both. An absent field or an empty array matches `"!="` and does not match `"="`. With no `where`, or an empty `where`, each item matches. Two values are the same when they are equal as JSON values.

A **scalar filter schema** is a schema whose schema, or the type that its `$ref` refers to, is an `enum` of strings, or has the `type` `string`, `integer`, `number` or `boolean`. A **filterable scalar** is a scalar filter schema, or a nullable form of one. A schema, or the type that its `$ref` refers to, is a nullable filterable scalar when one of these is true:

- Its `type` is a list of two strings: `"null"` and one of `"string"`, `"integer"`, `"number"` or `"boolean"`.
- Its `enum` is a list of strings and `null`, with at least one string.
- It has `anyOf` or `oneOf` (not both) with two schemas: one whose schema, or the type that its `$ref` refers to, has `type: "null"`, and one that is a scalar filter schema.

The **filterable fields** of an item schema are its properties that are a filterable scalar, or whose schema, or the type that its `$ref` refers to, has `type: "array"` with an `items` schema that is a filterable scalar. If the item schema is a `$ref`, use the type that it refers to.

The schema of `where` has one **filter schema** for each filterable field, in code point order of the names of the fields. For the scalar field `mode`, whose property schema is `{ "$ref": "#/$defs/Mode" }`, and the array field `tags`, whose property schema is `{ "items": { "type": "string" }, "type": "array" }`:

```json
{
  "description": "Each filter keeps the items whose field is or contains one of the values (op =), or none of the values (op !=).",
  "items": {
    "anyOf": [
      {
        "properties": {
          "field": { "const": "mode" },
          "op": { "enum": ["=", "!="] },
          "values": { "items": { "$ref": "#/$defs/Mode" }, "minItems": 1, "type": "array" }
        },
        "required": ["field", "op", "values"],
        "type": "object"
      },
      {
        "properties": {
          "field": { "const": "tags" },
          "op": { "enum": ["=", "!="] },
          "values": { "items": { "type": "string" }, "minItems": 1, "type": "array" }
        },
        "required": ["field", "op", "values"],
        "type": "object"
      }
    ]
  },
  "type": "array"
}
```

For a scalar field, the `items` of `values` is the property schema of the field, as the item schema has it. For an array field, the `items` of `values` is the `items` schema of the array property (after resolving the property's `$ref`, if any). Thus the provider validates each value against the schema of the field or of its items, and a nullable field accepts `null` in `values`.

Each [catalog library](../../packages/catalog/README.md) and the Pkl module write this schema from an item schema, with the same bytes. Write the schema with them, and do not write it by hand.

## Pages

The convention goes well with the [pagination convention](pagination.md). The client gives the same `where` with each page. The cursor of a page marks a position in the items that match the filters. The [CLI surface](../surfaces/cli.md#filters) gives the same `where` to each call of a page output.

## Surfaces

Each surface serves `where` as an input property, with no change: an MCP client gives it in the arguments of a tool, and an HTTP client in the body. The [CLI surface](../surfaces/cli.md#filters) takes each filter as a value of the flag `--where`, such as `--where mode=cool,dry` or `--where fan!=auto`, and lists the filterable fields in the help of the command.
