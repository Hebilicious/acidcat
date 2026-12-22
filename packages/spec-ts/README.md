# @acid-cat/spec-ts

`@acid-cat/spec-ts` holds the fixed details of the [AcidCat specification](../../spec/README.md) as TypeScript data and pure functions. It has no dependencies.

The package is part of the TypeScript reference implementation. [`@acid-cat/core-effect`](../core-effect) and [`@acid-cat/core-ts`](../core-ts) both use it, so the two cores agree on every detail. An implementation in another language does not use it.

```sh
pnpm add @acid-cat/spec-ts
```

```ts
import { callFailure, fail, isCallFailure, ok } from "@acid-cat/spec-ts";

const outcomes = [ok({ power: true }), fail({ _tag: "Offline" }), callFailure("unavailable", "The unit does not answer.")];

for (const outcome of outcomes) {
  if (isCallFailure(outcome)) console.log(`call failure: ${outcome.kind}`);
  else if (outcome.ok) console.log("value", outcome.value);
  else console.log("failure", outcome.error._tag);
}
```

## Browser credentials

`CORS_CREDENTIAL_HEADERS` lists the default exposed headers for credentialed CORS requests.

## OAuth discovery

`MCP_OAUTH_PATH` gives the well-known path prefix for MCP protected resource metadata.

## Access

Use `isAccess` to check the shape of an access expression. `accessScopes` visits its scope names in order and skips `public`.

## Exports

