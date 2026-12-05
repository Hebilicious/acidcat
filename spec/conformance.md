# Conformance

Conformance is a test from outside. It uses the catalog and the behavior of each protocol surface. It does not look at the code. Thus an implementation that you write by hand, that you generate, or that uses a library is tested in the same way.

`acid-cat conform` tests protocol surfaces, through the network, a terminal or a web page. A language surface serves code in the same process, so no outside test can reach it. The tests of each core test its language surface against the [programmatic surface](surfaces/programmatic.md).

`acid-cat check` tests a catalog. `acid-cat conform` tests a provider and its surfaces. Both come from [`@acid-cat/cli`](../packages/cli/README.md).

## Catalog

A catalog conforms if:

- it agrees with [`schemas/catalog.schema.json`](../schemas/catalog.schema.json);
- each target in each audience is in `targets`;
- no id is both the id of a capability and the id of an event;
- each input and each payload is an object, directly or through the type that it refers to;
- each `$ref` refers to a type in `$defs`;
- no schema in a capability or in an event has its own `$defs`;
- each input, output, failure, state and payload schema, and each type in `$defs`, is a JSON object, not `true` or `false`;
- each schema is a valid JSON Schema 2020-12 schema;
- each [alias](surfaces/cli.md#aliases) in `options.cli.aliases` follows the rules of the CLI surface;
- each target with `options.mcp` has the surface `mcp`, and each name in `options.mcp.skills` follows the [rules](surfaces/mcp.md#skills-of-a-target) of the MCP surface;
- each `x-mcp-header` member in an input schema follows the [header annotation](surfaces/mcp.md#header-annotations) rules of the MCP surface.

A catalog that is not in [canonical form](catalog.md#canonical-form) gets a warning. A member that this specification does not define and that does not start with `x-` gets a warning.

## Provider and surfaces

A provider and its surfaces conform for a target if, through each surface of the target, protocol or language:

- a list of capabilities shows only capabilities in the catalog of the target;
- a call to an id that is not in the target fails as a call to an unknown id;
- an input that does not agree with its schema fails as `invalid-input`, and the operation does not start;
- values, failures and state agree with their schemas;
- a list of events shows only events in the catalog of the target, and a subscription to an id that is not in the target fails as an unknown id;
- a subscription with an input that does not agree with its schema fails as `invalid-input`;
- occurrences have the form that the surface defines, and their data agrees with the payload schema;
- each end of a subscription has the form that the surface defines;
- each outcome and each kind of call failure has the form that the surface defines;
- a remote surface rejects requests as [Remote surfaces](surfaces/README.md#remote-surfaces) tells.

For a language surface, "the form that the surface defines" is the form of its mapping of the [programmatic surface](surfaces/programmatic.md). `acid-cat conform` checks these conditions through each protocol surface. The tests of a core check them through its language surfaces.

## The conformance fixture

[`packages/cli/conformance/fixture.pkl`](../packages/cli/conformance/fixture.pkl) is the catalog that an implementation serves for the tests. Each capability and each event shows one behavior:

| Capability | Behavior |
| --- | --- |
| `fixture.echo` | Returns its input. It is read-only |
| `fixture.refuse` | Returns the failure `Refused` |
| `fixture.crash` | Fails with a defect |
| `fixture.hold` | Holds until `fixture.release` releases its `key`, then returns `{ "key": <key> }`. With a `marker`, it writes a file at that path when it starts to hold, and deletes the file when it ends. The tests cancel it |
| `fixture.held` | Returns `{ "keys": [...] }`: the keys of the calls to `fixture.hold` that hold now. It is read-only |
| `fixture.release` | Releases the calls to `fixture.hold` that hold a `key` |
| `fixture.hidden` | Only the `app` target can use it |
| `fixture.toggle` | Available only while the switch is on. Its input schema has no properties |
| `fixture.switch.set` | Turns the switch on or off |
| `fixture.flags` | Returns its input. The input has one property for each kind of command-line flag. Only the `cli` target can use it |
| `fixture.raw` | Returns its input. The input schema has no top-level `properties` member. Only the `cli` target can use it |
| `fixture.note` | Returns its input. The input schema is a `$ref` to the type `Note`, with a `description` beside it. Only the `cli` target can use it |
| `fixture.document` | Returns the `text` of its input. Its output schema is a [document output](surfaces/cli.md#documents) with the media type `text/plain`. It is read-only. Only the `cli` target can use it |
| `fixture.read` | Returns its input. Its `text` is a [document input](surfaces/cli.md#standard-input) with the media type `text/plain`, and its `data` is an object. It is read-only. Only the `cli` target can use it |
| `fixture.pages` | Returns the page of the items `{ "n": 1, "parity": "odd", "tags": [] }` to `{ "n": <count>, "parity": ..., "tags": [...] }` that match the [filters](extensions/filters.md) of `where`, after the cursor: with a cursor `c`, the page starts after `n = c`. `parity` is `"even"` or `"odd"`. `tags` holds `"three"` when `n` is a multiple of 3 and `"five"` when `n` is a multiple of 5, in that order. A page has `limit` items, from 1 to 10, and 10 when the input has no `limit`. Its `nextCursor` is `String(n)` of its last item, or `null` on the last page. `where` has the schema that the catalog libraries write for the item schema. `count` is an integer from 0 to 100. It is a [page output](surfaces/cli.md#pages). It is read-only. The `app` target cannot use it |
| `fixture.signal` | Gives an occurrence of `fixture.watch` with `{ "key", "value" }` to each subscription that watches its `key`. Returns `{ "delivered": <number> }`: the number of these subscriptions |
| `fixture.watching` | Returns `{ "keys": [...] }`: the keys of the subscriptions to `fixture.watch` that are active now, one entry for each subscription. It is read-only |

| Event | Behavior |
| --- | --- |
| `fixture.ticks` | Gives the occurrences with the data `{ "n": 1 }` to `{ "n": <count> }`, then is complete. The `eventId` and the `cursor` of each occurrence are `String(n)`. With a cursor `c`, it starts at `n = c + 1`. With a `gap` `g`, the occurrence `n = g` has `"truncated": true`, as if the source skipped occurrences before it. It ignores `maxAgeMs`. `count` is an integer from 0 to 100. `key` changes nothing: it gives the subscriptions of each test their own input, so that the poll leases of one test, or of an earlier run, never have the key of another test |
| `fixture.watch` | Gives an occurrence each time that `fixture.signal` gets its `key`. It never ends by itself. With a `marker`, it writes a file at that path when the subscription starts |
| `fixture.broken` | Gives the occurrence `{ "n": 1 }`, then fails with a defect |
| `fixture.echoes` | Gives one occurrence whose data is its input, then is complete. The input schema has no top-level `properties` member. Only the `cli` target can use it |
| `fixture.secret` | Only the `app` target can use it. It never gives an occurrence |

The `cli` target has twenty-one [aliases](surfaces/cli.md#aliases). Its default alias is `quick`. The group `notes` has a one-word alias and two two-word aliases. The group `shout` has only a two-word alias. The alias `fixture` is the prefix default of the shared prefix `fixture`. The aliases `pick`, `steps`, `ticks-to`, `page` and `read` take [positional arguments](surfaces/cli.md#positional-arguments):

| Alias | Capability | Fixed input | Positional arguments |
| --- | --- | --- | --- |
| `say` | `fixture.echo` | None | None |
| `--hello` | `fixture.echo` | `{ "text": "hello" }` | None |
| `quick` | `fixture.flags` | `{ "mode": "fast" }` | None |
| `fixture` | `fixture.flags` | `{ "mode": "slow" }` | None |
| `raw` | `fixture.raw` | None | None |
| `release` | `fixture.release` | None | None |
| `held-keys` | `fixture.held` | None | None |
| `fixed-note` | `fixture.note` | `{ "text": "fixed" }` | None |
| `ticks` | The event `fixture.ticks` | `{ "count": 2 }` | None |
| `broken-ticks` | The event `fixture.broken` | None | None |
| `echoes` | The event `fixture.echoes` | None | None |
| `notes` | `fixture.raw` | None | None |
| `notes add` | `fixture.note` | None | None |
| `notes loud` | `fixture.note` | `{ "loud": true }` | None |
| `shout hello` | `fixture.echo` | `{ "text": "HELLO" }` | None |
| `pick` | `fixture.flags` | None | `mode`, then `label` |
| `steps` | `fixture.flags` | `{ "mode": "fast" }` | `steps`, a repeated argument |
| `ticks-to` | The event `fixture.ticks` | None | `count` |
| `page` | `fixture.document` | None | `text` |
| `read` | `fixture.read` | None | `text` |
| `pages` | `fixture.pages` | None | None |

All the sessions of one provider share the calls that hold and the subscriptions to `fixture.watch`. Thus `fixture.held` and `fixture.watching` through one request give the keys of other requests, and `fixture.signal` reaches the subscriptions of other requests. A provider that serves the CLI surface MUST write the file of a `marker`, for `fixture.hold` and for `fixture.watch`, and MUST delete it when the call or the subscription ends. Other providers MAY ignore `marker`.

The switch MUST be on when the tests start. The implementation gives no MCP instructions of its own, so its MCP instructions are the `description` of the fixture.

The `mcp` target names the [skill](surfaces/mcp.md#skills) `fixture-guide`, and the `mcp-other` target names the skill `fixture-other`. The files of each skill are in the directory [`packages/cli/conformance/mcp-skills/<name>/`](../packages/cli/conformance/mcp-skills), which the npm package `@acid-cat/cli` also holds. The application of the implementation gives the files of both skills, byte for byte. `fixture-guide` has a `SKILL.md`, a text file and a file that is not UTF-8. An implementation serves the `mcp` target to `acid-cat conform`, so the MCP server serves `fixture-guide` and not `fixture-other`.

## `acid-cat conform`

```sh
acid-cat conform --mcp <url> [--mcp-handshake] --mcp-stdio "<command>" --http <base url> --cli "<command>" --webmcp <page url> \
  [--poll-buffer <n>] [--poll-lease-mcp <url> --poll-lease-ms <ms>] [--webhook-principal <name> --webhook-cert <file> --webhook-key <file>] \
  [--webhook-other-principal <name>] [--webhook-min-ttl-ms <ms>] [--webhook-max-ttl-ms <ms>] [--webhook-max-subscriptions <n>]
```

Give one or more surfaces. `--mcp` tests the MCP surface through HTTP, and `--mcp-stdio` tests it through stdio. For each surface, `acid-cat conform` tests the rules above. It uses the official MCP client for MCP, and sends requests that a client never sends to test rejections. With `--mcp-handshake`, it also tests the `initialize` handshake of revision `2025-11-25` through HTTP. For MCP through stdio, it starts the server as a process. It tests the session with revision `2026-07-28` and with the `initialize` handshake of revision `2025-11-25`. It also tests the changes of the tools, lines that are not JSON, and the end of standard input. The property-based tests through stdio cancel calls with `notifications/cancelled`. For WebMCP, it opens the page in a browser, gives the page a test host as `modelContext`, and calls the tools that the page registers. For the CLI, it interrupts a call, examines the exit code, and waits until the call deletes its marker file. It tests that a first argument `--` is ignored, and that `call` of an id outside the target with input that is not JSON exits with code 2, the code of an unknown id. It also tests that an unknown command, a shared prefix alone, an unknown flag and input that is not valid write nothing to standard output, through the commands and through `watch`, and that `watch` with no event id writes nothing to standard output. For events, through HTTP, MCP with each transport and the CLI, it tests the list of the events, the call failures before the first occurrence, the form, the data and the order of the occurrences, an occurrence with `truncated: true` in the form of each surface, the cursor, each end of a subscription, and cancellation. Through MCP, it also tests `server/discover`, `events/list` with the delivery modes of the server, the subscription id of each message, two subscriptions at the same time, and a `maxAgeMs` that is not valid. It tests the `heartbeatMs` that each `notifications/events/active` grants: the grant for a suggestion below 1000, above 60 000 and between them, a heartbeat after the grant of 1000, which must come no sooner than 1000 ms after the request and before the deadline (see [The silence before a heartbeat](#the-silence-before-a-heartbeat)), and the error `-32602` for a suggestion that is not valid. Through MCP over HTTP, it tests the [headers](surfaces/mcp.md#headers) of `tools/call` and `events/stream`: a missing or wrong `Mcp-Method`, `Mcp-Name` or `Mcp-Param-{Name}` header gets the status 400 and `-32020`, a value in the base64 form is decoded and keeps a leading U+FEFF, and an absent argument needs no header. Its own requests mirror each annotated argument of the fixture into its header. With `--mcp-handshake`, it tests that `initialize` declares neither the events extension nor the skills of the target. Through MCP with each transport, it tests the [skills](surfaces/mcp.md#skills) of the `mcp` target: `server/discover` declares `resources` and the skills extension, `skills/list` gives `fixture-guide` with its frontmatter, the size and the digest of each file agree with the bytes that `resources/read` gives, `skills/get` gives the entry of `skills/list`, and `resources/list` gives each file. It tests that `fixture-other`, the skill of the `mcp-other` target, is not in `skills/list`, and that `resources/read` and `skills/get` of its URI get the same code and the same message as the URI of a skill that does not exist. Through MCP over HTTP, it also tests that `resources/read` with an `Mcp-Name` header that is not `params.uri` gets the status 400 and `-32020`. Through MCP over stdio, it tests that `initialize` declares no skills. `checkMcpSkills` of `@acid-cat/cli` runs these checks against an MCP server through HTTP for any catalog and target. For a target with no skill, it tests that `server/discover` declares neither `resources` nor the skills extension, and that `skills/list` gets the error `-32601`. Through the CLI, it also tests `watch --cursor`, a `--max-age-ms` that is not valid, a flag value that starts with `-` in the form `--name=value` and as the next argument, `--cursor` as the value of a flag of the input of `watch` and of an alias of an event, `watch` of an event outside the target, alone and with `--help`, which fails as `unknown-capability` with exit code 2, a flag that takes a value with no argument after it, and a `--` after the value of a flag of `watch`, which exit with code 3, the usage of each event, the help of a command, an alias and an event, the help of a command and of an event with `--help` after a `--`, the command list of a shared prefix with `--help` on standard output, and alone or with a flag that is not `--help` on standard error, and each alias: its call, its fixed input, a flag of a property of the fixed input, the input as JSON text, an argument to an alias of a capability with no input, a fixed input of an input schema that is a `$ref` with other members, an alias of an event with its cursor, `--max-age-ms`, the flags of the input of its event, a flag value in the form `--name=value`, the input as JSON text and a defect after an occurrence, the default alias with no arguments and with flags, `--help` with a default alias, which writes the help and does not run the alias, and the usage of each alias in `list`. For the groups of aliases, it tests the call of a two-word alias with its fixed input and its flags, `--help` after a two-word alias, the one-word alias of a group with no argument and with the input as JSON text, and that the first word of a group with no one-word alias alone, and a second word that is not the second word of an alias of the group, write nothing to standard output and exit with code 2. For the prefix default `fixture`, it tests the alias with no argument and with flags, a command under the prefix, such as `fixture echo`, and that a word after it that names no command writes nothing to standard output and exits with code 2. For the positional arguments, it tests a call of `pick` with flags before, between and after its values, a value that fills the next argument whose property is not a flag, a flag value that starts with `-`, in the form `--name=value` and as the next argument, the repeated argument of `steps` with values and with none, the alias of an event `ticks-to` with its value before and after `--cursor` and its value, `--help` after a value, and that a missing required argument, a value with no argument to fill, a value that is not valid for its property or for the items of a repeated argument, and an argument that starts with `-` write nothing to standard output and exit with code 3. For the [document outputs](surfaces/cli.md#documents), it tests that `fixture.document` writes its text to standard output byte for byte, with exit code 0, through its command, the alias `page` and `call`, for a text with a quote, a backslash, a line feed inside, text that is not ASCII and no line feed at the end, and for the empty text. It also tests that `list` gives `mediaType` only for `fixture.document`, and that its input that is not valid writes nothing to standard output and exits with code 3. For the [page outputs](surfaces/cli.md#pages), it tests that `fixture.pages` with `count` 25 writes one value with the items 1 to 25 and `nextCursor: null`, through its command, the alias `pages` and `call`, that a `limit` of 7 and of 13 writes the first 7 and 13 items with the `nextCursor` of the last page, also through `call`, that a `cursor` of 20 writes the items 21 to 25, and that a `limit` of 0 writes nothing to standard output and exits with code 3. For the [filter flags](surfaces/cli.md#filters), it tests that `--where parity=even`, `--where=parity!=even`, `--where n=3,5`, two values `parity=odd` and `n!=1,3`, and JSON text of the array give the items that match, across the pages, through the command, the alias `pages` and `call`, that the help of `fixture pages` and of the alias `pages` ends with the filter list, and that `--where color=red`, `--where n>=3`, `--where parity=blue` and `--where parity=` write nothing to standard output, name the field or the operator on standard error and exit with code 3. For [standard input](surfaces/cli.md#standard-input), it gives standard input to the program. It tests that `-` and `=-` as the value of `--extra` of `fixture flags` give the outcome of the same JSON text in the argument, that `-` as the value of `--text` of `fixture read` and of the alias `read` gives the text of standard input byte for byte, for a text with a quote, a backslash, a line feed and text that is not ASCII, a text with a line feed at the end, and the empty text, that `-` as the value of `--text` of `fixture echo` is the text `-` with an empty standard input and with a standard input that never ends, that a command with no value `-` ends with a standard input that never ends, that the input `-` of `call fixture.raw`, `raw`, `notes`, `watch fixture.echoes` and `echoes` gives the outcome of the same JSON text in the argument, that `not json` on standard input gives the outcome of `not json` in the argument, that two values `-` in one call with a standard input that never ends, and standard input that is not UTF-8, write nothing to standard output and exit with code 3, and that an error beside a value `-` gives at once, with a standard input that never ends, the exit code, the standard output and the standard error of the same command line with a valid value in place of `-`: `call` of an id outside the target, a missing required flag, an unknown flag and a value that does not have the form of its flag, of `fixture read` and `fixture flags`, a missing required argument of the alias `read`, an argument too many for `raw` and `watch fixture.echoes`, and a `--max-age-ms` that is not valid for the alias of an event `echoes`.

Through MCP with each transport and through HTTP, it tests that `fixture.pages` with `count` 25 answers one page: the items 1 to 10 and `nextCursor: "10"`, and with the filter `parity = even` the items 2 to 20 and `nextCursor: "20"`.

Through MCP over HTTP and through HTTP, it tests that `fixture.pages` with `{"count": 25.0, "limit": 1.0, "where": [{"field": "n", "op": "=", "values": [2.0, 4.0]}]}` answers the same page as with the integers: the item 2 and `nextCursor: "2"`. With `{"count": 2.5}`, the call fails with `invalid-input` through HTTP, and with an error result through MCP.

Through MCP with each transport, it tests [poll delivery](surfaces/mcp.md#poll) when `events/list` gives `poll`. If not, it gives a warning, and `events/poll` must answer `Unsupported`. It tests each row of the table of poll requests, the form of each result, `maxEvents` and `hasMore`, the failures before the first occurrence, which start no lease, and the error `-32603` after a defect. The lease time of the deployment must be longer than the deadline, because each check uses a lease for its whole time. Two rules depend on settings of the deployment, so conform tests them only when it gets these settings. `--poll-buffer <n>` gives the size of the buffer, from 1 to 97: conform tests a cursor older than the buffer. `--poll-lease-mcp <url>` gives a second MCP server through HTTP, and `--poll-lease-ms <ms>` gives its lease time, which must be shorter than the deadline: conform tests there that a lease with no poll ends, and cancels its subscription. While it waits until the subscription of the lease is active, each poll renews the lease.

Through MCP over HTTP, conform requests the URL of the server and `/server-card`. When it gets 200, it tests the [Server Card](surfaces/mcp.md#server-card): the JSON Schema of the Server Card extension accepts the card, the card has one remote with the URL of the server, the version of `server/discover` and the revisions that the server serves, the headers, the answer 304 to `If-None-Match` with the same headers and `ETag`, the answer 204 to `OPTIONS` with no `ETag`, signing keys with no private member, and egress ranges in CIDR text. With another status, it tests no card.

Through MCP over HTTP, with `--webhook-principal`, `--webhook-cert` and `--webhook-key`, it tests [webhook delivery](surfaces/mcp.md#webhook). It runs an HTTPS receiver on `127.0.0.1` with the certificate and the key. For the test, the deployment trusts the certificate, allows deliveries to private addresses, and gives the principal `<name>` to a request with the header `Authorization: Bearer <name>`. conform tests `Forbidden` with no principal, the checks of the URL and the secret, the verification, the result of `events/subscribe` and its subscription id, the headers, the signature and the body of each delivery, their order, a renewal with a new secret, `events/unsubscribe`, a retry after a status 500, a 410, the control message `gap` before an occurrence with `truncated: true`, the control message `terminated`, and the lifetime that the server grants for a `ttlMs` below the minimum, above the maximum, `null` and absent. The deadline must be longer than the first wait before a retry. `--webhook-min-ttl-ms` and `--webhook-max-ttl-ms` give the lifetimes of the deployment; the defaults are those of the specification. The maximum lifetime must be longer than the deadline, because each check uses a subscription for its whole time. With `--webhook-min-ttl-ms`, which must be shorter than the deadline, conform also tests that a subscription with no renewal ends at the end of its lifetime. While it waits until the subscription is active, each `events/subscribe` renews the subscription. With `--webhook-max-subscriptions <n>`, it tests `ResourceExhausted` for a new subscription over the limit, and that a renewal still works. With `--webhook-other-principal <name>`, a second principal that the deployment gives to `Authorization: Bearer <name>`, the test of the limit fills the subscriptions of that principal, which no other test uses, and tests that the first principal can still subscribe. A server that does not list `webhook` must answer `events/subscribe` and `events/unsubscribe` with `Unsupported`. When the card of the server has signing keys, conform also tests that each request has one `v1a,` signature for each key, after the `v1,` signatures, and that each one verifies with the key at the same position. With or without signing keys, conform tests that each request has one `v1,` signature for each secret that signs it, and no signatures other than these `v1,` and `v1a,` signatures. Through WebMCP, the tools must be exactly the available capabilities of the target, so no event is a tool. Through MCP, with each transport, and through HTTP, property-based tests examine two guarantees of [Invocation](invocation.md#cancellation-and-concurrency) with random sets of calls: each call gets exactly its own outcome, and the cancellation of one call does not change other calls.

The tests wait for states that they can observe, not for times. Before a test cancels a call to `fixture.hold`, it waits until `fixture.held` gives the key of the call. For the CLI, it waits until the marker file exists, then it sends the interrupt. A cancelled call passes only if it ends with the cancellation of its surface:

- through MCP or HTTP: the call failure `cancelled`, or the client stops the call itself;
- through WebMCP: a rejection with the name `AbortError` and the kind `cancelled`;
- through the CLI: the process exits with the code 130.

Through MCP, HTTP and WebMCP, the key of the cancelled call must then leave `fixture.held`. Through the CLI, the marker file of the cancelled call must then go away. A program can exit with the code 130 when a call does not stop ([CLI surface](surfaces/cli.md#commands)), so the exit code alone does not show that the call ended. Each call that a test does not cancel must hold until the test releases it, then return its own key.

A test of a subscription to `fixture.watch` waits in the same way. Before it calls `fixture.signal` or cancels the subscription, it waits until `fixture.watching` gives the key of the subscription. For the CLI, it waits until the marker file exists, then it sends the interrupt. Through MCP and HTTP, the key of a cancelled subscription must then leave `fixture.watching`, and the other subscriptions must still get their occurrences. A poll lease, a webhook subscription that ends, and a subscription that fails its verification must also leave `fixture.watching`. A test of poll delivery reads a lease until the result that it expects comes: each poll renews the lease, and the test never waits for a time. A test of webhook delivery waits until its receiver gets the requests that it expects. Through the CLI, the process must exit with the code 130, and write nothing to standard error. The marker file of the subscription must then go away.

Each test has one deadline: `--deadline`, in milliseconds, 30 seconds by default. A test that does not settle before its deadline fails with "did not settle". A property-based test has the deadline for each of its runs, so the number of runs does not depend on the speed of the computer. The test then stops its calls, kills the command line that it started, and releases each key that it used. This cleanup has a deadline of the same length, so `acid-cat conform` always ends. The deadline never makes a test pass.

A test that a SHOULD rule fails gives a warning, not an error. Tests that need access to the code, for example of internal logs, are not part of conformance.

### The silence before a heartbeat

The MCP surface sends a heartbeat when the server has sent nothing on the stream for the granted `heartbeatMs`. A client relies on this rule to know that a quiet stream is alive. A heartbeat that comes early harms no client. A client also cannot measure the silence of the server exactly: it sees only when it reads each message, and it reads a message late when its process does not run or runs other work first.

So, over a connection, conform checks only what a client can see, and never fails a correct server: the heartbeat comes before the deadline of the test, and no sooner than `heartbeatMs` after conform sent the request, less 1 ms for the resolution of timers. The server cannot be silent for longer than the time since the request.

The exact interval, `heartbeatMs` after the last message of the stream, is a property of each core. Each core tests it with a clock that the test controls: no heartbeat 1 ms before `heartbeatMs` of silence, a heartbeat at `heartbeatMs`, and the silence counts from the last message, not from the start of the stream.
