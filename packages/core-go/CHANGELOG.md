# Changelog

## [0.24.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.23.0...packages/core-go/v0.24.0) (2026-12-26)

### Features

- replace capnp-ts and capnp-es with standalone capnp-typescript ([#589](https://github.com/Hebilicious/acidcat/pull/589), [`9891360`](https://github.com/Hebilicious/acidcat/commit/98913600f8bc5888dd019c304aa20b00af01021e))

## [0.23.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.22.0...packages/core-go/v0.23.0) (2026-12-22)

### Features

- stop the MCP stdio server when its call is cancelled ([#567](https://github.com/Hebilicious/acidcat/pull/567), [`ac71598`](https://github.com/Hebilicious/acidcat/commit/ac7159815748c9c9f4e2f4f0c5fd7d77b845e03f))

## [0.22.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.21.0...packages/core-go/v0.22.0) (2026-12-22)

### Features

- specify options.cli.generic and implement it in the TypeScript cores ([#568](https://github.com/Hebilicious/acidcat/pull/568), [`e02232e`](https://github.com/Hebilicious/acidcat/commit/e02232e9bb1bec6eed4ce0ec1809f8882a9c44c9))
- name the generic commands callCapability, listCatalog and watchEvent ([#564](https://github.com/Hebilicious/acidcat/pull/564), [`dac55a0`](https://github.com/Hebilicious/acidcat/commit/dac55a054f1fb10601bed6c4cb0eb0e5e8089281))
- test options.cli.generic, and document it ([#571](https://github.com/Hebilicious/acidcat/pull/571), [`39ddab6`](https://github.com/Hebilicious/acidcat/commit/39ddab68c50af3843e39927bc9ebfb243ee6c98b))
- serve options.cli.generic ([#569](https://github.com/Hebilicious/acidcat/pull/569), [`f6628b1`](https://github.com/Hebilicious/acidcat/commit/f6628b11c65e482443a8a7c6feca4c55cf7daa01))

## [0.21.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.20.0...packages/core-go/v0.21.0) (2026-12-21)

### Features

- use provider-safe underscore MCP tool names with 64-char limit ([#559](https://github.com/Hebilicious/acidcat/pull/559), [`b55ffb9`](https://github.com/Hebilicious/acidcat/commit/b55ffb9fbac84245c7ca500ef68a98318e7ccc5b))

## [0.20.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.19.0...packages/core-go/v0.20.0) (2026-12-21)

### Features

- add flagCase, descriptive help, and shared failure formatters ([#546](https://github.com/Hebilicious/acidcat/pull/546), [`e185b11`](https://github.com/Hebilicious/acidcat/commit/e185b11fdc2bb71da3ea7d0b68960e9f20e7af51))
- build acid-cat CLI with @acid-cat/core-effect and its own catalog ([#552](https://github.com/Hebilicious/acidcat/pull/552), [`0407f04`](https://github.com/Hebilicious/acidcat/commit/0407f04a3ce19aa522e834051da47bc0d1130078))
- add flagSets conformance checks, aircon example, and docs ([#550](https://github.com/Hebilicious/acidcat/pull/550), [`c7dd06d`](https://github.com/Hebilicious/acidcat/commit/c7dd06dbbd489a1daf6ef6495de9880888540f5c))
- implement options.cli.flagSets on the CLI surface ([#548](https://github.com/Hebilicious/acidcat/pull/548), [`7214d76`](https://github.com/Hebilicious/acidcat/commit/7214d76b26ea388eea731053eedd5e179320069f))

### Fixes

- meta-validate catalog schemas, preserve typed structs, and fix cli-output parsing ([#545](https://github.com/Hebilicious/acidcat/pull/545), [`5dbf4a4`](https://github.com/Hebilicious/acidcat/commit/5dbf4a40dc1c54ca7674ac99cd6526c97437ae4b))

## [0.19.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.18.0...packages/core-go/v0.19.0) (2026-12-19)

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

- support binary Cap'n Proto HTTP payloads ([#538](https://github.com/Hebilicious/acidcat/pull/538), [`52fb3bc`](https://github.com/Hebilicious/acidcat/commit/52fb3bc71c684159a9aee608d800dab458c5bb1b))

  ## Summary

  Layer 2 of the HTTP binary Cap'n Proto stack:

  - Added `--messages-only` bindings parsing and `hasRPC` guard in
  `packages/core-go/capnpapi`, single-message HTTP Cap'n Proto codec
  (`http_codec.go`) enforcing `CapnpLimits`, RFC 9110 `Accept` negotiation
  and bounded binary reading in `packages/core-go/remote`, and binary
  `application/capnp` negotiation on `httpapi.Surface` and
  `httpapi.Client`.
  - Wired `--bindings`, `--capnp-max-bytes`, `--capnp-traversal-words`,
  and `http-capnp-probe` into `packages/core-go/cmd/fixture`.

  ## Verification

  - `go test ./remote ./httpapi ./capnpapi` & `go build ./cmd/fixture`
  (PASS)
  - `moon run lint` (PASS)

  Refs: ACID-257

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

## [0.18.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.17.0...packages/core-go/v0.18.0) (2026-12-18)


### Features

* **capnp:** support single-port TLS 1.3 ALPN multiplexing across all cores ([#527](https://github.com/Hebilicious/acidcat/issues/527)) ([c2869e9](https://github.com/Hebilicious/acidcat/commit/c2869e9fe9a5e3159b5ff69bb259bbfb440071e1))

## [0.17.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.16.0...packages/core-go/v0.17.0) (2026-12-18)


### Features

* **cli:** add Cap'n Proto conform parity checks and TLA+ traces ([#523](https://github.com/Hebilicious/acidcat/issues/523)) ([4850323](https://github.com/Hebilicious/acidcat/commit/4850323f8e0c0594db21846340616130cd87fd26))

## [0.16.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.15.1...packages/core-go/v0.16.0) (2026-12-17)


### Features

* **capnp:** add connection-scoped streaming Zstandard and 128-event batch cap ([#517](https://github.com/Hebilicious/acidcat/issues/517)) ([82742de](https://github.com/Hebilicious/acidcat/commit/82742de7c9d51368d28e9784c579f553465347ea))
* **capnp:** encode compact Layer-2 typed occurrences across all cores ([#516](https://github.com/Hebilicious/acidcat/issues/516)) ([5b14b82](https://github.com/Hebilicious/acidcat/commit/5b14b8271fb97139a623bb008fe97ca73915d43c))


### Performance Improvements

* **core-go:** reorder typed batch metadata for word-delta prediction ([#515](https://github.com/Hebilicious/acidcat/issues/515)) ([bfee0cb](https://github.com/Hebilicious/acidcat/commit/bfee0cb3435b301166148dcb7a1a98958a604380))

## [0.15.1](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.15.0...packages/core-go/v0.15.1) (2026-12-17)


### Performance Improvements

* **core-go:** support untyped enums, annotations, numeric bounds, and Nullable[T] on fast paths ([#513](https://github.com/Hebilicious/acidcat/issues/513)) ([53dc575](https://github.com/Hebilicious/acidcat/commit/53dc5756d848707fce5ff3378b775617f6571975))

## [0.15.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.14.1...packages/core-go/v0.15.0) (2026-12-17)


### Features

* **capnp:** add bounded Zstandard framing for TCP and Unix sockets ([#496](https://github.com/Hebilicious/acidcat/issues/496)) ([a18646b](https://github.com/Hebilicious/acidcat/commit/a18646b89dc34c922830e2f926d280d6e76c9b67))
* **capnp:** serve generated calls and events through Gate ([#490](https://github.com/Hebilicious/acidcat/issues/490)) ([76cba71](https://github.com/Hebilicious/acidcat/commit/76cba71831987ad1666fa5e6c99e01afacadf846))


### Performance Improvements

* **capnp:** predict repeated words before Zstandard compression ([#497](https://github.com/Hebilicious/acidcat/issues/497)) ([2e958a5](https://github.com/Hebilicious/acidcat/commit/2e958a59d9ff501503eb079eca5bf44f56d84365))
* **core-go:** cache the first record validation plan and measure checked reads ([#501](https://github.com/Hebilicious/acidcat/issues/501)) ([8bea2e2](https://github.com/Hebilicious/acidcat/commit/8bea2e2a64eab681bc9dd77a31632d17e6bbad97))
* **core-go:** decode event payloads directly into Go records ([#498](https://github.com/Hebilicious/acidcat/issues/498)) ([bda2db5](https://github.com/Hebilicious/acidcat/commit/bda2db5d2e6321c2f259a6e7a51eed293f25a7ff))
* **core-go:** optimize Go stream pipeline, zstd word deltas, and session setup ([#510](https://github.com/Hebilicious/acidcat/issues/510)) ([d4ad4e0](https://github.com/Hebilicious/acidcat/commit/d4ad4e0d86b4e773c4f9919ecd9f5af1ce5f6fb0))
* **core-go:** reduce synchronization for ready event queues ([#504](https://github.com/Hebilicious/acidcat/issues/504)) ([ec918e3](https://github.com/Hebilicious/acidcat/commit/ec918e33fcfe57ea9444d710382c996d34a2c7b7))
* **core-go:** reduce typed RPC allocations and benchmark under load ([#494](https://github.com/Hebilicious/acidcat/issues/494)) ([50fd2c3](https://github.com/Hebilicious/acidcat/commit/50fd2c363fc8cfac8a3f1b3978996e49d307fced))
* **core-go:** retain words in the Zstandard predictor table ([#502](https://github.com/Hebilicious/acidcat/issues/502)) ([8b550fa](https://github.com/Hebilicious/acidcat/commit/8b550fa92d5dac3130a31a649f02a6ac891b616c))
* **core-go:** reuse event queues and group decoded record text ([#500](https://github.com/Hebilicious/acidcat/issues/500)) ([40f743a](https://github.com/Hebilicious/acidcat/commit/40f743ad3d1b84482474d5dbb6bbbf846023d1b4))
* **core-go:** send single-segment RPCs and write event batches directly ([#495](https://github.com/Hebilicious/acidcat/issues/495)) ([1347e0c](https://github.com/Hebilicious/acidcat/commit/1347e0cd2325875b5f09a96e95b60c8af1b6619d))
* **core-go:** use direct single-segment Cap'n Proto codecs and compiled struct validation ([#509](https://github.com/Hebilicious/acidcat/issues/509)) ([6c9b079](https://github.com/Hebilicious/acidcat/commit/6c9b07919c4d197cce288d918d0515178f4be358))
* **core-go:** vendor patched capnp runtime and add manual benchmark workflow ([#511](https://github.com/Hebilicious/acidcat/issues/511)) ([f3ae840](https://github.com/Hebilicious/acidcat/commit/f3ae840e1abe8a5b54acbc4ab67122edb6cbdcba))
* **core-go:** write record text directly in single-segment messages ([#499](https://github.com/Hebilicious/acidcat/issues/499)) ([2762fd7](https://github.com/Hebilicious/acidcat/commit/2762fd77ef80f6378073a176e335a602d7bb42a4))
* **go:** publish decoded event batches through a bounded ring ([#506](https://github.com/Hebilicious/acidcat/issues/506)) ([16d26f9](https://github.com/Hebilicious/acidcat/commit/16d26f9df16d4a358d83770e510b288baf6636f6))
* **go:** reduce Zstandard literal encoding cost on short frames ([#508](https://github.com/Hebilicious/acidcat/issues/508)) ([59cf6c8](https://github.com/Hebilicious/acidcat/commit/59cf6c8a844b1eced96fe1bb840652503485253d))
* **go:** validate and encode nested Cap'n Proto records directly ([#491](https://github.com/Hebilicious/acidcat/issues/491)) ([6b88b77](https://github.com/Hebilicious/acidcat/commit/6b88b77e8915ca53af7e5cd00c35a639b9eef880))
* **go:** yield at event batch boundaries and reuse identical decoded strings ([#507](https://github.com/Hebilicious/acidcat/issues/507)) ([223a7dd](https://github.com/Hebilicious/acidcat/commit/223a7dd4af2417c01729d09587e63fe9158bcc54))

## [0.14.1](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.14.0...packages/core-go/v0.14.1) (2026-12-12)


### Performance Improvements

* **capnp:** return typed outcomes directly and batch queued events ([#479](https://github.com/Hebilicious/acidcat/issues/479)) ([67d8b69](https://github.com/Hebilicious/acidcat/commit/67d8b69f39016b7c00d80632cde4e1d98318b941))
* **core-go:** reuse HTTP connections across requests ([#478](https://github.com/Hebilicious/acidcat/issues/478)) ([40ec2cc](https://github.com/Hebilicious/acidcat/commit/40ec2cc5bac25ba262d9b1baa912086af919f161))

## [0.14.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.13.0...packages/core-go/v0.14.0) (2026-12-12)


### ⚠ BREAKING CHANGES

* **surfaces:** let handlers return a negative verdict with a validated report ([#476](https://github.com/Hebilicious/acidcat/issues/476))

### Features

* **catalog:** restrict optional input fields by target ([#475](https://github.com/Hebilicious/acidcat/issues/475)) ([fe75f2d](https://github.com/Hebilicious/acidcat/commit/fe75f2db6e1a9541733252f18ecb90ad8f8496ae))
* **cli:** project named output views from validated results ([#483](https://github.com/Hebilicious/acidcat/issues/483)) ([7fe1496](https://github.com/Hebilicious/acidcat/commit/7fe149671760da4da358a9bf3a6a5df1931001cf))
* **surfaces:** let handlers return a negative verdict with a validated report ([#476](https://github.com/Hebilicious/acidcat/issues/476)) ([eb6b405](https://github.com/Hebilicious/acidcat/commit/eb6b40507e7b92ea093a55d00b55f24f037c16a2))

## [0.13.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.12.0...packages/core-go/v0.13.0) (2026-12-12)


### Features

* **cores:** derive MCP principals and attachment owners from request context ([#456](https://github.com/Hebilicious/acidcat/issues/456)) ([d530584](https://github.com/Hebilicious/acidcat/commit/d530584467764bd019344ce4cefeace6d896c527))
* **cores:** enforce catalog scopes and ordered guards on calls and subscriptions ([#464](https://github.com/Hebilicious/acidcat/issues/464)) ([ff2837b](https://github.com/Hebilicious/acidcat/commit/ff2837b5a5eabebc70bcda0346744803f4d31167))
* **cors:** support browser credentials and explicit response headers ([#467](https://github.com/Hebilicious/acidcat/issues/467)) ([3cc79d1](https://github.com/Hebilicious/acidcat/commit/3cc79d104eaa602c55302d3fc0173c40ed96342a))
* **http:** let clients refresh credentials and retry a capability once ([#468](https://github.com/Hebilicious/acidcat/issues/468)) ([e943cc3](https://github.com/Hebilicious/acidcat/commit/e943cc37b39c4471a6173b24ebac9b957711653a))
* **mcp:** serve OAuth protected resource metadata and scope challenges ([#466](https://github.com/Hebilicious/acidcat/issues/466)) ([0c33d68](https://github.com/Hebilicious/acidcat/commit/0c33d68413ad94fee29c4b070be065b2cdd6ef4e))

## [0.12.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.11.0...packages/core-go/v0.12.0) (2026-12-12)


### Features

* **cli:** accept a lone dash as a positional value ([#452](https://github.com/Hebilicious/acidcat/issues/452)) ([d4b45dc](https://github.com/Hebilicious/acidcat/commit/d4b45dc3a23df2b78095a00bdeb8b1b2fce637bc))
* **cli:** allow positional arguments on grouped aliases ([#451](https://github.com/Hebilicious/acidcat/issues/451)) ([1e47f9c](https://github.com/Hebilicious/acidcat/commit/1e47f9c9bbe3925e66eb04a03cc043a7a9d07458))

## [0.11.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.10.0...packages/core-go/v0.11.0) (2026-12-12)


### Features

* **aircon:** serve Cap'n Proto alongside HTTP with --capnp ([#447](https://github.com/Hebilicious/acidcat/issues/447)) ([ea7bdff](https://github.com/Hebilicious/acidcat/commit/ea7bdff821c6b4ae1879bff1ac42b2149653e338))
* **capnp:** add conformance suite, interop matrix, examples, docs, and benchmarks ([#435](https://github.com/Hebilicious/acidcat/issues/435)) ([d14476c](https://github.com/Hebilicious/acidcat/commit/d14476c5492177c25211a63f0d804f8f2ffc85aa))
* **capnp:** add opt-in packed stream and WebSocket framing across all cores ([#444](https://github.com/Hebilicious/acidcat/issues/444)) ([acb90bd](https://github.com/Hebilicious/acidcat/commit/acb90bda7ce8214f5c1a296db0c3a6cc14ebdd09))
* **capnp:** generate typed RPC codec bindings for all four cores ([#448](https://github.com/Hebilicious/acidcat/issues/448)) ([3a7aeb7](https://github.com/Hebilicious/acidcat/commit/3a7aeb7ade6434670a40fc009a7aba991f4d66b3))
* **cores:** implement Cap'n Proto surface across core-ts, core-effect, core-go, and core-rust ([#434](https://github.com/Hebilicious/acidcat/issues/434)) ([976dacb](https://github.com/Hebilicious/acidcat/commit/976dacbd044b7739b9f3364d60c0fbd75ddf3337))
* **spec:** define Cap'n Proto surface, acidcat.capnp schema, and model facts ([#432](https://github.com/Hebilicious/acidcat/issues/432)) ([4038fac](https://github.com/Hebilicious/acidcat/commit/4038fac5cbdf646a07588d2d5e2e35c2e2a8c539))


### Code Refactoring

* **capnp-ts:** extract private Level 1 Cap'n Proto RPC runtime ([#441](https://github.com/Hebilicious/acidcat/issues/441)) ([d8b806a](https://github.com/Hebilicious/acidcat/commit/d8b806ae1c8de8aac871a58701a326cc69da9fa1))

## [0.10.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.9.0...packages/core-go/v0.10.0) (2026-12-09)


### Features

* **conform:** check joint session traces against the lifecycle model ([#398](https://github.com/Hebilicious/acidcat/issues/398)) ([e6c9bd9](https://github.com/Hebilicious/acidcat/commit/e6c9bd99b3c47dc69da2d041ab4810bc8e8c2f36))
* **conform:** check language surfaces through a JSON-lines adapter ([#387](https://github.com/Hebilicious/acidcat/issues/387)) ([21a841e](https://github.com/Hebilicious/acidcat/commit/21a841ed5ca8900b7880ca3aa75959291bf8f38d))
* **conform:** check missing spec MUSTs across all surfaces and cores ([#373](https://github.com/Hebilicious/acidcat/issues/373)) ([b9e6d2e](https://github.com/Hebilicious/acidcat/commit/b9e6d2efc2e34788107b52f441e744bf073930a3))


### Code Refactoring

* **conform:** split contributor multi-core harness into private core-suite ([#411](https://github.com/Hebilicious/acidcat/issues/411)) ([a9ec7ed](https://github.com/Hebilicious/acidcat/commit/a9ec7edd716983f168d5edae788aa05ed184d037))

## [0.9.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.8.0...packages/core-go/v0.9.0) (2026-12-09)


### Features

* **attachments:** specify streaming attachments, model facts, and shared helpers ([#404](https://github.com/Hebilicious/acidcat/issues/404)) ([a3e75b2](https://github.com/Hebilicious/acidcat/commit/a3e75b2a1557e7da32c238e8029f7e5a47b6bd04))
* **conform:** add attachment conformance checks, aircon examples, and documentation ([#406](https://github.com/Hebilicious/acidcat/issues/406)) ([50a85ef](https://github.com/Hebilicious/acidcat/commit/50a85efb51346b5abb267edb263f320c69997d07))
* **cores:** implement streaming attachments across all four cores ([#405](https://github.com/Hebilicious/acidcat/issues/405)) ([36edede](https://github.com/Hebilicious/acidcat/commit/36ededea607fcfe3e8dedc9faefe627c9fe4e711))

## [0.8.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.7.0...packages/core-go/v0.8.0) (2026-12-09)


### Features

* **http:** add server response header hooks and dynamic HTTP client header hooks ([#397](https://github.com/Hebilicious/acidcat/issues/397)) ([15b1b1a](https://github.com/Hebilicious/acidcat/commit/15b1b1a33d05365bcd75315274289b68a3f1ab65))
* **spec:** support per-capability auth and rate-limit call failures ([#401](https://github.com/Hebilicious/acidcat/issues/401)) ([7c115fe](https://github.com/Hebilicious/acidcat/commit/7c115fe26c53e6622fac2b991a9070e62d8e17c1))

## [0.7.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.6.0...packages/core-go/v0.7.0) (2026-12-09)


### Features

* **cores:** support TLS 1.3 and custom listeners on native remote servers ([#399](https://github.com/Hebilicious/acidcat/issues/399)) ([3af90af](https://github.com/Hebilicious/acidcat/commit/3af90af622f3ab55545b9b6f80b90167ce4e3eb0))


### Bug Fixes

* **core-go:** require catalog/go v0.7.0 and verify Go module versions ([#389](https://github.com/Hebilicious/acidcat/issues/389)) ([7ad6986](https://github.com/Hebilicious/acidcat/commit/7ad69867521df436f7690de59c812198cf397300))
* **cores:** validate MCP skill files per served target instead of App.Build ([#392](https://github.com/Hebilicious/acidcat/issues/392)) ([f2c588e](https://github.com/Hebilicious/acidcat/commit/f2c588ef057faa0ee3534a447aef83a84bb149ee))

## [0.6.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.5.0...packages/core-go/v0.6.0) (2026-12-09)


### Features

* **cli:** add target-scoped generate, trimmed $defs and zero-YAML skills ([#394](https://github.com/Hebilicious/acidcat/issues/394)) ([434ad5b](https://github.com/Hebilicious/acidcat/commit/434ad5b5f5b9a27f7e5a627b2c4500bbe01d7834))
* **cli:** emit typed nullable refs, maps and stable schema names ([#391](https://github.com/Hebilicious/acidcat/issues/391)) ([224cca4](https://github.com/Hebilicious/acidcat/commit/224cca4a5daa3f62cd24c2ec4359eb11ce165f55))


### Bug Fixes

* **cli:** auto-create generate output dirs, fix missing MCP uri error and trim deps ([#396](https://github.com/Hebilicious/acidcat/issues/396)) ([64b1e7b](https://github.com/Hebilicious/acidcat/commit/64b1e7b8552c00d6b2cde3fb798ea7a5d2056a57))

## [0.5.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.4.0...packages/core-go/v0.5.0) (2026-12-09)


### Features

* **conform:** test HTTP availability, state stream, and forwarded WebMCP ([#384](https://github.com/Hebilicious/acidcat/issues/384)) ([c18412b](https://github.com/Hebilicious/acidcat/commit/c18412bd072e149b9b2d31b25fe0978f90c32574))
* **cores:** stream HTTP availability and capability state ([#383](https://github.com/Hebilicious/acidcat/issues/383)) ([5e61371](https://github.com/Hebilicious/acidcat/commit/5e61371f7836dcfb0d17af3f9288988a316c18ba))
* **http:** specify capability availability and state stream with model facts ([#382](https://github.com/Hebilicious/acidcat/issues/382)) ([95110d3](https://github.com/Hebilicious/acidcat/commit/95110d3405d5d2f7f9f92e78872b8e2c8e752765))

## [0.4.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.3.0...packages/core-go/v0.4.0) (2026-12-08)


### Features

* **surfaces:** handle CORS preflight and headers on HTTP and MCP ([#359](https://github.com/Hebilicious/acidcat/issues/359)) ([632b6e4](https://github.com/Hebilicious/acidcat/commit/632b6e49d9bf0b161cee0cec9e8148c7c40fc444))

## [0.3.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.2.3...packages/core-go/v0.3.0) (2026-12-08)


### Features

* **filters:** support nullable scalar fields in where schemas and CLI ([#360](https://github.com/Hebilicious/acidcat/issues/360)) ([32f7df5](https://github.com/Hebilicious/acidcat/commit/32f7df50809a0d3955f9da9b8b0b816feebd40a8))

## [0.2.3](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.2.2...packages/core-go/v0.2.3) (2026-12-08)


### Bug Fixes

* **cli:** validate failure schemas with or without _tag across all cores ([#358](https://github.com/Hebilicious/acidcat/issues/358)) ([d8e3996](https://github.com/Hebilicious/acidcat/commit/d8e3996424e4aa9369e59ed3ae50f79e84309c4f))

## [0.2.2](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.2.1...packages/core-go/v0.2.2) (2026-12-08)


### Bug Fixes

* **core-go:** handle context cancellation in HTTP client streams and responses ([#353](https://github.com/Hebilicious/acidcat/issues/353)) ([74f32a4](https://github.com/Hebilicious/acidcat/commit/74f32a4526544ed2bd1ebe94f16dad59c9f14119))

## [0.2.1](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.2.0...packages/core-go/v0.2.1) (2026-12-08)


### Bug Fixes

* **core-go:** lower Go module version to 1.26.0 and enforce it in CI ([#355](https://github.com/Hebilicious/acidcat/issues/355)) ([9858d28](https://github.com/Hebilicious/acidcat/commit/9858d28059a2c8365c9b9f464c82c7c155c50e82))

## [0.2.0](https://github.com/Hebilicious/acidcat/compare/packages/core-go/v0.1.0...packages/core-go/v0.2.0) (2026-12-08)


### Features

* **core-go:** add CLI surface, model case tests, and conform suite ([#344](https://github.com/Hebilicious/acidcat/issues/344)) ([fa2d3bc](https://github.com/Hebilicious/acidcat/commit/fa2d3bc0993590360abdb33b29b153e88572ade5))
* **core-go:** add Go generator, aircon example, docs, site, and skill ([#339](https://github.com/Hebilicious/acidcat/issues/339)) ([40687ac](https://github.com/Hebilicious/acidcat/commit/40687ac52324f50a209b9fe94c9d37c4eb6234f7))
* **core-go:** add Go surface spec, model generation, and core runtime ([#342](https://github.com/Hebilicious/acidcat/issues/342)) ([c402778](https://github.com/Hebilicious/acidcat/commit/c40277821347b455cc368e9ba69923c8fc971a08))
* **core-go:** add remote server, HTTP surface/client, and MCP surface ([#343](https://github.com/Hebilicious/acidcat/issues/343)) ([240c55c](https://github.com/Hebilicious/acidcat/commit/240c55c578316c20793a0e065440f0fce112b827))
