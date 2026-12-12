# Changelog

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
