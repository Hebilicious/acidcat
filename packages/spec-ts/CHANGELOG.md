# Changelog

## [0.59.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.58.0...npm/v0.59.0) (2026-12-26)

## [0.58.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.57.2...npm/v0.58.0) (2026-12-24)

## [0.57.2](https://github.com/Hebilicious/acidcat/compare/npm/v0.57.1...npm/v0.57.2) (2026-12-23)

## [0.57.1](https://github.com/Hebilicious/acidcat/compare/npm/v0.57.0...npm/v0.57.1) (2026-12-22)

## [0.57.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.56.0...npm/v0.57.0) (2026-12-22)

## [0.56.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.55.0...npm/v0.56.0) (2026-12-22)

### Features

- specify options.cli.generic and implement it in the TypeScript cores ([#568](https://github.com/Hebilicious/acidcat/pull/568), [`e02232e`](https://github.com/Hebilicious/acidcat/commit/e02232e9bb1bec6eed4ce0ec1809f8882a9c44c9))
- name the generic commands callCapability, listCatalog and watchEvent ([#564](https://github.com/Hebilicious/acidcat/pull/564), [`dac55a0`](https://github.com/Hebilicious/acidcat/commit/dac55a054f1fb10601bed6c4cb0eb0e5e8089281))

## [0.55.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.54.0...npm/v0.55.0) (2026-12-21)

## [0.54.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.53.0...npm/v0.54.0) (2026-12-21)

### Features

- use provider-safe underscore MCP tool names with 64-char limit ([#559](https://github.com/Hebilicious/acidcat/pull/559), [`b55ffb9`](https://github.com/Hebilicious/acidcat/commit/b55ffb9fbac84245c7ca500ef68a98318e7ccc5b))

## [0.53.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.52.0...npm/v0.53.0) (2026-12-21)

### Features

- specify options.cli.flagSets and implement in TypeScript cores ([#547](https://github.com/Hebilicious/acidcat/pull/547), [`637d5b5`](https://github.com/Hebilicious/acidcat/commit/637d5b5a4b1eab7a39296c18335d78443eabd9cb))
- add flagCase, descriptive help, and shared failure formatters ([#546](https://github.com/Hebilicious/acidcat/pull/546), [`e185b11`](https://github.com/Hebilicious/acidcat/commit/e185b11fdc2bb71da3ea7d0b68960e9f20e7af51))

## [0.52.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.51.0...npm/v0.52.0) (2026-12-20)

## [0.51.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.50.0...@acid-cat/spec-ts@0.51.0) (2026-12-19)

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

## [0.50.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.49.0...@acid-cat/spec-ts@0.50.0) (2026-12-18)


### Features

* **capnp:** support single-port TLS 1.3 ALPN multiplexing across all cores ([#527](https://github.com/Hebilicious/acidcat/issues/527)) ([c2869e9](https://github.com/Hebilicious/acidcat/commit/c2869e9fe9a5e3159b5ff69bb259bbfb440071e1))

## [0.49.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.48.0...@acid-cat/spec-ts@0.49.0) (2026-12-18)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.48.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.47.0...@acid-cat/spec-ts@0.48.0) (2026-12-17)


### Features

* **capnp:** add connection-scoped streaming Zstandard and 128-event batch cap ([#517](https://github.com/Hebilicious/acidcat/issues/517)) ([82742de](https://github.com/Hebilicious/acidcat/commit/82742de7c9d51368d28e9784c579f553465347ea))
* **capnp:** encode compact Layer-2 typed occurrences across all cores ([#516](https://github.com/Hebilicious/acidcat/issues/516)) ([5b14b82](https://github.com/Hebilicious/acidcat/commit/5b14b8271fb97139a623bb008fe97ca73915d43c))

## [0.47.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.46.1...@acid-cat/spec-ts@0.47.0) (2026-12-17)


### Features

* **capnp:** add bounded Zstandard framing for TCP and Unix sockets ([#496](https://github.com/Hebilicious/acidcat/issues/496)) ([a18646b](https://github.com/Hebilicious/acidcat/commit/a18646b89dc34c922830e2f926d280d6e76c9b67))


### Performance Improvements

* **capnp:** predict repeated words before Zstandard compression ([#497](https://github.com/Hebilicious/acidcat/issues/497)) ([2e958a5](https://github.com/Hebilicious/acidcat/commit/2e958a59d9ff501503eb079eca5bf44f56d84365))

## [0.46.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.46.0...@acid-cat/spec-ts@0.46.1) (2026-12-12)


### Performance Improvements

* **capnp:** return typed outcomes directly and batch queued events ([#479](https://github.com/Hebilicious/acidcat/issues/479)) ([67d8b69](https://github.com/Hebilicious/acidcat/commit/67d8b69f39016b7c00d80632cde4e1d98318b941))

## [0.46.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.45.0...@acid-cat/spec-ts@0.46.0) (2026-12-12)


### ⚠ BREAKING CHANGES

* **surfaces:** let handlers return a negative verdict with a validated report ([#476](https://github.com/Hebilicious/acidcat/issues/476))

### Features

* **catalog:** restrict optional input fields by target ([#475](https://github.com/Hebilicious/acidcat/issues/475)) ([fe75f2d](https://github.com/Hebilicious/acidcat/commit/fe75f2db6e1a9541733252f18ecb90ad8f8496ae))
* **cli:** project named output views from validated results ([#483](https://github.com/Hebilicious/acidcat/issues/483)) ([7fe1496](https://github.com/Hebilicious/acidcat/commit/7fe149671760da4da358a9bf3a6a5df1931001cf))
* **surfaces:** let handlers return a negative verdict with a validated report ([#476](https://github.com/Hebilicious/acidcat/issues/476)) ([eb6b405](https://github.com/Hebilicious/acidcat/commit/eb6b40507e7b92ea093a55d00b55f24f037c16a2))

## [0.45.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.44.0...@acid-cat/spec-ts@0.45.0) (2026-12-12)


### Features

* **cores:** enforce catalog scopes and ordered guards on calls and subscriptions ([#464](https://github.com/Hebilicious/acidcat/issues/464)) ([ff2837b](https://github.com/Hebilicious/acidcat/commit/ff2837b5a5eabebc70bcda0346744803f4d31167))
* **cors:** support browser credentials and explicit response headers ([#467](https://github.com/Hebilicious/acidcat/issues/467)) ([3cc79d1](https://github.com/Hebilicious/acidcat/commit/3cc79d104eaa602c55302d3fc0173c40ed96342a))
* **mcp:** serve OAuth protected resource metadata and scope challenges ([#466](https://github.com/Hebilicious/acidcat/issues/466)) ([0c33d68](https://github.com/Hebilicious/acidcat/commit/0c33d68413ad94fee29c4b070be065b2cdd6ef4e))

## [0.44.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.43.0...@acid-cat/spec-ts@0.44.0) (2026-12-12)


### Features

* **cli:** accept a lone dash as a positional value ([#452](https://github.com/Hebilicious/acidcat/issues/452)) ([d4b45dc](https://github.com/Hebilicious/acidcat/commit/d4b45dc3a23df2b78095a00bdeb8b1b2fce637bc))
* **cli:** allow positional arguments on grouped aliases ([#451](https://github.com/Hebilicious/acidcat/issues/451)) ([1e47f9c](https://github.com/Hebilicious/acidcat/commit/1e47f9c9bbe3925e66eb04a03cc043a7a9d07458))

## [0.43.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.42.2...@acid-cat/spec-ts@0.43.0) (2026-12-12)


### Features

* **spec:** define Cap'n Proto surface, acidcat.capnp schema, and model facts ([#432](https://github.com/Hebilicious/acidcat/issues/432)) ([4038fac](https://github.com/Hebilicious/acidcat/commit/4038fac5cbdf646a07588d2d5e2e35c2e2a8c539))

## [0.42.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.42.1...@acid-cat/spec-ts@0.42.2) (2026-12-10)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.42.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.42.0...@acid-cat/spec-ts@0.42.1) (2026-12-10)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.42.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.41.0...@acid-cat/spec-ts@0.42.0) (2026-12-09)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.41.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.40.0...@acid-cat/spec-ts@0.41.0) (2026-12-09)


### Features

* **attachments:** specify streaming attachments, model facts, and shared helpers ([#404](https://github.com/Hebilicious/acidcat/issues/404)) ([a3e75b2](https://github.com/Hebilicious/acidcat/commit/a3e75b2a1557e7da32c238e8029f7e5a47b6bd04))
* **conform:** add attachment conformance checks, aircon examples, and documentation ([#406](https://github.com/Hebilicious/acidcat/issues/406)) ([50a85ef](https://github.com/Hebilicious/acidcat/commit/50a85efb51346b5abb267edb263f320c69997d07))

## [0.40.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.39.0...@acid-cat/spec-ts@0.40.0) (2026-12-09)


### Features

* **spec:** support per-capability auth and rate-limit call failures ([#401](https://github.com/Hebilicious/acidcat/issues/401)) ([7c115fe](https://github.com/Hebilicious/acidcat/commit/7c115fe26c53e6622fac2b991a9070e62d8e17c1))

## [0.39.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.38.0...@acid-cat/spec-ts@0.39.0) (2026-12-09)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.38.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.37.0...@acid-cat/spec-ts@0.38.0) (2026-12-09)


### Bug Fixes

* **cli:** auto-create generate output dirs, fix missing MCP uri error and trim deps ([#396](https://github.com/Hebilicious/acidcat/issues/396)) ([64b1e7b](https://github.com/Hebilicious/acidcat/commit/64b1e7b8552c00d6b2cde3fb798ea7a5d2056a57))

## [0.37.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.36.0...@acid-cat/spec-ts@0.37.0) (2026-12-09)


### Features

* **http:** specify capability availability and state stream with model facts ([#382](https://github.com/Hebilicious/acidcat/issues/382)) ([95110d3](https://github.com/Hebilicious/acidcat/commit/95110d3405d5d2f7f9f92e78872b8e2c8e752765))

## [0.36.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.35.0...@acid-cat/spec-ts@0.36.0) (2026-12-09)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.35.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.34.0...@acid-cat/spec-ts@0.35.0) (2026-12-08)


### Features

* **webmcp:** register bundled outputSchema for outcome envelopes ([#362](https://github.com/Hebilicious/acidcat/issues/362)) ([dce88d4](https://github.com/Hebilicious/acidcat/commit/dce88d4889aac36f46d041be884314e0fb2d6e28))

## [0.34.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.33.0...@acid-cat/spec-ts@0.34.0) (2026-12-08)


### Features

* **http:** expose public web handler primitives and CLI generate exports ([#376](https://github.com/Hebilicious/acidcat/issues/376)) ([ecb0132](https://github.com/Hebilicious/acidcat/commit/ecb01327707e6105316d4868a43572b6da3494bd))

## [0.33.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.32.0...@acid-cat/spec-ts@0.33.0) (2026-12-08)


### Features

* **surfaces:** handle CORS preflight and headers on HTTP and MCP ([#359](https://github.com/Hebilicious/acidcat/issues/359)) ([632b6e4](https://github.com/Hebilicious/acidcat/commit/632b6e49d9bf0b161cee0cec9e8148c7c40fc444))

## [0.32.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.31.2...@acid-cat/spec-ts@0.32.0) (2026-12-08)


### Features

* **filters:** support nullable scalar fields in where schemas and CLI ([#360](https://github.com/Hebilicious/acidcat/issues/360)) ([32f7df5](https://github.com/Hebilicious/acidcat/commit/32f7df50809a0d3955f9da9b8b0b816feebd40a8))

## [0.31.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.31.1...@acid-cat/spec-ts@0.31.2) (2026-12-08)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.31.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.31.0...@acid-cat/spec-ts@0.31.1) (2026-12-08)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.31.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.30.1...@acid-cat/spec-ts@0.31.0) (2026-12-08)


### Features

* **webmcp:** emit capability hint annotations on WebMCP tools ([#357](https://github.com/Hebilicious/acidcat/issues/357)) ([882db4b](https://github.com/Hebilicious/acidcat/commit/882db4bde76de8f5ec5dd864b2665d033ef650be))

## [0.30.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.30.0...@acid-cat/spec-ts@0.30.1) (2026-12-08)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.30.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.29.0...@acid-cat/spec-ts@0.30.0) (2026-12-08)


### Features

* **core-go:** add Go generator, aircon example, docs, site, and skill ([#339](https://github.com/Hebilicious/acidcat/issues/339)) ([40687ac](https://github.com/Hebilicious/acidcat/commit/40687ac52324f50a209b9fe94c9d37c4eb6234f7))

## [0.29.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.28.0...@acid-cat/spec-ts@0.29.0) (2026-12-08)


### ⚠ BREAKING CHANGES

* **cores:** the `skills` of an application take parsed skills, not files. Wrap the files with `skill(...)` in core-ts or `Skill.make(...)` in core-effect. `Mcp.readSkill` of core-effect is `Skill.read` of `@acid-cat/core-effect/Skill`.

### Features

* **cores:** keep yaml and Node.js dependencies out of the browser and edge entries ([#334](https://github.com/Hebilicious/acidcat/issues/334)) ([06010b8](https://github.com/Hebilicious/acidcat/commit/06010b8b57a8bf218098b4f4f17705f1c71fc0b1))

## [0.28.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.27.2...@acid-cat/spec-ts@0.28.0) (2026-12-08)


### Features

* **http:** specify WebSocket event subscriptions and shared protocol helpers ([#325](https://github.com/Hebilicious/acidcat/issues/325)) ([8b7b421](https://github.com/Hebilicious/acidcat/commit/8b7b421bd0a702a65a92319cebd4882f8f2d068c))

## [0.27.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.27.1...@acid-cat/spec-ts@0.27.2) (2026-12-05)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.27.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.27.0...@acid-cat/spec-ts@0.27.1) (2026-12-05)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.27.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.26.0...@acid-cat/spec-ts@0.27.0) (2026-12-05)


### Features

* **filters:** filter list fields of scalar or string-enum items with where ([#312](https://github.com/Hebilicious/acidcat/issues/312)) ([53f5f58](https://github.com/Hebilicious/acidcat/commit/53f5f581fa7929df3bade962e12b0e19d4ad1fc4))

## [0.26.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.25.0...@acid-cat/spec-ts@0.26.0) (2026-12-03)


### Features

* **cli:** filter a page output with --where on the fields of its items ([#309](https://github.com/Hebilicious/acidcat/issues/309)) ([713ad6f](https://github.com/Hebilicious/acidcat/commit/713ad6f29d83d6ff39b6e7bde33a422eb132b784))
* **cli:** print every item of a page output on the command line ([#308](https://github.com/Hebilicious/acidcat/issues/308)) ([52d7372](https://github.com/Hebilicious/acidcat/commit/52d7372c107a4b10a9caee4f0eaf93e4788b2d08))

## [0.25.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.24.0...@acid-cat/spec-ts@0.25.0) (2026-12-03)


### Features

* **mcp:** serve the skills of a target through the MCP Skills extension ([#305](https://github.com/Hebilicious/acidcat/issues/305)) ([9f6b949](https://github.com/Hebilicious/acidcat/commit/9f6b94979bef7aa70ab16f3a22223b6b7f489771))

## [0.24.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.23.0...@acid-cat/spec-ts@0.24.0) (2026-12-02)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.23.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.22.0...@acid-cat/spec-ts@0.23.0) (2026-12-02)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.22.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.21.0...@acid-cat/spec-ts@0.22.0) (2026-12-02)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.21.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.20.0...@acid-cat/spec-ts@0.21.0) (2026-12-02)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.20.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.19.0...@acid-cat/spec-ts@0.20.0) (2026-12-02)


### ⚠ BREAKING CHANGES

* **cli:** make the three cores agree on --help after --, an event outside the target and --cursor as a flag value ([#272](https://github.com/Hebilicious/acidcat/issues/272))
* **cli:** read the value - of a document or of JSON text from standard input ([#271](https://github.com/Hebilicious/acidcat/issues/271))
* **cli:** write the value of a document output as it is ([#270](https://github.com/Hebilicious/acidcat/issues/270))
* **cores:** share run-time code of the TypeScript cores in a bundled private package ([#266](https://github.com/Hebilicious/acidcat/issues/266))
* **cli:** write nothing for a capability that has no output schema ([#259](https://github.com/Hebilicious/acidcat/issues/259))

### Features

* **cli:** let an alias take positional arguments that the catalog declares ([#269](https://github.com/Hebilicious/acidcat/issues/269)) ([f4e7d36](https://github.com/Hebilicious/acidcat/commit/f4e7d3661e3ebe3a362c5644b0fa61ce11353f54))
* **cli:** read the value - of a document or of JSON text from standard input ([#271](https://github.com/Hebilicious/acidcat/issues/271)) ([590176e](https://github.com/Hebilicious/acidcat/commit/590176e7058b8b0a1d73ba6b59b7c8ddb430e37f))
* **cli:** write nothing for a capability that has no output schema ([#259](https://github.com/Hebilicious/acidcat/issues/259)) ([097c98d](https://github.com/Hebilicious/acidcat/commit/097c98d63f82079abca3840fbd78a38007ee44be))
* **cli:** write the value of a document output as it is ([#270](https://github.com/Hebilicious/acidcat/issues/270)) ([b230e65](https://github.com/Hebilicious/acidcat/commit/b230e65ac218f78bc71c3eb38de8036fd6765731))
* **core:** end a call with a call failure, and forward a declaration to a provider ([#257](https://github.com/Hebilicious/acidcat/issues/257)) ([b713938](https://github.com/Hebilicious/acidcat/commit/b713938eeea5bef10a7d2ef856d768796f6cbcf3))
* **core:** write back the schema that a declaration carries ([#251](https://github.com/Hebilicious/acidcat/issues/251)) ([098a1a5](https://github.com/Hebilicious/acidcat/commit/098a1a5c6f6a866b101d356c9b81614aa75a8fae))


### Bug Fixes

* **cli:** make the three cores agree on --help after --, an event outside the target and --cursor as a flag value ([#272](https://github.com/Hebilicious/acidcat/issues/272)) ([cf4f69e](https://github.com/Hebilicious/acidcat/commit/cf4f69ef0856b3889c4a7afe5de20df33707b83a))


### Code Refactoring

* **cores:** share run-time code of the TypeScript cores in a bundled private package ([#266](https://github.com/Hebilicious/acidcat/issues/266)) ([5e2d0d9](https://github.com/Hebilicious/acidcat/commit/5e2d0d9c6d24fb4e45e9cb15ebed7e5165b4c31f))

## [0.19.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.18.0...@acid-cat/spec-ts@0.19.0) (2026-11-25)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.18.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.17.0...@acid-cat/spec-ts@0.18.0) (2026-11-24)


### ⚠ BREAKING CHANGES

* **spec:** rename binding to surface, and give each target its catalog in place of a view ([#215](https://github.com/Hebilicious/acidcat/issues/215))

### Features

* **spec:** rename binding to surface, and give each target its catalog in place of a view ([#215](https://github.com/Hebilicious/acidcat/issues/215)) ([052ceab](https://github.com/Hebilicious/acidcat/commit/052ceab833bcdad8fb764e25b187e68e6b776087))

## [0.17.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.16.0...@acid-cat/spec-ts@0.17.0) (2026-11-23)


### Features

* **mcp:** check the Mcp-Method, Mcp-Name and Mcp-Param headers against the body ([#206](https://github.com/Hebilicious/acidcat/issues/206)) ([8067e0e](https://github.com/Hebilicious/acidcat/commit/8067e0ec328a1271afa5091b56f90cbf4b3142c9))
* **mcp:** negotiate the heartbeat interval of events/stream ([#205](https://github.com/Hebilicious/acidcat/issues/205)) ([73fcdd0](https://github.com/Hebilicious/acidcat/commit/73fcdd043badc06aedbfec0f67aead146ff8828a))
* **mcp:** serve an MCP Server Card, and sign webhook requests with Ed25519 keys ([#208](https://github.com/Hebilicious/acidcat/issues/208)) ([9fc1e51](https://github.com/Hebilicious/acidcat/commit/9fc1e511119fb9fd7a826072366372b19eaf20cd))

## [0.16.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.15.0...@acid-cat/spec-ts@0.16.0) (2026-11-19)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.15.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.14.0...@acid-cat/spec-ts@0.15.0) (2026-11-18)


### ⚠ BREAKING CHANGES

* **conform:** keep each lease and webhook subscription alive for the whole check, and remove duplicate conform checks ([#197](https://github.com/Hebilicious/acidcat/issues/197))

### Bug Fixes

* **conform:** keep each lease and webhook subscription alive for the whole check, and remove duplicate conform checks ([#197](https://github.com/Hebilicious/acidcat/issues/197)) ([fc02fe3](https://github.com/Hebilicious/acidcat/commit/fc02fe31483b97e0d4b76972e6f57f786e3ee78c))

## [0.14.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.13.1...@acid-cat/spec-ts@0.14.0) (2026-11-18)


### Features

* **catalog:** add the destructive and idempotent hints of a capability ([#183](https://github.com/Hebilicious/acidcat/issues/183)) ([0e21bea](https://github.com/Hebilicious/acidcat/commit/0e21bea609b3e3392a9bf8f89ce8cd2e17a4188a))
* **cli:** allow command aliases of two words ([#185](https://github.com/Hebilicious/acidcat/issues/185)) ([ae0ef97](https://github.com/Hebilicious/acidcat/commit/ae0ef978ccc54e1387d10de2ae1f2c6c3f501fe8))
* **cli:** let an alias be the default of a shared prefix ([#187](https://github.com/Hebilicious/acidcat/issues/187)) ([89c50a4](https://github.com/Hebilicious/acidcat/commit/89c50a480279ade527ce32e42b6ed5da0acbbee6))


### Bug Fixes

* **cli:** write the help of a command and the command list of a shared prefix ([#186](https://github.com/Hebilicious/acidcat/issues/186)) ([82773ae](https://github.com/Hebilicious/acidcat/commit/82773ae65ba798e807bcdfeafb882845743c8487))

## [0.13.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.13.0...@acid-cat/spec-ts@0.13.1) (2026-11-17)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.13.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.12.1...@acid-cat/spec-ts@0.13.0) (2026-11-17)


### Features

* **cli:** exit with 130 after a grace period when an interrupt cannot stop the run ([#168](https://github.com/Hebilicious/acidcat/issues/168)) ([74b2623](https://github.com/Hebilicious/acidcat/commit/74b26236afe2b1a68c779e9f2605c18397b16bf8))

## [0.12.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.12.0...@acid-cat/spec-ts@0.12.1) (2026-11-17)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.12.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.11.2...@acid-cat/spec-ts@0.12.0) (2026-11-17)


### Features

* **cli:** add aliases of events and a default alias ([#146](https://github.com/Hebilicious/acidcat/issues/146)) ([cf40029](https://github.com/Hebilicious/acidcat/commit/cf4002937a50c059d45411fa680be7005796198c))
* **cli:** add aliases to the CLI binding ([#145](https://github.com/Hebilicious/acidcat/issues/145)) ([63c3f87](https://github.com/Hebilicious/acidcat/commit/63c3f87033240833a43a3219d265333de74f8128))


### Code Refactoring

* **model:** generate the shared facts of the cores from one source ([#163](https://github.com/Hebilicious/acidcat/issues/163)) ([10c2a0d](https://github.com/Hebilicious/acidcat/commit/10c2a0d7eabb5180015ea95d4d0fa97214f7eaeb))

## [0.11.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.11.1...@acid-cat/spec-ts@0.11.2) (2026-11-16)


### Code Refactoring

* **cores:** say in code what the deleted comments said ([#144](https://github.com/Hebilicious/acidcat/issues/144)) ([c590bed](https://github.com/Hebilicious/acidcat/commit/c590bedc37cf93ce593311655030c58bc1c5973a))

## [0.11.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.11.0...@acid-cat/spec-ts@0.11.1) (2026-11-15)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.11.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.10.2...@acid-cat/spec-ts@0.11.0) (2026-11-14)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.10.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.10.1...@acid-cat/spec-ts@0.10.2) (2026-11-12)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.10.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.10.0...@acid-cat/spec-ts@0.10.1) (2026-11-12)


### Bug Fixes

* **cli:** reject inherited names, sort integer-like keys by code point, and resolve a $ref with other keys ([#115](https://github.com/Hebilicious/acidcat/issues/115)) ([c690f83](https://github.com/Hebilicious/acidcat/commit/c690f8357cd4d47f32baa4d9aa02281f06a8339e))

## [0.10.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.9.0...@acid-cat/spec-ts@0.10.0) (2026-11-10)


### Features

* **spec:** add events, subscriptions and occurrences, with catalog support in every library ([#106](https://github.com/Hebilicious/acidcat/issues/106)) ([3391fb3](https://github.com/Hebilicious/acidcat/commit/3391fb3ef683c4cb0cc5a252fe4bd4c70eee25bf))

## [0.9.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.8.0...@acid-cat/spec-ts@0.9.0) (2026-10-28)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.8.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.7.0...@acid-cat/spec-ts@0.8.0) (2026-10-28)


### Features

* **cli:** take array inputs as repeated flags ([#81](https://github.com/Hebilicious/acidcat/issues/81)) ([f33b456](https://github.com/Hebilicious/acidcat/commit/f33b456ac7ee2bf83f2f8dda1446f370d12b653d))

## [0.7.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.6.1...@acid-cat/spec-ts@0.7.0) (2026-10-27)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.6.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.6.0...@acid-cat/spec-ts@0.6.1) (2026-10-27)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.6.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.5.0...@acid-cat/spec-ts@0.6.0) (2026-10-26)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.5.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.4.0...@acid-cat/spec-ts@0.5.0) (2026-10-25)


### ⚠ BREAKING CHANGES

* **cores:** `@acid-cat/spec-ts` `fail` takes the whole failure: `fail({ _tag: "Offline" })` instead of `fail("Offline")`. The old signature accepted a type for the data that the call did not give.

### Code Refactoring

* **cores:** type capabilities, sessions and failures so that no code needs a type assertion ([#67](https://github.com/Hebilicious/acidcat/issues/67)) ([6841a29](https://github.com/Hebilicious/acidcat/commit/6841a29031894c8e7df29bcf47d670ac18046ba1))

## [0.4.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.3.1...@acid-cat/spec-ts@0.4.0) (2026-10-16)


### Bug Fixes

* **cores:** write an input that is a union of objects as an object schema ([#58](https://github.com/Hebilicious/acidcat/issues/58)) ([ab58953](https://github.com/Hebilicious/acidcat/commit/ab58953d051936d7c687b3964c483db95b5a7388))

## [0.3.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.3.0...@acid-cat/spec-ts@0.3.1) (2026-10-15)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions

## [0.3.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.2.0...@acid-cat/spec-ts@0.3.0) (2026-10-14)


### Bug Fixes

* **cli:** write the flags of each command in the usage that list gives ([#27](https://github.com/Hebilicious/acidcat/issues/27)) ([a0777b9](https://github.com/Hebilicious/acidcat/commit/a0777b9d199a9b7fdd3fe45c947104bd2b0bee5d))

## [0.2.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/spec-ts@0.1.0...@acid-cat/spec-ts@0.2.0) (2026-10-14)


### Miscellaneous Chores

* **@acid-cat/spec-ts:** Synchronize npm versions
