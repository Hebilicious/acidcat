# Blood surface

The language surface for Blood. It maps the [programmatic surface](programmatic.md) to Blood with `acidcat.core`, linear resource handles, `CancelToken`, and the `AppBackend` shareable service. The rules of the programmatic surface apply. This document tells only the Blood forms.

## Sessions

```blood
pub struct AppBuildOptions {
    pub finish_after_cancel: Vec<str> = [],
    pub capability_order: Vec<str> = [],
}

pub fn App.from_catalog(cat: acidcat.catalog.Catalog, opts: AppBuildOptions) -> Result<App, str>
pub fn App.from_json(catalog: std.json.Value, opts: AppBuildOptions) -> Result<App, str>

pub shareable service AppBackend {
    fn invoke(backend_id: u64, target: str, id: str, input: std.json.Value, attachments: SessionAttachments, cancel: CallCancel) -> HandlerOutcome
    fn start_subscription(backend_id: u64, ctx: SubContext, id: str, input: std.json.Value, emitter: OccurrenceEmitter, cancel: CallCancel) -> SubscribeStart
    fn run_subscription(backend_id: u64, ctx: SubContext, id: str, input: std.json.Value, emitter: OccurrenceEmitter, cancel: CallCancel)
    fn availability(backend_id: u64, id: str) -> Option<AvailabilitySubscription>
    fn state(backend_id: u64, id: str) -> Option<StateSubscription>
    fn resolve_scope(backend_id: u64, scope: str) -> Option<CallFailure>
    fn run_guards(backend_id: u64, id: str) -> Option<CallFailure>
    fn on_defect(backend_id: u64, id: str, message: str)
    fn is_forwarded(backend_id: u64, id: str) -> bool
    fn forwarded_capabilities(backend_id: u64, cancel: CancelToken) -> Result<Vec<CapabilityAvailability>, CallFailure>
    fn forwarded_invoke(backend_id: u64, cancel: CancelToken, id: str, input: std.json.Value) -> Outcome
    fn forwarded_attachment_store(backend_id: u64, id: str) -> Option<AttachmentStore>
    fn forwarded_attachment_put(backend_id: u64, id: str, input: AttachmentPutInput) -> Option<Result<AttachmentMeta, AttachmentError>>
}

pub struct SessionOptions {
    pub backend_id: u64 = 0u64,
    pub buffer_limit: u64 = DEFAULT_BUFFER_LIMIT,
    pub attachment_owner: Option<str> = .None,
    pub release_attachments_on_close: bool = true,
}

pub fn Session.open(app: App, target: str, opts: SessionOptions) -> Session needs { std.sys.Random }
pub fn Session.open_with_store(app: App, target: str, move store: AttachmentStore, opts: SessionOptions) -> Session needs { std.sys.Random }
pub fn Session.share(s: Session) -> Session
pub fn Session.catalog(s: Session) -> std.json.Value
pub fn Session.capability_ids(s: Session) -> Vec<str>
pub fn Session.event_ids(s: Session) -> Vec<str>
pub fn Session.capabilities(s: Session, cancel: CancelToken) -> Result<Vec<CapabilityAvailability>, CallFailure> needs { AppBackend }
pub fn Session.availability(s: Session, id: str) -> Option<Availability> needs { AppBackend }
pub fn Session.watch_availability(s: Session) -> AvailabilityWatcher needs { AppBackend }
pub fn Session.state(s: Session, id: str) -> Option<StateSubscription> needs { AppBackend }
pub fn Session.state_value(s: Session, cancel: CancelToken, id: str) -> Result<std.json.Value, CallFailure> needs { AppBackend }
pub fn Session.watch_capabilities(s: Session) -> (Vec<(str, std.json.Value)>, CapabilityWatcher) needs { AppBackend }
pub fn Session.invoke(s: Session, cancel: CancelToken, id: str, input: std.json.Value) -> Outcome needs { AppBackend }
pub fn Session.subscribe(s: Session, cancel: CancelToken, id: str, input: std.json.Value, options: SubscribeOptions) -> Result<OpenedSubscription, CallFailure> needs { AppBackend }
pub fn Session.run_subscription(s: Session, move runner: SubscriptionRunner) needs { AppBackend }
pub fn Session.is_closing(s: Session) -> bool
pub fn Session.closing_token(s: Session) -> CancelToken
pub fn Session.close(s: Session)
pub fn Session.attachments(s: Session) -> SessionAttachments
pub fn Session.release(move s: Session)
```

