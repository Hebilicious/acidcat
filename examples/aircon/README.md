# Air conditioner

A simulated air conditioner, described once in a catalog and served to every surface: a command line, MCP servers, HTTP and Cap'n Proto APIs, a web page with WebMCP tools, and four hand-written APIs. The unit lives in memory, so everything runs without hardware.

The same application exists on all five cores, so you can compare them:

| Directory | Contents |
| --- | --- |
| [`catalog/`](catalog) | Hand-written catalog sources in Pkl, TypeScript, Python, Go, Rust and Blood. Each language writes the same canonical JSON IR. |
| [`acidcatgen/`](acidcatgen) | AcidCat-generated catalog IR (`aircon.acidcat.json`), Cap'n Proto schema (`aircon.capnp`), ordinal lockfile (`aircon.capnp.lock.json`) and RPC codec bindings (`aircon.bindings.json`). |
| [`core-ts/`](core-ts) | The application on [`@acid-cat/core-ts`](../../packages/core-ts), with declarations generated from the catalog: the unit, its capabilities and its event (`unit.ts`), the capabilities that need Node.js (`aircon.ts`), the program `aircon` (`cli.ts`), whose commands all come from the catalog, and a web page with WebMCP tools (`page.ts`, `serve-page.ts`). |
| [`core-effect/`](core-effect) | The same files on [`@acid-cat/core-effect`](../../packages/core-effect), written entirely in Effect. |
| [`core-rust/`](core-rust) | The application on [`acid-cat-core`](../../packages/core-rust), with declarations generated from the catalog: the program `aircon`, whose commands all come from the catalog. |
| [`core-go/`](core-go) | The application on [`core-go`](../../packages/core-go), with declarations generated from the catalog: the program `aircon`, whose commands all come from the catalog. |
| [`core-blood/`](core-blood) | The application on [`acidcat.core`](../../packages/core-blood), with declarations generated from the catalog: the program `aircon`, whose commands all come from the catalog. |
| [`mcp-skills/`](mcp-skills) | The skill `aircon`, which the MCP servers of the `mcp` target serve: a `SKILL.md` and one reference file. |
| [`web/`](web) | The page markup and controls that both TypeScript cores use. |
| [`apis/`](apis) | Hand-written APIs: GraphQL, Cap'n Web, Elysia and an MCP server. |
| [`test/`](test) | The tests for every part. |

The example imports the packages by name. The packages never import the example.

