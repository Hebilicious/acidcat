# acid-cat-catalog (Pkl)

The AcidCat catalog module for [Pkl](https://pkl-lang.org), published as the Pkl package `package://pkg.pkl-lang.org/github.com/Hebilicious/acidcat/acid-cat-catalog`. The module checks the catalog rules while you write. Render the catalog to JSON with `pkl eval`, then put it in [canonical form](../../../spec/catalog.md#canonical-form) with `acid-cat format write`.

## Output views

Use `views { ["power"] { select = "/power"; contentMediaType = "application/json" } }` on a capability whose output has a `power` property. Put the ordered names in `options.cli.preferredViews` for the capability id to select a view by default. Run `acid-cat check` to check the [paths and media types](../../../spec/catalog.md#output-views).

## Access

Set `scopes { "admin" }` and use `access = "admin"` for protected operations. See [Access](../../../spec/catalog.md#access) for the expression rules.

## Example

```pkl
amends "package://pkg.pkl-lang.org/github.com/Hebilicious/acidcat/acid-cat-catalog@0.11.0#/Catalog.pkl"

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

Render it and format it:

```sh
pkl eval greenhouse.pkl --output-path greenhouse.acidcat.json
acid-cat format write greenhouse.acidcat.json
```

The full example, a greenhouse, is [`examples/greenhouse.pkl`](examples/greenhouse.pkl). It amends [`Catalog.pkl`](Catalog.pkl) by its path. Its canonical JSON is [`examples/acidcatgen/greenhouse.acidcat.json`](examples/acidcatgen/greenhouse.acidcat.json).

## Module

- `readOnly`, `destructive` and `idempotent` on a capability are its [hints](../../../spec/catalog.md#capabilities) for clients.
- `events` declares the [events](../../../spec/events.md) that clients can subscribe to. The module checks that each audience names a target, that each input and payload is an object or a reference, and that no event id is also a capability id.
- `module.where(item)` writes the schema of the input property `where` from an item schema, as [filters](../../../spec/extensions/filters.md) tells: one filter schema for each filterable field. The item schema, and each of its properties, can be a `module.ref(...)`. Evaluation fails when the item schema has no filterable field. For example: `properties { where = module.where(module.ref("Part")) }`, as in [`../testdata/where.pkl`](../testdata/where.pkl).
- `cli` on a target gives the options of the [command line](../../../spec/surfaces/cli.md#aliases) and renders as `options.cli`. The classes `CliOptions`, `CliAlias` and `CliGeneric` reject a misspelled member name. `generic = false` removes the [generic commands](../../../spec/surfaces/cli.md#generic-commands), and `generic { listCatalog = "ls"; help = false }` sets them. `arguments` of an alias lists the properties that it takes as [positional arguments](../../../spec/surfaces/cli.md#positional-arguments), in order. `acid-cat check` checks the alias rules.

A target with three aliases and a default:

```pkl
["cli"] {
  surfaces { "cli" }
  cli {
    aliases {
      ["vents"] { capability = "greenhouse.vents.set" }
      ["--open"] { capability = "greenhouse.vents.set"; input { percent = 100 } }
      ["open"] { capability = "greenhouse.vents.set"; arguments { "percent" } }
    }
    default = "vents"
  }
}
```

## Tests

`moon run catalog-pkl:test` packages the module into `.out/`, then evaluates the example and [`../testdata/where.pkl`](../testdata/where.pkl), which checks their catalog rules. The package does not contain them. Then the task evaluates each catalog in [`rejected/`](rejected). Each one breaks one catalog rule, and its first line names the error that Pkl must give.

The root `moon run check` renders each `.pkl` catalog and compares it with its `.acidcat.json` file in `acidcatgen/`. Thus it compares the output of `module.where` with [`../testdata/acidcatgen/where.acidcat.json`](../testdata/acidcatgen/where.acidcat.json), byte for byte. It also checks that each committed catalog file is in canonical form.

Use `inputPropertyAudience { ["strict"] { "cli" } }` on a capability to let only the `cli` target supply the optional property `strict`. See [Input property audience](../../../spec/catalog.md#input-property-audience).
