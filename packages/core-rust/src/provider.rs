use std::future::Future;
use std::sync::Arc;

use futures::FutureExt;
use futures::future::{BoxFuture, Shared};
use futures::stream::{BoxStream, StreamExt};
use serde_json::Value;
use tokio_util::sync::CancellationToken;

use crate::attachments::{
    Attachment, AttachmentError, AttachmentMeta, AttachmentStore, StorePutInput,
};
#[cfg(feature = "native")]
use crate::http_client::HttpClient;
use crate::outcome::{Availability, CallFailure, Kind, Outcome};
#[cfg(feature = "native")]
use crate::session::is_max_age_ms;
use crate::session::{Session, SubscribeOptions};
use crate::subscription::Occurrence;

/// An update on a capability availability and state stream (`spec/surfaces/http.md#availability-and-state`).
#[derive(Clone, Debug, PartialEq)]
pub enum CapabilityUpdate {
    /// The current availability of each capability in the target.
    Availability(Vec<(String, Availability)>),
    State {
        id: String,
        value: Value,
    },
}

/// Live capability availability and state updates, then a call failure if the stream ends with one.
pub type CapabilityUpdateStream = BoxStream<'static, Result<CapabilityUpdate, CallFailure>>;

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

    /// Subscribe to an event. The result is the occurrences, or the call failure that refuses the subscription.
    /// `options.cancel` cancels the subscription: the stream then ends after the provider stops.
    fn subscribe<'a>(
        &'a self,
        id: &'a str,
        input: Value,
        options: SubscribeOptions,
    ) -> BoxFuture<'a, Result<OccurrenceStream, CallFailure>>;

    fn state<'a>(
        &'a self,
        id: &'a str,
        _cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<Value, CallFailure>> {
        let message = format!("There is no state for capability {id}.");
        async move { Err(CallFailure::new(Kind::UnknownCapability, message)) }.boxed()
    }

    fn observe<'a>(
        &'a self,
        _cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<CapabilityUpdateStream, CallFailure>> {
        async {
            Err(CallFailure::new(
                Kind::UnknownCapability,
                "The provider does not stream capability updates.",
            ))
        }
        .boxed()
    }

    fn supports_observe(&self) -> bool {
        false
    }

    fn attachment_store(&self) -> Option<Arc<dyn AttachmentStore>> {
        None
    }
}

pub(crate) type ProviderOf<C> = Arc<dyn Fn(&C) -> Arc<dyn Provider> + Send + Sync>;

fn cancelled_subscription() -> CallFailure {
    CallFailure::new(Kind::Cancelled, "The subscription was cancelled.")
}

/// The operation of a provider that a call of a [`lazy_provider_with`] makes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ProviderCall<'a> {
    /// A call of [`Provider::capabilities`].
    Capabilities,
    /// A call of [`Provider::invoke`] for the capability `id`.
    Invoke {
        id: &'a str,
        input: &'a Value,
    },
    /// A call of [`Provider::subscribe`] for the event `id`.
    Subscribe {
        id: &'a str,
        input: &'a Value,
    },
    State {
        id: &'a str,
    },
    Observe,
}

enum Refused<E> {
    Failed(E),
    Panicked,
}

