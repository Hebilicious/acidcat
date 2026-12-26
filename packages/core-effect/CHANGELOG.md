# Changelog

## [0.59.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.58.0...npm/v0.59.0) (2026-12-26)

### Features

- replace capnp-ts and capnp-es with standalone capnp-typescript ([#589](https://github.com/Hebilicious/acidcat/pull/589), [`9891360`](https://github.com/Hebilicious/acidcat/commit/98913600f8bc5888dd019c304aa20b00af01021e))

## [0.58.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.57.2...npm/v0.58.0) (2026-12-24)

## [0.57.2](https://github.com/Hebilicious/acidcat/compare/npm/v0.57.1...npm/v0.57.2) (2026-12-23)

### Improvements

- start command-line programs faster ([#577](https://github.com/Hebilicious/acidcat/pull/577), [`98f7c2a`](https://github.com/Hebilicious/acidcat/commit/98f7c2aedd449384fb70f2f41f59f5bcdf9e07c1))

## [0.57.1](https://github.com/Hebilicious/acidcat/compare/npm/v0.57.0...npm/v0.57.1) (2026-12-22)

## [0.57.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.56.0...npm/v0.57.0) (2026-12-22)

### Features

- stop the MCP stdio server when its call is cancelled ([#567](https://github.com/Hebilicious/acidcat/pull/567), [`ac71598`](https://github.com/Hebilicious/acidcat/commit/ac7159815748c9c9f4e2f4f0c5fd7d77b845e03f))

## [0.56.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.55.0...npm/v0.56.0) (2026-12-22)

### Features

- specify options.cli.generic and implement it in the TypeScript cores ([#568](https://github.com/Hebilicious/acidcat/pull/568), [`e02232e`](https://github.com/Hebilicious/acidcat/commit/e02232e9bb1bec6eed4ce0ec1809f8882a9c44c9))
- name the generic commands callCapability, listCatalog and watchEvent ([#564](https://github.com/Hebilicious/acidcat/pull/564), [`dac55a0`](https://github.com/Hebilicious/acidcat/commit/dac55a054f1fb10601bed6c4cb0eb0e5e8089281))
- test options.cli.generic, and document it ([#571](https://github.com/Hebilicious/acidcat/pull/571), [`39ddab6`](https://github.com/Hebilicious/acidcat/commit/39ddab68c50af3843e39927bc9ebfb243ee6c98b))

## [0.55.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.54.0...npm/v0.55.0) (2026-12-21)

### Features

- make ws and yaml optional peer dependencies of the TypeScript cores ([#562](https://github.com/Hebilicious/acidcat/pull/562), [`17fce30`](https://github.com/Hebilicious/acidcat/commit/17fce3001d64b032903debc075dc4c7d33abf102))

## [0.54.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.53.0...npm/v0.54.0) (2026-12-21)

### Features

- use provider-safe underscore MCP tool names with 64-char limit ([#559](https://github.com/Hebilicious/acidcat/pull/559), [`b55ffb9`](https://github.com/Hebilicious/acidcat/commit/b55ffb9fbac84245c7ca500ef68a98318e7ccc5b))

## [0.53.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.52.0...npm/v0.53.0) (2026-12-21)

### Features

- specify options.cli.flagSets and implement in TypeScript cores ([#547](https://github.com/Hebilicious/acidcat/pull/547), [`637d5b5`](https://github.com/Hebilicious/acidcat/commit/637d5b5a4b1eab7a39296c18335d78443eabd9cb))
- add flagCase, descriptive help, and shared failure formatters ([#546](https://github.com/Hebilicious/acidcat/pull/546), [`e185b11`](https://github.com/Hebilicious/acidcat/commit/e185b11fdc2bb71da3ea7d0b68960e9f20e7af51))
- build acid-cat CLI with @acid-cat/core-effect and its own catalog ([#552](https://github.com/Hebilicious/acidcat/pull/552), [`0407f04`](https://github.com/Hebilicious/acidcat/commit/0407f04a3ce19aa522e834051da47bc0d1130078))
- add flagSets conformance checks, aircon example, and docs ([#550](https://github.com/Hebilicious/acidcat/pull/550), [`c7dd06d`](https://github.com/Hebilicious/acidcat/commit/c7dd06dbbd489a1daf6ef6495de9880888540f5c))

### Fixes

- meta-validate catalog schemas, preserve typed structs, and fix cli-output parsing ([#545](https://github.com/Hebilicious/acidcat/pull/545), [`5dbf4a4`](https://github.com/Hebilicious/acidcat/commit/5dbf4a40dc1c54ca7674ac99cd6526c97437ae4b))

## [0.52.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.51.0...npm/v0.52.0) (2026-12-20)

## [0.51.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.50.0...@acid-cat/core-effect@0.51.0) (2026-12-19)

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

## [0.50.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.49.0...@acid-cat/core-effect@0.50.0) (2026-12-18)


### Features

* **capnp:** support single-port TLS 1.3 ALPN multiplexing across all cores ([#527](https://github.com/Hebilicious/acidcat/issues/527)) ([c2869e9](https://github.com/Hebilicious/acidcat/commit/c2869e9fe9a5e3159b5ff69bb259bbfb440071e1))

## [0.49.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.48.0...@acid-cat/core-effect@0.49.0) (2026-12-18)


### Features

* **cli:** add Cap'n Proto conform parity checks and TLA+ traces ([#523](https://github.com/Hebilicious/acidcat/issues/523)) ([4850323](https://github.com/Hebilicious/acidcat/commit/4850323f8e0c0594db21846340616130cd87fd26))

## [0.48.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.47.0...@acid-cat/core-effect@0.48.0) (2026-12-17)


### Features

* **capnp:** add connection-scoped streaming Zstandard and 128-event batch cap ([#517](https://github.com/Hebilicious/acidcat/issues/517)) ([82742de](https://github.com/Hebilicious/acidcat/commit/82742de7c9d51368d28e9784c579f553465347ea))
* **capnp:** encode compact Layer-2 typed occurrences across all cores ([#516](https://github.com/Hebilicious/acidcat/issues/516)) ([5b14b82](https://github.com/Hebilicious/acidcat/commit/5b14b8271fb97139a623bb008fe97ca73915d43c))

## [0.47.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.46.1...@acid-cat/core-effect@0.47.0) (2026-12-17)


### Features

* **capnp:** add bounded Zstandard framing for TCP and Unix sockets ([#496](https://github.com/Hebilicious/acidcat/issues/496)) ([a18646b](https://github.com/Hebilicious/acidcat/commit/a18646b89dc34c922830e2f926d280d6e76c9b67))
* **capnp:** serve generated calls and events through Gate ([#490](https://github.com/Hebilicious/acidcat/issues/490)) ([76cba71](https://github.com/Hebilicious/acidcat/commit/76cba71831987ad1666fa5e6c99e01afacadf846))


### Performance Improvements

* **capnp:** predict repeated words before Zstandard compression ([#497](https://github.com/Hebilicious/acidcat/issues/497)) ([2e958a5](https://github.com/Hebilicious/acidcat/commit/2e958a59d9ff501503eb079eca5bf44f56d84365))
* **go:** validate and encode nested Cap'n Proto records directly ([#491](https://github.com/Hebilicious/acidcat/issues/491)) ([6b88b77](https://github.com/Hebilicious/acidcat/commit/6b88b77e8915ca53af7e5cd00c35a639b9eef880))

## [0.46.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.46.0...@acid-cat/core-effect@0.46.1) (2026-12-12)


### Performance Improvements

* **capnp:** return typed outcomes directly and batch queued events ([#479](https://github.com/Hebilicious/acidcat/issues/479)) ([67d8b69](https://github.com/Hebilicious/acidcat/commit/67d8b69f39016b7c00d80632cde4e1d98318b941))

## [0.46.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.45.0...@acid-cat/core-effect@0.46.0) (2026-12-12)


### ⚠ BREAKING CHANGES

* **surfaces:** let handlers return a negative verdict with a validated report ([#476](https://github.com/Hebilicious/acidcat/issues/476))

### Features

* **catalog:** restrict optional input fields by target ([#475](https://github.com/Hebilicious/acidcat/issues/475)) ([fe75f2d](https://github.com/Hebilicious/acidcat/commit/fe75f2db6e1a9541733252f18ecb90ad8f8496ae))
* **cli:** project named output views from validated results ([#483](https://github.com/Hebilicious/acidcat/issues/483)) ([7fe1496](https://github.com/Hebilicious/acidcat/commit/7fe149671760da4da358a9bf3a6a5df1931001cf))
* **surfaces:** let handlers return a negative verdict with a validated report ([#476](https://github.com/Hebilicious/acidcat/issues/476)) ([eb6b405](https://github.com/Hebilicious/acidcat/commit/eb6b40507e7b92ea093a55d00b55f24f037c16a2))

## [0.45.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.44.0...@acid-cat/core-effect@0.45.0) (2026-12-12)


### Features

* **cores:** derive MCP principals and attachment owners from request context ([#456](https://github.com/Hebilicious/acidcat/issues/456)) ([d530584](https://github.com/Hebilicious/acidcat/commit/d530584467764bd019344ce4cefeace6d896c527))
* **cores:** enforce catalog scopes and ordered guards on calls and subscriptions ([#464](https://github.com/Hebilicious/acidcat/issues/464)) ([ff2837b](https://github.com/Hebilicious/acidcat/commit/ff2837b5a5eabebc70bcda0346744803f4d31167))
* **cors:** support browser credentials and explicit response headers ([#467](https://github.com/Hebilicious/acidcat/issues/467)) ([3cc79d1](https://github.com/Hebilicious/acidcat/commit/3cc79d104eaa602c55302d3fc0173c40ed96342a))
* **http:** let clients refresh credentials and retry a capability once ([#468](https://github.com/Hebilicious/acidcat/issues/468)) ([e943cc3](https://github.com/Hebilicious/acidcat/commit/e943cc37b39c4471a6173b24ebac9b957711653a))
* **mcp:** serve OAuth protected resource metadata and scope challenges ([#466](https://github.com/Hebilicious/acidcat/issues/466)) ([0c33d68](https://github.com/Hebilicious/acidcat/commit/0c33d68413ad94fee29c4b070be065b2cdd6ef4e))


### Performance Improvements

* **cores:** defer session handles and dispatch generated filters by field ([#482](https://github.com/Hebilicious/acidcat/issues/482)) ([9b43cd8](https://github.com/Hebilicious/acidcat/commit/9b43cd8c137a5f66b44696e83aed9fb42b0a0762))

## [0.44.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.43.0...@acid-cat/core-effect@0.44.0) (2026-12-12)


### Features

* **cli:** accept a lone dash as a positional value ([#452](https://github.com/Hebilicious/acidcat/issues/452)) ([d4b45dc](https://github.com/Hebilicious/acidcat/commit/d4b45dc3a23df2b78095a00bdeb8b1b2fce637bc))
* **cli:** allow positional arguments on grouped aliases ([#451](https://github.com/Hebilicious/acidcat/issues/451)) ([1e47f9c](https://github.com/Hebilicious/acidcat/commit/1e47f9c9bbe3925e66eb04a03cc043a7a9d07458))

## [0.43.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.42.2...@acid-cat/core-effect@0.43.0) (2026-12-12)


### Features

* **aircon:** serve Cap'n Proto alongside HTTP with --capnp ([#447](https://github.com/Hebilicious/acidcat/issues/447)) ([ea7bdff](https://github.com/Hebilicious/acidcat/commit/ea7bdff821c6b4ae1879bff1ac42b2149653e338))
* **capnp:** add conformance suite, interop matrix, examples, docs, and benchmarks ([#435](https://github.com/Hebilicious/acidcat/issues/435)) ([d14476c](https://github.com/Hebilicious/acidcat/commit/d14476c5492177c25211a63f0d804f8f2ffc85aa))
* **capnp:** add opt-in packed stream and WebSocket framing across all cores ([#444](https://github.com/Hebilicious/acidcat/issues/444)) ([acb90bd](https://github.com/Hebilicious/acidcat/commit/acb90bda7ce8214f5c1a296db0c3a6cc14ebdd09))
* **capnp:** generate typed RPC codec bindings for all four cores ([#448](https://github.com/Hebilicious/acidcat/issues/448)) ([3a7aeb7](https://github.com/Hebilicious/acidcat/commit/3a7aeb7ade6434670a40fc009a7aba991f4d66b3))
* **capnp:** make Cap'n Proto an optional subpath and Cargo feature ([#443](https://github.com/Hebilicious/acidcat/issues/443)) ([28b4b79](https://github.com/Hebilicious/acidcat/commit/28b4b7973a7dc8b3784e9b1a944b4e7659e45745))
* **cores:** implement Cap'n Proto surface across core-ts, core-effect, core-go, and core-rust ([#434](https://github.com/Hebilicious/acidcat/issues/434)) ([976dacb](https://github.com/Hebilicious/acidcat/commit/976dacbd044b7739b9f3364d60c0fbd75ddf3337))


### Code Refactoring

* **capnp-ts:** extract private Level 1 Cap'n Proto RPC runtime ([#441](https://github.com/Hebilicious/acidcat/issues/441)) ([d8b806a](https://github.com/Hebilicious/acidcat/commit/d8b806ae1c8de8aac871a58701a326cc69da9fa1))

## [0.42.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.42.1...@acid-cat/core-effect@0.42.2) (2026-12-10)


### Miscellaneous Chores

* **@acid-cat/core-effect:** Synchronize npm versions

## [0.42.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.42.0...@acid-cat/core-effect@0.42.1) (2026-12-10)


### Miscellaneous Chores

* **@acid-cat/core-effect:** Synchronize npm versions

## [0.42.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.41.0...@acid-cat/core-effect@0.42.0) (2026-12-09)


### Features

* **conform:** check joint session traces against the lifecycle model ([#398](https://github.com/Hebilicious/acidcat/issues/398)) ([e6c9bd9](https://github.com/Hebilicious/acidcat/commit/e6c9bd99b3c47dc69da2d041ab4810bc8e8c2f36))
* **conform:** check language surfaces through a JSON-lines adapter ([#387](https://github.com/Hebilicious/acidcat/issues/387)) ([21a841e](https://github.com/Hebilicious/acidcat/commit/21a841ed5ca8900b7880ca3aa75959291bf8f38d))
* **conform:** check missing spec MUSTs across all surfaces and cores ([#373](https://github.com/Hebilicious/acidcat/issues/373)) ([b9e6d2e](https://github.com/Hebilicious/acidcat/commit/b9e6d2efc2e34788107b52f441e744bf073930a3))


### Bug Fixes

* **packages:** export isCatalog and narrow web.ts union for TypeScript 6 ([#421](https://github.com/Hebilicious/acidcat/issues/421)) ([0e9dd7c](https://github.com/Hebilicious/acidcat/commit/0e9dd7cbfd565dc82842629cfae3139c6bd8b150))


### Code Refactoring

* **conform:** split contributor multi-core harness into private core-suite ([#411](https://github.com/Hebilicious/acidcat/issues/411)) ([a9ec7ed](https://github.com/Hebilicious/acidcat/commit/a9ec7edd716983f168d5edae788aa05ed184d037))

## [0.41.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.40.0...@acid-cat/core-effect@0.41.0) (2026-12-09)


### Features

* **conform:** add attachment conformance checks, aircon examples, and documentation ([#406](https://github.com/Hebilicious/acidcat/issues/406)) ([50a85ef](https://github.com/Hebilicious/acidcat/commit/50a85efb51346b5abb267edb263f320c69997d07))
* **cores:** implement streaming attachments across all four cores ([#405](https://github.com/Hebilicious/acidcat/issues/405)) ([36edede](https://github.com/Hebilicious/acidcat/commit/36ededea607fcfe3e8dedc9faefe627c9fe4e711))

## [0.40.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.39.0...@acid-cat/core-effect@0.40.0) (2026-12-09)


### Features

* **http:** add server response header hooks and dynamic HTTP client header hooks ([#397](https://github.com/Hebilicious/acidcat/issues/397)) ([15b1b1a](https://github.com/Hebilicious/acidcat/commit/15b1b1a33d05365bcd75315274289b68a3f1ab65))
* **spec:** support per-capability auth and rate-limit call failures ([#401](https://github.com/Hebilicious/acidcat/issues/401)) ([7c115fe](https://github.com/Hebilicious/acidcat/commit/7c115fe26c53e6622fac2b991a9070e62d8e17c1))

## [0.39.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.38.0...@acid-cat/core-effect@0.39.0) (2026-12-09)


### Features

* **cores:** support TLS 1.3 and custom listeners on native remote servers ([#399](https://github.com/Hebilicious/acidcat/issues/399)) ([3af90af](https://github.com/Hebilicious/acidcat/commit/3af90af622f3ab55545b9b6f80b90167ce4e3eb0))

## [0.38.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.37.0...@acid-cat/core-effect@0.38.0) (2026-12-09)


### Features

* **cli:** add target-scoped generate, trimmed $defs and zero-YAML skills ([#394](https://github.com/Hebilicious/acidcat/issues/394)) ([434ad5b](https://github.com/Hebilicious/acidcat/commit/434ad5b5f5b9a27f7e5a627b2c4500bbe01d7834))


### Bug Fixes

* **cli:** auto-create generate output dirs, fix missing MCP uri error and trim deps ([#396](https://github.com/Hebilicious/acidcat/issues/396)) ([64b1e7b](https://github.com/Hebilicious/acidcat/commit/64b1e7b8552c00d6b2cde3fb798ea7a5d2056a57))

## [0.37.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.36.0...@acid-cat/core-effect@0.37.0) (2026-12-09)


### Features

* **conform:** test HTTP availability, state stream, and forwarded WebMCP ([#384](https://github.com/Hebilicious/acidcat/issues/384)) ([c18412b](https://github.com/Hebilicious/acidcat/commit/c18412bd072e149b9b2d31b25fe0978f90c32574))
* **cores:** stream HTTP availability and capability state ([#383](https://github.com/Hebilicious/acidcat/issues/383)) ([5e61371](https://github.com/Hebilicious/acidcat/commit/5e61371f7836dcfb0d17af3f9288988a316c18ba))

## [0.36.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.35.0...@acid-cat/core-effect@0.36.0) (2026-12-09)


### Features

* **cores:** support typed calls, handles and events on forwarded declarations ([#378](https://github.com/Hebilicious/acidcat/issues/378)) ([d58921f](https://github.com/Hebilicious/acidcat/commit/d58921febbf10315713aef4d42be4db25cbf5cd8))

## [0.35.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.34.0...@acid-cat/core-effect@0.35.0) (2026-12-08)


### Features

* **webmcp:** register bundled outputSchema for outcome envelopes ([#362](https://github.com/Hebilicious/acidcat/issues/362)) ([dce88d4](https://github.com/Hebilicious/acidcat/commit/dce88d4889aac36f46d041be884314e0fb2d6e28))
* **webmcp:** run browser tests on native Chromium document.modelContext and cache in Moon ([#377](https://github.com/Hebilicious/acidcat/issues/377)) ([5a67432](https://github.com/Hebilicious/acidcat/commit/5a6743214133447d17908216ca14a7eabe1778fd))


### Bug Fixes

* **webmcp:** resolve call failures as JSON outcomes ([#361](https://github.com/Hebilicious/acidcat/issues/361)) ([f5c0262](https://github.com/Hebilicious/acidcat/commit/f5c0262ba8357ce30d164086bb8698f862165db9))

## [0.34.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.33.0...@acid-cat/core-effect@0.34.0) (2026-12-08)


### Features

* **http:** expose public web handler primitives and CLI generate exports ([#376](https://github.com/Hebilicious/acidcat/issues/376)) ([ecb0132](https://github.com/Hebilicious/acidcat/commit/ecb01327707e6105316d4868a43572b6da3494bd))

## [0.33.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.32.0...@acid-cat/core-effect@0.33.0) (2026-12-08)


### Features

* **surfaces:** handle CORS preflight and headers on HTTP and MCP ([#359](https://github.com/Hebilicious/acidcat/issues/359)) ([632b6e4](https://github.com/Hebilicious/acidcat/commit/632b6e49d9bf0b161cee0cec9e8148c7c40fc444))

## [0.32.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.31.2...@acid-cat/core-effect@0.32.0) (2026-12-08)


### Features

* **filters:** support nullable scalar fields in where schemas and CLI ([#360](https://github.com/Hebilicious/acidcat/issues/360)) ([32f7df5](https://github.com/Hebilicious/acidcat/commit/32f7df50809a0d3955f9da9b8b0b816feebd40a8))

## [0.31.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.31.1...@acid-cat/core-effect@0.31.2) (2026-12-08)


### Miscellaneous Chores

* **@acid-cat/core-effect:** Synchronize npm versions

## [0.31.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.31.0...@acid-cat/core-effect@0.31.1) (2026-12-08)


### Bug Fixes

* **cli:** validate failure schemas with or without _tag across all cores ([#358](https://github.com/Hebilicious/acidcat/issues/358)) ([d8e3996](https://github.com/Hebilicious/acidcat/commit/d8e3996424e4aa9369e59ed3ae50f79e84309c4f))

## [0.31.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.30.1...@acid-cat/core-effect@0.31.0) (2026-12-08)


### Features

* **webmcp:** emit capability hint annotations on WebMCP tools ([#357](https://github.com/Hebilicious/acidcat/issues/357)) ([882db4b](https://github.com/Hebilicious/acidcat/commit/882db4bde76de8f5ec5dd864b2665d033ef650be))

## [0.30.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.30.0...@acid-cat/core-effect@0.30.1) (2026-12-08)


### Miscellaneous Chores

* **@acid-cat/core-effect:** Synchronize npm versions

## [0.30.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.29.0...@acid-cat/core-effect@0.30.0) (2026-12-08)


### Miscellaneous Chores

* **@acid-cat/core-effect:** Synchronize npm versions

## [0.29.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.28.0...@acid-cat/core-effect@0.29.0) (2026-12-08)


### ⚠ BREAKING CHANGES

* **cores:** the `skills` of an application take parsed skills, not files. Wrap the files with `skill(...)` in core-ts or `Skill.make(...)` in core-effect. `Mcp.readSkill` of core-effect is `Skill.read` of `@acid-cat/core-effect/Skill`.

### Features

* **cores:** keep yaml and Node.js dependencies out of the browser and edge entries ([#334](https://github.com/Hebilicious/acidcat/issues/334)) ([06010b8](https://github.com/Hebilicious/acidcat/commit/06010b8b57a8bf218098b4f4f17705f1c71fc0b1))

## [0.28.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.27.2...@acid-cat/core-effect@0.28.0) (2026-12-08)


### Features

* **cores:** implement HTTP WebSocket event subscriptions ([#326](https://github.com/Hebilicious/acidcat/issues/326)) ([9376224](https://github.com/Hebilicious/acidcat/commit/937622425f8afa99f6508a5a90748d820d9bd267))
* **http:** add WebSocket conformance checks, examples, and documentation ([#327](https://github.com/Hebilicious/acidcat/issues/327)) ([d2a0a81](https://github.com/Hebilicious/acidcat/commit/d2a0a811bdec6c84850d251600a9c9eb86f2c0a8))

## [0.27.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.27.1...@acid-cat/core-effect@0.27.2) (2026-12-05)


### Miscellaneous Chores

* **@acid-cat/core-effect:** Synchronize npm versions

## [0.27.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.27.0...@acid-cat/core-effect@0.27.1) (2026-12-05)


### Miscellaneous Chores

* **@acid-cat/core-effect:** Synchronize npm versions

## [0.27.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.26.0...@acid-cat/core-effect@0.27.0) (2026-12-05)


### Features

* **filters:** filter list fields of scalar or string-enum items with where ([#312](https://github.com/Hebilicious/acidcat/issues/312)) ([53f5f58](https://github.com/Hebilicious/acidcat/commit/53f5f581fa7929df3bade962e12b0e19d4ad1fc4))

## [0.26.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.25.0...@acid-cat/core-effect@0.26.0) (2026-12-03)


### Features

* **cli:** filter a page output with --where on the fields of its items ([#309](https://github.com/Hebilicious/acidcat/issues/309)) ([713ad6f](https://github.com/Hebilicious/acidcat/commit/713ad6f29d83d6ff39b6e7bde33a422eb132b784))
* **cli:** print every item of a page output on the command line ([#308](https://github.com/Hebilicious/acidcat/issues/308)) ([52d7372](https://github.com/Hebilicious/acidcat/commit/52d7372c107a4b10a9caee4f0eaf93e4788b2d08))

## [0.25.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.24.0...@acid-cat/core-effect@0.25.0) (2026-12-03)


### Features

* **mcp:** serve the skills of a target through the MCP Skills extension ([#305](https://github.com/Hebilicious/acidcat/issues/305)) ([9f6b949](https://github.com/Hebilicious/acidcat/commit/9f6b94979bef7aa70ab16f3a22223b6b7f489771))

## [0.24.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.23.0...@acid-cat/core-effect@0.24.0) (2026-12-02)


### Features

* **examples:** forward the aircon command line through a lazy provider ([#291](https://github.com/Hebilicious/acidcat/issues/291)) ([4686108](https://github.com/Hebilicious/acidcat/commit/46861084e58a9005018772f120e77ddbb535dd3e))

## [0.23.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.22.0...@acid-cat/core-effect@0.23.0) (2026-12-02)


### Features

* **core:** let a lazy provider shape the connection failure for each call ([#292](https://github.com/Hebilicious/acidcat/issues/292)) ([dda8bf2](https://github.com/Hebilicious/acidcat/commit/dda8bf23f0b2f4ceb934ad77b5b0e1de207e88cb))

## [0.22.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.21.0...@acid-cat/core-effect@0.22.0) (2026-12-02)


### Features

* **core:** serve the tools as text only with the option textOnly ([#281](https://github.com/Hebilicious/acidcat/issues/281)) ([3235bf0](https://github.com/Hebilicious/acidcat/commit/3235bf0737b95d1693da00bc04ed464f756ed282))

## [0.21.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.20.0...@acid-cat/core-effect@0.21.0) (2026-12-02)


### Features

* **core:** add a lazy provider that connects on its first call ([#282](https://github.com/Hebilicious/acidcat/issues/282)) ([f7d21d2](https://github.com/Hebilicious/acidcat/commit/f7d21d2c4f3cc38dcae0a20e583545e87f6061fe))

## [0.20.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.19.0...@acid-cat/core-effect@0.20.0) (2026-12-02)


### ⚠ BREAKING CHANGES

* **cli:** make the three cores agree on --help after --, an event outside the target and --cursor as a flag value ([#272](https://github.com/Hebilicious/acidcat/issues/272))
* **cli:** read the value - of a document or of JSON text from standard input ([#271](https://github.com/Hebilicious/acidcat/issues/271))
* **cli:** write the value of a document output as it is ([#270](https://github.com/Hebilicious/acidcat/issues/270))
* **cores:** share run-time code of the TypeScript cores in a bundled private package ([#266](https://github.com/Hebilicious/acidcat/issues/266))
* **core:** remove the commands of the application and the option remote of the command line ([#260](https://github.com/Hebilicious/acidcat/issues/260))
* **cli:** write nothing for a capability that has no output schema ([#259](https://github.com/Hebilicious/acidcat/issues/259))

### Features

* **cli:** check a schema that Effect cannot express with generated code ([#265](https://github.com/Hebilicious/acidcat/issues/265)) ([2628be3](https://github.com/Hebilicious/acidcat/commit/2628be3807c2d21b3cb063f9d55a8bc792628a20))
* **cli:** generate the declarations of a catalog for core-effect ([#252](https://github.com/Hebilicious/acidcat/issues/252)) ([b85b923](https://github.com/Hebilicious/acidcat/commit/b85b9231dfca76ed3f0cf5994192758807cac6ae))
* **cli:** generate the declarations of a catalog for core-rust ([#255](https://github.com/Hebilicious/acidcat/issues/255)) ([13db9bd](https://github.com/Hebilicious/acidcat/commit/13db9bdbd2f01c14c5a808d9e90f7521ae1d8f2a))
* **cli:** let an alias take positional arguments that the catalog declares ([#269](https://github.com/Hebilicious/acidcat/issues/269)) ([f4e7d36](https://github.com/Hebilicious/acidcat/commit/f4e7d3661e3ebe3a362c5644b0fa61ce11353f54))
* **cli:** read the value - of a document or of JSON text from standard input ([#271](https://github.com/Hebilicious/acidcat/issues/271)) ([590176e](https://github.com/Hebilicious/acidcat/commit/590176e7058b8b0a1d73ba6b59b7c8ddb430e37f))
* **cli:** write nothing for a capability that has no output schema ([#259](https://github.com/Hebilicious/acidcat/issues/259)) ([097c98d](https://github.com/Hebilicious/acidcat/commit/097c98d63f82079abca3840fbd78a38007ee44be))
* **cli:** write the value of a document output as it is ([#270](https://github.com/Hebilicious/acidcat/issues/270)) ([b230e65](https://github.com/Hebilicious/acidcat/commit/b230e65ac218f78bc71c3eb38de8036fd6765731))
* **core:** end a call with a call failure, and forward a declaration to a provider ([#257](https://github.com/Hebilicious/acidcat/issues/257)) ([b713938](https://github.com/Hebilicious/acidcat/commit/b713938eeea5bef10a7d2ef856d768796f6cbcf3))
* **core:** forward the rest, serve until cancelled, and serve the application directly ([#264](https://github.com/Hebilicious/acidcat/issues/264)) ([b7904f0](https://github.com/Hebilicious/acidcat/commit/b7904f055a54f9d8f57ad2520ec793669ce99def))
* **core:** give a handler the application of its session ([#262](https://github.com/Hebilicious/acidcat/issues/262)) ([490ce77](https://github.com/Hebilicious/acidcat/commit/490ce77c6611ad2d3524706dc87e453594dde620))
* **core:** let a capability end its own call after a cancellation ([#258](https://github.com/Hebilicious/acidcat/issues/258)) ([a0fad54](https://github.com/Hebilicious/acidcat/commit/a0fad542a925165b27d37062078a7ce4d927d155))
* **core:** remove the commands of the application and the option remote of the command line ([#260](https://github.com/Hebilicious/acidcat/issues/260)) ([4b8900c](https://github.com/Hebilicious/acidcat/commit/4b8900c02ea331fe0ae33f339895b4df56e49b5c))
* **core:** write back the schema that a declaration carries ([#251](https://github.com/Hebilicious/acidcat/issues/251)) ([098a1a5](https://github.com/Hebilicious/acidcat/commit/098a1a5c6f6a866b101d356c9b81614aa75a8fae))


### Bug Fixes

* **cli:** make the three cores agree on --help after --, an event outside the target and --cursor as a flag value ([#272](https://github.com/Hebilicious/acidcat/issues/272)) ([cf4f69e](https://github.com/Hebilicious/acidcat/commit/cf4f69ef0856b3889c4a7afe5de20df33707b83a))
* **core:** end the open subscriptions of a server that closes ([#261](https://github.com/Hebilicious/acidcat/issues/261)) ([fb189f6](https://github.com/Hebilicious/acidcat/commit/fb189f690b2a2a847be12d4e0248ef4b4053267f))


### Code Refactoring

* **cores:** share run-time code of the TypeScript cores in a bundled private package ([#266](https://github.com/Hebilicious/acidcat/issues/266)) ([5e2d0d9](https://github.com/Hebilicious/acidcat/commit/5e2d0d9c6d24fb4e45e9cb15ebed7e5165b4c31f))

## [0.19.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.18.0...@acid-cat/core-effect@0.19.0) (2026-11-25)


### Features

* **conform:** stop a run of conform with an abort signal ([c7e995a](https://github.com/Hebilicious/acidcat/commit/c7e995ad3dd918f3300109a7a3ce257ce4255dfa))
* **cores:** serve and reach a server over a Unix socket ([#235](https://github.com/Hebilicious/acidcat/issues/235)) ([9b96297](https://github.com/Hebilicious/acidcat/commit/9b962974fe779338269a3506afe930bdd1ea4a1e))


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

## [0.18.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.17.0...@acid-cat/core-effect@0.18.0) (2026-11-24)


### ⚠ BREAKING CHANGES

* **spec:** rename binding to surface, and give each target its catalog in place of a view ([#215](https://github.com/Hebilicious/acidcat/issues/215))

### Features

* **spec:** rename binding to surface, and give each target its catalog in place of a view ([#215](https://github.com/Hebilicious/acidcat/issues/215)) ([052ceab](https://github.com/Hebilicious/acidcat/commit/052ceab833bcdad8fb764e25b187e68e6b776087))


### Bug Fixes

* **spec:** add the programmatic binding, map it to TypeScript and Rust, and fix the gaps it found in the cores ([752c2a6](https://github.com/Hebilicious/acidcat/commit/752c2a6b2783fb21105675142effb5a96edb8b3a))

## [0.17.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.16.0...@acid-cat/core-effect@0.17.0) (2026-11-23)


### Features

* **mcp:** check the Mcp-Method, Mcp-Name and Mcp-Param headers against the body ([#206](https://github.com/Hebilicious/acidcat/issues/206)) ([8067e0e](https://github.com/Hebilicious/acidcat/commit/8067e0ec328a1271afa5091b56f90cbf4b3142c9))
* **mcp:** negotiate the heartbeat interval of events/stream ([#205](https://github.com/Hebilicious/acidcat/issues/205)) ([73fcdd0](https://github.com/Hebilicious/acidcat/commit/73fcdd043badc06aedbfec0f67aead146ff8828a))
* **mcp:** serve an MCP Server Card, and sign webhook requests with Ed25519 keys ([#208](https://github.com/Hebilicious/acidcat/issues/208)) ([9fc1e51](https://github.com/Hebilicious/acidcat/commit/9fc1e511119fb9fd7a826072366372b19eaf20cd))

## [0.16.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.15.0...@acid-cat/core-effect@0.16.0) (2026-11-19)


### Features

* **cli:** write JSON output on one line when standard output is not a terminal ([#203](https://github.com/Hebilicious/acidcat/issues/203)) ([6ea22b2](https://github.com/Hebilicious/acidcat/commit/6ea22b2d17cdc15ed238cce7b1a7659ecaa250fc)), closes [#202](https://github.com/Hebilicious/acidcat/issues/202)

## [0.15.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.14.0...@acid-cat/core-effect@0.15.0) (2026-11-18)


### ⚠ BREAKING CHANGES

* **conform:** keep each lease and webhook subscription alive for the whole check, and remove duplicate conform checks ([#197](https://github.com/Hebilicious/acidcat/issues/197))

### Bug Fixes

* **cli:** start the independent processes of the conformance checks of the command line at the same time ([#192](https://github.com/Hebilicious/acidcat/issues/192)) ([ad1503c](https://github.com/Hebilicious/acidcat/commit/ad1503cc15ee4e5068fe045d08425b525d04b979))
* **conform:** keep each lease and webhook subscription alive for the whole check, and remove duplicate conform checks ([#197](https://github.com/Hebilicious/acidcat/issues/197)) ([fc02fe3](https://github.com/Hebilicious/acidcat/commit/fc02fe31483b97e0d4b76972e6f57f786e3ee78c))
* **core-effect:** fail subscriptions as internal for a throwing provider or data with no payload schema, and audit the tests ([#200](https://github.com/Hebilicious/acidcat/issues/200)) ([82cee98](https://github.com/Hebilicious/acidcat/commit/82cee98c40c55e7d4817ba4a763eea431f901adb))

## [0.14.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.13.1...@acid-cat/core-effect@0.14.0) (2026-11-18)


### Features

* **catalog:** add the destructive and idempotent hints of a capability ([#183](https://github.com/Hebilicious/acidcat/issues/183)) ([0e21bea](https://github.com/Hebilicious/acidcat/commit/0e21bea609b3e3392a9bf8f89ce8cd2e17a4188a))
* **cli:** allow command aliases of two words ([#185](https://github.com/Hebilicious/acidcat/issues/185)) ([ae0ef97](https://github.com/Hebilicious/acidcat/commit/ae0ef978ccc54e1387d10de2ae1f2c6c3f501fe8))
* **cli:** let an alias be the default of a shared prefix ([#187](https://github.com/Hebilicious/acidcat/issues/187)) ([89c50a4](https://github.com/Hebilicious/acidcat/commit/89c50a480279ade527ce32e42b6ed5da0acbbee6))


### Bug Fixes

* **cli:** write the help of a command and the command list of a shared prefix ([#186](https://github.com/Hebilicious/acidcat/issues/186)) ([82773ae](https://github.com/Hebilicious/acidcat/commit/82773ae65ba798e807bcdfeafb882845743c8487))

## [0.13.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.13.0...@acid-cat/core-effect@0.13.1) (2026-11-17)


### Miscellaneous Chores

* **@acid-cat/core-effect:** Synchronize npm versions

## [0.13.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.12.1...@acid-cat/core-effect@0.13.0) (2026-11-17)


### Features

* **cli:** exit with 130 after a grace period when an interrupt cannot stop the run ([#168](https://github.com/Hebilicious/acidcat/issues/168)) ([74b2623](https://github.com/Hebilicious/acidcat/commit/74b26236afe2b1a68c779e9f2605c18397b16bf8))


### Bug Fixes

* **cli:** stop with the message and exit code 5 when the command line breaks a rule at start ([#166](https://github.com/Hebilicious/acidcat/issues/166)) ([e0c5173](https://github.com/Hebilicious/acidcat/commit/e0c5173870ef935b2ed3a0d34fed707915aec123))

## [0.12.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.12.0...@acid-cat/core-effect@0.12.1) (2026-11-17)


### Bug Fixes

* **cli:** ignore a first argument --, which package runners pass to the program ([#167](https://github.com/Hebilicious/acidcat/issues/167)) ([fdd3b9a](https://github.com/Hebilicious/acidcat/commit/fdd3b9a92b4c52fa5f2c239188797b160f5c533a))

## [0.12.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.11.2...@acid-cat/core-effect@0.12.0) (2026-11-17)


### ⚠ BREAKING CHANGES

* **cli:** add a human form of the output, off by default, with output flags and typed formatters in each core ([#159](https://github.com/Hebilicious/acidcat/issues/159))

### Features

* **cli:** add a human form of the output, off by default, with output flags and typed formatters in each core ([#159](https://github.com/Hebilicious/acidcat/issues/159)) ([c1794ec](https://github.com/Hebilicious/acidcat/commit/c1794ecc252aea5acdff269fa42a7f72375c34d1))
* **cli:** add aliases of events and a default alias ([#146](https://github.com/Hebilicious/acidcat/issues/146)) ([cf40029](https://github.com/Hebilicious/acidcat/commit/cf4002937a50c059d45411fa680be7005796198c))
* **cli:** add aliases to the CLI binding ([#145](https://github.com/Hebilicious/acidcat/issues/145)) ([63c3f87](https://github.com/Hebilicious/acidcat/commit/63c3f87033240833a43a3219d265333de74f8128))
* **model:** add a Quint model of the output rules of the CLI, with proofs and generated cases for each core ([#160](https://github.com/Hebilicious/acidcat/issues/160)) ([f1b3dfa](https://github.com/Hebilicious/acidcat/commit/f1b3dfacefb783f4567946646c11167325f1df75))


### Bug Fixes

* **core-effect:** write the help of a usage error to standard error ([#151](https://github.com/Hebilicious/acidcat/issues/151)) ([60a5225](https://github.com/Hebilicious/acidcat/commit/60a52256d897af0e12a639ff9cc175d316d2afd1))


### Code Refactoring

* **model:** generate the shared facts of the cores from one source ([#163](https://github.com/Hebilicious/acidcat/issues/163)) ([10c2a0d](https://github.com/Hebilicious/acidcat/commit/10c2a0d7eabb5180015ea95d4d0fa97214f7eaeb))

## [0.11.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.11.1...@acid-cat/core-effect@0.11.2) (2026-11-16)


### Code Refactoring

* **cores:** say in code what the deleted comments said ([#144](https://github.com/Hebilicious/acidcat/issues/144)) ([c590bed](https://github.com/Hebilicious/acidcat/commit/c590bedc37cf93ce593311655030c58bc1c5973a))

## [0.11.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.11.0...@acid-cat/core-effect@0.11.1) (2026-11-15)


### Bug Fixes

* **cores:** end watch with 130 and nothing on standard error when an interrupt comes before the subscription starts ([#137](https://github.com/Hebilicious/acidcat/issues/137)) ([99764b7](https://github.com/Hebilicious/acidcat/commit/99764b7ba5e805d91ee647dde78b7e7daaef2d28))

## [0.11.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.10.2...@acid-cat/core-effect@0.11.0) (2026-11-14)


### Features

* **core-rust:** add a Rust core that passes acid-cat conform ([#123](https://github.com/Hebilicious/acidcat/issues/123)) ([69f17a0](https://github.com/Hebilicious/acidcat/commit/69f17a072a999b5cfeac3c8eb9037ab62af6d94b))
* **cores:** give each capability its target, and let the context of a remote request refuse it ([#129](https://github.com/Hebilicious/acidcat/issues/129)) ([741daf1](https://github.com/Hebilicious/acidcat/commit/741daf181b2aed64667190bfd39cea2ae50c35c7))
* **cores:** let the command line call the HTTP binding of a server ([#125](https://github.com/Hebilicious/acidcat/issues/125)) ([37488ca](https://github.com/Hebilicious/acidcat/commit/37488ca54418957e98ced494fbcfff56f44ea9c8))


### Bug Fixes

* **cores:** count a webhook subscription that starts for the limit, and verify the URL as the client sent it ([#132](https://github.com/Hebilicious/acidcat/issues/132)) ([c5ad7a1](https://github.com/Hebilicious/acidcat/commit/c5ad7a1993f4fe7967e785955f1138019b81607d))

## [0.10.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.10.1...@acid-cat/core-effect@0.10.2) (2026-11-12)


### Performance Improvements

* **cores:** start the core-effect command line faster, and run the test suites in about one minute ([#121](https://github.com/Hebilicious/acidcat/issues/121)) ([0318ef7](https://github.com/Hebilicious/acidcat/commit/0318ef796d9f820e5d5bf8466a8efc68ea0ea8d3))

## [0.10.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.10.0...@acid-cat/core-effect@0.10.1) (2026-11-12)


### Bug Fixes

* **core-effect:** check maxAgeMs in the session, order call failures, check the HTTP base and CLI prefixes ([#114](https://github.com/Hebilicious/acidcat/issues/114)) ([439ac68](https://github.com/Hebilicious/acidcat/commit/439ac68b104dd33faa99b0ec059b8d0534bade83))

## [0.10.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.9.0...@acid-cat/core-effect@0.10.0) (2026-11-10)


### Features

* **cli:** test events with acid-cat conform, and follow aircon.status.changed from every API of the example ([#109](https://github.com/Hebilicious/acidcat/issues/109)) ([f6b4ca4](https://github.com/Hebilicious/acidcat/commit/f6b4ca4fa3869502d24f183628cc7e2ca6405f67))
* **core-effect:** serve events through the TypeScript, HTTP, CLI and MCP bindings ([#108](https://github.com/Hebilicious/acidcat/issues/108)) ([b485d08](https://github.com/Hebilicious/acidcat/commit/b485d08318c4123ec63520977654a55f4d1a6e5d))
* **mcp:** serve the initialize handshake of earlier revisions through @acid-cat/mcp-handshake ([#97](https://github.com/Hebilicious/acidcat/issues/97)) ([2db2231](https://github.com/Hebilicious/acidcat/commit/2db2231042a448b405d46bd5bc8c96172d6258fa))


### Bug Fixes

* **core-effect:** tell each change of the tools through stdio, update effect to 4.1.0, and make CI deterministic ([#92](https://github.com/Hebilicious/acidcat/issues/92)) ([df9e18b](https://github.com/Hebilicious/acidcat/commit/df9e18b9469b8e7f7cc1f620ca3ae4f3b8e6624f))

## [0.9.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.8.0...@acid-cat/core-effect@0.9.0) (2026-10-28)


### Features

* **mcp:** add a stdio transport to the MCP binding ([#82](https://github.com/Hebilicious/acidcat/issues/82)) ([a9f3043](https://github.com/Hebilicious/acidcat/commit/a9f3043a8b9888e50321bda8de4b44337a1a9098))

## [0.8.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.7.0...@acid-cat/core-effect@0.8.0) (2026-10-28)


### Features

* **cli:** take array inputs as repeated flags ([#81](https://github.com/Hebilicious/acidcat/issues/81)) ([f33b456](https://github.com/Hebilicious/acidcat/commit/f33b456ac7ee2bf83f2f8dda1446f370d12b653d))
* **cores:** serve web handlers on Node.js with no extra dependency ([#83](https://github.com/Hebilicious/acidcat/issues/83)) ([561eb59](https://github.com/Hebilicious/acidcat/commit/561eb590cc0824a0a64cca93b4cb7b3cfa1b5e6f))

## [0.7.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.6.1...@acid-cat/core-effect@0.7.0) (2026-10-27)


### Features

* **core-effect:** remove the WebMCP tools of a session without closing it ([#79](https://github.com/Hebilicious/acidcat/issues/79)) ([d9be71a](https://github.com/Hebilicious/acidcat/commit/d9be71aaa47af4632bef86950fdebfeee7ee3802))

## [0.6.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.6.0...@acid-cat/core-effect@0.6.1) (2026-10-27)


### Bug Fixes

* **cores:** declare the functions of a session as properties, so that code can pass them on alone ([#76](https://github.com/Hebilicious/acidcat/issues/76)) ([a9a7ddf](https://github.com/Hebilicious/acidcat/commit/a9a7ddfd179f949492ae88464c7e4c6e8e3f2e90))

## [0.6.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.5.0...@acid-cat/core-effect@0.6.0) (2026-10-26)


### Features

* **core-effect:** register the tools of a session on a WebMCP host from Handles.open ([#72](https://github.com/Hebilicious/acidcat/issues/72)) ([a15e3d3](https://github.com/Hebilicious/acidcat/commit/a15e3d328a3bcaf8e5455512ca9627a2712d41bb))

## [0.5.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.4.0...@acid-cat/core-effect@0.5.0) (2026-10-25)


### ⚠ BREAKING CHANGES

* **cores:** `@acid-cat/core-ts` removes `getHandle` and `Handles`. Use `session.handle(capability)`. `session.handles` is a `ReadonlyMap<string, Handle>`.
* **cores:** `@acid-cat/spec-ts` `fail` takes the whole failure: `fail({ _tag: "Offline" })` instead of `fail("Offline")`. The old signature accepted a type for the data that the call did not give.

### Features

* **cores:** call a capability with session.call and session.handle, and close a session with await using ([#70](https://github.com/Hebilicious/acidcat/issues/70)) ([0e1dbb5](https://github.com/Hebilicious/acidcat/commit/0e1dbb5c8c31c42d75969b3147ccbea04063d886))


### Code Refactoring

* **cores:** type capabilities, sessions and failures so that no code needs a type assertion ([#67](https://github.com/Hebilicious/acidcat/issues/67)) ([6841a29](https://github.com/Hebilicious/acidcat/commit/6841a29031894c8e7df29bcf47d670ac18046ba1))

## [0.4.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.3.1...@acid-cat/core-effect@0.4.0) (2026-10-16)


### ⚠ BREAKING CHANGES

* **core-effect:** read availability and state when they are needed ([#54](https://github.com/Hebilicious/acidcat/issues/54))
* **cli:** the conformance fixture has `fixture.hold`, `fixture.held` and `fixture.release` in place of `fixture.slow`. An implementation must serve them to pass `acid-cat conform`. `TestHost.call` takes an `id` in place of `cancelAfter`.

### Features

* **cli:** add the commands of the application to the command line ([#52](https://github.com/Hebilicious/acidcat/issues/52)) ([11981b9](https://github.com/Hebilicious/acidcat/commit/11981b97ec018ec1b61f8be8f0d787b71e2b0480))
* **core-effect:** read availability and state when they are needed ([#54](https://github.com/Hebilicious/acidcat/issues/54)) ([823a0ab](https://github.com/Hebilicious/acidcat/commit/823a0ab284106434de088fc5bffc52b38849d75c))
* **cores:** give handles the types of their capability ([#55](https://github.com/Hebilicious/acidcat/issues/55)) ([e7f5aa2](https://github.com/Hebilicious/acidcat/commit/e7f5aa2c1d05d71d629ebf647010e967f5846029))
* **cores:** keep the literal id of a capability, and infer its services from all its parts ([#59](https://github.com/Hebilicious/acidcat/issues/59)) ([23d82c4](https://github.com/Hebilicious/acidcat/commit/23d82c4893c9801a42719137176898f7ea0c763f))


### Bug Fixes

* **cli:** make conform wait for observable state, not for time, before it cancels a call ([#57](https://github.com/Hebilicious/acidcat/issues/57)) ([3bf6bee](https://github.com/Hebilicious/acidcat/commit/3bf6bee3d496a4f11279bcbdf2e48d410be9871c))
* **core-effect:** cancel the call when its request is aborted ([#51](https://github.com/Hebilicious/acidcat/issues/51)) ([9ed4686](https://github.com/Hebilicious/acidcat/commit/9ed4686379b6e804ca9923d63eb19f1c37efb09f))
* **cores:** write an input that is a union of objects as an object schema ([#58](https://github.com/Hebilicious/acidcat/issues/58)) ([ab58953](https://github.com/Hebilicious/acidcat/commit/ab58953d051936d7c687b3964c483db95b5a7388))


### Performance Improvements

* **cores:** open a session without writing JSON Schema ([#53](https://github.com/Hebilicious/acidcat/issues/53)) ([ff6a223](https://github.com/Hebilicious/acidcat/commit/ff6a223e2ae2e1d0869198192e28b95d6f65ea07))

## [0.3.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.3.0...@acid-cat/core-effect@0.3.1) (2026-10-15)


### Bug Fixes

* **core-effect:** write an empty Schema.Struct input as an object with no properties ([#30](https://github.com/Hebilicious/acidcat/issues/30)) ([f2f37c2](https://github.com/Hebilicious/acidcat/commit/f2f37c2187e09d876b74f004bb8e852e894ecab7))

## [0.3.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.2.0...@acid-cat/core-effect@0.3.0) (2026-10-14)


### Features

* **mcp:** give server instructions from the options, or else from the description of the catalog ([#26](https://github.com/Hebilicious/acidcat/issues/26)) ([cb91cfc](https://github.com/Hebilicious/acidcat/commit/cb91cfc6981bc316b89630a446bb604fe61a4051))


### Bug Fixes

* **cli:** write the flags of each command in the usage that list gives ([#27](https://github.com/Hebilicious/acidcat/issues/27)) ([a0777b9](https://github.com/Hebilicious/acidcat/commit/a0777b9d199a9b7fdd3fe45c947104bd2b0bee5d))

## [0.2.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/core-effect@0.1.0...@acid-cat/core-effect@0.2.0) (2026-10-14)


### Features

* **core-effect:** run a command that the application changed, and build web handler services for each request ([#14](https://github.com/Hebilicious/acidcat/issues/14)) ([17178c2](https://github.com/Hebilicious/acidcat/commit/17178c26ac8f800bafdb31b13a94de347224016b))


### Bug Fixes

* **core-effect:** bundle only the modules that a program imports ([#12](https://github.com/Hebilicious/acidcat/issues/12)) ([74ac622](https://github.com/Hebilicious/acidcat/commit/74ac622f3aa369d48a2acf4913867af6d29ff8b6))
* **core-effect:** keep the services of the application in the types of Cli.command and Cli.run ([#13](https://github.com/Hebilicious/acidcat/issues/13)) ([fb1b707](https://github.com/Hebilicious/acidcat/commit/fb1b707f5cbaa9ec064a34b06cb89f2fa1cc13f6))
