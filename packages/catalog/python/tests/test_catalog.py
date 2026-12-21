import json
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE.parent / "examples"))

from acid_cat_catalog import Catalog, CatalogError, canonical_text  # noqa: E402
from weather import weather_catalog  # noqa: E402

PACKAGE = HERE.parent
TESTDATA = PACKAGE.parent / "testdata"


class CatalogTest(unittest.TestCase):
    def test_writes_the_weather_catalog_in_canonical_form(self) -> None:
        expected = (PACKAGE / "examples" / "acidcatgen" / "weather.acidcat.json").read_text(encoding="utf-8")
        self.assertEqual(weather_catalog().render(), expected)

    def test_writes_every_value_of_the_shared_test_catalog(self) -> None:
        catalog = json.loads((TESTDATA / "canonical.json").read_text(encoding="utf-8"))
        expected = (TESTDATA / "acidcatgen" / "canonical.acidcat.json").read_text(encoding="utf-8")
        self.assertEqual(canonical_text(catalog), expected)

    def test_writes_the_hints_of_a_capability_in_canonical_order(self) -> None:
        catalog = Catalog().target("agents", surfaces=["mcp"])
        catalog.capability(
            "notes.count.read",
            state={"type": "integer"},
            idempotent=True,
            destructive=False,
            read_only=True,
            audience=["agents"],
            description="Read the number of notes.",
        )
        expected = (TESTDATA / "acidcatgen" / "hints.acidcat.json").read_text(encoding="utf-8")
        self.assertEqual(catalog.render(), expected)

    def test_writes_the_filters_of_an_item_schema(self) -> None:
        catalog = Catalog().target("agents", surfaces=["mcp"])
        size = catalog.type("Size", {"type": "string", "enum": ["small", "large"]})
        sizes = catalog.type("Sizes", {"type": "array", "items": size})
        nullable_count = catalog.type("NullableCount", {"type": ["null", "integer"]})
        part = catalog.type(
            "Part",
            {
                "type": "object",
                "properties": {
                    "name": {"type": "string"},
                    "size": size,
                    "sizes": sizes,
                    "finish": {"enum": ["matte", "gloss"]},
                    "count": {"type": "integer"},
                    "weight": {"type": "number"},
                    "stocked": {"type": "boolean"},
                    "code": {"type": ["string", "null"]},
                    "label": {"anyOf": [{"type": "string"}, {"type": "null"}]},
                    "rank": {"oneOf": [{"type": "integer"}, {"type": "null"}]},
                    "backupSize": {"anyOf": [size, {"type": "null"}]},
                    "nullableFinish": {"enum": ["matte", "gloss", None]},
                    "nullableCount": nullable_count,
                    "dimensions": {"type": "object"},
                    "meta": {"anyOf": [{"type": "object"}, {"type": "null"}]},
                    "mixed": {"type": ["string", "integer"]},
                    "nothing": {"type": "null"},
                    "tags": {"type": "array", "items": {"type": "string"}},
                    "notes": {"type": "array", "items": {"type": "object"}},
                    "matrix": {"type": "array", "items": {"type": "array", "items": {"type": "integer"}}},
                },
            },
        )
        catalog.capability(
            "parts.list",
            description="List the parts that match the filters.",
            audience=["agents"],
            read_only=True,
            input={"type": "object", "properties": {"where": catalog.where(part)}},
            output={"type": "array", "items": part},
        )
        expected = (TESTDATA / "acidcatgen" / "where.acidcat.json").read_text(encoding="utf-8")
        self.assertEqual(catalog.render(), expected)

    def test_refuses_filters_for_an_item_schema_with_no_filterable_field(self) -> None:
        with self.assertRaisesRegex(CatalogError, "no filterable field"):
            Catalog().where({"type": "object", "properties": {"tags": {"type": "array"}}})

    def test_writes_options_cli_flag_sets_in_canonical_form(self) -> None:
        catalog = Catalog()
        catalog.target(
            "cli",
            surfaces=["cli"],
            options={
                "cli": {
                    "flagSets": {
                        "implementation.conform": {
                            "webhook": {},
                            "capnp": {"primary": "address"},
                        }
                    }
                }
            },
        )
        catalog.capability(
            "implementation.conform",
            description="Run conformance checks.",
            audience=["cli"],
            input={
                "type": "object",
                "properties": {
                    "capnp": {
                        "type": "object",
                        "title": "Cap'n Proto",
                        "required": ["address"],
                        "properties": {"address": {"type": "string"}, "tls": {"type": "boolean"}},
                    },
                    "webhook": {
                        "type": "object",
                        "title": "Webhook",
                        "required": ["cert"],
                        "properties": {"cert": {"type": "string"}, "minTtlMs": {"type": "integer"}},
                    },
                },
            },
        )
        expected = (TESTDATA / "acidcatgen" / "flagsets.acidcat.json").read_text(encoding="utf-8")
        self.assertEqual(catalog.render(), expected)

    def test_reports_the_shared_invalid_catalog_cases(self) -> None:
        cases = json.loads((TESTDATA / "invalid.json").read_text(encoding="utf-8"))["cases"]
        for entry in cases:
            if "libraryErrors" not in entry:
                continue
            expected = [message.replace("{typeFn}", "type()") for message in entry["libraryErrors"]]
            with self.subTest(case=entry["name"]):
                if "ops" in entry:
                    with self.assertRaises(CatalogError) as raised:
                        _apply_ops(entry["ops"])
                    self.assertEqual(str(raised.exception), expected[0][0].upper() + expected[0][1:])
                else:
                    catalog = _build_catalog(entry["document"])
                    self.assertEqual(catalog.validate(), expected)
                    with self.assertRaises(CatalogError):
                        catalog.render()


def _build_catalog(document: dict) -> Catalog:
    catalog = Catalog()
    for name, target in document.get("targets", {}).items():
        catalog.target(name, surfaces=target["surfaces"], options=target.get("options"))
    for name, schema in document.get("$defs", {}).items():
        catalog.type(name, schema)
    for id, capability in document.get("capabilities", {}).items():
        catalog.capability(
            id,
            description=capability["description"],
            audience=capability.get("audience", ()),
            input=capability.get("input"),
            input_property_audience=capability.get("inputPropertyAudience"),
            output=capability.get("output"),
            views=capability.get("views"),
            failures=capability.get("failures"),
            state=capability.get("state"),
        )
    for id, event in document.get("events", {}).items():
        catalog.event(
            id,
            description=event["description"],
            audience=event.get("audience", ()),
            input=event.get("input"),
            payload=event.get("payload"),
        )
    return catalog


def _apply_ops(ops: list[dict]) -> Catalog:
    catalog = Catalog()
    for op in ops:
        kind = op["kind"]
        if kind == "target":
            catalog.target(op["name"], surfaces=op["surfaces"])
        elif kind == "type":
            catalog.type(op["name"], op["schema"])
        elif kind == "capability":
            catalog.capability(op["name"], description=op["description"], audience=op.get("audience", ()))
        elif kind == "event":
            catalog.event(op["name"], description=op["description"], audience=op.get("audience", ()))
        else:
            raise AssertionError(f"unsupported op kind: {kind}")
    return catalog


if __name__ == "__main__":
    unittest.main()
