# github.com/Hebilicious/acidcat/packages/core-go

The Go core for AcidCat. Declare capabilities and events once in Go, write the catalog from code or generate declarations from a catalog file, and serve the [Go surface](../../spec/surfaces/go.md), the [MCP surface](../../spec/surfaces/mcp.md) (HTTP and stdio, with push, poll, webhook delivery, skills, headers and Server Card), the [HTTP surface](../../spec/surfaces/http.md) (JSON, server-sent events and multiplexed WebSockets), the [Cap'n Proto surface](../../spec/surfaces/capnp.md) (`capnpapi`, pure Go over TCP+TLS 1.3, Unix sockets and WebSocket binary framing) and the [CLI surface](../../spec/surfaces/cli.md).

`core-go` has no WebMCP surface, because WebMCP runs in a web page.

## Input fields by target

Use `.Audience("cli", "mcp").InputPropertyAudience("strict", "cli")` on a capability to give only the CLI target the optional `strict` field. Use a pointer or a JSON tag with `omitempty` for this field in a Go input struct. The MCP tool omits the field. A call that supplies it on MCP fails with `invalid-input` before the handler runs. Other fields keep the audience of the capability.

## Diagnostic reports

Import `github.com/Hebilicious/acidcat/packages/core-go/verdict`. Return `verdict.Positive(report)` when the check passes and `verdict.Negative(report)` when it finds a problem. For an ordinary result, return `report, nil`. The core validates the same output in both cases. For a negative verdict the CLI writes the report to standard output and exits with code 1. MCP returns the report with `isError: true`. A Go caller receives an `OutcomeValue` with `Negative` set to `true`.

## HTTP client credential refresh

Chain `DynamicHeaders(readHeaders).OnUnauthorized(renew)` on the client. Give `renew` the signature `func(context.Context, string) bool`. Use the call context for renewal. The hook gets the capability id after a 401. Return false for sign-in and renewal calls. Otherwise refresh the credentials and return true to retry once with the same input. The client reads the headers again. A second 401 ends the call. If concurrent calls share credentials, the hook can wait for the same renewal.

## Browser credentials

Pass `CORS: remote.CORS{Credentials: true, ExposeHeaders: []string{"X-Request-Id"}}` in the HTTP or MCP server options. Allow only trusted origins. Enable credentials for browser requests that use cookies. Set the exposed header names to the ones the page reads. If you omit the list, the server exposes the standard AcidCat headers with credentials and `*` without them.

## OAuth discovery

Set `Options.OAuth` to `&mcp.OAuth{Resource: resource, AuthorizationServers: issuers}` on the MCP HTTP surface. Give the public HTTPS resource URL and the HTTPS issuer URLs. Route `/.well-known/oauth-protected-resource` and that path followed by the resource path to the same MCP handler. Check credentials in the request context. The handler serves public metadata and adds a Bearer challenge to 401 responses. It gets scopes from catalog access.

## Scopes and guards

Call `catalog.Scopes[C]{Admin: admin}.Apply(app)` for a catalog with an `admin` scope. Use `app.Guard(id, first, second)` to register checks. Each check takes the context and returns a `*acidcat.CallFailure` or `nil`.

The session resolves a scope on first use and keeps the result until the session closes. A denied capability is unavailable and absent from MCP tool lists. Return `unauthenticated` for missing credentials (HTTP 401) and `forbidden` for insufficient permission (HTTP 403). Guards run in order on every call or subscription. A call failure stops the chain before the handler runs.

## Install

```sh
go get github.com/Hebilicious/acidcat/packages/core-go
```

Requires Go 1.26 or later.

## Declare an application

Declare each capability with `acidcat.NewCapability[Context, Input, Output, Failure](id, description)` and each event with `acidcat.NewEvent[Context, Input, Payload](id, description)`. Use `acidcat.NoInput`, `acidcat.NoOutput`, `acidcat.NoPayload` and `acidcat.NoFailure` when a slot is absent.

```go
package main

import (
	"context"
	"sync"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/cli"
)

type Unit struct {
	mu     sync.Mutex
	online bool
	on     bool
}

type PowerInput struct {
	On bool `json:"on"`
}

type Offline struct{}

func (Offline) FailureTag() string { return "Offline" }

func main() {
	powerSet := acidcat.NewCapability[*Unit, PowerInput, acidcat.NoOutput, Offline](
		"aircon.power.set",
		"Turn the unit on or off.",
	).Audience("cli", "mcp").Destructive(true).Idempotent(true).Run(
		func(_ context.Context, in PowerInput, call *acidcat.Call[*Unit, Offline]) (acidcat.NoOutput, error) {
			u := call.Context()
			u.mu.Lock()
			defer u.mu.Unlock()
			if !u.online {
				return acidcat.NoOutput{}, call.Fail(Offline{})
			}
			u.on = in.On
			return acidcat.NoOutput{}, nil
		},
	)

	app, err := acidcat.NewApp[*Unit]().
		Title("Air conditioner").
		Target("cli", "cli").
		Target("mcp", "mcp").
		Capability(powerSet).
		Build()
	if err != nil {
		panic(err)
	}

	unit := &Unit{online: true}
	cli.CLIMain(app, unit, cli.NewCLIOptions("aircon", "0.1.0"))
}
```

### Generate from a catalog file

When a catalog file owns the contract, generate the declarations and Go types with `acid-cat generate`:

```sh
acid-cat generate go acidcatgen/aircon.acidcat.json --out acidcatgen/catalog.go
```

Import `acidcatgen` and add only the handlers, availability sources and state sources. See [`examples/aircon/core-go`](../../examples/aircon/core-go).

### Carried schemas and struct tags

Every capability and event derives JSON Schema 2020-12 from its Go types by default, and accepts carried schemas with `.InputSchema(...)`, `.OutputSchema(...)`, `.FailureSchemas(...)`, `.DeclaredState(...)` and `.PayloadSchema(...)`.

Struct tags under `acidcat:"..."` add JSON Schema keywords: `min`, `max`, `exclusiveMin`, `exclusiveMax`, `multipleOf`, `minLength`, `maxLength`, `minItems`, `maxItems`, `uniqueItems`, `pattern`, `format`, `mediaType` / `contentMediaType`, `encoding` / `contentEncoding`, `mcpHeader` / `x-mcp-header`, `description`, `title`, `enum`, `const`, `itemMin`, `itemMax`, `required` and `noProperties`.

### Outcomes, failures and cancellation

- Return `(value, nil)` for a value outcome.
- Return `call.Fail(failure)` (or `acidcat.Fail(failure)`) for a declared failure. The core sets `_tag` from `FailureTag()` and validates the failure against its schema.
- Return `call.FailCall(kind, message)` (or `acidcat.FailCall(kind, message)`) for a call failure such as `acidcat.KindUnavailable`.
- Any other returned error or panic becomes an `internal` call failure, and its details go only to `App.OnDefect`.
- Mark a capability with `.FinishAfterCancel()` so a cancelled call finishes its work and returns its own outcome instead of `cancelled`.

### Availability, state and events

- `acidcat.NewWatch(initial)` holds an observable value. Pass `func(C) *acidcat.Watcher[acidcat.Availability]` to `.Availability(...)`, and `func(C) *acidcat.Watcher[S]` to `acidcat.WithState(...)` or `acidcat.WithStateSource(...)`.
- Declare events with `.Subscribe(...)`, or with `.TrySubscribe(...)` when setup (such as registering a listener or validating initial state) must finish before `Session.Subscribe` returns.
- Emit occurrences with `acidcat.Emit(payload)` and optional `.EventID(...)`, `.Timestamp(...)`, `.Cursor(...)` and `.Truncated()`.

## Sessions

Open a session for one target with `session := acidcat.OpenSession(app, "app", ctx)` and close it with `defer session.Close()`:

- `session.Capabilities(ctx)` returns the availability of each capability in the target.
- `session.Invoke(ctx, id, input)` runs a capability and returns an `acidcat.Outcome`.
- `session.Subscribe(ctx, id, input, options)` opens an `*acidcat.Occurrences` stream. Read with `occ, ok, err := stream.Next(ctx)` and end with `stream.Cancel()`.
- `session.State(id)` returns an `*acidcat.StateWatch` when the capability declares state.
- `session.AvailabilityChanges()` returns a coalescing channel that signals when availability changes.

## Surfaces

### CLI (`packages/core-go/cli`)

- `cli.CLIMain(app, ctx, options)` runs the command line with `os.Args[1:]`, handles `SIGINT` with `options.InterruptGrace` (default 1s) and exits with the exit code.
- `cli.RunCLIProcess(app, ctx, options, args)` returns the exit code and restores the prior `SIGINT` behavior when no interrupt happened.
- `cli.RunCLI(app, ctx, options, args, io)` runs in memory for tests.
- Add aliases with `app.CLIAliases("cli", cli.NewCLIAliases().Alias(...).AliasWith(...).AliasArguments(...).AliasDefault(...))`.
- Flatten top-level object properties into command-line flags with `options.cli.flagSets` on the `cli` target ([flag sets](../../spec/surfaces/cli.md#flag-sets)). Each flag set renders its own `--help` section, checks required child flags before reading standard input, and reconstructs the nested object.
- `options.cli.generic` of the `cli` target sets the [generic commands](../../spec/surfaces/cli.md#generic-commands): `false` removes the three, `{ "listCatalog": "ls", "watchEvent": false }` renames one and removes one, and `{ "help": false }` keeps them and leaves them out of root `--help`. The program stops when it starts if an event or a capability then has no command.
- Declare output views on a capability with `.Views(map[string]acidcat.OutputView{"source": {Select: "/text", ContentMediaType: "text/plain"}})`. Set `options.cli.preferredViews` on the target to try views in order for each capability. Use `listCatalog` to see the choices, `--view source` to print the text, or `--json` to print the full value.
- Enable human output with `cli.NewCLIOutput().DefaultForm(cli.OutputDefaultAuto).Values(...).Switch(...).Formats(formats)`. Register formatters with `cli.FormatCapability`, `cli.FormatFailure`, `cli.FormatFailureTag` (shared across capabilities by failure tag, with per-capability `FormatFailure` taking precedence) and `cli.FormatEvent`. Set `options.cli.flagCase` on the target to `"exact"` (default), `"kebab"`, or `"any"` to control CLI flag casing.

In the air conditioner example, `export report` runs the two-word alias. Other paths fill the positional argument of `export`. Use `export --path report` for a file named `report`. The command `export -` writes a file named `-`. A positional `-` reads standard input for a document input. Plain strings and repeated paths keep the literal value.

### HTTP (`packages/core-go/httpapi` and `packages/core-go/remote`)

- `httpapi.NewSurface(app, ctx, options)` serves `/capabilities`, `/capabilities/stream` (live availability and state SSE), `/capabilities/{id}/state`, `/events`, `/catalog`, `POST /capabilities/{id}`, `POST /events/{id}` (server-sent events) and `GET /events` (multiplexed WebSockets with subprotocol `acidcat.events.v1`). When `options.AllowedOrigins` is set, both `httpapi.Surface` and `mcp.Surface` answer `OPTIONS` preflight requests from allowed origins with 204 and `Access-Control-*` / `Vary` headers before authentication, echo `Access-Control-Allow-Origin`, `Access-Control-Expose-Headers`, and `Vary: Origin` on responses for allowed origins, and reject disallowed origins with 403.
- `httpapi.WithRequestContext(app, makeCtx, options)` and `mcp.WithRequestContext(app, makeCtx, options)` resolve a per-request context from HTTP headers, or refuse with `remote.NewRefusal(status, message)`. Chain `.OnResponse(func(headers http.Header, r *http.Request, status int, ctx C))` on `httpapi.Surface` or `mcp.Surface` to decorate response headers (such as `x-d1-bookmark` or `WWW-Authenticate` on 401) after execution and before writing the response; protocol `Content-Type` stays unchanged and `Vary` merges with CORS `Origin`. On mixed-visibility targets, return `call.FailCall(acidcat.KindUnauthenticated | acidcat.KindForbidden | acidcat.KindRateLimited, message)` or `acidcat.NewCallFailure(acidcat.KindRateLimited, message).WithRetryAfterSeconds(seconds)` from protected capabilities or events without blocking public routes or `tools/list`; `RetryAfterSeconds` on `KindRateLimited` or `KindUnavailable` sets HTTP `Retry-After` automatically and flows through MCP, WebSocket, CLI and forwarding.
- Call `PrincipalFromContext(func(C) (string, bool))` on the MCP surface and `AttachmentOwnerFromContext(func(C) string)` on the HTTP surface. These functions take precedence over the header and request callbacks. MCP resolves the principal at most once per request and uses it as the attachment owner.
- Mount surfaces with `remote.Serve(addr, routes)`, `remote.ServeTLS(addr, tlsConfig, routes)`, `remote.ServeListener(ln, tlsConfig, routes)`, `remote.ServeUnix(path, routes)`, or `remote.ServeUntilCancelled(ctx, listen, routes, onListen)` (with `remote.Listen{Address, UnixSocket, TLSConfig, Listener}` supporting TLS 1.3 and HTTP/2 directly on the listener).
- To negotiate [stateless binary Cap'n Proto payloads](../../spec/surfaces/http.md#binary-capn-proto-payloads) (`Content-Type` / `Accept: application/capnp`) on `POST {base}/capabilities/{id}`, set `Options.CapnpBindings` (and optional `Options.CapnpLimits`) on the HTTP surface and chain `.CapnpBindings(bindings)` (and optional `.CapnpLimits(limits)`) on `*httpapi.Client`. Both full RPC bindings and `--messages-only` bindings parsed with `capnpapi.ParseBindings` work.
- On systems that are not Unix, `remote.ServeUnix` returns an unsupported error and `httpapi.Client.UnixSocket` fails with `unavailable`.

### Cap'n Proto (`packages/core-go/capnpapi`)

The [air conditioner](../../examples/aircon/README.md#serve-the-unit) uses `capnpapi.Serve` with `aircon serve --capnp 0`. It defers `Close` until the HTTP server stops. Use `capnpapi.ServeListener` to serve on a pre-bound `net.Listener`, `(*capnpapi.Server[C]).ServeConn` to serve an already-accepted connection, or `capnpapi.ServeTLSALPN(capnpServer, routes, capnpapi.MuxOptions{...})` to serve Cap'n Proto (`capnpapi.ALPNProtocol`, `"acidcat-capnp"`) alongside HTTP/2 (`h2`), HTTP/1.1 (`http/1.1`, empty ALPN), SSE, and WebSockets on one TLS 1.3 port with bounded concurrent handshakes and graceful shutdown (`remote.Server.CloseContext`). `capnpapi.Dial` advertises `capnpapi.ALPNProtocol` automatically on TLS connections (preserving caller-configured `TLSConfig` fields), or wrap any `io.ReadWriteCloser` with `capnpapi.NewClient(conn, opts)`. The package vendors its Cap'n Proto runtime internally under [`capnpapi/internal/capnp`](capnpapi/internal/capnp/README.md) and exposes no `capnp` or `rpc` types. See [the Go Cap'n Proto benchmarks](../../benchmarks/capnp/README.md) for TLS 1.3 measurements against Connect and links to the upstream `capnproto/go-capnp` pull requests.

Use the same framing on both peers. Set `Packed: true` on both the listener and the client to enable packed Cap'n Proto messages. The default is unpacked.

On TCP, TLS or Unix sockets, set the same Zstandard option on both peers. Use `Zstd: true` for stateless compression with word prediction on large messages. Use `ZstdStream: true` for streaming compression with a 64 KiB window in each direction. Select only one mode. Leave packing off. WebSocket supports neither mode. For an invalid combination, `Serve` and `Dial` return an error. `NewClient` panics. Avoid streaming compression when secrets and untrusted input share a connection. See [framing and limits](../../spec/surfaces/capnp.md#zstandard-framing).

For typed RPC, generate the schema and its bindings at build time.

```sh
acid-cat generate capnp aircon.acidcat.json --out aircon.capnp --bindings aircon.bindings.json
```

Read or embed the generated bindings. Call `bindings, err := capnpapi.ParseBindings(data, "api")` and check the error.
Set `Bindings: bindings` on both peers for target `"api"`. In Gate mode, set `ServerOptions.Authenticate` and `DialOptions.BearerToken`. The session also serves `ApiService`. Use `context.WithTimeout` for a deadline. Use `ModeDirect` only on a trusted connection.
Use `Invoke`, `StartCall`, `Subscribe` and `StateValue` as in the [air conditioner test](../../examples/aircon/core-go/main_test.go). Gate lists the typed calls that can use one RPC with a deadline. Other cancellable calls keep a handle so the client can receive the final outcome. Use `StartCall` to request a handle. Set `BatchLimit` on the server to limit each typed delivery to between 1 and 128 queued occurrences. An invalid value uses the default of 128. The client restores the event name, timestamp and cursor from each [compact typed occurrence](../../spec/surfaces/capnp.md#typed-occurrences).
Use the generic protocol for Gate authentication, listing, watches and attachments.

Use `out := client.InvokeInto(ctx, id, input, &result)` to decode a result into a Go value. On success, `out.Value` points to the result. A failure leaves the destination unchanged. `Invoke` still returns JSON-shaped values.

With generated bindings, the codec reads and writes matching structs and slices of structs directly. Use exported fields with explicit JSON names. The codec supports strings, string enums, booleans, `int`, `int64`, `float64` and nested records. It preserves 64-bit integers. For optional scalar fields, use a pointer with a JSON name and `omitempty`. Calls use the general conversion path for nullable values, custom codecs and other unsupported shapes. The server checks the catalog schema before it sends the result. `Session.InputType` returns the local input type for a candidate direct decode, or nil when the session needs the general input path.

Use `capnpapi.SubscribeAs[Payload](ctx, client, id, input, options)` with generated bindings to decode each event into a new Go struct. The helper returns `invalid-input` before subscribing if the bindings are missing or the struct does not match. Use `client.Subscribe` for JSON-shaped data. Both paths use the same subscription handle, cursor and cancellation rules.

```go
sub, failure := capnpapi.SubscribeAs[Payload](ctx, client, id, input, options)
if failure != nil {
    return failure
}
defer sub.Cancel(context.Background())
for {
    occ, ok := sub.Next(ctx)
    if !ok {
        if err := ctx.Err(); err != nil {
            return err
        }
        return sub.Err()
    }
    consume(occ.Data.(*Payload))
}
```

### MCP (`packages/core-go/mcp`)

- `mcp.NewSurface(app, ctx, options)` serves MCP over HTTP (provider-safe underscore tool names with max 64 characters, dotted event ids for `events/*`, revision `2026-07-28`, earlier `initialize` handshake, push SSE with heartbeats, poll leases, webhooks with HMAC `v1,` and Ed25519 `v1a,` signing, `Mcp-Method`/`Mcp-Name`/`Mcp-Param-*` header validation, MCP Skills, `TextOnly` mode and `/server-card`).
- `mcp.ServeStdio(app, ctx, options)` and `mcp.RunStdio(app, ctx, options, r, w)` serve MCP over stdio until the input ends or `options.Ctx` is done. Give `options.Ctx` the context of the call in a capability that serves MCP. With `.FinishAfterCancel()`, Ctrl+C then ends the call with its value, and the process exits with 0.
- Add skills with `app.Skill(skill)` using `acidcat.ReadSkillDir(name, dir)` or `acidcat.NewSkill(name).File(path, bytes)`. `App.Build()` checks `options.mcp` catalog rules; `mcp.NewSurface`, `mcp.WithRequestContext`, `mcp.RunStdio`, and `mcp.ServeStdio` validate the files of the served target's skills when the MCP server starts, so non-MCP targets build and run without skill files for unserved MCP targets.

### Forward to a provider

Both `*acidcat.Session[C]` and `*httpapi.Client` implement `acidcat.Provider` and `acidcat.ObservableProvider` (`StateValue` and `Observe`).

- Create an HTTP client with `httpapi.NewClient(url)`. Requests share idle connections for up to 90 seconds. A change to the trusted certificates or Unix socket starts a separate pool. Call `StateValue(ctx, id)` to read a capability's JSON state and `Observe(ctx)` to stream live availability and state updates. Configure static headers with `.Header(name, value)`, dynamic per-request and WebSocket headers with `.DynamicHeaders(func(context.Context) http.Header)`, response header inspection with `.OnResponse(func(context.Context, int, http.Header))`, custom CA certificates with `.TrustCertificate(pem)`, WebSocket event transport with `.Events(httpapi.EventTransportWebSocket)`, or Unix sockets with `.UnixSocket(path)`.
- Forward one declaration with `cap.Forward(func(C) acidcat.Provider)` or `ev.Forward(...)`.
- Forward all remaining generated declarations with `app.ForwardRest(catalog.Declarations[C](), func(C) acidcat.Provider)`.
- Delay connection until the first call with `acidcat.LazyProvider(connect)` or `acidcat.LazyProviderWith(connect, refuse)`.

## Attachments

Capabilities exchange large binary data out of band with opaque string handles whose schema has `"format": "acidcat-attachment"` ([spec](../../spec/extensions/attachments.md)).

- **Pluggable store.** Implement `acidcat.AttachmentStore` (`Put`, `Get`, `Head`, `Delete`) over `io.Reader` / `io.ReadCloser` to stream bytes directly to object storage without buffering full binaries in memory. `acidcat.NewMemoryAttachmentStore()` provides an in-memory default.
- **Sessions and handlers.** Open a session with `acidcat.OpenSessionWithAttachments(app, target, ctx, opts)`. Inside `Run`, `call.Attachments()` gives `Get`, `Head`, `Put` (retained by default), `Keep`, and `Release`. Unretained handles are released when `session.Close()` runs.
- **HTTP.** Set `httpapi.Options.Attachments = &httpapi.AttachmentsOptions{Store: store, MaximumBytes: ..., Owner: ...}` to serve `POST {base}/attachments`, `GET`/`HEAD {base}/attachments/{handle}`, and `DELETE {base}/attachments/{handle}`. `httpapi.Client.Attachments()` streams uploads and downloads.
- **CLI.** Attachment flags display `<file>`, stream a local path or raw binary standard input (`-`) into the session or forwarded HTTP server, and exit with code 3 when a file is unreadable.
- **MCP.** Set `mcp.Options.Attachments` or `mcp.StdioOptions.Attachments = &mcp.AttachmentsOptions{Store: store}` to serve `attachment://<handle>` through `resources/read`.

## Testing

```sh
moon run core-go:test
```

The tests run unit tests, every case generated by the formal model in [`model/`](../../model/README.md), interrupt and signal restoration tests, and `acid-cat conform` against [`cmd/fixture/main.go`](cmd/fixture/main.go) through MCP over HTTP (with CORS, handshake, poll, poll lease, webhooks and Server Card), MCP over stdio, HTTP (JSON, CORS, SSE and WebSockets), the CLI and the forwarded CLI.
