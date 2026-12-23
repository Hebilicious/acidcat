# acidcat.catalog

The AcidCat catalog library for Blood. Build a catalog in code and write it in [canonical form](../../../spec/catalog.md#canonical-form). The library uses only the Blood standard library. Use it at build time to write `acidcat.catalog.json`.

## Access

Call `scope` or `scopes` on the catalog and set `access` on each declaration. See [Access](../../../spec/catalog.md#access) for the expression rules.

## Install

Add the package to `package.blood` from Git:

```blood
Package {
    name: "app"
    deps: [
        Dep {
            name: "acidcat.catalog"
            source: .Git {
                url: "https://github.com/Hebilicious/acidcat.git"
                tag: "packages/catalog/blood/v0.1.0"
                path: "packages/catalog/blood"
            }
        }
    ]
}
```

## Example

```blood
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

The full example, an observatory, is [`examples/observatory.blood`](examples/observatory.blood).

## API

- `Catalog.new(title, description)` creates a catalog.
- `target(name, target)` declares a target with `surfaces`, optional `description`, and optional `options`.
- `scope(name)` and `scopes(names)` declare catalog scopes; `Access` (`Public`, `Scope`, `All`, `Any`) represents capability and event access expressions.
- `def_type(name, schema)` declares a shared type and returns `{"$ref": "#/$defs/<name>"}`. `type_ref(name)` constructs a reference to a type by name.
- `where_schema(item)` writes the schema of the input property `where` from an item schema, as [filters](../../../spec/extensions/filters.md) specifies.
- `capability(id, capability)` declares a capability with `description`, `audience`, `access`, `input`, `output`, `views`, `failures`, `read_only`, `destructive`, `idempotent`, `state`, and `input_property_audience`.
- `event(id, event)` declares an [event](../../../spec/events.md) with `description`, `audience`, `access`, `input`, and `payload`.
- `validate()` returns the list of catalog rules broken by the catalog. `render()` returns canonical JSON text or fails with `CatalogError`.
- `canonical_text(value)` writes any `std.json.Value` catalog in canonical form. `canonical_json(value)` writes any `std.json.Value` as [canonical JSON](../../../spec/surfaces/mcp.md#canonical-json).

## Tests

Run `moon run catalog-blood:test`. The tests compare the library's output, byte for byte, with these files:

| File | Contents |
| --- | --- |
| [`examples/acidcatgen/observatory.acidcat.json`](examples/acidcatgen/observatory.acidcat.json) | The observatory catalog |
| [`../testdata/acidcatgen/canonical.acidcat.json`](../testdata/acidcatgen/canonical.acidcat.json) | The canonical form of [`../testdata/canonical.json`](../testdata/canonical.json): values that languages write differently by default |
| [`../testdata/acidcatgen/hints.acidcat.json`](../testdata/acidcatgen/hints.acidcat.json) | Each hint of a capability, in canonical order |
| [`../testdata/acidcatgen/where.acidcat.json`](../testdata/acidcatgen/where.acidcat.json) | The [filters](../../../spec/extensions/filters.md) of an item schema: each kind of filterable field (scalar, nullable scalar and array), a reference to a type, and six fields that are not filterable |
| [`../testdata/acidcatgen/flagsets.acidcat.json`](../testdata/acidcatgen/flagsets.acidcat.json) | `options.cli.flagSets` in canonical form |

The air-conditioner example writes its catalog with this library in [`examples/aircon/catalog/blood`](../../../examples/aircon/catalog/blood), and its test compares the output with the Pkl catalog. The root `moon run check` checks that each committed catalog file is in canonical form.
