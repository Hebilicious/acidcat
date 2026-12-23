# AcidCat Ephyra explorer

Coverage-guided property-based explorer built with [ephyra](https://crates.io/crates/ephyra) (`0.0.1`). It searches for cross-core, lifecycle, and catalog disagreements on demand and on a weekly schedule (`.github/workflows/explore.yml`). It is never a required check in `moon run verify`.

## Explorations

| Exploration | Linked in-process (coverage-guided) | External processes | Oracle |
| --- | --- | --- | --- |
| `explore_cli` (`src/cli.rs`) | `acid-cat-core` (`run_cli` on the conformance fixture) | `core-ts`, `core-effect`, `core-go`, `core-blood` | Exit codes (including negative verdict exit code 1 on `fixture.check`), empty stdout on error codes 2–5, empty stderr and validated JSON reports on negative verdicts, document bytes, JSON outputs, `listCatalog` entries, event occurrences, and call-failure kinds agree across all five cores. |
| `explore_schedules` (`src/schedules.rs`) | `acid-cat-core` (`HttpSurface` + `McpSurface` + Cap'n Proto `Server`) | `core-ts`, `core-effect`, `core-go`, `core-blood` | Concurrent `hold`/`release`/`cancel`/`watch`/`signal`/`ticks`/`broken`/`echo`/`refuse`/`crash` and MCP `events/poll` schedules over HTTP (SSE and WebSockets), MCP, and Cap'n Proto produce joint traces accepted by `everystate` against `FixtureSession.tla`, `Session.tla`, and `PollLease.tla`, return each call's own payload, and validate inputs before handlers start. |
| `explore_catalogs` (`src/catalogs.rs`) | `acid-cat-catalog` | `catalog-typescript`, `catalog-python`, `catalog-go`, `catalog-blood`, `catalog-pkl` + `acid-cat format`, `acid-cat check` | Valid catalogs render byte-for-byte identical canonical JSON across all six libraries and pass `acid-cat check`. Invalid catalogs fail validation without crashes and are rejected by `acid-cat check`. |

## Commands

Run the fast gate (generator, shrinker, and mutator verification via `ephyra::check_generator`, `check_shrinker`, and `check_mutator`, plus broken-fixture fault-detection checks against `packages/core-suite/test/broken-fixture.ts`):

```sh
moon run explore:test
```

Run the three explorations locally (default budget: 6 000 ms per exploration):

```sh
moon run explore:run
```

Control the budget, seed, or exact replay point with environment variables:

```sh
EPHYRA_BUDGET_MS=30000 moon run explore:run
EPHYRA_SEED=42 EPHYRA_BUDGET_MS=10000 moon run explore:run
EPHYRA_REPLAY=42:17 cargo test --manifest-path explore/Cargo.toml --test explore explore_cli -- --nocapture
```

Enable LLVM source-based coverage guidance on `acid-cat-core` and `acid-cat-catalog` (always run with `--test-threads=1`, which `explore:run` sets):

```sh
RUSTFLAGS="-C instrument-coverage" \
LLVM_PROFILE_FILE="explore/target/profraw/%m_%p.profraw" \
EPHYRA_BUDGET_MS=30000 \
moon run explore:run
```

## Promoting findings

Never commit `explore/.ephyra/` (including `.ephyra/regressions/`). That directory is ignored by Git and Moon so the repository never keeps a second regression owner beside its shared test suites.

When an exploration finds a real bug:

1. Replay the minimal counterexample with `EPHYRA_REPLAY=<seed>:<iteration>`.
2. Confirm the rule in `spec/` that the behavior breaks.
3. Fix the root cause across every affected core or catalog library.
4. Add a permanent regression test to the owning shared suite (`packages/toolkit/src/conform/`, `packages/core-suite/src/`, `model/`, or `packages/catalog/testdata/`) and verify that the test fails without the fix and passes with it.
