---
title: Quick start
description: Install AcidCat, write a catalog in any supported language, run it with a core, and serve it as a command line, an MCP server, an HTTP API, WebMCP tools and typed calls.
sidebar:
  order: 1
---

An AcidCat application has three parts:

1. A **catalog**: AcidCat's emitted intermediate representation (IR) and build-time contract, stored as canonical `*.acidcat.json`. Always author it in an expressive source (Pkl, a catalog library, or a core's code) so types stay DRY, reusable and statically checked, then emit `acidcatgen/*.acidcat.json`. Avoid authoring or editing `*.acidcat.json` directly in JSON unless unavoidable.
2. A **core**: it runs the capabilities. Use an official core, or write your own core.
3. The **surfaces**: the command line, the MCP server, the HTTP API, the WebMCP tools and the typed calls. The core serves them from one declaration.

This page builds a small air conditioner with one capability, `aircon.power.set`. Your choice in a tab applies to each step of the page.

::: caution
AcidCat is experimental. The packages are `0.x`, and a minor release can break their APIs. Pin exact versions.
:::

## 1. Install

### A catalog library

Each supported language has a catalog library:

<EcosystemTable of="catalog-languages" />

<EcosystemInstall of="catalog-languages" />

### A core

Each official core is one implementation of the [specification](/spec/). All of them serve the same surfaces, and write the same catalog.

<EcosystemTable of="cores" />

<EcosystemInstall of="cores" />

### The acid-cat command

The `acid-cat` command checks catalogs and tests cores. It comes from the npm package `@acid-cat/cli`, and needs Node.js 24 or later. Use it at build time only.

<PackageInstall packages="@acid-cat/cli" dev />

A project with no `package.json` runs it with a package runner, for example `npx @acid-cat/cli check`.

## 2. Write the catalog

