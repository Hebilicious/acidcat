use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::marker::PhantomData;
use std::sync::Arc;

use acid_cat_catalog as catalog;
pub use acid_cat_catalog::Target;
use futures::future::BoxFuture;
use futures::stream::{BoxStream, Stream, StreamExt};
use futures::{TryFutureExt, TryStreamExt};
use schemars::JsonSchema;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use crate::attachments::CallAttachments;
#[cfg(feature = "native")]
use crate::cli::CliAliases;
use crate::outcome::{
    Availability, CallFailure, Defect, Kind, NoFailure, Outcome, RunError, RunResult, Verdict,
};
use crate::provider::{Provider, ProviderOf};
use crate::schema::{FailureValidator, Validator, decode, schema_of, target_catalog};
use crate::session::SubscribeOptions;
#[cfg(feature = "native")]
use crate::skill::{ServedSkill, served_skill};
use crate::skill::{Skill, target_skills};

/// What a capability gets for one call.
pub struct Call<C> {
    context: Arc<C>,
    target: Arc<str>,
    application: Arc<Application<C>>,
    cancel: CancellationToken,
    attachments: CallAttachments,
}

impl<C> Call<C> {
    /// The target of the session that makes the call, for example `mcp` or `cli`.
    pub fn target(&self) -> &str {
        &self.target
    }

    /// The services of the application.
    pub fn context(&self) -> &C {
        &self.context
    }

    /// The services of the application, to move into a task.
    pub fn context_arc(&self) -> Arc<C> {
        self.context.clone()
    }

    /// The application of the session.
    pub fn application(&self) -> Arc<Application<C>> {
        self.application.clone()
    }

    /// The token that is cancelled when the call is cancelled. The core also drops the future of a cancelled call.
    pub fn cancel_token(&self) -> &CancellationToken {
        &self.cancel
    }

    pub fn attachments(&self) -> &CallAttachments {
        &self.attachments
    }
}

/// What an event gets for one subscription (spec/events.md#resuming).
pub struct Subscription<C> {
    context: Arc<C>,
    target: Arc<str>,
    application: Arc<Application<C>>,
    cursor: Option<String>,
    max_age_ms: Option<u64>,
    cancel: CancellationToken,
}

impl<C> Subscription<C> {
    /// The target of the session that subscribes, for example `mcp` or `cli`.
    pub fn target(&self) -> &str {
        &self.target
    }

    pub fn context(&self) -> &C {
        &self.context
    }

    pub fn context_arc(&self) -> Arc<C> {
        self.context.clone()
    }

    /// The application of the session.
    pub fn application(&self) -> Arc<Application<C>> {
        self.application.clone()
    }

    /// The cursor of the client. Start after this position.
    pub fn cursor(&self) -> Option<&str> {
        self.cursor.as_deref()
    }

    /// Send no occurrence that is older than this number of milliseconds.
    pub fn max_age_ms(&self) -> Option<u64> {
        self.max_age_ms
    }

    /// The token that is cancelled when the subscription ends. The core also drops the stream then.
    pub fn cancel_token(&self) -> &CancellationToken {
        &self.cancel
    }
}

/// One occurrence that a provider gives. The surface adds the `name`, and makes the `eventId` and the `timestamp` if
/// the provider gives none (spec/events.md#occurrences).
#[derive(Clone, Debug)]
pub struct Emitted<P> {
    pub data: P,
    pub event_id: Option<String>,
    pub timestamp: Option<String>,
    pub cursor: Option<String>,
    pub truncated: bool,
}

impl<P> Emitted<P> {
    pub fn new(data: P) -> Self {
        Self {
            data,
            event_id: None,
            timestamp: None,
            cursor: None,
            truncated: false,
        }
    }

    /// The id of the thing that happened, from its source.
    pub fn event_id(mut self, event_id: impl Into<String>) -> Self {
        self.event_id = Some(event_id.into());
        self
    }

    /// When the thing happened, as an RFC 3339 date and time in UTC.
    pub fn timestamp(mut self, timestamp: impl Into<String>) -> Self {
        self.timestamp = Some(timestamp.into());
        self
    }

    /// The position of the subscription after this occurrence.
    pub fn cursor(mut self, cursor: impl Into<String>) -> Self {
        self.cursor = Some(cursor.into());
        self
    }

    /// The provider skipped occurrences before this one.
    pub fn truncated(mut self) -> Self {
        self.truncated = true;
        self
    }
}

/// The data of an occurrence of an event that has no payload schema: an empty object.
#[derive(Clone, Copy, Debug, Default, Serialize)]
pub struct NoPayload {}

/// The type of the fixed input of a capability or an event that has no input. It has no serialized form, so an alias
/// cannot fix an input for such a definition.
#[derive(Clone, Copy, Debug)]
pub struct NoInput;

type AvailabilityFn<C> = Arc<dyn Fn(&C) -> watch::Receiver<Availability> + Send + Sync>;

pub(crate) trait StateSource: Send + Sync {
    fn snapshot(&self) -> Value;
    fn changed(&mut self) -> BoxFuture<'_, bool>;
}

impl<T: Serialize + Send + Sync + 'static> StateSource for watch::Receiver<T> {
    fn snapshot(&self) -> Value {
        serde_json::to_value(&*self.borrow()).unwrap_or(Value::Null)
    }

    fn changed(&mut self) -> BoxFuture<'_, bool> {
        Box::pin(async move { watch::Receiver::changed(self).await.is_ok() })
    }
}

pub(crate) type StateFn<C> = Arc<dyn Fn(&C) -> Box<dyn StateSource> + Send + Sync>;

/// The state of a capability that a client observes (spec/invocation.md#state). Each value is a copy in its JSON form.
pub struct StateWatch {
    source: Box<dyn StateSource>,
    closing: CancellationToken,
}

impl StateWatch {
    pub(crate) fn new(source: Box<dyn StateSource>, closing: CancellationToken) -> Self {
        StateWatch { source, closing }
    }

    pub fn snapshot(&self) -> Value {
        self.source.snapshot()
    }

    /// Wait for the next change. The result is `false` when the session closes or the source has no more changes.
    pub async fn changed(&mut self) -> bool {
        if self.closing.is_cancelled() {
            return false;
        }
        let cancelled = self.closing.cancelled();
        let changed = self.source.changed();
        futures::pin_mut!(cancelled, changed);
        match futures::future::select(cancelled, changed).await {
            futures::future::Either::Left(((), _)) => false,
            futures::future::Either::Right((ok, _)) => ok,
        }
    }
}

pub(crate) type ErasedRun<C> = Arc<
    dyn Fn(Value, Call<C>) -> Result<BoxFuture<'static, Result<Outcome, Defect>>, String>
        + Send
        + Sync,
