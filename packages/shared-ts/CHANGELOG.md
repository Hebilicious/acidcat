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
- build acid-cat CLI with @acid-cat/core-effect and its own catalog ([#552](https://github.com/Hebilicious/acidcat/pull/552), [`0407f04`](https://github.com/Hebilicious/acidcat/commit/0407f04a3ce19aa522e834051da47bc0d1130078))

### Fixes

- meta-validate catalog schemas, preserve typed structs, and fix cli-output parsing ([#545](https://github.com/Hebilicious/acidcat/pull/545), [`5dbf4a4`](https://github.com/Hebilicious/acidcat/commit/5dbf4a40dc1c54ca7674ac99cd6526c97437ae4b))

## [0.52.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.51.0...npm/v0.52.0) (2026-12-20)

## [0.51.0](https://github.com/Hebilicious/acidcat/compare/npm/v0.50.0...@acid-cat/shared-ts@0.51.0) (2026-12-19)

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

### Fixes

- preserve pipelined batch order across async beforeAck ([#530](https://github.com/Hebilicious/acidcat/pull/530), [`203a31a`](https://github.com/Hebilicious/acidcat/commit/203a31aa0e3ea81bc429a5b05a27c46f0204414e))

  ## Summary
  - Push all decoded occurrences of an `EventSink.occurrences` batch
  synchronously into `CapnpClient`'s subscription queue before awaiting
  `hooks.beforeAck`, so pipelined batches and trailing `EventSink.end`
  calls cannot interleave or overtake remaining items in an earlier batch.
  - Size the Go test fixture watcher channel to
  `facts.CapnpEventBufferLimitDefault` (256) instead of 64 so the
  160-signal batch burst in `conform/capnp.ts` cannot drop signals under
  CPU contention.
  - Add a deterministic regression test in
  `packages/shared-ts/test/capnp-occurrence.test.ts` covering pipelined
  multi-item batches plus trailing `end` across a pending `beforeAck` hook
  (reproduced `['0', '2']` on parent `d93eee6a`, passes `['0', '1', '2',
  '3']` on head).

  ## Verification
  - `moon run shared-ts:test core-suite:capnp-interop lint typecheck`:
  PASS (30/30 `shared-ts`, 4-core `capnp-interop`, 0 Oxlint diagnostics on
  552 files)
  - `go test -race ./cmd/fixture ./capnpapi`: PASS
  - Independent Codex review (`gpt-6.3-astra`): PASS+NOTES (resolved minor
  fixture duplication in `capnp-occurrence.test.ts`)

  Refs: ACID-251

## [0.50.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.49.0...@acid-cat/shared-ts@0.50.0) (2026-12-18)


### Features

* **capnp:** support single-port TLS 1.3 ALPN multiplexing across all cores ([#527](https://github.com/Hebilicious/acidcat/issues/527)) ([c2869e9](https://github.com/Hebilicious/acidcat/commit/c2869e9fe9a5e3159b5ff69bb259bbfb440071e1))

## [0.49.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.48.0...@acid-cat/shared-ts@0.49.0) (2026-12-18)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.48.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.47.0...@acid-cat/shared-ts@0.48.0) (2026-12-17)


### Features

* **capnp:** add connection-scoped streaming Zstandard and 128-event batch cap ([#517](https://github.com/Hebilicious/acidcat/issues/517)) ([82742de](https://github.com/Hebilicious/acidcat/commit/82742de7c9d51368d28e9784c579f553465347ea))
* **capnp:** encode compact Layer-2 typed occurrences across all cores ([#516](https://github.com/Hebilicious/acidcat/issues/516)) ([5b14b82](https://github.com/Hebilicious/acidcat/commit/5b14b8271fb97139a623bb008fe97ca73915d43c))

## [0.47.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.46.1...@acid-cat/shared-ts@0.47.0) (2026-12-17)


### Features

* **capnp:** add bounded Zstandard framing for TCP and Unix sockets ([#496](https://github.com/Hebilicious/acidcat/issues/496)) ([a18646b](https://github.com/Hebilicious/acidcat/commit/a18646b89dc34c922830e2f926d280d6e76c9b67))
* **capnp:** serve generated calls and events through Gate ([#490](https://github.com/Hebilicious/acidcat/issues/490)) ([76cba71](https://github.com/Hebilicious/acidcat/commit/76cba71831987ad1666fa5e6c99e01afacadf846))


### Performance Improvements

* **capnp:** predict repeated words before Zstandard compression ([#497](https://github.com/Hebilicious/acidcat/issues/497)) ([2e958a5](https://github.com/Hebilicious/acidcat/commit/2e958a59d9ff501503eb079eca5bf44f56d84365))
* **go:** validate and encode nested Cap'n Proto records directly ([#491](https://github.com/Hebilicious/acidcat/issues/491)) ([6b88b77](https://github.com/Hebilicious/acidcat/commit/6b88b77e8915ca53af7e5cd00c35a639b9eef880))

## [0.46.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.46.0...@acid-cat/shared-ts@0.46.1) (2026-12-12)


### Performance Improvements

* **capnp:** return typed outcomes directly and batch queued events ([#479](https://github.com/Hebilicious/acidcat/issues/479)) ([67d8b69](https://github.com/Hebilicious/acidcat/commit/67d8b69f39016b7c00d80632cde4e1d98318b941))

## [0.46.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.45.0...@acid-cat/shared-ts@0.46.0) (2026-12-12)


### ⚠ BREAKING CHANGES

* **surfaces:** let handlers return a negative verdict with a validated report ([#476](https://github.com/Hebilicious/acidcat/issues/476))

### Features

* **catalog:** restrict optional input fields by target ([#475](https://github.com/Hebilicious/acidcat/issues/475)) ([fe75f2d](https://github.com/Hebilicious/acidcat/commit/fe75f2db6e1a9541733252f18ecb90ad8f8496ae))
* **cli:** project named output views from validated results ([#483](https://github.com/Hebilicious/acidcat/issues/483)) ([7fe1496](https://github.com/Hebilicious/acidcat/commit/7fe149671760da4da358a9bf3a6a5df1931001cf))
* **surfaces:** let handlers return a negative verdict with a validated report ([#476](https://github.com/Hebilicious/acidcat/issues/476)) ([eb6b405](https://github.com/Hebilicious/acidcat/commit/eb6b40507e7b92ea093a55d00b55f24f037c16a2))

## [0.45.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.44.0...@acid-cat/shared-ts@0.45.0) (2026-12-12)


### Features

* **cores:** enforce catalog scopes and ordered guards on calls and subscriptions ([#464](https://github.com/Hebilicious/acidcat/issues/464)) ([ff2837b](https://github.com/Hebilicious/acidcat/commit/ff2837b5a5eabebc70bcda0346744803f4d31167))
* **cors:** support browser credentials and explicit response headers ([#467](https://github.com/Hebilicious/acidcat/issues/467)) ([3cc79d1](https://github.com/Hebilicious/acidcat/commit/3cc79d104eaa602c55302d3fc0173c40ed96342a))
* **mcp:** serve OAuth protected resource metadata and scope challenges ([#466](https://github.com/Hebilicious/acidcat/issues/466)) ([0c33d68](https://github.com/Hebilicious/acidcat/commit/0c33d68413ad94fee29c4b070be065b2cdd6ef4e))


### Performance Improvements

* **cores:** defer session handles and dispatch generated filters by field ([#482](https://github.com/Hebilicious/acidcat/issues/482)) ([9b43cd8](https://github.com/Hebilicious/acidcat/commit/9b43cd8c137a5f66b44696e83aed9fb42b0a0762))

## [0.44.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.43.0...@acid-cat/shared-ts@0.44.0) (2026-12-12)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.43.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.42.2...@acid-cat/shared-ts@0.43.0) (2026-12-12)


### Features

* **capnp:** add opt-in packed stream and WebSocket framing across all cores ([#444](https://github.com/Hebilicious/acidcat/issues/444)) ([acb90bd](https://github.com/Hebilicious/acidcat/commit/acb90bda7ce8214f5c1a296db0c3a6cc14ebdd09))
* **capnp:** generate typed RPC codec bindings for all four cores ([#448](https://github.com/Hebilicious/acidcat/issues/448)) ([3a7aeb7](https://github.com/Hebilicious/acidcat/commit/3a7aeb7ade6434670a40fc009a7aba991f4d66b3))
* **cores:** implement Cap'n Proto surface across core-ts, core-effect, core-go, and core-rust ([#434](https://github.com/Hebilicious/acidcat/issues/434)) ([976dacb](https://github.com/Hebilicious/acidcat/commit/976dacbd044b7739b9f3364d60c0fbd75ddf3337))


### Code Refactoring

* **capnp-ts:** extract private Level 1 Cap'n Proto RPC runtime ([#441](https://github.com/Hebilicious/acidcat/issues/441)) ([d8b806a](https://github.com/Hebilicious/acidcat/commit/d8b806ae1c8de8aac871a58701a326cc69da9fa1))

## [0.42.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.42.1...@acid-cat/shared-ts@0.42.2) (2026-12-10)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.42.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.42.0...@acid-cat/shared-ts@0.42.1) (2026-12-10)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.42.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.41.0...@acid-cat/shared-ts@0.42.0) (2026-12-09)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.41.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.40.0...@acid-cat/shared-ts@0.41.0) (2026-12-09)


### Features

* **attachments:** specify streaming attachments, model facts, and shared helpers ([#404](https://github.com/Hebilicious/acidcat/issues/404)) ([a3e75b2](https://github.com/Hebilicious/acidcat/commit/a3e75b2a1557e7da32c238e8029f7e5a47b6bd04))
* **cores:** implement streaming attachments across all four cores ([#405](https://github.com/Hebilicious/acidcat/issues/405)) ([36edede](https://github.com/Hebilicious/acidcat/commit/36ededea607fcfe3e8dedc9faefe627c9fe4e711))

## [0.40.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.39.0...@acid-cat/shared-ts@0.40.0) (2026-12-09)


### Features

* **http:** add server response header hooks and dynamic HTTP client header hooks ([#397](https://github.com/Hebilicious/acidcat/issues/397)) ([15b1b1a](https://github.com/Hebilicious/acidcat/commit/15b1b1a33d05365bcd75315274289b68a3f1ab65))
* **spec:** support per-capability auth and rate-limit call failures ([#401](https://github.com/Hebilicious/acidcat/issues/401)) ([7c115fe](https://github.com/Hebilicious/acidcat/commit/7c115fe26c53e6622fac2b991a9070e62d8e17c1))

## [0.39.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.38.0...@acid-cat/shared-ts@0.39.0) (2026-12-09)


### Features

* **cores:** support TLS 1.3 and custom listeners on native remote servers ([#399](https://github.com/Hebilicious/acidcat/issues/399)) ([3af90af](https://github.com/Hebilicious/acidcat/commit/3af90af622f3ab55545b9b6f80b90167ce4e3eb0))

## [0.38.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.37.0...@acid-cat/shared-ts@0.38.0) (2026-12-09)


### Features

* **cli:** add target-scoped generate, trimmed $defs and zero-YAML skills ([#394](https://github.com/Hebilicious/acidcat/issues/394)) ([434ad5b](https://github.com/Hebilicious/acidcat/commit/434ad5b5f5b9a27f7e5a627b2c4500bbe01d7834))


### Bug Fixes

* **cli:** auto-create generate output dirs, fix missing MCP uri error and trim deps ([#396](https://github.com/Hebilicious/acidcat/issues/396)) ([64b1e7b](https://github.com/Hebilicious/acidcat/commit/64b1e7b8552c00d6b2cde3fb798ea7a5d2056a57))

## [0.37.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.36.0...@acid-cat/shared-ts@0.37.0) (2026-12-09)


### Features

* **http:** specify capability availability and state stream with model facts ([#382](https://github.com/Hebilicious/acidcat/issues/382)) ([95110d3](https://github.com/Hebilicious/acidcat/commit/95110d3405d5d2f7f9f92e78872b8e2c8e752765))

## [0.36.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.35.0...@acid-cat/shared-ts@0.36.0) (2026-12-09)


### Features

* **cores:** support typed calls, handles and events on forwarded declarations ([#378](https://github.com/Hebilicious/acidcat/issues/378)) ([d58921f](https://github.com/Hebilicious/acidcat/commit/d58921febbf10315713aef4d42be4db25cbf5cd8))

## [0.35.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.34.0...@acid-cat/shared-ts@0.35.0) (2026-12-08)


### Features

* **webmcp:** register bundled outputSchema for outcome envelopes ([#362](https://github.com/Hebilicious/acidcat/issues/362)) ([dce88d4](https://github.com/Hebilicious/acidcat/commit/dce88d4889aac36f46d041be884314e0fb2d6e28))


### Bug Fixes

* **webmcp:** resolve call failures as JSON outcomes ([#361](https://github.com/Hebilicious/acidcat/issues/361)) ([f5c0262](https://github.com/Hebilicious/acidcat/commit/f5c0262ba8357ce30d164086bb8698f862165db9))

## [0.34.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.33.0...@acid-cat/shared-ts@0.34.0) (2026-12-08)


### Features

* **http:** expose public web handler primitives and CLI generate exports ([#376](https://github.com/Hebilicious/acidcat/issues/376)) ([ecb0132](https://github.com/Hebilicious/acidcat/commit/ecb01327707e6105316d4868a43572b6da3494bd))

## [0.33.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.32.0...@acid-cat/shared-ts@0.33.0) (2026-12-08)


### Features

* **surfaces:** handle CORS preflight and headers on HTTP and MCP ([#359](https://github.com/Hebilicious/acidcat/issues/359)) ([632b6e4](https://github.com/Hebilicious/acidcat/commit/632b6e49d9bf0b161cee0cec9e8148c7c40fc444))

## [0.32.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.31.2...@acid-cat/shared-ts@0.32.0) (2026-12-08)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.31.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.31.1...@acid-cat/shared-ts@0.31.2) (2026-12-08)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.31.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.31.0...@acid-cat/shared-ts@0.31.1) (2026-12-08)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.31.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.30.1...@acid-cat/shared-ts@0.31.0) (2026-12-08)


### Features

* **webmcp:** emit capability hint annotations on WebMCP tools ([#357](https://github.com/Hebilicious/acidcat/issues/357)) ([882db4b](https://github.com/Hebilicious/acidcat/commit/882db4bde76de8f5ec5dd864b2665d033ef650be))

## [0.30.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.30.0...@acid-cat/shared-ts@0.30.1) (2026-12-08)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.30.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.29.0...@acid-cat/shared-ts@0.30.0) (2026-12-08)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.29.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.28.0...@acid-cat/shared-ts@0.29.0) (2026-12-08)


### ⚠ BREAKING CHANGES

* **cores:** the `skills` of an application take parsed skills, not files. Wrap the files with `skill(...)` in core-ts or `Skill.make(...)` in core-effect. `Mcp.readSkill` of core-effect is `Skill.read` of `@acid-cat/core-effect/Skill`.

### Features

* **cores:** keep yaml and Node.js dependencies out of the browser and edge entries ([#334](https://github.com/Hebilicious/acidcat/issues/334)) ([06010b8](https://github.com/Hebilicious/acidcat/commit/06010b8b57a8bf218098b4f4f17705f1c71fc0b1))

## [0.28.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.27.2...@acid-cat/shared-ts@0.28.0) (2026-12-08)


### Features

* **cores:** implement HTTP WebSocket event subscriptions ([#326](https://github.com/Hebilicious/acidcat/issues/326)) ([9376224](https://github.com/Hebilicious/acidcat/commit/937622425f8afa99f6508a5a90748d820d9bd267))
* **http:** specify WebSocket event subscriptions and shared protocol helpers ([#325](https://github.com/Hebilicious/acidcat/issues/325)) ([8b7b421](https://github.com/Hebilicious/acidcat/commit/8b7b421bd0a702a65a92319cebd4882f8f2d068c))

## [0.27.2](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.27.1...@acid-cat/shared-ts@0.27.2) (2026-12-05)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.27.1](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.27.0...@acid-cat/shared-ts@0.27.1) (2026-12-05)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.27.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.26.0...@acid-cat/shared-ts@0.27.0) (2026-12-05)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.26.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.25.0...@acid-cat/shared-ts@0.26.0) (2026-12-03)


### Features

* **cli:** print every item of a page output on the command line ([#308](https://github.com/Hebilicious/acidcat/issues/308)) ([52d7372](https://github.com/Hebilicious/acidcat/commit/52d7372c107a4b10a9caee4f0eaf93e4788b2d08))

## [0.25.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.24.0...@acid-cat/shared-ts@0.25.0) (2026-12-03)


### Features

* **mcp:** serve the skills of a target through the MCP Skills extension ([#305](https://github.com/Hebilicious/acidcat/issues/305)) ([9f6b949](https://github.com/Hebilicious/acidcat/commit/9f6b94979bef7aa70ab16f3a22223b6b7f489771))

## [0.24.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.23.0...@acid-cat/shared-ts@0.24.0) (2026-12-02)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.23.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.22.0...@acid-cat/shared-ts@0.23.0) (2026-12-02)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.22.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.21.0...@acid-cat/shared-ts@0.22.0) (2026-12-02)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.21.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.20.0...@acid-cat/shared-ts@0.21.0) (2026-12-02)


### Miscellaneous Chores

* **@acid-cat/shared-ts:** Synchronize npm versions

## [0.20.0](https://github.com/Hebilicious/acidcat/compare/@acid-cat/shared-ts@0.19.0...@acid-cat/shared-ts@0.20.0) (2026-12-02)


### ⚠ BREAKING CHANGES

* **cli:** read the value - of a document or of JSON text from standard input ([#271](https://github.com/Hebilicious/acidcat/issues/271))
* **cli:** write the value of a document output as it is ([#270](https://github.com/Hebilicious/acidcat/issues/270))

### Features

* **cli:** let an alias take positional arguments that the catalog declares ([#269](https://github.com/Hebilicious/acidcat/issues/269)) ([f4e7d36](https://github.com/Hebilicious/acidcat/commit/f4e7d3661e3ebe3a362c5644b0fa61ce11353f54))
* **cli:** read the value - of a document or of JSON text from standard input ([#271](https://github.com/Hebilicious/acidcat/issues/271)) ([590176e](https://github.com/Hebilicious/acidcat/commit/590176e7058b8b0a1d73ba6b59b7c8ddb430e37f))
* **cli:** write the value of a document output as it is ([#270](https://github.com/Hebilicious/acidcat/issues/270)) ([b230e65](https://github.com/Hebilicious/acidcat/commit/b230e65ac218f78bc71c3eb38de8036fd6765731))
