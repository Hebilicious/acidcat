"""Write an AcidCat catalog in Python, and render it to the JSON document the toolchain checks."""

from __future__ import annotations

import re
from typing import Any, Mapping, Sequence

from .canonical import canonical_text

__all__ = ["Catalog", "CatalogError", "Schema", "canonical_text"]

Schema = dict[str, Any]
"""A JSON Schema 2020-12 schema, written as a plain dict."""

_ID = re.compile(r"[a-z][a-z0-9]*(-[a-z0-9]+)*(\.[a-z][a-z0-9]*(-[a-z0-9]+)*)+")
_NAME = re.compile(r"[a-z][a-z0-9-]*(:[a-z][a-z0-9-]*)?")
_TYPE_NAME = re.compile(r"[A-Za-z][A-Za-z0-9_]*")
_REFERENCE = re.compile(r"#/\$defs/([A-Za-z][A-Za-z0-9_]*)")
_FILTERABLE_TYPES = {"string", "integer", "number", "boolean"}
_WHERE_DESCRIPTION = "Each filter keeps the items whose field is or contains one of the values (op =), or none of the values (op !=)."


class CatalogError(ValueError):
    """A catalog breaks a rule of the specification."""


class Catalog:
    def __init__(self, title: str | None = None, description: str | None = None, scopes: Sequence[str] | None = None) -> None:
        self._scopes = list(scopes) if scopes is not None else None
        self._title = title
        self._description = description
        self._targets: dict[str, dict[str, Any]] = {}
        self._types: dict[str, Schema] = {}
        self._capabilities: dict[str, dict[str, Any]] = {}
        self._events: dict[str, dict[str, Any]] = {}

    def target(
        self,
        name: str,
        surfaces: Sequence[str],
        description: str | None = None,
        options: Mapping[str, Any] | None = None,
    ) -> Catalog:
        """Declare a target, served by `surfaces` such as "typescript" and "webmcp"."""
        if name in self._targets:
            raise CatalogError(f"The target {name} is declared twice")
        self._targets[name] = {"surfaces": list(surfaces), "description": description, "options": options}
        return self

    def type(self, name: str, schema: Schema) -> Schema:
        """Declare a shared type, and get the schema that references it."""
        if name in self._types:
            raise CatalogError(f"The type {name} is declared twice")
        self._types[name] = schema
        return {"$ref": f"#/$defs/{name}"}

    def where(self, item: Schema) -> Schema:
        """The schema of the input property `where` (spec/extensions/filters.md).

        It has one filter schema for each filterable field of `item`, in code point order. `item`, and each of its
        properties, can reference a declared type. Raises CatalogError when `item` has no filterable field.
        """
        properties = self._resolve(item).get("properties")
        if not isinstance(properties, dict):
            properties = {}
        fields = [
            (field, values)
            for field in sorted(properties)
            if (values := self._filter_value_schema(properties[field])) is not None
        ]
        if not fields:
            raise CatalogError(
                "The item schema has no filterable field: an enum of strings, a string, an integer, a number, a boolean, or an array of one of them"
            )
        return {
            "description": _WHERE_DESCRIPTION,
            "items": {
                "anyOf": [
                    {
                        "properties": {
                            "field": {"const": field},
                            "op": {"enum": ["=", "!="]},
                            "values": {"items": schema, "minItems": 1, "type": "array"},
                        },
                        "required": ["field", "op", "values"],
                        "type": "object",
                    }
                    for field, schema in fields
                ]
            },
            "type": "array",
        }

    def _filter_value_schema(self, schema: Any) -> Schema | None:
        if not isinstance(schema, dict):
            return None
        if self._is_filterable_scalar(schema):
            return schema
        resolved = self._resolve(schema)
        items = resolved.get("items")
        if resolved.get("type") == "array" and isinstance(items, dict) and self._is_filterable_scalar(items):
            return items
        return None

    def _is_scalar_filter_schema(self, schema: Any) -> bool:
        if not isinstance(schema, dict):
            return False
        resolved = self._resolve(schema)
        values = resolved.get("enum")
        if isinstance(values, list) and values and all(isinstance(value, str) for value in values):
            return True
        kind = resolved.get("type")
        return isinstance(kind, str) and kind in _FILTERABLE_TYPES

    def _is_null_schema(self, schema: Any) -> bool:
        return isinstance(schema, dict) and self._resolve(schema).get("type") == "null"

    def _is_filterable_scalar(self, schema: Any) -> bool:
        if self._is_scalar_filter_schema(schema):
            return True
        if not isinstance(schema, dict):
            return False
        resolved = self._resolve(schema)
        values = resolved.get("enum")
        if (
            isinstance(values, list)
            and values
            and all(isinstance(value, str) or value is None for value in values)
            and any(isinstance(value, str) for value in values)
        ):
            return True
        kind = resolved.get("type")
        if isinstance(kind, list) and len(kind) == 2 and "null" in kind:
            if any(isinstance(entry, str) and entry in _FILTERABLE_TYPES for entry in kind):
                return True
        has_any_of = "anyOf" in resolved
        has_one_of = "oneOf" in resolved
        if has_any_of != has_one_of:
            union = resolved["anyOf"] if has_any_of else resolved["oneOf"]
            if isinstance(union, list) and len(union) == 2 and isinstance(union[0], dict) and isinstance(union[1], dict):
                return (self._is_null_schema(union[0]) and self._is_scalar_filter_schema(union[1])) or (
                    self._is_null_schema(union[1]) and self._is_scalar_filter_schema(union[0])
                )
        return False

    def capability(
        self,
        id: str,
        description: str,
        audience: Sequence[str] = (),
        input: Schema | None = None,
        output: Schema | None = None,
        failures: Mapping[str, Schema] | None = None,
        read_only: bool | None = None,
        destructive: bool | None = None,
        idempotent: bool | None = None,
        state: Schema | None = None,
        access: str | Schema | None = None,
        input_property_audience: Mapping[str, Sequence[str]] | None = None,
        views: Mapping[str, Mapping[str, str]] | None = None,
    ) -> Catalog:
        """Declare a capability. A capability with no audience reaches no target."""
        if id in self._capabilities:
            raise CatalogError(f"The capability {id} is declared twice")
        self._capabilities[id] = {
            "description": description,
            "audience": list(audience), "access": access,
            "input": input,
            "output": output,
            "views": dict(views) if views is not None else None,
            "failures": dict(failures) if failures else None,
            "readOnly": read_only,
            "destructive": destructive,
            "idempotent": idempotent,
            "state": state,
            "inputPropertyAudience": {key: list(names) for key, names in (input_property_audience or {}).items()} or None,
        }
        return self

    def event(
        self,
        id: str,
        description: str,
        audience: Sequence[str] = (),
        input: Schema | None = None,
        payload: Schema | None = None,
        access: str | Schema | None = None,
    ) -> Catalog:
        """Declare an event (spec/events.md). An event with no audience reaches no target."""
        if id in self._events:
            raise CatalogError(f"The event {id} is declared twice")
        self._events[id] = {"description": description, "audience": list(audience), "access": access, "input": input, "payload": payload}
        return self

    def validate(self) -> list[str]:
        """The catalog rules this catalog breaks. Empty when it conforms."""
        problems: list[str] = []
        for name, target in self._targets.items():
            surfaces = target["surfaces"]
            if not _NAME.fullmatch(name):
                problems.append(f"the target name {name} is malformed")
            if not surfaces:
                problems.append(f"the target {name} has no surfaces")
            if len(set(surfaces)) != len(surfaces):
                problems.append(f"the target {name} repeats a surface")
            problems += [f"the target {name} names the malformed surface {b}" for b in surfaces if not _NAME.fullmatch(b)]
        for name, schema in self._types.items():
            if not _TYPE_NAME.fullmatch(name):
                problems.append(f"the type name {name} is malformed")
            if not isinstance(schema, dict):
                problems.append(f"the type {name} is not a JSON object")
            problems += [f"the type {name} {problem}" for problem in self._reference_problems(schema)]
        for id, capability in self._capabilities.items():
            schemas = {
                "input": capability["input"],
                "output": capability["output"],
                "state": capability["state"],
                **{f"failure {tag}": schema for tag, schema in (capability["failures"] or {}).items()},
            }
            problems += self._schema_problems(id, schemas)
            problems += self._entry_problems(id, capability)
            for field, names in (capability["inputPropertyAudience"] or {}).items():
                schema = self._resolve(capability["input"] or {})
                if field not in schema.get("properties", {}) or field in schema.get("required", []):
                    problems.append(f"{id} inputPropertyAudience needs an optional property {field}")
                if len(set(names)) != len(names) or not set(names).issubset(capability["audience"]):
                    problems.append(f"{id} inputPropertyAudience.{field} must name distinct targets in the audience")
            problems += self._view_problems(id, capability)
            for schema in schemas.values():
                if schema is not None:
                    problems += [f"{id} {problem}" for problem in self._reference_problems(schema)]
        for id, event in self._events.items():
            if id in self._capabilities:
                problems.append(f"{id} is both a capability and an event")
            problems += self._schema_problems(id, {"input": event["input"], "payload": event["payload"]})
            problems += self._entry_problems(id, event)
            if isinstance(event["payload"], dict) and self._resolve(event["payload"]).get("type") != "object":
                problems.append(f"{id} payload does not describe an object")
            for schema in (event["input"], event["payload"]):
                if schema is not None:
                    problems += [f"{id} {problem}" for problem in self._reference_problems(schema)]
        for name, target in self._targets.items():
            problems += self._preference_problems(name, target)
        return problems

    def _view_problems(self, id: str, capability: dict[str, Any]) -> list[str]:
        views = capability.get("views")
        if views is None:
            return []
        if not isinstance(views, dict) or not views:
            return [f"{id} has invalid views"]
        problems = []
        for name, view in views.items():
            where = f"{id} view {name}"
            if not re.fullmatch(r"[a-z][a-z0-9-]*", name):
                problems.append(f"{where} is invalid")
            if not isinstance(view, dict) or set(view) != {"select", "contentMediaType"}:
                problems.append(f"{id} has invalid views")
                continue
            pointer = view["select"]
            if not isinstance(pointer, str) or not re.fullmatch(r"(/([^~/]|~[01])*)*", pointer):
                problems.append(f"{where} has an invalid pointer")
                continue
            schema = self._selected_schema(capability.get("output"), pointer)
            if schema is None:
                problems.append(f"{where} selects an unknown path")
                continue
            media = view["contentMediaType"]
            values = schema.get("enum")
            strings = schema.get("type") == "string" or ("type" not in schema and isinstance(values, list) and values and all(isinstance(v, str) for v in values))
            if media != "application/json" and not (strings and isinstance(media, str) and re.fullmatch(r"text/[A-Za-z0-9!#$%&'*+.^_`|~-]+", media)):
                problems.append(f"{where} has an incompatible media type")
        return problems

    def _selected_schema(self, schema: Schema | None, pointer: str) -> Schema | None:
        for token in [*pointer.split("/")[1:], None]:
            seen = set()
            while isinstance(schema, dict) and "$ref" in schema:
                if id(schema) in seen:
                    return None
                seen.add(id(schema))
                schema = self._resolve(schema)
            if not isinstance(schema, dict):
                return None
            if token is None:
                return schema
            if schema.get("type") == "array":
                if len(token) > 16 or not re.fullmatch(r"0|[1-9][0-9]*", token) or int(token) >= min(2**53, schema.get("maxItems", 2**53)):
                    return None
                schema = schema.get("items")
            else:
                schema = schema.get("properties", {}).get(token.replace("~1", "/").replace("~0", "~"))
        return None

    def _preference_problems(self, name: str, target: dict[str, Any]) -> list[str]:
        cli = (target.get("options") or {}).get("cli")
        if not isinstance(cli, dict):
            return []
        problems: list[str] = []
        if "flagCase" in cli:
            fc = cli["flagCase"]
            if "cli" not in target["surfaces"] or fc not in ("exact", "kebab", "any"):
                problems.append(f"target {name} has invalid flagCase")
        if "preferredViews" not in cli:
            return problems
        preferences = cli["preferredViews"]
        if not isinstance(preferences, dict):
            return [*problems, f"target {name} has invalid preferredViews"]
        for id, names in preferences.items():
            cap = self._capabilities.get(id, {})
            if ("cli" not in target["surfaces"] or name not in cap.get("audience", []) or not isinstance(names, list)
                    or not names or not all(isinstance(n, str) and n in (cap.get("views") or {}) for n in names)
                    or len(set(names)) != len(names)):
                problems.append(f"target {name} has invalid preferredViews for {id}")
        return problems

    def _entry_problems(self, id: str, entry: dict[str, Any]) -> list[str]:
        problems: list[str] = []
        audience = entry["audience"]
        if len(id) > 128 or not _ID.fullmatch(id):
            problems.append(f"the id {id} is malformed")
        if not entry["description"].strip():
            problems.append(f"{id} has no description")
        if len(set(audience)) != len(audience):
            problems.append(f"{id} repeats a target in its audience")
        problems += [f"{id} names the undeclared target {t}" for t in audience if t not in self._targets]
        if isinstance(entry["input"], dict) and self._resolve(entry["input"]).get("type") != "object":
            problems.append(f"{id} input does not describe an object")
        return problems

    @staticmethod
    def _schema_problems(id: str, schemas: Mapping[str, Any]) -> list[str]:
        return [f"{id} {member} is not a JSON object" for member, schema in schemas.items() if schema is not None and not isinstance(schema, dict)]

    def to_json(self) -> dict[str, Any]:
        """The catalog as a JSON value. Raises CatalogError when the catalog breaks a rule."""
        problems = self.validate()
        if problems:
            raise CatalogError("The catalog does not conform:\n" + "\n".join(problems))
        return _compact(
            {
                "acidcat": "0.1",
                "title": self._title,
                "scopes": self._scopes,
                "description": self._description,
                "targets": {name: _compact(target) for name, target in self._targets.items()},
                "$defs": dict(self._types) or None,
                "capabilities": {id: _compact(capability) for id, capability in self._capabilities.items()},
                "events": {id: _compact(event) for id, event in self._events.items()} or None,
            }
        )

    def render(self) -> str:
        """The catalog as JSON text in canonical form, ready to write to `acidcat.catalog.json`."""
        return canonical_text(self.to_json())

    def _resolve(self, schema: Schema) -> Schema:
        match = _REFERENCE.fullmatch(str(schema.get("$ref", "")))
        resolved = self._types.get(match.group(1), schema) if match else schema
        return resolved if isinstance(resolved, dict) else {}

    def _reference_problems(self, schema: Any) -> list[str]:
        problems: list[str] = []
        for node in _objects(schema):
            if "$defs" in node:
                problems.append("carries its own $defs; declare shared types with type()")
            if "$ref" in node:
                match = _REFERENCE.fullmatch(str(node["$ref"]))
                if not match or match.group(1) not in self._types:
                    problems.append(f"references {node['$ref']}, which is not a type")
        return problems


def _compact(value: dict[str, Any]) -> dict[str, Any]:
    return {key: member for key, member in value.items() if member is not None}


def _objects(value: Any):
    if isinstance(value, list):
        for item in value:
            yield from _objects(item)
    elif isinstance(value, dict):
        yield value
        for item in value.values():
            yield from _objects(item)