>;

pub(crate) enum Dispatch<C> {
    Local(ErasedRun<C>),
    Forward(ProviderOf<C>),
}

pub(crate) type ErasedEmitted = Emitted<Value>;

pub(crate) type EventItems = BoxStream<'static, Result<ErasedEmitted, Defect>>;
pub(crate) enum EventSource {
    Ready(EventItems),
    Forwarded(BoxFuture<'static, Result<EventItems, CallFailure>>),
}

pub(crate) type ErasedSubscribe<C> =
    Arc<dyn Fn(Value, Subscription<C>) -> Result<EventSource, CallFailure> + Send + Sync>;

#[derive(Clone, Copy, Default)]
pub(crate) struct Derived {
    input: bool,
    output: bool,
    failures: bool,
    state: bool,
    payload: bool,
}

/// A capability that is being declared. `I`, `O` and `F` are the types of the input, the value and the failures. `X`
/// is the type of a fixed input of an alias: `I`, or [`NoInput`] when the capability has no input. Finish it with
/// [`Capability::run`].
pub struct Capability<C, I = (), O = (), F = NoFailure, X = NoInput> {
    id: String,
    description: String,
    audience: Vec<String>,
    input_property_audience: BTreeMap<String, Vec<String>>,
    access: Option<Value>,
    read_only: bool,
    destructive: Option<bool>,
    idempotent: Option<bool>,
    finish_after_cancel: bool,
    input: Option<Value>,
    output: Option<Value>,
    views: Option<Value>,
    failures: Vec<(String, Value)>,
    types: Map<String, Value>,
    problems: Vec<String>,
    availability: Option<AvailabilityFn<C>>,
    state: Option<(Value, Option<StateFn<C>>)>,
    derived: Derived,
    marker: PhantomData<fn(I) -> (O, F)>,
    fixed_input: PhantomData<fn(X)>,
}

impl<C> Capability<C> {
    pub fn new(id: impl Into<String>, description: impl Into<String>) -> Self {
        Capability {
            id: id.into(),
            description: description.into(),
            audience: Vec::new(),
            input_property_audience: BTreeMap::new(),
            access: None,
            read_only: false,
            destructive: None,
            idempotent: None,
            finish_after_cancel: false,
            input: None,
            output: None,
            views: None,
            failures: Vec::new(),
            types: Map::new(),
            problems: Vec::new(),
            availability: None,
            state: None,
            derived: Derived::default(),
            marker: PhantomData,
            fixed_input: PhantomData,
        }
    }
}

impl<C, I, O, F, X> Capability<C, I, O, F, X> {
    fn retype<I2, O2, F2, X2>(self) -> Capability<C, I2, O2, F2, X2> {
        Capability {
            id: self.id,
            description: self.description,
            audience: self.audience,
            input_property_audience: self.input_property_audience,
            access: self.access,
            read_only: self.read_only,
            destructive: self.destructive,
            idempotent: self.idempotent,
            finish_after_cancel: self.finish_after_cancel,
            input: self.input,
            output: self.output,
            views: self.views,
            failures: self.failures,
            types: self.types,
            problems: self.problems,
            availability: self.availability,
            state: self.state,
            derived: self.derived,
            marker: PhantomData,
            fixed_input: PhantomData,
        }
    }

    fn add_types(&mut self, types: Map<String, Value>) {
        for (name, schema) in types {
            if let Some(existing) = self.types.get(&name)
                && *existing != schema
            {
                self.problems
                    .push(format!("the type {name} has two different schemas"));
            }
            self.types.insert(name, schema);
        }
    }

    pub fn access(mut self, access: impl Into<Value>) -> Self {
        self.access = Some(access.into());
        self
    }

    /// The targets that can use the capability.
    pub fn audience<S: Into<String>>(mut self, targets: impl IntoIterator<Item = S>) -> Self {
        self.audience = targets.into_iter().map(Into::into).collect();
        self
    }

    pub fn input_property_audience<'a>(
        mut self,
        field: impl Into<String>,
        targets: impl IntoIterator<Item = &'a str>,
    ) -> Self {
        self.input_property_audience
            .insert(field.into(), targets.into_iter().map(Into::into).collect());
        self
    }

    /// A call changes nothing that a client can see.
    pub fn read_only(mut self) -> Self {
        self.read_only = true;
        self
    }

    /// `true`: a call can delete or overwrite something that a client can see. `false`: a call only adds.
    pub fn destructive(mut self, destructive: bool) -> Self {
        self.destructive = Some(destructive);
        self
    }

    /// `true`: a second call with the same input has no further effect that a client can see.
    pub fn idempotent(mut self, idempotent: bool) -> Self {
        self.idempotent = Some(idempotent);
        self
    }

    /// After a cancellation, the session waits for the work, and the call ends with the outcome of the work. The work
    /// sees the cancellation through [`Call::cancel_token`]. With no opt-in, the call ends as `cancelled` at once, and
    /// the session drops the work. When the future of the call is dropped, the work goes on to its end.
    pub fn finish_after_cancel(mut self) -> Self {
        self.finish_after_cancel = true;
        self
    }

    /// The availability of the capability in each session, from the services of the application.
    pub fn availability(
        mut self,
        availability: impl Fn(&C) -> watch::Receiver<Availability> + Send + Sync + 'static,
    ) -> Self {
        self.availability = Some(Arc::new(availability));
        self
    }

