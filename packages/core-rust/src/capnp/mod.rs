mod bindings;
pub use bindings::Bindings;
#[rustfmt::skip]
#[allow(dead_code, unused_parens, unused_imports, clippy::all)]
pub(crate) mod acidcat_capnp;
mod client;
mod server;
mod transport;

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use crate::attachments::AttachmentStore;
use crate::facts_generated::capnp_facts;

pub use client::{ActiveCall, Client, Subscription};
pub use server::Server;
pub use transport::{
    DialOptions, MuxOptions, ServeOptions, Served, StreamOptions, dial, serve, serve_tcp_listener,
    serve_tls_alpn, tls_client_config_tls13, tls_server_config_tls13,
};

pub const TLS_ALPN: &str = capnp_facts::TLS_ALPN;
pub const DEFAULT_TLS_HANDSHAKE_TIMEOUT: Duration =
    Duration::from_millis(crate::facts_generated::TLS_HANDSHAKE_TIMEOUT_MS_DEFAULT);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CapnpMode {
    Gate,
    Direct,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Header {
    pub name: String,
    pub value: String,
}

#[derive(Clone, Debug)]
pub struct AuthRequest {
    pub bearer_token: String,
    pub metadata: Vec<Header>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AuthRefusal {
    pub status: u16,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AuthStatus {
    pub refused: bool,
    pub refusal: Option<AuthRefusal>,
}

#[derive(Clone, Copy, Debug)]
pub struct CapnpLimits {
    pub max_message_bytes: usize,
    pub traversal_limit_words: usize,
    pub nesting_limit: i32,
}

impl Default for CapnpLimits {
    fn default() -> Self {
        Self {
            max_message_bytes: capnp_facts::MAX_MESSAGE_BYTES_DEFAULT,
            traversal_limit_words: capnp_facts::TRAVERSAL_LIMIT_WORDS_DEFAULT,
            nesting_limit: capnp_facts::NESTING_LIMIT_DEFAULT as i32,
        }
    }
}

impl CapnpLimits {
    pub(crate) fn reader_options(&self) -> ::capnp::message::ReaderOptions {
        let mut opts = ::capnp::message::ReaderOptions::new();
        opts.traversal_limit_in_words(Some(self.traversal_limit_words));
        opts.nesting_limit(self.nesting_limit);
        opts
    }
}

pub type AuthCallback<C> = Arc<
    dyn Fn(AuthRequest) -> Pin<Box<dyn Future<Output = Result<Arc<C>, AuthRefusal>> + Send>>
        + Send
        + Sync,
>;

pub type OwnerResolver = Arc<dyn Fn(Option<&AuthRequest>) -> String + Send + Sync>;

#[derive(Clone)]
pub struct AttachmentsOptions {
    pub store: Option<Arc<dyn AttachmentStore>>,
    pub maximum_bytes: u64,
    pub owner: Option<OwnerResolver>,
}

impl Default for AttachmentsOptions {
    fn default() -> Self {
        Self {
            store: None,
            maximum_bytes: crate::facts_generated::ATTACHMENT_MAX_BYTES_DEFAULT,
            owner: None,
        }
    }
}

pub struct ServerOptions<C: Send + Sync + 'static> {
    pub target: String,
    pub bindings: Option<Bindings>,
    pub mode: CapnpMode,
    pub context: Option<Arc<C>>,
    pub authenticate: Option<AuthCallback<C>>,
    pub limits: CapnpLimits,
    pub buffer_limit: usize,
    pub batch_limit: usize,
    pub auth_timeout: Option<Duration>,
    pub chunk_bytes: usize,
    pub attachments: Option<AttachmentsOptions>,
}

impl<C: Send + Sync + 'static> Default for ServerOptions<C> {
    fn default() -> Self {
        Self {
            target: "api".to_string(),
            bindings: None,
            mode: CapnpMode::Gate,
            context: None,
            authenticate: None,
            limits: CapnpLimits::default(),
            buffer_limit: capnp_facts::EVENT_BUFFER_LIMIT_DEFAULT,
            batch_limit: capnp_facts::MAX_BATCH_SIZE,
            auth_timeout: Some(Duration::from_millis(capnp_facts::AUTH_TIMEOUT_MS_DEFAULT)),
            chunk_bytes: capnp_facts::ATTACHMENT_CHUNK_BYTES_DEFAULT,
            attachments: None,
        }
    }
}
