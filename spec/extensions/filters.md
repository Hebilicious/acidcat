# Filters

A capability that returns a collection can take **filters** on the fields of its items. A filter keeps the items whose field has one of the values, or none of the values. The provider applies the filters in its query, so a client does not read the whole collection to find a few items.

## Convention

The input schema has a top-level property `where`. Its value is an array of filters. Each filter is an object:

| Member | Value |
| --- | --- |
| `field` | The name of a property of the item schema |
| `op` | `"="`: the item matches when its field has one of the values. `"!="`: the item matches when its field has none of the values |
| `values` | One or more values of the field |

An item matches the input when it matches each filter. With no `where`, or an empty `where`, each item matches. Two values are the same when they are equal as JSON values.

The **filterable fields** of an item schema are its properties whose schema, or the type that its `$ref` refers to, is an `enum` of strings, or has the `type` `string`, `integer`, `number` or `boolean`. If the item schema is a `$ref`, use the type that it refers to.

The schema of `where` has one **filter schema** for each filterable field, in code point order of the names of the fields. For the field `mode`, whose property schema is `{ "$ref": "#/$defs/Mode" }`:

```json
{
  "description": "Each filter keeps the items whose field has one of the values (op =), or none of the values (op !=).",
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
      }
    ]
  },
  "type": "array"
}
```

The `items` of `values` is the property schema of the field, as the item schema has it. Thus the provider validates each value against the schema of the field.

Each [catalog library](../../packages/catalog/README.md) and the Pkl module write this schema from an item schema, with the same bytes. Write the schema with them, and do not write it by hand.

## Pages

The convention goes well with the [pagination convention](pagination.md). The client gives the same `where` with each page. The cursor of a page marks a position in the items that match the filters. The [CLI surface](../surfaces/cli.md#filters) gives the same `where` to each call of a page output.

## Surfaces

Each surface serves `where` as an input property, with no change: an MCP client gives it in the arguments of a tool, and an HTTP client in the body. The [CLI surface](../surfaces/cli.md#filters) takes each filter as a value of the flag `--where`, such as `--where mode=cool,dry` or `--where fan!=auto`, and lists the filterable fields in the help of the command.
