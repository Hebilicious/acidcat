#[path = "../tests/fixture_settings/mod.rs"]
mod fixture_settings;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use acid_cat_core::{
    App, Application, AttachmentPutInput, Availability, CallFailure, CapabilityDefinition, Defect,
    Emitted, EventDefinition, FilterOp, Kind, MemoryAttachmentStore, Provider, Skill, Target, fail,
    fail_call,
};

type Capability = acid_cat_core::Capability<Fixture>;
type Event = acid_cat_core::Event<Fixture>;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::sync::{Notify, mpsc, watch};
use tokio_util::sync::CancellationToken;

#[derive(Default)]
struct Starts {
    echo: AtomicU64,
    ticks: AtomicU64,
}

#[derive(Default)]
struct ContextCounts {
    acquired: AtomicU64,
    released: AtomicU64,
}

struct ContextGuard(Arc<ContextCounts>);

impl Drop for ContextGuard {
    fn drop(&mut self) {
        self.0.released.fetch_add(1, Ordering::SeqCst);
    }
}

struct RequestContext {
    caller: String,
    context_counts: Arc<ContextCounts>,
    _context_guard: ContextGuard,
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

/// Write the marker, then block the thread of the runtime for good, as a call or a subscription that ignores
/// cancellation does.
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

/// With `FIXTURE_HOLD_FIRST_INTERRUPT_UNTIL_SECOND`, the number of interrupts that have reached the process, so that the
/// fixture holds the cancellation of the first interrupt until the second interrupt has come.
#[cfg(unix)]
static INTERRUPTS: std::sync::OnceLock<(Mutex<usize>, std::sync::Condvar)> =
    std::sync::OnceLock::new();

/// Count the interrupts on a thread with its own runtime. The runtime of the command line cannot tell the interrupts to
/// its listeners while a call blocks its threads, and this runtime tells them to every listener of the process.
#[cfg(unix)]
fn count_interrupts() {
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

/// Wait until `count` interrupts have reached the process, or until the test process ends, so that a test that stops
/// early leaves no process behind.
#[cfg(unix)]
fn wait_for_interrupts(count: usize) {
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

#[cfg(not(unix))]
fn parent_process() -> u32 {
    0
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

impl<F: FnMut()> Drop for Forget<F> {
    fn drop(&mut self) {
        (self.0)();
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

/// The input of fixture.note. schemars writes a transparent newtype as the `$ref` of the type that it wraps, with the
/// description beside it.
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

fn fixture_skill(name: &str) -> Skill {
    let directory = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../cli/conformance/mcp-skills/"
    );
    Skill::read_dir(name, format!("{directory}{name}"))
        .unwrap_or_else(|error| panic!("the files of the skill {name} can be read: {error}"))
}

pub fn fixture() -> Arc<Application<Fixture>> {
    fixture_forwarded_to(None)
}

fn fixture_forwarded_to(provider: Option<Arc<dyn Provider>>) -> Arc<Application<Fixture>> {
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
            Capability::new("fixture.held", "Return the keys of the calls to fixture.hold that hold now.")
                .audience(EVERYWHERE)
                .read_only()
                .output::<Keys>()
                .run(|(), call| async move { Ok(Keys { keys: call.context().holds.held() }) }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new("fixture.note", "Return the input. The input schema is a $ref with a description beside it.")
                .audience(["cli"])
                .input::<NoteInput>()
                .output::<Note>()
                .run(|NoteInput(note), _| async move { Ok(note) }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new("fixture.raw", "Return the input. The input schema has no top-level properties member.")
                .audience(["cli"])
                .input_schema::<Map<String, Value>>(json!({ "type": "object" }))
                .output_schema::<Map<String, Value>>(json!({ "type": "object" }))
                .run(|input, _| async move { Ok(input) }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new("fixture.document", "Return the input text as a plain-text document.")
                .audience(["cli"])
                .read_only()
                .input::<Text>()
                .output_schema::<String>(json!({ "type": "string", "contentMediaType": "text/plain" }))
                .run(|Text { text }, _| async move { Ok(text) }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new("fixture.read", "Return the input. The text is a plain-text document.")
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
            Capability::new("fixture.release", "Release the calls to fixture.hold that hold the key.")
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
            Capability::new("fixture.switch.set", "Turn the switch on or off. The switch controls the availability of fixture.toggle.")
                .audience(EVERYWHERE)
                .destructive(true)
                .idempotent(true)
                .input::<Switch>()
                .state(|context: &Fixture| context.switch_state.subscribe())
                .run(|Switch { on }, call| async move {
                    call.context().switch.send_replace(if on { Availability::Available } else { Availability::unavailable("The switch is off.") });
                    call.context().switch_state.send_replace(SwitchState { on });
                    Ok(())
                }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new("fixture.flags", "Return the input. The input has one property for each kind of command-line flag.")
                .audience(["cli"])
                .input::<Flags>()
                .output::<Flags>()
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
            .run(|Watched { key, value }, call| async move { Ok(Delivered { delivered: call.context().watchers.signal(&key, &value) }) }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new("fixture.watching", "Return the keys of the subscriptions to fixture.watch that are active now.")
                .audience(EVERYWHERE)
                .read_only()
                .output::<Keys>()
                .run(|(), call| async move { Ok(Keys { keys: call.context().watchers.watching() }) }),
        )
        .capability_forwarded_when_given(
            &provider,
            Capability::new("fixture.attachment.inspect", "Read an attachment and return its metadata and SHA-256 digest.")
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
            Capability::new("fixture.attachment.produce", "Store text as a retained attachment and return its handle.")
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
            Capability::new("fixture.starts", "Return how many times fixture.echo and fixture.ticks have started.")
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
            Capability::new("fixture.repeat", "Return the input. The items property is a required repeated flag.")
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
            .audience(EVERYWHERE)
            .input::<Ticks>()
            .payload::<Tick>()
            .subscribe(|Ticks { count, gap, .. }, subscription| {
                subscription.context().starts.ticks.fetch_add(1, Ordering::Relaxed);
                let first = after(subscription.cursor());
                futures::stream::iter((first..=count).map(move |n| {
                    let tick = Emitted::new(Tick { n }).event_id(n.to_string()).cursor(n.to_string());
                    Ok(if Some(n) == gap { tick.truncated() } else { tick })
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
            Event::new("fixture.broken", "Give the occurrence n = 1, then fail with a defect.")
                .audience(EVERYWHERE)
                .payload::<Tick>()
                .subscribe(|(), _| futures::stream::iter([Ok(Emitted::new(Tick { n: 1 })), Err(Defect::new("secret internal detail"))])),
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
                let mut failure =
                    CallFailure::new(kind, format!("Guard rejected event with {}.", kind.as_str()));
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
            Event::new("fixture.echoes", "Give one occurrence whose data is the input, then end.")
                .audience(["cli"])
                .input_schema::<Map<String, Value>>(json!({ "type": "object" }))
                .payload_schema::<Map<String, Value>>(json!({ "type": "object" }))
                .subscribe(|input, _| futures::stream::iter([Ok(Emitted::new(input))])),
        )
        .event_forwarded_when_given(
            &provider,
            Event::new("fixture.secret", "Only the app target can follow this event. It never gives an occurrence.")
                .audience(["app"])
                .subscribe(|(), _| futures::stream::pending()),
        )
        .build()
        .unwrap_or_else(|problems| panic!("the fixture does not conform: {problems:?}"))
}

fn context_fixture() -> Arc<Application<RequestContext>> {
    App::new()
        .title("AcidCat per-request context fixture")
        .target("mcp", ["mcp"])
        .target("api", ["http"])
        .capability(
            acid_cat_core::Capability::<RequestContext>::new(
                "fixture.context",
                "Return the caller, target, and per-request context counts.",
            )
            .audience(["mcp", "api"])
            .read_only()
            .output::<ContextOutput>()
            .run(|(), call| async move {
                let ctx = call.context();
                Ok(ContextOutput {
                    caller: ctx.caller.clone(),
                    target: call.target().to_owned(),
                    acquired: ctx.context_counts.acquired.load(Ordering::SeqCst),
                    released: ctx.context_counts.released.load(Ordering::SeqCst),
                })
            }),
        )
        .event(
            acid_cat_core::Event::<RequestContext>::new(
                "fixture.context.stream",
                "Give one occurrence with the caller and the target of the subscription, then end.",
            )
            .audience(["mcp", "api"])
            .payload::<ContextPayload>()
            .subscribe(|(), subscription| {
                let payload = ContextPayload {
                    caller: subscription.context().caller.clone(),
                    target: subscription.target().to_owned(),
                };
                futures::stream::iter([Ok(Emitted::new(payload))])
            }),
        )
        .build()
        .unwrap_or_else(|problems| panic!("the context fixture does not conform: {problems:?}"))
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
    #[serde(rename = "retryAfterSeconds", default)]
    retry_after_seconds: Option<u64>,
}

#[derive(Deserialize, JsonSchema)]
struct Serve {
    marker: String,
    #[serde(default)]
    stuck: bool,
}

#[derive(Serialize, JsonSchema)]
struct Closed {
    closed: bool,
}

fn serving_until_cancelled() -> Arc<Application<()>> {
    App::new()
        .target("cli", ["cli"])
        .capability(
            acid_cat_core::Capability::new(
                "fixture.serve",
                "Write a file at the marker path, and serve until the call is cancelled. Then write a file at the marker path with .closed after it, and return closed. With stuck, never end.",
            )
            .audience(["cli"])
            .finish_after_cancel()
            .input::<Serve>()
            .output::<Closed>()
            .run(|Serve { marker, stuck }, call| async move {
                let _ = std::fs::write(&marker, "");
                call.cancel_token().cancelled().await;
                if stuck {
                    std::future::pending::<()>().await;
                }
                let _ = std::fs::write(format!("{marker}.closed"), "");
                Ok(Closed { closed: true })
            }),
        )
        .build()
        .unwrap_or_else(|problems| panic!("the fixture does not conform: {problems:?}"))
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let app = fixture();
    let context = Arc::new(Fixture::default());
    match args.first().map(String::as_str) {
        Some("catalog") => print!("{}", app.render_catalog()),
        Some("serve") => {
            use acid_cat_core::http::{HttpAttachments, HttpOptions, HttpSurface};
            use acid_cat_core::mcp::{
                McpAttachments, McpOptions, McpSurface, Principal, WebhookOptions,
            };
            let allowed_origins: Vec<String> = args
                .windows(2)
                .filter(|pair| pair[0] == "--allowed-origin")
                .map(|pair| pair[1].clone())
                .collect();
            let http = HttpSurface::new(
                app.clone(),
                context.clone(),
                HttpOptions {
                    allowed_origins: allowed_origins.clone(),
                    base: "/api".into(),
                    attachments: Some(
                        HttpAttachments::new(Arc::new(MemoryAttachmentStore::new()))
                            .maximum_bytes(1_048_576),
                    ),
                    ..HttpOptions::default()
                },
            );
            let webhooks = args
                .iter()
                .position(|arg| arg == "--webhook-ca")
                .and_then(|index| args.get(index + 1))
                .map(|file| WebhookOptions {
                    allow_private_networks: true,
                    trusted_certificates: vec![
                        std::fs::read_to_string(file).expect("the certificate file can be read"),
                    ],
                    retry_delay: Arc::new(|_| std::time::Duration::from_millis(50)),
                    min_ttl: std::time::Duration::from_millis(fixture_settings::WEBHOOK_MIN_TTL_MS),
                    max_subscriptions: fixture_settings::WEBHOOK_MAX_SUBSCRIPTIONS,
                    signing_keys: vec![signing_key("fixture-1"), signing_key("fixture-2")],
                    egress_ip_ranges: vec!["203.0.113.0/24".into(), "2001:db8::/32".into()],
                    ..WebhookOptions::default()
                });
            let principal: Principal = Arc::new(|headers| {
                headers
                    .get("authorization")?
                    .to_str()
                    .ok()?
                    .strip_prefix("Bearer ")
                    .map(str::to_owned)
            });
            let mcp = McpSurface::new(
                app.clone(),
                context.clone(),
                McpOptions {
                    allowed_origins,
                    poll: poll(),
                    principal: Some(principal),
                    webhooks,
                    attachments: Some(McpAttachments::new(Arc::new(MemoryAttachmentStore::new()))),
                    ..McpOptions::new("fixture", "0.0.0")
                },
            );
            let mcp_lease = McpSurface::new(
                app.clone(),
                Arc::new(Fixture::default()),
                McpOptions {
                    poll: acid_cat_core::mcp::PollOptions {
                        lease: std::time::Duration::from_millis(fixture_settings::POLL_LEASE_MS),
                        ..Default::default()
                    },
                    ..McpOptions::new("fixture", "0.0.0")
                },
            );
            let mcp_text_only = McpSurface::new(
                app.clone(),
                context.clone(),
                McpOptions {
                    text_only: true,
                    ..McpOptions::new("fixture", "0.0.0")
                },
            );
            let context_app = context_fixture();
            let context_api = HttpSurface::with_request_context(
                context_app.clone(),
                request_context_factory(),
                HttpOptions {
                    base: "/context-api".into(),
                    ..HttpOptions::default()
                },
            );
            let context_mcp = McpSurface::with_request_context(
                context_app,
                request_context_factory(),
                McpOptions::new("fixture", "0.0.0"),
            );
            let cli = HttpSurface::new(
                app.clone(),
                context.clone(),
                HttpOptions {
                    target: "cli".into(),
                    base: "/cli".into(),
                    attachments: Some(HttpAttachments::new(Arc::new(MemoryAttachmentStore::new()))),
                    ..HttpOptions::default()
                },
            );
            let routes: acid_cat_core::remote::Routes = vec![
                ("/api".into(), Arc::new(http)),
                ("/cli".into(), Arc::new(cli)),
                ("/context-api".into(), Arc::new(context_api)),
                ("/context-mcp".into(), Arc::new(context_mcp)),
                ("/mcp".into(), Arc::new(mcp)),
                ("/mcp-lease".into(), Arc::new(mcp_lease)),
                ("/mcp-text-only".into(), Arc::new(mcp_text_only)),
            ];
            let served = acid_cat_core::remote::serve("127.0.0.1:0".parse().unwrap(), routes)
                .await
                .expect("the server starts");
            println!("{}", served.url());
            std::future::pending::<()>().await;
        }
        Some("serve-stop") => {
            use acid_cat_core::http::{HttpOptions, HttpSurface};
            use acid_cat_core::mcp::{McpOptions, McpSurface};
            let http = HttpSurface::new(
                app.clone(),
                context.clone(),
                HttpOptions {
                    base: "/api".into(),
                    ..HttpOptions::default()
                },
            );
            let mcp = McpSurface::new(
                app.clone(),
                context.clone(),
                McpOptions {
                    poll: poll(),
                    ..McpOptions::new("fixture", "0.0.0")
                },
            );
            let routes: acid_cat_core::remote::Routes = vec![
                ("/api".into(), Arc::new(http)),
                ("/mcp".into(), Arc::new(mcp)),
            ];
            let served = acid_cat_core::remote::serve("127.0.0.1:0".parse().unwrap(), routes)
                .await
                .expect("the server starts");
            println!(
                "{}",
                json!({
                    "http": format!("{}/api", served.url()),
                    "mcp": format!("{}/mcp", served.url()),
                })
            );
            wait_for_shutdown_signal().await;
            served.close().await;
        }
        Some("mcp-stdio") => {
            use acid_cat_core::mcp::{McpAttachments, McpStdioOptions, serve_stdio};
            let text_only = args.iter().skip(1).any(|arg| arg == "--text-only");
            serve_stdio(
                app,
                context,
                McpStdioOptions {
                    poll: poll(),
                    attachments: Some(McpAttachments::new(Arc::new(MemoryAttachmentStore::new()))),
                    text_only,
                    ..McpStdioOptions::new("fixture", "0.0.0")
                },
            )
            .await;
        }
        Some("language") => {
            run_language_adapter(app, context).await;
        }
        Some("cli") => {
            use acid_cat_core::cli::{CliOptions, run_cli_process};
            let code = run_cli_process(
                app,
                context,
                CliOptions::new("fixture", "0.0.0"),
                args[1..].to_vec(),
            )
            .await;
            std::process::exit(code);
        }
        Some(mode @ ("cli-then-host" | "host-then-cli" | "cli-then-host-with-no-handler")) => {
            use acid_cat_core::cli::{CliOptions, run_cli_process};
            #[cfg(unix)]
            if mode == "host-then-cli" {
                count_interrupts();
            }
            run_cli_process(
                app,
                context,
                CliOptions::new("fixture", "0.0.0"),
                args[1..].to_vec(),
            )
            .await;
            if mode == "cli-then-host-with-no-handler" {
                eprintln!("returned");
                let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
                eprintln!("still running");
                std::process::exit(0);
            }
            go_on_as_a_host();
        }
        Some("cli-forwarded") => {
            use acid_cat_core::cli::{CliOptions, run_cli_process};
            use acid_cat_core::http::HttpClient;
            let url = args.get(1).expect("the URL of the server");
            let mut client = HttpClient::new(url).expect("an http URL");
            if let Ok(auth) = std::env::var("FIXTURE_AUTHORIZATION")
                && !auth.is_empty()
            {
                client = client
                    .header("Authorization", &auth)
                    .expect("a valid Authorization header");
            }
            let code = run_cli_process(
                fixture_forwarded_to(Some(Arc::new(client))),
                context,
                CliOptions::new("fixture", "0.0.0"),
                args[2..].to_vec(),
            )
            .await;
            std::process::exit(code);
        }
        Some("cli-blocking") => {
            use acid_cat_core::cli::{CliOptions, run_cli_process};
            let context = Fixture {
                holds: Holds {
                    blocks_its_thread: true,
                    ..Holds::default()
                },
                ..Fixture::default()
            };
            let mut options = CliOptions::new("fixture", "0.0.0");
            if let Ok(text) = std::env::var("FIXTURE_INTERRUPT_GRACE_MS")
                && !text.is_empty()
            {
                let grace: u64 = text.parse().expect("a number of milliseconds");
                options = options.interrupt_grace(std::time::Duration::from_millis(grace));
            }
            let code = run_cli_process(app, Arc::new(context), options, args[1..].to_vec()).await;
            std::process::exit(code);
        }
        Some("cli-finishing") => {
            use acid_cat_core::cli::{CliOptions, run_cli_process};
            let grace = std::env::var("FIXTURE_INTERRUPT_GRACE_MS")
                .expect("the grace period in FIXTURE_INTERRUPT_GRACE_MS")
                .parse()
                .expect("a number of milliseconds");
            let code = run_cli_process(
                serving_until_cancelled(),
                Arc::new(()),
                CliOptions::new("fixture", "0.0.0")
                    .interrupt_grace(std::time::Duration::from_millis(grace)),
                args[1..].to_vec(),
            )
            .await;
            std::process::exit(code);
        }
        _ => {
            eprintln!(
                "Usage: fixture <catalog|serve|mcp-stdio|language|cli|cli-blocking|cli-finishing|cli-then-host|cli-forwarded> [args]"
            );
            std::process::exit(2);
        }
    }
}

fn request_context_factory() -> impl Fn(
    &http::request::Parts,
) -> std::future::Ready<
    Result<RequestContext, acid_cat_core::remote::Refusal>,
> + Send
+ Sync
+ 'static {
    let counts = Arc::new(ContextCounts::default());
    move |parts| {
        let valid = parts
            .headers
            .get("authorization")
            .and_then(|value| value.to_str().ok())
            == Some("Bearer conform-token");
        std::future::ready(if valid {
            counts.acquired.fetch_add(1, Ordering::SeqCst);
            Ok(RequestContext {
                caller: "conform-caller".into(),
                context_counts: counts.clone(),
                _context_guard: ContextGuard(counts.clone()),
            })
        } else {
            Err(
                acid_cat_core::remote::Refusal::new(401, "Give a valid token.")
                    .header("WWW-Authenticate", "Bearer"),
            )
        })
    }
}

fn signing_key(kid: &str) -> Value {
    use base64::Engine;
    let seed: [u8; 32] = rand::random();
    json!({
        "kty": "OKP",
        "crv": "Ed25519",
        "kid": kid,
        "d": base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(seed),
    })
}

fn poll() -> acid_cat_core::mcp::PollOptions {
    acid_cat_core::mcp::PollOptions {
        buffer_limit: fixture_settings::POLL_BUFFER,
        ..Default::default()
    }
}

async fn wait_for_shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut terminate = signal(SignalKind::terminate()).expect("SIGTERM listener");
        let mut interrupt = signal(SignalKind::interrupt()).expect("SIGINT listener");
        tokio::select! {
            _ = terminate.recv() => {}
            _ = interrupt.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

/// Go on after the command line has returned, as a host that does more work: count the interrupts, write each one to
/// standard error, and exit with 0 when standard input ends.
fn go_on_as_a_host() -> ! {
    #[cfg(unix)]
    {
        if INTERRUPTS.get().is_none() {
            count_interrupts();
        }
        eprintln!("returned");
        wait_for_interrupts(1);
        eprintln!("interrupt 1");
        wait_for_interrupts(2);
        eprintln!("interrupt 2");
    }
    let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
    eprintln!("still running");
    std::process::exit(0);
}

fn availability_json(availability: &Availability) -> Value {
    match availability {
        Availability::Available => json!({ "available": true }),
        Availability::Unavailable { reason } => json!({ "available": false, "reason": reason }),
    }
}

enum SubCmd {
    Next { req: String },
    Cancel,
}

async fn run_language_adapter(app: Arc<Application<Fixture>>, context: Arc<Fixture>) {
    use acid_cat_core::{Session, SubscribeOptions};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Value>();
    let writer = tokio::spawn(async move {
        let mut stdout = tokio::io::stdout();
        while let Some(value) = out_rx.recv().await {
            if let Ok(text) = serde_json::to_string(&value) {
                if stdout.write_all(text.as_bytes()).await.is_err()
                    || stdout.write_all(b"\n").await.is_err()
                    || stdout.flush().await.is_err()
                {
                    break;
                }
            }
        }
    });

    let mut sessions: HashMap<String, Session<Fixture>> = HashMap::new();
    let calls: Arc<Mutex<HashMap<String, CancellationToken>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let mut subscriptions: HashMap<String, mpsc::UnboundedSender<SubCmd>> = HashMap::new();
    let mut watches: HashMap<String, CancellationToken> = HashMap::new();
    let mut next_session: u64 = 0;

    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if line.trim().is_empty() {
            continue;
        }
        let Ok(msg) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(id) = msg.get("id").and_then(Value::as_i64) else {
            continue;
        };
        let Some(op) = msg.get("op").and_then(Value::as_str) else {
            continue;
        };

        match op {
            "hello" => {
                let _ = out_tx.send(json!({ "id": id, "language": "rust" }));
            }
            "open" => {
                let target = msg.get("target").and_then(Value::as_str).unwrap_or("");
                let buffer_limit = msg
                    .get("bufferLimit")
                    .and_then(Value::as_u64)
                    .and_then(|n| usize::try_from(n).ok());
                let session = match buffer_limit {
                    Some(limit) => Session::with_buffer_limit(&app, target, context.clone(), limit),
                    None => Session::open(&app, target, context.clone()),
                };
                next_session += 1;
                let sid = format!("s{next_session}");
                let closing = session.closing().clone();
                let closing_out = out_tx.clone();
                let closing_sid = sid.clone();
                tokio::spawn(async move {
                    closing.cancelled().await;
                    let _ = closing_out
                        .send(json!({ "event": "session_closing", "session": closing_sid }));
                });
                let reply = json!({
                    "id": id,
                    "session": sid,
                    "catalog": session.catalog(),
                    "capabilities": session.capability_ids(),
                    "events": session.event_ids(),
                    "closing": session.closing().is_cancelled(),
                });
                sessions.insert(sid, session);
                let _ = out_tx.send(reply);
            }
            "close" => {
                let sid = msg.get("session").and_then(Value::as_str).unwrap_or("");
                let closing = if let Some(session) = sessions.get(sid) {
                    session.close();
                    session.closing().is_cancelled()
                } else {
                    true
                };
                let _ = out_tx.send(json!({ "id": id, "closing": closing }));
            }
            "call" => {
                let sid = msg.get("session").and_then(Value::as_str).unwrap_or("");
                let capability = msg
                    .get("capability")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let work = msg
                    .get("work")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let input = msg.get("input").cloned().unwrap_or(Value::Null);
                let pre_cancelled = msg
                    .get("preCancelled")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let token = CancellationToken::new();
                if pre_cancelled {
                    token.cancel();
                }
                calls.lock().unwrap().insert(work.clone(), token.clone());
                let session = sessions.get(sid).cloned();
                let _ = out_tx.send(json!({ "id": id, "started": true }));
                let out = out_tx.clone();
                let calls_ref = calls.clone();
                tokio::spawn(async move {
                    let outcome = match session {
                        Some(session) => session.invoke(&capability, input, &token).await.to_json(),
                        None => json!({ "kind": "cancelled", "message": "Unknown session." }),
                    };
                    calls_ref.lock().unwrap().remove(&work);
                    let _ =
                        out.send(json!({ "event": "call_end", "work": work, "outcome": outcome }));
                });
            }
            "cancel" => {
                let work = msg.get("work").and_then(Value::as_str).unwrap_or("");
                if let Some(token) = calls.lock().unwrap().get(work).cloned() {
                    token.cancel();
                } else if let Some(sub_tx) = subscriptions.get(work) {
                    let _ = sub_tx.send(SubCmd::Cancel);
                }
                let _ = out_tx.send(json!({ "id": id, "ok": true }));
            }
            "availability" => {
                let sid = msg.get("session").and_then(Value::as_str).unwrap_or("");
                let capability = msg.get("capability").and_then(Value::as_str).unwrap_or("");
                let avail = sessions
                    .get(sid)
                    .and_then(|s| s.availability(capability))
                    .map(|a| availability_json(&a))
                    .unwrap_or(Value::Null);
                let _ = out_tx.send(json!({ "id": id, "availability": avail }));
            }
            "watch_availability" => {
                let sid = msg.get("session").and_then(Value::as_str).unwrap_or("");
                let watch = msg
                    .get("watch")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let capability = msg
                    .get("capability")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                let session = sessions.get(sid).cloned();
                let stop = CancellationToken::new();
                watches.insert(watch.clone(), stop.clone());
                let _ = out_tx.send(json!({ "id": id, "ok": true }));
                if let Some(session) = session {
                    let mut rx = session.availability_changes();
                    let out = out_tx.clone();
                    tokio::spawn(async move {
                        loop {
                            tokio::select! {
                                () = stop.cancelled() => break,
                                item = rx.recv() => match item {
                                    Some(()) => {
                                        let mut event = json!({ "event": "availability_changed", "watch": watch });
                                        if let Some(cap) = capability.as_deref()
                                            && let Some(avail) = session.availability(cap)
                                        {
                                            event["availability"] = availability_json(&avail);
                                        }
                                        let _ = out.send(event);
                                    }
                                    None => {
                                        let _ = out.send(json!({ "event": "watch_end", "watch": watch }));
                                        break;
                                    }
                                }
                            }
                        }
                    });
                }
            }
            "state" => {
                let sid = msg.get("session").and_then(Value::as_str).unwrap_or("");
                let capability = msg.get("capability").and_then(Value::as_str).unwrap_or("");
                match sessions.get(sid).and_then(|s| s.state(capability)) {
                    Some(sw) => {
                        let _ = out_tx
                            .send(json!({ "id": id, "hasState": true, "snapshot": sw.snapshot() }));
                    }
                    None => {
                        let _ = out_tx.send(json!({ "id": id, "hasState": false }));
                    }
                }
            }
            "watch_state" => {
                let sid = msg.get("session").and_then(Value::as_str).unwrap_or("");
                let capability = msg.get("capability").and_then(Value::as_str).unwrap_or("");
                let watch = msg
                    .get("watch")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let sw = sessions.get(sid).and_then(|s| s.state(capability));
                let stop = CancellationToken::new();
                watches.insert(watch.clone(), stop.clone());
                let _ = out_tx.send(json!({ "id": id, "ok": true }));
                if let Some(mut sw) = sw {
                    let out = out_tx.clone();
                    tokio::spawn(async move {
                        loop {
                            tokio::select! {
                                () = stop.cancelled() => break,
                                changed = sw.changed() => {
                                    if changed {
                                        let _ = out.send(json!({ "event": "state_changed", "watch": watch, "snapshot": sw.snapshot() }));
                                    } else {
                                        let _ = out.send(json!({ "event": "watch_end", "watch": watch }));
                                        break;
                                    }
                                }
                            }
                        }
                    });
                }
            }
            "unwatch" => {
                let watch = msg.get("watch").and_then(Value::as_str).unwrap_or("");
                if let Some(stop) = watches.remove(watch) {
                    stop.cancel();
                }
                let _ = out_tx.send(json!({ "id": id, "ok": true }));
            }
            "subscribe" => {
                let sid = msg.get("session").and_then(Value::as_str).unwrap_or("");
                let event = msg.get("event").and_then(Value::as_str).unwrap_or("");
                let work = msg
                    .get("work")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let input = msg.get("input").cloned().unwrap_or(Value::Null);
                let cursor = msg.get("cursor").and_then(Value::as_str).map(str::to_owned);
                let max_age_ms = msg.get("maxAgeMs").and_then(Value::as_f64);
                let pre_cancelled = msg
                    .get("preCancelled")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let cancel = CancellationToken::new();
                if pre_cancelled {
                    cancel.cancel();
                }
                let Some(session) = sessions.get(sid) else {
                    let _ = out_tx.send(json!({
                        "id": id,
                        "started": false,
                        "failure": { "kind": "cancelled", "message": "Unknown session." },
                    }));
                    continue;
                };
                match session.subscribe(
                    event,
                    input,
                    SubscribeOptions {
                        cursor,
                        max_age_ms,
                        cancel,
                    },
                ) {
                    Ok(mut occ) => {
                        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<SubCmd>();
                        subscriptions.insert(work.clone(), cmd_tx);
                        let _ = out_tx.send(json!({ "id": id, "started": true }));
                        let out = out_tx.clone();
                        tokio::spawn(async move {
                            while let Some(cmd) = cmd_rx.recv().await {
                                match cmd {
                                    SubCmd::Cancel => {
                                        occ.cancel();
                                        break;
                                    }
                                    SubCmd::Next { req } => {
                                        tokio::select! {
                                            biased;
                                            res = occ.next() => {
                                                match res {
                                                    Some(Ok(occurrence)) => {
                                                        let _ = out.send(json!({
                                                            "event": "next_result",
                                                            "work": work,
                                                            "req": req,
                                                            "status": "value",
                                                            "occurrence": occurrence.to_json(),
                                                        }));
                                                    }
                                                    Some(Err(failure)) => {
                                                        let _ = out.send(json!({
                                                            "event": "next_result",
                                                            "work": work,
                                                            "req": req,
                                                            "status": "error",
                                                            "failure": failure.to_json(),
                                                        }));
                                                    }
                                                    None => {
                                                        let _ = out.send(json!({
                                                            "event": "next_result",
                                                            "work": work,
                                                            "req": req,
                                                            "status": "done",
                                                        }));
                                                    }
                                                }
                                            }
                                            next_cmd = cmd_rx.recv() => {
                                                if matches!(next_cmd, Some(SubCmd::Cancel) | None) {
                                                    occ.cancel();
                                                    let _ = out.send(json!({
                                                        "event": "next_result",
                                                        "work": work,
                                                        "req": req,
                                                        "status": "abandoned",
                                                    }));
                                                    break;
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        });
                    }
                    Err(failure) => {
                        let _ = out_tx.send(json!({
                            "id": id,
                            "started": false,
                            "failure": failure.to_json(),
                        }));
                    }
                }
            }
            "next" => {
                let work = msg
                    .get("work")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let req = msg
                    .get("req")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_owned();
                let _ = out_tx.send(json!({ "id": id, "pending": true }));
                if let Some(sub_tx) = subscriptions.get(&work) {
                    if sub_tx.send(SubCmd::Next { req: req.clone() }).is_err() {
                        let _ = out_tx.send(json!({
                            "event": "next_result",
                            "work": work,
                            "req": req,
                            "status": "done",
                        }));
                    }
                } else {
                    let _ = out_tx.send(json!({
                        "event": "next_result",
                        "work": work,
                        "req": req,
                        "status": "done",
                    }));
                }
            }
            _ => {}
        }
    }

    for stop in watches.values() {
        stop.cancel();
    }
    for session in sessions.values() {
        session.close();
    }
    drop(out_tx);
    let _ = writer.await;
}