    /// The state of the capability: a value that clients can observe, from the services of the application. Its type
    /// gives the state schema.
    pub fn state<T: JsonSchema + Serialize + Send + Sync + 'static>(
        mut self,
        source: impl Fn(&C) -> watch::Receiver<T> + Send + Sync + 'static,
    ) -> Self {
        let (schema, types) = schema_of::<T>();
        self.add_types(types);
        self.derived.state = true;
        self.set_state(schema, source)
    }

    /// The state of the capability, with a schema that you write. The schema can refer to the types of
    /// [`App::r#type`].
    pub fn state_schema<T: Serialize + Send + Sync + 'static>(
        mut self,
        schema: Value,
        source: impl Fn(&C) -> watch::Receiver<T> + Send + Sync + 'static,
    ) -> Self {
        self.derived.state = false;
        self.set_state(schema, source)
    }

    /// The state schema with no source: the catalog has the state schema, and a session has no state, as for a
    /// forwarded capability. Give the source later with [`Capability::state_source`].
    pub fn declared_state(mut self, schema: Value) -> Self {
        self.derived.state = false;
        self.state = Some((schema, None));
        self
    }

    /// The source of the state that [`Capability::declared_state`] declares.
    pub fn state_source<T: Serialize + Send + Sync + 'static>(
        mut self,
        source: impl Fn(&C) -> watch::Receiver<T> + Send + Sync + 'static,
    ) -> Self {
        let Some((schema, _)) = self.state.take() else {
            let problem = format!("{} has a state source and no state schema", self.id);
            self.problems.push(problem);
            return self;
        };
        self.set_state(schema, source)
    }

    fn set_state<T: Serialize + Send + Sync + 'static>(
        mut self,
        schema: Value,
        source: impl Fn(&C) -> watch::Receiver<T> + Send + Sync + 'static,
    ) -> Self {
        let source: StateFn<C> = Arc::new(move |context: &C| Box::new(source(context)));
        self.state = Some((schema, Some(source)));
        self
    }

    /// The input type. Its schema is the input schema of the capability.
    pub fn input<T: JsonSchema + DeserializeOwned>(mut self) -> Capability<C, T, O, F, T> {
        let (schema, types) = schema_of::<T>();
        self.input = Some(schema);
        self.derived.input = true;
        self.add_types(types);
        self.retype()
    }

    /// The input type, with a schema that you write. The schema can refer to the types of [`App::r#type`].
    pub fn input_schema<T: DeserializeOwned>(mut self, schema: Value) -> Capability<C, T, O, F, T> {
        self.input = Some(schema);
        self.derived.input = false;
        self.retype()
    }

    pub fn views(mut self, views: Value) -> Self {
        self.views = Some(views);
        self
    }

    /// The type of the value. Its schema is the output schema of the capability.
    pub fn output<T: JsonSchema + Serialize>(mut self) -> Capability<C, I, T, F, X> {
        let (schema, types) = schema_of::<T>();
        self.output = Some(schema);
        self.derived.output = true;
        self.add_types(types);
        self.retype()
    }

    pub fn output_schema<T: Serialize>(mut self, schema: Value) -> Capability<C, I, T, F, X> {
        self.output = Some(schema);
        self.derived.output = false;
        self.retype()
    }

    /// The failures: an enum with `#[serde(tag = "_tag")]`. Each variant is one failure, and its name is the tag.
    pub fn failures<T: JsonSchema + Serialize>(mut self) -> Capability<C, I, O, T, X> {
        let (schema, types) = schema_of::<T>();
        self.add_types(types);
        self.derived.failures = true;
        match failures_of(&schema) {
            Ok(failures) => self.failures = failures,
            Err(problem) => self
                .problems
                .push(format!("the failures of {}: {problem}", self.id)),
        }
        self.retype()
    }

    /// The failures, with a schema that you write for each tag. Each value of `T` is an object with its tag in `_tag`.
    pub fn failure_schemas<T: Serialize, S: Into<String>>(
        mut self,
        failures: impl IntoIterator<Item = (S, Value)>,
    ) -> Capability<C, I, O, T, X> {
        self.failures = failures
            .into_iter()
            .map(|(tag, schema)| (tag.into(), schema))
            .collect();
        self.derived.failures = false;
        self.retype()
    }
}

