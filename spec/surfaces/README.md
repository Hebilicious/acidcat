# Surfaces

A **surface** is one way for clients to reach a target: MCP, WebMCP, the command line (CLI), HTTP, or a language such as TypeScript or Rust. AcidCat serves one catalog through many surfaces. Each surface serves the [catalog of a target](../catalog.md#the-catalog-of-a-target), and the document of each surface tells how. One surface works for every catalog.

- A **protocol surface** is on the network or in a terminal, for example MCP or the command line. Any language can implement it.
- A **language surface** is in code, for example TypeScript or Rust. Each language surface follows the [programmatic surface](programmatic.md), the contract with no language. The language surface tells how a handle, a call, an outcome, an observable value and a cancellation look in its language. Applications use language surfaces.

A target lists its surfaces, and it can use more than one. For example, a web page can use `typescript` and `webmcp`.

## What a surface document tells

Each surface document MUST tell:

1. **Names.** How an id becomes a surface name. The name comes only from the id.
2. **Input.** How a client gives the input.
3. **Outcomes.** How each outcome and each [kind of call failure](../invocation.md#call-failures) looks. The client MUST be able to identify each one.
4. **Listing.** How a client finds the capabilities of the target, and their [availability](../invocation.md#availability).
5. **Cancellation.** How a client cancels a call.

It MAY also tell how a client observes [state](../invocation.md#state), how the surface uses `readOnly`, `destructive` and `idempotent`, and which [extensions](../extensions/README.md) it supports.

A surface SHOULD serve [events](../events.md) if its protocol can send messages that the client did not request one by one, for example a stream. A surface that serves events MUST tell:

1. **Listing.** How a client finds the events of the target.
2. **Subscribing.** How a client gives the id, the input and the cursor, and how each call failure before the first occurrence looks.
3. **Occurrences.** How each occurrence looks.
4. **Ending.** How the client sees each [end](../events.md#ending) of a subscription.
5. **Cancellation.** How a client cancels a subscription.

A surface that does not serve events MUST say so.

A surface serves the catalog of its target and nothing more. It has no list of capabilities of its own: it gets everything from the application's definitions, so a new capability or a new event needs no change to the surface. A surface does not read the catalog file at run time (see [Build time and run time](../catalog.md#build-time-and-run-time)). A protocol surface MAY use a two-tier design: a fixed generic protocol schema that works for every catalog, paired with optional build-time typed schema generation from the catalog (such as the [Cap'n Proto surface](capnp.md#two-tier-model)).

## Remote surfaces

A remote surface serves clients through the network.

### Shared rules

- **Limits.** The deployment sets message and payload size limits. The surface MUST enforce limits as bytes arrive and MUST reject messages that exceed them before opening a session or dispatching a call.
- **Pre-session refusal.** After transport screening, the deployment MAY refuse a request or connection before opening a session, for example when it does not know the caller. The refusal message MUST show no internal data. No capability runs, and no subscription starts.
- **Graceful close.** When the deployment stops a server, the server MUST end each open subscription as complete, in the form of its surface, before it closes the connection. The client then sees the normal end of the stream, not a broken connection. The server SHOULD let each call in progress give its outcome to the client.

### HTTP surfaces

Before an HTTP remote surface opens a session or reads the protocol, it MUST reject a request if:

- the surface does not accept its method;
- its `Origin` header gives an origin that the deployment does not allow;
- its media type is not the media type of the protocol;
- its body is longer than the limit of the deployment. Count the bytes as they arrive. Do not trust `Content-Length`;
- its body is not valid UTF-8, for a text protocol.

Each HTTP surface document gives its status codes, and tells whether the surface accepts requests that have no `Origin` header.

When a deployment allows one or more origins, a remote surface through HTTP answers Cross-Origin Resource Sharing (CORS) requests:

- **Preflight.** For an `OPTIONS` request with an `Origin` header: if the deployment allows that origin, the surface MUST answer with status 204 and an empty body before checking `Content-Type`, reading the body, or authenticating the caller. The response MUST include `Access-Control-Allow-Origin` set to that origin, `Access-Control-Allow-Methods`, `Access-Control-Allow-Headers`, `Access-Control-Expose-Headers`, and `Vary` containing `Origin` and `Access-Control-Request-Headers`. If the deployment does not allow that origin, the surface MUST reject the request with 403, `Cache-Control: no-store`, and no `Access-Control-Allow-Origin` header. An `OPTIONS` request with no `Origin` header is not a CORS preflight and follows the normal method check (405).
- **Allowed headers.** On a preflight response, if the request has `Access-Control-Request-Headers`, the surface echoes its valid HTTP header name tokens (RFC 9110, section 5.6.2) in `Access-Control-Allow-Headers`. Otherwise, it uses the surface's default list.
- **Credentials.** By default, the surface omits `Access-Control-Allow-Credentials` and exposes `*`. A deployment can set a list of response header names to expose. Ignore invalid names and `*` in this list. If no names remain, use the default. When the deployment enables credentials, preflight and actual responses for an allowed origin MUST include `Access-Control-Allow-Credentials: true` and an explicit list in `Access-Control-Expose-Headers`. The default list in this mode is `Content-Disposition, ETag, Retry-After, WWW-Authenticate, X-AcidCat-Verdict, X-Attachment-SHA256, X-Request-Id`. The origin check still applies.

- **Actual responses.** For any non-preflight request whose `Origin` header is allowed (including errors, refusals, rejections, and streams), the response MUST include `Access-Control-Allow-Origin` set to that origin, `Access-Control-Expose-Headers`, and `Vary` containing `Origin`. For a request with no `Origin` header when the deployment allows one or more origins, the response MUST include `Vary` containing `Origin` and MUST NOT include `Access-Control-Allow-Origin`.

When an HTTP deployment refuses a request before opening a session, the answer has a status that the deployment chooses, such as `401` or `403`, the media type `application/json`, and the body `{ "message" }`.

### Binary stream surfaces

A binary stream remote surface runs over a framed binary transport such as TCP with TLS 1.3 or a Unix domain socket, or optionally over WebSocket binary frames. Before it dispatches protocol messages, it MUST enforce:

- **Message size limit.** Reject any frame or message that exceeds the deployment's byte limit before allocating the full buffer, and close the connection.
- **Decoder resource limits.** Enforce structural decoding limits (such as Cap'n Proto word traversal limits and nesting depth limits) on every incoming message to prevent amplification attacks.
- **Peer or bootstrap authentication.** Authenticate the caller through transport peer identity (such as TLS client certificates or Unix socket credentials) or through a bootstrap gate capability before opening a session.
- **WebSocket origin screening.** HTTP `Origin` and CORS checks do not apply to raw TCP or Unix domain sockets. When a binary stream surface is carried over WebSocket upgrade, the HTTP upgrade request MUST apply the `Origin` rules above.

## Surfaces in this specification

| Name | Kind | What clients use | Events |
| --- | --- | --- | --- |
| [`typescript`](typescript.md) | Language | Handles in TypeScript and JavaScript | Async iterables |
| [`rust`](rust.md) | Language | The functions of a session in Rust | `Occurrences`, read with `next` |
| [`go`](go.md) | Language | The methods of a session in Go | `Occurrences`, read with `Next` |
| [`blood`](blood.md) | Language | The functions of a linear `Session` with `AppBackend` in Blood | `Occurrences`, read with `next` |
| [`webmcp`](webmcp.md) | Protocol | WebMCP tools in a web page | None |
| [`mcp`](mcp.md) | Protocol | An MCP server through HTTP, or through standard input and output | The MCP events extension |
| [`cli`](cli.md) | Protocol | A command line | `watchEvent`, with one line of JSON for each occurrence |
| [`http`](http.md) | Protocol | JSON or binary Cap'n Proto (`application/capnp`) through HTTP | Server-sent events and WebSockets |
| [`capnp`](capnp.md) | Protocol | Cap'n Proto RPC over TLS 1.3, Unix sockets, or WebSocket binary frames | `EventSink` streams with bounded buffering |

You can write other surfaces to the same rules, for example for Swift, Kotlin or gRPC. A language surface for another language maps the [programmatic surface](programmatic.md). Give a new surface a prefixed name, such as `acme:swift`.

An API whose design you want to control, such as a GraphQL API, is application code. Build it on a language surface, with the library you prefer, and keep the HTTP surface for generic access to the capabilities. A GraphQL subscription comes from an event: the TypeScript surface gives an async iterable, which is the source of a GraphQL subscription through WebSockets or server-sent events.

[`examples/aircon`](../../examples/aircon/README.md#apis) builds APIs with GraphQL, Cap'n Web and Elysia, each beside the HTTP surface, and an MCP server beside the MCP surface. Its GraphQL API has a subscription to `aircon.status.changed`.
