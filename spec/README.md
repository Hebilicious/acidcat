# AcidCat specification

An application describes what it can do in one JSON document, the **catalog**. AcidCat serves one catalog through many **surfaces**: a command line, an MCP server, an HTTP API, WebMCP tools in a web page, or handles in code. A **target** is a group of clients, and the catalog says which capabilities and events each target can use. A **provider** runs the operations. A **core** runs the providers and serves the surfaces of each target. Clients use the surfaces: a web app, a desktop widget or a mobile app uses handles in code, and an AI agent uses an MCP server.

```
                 catalog (JSON)
     what the application can do, and for whom
                       │
        ┌──────────────┼───────────────┐
     provider       targets         surfaces ──── clients
  runs the         who can use     CLI, MCP,      web, mobile,
  operations       what            HTTP, code     agents, …
```

The specification does not depend on a language or a library. Each surface depends on the specification, never the reverse.

## Documents

| Document | Contents |
| --- | --- |
| [Catalog](catalog.md) | Targets, capabilities, events, ids, schemas, types, the catalog of a target, canonical form |
| [Invocation](invocation.md) | Outcomes, availability, sessions, cancellation, concurrency, state |
| [Events](events.md) | Subscriptions, occurrences, ending, resuming |
| [Surfaces](surfaces/README.md) | Rules for all surfaces, and the surfaces this specification defines (`typescript`, `rust`, `go`, `blood`, `webmcp`, `mcp`, `cli`, `http`, `capnp`) |
| [Programmatic surface](surfaces/programmatic.md) | The contract of every language surface: handles, calls, outcomes, observable values, cancellation, event handles |
| [Extensions](extensions/README.md) | Optional conventions: attachments, pagination, filters |
| [Conformance](conformance.md) | What makes a catalog, a provider and a surface conform |

[`examples/aircon/catalog/aircon.pkl`](../examples/aircon/catalog/aircon.pkl) is a complete catalog for an air conditioner. [`schemas/`](../schemas) has the JSON Schemas for catalogs, outcomes and occurrences.

## Vocabulary

Every document uses these terms with these meanings.