impl<C, I, O, F, X> Capability<C, I, O, F, X>
where
    C: Send + Sync + 'static,
    I: DeserializeOwned + Send + 'static,
    O: Serialize + Send + 'static,
    F: Serialize + Send + 'static,
{
    /// The work of the capability. The future gives the value, a failure (with [`crate::fail`]), a call failure (with
    /// [`crate::fail_call`]) or a defect. When the call is cancelled, the core drops the future, unless the capability
    /// has [`Capability::finish_after_cancel`].
    pub fn run<Run, Work>(self, run: Run) -> CapabilityDefinition<C, X, O, F>
    where
        Run: Fn(I, Call<C>) -> Work + Send + Sync + 'static,
        Work: Future<Output = RunResult<O, F>> + Send + 'static,
    {
        self.check(move |input, call| run(input, call).map_ok(Verdict::Positive))
    }

    pub fn check<Run, Work>(self, run: Run) -> CapabilityDefinition<C, X, O, F>
    where
        Run: Fn(I, Call<C>) -> Work + Send + Sync + 'static,
        Work: Future<Output = RunResult<Verdict<O>, F>> + Send + 'static,
    {
        let has_input = self.input.is_some();
        let has_output = self.output.is_some();
        let run: ErasedRun<C> = Arc::new(move |input: Value, call: Call<C>| {
            let input: I = decode(if has_input { input } else { Value::Null })
                .map_err(|error| error.to_string())?;
            let work = run(input, call);
            Ok(Box::pin(async move {
                match work.await {
                    Ok(verdict) => {
                        let (value, negative) = match verdict {
                            Verdict::Positive(value) => (value, false),
                            Verdict::Negative(value) => (value, true),
                        };
                        let output = if has_output {
                            serde_json::to_value(value)?
                        } else {
                            Value::Null
                        };
                        Ok(Outcome::reported(output, negative))
                    }
                    Err(RunError::Failure(failure)) => {
                        Ok(Outcome::Failure(serde_json::to_value(failure)?))
                    }
                    Err(RunError::CallFailure(failure)) => Err(failure.into()),
                    Err(RunError::Defect(defect)) => Err(defect),
                }
            }) as BoxFuture<'static, _>)
        });
        self.finish(Dispatch::Local(run))
    }

    /// Forward each call to the provider that `provider` gives for the context of the session, for example an
    /// [`crate::http::HttpClient`]. The session validates the input, and the provider gets it unchanged, or `{}` when
    /// the capability has no input schema. The outcome of the provider is the outcome of the call, and the schemas do not
    /// check it. The availability of the capability is the one that the provider gives.
    /// The capability keeps its state schema in the catalog, and has no state in a session.
    pub fn forward(
        mut self,
        provider: impl Fn(&C) -> Arc<dyn Provider> + Send + Sync + 'static,
    ) -> CapabilityDefinition<C, X, O, F> {
        self.availability = None;
        self.finish(Dispatch::Forward(Arc::new(provider)))
    }

    fn finish(self, run: Dispatch<C>) -> CapabilityDefinition<C, X, O, F> {
        CapabilityDefinition {
            id: self.id,
            description: self.description,
            audience: self.audience,
            input_property_audience: self.input_property_audience,
            access: self.access,
            read_only: self.read_only,
            destructive: self.destructive,
            idempotent: self.idempotent,
            finish_after_cancel: self.finish_after_cancel,
            input: self.input,
            output: self.output,
            views: self.views,
            failures: self.failures,
            types: self.types,
            problems: self.problems,
            availability: self.availability,
            state: self.state,
            derived: self.derived,
            run,
            fixed_input: PhantomData,
            outcome: PhantomData,
        }
    }
}

fn failures_of(schema: &Value) -> Result<Vec<(String, Value)>, String> {
    let variants: Vec<&Value> = match schema
        .get("oneOf")
        .or_else(|| schema.get("anyOf"))
        .and_then(Value::as_array)
    {
        Some(variants) => variants.iter().collect(),
        None => vec![schema],
    };
    variants
        .into_iter()
        .map(|variant| {
            let tag = variant
                .pointer("/properties/_tag/const")
                .and_then(Value::as_str)
                .ok_or("each variant must be an object with a constant _tag. Use #[serde(tag = \"_tag\")]")?;
            let mut variant = variant.clone();
            if let Some(object) = variant.as_object_mut() {
                object.remove("title");
                object.remove("description");
            }
            Ok((tag.to_owned(), variant))
        })
        .collect()
}

/// A capability, ready for [`App::capability`]. `X` is the type of a fixed input of an alias: the input type, or
/// [`NoInput`]. `O` and `F` are the types of the value and of the failures, which a format of the command line gets.
pub struct CapabilityDefinition<C, X = NoInput, O = (), F = NoFailure> {
    pub(crate) id: String,
    pub(crate) description: String,
    pub(crate) audience: Vec<String>,
    pub(crate) input_property_audience: BTreeMap<String, Vec<String>>,
    pub(crate) access: Option<Value>,
    pub(crate) read_only: bool,
    pub(crate) destructive: Option<bool>,
    pub(crate) idempotent: Option<bool>,
    pub(crate) finish_after_cancel: bool,
    pub(crate) input: Option<Value>,
    pub(crate) output: Option<Value>,
    views: Option<Value>,
    pub(crate) failures: Vec<(String, Value)>,
    types: Map<String, Value>,
    problems: Vec<String>,
    pub(crate) availability: Option<AvailabilityFn<C>>,
    pub(crate) state: Option<(Value, Option<StateFn<C>>)>,
    derived: Derived,
    pub(crate) run: Dispatch<C>,
    fixed_input: PhantomData<fn(X)>,
    outcome: PhantomData<fn() -> (O, F)>,
}

impl<C, X, O, F> CapabilityDefinition<C, X, O, F> {
    /// The capability with each call forwarded to the provider that `provider` gives, as [`Capability::forward`]
    /// does, also when the definition already has its work.
    pub fn forward(
        mut self,
        provider: impl Fn(&C) -> Arc<dyn Provider> + Send + Sync + 'static,
    ) -> Self {
        self.availability = None;
        self.run = Dispatch::Forward(Arc::new(provider));
        self
    }

    /// The definition without the types of its input, its value and its failures, to keep definitions with
    /// different types in one list.
    pub fn untyped(self) -> CapabilityDefinition<C> {
        CapabilityDefinition {
            id: self.id,
            description: self.description,
            audience: self.audience,
            input_property_audience: self.input_property_audience,
            access: self.access,
            read_only: self.read_only,
            destructive: self.destructive,
            idempotent: self.idempotent,
            finish_after_cancel: self.finish_after_cancel,
            input: self.input,
            output: self.output,
            views: self.views,
            failures: self.failures,
            types: self.types,
            problems: self.problems,
            availability: self.availability,
            state: self.state,
            derived: self.derived,
            run: self.run,
            fixed_input: PhantomData,
            outcome: PhantomData,
        }
    }
}

/// An event that is being declared. `I` and `P` are the types of the input and of the payload. `X` is the type of a
/// fixed input of an alias: `I`, or [`NoInput`] when the event has no input. Finish it with [`Event::subscribe`].
pub struct Event<C, I = (), P = NoPayload, X = NoInput> {
    id: String,
    description: String,
    audience: Vec<String>,
    access: Option<Value>,
    input: Option<Value>,
    payload: Option<Value>,
    types: Map<String, Value>,
    problems: Vec<String>,
    derived: Derived,
    marker: PhantomData<fn(I, C) -> P>,
    fixed_input: PhantomData<fn(X)>,
}

impl<C> Event<C> {
    pub fn new(id: impl Into<String>, description: impl Into<String>) -> Self {
        Event {
            id: id.into(),
            description: description.into(),
            audience: Vec::new(),
            access: None,
            input: None,
            payload: None,
            types: Map::new(),
            problems: Vec::new(),
            derived: Derived::default(),
            marker: PhantomData,
            fixed_input: PhantomData,
        }
    }
}

impl<C, I, P, X> Event<C, I, P, X> {
    fn retype<I2, P2, X2>(self) -> Event<C, I2, P2, X2> {
        Event {
            id: self.id,
            description: self.description,
            audience: self.audience,
            access: self.access,
            input: self.input,
            payload: self.payload,
            types: self.types,
            problems: self.problems,
            derived: self.derived,
            marker: PhantomData,
            fixed_input: PhantomData,
        }
    }

    fn add_types(&mut self, types: Map<String, Value>) {
        for (name, schema) in types {
            if let Some(existing) = self.types.get(&name)
                && *existing != schema
            {
                self.problems
                    .push(format!("the type {name} has two different schemas"));
            }
            self.types.insert(name, schema);
        }
    }

    pub fn access(mut self, access: impl Into<Value>) -> Self {
        self.access = Some(access.into());
        self
    }

    /// The targets that can follow the event.
    pub fn audience<S: Into<String>>(mut self, targets: impl IntoIterator<Item = S>) -> Self {
        self.audience = targets.into_iter().map(Into::into).collect();
        self
    }

    /// The input type of a subscription. Its schema is the input schema of the event.
    pub fn input<T: JsonSchema + DeserializeOwned>(mut self) -> Event<C, T, P, T> {
        let (schema, types) = schema_of::<T>();
        self.input = Some(schema);
        self.derived.input = true;
        self.add_types(types);
        self.retype()
    }

    pub fn input_schema<T: DeserializeOwned>(mut self, schema: Value) -> Event<C, T, P, T> {
        self.input = Some(schema);
        self.derived.input = false;
        self.retype()
    }

    /// The type of the data of each occurrence. Its schema is the payload schema of the event.
    pub fn payload<T: JsonSchema + Serialize>(mut self) -> Event<C, I, T, X> {
        let (schema, types) = schema_of::<T>();
        self.payload = Some(schema);
        self.derived.payload = true;
        self.add_types(types);
        self.retype()
    }

    pub fn payload_schema<T: Serialize>(mut self, schema: Value) -> Event<C, I, T, X> {
        self.payload = Some(schema);
        self.derived.payload = false;
        self.retype()
    }
}

impl<C, I, P, X> Event<C, I, P, X>
where
    C: Send + Sync + 'static,
    I: DeserializeOwned + Send + 'static,
    P: Serialize + Send + 'static,
{
    /// The provider of the event: a stream of occurrences for each subscription. An `Err` item, or a panic, ends the
    /// subscription with the call failure `internal`. An `Err` item whose cause is a [`CallFailure`] ends it with
    /// `internal` and the message of that call failure. To refuse the subscription with its kind, use
    /// [`Self::try_subscribe`]. The end of the stream ends the subscription as complete. When the subscription ends in
    /// another way, the core drops the stream.
    pub fn subscribe<Provider, Occurrences>(self, provider: Provider) -> EventDefinition<C, X, P>
    where
        Provider: Fn(I, Subscription<C>) -> Occurrences + Send + Sync + 'static,
        Occurrences: Stream<Item = Result<Emitted<P>, Defect>> + Send + 'static,
    {
        self.try_subscribe(move |input, subscription| Ok(provider(input, subscription)))
    }

    /// As [`Self::subscribe`], but the provider can refuse the subscription before it starts with a call failure. The
    /// client gets that call failure with its kind and its message.
    pub fn try_subscribe<S>(
        self,
        provider: impl Fn(I, Subscription<C>) -> Result<S, CallFailure> + Send + Sync + 'static,
    ) -> EventDefinition<C, X, P>
    where
        S: Stream<Item = Result<Emitted<P>, Defect>> + Send + 'static,
    {
        let has_input = self.input.is_some();
        let subscribe: ErasedSubscribe<C> =
            Arc::new(move |input: Value, subscription: Subscription<C>| {
                let input: I = decode(if has_input { input } else { Value::Null })
                    .map_err(|error| CallFailure::new(Kind::InvalidInput, error.to_string()))?;
                let stream = provider(input, subscription)?.map(|item| {
                    let emitted = item?;
                    Ok(Emitted {
                        data: serde_json::to_value(emitted.data)?,
                        event_id: emitted.event_id,
                        timestamp: emitted.timestamp,
                        cursor: emitted.cursor,
                        truncated: emitted.truncated,
                    })
                });
                Ok(EventSource::Ready(stream.boxed()))
            });
        self.finish(subscribe)
    }

    /// Forward each subscription to the provider that `provider` gives for the context of the session, with the input,
    /// the cursor and `maxAgeMs`. The occurrences of the provider, with their cursors, are the occurrences of the event,
    /// and the payload schema does not check them. A refusal of the provider refuses the subscription with its kind, and
    /// a call failure of its stream ends the subscription with `internal`.
    pub fn forward(
        self,
        provider: impl Fn(&C) -> Arc<dyn Provider> + Send + Sync + 'static,
    ) -> EventDefinition<C, X, P> {
        let subscribe = forwarded(&self.id, self.input.is_some(), provider);
        self.finish(subscribe)
    }

    fn finish(self, subscribe: ErasedSubscribe<C>) -> EventDefinition<C, X, P> {
        EventDefinition {
            id: self.id,
            description: self.description,
            audience: self.audience,
            access: self.access,
            input: self.input,
            payload: self.payload,
            types: self.types,
            problems: self.problems,
            derived: self.derived,
            subscribe,
            fixed_input: PhantomData,
            payload_type: PhantomData,
        }
    }
}

fn forwarded<C: Send + Sync + 'static>(
    id: &str,
    has_input: bool,
    provider: impl Fn(&C) -> Arc<dyn Provider> + Send + Sync + 'static,
) -> ErasedSubscribe<C> {
    let id = Arc::<str>::from(id);
    Arc::new(move |input, subscription| {
        let input = if has_input {
            input
        } else {
            Value::Object(serde_json::Map::new())
        };
        let provider = provider(subscription.context());
        let id = id.clone();
        let options = SubscribeOptions {
            cancel: subscription.cancel,
            cursor: subscription.cursor,
            max_age_ms: subscription.max_age_ms.map(|ms| ms as f64),
        };
        Ok(EventSource::Forwarded(Box::pin(async move {
            let stream = provider.subscribe(&id, input, options).await?;
            Ok(stream
                .map_ok(|item| Emitted {
                    data: item.data,
                    event_id: Some(item.event_id),
                    timestamp: Some(item.timestamp),
                    truncated: item.truncated,
                    cursor: item.cursor,
                })
                .map_err(Defect::from)
                .boxed())
        })))
    })
}