| Export | Use |
| --- | --- |
| `ok`, `fail`, `callFailure`, `isCallFailure` | Make and test [outcomes](../../spec/invocation.md#outcomes). `fail` takes the whole failure: `fail({ _tag: "Offline", since })` |
| `isJsonObject` | Tell whether a value is a JSON object: not `null` and not an array |
| `CALL_FAILURE_KINDS`, `CallFailureError` | The call failure kinds, and the JavaScript error for one call failure |
| `CAPNP_MAX_BATCH_SIZE`, `CAPNP_ZSTD_STREAM_WINDOW_BYTES` | Maximum number of typed occurrences per delivery and maximum window in bytes for [streaming Zstandard](../../spec/surfaces/capnp.md#connection-scoped-streaming-zstandard) |
| `CAPNP_TLS_ALPN`, `TLS_HANDSHAKE_TIMEOUT_MS_DEFAULT` | The TLS ALPN protocol identifier (`acidcat-capnp`) and default TLS handshake timeout (`5000` ms) for [single-port TLS ALPN multiplexing](../../spec/surfaces/capnp.md#transports-and-screening) |
| `CAPNP_MIN_TIMESTAMP_MS`, `CAPNP_MAX_TIMESTAMP_MS` | The first and last milliseconds that a [typed Cap'n Proto occurrence](../../spec/surfaces/capnp.md#typed-occurrences) can carry in `timestampMs` |
| `AVAILABLE`, `unavailable` | Make [availability](../../spec/invocation.md#availability) values |
| `targetCatalog`, `bundle`, `webMcpOutputSchema` | A target's [catalog](../../spec/catalog.md#the-catalog-of-a-target), a schema together with its shared types, and a capability's bundled WebMCP `outputSchema` for its outcome envelope ([Tools](../../spec/surfaces/webmcp.md#tools)) |
| `cliExitCode`, `mcpToolResult` | Use `ok(report, { verdict: "negative" })` for a [negative verdict](../../spec/invocation.md#verdicts). The CLI exits with code 1 and MCP sets `isError`. Both keep the report. |
| `inputPropertyAudienceErrors`, `inputPropertyAudienceFailure` | Check the audiences of optional input properties and reject a call that supplies a hidden property. `targetCatalog` removes hidden properties from the input schema. |
| `resolveType` | The type that a schema's `$ref` points to, whatever other keys the schema has |
| `ownMember` | An object's member for a key, or `undefined`. Inherited names, such as `constructor`, are not members |
| `mcpToolAnnotations` | A capability's MCP and WebMCP `annotations`: `readOnlyHint` from `readOnly`, plus `destructiveHint` and `idempotentHint` from `destructive` and `idempotent` when the capability has them. See [MCP Tools](../../spec/surfaces/mcp.md#tools) and [WebMCP Tools](../../spec/surfaces/webmcp.md#tools) |
| `cliAliases`, `cliAliasOfArgs`, `cliAliasUsage`, `cliInvocation` | Check a target's [aliases](../../spec/surfaces/cli.md#aliases) and [generic commands](../../spec/surfaces/cli.md#generic-commands), give the words of the generic command or the alias of an id, find the alias that the command-line arguments name, and write an alias's usage. See below |
| `cliPositions`, `cliValueFlags`, `cliReadArguments` | Read the arguments of an alias or of `watchEvent` from left to right, with the [positional arguments](../../spec/surfaces/cli.md#positional-arguments) of an alias: its positions, the flags that take a value (also of a command), and the arguments with each positional value, and each flag that takes a value with its value, in the flag form `--name=value`. See below |
| `cliPages`, `cliFirstPage`, `cliAfterPage` | Tell whether a capability has a [page output](../../spec/surfaces/cli.md#pages), give the input of its first call, and give after each page the value to write or the input of the next call |
| `Filter`, `whereMatches` | The type of one [filter](../../spec/extensions/filters.md) of the input property `where`, and whether an item matches each filter: for a scalar field, `=` keeps an item whose field equals, as a JSON value, one of the values, and `!=` an item whose field equals none of them; for an array field, `=` keeps an item whose array contains at least one of the values, and `!=` an item whose array contains none of them. With no `where`, each item matches |
| `cliFilterFields`, `cliInputFilterFields`, `cliFilters`, `cliFilterList` | Read a [filter flag](../../spec/surfaces/cli.md#filters): the filter fields of a property `where`, or of an input schema, the filters that the values of `--where` give, or the error of the first value that is not valid, and the filter list at the end of the help. `cliHelp` adds this list when its input schema has a filter flag |
| `byCodePoint` | Sort strings by Unicode code point, as the [canonical form](../../spec/catalog.md#canonical-form) sorts keys |
| `mcpToolName`, `isMcpToolName`, `mcpCapabilityId`, `mcpToolNameErrors` | Map a capability id to its underscore MCP tool name (`.` → `_`), resolve an MCP tool name back to a capability id, and enforce the 64-character limit on `mcp` targets ([MCP Tools](../../spec/surfaces/mcp.md#tools)) |
| `mcpOptionsErrors`, `mcpTargetSkills`, `isMcpSkillName` | Check `options.mcp` of a target, and read the names of its [skills](../../spec/surfaces/mcp.md#skills-of-a-target) |
| `mcpSkillPathError`, `mcpSkillUri`, `mcpSkillMediaType`, `mcpSkillFrontmatterText` | The rules of the files of a skill: a valid path, the `skill://` URI, the media type, and the YAML text of the frontmatter of a `SKILL.md`. See [Methods](../../spec/surfaces/mcp.md#methods) |
| `mcpResourceNotFound`, `mcpSkillNotFound`, `McpSkillEntry`, `McpSkillResource` | The messages of the errors of `resources/read` and `skills/get`, and the types of the entry of a skill |
| `mcpNameParam` | The member of `params` that the `Mcp-Name` header of a method mirrors: `name`, or `uri` for `resources/read` |
| `isAttachmentSchema`, `isAttachmentArraySchema`, `isAttachmentHandle`, `sanitizeAttachmentName`, `attachmentUri`, `parseAttachmentUri`, `attachmentMediaTypeForPath` | [Attachment](../../spec/extensions/attachments.md) schema detection, handle and name validation, `attachment://` URI helpers, and extension-to-media-type inference |

The remaining exports give each [surface](../../spec/surfaces/README.md)'s names, flags, exit codes and tool shapes.

### Output views

`viewErrors` checks paths, media types and target preferences. `preferredViews` reads the order for a target and capability. `selectView` selects text or JSON from a validated value or reports a selection error.

### Aliases

- A command alias has one or two words. Its name can be a shared prefix, but not a command's path.
- `cliAliasOfArgs` takes the command paths. Arguments that start with a command's path name no alias.
- `cliAliasOfArgs` returns `{ unknownCommand }` for a word that names no command and no alias, when the word follows a prefix default or the one-word alias of a group without positional arguments. An exact two-word alias takes precedence over positional values.
- `cliReadArguments` returns `{ args }`, which the flag parser of a core then reads, or `{ missingValue }` for a last argument that is a flag that takes a value. A lone `-` can fill a position and becomes `--name=-`. A positional value that has no position stays in `args` as it is, and the flag parser of the core reports it as an argument that is not valid, with exit code 3. core-ts, core-rust and core-go report the first argument that is not valid, from left to right. core-effect writes the message that its command line library chooses. A core writes `missingValue` as a flag that is not valid, with exit code 3.

## Generated facts

`src/facts.generated.ts` holds the constants that every core shares: the exit codes, the call failure kinds, the HTTP status of each kind, the reserved flags and the MCP constants.

`moon run model:generate` writes this file from [`model/facts.qnt`](../../model/facts.qnt), and writes the same facts into the Rust and Go cores. Do not edit the file by hand: change the model and generate again. `moon run verify` fails when the file differs from the model's output.
