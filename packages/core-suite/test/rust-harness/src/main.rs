mod catalog;

use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use acid_cat_core::http::{HttpOptions, HttpSurface};
use acid_cat_core::{Availability, Defect, Emitted, Skill, fail};
use catalog::{
    FailureRefused, FixtureBrokenPayload, FixtureHeldOutput, FixtureHoldInput, FixtureHoldOutput,
    FixturePagesInput, FixturePagesInputWhereItem, FixturePagesInputWhereItemParity,
    FixturePagesInputWhereItemTags, FixturePagesOutput, FixturePagesOutputItemsItem,
    FixturePagesOutputItemsItemParity, FixturePagesOutputItemsItemTagsItem, FixtureSignalInput,
    FixtureSignalOutput, FixtureStartsOutput, FixtureSwitchSetInput, FixtureSwitchSetState,
    FixtureTicksInput,
};
use futures::stream;
use serde_json::json;
use tokio::sync::{mpsc, oneshot, watch};

struct HoldEntry {
    id: u64,
    key: String,
    release: Option<oneshot::Sender<()>>,
}

struct WatchEntry {
    id: u64,
    key: String,
    sender: mpsc::UnboundedSender<String>,
}

struct State {
    next_id: AtomicU64,
    availability: watch::Sender<Availability>,
    switch_state: watch::Sender<FixtureSwitchSetState>,
    holds: Mutex<Vec<HoldEntry>>,
    watchers: Mutex<Vec<WatchEntry>>,
    echo_starts: AtomicI64,
    ticks_starts: AtomicI64,
}

impl Default for State {
    fn default() -> Self {
        let (availability, _) = watch::channel(Availability::Available);
        let (switch_state, _) = watch::channel(FixtureSwitchSetState { on: true });
        State {
            next_id: AtomicU64::new(1),
            availability,
            switch_state,
            holds: Mutex::new(Vec::new()),
            watchers: Mutex::new(Vec::new()),
            echo_starts: AtomicI64::new(0),
            ticks_starts: AtomicI64::new(0),
        }
    }
}

struct DropGuard<F: FnOnce()>(Option<F>);
impl<F: FnOnce()> Drop for DropGuard<F> {
    fn drop(&mut self) {
        if let Some(f) = self.0.take() {
            f();
        }
    }
}

fn after(cursor: Option<&str>) -> i64 {
    cursor
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|value| *value >= 0)
        .map_or(1, |value| value + 1)
}

fn build_page(input: FixturePagesInput) -> FixturePagesOutput {
    let first = after(input.cursor.as_deref());
    let limit = input.limit.unwrap_or(10) as usize;
    let filters = input.r#where.unwrap_or_default();
    let mut matching = Vec::new();
    for n in first..=input.count {
        let parity_in = if n % 2 == 0 {
            FixturePagesInputWhereItemParity::Even
        } else {
            FixturePagesInputWhereItemParity::Odd
        };
        let mut tags_in = Vec::new();
        let mut tags_out = Vec::new();
        if n % 3 == 0 {
            tags_in.push(FixturePagesInputWhereItemTags::Three);
            tags_out.push(FixturePagesOutputItemsItemTagsItem::Three);
        }
        if n % 5 == 0 {
            tags_in.push(FixturePagesInputWhereItemTags::Five);
            tags_out.push(FixturePagesOutputItemsItemTagsItem::Five);
        }
        let keeps = filters.iter().all(|filter| match filter {
            FixturePagesInputWhereItem::N { op, values } => op.keeps(values, &n),
            FixturePagesInputWhereItem::Parity { op, values } => op.keeps(values, &parity_in),
            FixturePagesInputWhereItem::Tags { op, values } => op.keeps_list(values, &tags_in),
        });
        if keeps {
            matching.push(FixturePagesOutputItemsItem {
                n,
                parity: if n % 2 == 0 {
                    FixturePagesOutputItemsItemParity::Even
                } else {
                    FixturePagesOutputItemsItemParity::Odd
                },
                tags: tags_out,
            });
        }
    }
    let has_more = matching.len() > limit;
    let items: Vec<_> = matching.into_iter().take(limit).collect();
    let next_cursor = if has_more {
        items
            .last()
            .map_or(json!(null), |item| json!(item.n.to_string()))
    } else {
        json!(null)
    };
    FixturePagesOutput { items, next_cursor }
}