/// An event, ready for [`App::event`]. `X` is the type of a fixed input of an alias: the input type of a subscription,
/// or [`NoInput`]. `P` is the type of the payload, which a format of the command line gets.
pub struct EventDefinition<C, X = NoInput, P = NoPayload> {
    pub(crate) id: String,
    pub(crate) description: String,
    pub(crate) audience: Vec<String>,
    pub(crate) access: Option<Value>,
    pub(crate) input: Option<Value>,
    pub(crate) payload: Option<Value>,
    types: Map<String, Value>,
    problems: Vec<String>,
    derived: Derived,
    pub(crate) subscribe: ErasedSubscribe<C>,
    fixed_input: PhantomData<fn(X)>,
    payload_type: PhantomData<fn() -> P>,
}

impl<C: Send + Sync + 'static, X, P> EventDefinition<C, X, P> {
    /// The event with each subscription forwarded to the provider that `provider` gives, as [`Event::forward`] does,
    /// also when the definition already has its provider of occurrences.
    pub fn forward(
        mut self,
        provider: impl Fn(&C) -> Arc<dyn Provider> + Send + Sync + 'static,
    ) -> Self {
        self.subscribe = forwarded(&self.id, self.input.is_some(), provider);
        self
    }
}

impl<C, X, P> EventDefinition<C, X, P> {
    /// The definition without the types of its input and its payload, to keep definitions with different types in
    /// one list.
    pub fn untyped(self) -> EventDefinition<C> {
        EventDefinition {
            id: self.id,
            description: self.description,
            audience: self.audience,
            access: self.access,
            input: self.input,
            payload: self.payload,
            types: self.types,
            problems: self.problems,
            derived: self.derived,
            subscribe: self.subscribe,
            fixed_input: PhantomData,
            payload_type: PhantomData,
        }
    }
}

pub(crate) struct ServedCapability<C> {
    pub(crate) definition: CapabilityDefinition<C>,
    pub(crate) input: Option<Validator>,
    pub(crate) output: Option<Validator>,
    pub(crate) failures: HashMap<String, FailureValidator>,
}

pub(crate) struct ServedEvent<C> {
    pub(crate) definition: EventDefinition<C>,
    pub(crate) input: Option<Validator>,
    pub(crate) payload: Option<Validator>,
}

type OnDefect = Arc<dyn Fn(&str, &Defect) + Send + Sync>;

/// The capabilities and events of a catalog with no work, for [`App::forward_rest`]. `acid-cat generate --core rust`
/// writes them in the function `declarations`.
pub struct Declarations<C> {
    capabilities: Vec<Capability<C>>,
    events: Vec<Event<C>>,
}