| Term | Meaning |
| --- | --- |
| **Catalog** | The JSON document that lists an application's capabilities, events and targets. See [Catalog](catalog.md) |
| **Capability** | One operation that a client can do, for example `aircon.power.set` |
| **Event** | A kind of thing that happens in the application and that clients can follow, for example `aircon.status.changed`. See [Events](events.md) |
| **Scope** | A named permission that the application checks with the context of a session |
| **Guard** | A check that can stop a call or subscription before the provider starts |
| **Id** | The name of a capability or an event: segments with dots between them. Each surface makes its names from the id, for example a command or a tool name |
| **Namespace** | The first segment of an id |
| **Verdict** | The decision of a handler that a check passed or found a problem. See [Verdicts](invocation.md#verdicts) |
| **Failure** | A result that says why a capability did not do the operation, for example `Offline` |
| **Target** | A group of clients, and what they can use: for example `app`, `cli` or `mcp`. The catalog lists the surfaces of each target. The **catalog of a target** is the part of the catalog that the target can use. It is itself a catalog. See [Targets](catalog.md#targets) and [The catalog of a target](catalog.md#the-catalog-of-a-target) |
| **Audience** | The targets that can use a capability, an optional input property or an event. A capability or an event with no audience is available to no target |
| **Surface** | One way for clients to reach a target: MCP, WebMCP, the command line (CLI), HTTP, or a language such as TypeScript or Rust. AcidCat serves one catalog through many surfaces. The specification of each surface tells how it serves the catalog of a target. A **protocol surface** is on the network or in a terminal, for example MCP or the CLI. A **language surface** is in code, for example TypeScript or Rust. The **programmatic surface** is the contract of every language surface, with no language. See [Surfaces](surfaces/README.md) and [Programmatic surface](surfaces/programmatic.md) |
| **Document output** | A string output schema with `contentMediaType`. See [CLI surface](surfaces/cli.md#documents) |
| **Page output** | An output with an array `items` and `nextCursor`, for an input with a string `cursor`. On the command line, the **total** is the `limit` of the input, and the program writes the items of every page in one value. See [CLI surface](surfaces/cli.md#pages) |
| **Filter** | An item of the input property `where`: a field of the items, the op `=` or `!=`, and values. A filter keeps the items whose field is or contains one of the values (`=`), or none of the values (`!=`). The **filterable fields** are the fields whose schema is an `enum` of strings, a string, an integer, a number, a boolean, a nullable form of one of them, or an array of one of them. On the command line, the **filter flag** `--where` takes one filter in each value, such as `mode=cool,dry`. See [Filters](extensions/filters.md) and [CLI surface](surfaces/cli.md#filters) |
| **Output view** | A named selection from the value of a successful call, with a media type. See [Output views](catalog.md#output-views). |
| **Document input** | A property of an input schema whose flag takes text, with the rules of a document output. Its flag takes the value `-`, which reads standard input. See [CLI surface](surfaces/cli.md#standard-input) |
| **Attachment input** | A property of an input schema whose schema has `type: "string"` and `format: "acidcat-attachment"`. On the command line, its flag takes a file path or `-`. See [Attachments](extensions/attachments.md) and [CLI surface](surfaces/cli.md#attachments) |
| **Attachment store** | A pluggable streaming store that holds binary attachments by handle and owner. See [Attachments](extensions/attachments.md#storage) |
| **Alias** | A short command-line name for a capability or an event. A **command alias** is one or two words; a **flag alias** is `--` and one word. Command aliases with the same first word form a **group**. A command alias whose name is a shared prefix of commands is the **prefix default** of that prefix. The **fixed input** of an alias is the part of the input that the alias always gives. The **positional arguments** of an alias are properties that it takes as **positional values**, with no flag name; the last can be a **repeated argument**. The **default alias** runs when the command line gets no command. See [CLI surface](surfaces/cli.md#aliases) |
| **Flag set** | A top-level object property of a capability's input schema whose child properties appear as command-line flags under the property's CLI name, declared in `options.cli.flagSets`. See [CLI surface](surfaces/cli.md#flag-sets) |
| **Skill** | A directory of files that tells an agent how to do a task, with a `SKILL.md` at its root, as the [Agent Skills specification](https://agentskills.io/specification) tells. The catalog names the skills of each target, and the application gives their files. See [MCP surface](surfaces/mcp.md#skills) |
| **Transport** | How a protocol surface carries messages between a client and a server, for example HTTP, or a process's standard input and output (stdio) |
| **Provider** | The code that does the operations |
| **Forward** | To give a call or a subscription to a second provider, and give its outcome or its occurrences to the client. See [Forwarding](invocation.md#forwarding) |
| **Core** | A library that implements this specification in one language. It runs the providers and serves the surfaces of each target. A program can follow this specification without a core |
| **Client** | A program or a person that calls capabilities through a surface |
| **Session** | One period in which one client calls the capabilities of one target and follows its events. It holds the client's identity. It opens, and later it closes |
| **Invocation** | One call: an id and an input go in, one outcome comes out. See [Invocation](invocation.md) |
| **Outcome** | How a call ends: a **value**, a **failure** or a **call failure** |
| **Availability** | Whether a capability can run now in a session. When it cannot, the availability gives a reason |
| **Subscription** | One client following one event with one input. It ends once: complete, cancelled, or with a call failure |
| **Occurrence** | One thing that happened, which a subscription delivers to its client. Its `data` matches the event's payload schema |
| **Cursor** | A string that marks a position in an event's occurrences. A client gives it to resume a subscription. In the [pagination convention](extensions/pagination.md), it marks where the next page starts |
| **State** | A value of a capability that clients can observe, for example the temperature of a room |
| **Handle** | What a language surface gives for one capability. Through it, a client reads the availability and the state of the capability, and calls it. An **event handle** is what a language surface gives for one event. Through it, a client subscribes to the event. See [Programmatic surface](surfaces/programmatic.md) |
| **Observable value** | A value that changes, in a language surface. A client reads the latest value, the **snapshot**. The surface tells the client after the value changes. The client can miss a value between two reads. State is an observable value, and availability usually is one. See [Programmatic surface](surfaces/programmatic.md#observable-values) |
| **External call** | A call through a handle with an input that is not trusted. The handle validates the input. A **typed call** takes an input that is already decoded into the types of the language. An **external subscription** and a **typed subscription** are the same for an event handle |
| **Language-surface adapter** | A process that translates JSON-line commands on standard input to one core's language surface and writes raw JSON-line observations to standard output, so `acid-cat conform` tests the language surface from outside. See [Conformance](conformance.md#language-surfaces) |

## Conventions

- MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119. All other text explains or gives examples.
- Sections titled "Design notes" are not normative.
- Schemas in a catalog are JSON Schema 2020-12.
