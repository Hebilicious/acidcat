# @acid-cat/catalog

The AcidCat catalog library for TypeScript, published on npm as `@acid-cat/catalog`. Build a catalog in code and write it in [canonical form](../../../spec/catalog.md#canonical-form). Use it at build time to write `acidcat.catalog.json`.

## Output views

Use `views: { power: { select: "/power", contentMediaType: "application/json" } }` on a capability whose output has a `power` property. Put the ordered names in `options.cli.preferredViews` for the capability id to select a view by default. Run `acid-cat check` to check the [paths and media types](../../../spec/catalog.md#output-views).

## Access

Pass `scopes` in the catalog options. The `Access` type describes each expression. See [Access](../../../spec/catalog.md#access) for the expression rules.

## Install

```sh
pnpm add -D @acid-cat/catalog
```

## Example

```ts
import { writeFile } from "node:fs/promises";

import { Catalog } from "@acid-cat/catalog";

const catalog = new Catalog({ title: "Neighbourhood lending library" });
catalog.target("desk", { surfaces: ["cli"] });
const notFound = catalog.type("NotFound", { type: "object" });
catalog.capability("library.loan.return", {
  description: "Take a book back from a member.",
  audience: ["desk"],
  input: { type: "object", required: ["loan"], properties: { loan: { type: "string" } } },
  failures: { NotFound: notFound },
});
const book = catalog.type("Book", { type: "object", properties: { isbn: { type: "string" } } });
catalog.event("library.book.returned", {
  description: "A member returned a book. The occurrence gives the book.",
  audience: ["desk"],
  input: { type: "object", properties: {} },
  payload: book,
});

await writeFile("acidcat.catalog.json", catalog.render());
```

The full example, a lending library, is [`examples/library.ts`](examples/library.ts).

## Standard JSON Schema

You can mix plain JSON Schema with schemas that implement `StandardJSONSchemaV1`. For example, install Zod 4 in your project and pass its schemas directly.

```ts
import { Catalog } from "@acid-cat/catalog";
import { z } from "zod";

const catalog = new Catalog();
const book = z.object({
  title: z.string(),
  shelf: z.string().nullable().meta({ description: "Shelf code" }),
  copies: z.number().default(1),
});
catalog.type("Book", book);
catalog.capability("library.book.add", {
  description: "Add a book.",
  input: book,
  output: book,
});
catalog.event("library.book.added", {
  description: "The library added a book.",
  payload: book,
});
```

The library requests JSON Schema 2020-12 from `~standard.jsonSchema`. It calls `input()` for capability and event inputs. It calls `output()` for shared types, outputs, failures, state, payloads and the item in `where(book)`.

Declare shared types before use. The output and payload above refer to `#/$defs/Book`. The input can omit `copies`, so it keeps its own schema. The library also replaces matching nested schemas with references and moves definitions from the converter to the catalog's `$defs`.

## API

- `event()` declares an [event](../../../spec/events.md). Clients subscribe to it and get its payload in each occurrence. A payload is an object, or a reference to a type that is an object.
- `readOnly`, `destructive` and `idempotent` are a capability's [hints](../../../spec/catalog.md#capabilities) for clients. A hint you leave out is not in the catalog.
- `where(item)` writes the schema of the input property `where` from an item schema, as [filters](../../../spec/extensions/filters.md) tells: one filter schema for each filterable field. The item schema, and each of its properties, can reference a type that you declared before. It throws when the item schema has no filterable field.
- `validate()` lists the rules that the catalog breaks. `render()` refuses to render a catalog that breaks any rule.

## Tests

Run `moon run catalog-typescript:test`. The tests compare the library's output, byte for byte, with these files:

| File | Contents |
| --- | --- |
| [`examples/acidcatgen/library.acidcat.json`](examples/acidcatgen/library.acidcat.json) | The lending-library catalog |
| [`../testdata/acidcatgen/canonical.acidcat.json`](../testdata/acidcatgen/canonical.acidcat.json) | The canonical form of [`../testdata/canonical.json`](../testdata/canonical.json): values that languages write differently by default |
| [`../testdata/acidcatgen/hints.acidcat.json`](../testdata/acidcatgen/hints.acidcat.json) | Each hint of a capability, in canonical order |
| [`../testdata/acidcatgen/where.acidcat.json`](../testdata/acidcatgen/where.acidcat.json) | The [filters](../../../spec/extensions/filters.md) of an item schema: each kind of filterable field (scalar, nullable scalar and array), a reference to a type, and six fields that are not filterable |

The air-conditioner example writes its catalog with this library in [`examples/aircon/catalog/typescript.ts`](../../../examples/aircon/catalog/typescript.ts), and its test compares the output with the Pkl catalog. The root `moon run check` checks that each committed catalog file is in canonical form.

Use `inputPropertyAudience: { strict: ["cli"] }` on a capability to let only the `cli` target supply the optional property `strict`. See [Input property audience](../../../spec/catalog.md#input-property-audience).
