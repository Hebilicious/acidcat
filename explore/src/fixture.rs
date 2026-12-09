use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use acid_cat_core::{
    App, Application, Availability, Defect, Emitted, FilterOp, Skill, Target, fail,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::sync::{Notify, mpsc, watch};

type Capability = acid_cat_core::Capability<Fixture>;
type Event = acid_cat_core::Event<Fixture>;

#[derive(Default)]
struct Starts {
    echo: AtomicU64,
    ticks: AtomicU64,
}

#[derive(Default)]
struct Holds {
    next: AtomicU64,
    holding: Mutex<HashMap<u64, (String, Arc<Notify>)>>,
}

impl Holds {
    async fn hold(&self, key: String) {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let released = Arc::new(Notify::new());
        self.holding
            .lock()
            .unwrap()
            .insert(id, (key, released.clone()));
        let _forget = Forget(|| {
            self.holding.lock().unwrap().remove(&id);
        });
        released.notified().await;
    }

    fn held(&self) -> Vec<String> {
        let holding = self.holding.lock().unwrap();
        let mut entries: Vec<_> = holding.iter().collect();
        entries.sort_by_key(|(id, _)| **id);
        entries
            .into_iter()
            .map(|(_, (key, _))| key.clone())
            .collect()
    }

    fn release(&self, key: &str) {
        for (held, released) in self.holding.lock().unwrap().values() {
            if held == key {
                released.notify_one();
            }
        }
    }
}

#[derive(Default)]
struct Watchers {
    next: AtomicU64,
    watching: Mutex<HashMap<u64, (String, mpsc::UnboundedSender<String>)>>,
}

impl Watchers {
    fn watching(&self) -> Vec<String> {
        let watching = self.watching.lock().unwrap();
        let mut entries: Vec<_> = watching.iter().collect();
        entries.sort_by_key(|(id, _)| **id);
        entries
            .into_iter()
            .map(|(_, (key, _))| key.clone())
            .collect()
    }

    fn signal(&self, key: &str, value: &str) -> usize {
        self.watching
            .lock()
            .unwrap()
            .values()
            .filter(|(watched, sender)| watched == key && sender.send(value.to_owned()).is_ok())
            .count()
    }
}

struct Forget<F: FnMut()>(F);

impl<F: FnMut()> Drop for Forget<F> {
    fn drop(&mut self) {
        (self.0)();
    }
}

pub struct Fixture {
    switch: watch::Sender<Availability>,
    switch_state: watch::Sender<SwitchState>,
    holds: Holds,
    watchers: Watchers,
    starts: Starts,
}

impl Default for Fixture {
    fn default() -> Self {
        Fixture {
            switch: watch::Sender::new(Availability::Available),
            switch_state: watch::Sender::new(SwitchState { on: true }),
            holds: Holds::default(),
            watchers: Watchers::default(),
            starts: Starts::default(),
        }
    }
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct Text {
    text: String,
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct Reading {
    #[schemars(extend("contentMediaType" = "text/plain"))]
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<Map<String, Value>>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct Key {
    key: String,
}

#[derive(Deserialize, JsonSchema)]
struct Hold {
    key: String,
    #[allow(dead_code)]
    marker: Option<String>,
}

#[derive(Serialize, JsonSchema)]
struct Keys {
    keys: Vec<String>,
}

#[derive(Serialize, JsonSchema)]
struct Tick {
    n: i64,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum Parity {
    Even,
    Odd,
}

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum Tag {
    Three,
    Five,
}

#[derive(Serialize, JsonSchema)]
struct Numbered {
    #[schemars(range(min = 1, max = 100))]
    n: i64,
    parity: Parity,
    tags: Vec<Tag>,
}

impl Numbered {
    fn new(n: i64) -> Self {
        let parity = if n % 2 == 0 {
            Parity::Even
        } else {
            Parity::Odd
        };
        let mut tags = Vec::new();
        if n % 3 == 0 {
            tags.push(Tag::Three);
        }
        if n % 5 == 0 {
            tags.push(Tag::Five);
        }
        Numbered { n, parity, tags }
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(tag = "field", rename_all = "lowercase")]
enum Filter {
    N {
        op: FilterOp,
        #[schemars(length(min = 1), inner(range(min = 1, max = 100)))]
        values: Vec<i64>,
    },
    Parity {
        op: FilterOp,
        #[schemars(length(min = 1))]
        values: Vec<Parity>,
    },
    Tags {
        op: FilterOp,
        #[schemars(length(min = 1))]
        values: Vec<Tag>,
    },
}

impl Filter {
    fn keeps(&self, item: &Numbered) -> bool {
        match self {
            Filter::N { op, values } => op.keeps(values, &item.n),
            Filter::Parity { op, values } => op.keeps(values, &item.parity),
            Filter::Tags { op, values } => op.keeps_list(values, &item.tags),
        }
    }
}

#[derive(Deserialize, JsonSchema)]
struct Pages {
    #[schemars(range(min = 0, max = 100), extend("x-mcp-header" = "Count"))]
    count: i64,
    #[schemars(range(min = 1, max = 10))]
    limit: Option<i64>,
    cursor: Option<String>,
    #[serde(rename = "where")]
    filters: Option<Vec<Filter>>,
}

#[derive(Serialize, JsonSchema)]
struct StartsOutput {
    echo: u64,
    ticks: u64,
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct Repeat {
    items: Vec<String>,
}

#[derive(Serialize, JsonSchema)]
struct ContextOutput {
    caller: String,
    target: String,
    acquired: u64,
    released: u64,
}

#[derive(Serialize, JsonSchema)]
struct ContextPayload {
    caller: String,
    target: String,
}

#[derive(Serialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Page {
    #[schemars(length(max = 10))]
    items: Vec<Numbered>,
    #[schemars(required, extend("type" = ["string", "null"]))]
    next_cursor: Option<String>,
}

fn after(cursor: Option<&str>) -> i64 {
    cursor
        .and_then(|cursor| cursor.parse::<i64>().ok())
        .filter(|position| *position >= 0)
        .map_or(1, |position| position + 1)
}

fn page(
    Pages {
        count,
        limit,
        cursor,
        filters,
    }: Pages,
) -> Page {
    let filters = filters.unwrap_or_default();
    let mut matching = (after(cursor.as_deref())..=count)
        .map(Numbered::new)
        .filter(|item| filters.iter().all(|filter| filter.keeps(item)))
        .peekable();
    let limit = usize::try_from(limit.unwrap_or(10)).unwrap_or_default();
    let items: Vec<Numbered> = matching.by_ref().take(limit).collect();
    let more = matching.peek().is_some();
    Page {
        next_cursor: items.last().filter(|_| more).map(|item| item.n.to_string()),
        items,
    }
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct Watched {
    key: String,
    value: String,
}

#[derive(Deserialize, JsonSchema)]
struct Switch {
    #[schemars(extend("x-mcp-header" = "On"))]
    on: bool,
}

#[derive(Serialize, JsonSchema)]
struct SwitchState {
    on: bool,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(transform = with_no_properties)]
struct Nothing {}

fn with_no_properties(schema: &mut schemars::Schema) {
    schema.insert("properties".into(), Value::Object(Map::new()));
}

#[derive(Serialize, JsonSchema)]
struct Delivered {
    delivered: usize,
}

#[derive(Serialize, JsonSchema)]
#[serde(tag = "_tag")]
enum Refusal {
    Refused { reason: String },
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Fast,
    Slow,
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct Flags {
    mode: Mode,
    #[serde(skip_serializing_if = "Option::is_none")]
    count: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ratio: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    verbose: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    extra: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    steps: Option<Vec<i64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tags: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct Note {
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    loud: Option<bool>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(transparent)]
#[schemars(description = "The note.")]
struct NoteInput(Note);

#[derive(Deserialize, JsonSchema)]
struct Ticks {
    #[schemars(range(min = 0, max = 100))]
    count: i64,
    #[schemars(range(min = 1, max = 100))]
    gap: Option<i64>,
    #[allow(dead_code)]
    #[schemars(extend("x-mcp-header" = "Key"))]
    key: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
struct Watch {
    key: String,
    #[allow(dead_code)]
    marker: Option<String>,
}

const EVERYWHERE: [&str; 4] = ["app", "mcp", "cli", "api"];

fn mcp_target(skill: &str) -> Target {
    Target {
        surfaces: vec!["mcp".into()],
        options: Some(json!({ "mcp": { "skills": [skill] } })),
        ..Target::default()
    }
}

fn fixture_skill(name: &str) -> Skill {
    let directory = crate::repo_root()
        .join("packages/cli/conformance/mcp-skills")
        .join(name);
    Skill::read_dir(name, directory)
        .unwrap_or_else(|error| panic!("skill {name} can be read: {error}"))
}

pub fn fixture_app() -> Arc<Application<Fixture>> {
    App::new()
        .title("Fixture")
        .description("One capability or event for each behavior that acid-cat conform tests.")
        .target("app", ["typescript", "webmcp"])
        .target_with("mcp", mcp_target("fixture-guide"))
        .target_with("mcp-other", mcp_target("fixture-other"))
        .skill(fixture_skill("fixture-guide"))
        .skill(fixture_skill("fixture-other"))
        .target_with(
            "cli",
            Target {
                surfaces: vec!["cli".into()],
                options: Some(json!({
                    "cli": {
                        "aliases": {
                            "say": { "capability": "fixture.echo" },
                            "raw": { "capability": "fixture.raw" },
                            "release": { "capability": "fixture.release" },
                            "held-keys": { "capability": "fixture.held" },
                            "--hello": { "capability": "fixture.echo", "input": { "text": "hello" } },
                            "quick": { "capability": "fixture.flags", "input": { "mode": "fast" } },
                            "fixture": { "capability": "fixture.flags", "input": { "mode": "slow" } },
                            "fixed-note": { "capability": "fixture.note", "input": { "text": "fixed" } },
                            "ticks": { "event": "fixture.ticks", "input": { "count": 2 } },
                            "broken-ticks": { "event": "fixture.broken" },
                            "echoes": { "event": "fixture.echoes" },
                            "notes": { "capability": "fixture.raw" },
                            "notes add": { "capability": "fixture.note" },
                            "notes loud": { "capability": "fixture.note", "input": { "loud": true } },
                            "shout hello": { "capability": "fixture.echo", "input": { "text": "HELLO" } },
                            "pick": { "capability": "fixture.flags", "arguments": ["mode", "label"] },
                            "steps": { "capability": "fixture.flags", "input": { "mode": "fast" }, "arguments": ["steps"] },
                            "ticks-to": { "event": "fixture.ticks", "arguments": ["count"] },
                            "page": { "capability": "fixture.document", "arguments": ["text"] },
                            "read": { "capability": "fixture.read", "arguments": ["text"] },
                            "pages": { "capability": "fixture.pages" }
                        },
                        "default": "quick"
                    }
                })),
                ..Target::default()
            },
        )
        .target("api", ["http"])
        .on_defect(|_, _| {})
        .capability(
            Capability::new("fixture.echo", "Return the input text.")
                .audience(EVERYWHERE)
                .read_only()
                .input::<Text>()
                .output::<Text>()
                .run(|input, call| async move {
                    call.context().starts.echo.fetch_add(1, Ordering::Relaxed);
                    Ok(input)
                }),
        )
        .capability(
            Capability::new("fixture.refuse", "Always return the failure Refused.")
                .audience(EVERYWHERE)
                .failures::<Refusal>()
                .run(|(), _| async move { fail(Refusal::Refused { reason: "No.".into() }) }),
        )
        .capability(
            Capability::new("fixture.crash", "Always fail with a defect.")
                .audience(EVERYWHERE)
                .run(|(), _| async move { Err(Defect::new("secret internal detail").into()) }),
        )
        .capability(
            Capability::new(
                "fixture.hold",
                "Hold until fixture.release releases the key, then return the key. While the call holds, fixture.held gives the key. With a marker, the call writes a file at that path when it starts to hold, and deletes the file when it ends.",
            )
            .audience(EVERYWHERE)
            .input::<Hold>()
            .output::<Key>()
            .run(|Hold { key, .. }, call| async move {
                call.context().holds.hold(key.clone()).await;
                Ok(Key { key })
            }),
        )
        .capability(
            Capability::new(
                "fixture.held",
                "Return the keys of the calls to fixture.hold that hold now.",
            )
            .audience(EVERYWHERE)
            .read_only()
            .output::<Keys>()
            .run(|(), call| async move {
                Ok(Keys {
                    keys: call.context().holds.held(),
                })
            }),
        )
        .capability(
            Capability::new(
                "fixture.note",
                "Return the input. The input schema is a $ref with a description beside it.",
            )
            .audience(["cli"])
            .input::<NoteInput>()
            .output::<Note>()
            .run(|NoteInput(note), _| async move { Ok(note) }),
        )
        .capability(
            Capability::new(
                "fixture.raw",
                "Return the input. The input schema has no top-level properties member.",
            )
            .audience(["cli"])
            .input_schema::<Map<String, Value>>(json!({ "type": "object" }))
            .output_schema::<Map<String, Value>>(json!({ "type": "object" }))
            .run(|input, _| async move { Ok(input) }),
        )
        .capability(
            Capability::new(
                "fixture.document",
                "Return the input text as a plain-text document.",
            )
            .audience(["cli"])
            .read_only()
            .input::<Text>()
            .output_schema::<String>(
                json!({ "type": "string", "contentMediaType": "text/plain" }),
            )
            .run(|Text { text }, _| async move { Ok(text) }),
        )
        .capability(
            Capability::new(
                "fixture.read",
                "Return the input. The text is a plain-text document.",
            )
            .audience(["cli"])
            .read_only()
            .input::<Reading>()
            .output::<Reading>()
            .run(|reading, _| async move { Ok(reading) }),
        )
        .capability(
            Capability::new(
                "fixture.pages",
                "Return the page of the items n = 1 to count that match where, after the cursor. A page has limit items, 10 by default. Its nextCursor is String(n) of its last item, or null on the last page.",
            )
            .audience(["mcp", "cli", "api"])
            .read_only()
            .input::<Pages>()
            .output::<Page>()
            .run(|input, _| async move { Ok(page(input)) }),
        )
        .capability(
            Capability::new(
                "fixture.release",
                "Release the calls to fixture.hold that hold the key.",
            )
            .audience(EVERYWHERE)
            .input::<Key>()
            .run(|Key { key }, call| async move {
                call.context().holds.release(&key);
                Ok(())
            }),
        )
        .capability(
            Capability::new("fixture.hidden", "Only the app target can use this capability.")
                .audience(["app"])
                .run(|(), _| async move { Ok(()) }),
        )
        .capability(
            Capability::new("fixture.toggle", "Available only while the switch is on.")
                .audience(EVERYWHERE)
                .input::<Nothing>()
                .availability(|context: &Fixture| context.switch.subscribe())
                .run(|_, _| async move { Ok(()) }),
        )
        .capability(
            Capability::new(
                "fixture.switch.set",
                "Turn the switch on or off. The switch controls the availability of fixture.toggle.",
            )
            .audience(EVERYWHERE)
            .destructive(true)
            .idempotent(true)
            .input::<Switch>()
            .state(|context: &Fixture| context.switch_state.subscribe())
            .run(|Switch { on }, call| async move {
                call.context().switch.send_replace(if on {
                    Availability::Available
                } else {
                    Availability::unavailable("The switch is off.")
                });
                call.context().switch_state.send_replace(SwitchState { on });
                Ok(())
            }),
        )
        .capability(
            Capability::new(
                "fixture.flags",
                "Return the input. The input has one property for each kind of command-line flag.",
            )
            .audience(["cli"])
            .input::<Flags>()
            .output::<Flags>()
            .run(|input, _| async move { Ok(input) }),
        )
        .capability(
            Capability::new(
                "fixture.signal",
                "Give an occurrence of fixture.watch to each subscription that watches the key. Return the number of these subscriptions.",
            )
            .audience(EVERYWHERE)
            .destructive(false)
            .idempotent(false)
            .input::<Watched>()
            .output::<Delivered>()
            .run(|Watched { key, value }, call| async move {
                Ok(Delivered {
                    delivered: call.context().watchers.signal(&key, &value),
                })
            }),
        )
        .capability(
            Capability::new(
                "fixture.watching",
                "Return the keys of the subscriptions to fixture.watch that are active now.",
            )
            .audience(EVERYWHERE)
            .read_only()
            .output::<Keys>()
            .run(|(), call| async move {
                Ok(Keys {
                    keys: call.context().watchers.watching(),
                })
            }),
        )
        .capability(
            Capability::new(
                "fixture.starts",
                "Return how many times fixture.echo and fixture.ticks have started.",
            )
            .audience(EVERYWHERE)
            .read_only()
            .output::<StartsOutput>()
            .run(|(), call| async move {
                Ok(StartsOutput {
                    echo: call.context().starts.echo.load(Ordering::Relaxed),
                    ticks: call.context().starts.ticks.load(Ordering::Relaxed),
                })
            }),
        )
        .capability(
            Capability::new(
                "fixture.repeat",
                "Return the input. The items property is a required repeated flag.",
            )
            .audience(["cli"])
            .input::<Repeat>()
            .output::<Repeat>()
            .run(|input, _| async move { Ok(input) }),
        )
        .capability(
            Capability::new(
                "fixture.context",
                "Return the caller, target, and per-request context counts.",
            )
            .audience(EVERYWHERE)
            .read_only()
            .output::<ContextOutput>()
            .run(|(), call| async move {
                Ok(ContextOutput {
                    caller: String::new(),
                    target: call.target().to_owned(),
                    acquired: 0,
                    released: 0,
                })
            }),
        )
        .event(
            Event::new(
                "fixture.ticks",
                "Give the occurrences n = 1 to count, with the eventId and the cursor String(n), then end. With a cursor c, start at c + 1. With a gap g, the occurrence n = g has truncated: true, as if the source skipped occurrences before it. The key changes nothing: it gives the subscriptions of each test their own input.",
            )
            .audience(EVERYWHERE)
            .input::<Ticks>()
            .payload::<Tick>()
            .subscribe(|Ticks { count, gap, .. }, subscription| {
                subscription
                    .context()
                    .starts
                    .ticks
                    .fetch_add(1, Ordering::Relaxed);
                let first = after(subscription.cursor());
                futures::stream::iter((first..=count).map(move |n| {
                    let tick = Emitted::new(Tick { n })
                        .event_id(n.to_string())
                        .cursor(n.to_string());
                    Ok(if Some(n) == gap {
                        tick.truncated()
                    } else {
                        tick
                    })
                }))
            }),
        )
        .event(
            Event::new(
                "fixture.watch",
                "Give an occurrence each time that fixture.signal gets the key. Never end. With a marker, write a file at that path when the subscription starts, and delete the file when it ends.",
            )
            .audience(EVERYWHERE)
            .input::<Watch>()
            .payload::<Watched>()
            .subscribe(|Watch { key, .. }, subscription| {
                let context = subscription.context_arc();
                async_stream::stream! {
                    let (sender, mut values) = mpsc::unbounded_channel();
                    let id = context.watchers.next.fetch_add(1, Ordering::Relaxed);
                    context.watchers.watching.lock().unwrap().insert(id, (key.clone(), sender));
                    let _forget = Forget(|| { context.watchers.watching.lock().unwrap().remove(&id); });
                    while let Some(value) = values.recv().await {
                        yield Ok(Emitted::new(Watched { key: key.clone(), value }));
                    }
                }
            }),
        )
        .event(
            Event::new(
                "fixture.broken",
                "Give the occurrence n = 1, then fail with a defect.",
            )
            .audience(EVERYWHERE)
            .payload::<Tick>()
            .subscribe(|(), _| {
                futures::stream::iter([
                    Ok(Emitted::new(Tick { n: 1 })),
                    Err(Defect::new("secret internal detail")),
                ])
            }),
        )
        .event(
            Event::new(
                "fixture.echoes",
                "Give one occurrence whose data is the input, then end.",
            )
            .audience(["cli"])
            .input_schema::<Map<String, Value>>(json!({ "type": "object" }))
            .payload_schema::<Map<String, Value>>(json!({ "type": "object" }))
            .subscribe(|input, _| futures::stream::iter([Ok(Emitted::new(input))])),
        )
        .event(
            Event::new(
                "fixture.secret",
                "Only the app target can follow this event. It never gives an occurrence.",
            )
            .audience(["app"])
            .subscribe(|(), _| futures::stream::pending()),
        )
        .event(
            Event::new(
                "fixture.context.stream",
                "Give one occurrence with the caller and the target of the subscription, then end.",
            )
            .audience(EVERYWHERE)
            .payload::<ContextPayload>()
            .subscribe(|(), subscription| {
                let payload = ContextPayload {
                    caller: String::new(),
                    target: subscription.target().to_owned(),
                };
                futures::stream::iter([Ok(Emitted::new(payload))])
            }),
        )
        .build()
        .unwrap_or_else(|problems| panic!("fixture app does not conform: {problems:?}"))
}
