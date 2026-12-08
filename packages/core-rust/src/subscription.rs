#[cfg(feature = "native")]
use std::collections::VecDeque;
use std::panic::AssertUnwindSafe;
#[cfg(feature = "native")]
use std::sync::{Arc, Mutex, MutexGuard};

use futures::FutureExt;
use futures::stream::{BoxStream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
#[cfg(feature = "native")]
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

use crate::app::{Emitted, EventSource};
use crate::outcome::{CallFailure, Defect, Kind};

/// One thing that happened, in its JSON form (spec/events.md#occurrences).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Occurrence {
    pub event_id: String,
    pub name: String,
    pub timestamp: String,
    pub data: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
}

impl Occurrence {
    pub fn to_json(&self) -> Value {
        serde_json::to_value(self).unwrap_or(Value::Null)
    }

    #[cfg(feature = "native")]
    pub fn to_json_without_truncated(&self) -> Value {
        let mut json = self.to_json();
        if let Some(object) = json.as_object_mut() {
            object.remove("truncated");
        }
        json
    }
}

pub(crate) const INTERNAL_MESSAGE: &str = "The event failed.";

pub(crate) type PayloadCheck = Box<dyn Fn(&Value) -> Option<String> + Send + Sync>;

pub(crate) struct Parts {
    pub(crate) name: String,
    pub(crate) source: EventSource,
    pub(crate) check: PayloadCheck,
    #[cfg_attr(not(feature = "native"), allow(dead_code))]
    pub(crate) limit: usize,
    pub(crate) closing: CancellationToken,
    pub(crate) on_defect: Box<dyn Fn(&Defect) + Send + Sync>,
}

#[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
fn now_rfc3339() -> String {
    humantime::format_rfc3339_millis(std::time::SystemTime::now()).to_string()
}

#[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
fn now_rfc3339() -> String {
    js_sys::Date::new_0().to_iso_string().into()
}

fn build_occurrence(
    name: &str,
    check: &PayloadCheck,
    emitted: Emitted<Value>,
) -> Result<Occurrence, Defect> {
    if emitted.event_id.as_deref() == Some("") {
        return Err(Defect::new("The eventId of an occurrence is empty."));
    }
    if let Some(problem) = check(&emitted.data) {
        return Err(Defect::new(format!(
            "The data of an occurrence does not agree with the payload schema: {problem}"
        )));
    }
    Ok(Occurrence {
        event_id: emitted
            .event_id
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
        name: name.to_owned(),
        timestamp: emitted.timestamp.unwrap_or_else(now_rfc3339),
        data: emitted.data,
        cursor: emitted.cursor,
        truncated: emitted.truncated,
    })
}

fn defect_failure(defect: Defect, on_defect: &(dyn Fn(&Defect) + Send + Sync)) -> CallFailure {
    match defect.call_failure() {
        Some(failure) => CallFailure::new(Kind::Internal, failure.message.clone()),
        None => {
            on_defect(&defect);
            CallFailure::new(Kind::Internal, INTERNAL_MESSAGE)
        }
    }
}

#[cfg(feature = "native")]
mod inner {
    use super::*;

    enum Ending {
        Complete,
        Failed(CallFailure),
    }

    struct State {
        buffer: VecDeque<Occurrence>,
        dropped: bool,
        ending: Option<Ending>,
        closed: bool,
    }

    struct Shared {
        state: Mutex<State>,
        notify: Notify,
        stop: CancellationToken,
        ended: CancellationToken,
    }

    impl Shared {
        fn lock(&self) -> MutexGuard<'_, State> {
            self.state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
        }

        fn end(&self, how: Ending) {
            {
                let mut state = self.lock();
                if state.ending.is_none() && !state.closed {
                    state.ending = Some(how);
                }
            }
            self.stop.cancel();
            self.notify.notify_waiters();
        }