impl<C> Default for Declarations<C> {
    fn default() -> Self {
        Self::new()
    }
}

impl<C> Declarations<C> {
    pub fn new() -> Self {
        Declarations {
            capabilities: Vec::new(),
            events: Vec::new(),
        }
    }

    pub fn capability<I, O, F, X>(mut self, capability: Capability<C, I, O, F, X>) -> Self {
        self.capabilities.push(capability.retype());
        self
    }

    pub fn event<I, P, X>(mut self, event: Event<C, I, P, X>) -> Self {
        self.events.push(event.retype());
        self
    }
}

/// An application that is being declared. Finish it with [`App::build`].
pub struct App<C> {
    auth: crate::access::Authorization<C>,
    title: Option<String>,
    description: Option<String>,
    targets: Vec<(String, Target)>,
    #[cfg(feature = "native")]
    cli_aliases: Vec<(String, CliAliases)>,
    types: Map<String, Value>,
    capabilities: Vec<CapabilityDefinition<C>>,
    events: Vec<EventDefinition<C>>,
    skills: Vec<Skill>,
    on_defect: Option<OnDefect>,
}

impl<C: Send + Sync + 'static> Default for App<C> {
    fn default() -> Self {
        Self::new()
    }
}

impl<C: Send + Sync + 'static> App<C> {
    pub fn new() -> Self {
        App {
            auth: crate::access::Authorization::new(),
            title: None,
            description: None,
            targets: Vec::new(),
            #[cfg(feature = "native")]
            cli_aliases: Vec::new(),
            types: Map::new(),
            capabilities: Vec::new(),
            events: Vec::new(),
            skills: Vec::new(),
            on_defect: None,
        }
    }

    pub fn scopes(mut self, names: impl IntoIterator<Item = impl Into<String>>) -> Self {
        self.auth.names = Some(names.into_iter().map(Into::into).collect());
        self
    }

    pub fn scope(
        mut self,
        name: impl Into<String>,
        resolve: impl Fn(&C) -> Result<(), CallFailure> + Send + Sync + 'static,
    ) -> Self {
        self.auth.scopes.insert(name.into(), Arc::new(resolve));
        self
    }

    pub fn guard(
        mut self,
        id: impl Into<String>,
        guard: impl Fn(&C) -> Result<(), CallFailure> + Send + Sync + 'static,
    ) -> Self {
        self.auth
            .guards
            .entry(id.into())
            .or_default()
            .push(Arc::new(guard));
        self
    }

    pub fn title(mut self, title: impl Into<String>) -> Self {
        self.title = Some(title.into());
        self
    }

    /// What the application does. It is also the MCP instructions of the server, if the server gives none.
    pub fn description(mut self, description: impl Into<String>) -> Self {
        self.description = Some(description.into());
        self
    }

    /// A target, and the surfaces that serve it.
    pub fn target<S: Into<String>>(
        mut self,
        name: impl Into<String>,
        surfaces: impl IntoIterator<Item = S>,
    ) -> Self {
        let surfaces = surfaces.into_iter().map(Into::into).collect();
        self.targets.push((
            name.into(),
            Target {
                surfaces,
                ..Target::default()
            },
        ));
        self
    }

    /// A target with all its members: its surfaces, a description of its clients, and the options of its surfaces.
    pub fn target_with(mut self, name: impl Into<String>, target: Target) -> Self {
        self.targets.push((name.into(), target));
        self
    }

    /// The aliases of the command line of a target. The catalog writes them in `options.cli` of the target.
    #[cfg(feature = "native")]
    pub fn cli_aliases(mut self, target: impl Into<String>, aliases: CliAliases) -> Self {
        self.cli_aliases.push((target.into(), aliases));
        self
    }

    /// A shared type for the schemas that you write: refer to it with `{ "$ref": "#/$defs/<name>" }`.
    pub fn r#type(mut self, name: impl Into<String>, schema: Value) -> Self {
        self.types.insert(name.into(), schema);
        self
    }

    pub fn capability<X, O, F>(mut self, capability: CapabilityDefinition<C, X, O, F>) -> Self {
        self.capabilities.push(capability.untyped());
        self
    }

    pub fn event<X, P>(mut self, event: EventDefinition<C, X, P>) -> Self {
        self.events.push(event.untyped());
        self
    }

    /// A skill that the MCP server of each target that names it in `options.mcp.skills` serves
    /// (spec/surfaces/mcp.md#skills).
    pub fn skill(mut self, skill: Skill) -> Self {
        self.skills.push(skill);
        self
    }

    /// Forward each capability and each event of `declarations` that the application does not have yet to the provider
    /// that `provider` gives for the context of the session, as [`Capability::forward`] and [`Event::forward`] do.
    /// Call it after the capabilities and the events that the program runs itself.
    pub fn forward_rest(
        mut self,
        declarations: Declarations<C>,
        provider: impl Fn(&C) -> Arc<dyn Provider> + Send + Sync + 'static,
    ) -> Self {
        let provider: ProviderOf<C> = Arc::new(provider);
        let to = || {
            let provider = provider.clone();
            move |context: &C| provider(context)
        };
        for capability in declarations.capabilities {
            if !self.has(&capability.id) {
                self.capabilities.push(capability.forward(to()));
            }
        }
        for event in declarations.events {
            if !self.has(&event.id) {
                self.events.push(event.forward(to()));
            }
        }
        self
    }

    fn has(&self, id: &str) -> bool {
        self.capabilities
            .iter()
            .any(|capability| capability.id == id)
            || self.events.iter().any(|event| event.id == id)
    }

    /// Record a defect: the id of the capability or the event, and the cause. The default writes it to standard error.
    pub fn on_defect(mut self, on_defect: impl Fn(&str, &Defect) + Send + Sync + 'static) -> Self {
        self.on_defect = Some(Arc::new(on_defect));
        self
    }

    /// Check the application and write its catalog. The result is the application, ready to serve, or the rules
    /// that it breaks.
    pub fn build(mut self) -> Result<Arc<Application<C>>, Vec<String>> {
        let mut problems = Vec::new();
        let mut types = self.types;
        let mut merge = |more: &Map<String, Value>, problems: &mut Vec<String>| {
            for (name, schema) in more {
                match types.get(name) {
                    Some(existing) if existing != schema => {
                        problems.push(format!("the type {name} has two different schemas"))
                    }
                    _ => {
                        types.insert(name.clone(), schema.clone());
                    }
                }
            }
        };
        for capability in &self.capabilities {
            problems.extend(capability.problems.iter().cloned());
            merge(&capability.types, &mut problems);
        }
        for event in &self.events {
            problems.extend(event.problems.iter().cloned());
            merge(&event.types, &mut problems);
        }
        share_types(&mut self.capabilities, &mut self.events, &mut types);
        #[cfg(feature = "native")]
        for (name, aliases) in self.cli_aliases {
            let Some((_, target)) = self.targets.iter_mut().find(|(each, _)| *each == name) else {
                problems.push(format!("the aliases of the command line are for the target {name}, which is not a target of the application"));
                continue;
            };
            let mut options = match target.options.take() {
                None => Map::new(),
                Some(Value::Object(options)) => options,
                Some(_) => {
                    problems.push(format!("target {name}: options must be an object"));
                    continue;
                }
            };
            let mut existing_cli = None;
            if let Some(existing) = options.shift_remove("cli") {
                match existing {
                    Value::Object(cli)
                        if !cli.contains_key("aliases") && !cli.contains_key("default") =>
                    {
                        existing_cli = Some(cli);
                    }
                    other => {
                        problems.push(format!("target {name}: give the aliases with App::cli_aliases or in options.cli, not in both"));
                        options.insert("cli".into(), other);
                    }
                }
            }
            match aliases.into_options() {
                Ok(Value::Object(cli)) => {
                    let mut merged = existing_cli.unwrap_or_default();
                    merged.extend(cli);
                    options.insert("cli".into(), Value::Object(merged));
                }
                Ok(cli) => {
                    options.insert("cli".into(), cli);
                }
                Err(alias_problems) => {
                    if let Some(cli) = existing_cli {
                        options.insert("cli".into(), Value::Object(cli));
                    }
                    problems.extend(
                        alias_problems
                            .into_iter()
                            .map(|problem| format!("target {name}: {problem}")),
                    );
                }
            }
            target.options = Some(Value::Object(options));
        }

        #[cfg(feature = "native")]
        let (target_skills, given_skills) =
            collect_target_skills(&self.targets, self.skills, &mut problems);
        #[cfg(not(feature = "native"))]
        let _ = collect_target_skills(&self.targets, self.skills, &mut problems);

        let mut document =
            catalog::Catalog::new(self.title.as_deref(), self.description.as_deref());
        if let Some(names) = &self.auth.names {
            document.scopes(names.clone());
        }
        for (name, target) in &self.targets {
            document.target(name, target.clone());
        }
        for (name, schema) in &types {
            document.r#type(name, schema.clone());
        }
        for capability in &self.capabilities {
            document.capability(
                &capability.id,
                catalog::Capability {
                    description: capability.description.clone(),
                    audience: capability.audience.clone(),
                    input_property_audience: capability.input_property_audience.clone(),
                    access: capability.access.clone(),
                    input: capability.input.clone(),
                    output: capability.output.clone(),
                    views: capability.views.clone(),
                    failures: capability.failures.clone(),
                    read_only: capability.read_only,
                    destructive: capability.destructive,
                    idempotent: capability.idempotent,
                    state: capability.state.as_ref().map(|(schema, _)| schema.clone()),
                },
            );
        }
        for event in &self.events {
            document.event(
                &event.id,
                catalog::Event {
                    description: event.description.clone(),
                    audience: event.audience.clone(),
                    access: event.access.clone(),
                    input: event.input.clone(),
                    payload: event.payload.clone(),
                },
            );
        }
        let json = match document.to_json() {
            Ok(json) => json,
            Err(rules) => {
                problems.extend(rules);
                Value::Null
            }
        };

        let validator =
            |what: &str, schema: &Option<Value>, problems: &mut Vec<String>| -> Option<Validator> {
                let schema = schema.as_ref()?;
                match Validator::new(schema, &types) {
                    Ok(validator) => Some(validator),
                    Err(error) => {
                        problems.push(format!("{what} is not a valid JSON Schema: {error}"));
                        None
                    }
                }
            };
        let mut capabilities = Vec::new();
        for definition in self.capabilities {
            let input = validator(
                &format!("the input schema of {}", definition.id),
                &definition.input,
                &mut problems,
            );
            let output = validator(
                &format!("the output schema of {}", definition.id),
                &definition.output,
                &mut problems,
            );
            let mut failures = HashMap::new();
            for (tag, schema) in &definition.failures {
                match FailureValidator::new(schema, &types) {
                    Ok(checked) => {
                        failures.insert(tag.clone(), checked);
                    }
                    Err(error) => {
                        problems.push(format!(
                            "the failure {tag} of {} is not a valid JSON Schema: {error}",
                            definition.id
                        ));
                    }
                }
            }
            capabilities.push(Arc::new(ServedCapability {
                definition,
                input,
                output,
                failures,
            }));
        }
        let mut events = Vec::new();
        for definition in self.events {
            let input = validator(
                &format!("the input schema of {}", definition.id),
                &definition.input,
                &mut problems,
            );
            let payload = validator(
                &format!("the payload schema of {}", definition.id),
                &definition.payload,
                &mut problems,
            );
            events.push(Arc::new(ServedEvent {
                definition,
                input,
                payload,
            }));
        }
        if !problems.is_empty() {
            return Err(problems);
        }
        let target_catalogs = self
            .targets
            .iter()
            .map(|(name, _)| (name.clone(), Arc::new(target_catalog(&json, name))))
            .collect();
        let on_defect = self.on_defect.unwrap_or_else(|| {
            Arc::new(|id: &str, defect: &Defect| {
                eprintln!("A capability or an event failed with a defect: {id}: {defect}")
            })
        });
        Ok(Arc::new(Application {
            auth: self.auth,
            catalog: json,
            target_catalogs,
            capabilities,
            events,
            #[cfg(feature = "native")]
            target_skills,
            #[cfg(feature = "native")]
            given_skills,
            on_defect,
        }))
    }
}