A catalog library writes the catalog as JSON in [canonical form](/spec/catalog/#canonical-form). Every library writes the same bytes for the same catalog, so choose the language that your project uses.

The air conditioner example writes its catalog in each supported language. This excerpt of each source declares `aircon.power.set`, with the helper `setting` that it calls. The JSON tab shows what each source writes:

<CatalogExample capability="aircon.power.set" />

Run the source to write the JSON. These commands run in [`examples/aircon/catalog`](https://github.com/Hebilicious/acidcat/tree/main/examples/aircon/catalog):

<CatalogWrite />

Each command writes the same `aircon.acidcat.json`. Pkl writes JSON in its own key order, so `acid-cat format write` puts the file in canonical form. Then check the catalog:

<PackageRun command="acid-cat check aircon.acidcat.json" />

The command prints:

```txt
The catalog conforms.
```

Commit the source and the JSON together, and run `acid-cat check` in your build. [Write a catalog](/docs/guides/write-a-catalog/) shows a first catalog in each language.

## 3. Run it with a core

A core can also write the catalog from the code of the application. Then the code is the source of the catalog. This step declares `aircon.power.set` in a core, writes its catalog, and checks it.

Choose one owner for the catalog file, and declare each capability one time. When the code of a core owns the file, as in this step, you do not need the source of step 2. When the source of step 2 owns the file, do not declare the capability again: [share the catalog file](#share-the-catalog-file) tells how a program takes its declarations from the file.

<EcosystemTabs of="cores" own>
<TabItem for="core-ts">

```ts title="aircon.ts"
import { defineApp, defineCapability, fail, ok } from "@acid-cat/core-ts";
import type { ToJsonSchema } from "@acid-cat/core-ts";
import { z } from "zod";

const unit = { online: true, on: false };

export const powerSet = defineCapability({
  id: "aircon.power.set",
  description: "Turn the unit on or off.",
  audience: ["app", "cli", "mcp", "api"],
  destructive: true,
  idempotent: true,
  input: z.object({ on: z.boolean() }),
  failures: { Offline: z.object({ _tag: z.literal("Offline") }) },
  run: ({ on }) => {
    if (!unit.online) return fail({ _tag: "Offline" });
    unit.on = on;
    return ok(null);
  },
});

export const aircon = defineApp({
  title: "Air conditioner",
  targets: {
    app: { surfaces: ["typescript", "webmcp"] },
    cli: { surfaces: ["cli"] },
    mcp: { surfaces: ["mcp"] },
    api: { surfaces: ["http"] },
  },
  capabilities: [powerSet],
});

export const toJsonSchema: ToJsonSchema = (schema) => {
  if (!(schema instanceof z.ZodType)) throw new Error("Only Zod schemas.");
  return z.toJSONSchema(schema, { target: "draft-2020-12" });
};
```

- `run` returns `ok(value)`, `ok(report, { verdict: "negative" })` or `fail(failure)`. A failure is data, with its tag in `_tag`.
- `toJsonSchema` gives the converter of Zod to the core. It is optional for a schema that gives its own JSON Schema through Standard JSON Schema, as a Zod schema does.

Write the catalog from the application, and check it:

```ts title="catalog.ts"
import { writeFile } from "node:fs/promises";
import { renderCatalog } from "@acid-cat/core-ts";
import { aircon, toJsonSchema } from "./aircon.ts";

await writeFile("aircon.acidcat.json", renderCatalog(aircon, { toJsonSchema }));
```

<PackageRun before="node catalog.ts" command="acid-cat check aircon.acidcat.json" />

The command prints:

```txt
The catalog conforms.
```

</TabItem>
<TabItem for="core-effect">

```ts title="aircon.ts"
import { App, Capability } from "@acid-cat/core-effect";
import { Effect, Schema } from "effect";

const unit = { online: true, on: false };

const Offline = Schema.TaggedStruct("Offline", {});

export const powerSet = Capability.make({
  id: "aircon.power.set",
  description: "Turn the unit on or off.",
  audience: ["app", "cli", "mcp", "api"],
  destructive: true,
  idempotent: true,
  input: Schema.Struct({ on: Schema.Boolean }),
  failures: [Offline],
  run: ({ on }) =>
    Effect.gen(function* () {
      if (!unit.online) return yield* Effect.fail(Offline.make({}));
      unit.on = on;
      return null;
    }),
});

export const aircon = App.make({
  title: "Air conditioner",
  targets: {
    app: { surfaces: ["typescript", "webmcp"] },
    cli: { surfaces: ["cli"] },
    mcp: { surfaces: ["mcp"] },
    api: { surfaces: ["http"] },
  },
  capabilities: [powerSet],
});
```

- `run` is an Effect. Its value is the value of the call, and its error is a failure.
- Each failure is a `Schema.TaggedStruct`. Its tag is the failure tag of the catalog.

Write the catalog from the application, and check it:

```ts title="catalog.ts"
import { writeFile } from "node:fs/promises";
import { App } from "@acid-cat/core-effect";
import { aircon } from "./aircon.ts";

await writeFile("aircon.acidcat.json", App.render(aircon));
```

<PackageRun before="node catalog.ts" command="acid-cat check aircon.acidcat.json" />

The command prints:

```txt
The catalog conforms.
```

</TabItem>
<TabItem for="core-rust">

The library of the crate holds the application. Each program is a binary of the crate: the command line in `src/main.rs`, and each other program in `src/bin/`.

```rust title="src/lib.rs"
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use acid_cat_core::{App, Application, fail};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

pub struct Unit {
    online: AtomicBool,
    on: AtomicBool,
}

impl Default for Unit {
    fn default() -> Self {
        Unit { online: AtomicBool::new(true), on: AtomicBool::new(false) }
    }
}

type Capability = acid_cat_core::Capability<Unit>;

#[derive(Deserialize, JsonSchema)]
struct Power {
    on: bool,
}

#[derive(Serialize, JsonSchema)]
#[serde(tag = "_tag")]
enum Offline {
    Offline {},
}

pub fn aircon() -> Arc<Application<Unit>> {
    App::new()
        .title("Air conditioner")
        .target("app", ["typescript", "webmcp"])
        .target("cli", ["cli"])
        .target("mcp", ["mcp"])
        .target("api", ["http"])
        .capability(
            Capability::new("aircon.power.set", "Turn the unit on or off.")
                .audience(["app", "cli", "mcp", "api"])
                .destructive(true)
                .idempotent(true)
                .input::<Power>()
                .failures::<Offline>()
                .run(|Power { on }, call| async move {
                    let unit = call.context();
                    if !unit.online.load(Ordering::SeqCst) {
                        return fail(Offline::Offline {});
                    }
                    unit.on.store(on, Ordering::SeqCst);
                    Ok(())
                }),
        )
        .build()
        .expect("the application conforms")
}
```

- `Unit` holds the services of the application. `call.context()` gives them to the work.
- The work returns `Ok(value)` or `fail(failure)`. With no output type, the value is `null`.
- Each variant of the enum with `#[serde(tag = "_tag")]` is one failure. Its name is the tag.
- `build()` checks the application, and gives the rules that it breaks, if any.

Write the catalog from the application, and check it:

```rust title="src/bin/catalog.rs"
fn main() {
    print!("{}", home::aircon().render_catalog());
}
```

```sh
cargo run -q --bin catalog > aircon.acidcat.json
npx @acid-cat/cli check aircon.acidcat.json
```

The command prints:

```txt
The catalog conforms.
```

</TabItem>
<TabItem for="core-go">

A package `home` holds the application. Each command is a `cmd/` package under the module.

```go title="aircon.go"
package home

import (
	"context"
	"sync/atomic"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
)

type Unit struct {
	online atomic.Bool
	on     atomic.Bool
}

func NewUnit() *Unit {
	u := &Unit{}
	u.online.Store(true)
	return u
}

type Power struct {
	On bool `json:"on"`
}

type Offline struct{}

func (Offline) FailureTag() string { return "Offline" }

func Aircon() *acidcat.Application[*Unit] {
	powerSet := acidcat.NewCapability[*Unit, Power, acidcat.NoOutput, Offline](
		"aircon.power.set",
		"Turn the unit on or off.",
	).Audience("app", "cli", "mcp", "api").Destructive(true).Idempotent(true).Run(
		func(_ context.Context, in Power, call *acidcat.Call[*Unit, Offline]) (acidcat.NoOutput, error) {
			unit := call.Context()
			if !unit.online.Load() {
				return acidcat.NoOutput{}, call.Fail(Offline{})
			}
			unit.on.Store(in.On)
			return acidcat.NoOutput{}, nil
		},
	)

	app, err := acidcat.NewApp[*Unit]().
		Title("Air conditioner").
		Target("app", "go", "webmcp").
		Target("cli", "cli").
		Target("mcp", "mcp").
		Target("api", "http").
		Capability(powerSet).
		Build()
	if err != nil {
		panic(err)
	}
	return app
}
```

- `Unit` holds the services of the application. `call.Context()` gives them to the work.
- The work returns `(value, nil)` or `call.Fail(failure)`. With `acidcat.NoOutput`, the value is `null`.
- Each failure implements `FailureTag() string`. Its return value is the tag.
- `Build()` checks the application, and returns the rules that it breaks, if any.

Write the catalog from the application, and check it:

```go title="catalog.go"
package main

import (
	"fmt"

	"example.com/home"
)

func main() {
	fmt.Print(home.Aircon().RenderCatalog())
}
```

```sh
go run ./cmd/catalog > aircon.acidcat.json
npx @acid-cat/cli check aircon.acidcat.json
```

The command prints:

```txt
The catalog conforms.
```

</TabItem>
<TabItem for="core-blood">

A Blood package holds the catalog builder and `AppBackend` layer:

```blood title="main.blood"
namespace home

pub fn build_app() -> Result<acidcat.core.App, str> {
    let cat = acidcat.catalog.Catalog.new(.Some("Air conditioner"), .None)
    cat.target("app", acidcat.catalog.Target { surfaces: ["blood", "webmcp"] })
    cat.target("cli", acidcat.catalog.Target { surfaces: ["cli"] })
    cat.target("mcp", acidcat.catalog.Target { surfaces: ["mcp"] })
    cat.target("api", acidcat.catalog.Target { surfaces: ["http"] })
    let offline = cat.def_type("Offline", acidcat.catalog.json_object([("type", acidcat.catalog.json_str("object"))]))
    cat.capability("aircon.power.set", acidcat.catalog.Capability {
        description: "Turn the unit on or off.",
        audience: ["app", "cli", "mcp", "api"],
        destructive: .Some(true),
        idempotent: .Some(true),
        input: .Some(acidcat.catalog.json_object([
            ("type", acidcat.catalog.json_str("object")),
            ("required", acidcat.catalog.json_strings(["on"])),
            ("properties", acidcat.catalog.json_object([
                ("on", acidcat.catalog.json_object([("type", acidcat.catalog.json_str("boolean"))])),
            ])),
        ])),
        failures: acidcat.catalog.schema_map([("Offline", offline)]),
    })
    acidcat.core.App.from_catalog(cat, acidcat.core.AppBuildOptions {})
}
```

- `App.from_catalog` compiles every schema once and validates the catalog.
- Provide an `AppBackend` shareable service layer to run handlers; return `HandlerOutcome.value(...)` or `HandlerOutcome.failure(...)`.
- `app.render_catalog()` writes the canonical catalog JSON.

Write the catalog and check it:

```sh
blood run home.catalog > aircon.acidcat.json
npx @acid-cat/cli check aircon.acidcat.json
```

The command prints:

```txt
The catalog conforms.
```

</TabItem>
<TabItem for="your-own-core">

<OwnCore />

</TabItem>
</EcosystemTabs>

- `targets` names four groups of clients. Each target lists the surfaces that serve it. The `app` target is for code in the same process and for the WebMCP tools of a web page.
- `audience` gives the targets that can use the capability. A target that is not in the audience does not see the capability.
- `destructive` and `idempotent` are hints. MCP and WebMCP clients get them as `destructiveHint` and `idempotentHint`, so an agent knows to ask before it turns the unit off.

## 4. Serve the surfaces

Each surface serves the catalog of one target: the capabilities that the target can use.

### Command line

<EcosystemTabs of="cores">
<TabItem for="core-ts">

```ts title="cli.ts"
import { cliMain } from "@acid-cat/core-ts";
import { aircon, toJsonSchema } from "./aircon.ts";

cliMain(aircon, { name: "home", version: "0.1.0", context: {}, toJsonSchema });
```

```sh
$ node cli.ts aircon power set --on
$ node cli.ts aircon power set --help
Usage: home aircon power set --on

Turn the unit on or off.

Flags:
  --on
```

</TabItem>
<TabItem for="core-effect">

```ts title="cli.ts"
import { NodeCli } from "@acid-cat/core-effect/node";
import { Layer } from "effect";
import { aircon } from "./aircon.ts";

NodeCli.main(aircon, Layer.empty, { name: "home", version: "0.1.0" });
```

The capability needs no services, so the layer is `Layer.empty`.

```sh
$ node cli.ts aircon power set --on
$ node cli.ts aircon power set --help
Usage: home aircon power set --on

Turn the unit on or off.

Flags:
  --on
```

</TabItem>
<TabItem for="core-rust">

```rust title="src/main.rs"
use std::sync::Arc;

use acid_cat_core::cli::{CliOptions, cli_main};

#[tokio::main]
async fn main() {
    let unit = Arc::new(home::Unit::default());
    cli_main(home::aircon(), unit, CliOptions::new("home", "0.1.0")).await;
}
```

```sh
$ cargo run -q --bin home -- aircon power set --on
$ cargo run -q --bin home -- aircon power set --help
Usage: home aircon power set --on

Turn the unit on or off.

Flags:
  --on
```

</TabItem>
<TabItem for="core-go">

```go title="main.go"
package main

import (
	"example.com/home"
	"github.com/Hebilicious/acidcat/packages/core-go/cli"
)

func main() {
	cli.CLIMain(home.Aircon(), home.NewUnit(), cli.NewCLIOptions("home", "0.1.0"))
}
```

```sh
$ go run ./cmd/home -- aircon power set --on
$ go run ./cmd/home -- aircon power set --help
Usage: home aircon power set --on

Turn the unit on or off.

Flags:
  --on
```

</TabItem>
<TabItem for="core-blood">

```blood title="cli.blood"
namespace home

pub fn main() -> u8 {
    provide { std.sys.Host, std.tasks.PoolTasks } {
        let .Ok(app) = build_app() else { return 1u8 }
        let code = provide { HomeBackend } {
            acidcat.core.run_cli_process(app, acidcat.core.CliOptions { name: "home", version: "0.1.0" }, collect_args())
        }
        code.to_u8()
    }
}
```

```sh
$ blood build home.main -o home
$ ./home aircon power set --on
$ ./home aircon power set --help
Usage: home aircon power set --on

Turn the unit on or off.

Flags:
  --on
```

</TabItem>
</EcosystemTabs>

The command line has one command for each capability in the target of the `cli` target. The segments of the id give the path of the command. The capability has no output schema, so its value is `null`, and the command line writes nothing for it. The command `listCatalog` lists every command.

### MCP server through stdio

<EcosystemTabs of="cores">
<TabItem for="core-ts">

```ts title="mcp.ts"
import { mcpStdioMain } from "@acid-cat/core-ts";
import { aircon, toJsonSchema } from "./aircon.ts";

mcpStdioMain(aircon, { name: "home", version: "0.1.0", context: {}, toJsonSchema });
```

Give the command `node mcp.ts` to your MCP client.

</TabItem>
<TabItem for="core-effect">

```ts title="mcp.ts"
import { NodeMcp } from "@acid-cat/core-effect/node";
import { Layer } from "effect";
import { aircon } from "./aircon.ts";

NodeMcp.main(aircon, Layer.empty, { name: "home", version: "0.1.0" });
```

Give the command `node mcp.ts` to your MCP client. Effect logs go to standard error.

</TabItem>
<TabItem for="core-rust">

```rust title="src/bin/mcp.rs"
use std::sync::Arc;

use acid_cat_core::mcp::{McpStdioOptions, serve_stdio};

#[tokio::main]
async fn main() {
    let unit = Arc::new(home::Unit::default());
    serve_stdio(home::aircon(), unit, McpStdioOptions::new("home", "0.1.0")).await;
}
```

Run `cargo build`, then give the command `target/debug/mcp` to your MCP client.

</TabItem>
<TabItem for="core-go">

```go title="mcp.go"
package main

import (
	"example.com/home"
	"github.com/Hebilicious/acidcat/packages/core-go/mcp"
)

func main() {
	mcp.ServeStdio(home.Aircon(), home.NewUnit(), mcp.NewStdioOptions("home", "0.1.0"))
}
```

Run `go build -o mcp ./cmd/mcp`, then give the command `./mcp` to your MCP client.

</TabItem>
<TabItem for="core-blood">

```blood title="mcp.blood"
namespace home

pub fn main() -> u8 {
    provide { std.sys.Host, std.tasks.PoolTasks } {
        let .Ok(app) = build_app() else { return 1u8 }
        let opts = acidcat.core.McpStdioOptions { name: "home", version: "0.1.0" }
        let _ = provide { HomeBackend } {
            acidcat.core.run_mcp_stdio(app, opts, [], .None)
        }
        0u8
    }
}
```

Build the binary with `blood build home.mcp -o mcp`, then give `./mcp` to your MCP client.

</TabItem>
</EcosystemTabs>

The client starts the server as a process. The server has one tool, `aircon_power_set`, with the annotations `destructiveHint: true` and `idempotentHint: true`.

::: caution
Standard output carries only MCP messages. Never write to standard output from a capability that this server serves.
:::

### HTTP API and MCP through HTTP

The HTTP surface serves the `api` target, and the MCP surface serves the `mcp` target. One server serves both, by path prefix.

<EcosystemTabs of="cores">
<TabItem for="core-ts">

`httpHandler` and `mcpHandler` give web handlers: functions from a `Request` to a `Response`. `serve` from `@acid-cat/core-ts/node` serves them on Node.js.

```ts title="serve.ts"
import { httpHandler, mcpHandler } from "@acid-cat/core-ts";
import { serve } from "@acid-cat/core-ts/node";
import { aircon, toJsonSchema } from "./aircon.ts";

const mcp = mcpHandler(aircon, { name: "home", version: "0.1.0", allowedOrigins: [], toJsonSchema, context: {} });
const http = httpHandler(aircon, { allowedOrigins: [], toJsonSchema, context: {} });

const server = await serve({ "/mcp": mcp, "/": http }, { port: 3000 });
console.log(server.url);
```

Start it with `node serve.ts`.

</TabItem>
<TabItem for="core-effect">

`Http.toWebHandler` and `Mcp.toWebHandler` give web handlers: functions from a `Request` to a `Response`. `NodeServer` serves them on Node.js, until its scope closes.

```ts title="serve.ts"
import { Http, Mcp } from "@acid-cat/core-effect";
import * as NodeServer from "@acid-cat/core-effect/NodeServer";
import { Console, Effect, Layer } from "effect";
import { aircon } from "./aircon.ts";

const mcp = Mcp.toWebHandler(aircon, Layer.empty, { name: "home", version: "0.1.0", allowedOrigins: [] });
const http = Http.toWebHandler(aircon, Layer.empty, { allowedOrigins: [] });

Effect.runFork(
  Effect.scoped(
    Effect.gen(function* () {
      const server = yield* NodeServer.serve({ "/mcp": mcp, "/": http }, { port: 3000 });
      yield* Console.log(server.url);
      return yield* Effect.never;
    }),
  ),
);
```

Start it with `node serve.ts`.

</TabItem>
<TabItem for="core-rust">

`HttpSurface` and `McpSurface` are handlers. `remote::serve` serves them by path prefix.

```rust title="src/bin/serve.rs"
use std::sync::Arc;

use acid_cat_core::http::{HttpOptions, HttpSurface};
use acid_cat_core::mcp::{McpOptions, McpSurface};

#[tokio::main]
async fn main() {
    let (app, unit) = (home::aircon(), Arc::new(home::Unit::default()));
    let mcp = McpSurface::new(app.clone(), unit.clone(), McpOptions::new("home", "0.1.0"));
    let http = HttpSurface::new(app, unit, HttpOptions::default());
    let server = acid_cat_core::remote::serve(
        "127.0.0.1:3000".parse().expect("an address"),
        vec![("/mcp".into(), Arc::new(mcp)), ("/".into(), Arc::new(http))],
    )
    .await
    .expect("the server starts");
    println!("{}", server.url());
    std::future::pending::<()>().await;
}
```

Start it with `cargo run -q --bin serve`.

</TabItem>
<TabItem for="core-go">

`httpapi.Surface` and `mcp.Surface` are route handlers. `remote.Serve` serves them by path prefix.

```go title="serve.go"
package main

import (
	"context"
	"fmt"

	"example.com/home"
	"github.com/Hebilicious/acidcat/packages/core-go/httpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/mcp"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

func main() {
	app, unit := home.Aircon(), home.NewUnit()
	mcpSurface := mcp.NewSurface(app, unit, mcp.NewOptions("home", "0.1.0"))
	httpSurface := httpapi.NewSurface(app, unit, httpapi.DefaultOptions())
	server, err := remote.Serve(
		context.Background(),
		remote.Listen{Address: "127.0.0.1:3000"},
		[]remote.Route{
			{Prefix: "/mcp", Handler: mcpSurface},
			{Prefix: "/", Handler: httpSurface},
		},
	)
	if err != nil {
		panic(err)
	}
	fmt.Println(server.URL())
	select {}
}
```

Start it with `go run ./cmd/serve`.

</TabItem>
<TabItem for="core-blood">

`HttpRoute.surface` and `HttpRoute.mcp` mount the HTTP and MCP surfaces on an `HttpRouteTable`, served by `serve_http_until_cancelled`.

```blood title="serve.blood"
namespace home

pub fn main() -> u8 {
    provide { std.sys.Host, std.tasks.PoolTasks } {
        let .Ok(app) = build_app() else { return 1u8 }
        let cancel = acidcat.core.CancelToken.new()
        let mcp = acidcat.core.McpSurface.new(app, acidcat.core.McpHttpOptions { name: "home", version: "0.1.0" }, [], .None)
        let routes = acidcat.core.HttpRouteTable.from_routes([
            acidcat.core.HttpRoute.mcp("/mcp", mcp),
            acidcat.core.HttpRoute.surface("/", app, acidcat.core.HttpSurfaceOptions {}, .None),
        ])
        let _ = provide { HomeBackend } {
            acidcat.core.serve_http_until_cancelled(
                acidcat.core.HttpListen.Tcp { host: "127.0.0.1", port: 3000u16 },
                routes,
                cancel,
                |url| { std.sys.Stdio.println(url) },
            )
        }
        routes.release()
        cancel.release()
        0u8
    }
}
```

Start it with `blood run home.serve`.

</TabItem>
</EcosystemTabs>

The server prints `http://127.0.0.1:3000`. Call the capability from another terminal:

```sh
$ curl -X POST http://127.0.0.1:3000/capabilities/aircon.power.set \
    -H 'Content-Type: application/json' -d '{"on":true}'
{"ok":true,"value":null}
```

An input that does not match the schema gets the status 422 and the call failure `invalid-input`. The capability does not run. MCP clients connect to `http://127.0.0.1:3000/mcp`.

The server listens on `127.0.0.1` with plain HTTP. For clients on the network, end TLS on the platform in front of it, and listen on `0.0.0.0`.

### WebMCP tools in a web page

The [WebMCP surface](/spec/surfaces/webmcp/) registers each capability in the catalog of a target as a tool of the browser, so an agent in the browser can call it. The session uses the `app` target, which has the `webmcp` surface.

<EcosystemTabs of="cores">
<TabItem for="core-ts">

`installWebMcp(session)` registers the available capabilities of the session as tools. With no WebMCP host in the browser, it returns `undefined`, and the page works without tools.

```ts title="page.ts"
import { createSession, installWebMcp } from "@acid-cat/core-ts";
import { aircon, toJsonSchema } from "./aircon.ts";

const session = createSession(aircon, { target: "app", context: {}, toJsonSchema });
const webmcp = installWebMcp(session);
webmcp?.status.subscribe(({ phase, message }) => console.log(phase, message));
```

The result also has `retry()`, for the last failed update, and `dispose()`, which removes all tools.

</TabItem>
<TabItem for="core-effect">

`WebMcp.install(session)` registers the available capabilities of the session as tools, until the scope closes. With no WebMCP host in the browser, it gives `Option.none()`, and the page works without tools.

```ts title="page.ts"
import { Session, WebMcp } from "@acid-cat/core-effect";
import { Console, Effect, Option, Stream, SubscriptionRef } from "effect";
import { aircon } from "./aircon.ts";

const program = Effect.gen(function* () {
  const session = yield* Session.make(aircon, { target: "app" });
  const webmcp = yield* WebMcp.install(session);
  if (Option.isSome(webmcp)) {
    yield* SubscriptionRef.changes(webmcp.value.status).pipe(
      Stream.runForEach(({ phase, message }) => Console.log(phase, message)),
      Effect.forkScoped,
    );
  }
  return yield* Effect.never;
});

Effect.runFork(program.pipe(Effect.scoped));
```

The installation also has `retry`, for the last failed update, and `remove`, which removes all tools while the session stays open.

</TabItem>
<TabItem for="core-rust">

The Rust core has no WebMCP surface, because WebMCP runs in a web page and the Rust core runs as a process. Its catalog can still list the `webmcp` surface, so a page on a TypeScript core can serve the same target.

</TabItem>
<TabItem for="core-go">

The Go core has no WebMCP surface, because WebMCP runs in a web page and the Go core runs as a process. Its catalog can still list the `webmcp` surface, so a page on a TypeScript core can serve the same target.

</TabItem>
<TabItem for="core-blood">

The Blood core has no WebMCP surface, because WebMCP runs in a web page and the Blood core runs as a process. Its catalog can still list the `webmcp` surface, so a page on a TypeScript core can serve the same target.

</TabItem>
</EcosystemTabs>

Bundle `page.ts` for the browser with your bundler, and load it in the page. In a browser with WebMCP, the tool `aircon.power.set` appears, and the status goes to `ready`. The [example pages](/examples/web-page/) show the status, and remove a tool while its capability is unavailable.

### Typed calls in the same process

The [TypeScript surface](/spec/surfaces/typescript/) gives code in the same process typed calls, for example a user interface or your own API. The session uses the `app` target, which has the `typescript` surface.

<EcosystemTabs of="cores">
<TabItem for="core-ts">

```ts title="call.ts"
import { createSession } from "@acid-cat/core-ts";
import { aircon, powerSet, toJsonSchema } from "./aircon.ts";

await using session = createSession(aircon, { target: "app", context: {}, toJsonSchema });
const result = await session.call(powerSet, { on: true });
console.log(result);
```

```sh
$ node call.ts
{ ok: true, value: null }
```

</TabItem>
<TabItem for="core-effect">

`Handles.open` gives a session with promises, for code that does not use Effect. In an Effect program, use `Session.make` and `session.call`.

```ts title="call.ts"
import { Handles } from "@acid-cat/core-effect";
import { Layer } from "effect";
import { aircon, powerSet } from "./aircon.ts";

await using session = await Handles.open(aircon, Layer.empty, { target: "app" });
const result = await session.call(powerSet, { on: true });
console.log(result);
```

```sh
$ node call.ts
{ ok: true, value: null }
```

</TabItem>
<TabItem for="core-rust">

The TypeScript surface is for TypeScript code, so the Rust core does not serve it. Rust code in the same process opens a session with `Session::open(&app, target, context)`, and calls `invoke` and `subscribe`.

</TabItem>
<TabItem for="core-go">

The TypeScript surface is for TypeScript code, so the Go core does not serve it. Go code in the same process opens a session with `acidcat.OpenSession(app, target, context)`, and calls `Invoke` and `Subscribe`.

</TabItem>
<TabItem for="core-blood">

The TypeScript surface is for TypeScript code, so the Blood core does not serve it. Blood code in the same process opens a linear session with `acidcat.core.Session.open(app, target, opts)`, provides an `AppBackend` layer, and calls `invoke` and `subscribe`.

</TabItem>
</EcosystemTabs>

`session.call` checks the input against the input schema. The result is `{ ok: true, value }` or `{ ok: false, error }`, where `error` is a failure such as `Offline`.

## Share the catalog file

The canonical `*.acidcat.json` file is AcidCat's emitted intermediate representation (IR) and build-time contract. Always author the catalog in one expressive source — the code of one core, as in step 3, or a source in step 2 — and emit `acidcatgen/*.acidcat.json`. Avoid authoring or editing `*.acidcat.json` directly in JSON unless unavoidable. With one program in one language, the types of each handler come from the declarations of the core, so you write nothing two times.

Each other program takes its declarations and its types from the catalog file at build time, with `acid-cat generate <core>`. Its author writes only the handlers. Put AcidCat-generated files in `acidcatgen/` and add `**/acidcatgen/** linguist-generated=true` to `.gitattributes` so generated files stay visually separate from hand-written source:

<PackageRun command="acid-cat generate ts acidcatgen/aircon.acidcat.json --out acidcatgen/catalog.ts" />

Use `generate effect … --out acidcatgen/catalog.ts` for core-effect, `generate rust … --out src/acidcatgen/mod.rs` for core-rust, `generate go … --out acidcatgen/catalog.go` for core-go, and `generate blood … --out acidcatgen/catalog.blood` for core-blood. The program spreads each generated declaration, and adds its handler. This excerpt of [`examples/aircon/core-ts/unit.ts`](https://github.com/Hebilicious/acidcat/blob/main/examples/aircon/core-ts/unit.ts) shows one capability:

```ts
import * as catalog from "./acidcatgen/catalog.ts";
// …

const capability = capabilitiesFor<Context>();
// …

export const powerSet = capability({
  ...catalog.airconPowerSet,
  run: ({ on }, { context }) => change(context.unit, { power: on }),
});
```

- The build fails when the program and the catalog file disagree. Compare the catalog that the program writes with the file in a test, byte for byte, and run `acid-cat generate` with `--check` in CI.
- The program does not read the catalog file when it runs. The generated file holds the schemas as code.
- Do not declare the capabilities again with a schema library and compare two catalogs. Each schema library writes JSON Schema in its own way.

## What you have

- One declaration of `aircon.power.set`.
- A catalog, `aircon.acidcat.json`, that `acid-cat check` accepts.
- Surfaces that take the same input and return the same failure, `Offline`.

## Next steps

- Learn the parts: [Catalog](/docs/concepts/catalog/), [Capabilities](/docs/concepts/capabilities/) and [Targets](/docs/concepts/targets/).
- Add events, aliases, state and services: <CoreGuides />.
- See the complete air conditioner, with every surface, on each core: [Examples](/examples/).