        fn push(&self, occurrence: Occurrence, limit: usize) {
            {
                let mut state = self.lock();
                state.buffer.push_back(occurrence);
                if state.buffer.len() > limit {
                    state.buffer.pop_front();
                    state.dropped = true;
                }
            }
            self.notify.notify_waiters();
        }
    }

    /// The occurrences of one subscription. [`Occurrences::next`] gives each occurrence, then the end. Dropping the
    /// handle, or [`Occurrences::cancel`], cancels the subscription.
    pub struct Occurrences {
        shared: Arc<Shared>,
    }

    impl Occurrences {
        /// The next occurrence, or the call failure that ended the subscription, or `None` at the end.
        pub async fn next(&mut self) -> Option<Result<Occurrence, CallFailure>> {
            loop {
                let notified = self.shared.notify.notified();
                tokio::pin!(notified);
                notified.as_mut().enable();
                {
                    let mut state = self.shared.lock();
                    if state.closed {
                        return None;
                    }
                    if let Some(mut occurrence) = state.buffer.pop_front() {
                        if state.dropped {
                            state.dropped = false;
                            occurrence.truncated = true;
                        }
                        return Some(Ok(occurrence));
                    }
                    if let Some(ending) = state.ending.take() {
                        state.closed = true;
                        return match ending {
                            Ending::Complete => None,
                            Ending::Failed(failure) => Some(Err(failure)),
                        };
                    }
                }
                notified.await;
            }
        }

        /// Resolves when the source of the subscription has ended and is dropped.
        pub(crate) fn ended(&self) -> impl Future<Output = ()> + Send + 'static {
            self.shared.ended.clone().cancelled_owned()
        }

        /// Cancel the subscription: the client sees the end at once.
        pub fn cancel(&self) {
            {
                let mut state = self.shared.lock();
                state.closed = true;
                state.buffer.clear();
            }
            self.shared.stop.cancel();
            self.shared.notify.notify_waiters();
        }

        pub fn into_stream(self) -> BoxStream<'static, Result<Occurrence, CallFailure>> {
            futures::stream::unfold(self, |mut occurrences| async move {
                occurrences.next().await.map(|item| (item, occurrences))
            })
            .boxed()
        }
    }

    impl Drop for Occurrences {
        fn drop(&mut self) {
            self.cancel();
        }
    }

    pub(crate) fn prepare() -> (CancellationToken, impl FnOnce(Parts) -> Occurrences) {
        let stop = CancellationToken::new();
        let token = stop.clone();
        let start = move |parts: Parts| {
            let shared = Arc::new(Shared {
                state: Mutex::new(State {
                    buffer: VecDeque::new(),
                    dropped: false,
                    ending: None,
                    closed: false,
                }),
                notify: Notify::new(),
                stop,
                ended: CancellationToken::new(),
            });
            tokio::spawn(pump(shared.clone(), parts));
            Occurrences { shared }
        };
        (token, start)
    }

    async fn pump(shared: Arc<Shared>, parts: Parts) {
        produce(shared.clone(), parts).await;
        shared.ended.cancel();
    }

    async fn produce(shared: Arc<Shared>, parts: Parts) {
        let Parts {
            name,
            source,
            check,
            limit,
            closing,
            on_defect,
        } = parts;
        let fail = |defect: Defect| {
            shared.end(Ending::Failed(defect_failure(defect, &*on_defect)));
        };
        let mut source = match source {
            EventSource::Ready(stream) => stream,
            EventSource::Forwarded(open) => {
                let opened = tokio::select! {
                    biased;
                    () = shared.stop.cancelled() => return,
                    () = closing.cancelled() => return shared.end(Ending::Failed(CallFailure::cancelled())),
                    opened = AssertUnwindSafe(open).catch_unwind() => opened,
                };
                match opened {
                    Err(panic) => return fail(Defect::from_panic(panic)),
                    Ok(Err(refusal)) => return shared.end(Ending::Failed(refusal)),
                    Ok(Ok(stream)) => stream,
                }
            }
        };
        loop {
            let item = tokio::select! {
                biased;
                () = shared.stop.cancelled() => return,
                () = closing.cancelled() => return shared.end(Ending::Complete),
                item = AssertUnwindSafe(source.next()).catch_unwind() => item,
            };
            let emitted = match item {
                Err(panic) => return fail(Defect::from_panic(panic)),
                Ok(None) => return shared.end(Ending::Complete),
                Ok(Some(Err(defect))) => return fail(defect),
                Ok(Some(Ok(emitted))) => emitted,
            };
            match build_occurrence(&name, &check, emitted) {
                Ok(occurrence) => shared.push(occurrence, limit),
                Err(defect) => return fail(defect),
            }
        }
    }
}

#[cfg(not(feature = "native"))]
mod inner {
    use super::*;

