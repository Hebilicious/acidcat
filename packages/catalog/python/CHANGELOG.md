# Changelog

## [0.12.0](https://github.com/Hebilicious/acidcat/compare/pypi/v0.10.0...pypi/v0.12.0) (2026-12-21)

### Features

- specify options.cli.flagSets and implement in TypeScript cores ([#547](https://github.com/Hebilicious/acidcat/pull/547), [`637d5b5`](https://github.com/Hebilicious/acidcat/commit/637d5b5a4b1eab7a39296c18335d78443eabd9cb))
- add flagCase, descriptive help, and shared failure formatters ([#546](https://github.com/Hebilicious/acidcat/pull/546), [`e185b11`](https://github.com/Hebilicious/acidcat/commit/e185b11fdc2bb71da3ea7d0b68960e9f20e7af51))

## [0.11.0](https://github.com/Hebilicious/acidcat/compare/pypi/v0.10.0...pypi/v0.11.0) (2026-12-21)

### Features

- specify options.cli.flagSets and implement in TypeScript cores ([#547](https://github.com/Hebilicious/acidcat/pull/547), [`637d5b5`](https://github.com/Hebilicious/acidcat/commit/637d5b5a4b1eab7a39296c18335d78443eabd9cb))
- add flagCase, descriptive help, and shared failure formatters ([#546](https://github.com/Hebilicious/acidcat/pull/546), [`e185b11`](https://github.com/Hebilicious/acidcat/commit/e185b11fdc2bb71da3ea7d0b68960e9f20e7af51))

## [0.10.0](https://github.com/Hebilicious/acidcat/compare/pypi/v0.9.0...pypi/v0.10.0) (2026-12-12)


### Features

* **catalog:** restrict optional input fields by target ([#475](https://github.com/Hebilicious/acidcat/issues/475)) ([fe75f2d](https://github.com/Hebilicious/acidcat/commit/fe75f2db6e1a9541733252f18ecb90ad8f8496ae))
* **cli:** project named output views from validated results ([#483](https://github.com/Hebilicious/acidcat/issues/483)) ([7fe1496](https://github.com/Hebilicious/acidcat/commit/7fe149671760da4da358a9bf3a6a5df1931001cf))

## [0.9.0](https://github.com/Hebilicious/acidcat/compare/pypi/v0.8.0...pypi/v0.9.0) (2026-12-12)


### Features

* **cores:** enforce catalog scopes and ordered guards on calls and subscriptions ([#464](https://github.com/Hebilicious/acidcat/issues/464)) ([ff2837b](https://github.com/Hebilicious/acidcat/commit/ff2837b5a5eabebc70bcda0346744803f4d31167))

## [0.8.0](https://github.com/Hebilicious/acidcat/compare/pypi/v0.7.0...pypi/v0.8.0) (2026-12-08)


### Features

* **filters:** support nullable scalar fields in where schemas and CLI ([#360](https://github.com/Hebilicious/acidcat/issues/360)) ([32f7df5](https://github.com/Hebilicious/acidcat/commit/32f7df50809a0d3955f9da9b8b0b816feebd40a8))

## [0.7.0](https://github.com/Hebilicious/acidcat/compare/pypi/v0.6.0...pypi/v0.7.0) (2026-12-05)


### Features

* **filters:** filter list fields of scalar or string-enum items with where ([#312](https://github.com/Hebilicious/acidcat/issues/312)) ([53f5f58](https://github.com/Hebilicious/acidcat/commit/53f5f581fa7929df3bade962e12b0e19d4ad1fc4))

## [0.6.0](https://github.com/Hebilicious/acidcat/compare/pypi/v0.5.0...pypi/v0.6.0) (2026-12-03)


### Features

* **cli:** filter a page output with --where on the fields of its items ([#309](https://github.com/Hebilicious/acidcat/issues/309)) ([713ad6f](https://github.com/Hebilicious/acidcat/commit/713ad6f29d83d6ff39b6e7bde33a422eb132b784))

## [0.5.0](https://github.com/Hebilicious/acidcat/compare/pypi/v0.4.1...pypi/v0.5.0) (2026-11-24)


### ⚠ BREAKING CHANGES

* **spec:** rename binding to surface, and give each target its catalog in place of a view ([#215](https://github.com/Hebilicious/acidcat/issues/215))

### Features

* **spec:** rename binding to surface, and give each target its catalog in place of a view ([#215](https://github.com/Hebilicious/acidcat/issues/215)) ([052ceab](https://github.com/Hebilicious/acidcat/commit/052ceab833bcdad8fb764e25b187e68e6b776087))

## [0.4.1](https://github.com/Hebilicious/acidcat/compare/pypi/v0.4.0...pypi/v0.4.1) (2026-11-18)


### Bug Fixes

* **catalog:** write integers above 2^53 as JSON.stringify writes them ([d1dea9d](https://github.com/Hebilicious/acidcat/commit/d1dea9de906ea20f485b1f7c94f00195f9171db0))

## [0.4.0](https://github.com/Hebilicious/acidcat/compare/pypi/v0.3.0...pypi/v0.4.0) (2026-11-18)


### Features

* **catalog:** add the destructive and idempotent hints of a capability ([#183](https://github.com/Hebilicious/acidcat/issues/183)) ([0e21bea](https://github.com/Hebilicious/acidcat/commit/0e21bea609b3e3392a9bf8f89ce8cd2e17a4188a))

## [0.3.0](https://github.com/Hebilicious/acidcat/compare/pypi/v0.2.2...pypi/v0.3.0) (2026-11-17)


### Features

* **cli:** add aliases to the CLI binding ([#145](https://github.com/Hebilicious/acidcat/issues/145)) ([63c3f87](https://github.com/Hebilicious/acidcat/commit/63c3f87033240833a43a3219d265333de74f8128))

## [0.2.2](https://github.com/Hebilicious/acidcat/compare/pypi/v0.2.1...pypi/v0.2.2) (2026-11-12)


### Bug Fixes

* **catalog:** require each schema of a catalog to be an object ([#120](https://github.com/Hebilicious/acidcat/issues/120)) ([5ce6008](https://github.com/Hebilicious/acidcat/commit/5ce60082e7f94b7837cf46ff46827638f65663da))

## [0.2.1](https://github.com/Hebilicious/acidcat/compare/pypi/v0.2.0...pypi/v0.2.1) (2026-11-12)


### Bug Fixes

* **cli:** reject inherited names, sort integer-like keys by code point, and resolve a $ref with other keys ([#115](https://github.com/Hebilicious/acidcat/issues/115)) ([c690f83](https://github.com/Hebilicious/acidcat/commit/c690f8357cd4d47f32baa4d9aa02281f06a8339e))

## [0.2.0](https://github.com/Hebilicious/acidcat/compare/pypi/v0.1.0...pypi/v0.2.0) (2026-11-10)


### Features

* **spec:** add events, subscriptions and occurrences, with catalog support in every library ([#106](https://github.com/Hebilicious/acidcat/issues/106)) ([3391fb3](https://github.com/Hebilicious/acidcat/commit/3391fb3ef683c4cb0cc5a252fe4bd4c70eee25bf))
