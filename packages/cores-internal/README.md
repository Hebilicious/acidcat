# @acid-cat/cores-internal

The run-time code that `@acid-cat/core-ts` and `@acid-cat/core-effect` share. It is plain TypeScript, with no dependency, so that `@acid-cat/core-ts` keeps no third-party run-time dependency. Code that needs Effect stays in `@acid-cat/core-effect`.

The package is private, and it is never published. Each core lists it in `devDependencies` and imports a module by its path, for example `@acid-cat/cores-internal/server-closing`. In the workspace, the import resolves to the TypeScript source. The `build` task of each core bundles the modules into the `dist/` of the core ([`scripts/build-package.ts`](../../scripts/build-package.ts)), so a user of a core installs nothing more.

The package is in the npm group of `linked-versions` in [`release-please-config.json`](../../release-please-config.json), so that a change to it alone releases the cores. release-please gives it a version and a GitHub release, but no workflow publishes it.

A type of this package must not be part of the public types of a core: the published declarations of a core cannot refer to this package. The `build` task of each core fails when a file in its `dist/` imports a package that its `package.json` does not declare as a run-time dependency.
