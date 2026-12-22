---
title: Serve with the Go core
description: Write capabilities and events in Go with core-go, and serve them through the Go, MCP, HTTP, Cap'n Proto and CLI surfaces.
sidebar:
  order: 25
  label: Go core
---

`github.com/Hebilicious/acidcat/packages/core-go` is the core for Go. It serves capabilities and events through the Go, MCP, HTTP, Cap'n Proto and CLI surfaces, and passes every `acid-cat conform` check for these surfaces. You declare everything in code, and the core writes the catalog from it.

```sh
go get github.com/Hebilicious/acidcat/packages/core-go
```

Each input, value, failure and payload is a Go type with `encoding/json` tags, or a schema that the catalog carries. The core derives JSON Schema 2020-12 from Go types by reflection and checks each value against its schema.

The Go core has no WebMCP surface, because WebMCP runs in a web page. Go code in the same process opens a session with `acidcat.OpenSession(app, target, ctx)`.

## HTTP client credential refresh

Chain `DynamicHeaders(readHeaders).OnUnauthorized(renew)` on the client. Give `renew` the signature `func(context.Context, string) bool`. Use the call context for renewal. The hook gets the capability id after a 401. Return false for sign-in and renewal calls. Otherwise refresh the credentials and return true to retry once with the same input. The client reads the headers again. A second 401 ends the call. If concurrent calls share credentials, the hook can wait for the same renewal.

## Browser credentials

Pass `CORS: remote.CORS{Credentials: true, ExposeHeaders: []string{"X-Request-Id"}}` in the HTTP or MCP server options. Allow only trusted origins. Enable credentials for browser requests that use cookies. Set the exposed header names to the ones the page reads. If you omit the list, the server exposes the standard AcidCat headers with credentials and `*` without them.

## OAuth discovery

Set `Options.OAuth` to `&mcp.OAuth{Resource: resource, AuthorizationServers: issuers}` on the MCP HTTP surface. Give the public HTTPS resource URL and the HTTPS issuer URLs. Route `/.well-known/oauth-protected-resource` and that path followed by the resource path to the same MCP handler. Check credentials in the request context. The handler serves public metadata and adds a Bearer challenge to 401 responses. It gets scopes from catalog access.

## Scopes and guards

Call `catalog.Scopes[C]{Admin: admin}.Apply(app)` for a catalog with an `admin` scope. Use `app.Guard(id, first, second)` to register checks. Each check takes the context and returns a `*acidcat.CallFailure` or `nil`.

The session resolves a scope on first use and keeps the result until the session closes. A denied capability is unavailable and absent from MCP tool lists. Return `unauthenticated` for missing credentials (HTTP 401) and `forbidden` for insufficient permission (HTTP 403). Guards run in order on every call or subscription. A call failure stops the chain before the handler runs.

## A complete example

This program serves one capability and one event as an MCP server through stdio:

```go title="main.go"
package main

import (
	"context"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/mcp"
)

type Aircon struct {
	online *acidcat.Watch[acidcat.Availability]
}

type Temperature struct {
	Celsius float64 `json:"celsius" acidcat:"min=16,max=31"`
}

type Offline struct{}

func (Offline) FailureTag() string { return "Offline" }

type Status struct {
	Power bool `json:"power"`
}

func main() {
	setTemp := acidcat.NewCapability[*Aircon, Temperature, acidcat.NoOutput, Offline](
		"aircon.temperature.set",
		"Set the target temperature in degrees Celsius.",
	).Audience("mcp").Availability(func(a *Aircon) *acidcat.Watcher[acidcat.Availability] {
		return a.online.Watch()
	}).Run(func(_ context.Context, in Temperature, call *acidcat.Call[*Aircon, Offline]) (acidcat.NoOutput, error) {
		if in.Celsius > 30 {
			return acidcat.NoOutput{}, call.Fail(Offline{})
		}
		return acidcat.NoOutput{}, nil
	})

	statusChanged := acidcat.NewEvent[*Aircon, acidcat.NoInput, Status](
		"aircon.status.changed",
		"The status of the unit changed.",
	).Audience("mcp").Subscribe(func(ctx context.Context, _ acidcat.NoInput, sub *acidcat.Subscription[*Aircon, Status]) error {
		return sub.Emit(ctx, acidcat.Emit(Status{Power: true}))
	})

	app, err := acidcat.NewApp[*Aircon]().
		Title("Living-room air conditioner").
		Target("mcp", "mcp").
		Capability(setTemp).
		Event(statusChanged).
		Build()
	if err != nil {
		panic(err)
	}

	aircon := &Aircon{online: acidcat.NewWatch(acidcat.Available())}
	mcp.ServeStdio(app, aircon, mcp.NewStdioOptions("aircon", "1.0.0"))
}
```

