use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use acid_cat_core::{
    App, Application, AttachmentPutInput, Availability, CallFailure, CapabilityDefinition, Defect,
    Emitted, EventDefinition, FilterOp, Kind, Provider, Skill, Target, Verdict, fail, fail_call,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::sync::{Notify, mpsc, watch};
use tokio_util::sync::CancellationToken;

#[path = "format.rs"]
mod format;

type Capability = acid_cat_core::Capability<Fixture>;
type Event = acid_cat_core::Event<Fixture>;

#[derive(Default)]
struct Starts {
    echo: AtomicU64,
    ticks: AtomicU64,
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

impl Fixture {
    pub fn blocking() -> Self {
        Fixture {
            holds: Holds {
                blocks_its_thread: true,
                ..Holds::default()
            },
            ..Fixture::default()
        }
    }
}

#[derive(Default)]
struct Holds {
    next: AtomicU64,
    holding: Mutex<HashMap<u64, (String, Arc<Notify>)>>,
    blocks_its_thread: bool,
}

impl Holds {
    async fn hold(&self, key: String, marker: Option<String>, cancel: CancellationToken) {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let released = Arc::new(Notify::new());
        self.holding
            .lock()
            .unwrap()
            .insert(id, (key, released.clone()));
        let _forget = Forget(|| {
            self.holding.lock().unwrap().remove(&id);
        });
        if self.blocks_its_thread {
            block_its_thread(&cancel, marker);
        }
        let _marker = marker.map(MarkerFileWhileAlive::write);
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

fn block_its_thread(cancel: &CancellationToken, marker: Option<String>) -> ! {
    let _cancelled = marker
        .as_deref()
        .map(|path| write_cancel_marker_then_hold_interrupt(cancel, path));
    let _marker = marker.map(MarkerFileWhileAlive::write);
    loop {
        std::thread::park();
    }
}

struct CancelMarkerThenHoldInterrupt {
    marker: String,
}

#[cfg(unix)]
static INTERRUPTS: std::sync::OnceLock<(Mutex<usize>, std::sync::Condvar)> =
    std::sync::OnceLock::new();

#[cfg(unix)]
pub fn has_interrupt_counter() -> bool {
    INTERRUPTS.get().is_some()
}

#[cfg(unix)]
pub fn count_interrupts() {
    let (listening, listens) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("the runtime of the interrupts starts");
        runtime.block_on(async {
            let mut interrupts =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt())
                    .expect("the fixture listens to interrupts");
            let (count, changed) =
                INTERRUPTS.get_or_init(|| (Mutex::new(0), std::sync::Condvar::new()));
            let _ = listening.send(());
            while interrupts.recv().await.is_some() {
                *count.lock().unwrap() += 1;
                changed.notify_all();
            }
        });
    });
    let _ = listens.recv();
}

#[cfg(unix)]
pub fn wait_for_interrupts(count: usize) {
    let Some((seen, changed)) = INTERRUPTS.get() else {
        return;
    };
    let test = parent_process();
    let mut seen = seen.lock().unwrap();
    while *seen < count && parent_process() == test {
        seen = changed
            .wait_timeout(seen, std::time::Duration::from_millis(5))
            .unwrap()
            .0;
    }
}

// tokio_util wakes this waker inside the `cancel` of the token, so it holds that `cancel` while it waits.
impl std::task::Wake for CancelMarkerThenHoldInterrupt {
    fn wake(self: Arc<Self>) {
        #[cfg(unix)]
        wait_for_interrupts(1);
        let _ = std::fs::write(format!("{}.cancelled", self.marker), "");
        #[cfg(unix)]
        wait_for_interrupts(2);
    }
}

fn write_cancel_marker_then_hold_interrupt(
    cancel: &CancellationToken,
    marker: &str,
) -> std::pin::Pin<Box<tokio_util::sync::WaitForCancellationFutureOwned>> {
    let mut cancelled = Box::pin(cancel.clone().cancelled_owned());
    let waker = std::task::Waker::from(Arc::new(CancelMarkerThenHoldInterrupt {
        marker: marker.to_owned(),
    }));
    if cancelled
        .as_mut()
        .poll(&mut std::task::Context::from_waker(&waker))
        .is_ready()
    {
        waker.wake();
    }
    cancelled
}

#[cfg(unix)]
fn parent_process() -> u32 {
    std::os::unix::process::parent_id()
}

struct MarkerFileWhileAlive(String);

impl MarkerFileWhileAlive {
    fn write(path: String) -> MarkerFileWhileAlive {
        let _ = std::fs::write(&path, "");
        MarkerFileWhileAlive(path)
    }
}

impl Drop for MarkerFileWhileAlive {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[derive(Deserialize)]
struct AttachmentInspectInput {
    file: String,
    #[serde(default)]
    keep: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentInspectOutput {
    name: String,
    media_type: String,
    size: u64,
    sha256: String,
}

#[derive(Serialize)]
#[serde(tag = "_tag")]
enum AttachmentUnavailableFailure {
    AttachmentUnavailable {},
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentProduceInput {
    text: String,
    media_type: Option<String>,
}

#[derive(Serialize)]
struct AttachmentProduceOutput {
    file: String,
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
enum GuardKind {
    Unauthenticated,
    Forbidden,
    RateLimited,
}

impl GuardKind {
    fn into_kind(self) -> Kind {
        match self {
            GuardKind::Unauthenticated => Kind::Unauthenticated,
            GuardKind::Forbidden => Kind::Forbidden,
            GuardKind::RateLimited => Kind::RateLimited,
        }
    }
}

#[derive(Deserialize, JsonSchema)]
struct GuardInput {
    kind: GuardKind,
    #[serde(rename = "retryAfterSeconds")]
    retry_after_seconds: Option<u64>,
}

#[derive(Deserialize, JsonSchema)]
struct Check {
    path: String,
    strict: Option<bool>,
}

#[derive(Serialize, JsonSchema)]
struct Report {
    passed: bool,
    path: String,
    #[schemars(range(min = 1))]
    line: i64,
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct Text {
    text: String,
}

#[derive(Deserialize, JsonSchema)]
struct FormatInput {
    #[schemars(extend("contentMediaType" = "text/plain"))]
    text: String,
    path: Option<String>,
    check: Option<bool>,
}

#[derive(Serialize, JsonSchema)]
struct FormatOutput {
    changed: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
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
    #[schemars(required, extend("type" = ["string", "null"]))]
    note: Option<String>,
    parity: Parity,
    tags: Vec<Tag>,
}

impl Numbered {
    fn new(n: i64) -> Self {
        let note = (n % 4 == 0).then(|| "four".to_owned());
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
        Numbered {
            n,
            note,
            parity,
            tags,
        }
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
    Note {
        op: FilterOp,
        #[schemars(length(min = 1))]
        values: Vec<Option<String>>,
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
            Filter::Note { op, values } => op.keeps(values, &item.note),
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
    /// Each filter keeps the items whose field is or contains one of the values (op =), or none of the values (op !=).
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

#[derive(Clone, Serialize, JsonSchema)]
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
    /// Number of items.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(extend("default" = 1048576))]
    count: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ratio: Option<f64>,
    /// Display label.
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(extend("default" = false))]
    verbose: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    extra: Option<Map<String, Value>>,
    /// Step numbers.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(extend("default" = []))]
    steps: Option<Vec<i64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tags: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum EndpointMode {
    Direct,
    Gate,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[schemars(title = "Endpoint")]
struct FlagsetsEndpoint {
    /// Target endpoint address.
    address: String,
    /// Connection mode.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(extend("default" = "direct"))]
    mode: Option<EndpointMode>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
struct FlagsetsWebhook {
    /// Client certificate path.
    #[schemars(extend("contentMediaType" = "text/plain"))]
    cert: String,
    /// Client key path.
    key: String,
    /// Minimum lease duration in milliseconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    min_ttl_ms: Option<i64>,
    /// Webhook tags.
    #[serde(skip_serializing_if = "Option::is_none")]
    tags: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct Flagsets {
    /// Display label.
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
    /// Plain-text note.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(extend("contentMediaType" = "text/plain"))]
    note: Option<String>,
    endpoint: FlagsetsEndpoint,
    #[serde(skip_serializing_if = "Option::is_none")]
    webhook: Option<FlagsetsWebhook>,
}

#[derive(Serialize, Deserialize, JsonSchema)]
struct Note {
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    loud: Option<bool>,
}

// schemars writes a transparent newtype as the `$ref` of the wrapped type with the description beside it.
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
    marker: Option<String>,
}

const EVERYWHERE: [&str; 4] = ["app", "mcp", "cli", "api"];
fn cli_target(settings: Value) -> Target {
    Target {
        surfaces: vec!["cli".into()],
        options: Some(json!({ "cli": settings })),
        ..Target::default()
    }
}

trait ForwardedWhenGiven {
    fn capability_forwarded_when_given<X, O, F>(
        self,
        provider: &Option<Arc<dyn Provider>>,
        capability: CapabilityDefinition<Fixture, X, O, F>,
    ) -> Self;
    fn event_forwarded_when_given<X, P>(
        self,
        provider: &Option<Arc<dyn Provider>>,
        event: EventDefinition<Fixture, X, P>,
    ) -> Self;
}

impl ForwardedWhenGiven for App<Fixture> {
    fn capability_forwarded_when_given<X, O, F>(
        self,
        provider: &Option<Arc<dyn Provider>>,
        capability: CapabilityDefinition<Fixture, X, O, F>,
    ) -> Self {
        match provider.clone() {
            Some(provider) => self.capability(capability.forward(move |_| provider.clone())),
            None => self.capability(capability),
        }
    }

    fn event_forwarded_when_given<X, P>(
        self,
        provider: &Option<Arc<dyn Provider>>,
        event: EventDefinition<Fixture, X, P>,
    ) -> Self {
        match provider.clone() {
            Some(provider) => self.event(event.forward(move |_| provider.clone())),
            None => self.event(event),
        }
    }
}

fn mcp_target(skill: &str) -> Target {
    Target {
        surfaces: vec!["mcp".into()],
        options: Some(json!({ "mcp": { "skills": [skill] } })),
        ..Target::default()
    }
}

fn fixture_skill(skills_dir: &Path, name: &str) -> Skill {
    Skill::read_dir(name, skills_dir.join(name))
        .unwrap_or_else(|error| panic!("the files of the skill {name} can be read: {error}"))
}

pub fn fixture(skills_dir: &Path) -> Arc<Application<Fixture>> {
    fixture_forwarded_to(skills_dir, None)
}

pub fn fixture_forwarded_to(
    skills_dir: &Path,
    provider: Option<Arc<dyn Provider>>,
) -> Arc<Application<Fixture>> {
    App::new()
        .title("Fixture")
        .description("One capability or event for each behavior that acid-cat conform tests.")
        .target("app", ["typescript", "webmcp"])
        .target_with("mcp", mcp_target("fixture-guide"))
        .target_with("mcp-other", mcp_target("fixture-other"))
        .skill(fixture_skill(skills_dir, "fixture-guide"))
        .skill(fixture_skill(skills_dir, "fixture-other"))
        .target_with(
            "cli-renamed",
            cli_target(json!({ "generic": { "callCapability": "call", "listCatalog": "ls", "watchEvent": "follow" } })),
        )
        .target_with(
            "cli-hidden",
            cli_target(json!({
                "aliases": { "ticks": { "event": "fixture.ticks" } },
                "generic": { "watchEvent": false, "help": false }
            })),
        )
        .target_with(
            "cli-bare",
            cli_target(json!({
                "aliases": { "raw": { "capability": "fixture.raw" }, "ticks": { "event": "fixture.ticks" } },
                "generic": false
            })),
        )
        .target_with(
            "cli",
            Target {
                surfaces: vec!["cli".into()],
                options: Some(json!({
                    "cli": {
                        "flagCase": "any",
                        "preferredViews": { "fixture.format": ["source", "quoted"] },
                        "aliases": {
                            "check": { "capability": "fixture.check", "arguments": ["path"] },
                            "format": { "capability": "fixture.format", "arguments": ["text"] },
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
                            "review": { "capability": "fixture.flags", "input": { "mode": "fast" }, "arguments": ["label"] },
                            "review record": { "capability": "fixture.echo", "arguments": ["text"] },
                            "fmt": { "capability": "fixture.repeat", "arguments": ["items"] },
                            "ticks-to": { "event": "fixture.ticks", "arguments": ["count"] },
                            "page": { "capability": "fixture.document", "arguments": ["text"] },
                            "read": { "capability": "fixture.read", "arguments": ["text"] },
                            "pages": { "capability": "fixture.pages" },
                            "list": { "capability": "fixture.pages" },
                            "flagsets": { "capability": "fixture.flagsets" },
                            "flagsets-fixed": { "capability": "fixture.flagsets", "input": { "label": "fixed", "note": "fixed", "endpoint": { "address": "tcp://fixed" } } }
                        },
                        "flagSets": {
                            "fixture.flagsets": {
                                "endpoint": { "primary": "address" },
                                "webhook": {}
                            }
                        },
                        "default": "quick"
                    }
                })),
                ..Target::default()
            },
        )
        .target("api", ["http", "capnp"])
        .on_defect(|_, _| {})
        .capability_forwarded_when_given(
            &provider,
            Capability::new("fixture.check", "Check a file and report the line of the finding.")
                .audience(EVERYWHERE)
                .input_property_audience("strict", ["cli"])
                .views(json!({"line": {"select": "/line", "contentMediaType": "application/json"}}))
                .input::<Check>()
                .output::<Report>()
                .check(|Check { path, strict }, _| async move {
                    let report = Report {
                        passed: path == "good" || (path == "warning" && !strict.unwrap_or(false)),
                        line: if path == "invalid" { 0 } else { 1 },
                        path,
                    };
                    Ok(if report.passed || report.path == "ordinary" {
                        Verdict::Positive(report)
                    } else {
                        Verdict::Negative(report)
                    })
                }),
        )
        .capability_forwarded_when_given(
            &provider,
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
        .capability_forwarded_when_given(
            &provider,
            Capability::new("fixture.refuse", "Always return the failure Refused.")
                .audience(EVERYWHERE)
                .failures::<Refusal>()
                .run(|(), _| async move { fail(Refusal::Refused { reason: "No.".into() }) }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new("fixture.crash", "Always fail with a defect.")
                .audience(EVERYWHERE)
                .run(|(), _| async move { Err(Defect::new("secret internal detail").into()) }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new(
                "fixture.guard",
                "End with the requested call failure kind: unauthenticated, forbidden or rate-limited.",
            )
            .audience(EVERYWHERE)
            .input::<GuardInput>()
            .run(|GuardInput { kind, retry_after_seconds }, _| async move {
                let kind = kind.into_kind();
                let mut failure = CallFailure::new(
                    kind,
                    format!("Guard rejected with {}.", kind.as_str()),
                );
                if let Some(seconds) = retry_after_seconds {
                    failure = failure.with_retry_after_seconds(seconds);
                }
                fail_call(failure)
            }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new(
                "fixture.hold",
                "Hold until fixture.release releases the key, then return the key. While the call holds, fixture.held gives the key. With a marker, the call writes a file at that path when it starts to hold, and deletes the file when it ends.",
            )
            .audience(EVERYWHERE)
            .input::<Hold>()
            .output::<Key>()
            .run(|Hold { key, marker }, call| async move {
                call.context()
                    .holds
                    .hold(key.clone(), marker, call.cancel_token().clone())
                    .await;
                Ok(Key { key })
            }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new(
                "fixture.finish",
                "Hold until cancelled or fixture.release releases the key, then return the key cleanly.",
            )
            .audience(["api"])
            .finish_after_cancel()
            .input::<Key>()
            .output::<Key>()
            .run(|Key { key }, call| async move {
                let cancel = call.cancel_token().clone();
                tokio::select! {
                    _ = call.context().holds.hold(key.clone(), None, cancel.clone()) => {}
                    _ = cancel.cancelled() => {}
                }
                Ok(Key { key })
            }),
        )
        .capability_forwarded_when_given(
            &provider,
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
        .capability_forwarded_when_given(
            &provider,
            Capability::new(
                "fixture.note",
                "Return the input. The input schema is a $ref with a description beside it.",
            )
            .audience(["cli", "mcp"])
            .input_property_audience("loud", ["cli"])
            .input::<NoteInput>()
            .output::<Note>()
            .run(|NoteInput(note), _| async move { Ok(note) }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new(
                "fixture.raw",
                "Return the input. The input schema has no top-level properties member.",
            )
            .audience(["cli", "cli-renamed", "cli-hidden", "cli-bare"])
            .input_schema::<Map<String, Value>>(json!({ "type": "object" }))
            .output_schema::<Map<String, Value>>(json!({ "type": "object" }))
            .run(|input, _| async move { Ok(input) }),
        )
        .capability_forwarded_when_given(
            &provider,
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
        .capability_forwarded_when_given(
            &provider,
            Capability::new(
                "fixture.format",
                "Replace tabs with two spaces in source text.",
            )
            .audience(["cli", "mcp", "api"])
            .input::<FormatInput>()
            .output::<FormatOutput>()
            .views(json!({
                "source": { "select": "/text", "contentMediaType": "text/plain" },
                "quoted": { "select": "/text", "contentMediaType": "application/json" },
                "paths": { "select": "/changed", "contentMediaType": "application/json" },
                "first": { "select": "/changed/0", "contentMediaType": "text/plain" }
            }))
            .failures::<Refusal>()
            .run(|input, _| async move {
                match format::format_source(input.text, input.path, input.check) {
                    Ok((changed, text)) => Ok(FormatOutput { changed, text }),
                    Err(reason) => fail(Refusal::Refused { reason: reason.into() }),
                }
            }),
        )
        .capability_forwarded_when_given(
            &provider,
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
        .capability_forwarded_when_given(
            &provider,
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
        .capability_forwarded_when_given(
            &provider,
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
        .capability_forwarded_when_given(
            &provider,
            Capability::new("fixture.hidden", "Only the app target can use this capability.")
                .audience(["app"])
                .run(|(), _| async move { Ok(()) }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new("fixture.toggle", "Available only while the switch is on.")
                .audience(EVERYWHERE)
                .input::<Nothing>()
                .availability(|context: &Fixture| context.switch.subscribe())
                .run(|_, _| async move { Ok(()) }),
        )
        .capability_forwarded_when_given(
            &provider,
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
        .capability_forwarded_when_given(
            &provider,
            Capability::new(
                "fixture.flags",
                "Return the input. The input has one property for each kind of command-line flag.",
            )
            .audience(["cli"])
            .input::<Flags>()
            .output::<Flags>()
            .run(|input, _| async move { Ok(input) }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new(
                "fixture.flagsets",
                "Return the input. The endpoint and webhook properties are command-line flag sets.",
            )
            .audience(["cli"])
            .input::<Flagsets>()
            .output::<Flagsets>()
            .run(|input, _| async move { Ok(input) }),
        )
        .capability_forwarded_when_given(
            &provider,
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
        .capability_forwarded_when_given(
            &provider,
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
        .capability_forwarded_when_given(
            &provider,
            Capability::new(
                "fixture.attachment.inspect",
                "Read an attachment and return its metadata and SHA-256 digest.",
            )
            .audience(EVERYWHERE)
            .read_only()
            .input_schema::<AttachmentInspectInput>(json!({
                "type": "object",
                "required": ["file"],
                "properties": {
                    "file": { "type": "string", "minLength": 1, "maxLength": 128, "format": "acidcat-attachment" },
                    "keep": { "type": "boolean" }
                }
            }))
            .output_schema::<AttachmentInspectOutput>(json!({
                "type": "object",
                "required": ["name", "mediaType", "size", "sha256"],
                "properties": {
                    "name": { "type": "string" },
                    "mediaType": { "type": "string" },
                    "size": { "type": "integer", "minimum": 0 },
                    "sha256": { "type": "string" }
                }
            }))
            .failure_schemas::<AttachmentUnavailableFailure, _>([(
                "AttachmentUnavailable",
                json!({
                    "type": "object",
                    "required": ["_tag"],
                    "properties": { "_tag": { "type": "string", "const": "AttachmentUnavailable" } }
                }),
            )])
            .run(|AttachmentInspectInput { file, keep }, call| async move {
                let Some(attachment) = call.attachments().get(&file).await? else {
                    return fail(AttachmentUnavailableFailure::AttachmentUnavailable {});
                };
                let meta = attachment.meta.clone();
                let bytes = attachment.read_all().await?;
                if keep {
                    call.attachments().keep(&file).await?;
                }
                Ok(AttachmentInspectOutput {
                    name: meta.name,
                    media_type: meta.media_type,
                    size: bytes.len() as u64,
                    sha256: meta.sha256.unwrap_or_default(),
                })
            }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new(
                "fixture.attachment.produce",
                "Store text as a retained attachment and return its handle.",
            )
            .audience(EVERYWHERE)
            .input_schema::<AttachmentProduceInput>(json!({
                "type": "object",
                "required": ["text"],
                "properties": {
                    "text": { "type": "string" },
                    "mediaType": { "type": "string" }
                }
            }))
            .output_schema::<AttachmentProduceOutput>(json!({
                "type": "object",
                "required": ["file"],
                "properties": {
                    "file": { "type": "string", "minLength": 1, "maxLength": 128, "format": "acidcat-attachment" }
                }
            }))
            .run(|AttachmentProduceInput { text, media_type }, call| async move {
                let meta = call
                    .attachments()
                    .put(
                        AttachmentPutInput::from_bytes(text.into_bytes())
                            .name("output.txt")
                            .media_type(media_type.unwrap_or_else(|| "text/plain".to_owned())),
                    )
                    .await?;
                Ok(AttachmentProduceOutput { file: meta.handle })
            }),
        )
        .capability_forwarded_when_given(
            &provider,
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
        .capability_forwarded_when_given(
            &provider,
            Capability::new(
                "fixture.repeat",
                "Return the input. The items property is a required repeated flag.",
            )
            .audience(["cli"])
            .input::<Repeat>()
            .output::<Repeat>()
            .run(|input, _| async move { Ok(input) }),
        )
        .event_forwarded_when_given(
            &provider,
            Event::new(
                "fixture.ticks",
                "Give the occurrences n = 1 to count, with the eventId and the cursor String(n), then end. With a cursor c, start at c + 1. With a gap g, the occurrence n = g has truncated: true, as if the source skipped occurrences before it. The key changes nothing: it gives the subscriptions of each test their own input.",
            )
            .audience(["app", "mcp", "cli", "api", "cli-renamed", "cli-hidden", "cli-bare"])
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
        .event_forwarded_when_given(
            &provider,
            Event::new(
                "fixture.watch",
                "Give an occurrence each time that fixture.signal gets the key. Never end. With a marker, write a file at that path when the subscription starts, and delete the file when it ends.",
            )
            .audience(EVERYWHERE)
            .input::<Watch>()
            .payload::<Watched>()
            .subscribe(|Watch { key, marker }, subscription| {
                let context = subscription.context_arc();
                let cancel = subscription.cancel_token().clone();
                async_stream::stream! {
                    if context.holds.blocks_its_thread {
                        block_its_thread(&cancel, marker);
                    }
                    let (sender, mut values) = mpsc::unbounded_channel();
                    let id = context.watchers.next.fetch_add(1, Ordering::Relaxed);
                    context.watchers.watching.lock().unwrap().insert(id, (key.clone(), sender));
                    let _forget = Forget(|| { context.watchers.watching.lock().unwrap().remove(&id); });
                    let _marker = marker.map(MarkerFileWhileAlive::write);
                    while let Some(value) = values.recv().await {
                        yield Ok(Emitted::new(Watched { key: key.clone(), value }));
                    }
                }
            }),
        )
        .event_forwarded_when_given(
            &provider,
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
        .event_forwarded_when_given(
            &provider,
            Event::new(
                "fixture.guarded",
                "Refuse to start with the requested call failure kind: unauthenticated, forbidden or rate-limited.",
            )
            .audience(EVERYWHERE)
            .input::<GuardInput>()
            .try_subscribe(|GuardInput { kind, retry_after_seconds }, _| {
                let kind = kind.into_kind();
                let mut failure = CallFailure::new(
                    kind,
                    format!("Guard rejected event with {}.", kind.as_str()),
                );
                if let Some(seconds) = retry_after_seconds {
                    failure = failure.with_retry_after_seconds(seconds);
                }
                Err::<futures::stream::Empty<Result<Emitted<acid_cat_core::NoPayload>, Defect>>, _>(
                    failure,
                )
            }),
        )
        .event_forwarded_when_given(
            &provider,
            Event::new(
                "fixture.echoes",
                "Give one occurrence whose data is the input, then end.",
            )
            .audience(["cli"])
            .input_schema::<Map<String, Value>>(json!({ "type": "object" }))
            .payload_schema::<Map<String, Value>>(json!({ "type": "object" }))
            .subscribe(|input, _| futures::stream::iter([Ok(Emitted::new(input))])),
        )
        .event_forwarded_when_given(
            &provider,
            Event::new(
                "fixture.secret",
                "Only the app target can follow this event. It never gives an occurrence.",
            )
            .audience(["app"])
            .subscribe(|(), _| futures::stream::pending()),
        )
        .build()
        .unwrap_or_else(|problems| panic!("the fixture does not conform: {problems:?}"))
}
