# Packages

This directory holds the AcidCat tools and one reference implementation of the specification. The specification in [`spec/`](../spec/README.md) does not depend on any of it. Each package is a Moon project with a `test` task, and the TypeScript packages share a pnpm workspace.

## Tools for every implementation

These packages work with an implementation in any language.

| Package | Directory | Registry name | Use |
| --- | --- | --- | --- |
| Command line | [`cli/`](cli) | npm `@acid-cat/cli` | Built with `@acid-cat/core-effect` from its own [AcidCat catalog](cli/cli.pkl): check and format catalogs, print the catalog of a target, generate declarations for core-effect, core-ts, core-rust, core-go, core-blood (`acid-cat generate`), Cap'n Proto schemas and shared RPC codec bindings (`acid-cat generate capnp`), or pure-message Protobuf3 with `nanopb` `.options` (`acid-cat generate proto`), and test implementations with `acid-cat conform` |
| Catalog library for TypeScript | [`catalog/typescript/`](catalog/typescript) | npm `@acid-cat/catalog` | Write a catalog in TypeScript |
| Catalog library for Python | [`catalog/python/`](catalog/python) | PyPI `acid-cat-catalog` | Write a catalog in Python |
| Catalog library for Go | [`catalog/go/`](catalog/go) | Go `github.com/Hebilicious/acidcat/packages/catalog/go` | Write a catalog in Go |
| Catalog library for Rust | [`catalog/rust/`](catalog/rust) | crates.io `acid-cat-catalog` | Write a catalog in Rust |
| Catalog library for Blood | [`catalog/blood/`](catalog/blood) | Blood `acidcat.catalog` (Git tag `packages/catalog/blood/v0.1.0`) | Write a catalog in Blood |
| Catalog module for Pkl | [`catalog/pkl/`](catalog/pkl) | Pkl `package://pkg.pkl-lang.org/github.com/Hebilicious/acidcat/acid-cat-catalog` | Write a catalog in Pkl |

## Reference implementation in TypeScript

These packages are one way to implement the specification. Reference implementations in more languages will follow. An implementation in another language does not use these packages: it follows the specification, and `acid-cat conform` tests it.

The cores in this repository also take the rules they share from the formal model in [`model/`](../model/README.md). Each core reads the generated data, and its tests run every case that the model generates.

| Package | Directory | Registry name | Use |
| --- | --- | --- | --- |
| Specification data | [`spec-ts/`](spec-ts) | npm `@acid-cat/spec-ts` | The fixed details of the specification as TypeScript data and pure functions, with no dependencies. Its shared constants are generated from [`model/`](../model/README.md) |
| Core for Effect | [`core-effect/`](core-effect) | npm `@acid-cat/core-effect` | Serve capabilities, written fully in Effect: capabilities are Effect programs, sessions are scopes, services are layers |
| Core for TypeScript | [`core-ts/`](core-ts) | npm `@acid-cat/core-ts` | Serve capabilities in plain TypeScript, with no Effect dependency: capabilities return promises, inputs use Standard Schema |
| MCP handshake | [`mcp-handshake/`](mcp-handshake) | npm `@acid-cat/mcp-handshake` | Serve MCP clients of earlier revisions, which open the session with `initialize`, from an MCP server through HTTP. Both TypeScript cores re-export it. The Rust, Go and Blood cores serve the handshake themselves |
| Toolkit | [`toolkit/`](toolkit) | None: private | Catalog checking, code generation and protocol conformance library. `@acid-cat/cli` bundles it into `dist/`, and workspace packages import it directly so they do not depend on the CLI binary package |
| Shared TypeScript code | [`shared-ts/`](shared-ts) | None: private | The run-time code that the TypeScript packages share, in plain TypeScript: both cores, and the reader of request bodies of `@acid-cat/mcp-handshake`. The build of each of these packages bundles it, so it is not published |
| Cap'n Proto RPC runtime | [`capnp-ts/`](capnp-ts) | None: private | Pure TypeScript Level 1 two-party Cap'n Proto RPC runtime and stream/WebSocket framing built on `capnp-es`, with no `@acid-cat/*` dependencies. The build of each TypeScript package that uses it bundles it, so it is not published |
| Contributor multi-core harness | [`core-suite/`](core-suite) | None: private | Internal contributor test harness for language surfaces (`--language`), forwarded CLI, blocking CLI interrupts, per-request context, broken-fixture self-tests, cross-language Cap'n Proto interop, and five-core generated-code conformance |

