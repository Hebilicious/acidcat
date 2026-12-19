# Changelog

## [0.37.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.35.0...crates-core/v0.37.0) (2026-12-19)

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

- support binary Cap'n Proto HTTP payloads ([#539](https://github.com/Hebilicious/acidcat/pull/539), [`915c22f`](https://github.com/Hebilicious/acidcat/commit/915c22f964fca906a3af24e846e9753ebb926d7b))

  ## Summary

  Layer 3 of the HTTP binary Cap'n Proto stack:

  - Added `--messages-only` bindings parsing, `has_rpc` guard, and
  single-message HTTP Cap'n Proto codec enforcing `CapnpLimits` in
  `packages/core-rust/src/capnp/bindings.rs`.
  - Added RFC 9110 `Accept` negotiation, bounded binary reading, and
  binary `application/capnp` support on `HttpSurface` and `HttpClient`
  (under the `capnp` feature), cleanly rejecting `application/capnp` with
  `415`/`406` even with `--no-default-features` (tested in
  `tests/portable.rs`).
  - Wired `--bindings`, `--capnp-max-bytes`, `--capnp-traversal-words`,
  and `http-capnp-probe` into `examples/fixture`.

  ## Verification

  - `moon run core-rust:wasm` (PASS, including `wasm32-unknown-unknown`
  and `portable_http_surface_rejects_capnp_media_type_without_bindings`)
  - `cargo test --manifest-path packages/core-rust/Cargo.toml --locked
  --lib` (50/50 PASS)
  - `moon run lint` (PASS)

  Refs: ACID-258

## [0.36.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.35.0...crates-core/v0.36.0) (2026-12-19)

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

- support binary Cap'n Proto HTTP payloads ([#539](https://github.com/Hebilicious/acidcat/pull/539), [`915c22f`](https://github.com/Hebilicious/acidcat/commit/915c22f964fca906a3af24e846e9753ebb926d7b))

  ## Summary

  Layer 3 of the HTTP binary Cap'n Proto stack:

  - Added `--messages-only` bindings parsing, `has_rpc` guard, and
  single-message HTTP Cap'n Proto codec enforcing `CapnpLimits` in
  `packages/core-rust/src/capnp/bindings.rs`.
  - Added RFC 9110 `Accept` negotiation, bounded binary reading, and
  binary `application/capnp` support on `HttpSurface` and `HttpClient`
  (under the `capnp` feature), cleanly rejecting `application/capnp` with
  `415`/`406` even with `--no-default-features` (tested in
  `tests/portable.rs`).
  - Wired `--bindings`, `--capnp-max-bytes`, `--capnp-traversal-words`,
  and `http-capnp-probe` into `examples/fixture`.

  ## Verification

  - `moon run core-rust:wasm` (PASS, including `wasm32-unknown-unknown`
  and `portable_http_surface_rejects_capnp_media_type_without_bindings`)
  - `cargo test --manifest-path packages/core-rust/Cargo.toml --locked
  --lib` (50/50 PASS)
  - `moon run lint` (PASS)

  Refs: ACID-258

## [0.35.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.34.0...crates-core/v0.35.0) (2026-12-18)


### Features