/// An application, checked and ready to serve. Sessions and surfaces serve it.
pub struct Application<C> {
    pub(crate) auth: crate::access::Authorization<C>,
    catalog: Value,
    target_catalogs: HashMap<String, Arc<Value>>,
    pub(crate) capabilities: Vec<Arc<ServedCapability<C>>>,
    pub(crate) events: Vec<Arc<ServedEvent<C>>>,
    #[cfg(feature = "native")]
    target_skills: HashMap<String, Vec<String>>,
    #[cfg(feature = "native")]
    given_skills: HashMap<String, Skill>,
    pub(crate) on_defect: OnDefect,
}

impl<C> Application<C> {
    pub fn catalog(&self) -> &Value {
        &self.catalog
    }

    /// The catalog of the application as JSON text in canonical form (spec/catalog.md#canonical-form).
    pub fn render_catalog(&self) -> String {
        catalog::canonical_text(&self.catalog)
    }

    /// The catalog of a target (spec/catalog.md#the-catalog-of-a-target).
    pub fn target_catalog(&self, target: &str) -> Arc<Value> {
        self.target_catalogs
            .get(target)
            .cloned()
            .unwrap_or_else(|| Arc::new(target_catalog(&self.catalog, target)))
    }

    #[cfg(feature = "capnp")]
    pub(crate) fn has_target_capability(&self, target: &str, id: &str) -> bool {
        self.target_catalog(target)
            .get("capabilities")
            .and_then(Value::as_object)
            .is_some_and(|caps| caps.contains_key(id))
    }