The [Examples](https://acidcat.hebilicious.workers.dev/examples/) pages of the site show these files in a code explorer. The site reads them from this directory when it is built, so a new file appears there without a change to the site.

Run the commands below from `examples/aircon` unless a section says otherwise. Build the Rust program once with `cargo build --manifest-path core-rust/Cargo.toml` before you use `core-rust/target/debug/aircon`, build the Go program once with `(cd core-go && go build -o .out/aircon .)` before you use `core-go/.out/aircon`, and build the Blood program once from the repository root with `blood --db .blood build aircon.core.main -o examples/aircon/core-blood/.out/aircon` before you use `core-blood/.out/aircon`.

## HTTP client credential refresh

The HTTP example test calls `aircon.schedule.set` without a token. Its `onUnauthorized` hook checks the capability id and supplies the test credentials through dynamic headers. The client sees 401 and then 200 for the same schedule.

## Browser credentials

Pass `cors: { credentials: true, exposeHeaders: ["X-Request-Id"] }` with `allowedOrigins` to the API. The browser can then send cookies and read the request ID on the AcidCat surface.

## OAuth discovery

Pass `oauth: { resource: "https://aircon.example.org/capabilities/mcp", authorizationServers: ["https://auth.example.org"] }` to `mcpApi`. The example routes public metadata to the capability surface. The `admin` scope comes from the catalog.

## Access

Run `node core-ts/cli.ts aircon temperature check --celsius 40` to check a setting without changing the unit. The command writes `{"celsius":40,"passed":false}` and exits with code 1. For 16 through 31 °C it exits with code 0. The handler reports a negative verdict for a temperature outside that range. MCP returns the report and sets `isError` for an out-of-range temperature. HTTP returns the report as a value.

The `inputPropertyAudience` of `aircon.schedule.set` lets the app, CLI and HTTP API set `hours`. MCP clients set only `days`. The unit uses the default hour 7 for them. The output includes the actual hours on every target.

With `AIRCON_ADMIN_TOKEN` set, the `admin` scope protects `aircon.schedule.set` and `aircon.status.changed`. The power tool stays visible. Its guard checks the caller on each call and the handler limits power changes.

## The catalog

[`catalog/aircon.pkl`](catalog/aircon.pkl) is the expressive source. `moon run examples` emits the canonical JSON intermediate representation (IR) to [`acidcatgen/aircon.acidcat.json`](acidcatgen/aircon.acidcat.json). Never edit `acidcatgen/aircon.acidcat.json` directly: change the source and regenerate it.

[`typescript.ts`](catalog/typescript.ts), [`python.py`](catalog/python.py), [`go/main.go`](catalog/go/main.go), [`rust/src/main.rs`](catalog/rust/src/main.rs) and [`blood/src/main.blood`](catalog/blood/src/main.blood) write the same catalog with each catalog library. The tests compare each catalog library's output with the Pkl catalog byte for byte.

The program of each core gets its declarations, types and CLI aliases from an `acidcatgen/` directory. The diagnostics upload input and capture output share one schema in TypeScript and Effect. No program reads the catalog file when it runs:

- The Effect program uses [core-effect/acidcatgen/catalog.ts](core-effect/acidcatgen/catalog.ts). It adds its handlers, state, availability and layers in [core-effect/unit.ts](core-effect/unit.ts), which a web page can load, and the capabilities that need Node.js in [core-effect/aircon.ts](core-effect/aircon.ts).
- The core-ts program uses [core-ts/acidcatgen/catalog.ts](core-ts/acidcatgen/catalog.ts). Its schemas check each value with code in that file, so the program has no schema library. It adds its handlers, state and availability in [core-ts/unit.ts](core-ts/unit.ts), which a web page can load, and the capabilities that need Node.js in [core-ts/aircon.ts](core-ts/aircon.ts).
- The Rust program uses [core-rust/src/acidcatgen/mod.rs](core-rust/src/acidcatgen/mod.rs). Each schema is a Rust type with `serde`, and the core checks each value against the JSON Schema of the catalog. The program adds its handlers, state, availability and human output in [core-rust/src/main.rs](core-rust/src/main.rs). It adds each capability and event to `catalog::application()` in the order of its command list.
- The Go program uses [core-go/acidcatgen/catalog.go](core-go/acidcatgen/catalog.go). Each schema is a Go type with `encoding/json` tags, and the core checks each value against the JSON Schema of the catalog. The program adds its handlers, state, availability and human output in [core-go/main.go](core-go/main.go). It adds each capability and event to `catalog.Application[*Unit]()` in the order of its command list.
- The Blood program uses [core-blood/acidcatgen/catalog.blood](core-blood/acidcatgen/catalog.blood). Each schema is a Blood type with `to_json`/`from_json` codecs, and the core checks each value against the JSON Schema of the catalog. The program provides its `AppBackend` layer, state, availability and human output in [core-blood/src/unit.blood](core-blood/src/unit.blood) and runs the CLI from [core-blood/src/main.blood](core-blood/src/main.blood).

The test of each program compares its catalog (`App.render(aircon)`, `renderCatalog(aircon)`, `aircon().0.render_catalog()` in the Rust crate, `app.RenderCatalog()` in the Go module, and `app.render_catalog()` in the Blood package) with the Pkl catalog byte for byte.

```sh
pnpm exec acid-cat generate effect acidcatgen/aircon.acidcat.json --out core-effect/acidcatgen/catalog.ts
pnpm exec acid-cat generate ts acidcatgen/aircon.acidcat.json --out core-ts/acidcatgen/catalog.ts
pnpm exec acid-cat generate rust acidcatgen/aircon.acidcat.json --out core-rust/src/acidcatgen/mod.rs
pnpm exec acid-cat generate go acidcatgen/aircon.acidcat.json --out core-go/acidcatgen/catalog.go
pnpm exec acid-cat generate blood acidcatgen/aircon.acidcat.json --out core-blood/acidcatgen/catalog.blood --namespace aircon.core.acidcatgen
pnpm exec acid-cat generate capnp acidcatgen/aircon.acidcat.json --out acidcatgen/aircon.capnp --bindings acidcatgen/aircon.bindings.json
```

Install the Cap'n Proto compiler for the last command. The five programs use the same [bindings](acidcatgen/aircon.bindings.json) in their tests. The [TypeScript test](test/core-ts.test.ts) passes the bearer to Gate. Calls and events on `ApiService` share the resulting session. The [Go test](core-go/main_test.go) reads the full status into `catalog.Status` with `InvokeInto`. It reads status events with `capnpapi.SubscribeAs[catalog.Status]`. On a trusted connection, both peers can also use direct mode. Gate lists the typed calls that can use one RPC with a deadline. Other cancellable calls keep a handle so the client can receive the final outcome. A typed sink can receive up to 128 queued occurrences in order. The [typed occurrence](../../spec/surfaces/capnp.md#typed-occurrences) gets its name from the subscription to `aircon.status.changed`.

The five cores test both [Zstandard modes](../../spec/surfaces/capnp.md#zstandard-framing) on TCP and single-port TLS 1.3 ALPN multiplexing (`acidcat-capnp` alongside HTTP/2 and HTTP/1.1). Stateless compression uses word prediction for large messages. Streaming compression keeps a 64 KiB window in each direction. The example command uses unpacked framing by default.

```ts
import bindings from "./acidcatgen/aircon.bindings.json" with { type: "json" };
import { connectCapnp, serveCapnp } from "@acid-cat/core-ts/node-capnp";
import { aircon } from "./core-ts/aircon.ts";
import { Unit } from "./core-ts/unit.ts";

const options = { target: "api", mode: "direct", bindings } as const;
await using server = await serveCapnp(aircon, {
  ...options, context: { unit: new Unit() }, hostname: "127.0.0.1", port: 0,
});
await using client = await connectCapnp({ ...options, host: "127.0.0.1", port: server.port });
console.log(await client.invoke("aircon.status.get", {}));
```

`moon run examples` runs the generator after it writes the catalog. `moon run verify` runs the generator with `--check`.

## The command line

Each core serves one command for each capability in the target of the `cli` target. The rules are in the [CLI surface](../../spec/surfaces/cli.md#commands).

```sh
node core-ts/cli.ts aircon power set --on
node core-effect/cli.ts aircon mode set --mode heat
node core-ts/cli.ts aircon schedule set --days mon --days fri --hours 7 --hours 18
node core-ts/cli.ts export report
node core-ts/cli.ts listCatalog
node core-ts/cli.ts aircon status get --output human
node core-effect/cli.ts status --json
node core-ts/cli.ts status --view power
node core-effect/cli.ts report --json
cargo run --manifest-path core-rust/Cargo.toml -- status --view power
go -C core-go run . -- report --json
cargo run --manifest-path core-rust/Cargo.toml -- aircon fan set --speed high
go -C core-go run . -- aircon fan set --speed high
core-blood/.out/aircon aircon fan set --speed high
node core-ts/cli.ts aircon power set --help
node core-effect/cli.ts aircon status --help
node core-ts/cli.ts readings --limit 13
cargo run --manifest-path core-rust/Cargo.toml -- readings --cursor 20
go -C core-go run . -- readings --cursor 20
core-blood/.out/aircon readings --cursor 20
node core-effect/cli.ts readings --where mode=cool --where fan!=auto
```

When a capability with no output schema, such as `aircon.power.set`, ends with a value, the command line writes nothing on standard output, also through an alias such as `--on`, and also when the command line forwards it to a server. A failure, such as `PoweredOff`, still goes to standard output.

`aircon.status.report` has a [document output](../../spec/surfaces/cli.md#documents): a string output schema with `"contentMediaType": "text/plain"`. The command line writes the text as it is, so `node core-ts/cli.ts report > status.txt` writes a text file. `listCatalog` gives its `mediaType`. Through HTTP, the value is a JSON string.

`aircon.readings.list` has a [page output](../../spec/surfaces/cli.md#pages): its input has `limit`, from 1 to 10, and a string `cursor`, and its output has `items`, at most 10 readings, and `nextCursor`. Each reading has `at`, `celsius`, `mode`, `fan`, `alerts` and a nullable `note`. The unit has 24 readings, one each hour. The command line follows each `nextCursor`, so `node core-ts/cli.ts readings` writes the 24 readings in one value, with `"nextCursor": null`, after three calls. `--limit 13` writes the first 13 readings after two calls, with the `nextCursor` `"13"` of the last page, and `--cursor 20` writes the readings after the cursor `20`. With `AIRCON_URL`, each page is one forwarded call. Through MCP, HTTP, WebMCP and the APIs, each call gives one page.

`aircon.readings.list` also takes [filters](../../spec/extensions/filters.md): the input property `where`, which each catalog source writes from the type `Reading` with its catalog library (`module.where(module.ref("Reading"))` in Pkl). Each program keeps the readings that match each filter, then takes the page, so a cursor is a position in the readings that match. On the command line, `--where` is a [filter flag](../../spec/surfaces/cli.md#filters): `readings --where mode=cool --where fan!=auto` writes the readings in `cool` mode whose fan speed is not `auto`, from every page. For the list field `alerts`, `--where alerts=filter,frost` keeps readings with either alert, `--where alerts=filter --where alerts=frost` keeps readings with both, and `--where alerts!=filter,frost` keeps readings with neither. For the nullable field `note`, `--where note=defrost` keeps readings with that note, and `--where '[{"field":"note","op":"=","values":[null]}]'` keeps readings with no note. `readings --help` ends with the filter list:

```
Filters (--where <field>=<value>,... or <field>!=<value>,...):
  alerts=<filter|frost>
  at=<string>
  celsius=<number>
  fan=<auto|low|medium|high>
  mode=<cool|heat|dry|fan|auto>
  note=<string>
```

`--where color=red` and `--where mode=cold` stop with exit code 3, and the message names the field and the value. Through MCP, HTTP, WebMCP, Cap'n Web, Elysia and the MCP API, `where` is JSON: `[{ "field": "mode", "op": "=", "values": ["cool"] }]`. The GraphQL API takes one object for each filter, with the field as its key: `[{ mode: { op: ONE_OF, values: [cool] } }]`.

`aircon.status.restore` sets the power, mode, fan speed and target temperature from a status. Its flag `--status` takes JSON text, so the value `-` reads the status from [standard input](../../spec/surfaces/cli.md#standard-input): `node core-ts/cli.ts status > status.json`, and later `node core-ts/cli.ts restore --status - < status.json`. With `AIRCON_URL`, `aircon status | AIRCON_URL=<url> aircon restore --status -` copies the status of one unit to the unit of a server. In `listCatalog` and `--help`, the usage `--status <json>` tells that the flag accepts `-`.

What to look at:

- `--mode` takes a shared type, so it accepts only that type's values.
- `--days` and `--hours` are repeated flags: the command above sets `["mon", "fri"]` and `[7, 18]`. `--days '["mon","fri"]'` does the same. In `listCatalog`, a repeated flag ends with `...`.
- `aircon status --help` prints the command list of the shared prefix `aircon status`. `aircon status` alone prints it to standard error and exits with code 2.
- `aircon --help` does not show the [generic commands](../../spec/surfaces/cli.md#generic-commands), because `options.cli.generic` has `help: false`. They still work: `aircon listCatalog` writes each command as JSON.
- Ctrl+C cancels a call or a subscription such as `follow`, with exit code 130.

### Output views

Run `aircon status --view power` to read just the power state as a JSON boolean. Run `aircon report` for the exact report text or `aircon report --json` for the same string as JSON. The CLI target prefers the `source` view of the report. Use `aircon listCatalog` to find each view and its media type.

### Human or JSON output

Each command line in this example sets its default form to `auto`: text for a person in a terminal, JSON in a pipe, in CI or under a coding agent. In a terminal, `aircon status get` prints:

```
off · cool · fan auto · target 22°C · room 25°C
```

`--output human`, `--output json`, `-o human` and `--json` choose the form anywhere in the arguments. In a pipe, the JSON of a result, a failure and `listCatalog` is one line: `node core-ts/cli.ts status | cat` prints `{"power":false,"mode":"cool","fan":"auto","targetCelsius":22,"roomCelsius":25}`. In a terminal, `--json` prints the same JSON with an indent of 2. Each core formats the status, the `Offline` failure and the payload of `aircon.status.changed`. See [Human output](../../packages/core-ts/README.md#human-output) for how a core sets this up.

### Aliases

The `cli` target defines fifteen [aliases](../../spec/surfaces/cli.md#aliases) in `options.cli`:

| Alias | Runs |
| --- | --- |
| `status` | `aircon.status.get`. It is the default alias, so the program with no arguments runs it too. |
| `--on`, `--off` | `aircon.power.set` with the fixed input `{ "on": true }` or `{ "on": false }`. |
| `follow` | `watchEvent aircon.status.changed`. |
| `fan` | `aircon.fan.set` with the flag `--speed`. |
| `fan auto`, `fan high` | `aircon.fan.set` with a fixed speed. `fan medium` is an unknown command. |
| `aircon power` | `aircon.power.set` with the flag `--on`. It is the default of the shared prefix `aircon power`; `aircon power set` still works. |
| `serve`, `mcp` | `aircon.server.run` and `aircon.mcp.serve`. See [Serve the unit](#serve-the-unit). |
| `report`, `export report` | `aircon.status.report`, which writes the status as plain text. |
| `restore` | `aircon.status.restore`, which takes the status as JSON text, also from standard input with `--status -`. |
| `readings` | `aircon.readings.list`, which writes the readings of every page. |
| `export` | `aircon.status.export` with the path as a [positional argument](../../spec/surfaces/cli.md#positional-arguments): `aircon export status.json` is `aircon aircon status export --path status.json`. |

Use `export ./report` or `export --path report` to write a file named `report`. A mistyped subcommand can be a path. The command `export -` writes a file named `-`, as `export --path=-` does. The path is a plain string.

```sh
node core-ts/cli.ts --on
node core-ts/cli.ts                  # the default alias, status
node core-ts/cli.ts follow
node core-effect/cli.ts fan high
node core-ts/cli.ts fan --speed low
node core-ts/cli.ts aircon power --on
node core-effect/cli.ts export status.json
node core-effect/cli.ts report
cargo run --manifest-path core-rust/Cargo.toml -- --off
go -C core-go run . -- --off
core-blood/.out/aircon --off
```

### Serve the unit

Each command of the program comes from the catalog. A server and an MCP server are two capabilities of the `cli` target, with the aliases `serve` and `mcp`:

| Command | Capability | What it does |
| --- | --- | --- |
| `aircon serve [--admin <string>] [--admin-powerLimit <integer>] [--capnp <integer>] [--port <integer>]` | `aircon.server.run` | Serves the [HTTP surface](../../spec/surfaces/http.md) of the `api` target at `/api` (capabilities at `/api/capabilities/{id}` with JSON and binary `application/capnp` payloads via `aircon.bindings.json`, state at `/api/capabilities/{id}/state`, live availability and state SSE at `/api/capabilities/stream`, server-sent events at `/api/events/{id}`, and multiplexed WebSocket event subscriptions at `GET /api/events`), on each network interface, and writes its URL on standard error. The default port is 0: the system chooses a free port. Ctrl+C closes the server, and the program exits with 0. If the HTTP port is in use, the call fails with `unavailable` and the message `The port <port> is in use.`, and the program exits with 4. |
| `aircon mcp [--textOnly]` | `aircon.mcp.serve` | Serves the [MCP surface through stdio](../../spec/surfaces/mcp.md#stdio) for the `mcp` target, until the client closes standard input or Ctrl+C. The program then exits with 0. Standard output has only MCP messages. With `--textOnly`, the tools are [text only](../../spec/surfaces/mcp.md#tools). |

`aircon.server.run` declares `admin` as a [flag set](../../spec/surfaces/cli.md#flag-sets) with `primary: "token"` in `options.cli.flagSets`. Pass `--admin admin-secret --admin-powerLimit 1` to configure the admin bearer token and per-session power change limit on the command line (or omit both and fall back to `AIRCON_ADMIN_TOKEN` and `AIRCON_POWER_LIMIT`). Passing `--admin-powerLimit` without `--admin` exits with code 3 and names `--admin`. `aircon serve --help` groups both flags under `Admin (requires --admin when set):`.

Use `aircon serve --capnp 0` to add the [Cap'n Proto surface](../../spec/surfaces/capnp.md) for the same `api` target. The server writes the HTTP URL first and the Cap'n Proto address second on standard error. For example, `--capnp 7000` listens on `capnp://127.0.0.1:7000`. The port `0` lets the system choose a free port. Connect in Gate mode. If `--admin` or `AIRCON_ADMIN_TOKEN` is set, pass the token as the bearer token to change the power. Both surfaces share the unit and the power change limit. Ctrl+C closes both listeners.

`aircon serve --help` writes the usage and the description, and `listCatalog` has both capabilities, as for each other command. Both [finish after a cancellation](../../spec/invocation.md#cancellation-and-concurrency): after Ctrl+C, each closes its server and ends the call with its value. The HTTP listener uses `serveUntilCancelled` in core-ts, `NodeServer.serveUntilCancelled` in core-effect, `remote::serve_until_cancelled` in core-rust, `remote.ServeUntilCancelled` in core-go, and `serve_http_until_cancelled` in core-blood. The server ends each open subscription as complete, so a client that follows the event, such as `follow` with `AIRCON_URL`, exits with 0. The server answers each call in progress before it closes. The program gives these calls a grace period of five seconds, because the default grace period of one second of the command line can end a call that a provider answers slowly. Each of the two capabilities gives the application of its session to the surface: `httpHandler(application, …)` and `runMcpStdio(application, …)` in core-ts, `yield* Session.Application` in core-effect, `call.application()` in core-rust, `call.Application()` in core-go, and the shared `App` and `AppBackend` in core-blood. So the same two capabilities serve the application that runs the unit and the application that forwards to a server.

With `AIRCON_URL` set, the program [forwards](../../spec/invocation.md#forwarding) the capabilities and the event of the unit to the HTTP client of that server, which is a provider. It gives a handler only to what it runs itself, and forwards each other generated declaration (`declarations` in `acidcatgen/catalog.ts` or `acidcatgen/mod.rs`, `catalog.Declarations` in Go) with one call: `forwardRest` in core-ts, `App.forwardRest` in core-effect, `App::forward_rest` in core-rust, `app.ForwardRest` in core-go, and `new_http_provider_state` in `AirconBackend` in core-blood. In core-ts and core-effect, a session opened on `forwardedTo(client)` accepts the generated declarations in `acidcatgen/catalog.ts` directly in `session.handle`, `session.call`, `session.eventHandle`, `Session.execute`, `Session.outcome`, `Session.follow` and `Handles.open`, validating and decoding remote values, failures and event payloads with the schemas of the declarations. The README of each core tells the model in its section "Forward to a provider". The client goes through a lazy provider (`lazyProvider` in core-ts, `Provider.lazy` in core-effect, `lazy_provider` in core-rust, `acidcat.LazyProvider` in core-go): the first forwarded call asks the server for its capabilities, and `--help` sends no request. `listCatalog` then shows the availability that the server gives. `aircon.server.run` and `aircon.mcp.serve` still run in the program, so `AIRCON_URL=… aircon mcp` is an MCP server for the unit of the server, and `AIRCON_URL=… aircon serve` serves it again. Start each server in its own terminal:

```sh
node core-ts/cli.ts serve --port 8080
node core-effect/cli.ts serve --port 8081
core-rust/target/debug/aircon serve --port 8082
core-go/.out/aircon serve --port 8083
core-blood/.out/aircon serve --port 8084
AIRCON_URL=http://localhost:8080/api node core-ts/cli.ts aircon power set --on
AIRCON_URL=http://localhost:8081/api node core-effect/cli.ts aircon power set --on
AIRCON_URL=http://localhost:8082/api core-rust/target/debug/aircon aircon power set --on
AIRCON_URL=http://localhost:8083/api core-go/.out/aircon aircon power set --on
AIRCON_URL=http://localhost:8084/api core-blood/.out/aircon aircon power set --on
```

The server serves the `api` target, which does not have `aircon.server.run` or `aircon.mcp.serve`. Thus a client of the server cannot start a server on the server: the call fails with `unknown-capability`. Each capability of the `cli` target that the server serves is forwarded. The other capabilities of the `cli` target run in the program.

With `AIRCON_SOCKET` set, a server serves on a new Unix socket at that path in place of a port, and writes `http://localhost/api`. With `AIRCON_SOCKET` set, the program also connects through that socket. `AIRCON_URL` is still necessary: it gives the path and the `Host` header of each request. `AIRCON_SOCKET` is a setting of the deployment, as `AIRCON_URL` is, so the server and its clients read the same variable. Unix sockets work on Linux and macOS:

```sh
AIRCON_SOCKET=aircon-ts.sock node core-ts/cli.ts serve
AIRCON_SOCKET=aircon-ts.sock AIRCON_URL=http://localhost/api node core-ts/cli.ts aircon power set --on
AIRCON_SOCKET=aircon-effect.sock node core-effect/cli.ts serve
AIRCON_SOCKET=aircon-effect.sock AIRCON_URL=http://localhost/api node core-effect/cli.ts aircon power set --on
AIRCON_SOCKET=aircon-rust.sock core-rust/target/debug/aircon serve
AIRCON_SOCKET=aircon-rust.sock AIRCON_URL=http://localhost/api core-rust/target/debug/aircon aircon power set --on
AIRCON_SOCKET=aircon-go.sock core-go/.out/aircon serve
AIRCON_SOCKET=aircon-go.sock AIRCON_URL=http://localhost/api core-go/.out/aircon aircon power set --on
AIRCON_SOCKET=aircon-blood.sock core-blood/.out/aircon serve
AIRCON_SOCKET=aircon-blood.sock AIRCON_URL=http://localhost/api core-blood/.out/aircon aircon power set --on
```

### Attachments

With an admin token configured, the HTTP and MCP surfaces use the request context to keep admin attachments separate from anonymous attachments. Send the same bearer token to read an admin attachment.

`aircon.diagnostics.attach` and `aircon.diagnostics.capture` demonstrate [attachments](../../spec/extensions/attachments.md) across every core and every API:

```sh
node core-ts/cli.ts aircon diagnostics attach --file dump.bin
AIRCON_URL=http://localhost:8080/api node core-ts/cli.ts aircon diagnostics attach --file dump.bin
```

`--file` streams a local file (or raw binary standard input with `-`) into the session or to `POST /api/attachments` when forwarding to `aircon serve`. `aircon.diagnostics.capture` stores a retained plain-text diagnostic snapshot and returns its handle, which HTTP clients download from `GET /api/attachments/{handle}` and MCP clients read through `resources/read` with `attachment://<handle>`. GraphQL (`attachDiagnostics`, `captureDiagnostics`), Elysia (`POST /diagnostics/attach`, `GET /diagnostics/capture`), Cap'n Web (`attachDiagnostics`, `captureDiagnostics`), and the MCP API (`attach_diagnostics`, `capture_diagnostics`) expose the same two capabilities on a shared attachment store.

### Command line only

`aircon.status.export` writes the status to a file. Its audience is only `cli`, because only the command line gives its sessions the file system:

```sh
node core-ts/cli.ts aircon status export --path status.json
```

The MCP servers, WebMCP and the APIs fail with `unknown-capability`. With `AIRCON_URL` set, the program does not forward this capability, because the file belongs on the machine of the command line: it reads the status through the HTTP client of the server, then writes the file itself.

## MCP server through stdio

`aircon mcp` is an [MCP server through stdio](../../spec/surfaces/mcp.md#stdio) for the `mcp` target. Give your MCP client one of these commands, with the repository root as its working directory:

```sh
node examples/aircon/core-ts/cli.ts mcp
node examples/aircon/core-effect/cli.ts mcp
examples/aircon/core-rust/target/debug/aircon mcp
examples/aircon/core-go/.out/aircon mcp
examples/aircon/core-blood/.out/aircon mcp
```

The process is one session with one simulated unit, or with the unit of a server when `AIRCON_URL` is set. It exits with 0 when standard input ends, and after Ctrl+C. For Ctrl+C, each program gives the cancellation of its call to the server: `signal` of `runMcpStdio` in core-ts, `McpStdioOptions::cancel` in core-rust, `mcp.StdioOptions.Ctx` in core-go, and `external_stop` of `run_mcp_stdio_until_cancelled` in core-blood. In core-effect, `Mcp.serveStdio` waits for `Session.cancelled` itself.

With `--textOnly`, as in `node examples/aircon/core-ts/cli.ts mcp --textOnly`, the server serves the tools as [text only](../../spec/surfaces/mcp.md#tools): `aircon_status_get` has no `outputSchema`, and its result gives the status once, as JSON text, with no `structuredContent`. Each program gives the flag to the option of its core: `textOnly` of `runMcpStdio` in core-ts and of `Mcp.serveStdio` in core-effect, `McpStdioOptions::text_only` in core-rust, `mcp.StdioOptions.TextOnly` in core-go, and `McpStdioOptions.text_only` in core-blood.

The `mcp` target names the [skill](../../spec/surfaces/mcp.md#skills) `aircon` in `options.mcp.skills`. Its files are in [`mcp-skills/aircon/`](mcp-skills/aircon): a short playbook for the tools in `SKILL.md`, and the values of each tool in `references/tools.md`. Each core reads the directory and gives the skill to the application, so each MCP server serves `skills/list`, `skills/get`, `resources/list` and `resources/read` for the skill. The package imports `#mcp-skills/*` of [`package.json`](package.json) find the directory, also from a bundled program. The test of each core runs `checkMcpSkills` of `@acid-cat/cli` against its MCP server through HTTP.

Look at the tool annotations. The setters, such as `aircon.power.set`, have the [hints](../../spec/catalog.md#capabilities) `destructive` and `idempotent`, and `aircon.status.get` is `readOnly`. The servers send them as `destructiveHint`, `idempotentHint` and `readOnlyHint`.

## WebMCP

Each TypeScript core has a web page for the `app` target, with the [WebMCP surface](../../spec/surfaces/webmcp.md). It shows the unit's status, has controls for power, mode, temperature, fan speed and firmware update, and a check box that takes the unit offline.

| Page | Session | WebMCP |
| --- | --- | --- |
| [`core-ts/page.ts`](core-ts/page.ts) | `createSession(unitApp, { target: "app", … })` | `installWebMcp(session)` |
| [`core-effect/page.ts`](core-effect/page.ts) | `Session.make(unitApp, { target: "app" })`, in one Effect program | `WebMcp.install(session)` |

Both pages use [`web/page.ts`](web/page.ts) and [`web/controls.ts`](web/controls.ts). Serve one:

```sh
node core-ts/serve-page.ts
node core-effect/serve-page.ts
```

The script bundles the page with esbuild, serves it on `127.0.0.1` on a free port, and prints the URL. Pass an address such as `127.0.0.1:8080` to choose the port. Open it in a browser with WebMCP. Without WebMCP, the controls still work and the status reads `no host`.

What to look at:

- Each tool is a capability: `aircon.mode.set` has the bundled type `Mode` in its `inputSchema.$defs`, `aircon.status.get` has its outcome envelope in `outputSchema` with `Status`, `Mode`, `FanSpeed` and `Offline` bundled in `$defs`, and each tool carries `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`) from the hints of its capability.
- A temperature of 40 resolves as the call failure `invalid-input`. `Offline` comes back as a result.
- `aircon.firmware.update` is available only while the unit is online. The page removes the tool when the unit goes offline and registers it again when it comes back.
- The controls and the tools share one session, so a person and an agent see each other's changes.
- The page shows the surface status. It is the installation's `status` in core-ts and its `status` ref in core-effect.

The Rust, Go and Blood cores have no WebMCP, because they run as processes, not in a page. Their catalogs still have the WebMCP surface on `app`, so the catalog is the same in every language. Rust code uses the `app` target through the [Rust surface](../../spec/surfaces/rust.md), Go code uses the `app` target through the [Go surface](../../spec/surfaces/go.md), and Blood code uses the `app` target through the [Blood surface](../../spec/surfaces/blood.md): the tests in [`core-rust/src/main.rs`](core-rust/src/main.rs), [`core-go/main_test.go`](core-go/main_test.go) and [`core-blood/src/aircon_tests.blood`](core-blood/src/aircon_tests.blood) open a session on `app`, then call invoke, subscribe and state.

[`test/webmcp-page.test.ts`](test/webmcp-page.test.ts) opens each page in Chromium with `--enable-features=WebMCP` through Playwright, drives native `document.modelContext`, and tests values, failures, call failures, availability and bundled `outputSchema` on both cores.

## APIs

The HTTP and MCP surfaces give one route or tool per capability. For an API with your own design, write it as application code on a session, with any library, and serve a surface beside it.

| File | Library | API | Failures |
| --- | --- | --- | --- |
| [`apis/graphql.ts`](apis/graphql.ts) | [Pothos](https://pothos-graphql.dev), [GraphQL Yoga](https://the-guild.dev/graphql/yoga-server), [graphql-ws](https://the-guild.dev/graphql/ws) | `query { status }`, `query { readings(limit, cursor, where) }` for one page of readings, with filters such as `where: [{ mode: { op: ONE_OF, values: [cool] } }]` (the `@oneOf` input `ReadingFilter` and the enum `FilterOp`: `ONE_OF` for `=`, `NONE_OF` for `!=`), mutations that return the new status, and `subscription { statusChanged }` through server-sent events and WebSockets ([`ws`](https://github.com/websockets/ws)). Schema: [`apis/schema.graphql`](apis/schema.graphql). | A union of `Status` and the failures, for example `Status \| Offline \| PoweredOff` |
| [`apis/capnweb.ts`](apis/capnweb.ts) | [Cap'n Web](https://github.com/cloudflare/capnweb) | A class with typed methods, batched over HTTP or called over WebSockets. `readings({ limit, cursor, where })` gives one page of readings. `followStatus(listener)` calls the client's function with each new status until the client disposes the result. | `{ ok: false, error }` |
| [`apis/elysia.ts`](apis/elysia.ts) | [Elysia](https://elysiajs.com) on `@elysiajs/node` | `GET /status`, `PATCH /status` (several settings at once), `GET /readings?limit=&cursor=&where=` (one page of readings; `where` is JSON text of the array of filters), `GET /status/changes` (server-sent events) and the WebSocket `/status/follow`. The HTTP surface is mounted with `.mount("/api", …)`. | Status 409 with the failure |
| [`apis/mcp.ts`](apis/mcp.ts) | [Effect](https://effect.website) `effect/ai` | Tools at `/mcp`: `get_status` and `list_readings` (`readOnlyHint`), and `set_controls` (`destructiveHint`, `idempotentHint`). `list_readings` takes `limit`, `cursor` and `where`, and gives one page of readings with its `nextCursor`. `Mcp.withEvents` from `@acid-cat/core-effect` adds the [MCP events extension](../../spec/surfaces/mcp.md#events) for `aircon.status.changed`, and the [skill](../../spec/surfaces/mcp.md#skills) `aircon` of the `mcp` target. | A tool error with the failure |

The first three use the `@acid-cat/core-ts` application, share [`apis/shared.ts`](apis/shared.ts), and serve the HTTP surface at `/api`. The MCP API uses the `@acid-cat/core-effect` application and serves the MCP surface at three URLs:

| URL | Handler | For |
| --- | --- | --- |
| `/capabilities/mcp` | `Mcp.toWebHandler(…)` | Clients of revision `2026-07-28`. |
| `/capabilities/mcp-legacy` | `Mcp.withHandshake(Mcp.toWebHandler(…))` | Clients that open with the [`initialize` handshake](../../spec/surfaces/mcp.md#earlier-revisions-through-http) of `2025-11-25` or `2025-06-18`. It keeps no session, so it sends no `notifications/tools/list_changed`. |
| `/capabilities/mcp-text` | `Mcp.toWebHandler(…, { textOnly: true })` | Clients that want each value once, as JSON text: the tools are [text only](../../spec/surfaces/mcp.md#tools). |

Each MCP URL serves an MCP [Server Card](../../spec/surfaces/mcp.md#server-card) named `dev.acid-cat/aircon`, at `/mcp/server-card`, `/capabilities/mcp/server-card`, `/capabilities/mcp-legacy/server-card` and `/capabilities/mcp-text/server-card`. The card gives the URL of the server, and the revisions that it serves: `2026-07-28`, and also `2025-11-25` and `2025-06-18` at the legacy URL. At `/mcp`, `Mcp.withEvents` asks the server of the application for `server/discover` and takes the version of the card from its answer, so the card always has the version of that server. Without `serverCard`, each server would serve a card with a default name, such as `local/aircon` at `127.0.0.1`. The other applications serve MCP only through stdio, which has no Server Card.

The input property `on` of `aircon.power.set` has `"x-mcp-header": "On"` in the catalog, and each catalog source and core writes it. Through HTTP, a call of `aircon_power_set` must send the header `Mcp-Param-On: true` or `Mcp-Param-On: false`, with the same value as `on`, or it gets 400 and `-32020` ([Headers](../../spec/surfaces/mcp.md#headers)). The official MCP client, and `Mcp.withHandshake` for a client of an earlier revision, send it. Through stdio, the tool gives the annotation, and no header exists.

Every API rejects origins it does not allow. When `allowedOrigins` is configured, the HTTP and MCP surfaces answer `OPTIONS` preflight requests with 204 and emit `Access-Control-*` and `Vary: Origin` headers for allowed origins. Each core server and API also wires `onResponse` (`.on_response` / `.OnResponse`) to echo `X-Request-Id` on responses and stamp `WWW-Authenticate` on 401, and enforces per-capability authorization (`unauthenticated` 401, `forbidden` 403) and rate-limiting (`rate-limited` 429 with `retryAfterSeconds: 60`, which the HTTP surface also emits as `Retry-After: 60`) on `aircon.power.set` when `AIRCON_ADMIN_TOKEN` / `adminToken` is configured while keeping `GET /capabilities`, `aircon.status.get` and `tools/list` public.

### How the APIs use sessions

- One session per client ([Sessions](../../spec/invocation.md#sessions)): Each request or Cap'n Web batch opens one with `await using session = openSession(options)`. A WebSocket connection is one session, and closing it ends its subscriptions. The unit is a service in the context, so all sessions share it.
- Typed calls: `session.call(powerSet, input)` checks untrusted input against the input schema and returns a typed result. The MCP API checks its tool parameters with Effect Schema first.
- [Outcomes](../../spec/invocation.md#outcomes): Each API maps a value and a failure to its own form. A call failure rejects as a `CallFailureError`, which each API turns into a protocol error.
- Subscriptions: Each API uses `session.eventHandle(statusChanged).subscribe(…)` and stops when its client goes away:
  - GraphQL returns the subscription as the resolver's iterator; GraphQL calls `return()` when the client ends it.
  - Cap'n Web aborts the signal when the client disposes the `Following` object, the connection breaks, or the listener throws.
  - Elysia's `GET /status/changes` uses the request's signal and sends `retry: 1000` first so the response starts at once. `/status/follow` sends `{ "event": "following" }`, then `{ "event": "aircon.status.changed", "data": <status> }` per change. A WebSocket upgrade from a foreign origin gets 403.
  - MCP: `effect/ai` cannot add methods, so `Mcp.withEvents(aircon, unit, application.handler, options)` answers the events requests before the server sees them, and the server declares `extensions: Mcp.eventsExtensions`. A poll lease also ends when `dispose` runs. See [Push](../../spec/surfaces/mcp.md#push) and [Poll](../../spec/surfaces/mcp.md#poll).

### Run an API

```sh
node apis/main.ts graphql   # or capnweb, elysia, mcp
```

The API listens on `http://127.0.0.1:3000`. GraphQL and Cap'n Web also serve WebSockets on `ws://127.0.0.1:3001/graphql` and `ws://127.0.0.1:3001/rpc`. Elysia serves its WebSocket on the same port, at `ws://127.0.0.1:3000/status/follow`.

Follow the event in one terminal and change the unit in another:

```sh
# GraphQL, through server-sent events
curl -N http://127.0.0.1:3000/graphql -H 'Accept: text/event-stream' -H 'Content-Type: application/json' \
  -d '{"query":"subscription { statusChanged { power mode } }"}'
curl http://127.0.0.1:3000/graphql -H 'Content-Type: application/json' -d '{"query":"mutation { setPower(on: true) { __typename } }"}'

# Elysia, through server-sent events or a WebSocket
curl -N http://127.0.0.1:3000/status/changes
npx wscat -c ws://127.0.0.1:3000/status/follow
curl -X PATCH http://127.0.0.1:3000/status -H 'Content-Type: application/json' -d '{"power":true}'

# MCP, with events/stream of revision 2026-07-28
curl -N http://127.0.0.1:3000/mcp -H 'Accept: application/json, text/event-stream' -H 'Content-Type: application/json' \
  -H 'MCP-Protocol-Version: 2026-07-28' -H 'Mcp-Method: events/stream' -H 'Mcp-Name: aircon.status.changed' \
  -d '{"jsonrpc":"2.0","id":1,"method":"events/stream","params":{"name":"aircon.status.changed","arguments":{},"heartbeatMs":30000,"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

The MCP stream starts with `notifications/events/active`, which grants the suggested `heartbeatMs: 30000`. With no `heartbeatMs`, the grant is 15000. The server sends `notifications/events/heartbeat` each time the stream is idle for that interval ([Push](../../spec/surfaces/mcp.md#push)).

A Cap'n Web client:

```ts
import { newWebSocketRpcSession } from "capnweb";
import type { AirconApi } from "./apis/capnweb.ts";

using api = newWebSocketRpcSession<AirconApi>("ws://127.0.0.1:3001/rpc");
using following = await api.followStatus((status) => console.log(status));
await api.setPower(true);
```

## Run the tests

```sh
moon run example-aircon:test
```

The tests start each TypeScript program of the example as a process from its bundle. The task `example-aircon:test-programs` writes the bundles into `.out/programs/` before the tests, because a bundle starts in less time than its source modules.

The tests run the Python, Go, Rust and Blood catalog programs, so they need `python`, `go`, `cargo` and `blood`; proto installs them from [`.prototools`](../../.prototools). The tasks `example-aircon:test-rust`, `example-aircon:test-go` and `example-aircon:test-blood` build the Rust, Go and Blood programs first. The page tests need Chromium, which the task `cli:browser` installs.
