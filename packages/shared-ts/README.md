# @acid-cat/shared-ts

The run-time code that the TypeScript packages share: `@acid-cat/core-ts`, `@acid-cat/core-effect` and `@acid-cat/mcp-handshake`. It is plain TypeScript. [`yaml`](https://eemeli.org/yaml/) parses the frontmatter of each skill as YAML 1.2 with the core schema, in the module `skills`. Code that needs Effect stays in `@acid-cat/core-effect`.

The [Cap'n Proto modules](src/capnp) adapt both cores to the standalone RPC runtime in [`capnp-rpc`](https://github.com/Hebilicious/capnp-rpc). The client and server use the generic protocol by default. In Gate or direct mode, pass the bindings from [`acid-cat generate capnp --bindings`](../cli/README.md#generate) to use the target's generated service. Both protocols use the same session, cancellation and event delivery code. Gate lists the typed calls that can use one RPC with a deadline. Other cancellable calls keep a handle so the client can receive the final outcome. Use `startCall` to request a handle. A subscription can receive up to 128 queued occurrences per delivery. The shared codec restores the event name, timestamp and cursor from each [typed occurrence](../../spec/surfaces/capnp.md#typed-occurrences).

The module `skill` makes a skill from its files: `skillOf(files)` reads the YAML frontmatter of the `SKILL.md` with the YAML 1.2 core schema. It is the only module that imports a YAML parser, so only the skill entries and the Node.js entries of the cores bundle it. The module `skills` serves the [skills](../../spec/surfaces/mcp.md#skills) of an MCP server for both cores. `mcpSkills(targetName, target, skills)` checks the skills that the application gives against the target, and gives the error of startup, or the capabilities of `server/discover` and an `answer(method, params)` function for `skills/list`, `skills/get`, `resources/list` and `resources/read`. It computes the digests with Web Crypto, so it has no `node:` import. `mergeMcpCapabilities` merges the `extensions` of the events and of the skills.

The package is private, and it is never published. Each core lists it in `devDependencies` and imports a module by its path, for example `@acid-cat/shared-ts/server-closing`. `@acid-cat/mcp-handshake` also lists it, for one module: `request-body`, which reads the body of a request up to a limit. In the workspace, the import resolves to the TypeScript source.

The `build` task of each of these packages bundles the modules that it imports into its `dist/`, with their types ([`scripts/npm-build.ts`](../../scripts/npm-build.ts)). The code of this package goes in `dist/shared-ts/` of the package, and the files of the package refer to it by a relative path inside the package. A public type of a core can be a type of this package: the declarations of the core then hold it. tsdown writes declarations only for the files of the TypeScript program of the package, so the `tsconfig.json` of each package that bundles this one includes `../shared-ts/src`. A user of these packages installs nothing more.

The package is in the fixed `npm` group in [`kazix.pkl`](../../kazix.pkl), so that a change to it alone releases the packages that bundle it. Kazix updates its `package.json` version and `CHANGELOG.md` alongside the group, and no workflow publishes it.

`moon run npm-install` installs the packed npm packages into a new project, and fails when an installed file names this package, or when a file cannot be imported or type-checked there.

## Browser credentials

The HTTP and MCP handlers use `CorsOptions` for preflight and actual responses. Allow only trusted origins. Enable credentials for browser requests that use cookies. Set the exposed header names to the ones the page reads. If you omit the list, the server exposes the standard AcidCat headers with credentials and `*` without them.

## OAuth discovery

The two TypeScript cores share the MCP metadata handler and challenge builder in `mcp-oauth`.

## Access

The two TypeScript cores use `authorization` to evaluate access and run guards. Each session owns its cache.

When the cores write the catalog, `catalogDocument` checks that each `inputPropertyAudience` entry names an optional input property and lists distinct targets of the capability.

## Cap’n Proto

The Node adapters accept `zstd: true` for stateless compression with word prediction or `zstdStream: true` for a continuous stream with a 64 KiB window. Use TCP, TLS or Unix sockets. Set `batchLimit` on the server to limit typed deliveries to 1 through 128 occurrences. Both peers must use the same [framing](../../spec/surfaces/capnp.md#zstandard-framing).

The module `capnp/node-transport` advertises `CAPNP_TLS_ALPN` (`acidcat-capnp`) on raw TLS dials and accepts pre-bound listeners or sockets (`serveCapnpSocket`). The module `capnp/node-alpn` provides `serveTlsAlpnNode`, which multiplexes Cap'n Proto (`acidcat-capnp`), HTTP/2 (`h2`), and HTTP/1.1 (`http/1.1` or empty ALPN) on one TLS 1.3 port with bounded handshakes and shared response streaming (`node-server`).

The client and server preserve a [negative verdict](../../spec/invocation.md#verdicts) in the result of `wait()` for generic and typed calls.

## Output views

Both TypeScript cores use `cli-views` to read `--view` and `--json` for commands with views, show the views in `listCatalog` and select a view of a validated result. The catalog writer checks the views and the preferred order for each target.