`@acid-cat/spec-ts` holds only data and pure functions. Runtime code, such as servers and I/O, goes in the cores and in `@acid-cat/mcp-handshake`, which works in front of either core.

Run-time code that more than one TypeScript package needs in the same way goes in `@acid-cat/shared-ts`, one time. It is a private workspace package. Each core lists it in `devDependencies`, and so does `@acid-cat/mcp-handshake`, which reads request bodies with it. The build of each of these packages bundles its code and its types into the `dist/` of the package (see [npm](#npm)). The `devDependencies` of the published manifest name it, but no published code or declaration file imports it, and a user does not install it. Its only dependency is `@acid-cat/spec-ts`, and code that needs Effect stays in `@acid-cat/core-effect`.

When a test of a TypeScript package starts a program as a process, it starts the bundle of the program. The `test-programs` task of the package writes the bundles into `.out/programs/` with [`scripts/bundle-programs.ts`](../scripts/bundle-programs.ts), and the `test` task depends on it. A bundle starts in less time than its source modules, because Node does not load and strip the types of each module. Run the tests with `moon run <package>:test`, so that the bundles are up to date.

### Two TypeScript cores

Each core is complete in its own style, and neither wraps the other. Both serve the TypeScript surface and the five protocol surfaces (MCP, HTTP, Cap'n Proto, CLI and WebMCP), take the fixed details from `@acid-cat/spec-ts`, write an application's catalog from its code, pass every check of `acid-cat conform`, and pass the internal contributor harness [`@acid-cat/core-suite`](core-suite/README.md) (including `--language`). The [Rust core](#reference-implementation-in-rust), the [Go core](#reference-implementation-in-go) and the [Blood core](#reference-implementation-in-blood) have the same features, except WebMCP, which runs in a web page. They serve the [Rust surface](../spec/surfaces/rust.md), the [Go surface](../spec/surfaces/go.md) and the [Blood surface](../spec/surfaces/blood.md) in place of the TypeScript surface, and pass `core-suite --language` through their fixture adapters. All four language surfaces map the [programmatic surface](../spec/surfaces/programmatic.md).

| | `@acid-cat/core-effect` | `@acid-cat/core-ts` |
| --- | --- | --- |
| Capability | An Effect program | A function that returns a promise |
| Schemas | Effect Schema | Any Standard Schema library |
| Services | Layers | A context object |
| Cancellation | Fiber interruption | `AbortSignal` |
| MCP server | `effect/ai/McpServer` | Built in |
| Command line | `effect/cli` | Built in |
| Node.js server | `NodeServer`, which serves in a scope | `serve` from `@acid-cat/core-ts/node` |
| Client through a Unix socket | `NodeHttpClient.layerUndiciOptions` of `@effect/platform-node` | `unixSocketFetch` from `@acid-cat/core-ts/node` |
| Availability and state | A `SubscriptionRef` | An observable source |
| Handles for code without Effect | `Handles.make`, `Handles.open` | `createSession` |
| A server in the command line | A capability with `finishAfterCancel: true` that waits for `Session.cancelled` | A capability with `finishAfterCancel: true` that waits for `call.signal`. `runMcpStdio` takes it as `signal` |

Each command of the command line of a core comes from the catalog. A server, or an MCP server through stdio, is a capability of the target `cli`, such as `aircon serve` and `aircon mcp` in [the example](../examples/aircon/README.md#serve-the-unit). A program runs some capabilities itself, and forwards the others to a server through the HTTP client of its core.

## Reference implementation in Rust

| Package | Directory | Registry name | Use |
| --- | --- | --- | --- |
| Core for Rust | [`core-rust/`](core-rust) | crates.io `acid-cat-core` | Serve capabilities and events in Rust, on Tokio (`native` feature for HTTP, MCP and CLI; default `capnp` feature adds the Cap'n Proto surface), or on `wasm32-unknown-unknown` (`default-features = false`) with `Application`, `Session`, and transport-agnostic HTTP and WebSocket framing |

`acid-cat-core` does not use the TypeScript packages. It follows the specification, and its tests run `acid-cat conform` against the conformance fixture, which [`examples/fixture/main.rs`](core-rust/examples/fixture/main.rs) serves. It writes an application's catalog from its code with `acid-cat-catalog`. It has no WebMCP surface, because WebMCP runs in a web page. Rust code in the same process opens a `Session`, which serves the [Rust surface](../spec/surfaces/rust.md).

## Reference implementation in Go

| Package | Directory | Registry name | Use |
| --- | --- | --- | --- |
| Core for Go | [`core-go/`](core-go) | Go `github.com/Hebilicious/acidcat/packages/core-go` | Serve capabilities and events in Go through the Go surface, the MCP surface (HTTP and stdio, with push, poll and webhook delivery), the HTTP surface, the Cap'n Proto surface (`capnpapi`, pure Go) and the CLI surface |

`core-go` does not use the TypeScript packages. It follows the specification, and its tests run `acid-cat conform` against the conformance fixture, which [`cmd/fixture/main.go`](core-go/cmd/fixture/main.go) serves. It writes an application's catalog from its code with `packages/catalog/go`. It has no WebMCP surface, because WebMCP runs in a web page. Go code in the same process opens a `Session`, which serves the [Go surface](../spec/surfaces/go.md).

## Reference implementation in Blood

| Package | Directory | Registry name | Use |
| --- | --- | --- | --- |
| Core for Blood | [`core-blood/`](core-blood) | Blood `acidcat.core` (Git tag `packages/core-blood/v0.1.0`) | Serve capabilities and events in Blood through the Blood surface, the MCP surface (HTTP and stdio, with push, poll and webhook delivery), the HTTP surface, the Cap'n Proto surface and the CLI surface |

`acidcat.core` does not use the TypeScript packages. It follows the specification, and its tests run `acid-cat conform` against the conformance fixture, which [`fixture/`](core-blood/fixture) serves. It writes an application's catalog from its code with `acidcat.catalog` (`packages/catalog/blood`), validates schemas with [`jsonschema-blood`](https://github.com/Hebilicious/jsonschema-blood), and runs Cap'n Proto RPC with [`capnp-blood`](https://github.com/Hebilicious/capnp-blood). It has no WebMCP surface, because WebMCP runs in a web page. Blood code in the same process opens a linear `Session` with an `AppBackend` service layer, which serves the [Blood surface](../spec/surfaces/blood.md). Blood `0.0.21` is pre-alpha; see [`core-blood/README.md`](core-blood/README.md#status-and-caveats).
## Publishing

[Kazix](https://github.com/Hebilicious/kazix) makes the releases in [`release.yml`](../.github/workflows/release.yml). [`kazix.pkl`](../kazix.pkl) holds its settings, and each package's manifest (or latest tag for Go modules) holds its version.

To release, merge the release pull request (`kazix-release/main`). On push to `main`, `release.yml` runs `kazix github release` to push each release tag and create its GitHub release, and each new tag starts its registry's release workflow.

### The release pull request

Kazix reads the commits on `main` (`source = "notes-or-commits"`, with optional `.kazix/notes/*.json` overrides) and keeps one release pull request (`chore(release): release main` on `kazix-release/main`) open.

- A package gets a release when an explicit `.kazix/notes/*.json` change note targets it, or when a commit of type `feat`, `fix`, `perf` or `revert`, or a breaking change (`!`), changes a file in its directory. Other types, and files outside the versioned packages, give no release.
- Before 1.0, `feat` and a breaking change (`!`) increase the minor version (`preMajor.majorAsMinor = true`). `fix`, `perf` and `revert` increase the patch version.
- The pull request changes the versions in the package files and each package's `CHANGELOG.md`, which Kazix writes.
- The six npm packages are in the fixed `npm` group in `kazix.pkl`: they always have the same version, release together, and publish one group tag (`npm/v<version>`).
- The private packages `@acid-cat/shared-ts`, `@acid-cat/capnp-ts` and `@acid-cat/toolkit` are in the same `npm` group, because the build of each TypeScript package that uses them bundles them. A change to any of them alone then releases the npm packages. `moon run npm-packages` checks that each stays in that group. Test-only private workspace packages such as `@acid-cat/core-suite` are never bundled and are not in the release group.
- On each push to `main`, `release.yml` updates the release pull request on top of `main` (`kazix ci release-pr`). Do not update its branch by hand.

### Rust crates that depend on each other

- Five Rust crates use `acid-cat-catalog` or `acid-cat-core` through a path: `packages/core-rust`, the two crates in `examples/aircon`, `packages/core-suite/test/rust-harness`, and `explore`. Each crate's `Cargo.lock` records the version it uses.
- `kazix.pkl` lists each `Cargo.lock` as a `CargoLockVersionFile`, so the release pull request updates the version in every lockfile.
- Each Rust test runs cargo with `--locked`, so a lock file with an old version fails the test.
- `core-rust` declares `dependsOn { "catalog-rust" }` in `kazix.pkl`, so a release of `acid-cat-catalog` also updates the `acid-cat-catalog` dependency version in `packages/core-rust/Cargo.toml`. crates.io does not have that version before the release, so `moon run core-rust:package` builds the core with `acid-cat-catalog` from `packages/catalog/rust`.
- One release can publish `acid-cat-catalog` and `acid-cat-core` together. The core's release workflow waits until crates.io has the `acid-cat-catalog` version that the core requires, then publishes the core.

### The `kazix-app` GitHub App (OIDC)

`release.yml` mints a short-lived repository-scoped installation token from `https://kazix-app.hebilicious.workers.dev/token` via GitHub Actions OIDC (`id-token: write`), rather than `GITHUB_TOKEN` or repository secrets. GitHub starts no workflow for a tag that `GITHUB_TOKEN` pushes, and holds checks on a pull request that `GITHUB_TOKEN` opens. With the OIDC-brokered installation token, the release pull request gets its checks, and each tag starts its registry's release workflow. `app.allowedWorkflows` in `kazix.pkl` restricts token minting to `.github/workflows/release.yml` on `main`.

### Registries

Each registry has its own release workflow. A tag pushed by hand on `main` also starts it, and the version in the tag must match the version in the package files. The workflows authenticate with trusted publishing and hold no tokens.

| Registry | Packages | Tag | Workflow |
| --- | --- | --- | --- |
| npm | The six npm packages, all at one version | `npm/v0.1.0` (the fixed `npm` group tag in `kazix.pkl`) | `release-npm.yml`: `moon run verify`, then `scripts/publish-npm.ts` |
| PyPI | `acid-cat-catalog` | `pypi/v0.1.0` | `release-pypi.yml` |
| crates.io | `acid-cat-catalog` | `crates/v0.1.0` | `release-crates.yml` |
| crates.io | `acid-cat-core` | `crates-core/v0.1.0` | `release-crates-core.yml` |
| Pkl | `acid-cat-catalog` | `acid-cat-catalog@0.1.0` | `release-pkl.yml`: a GitHub release with the package files |
| Go | `github.com/Hebilicious/acidcat/packages/catalog/go` | `packages/catalog/go/v0.1.0` | None. The Go module proxy reads the tag |
| Go | `github.com/Hebilicious/acidcat/packages/core-go` | `packages/core-go/v0.1.0` | None. The Go module proxy reads the tag |
| Blood | `acidcat.catalog` | `packages/catalog/blood/v0.1.0` | None. Blood fetches the Git tag and path |
| Blood | `acidcat.core` | `packages/core-blood/v0.1.0` | None. Blood fetches the Git tag and path |

### npm

- `moon run :build` writes `dist/` in each npm package with [tsdown](https://tsdown.dev). The `tsdown.config.ts` of each package calls `npmPackageConfig` from [`scripts/npm-build.ts`](../scripts/npm-build.ts), which holds the rules of all the builds. In the workspace, `exports` and `bin` point to the TypeScript sources, and they are the entries of the build. `publishConfig` points to `dist/`, and pnpm uses it when it packs a package.
- The build writes ESM for Node.js 24: one JavaScript file and one declaration file for each export and each `bin`, and shared chunks for the code that more than one of them uses. It keeps every package external, except `@acid-cat/shared-ts`, `@acid-cat/capnp-ts` and `@acid-cat/toolkit`: it bundles the code and the types of those packages.
- The build fails when a file in `dist/` imports a package that is not a Node.js built-in module and not in `dependencies`, `peerDependencies` or `optionalDependencies`, because a user who installs the package cannot resolve that import. tsdown finds these imports with `deps.onlyImport`, which does not see a `require()` call.
- The build fails when it bundles a file of another workspace package, for example through a relative import of `../../spec-ts/src/index.ts`. A package imports another workspace package by its name. The build bundles only the files of the package itself, the sources of `@acid-cat/shared-ts`, `@acid-cat/capnp-ts` and `@acid-cat/toolkit`, and the JSON files in `schemas/`, because the command line checks catalogs against the JSON Schema of the catalog.
- `moon run npm-install` builds and packs the six npm packages, and installs the tarballs into a new project in `.out/npm-install/`, with the versions of the lockfile for their third-party dependencies. pnpm takes the packages from its store, and it reads their metadata from the registry when its cache does not have it. The task then type-checks a file that imports each export of each package, with `strict` and `skipLibCheck: false`, runs a program that serves an application of each core through HTTP and calls it, and runs `acid-cat --version`. It fails when the names that the declarations of an export give as values are not the names that the module of the export has at run time. It also fails when an installed file names `@acid-cat/shared-ts`, `@acid-cat/capnp-ts` or `@acid-cat/toolkit`, which are not published. `moon run verify` runs it.
- `moon run npm-bundles` bundles each entry of each npm library for the browser with esbuild, from its build. The entries `./node`, `./node-…` and `./Node…` are Node.js entries, and the task skips them. It fails when another entry does not bundle, for example because it imports a `node:` module, when it bundles `ws`, when it bundles `yaml` and is not a skill entry (`./skills` of core-ts, `./Skill` of core-effect), or when it bundles `capnp-es` and is not a Cap'n Proto entry (`./capnp` of core-ts, `./Capnp` of core-effect). `moon run npm-packages` fails when an npm library does not set `"sideEffects": false`, so that a bundler drops the modules that a program does not import. A package with `bin`, such as `@acid-cat/cli`, is a Node.js program, and neither check applies to it. `moon run verify` runs both.
- `node scripts/publish-npm.ts [--dry-run] [<package> ...]` publishes in dependency order and skips versions already on npm.
- Peer dependency ranges come from the `peers` catalog in `pnpm-workspace.yaml`. The packages test against the versions in the lockfile. `effect` and its platform packages have `^` ranges in the default catalog, so a published package does not hold `effect` back while a platform package moves on.
- The release workflow publishes every version of every npm package, with trusted publishing and provenance. Do not publish a version from your computer.
- npm accepts a trusted publisher only for a package that exists. Before its first release, a new npm package gets its name on npm: an empty placeholder at version `0.0.0`, with the trusted publisher. If a package is not on npm, the release workflow publishes nothing.

The [`npm-release`](../.agents/skills/npm-release/SKILL.md) skill gives the steps for a release, a new package, a trusted publisher and a failed release.

### PyPI

On pypi.org, add a pending trusted publisher for `acid-cat-catalog`: repository `Hebilicious/acidcat`, workflow `release-pypi.yml`, environment `pypi`. The first tag then creates the project. `moon run catalog-python:package` builds the distributions into `dist/`.

### crates.io

crates.io accepts a trusted publisher only for a crate that exists.

1. Publish the first version of each crate with `cargo publish` and a token.
2. In the crate's settings, add the trusted publisher: repository `Hebilicious/acidcat`, environment `crates-io`, and workflow `release-crates.yml` for `acid-cat-catalog` or `release-crates-core.yml` for `acid-cat-core`.

`moon run catalog-rust:package` and `moon run core-rust:package` package each crate and build it from the package.

### Pkl

`PklProject` reads the version from `version.txt`, which Kazix changes (along with the example version in `packages/catalog/pkl/README.md`). `moon run catalog-pkl:test` writes the package into `packages/catalog/pkl/.out/`, and the workflow attaches these files to the release `acid-cat-catalog@<version>`. pkg.pkl-lang.org redirects `package://pkg.pkl-lang.org/github.com/Hebilicious/acidcat/acid-cat-catalog@<version>` to that release.

### Go

Each module lives in a subdirectory, so its tags have the prefix `packages/catalog/go/` or `packages/core-go/`. Once a tag is pushed, `go get github.com/Hebilicious/acidcat/packages/catalog/go@v0.1.0` or `go get github.com/Hebilicious/acidcat/packages/core-go@v0.1.0` fetches the module from the Go module proxy.

### Blood

Each Blood package declares its `version` in `package.blood` and uses a subdirectory Git tag (`packages/catalog/blood/v<version>`, `packages/core-blood/v<version>`). Kazix updates each `package.blood` and `CHANGELOG.md` in the release pull request and pushes the tag on release. Consumers depend on a tagged release from Git with `.Git { url, tag, path }` in `package.blood`.