* **capnp:** support single-port TLS 1.3 ALPN multiplexing across all cores ([#527](https://github.com/Hebilicious/acidcat/issues/527)) ([c2869e9](https://github.com/Hebilicious/acidcat/commit/c2869e9fe9a5e3159b5ff69bb259bbfb440071e1))

## [0.34.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.33.0...crates-core/v0.34.0) (2026-12-18)


### Features

* **cli:** add Cap'n Proto conform parity checks and TLA+ traces ([#523](https://github.com/Hebilicious/acidcat/issues/523)) ([4850323](https://github.com/Hebilicious/acidcat/commit/4850323f8e0c0594db21846340616130cd87fd26))

## [0.33.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.32.0...crates-core/v0.33.0) (2026-12-17)


### Features

* **capnp:** add connection-scoped streaming Zstandard and 128-event batch cap ([#517](https://github.com/Hebilicious/acidcat/issues/517)) ([82742de](https://github.com/Hebilicious/acidcat/commit/82742de7c9d51368d28e9784c579f553465347ea))
* **capnp:** encode compact Layer-2 typed occurrences across all cores ([#516](https://github.com/Hebilicious/acidcat/issues/516)) ([5b14b82](https://github.com/Hebilicious/acidcat/commit/5b14b8271fb97139a623bb008fe97ca73915d43c))

## [0.32.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.31.1...crates-core/v0.32.0) (2026-12-17)


### Features

* **capnp:** add bounded Zstandard framing for TCP and Unix sockets ([#496](https://github.com/Hebilicious/acidcat/issues/496)) ([a18646b](https://github.com/Hebilicious/acidcat/commit/a18646b89dc34c922830e2f926d280d6e76c9b67))
* **capnp:** serve generated calls and events through Gate ([#490](https://github.com/Hebilicious/acidcat/issues/490)) ([76cba71](https://github.com/Hebilicious/acidcat/commit/76cba71831987ad1666fa5e6c99e01afacadf846))


### Performance Improvements

* **capnp:** predict repeated words before Zstandard compression ([#497](https://github.com/Hebilicious/acidcat/issues/497)) ([2e958a5](https://github.com/Hebilicious/acidcat/commit/2e958a59d9ff501503eb079eca5bf44f56d84365))
* **go:** validate and encode nested Cap'n Proto records directly ([#491](https://github.com/Hebilicious/acidcat/issues/491)) ([6b88b77](https://github.com/Hebilicious/acidcat/commit/6b88b77e8915ca53af7e5cd00c35a639b9eef880))

## [0.31.1](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.31.0...crates-core/v0.31.1) (2026-12-12)


### Performance Improvements

* **capnp:** return typed outcomes directly and batch queued events ([#479](https://github.com/Hebilicious/acidcat/issues/479)) ([67d8b69](https://github.com/Hebilicious/acidcat/commit/67d8b69f39016b7c00d80632cde4e1d98318b941))

## [0.31.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.30.0...crates-core/v0.31.0) (2026-12-12)


### ⚠ BREAKING CHANGES

* **surfaces:** let handlers return a negative verdict with a validated report ([#476](https://github.com/Hebilicious/acidcat/issues/476))

### Features

* **catalog:** restrict optional input fields by target ([#475](https://github.com/Hebilicious/acidcat/issues/475)) ([fe75f2d](https://github.com/Hebilicious/acidcat/commit/fe75f2db6e1a9541733252f18ecb90ad8f8496ae))
* **cli:** project named output views from validated results ([#483](https://github.com/Hebilicious/acidcat/issues/483)) ([7fe1496](https://github.com/Hebilicious/acidcat/commit/7fe149671760da4da358a9bf3a6a5df1931001cf))
* **surfaces:** let handlers return a negative verdict with a validated report ([#476](https://github.com/Hebilicious/acidcat/issues/476)) ([eb6b405](https://github.com/Hebilicious/acidcat/commit/eb6b40507e7b92ea093a55d00b55f24f037c16a2))

## [0.30.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.29.0...crates-core/v0.30.0) (2026-12-12)


### Features

* **cores:** derive MCP principals and attachment owners from request context ([#456](https://github.com/Hebilicious/acidcat/issues/456)) ([d530584](https://github.com/Hebilicious/acidcat/commit/d530584467764bd019344ce4cefeace6d896c527))
* **cores:** enforce catalog scopes and ordered guards on calls and subscriptions ([#464](https://github.com/Hebilicious/acidcat/issues/464)) ([ff2837b](https://github.com/Hebilicious/acidcat/commit/ff2837b5a5eabebc70bcda0346744803f4d31167))
* **cors:** support browser credentials and explicit response headers ([#467](https://github.com/Hebilicious/acidcat/issues/467)) ([3cc79d1](https://github.com/Hebilicious/acidcat/commit/3cc79d104eaa602c55302d3fc0173c40ed96342a))
* **http:** let clients refresh credentials and retry a capability once ([#468](https://github.com/Hebilicious/acidcat/issues/468)) ([e943cc3](https://github.com/Hebilicious/acidcat/commit/e943cc37b39c4471a6173b24ebac9b957711653a))
* **mcp:** serve OAuth protected resource metadata and scope challenges ([#466](https://github.com/Hebilicious/acidcat/issues/466)) ([0c33d68](https://github.com/Hebilicious/acidcat/commit/0c33d68413ad94fee29c4b070be065b2cdd6ef4e))

## [0.29.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.28.0...crates-core/v0.29.0) (2026-12-12)


### Features

* **cli:** accept a lone dash as a positional value ([#452](https://github.com/Hebilicious/acidcat/issues/452)) ([d4b45dc](https://github.com/Hebilicious/acidcat/commit/d4b45dc3a23df2b78095a00bdeb8b1b2fce637bc))
* **cli:** allow positional arguments on grouped aliases ([#451](https://github.com/Hebilicious/acidcat/issues/451)) ([1e47f9c](https://github.com/Hebilicious/acidcat/commit/1e47f9c9bbe3925e66eb04a03cc043a7a9d07458))

## [0.28.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.27.0...crates-core/v0.28.0) (2026-12-12)


### Features

* **aircon:** serve Cap'n Proto alongside HTTP with --capnp ([#447](https://github.com/Hebilicious/acidcat/issues/447)) ([ea7bdff](https://github.com/Hebilicious/acidcat/commit/ea7bdff821c6b4ae1879bff1ac42b2149653e338))
* **capnp:** add conformance suite, interop matrix, examples, docs, and benchmarks ([#435](https://github.com/Hebilicious/acidcat/issues/435)) ([d14476c](https://github.com/Hebilicious/acidcat/commit/d14476c5492177c25211a63f0d804f8f2ffc85aa))
* **capnp:** add opt-in packed stream and WebSocket framing across all cores ([#444](https://github.com/Hebilicious/acidcat/issues/444)) ([acb90bd](https://github.com/Hebilicious/acidcat/commit/acb90bda7ce8214f5c1a296db0c3a6cc14ebdd09))
* **capnp:** generate typed RPC codec bindings for all four cores ([#448](https://github.com/Hebilicious/acidcat/issues/448)) ([3a7aeb7](https://github.com/Hebilicious/acidcat/commit/3a7aeb7ade6434670a40fc009a7aba991f4d66b3))
* **capnp:** make Cap'n Proto an optional subpath and Cargo feature ([#443](https://github.com/Hebilicious/acidcat/issues/443)) ([28b4b79](https://github.com/Hebilicious/acidcat/commit/28b4b7973a7dc8b3784e9b1a944b4e7659e45745))
* **cores:** implement Cap'n Proto surface across core-ts, core-effect, core-go, and core-rust ([#434](https://github.com/Hebilicious/acidcat/issues/434)) ([976dacb](https://github.com/Hebilicious/acidcat/commit/976dacbd044b7739b9f3364d60c0fbd75ddf3337))
* **spec:** define Cap'n Proto surface, acidcat.capnp schema, and model facts ([#432](https://github.com/Hebilicious/acidcat/issues/432)) ([4038fac](https://github.com/Hebilicious/acidcat/commit/4038fac5cbdf646a07588d2d5e2e35c2e2a8c539))


### Code Refactoring

* **capnp-ts:** extract private Level 1 Cap'n Proto RPC runtime ([#441](https://github.com/Hebilicious/acidcat/issues/441)) ([d8b806a](https://github.com/Hebilicious/acidcat/commit/d8b806ae1c8de8aac871a58701a326cc69da9fa1))

## [0.27.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.26.0...crates-core/v0.27.0) (2026-12-09)


### Features

* **conform:** check joint session traces against the lifecycle model ([#398](https://github.com/Hebilicious/acidcat/issues/398)) ([e6c9bd9](https://github.com/Hebilicious/acidcat/commit/e6c9bd99b3c47dc69da2d041ab4810bc8e8c2f36))
* **conform:** check language surfaces through a JSON-lines adapter ([#387](https://github.com/Hebilicious/acidcat/issues/387)) ([21a841e](https://github.com/Hebilicious/acidcat/commit/21a841ed5ca8900b7880ca3aa75959291bf8f38d))
* **conform:** check missing spec MUSTs across all surfaces and cores ([#373](https://github.com/Hebilicious/acidcat/issues/373)) ([b9e6d2e](https://github.com/Hebilicious/acidcat/commit/b9e6d2efc2e34788107b52f441e744bf073930a3))


### Code Refactoring

* **conform:** split contributor multi-core harness into private core-suite ([#411](https://github.com/Hebilicious/acidcat/issues/411)) ([a9ec7ed](https://github.com/Hebilicious/acidcat/commit/a9ec7edd716983f168d5edae788aa05ed184d037))
* **explore:** deduplicate core-rust fixture and simplify explorer ([#414](https://github.com/Hebilicious/acidcat/issues/414)) ([d311f81](https://github.com/Hebilicious/acidcat/commit/d311f8131e505452e1200f947d7bdc0ff409fa1c))

## [0.26.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.25.0...crates-core/v0.26.0) (2026-12-09)


### Features

* **attachments:** specify streaming attachments, model facts, and shared helpers ([#404](https://github.com/Hebilicious/acidcat/issues/404)) ([a3e75b2](https://github.com/Hebilicious/acidcat/commit/a3e75b2a1557e7da32c238e8029f7e5a47b6bd04))
* **conform:** add attachment conformance checks, aircon examples, and documentation ([#406](https://github.com/Hebilicious/acidcat/issues/406)) ([50a85ef](https://github.com/Hebilicious/acidcat/commit/50a85efb51346b5abb267edb263f320c69997d07))
* **cores:** implement streaming attachments across all four cores ([#405](https://github.com/Hebilicious/acidcat/issues/405)) ([36edede](https://github.com/Hebilicious/acidcat/commit/36ededea607fcfe3e8dedc9faefe627c9fe4e711))

## [0.25.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.24.0...crates-core/v0.25.0) (2026-12-09)


### Features

* **http:** add server response header hooks and dynamic HTTP client header hooks ([#397](https://github.com/Hebilicious/acidcat/issues/397)) ([15b1b1a](https://github.com/Hebilicious/acidcat/commit/15b1b1a33d05365bcd75315274289b68a3f1ab65))
* **spec:** support per-capability auth and rate-limit call failures ([#401](https://github.com/Hebilicious/acidcat/issues/401)) ([7c115fe](https://github.com/Hebilicious/acidcat/commit/7c115fe26c53e6622fac2b991a9070e62d8e17c1))

## [0.24.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.23.0...crates-core/v0.24.0) (2026-12-09)


### Features

* **cores:** support TLS 1.3 and custom listeners on native remote servers ([#399](https://github.com/Hebilicious/acidcat/issues/399)) ([3af90af](https://github.com/Hebilicious/acidcat/commit/3af90af622f3ab55545b9b6f80b90167ce4e3eb0))


### Bug Fixes

* **cores:** validate MCP skill files per served target instead of App.Build ([#392](https://github.com/Hebilicious/acidcat/issues/392)) ([f2c588e](https://github.com/Hebilicious/acidcat/commit/f2c588ef057faa0ee3534a447aef83a84bb149ee))

## [0.23.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.22.0...crates-core/v0.23.0) (2026-12-09)


### Features

* **cli:** add target-scoped generate, trimmed $defs and zero-YAML skills ([#394](https://github.com/Hebilicious/acidcat/issues/394)) ([434ad5b](https://github.com/Hebilicious/acidcat/commit/434ad5b5f5b9a27f7e5a627b2c4500bbe01d7834))


### Bug Fixes

* **cli:** auto-create generate output dirs, fix missing MCP uri error and trim deps ([#396](https://github.com/Hebilicious/acidcat/issues/396)) ([64b1e7b](https://github.com/Hebilicious/acidcat/commit/64b1e7b8552c00d6b2cde3fb798ea7a5d2056a57))

## [0.22.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.21.0...crates-core/v0.22.0) (2026-12-09)


### Features

* **conform:** test HTTP availability, state stream, and forwarded WebMCP ([#384](https://github.com/Hebilicious/acidcat/issues/384)) ([c18412b](https://github.com/Hebilicious/acidcat/commit/c18412bd072e149b9b2d31b25fe0978f90c32574))
* **cores:** stream HTTP availability and capability state ([#383](https://github.com/Hebilicious/acidcat/issues/383)) ([5e61371](https://github.com/Hebilicious/acidcat/commit/5e61371f7836dcfb0d17af3f9288988a316c18ba))
* **http:** specify capability availability and state stream with model facts ([#382](https://github.com/Hebilicious/acidcat/issues/382)) ([95110d3](https://github.com/Hebilicious/acidcat/commit/95110d3405d5d2f7f9f92e78872b8e2c8e752765))

## [0.21.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.20.0...crates-core/v0.21.0) (2026-12-08)


### Features

* **surfaces:** handle CORS preflight and headers on HTTP and MCP ([#359](https://github.com/Hebilicious/acidcat/issues/359)) ([632b6e4](https://github.com/Hebilicious/acidcat/commit/632b6e49d9bf0b161cee0cec9e8148c7c40fc444))

## [0.20.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.19.1...crates-core/v0.20.0) (2026-12-08)


### Features

* **filters:** support nullable scalar fields in where schemas and CLI ([#360](https://github.com/Hebilicious/acidcat/issues/360)) ([32f7df5](https://github.com/Hebilicious/acidcat/commit/32f7df50809a0d3955f9da9b8b0b816feebd40a8))

## [0.19.1](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.19.0...crates-core/v0.19.1) (2026-12-08)


### Bug Fixes

* **cli:** validate failure schemas with or without _tag across all cores ([#358](https://github.com/Hebilicious/acidcat/issues/358)) ([d8e3996](https://github.com/Hebilicious/acidcat/commit/d8e3996424e4aa9369e59ed3ae50f79e84309c4f))

## [0.19.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.18.0...crates-core/v0.19.0) (2026-12-08)


### Features

* **core-rust:** feature-gate native transports for wasm32-unknown-unknown ([#350](https://github.com/Hebilicious/acidcat/issues/350)) ([02c88ea](https://github.com/Hebilicious/acidcat/commit/02c88ea2941f61ef5b76ee79608eb6ea505bc16f))

## [0.18.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.17.1...crates-core/v0.18.0) (2026-12-08)


### Features

* **cores:** implement HTTP WebSocket event subscriptions ([#326](https://github.com/Hebilicious/acidcat/issues/326)) ([9376224](https://github.com/Hebilicious/acidcat/commit/937622425f8afa99f6508a5a90748d820d9bd267))
* **http:** add WebSocket conformance checks, examples, and documentation ([#327](https://github.com/Hebilicious/acidcat/issues/327)) ([d2a0a81](https://github.com/Hebilicious/acidcat/commit/d2a0a811bdec6c84850d251600a9c9eb86f2c0a8))
* **http:** specify WebSocket event subscriptions and shared protocol helpers ([#325](https://github.com/Hebilicious/acidcat/issues/325)) ([8b7b421](https://github.com/Hebilicious/acidcat/commit/8b7b421bd0a702a65a92319cebd4882f8f2d068c))

## [0.17.1](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.17.0...crates-core/v0.17.1) (2026-12-05)


### Bug Fixes

* **core-rust:** accept a whole number such as 2.0 for an integer ([#314](https://github.com/Hebilicious/acidcat/issues/314)) ([94063dd](https://github.com/Hebilicious/acidcat/commit/94063dd6d24a73be1c304fddda85e2b988b72656))

## [0.17.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.16.0...crates-core/v0.17.0) (2026-12-05)


### Features

* **filters:** filter list fields of scalar or string-enum items with where ([#312](https://github.com/Hebilicious/acidcat/issues/312)) ([53f5f58](https://github.com/Hebilicious/acidcat/commit/53f5f581fa7929df3bade962e12b0e19d4ad1fc4))

## [0.16.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.15.0...crates-core/v0.16.0) (2026-12-03)


### Features

* **cli:** filter a page output with --where on the fields of its items ([#309](https://github.com/Hebilicious/acidcat/issues/309)) ([713ad6f](https://github.com/Hebilicious/acidcat/commit/713ad6f29d83d6ff39b6e7bde33a422eb132b784))
* **cli:** print every item of a page output on the command line ([#308](https://github.com/Hebilicious/acidcat/issues/308)) ([52d7372](https://github.com/Hebilicious/acidcat/commit/52d7372c107a4b10a9caee4f0eaf93e4788b2d08))

## [0.15.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.14.0...crates-core/v0.15.0) (2026-12-03)


### Features

* **mcp:** serve the skills of a target through the MCP Skills extension ([#305](https://github.com/Hebilicious/acidcat/issues/305)) ([9f6b949](https://github.com/Hebilicious/acidcat/commit/9f6b94979bef7aa70ab16f3a22223b6b7f489771))

## [0.14.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.13.0...crates-core/v0.14.0) (2026-12-02)


### Features

* **examples:** forward the aircon command line through a lazy provider ([#291](https://github.com/Hebilicious/acidcat/issues/291)) ([4686108](https://github.com/Hebilicious/acidcat/commit/46861084e58a9005018772f120e77ddbb535dd3e))

## [0.13.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.12.0...crates-core/v0.13.0) (2026-12-02)


### Features

* **core:** let a lazy provider shape the connection failure for each call ([#292](https://github.com/Hebilicious/acidcat/issues/292)) ([dda8bf2](https://github.com/Hebilicious/acidcat/commit/dda8bf23f0b2f4ceb934ad77b5b0e1de207e88cb))

## [0.12.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.11.0...crates-core/v0.12.0) (2026-12-02)


### Features

* **core:** serve the tools as text only with the option textOnly ([#281](https://github.com/Hebilicious/acidcat/issues/281)) ([3235bf0](https://github.com/Hebilicious/acidcat/commit/3235bf0737b95d1693da00bc04ed464f756ed282))

## [0.11.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.10.0...crates-core/v0.11.0) (2026-12-02)


### Features

* **core:** add a lazy provider that connects on its first call ([#282](https://github.com/Hebilicious/acidcat/issues/282)) ([f7d21d2](https://github.com/Hebilicious/acidcat/commit/f7d21d2c4f3cc38dcae0a20e583545e87f6061fe))

## [0.10.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.9.1...crates-core/v0.10.0) (2026-12-02)


### ⚠ BREAKING CHANGES

* **cli:** make the three cores agree on --help after --, an event outside the target and --cursor as a flag value ([#272](https://github.com/Hebilicious/acidcat/issues/272))
* **cli:** read the value - of a document or of JSON text from standard input ([#271](https://github.com/Hebilicious/acidcat/issues/271))
* **cli:** write the value of a document output as it is ([#270](https://github.com/Hebilicious/acidcat/issues/270))
* **core:** remove the commands of the application and the option remote of the command line ([#260](https://github.com/Hebilicious/acidcat/issues/260))
* **cli:** write nothing for a capability that has no output schema ([#259](https://github.com/Hebilicious/acidcat/issues/259))

### Features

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
* **core-rust:** try each address of a host name ([#263](https://github.com/Hebilicious/acidcat/issues/263)) ([1ce81ea](https://github.com/Hebilicious/acidcat/commit/1ce81eab5fc4c3a129a5ae3fb8af43f07e44fdb3))
* **core:** end the open subscriptions of a server that closes ([#261](https://github.com/Hebilicious/acidcat/issues/261)) ([fb189f6](https://github.com/Hebilicious/acidcat/commit/fb189f690b2a2a847be12d4e0248ef4b4053267f))

## [0.9.1](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.9.0...crates-core/v0.9.1) (2026-11-26)


### Bug Fixes

* **core-rust:** close() of remote::serve finishes each accepted request ([#241](https://github.com/Hebilicious/acidcat/issues/241)) ([a21250f](https://github.com/Hebilicious/acidcat/commit/a21250faf0bd28558183cb603d5609b380b383cc))
* **core-rust:** give SIGINT back to the host after run_cli_process ([#242](https://github.com/Hebilicious/acidcat/issues/242)) ([e0e4ad5](https://github.com/Hebilicious/acidcat/commit/e0e4ad532400ba2db4d0d8c3b96a247f08cbb8f6))

## [0.9.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.8.0...crates-core/v0.9.0) (2026-11-25)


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

## [0.8.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.7.0...crates-core/v0.8.0) (2026-11-24)


### ⚠ BREAKING CHANGES

* **spec:** rename binding to surface, and give each target its catalog in place of a view ([#215](https://github.com/Hebilicious/acidcat/issues/215))

### Features

* **spec:** rename binding to surface, and give each target its catalog in place of a view ([#215](https://github.com/Hebilicious/acidcat/issues/215)) ([052ceab](https://github.com/Hebilicious/acidcat/commit/052ceab833bcdad8fb764e25b187e68e6b776087))


### Bug Fixes

* **spec:** add the programmatic binding, map it to TypeScript and Rust, and fix the gaps it found in the cores ([752c2a6](https://github.com/Hebilicious/acidcat/commit/752c2a6b2783fb21105675142effb5a96edb8b3a))

## [0.7.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.6.0...crates-core/v0.7.0) (2026-11-23)


### Features

* **mcp:** check the Mcp-Method, Mcp-Name and Mcp-Param headers against the body ([#206](https://github.com/Hebilicious/acidcat/issues/206)) ([8067e0e](https://github.com/Hebilicious/acidcat/commit/8067e0ec328a1271afa5091b56f90cbf4b3142c9))
* **mcp:** negotiate the heartbeat interval of events/stream ([#205](https://github.com/Hebilicious/acidcat/issues/205)) ([73fcdd0](https://github.com/Hebilicious/acidcat/commit/73fcdd043badc06aedbfec0f67aead146ff8828a))
* **mcp:** serve an MCP Server Card, and sign webhook requests with Ed25519 keys ([#208](https://github.com/Hebilicious/acidcat/issues/208)) ([9fc1e51](https://github.com/Hebilicious/acidcat/commit/9fc1e511119fb9fd7a826072366372b19eaf20cd))

## [0.6.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.5.0...crates-core/v0.6.0) (2026-11-19)


### Features

* **cli:** write JSON output on one line when standard output is not a terminal ([#203](https://github.com/Hebilicious/acidcat/issues/203)) ([6ea22b2](https://github.com/Hebilicious/acidcat/commit/6ea22b2d17cdc15ed238cce7b1a7659ecaa250fc)), closes [#202](https://github.com/Hebilicious/acidcat/issues/202)

## [0.5.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.4.0...crates-core/v0.5.0) (2026-11-18)


### ⚠ BREAKING CHANGES

* **conform:** keep each lease and webhook subscription alive for the whole check, and remove duplicate conform checks ([#197](https://github.com/Hebilicious/acidcat/issues/197))

### Bug Fixes

* **catalog:** write integers above 2^53 as JSON.stringify writes them ([d1dea9d](https://github.com/Hebilicious/acidcat/commit/d1dea9de906ea20f485b1f7c94f00195f9171db0))
* **cli:** start the independent processes of the conformance checks of the command line at the same time ([#192](https://github.com/Hebilicious/acidcat/issues/192)) ([ad1503c](https://github.com/Hebilicious/acidcat/commit/ad1503cc15ee4e5068fe045d08425b525d04b979))
* **conform:** keep each lease and webhook subscription alive for the whole check, and remove duplicate conform checks ([#197](https://github.com/Hebilicious/acidcat/issues/197)) ([fc02fe3](https://github.com/Hebilicious/acidcat/commit/fc02fe31483b97e0d4b76972e6f57f786e3ee78c))

## [0.4.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.3.1...crates-core/v0.4.0) (2026-11-18)


### Features

* **catalog:** add the destructive and idempotent hints of a capability ([#183](https://github.com/Hebilicious/acidcat/issues/183)) ([0e21bea](https://github.com/Hebilicious/acidcat/commit/0e21bea609b3e3392a9bf8f89ce8cd2e17a4188a))
* **cli:** allow command aliases of two words ([#185](https://github.com/Hebilicious/acidcat/issues/185)) ([ae0ef97](https://github.com/Hebilicious/acidcat/commit/ae0ef978ccc54e1387d10de2ae1f2c6c3f501fe8))
* **cli:** let an alias be the default of a shared prefix ([#187](https://github.com/Hebilicious/acidcat/issues/187)) ([89c50a4](https://github.com/Hebilicious/acidcat/commit/89c50a480279ade527ce32e42b6ed5da0acbbee6))


### Bug Fixes

* **cli:** write the help of a command and the command list of a shared prefix ([#186](https://github.com/Hebilicious/acidcat/issues/186)) ([82773ae](https://github.com/Hebilicious/acidcat/commit/82773ae65ba798e807bcdfeafb882845743c8487))

## [0.3.1](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.3.0...crates-core/v0.3.1) (2026-11-17)


### Bug Fixes

* **core-rust:** cancel the token of a call when the call is cancelled, also while its work blocks a thread ([#180](https://github.com/Hebilicious/acidcat/issues/180)) ([c0ccc24](https://github.com/Hebilicious/acidcat/commit/c0ccc248ce26a769657059fe0beef99dd53e7203))

## [0.3.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.2.1...crates-core/v0.3.0) (2026-11-17)


### Features

* **cli:** exit with 130 after a grace period when an interrupt cannot stop the run ([#168](https://github.com/Hebilicious/acidcat/issues/168)) ([74b2623](https://github.com/Hebilicious/acidcat/commit/74b26236afe2b1a68c779e9f2605c18397b16bf8))


### Bug Fixes

* **cli:** stop with the message and exit code 5 when the command line breaks a rule at start ([#166](https://github.com/Hebilicious/acidcat/issues/166)) ([e0c5173](https://github.com/Hebilicious/acidcat/commit/e0c5173870ef935b2ed3a0d34fed707915aec123))

## [0.2.1](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.2.0...crates-core/v0.2.1) (2026-11-17)


### Bug Fixes

* **cli:** ignore a first argument --, which package runners pass to the program ([#167](https://github.com/Hebilicious/acidcat/issues/167)) ([fdd3b9a](https://github.com/Hebilicious/acidcat/commit/fdd3b9a92b4c52fa5f2c239188797b160f5c533a))

## [0.2.0](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.1.2...crates-core/v0.2.0) (2026-11-17)


### ⚠ BREAKING CHANGES

* **cli:** add a human form of the output, off by default, with output flags and typed formatters in each core ([#159](https://github.com/Hebilicious/acidcat/issues/159))

### Features

* **cli:** add a human form of the output, off by default, with output flags and typed formatters in each core ([#159](https://github.com/Hebilicious/acidcat/issues/159)) ([c1794ec](https://github.com/Hebilicious/acidcat/commit/c1794ecc252aea5acdff269fa42a7f72375c34d1))
* **cli:** add aliases of events and a default alias ([#146](https://github.com/Hebilicious/acidcat/issues/146)) ([cf40029](https://github.com/Hebilicious/acidcat/commit/cf4002937a50c059d45411fa680be7005796198c))
* **cli:** add aliases to the CLI binding ([#145](https://github.com/Hebilicious/acidcat/issues/145)) ([63c3f87](https://github.com/Hebilicious/acidcat/commit/63c3f87033240833a43a3219d265333de74f8128))
* **cli:** give check and conform a JSON output for scripts and agents ([#154](https://github.com/Hebilicious/acidcat/issues/154)) ([29cf5ab](https://github.com/Hebilicious/acidcat/commit/29cf5abd70b4cc0c54e7a42696abd66f0f12e990))
* **model:** add a Quint model of the output rules of the CLI, with proofs and generated cases for each core ([#160](https://github.com/Hebilicious/acidcat/issues/160)) ([f1b3dfa](https://github.com/Hebilicious/acidcat/commit/f1b3dfacefb783f4567946646c11167325f1df75))


### Code Refactoring

* **model:** generate the shared facts of the cores from one source ([#163](https://github.com/Hebilicious/acidcat/issues/163)) ([10c2a0d](https://github.com/Hebilicious/acidcat/commit/10c2a0d7eabb5180015ea95d4d0fa97214f7eaeb))

## [0.1.2](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.1.1...crates-core/v0.1.2) (2026-11-16)


### Code Refactoring

* **cores:** say in code what the deleted comments said ([#144](https://github.com/Hebilicious/acidcat/issues/144)) ([c590bed](https://github.com/Hebilicious/acidcat/commit/c590bedc37cf93ce593311655030c58bc1c5973a))

## [0.1.1](https://github.com/Hebilicious/acidcat/compare/crates-core/v0.1.0...crates-core/v0.1.1) (2026-11-15)


### Bug Fixes

* **cores:** end watch with 130 and nothing on standard error when an interrupt comes before the subscription starts ([#137](https://github.com/Hebilicious/acidcat/issues/137)) ([99764b7](https://github.com/Hebilicious/acidcat/commit/99764b7ba5e805d91ee647dde78b7e7daaef2d28))

## 0.1.0 (2026-11-14)


### Features

* **core-rust:** add a Rust core that passes acid-cat conform ([#123](https://github.com/Hebilicious/acidcat/issues/123)) ([69f17a0](https://github.com/Hebilicious/acidcat/commit/69f17a072a999b5cfeac3c8eb9037ab62af6d94b))
* **cores:** give each capability its target, and let the context of a remote request refuse it ([#129](https://github.com/Hebilicious/acidcat/issues/129)) ([741daf1](https://github.com/Hebilicious/acidcat/commit/741daf181b2aed64667190bfd39cea2ae50c35c7))
* **cores:** let the command line call the HTTP binding of a server ([#125](https://github.com/Hebilicious/acidcat/issues/125)) ([37488ca](https://github.com/Hebilicious/acidcat/commit/37488ca54418957e98ced494fbcfff56f44ea9c8))


### Bug Fixes

* **cores:** count a webhook subscription that starts for the limit, and verify the URL as the client sent it ([#132](https://github.com/Hebilicious/acidcat/issues/132)) ([c5ad7a1](https://github.com/Hebilicious/acidcat/commit/c5ad7a1993f4fe7967e785955f1138019b81607d))
