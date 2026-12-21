# Catalog

A **catalog** is a JSON document. It tells what an application can do, which events it gives, and which targets can use each capability and each event. Each application has one catalog.

[`schemas/catalog.schema.json`](../schemas/catalog.schema.json) defines the structure of a catalog. This page gives the rules that the schema cannot express.

## Example

```json
{
  "acidcat": "0.1",
  "title": "Living-room air conditioner",
  "targets": {
    "app": { "surfaces": ["typescript"] },
    "mcp": { "surfaces": ["mcp"] }
  },
  "capabilities": {
    "aircon.temperature.set": {
      "description": "Set the target temperature in degrees Celsius.",
      "audience": ["app", "mcp"],
      "input": {
        "type": "object",
        "required": ["celsius"],
        "properties": { "celsius": { "type": "number", "minimum": 16, "maximum": 31 } }
      },
      "failures": { "Offline": { "type": "object" } }
    }
  }
}
```

The full example is [`examples/aircon/acidcatgen/aircon.acidcat.json`](../examples/aircon/acidcatgen/aircon.acidcat.json). Its source is [`examples/aircon/catalog/aircon.pkl`](../examples/aircon/catalog/aircon.pkl).

## Build time and run time

The catalog is a build-time file. Keep it with the source code of the application. You can commit it, or you can make it again in each build. Tools use the catalog to:

- validate the catalog;
- generate code;
- test the application against the catalog.

An implementation does not read the catalog at run time. It uses its own code. That code can come from the catalog, or the catalog can come from that code. The behavior of each surface MUST agree with the catalog. A surface MAY load a precomputed part of the catalog at run time, if this is faster.

## Writing a catalog

The canonical `*.acidcat.json` file is AcidCat's emitted intermediate representation (IR) and build-time contract. Only the JSON document is normative.

Always author a catalog in an expressive source so types stay DRY, reusable and statically checked, then emit `acidcatgen/*.acidcat.json`:

