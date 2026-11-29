use std::sync::Arc;

use futures::FutureExt;
use futures::future::BoxFuture;
use futures::stream::{BoxStream, StreamExt};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::http_client::HttpClient;
use crate::outcome::{Availability, CallFailure, Kind, Outcome};
use crate::session::{Session, SubscribeOptions, is_max_age_ms};
use crate::subscription::Occurrence;

/// The occurrences of a subscription, then the call failure that ends it, if it ends with one.
pub type OccurrenceStream = BoxStream<'static, Result<Occurrence, CallFailure>>;

/// The operations of a target (spec/invocation.md#forwarding): a [`Session`], an [`HttpClient`], or a provider that the
/// program writes, for example one that wraps a client. No method panics or fails in another way: a problem is a call
/// failure.
pub trait Provider: Send + Sync {
    /// The capabilities of the target, with their availability. A capability that is not in the list is not served.
    fn capabilities<'a>(
        &'a self,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<Vec<(String, Availability)>, CallFailure>>;

    /// Call a capability. `cancel` cancels the call, and so does a drop of the future.
    fn invoke<'a>(
        &'a self,
        id: &'a str,
        input: Value,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Outcome>;

    /// Subscribe to an event. The result is the occurrences, or the call failure before the first occurrence.
    /// `options.cancel` cancels the subscription: the stream then ends after the provider stops.
    fn subscribe<'a>(
        &'a self,
        id: &'a str,
        input: Value,
        options: SubscribeOptions,
    ) -> BoxFuture<'a, Result<OccurrenceStream, CallFailure>>;
}

/// The provider of each session: the services of the session give it.
pub(crate) type ProviderOf<C> = Arc<dyn Fn(&C) -> Arc<dyn Provider> + Send + Sync>;

fn cancelled_subscription() -> CallFailure {
    CallFailure::new(Kind::Cancelled, "The subscription was cancelled.")
}

impl Provider for HttpClient {
    fn capabilities<'a>(
        &'a self,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<Vec<(String, Availability)>, CallFailure>> {
        async move {
            tokio::select! {
                biased;
                () = cancel.cancelled() => Err(CallFailure::cancelled()),
                served = HttpClient::capabilities(self) => served,
            }
        }
        .boxed()
    }

    fn invoke<'a>(
        &'a self,
        id: &'a str,
        input: Value,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Outcome> {
        async move {
            tokio::select! {
                biased;
                () = cancel.cancelled() => Outcome::CallFailure(CallFailure::cancelled()),
                outcome = HttpClient::invoke(self, id, &input) => outcome,
            }
        }
        .boxed()
    }

    fn subscribe<'a>(
        &'a self,
        id: &'a str,
        input: Value,
        options: SubscribeOptions,
    ) -> BoxFuture<'a, Result<OccurrenceStream, CallFailure>> {
        async move {
            let max_age_ms = match options.max_age_ms {
                Some(value) if !is_max_age_ms(value) => {
                    return Err(CallFailure::new(
                        Kind::InvalidInput,
                        "maxAgeMs must be an integer that is 0 or more.",
                    ));
                }
                other => other.map(|value| value as u64),
            };
            let cancel = options.cancel;
            let stream = tokio::select! {
                biased;
                () = cancel.cancelled() => return Err(cancelled_subscription()),
                stream = HttpClient::subscribe(self, id, &input, options.cursor.as_deref(), max_age_ms) => stream?,
            };
            Ok(stream.take_until(cancel.cancelled_owned()).boxed())
        }
        .boxed()
    }
}

impl<C: Send + Sync + 'static> Provider for Session<C> {
    fn capabilities<'a>(
        &'a self,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<Vec<(String, Availability)>, CallFailure>> {
        Session::capabilities(self, cancel).map(Ok).boxed()
    }

    fn invoke<'a>(
        &'a self,
        id: &'a str,
        input: Value,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Outcome> {
        Session::invoke(self, id, input, cancel).boxed()
    }

    fn subscribe<'a>(
        &'a self,
        id: &'a str,
        input: Value,
        options: SubscribeOptions,
    ) -> BoxFuture<'a, Result<OccurrenceStream, CallFailure>> {
        let cancel = options.cancel.clone();
        let started = self.open_subscription(id, input, options);
        async move {
            let occurrences = started.await?;
            let ended = occurrences.ended().boxed();
            Ok(
                futures::stream::unfold(Some((occurrences, ended)), move |state| {
                    let cancel = cancel.clone();
                    async move {
                        let (mut occurrences, ended) = state?;
                        tokio::select! {
                            biased;
                            () = cancel.cancelled() => {
                                occurrences.cancel();
                                drop(occurrences);
                                ended.await;
                                None
                            }
                            next = occurrences.next() => {
                                let item = next?;
                                Some((item, Some((occurrences, ended))))
                            }
                        }
                    }
                })
                .boxed(),
            )
        }
        .boxed()
    }
}
