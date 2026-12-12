use std::collections::{HashMap, HashSet, VecDeque};
use std::panic::AssertUnwindSafe;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Wake, Waker};

use futures::FutureExt;
use futures::stream::{BoxStream, StreamExt, select_all};
use serde_json::Value;
#[cfg(feature = "native")]
use tokio::sync::mpsc;
use tokio::sync::watch;
use tokio_util::sync::{CancellationToken, WaitForCancellationFutureOwned};

use crate::app::{
    Application, Dispatch, EventSource, ServedCapability, ServedEvent, StateWatch, call,
    subscription,
};
use crate::attachments::{
    AttachmentRegistry, AttachmentStore, MemoryAttachmentStore, SessionAttachments,
};
use crate::facts_generated::MISSING_CAPABILITY_MESSAGE;
use crate::outcome::{Availability, CallFailure, Defect, Kind, Outcome};
use crate::provider::{CapabilityUpdate, CapabilityUpdateStream, Provider};
use crate::subscription::{INTERNAL_MESSAGE, Occurrences, Parts, prepare};

/// The number of occurrences that each subscription keeps for a client that reads slowly, if the surface gives no
/// limit (spec/events.md#slow-clients).
pub const DEFAULT_BUFFER_LIMIT: usize = 256;

#[derive(Clone, Debug, Default)]
pub struct SubscribeOptions {
    /// Start after this position.
    pub cursor: Option<String>,
    /// Send no occurrence that is older than this number of milliseconds. A value that is not an integer that is 0
    /// or more, for example `NaN`, fails as `invalid-input`.
    pub max_age_ms: Option<f64>,
    /// Cancels the subscription before it starts.
    pub cancel: CancellationToken,
}

struct CancelOnWake(CancellationToken);

impl Wake for CancelOnWake {
    fn wake(self: Arc<Self>) {
        self.0.cancel();
    }
}

// tokio_util wakes this waker inside the `cancel` of `source`, so `target` is cancelled even while the work of a call
// blocks the thread that polls it.
fn cancel_when_cancelled(
    source: &CancellationToken,
    target: CancellationToken,
) -> Pin<Box<WaitForCancellationFutureOwned>> {
    let mut cancelled = Box::pin(source.clone().cancelled_owned());
    let waker = Waker::from(Arc::new(CancelOnWake(target.clone())));
    if cancelled
        .as_mut()
        .poll(&mut Context::from_waker(&waker))
        .is_ready()
    {
        target.cancel();
    }
    cancelled
}

pub(crate) fn is_max_age_ms(value: f64) -> bool {
    value.is_finite() && value >= 0.0 && value.fract() == 0.0 && value <= 9_007_199_254_740_991.0
}

struct Served<C> {
    capability: Arc<ServedCapability<C>>,
    availability: Option<watch::Receiver<Availability>>,
}

struct Inner<C> {
    scope_cache: crate::access::Cache,
    app: Arc<Application<C>>,
    target: Arc<str>,
    context: Arc<C>,
    catalog: Arc<Value>,
    closing: CancellationToken,
    capabilities: HashMap<String, Served<C>>,
    events: HashMap<String, Arc<ServedEvent<C>>>,
    capability_ids: Vec<String>,
    event_ids: Vec<String>,
    buffer_limit: usize,
    attachments: AttachmentRegistry,
}

const CAPABILITY_FAILED: &str = "The capability failed.";

fn internal<C>(inner: &Inner<C>, id: &str, defect: &Defect, message: &str) -> CallFailure {
    inner.app.defect(id, defect);
    CallFailure::new(Kind::Internal, message)
}

/// Clones share the session.
pub struct Session<C> {
    inner: Arc<Inner<C>>,
}

impl<C> Clone for Session<C> {
    fn clone(&self) -> Self {
        Session {
            inner: self.inner.clone(),
        }
    }
}

