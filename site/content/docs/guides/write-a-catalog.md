---
title: Write a catalog
description: Write the catalog from a source in any supported language, and let the tool write the canonical JSON.
sidebar:
  order: 21
---

The canonical `*.acidcat.json` file is AcidCat's emitted intermediate representation (IR) and build-time contract. Always author a catalog in an expressive **source** (Pkl, TypeScript, Go, Rust, Python, Blood, or a core's code) so types stay DRY, reusable and statically checked, then emit `acidcatgen/*.acidcat.json`. Avoid authoring or editing `*.acidcat.json` directly in JSON unless unavoidable.

## Choose a source

| Situation | Source | What writes the JSON |
| --- | --- | --- |
| One application with one core | The code of the application | The core: `renderCatalog(app, { toJsonSchema })` in core-ts, `App.render(app)` in core-effect, `app.render_catalog()` in core-rust, `app.RenderCatalog()` in core-go, `app.render_catalog()` in core-blood |
| A catalog that several implementations share | A Pkl module, or a program with a catalog library | `pkl eval`, then `acid-cat format write`; or the program |

When no code writes the catalog, use Pkl. Pkl checks the catalog rules while you write.

When several implementations share a catalog file, one owner writes the file, and each other program generates its declarations from the file at build time with [`acid-cat generate`](/docs/reference/cli/#generate), for core-effect, core-ts, core-rust, core-go or core-blood. Each generated declaration carries the schemas of the file, and the core writes these schemas unchanged, so the catalog of each program equals the file byte for byte. No program reads the file when it runs.

## The same steps in every language

Each catalog library gives the same steps. Every library writes the catalog in [canonical form](/spec/catalog/#canonical-form), so the same catalog gives the same bytes in every language.

<CatalogSteps />

A schema is a plain JSON Schema object in every language. Declaring a shared type returns the schema that refers to it, so a reference always points at a type that exists.

## A first catalog

Install the catalog library of your language:

<EcosystemInstall of="catalog-languages" />

Each example declares one target, one shared type, one capability and one event, then writes the catalog.

<EcosystemTabs of="catalog-languages">
<TabItem for="typescript">

```ts title="library.ts"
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

`render()` refuses to render a catalog that breaks a rule. `validate()` lists the rules that the catalog breaks.

</TabItem>
<TabItem for="python">

```python title="weather.py"
from pathlib import Path
from acid_cat_catalog import Catalog

catalog = Catalog(title="Hilltop weather station")
catalog.target("logger", surfaces=["http"])
fault = catalog.type("SensorFault", {"type": "object"})
catalog.capability(
    "weather.sensor.calibrate",
    description="Correct one sensor by a fixed offset.",
    audience=["logger"],
    input={"type": "object", "required": ["offset"], "properties": {"offset": {"type": "number"}}},
    failures={"SensorFault": fault},
)
catalog.event(
    "weather.alert.raised",
    description="A reading passed a limit. The occurrence gives the reading.",
    audience=["logger"],
    input={"type": "object", "properties": {}},
    payload={"type": "object", "properties": {"celsius": {"type": "number"}}},
)

Path("acidcat.catalog.json").write_text(catalog.render())
```

`render()` raises `CatalogError` for a catalog that breaks a rule. The hints are `read_only`, `destructive` and `idempotent`.

</TabItem>
<TabItem for="go">

The Go package is named `catalog`. Import it with `import "github.com/Hebilicious/acidcat/packages/catalog/go"`. This excerpt is the body of a function:

```go title="garage.go"
c := catalog.New("Garage door", "")
c.Target("phone", catalog.Target{Surfaces: []string{"typescript"}})
obstructed := c.Type("Obstructed", catalog.Schema{"type": "object"})
c.Capability("garage.door.open", catalog.Capability{
	Description: "Open the door.",
	Audience:    []string{"phone"},
	Input:       catalog.Schema{"type": "object", "properties": catalog.Schema{"light": catalog.Schema{"type": "boolean"}}},
	Failures:    map[string]catalog.Schema{"Obstructed": obstructed},
})
c.Event("garage.door.moved", catalog.Event{
	Description: "The door started or stopped. The occurrence gives the position of the door.",
	Audience:    []string{"phone"},
	Input:       catalog.Schema{"type": "object", "properties": catalog.Schema{}},
	Payload:     catalog.Schema{"type": "object", "properties": catalog.Schema{"position": catalog.Schema{"type": "string"}}},
})

text, err := c.Render()
```

`Destructive` and `Idempotent` are `*bool`: write `new(true)` or `new(false)`, or leave them nil. The full example is [`examples/garage/garage.go`](https://github.com/Hebilicious/acidcat/blob/main/packages/catalog/go/examples/garage/garage.go).

</TabItem>
<TabItem for="rust">

Write schemas with `serde_json::json!`. Use the library at build time, for example in `build.rs`. This excerpt is the body of a function that returns a `Result`:

```rust title="player.rs"
use acid_cat_catalog::{Capability, Catalog, Event, Target};
use serde_json::json;

let mut catalog = Catalog::new(Some("Music player"), None);
catalog.target("remote", Target { surfaces: vec!["cli".into()], ..Target::default() });
let unknown = catalog.r#type("UnknownTrack", json!({ "type": "object" }));
catalog.capability("player.track.play", Capability {
    description: "Play a track now.".into(),
    audience: vec!["remote".into()],
    input: Some(json!({ "type": "object", "required": ["id"], "properties": { "id": { "type": "string" } } })),
    failures: vec![("UnknownTrack".into(), unknown)],
    ..Capability::default()
});
catalog.event("player.track.started", Event {
    description: "The speaker started to play a track. The occurrence gives the track.".into(),
    audience: vec!["remote".into()],
    input: Some(json!({ "type": "object", "properties": {} })),
    payload: Some(json!({ "type": "object", "properties": { "id": { "type": "string" } } })),
});

std::fs::write("acidcat.catalog.json", catalog.render().expect("the catalog conforms"))?;
```

`destructive` and `idempotent` are `Option<bool>`. The full example is [`examples/player.rs`](https://github.com/Hebilicious/acidcat/blob/main/packages/catalog/rust/examples/player.rs).

</TabItem>
<TabItem for="blood">

Use `acidcat.catalog` with only the Blood standard library. This excerpt builds an observatory catalog:

```blood title="observatory.blood"
namespace app

pub fn build_catalog() -> acidcat.catalog.Catalog {
    let c = acidcat.catalog.Catalog.new(.Some("Observatory"), .None)
    c.target("dome", acidcat.catalog.Target { surfaces: ["cli"] })
    let clouded = c.def_type("Clouded", acidcat.catalog.json_object([
        ("type", acidcat.catalog.json_str("object")),
    ]))
    c.capability("observatory.dome.open", acidcat.catalog.Capability {
        description: "Open the dome shutter.",
        audience: ["dome"],
        failures: acidcat.catalog.schema_map([("Clouded", clouded)]),
    })
    c.event("observatory.dome.moved", acidcat.catalog.Event {
        description: "The dome shutter moved.",
        audience: ["dome"],
        input: .Some(acidcat.catalog.json_object([
            ("type", acidcat.catalog.json_str("object")),
            ("properties", acidcat.catalog.json_object([])),
        ])),
        payload: .Some(acidcat.catalog.json_object([
            ("type", acidcat.catalog.json_str("object")),
            ("properties", acidcat.catalog.json_object([
                ("open", acidcat.catalog.json_object([("type", acidcat.catalog.json_str("boolean"))])),
            ])),
        ])),
    })
    c
}
```

`destructive` and `idempotent` are `Option<bool>`. The full example is [`examples/observatory.blood`](https://github.com/Hebilicious/acidcat/blob/main/packages/catalog/blood/examples/observatory.blood).

</TabItem>
<TabItem for="pkl">

The first line amends the published package. Replace `<version>` with the version of a release of `acid-cat-catalog`, as the install step shows.

```pkl title="greenhouse.pkl"
amends "package://pkg.pkl-lang.org/github.com/Hebilicious/acidcat/acid-cat-catalog@<version>#/Catalog.pkl"

targets {
  ["panel"] { surfaces { "typescript" } }
}

capabilities {
  ["greenhouse.vents.set"] {
    description = "Open the roof vents to a percentage."
    audience { "panel" }
  }
}

events {
  ["greenhouse.tank.low"] {
    description = "The rain-water tank fell below a level. The occurrence gives the litres that are left."
    audience { "panel" }
    payload {
      type = "object"
      properties { litres { type = "number" } }
    }
  }
}
```

Pkl writes JSON in its own key order. Render the module, then put it in canonical form:

```sh
pkl eval greenhouse.pkl --output-path greenhouse.acidcat.json
acid-cat format write greenhouse.acidcat.json
```

</TabItem>
</EcosystemTabs>

## Standard JSON Schema in TypeScript

With `@acid-cat/catalog`, you can pass a schema that implements `StandardJSONSchemaV1` wherever you declare a schema. You can also use plain JSON Schema in the same catalog.

For example, with Zod 4, register a shared type before you use it.

```ts
import { Catalog } from "@acid-cat/catalog";
import { z } from "zod";

const catalog = new Catalog();
const book = z.object({ title: z.string(), copies: z.number().default(1) });
catalog.type("Book", book);
catalog.capability("library.book.add", {
  description: "Add a book.",
  input: book,
  output: book,
});
```

Capability and event inputs use the input schema. The caller can omit `copies`. Shared types, outputs, failures, state, event payloads and items in `where()` use the output schema. The output requires `copies` and refers to `#/$defs/Book`. The library moves nested definitions to the catalog's `$defs`.

## Filters

A capability that returns a collection can take [filters](/spec/extensions/filters/) on the fields of its items, in the input property `where`. Each catalog library writes the schema of `where` from the item schema, with the same bytes in every language: the step "Write the filters of an item schema" in the table above. Do not write it by hand.

The item schema can be a reference to a type, such as `module.ref("Reading")`. The schema has one filter schema for each filterable field: a property that is an `enum` of strings, a `string`, an `integer`, a `number`, a `boolean`, a nullable form of one of them (such as `type: ["string", "null"]` or `anyOf` / `oneOf` with `{ "type": "null" }`), or an `array` whose `items` are one of them. A library fails when the item schema has no filterable field. In Pkl:

```pkl
input {
  properties {
    limit { type = "integer"; minimum = 1; maximum = 10 }
    cursor { type = "string" }
    where = module.where(module.ref("Reading"))
  }
}
```

The command line then reads `--where mode=cool --where fan!=auto`, and each other surface takes `where` as JSON.

## One catalog in every language

The air conditioner writes one catalog in each supported language, and its test checks that each language gives the same bytes. Here is the capability `aircon.power.set` in each source, with the helper `setting` that it calls, and the JSON that each source writes. Each source first declares the shared type `Offline` and the list of targets `everywhere`.

<CatalogExample capability="aircon.power.set" />

The sources are in [`examples/aircon/catalog`](/examples/catalog/).

## Output views

Give a capability a `views` map to select parts of its result. Use a JSON Pointer such as `/power` for a property or the empty string for the complete value. Set `contentMediaType` to `application/json` or a text media type for a string. See the [formatter example](/docs/concepts/surfaces/#output-views).

Before you add `views`, check for top-level inputs named `view` or `json`. The CLI reserves `--view` and `--json` for output selection on that capability, even without a preferred view. `acid-cat check` accepts these input names. Choose different names if you need input flags, or [pass the inputs as JSON with `callCapability`](/spec/surfaces/cli/#output-views).

## Check the result

Run `acid-cat check` on the JSON after each change:

```sh
acid-cat check --strict aircon.acidcat.json
```

The catalog libraries check the rules that need no schema validator. `acid-cat check` does the full check, and `--strict` also fails on warnings, such as a file that is not in canonical form.

::: tip
Put AcidCat-generated files in an `acidcatgen/` directory (`*.acidcat.json` emitted from a source, generated core bindings, Cap'n Proto or Protobuf schemas and lockfiles) and add `**/acidcatgen/** linguist-generated=true` to `.gitattributes` so diffs separate generated files from hand-written source. Commit the source and the generated JSON together, change only the source, and check in the build that the JSON matches the source.
:::

## Avoid hand-written JSON

Avoid authoring or editing `*.acidcat.json` directly in JSON unless unavoidable, for example negative JSON test inputs for `acid-cat check` or an environment with none of the catalog source tools. A JSON document is still a catalog when it conforms; if you must write JSON directly, run `acid-cat check --strict` and `acid-cat format write` after each change.

## Read more

- [Catalog](/docs/concepts/catalog/) and [Capabilities](/docs/concepts/capabilities/)
- [Catalog](/spec/catalog/) in the specification
- [Packages](/packages/), with the registry name of each catalog library
- [The catalog in each language](/examples/catalog/), in a code explorer