    /// The description of the application, which is the default MCP instructions.
    pub fn description(&self) -> Option<&str> {
        self.catalog.get("description").and_then(Value::as_str)
    }

    #[cfg(feature = "native")]
    pub(crate) fn resolve_skills(&self, target: &str) -> Result<Vec<Arc<ServedSkill>>, String> {
        let Some(names) = self.target_skills.get(target) else {
            return Ok(Vec::new());
        };
        let mut skills = Vec::with_capacity(names.len());
        for name in names {
            match served_skill(name, self.given_skills.get(name)) {
                Ok(skill) => skills.push(Arc::new(skill)),
                Err(problem) => {
                    return Err(format!(
                        "the skill {name} of the target {target}: {problem}"
                    ));
                }
            }
        }
        Ok(skills)
    }

    pub(crate) fn defect(&self, id: &str, defect: &Defect) {
        (self.on_defect)(id, defect);
    }
}

fn collect_target_skills(
    targets: &[(String, Target)],
    given: Vec<Skill>,
    problems: &mut Vec<String>,
) -> (HashMap<String, Vec<String>>, HashMap<String, Skill>) {
    let mut given_map = HashMap::with_capacity(given.len());
    for skill in given {
        if given_map.contains_key(&skill.name) {
            problems.push(format!("the skill {} is given two times", skill.name));
            continue;
        }
        given_map.insert(skill.name.clone(), skill);
    }
    let mut by_target = HashMap::with_capacity(targets.len());
    for (target, declared) in targets {
        let names = target_skills(
            target,
            &declared.surfaces,
            declared.options.as_ref(),
            problems,
        );
        by_target.insert(target.clone(), names);
    }
    (by_target, given_map)
}

pub(crate) fn call<C>(
    context: Arc<C>,
    target: Arc<str>,
    application: Arc<Application<C>>,
    cancel: CancellationToken,
    attachments: CallAttachments,
) -> Call<C> {
    Call {
        context,
        target,
        application,
        cancel,
        attachments,
    }
}

pub(crate) fn subscription<C>(
    context: Arc<C>,
    target: Arc<str>,
    application: Arc<Application<C>>,
    cursor: Option<String>,
    max_age_ms: Option<u64>,
    cancel: CancellationToken,
) -> Subscription<C> {
    Subscription {
        context,
        target,
        application,
        cursor,
        max_age_ms,
        cancel,
    }
}

struct DerivedSchema<'a> {
    failure_tag: Option<&'a String>,
    schema: &'a mut Value,
}

fn derived_schemas<'a, C>(
    capabilities: &'a mut [CapabilityDefinition<C>],
    events: &'a mut [EventDefinition<C>],
) -> Vec<DerivedSchema<'a>> {
    let mut schemas = Vec::new();
    for capability in capabilities.iter_mut() {
        let derived = capability.derived;
        let state = capability.state.as_mut().map(|(schema, _)| schema);
        [
            (derived.input, capability.input.as_mut()),
            (derived.output, capability.output.as_mut()),
            (derived.state, state),
        ]
        .into_iter()
        .filter_map(|(derived, schema)| schema.filter(|_| derived))
        .for_each(|schema| {
            schemas.push(DerivedSchema {
                failure_tag: None,
                schema,
            })
        });
        if derived.failures {
            for (tag, schema) in capability.failures.iter_mut() {
                schemas.push(DerivedSchema {
                    failure_tag: Some(&*tag),
                    schema,
                });
            }
        }
    }
    for event in events.iter_mut() {
        let derived = event.derived;
        [
            (derived.input, event.input.as_mut()),
            (derived.payload, event.payload.as_mut()),
        ]
        .into_iter()
        .filter_map(|(derived, schema)| schema.filter(|_| derived))
        .for_each(|schema| {
            schemas.push(DerivedSchema {
                failure_tag: None,
                schema,
            })
        });
    }
    schemas
}

fn share_types<C>(
    capabilities: &mut [CapabilityDefinition<C>],
    events: &mut [EventDefinition<C>],
    types: &mut Map<String, Value>,
) {
    fn named(schema: &Value) -> Option<(String, Value)> {
        let title = schema.get("title")?.as_str()?;
        Some((title.to_owned(), schema.clone()))
    }
    let mut candidates: Vec<(String, Value, usize)> = Vec::new();
    let mut note = |candidate: Option<(String, Value)>| {
        let Some((name, schema)) = candidate else {
            return;
        };
        match candidates
            .iter_mut()
            .find(|(each, value, _)| *each == name && *value == schema)
        {
            Some((_, _, count)) => *count += 1,
            None => candidates.push((name, schema, 1)),
        }
    };
    for DerivedSchema {
        failure_tag,
        schema,
    } in derived_schemas(capabilities, events)
    {
        note(match failure_tag {
            Some(tag) => Some((tag.clone(), schema.clone())),
            None => named(schema),
        });
    }
    let is_type_name = |name: &str| {
        name.chars()
            .next()
            .is_some_and(|first| first.is_ascii_alphabetic())
            && name
                .chars()
                .all(|each| each.is_ascii_alphanumeric() || each == '_')
    };
    let shared: Vec<(String, Value)> = candidates
        .into_iter()
        .filter(|(name, schema, count)| {
            let mut stored = schema.clone();
            if let Some(object) = stored.as_object_mut() {
                object.remove("title");
            }
            *count >= 2
                && is_type_name(name)
                && types.get(name).is_none_or(|existing| *existing == stored)
        })
        .map(|(name, schema, _)| (name, schema))
        .collect();
    let reference = |schema: &mut Value| {
        if let Some((name, _)) = shared.iter().find(|(_, value)| value == schema) {
            *schema = serde_json::json!({ "$ref": format!("#/$defs/{name}") });
        }
    };
    for (name, schema) in &shared {
        let mut stored = schema.clone();
        if let Some(object) = stored.as_object_mut() {
            object.remove("title");
        }
        types.insert(name.clone(), stored);
    }
    for DerivedSchema { schema, .. } in derived_schemas(capabilities, events) {
        reference(schema);
    }
}