## Capabilities

`acidcat.NewCapability[Context, Input, Output, Failure](id, description)` starts a capability. Use `acidcat.NoInput`, `acidcat.NoOutput` and `acidcat.NoFailure` when a slot is absent. Chain these methods:

| Method | Use |
| --- | --- |
| `Audience(...)` | The targets that can use the capability |
| `ReadOnly()`, `Destructive(bool)`, `Idempotent(bool)` | The hints |
| `InputSchema(s)`, `OutputSchema(s)`, `FailureSchemas(m)` | Carried JSON Schemas in place of reflected types |
| `Availability(f)` | Returns an `*acidcat.Watcher[acidcat.Availability]` for each session |
| `acidcat.WithState(cap, f)` | Adds declared state with a watcher `func(C) *acidcat.Watcher[S]` |
| `FinishAfterCancel()` | Lets a cancelled call finish its work and return its own outcome |
| `Run(f)` | The work: `f(ctx, input, call)` returns `(output, error)` |
| `Forward(f)` | In place of `Run`: forward each call to the provider that `f(context)` gives |

The work returns `(value, nil)`, or `call.Fail(failure)` for a declared failure. `call.FailCall(acidcat.KindUnavailable, "The pump is starting.")` ends the call with that call failure, and each surface gives the client its kind and its message. Any other error or a panic becomes the call failure `internal`, with no internal data in its message.

On cancellation, the core cancels `ctx`. Wait on `ctx.Done()` to stop work and release resources in `defer`. With `FinishAfterCancel()`, the core returns the handler's own outcome after cancellation instead of `cancelled`.

## Events

`acidcat.NewEvent[Context, Input, Payload](id, description)` starts an event. `Subscribe(f)` runs in a goroutine and sends occurrences with `sub.Emit(ctx, acidcat.Emit(payload))`. Returning `nil` completes the subscription. Returning an error or panicking ends it with `internal`. `TrySubscribe(f)` runs setup synchronously before `Session.Subscribe` returns, so it can register a listener before any call runs or refuse a subscription with a call failure kind.

## The application and its catalog

`acidcat.NewApp[Context]()` takes the targets, shared types, skills, capabilities and events. `Build()` checks the application and returns any rules that it breaks.

`app.RenderCatalog()` returns the catalog in canonical form. Write it to a file at build time, and run `acid-cat check` on it. A test of the air conditioner compares it with the catalog file. This excerpt of `examples/aircon/core-go/main_test.go` shows the test:

```go title="main_test.go"
func TestCatalogMatchesPklByteForByte(t *testing.T) {
	app, _ := buildAircon()
	want, err := os.ReadFile(filepath.Join("..", "acidcatgen", "aircon.acidcat.json"))
	if err != nil {
		t.Fatalf("read pkl catalog: %v", err)
	}
	if got := app.RenderCatalog(); got != string(want) {
		t.Fatalf("catalog mismatch")
	}
}
```

