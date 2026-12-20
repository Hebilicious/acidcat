# @acid-cat/toolkit

Catalog checking, code generation, and protocol conformance code for AcidCat.

The package is private and is never published. Workspace packages (`@acid-cat/core-ts`, `@acid-cat/core-effect`, `@acid-cat/core-suite`, examples, and repository scripts) import it directly so they do not depend on the `@acid-cat/cli` binary package.

The `@acid-cat/cli` package lists `@acid-cat/toolkit` in `devDependencies`, re-exports its public library API, and bundles it into `packages/cli/dist/` with [`scripts/npm-build.ts`](../../scripts/npm-build.ts). Its `tsconfig.json` includes `../toolkit/src` so tsdown emits declarations for every re-exported type.

The package is in the fixed `npm` group in [`kazix.pkl`](../../kazix.pkl), so a change to it alone releases `@acid-cat/cli` alongside the other npm packages. Kazix updates its `package.json` version and `CHANGELOG.md`, and no workflow publishes it. `moon run npm-install` fails if any installed npm package names `@acid-cat/toolkit`.
