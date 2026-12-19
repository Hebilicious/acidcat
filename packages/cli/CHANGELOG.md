# Changelog

## [0.52.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.50.0...@acid-cat/cli@0.52.0) (2026-12-19)

### Features

- add binary Cap'n Proto spec, model facts, and TS/Effect cores ([#533](https://github.com/Hebilicious/acidcat/pull/533), [`1d82012`](https://github.com/Hebilicious/acidcat/commit/1d82012e85cf85182bb5f2aa1b4569f7507337c1))

  ## Summary

  Layer 1 of the HTTP binary Cap'n Proto stack:

  - **Spec & Model:** Added `Binary Cap'n Proto payloads` in
  `spec/surfaces/http.md`, updated `spec/surfaces/README.md`, and added
  `HTTP_CAPNP_MEDIA_TYPE`, `HTTP_VERDICT_HEADER`, and `X-AcidCat-Verdict`
  (in `CORS_CREDENTIAL_HEADERS`) via `model/facts.qnt` + `moon run
  model:generate`.
  - **TypeScript & Effect cores:** Added RFC 9110 `Accept` negotiation in
  `spec-ts`, shared zero-`capnp-es` HTTP codec helpers and `admittedHttp`
  screening in `shared-ts`, `httpCapnpCodec` (`@acid-cat/core-ts/capnp`) +
  `httpHandler`/`httpClient` support in `core-ts`, and `Capnp.httpCodec`
  (`@acid-cat/core-effect/Capnp`) +
  `Http.toWebHandler`/`Http.handle`/`Http.client` support in
  `core-effect`.

  ## Verification

  - `moon run lint model:check npm-bundles spec-ts:typecheck
  shared-ts:typecheck core-ts:typecheck core-effect:typecheck
  cli:typecheck` (PASS)
  - `cargo check --manifest-path packages/core-rust/Cargo.toml --locked` &
  `go test ./internal/facts ./httpapi -run TestHTTP` (PASS)

  Refs: ACID-254

- verify binary Cap'n Proto HTTP payloads across all cores, aircon, and docs ([#540](https://github.com/Hebilicious/acidcat/pull/540), [`f6cbee5`](https://github.com/Hebilicious/acidcat/commit/f6cbee5256ae2fbf7d0e0c883380f8c17dfb1b81))

  ## Summary

  Layer 4 of the HTTP binary Cap'n Proto stack:

  - **Conformance & 4-Core Interop:** Extended `acid-cat conform --http`
  (verifying `415`/`406` rejection without bindings and full binary
  `application/capnp` semantics with `--capnp-bindings`) and added 4-core
  conformance, `--messages-only`, partial-bindings, `CapnpLimits`, and
  cross-language client matrix tests in
  `packages/core-suite/test/capnp-interop.test.ts`.
  - **Examples:** Wired `aircon.bindings.json` into `examples/aircon`
  across all four cores and tested binary `application/capnp` invocation
  in `examples/aircon/test/server.ts`.
  - **Docs, Site & Skill:** Updated `spec/conformance.md`,
  root/package/example READMEs, `skills/acid-cat/`, and `site/`.

  ## Deploy preview

  - Preview URL:
  https://feat-capnp-http-binary-acidcat.hebilicious.workers.dev (64/64
  advertised URLs 200 OK; verified HTTP & Cap'n Proto tabs and "On this
  page" links at desktop 1280x800 and phone 390x844 widths with 0
  horizontal overflow).

  ## Verification, Razor & No-comments

  - `moon run core-suite:capnp-interop`, `moon run example-aircon:test
  example-aircon:check-generated`, `moon run lint`, `moon run
  npm-bundles`, `gh skill publish --dry-run .` (ALL PASS)
  - **Razor (`occam`):** `3 KILL, 9 SHRINK, 0 SPLIT, 19 KEEP` (all 12 cuts
  applied across stack, 0 overruled, 170 net lines removed).
  - **No-comments (Comment Sicko):** 1 redundant doc comment deleted, 8
  published-package contract comments kept, 0 `MUST KILL`.

  Refs: ACID-259