When the catalog file has another owner, such as a Pkl module, generate the declarations from the file with `acid-cat generate go acidcatgen/aircon.acidcat.json --out acidcatgen/catalog.go`. The generated package (`acidcatgen`, matching the output directory, or `catalog` by default) has a Go type for each schema, a constructor for each capability and each event, `Declarations[C]()`, and `Application[C]()`, which returns the `*acidcat.AppBuilder[C]` with its targets and types. The program adds the handlers, the state sources and the availability, then adds each capability and event to the builder. The air conditioner does this: its catalog equals the Pkl catalog byte for byte. See the [README of core-go](https://github.com/Hebilicious/acidcat/blob/main/packages/core-go/README.md#generate-from-a-catalog-file).

## Serve each surface

| Surface | Function |
| --- | --- |
| MCP through HTTP | `mcp.NewSurface(app, context, mcp.NewOptions(name, version))` |
| MCP through stdio | `mcp.ServeStdio(app, context, mcp.NewStdioOptions(name, version))`. It returns when standard input ends or the field `Ctx` of the options is done |
| HTTP | `httpapi.NewSurface(app, context, httpapi.DefaultOptions())` |
| CLI | `cli.CLIMain(app, context, cli.NewCLIOptions(name, version))` |

The field `TextOnly` of `mcp.Options` and of `mcp.StdioOptions` serves the tools as [text only](/spec/surfaces/mcp/#tools): no tool has `outputSchema`, and a tool result gives its value once, as JSON text, with no `structuredContent`. This costs an agent fewer tokens. It is `false` by default.

The MCP server of a target serves the [skills](/spec/surfaces/mcp/#skills) that the target names in `options.mcp.skills`. `App.Skill` gives the files of each skill: `acidcat.ReadSkillDir(name, directory)` reads the files of a directory, and `acidcat.NewSkill(name).File(path, bytes)` gives one file. `mcp.NewSurface`, `mcp.WithRequestContext`, `mcp.RunStdio`, and `mcp.ServeStdio` validate the served target's skills when the MCP server starts and panic when a skill has no files, no `SKILL.md`, a frontmatter name that is not the name of the skill, or files that break another rule of the surface. Non-MCP targets on the same application build and run without skill files for unserved MCP targets.

```go
skill, err := acidcat.ReadSkillDir("aircon", "skills/aircon")
if err != nil {
	panic(err)
}
app, err := acidcat.NewApp[*Aircon]().
	TargetWith("mcp", acidcat.Target{
		Surfaces: []string{"mcp"},
		Options:  map[string]any{"mcp": map[string]any{"skills": []any{"aircon"}}},
	}).
	Skill(skill).
	Capability(statusGet).
	Build()
```

`mcp.Surface` and `httpapi.Surface` implement `http.Handler`. Set `httpapi.Options.Attachments` and `mcp.Options.Attachments` to enable streaming [attachments](/spec/extensions/attachments/) with `acidcat.NewMemoryAttachmentStore()` or a custom `acidcat.AttachmentStore`. When `AllowedOrigins` is configured on `httpapi.Options` or `mcp.Options`, both surfaces answer `OPTIONS` preflight requests from allowed origins with 204 and emit `Access-Control-*` and `Vary: Origin` headers on responses. `remote.Serve(address, routes)`, `remote.ServeTLS(address, tlsConfig, routes)`, and `remote.ServeListener(ln, tlsConfig, routes)` serve them by path prefix (supporting TLS 1.3 and HTTP/2). A capability that serves until its call is cancelled uses `remote.ServeUntilCancelled(ctx, listen, routes, listening)` as its work: `remote.Listen` accepts a TCP `Address`, a `UnixSocket`, a `TLSConfig`, or a custom `Listener`, calls `listening` with the base URL, waits for `ctx.Done()`, and closes the server. A port in use ends the call with the call failure `unavailable`, so the program exits with 4. The air conditioner serves the HTTP surface of its `api` target this way, in its capability `aircon.server.run`. `call.Application()` gives the application of the session, which each surface takes. This excerpt is from `examples/aircon/core-go/main.go`:

```go title="main.go"
opts := httpapi.DefaultOptions()
opts.Target = "api"
opts.Base = "/api"
api := httpapi.NewSurface(call.Application(), call.Context(), opts)
listen := remote.Listen{Address: fmt.Sprintf("0.0.0.0:%d", port)}
if socket := os.Getenv("AIRCON_SOCKET"); socket != "" {
	listen = remote.Listen{UnixSocket: socket}
}
routes := []remote.Route{{Prefix: "/api", Handler: api}}
err := remote.ServeUntilCancelled(ctx, listen, routes, func(url string) {
	fmt.Fprintf(os.Stderr, "%s/api\n", url)
})
```

The close ends each open subscription as complete, and answers each call in progress before it returns.

Each request gets its own session. `httpapi.WithRequestContext` and `mcp.WithRequestContext` build a context for each request, and can refuse a request with a `*remote.Refusal` or resolve optional caller identity for mixed-visibility targets where protected capabilities return `call.FailCall(acidcat.KindUnauthenticated | acidcat.KindForbidden | acidcat.KindRateLimited, ...)` or `acidcat.NewCallFailure(acidcat.KindRateLimited, ...).WithRetryAfterSeconds(seconds)` (HTTP 401/403/429, with `Retry-After` set automatically from `RetryAfterSeconds`) without blocking public capabilities or `tools/list`. Chain `.OnResponse(func(headers http.Header, r *http.Request, status int, ctx C))` on `httpapi.Surface` or `mcp.Surface` to stamp response headers (such as `x-d1-bookmark` or `WWW-Authenticate` on 401) after execution and before writing the response; on `*httpapi.Client`, chain `.DynamicHeaders(...)` and `.OnResponse(...)` for dynamic per-request headers and response header inspection.

Call `PrincipalFromContext(func(C) (string, bool))` on the MCP surface and `AttachmentOwnerFromContext(func(C) string)` on the HTTP surface. These functions take precedence over the header and request callbacks. MCP resolves the principal at most once per request and uses it as the attachment owner.

## The command line

The generated declarations keep the catalog’s [output views](/docs/concepts/surfaces/#output-views). Return the complete value from the handler. The CLI selects a view after validation.

`cli.CLIMain` runs the command line and exits the process. `AppBuilder.CLIAliases(target, cli.NewAliases()...)` gives the aliases of a target:

```go
cli.NewAliases().
	Alias("fan", "aircon.fan.set").
	AliasWith("fan high", "aircon.fan.set", map[string]any{"speed": "high"}).
	AliasWith("--on", "aircon.power.set", map[string]any{"on": true}).
	Alias("aircon power", "aircon.power.set").
	AliasArguments("export", "aircon.status.export", "path")
```

`options.Output` takes a `*cli.Output` to add a human form. A capability whose output schema is a string with `contentMediaType` writes its value as it is in each form: a [document output](/spec/surfaces/cli/#documents), such as `aircon report` in the example. A capability whose input has a string `cursor` and whose output has an array `items` and `nextCursor` writes every item of every page in one value, and `--limit` caps the total, such as `aircon readings --limit 13`: a [page output](/spec/surfaces/cli/#pages). The flag `--where` of the input property `where` is a [filter flag](/spec/surfaces/cli/#filters): `aircon readings --where mode=cool --where fan!=auto` keeps the readings whose mode is `cool` and whose fan speed is not `auto`, the help lists the fields that a filter can use, a filter that is not valid stops with exit code 3, and a page output gives the same `where` to each call. The value `-` of a flag that takes JSON text, or of a string input property with `contentMediaType`, reads [standard input](/spec/surfaces/cli/#standard-input) through `Stdin` of `cli.IO`, such as `aircon restore --status - < status.json`. Each command comes from the catalog: a server, or an MCP server through stdio, is a capability of the `cli` target with an alias, such as `aircon serve` (add `--capnp 0` for a Cap'n Proto listener on loopback) and `aircon mcp` in [the example](/examples/core-go/). The server above has `FinishAfterCancel()`, so after Ctrl+C it closes and ends the call with its value, and the program exits with 0.

A program can also run some capabilities and events itself, and [forward](/spec/invocation/#forwarding) the others to a provider: the code that does the operations of a target. A `*acidcat.Session` implements `acidcat.Provider`, and so does the client of a server, `*httpapi.Client`. `.Forward(f)` in place of `.Run(...)` forwards one declaration to the provider that `f` gives for the context of each session. `AppBuilder.ForwardRest(declarations, f)` forwards each declaration that the application does not have yet. A program gives work to each capability that it runs itself, and forwards the rest with one call. This excerpt of [`examples/aircon/core-go/main.go`](https://github.com/Hebilicious/acidcat/blob/main/examples/aircon/core-go/main.go) runs `aircon.status.export` and the servers in the program, and forwards each other declaration of the catalog:

```go
func buildForwarded(provider acidcat.Provider) *acidcat.Application[*Unit] {
	b := withAirconSkill(acidcatgen.Application[*Unit]()).
		Capability(acidcatgen.AirconStatusExport[*Unit]().Run(
			func(ctx context.Context, in acidcatgen.AirconStatusExportInput, call *acidcat.Call[*Unit, acidcatgen.AirconStatusExportFailure]) (acidcat.NoOutput, error) {
				outcome := provider.Invoke(ctx, "aircon.status.get", map[string]any{})
				switch outcome.Kind {
				case acidcat.OutcomeValue:
					return writeExport(in.Path, outcome.Value)
				case acidcat.OutcomeFailure:
					return acidcat.NoOutput{}, call.Fail(acidcatgen.AirconStatusExportFailureOffline{})
				default:
					return acidcat.NoOutput{}, call.FailCall(outcome.CallFailure.Kind, outcome.CallFailure.Message)
				}
			},
		))
	addServing(b)
	b.ForwardRest(acidcatgen.Declarations[*Unit](), func(_ *Unit) acidcat.Provider { return provider })
	app, err := b.Build()
	if err != nil {
		panic(fmt.Sprintf("the air conditioner does not conform: %v", err))
	}
	return app
}
```

The client gets the outcome of the server without change: the value, the failure, or the call failure with its kind and its message. A forwarded event gives the occurrences of the server, with their cursors. `listCatalog` shows the availability that the server gives. The [README of the core](https://github.com/Hebilicious/acidcat/blob/main/packages/core-go/README.md#forward-to-a-provider) tells the whole model of providers and forwarding.

Run the air conditioner on the Go core from `examples/aircon`:

```sh
go -C core-go run . -- aircon fan set --speed high
go -C core-go run . -- --off
```

## Serve Cap'n Proto

On TCP, TLS or Unix sockets, set the same Zstandard option on both peers. Use `Zstd: true` for stateless compression with word prediction on large messages. Use `ZstdStream: true` for streaming compression with a 64 KiB window in each direction. Select only one mode. Leave packing off. WebSocket supports neither mode. Avoid streaming compression when secrets and untrusted input share a connection. See [framing and limits](/spec/surfaces/capnp/#zstandard-framing).

Set `BearerToken` on the client for Gate authentication. For a typed service, run [`acid-cat generate capnp`](/docs/reference/cli/) with `--bindings api.bindings.json`. Call `capnpapi.ParseBindings(data, "api")`. Set `Bindings` and `Mode: capnpapi.ModeGate` in the server and dial options. Gate lists the typed calls that can use one RPC with a deadline. Other cancellable calls keep a handle so the client can receive the final outcome. Use `StartCall` to request a handle. Use `client.InvokeInto(ctx, id, input, &result)` for a Go result. Use `capnpapi.SubscribeAs[Payload](ctx, client, id, input, options)` for a matching event struct. Each occurrence carries a `*Payload` in `Data`. The bindings decode matching structs and slices of records directly. Set `BatchLimit` on the server to limit each typed delivery to between 1 and 128 queued occurrences. An invalid value uses the default of 128. Both peers use the same bindings for [compact typed occurrences](/spec/surfaces/capnp/#typed-occurrences).

Package `github.com/Hebilicious/acidcat/packages/core-go/capnpapi` serves and dials the binary [Cap'n Proto surface](/spec/surfaces/capnp/) in pure Go (`capnpapi.Serve`, `capnpapi.ServeListener`, `(*capnpapi.Server).ServeConn`, `capnpapi.ServeTLSALPN`, `capnpapi.Dial`) over TCP, TLS 1.3 (ALPN `acidcat-capnp`, including single-port HTTP/2 + HTTP/1.1 + Cap'n Proto multiplexing), Unix sockets, or WebSocket binary framing (`acidcat.capnp.v1`).

To negotiate [stateless binary Cap'n Proto payloads](/spec/surfaces/http/#binary-capn-proto-payloads) (`Content-Type` / `Accept: application/capnp`) over HTTP/1.1 or HTTP/2 on `POST {base}/capabilities/{id}`, set `Options.CapnpBindings` (and optional `Options.CapnpLimits`) on `httpapi.NewSurface` and chain `.CapnpBindings(bindings)` (and optional `.CapnpLimits(limits)`) on `*httpapi.Client`. Both full RPC bindings and `--messages-only` bindings parsed with `capnpapi.ParseBindings` work.

## Read more

- The full [`core-go` README](https://github.com/Hebilicious/acidcat/blob/main/packages/core-go/README.md): state, per-request context, output for people, formats, and webhook delivery.
- [The air conditioner on the Go core](/examples/core-go/), in a code explorer.
