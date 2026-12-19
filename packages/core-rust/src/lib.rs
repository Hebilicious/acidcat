#![cfg_attr(feature = "native", doc = include_str!("../README.md"))]

mod access;
pub use access::Guard;
mod app;
mod attachments;
#[cfg(feature = "native")]
mod client;
#[cfg_attr(not(all(feature = "native", feature = "capnp")), allow(dead_code))]
mod facts_generated;
mod filter;
#[cfg(feature = "native")]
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
pub use attachments::{
    ATTACHMENT_FAILURE_TAG, Attachment, AttachmentError, AttachmentErrorKind, AttachmentMeta,
    AttachmentPutInput, AttachmentStore, AttachmentStream, CallAttachments, MemoryAttachmentStore,
    SessionAttachments, StorePutInput, bytes_stream, is_attachment_handle, is_attachment_schema,
    parse_attachment_uri, read_all_bytes,
};
pub use filter::FilterOp;
pub use outcome::{
    Availability, CallFailure, Defect, Kind, NoFailure, Outcome, RunError, RunResult, Verdict,
    fail, fail_call,
};
pub use provider::{
    CapabilityUpdate, CapabilityUpdateStream, OccurrenceStream, Provider, ProviderCall,
    lazy_provider, lazy_provider_with,
};
pub use session::{DEFAULT_BUFFER_LIMIT, Session, SubscribeOptions};
pub use skill::Skill;
pub use subscription::{Occurrence, Occurrences};

#[cfg(feature = "capnp")]
pub mod capnp;
#[cfg(feature = "capnp")]
pub(crate) use capnp::acidcat_capnp;
#[cfg(feature = "native")]
pub mod cli;
pub mod http;
#[cfg(feature = "native")]
pub mod mcp;
pub mod remote;

pub(crate) fn filled(template: &str, parts: &[(&str, &str)]) -> String {
    let mut text = String::new();
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        let (before, from_brace) = rest.split_at(open);
        text.push_str(before);
        let part = from_brace.find('}').and_then(|close| {
            parts
                .iter()
                .find(|(name, _)| *name == &from_brace[1..close])
                .map(|(_, value)| (close, *value))
        });
        match part {
            Some((close, value)) => {
                text.push_str(value);
                rest = &from_brace[close + 1..];
            }
            None => {
                text.push('{');
                rest = &from_brace[1..];
            }
        }
    }
    text.push_str(rest);
    text
}