    /// The occurrences of one subscription. [`Occurrences::next`] gives each occurrence, then the end. Dropping the
    /// handle, or [`Occurrences::cancel`], cancels the subscription.
    pub struct Occurrences {
        parts: Option<Parts>,
        stop: CancellationToken,
        ended: CancellationToken,
    }

    impl Occurrences {
        fn close_parts(&mut self) {
            self.parts = None;
            self.stop.cancel();
            self.ended.cancel();
        }

        /// The next occurrence, or the call failure that ended the subscription, or `None` at the end.
        pub async fn next(&mut self) -> Option<Result<Occurrence, CallFailure>> {
            if self.stop.is_cancelled() {
                self.close_parts();
                return None;
            }
            if matches!(
                self.parts.as_ref().map(|parts| &parts.source),
                Some(EventSource::Forwarded(_))
            ) {
                let parts = self.parts.as_mut()?;
                let EventSource::Forwarded(open) = std::mem::replace(
                    &mut parts.source,
                    EventSource::Ready(futures::stream::empty().boxed()),
                ) else {
                    unreachable!()
                };
                let closing = parts.closing.clone();
                let opened = tokio::select! {
                    biased;
                    () = self.stop.cancelled() => {
                        self.close_parts();
                        return None;
                    }
                    () = closing.cancelled() => {
                        self.close_parts();
                        return Some(Err(CallFailure::cancelled()));
                    }
                    opened = AssertUnwindSafe(open).catch_unwind() => opened,
                };
                match opened {
                    Err(panic) => {
                        let failure = defect_failure(
                            Defect::from_panic(panic),
                            &*self.parts.as_ref()?.on_defect,
                        );
                        self.close_parts();
                        return Some(Err(failure));
                    }
                    Ok(Err(refusal)) => {
                        self.close_parts();
                        return Some(Err(refusal));
                    }
                    Ok(Ok(stream)) => {
                        self.parts.as_mut()?.source = EventSource::Ready(stream);
                    }
                }
            }
            let stop = self.stop.clone();
            let item = {
                let parts = self.parts.as_mut()?;
                let closing = parts.closing.clone();
                let EventSource::Ready(stream) = &mut parts.source else {
                    return None;
                };
                tokio::select! {
                    biased;
                    () = stop.cancelled() => {
                        self.close_parts();
                        return None;
                    }
                    () = closing.cancelled() => {
                        self.close_parts();
                        return None;
                    }
                    item = AssertUnwindSafe(stream.next()).catch_unwind() => item,
                }
            };
            let emitted = match item {
                Err(panic) => {
                    let failure =
                        defect_failure(Defect::from_panic(panic), &*self.parts.as_ref()?.on_defect);
                    self.close_parts();
                    return Some(Err(failure));
                }
                Ok(None) => {
                    self.close_parts();
                    return None;
                }
                Ok(Some(Err(defect))) => {
                    let failure = defect_failure(defect, &*self.parts.as_ref()?.on_defect);
                    self.close_parts();
                    return Some(Err(failure));
                }
                Ok(Some(Ok(emitted))) => emitted,
            };
            let built = {
                let parts = self.parts.as_ref()?;
                build_occurrence(&parts.name, &parts.check, emitted)
                    .map_err(|defect| defect_failure(defect, &*parts.on_defect))
            };
            match built {
                Ok(occurrence) => Some(Ok(occurrence)),
                Err(failure) => {
                    self.close_parts();
                    Some(Err(failure))
                }
            }
        }

        pub(crate) fn ended(&self) -> impl Future<Output = ()> + Send + 'static {
            self.ended.clone().cancelled_owned()
        }

        /// Cancel the subscription: the client sees the end at once.
        pub fn cancel(&self) {
            self.stop.cancel();
        }

        pub fn into_stream(self) -> BoxStream<'static, Result<Occurrence, CallFailure>> {
            futures::stream::unfold(self, |mut occurrences| async move {
                occurrences.next().await.map(|item| (item, occurrences))
            })
            .boxed()
        }
    }

    impl Drop for Occurrences {
        fn drop(&mut self) {
            self.close_parts();
        }
    }

    pub(crate) fn prepare() -> (CancellationToken, impl FnOnce(Parts) -> Occurrences) {
        let stop = CancellationToken::new();
        let token = stop.clone();
        let start = move |parts: Parts| Occurrences {
            parts: Some(parts),
            stop,
            ended: CancellationToken::new(),
        };
        (token, start)
    }
}

pub use inner::Occurrences;
pub(crate) use inner::prepare;
