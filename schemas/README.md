# Schemas

These schema documents are normative, together with the prose of the [specification](../spec/README.md).

| Schema | Format | Validates or defines |
| --- | --- | --- |
| [`catalog.schema.json`](catalog.schema.json) | JSON Schema 2020-12 | A catalog, or the catalog of a target (see [Catalog](../spec/catalog.md)) |
| [`outcome.schema.json`](outcome.schema.json) | JSON Schema 2020-12 | The JSON form of an outcome (see [Invocation](../spec/invocation.md#outcomes)) |
| [`occurrence.schema.json`](occurrence.schema.json) | JSON Schema 2020-12 | The JSON form of an occurrence (see [Events](../spec/events.md#occurrences)) |
| [`acidcat.capnp`](acidcat.capnp) | Cap'n Proto | The Layer 1 wire protocol of the [Cap'n Proto surface](../spec/surfaces/capnp.md) |

The catalog schema checks a document's shape. [Conformance](../spec/conformance.md#catalog) lists the rules it cannot express, such as the rule that an audience names only declared targets.