impl<C: Send + Sync + 'static> Session<C> {
    fn authorize(&self, access: Option<&Value>, id: Option<&str>) -> Result<(), CallFailure> {
        self.inner
            .app
            .auth
            .check(&self.inner.context, &self.inner.scope_cache, access, id)
    }

    pub fn open(app: &Arc<Application<C>>, target: &str, context: Arc<C>) -> Self {
        Self::with_buffer_limit(app, target, context, DEFAULT_BUFFER_LIMIT)
    }

    /// Open a session whose subscriptions each keep at most `buffer_limit` occurrences for a client that reads slowly.
    pub fn with_buffer_limit(
        app: &Arc<Application<C>>,
        target: &str,
        context: Arc<C>,
        buffer_limit: usize,
    ) -> Self {
        Self::open_internal(
            app,
            target,
            context,
            buffer_limit,
            Arc::new(MemoryAttachmentStore::new()),
            None,
            true,
        )
    }

    pub fn with_attachments(
        app: &Arc<Application<C>>,
        target: &str,
        context: Arc<C>,
        store: Arc<dyn AttachmentStore>,
        owner: Option<String>,
    ) -> Self {
        Self::open_internal(
            app,
            target,
            context,
            DEFAULT_BUFFER_LIMIT,
            store,
            owner,
            true,
        )
    }

    pub(crate) fn open_internal(
        app: &Arc<Application<C>>,
        target: &str,
        context: Arc<C>,
        buffer_limit: usize,
        store: Arc<dyn AttachmentStore>,
        owner: Option<String>,
        release_on_close: bool,
    ) -> Self {
        let mut capabilities = HashMap::new();
        let mut capability_ids = Vec::new();
        for capability in &app.capabilities {
            if !capability
                .definition
                .audience
                .iter()
                .any(|name| name == target)
            {
                continue;
            }
            let availability = capability
                .definition
                .availability
                .as_ref()
                .map(|source| source(&context));
            capability_ids.push(capability.definition.id.clone());
            capabilities.insert(
                capability.definition.id.clone(),
                Served {
                    capability: capability.clone(),
                    availability,
                },
            );
        }
        let mut events = HashMap::new();
        let mut event_ids = Vec::new();
        for event in &app.events {
            if event.definition.audience.iter().any(|name| name == target) {
                event_ids.push(event.definition.id.clone());
                events.insert(event.definition.id.clone(), event.clone());
            }
        }
        let owner = owner.unwrap_or_else(|| format!("session:{}", uuid::Uuid::new_v4()));
        Session {
            inner: Arc::new(Inner {
                scope_cache: app.auth.cache(),
                catalog: app.target_catalog(target),
                app: app.clone(),
                target: Arc::from(target),
                context,
                closing: CancellationToken::new(),
                capabilities,
                events,
                capability_ids,
                event_ids,
                buffer_limit: buffer_limit.max(1),
                attachments: AttachmentRegistry::new(store, owner, release_on_close),
            }),
        }
    }

    pub fn target(&self) -> &str {
        &self.inner.target
    }

    /// The catalog of the target. Surfaces take names, descriptions and schemas from it.
    pub fn catalog(&self) -> &Value {
        &self.inner.catalog
    }

    pub fn application(&self) -> &Arc<Application<C>> {
        &self.inner.app
    }

    /// The ids of the capabilities in the target, in the order of the catalog.
    pub fn capability_ids(&self) -> &[String] {
        &self.inner.capability_ids
    }

    #[cfg(feature = "capnp")]
    pub(crate) fn can_drop_call(&self, id: &str) -> bool {
        self.inner.capabilities.get(id).is_some_and(|served| {
            let definition = &served.capability.definition;
            matches!(definition.run, Dispatch::Local(_)) && !definition.finish_after_cancel
        })
    }

    /// The ids of the events in the target, in the order of the catalog.
    pub fn event_ids(&self) -> &[String] {
        &self.inner.event_ids
    }

    pub fn has_event(&self, id: &str) -> bool {
        self.inner.events.contains_key(id)
    }

    /// The availability of a capability now, or `None` when it is not in the target.
    pub fn availability(&self, id: &str) -> Option<Availability> {
        let served = self.inner.capabilities.get(id)?;
        if let Err(failure) = self.authorize(served.capability.definition.access.as_ref(), None) {
            return Some(Availability::unavailable(failure.message));
        }
        Some(
            served
                .availability
                .as_ref()
                .map_or(Availability::Available, |receiver| {
                    receiver.borrow().clone()
                }),
        )
    }

    /// The state of a capability, or `None` when the capability has no state, is forwarded, or is not in the target
    /// (spec/invocation.md#state).
    pub fn state(&self, id: &str) -> Option<StateWatch> {
        let served = self.inner.capabilities.get(id)?;
        self.authorize(served.capability.definition.access.as_ref(), None)
            .ok()?;
        if let Dispatch::Forward(_) = served.capability.definition.run {
            return None;
        }
        let source = served.capability.definition.state.as_ref()?.1.as_ref()?;
        Some(StateWatch::new(
            source(&self.inner.context),
            self.inner.closing.clone(),
        ))
    }

    /// Read the current state of a capability in its JSON form, including forwarded stateful capabilities.
    pub async fn state_value(
        &self,
        id: &str,
        cancel: &CancellationToken,
    ) -> Result<Value, CallFailure> {
        if self.inner.closing.is_cancelled() || cancel.is_cancelled() {
            return Err(CallFailure::cancelled());
        }
        let Some(served) = self.inner.capabilities.get(id) else {
            return Err(CallFailure::new(
                Kind::UnknownCapability,
                format!("There is no capability {id}."),
            ));
        };
        self.authorize(served.capability.definition.access.as_ref(), None)?;
        match &served.capability.definition.run {
            Dispatch::Forward(provider) => {
                if served.capability.definition.state.is_none() {
                    return Err(CallFailure::new(
                        Kind::UnknownCapability,
                        format!("There is no state for capability {id}."),
                    ));
                }
                let provider = provider(&self.inner.context);
                let token = self.inner.closing.child_token();
                let _cancel_with_caller = cancel_when_cancelled(cancel, token.clone());
                provider.state(id, &token).await
            }
            Dispatch::Local(_) => {
                let Some(watch) = self.state(id) else {
                    return Err(CallFailure::new(
                        Kind::UnknownCapability,
                        format!("There is no state for capability {id}."),
                    ));
                };
                Ok(watch.snapshot())
            }
        }
    }

    /// Follow live capability availability and state updates of the target
    /// (`spec/surfaces/http.md#availability-and-state`).
    pub async fn observe(
        &self,
        cancel: &CancellationToken,
    ) -> Result<CapabilityUpdateStream, CallFailure> {
        if self.inner.closing.is_cancelled() || cancel.is_cancelled() {
            return Err(CallFailure::cancelled());
        }

        enum Signal {
            LocalAvailability,
            LocalState(String, Value),
            Forwarded(usize, Result<CapabilityUpdate, CallFailure>),
        }

        let stream_cancel = self.inner.closing.child_token();
        let cancel_guard = cancel_when_cancelled(cancel, stream_cancel.clone());
        let mut streams: Vec<BoxStream<'static, Signal>> = Vec::new();
        let mut local_states: Vec<(String, Value)> = Vec::new();
        let mut forwarded_providers: Vec<(Arc<dyn Provider>, Vec<String>, HashSet<String>)> =
            Vec::new();

        for id in &self.inner.capability_ids {
            let Some(served) = self.inner.capabilities.get(id) else {
                continue;
            };
            if self
                .authorize(served.capability.definition.access.as_ref(), None)
                .is_err()
            {
                continue;
            }
            match &served.capability.definition.run {
                Dispatch::Local(_) => {
                    if let Some(rx) = served.availability.clone() {
                        streams.push(
                            futures::stream::unfold(rx, |mut rx| async move {
                                rx.changed().await.ok()?;
                                Some((Signal::LocalAvailability, rx))
                            })
                            .boxed(),
                        );
                    }
                    if let Some(watch) = self.state(id) {
                        let initial = watch.snapshot();
                        local_states.push((id.clone(), initial));
                        let state_id = id.clone();
                        streams.push(
                            futures::stream::unfold(
                                (watch, state_id),
                                |(mut watch, state_id)| async move {
                                    if !watch.changed().await {
                                        return None;
                                    }
                                    let value = watch.snapshot();
                                    Some((
                                        Signal::LocalState(state_id.clone(), value),
                                        (watch, state_id),
                                    ))
                                },
                            )
                            .boxed(),
                        );
                    }
                }
                Dispatch::Forward(provider_of) => {
                    let provider = provider_of(&self.inner.context);
                    if !provider.supports_observe() {
                        continue;
                    }
                    let has_state = served.capability.definition.state.is_some();
                    if let Some((_, ids, state_ids)) =
                        forwarded_providers.iter_mut().find(|(each, _, _)| {
                            std::ptr::addr_eq(Arc::as_ptr(each), Arc::as_ptr(&provider))
                        })
                    {
                        ids.push(id.clone());
                        if has_state {
                            state_ids.insert(id.clone());
                        }
                    } else {
                        let mut state_ids = HashSet::new();
                        if has_state {
                            state_ids.insert(id.clone());
                        }
                        forwarded_providers.push((provider, vec![id.clone()], state_ids));
                    }
                }
            }
        }

        let mut forwarded_ids_by_provider: Vec<(Vec<String>, HashSet<String>)> = Vec::new();
        for (provider, ids, state_ids) in forwarded_providers {
            let index = forwarded_ids_by_provider.len();
            if let Ok(upstream) = provider.observe(&stream_cancel).await {
                streams.push(
                    upstream
                        .map(move |item| Signal::Forwarded(index, item))
                        .boxed(),
                );
            }
            forwarded_ids_by_provider.push((ids, state_ids));
        }

        let session = self.clone();
        let forwarded_availabilities: HashMap<String, Availability> = HashMap::new();
        let initial_availability = current_availabilities(&session, &forwarded_availabilities);
        let mut queued = VecDeque::new();
        queued.push_back(Ok(CapabilityUpdate::Availability(
            initial_availability.clone(),
        )));

        struct State<C> {
            session: Session<C>,
            stream_cancel: CancellationToken,
            _cancel_guard: Pin<Box<WaitForCancellationFutureOwned>>,
            merged: futures::stream::SelectAll<BoxStream<'static, Signal>>,
            has_sources: bool,
            queued: VecDeque<Result<CapabilityUpdate, CallFailure>>,
            forwarded_ids_by_provider: Vec<(Vec<String>, HashSet<String>)>,
            forwarded_availabilities: HashMap<String, Availability>,
            last_availability: Vec<(String, Availability)>,
            last_state: HashMap<String, String>,
        }

        impl<C: Send + Sync + 'static> State<C> {
            fn push_availability(&mut self) {
                let current = current_availabilities(&self.session, &self.forwarded_availabilities);
                if current != self.last_availability {
                    self.last_availability = current.clone();
                    self.queued
                        .push_back(Ok(CapabilityUpdate::Availability(current)));
                }
            }

            fn push_state(&mut self, id: String, value: Value) {
                let key = value.to_string();
                if self.last_state.get(&id).map(String::as_str) != Some(key.as_str()) {
                    self.last_state.insert(id.clone(), key);
                    self.queued
                        .push_back(Ok(CapabilityUpdate::State { id, value }));
                }
            }
        }

        let has_sources = !streams.is_empty();
        let mut state = State {
            session,
            stream_cancel,
            _cancel_guard: cancel_guard,
            merged: select_all(streams),
            has_sources,
            queued,
            forwarded_ids_by_provider,
            forwarded_availabilities,
            last_availability: initial_availability,
            last_state: HashMap::new(),
        };
        for (id, value) in local_states {
            state.push_state(id, value);
        }

        Ok(futures::stream::unfold(state, |mut state| async move {
            loop {
                if let Some(next) = state.queued.pop_front() {
                    return Some((next, state));
                }
                if state.stream_cancel.is_cancelled() {
                    return None;
                }
                if !state.has_sources {
                    state.stream_cancel.cancelled().await;
                    return None;
                }
                let signal = tokio::select! {
                    biased;
                    () = state.stream_cancel.cancelled() => return None,
                    signal = state.merged.next() => signal,
                };
                let Some(signal) = signal else {
                    state.has_sources = false;
                    continue;
                };
                match signal {
                    Signal::LocalAvailability => state.push_availability(),
                    Signal::LocalState(id, value) => state.push_state(id, value),
                    Signal::Forwarded(index, Ok(CapabilityUpdate::Availability(items))) => {
                        let by_id: HashMap<&str, &Availability> = items
                            .iter()
                            .map(|(id, availability)| (id.as_str(), availability))
                            .collect();
                        if let Some((ids, _)) = state.forwarded_ids_by_provider.get(index) {
                            for id in ids {
                                let next = by_id
                                    .get(id.as_str())
                                    .map(|availability| (*availability).clone())
                                    .unwrap_or_else(|| {
                                        Availability::unavailable(MISSING_CAPABILITY_MESSAGE)
                                    });
                                state.forwarded_availabilities.insert(id.clone(), next);
                            }
                        }
                        state.push_availability();
                    }
                    Signal::Forwarded(index, Ok(CapabilityUpdate::State { id, value })) => {
                        let allowed = state
                            .forwarded_ids_by_provider
                            .get(index)
                            .is_some_and(|(_, state_ids)| state_ids.contains(&id));
                        if allowed {
                            state.push_state(id, value);
                        }
                    }
                    Signal::Forwarded(_, Err(_)) => {}
                }
            }
        })
        .boxed())
    }

    /// The token that is cancelled when the session starts to close.
    pub fn closing(&self) -> &CancellationToken {
        &self.inner.closing
    }

    pub fn attachments(&self) -> SessionAttachments {
        self.inner.attachments.session_view()
    }

    /// Release every unretained attachment registered in this session and await store cleanup.
    pub async fn close_attachments(&self) {
        self.inner.attachments.close_async().await;
    }

    pub(crate) fn attachment_store(&self) -> Arc<dyn AttachmentStore> {
        self.inner.attachments.store().clone()
    }

    pub(crate) fn attachment_owner(&self) -> &str {
        self.inner.attachments.owner()
    }

    #[cfg(feature = "native")]
    pub(crate) fn forwarded_attachment_store(&self, id: &str) -> Option<Arc<dyn AttachmentStore>> {
        let served = self.inner.capabilities.get(id)?;
        match &served.capability.definition.run {
            Dispatch::Forward(provider) => provider(&self.inner.context).attachment_store(),
            Dispatch::Local(_) => None,
        }
    }

    /// Close the session: accept no new calls and subscriptions, cancel the calls in progress, end each
    /// subscription as complete, and release unretained attachments registered in this session.
    pub fn close(&self) {
        self.inner.closing.cancel();
        self.inner.attachments.close_sync();
    }

    /// A message after the availability of a capability changes. One message can stand for more than one change. The
    /// receiver gives `None` when the session closes, or when no availability of the session can change.
    #[cfg(feature = "native")]
    pub fn availability_changes(&self) -> mpsc::UnboundedReceiver<()> {
        let (sender, receiver) = mpsc::unbounded_channel();
        for served in self.inner.capabilities.values() {
            let Some(mut availability) = served.availability.clone() else {
                continue;
            };
            let sender = sender.clone();
            let closing = self.inner.closing.clone();
            tokio::spawn(async move {
                loop {
                    tokio::select! {
                        () = closing.cancelled() => return,
                        changed = availability.changed() => {
                            if changed.is_err() || sender.send(()).is_err() {
                                return;
                            }
                        }
                    }
                }
            });
        }
        receiver
    }

    /// The availability of each capability of the target, in the order of the catalog. A forwarded capability has the
    /// availability that its provider gives: a capability that the provider does not serve is not in the list, and a
    /// call failure of the provider makes each capability that the session forwards to it unavailable, with the message
    /// of the call failure.
    pub async fn capabilities(&self, cancel: &CancellationToken) -> Vec<(String, Availability)> {
        type Answer = Result<Vec<(String, Availability)>, CallFailure>;
        let mut asked: Vec<(Arc<dyn Provider>, Answer)> = Vec::new();
        let mut listed = Vec::new();
        for id in &self.inner.capability_ids {
            let forwarded = self.inner.capabilities.get(id).and_then(|served| {
                self.authorize(served.capability.definition.access.as_ref(), None)
                    .ok()?;
                match &served.capability.definition.run {
                    Dispatch::Forward(provider) => Some(provider),
                    Dispatch::Local(_) => None,
                }
            });
            let Some(forwarded) = forwarded else {
                listed.push((
                    id.clone(),
                    self.availability(id).unwrap_or(Availability::Available),
                ));
                continue;
            };
            let provider = forwarded(&self.inner.context);
            let index = match asked
                .iter()
                .position(|(each, _)| std::ptr::addr_eq(Arc::as_ptr(each), Arc::as_ptr(&provider)))
            {
                Some(index) => index,
                None => {
                    let answer = provider.capabilities(cancel).await;
                    asked.push((provider, answer));
                    asked.len() - 1
                }
            };
            match &asked[index].1 {
                Err(failure) => listed.push((
                    id.clone(),
                    Availability::unavailable(failure.message.clone()),
                )),
                Ok(served) => listed.extend(
                    served
                        .iter()
                        .find(|(each, _)| each == id)
                        .map(|(_, availability)| (id.clone(), availability.clone())),
                ),
            }
        }
        listed
    }

    /// A call with an input that is not trusted. The outcome is in its JSON form. `cancel` cancels the call. When
    /// the future is dropped, the call is cancelled too. A capability with [`crate::Capability::finish_after_cancel`]
    /// runs in its own task: after a cancellation, the call ends with the outcome of its work, and a drop of the future
    /// does not stop the work.
    pub async fn invoke(&self, id: &str, input: Value, cancel: &CancellationToken) -> Outcome {
        let inner = &self.inner;
        if inner.closing.is_cancelled() || cancel.is_cancelled() {
            return Outcome::CallFailure(CallFailure::cancelled());
        }
        let Some(served) = inner.capabilities.get(id) else {
            return Outcome::CallFailure(CallFailure::new(
                Kind::UnknownCapability,
                format!("There is no capability {id}."),
            ));
        };
        let capability = &served.capability;
        if let Err(failure) = self.authorize(capability.definition.access.as_ref(), Some(id)) {
            return Outcome::CallFailure(failure);
        }
        if matches!(capability.definition.run, Dispatch::Local(_))
            && let Some(Availability::Unavailable { reason }) = self.availability(id)
        {
            return Outcome::CallFailure(CallFailure::new(Kind::Unavailable, reason));
        }
        if capability
            .definition
            .input_property_audience
            .iter()
            .any(|(field, targets)| {
                input.get(field).is_some() && !targets.iter().any(|name| name == self.target())
            })
        {
            return Outcome::CallFailure(CallFailure::new(
                Kind::InvalidInput,
                "Unexpected input property.",
            ));
        }
        if let Some(validator) = capability.input.as_ref() {
            if let Some(issues) = validator.issues(&input) {
                return Outcome::CallFailure(CallFailure::new(Kind::InvalidInput, issues));
            }
        } else if !input.is_object() {
            return Outcome::CallFailure(CallFailure::new(
                Kind::InvalidInput,
                "input: Expected an object.",
            ));
        }
        let token = inner.closing.child_token();
        let _cancel_on_end = token.clone().drop_guard();
        let _cancel_with_caller = cancel_when_cancelled(cancel, token.clone());
        let started = std::panic::catch_unwind(AssertUnwindSafe(|| {
            let run = match &capability.definition.run {
                Dispatch::Local(run) => run,
                Dispatch::Forward(provider) => {
                    let provider = provider(&inner.context);
                    let cancel = token.clone();
                    let input = if capability.input.is_some() {
                        input
                    } else {
                        Value::Object(serde_json::Map::new())
                    };
                    let id = id.to_owned();
                    return Ok(
                        async move { Ok(provider.invoke(&id, input, &cancel).await) }.boxed(),
                    );
                }
            };
            run(
                input,
                call(
                    inner.context.clone(),
                    inner.target.clone(),
                    inner.app.clone(),
                    token.clone(),
                    inner.attachments.call_view(),
                ),
            )
        }));
        let work = match started {
            Ok(Ok(work)) => work,
            Ok(Err(message)) => {
                return Outcome::CallFailure(CallFailure::new(Kind::InvalidInput, message));
            }
            Err(panic) => {
                return Outcome::CallFailure(internal(
                    inner,
                    id,
                    &Defect::from_panic(panic),
                    CAPABILITY_FAILED,
                ));
            }
        };
        let work = AssertUnwindSafe(work).catch_unwind();
        let ended = if capability.definition.finish_after_cancel {
            #[cfg(feature = "native")]
            match tokio::spawn(work).await {
                Ok(ended) => ended,
                Err(_) => return Outcome::CallFailure(CallFailure::cancelled()),
            }
            #[cfg(not(feature = "native"))]
            work.await
        } else {
            tokio::select! {
                biased;
                () = token.cancelled() => return Outcome::CallFailure(CallFailure::cancelled()),
                () = cancel.cancelled() => return Outcome::CallFailure(CallFailure::cancelled()),
                ended = work => ended,
            }
        };
        let validate = |value: Value| match capability
            .output
            .as_ref()
            .and_then(|validator| validator.issues(&value))
        {
            Some(issues) => Err(Defect::new(format!(
                "The output does not agree with its schema: {issues}"
            ))),
            None => Ok(value),
        };
        let checked = match ended {
            Err(panic) => Err(Defect::from_panic(panic)),
            Ok(Err(defect)) => match defect.call_failure() {
                Some(failure) => Ok(Outcome::CallFailure(failure.clone())),
                None => Err(defect),
            },
            Ok(Ok(outcome)) if matches!(capability.definition.run, Dispatch::Forward(_)) => {
                Ok(outcome)
            }
            Ok(Ok(Outcome::CallFailure(failure))) => Ok(Outcome::CallFailure(failure)),
            Ok(Ok(Outcome::Value(value))) => validate(value).map(Outcome::Value),
            Ok(Ok(Outcome::Negative(value))) => validate(value).map(Outcome::Negative),
            Ok(Ok(Outcome::Failure(failure))) => {
                let tag = failure
                    .get("_tag")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                match capability.failures.get(tag) {
                    None => Err(Defect::new(format!(
                        "The failure {tag} is not in failures."
                    ))),
                    Some(validator) => match validator.issues(&failure) {
                        Some(issues) => Err(Defect::new(format!(
                            "The failure {tag} does not agree with its schema: {issues}"
                        ))),
                        None => Ok(Outcome::Failure(failure)),
                    },
                }
            }
        };
        checked.unwrap_or_else(|defect| {
            Outcome::CallFailure(internal(inner, id, &defect, CAPABILITY_FAILED))
        })
    }

    /// A subscription with an input that is not trusted. The result is the occurrences, or the call failure that
    /// refuses the subscription before it starts (spec/events.md#subscribing). A forwarded event starts before its
    /// provider answers, so a refusal of the provider ends the occurrences with its call failure.
    /// [`Session::open_subscription`] waits for the answer.
    pub fn subscribe(
        &self,
        id: &str,
        input: Value,
        options: SubscribeOptions,
    ) -> Result<Occurrences, CallFailure> {
        let (source, start) = self.prepare_subscription(id, input, options)?;
        Ok(start(source))
    }

    /// A subscription with an input that is not trusted, which starts when the provider of a forwarded event accepts it.
    /// The result is the occurrences, or the call failure that refuses the subscription, also the one of the provider.
    pub async fn open_subscription(
        &self,
        id: &str,
        input: Value,
        options: SubscribeOptions,
    ) -> Result<Occurrences, CallFailure> {
        let cancel = options.cancel.clone();
        let (source, start) = self.prepare_subscription(id, input, options)?;
        let stream = match source {
            EventSource::Ready(stream) => stream,
            EventSource::Forwarded(open) => tokio::select! {
                biased;
                () = cancel.cancelled() => return Err(CallFailure::cancelled()),
                () = self.inner.closing.cancelled() => return Err(CallFailure::cancelled()),
                opened = AssertUnwindSafe(open).catch_unwind() => opened.map_err(|panic| internal(&self.inner, id, &Defect::from_panic(panic), INTERNAL_MESSAGE))??,
            },
        };
        Ok(start(EventSource::Ready(stream)))
    }

    fn prepare_subscription(
        &self,
        id: &str,
        input: Value,
        options: SubscribeOptions,
    ) -> Result<
        (
            EventSource,
            impl FnOnce(EventSource) -> Occurrences + use<'_, C>,
        ),
        CallFailure,
    > {
        let inner = &self.inner;
        let cancelled = || CallFailure::new(Kind::Cancelled, "The subscription was cancelled.");
        if inner.closing.is_cancelled() || options.cancel.is_cancelled() {
            return Err(cancelled());
        }
        let Some(event) = inner.events.get(id) else {
            return Err(CallFailure::new(
                Kind::UnknownCapability,
                format!("There is no event {id}."),
            ));
        };
        self.authorize(event.definition.access.as_ref(), Some(id))?;
        let max_age_ms = match options.max_age_ms {
            Some(value) if !is_max_age_ms(value) => {
                return Err(CallFailure::new(
                    Kind::InvalidInput,
                    "maxAgeMs must be an integer that is 0 or more.",
                ));
            }
            Some(value) => Some(value as u64),
            None => None,
        };
        if let Some(validator) = event.input.as_ref() {
            if let Some(issues) = validator.issues(&input) {
                return Err(CallFailure::new(Kind::InvalidInput, issues));
            }
        } else if !input.is_object() {
            return Err(CallFailure::new(
                Kind::InvalidInput,
                "input: Expected an object.",
            ));
        }
        let (token, start) = prepare();
        let started = std::panic::catch_unwind(AssertUnwindSafe(|| {
            (event.definition.subscribe)(
                input,
                subscription(
                    inner.context.clone(),
                    inner.target.clone(),
                    inner.app.clone(),
                    options.cursor,
                    max_age_ms,
                    token,
                ),
            )
        }));
        let source = match started {
            Ok(Ok(source)) => source,
            Ok(Err(failure)) => return Err(failure),
            Err(panic) => {
                return Err(internal(
                    inner,
                    id,
                    &Defect::from_panic(panic),
                    INTERNAL_MESSAGE,
                ));
            }
        };
        let forwarded = matches!(source, EventSource::Forwarded(_));
        let checked = event.clone();
        let app = inner.app.clone();
        let name = id.to_owned();
        let event_name = name.clone();
        Ok((source, move |source| {
            start(Parts {
                name: event_name,
                source,
                check: Box::new(move |data: &Value| match &checked.payload {
                    _ if forwarded => None,
                    Some(validator) => validator.issues(data),
                    None if data.as_object().is_some_and(serde_json::Map::is_empty) => None,
                    None => Some(
                        "the event has no payload schema, so the data must be an empty object"
                            .to_owned(),
                    ),
                }),
                limit: inner.buffer_limit,
                closing: inner.closing.clone(),
                on_defect: Box::new(move |defect| app.defect(&name, defect)),
            })
        }))
    }
}

fn current_availabilities<C: Send + Sync + 'static>(
    session: &Session<C>,
    forwarded: &HashMap<String, Availability>,
) -> Vec<(String, Availability)> {
    session
        .capability_ids()
        .iter()
        .map(|id| {
            let availability = forwarded
                .get(id)
                .cloned()
                .or_else(|| session.availability(id))
                .unwrap_or(Availability::Available);
            (id.clone(), availability)
        })
        .collect()
}
