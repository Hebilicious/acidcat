# acidcat.jsonschema

Pure-Blood JSON Schema Draft 2020-12 validator. Compiles a `std.json.Value` schema once, indexes `$id`, `$defs`, `$anchor`, and `$dynamicAnchor`, compiles regular expressions once, and validates `std.json.Value` instances with structured errors.

## Install

Add the package to `package.blood` from Git:

```blood
Package {
    name: "app"
    deps: [
        Dep {
            name: "acidcat.jsonschema"
            source: .Git {
                url: "https://github.com/Hebilicious/acidcat.git"
                tag: "packages/jsonschema-blood/v0.1.0"
                path: "packages/jsonschema-blood"
            }
        }
    ]
}
```

## Example

```blood
namespace app

pub fn check_payload(schema_json: str, payload_json: str) -> bool fails { std.json.Bad, acidcat.jsonschema.SchemaError } {
    let raw_schema = std.json.Value.parse(schema_json)?
    let schema = acidcat.jsonschema.Schema.compile(raw_schema)?
    let instance = std.json.Value.parse(payload_json)?
    schema.is_valid(instance)
}
```

## API

- `Schema.compile(schema: std.json.Value) -> Schema fails { SchemaError }` compiles a JSON Schema 2020-12 object or boolean schema.
- `Schema.validate(s: Schema, instance: std.json.Value) -> ValidationResult` validates an instance and returns `ValidationResult { valid, errors }`, where each `ValidationError` carries `instance_path`, `schema_path`, `keyword`, and `message`.
- `Schema.is_valid(s: Schema, instance: std.json.Value) -> bool` returns whether the instance conforms to the schema.
- `json_equal(a: std.json.Value, b: std.json.Value) -> bool` tests JSON Schema equality (`1 == 1.0`, `0 == -0`, array order significant, object key order ignored, `1 != true`).
- `is_json_integer(v: std.json.Value) -> bool` tests whether a JSON value is an integer (`2.0`, `1e2`, and `-0.0` are integers; `2.5`, `NaN`, and `Infinity` are not).

## Tests

Run `moon run jsonschema-blood:test`.