type Connection<E> = Shared<BoxFuture<'static, Result<Arc<dyn Provider>, Arc<Refused<E>>>>>;
type Refuse<E> = Box<dyn Fn(&E, ProviderCall<'_>) -> CallFailure + Send + Sync>;

struct LazyProvider<E> {
    connection: Connection<E>,
    refuse: Refuse<E>,
}

/// A provider that runs `connect` on the first call that reaches it, and gives each call to the provider that `connect`
/// gives. `connect` runs at most one time, in its own Tokio task: a call that is cancelled while `connect` runs does not
/// stop it, and the next call waits for the same result. When `connect` fails, each call that needs the provider ends
/// with that call failure.
/// Give it to [`crate::App::forward_rest`], so that `--help` and the capabilities that the program runs itself do not
/// connect.
pub fn lazy_provider<F, Fut>(connect: F) -> Arc<dyn Provider>
where
    F: FnOnce() -> Fut + Send + 'static,
    Fut: Future<Output = Result<Arc<dyn Provider>, CallFailure>> + Send + 'static,
{
    lazy_provider_with(connect, |failure, _| failure.clone())
}

/// A [`lazy_provider`] whose `connect` fails with an error of the program, and `refuse` gives each call that needs the
/// provider its call failure from that error and the call. `connect` still runs at most one time.
pub fn lazy_provider_with<F, Fut, E, R>(connect: F, refuse: R) -> Arc<dyn Provider>
where
    F: FnOnce() -> Fut + Send + 'static,
    Fut: Future<Output = Result<Arc<dyn Provider>, E>> + Send + 'static,
    E: Send + Sync + 'static,
    R: Fn(&E, ProviderCall<'_>) -> CallFailure + Send + Sync + 'static,
{
    let connection = async move {
        #[cfg(feature = "native")]
        {
            match tokio::spawn(connect()).await {
                Ok(connected) => connected.map_err(|error| Arc::new(Refused::Failed(error))),
                Err(_) => Err(Arc::new(Refused::Panicked)),
            }
        }
        #[cfg(not(feature = "native"))]
        {
            match std::panic::AssertUnwindSafe(connect()).catch_unwind().await {
                Ok(connected) => connected.map_err(|error| Arc::new(Refused::Failed(error))),
                Err(_) => Err(Arc::new(Refused::Panicked)),
            }
        }
    }
    .boxed()
    .shared();
    Arc::new(LazyProvider {
        connection,
        refuse: Box::new(refuse),
    })
}

impl<E: Send + Sync + 'static> LazyProvider<E> {
    async fn connected(
        &self,
        call: ProviderCall<'_>,
        cancel: &CancellationToken,
    ) -> Option<Result<Arc<dyn Provider>, CallFailure>> {
        let connected = tokio::select! {
            biased;
            () = cancel.cancelled() => return None,
            connected = self.connection.clone() => connected,
        };
        Some(connected.map_err(|refused| match refused.as_ref() {
            Refused::Failed(error) => (self.refuse)(error, call),
            Refused::Panicked => {
                CallFailure::new(Kind::Internal, "The connection to the provider panicked.")
            }
        }))
    }
}

struct LazyAttachmentStore<E> {
    connection: Connection<E>,
}

impl<E: Send + Sync + 'static> LazyAttachmentStore<E> {
    async fn resolve(&self) -> Result<Arc<dyn AttachmentStore>, AttachmentError> {
        let provider =
            self.connection.clone().await.map_err(|_| {
                AttachmentError::store_error("The connection to the provider failed.")
            })?;
        provider
            .attachment_store()
            .ok_or_else(|| AttachmentError::store_error("Provider does not support attachments."))
    }
}

impl<E: Send + Sync + 'static> AttachmentStore for LazyAttachmentStore<E> {
    fn put<'a>(
        &'a self,
        input: StorePutInput,
    ) -> BoxFuture<'a, Result<AttachmentMeta, AttachmentError>> {
        async move { self.resolve().await?.put(input).await }.boxed()
    }

    fn get<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
    ) -> BoxFuture<'a, Result<Option<Attachment>, AttachmentError>> {
        async move { self.resolve().await?.get(handle, owner).await }.boxed()
    }

    fn head<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
    ) -> BoxFuture<'a, Result<Option<AttachmentMeta>, AttachmentError>> {
        async move { self.resolve().await?.head(handle, owner).await }.boxed()
    }

    fn keep<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
    ) -> BoxFuture<'a, Result<bool, AttachmentError>> {
        async move { self.resolve().await?.keep(handle, owner).await }.boxed()
    }

    fn delete<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
        force: bool,
    ) -> BoxFuture<'a, Result<(), AttachmentError>> {
        async move { self.resolve().await?.delete(handle, owner, force).await }.boxed()
    }
}

struct OwnedAttachmentStore {
    store: Arc<dyn AttachmentStore>,
    owner: String,
}

impl AttachmentStore for OwnedAttachmentStore {
    fn put<'a>(
        &'a self,
        mut input: StorePutInput,
    ) -> BoxFuture<'a, Result<AttachmentMeta, AttachmentError>> {
        input.owner = self.owner.clone();
        self.store.put(input)
    }

    fn get<'a>(
        &'a self,
        handle: &'a str,
        _owner: &'a str,
    ) -> BoxFuture<'a, Result<Option<Attachment>, AttachmentError>> {
        self.store.get(handle, &self.owner)
    }

    fn head<'a>(
        &'a self,
        handle: &'a str,
        _owner: &'a str,
    ) -> BoxFuture<'a, Result<Option<AttachmentMeta>, AttachmentError>> {
        self.store.head(handle, &self.owner)
    }

    fn keep<'a>(
        &'a self,
        handle: &'a str,
        _owner: &'a str,
    ) -> BoxFuture<'a, Result<bool, AttachmentError>> {
        self.store.keep(handle, &self.owner)
    }

    fn delete<'a>(
        &'a self,
        handle: &'a str,
        _owner: &'a str,
        force: bool,
    ) -> BoxFuture<'a, Result<(), AttachmentError>> {
        self.store.delete(handle, &self.owner, force)
    }
}