`AppBackend` is a Blood `shareable service` that a `layer` provides to `Session` operations. `backend_id` selects a request-scoped or session-scoped context inside that layer.

- **Opening.** `Session.open` opens a session for one target of the application with an in-memory attachment store. `Session.open_with_store` opens a session with a shared `AttachmentStore`. `SessionOptions.buffer_limit` sets the number of occurrences that each subscription keeps for a client that reads slowly (default 256).
- **Handles.** A handle is the functions of `Session` that take the id. `Session.capability_ids` lists the handles, and `Session.event_ids` lists the event handles, in the order of the catalog (preserving `AppBuildOptions.capability_order` when supplied).
- **Linear resources.** `Session`, `CancelToken`, `CallCancel`, `AvailabilityWatch`, `AvailabilitySubscription`, `StateWatch`, `StateSubscription`, `Occurrences`, `OccurrenceEmitter`, `AttachmentStore` and `SessionAttachments` are shareable `linear struct` handles: call `.share()` to create another handle to the same shared state and `.release()` to drop each handle. `AvailabilityWatcher`, `CapabilityWatcher` and `SubscriptionRunner` are single-owner `linear struct` values released with `.release()`. `OpenedSubscription` is a single-owner `linear struct` consumed with `.into_parts()` or dropped with `.release()`.
- **Closing.** `Session.close` cancels the closing token and releases unretained session attachments. `Session.is_closing` reports whether the session started to close. `Session.closing_token` returns a `CancelToken` that is cancelled when the session starts to close.

## Handles

```blood
pub enum Outcome {
    Value { value: std.json.Value, negative: bool },
    Failure { error: std.json.Value },
    CallFailure { failure: CallFailure },
}

pub enum HandlerOutcome {
    Value { value: std.json.Value, negative: bool },
    Failure { error: std.json.Value },
    CallFailure { failure: CallFailure },
    Defect { message: str },
}

pub struct CallFailure {
    pub kind: CallFailureKind,
    pub message: str,
    pub retry_after_seconds: Option<u64>,
}

pub enum CallFailureKind {
    Cancelled,
    UnknownCapability,
    Unavailable,
    InvalidInput,
    Unauthenticated,
    Forbidden,
    RateLimited,
    Internal,
}

pub struct Availability {
    pub available: bool,
    pub reason: str,
}
```