#[tokio::main]
async fn main() {
    let skills_dir = std::env::var("ACID_CAT_SKILLS_DIR").expect("ACID_CAT_SKILLS_DIR is set");
    let app = catalog::application::<State>()
        .skill(
            Skill::read_dir("fixture-guide", format!("{skills_dir}/fixture-guide"))
                .expect("skill loads"),
        )
        .skill(
            Skill::read_dir("fixture-other", format!("{skills_dir}/fixture-other"))
                .expect("skill loads"),
        )
        .capability(
            catalog::fixture_crash::<State>()
                .run(|(), _| async move { Err(Defect::new("secret internal detail").into()) }),
        )
        .capability(
            catalog::fixture_document::<State>().run(|input, _| async move { Ok(input.text) }),
        )
        .capability(
            catalog::fixture_echo::<State>().run(|input, call| async move {
                call.context().echo_starts.fetch_add(1, Ordering::Relaxed);
                Ok(input)
            }),
        )
        .capability(catalog::fixture_flags::<State>().run(|input, _| async move { Ok(input) }))
        .capability(catalog::fixture_held::<State>().run(|(), call| async move {
            let keys = call
                .context()
                .holds
                .lock()
                .unwrap()
                .iter()
                .map(|entry| entry.key.clone())
                .collect();
            Ok(FixtureHeldOutput { keys })
        }))
        .capability(catalog::fixture_hidden::<State>().run(|(), _| async move { Ok(()) }))
        .capability(catalog::fixture_hold::<State>().run(
            |FixtureHoldInput { key, .. }, call| async move {
                let state = call.context_arc();
                let id = state.next_id.fetch_add(1, Ordering::Relaxed);
                let (tx, rx) = oneshot::channel();
                state.holds.lock().unwrap().push(HoldEntry {
                    id,
                    key: key.clone(),
                    release: Some(tx),
                });
                let cleanup_state = state.clone();
                let _guard = DropGuard(Some(move || {
                    cleanup_state
                        .holds
                        .lock()
                        .unwrap()
                        .retain(|entry| entry.id != id);
                }));
                tokio::select! {
                    _ = rx => {}
                    _ = call.cancel_token().cancelled() => {}
                }
                Ok(FixtureHoldOutput { key })
            },
        ))
        .capability(catalog::fixture_note::<State>().run(|input, _| async move { Ok(input) }))
        .capability(
            catalog::fixture_pages::<State>().run(|input, _| async move { Ok(build_page(input)) }),
        )
        .capability(catalog::fixture_raw::<State>().run(|input, _| async move { Ok(input) }))
        .capability(catalog::fixture_read::<State>().run(|input, _| async move { Ok(input) }))
        .capability(catalog::fixture_refuse::<State>().run(|(), _| async move {
            fail(FailureRefused::Refused {
                reason: "Refused.".into(),
            })
        }))
        .capability(catalog::fixture_release::<State>().run(
            |FixtureHoldOutput { key }, call| async move {
                let mut holds = call.context().holds.lock().unwrap();
                for entry in holds.iter_mut() {
                    if entry.key == key
                        && let Some(tx) = entry.release.take()
                    {
                        let _ = tx.send(());
                    }
                }
                Ok(())
            },
        ))
        .capability(catalog::fixture_repeat::<State>().run(|input, _| async move { Ok(input) }))
        .capability(catalog::fixture_signal::<State>().run(
            |FixtureSignalInput { key, value }, call| async move {
                let watchers = call.context().watchers.lock().unwrap();
                let mut delivered = 0i64;
                for entry in watchers.iter() {
                    if entry.key == key && entry.sender.send(value.clone()).is_ok() {
                        delivered += 1;
                    }
                }
                Ok(FixtureSignalOutput { delivered })
            },
        ))
        .capability(
            catalog::fixture_starts::<State>().run(|(), call| async move {
                Ok(FixtureStartsOutput {
                    echo: call.context().echo_starts.load(Ordering::Relaxed),
                    ticks: call.context().ticks_starts.load(Ordering::Relaxed),
                })
            }),
        )
        .capability(
            catalog::fixture_switch_set::<State>(|state| state.switch_state.subscribe()).run(
                |FixtureSwitchSetInput { on }, call| async move {
                    let _ = call.context().availability.send(if on {
                        Availability::Available
                    } else {
                        Availability::unavailable("The switch is off.")
                    });
                    let _ = call
                        .context()
                        .switch_state
                        .send(FixtureSwitchSetState { on });
                    Ok(())
                },
            ),
        )
        .capability(
            catalog::fixture_toggle::<State>()
                .availability(|state| state.availability.subscribe())
                .run(|_, _| async move { Ok(()) }),
        )
        .capability(
            catalog::fixture_watching::<State>().run(|(), call| async move {
                let keys = call
                    .context()
                    .watchers
                    .lock()
                    .unwrap()
                    .iter()
                    .map(|entry| entry.key.clone())
                    .collect();
                Ok(FixtureHeldOutput { keys })
            }),
        )
        .event(catalog::fixture_broken::<State>().subscribe(|(), _| {
            stream::iter([
                Ok(Emitted::new(FixtureBrokenPayload { n: 1 })),
                Err(Defect::new("secret internal detail")),
            ])
        }))
        .event(
            catalog::fixture_echoes::<State>()
                .subscribe(|input, _| stream::iter([Ok(Emitted::new(input))])),
        )
        .event(catalog::fixture_secret::<State>().subscribe(|(), _| stream::pending()))
        .event(catalog::fixture_ticks::<State>().subscribe(
            |FixtureTicksInput { count, gap, .. }, sub| {
                sub.context().ticks_starts.fetch_add(1, Ordering::Relaxed);
                let start = after(sub.cursor());
                let items: Vec<_> = (start..=count)
                    .map(|n| {
                        let mut item = Emitted::new(FixtureBrokenPayload { n })
                            .event_id(n.to_string())
                            .cursor(n.to_string());
                        if gap == Some(n) {
                            item = item.truncated();
                        }
                        Ok(item)
                    })
                    .collect();
                stream::iter(items)
            },
        ))
        .event(
            catalog::fixture_watch::<State>().subscribe(|FixtureHoldInput { key, .. }, sub| {
                let state = sub.context_arc();
                let id = state.next_id.fetch_add(1, Ordering::Relaxed);
                let (tx, rx) = mpsc::unbounded_channel();
                state.watchers.lock().unwrap().push(WatchEntry {
                    id,
                    key: key.clone(),
                    sender: tx,
                });
                let cleanup_state = state.clone();
                let guard = DropGuard(Some(move || {
                    cleanup_state
                        .watchers
                        .lock()
                        .unwrap()
                        .retain(|entry| entry.id != id);
                }));
                stream::unfold((rx, key, guard), |(mut rx, key, guard)| async move {
                    let value = rx.recv().await?;
                    Some((
                        Ok(Emitted::new(FixtureSignalInput {
                            key: key.clone(),
                            value,
                        })),
                        (rx, key, guard),
                    ))
                })
            }),
        )
        .build()
        .expect("generated application conforms");

    let context = Arc::new(State::default());
    let http = HttpSurface::new(
        app,
        context,
        HttpOptions {
            base: "/api".into(),
            ..HttpOptions::default()
        },
    );
    let served = acid_cat_core::remote::serve(
        "127.0.0.1:0".parse().expect("valid address"),
        vec![("/api".into(), Arc::new(http))],
    )
    .await
    .expect("HTTP server starts");
    println!("{}/api", served.url());
    std::future::pending::<()>().await;
}
