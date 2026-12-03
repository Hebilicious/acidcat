# @acid-cat/shared-ts

The run-time code that the TypeScript packages share: `@acid-cat/core-ts`, `@acid-cat/core-effect` and `@acid-cat/mcp-handshake`. It is plain TypeScript. Its dependencies are `@acid-cat/spec-ts` and [`yaml`](https://eemeli.org/yaml/), which each package that bundles it lists in `dependencies`. `yaml` parses the frontmatter of each skill as YAML 1.2 with the core schema, in the module `skills`. It is the only third-party run-time dependency of `@acid-cat/core-ts`. Code that needs Effect stays in `@acid-cat/core-effect`.

The module `skills` serves the [skills](../../spec/surfaces/mcp.md#skills) of an MCP server for both cores. `mcpSkills(targetName, target, files)` checks the files that the application gives against the target, and gives the error of startup, or the capabilities of `server/discover` and an `answer(method, params)` function for `skills/list`, `skills/get`, `resources/list` and `resources/read`. It computes the digests with Web Crypto, so it has no `node:` import. `mergeMcpCapabilities` merges the `extensions` of the events and of the skills.

The package is private, and it is never published. Each core lists it in `devDependencies` and imports a module by its path, for example `@acid-cat/shared-ts/server-closing`. `@acid-cat/mcp-handshake` also lists it, for one module: `request-body`, which reads the body of a request up to a limit. In the workspace, the import resolves to the TypeScript source.

The `build` task of each of these packages bundles the modules that it imports into its `dist/`, with their types ([`scripts/npm-build.ts`](../../scripts/npm-build.ts)). The code of this package goes in `dist/shared-ts/` of the package, and the files of the package refer to it by a relative path inside the package. A public type of a core can be a type of this package: the declarations of the core then hold it. tsdown writes declarations only for the files of the TypeScript program of the package, so the `tsconfig.json` of each package that bundles this one includes `../shared-ts/src`. A user of these packages installs nothing more.

The package is in the npm group of `linked-versions` in [`release-please-config.json`](../../release-please-config.json), so that a change to it alone releases the packages that bundle it. release-please gives it a version and a GitHub release, but no workflow publishes it.

`moon run npm-install` installs the packed npm packages into a new project, and fails when an installed file names this package, or when a file cannot be imported or type-checked there.
