# acid-cat-catalog

The AcidCat catalog library for Python, published on PyPI as `acid-cat-catalog`. Build a catalog in code and write it in [canonical form](../../../spec/catalog.md#canonical-form). The library uses only the standard library. Use it at build time to write `acidcat.catalog.json`.

## Output views

Use `views={"power": {"select": "/power", "contentMediaType": "application/json"}}` on a capability whose output has a `power` property. Put the ordered names in `options.cli.preferredViews` for the capability id to select a view by default. Run `acid-cat check` to check the [paths and media types](../../../spec/catalog.md#output-views).

## Access

Pass `scopes` to the catalog constructor and `access` to each capability and event. See [Access](../../../spec/catalog.md#access) for the expression rules.

## Install

```sh
pip install acid-cat-catalog
```

## Example

```python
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

The full example, a weather station, is [`examples/weather.py`](examples/weather.py).

## API

- `event()` declares an [event](../../../spec/events.md). Clients subscribe to it and get its payload in each occurrence. A payload is an object, or a reference to a type that is an object.
- `read_only`, `destructive` and `idempotent` are a capability's [hints](../../../spec/catalog.md#capabilities) for clients. A hint you leave out is not in the catalog.
- `where(item)` writes the schema of the input property `where` from an item schema, as [filters](../../../spec/extensions/filters.md) tells: one filter schema for each filterable field. The item schema, and each of its properties, can reference a type that you declared before. It raises `CatalogError` when the item schema has no filterable field.
- `validate()` lists the rules that the catalog breaks. `render()` raises `CatalogError` for a catalog that breaks any rule.

## Tests

Run `moon run catalog-python:test`. The tests compare the library's output, byte for byte, with these files:

| File | Contents |
| --- | --- |
| [`examples/acidcatgen/weather.acidcat.json`](examples/acidcatgen/weather.acidcat.json) | The weather-station catalog |
| [`../testdata/acidcatgen/canonical.acidcat.json`](../testdata/acidcatgen/canonical.acidcat.json) | The canonical form of [`../testdata/canonical.json`](../testdata/canonical.json): values that languages write differently by default |
| [`../testdata/acidcatgen/hints.acidcat.json`](../testdata/acidcatgen/hints.acidcat.json) | Each hint of a capability, in canonical order |
| [`../testdata/acidcatgen/where.acidcat.json`](../testdata/acidcatgen/where.acidcat.json) | The [filters](../../../spec/extensions/filters.md) of an item schema: each kind of filterable field (scalar, nullable scalar and array), a reference to a type, and six fields that are not filterable |

The air-conditioner example writes its catalog with this library in [`examples/aircon/catalog/python.py`](../../../examples/aircon/catalog/python.py), and its test compares the output with the Pkl catalog. The root `moon run check` checks that each committed catalog file is in canonical form.

Use `input_property_audience={"strict": ["cli"]}` on a capability to let only the `cli` target supply the optional property `strict`. See [Input property audience](../../../spec/catalog.md#input-property-audience).