impl<E: Send + Sync + 'static> Provider for LazyProvider<E> {
    fn capabilities<'a>(
        &'a self,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<Vec<(String, Availability)>, CallFailure>> {
        async move {
            match self.connected(ProviderCall::Capabilities, cancel).await {
                None => Err(CallFailure::cancelled()),
                Some(Err(failure)) => Err(failure),
                Some(Ok(provider)) => provider.capabilities(cancel).await,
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
            let call = ProviderCall::Invoke { id, input: &input };
            match self.connected(call, cancel).await {
                None => Outcome::CallFailure(CallFailure::cancelled()),
                Some(Err(failure)) => Outcome::CallFailure(failure),
                Some(Ok(provider)) => provider.invoke(id, input, cancel).await,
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
            let call = ProviderCall::Subscribe { id, input: &input };
            match self.connected(call, &options.cancel).await {
                None => Err(cancelled_subscription()),
                Some(Err(failure)) => Err(failure),
                Some(Ok(provider)) => provider.subscribe(id, input, options).await,
            }
        }
        .boxed()
    }

    fn state<'a>(
        &'a self,
        id: &'a str,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<Value, CallFailure>> {
        async move {
            match self.connected(ProviderCall::State { id }, cancel).await {
                None => Err(CallFailure::cancelled()),
                Some(Err(failure)) => Err(failure),
                Some(Ok(provider)) => provider.state(id, cancel).await,
            }
        }
        .boxed()
    }

    fn observe<'a>(
        &'a self,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<CapabilityUpdateStream, CallFailure>> {
        async move {
            match self.connected(ProviderCall::Observe, cancel).await {
                None => Err(CallFailure::cancelled()),
                Some(Err(failure)) => Err(failure),
                Some(Ok(provider)) => provider.observe(cancel).await,
            }
        }
        .boxed()
    }

    fn supports_observe(&self) -> bool {
        true
    }

    fn attachment_store(&self) -> Option<Arc<dyn AttachmentStore>> {
        Some(Arc::new(LazyAttachmentStore {
            connection: self.connection.clone(),
        }))
    }
}

#[cfg(feature = "native")]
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

    fn state<'a>(
        &'a self,
        id: &'a str,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<Value, CallFailure>> {
        async move {
            tokio::select! {
                biased;
                () = cancel.cancelled() => Err(CallFailure::cancelled()),
                state = HttpClient::state(self, id) => state,
            }
        }
        .boxed()
    }

    fn observe<'a>(
        &'a self,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<CapabilityUpdateStream, CallFailure>> {
        let cancel = cancel.clone();
        async move {
            let stream = tokio::select! {
                biased;
                () = cancel.cancelled() => return Err(CallFailure::cancelled()),
                stream = HttpClient::observe(self) => stream?,
            };
            Ok(stream.take_until(cancel.cancelled_owned()).boxed())
        }
        .boxed()
    }

    fn supports_observe(&self) -> bool {
        true
    }

    fn attachment_store(&self) -> Option<Arc<dyn AttachmentStore>> {
        Some(HttpClient::attachment_store(self))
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
            let ended = occurrences.ended();
            Ok(
                futures::stream::unfold((occurrences, ended), move |(mut occurrences, ended)| {
                    let cancel = cancel.clone();
                    async move {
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
                                Some((item, (occurrences, ended)))
                            }
                        }
                    }
                })
                .boxed(),
            )
        }
        .boxed()
    }

    fn state<'a>(
        &'a self,
        id: &'a str,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<Value, CallFailure>> {
        Session::state_value(self, id, cancel).boxed()
    }

    fn observe<'a>(
        &'a self,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<CapabilityUpdateStream, CallFailure>> {
        Session::observe(self, cancel).boxed()
    }

    fn supports_observe(&self) -> bool {
        true
    }

    fn attachment_store(&self) -> Option<Arc<dyn AttachmentStore>> {
        Some(Arc::new(OwnedAttachmentStore {
            store: self.attachment_store(),
            owner: self.attachment_owner().to_owned(),
        }))
    }
}