- **Input.** `Session.invoke` is the external call. It validates `input` against the compiled JSON Schema of the capability before calling `AppBackend.invoke`. Handlers report unexpected defects with `HandlerOutcome.Defect`, which the session reports to `AppBackend.on_defect` and turns into `CallFailureKind.Internal`.
- **Generated typed bindings.** `acid-cat generate blood` writes Blood structs, string enums, filter enums (`FilterOp`), failure enums, `to_json` / `from_json` codecs, capability/event/scope id constants, `build_catalog()`, `build_app(opts)` and `catalog_json()` for a catalog. Callers and handlers encode and decode typed values with those codecs around `Session.invoke` and `Session.subscribe`.
- **Outcomes.** `Session.invoke` returns an `Outcome`. `Outcome.Value` holds the validated JSON value and `negative` for a [negative verdict](../invocation.md#verdicts). `Outcome.Failure` holds the validated failure in `error`. `Outcome.CallFailure` holds `CallFailure`. Each variant of `CallFailureKind` is one kind of call failure, in the order of [Call failures](../invocation.md#call-failures), and `retry_after_seconds` carries optional retry timing for `RateLimited` and `Unavailable`.
- **Availability.** `Session.availability` returns `Some(Availability)` for a capability in the target, or `None` for an id that is not in the target. `Session.watch_availability` returns an `AvailabilityWatcher`. `AvailabilityWatcher.changed(cancel)` blocks until the availability of a capability in the session changes, and returns `false` when no more changes can come: the session closes, `cancel` is cancelled, or every availability source closes. One wakeup can stand for more than one change, so read `Session.availability` again. Providers publish changes through `AvailabilityWatch` (`new`, `get`, `set`, `close`, `subscribe`).
- **State.** `Session.state` returns `Some(StateSubscription)`, or `None` when the capability has no state, is forwarded, is denied by access, or is not in the target. `StateSubscription.snapshot` returns the snapshot as a `std.json.Value` and records its version. `StateSubscription.changed(cancel)` waits until the value changes, and returns `false` when no more values come or `cancel` is cancelled. Values between two reads can be lost. `Session.state_value` reads a single state snapshot or returns a `CallFailure`. Providers publish updates through `StateWatch` (`new`, `get`, `set`, `close`, `subscribe`).
- **Cancellation.** Cancelling the `CancelToken` passed to `Session.invoke` cancels the call. Providers observe cancellation through `CallCancel` (`is_cancelled`, `wait`, `wait_timeout`, `register_wake`), which combines the caller's token and the session's closing token.

## Event handles

```blood
pub struct SubscribeOptions {
    pub cursor: Option<str> = .None,
    pub max_age_ms: Option<f64> = .None,
}

pub struct Occurrence {
    pub event_id: str,
    pub name: str,
    pub timestamp: str,
    pub data: std.json.Value,
    pub cursor: Option<str> = .None,
    pub truncated: bool = false,
}

pub enum NextOccurrence {
    Value { occurrence: Occurrence },
    Done,
    Error { failure: CallFailure },
}

pub fn Occurrences.next(o: Occurrences, cancel: CancelToken) -> NextOccurrence
pub fn Occurrences.try_next(o: Occurrences, cancel: CancelToken) -> NextTimeout
pub fn Occurrences.next_timeout(o: Occurrences, cancel: CancelToken, timeout_ns: u64) -> NextTimeout
pub fn Occurrences.try_next_batch(o: Occurrences, max_items: u64, cancel: CancelToken) -> NextBatch
pub fn Occurrences.cancel(o: Occurrences)
pub fn Occurrences.release(move o: Occurrences)
```

- **Subscribing.** `Session.subscribe` is the external subscription. It returns `Ok(OpenedSubscription)` when the subscription has started, or `Err(CallFailure)` for a call failure before the first occurrence. A cancelled `CancelToken` cancels the subscription before it starts. When `AppBackend.start_subscription` returns `SubscribeStart.NeedsRunner`, `OpenedSubscription.into_parts()` returns a `Some(SubscriptionRunner)` that the caller runs with `Session.run_subscription` on a task.
- **Occurrences.** Each `NextOccurrence.Value { occurrence }` from `Occurrences.next` is an occurrence. Its `data` is in its JSON form.
- **Ending.**

  | End | `Occurrences.next` |
  | --- | --- |
  | Complete | Returns `NextOccurrence.Done` |
  | Cancelled | Returns `NextOccurrence.Done` |
  | `internal` | Returns `NextOccurrence.Error { failure }` whose `kind` is `CallFailureKind.Internal`. After that, it returns `NextOccurrence.Done` |

- **Cancellation.** `Occurrences.cancel` cancels the subscription and wakes waiting readers. Cancelling the `CancelToken` passed to `Occurrences.next` stops waiting and returns `NextOccurrence.Done`; call `Occurrences.cancel` to end the subscription and release its resources.

## Attachments

- **Store.** `AttachmentStore` holds attachments in memory (`AttachmentStore.new_memory()`) with `put`, `get`, `head`, `keep`, `delete` and `release`.
- **Session.** `Session.open_with_store` and `SessionOptions.attachment_owner` configure attachments on a session. `Session.attachments()` returns a `SessionAttachments` handle with `put`, `get`, `head` and `release_handle`. `Session.close()` releases unretained handles registered through the session.
- **Call.** `AppBackend.invoke` receives `attachments: SessionAttachments`, which also exposes `put_retained`, `keep`, `get`, `head` and `release_handle` inside capability handlers.
