use std::collections::HashMap;
use std::panic::AssertUnwindSafe;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Wake, Waker};

use futures::FutureExt;
use serde_json::Value;
#[cfg(feature = "native")]
use tokio::sync::mpsc;
use tokio::sync::watch;
use tokio_util::sync::{CancellationToken, WaitForCancellationFutureOwned};

use crate::app::{
    Application, Dispatch, EventSource, ServedCapability, ServedEvent, StateWatch, call,
    subscription,
};
use crate::outcome::{Availability, CallFailure, Defect, Kind, Outcome};
use crate::provider::Provider;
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
        Session {
            inner: Arc::new(Inner {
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
        if let Dispatch::Forward(_) = served.capability.definition.run {
            return None;
        }
        let source = served.capability.definition.state.as_ref()?.1.as_ref()?;
        Some(StateWatch::new(
            source(&self.inner.context),
            self.inner.closing.clone(),
        ))
    }

    /// The token that is cancelled when the session starts to close.
    pub fn closing(&self) -> &CancellationToken {
        &self.inner.closing
    }

    /// Close the session: accept no new calls and subscriptions, cancel the calls in progress, and end each
    /// subscription as complete.
    pub fn close(&self) {
        self.inner.closing.cancel();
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
        if let Some(Availability::Unavailable { reason }) = self.availability(id) {
            return Outcome::CallFailure(CallFailure::new(Kind::Unavailable, reason));
        }
        let capability = &served.capability;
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
                ),
            )
            .map(|work| {
                async move {
                    work.await.map(|result| match result {
                        Ok(value) => Outcome::Value(value),
                        Err(failure) => Outcome::Failure(failure),
                    })
                }
                .boxed()
            })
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
            Ok(Ok(Outcome::Value(value))) => match capability
                .output
                .as_ref()
                .and_then(|validator| validator.issues(&value))
            {
                Some(issues) => Err(Defect::new(format!(
                    "The output does not agree with its schema: {issues}"
                ))),
                None => Ok(Outcome::Value(value)),
            },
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
