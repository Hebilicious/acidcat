# `acidcat.core` (Blood)

Pure-Blood core runtime for AcidCat (`packages/core-blood`).

Implements the AcidCat session lifecycle, schema validation, access evaluation, observable availability and state watches, bounded event subscriptions, attachment storage, language surface, and command-line surface on top of `acidcat.catalog`, `acidcat.jsonschema`, and `acidcat.capnp`.

## Package layout

- `packages/core-blood/src/` — core runtime (`App`, `Session`, `AppBackend`, `Outcome`, `AvailabilityWatch`, `StateWatch`, `Occurrences`, `AttachmentStore`, `Access`, `CliOptions`, `run_cli_process`, generated model facts, and model-case tests).
- `packages/core-blood/fixture/` — conformance fixture (`acidcat.core.fixture`) verified against `acid-cat check --strict`, `acid-cat conform`, and `core-suite`.

## Commands

```sh
moon run core-blood:test
blood --db .blood test acidcat.core
blood --db .blood/lint lint acidcat.core acidcat.core.fixture
```
