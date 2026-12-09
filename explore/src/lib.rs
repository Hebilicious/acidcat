pub mod catalogs;
pub mod cli;
#[path = "../../packages/core-rust/examples/fixture/app.rs"]
pub mod fixture;
pub mod schedules;
pub mod workers;

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use acid_cat_core::Application;
use ephyra::Config;

pub fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("explore/ is inside the repository root")
        .to_path_buf()
}

pub fn fixture_app() -> Arc<Application<fixture::Fixture>> {
    fixture::fixture(&repo_root().join("packages/cli/conformance/mcp-skills"))
}

pub fn default_budget() -> Duration {
    let ms = std::env::var("EPHYRA_BUDGET_MS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(6_000);
    Duration::from_millis(ms)
}

pub fn exploration_config(name: &str, coverage_filter: &str) -> Config {
    let mut config = Config::default()
        .name(name)
        .tests(100_000)
        .budget(default_budget())
        .max_size(32);
    config.coverage.filter = coverage_filter.to_owned();
    if let Ok(seed) = std::env::var("EPHYRA_SEED")
        .and_then(|v| v.parse::<u64>().map_err(|_| std::env::VarError::NotPresent))
    {
        config = config.seed(seed);
    }
    config
}