- a [Pkl](https://pkl-lang.org) module that amends [`Catalog.pkl`](../packages/catalog/pkl/Catalog.pkl). `pkl eval` and `acid-cat format write` emit the JSON;
- a program that uses a [catalog library](../packages/catalog/README.md) for TypeScript, Python, Go or Rust;
- the code of the application, when a core writes its catalog, for example `renderCatalog` of `@acid-cat/core-ts`.

When no code writes the catalog, use Pkl. Pkl finds errors before it emits the JSON. In Pkl, shared types go in `types`, and `module.ref("Name")` refers to one.

Avoid authoring or editing `*.acidcat.json` directly in JSON unless unavoidable (for example, negative JSON test inputs for `acid-cat check`, or an environment with none of the catalog source tools). The JSON document is long and has rules that a text editor does not check: canonical form, references and the catalog of each target. A JSON document is still a catalog when it conforms; if you must write JSON directly, run `acid-cat check --strict` and `acid-cat format write` after each change.

When a source emits the JSON, commit the source and the emitted JSON together, change only the source, and check in the build that the JSON matches the source. Put AcidCat-generated files in an `acidcatgen/` directory: `*.acidcat.json` emitted from a source, generated core bindings (`acidcatgen/catalog.ts`, `src/acidcatgen/mod.rs`, `acidcatgen/catalog.go`), and generated Cap'n Proto or Protobuf schemas and lockfiles. Add `**/acidcatgen/** linguist-generated=true` to `.gitattributes` so diffs keep generated files separate from hand-written source.

## Document

| Member | Required | Value |
| --- | --- | --- |
| `acidcat` | Yes | The version of this specification: `"0.1"` |
| `title` | No | A name for people |
| `description` | No | What the application does |
| `scopes` | No | Distinct scope names. See [Access](#access) |
| `targets` | Yes | The targets, by name. See [Targets](#targets) |
| `$defs` | No | The shared types, by name. See [Types](#types) |
| `capabilities` | Yes | The capabilities, by id. See [Capabilities](#capabilities) |
| `events` | No | The events, by id. See [Events](#events) |

## Access

A catalog can declare `scopes`, a list of distinct names. Each name has one or more ASCII letters, digits or characters from `._:-`. The name `public` is reserved.

When a catalog declares `scopes`, give every capability and event an `access` expression. Use `"public"` for an operation that needs no scope. Use a declared name for one permission. Use `{"all": ["member", {"any": ["editor", "owner"]}]}` to require membership and either of two other permissions. Each list MUST have at least one expression. Without `scopes`, omitted access is public.

`acid-cat check --strict` rejects missing access in a catalog with scopes and references to undeclared scopes. The [session](invocation.md#access-checks) enforces access.

## Targets

A **target** is a group of clients that can use a set of capabilities, for example `app`, `cli` or `mcp`. Each key of `targets` is the name of a target.

| Member | Required | Value |
| --- | --- | --- |
| `surfaces` | Yes | The surfaces that serve the target, for example `["typescript", "webmcp"]` |
| `description` | No | The clients of the target |
| `options` | No | Settings for the surfaces. Each surface defines its settings, and keeps them in a member with the name of the surface, for example the [aliases](surfaces/cli.md#aliases) of the CLI surface in `options.cli` |

- A target name matches `[a-z][a-z0-9-]*`. It can have a second part after a colon, as in `acme:panel`.
- The application chooses its target names. This specification reserves no target name.
- A surface name is a name from [Surfaces](surfaces/README.md#surfaces-in-this-specification), or a name that the application chooses. Give a new surface a name with a prefix, as in `acme:swift`.

## Capabilities

A **capability** is one operation that a client can do. Each key of `capabilities` is the [id](#ids) of a capability.

| Member | Required | Value |
| --- | --- | --- |
| `description` | Yes | What the capability does. Write it for people and for agents |
| `access` | No | The [access](#access) expression for this operation |
| `audience` | No | The targets that can use the capability. Each entry MUST be a key of `targets`. If there is no audience, no target can use the capability |
| `inputPropertyAudience` | No | The targets that can supply each restricted input property. See [Input property audience](#input-property-audience) |
| `input` | No | The schema of the input. It MUST be an object: `"type": "object"`, or a `$ref` to a type that is an object. If there is no input schema, the input is an empty object. An input schema with `"properties": {}` takes no properties. An input schema with no `properties` member takes any object |
| `output` | No | The schema of the value that a successful call returns. If there is no output schema, the value is `null` |
| `views` | No | The [output views](#output-views) of the capability |
| `failures` | No | The failures that the capability can return, by tag. See [Failures](#failures) |
| `readOnly` | No | `true` if a call changes nothing that a client can see. This is a hint for clients. It does not change the behavior of a call |
| `destructive` | No | `true` if a call can delete or overwrite something that a client can see. `false` if a call only adds things. This is a hint for clients. It does not change the behavior of a call |
| `idempotent` | No | `true` if a second call with the same input has no more effect that a client can see. This is a hint for clients. It does not change the behavior of a call |
| `state` | No | The schema of a value that clients can observe. See [State](invocation.md#state) |

## Input property audience

A capability can limit an optional input property to some of its targets. For example, a check accepts `path` on the command line and through MCP. Only the command line accepts `strict`.

```json
{
  "description": "Check a file.",
  "audience": ["cli", "mcp"],
  "input": {
    "type": "object",
    "properties": { "path": { "type": "string" }, "strict": { "type": "boolean", "default": false } },
    "required": ["path"]
  },
  "inputPropertyAudience": { "strict": ["cli"] }
}
```

- Each key of `inputPropertyAudience` MUST name a top-level property in the resolved input schema. The property MUST be optional. A handler must be able to process an input without it.
- Each list MUST contain distinct names from the capability's audience. An empty list hides the property from all targets. A property without a list keeps the audience of the capability.
- The catalog of a target MUST omit `inputPropertyAudience` and each hidden property. For a reference to an input type with hidden properties, use a copy of the type at the input. Keep the description of the input. Do not change the shared type or other uses of it. Select the types for the target after this step.
- A call that supplies a hidden property MUST give `invalid-input`, even if the value is `false`, `null` or the default, or the decoder accepts extra properties. Check the supplied keys before decoding. An absent property has the usual behavior of an omitted property. A schema default does not give a client permission to set it.

## Output views

A capability with an output schema MAY declare `views`. Each **output view** gives a name to part or all of the value of a successful call. The value MUST pass the output schema before selection. A view does not change the value that other surfaces receive.

```json
{
  "views": {
    "source": { "select": "/text", "contentMediaType": "text/plain" },
    "paths": { "select": "/changed", "contentMediaType": "application/json" }
  }
}
```

The map MUST have at least one entry. Each name MUST match `^[a-z][a-z0-9-]*$`. Each entry has exactly two strings.

- `select` is a [JSON Pointer](https://www.rfc-editor.org/rfc/rfc6901). The empty string selects the whole value. Each token after a slash names a property or an array index. Decode `~1` as `/` and then `~0` as `~`. No other escape is valid.
- `contentMediaType` is `application/json` for any selected schema, or `text/` followed by a [token](https://www.rfc-editor.org/rfc/rfc9110#section-5.6.2) for a string. A string schema has `type: "string"`, or no `type` and a nonempty `enum` of strings.

Check the pointer against the output schema. Resolve a `$ref` at each step, including the selected schema. Each property MUST occur in `properties`. It can be optional. For an array, follow `items`. The index MUST be a decimal integer from 0 to 9007199254740991 with no leading zeroes. It MUST be less than `maxItems` if present. Reject a path with no selected schema.

A target with the `cli` surface can set `options.cli.preferredViews`. Each key MUST be the id of a capability in the catalog of that target. Its value MUST be a nonempty array of distinct view names from that capability. The order gives the [CLI selection order](surfaces/cli.md#output-views).

## Events

An **event** is a kind of thing that happens in the application, and that clients can follow. Each key of `events` is the [id](#ids) of an event. [Events](events.md) tells how a client subscribes to an event.

| Member | Required | Value |
| --- | --- | --- |
| `description` | Yes | What happens, and when the provider sends an occurrence. Write it for people and for agents |
| `access` | No | The [access](#access) expression for this operation |
| `audience` | No | The targets that can use the event. Each entry MUST be a key of `targets`. If there is no audience, no target can use the event |
| `input` | No | The schema of the input of a subscription, for example a filter. The rules for the input of a capability apply |
| `payload` | No | The schema of the `data` of each occurrence. It MUST be an object: `"type": "object"`, or a `$ref` to a type that is an object. If there is no payload schema, the data is an empty object |

```json
{
  "events": {
    "aircon.status.changed": {
      "description": "The status of the unit changed.",
      "audience": ["app", "mcp"],
      "input": { "type": "object", "properties": {} },
      "payload": { "$ref": "#/$defs/Status" }
    }
  }
}
```

## Ids

An id has two or more segments, with a dot between them. Each segment matches `[a-z][a-z0-9]*(-[a-z0-9]+)*`. An id has a maximum of 128 characters. A capability whose audience includes a target with the `mcp` surface has a stricter maximum of 64 characters ([MCP tools](surfaces/mcp.md#tools)).

The first segment is the **namespace** of the capability or the event.

Capabilities and events share one set of ids. An id MUST NOT be both the id of a capability and the id of an event.

Each surface makes its names from the id. For example, `aircon.power.set` becomes the command `aircon power set`, the MCP tool `aircon_power_set`, and the HTTP route `POST /capabilities/aircon.power.set`.

## Failures

A **failure** is a result that tells why a capability did not do the operation. Each key of `failures` is a **tag**, for example `Offline`.

A failure value is a JSON object. Its `_tag` member is equal to the tag. The value MUST agree with the schema for that tag.

## Schemas

Each schema in a catalog is a JSON Schema 2020-12 schema. Each input, output, failure, state and payload value MUST agree with its schema.

JSON Schema counts a number with a zero fraction as an integer. A core MUST accept `2.0` where a schema accepts `2`, and give the same outcome for both. A number with a fraction, such as `2.5`, does not agree with `"type": "integer"`.

Each input, output, failure, state and payload schema, and each type in `$defs`, MUST be a JSON object. JSON Schema 2020-12 also accepts `true` and `false` as a schema. A catalog does not use them at these locations: write `{}` for a schema that accepts all values, and `{ "not": {} }` for a schema that accepts no value. A schema can contain boolean subschemas, for example `"additionalProperties": false` or `"items": true`.

## Types

Put a type that you use in more than one location in `$defs`. Then refer to it by name:

```json
{
  "$defs": {
    "Status": { "type": "object", "required": ["power"], "properties": { "power": { "type": "boolean" } } }
  },
  "capabilities": {
    "aircon.status.get": { "description": "…", "output": { "$ref": "#/$defs/Status" } }
  }
}
```

- A type name matches `[A-Za-z][A-Za-z0-9_]*`. Use PascalCase.
- Each `$ref` has the form `#/$defs/<Name>`. It MUST refer to a type in `$defs`. Types can refer to other types.
- A schema in a capability or in an event MUST NOT have its own `$defs`.
- Give an inline schema a `title`. Code generators use it as the name of the type.

## Bundling

Some surfaces need a schema that has no references to other locations. An MCP tool is an example. To **bundle** a schema:

1. Find each type that the schema uses, directly or through other types.
2. Copy these types into the `$defs` of the schema.
3. If the schema is only a `$ref`, use the type that it refers to as the schema.

After bundling, each `$ref` has the same form and refers to the same type.

## The catalog of a target

The **catalog of a target** is the part of the catalog that the target can use. It is itself a catalog, and it contains:

- only that target in `targets`;
- only the capabilities and the events whose audience includes that target;
- only that target in the audience of each capability and each event;
- only the types that these capabilities and events use.

If the target has no event, its catalog has no `events` member.

A surface serves the catalog of its target. A client MUST NOT get information about a capability or an event that is not in the catalog of its target. A call to such a capability fails as a call to an unknown id ([Invocation](invocation.md#call-failures)). A subscription to such an event fails in the same way ([Events](events.md#subscribing)).

## Changes

A catalog has no version. A capability and an event have no version. The catalog agrees with the build of the application. When the build changes, the catalog changes.

To keep old clients working, do not change the meaning of an id. For a new meaning, add a new id. For an event, add members to the payload, and do not remove or change members.

The `acidcat` member is the version of this specification. It is not the version of the catalog.

## Canonical form

The **canonical form** is the one correct text for a catalog. All tools and catalog libraries write the same bytes for the same catalog. A committed catalog SHOULD be in canonical form. `acid-cat format` writes this form.

- **Member order.** The catalog: `acidcat`, `title`, `description`, `targets`, `scopes`, `$defs`, `capabilities`, `events`. A target: `surfaces`, `description`, `options`. A capability: `description`, `audience`, `access`, `input`, `output`, `views`, `failures`, `readOnly`, `destructive`, `idempotent`, `state`, `inputPropertyAudience`. An event: `description`, `audience`, `access`, `input`, `payload`. Other members come after these members, in sorted order.
- **Sorted keys.** Sort the keys of `targets`, `$defs`, `capabilities`, `events`, `inputPropertyAudience`, `views`, each view and `failures`. Sort the keys of all objects in schemas and in `options`, at all levels. Sort by Unicode code point. Do not sort arrays.
- **Values.** Write strings and numbers as `JSON.stringify` in ECMAScript writes them. For example: `16`, `0.5`, `1e-7`, `1e+21`. Escape only `"`, `\` and control characters.
- **Layout.** Use UTF-8. Indent with two spaces. Put each member and each item on its own line. Write an empty object as `{}` and an empty array as `[]`. End the text with one line feed.

## Extensions

A tool ignores members that it does not know. A member that this specification does not define SHOULD start with `x-`, as in `x-icon`. A surface can give rules for an extension member, as the MCP surface does for [`x-mcp-header`](surfaces/mcp.md#header-annotations). [Extensions](extensions/README.md) give optional conventions.

## Design notes

*This section is not normative.*

- **Why JSON.** All languages and tools can read JSON. The schemas in a catalog are JSON Schema. Thus the contract is JSON. Pkl and the catalog libraries help you write it.
- **Why build time.** If a program read the catalog at run time, it would read a file and compile schemas to learn what its own code already says. A check at build time costs nothing at run time, and an error stops the build, not a request.
- **Why no default audience.** A new capability does not go to an agent by accident. A target gets a capability only when the catalog says so.
- **Why the payload is an object.** An object can get new members, and old clients still read it. MCP also requires an object as the data of an event.
- **Why shared types.** Large catalogs use the same types many times. Shared types make the catalog smaller, and code generators make one named type for each.
