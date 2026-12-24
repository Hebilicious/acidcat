# Models

Formal models, written in [Quint](https://quint-lang.org), of the rules that every core must follow the same way, and the facts the cores share: names, numbers and message templates. [Lifecycle models](#lifecycle-models) in TLA+ give the steps of a session, fixture held calls, forwarding, poll leases and webhook subscriptions. This README is for maintainers of the cores.

## Why the models exist

Each core must parse the same arguments, accept the same aliases and print the same messages. Hand-written copies of a rule drift apart, so each shared rule has one source, the model, and every core is tested against it:

- `quint test` runs the model's examples.
- `quint verify` uses the Apalache model checker to prove the model's properties for every input in small finite domains.
- A generator writes, for each core, the rule's data and every case of a bounded domain with its expected result. Each core runs every case against its own functions and must give the same result.

`quint test` and the generator use Quint's TypeScript backend (`--backend=typescript`). The default Rust backend downloads an evaluator from the GitHub API on first run, and that API rate-limits unauthenticated requests.

The project lives in `model/`, not in `packages/`, because it is the source of files in several packages. It is not published.

## Change a rule or a fact

Change the model first, generate, then fix each core. Never edit a generated file by hand: `moon run model:check` fails when a generated file differs from the model's output.

To change a shared fact, edit [`facts.qnt`](facts.qnt), run `moon run model:generate`, and fix the code that the new value breaks.

To change a rule:

1. Change the model. Add an example to its `run` tests, and a property when clients rely on the rule as a guarantee.
2. Run `moon run model:test` and `moon run model:prove`.
3. Run `moon run model:generate`. It writes the files in [Generated files](#generated-files).
4. If the model has a new value in the data or a new kind of case, update [`scripts/generate.ts`](scripts/generate.ts) and each core's case test.
5. Change each core's functions until its case test passes.

The case tests:

- `http-refresh.qnt` gives the expected hook count and HTTP status sequence for each credential refresh case. All five clients use the cases in [http-refresh.json](../test-support/http-refresh.json).
- `verdict.qnt` gives the [cases](../test-support/verdict.json) for the CLI exit code and MCP error flag for ordinary values and negative verdicts.
- `input-property-audience.qnt` gives the visibility of an input property with and without a list of targets. The cores use [these cases](../test-support/input-property-audience.json).
- `access-cases.qnt` checks nested `all` and `any` decisions. The TypeScript, Rust, Go and Blood evaluators check the result and the number of resolver calls for every combination.

- The two TypeScript cores take the output rules from `@acid-cat/shared-ts`, the private package of the shared TypeScript code. `packages/shared-ts/test/cli-output-cases.test.ts` runs the `cli-output` cases against these functions, the result cases against `cliOutputKind` and `cliWritten` of `@acid-cat/spec-ts`, the input cases against `cliStandardInput` of `@acid-cat/spec-ts`, and the paging and page cases against `cliPages`, `cliFirstPage` and `cliAfterPage` of `@acid-cat/spec-ts`, which both cores use.
- `packages/core-rust` has its own test that reads its `cli-output` cases file.
- `packages/core-blood/src/model_cases_tests.blood` runs the shared `cli-output`, `cli-alias`, `cli-filter`, `cli-flagsets`, `access`, `verdict`, `input-property-audience`, `output-views`, `http-refresh` and `server-card-names` cases against `acidcat.core`.
- `packages/spec-ts/test/alias-cases.test.ts` runs the alias cases against `cliAliases`, which `@acid-cat/core-ts`, `@acid-cat/core-effect` and `acid-cat check` use, and the reading cases against `cliReadArguments`, which both TypeScript cores use.
- `packages/core-rust/src/cli/alias_cases.rs` runs them against `cli_aliases` and `read_arguments`. It is a unit test because these functions are private, and Cargo compiles it only for tests, so the crate builds without the cases file.
- `packages/spec-ts/test/filter-cases.test.ts` runs the filter cases against `cliFilters`, which both TypeScript cores use. `packages/core-rust/src/cli/filter_cases.rs` runs them against `filters`, as a unit test for the same reason.

## Tasks

| Task | What it does |
| --- | --- |
| `moon run model:test` | Run the models' examples and type-check the other modules. |
| `moon run model:prove` | Prove each property with `quint verify`. `moon run model:prove -- lastOutputFlagWins` proves only the named properties. |
| `moon run model:generate` | Write the facts, the data and the cases into spec-ts and each core. |
| `moon run model:check` | Run `test`, then fail if a generated file is not the model's output. `moon run verify` runs it. |
| `moon run model:lifecycle` | Check the [lifecycle models](#lifecycle-models) with everystate. `moon run verify` runs it. |

`moon run verify` does not run `model:prove`. The workflow `prove.yml` proves each property in its own job when a pull request changes `model/`, `.prototools` or `pnpm-lock.yaml`. The proofs read only the model, so a core's code cannot change their result; the case tests check the code.

`model:prove` starts one Apalache server per 7 GB of memory, up to one per property, and runs them in parallel. With 30 GB and 22 cores it takes about 7 minutes. The longest proof takes about 5.5 minutes and uses up to about 1.8 GB. Apalache runs on Java, which proto installs from [`.prototools`](../.prototools). `quint verify` downloads Apalache into `~/.quint` on first run.

## What the models cover

| Module | Models | Spec |
| --- | --- | --- |
| [`cli-output.qnt`](cli-output.qnt) | Output flags and the automatic form: the startup check of the output flags, reading them from the arguments, choosing the form, and their messages and help lines. Also what the program writes for the result of a call: nothing, the result in the form of the output, or a document as it is. Also which flag values `-` read standard input, and the messages of its errors. Also which capabilities have a page output, the `limit` of each call, and when the calls stop. | [CLI surface](../spec/surfaces/cli.md) |
| [`cli-aliases.qnt`](cli-aliases.qnt) | The check of a target's aliases: errors, accepted aliases and the default alias. The reading of the positional arguments of an alias. | [Aliases](../spec/surfaces/cli.md#aliases) |
| [`cli-generic.qnt`](cli-generic.qnt) | The check of a target's generic commands: errors, the name of each command, and whether the help lists them. | [Generic commands](../spec/surfaces/cli.md#generic-commands) |
| [`cli-filters.qnt`](cli-filters.qnt) | The reading of the values of a filter flag into filters: the field, the operator and the values of each filter, or the first problem. | [Filters](../spec/surfaces/cli.md#filters) |
| [`facts.qnt`](facts.qnt) | [Shared facts](#shared-facts). | |
| [`cli-output-properties.qnt`](cli-output-properties.qnt), [`cli-alias-properties.qnt`](cli-alias-properties.qnt) | [Properties](#properties). | |
| [`cli-output-cases.qnt`](cli-output-cases.qnt), [`cli-alias-cases.qnt`](cli-alias-cases.qnt), [`cli-generic-cases.qnt`](cli-generic-cases.qnt), [`cli-filter-cases.qnt`](cli-filter-cases.qnt) | The bounded domains of the [cases](#cases). | |

### Output views

[output-views.qnt](output-views.qnt) specifies the choice between a named view, the first available preference and the complete JSON value. The [shared cases](../test-support/output-views.json) exercise each core’s selection rules.

### Output flags and the automatic form

The rules of `cli-output.qnt` that a core must match exactly:

- The automatic form is human when standard output is a terminal and neither `CI` nor a coding-agent variable is truthy. A value is false when it is `""`, `0`, `false`, `no` or `off` after trimming only `TRIM_CHARACTERS` (space and U+0009 to U+000D) and folding only ASCII case.
- A first argument `--` is ignored. Reading stops at the next `--`.
- The forms are `--name value`, `--name=value` and `-x value`; `-x=value` is not an output flag. The last flag wins. A missing or unknown value exits with code 3.
- The form is the output flag's, else `json`, else the automatic form when the default is `auto`.
- A list joins its last two items with a word and the others with `, `. Values in messages and help are in code point order.

- `outputKind` reads the output schema of a capability in the catalog of the program, not the value: no output schema, a document output with its media type, or another output. Its input is abstract: the `type` and `contentMediaType` of the output schema, whether it has `contentEncoding`, and the same members of the type that its `$ref` refers to. A document output has `type: "string"` in one of the two schemas and no other `type` in either, and a `contentMediaType` that is a string, the one of the output schema first.
- `standardInput` reads the schema of an input property: the value `-` reads nothing, a document, or JSON text. A property whose flag is a switch, a choice, a number or a repeated flag reads nothing. A [filter flag](../spec/surfaces/cli.md#filters) is a repeated flag. Each other property reads JSON text, unless the type that decides its flag is `string`: then it reads a document when `outputKind` of the property is a document output, and nothing when not.
- `paging` reads the input and output schemas of a capability: not paged, or paged with a limit rule. Its input is abstract: the `type` and `maximum` of the properties `cursor` and `limit`, and of the type that a `$ref` of each refers to, and of the output schema or the type of its `$ref`, the `type` of its property `items` and whether it has `nextCursor`. A page output has a `cursor` of type `string`, and an `items` of type `array` with `nextCursor` beside it. The limit rule is no limit when `limit` is not of type `integer`, the maximum when `limit` has a `maximum` of 1 or more, and any limit when not.
- `pageLimit` gives the `limit` of a call from the limit rule, the total that the command line gives (none, a number, or a value that is not a number) and the items so far: the items still needed, at most the maximum, or the maximum with no total, or the `limit` of the input unchanged. `afterPage` ends the calls when the `nextCursor` of a page is not a string or the items so far reach the total, and else gives the `limit` of the next call.
- `written` tells what the program writes for the end of a call: nothing for a value of a capability with no output schema, the string as it is for a value of a document output, and the result in the form of the output for each other end.

The model does not cover the human layout, the formatters, process I/O, the names of the flags that the application adds, or the reading of a flag value, such as a number or an item of a repeated flag. `acid-cat conform` tests these readings through the command line of each core. Each core's tests and startup checks cover those.

`cli-aliases.qnt` reports only the first problem of each alias, in code point order of the names, as a key of `ALIAS_MESSAGES` and the parts that fill it. Its input is abstract: each capability and event has an id, whether it is in the target, and whether its input schema has properties, with the kind of each property and whether it is required. `readArguments` puts each positional value after the name of an alias or the id of an event, and each flag that takes a value with its value, in the flag form `--name=value`, or gives the last argument if it is a flag that takes a value. A lone `-` can fill a position. Longer tokens that start with `-` are flags unless a preceding flag takes them as values. A value that has no position stays as it is, and the flag parser of the core reports it as an argument that is not valid, with exit code 3. Its input is the positions, the flags that take a value, and the arguments.

`cli-generic.qnt` takes the accepted aliases of `cli-aliases.qnt`, and gives every problem of `options.cli.generic`, as a key of `GENERIC_MESSAGES` and the parts that fill it. Its cases are in `generic` of the cases file of the aliases.

`cli-filters.qnt` reads each value of a filter flag, in the order of the flags, and stops at the first problem, as a key of `FILTER_MESSAGES` and the parts that fill it. The field is the text before the first operator character, the operator is the run of operator characters there, and the values are the rest, split at each comma. The problems, in order: no operator, an operator other than `=` and `!=`, a field that is not a filter field, no value, and a value that the field schema does not accept. Its input is abstract: each filter field has a name and the values that its field schema accepts. The core checks a value against the field schema, and writes the field schema in the part `{schema}`, which the model does not fill. The model does not cover a value that is JSON text of the array of filters.

### How the models represent text

Quint has no string operations. A text that a rule reads character by character is a list of characters, such as `["-", "-", "j", "s", "o", "n"]`. A text that the rules only write is a list of pieces. Quint strings have no escapes, so a control character or Unicode space is written in angle brackets, such as `<TAB>`; the generator writes the real character.

A message template has a named placeholder for each part, such as `The option {name} must be {values}.` Each core has one function that fills templates.

## Shared facts

[`facts.qnt`](facts.qnt) holds facts that most rules do not read, so they need no proofs. `cli-output.qnt` imports it for the program flags, the flags of `watchEvent` and the exit codes. The generator writes the facts into `packages/spec-ts/src/facts.generated.ts`, which both TypeScript cores import, into `packages/core-rust/src/facts_generated.rs`, into `packages/core-go/internal/facts/facts_generated.go`, and into `packages/core-blood/src/facts_generated.blood`. It writes the call failure kinds into `lifecycle/Facts.tla`, which the TLA+ lifecycle models extend.

| Quint name | Fact | spec-ts | acid-cat-core |
| --- | --- | --- | --- |
| `CALL_FAILURE_KINDS` | Call failure kinds, in order of precedence | same | `Kind::as_str` |
| `CLI_EXIT_CODES` | Exit code of each outcome | same | `cli::exit` |
| `CLI_WATCH_EXIT_CODES` | Exit code of each way a subscription ends | same | `cli::exit` |
| `HTTP_STATUS` | HTTP status of each call failure kind | same | `Kind::http_status` |
| `PROGRAM_FLAGS` | Program flags | `CLI_RESERVED_FLAGS` | `PROGRAM_FLAGS` in `cli/output_generated.rs` |
| `RESUME_FLAGS` | Flags of `watchEvent` | `CLI_RESUME_FLAGS`, without `--` | `RESUME_FLAGS` in `cli/output_generated.rs` |
| `KEEPALIVE_MS` | Time after which a stream sends a keepalive | same | read by `remote::KEEPALIVE` |
| `INTERRUPT_GRACE_MS` | Default time after an interrupt before the command line exits with code 130. A program can give another time | same | read by `cli::INTERRUPT_GRACE` |
| `SSE_MEDIA_TYPE` | Media type of server-sent events | same | same |
| `HTTP_CAPNP_MEDIA_TYPE`, `HTTP_VERDICT_HEADER` | Binary Cap'n Proto HTTP media type (`application/capnp`) and negative-verdict response header (`X-AcidCat-Verdict`) | same | same |
| `CORS_EXPOSE_HEADERS`, `HTTP_CORS_ALLOW_METHODS`, `HTTP_CORS_DEFAULT_ALLOW_HEADERS`, `HTTP_ATTACHMENTS_CORS_ALLOW_METHODS`, `HTTP_ATTACHMENTS_CORS_DEFAULT_ALLOW_HEADERS`, `MCP_CORS_ALLOW_METHODS`, `MCP_CORS_DEFAULT_ALLOW_HEADERS` | CORS headers of the HTTP and MCP surfaces | same | same |
| `HTTP_CAPABILITIES_STREAM_PATH`, `HTTP_CAPABILITY_STATE_SUFFIX`, `HTTP_CAPABILITY_UPDATE_TYPES` | Path, state suffix and update types of HTTP availability and state observation | same | same |
| `ATTACHMENT_FORMAT`, `ATTACHMENT_HANDLE_MIN_LENGTH`, `ATTACHMENT_HANDLE_MAX_LENGTH`, `ATTACHMENT_FAILURE_TAG`, `ATTACHMENT_DEFAULT_MEDIA_TYPE`, `ATTACHMENT_DEFAULT_NAME`, `ATTACHMENT_NAME_HEADER`, `ATTACHMENT_SHA256_HEADER`, `ATTACHMENT_MAX_BYTES_DEFAULT`, `MCP_ATTACHMENT_SCHEME`, `MCP_ATTACHMENT_MAX_READ_BYTES` | Attachment schema format, handle limits, HTTP headers, defaults and MCP read limits | same | same |
| `HTTP_WS_SUBPROTOCOL` | WebSocket subprotocol of the HTTP surface | same | same |
| `HTTP_WS_INIT_TIMEOUT_MS` | Default timeout waiting for `connection_init` on an HTTP WebSocket | same | same |
| `HTTP_WS_CLOSE_CODES` | WebSocket close codes of the HTTP surface | same | `http_ws_close_codes` |
| `HTTP_WS_PROTECTED_HEADERS`, `HTTP_WS_PROTECTED_HEADER_PREFIX` | Headers that `connection_init.headers` cannot add or override | same | same |
| `CAPNP_TLS_ALPN`, `CAPNP_WS_SUBPROTOCOL`, `TLS_HANDSHAKE_TIMEOUT_MS_DEFAULT`, `CAPNP_MAX_MESSAGE_BYTES_DEFAULT`, `CAPNP_TRAVERSAL_LIMIT_WORDS_DEFAULT`, `CAPNP_NESTING_LIMIT_DEFAULT`, `CAPNP_ATTACHMENT_CHUNK_BYTES_DEFAULT`, `CAPNP_EVENT_BUFFER_LIMIT_DEFAULT`, `CAPNP_MAX_BATCH_SIZE`, `CAPNP_ZSTD_STREAM_WINDOW_BYTES`, `CAPNP_MIN_TIMESTAMP_MS`, `CAPNP_MAX_TIMESTAMP_MS`, `CAPNP_AUTH_TIMEOUT_MS_DEFAULT`, `CAPNP_WS_CLOSE_CODES` | Cap'n Proto TLS ALPN protocol, WebSocket subprotocol, default TLS handshake timeout, default message/traversal/nesting/chunk/buffer/auth limits, batch size, streaming Zstandard window, typed timestamp range and WebSocket close codes | same | `capnp_facts` and `TLS_HANDSHAKE_TIMEOUT_MS_DEFAULT` |
| `MCP_PROTOCOL_VERSION` | MCP revision | same | read by `mcp::PROTOCOL_VERSION` |
| `MCP_PROTOCOL_VERSION_KEY` | Key of the revision in `_meta` | same | same |
| `MCP_EVENTS_EXTENSION` | Name of the MCP events extension | same | same |
| `MCP_SUBSCRIPTION_ID` | Key of the subscription id in `_meta` | same | same |
| `MCP_UNKNOWN_TOOL` | JSON-RPC error for an unknown tool | same | same |
| `MCP_TOOL_NAME_PATTERN`, `MCP_TOOL_NAME_MAX_LENGTH`, `MCP_TOOL_NAME_TOO_LONG` | Regular expression, maximum length and error template of an MCP tool name | same | same |
| `MCP_HEADER_MISMATCH` | JSON-RPC error `HeaderMismatch`, for a header that does not agree with the body | same | same |
| `MCP_NAMED_METHODS` | Methods whose requests have an `Mcp-Name` header that mirrors `params.name` | same | same |
| `MCP_URI_NAMED_METHODS` | Methods whose requests have an `Mcp-Name` header that mirrors `params.uri` | same | same |
| `MCP_SKILLS_EXTENSION` | Name of the MCP Skills extension | same | same |
| `MCP_SKILL_MAX_FILES`, `MCP_SKILL_MAX_BYTES` | Most files, and most bytes of files in total, of one skill | same | same |
| `MCP_SKILL_SCHEME`, `MCP_SKILL_FILE` | URI scheme of a skill file, and path of the main file of a skill | same | same |
| `MCP_SKILL_NAME_PATTERN`, `MCP_SKILL_NAME_MAX_LENGTH` | Regular expression and most characters of a skill name | same | same, read by `skill::is_skill_name` |
| `MCP_SKILL_MARKDOWN_MEDIA_TYPE`, `MCP_SKILL_TEXT_MEDIA_TYPE`, `MCP_SKILL_BINARY_MEDIA_TYPE` | Media type of a skill file whose path ends in `.md`, of another UTF-8 file, and of another file | same | same |
| `MCP_SKILL_MESSAGES` | Messages for `options.mcp` of a target, and for the files of a skill | same, filled by `mcpOptionsErrors`, `mcpSkillPathError` and the skills of `@acid-cat/shared-ts` | `skill_messages` |
| `MCP_RESOURCE_NOT_FOUND` | Message of the error of `resources/read` for a resource that the server does not serve | same | same |
| `MCP_SKILL_NOT_FOUND` | Message of the error of `skills/get` for a URI that is not the URI of a skill that the server serves | same | same |
| `MCP_MISSING_URI` | Message of the error of `skills/get` or `resources/read` when `params.uri` is missing or not a string | same | same |
| `MCP_HEARTBEAT_MIN_MS`, `MCP_HEARTBEAT_MAX_MS` | Bounds of the heartbeat interval that a server grants for a suggestion | same | same |
| `MCP_SERVER_CARD_PATH`, `MCP_SERVER_CARD_MEDIA_TYPE`, `MCP_SERVER_CARD_SCHEMA`, `MCP_SERVER_CARD_CACHE_CONTROL` | Path suffix, media type, `$schema` and `Cache-Control` of the MCP Server Card | same | same |
| `MCP_SERVER_CARD_CORS_HEADERS` | CORS headers of the MCP Server Card | same | same |
| `MCP_SERVER_CARD_NAME_MIN_LENGTH`, `MCP_SERVER_CARD_NAME_MAX_LENGTH`, `MCP_SERVER_CARD_DESCRIPTION_MAX_LENGTH`, `MCP_SERVER_CARD_VERSION_MAX_LENGTH` | Length limits, in characters, of the name, the description and the version of the MCP Server Card | same | same |
| `MCP_SERVER_CARD_NAME_PART_MAX_LENGTH` | Length limit, in characters, of each part of the default name of the MCP Server Card | same | same |
| `MCP_EVENT_ERRORS` | JSON-RPC errors of the events extension | same | `event_errors` |
| `MCP_REJECTIONS` | HTTP status and JSON-RPC error of each request rejection | same | `Rejection::status`, `Rejection::rpc_code` |
| `ALIAS_MESSAGES` | Messages for a target's aliases | same, filled by `cliAliases` | one `*_MESSAGE` constant per message |
| `START_MESSAGES` | Messages for a target that the command line cannot serve | none: `MESSAGES` in the generated output file of `@acid-cat/shared-ts` | one `*_MESSAGE` constant per message in `cli/output_generated.rs` |
| `FILTER_MESSAGES` | Messages for a value of a filter flag that is not valid | same, filled by `cliFilters` | `filter_messages` |
| `FILTER_HELP` | The header and the line of each field of the filter list | same, filled by `cliFilterList` | `HELP_HEADER` and `HELP_LINE` in `filter_messages` |

In the Rust file, a `match` on `Kind` or `Rejection` fails to compile when the enum and the model have different variants.

## Properties

Each properties module chooses its inputs with `nondet` from small finite domains in `init`, and `quint verify --max-steps=0` proves each invariant for every choice. `readOutputFlags` reads the arguments after the program drops a first `--`; `outputChoice` is `programArguments` followed by `readOutputFlags`.

| Invariant | Module | Guarantee |
| --- | --- | --- |
| `notTerminalGivesJson` | `cliOutputArguments` | Off a terminal, with no output flag before the stop, the form is JSON for each default and the arguments stay unchanged and in order. |
| `acceptedNamesAreSafe` | `cliOutputNames` | Accepted output flag names are unique, well formed, not `--`, free of `=`, and not the names of other flags. |
| `argumentsAfterTheStopStay` | `cliOutputArguments` | The arguments from the stop on stay unchanged and in order. |
| `lastOutputFlagWins` | `cliOutputArguments` | With valid output flags, the form is the last one's. |
| `badValueStops` | `cliOutputArguments` | A value flag with no value or an unknown value exits with code 3 and gives no form. |
| `acceptedAliasNamesAreSafe` | `cliAliasNames` | An accepted alias name has at most one inner space (none for a flag alias), its first word is not a command or flag of the command line, and it is not a capability's command path. So the first one or two arguments tell which alias runs, and an alias never hides another command. |

The bounds are `MOST_SEGMENTS`, `MOST_AFTER` and `MOST_NAMES` in each module, with the domains next to them. Larger bounds prove more and take longer.

## Cases

[`cli-output-cases.qnt`](cli-output-cases.qnt) and [`cli-alias-cases.qnt`](cli-alias-cases.qnt) list every case of a bounded domain with the model's result. The output cases cover the automatic form (including U+0085 and U+FEFF, which the trim keeps), the flag check, reading, form choice, help lines, and what the program writes for each end of a call, for each output schema of a bounded domain: no output schema, and the output schemas, with and without a `$ref`, that each combination of `type`, `contentMediaType` and `contentEncoding` gives. The paging cases give `paging` each `cursor` property of a bounded domain with each output schema of a bounded domain, and each `limit` property with a page output. The page cases give `pageLimit` and `afterPage` each limit rule, each total, a set of counts of items so far and each kind of `nextCursor`. The generator writes each case as concrete schemas, inputs and pages, with the expected input of the next call or the value to write. The input cases give `standardInput` each property schema of the same domain, and a switch, a choice, a number and a repeated flag, each with `contentMediaType` where it can have it. Each core reads `CI` and the coding-agent variables with one function, so the automatic-form cases give every test value to `CI`, and one true and one false value to each coding-agent variable. The alias cases run against a fixed catalog with 5 capabilities and 3 events, with one alias, pairs of aliases (such as `fan` and `fan high`), each kind of `options.cli`, several default aliases, and aliases with positional arguments that keep or break each rule. The reading cases give each list of up to three arguments from a fixed set of values and flags to each of five lists of positions. [`cli-filter-cases.qnt`](cli-filter-cases.qnt) gives the reading of filters each filter text that a field part, an operator part and a list of values from fixed sets make, and each pair of filters from a short list, with four filter fields: a boolean, an integer with a `minimum` and a `maximum`, an `enum` and a string with a `maxLength`. The generator writes the schema of each field, and the expected filters with typed values or the filled message. The generator writes each abstract output schema of the result cases as a JSON Schema, with the type that its `$ref` refers to in `$defs`, so each core runs the case on a real schema. Read the modules for the exact domains.

## Generated files

`moon run model:generate` writes:

| Core | Data | Cases |
| --- | --- | --- |
| `@acid-cat/spec-ts` | `packages/spec-ts/src/facts.generated.ts` | `packages/spec-ts/test/fixtures/cli-alias-cases.json`, `packages/spec-ts/test/fixtures/cli-filter-cases.json` |
| `@acid-cat/core-ts` and `@acid-cat/core-effect`, through `@acid-cat/shared-ts` | `packages/shared-ts/src/cli-output.generated.ts` | `packages/shared-ts/test/fixtures/cli-output-cases.json` |
| `acid-cat-core` | `packages/core-rust/src/facts_generated.rs`, `packages/core-rust/src/cli/output_generated.rs` | `packages/core-rust/tests/fixtures/cli_output_cases.json`, `packages/core-rust/tests/fixtures/cli_alias_cases.json`, `packages/core-rust/tests/fixtures/cli_filter_cases.json` |
| `github.com/Hebilicious/acidcat/packages/core-go` | `packages/core-go/internal/facts/facts_generated.go`, `packages/core-go/internal/facts/cli_output_generated.go` | `packages/core-go/testdata/cli_output_cases.json`, `packages/core-go/testdata/cli_alias_cases.json`, `packages/core-go/testdata/cli_filter_cases.json` |
| `acidcat.core` (Blood) | `packages/core-blood/src/facts_generated.blood`, `packages/core-blood/src/cli_output_generated.blood` | Read directly in `packages/core-blood/src/model_cases_tests.blood` from `packages/shared-ts/test/fixtures/`, `packages/spec-ts/test/fixtures/` and `test-support/` |
| [Lifecycle models](#lifecycle-models) | `model/lifecycle/Facts.tla` | |

The data holds the variables, false values and trim characters of the automatic form, the program, `watchEvent` and reserved flags, the bad-value exit code, every message and help template, the messages of standard input, the form names, and the list words. The generator fails on a model value it does not know, such as a new variant.

## Add a core

1. Add an emitter to [`scripts/generate.ts`](scripts/generate.ts). It writes the data and, unless the core imports them from a package, the shared facts, in the language's style. Each file's first line says it is generated, and by which command. Add the data and cases paths to the outputs and to the inputs of the `check` task, and the cases path to the inputs of the core's `test` task.
2. Use the generated facts and data instead of the core's own constants. Fill the templates, trim only `TRIM_CHARACTERS`, fold only ASCII case, and sort values by code point.
3. Add one test that runs each case against the core's pure functions (automatic form, output flag check, reading, form choice, help, output kind, what is written, what the value `-` reads, the page output, and the input of each call of its pages) and compares each result exactly, messages and exit codes included. Put it where the package does not need the cases file, such as a Rust crate's integration tests.

## Lifecycle models

`model/lifecycle/` holds five TLA+ models that [everystate](https://github.com/mattzcarey/everystate) checks. Its version comes from the `catalog:` in [`pnpm-workspace.yaml`](../pnpm-workspace.yaml). All five modules extend [`lifecycle/Facts.tla`](lifecycle/Facts.tla), which `moon run model:generate` writes from [`facts.qnt`](facts.qnt).

The Quint models give the data and the cases of pure functions. The lifecycle models give the order of the steps of concurrent work, which a case cannot show.

| Model | Covers | Spec |
| --- | --- | --- |
| [`lifecycle/Session.tla`](lifecycle/Session.tla) | One session, its calls and its subscriptions: phases, outcomes, cancellations, late work after closing, and liveness. | [Sessions](../spec/invocation.md#sessions), [Cancellation and concurrency](../spec/invocation.md#cancellation-and-concurrency), [Events](../spec/events.md) |
| [`lifecycle/FixtureSession.tla`](lifecycle/FixtureSession.tla) | Refinement of `Session.tla` for the conformance fixture's held calls (`fixture.hold` and `fixture.release`). A held call ends with `"value"` only after `Release(c)`, and ends as `"cancelled"` only after its own `Cancel(c)` or session close. | [Conformance](../spec/conformance.md), [Cancellation and concurrency](../spec/invocation.md#cancellation-and-concurrency) |
| [`lifecycle/Forwarding.tla`](lifecycle/Forwarding.tla) | A client calling and subscribing through a first provider (proxy) that validates inputs and forwards to a second provider (upstream). | [Forwarding](../spec/invocation.md#forwarding) |
| [`lifecycle/PollLease.tla`](lifecycle/PollLease.tla) | MCP poll leases per key: opening, start failures, renewal, completion, internal error reporting and lease expiry cancelling its subscription. | [Poll](../spec/surfaces/mcp.md#poll) |
| [`lifecycle/Webhook.tla`](lifecycle/Webhook.tla) | MCP webhook subscriptions per principal and key: verification, per-principal subscription limits, renewal at the limit, deliveries, completion, unsubscribe, expiry and internal termination. | [Webhook](../spec/surfaces/mcp.md#webhook) |

### Session

The variables of `Session.tla` are those that a client can see:

| Variable | Value |
| --- | --- |
| `session` | `"open"`, `"closing"` or `"closed"` |
| `phase` | For each call: `"unsent"`, `"running"` or `"ended"`. For each subscription: `"unsent"`, `"pending"` (asked for, not started), `"active"` or `"ended"` |
| `outcome` | For each call or subscription that ended: the outcome of the call, the kind of call failure before the first occurrence (`CallFailureKinds`), or `"complete"`, `"cancelled"` or `"internal"` for a subscription that started. `"none"` before the end |
| `cancelled` | The calls and the subscriptions that the client cancelled |
| `late` | The calls and the subscriptions that the client sent after the session started to close |

The actions are `Call`, `CallEnds`, `Subscribe`, `SubscriptionStarts`, `SubscriptionFails`, `Occurrence`, `SubscriptionEnds`, `Cancel`, `StartClosing` and `Close`. Where the specification allows more than one order, the model allows each one:

- A cancellation is a request. A call that the client cancels can still end with a value, and a subscription that the client cancels can still end as complete, when the provider ended it first. A subscription can give occurrences after the client cancels it, until it ends.
- The provider can end any call as `cancelled`, and can refuse any subscription before it starts with any kind in `CallFailureKinds`.
- A subscription can stay without an end while the session is open. Only the client or the end of the session stops it.
- A call or a subscription that the client sends after the session starts to close fails as `cancelled`, and such a subscription does not start.
- A subscription that started before or after the session starts to close ends as `cancelled` only when the client cancelled it.

| Property (`Session.cfg`) | Kind | Guarantee |
| --- | --- | --- |
| `EndsOnce` | Safety | A call or a subscription that ended does not end again or change its outcome. |
| `CancelEndsNoOther` | Safety | The step in which the client cancels a call or a subscription ends no other call or subscription. |
| `LateWorkIsCancelled` | Safety | A call or a subscription sent after the session started to close ends as `cancelled`, and such a subscription does not start. |
| `ClosingCancelsNoSubscription` | Safety | A subscription that started and ends after the session starts to close ends as `cancelled` only when the client cancelled it. |
| `EveryCallEnds` | Liveness | Each call ends. |
| `EverySubscriptionEnds` | Liveness | Each subscription ends. |
| `ClosingEndsEverything` | Liveness | After the session starts to close, a state comes in which each call and each subscription ended. |

### FixtureSession

`FixtureSession.tla` instantiates `Session.tla` and adds `released \subseteq Calls` with a `Release(c)` action for held calls (`fixture.hold` and `fixture.release`). Because a held call ends as `"cancelled"` only after its own `Cancel(c)` or session close, a two-step behaviour where cancelling `c1` causes `c2` to end as `"cancelled"` (`[Call(c1), Call(c2), Cancel(c1), CallEnds(c2, "cancelled")]`) is rejected.

| Property (`FixtureSession.cfg`) | Kind | Guarantee |
| --- | --- | --- |
| `RefinesSession` | Safety | Every step of `FixtureSession` is a step of `Session` or leaves `Session` variables unchanged. |
| `EveryCallEnds` | Liveness | Each held call ends. |
| `EverySubscriptionEnds` | Liveness | Each subscription ends. |
| `ClosingEndsEverything` | Liveness | After the session starts to close, each call and each subscription ends. |
| `HeldCallCancelledOnlyByOwnCancelOrClose` | Safety | A held call never ends as `"cancelled"` while `session = "open"` and `c \notin cancelled`. |
| `HeldCallValueOnlyAfterRelease` | Safety | A held call never ends as `"value"` before `c \in released`. |

### Forwarding

`Forwarding.tla` models a client sending calls and subscriptions through a proxy to an upstream provider (`clientPhase`, `clientOutcome`, `upstreamPhase`, `upstreamOutcome`, `clientCancelled`, `upstreamCancelled`, `localRejected`).

| Property (`Forwarding.cfg`) | Kind | Guarantee |
| --- | --- | --- |
| `ForwardCallOutcomeUnchanged` | Safety | The proxy delivers an upstream call outcome to the client without change. |
| `ForwardSubscriptionFailureUnchanged` | Safety | The proxy delivers an upstream subscription start failure to the client without change. |
| `ForwardSubscriptionEndUnchanged` | Safety | The proxy delivers an upstream subscription end kind to the client without change. |
| `ForwardCancelPropagates` | Liveness | Cancelling a forwarded call or subscription eventually cancels the upstream work or ends it. |
| `InvalidInputNotForwarded` | Safety | An input rejected locally as `invalid-input` is never forwarded to upstream. |

### PollLease

`PollLease.tla` models MCP poll leases per key (`lease[k]`, `sub[k]`, `faultPending[k]`) with actions `PollOpen`, `PollFailStart`, `PollRenew`, `SubCompletes`, `SubFailsInternal`, `PollReportsInternal` and `LeaseExpires`.

| Property (`PollLease.cfg`) | Kind | Guarantee |
| --- | --- | --- |
| `ExpiredLeaseCancelsSubscription` | Safety | An expired lease never leaves its underlying subscription running. |
| `StartFailureLeavesNoLease` | Safety | A poll that fails before the subscription starts leaves no active lease. |
| `InternalErrorEndsLease` | Safety | Reporting a pending internal subscription failure ends the lease. |
| `EveryActiveLeaseEventuallyEnds` | Liveness | Each active lease eventually leaves `"active"`. |

### Webhook

`Webhook.tla` models MCP webhook subscriptions per `(p, k)` (`status[p][k]`, `sub[p][k]`, `renewalRefused`) with `Counted(p)` counting both `"verifying"` and `"active"` subscriptions, and actions `SubscribeStart`, `SubscribeRejectLimit`, `VerifySucceeds`, `VerifyFails`, `Renew`, `Deliver`, `Complete`, `Unsubscribe`, `UnsubscribeNotFound`, `Expire` and `TerminateInternal`.

| Property (`Webhook.cfg`) | Kind | Guarantee |
| --- | --- | --- |
| `LimitRespectedPerPrincipal` | Safety | Each principal's verifying and active subscriptions never exceed `MaxPerPrincipal`. |
| `EndedWebhookCancelsSubscription` | Safety | Unsubscribing, expiring or terminating a webhook subscription never leaves its underlying subscription running. |
| `RenewalAllowedAtLimit` | Safety | Renewing an active subscription is never refused at `MaxPerPrincipal`. |
| `EveryActiveWebhookEventuallyEnds` | Liveness | Each verifying or active webhook subscription eventually leaves `"verifying"` and `"active"`. |

### Broken variants

A check that never fails proves nothing. Each model has a companion `<Model>Broken.tla` (`SessionBroken.tla`, `FixtureSessionBroken.tla`, `ForwardingBroken.tla`, `PollLeaseBroken.tla`, `WebhookBroken.tla`) with one broken specification `Broken<property>` for each `INVARIANT` and `PROPERTY` of `<Model>.cfg`.

`moon run model:lifecycle` runs [`scripts/lifecycle.ts`](scripts/lifecycle.ts):

1. Checks `Session.tla`, `FixtureSession.tla`, `Forwarding.tla`, `PollLease.tla` and `Webhook.tla` against their `.cfg` files and fails on any violation, printing the counterexample trace.
2. Checks that every `INVARIANT` and `PROPERTY` in each `.cfg` has a matching `Broken<property>` in `<Model>Broken.tla`, and that every `Broken<property>` matches a property in `<Model>.cfg`.
3. Checks each `Broken<property>` with only its property and fails unless everystate rejects it naming `<property>`.
4. Runs `everystate conform` trace checks against `FixtureSession.tla`, `PollLease.tla` and `Webhook.tla` to confirm that disallowed traces (cancelling another held call, expiring a poll lease while its subscription stays running, refusing a webhook renewal at the limit) are rejected and valid traces conform.

### Traces of conform

`acid-cat conform` records joint traces per session across every protocol surface (MCP over HTTP and stdio, HTTP SSE and WebSockets, CLI, WebMCP), and `core-suite --language` does the same for language surfaces. Each joint trace is checked with everystate against `Session.tla` and `FixtureSession.tla`, and MCP poll lease and webhook subscription traces are checked against `PollLease.tla` and `Webhook.tla` ([The lifecycle of sessions](../spec/conformance.md#the-lifecycle-of-sessions)). Concurrent held-call cancellation checks use `FixtureSession.tla`, poll checks use `PollLease.tla`, and webhook checks use `Webhook.tla` so a violation fails with an `everystate:` mismatch report. `@acid-cat/cli` reads `Session.tla`, `FixtureSession.tla`, `PollLease.tla`, `Webhook.tla` and `Facts.tla` from the nearest `lifecycle/` or `model/lifecycle/` directory above its module: `model/lifecycle/` in the repository, and the copy in `dist/lifecycle/` in the published package.

### Change a lifecycle rule

1. Change the action in the model that follows the rule, and the comment that names the sentence of the specification.
2. For a new guarantee, add a property to the model and to its `.cfg` file, and add `Broken<property>` to its `*Broken.tla` file.
3. Run `moon run model:lifecycle`. On a violation, read the trace that everystate prints as steps of a client, and fix the model or the rule.
4. To check one model by hand from `model/lifecycle`: `../node_modules/.bin/everystate Session.tla`.
5. Run the tests of `@acid-cat/cli` and each core. They run `acid-cat conform`, which checks its joint session traces against the changed models.
