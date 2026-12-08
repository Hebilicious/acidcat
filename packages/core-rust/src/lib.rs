#![doc = include_str!("../README.md")]

mod app;
mod client;
mod facts_generated;
mod filter;
mod http_client;
mod http_ws;
mod outcome;
mod provider;
mod schema;
mod session;
mod skill;
mod subscription;

pub use app::{
    App, Application, Call, Capability, CapabilityDefinition, Declarations, Emitted, Event,
    EventDefinition, NoInput, NoPayload, StateWatch, Subscription, Target,
};
pub use filter::FilterOp;
pub use outcome::{
    Availability, CallFailure, Defect, Kind, NoFailure, Outcome, RunError, RunResult, fail,
    fail_call,
};
pub use provider::{OccurrenceStream, Provider, ProviderCall, lazy_provider, lazy_provider_with};
pub use session::{DEFAULT_BUFFER_LIMIT, Session, SubscribeOptions};
pub use skill::Skill;
pub use subscription::{Occurrence, Occurrences};

pub mod cli;
pub mod http;
pub mod mcp;
pub mod remote;