- add --messages-only mode to acid-cat generate --capnp ([#532](https://github.com/Hebilicious/acidcat/pull/532), [`7e74c6c`](https://github.com/Hebilicious/acidcat/commit/7e74c6c52a2786f12abc988221e15787048db222))

  ## Summary

  Add `--messages-only` (`messagesOnly?: boolean`) to `acid-cat generate
  --capnp` so pure wire data schemas (structs, unions, and enums) can be
  generated without RPC `interface` blocks for `#![no_std]` and non-RPC
  consumers:

  - Omits `AcidCatSubscriptionHandle`, `AcidCatSubscribeResult`,
  `<Cap>Call`, `<Event>Sink`, and `<Target>Service` interfaces while
  preserving identical `fileId`, type IDs, and `@N` ordinals in shared
  `*.capnp.lock.json` lockfiles.
  - Supports `--target`, `--check`, and `--bindings` (emitting `{
  capabilities, types, enums }`); keeps full RPC mode byte-for-byte
  unchanged and rejects `--messages-only` combined with
  `--acidcat-import`.
  - Updates specification (`spec/surfaces/capnp.md`), CLI/root READMEs,
  skill, and site docs.

  ## Verification

  - `moon run cli:test-programs && node --test
  packages/cli/test/generate-capnp.test.ts` (8/8 pass)
  - `moon run cli:typecheck && moon run lint` (0 warnings, 0 errors)
  - `gh skill publish --dry-run .` (Ready to publish)

  Refs: ACID-253

## [0.51.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.50.0...@acid-cat/cli@0.51.0) (2026-12-19)

### Features

- add binary Cap'n Proto spec, model facts, and TS/Effect cores ([#533](https://github.com/Hebilicious/acidcat/pull/533), [`1d82012`](https://github.com/Hebilicious/acidcat/commit/1d82012e85cf85182bb5f2aa1b4569f7507337c1))

  ## Summary

  Layer 1 of the HTTP binary Cap'n Proto stack:

  - **Spec & Model:** Added `Binary Cap'n Proto payloads` in
  `spec/surfaces/http.md`, updated `spec/surfaces/README.md`, and added
  `HTTP_CAPNP_MEDIA_TYPE`, `HTTP_VERDICT_HEADER`, and `X-AcidCat-Verdict`
  (in `CORS_CREDENTIAL_HEADERS`) via `model/facts.qnt` + `moon run
  model:generate`.
  - **TypeScript & Effect cores:** Added RFC 9110 `Accept` negotiation in
  `spec-ts`, shared zero-`capnp-es` HTTP codec helpers and `admittedHttp`
  screening in `shared-ts`, `httpCapnpCodec` (`@acid-cat/core-ts/capnp`) +
  `httpHandler`/`httpClient` support in `core-ts`, and `Capnp.httpCodec`
  (`@acid-cat/core-effect/Capnp`) +
  `Http.toWebHandler`/`Http.handle`/`Http.client` support in
  `core-effect`.

  ## Verification

  - `moon run lint model:check npm-bundles spec-ts:typecheck
  shared-ts:typecheck core-ts:typecheck core-effect:typecheck
  cli:typecheck` (PASS)
  - `cargo check --manifest-path packages/core-rust/Cargo.toml --locked` &
  `go test ./internal/facts ./httpapi -run TestHTTP` (PASS)

  Refs: ACID-254

- verify binary Cap'n Proto HTTP payloads across all cores, aircon, and docs ([#540](https://github.com/Hebilicious/acidcat/pull/540), [`f6cbee5`](https://github.com/Hebilicious/acidcat/commit/f6cbee5256ae2fbf7d0e0c883380f8c17dfb1b81))

  ## Summary

  Layer 4 of the HTTP binary Cap'n Proto stack:

  - **Conformance & 4-Core Interop:** Extended `acid-cat conform --http`
  (verifying `415`/`406` rejection without bindings and full binary
  `application/capnp` semantics with `--capnp-bindings`) and added 4-core
  conformance, `--messages-only`, partial-bindings, `CapnpLimits`, and
  cross-language client matrix tests in
  `packages/core-suite/test/capnp-interop.test.ts`.
  - **Examples:** Wired `aircon.bindings.json` into `examples/aircon`
  across all four cores and tested binary `application/capnp` invocation
  in `examples/aircon/test/server.ts`.
  - **Docs, Site & Skill:** Updated `spec/conformance.md`,
  root/package/example READMEs, `skills/acid-cat/`, and `site/`.

  ## Deploy preview

  - Preview URL:
  https://feat-capnp-http-binary-acidcat.hebilicious.workers.dev (64/64
  advertised URLs 200 OK; verified HTTP & Cap'n Proto tabs and "On this
  page" links at desktop 1280x800 and phone 390x844 widths with 0
  horizontal overflow).

  ## Verification, Razor & No-comments

  - `moon run core-suite:capnp-interop`, `moon run example-aircon:test
  example-aircon:check-generated`, `moon run lint`, `moon run
  npm-bundles`, `gh skill publish --dry-run .` (ALL PASS)
  - **Razor (`occam`):** `3 KILL, 9 SHRINK, 0 SPLIT, 19 KEEP` (all 12 cuts
  applied across stack, 0 overruled, 170 net lines removed).
  - **No-comments (Comment Sicko):** 1 redundant doc comment deleted, 8
  published-package contract comments kept, 0 `MUST KILL`.

  Refs: ACID-259

- add --messages-only mode to acid-cat generate --capnp ([#532](https://github.com/Hebilicious/acidcat/pull/532), [`7e74c6c`](https://github.com/Hebilicious/acidcat/commit/7e74c6c52a2786f12abc988221e15787048db222))

  ## Summary

  Add `--messages-only` (`messagesOnly?: boolean`) to `acid-cat generate
  --capnp` so pure wire data schemas (structs, unions, and enums) can be
  generated without RPC `interface` blocks for `#![no_std]` and non-RPC
  consumers:

  - Omits `AcidCatSubscriptionHandle`, `AcidCatSubscribeResult`,
  `<Cap>Call`, `<Event>Sink`, and `<Target>Service` interfaces while
  preserving identical `fileId`, type IDs, and `@N` ordinals in shared
  `*.capnp.lock.json` lockfiles.
  - Supports `--target`, `--check`, and `--bindings` (emitting `{
  capabilities, types, enums }`); keeps full RPC mode byte-for-byte
  unchanged and rejects `--messages-only` combined with
  `--acidcat-import`.
  - Updates specification (`spec/surfaces/capnp.md`), CLI/root READMEs,
  skill, and site docs.

  ## Verification

  - `moon run cli:test-programs && node --test
  packages/cli/test/generate-capnp.test.ts` (8/8 pass)
  - `moon run cli:typecheck && moon run lint` (0 warnings, 0 errors)
  - `gh skill publish --dry-run .` (Ready to publish)

  Refs: ACID-253

## [0.50.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.49.0...@acid-cat/cli@0.50.0) (2026-12-18)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.49.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.48.0...@acid-cat/cli@0.49.0) (2026-12-18)


### Features

* **cli:** add Cap'n Proto conform parity checks and TLA+ traces ([#523](https://github.com/Hebilicious/acidcat/issues/523)) ([4850323](https://github.com/Hebilicious/acidcat/commit/4850323f8e0c0594db21846340616130cd87fd26))

## [0.48.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.47.0...@acid-cat/cli@0.48.0) (2026-12-17)


### Features

* **capnp:** add connection-scoped streaming Zstandard and 128-event batch cap ([#517](https://github.com/Hebilicious/acidcat/issues/517)) ([82742de](https://github.com/Hebilicious/acidcat/commit/82742de7c9d51368d28e9784c579f553465347ea))
* **capnp:** encode compact Layer-2 typed occurrences across all cores ([#516](https://github.com/Hebilicious/acidcat/issues/516)) ([5b14b82](https://github.com/Hebilicious/acidcat/commit/5b14b8271fb97139a623bb008fe97ca73915d43c))

## [0.47.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.46.1...@acid-cat/cli@0.47.0) (2026-12-17)


### Features

* **capnp:** serve generated calls and events through Gate ([#490](https://github.com/Hebilicious/acidcat/issues/490)) ([76cba71](https://github.com/Hebilicious/acidcat/commit/76cba71831987ad1666fa5e6c99e01afacadf846))

## [0.46.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.46.0...@acid-cat/cli@0.46.1) (2026-12-12)


### Performance Improvements

* **capnp:** return typed outcomes directly and batch queued events ([#479](https://github.com/Hebilicious/acidcat/issues/479)) ([67d8b69](https://github.com/Hebilicious/acidcat/commit/67d8b69f39016b7c00d80632cde4e1d98318b941))

## [0.46.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.45.0...@acid-cat/cli@0.46.0) (2026-12-12)


### ⚠ BREAKING CHANGES

* **surfaces:** let handlers return a negative verdict with a validated report ([#476](https://github.com/Hebilicious/acidcat/issues/476))

### Features

* **catalog:** restrict optional input fields by target ([#475](https://github.com/Hebilicious/acidcat/issues/475)) ([fe75f2d](https://github.com/Hebilicious/acidcat/commit/fe75f2db6e1a9541733252f18ecb90ad8f8496ae))
* **cli:** project named output views from validated results ([#483](https://github.com/Hebilicious/acidcat/issues/483)) ([7fe1496](https://github.com/Hebilicious/acidcat/commit/7fe149671760da4da358a9bf3a6a5df1931001cf))
* **surfaces:** let handlers return a negative verdict with a validated report ([#476](https://github.com/Hebilicious/acidcat/issues/476)) ([eb6b405](https://github.com/Hebilicious/acidcat/commit/eb6b40507e7b92ea093a55d00b55f24f037c16a2))

## [0.45.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.44.0...@acid-cat/cli@0.45.0) (2026-12-12)


### Features

* **catalog:** accept Standard JSON Schema in TypeScript ([#455](https://github.com/Hebilicious/acidcat/issues/455)) ([fb9d0e0](https://github.com/Hebilicious/acidcat/commit/fb9d0e0267d6225c2cf34501d741361f6d5345f6))
* **cores:** enforce catalog scopes and ordered guards on calls and subscriptions ([#464](https://github.com/Hebilicious/acidcat/issues/464)) ([ff2837b](https://github.com/Hebilicious/acidcat/commit/ff2837b5a5eabebc70bcda0346744803f4d31167))
* **cors:** support browser credentials and explicit response headers ([#467](https://github.com/Hebilicious/acidcat/issues/467)) ([3cc79d1](https://github.com/Hebilicious/acidcat/commit/3cc79d104eaa602c55302d3fc0173c40ed96342a))
* **mcp:** serve OAuth protected resource metadata and scope challenges ([#466](https://github.com/Hebilicious/acidcat/issues/466)) ([0c33d68](https://github.com/Hebilicious/acidcat/commit/0c33d68413ad94fee29c4b070be065b2cdd6ef4e))


### Bug Fixes

* **cli:** keep generated Go union methods stable under gofmt ([#463](https://github.com/Hebilicious/acidcat/issues/463)) ([9a85c99](https://github.com/Hebilicious/acidcat/commit/9a85c99b85a6ba8889af7e3fa4a3e62dcf46f31e))


### Performance Improvements

* **cli:** share generated schemas and filter types across declarations ([#461](https://github.com/Hebilicious/acidcat/issues/461)) ([bdc963c](https://github.com/Hebilicious/acidcat/commit/bdc963c7d882d3fe11c80257a521157cea03a0e8))
* **cores:** defer session handles and dispatch generated filters by field ([#482](https://github.com/Hebilicious/acidcat/issues/482)) ([9b43cd8](https://github.com/Hebilicious/acidcat/commit/9b43cd8c137a5f66b44696e83aed9fb42b0a0762))

## [0.44.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.43.0...@acid-cat/cli@0.44.0) (2026-12-12)


### Features

* **cli:** accept a lone dash as a positional value ([#452](https://github.com/Hebilicious/acidcat/issues/452)) ([d4b45dc](https://github.com/Hebilicious/acidcat/commit/d4b45dc3a23df2b78095a00bdeb8b1b2fce637bc))
* **cli:** allow positional arguments on grouped aliases ([#451](https://github.com/Hebilicious/acidcat/issues/451)) ([1e47f9c](https://github.com/Hebilicious/acidcat/commit/1e47f9c9bbe3925e66eb04a03cc043a7a9d07458))

## [0.43.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.42.2...@acid-cat/cli@0.43.0) (2026-12-12)


### Features

* **capnp:** add conformance suite, interop matrix, examples, docs, and benchmarks ([#435](https://github.com/Hebilicious/acidcat/issues/435)) ([d14476c](https://github.com/Hebilicious/acidcat/commit/d14476c5492177c25211a63f0d804f8f2ffc85aa))
* **capnp:** generate typed RPC codec bindings for all four cores ([#448](https://github.com/Hebilicious/acidcat/issues/448)) ([3a7aeb7](https://github.com/Hebilicious/acidcat/commit/3a7aeb7ade6434670a40fc009a7aba991f4d66b3))
* **cli:** add acid-cat generate --capnp with deterministic ordinal lockfile ([#433](https://github.com/Hebilicious/acidcat/issues/433)) ([94c7ad6](https://github.com/Hebilicious/acidcat/commit/94c7ad60d545bb3706f44848b5a858d9750592e3))


### Code Refactoring

* **capnp-ts:** extract private Level 1 Cap'n Proto RPC runtime ([#441](https://github.com/Hebilicious/acidcat/issues/441)) ([d8b806a](https://github.com/Hebilicious/acidcat/commit/d8b806ae1c8de8aac871a58701a326cc69da9fa1))

## [0.42.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.42.1...@acid-cat/cli@0.42.2) (2026-12-10)


### Bug Fixes

* **cli:** migrate generateEffect to Effect 4.2 Codegen.Module ([#429](https://github.com/Hebilicious/acidcat/issues/429)) ([56c0372](https://github.com/Hebilicious/acidcat/commit/56c03723d612915a98ee66a06545cc36409a44eb))

## [0.42.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.42.0...@acid-cat/cli@0.42.1) (2026-12-10)


### Bug Fixes

* **conform:** avoid CPU starvation in conform self-tests and parallelize attachment CLI checks ([#426](https://github.com/Hebilicious/acidcat/issues/426)) ([11ffaa0](https://github.com/Hebilicious/acidcat/commit/11ffaa0dd284f28115f9844d1ba60abc29357897))

## [0.42.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.41.0...@acid-cat/cli@0.42.0) (2026-12-09)


### Features

* **conform:** check joint session traces against the lifecycle model ([#398](https://github.com/Hebilicious/acidcat/issues/398)) ([e6c9bd9](https://github.com/Hebilicious/acidcat/commit/e6c9bd99b3c47dc69da2d041ab4810bc8e8c2f36))
* **conform:** check language surfaces through a JSON-lines adapter ([#387](https://github.com/Hebilicious/acidcat/issues/387)) ([21a841e](https://github.com/Hebilicious/acidcat/commit/21a841ed5ca8900b7880ca3aa75959291bf8f38d))
* **conform:** check missing spec MUSTs across all surfaces and cores ([#373](https://github.com/Hebilicious/acidcat/issues/373)) ([b9e6d2e](https://github.com/Hebilicious/acidcat/commit/b9e6d2efc2e34788107b52f441e744bf073930a3))
* **lifecycle:** model and check poll lease and webhook subscription lifecycles ([#410](https://github.com/Hebilicious/acidcat/issues/410)) ([ad0ae07](https://github.com/Hebilicious/acidcat/commit/ad0ae073afb2b63e0fa22af4d1294a168c4f2e73))


### Bug Fixes

* **packages:** export isCatalog and narrow web.ts union for TypeScript 6 ([#421](https://github.com/Hebilicious/acidcat/issues/421)) ([0e9dd7c](https://github.com/Hebilicious/acidcat/commit/0e9dd7cbfd565dc82842629cfae3139c6bd8b150))


### Code Refactoring

* **conform:** split contributor multi-core harness into private core-suite ([#411](https://github.com/Hebilicious/acidcat/issues/411)) ([a9ec7ed](https://github.com/Hebilicious/acidcat/commit/a9ec7edd716983f168d5edae788aa05ed184d037))

## [0.41.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.40.0...@acid-cat/cli@0.41.0) (2026-12-09)


### Features

* **conform:** add attachment conformance checks, aircon examples, and documentation ([#406](https://github.com/Hebilicious/acidcat/issues/406)) ([50a85ef](https://github.com/Hebilicious/acidcat/commit/50a85efb51346b5abb267edb263f320c69997d07))

## [0.40.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.39.0...@acid-cat/cli@0.40.0) (2026-12-09)


### Features

* **spec:** support per-capability auth and rate-limit call failures ([#401](https://github.com/Hebilicious/acidcat/issues/401)) ([7c115fe](https://github.com/Hebilicious/acidcat/commit/7c115fe26c53e6622fac2b991a9070e62d8e17c1))

## [0.39.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.38.0...@acid-cat/cli@0.39.0) (2026-12-09)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.38.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.37.0...@acid-cat/cli@0.38.0) (2026-12-09)


### Features

* **cli:** add target-scoped generate, trimmed $defs and zero-YAML skills ([#394](https://github.com/Hebilicious/acidcat/issues/394)) ([434ad5b](https://github.com/Hebilicious/acidcat/commit/434ad5b5f5b9a27f7e5a627b2c4500bbe01d7834))
* **cli:** emit typed nullable refs, maps and stable schema names ([#391](https://github.com/Hebilicious/acidcat/issues/391)) ([224cca4](https://github.com/Hebilicious/acidcat/commit/224cca4a5daa3f62cd24c2ec4359eb11ce165f55))


### Bug Fixes

* **cli:** auto-create generate output dirs, fix missing MCP uri error and trim deps ([#396](https://github.com/Hebilicious/acidcat/issues/396)) ([64b1e7b](https://github.com/Hebilicious/acidcat/commit/64b1e7b8552c00d6b2cde3fb798ea7a5d2056a57))

## [0.37.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.36.0...@acid-cat/cli@0.37.0) (2026-12-09)


### Features

* **conform:** test HTTP availability, state stream, and forwarded WebMCP ([#384](https://github.com/Hebilicious/acidcat/issues/384)) ([c18412b](https://github.com/Hebilicious/acidcat/commit/c18412bd072e149b9b2d31b25fe0978f90c32574))

## [0.36.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.35.0...@acid-cat/cli@0.36.0) (2026-12-09)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.35.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.34.0...@acid-cat/cli@0.35.0) (2026-12-08)


### Features

* **webmcp:** register bundled outputSchema for outcome envelopes ([#362](https://github.com/Hebilicious/acidcat/issues/362)) ([dce88d4](https://github.com/Hebilicious/acidcat/commit/dce88d4889aac36f46d041be884314e0fb2d6e28))
* **webmcp:** run browser tests on native Chromium document.modelContext and cache in Moon ([#377](https://github.com/Hebilicious/acidcat/issues/377)) ([5a67432](https://github.com/Hebilicious/acidcat/commit/5a6743214133447d17908216ca14a7eabe1778fd))


### Bug Fixes

* **webmcp:** resolve call failures as JSON outcomes ([#361](https://github.com/Hebilicious/acidcat/issues/361)) ([f5c0262](https://github.com/Hebilicious/acidcat/commit/f5c0262ba8357ce30d164086bb8698f862165db9))

## [0.34.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.33.0...@acid-cat/cli@0.34.0) (2026-12-08)


### Features

* **http:** expose public web handler primitives and CLI generate exports ([#376](https://github.com/Hebilicious/acidcat/issues/376)) ([ecb0132](https://github.com/Hebilicious/acidcat/commit/ecb01327707e6105316d4868a43572b6da3494bd))

## [0.33.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.32.0...@acid-cat/cli@0.33.0) (2026-12-08)


### Features

* **surfaces:** handle CORS preflight and headers on HTTP and MCP ([#359](https://github.com/Hebilicious/acidcat/issues/359)) ([632b6e4](https://github.com/Hebilicious/acidcat/commit/632b6e49d9bf0b161cee0cec9e8148c7c40fc444))

## [0.32.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.31.2...@acid-cat/cli@0.32.0) (2026-12-08)


### Features

* **filters:** support nullable scalar fields in where schemas and CLI ([#360](https://github.com/Hebilicious/acidcat/issues/360)) ([32f7df5](https://github.com/Hebilicious/acidcat/commit/32f7df50809a0d3955f9da9b8b0b816feebd40a8))

## [0.31.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.31.1...@acid-cat/cli@0.31.2) (2026-12-08)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.31.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.31.0...@acid-cat/cli@0.31.1) (2026-12-08)


### Bug Fixes

* **cli:** validate failure schemas with or without _tag across all cores ([#358](https://github.com/Hebilicious/acidcat/issues/358)) ([d8e3996](https://github.com/Hebilicious/acidcat/commit/d8e3996424e4aa9369e59ed3ae50f79e84309c4f))

## [0.31.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.30.1...@acid-cat/cli@0.31.0) (2026-12-08)


### Features

* **webmcp:** emit capability hint annotations on WebMCP tools ([#357](https://github.com/Hebilicious/acidcat/issues/357)) ([882db4b](https://github.com/Hebilicious/acidcat/commit/882db4bde76de8f5ec5dd864b2665d033ef650be))

## [0.30.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.30.0...@acid-cat/cli@0.30.1) (2026-12-08)


### Bug Fixes

* **cli:** run checkChanges before checkTools in mcp-stdio conform ([#354](https://github.com/Hebilicious/acidcat/issues/354)) ([bec6944](https://github.com/Hebilicious/acidcat/commit/bec69441452a86c42c59113a5d78a4e1a52bbb97))
* **core-go:** lower Go module version to 1.26.0 and enforce it in CI ([#355](https://github.com/Hebilicious/acidcat/issues/355)) ([9858d28](https://github.com/Hebilicious/acidcat/commit/9858d28059a2c8365c9b9f464c82c7c155c50e82))

## [0.30.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.29.0...@acid-cat/cli@0.30.0) (2026-12-08)


### Features

* **core-go:** add Go generator, aircon example, docs, site, and skill ([#339](https://github.com/Hebilicious/acidcat/issues/339)) ([40687ac](https://github.com/Hebilicious/acidcat/commit/40687ac52324f50a209b9fe94c9d37c4eb6234f7))

## [0.29.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.28.0...@acid-cat/cli@0.29.0) (2026-12-08)


### ⚠ BREAKING CHANGES

* **cores:** the `skills` of an application take parsed skills, not files. Wrap the files with `skill(...)` in core-ts or `Skill.make(...)` in core-effect. `Mcp.readSkill` of core-effect is `Skill.read` of `@acid-cat/core-effect/Skill`.

### Features

* **cores:** keep yaml and Node.js dependencies out of the browser and edge entries ([#334](https://github.com/Hebilicious/acidcat/issues/334)) ([06010b8](https://github.com/Hebilicious/acidcat/commit/06010b8b57a8bf218098b4f4f17705f1c71fc0b1))

## [0.28.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.27.2...@acid-cat/cli@0.28.0) (2026-12-08)


### Features

* **http:** add WebSocket conformance checks, examples, and documentation ([#327](https://github.com/Hebilicious/acidcat/issues/327)) ([d2a0a81](https://github.com/Hebilicious/acidcat/commit/d2a0a811bdec6c84850d251600a9c9eb86f2c0a8))

## [0.27.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.27.1...@acid-cat/cli@0.27.2) (2026-12-05)


### Bug Fixes

* **conform:** start the runs of each standard input and document check of the command line at once ([#320](https://github.com/Hebilicious/acidcat/issues/320)) ([26ae9de](https://github.com/Hebilicious/acidcat/commit/26ae9de27a9b22aff8850a4f5f6a9ca23ff4f0ee))

## [0.27.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.27.0...@acid-cat/cli@0.27.1) (2026-12-05)


### Bug Fixes

* **conform:** read server-sent events whose lines end with CR alone ([#315](https://github.com/Hebilicious/acidcat/issues/315)) ([880e8d3](https://github.com/Hebilicious/acidcat/commit/880e8d36af275f28d166094ea84b37e579b95b3b))
* **core-rust:** accept a whole number such as 2.0 for an integer ([#314](https://github.com/Hebilicious/acidcat/issues/314)) ([94063dd](https://github.com/Hebilicious/acidcat/commit/94063dd6d24a73be1c304fddda85e2b988b72656))

## [0.27.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.26.0...@acid-cat/cli@0.27.0) (2026-12-05)


### Features

* **filters:** filter list fields of scalar or string-enum items with where ([#312](https://github.com/Hebilicious/acidcat/issues/312)) ([53f5f58](https://github.com/Hebilicious/acidcat/commit/53f5f581fa7929df3bade962e12b0e19d4ad1fc4))

## [0.26.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.25.0...@acid-cat/cli@0.26.0) (2026-12-03)


### Features

* **cli:** filter a page output with --where on the fields of its items ([#309](https://github.com/Hebilicious/acidcat/issues/309)) ([713ad6f](https://github.com/Hebilicious/acidcat/commit/713ad6f29d83d6ff39b6e7bde33a422eb132b784))
* **cli:** print every item of a page output on the command line ([#308](https://github.com/Hebilicious/acidcat/issues/308)) ([52d7372](https://github.com/Hebilicious/acidcat/commit/52d7372c107a4b10a9caee4f0eaf93e4788b2d08))

## [0.25.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.24.0...@acid-cat/cli@0.25.0) (2026-12-03)


### Features

* **mcp:** serve the skills of a target through the MCP Skills extension ([#305](https://github.com/Hebilicious/acidcat/issues/305)) ([9f6b949](https://github.com/Hebilicious/acidcat/commit/9f6b94979bef7aa70ab16f3a22223b6b7f489771))

## [0.24.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.23.0...@acid-cat/cli@0.24.0) (2026-12-02)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.23.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.22.0...@acid-cat/cli@0.23.0) (2026-12-02)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.22.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.21.0...@acid-cat/cli@0.22.0) (2026-12-02)


### ⚠ BREAKING CHANGES

* **cli:** make the three generators accept the same keywords ([#285](https://github.com/Hebilicious/acidcat/issues/285))

### Features

* **cli:** make the three generators accept the same keywords ([#285](https://github.com/Hebilicious/acidcat/issues/285)) ([8c6b527](https://github.com/Hebilicious/acidcat/commit/8c6b5271796e4eb97d8719d623e4b1489b027d25))


### Bug Fixes

* **cli:** give each empty failure type its own struct in --core rust ([#284](https://github.com/Hebilicious/acidcat/issues/284)) ([4f153c7](https://github.com/Hebilicious/acidcat/commit/4f153c74a1b0fbb76a651363280d43089eaed606))
* **cli:** leave out the _tag property of a failure schema in --core rust ([#283](https://github.com/Hebilicious/acidcat/issues/283)) ([a71dc2d](https://github.com/Hebilicious/acidcat/commit/a71dc2d81eb936bba8b891017e781825836001d3))

## [0.21.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.20.0...@acid-cat/cli@0.21.0) (2026-12-02)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.20.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.19.0...@acid-cat/cli@0.20.0) (2026-12-02)


### ⚠ BREAKING CHANGES

* **cli:** make the three cores agree on --help after --, an event outside the target and --cursor as a flag value ([#272](https://github.com/Hebilicious/acidcat/issues/272))
* **cli:** read the value - of a document or of JSON text from standard input ([#271](https://github.com/Hebilicious/acidcat/issues/271))
* **cli:** write the value of a document output as it is ([#270](https://github.com/Hebilicious/acidcat/issues/270))
* **cli:** write nothing for a capability that has no output schema ([#259](https://github.com/Hebilicious/acidcat/issues/259))

### Features

* **cli:** check a schema that Effect cannot express with generated code ([#265](https://github.com/Hebilicious/acidcat/issues/265)) ([2628be3](https://github.com/Hebilicious/acidcat/commit/2628be3807c2d21b3cb063f9d55a8bc792628a20))
* **cli:** generate the declarations of a catalog for core-effect ([#252](https://github.com/Hebilicious/acidcat/issues/252)) ([b85b923](https://github.com/Hebilicious/acidcat/commit/b85b9231dfca76ed3f0cf5994192758807cac6ae))
* **cli:** generate the declarations of a catalog for core-rust ([#255](https://github.com/Hebilicious/acidcat/issues/255)) ([13db9bd](https://github.com/Hebilicious/acidcat/commit/13db9bdbd2f01c14c5a808d9e90f7521ae1d8f2a))
* **cli:** generate the declarations of a catalog for core-ts ([#254](https://github.com/Hebilicious/acidcat/issues/254)) ([44b97f3](https://github.com/Hebilicious/acidcat/commit/44b97f3367bad42d80d843e86f705e2c70602500))
* **cli:** let an alias take positional arguments that the catalog declares ([#269](https://github.com/Hebilicious/acidcat/issues/269)) ([f4e7d36](https://github.com/Hebilicious/acidcat/commit/f4e7d3661e3ebe3a362c5644b0fa61ce11353f54))
* **cli:** read the value - of a document or of JSON text from standard input ([#271](https://github.com/Hebilicious/acidcat/issues/271)) ([590176e](https://github.com/Hebilicious/acidcat/commit/590176e7058b8b0a1d73ba6b59b7c8ddb430e37f))
* **cli:** write nothing for a capability that has no output schema ([#259](https://github.com/Hebilicious/acidcat/issues/259)) ([097c98d](https://github.com/Hebilicious/acidcat/commit/097c98d63f82079abca3840fbd78a38007ee44be))
* **cli:** write the value of a document output as it is ([#270](https://github.com/Hebilicious/acidcat/issues/270)) ([b230e65](https://github.com/Hebilicious/acidcat/commit/b230e65ac218f78bc71c3eb38de8036fd6765731))
* **core:** forward the rest, serve until cancelled, and serve the application directly ([#264](https://github.com/Hebilicious/acidcat/issues/264)) ([b7904f0](https://github.com/Hebilicious/acidcat/commit/b7904f055a54f9d8f57ad2520ec793669ce99def))


### Bug Fixes

* **cli:** make the three cores agree on --help after --, an event outside the target and --cursor as a flag value ([#272](https://github.com/Hebilicious/acidcat/issues/272)) ([cf4f69e](https://github.com/Hebilicious/acidcat/commit/cf4f69ef0856b3889c4a7afe5de20df33707b83a))

## [0.19.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.18.0...@acid-cat/cli@0.19.0) (2026-11-25)


### Features

* **conform:** stop a run of conform with an abort signal ([c7e995a](https://github.com/Hebilicious/acidcat/commit/c7e995ad3dd918f3300109a7a3ce257ce4255dfa))


### Bug Fixes

* **cli:** close no idle connection, and cut no accepted request at close ([c7e995a](https://github.com/Hebilicious/acidcat/commit/c7e995ad3dd918f3300109a7a3ce257ce4255dfa))
* **conform:** check the heartbeat interval from the request ([db50d54](https://github.com/Hebilicious/acidcat/commit/db50d54cc792700db7f7ed893cd40ee5c7860c68))
* **conform:** give each run of a property-based check the deadline ([c7e995a](https://github.com/Hebilicious/acidcat/commit/c7e995ad3dd918f3300109a7a3ce257ce4255dfa))
* **core-effect:** close no idle connection, and cut no accepted request at close ([c7e995a](https://github.com/Hebilicious/acidcat/commit/c7e995ad3dd918f3300109a7a3ce257ce4255dfa))
* **core-effect:** stop listening for interrupts when the program of NodeCli ends with no interrupt ([c7e995a](https://github.com/Hebilicious/acidcat/commit/c7e995ad3dd918f3300109a7a3ce257ce4255dfa))
* **core-rust:** exit at once at a second interrupt during the cancellation ([c7e995a](https://github.com/Hebilicious/acidcat/commit/c7e995ad3dd918f3300109a7a3ce257ce4255dfa))
* **core-rust:** listen for interrupts on a thread with its own runtime ([c7e995a](https://github.com/Hebilicious/acidcat/commit/c7e995ad3dd918f3300109a7a3ce257ce4255dfa))
* **core-rust:** send each message of a stream at once, with TCP_NODELAY ([db50d54](https://github.com/Hebilicious/acidcat/commit/db50d54cc792700db7f7ed893cd40ee5c7860c68))
* **core-rust:** stop listening for interrupts when run_cli_process returns with no interrupt ([c7e995a](https://github.com/Hebilicious/acidcat/commit/c7e995ad3dd918f3300109a7a3ce257ce4255dfa))
* **core-ts:** close no idle connection, and cut no accepted request at close ([c7e995a](https://github.com/Hebilicious/acidcat/commit/c7e995ad3dd918f3300109a7a3ce257ce4255dfa))
* **core-ts:** stop listening for interrupts when the run of cliMain ends with no interrupt ([c7e995a](https://github.com/Hebilicious/acidcat/commit/c7e995ad3dd918f3300109a7a3ce257ce4255dfa))
* **core-ts:** use the clock of webhookDelivery for the wait for each webhook answer ([db50d54](https://github.com/Hebilicious/acidcat/commit/db50d54cc792700db7f7ed893cd40ee5c7860c68))
* **core-ts:** use the clock option for the heartbeats of MCP event streams ([db50d54](https://github.com/Hebilicious/acidcat/commit/db50d54cc792700db7f7ed893cd40ee5c7860c68))


### Performance Improvements

* **core-effect:** build the TLS context of webhook requests once ([db50d54](https://github.com/Hebilicious/acidcat/commit/db50d54cc792700db7f7ed893cd40ee5c7860c68))
* **core-ts:** build the TLS context of webhook requests once ([db50d54](https://github.com/Hebilicious/acidcat/commit/db50d54cc792700db7f7ed893cd40ee5c7860c68))

## [0.18.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.17.0...@acid-cat/cli@0.18.0) (2026-11-24)


### ⚠ BREAKING CHANGES

* **spec:** rename binding to surface, and give each target its catalog in place of a view ([#215](https://github.com/Hebilicious/acidcat/issues/215))

### Features

* **site:** add the AcidCat site with the homepage, the docs, the specification and the packages ([82ac1cd](https://github.com/Hebilicious/acidcat/commit/82ac1cd748d2b960e4fb8537b0fb5e053303354c))
* **spec:** rename binding to surface, and give each target its catalog in place of a view ([#215](https://github.com/Hebilicious/acidcat/issues/215)) ([052ceab](https://github.com/Hebilicious/acidcat/commit/052ceab833bcdad8fb764e25b187e68e6b776087))

## [0.17.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.16.0...@acid-cat/cli@0.17.0) (2026-11-23)


### Features

* **mcp:** check the Mcp-Method, Mcp-Name and Mcp-Param headers against the body ([#206](https://github.com/Hebilicious/acidcat/issues/206)) ([8067e0e](https://github.com/Hebilicious/acidcat/commit/8067e0ec328a1271afa5091b56f90cbf4b3142c9))
* **mcp:** negotiate the heartbeat interval of events/stream ([#205](https://github.com/Hebilicious/acidcat/issues/205)) ([73fcdd0](https://github.com/Hebilicious/acidcat/commit/73fcdd043badc06aedbfec0f67aead146ff8828a))
* **mcp:** serve an MCP Server Card, and sign webhook requests with Ed25519 keys ([#208](https://github.com/Hebilicious/acidcat/issues/208)) ([9fc1e51](https://github.com/Hebilicious/acidcat/commit/9fc1e511119fb9fd7a826072366372b19eaf20cd))

## [0.16.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.15.0...@acid-cat/cli@0.16.0) (2026-11-19)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.15.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.14.0...@acid-cat/cli@0.15.0) (2026-11-18)


### ⚠ BREAKING CHANGES

* **conform:** keep each lease and webhook subscription alive for the whole check, and remove duplicate conform checks ([#197](https://github.com/Hebilicious/acidcat/issues/197))

### Bug Fixes

* **cli:** start the independent processes of the conformance checks of the command line at the same time ([#192](https://github.com/Hebilicious/acidcat/issues/192)) ([ad1503c](https://github.com/Hebilicious/acidcat/commit/ad1503cc15ee4e5068fe045d08425b525d04b979))
* **conform:** keep each lease and webhook subscription alive for the whole check, and remove duplicate conform checks ([#197](https://github.com/Hebilicious/acidcat/issues/197)) ([fc02fe3](https://github.com/Hebilicious/acidcat/commit/fc02fe31483b97e0d4b76972e6f57f786e3ee78c))

## [0.14.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.13.1...@acid-cat/cli@0.14.0) (2026-11-18)


### Features

* **catalog:** add the destructive and idempotent hints of a capability ([#183](https://github.com/Hebilicious/acidcat/issues/183)) ([0e21bea](https://github.com/Hebilicious/acidcat/commit/0e21bea609b3e3392a9bf8f89ce8cd2e17a4188a))
* **cli:** allow command aliases of two words ([#185](https://github.com/Hebilicious/acidcat/issues/185)) ([ae0ef97](https://github.com/Hebilicious/acidcat/commit/ae0ef978ccc54e1387d10de2ae1f2c6c3f501fe8))
* **cli:** let an alias be the default of a shared prefix ([#187](https://github.com/Hebilicious/acidcat/issues/187)) ([89c50a4](https://github.com/Hebilicious/acidcat/commit/89c50a480279ade527ce32e42b6ed5da0acbbee6))


### Bug Fixes

* **cli:** write the help of a command and the command list of a shared prefix ([#186](https://github.com/Hebilicious/acidcat/issues/186)) ([82773ae](https://github.com/Hebilicious/acidcat/commit/82773ae65ba798e807bcdfeafb882845743c8487))

## [0.13.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.13.0...@acid-cat/cli@0.13.1) (2026-11-17)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.13.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.12.1...@acid-cat/cli@0.13.0) (2026-11-17)


### Features

* **cli:** exit with 130 after a grace period when an interrupt cannot stop the run ([#168](https://github.com/Hebilicious/acidcat/issues/168)) ([74b2623](https://github.com/Hebilicious/acidcat/commit/74b26236afe2b1a68c779e9f2605c18397b16bf8))

## [0.12.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.12.0...@acid-cat/cli@0.12.1) (2026-11-17)


### Bug Fixes

* **cli:** ignore a first argument --, which package runners pass to the program ([#167](https://github.com/Hebilicious/acidcat/issues/167)) ([fdd3b9a](https://github.com/Hebilicious/acidcat/commit/fdd3b9a92b4c52fa5f2c239188797b160f5c533a))

## [0.12.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.11.2...@acid-cat/cli@0.12.0) (2026-11-17)


### Features

* **cli:** add aliases of events and a default alias ([#146](https://github.com/Hebilicious/acidcat/issues/146)) ([cf40029](https://github.com/Hebilicious/acidcat/commit/cf4002937a50c059d45411fa680be7005796198c))
* **cli:** add aliases to the CLI binding ([#145](https://github.com/Hebilicious/acidcat/issues/145)) ([63c3f87](https://github.com/Hebilicious/acidcat/commit/63c3f87033240833a43a3219d265333de74f8128))
* **cli:** give check and conform a JSON output for scripts and agents ([#154](https://github.com/Hebilicious/acidcat/issues/154)) ([29cf5ab](https://github.com/Hebilicious/acidcat/commit/29cf5abd70b4cc0c54e7a42696abd66f0f12e990))


### Bug Fixes

* **core-effect:** write the help of a usage error to standard error ([#151](https://github.com/Hebilicious/acidcat/issues/151)) ([60a5225](https://github.com/Hebilicious/acidcat/commit/60a52256d897af0e12a639ff9cc175d316d2afd1))

## [0.11.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.11.1...@acid-cat/cli@0.11.2) (2026-11-16)


### Code Refactoring

* **cores:** say in code what the deleted comments said ([#144](https://github.com/Hebilicious/acidcat/issues/144)) ([c590bed](https://github.com/Hebilicious/acidcat/commit/c590bedc37cf93ce593311655030c58bc1c5973a))

## [0.11.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.11.0...@acid-cat/cli@0.11.1) (2026-11-15)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.11.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.10.2...@acid-cat/cli@0.11.0) (2026-11-14)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.10.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.10.1...@acid-cat/cli@0.10.2) (2026-11-12)


### Bug Fixes

* **catalog:** require each schema of a catalog to be an object ([#120](https://github.com/Hebilicious/acidcat/issues/120)) ([5ce6008](https://github.com/Hebilicious/acidcat/commit/5ce60082e7f94b7837cf46ff46827638f65663da))

## [0.10.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.10.0...@acid-cat/cli@0.10.1) (2026-11-12)


### Bug Fixes

* **cli:** reject inherited names, sort integer-like keys by code point, and resolve a $ref with other keys ([#115](https://github.com/Hebilicious/acidcat/issues/115)) ([c690f83](https://github.com/Hebilicious/acidcat/commit/c690f8357cd4d47f32baa4d9aa02281f06a8339e))

## [0.10.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.9.0...@acid-cat/cli@0.10.0) (2026-11-10)


### Features

* **cli:** test events with acid-cat conform, and follow aircon.status.changed from every API of the example ([#109](https://github.com/Hebilicious/acidcat/issues/109)) ([f6b4ca4](https://github.com/Hebilicious/acidcat/commit/f6b4ca4fa3869502d24f183628cc7e2ca6405f67))
* **mcp:** serve the initialize handshake of earlier revisions through @acid-cat/mcp-handshake ([#97](https://github.com/Hebilicious/acidcat/issues/97)) ([2db2231](https://github.com/Hebilicious/acidcat/commit/2db2231042a448b405d46bd5bc8c96172d6258fa))
* **spec:** add events, subscriptions and occurrences, with catalog support in every library ([#106](https://github.com/Hebilicious/acidcat/issues/106)) ([3391fb3](https://github.com/Hebilicious/acidcat/commit/3391fb3ef683c4cb0cc5a252fe4bd4c70eee25bf))

## [0.9.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.8.0...@acid-cat/cli@0.9.0) (2026-10-28)


### Features

* **mcp:** add a stdio transport to the MCP binding ([#82](https://github.com/Hebilicious/acidcat/issues/82)) ([a9f3043](https://github.com/Hebilicious/acidcat/commit/a9f3043a8b9888e50321bda8de4b44337a1a9098))

## [0.8.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.7.0...@acid-cat/cli@0.8.0) (2026-10-28)


### Features

* **cli:** take array inputs as repeated flags ([#81](https://github.com/Hebilicious/acidcat/issues/81)) ([f33b456](https://github.com/Hebilicious/acidcat/commit/f33b456ac7ee2bf83f2f8dda1446f370d12b653d))
* **cores:** serve web handlers on Node.js with no extra dependency ([#83](https://github.com/Hebilicious/acidcat/issues/83)) ([561eb59](https://github.com/Hebilicious/acidcat/commit/561eb590cc0824a0a64cca93b4cb7b3cfa1b5e6f))

## [0.7.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.6.1...@acid-cat/cli@0.7.0) (2026-10-27)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.6.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.6.0...@acid-cat/cli@0.6.1) (2026-10-27)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.6.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.5.0...@acid-cat/cli@0.6.0) (2026-10-26)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.5.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.4.0...@acid-cat/cli@0.5.0) (2026-10-25)


### Miscellaneous Chores

* **@acid-cat/cli:** Synchronize npm versions

## [0.4.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.3.1...@acid-cat/cli@0.4.0) (2026-10-16)


### ⚠ BREAKING CHANGES

* **cli:** the conformance fixture has `fixture.hold`, `fixture.held` and `fixture.release` in place of `fixture.slow`. An implementation must serve them to pass `acid-cat conform`. `TestHost.call` takes an `id` in place of `cancelAfter`.

### Bug Fixes

* **cli:** make conform wait for observable state, not for time, before it cancels a call ([#57](https://github.com/Hebilicious/acidcat/issues/57)) ([3bf6bee](https://github.com/Hebilicious/acidcat/commit/3bf6bee3d496a4f11279bcbdf2e48d410be9871c))

## [0.3.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.3.0...@acid-cat/cli@0.3.1) (2026-10-15)


### Bug Fixes

* **core-effect:** write an empty Schema.Struct input as an object with no properties ([#30](https://github.com/Hebilicious/acidcat/issues/30)) ([f2f37c2](https://github.com/Hebilicious/acidcat/commit/f2f37c2187e09d876b74f004bb8e852e894ecab7))

## [0.3.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.2.0...@acid-cat/cli@0.3.0) (2026-10-14)


### Features

* **mcp:** give server instructions from the options, or else from the description of the catalog ([#26](https://github.com/Hebilicious/acidcat/issues/26)) ([cb91cfc](https://github.com/Hebilicious/acidcat/commit/cb91cfc6981bc316b89630a446bb604fe61a4051))


### Bug Fixes

* **cli:** write the flags of each command in the usage that list gives ([#27](https://github.com/Hebilicious/acidcat/issues/27)) ([a0777b9](https://github.com/Hebilicious/acidcat/commit/a0777b9d199a9b7fdd3fe45c947104bd2b0bee5d))

## [0.2.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/cli@0.1.0...@acid-cat/cli@0.2.0) (2026-10-14)


### Bug Fixes

* **cli:** pin effect, @effect/platform-node and @effect/platform-node-shared to one version ([#11](https://github.com/Hebilicious/acidcat/issues/11)) ([528a66c](https://github.com/Hebilicious/acidcat/commit/528a66cb56dc88fb603d5da5b321a195d3d8cbaa))
