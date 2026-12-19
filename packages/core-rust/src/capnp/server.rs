use std::cell::RefCell;
use std::collections::VecDeque;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use super::bindings::{Bindings, Endpoint, MAX_BATCH, Method, root};
use bytes::Bytes;
use capnp::any_pointer::Owned;
use capnp::capability::{Client as RpcClient, Promise, Rc as CapnpRc};
use capnp::private::capability::internal_get_typed_results;
use capnp_rpc::{RpcSystem, rpc_twoparty_capnp, twoparty};
use futures::StreamExt;
use serde_json::Value;
use tokio::sync::{Notify, mpsc, oneshot};
use tokio::task::LocalSet;
use tokio_util::sync::CancellationToken;

use crate::app::Application;
use crate::attachments::{
    Attachment, AttachmentError, AttachmentErrorKind, AttachmentMeta, AttachmentPutInput,
    AttachmentStore, MemoryAttachmentStore, is_sha256_hex, normalize_attachment_media_type,
    sanitize_attachment_name,
};
use crate::outcome::{Availability, CallFailure, Kind, Outcome};
use crate::provider::CapabilityUpdate;
use crate::session::{Session, SubscribeOptions};
use crate::subscription::Occurrence;

use super::acidcat_capnp::{
    self as proto, active_call, attachment, attachment_writer, capability_watch_sink, event_sink,
    gate, session, subscription_handle,
};
use super::transport::{BoxedRead, BoxedWrite};
use super::{AuthRefusal, AuthRequest, CapnpLimits, CapnpMode, Header, ServerOptions};

enum WorkerCmd {
    Serve {
        reader: BoxedRead,
        writer: BoxedWrite,
    },
    Shutdown {
        reply: oneshot::Sender<()>,
    },
}

pub struct Server<C: Send + Sync + 'static> {
    limits: CapnpLimits,
    pub(super) valid_bindings: bool,
    cmd_tx: mpsc::UnboundedSender<WorkerCmd>,
    closing: Arc<AtomicBool>,
    _phantom: std::marker::PhantomData<C>,
}

struct ServerInner<C: Send + Sync + 'static> {
    app: Arc<Application<C>>,
    options: ServerOptions<C>,
    store: Option<Arc<dyn AttachmentStore>>,
    closing: Arc<AtomicBool>,
    sessions: Mutex<Vec<Arc<SessionState<C>>>>,
}

impl<C: Send + Sync + 'static> Server<C> {
    pub fn new(app: Arc<Application<C>>, options: ServerOptions<C>) -> Arc<Self> {
        let limits = options.limits;
        let valid_bindings = options
            .bindings
            .as_ref()
            .is_none_or(|b| options.target == b.target && b.has_rpc());
        let store = options.attachments.as_ref().map(|att| {
            att.store
                .clone()
                .unwrap_or_else(|| Arc::new(MemoryAttachmentStore::new()))
        });
        let closing = Arc::new(AtomicBool::new(false));
        let inner = Arc::new(ServerInner {
            app,
            options,
            store,
            closing: closing.clone(),
            sessions: Mutex::new(Vec::new()),
        });

        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<WorkerCmd>();
        let worker_inner = inner.clone();
        std::thread::Builder::new()
            .name("acidcat-capnp-server".to_string())
            .spawn(move || {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .expect("capnp server runtime");
                let local = LocalSet::new();
                rt.block_on(local.run_until(async move {
                    while let Some(cmd) = cmd_rx.recv().await {
                        match cmd {
                            WorkerCmd::Serve { reader, writer } => {
                                let srv = worker_inner.clone();
                                tokio::task::spawn_local(async move {
                                    run_connection(srv, reader, writer).await;
                                });
                            }
                            WorkerCmd::Shutdown { reply } => {
                                worker_inner.closing.store(true, Ordering::SeqCst);
                                let active: Vec<Arc<SessionState<C>>> = {
                                    let guard = worker_inner.sessions.lock().unwrap();
                                    guard.clone()
                                };
                                for st in active {
                                    st.close_gracefully().await;
                                }
                                let _ = reply.send(());
                                break;
                            }
                        }
                    }
                }));
            })
            .expect("spawn capnp server worker");

        Arc::new(Self {
            limits,
            valid_bindings,
            cmd_tx,
            closing,
            _phantom: std::marker::PhantomData,
        })
    }

    pub fn limits(&self) -> CapnpLimits {
        self.limits
    }

    pub(crate) fn serve_transport(&self, reader: BoxedRead, writer: BoxedWrite) {
        if self.closing.load(Ordering::SeqCst) {
            return;
        }
        let _ = self.cmd_tx.send(WorkerCmd::Serve { reader, writer });
    }

    pub async fn close_gracefully(&self) {
        if self.closing.swap(true, Ordering::SeqCst) {
            return;
        }
        let (tx, rx) = oneshot::channel();
        if self.cmd_tx.send(WorkerCmd::Shutdown { reply: tx }).is_ok() {
            let _ = rx.await;
        }
    }
}

async fn run_connection<C: Send + Sync + 'static>(
    inner: Arc<ServerInner<C>>,
    reader: BoxedRead,
    writer: BoxedWrite,
) {
    let reader_opts = inner.options.limits.reader_options();
    let network = twoparty::VatNetwork::new(
        reader,
        writer,
        rpc_twoparty_capnp::Side::Server,
        reader_opts,
    );

    if inner.options.mode == CapnpMode::Direct {
        let Some(ctx) = inner.options.context.clone() else {
            return;
        };
        let state = open_session_state(&inner, ctx, None);
        let server = SessionServer {
            state: state.clone(),
        };
        let bootstrap = server.service(&inner.options.bindings).client;
        let rpc_system = RpcSystem::new(Box::new(network), Some(bootstrap));
        let _ = rpc_system.await;
        state.close_immediate().await;
        return;
    }

    let authed = Arc::new(AtomicBool::new(false));
    let gate_impl = GateServer {
        inner: inner.clone(),
        authed: authed.clone(),
    };
    let gate_client: gate::Client = capnp_rpc::new_client(gate_impl);
    let rpc_system = RpcSystem::new(Box::new(network), Some(gate_client.client));
    let disconnector = rpc_system.get_disconnector();

    if let Some(timeout) = inner.options.auth_timeout {
        let authed_check = authed.clone();
        tokio::task::spawn_local(async move {
            tokio::time::sleep(timeout).await;
            if !authed_check.load(Ordering::SeqCst) {
                let _ = disconnector.await;
            }
        });
    }

    let _ = rpc_system.await;
}

fn open_session_state<C: Send + Sync + 'static>(
    inner: &Arc<ServerInner<C>>,
    context: Arc<C>,
    auth_req: Option<&AuthRequest>,
) -> Arc<SessionState<C>> {
    let sess = if let Some(ref store) = inner.store {
        let owner = inner
            .options
            .attachments
            .as_ref()
            .and_then(|a| a.owner.as_ref())
            .map(|f| f(auth_req))
            .unwrap_or_else(|| format!("capnp-session-{}", uuid::Uuid::new_v4()));
        Session::with_attachments(
            &inner.app,
            &inner.options.target,
            context,
            store.clone(),
            Some(owner),
        )
    } else {
        Session::with_buffer_limit(
            &inner.app,
            &inner.options.target,
            context,
            inner.options.buffer_limit,
        )
    };
    let state = Arc::new(SessionState {
        inner: inner.clone(),
        session: Arc::new(sess),
        closing: AtomicBool::new(false),
        closed: AtomicBool::new(false),
        active_calls: CancellationToken::new(),
        active_subs: Mutex::new(Vec::new()),
    });
    inner.sessions.lock().unwrap().push(state.clone());
    state
}

struct GateServer<C: Send + Sync + 'static> {
    inner: Arc<ServerInner<C>>,
    authed: Arc<AtomicBool>,
}

impl<C: Send + Sync + 'static> gate::Server for GateServer<C> {
    async fn authenticate(
        self: CapnpRc<Self>,
        params: gate::AuthenticateParams,
        mut results: gate::AuthenticateResults,
    ) -> Result<(), ::capnp::Error> {
        if self.authed.swap(true, Ordering::SeqCst) {
            let mut r = results.get();
            r.set_refused(true);
            let mut ref_b = r.init_refusal();
            ref_b.set_status(400);
            ref_b.set_message("Already authenticated.");
            return Ok(());
        }
        if self.inner.closing.load(Ordering::SeqCst) {
            let mut r = results.get();
            r.set_refused(true);
            let mut ref_b = r.init_refusal();
            ref_b.set_status(503);
            ref_b.set_message("Server is closing.");
            return Ok(());
        }

        let p = params.get()?;
        let bearer_token = p
            .get_bearer_token()?
            .to_str()
            .unwrap_or_default()
            .to_string();
        let mut metadata = Vec::new();
        if p.has_metadata() {
            let list = p.get_metadata()?;
            for item in list.iter() {
                metadata.push(Header {
                    name: item.get_name()?.to_str().unwrap_or_default().to_string(),
                    value: item.get_value()?.to_str().unwrap_or_default().to_string(),
                });
            }
        }
        let req = AuthRequest {
            bearer_token,
            metadata,
        };

        let ctx = if let Some(ref auth_fn) = self.inner.options.authenticate {
            match auth_fn(req.clone()).await {
                Ok(c) => c,
                Err(AuthRefusal { status, message }) => {
                    let mut r = results.get();
                    r.set_refused(true);
                    let mut ref_b = r.init_refusal();
                    ref_b.set_status(status);
                    ref_b.set_message(&message);
                    return Ok(());
                }
            }
        } else if let Some(c) = self.inner.options.context.clone() {
            c
        } else {
            let mut r = results.get();
            r.set_refused(true);
            let mut ref_b = r.init_refusal();
            ref_b.set_status(401);
            ref_b.set_message("Authentication required.");
            return Ok(());
        };

        let state = open_session_state(&self.inner, ctx, Some(&req));
        let mut r = results.get();
        if let Some(bindings) = &self.inner.options.bindings {
            let ids: Vec<_> = bindings
                .service
                .methods
                .iter()
                .filter(|m| m.kind == "invoke" && state.session.can_drop_call(&m.id))
                .map(|m| m.id.as_str())
                .collect();
            r.set_cancellable_invokes(ids.as_slice())?;
        }
        r.set_refused(false);
        r.set_session(SessionServer { state }.service(&self.inner.options.bindings));
        Ok(())
    }
}

struct ActiveSubEntry {
    stop_graceful: Box<dyn FnOnce() + Send>,
    cancel: Box<dyn FnOnce() + Send>,
}

struct SessionState<C: Send + Sync + 'static> {
    inner: Arc<ServerInner<C>>,
    session: Arc<Session<C>>,
    closing: AtomicBool,
    closed: AtomicBool,
    active_calls: CancellationToken,
    active_subs: Mutex<Vec<Arc<Mutex<Option<ActiveSubEntry>>>>>,
}

impl<C: Send + Sync + 'static> SessionState<C> {
    async fn close_gracefully(&self) {
        if self.closing.swap(true, Ordering::SeqCst) {
            return;
        }
        let subs: Vec<_> = {
            let mut guard = self.active_subs.lock().unwrap();
            std::mem::take(&mut *guard)
        };
        for sub in subs {
            if let Some(entry) = sub.lock().unwrap().take() {
                (entry.stop_graceful)();
            }
        }
        self.active_calls.cancel();
        self.finish_close().await;
    }

    async fn close_immediate(&self) {
        self.closing.store(true, Ordering::SeqCst);
        let subs: Vec<_> = {
            let mut guard = self.active_subs.lock().unwrap();
            std::mem::take(&mut *guard)
        };
        for sub in subs {
            if let Some(entry) = sub.lock().unwrap().take() {
                (entry.cancel)();
            }
        }
        self.active_calls.cancel();
        self.finish_close().await;
    }

    async fn finish_close(&self) {
        if self.closed.swap(true, Ordering::SeqCst) {
            return;
        }
        self.session.close();
        self.session.close_attachments().await;
        let mut sessions = self.inner.sessions.lock().unwrap();
        sessions.retain(|s| !s.closed.load(Ordering::SeqCst));
    }
}

struct SessionServer<C: Send + Sync + 'static> {
    state: Arc<SessionState<C>>,
}

impl<C: Send + Sync + 'static> Drop for SessionServer<C> {
    fn drop(&mut self) {
        let st = self.state.clone();
        tokio::spawn(async move {
            st.close_immediate().await;
        });
    }
}

struct ActiveCallServer {
    cancel: CancellationToken,
    outcome_rx: tokio::sync::watch::Receiver<Option<Outcome>>,
    done: Arc<AtomicBool>,
}

impl Drop for ActiveCallServer {
    fn drop(&mut self) {
        if !self.done.load(Ordering::SeqCst) {
            self.cancel.cancel();
        }
    }
}

impl active_call::Server for ActiveCallServer {
    async fn wait(
        self: CapnpRc<Self>,
        _params: active_call::WaitParams,
        mut results: active_call::WaitResults,
    ) -> Result<(), ::capnp::Error> {
        let outcome = self.outcome().await;
        results.get().set_negative(outcome.is_negative());
        write_outcome(results.get().init_outcome(), &outcome);
        Ok(())
    }

    async fn cancel(
        self: CapnpRc<Self>,
        _params: active_call::CancelParams,
        _results: active_call::CancelResults,
    ) -> Result<(), ::capnp::Error> {
        self.cancel.cancel();
        Ok(())
    }
}

struct SubscriptionHandleServer {
    cancel_fn: RefCell<Option<Box<dyn FnOnce()>>>,
}

impl Drop for SubscriptionHandleServer {
    fn drop(&mut self) {
        if let Some(f) = self.cancel_fn.borrow_mut().take() {
            f();
        }
    }
}

impl subscription_handle::Server for SubscriptionHandleServer {
    async fn cancel(
        self: CapnpRc<Self>,
        _params: subscription_handle::CancelParams,
        _results: subscription_handle::CancelResults,
    ) -> Result<(), ::capnp::Error> {
        if let Some(f) = self.cancel_fn.borrow_mut().take() {
            f();
        }
        Ok(())
    }
}

struct RingQueue<T> {
    limit: usize,
    items: VecDeque<T>,
    truncated: bool,
    ended: bool,
    end_failure: Option<CallFailure>,
    cancelled: bool,
}

struct RingBuffer<T> {
    inner: Mutex<RingQueue<T>>,
    notify: Notify,
}

impl<T> RingBuffer<T> {
    fn new(limit: usize) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(RingQueue {
                limit: limit.max(1),
                items: VecDeque::new(),
                truncated: false,
                ended: false,
                end_failure: None,
                cancelled: false,
            }),
            notify: Notify::new(),
        })
    }

    fn push(&self, item: T) {
        let mut q = self.inner.lock().unwrap();
        if q.cancelled || q.ended {
            return;
        }
        if q.items.len() >= q.limit {
            q.items.pop_front();
            q.truncated = true;
        }
        q.items.push_back(item);
        drop(q);
        self.notify.notify_one();
    }

    fn finish(&self, failure: Option<CallFailure>) {
        let mut q = self.inner.lock().unwrap();
        if q.cancelled || q.ended {
            return;
        }
        q.ended = true;
        q.end_failure = failure;
        drop(q);
        self.notify.notify_one();
    }

    fn cancel(&self) {
        let mut q = self.inner.lock().unwrap();
        if q.cancelled {
            return;
        }
        q.cancelled = true;
        q.items.clear();
        drop(q);
        self.notify.notify_one();
    }

    fn fill_batch(&self, batch: &mut Vec<T>, limit: usize) {
        let mut q = self.inner.lock().unwrap();
        if !q.truncated {
            let count = q.items.len().min(limit - batch.len());
            batch.extend(q.items.drain(..count));
        }
    }

    async fn next(&self) -> RingPop<T> {
        loop {
            let notified = self.notify.notified();
            {
                let mut q = self.inner.lock().unwrap();
                if q.cancelled {
                    return RingPop::Cancelled;
                }
                if let Some(item) = q.items.pop_front() {
                    let truncated = q.truncated;
                    q.truncated = false;
                    return RingPop::Item(item, truncated);
                }
                if q.ended {
                    return RingPop::End(q.end_failure.take());
                }
            }
            notified.await;
        }
    }
}

enum RingPop<T> {
    Item(T, bool),
    End(Option<CallFailure>),
    Cancelled,
}

async fn send_occurrences(
    sink: &RpcClient,
    bindings: &Bindings,
    m: &Method,
    mut items: &[Occurrence],
    max_bytes: usize,
) -> capnp::Result<()> {
    while !items.is_empty() {
        let mut count = items.len();
        loop {
            let ordinal = if count == 1 { 0 } else { 2 };
            let mut req = sink.new_streaming_call::<Owned>(m.iface, ordinal, None);
            bindings.write_occurrences(m, req.get(), &items[..count])?;
            if count > 1
                && req.get().target_size()?.word_count * 8 + 256 > max_bytes.min(64 * 1024) as u64
            {
                count /= 2;
                continue;
            }
            req.send().await?;
            items = &items[count..];
            break;
        }
    }
    Ok(())
}

struct AttachmentWriterServer {
    tx: RefCell<Option<mpsc::Sender<Result<Bytes, AttachmentError>>>>,
    done_rx: RefCell<Option<oneshot::Receiver<Result<AttachmentMeta, AttachmentError>>>>,
    max_bytes: u64,
    total_bytes: RefCell<u64>,
    exceeded: RefCell<bool>,
    finished: RefCell<bool>,
    aborted: RefCell<bool>,
}

impl AttachmentWriterServer {
    fn abort_inner(&self) {
        if *self.finished.borrow() || *self.aborted.borrow() {
            return;
        }
        *self.aborted.borrow_mut() = true;
        if let Some(tx) = self.tx.borrow_mut().take() {
            let _ = tx.try_send(Err(AttachmentError::store_error(
                "Attachment upload aborted.",
            )));
        }
    }
}

impl Drop for AttachmentWriterServer {
    fn drop(&mut self) {
        self.abort_inner();
    }
}

impl attachment_writer::Server for AttachmentWriterServer {
    async fn write(
        self: CapnpRc<Self>,
        params: attachment_writer::WriteParams,
    ) -> Result<(), ::capnp::Error> {
        if *self.finished.borrow() || *self.aborted.borrow() || *self.exceeded.borrow() {
            return Ok(());
        }
        let chunk = params.get()?.get_chunk()?;
        let next_total = self.total_bytes.borrow().saturating_add(chunk.len() as u64);
        *self.total_bytes.borrow_mut() = next_total;
        if next_total > self.max_bytes {
            *self.exceeded.borrow_mut() = true;
            if let Some(tx) = self.tx.borrow_mut().take() {
                let _ = tx
                    .send(Err(AttachmentError::too_large(format!(
                        "Attachment exceeds {} bytes.",
                        self.max_bytes
                    ))))
                    .await;
            }
            return Ok(());
        }
        if !chunk.is_empty() {
            let tx_opt = self.tx.borrow().clone();
            if let Some(tx) = tx_opt {
                let _ = tx.send(Ok(Bytes::copy_from_slice(chunk))).await;
            }
        }
        Ok(())
    }

    async fn finish(
        self: CapnpRc<Self>,
        _params: attachment_writer::FinishParams,
        mut results: attachment_writer::FinishResults,
    ) -> Result<(), ::capnp::Error> {
        if !*self.finished.borrow() && !*self.aborted.borrow() {
            *self.finished.borrow_mut() = true;
            let _ = self.tx.borrow_mut().take();
        }
        let out = results.get().init_result();
        if *self.exceeded.borrow() {
            write_call_failure(
                out.init_call_failure(),
                &CallFailure::new(
                    Kind::InvalidInput,
                    format!("Attachment exceeds {} bytes.", self.max_bytes),
                ),
            );
            return Ok(());
        }
        if *self.aborted.borrow() {
            write_call_failure(
                out.init_call_failure(),
                &CallFailure::new(Kind::Cancelled, "Attachment upload aborted."),
            );
            return Ok(());
        }
        let rx = self.done_rx.borrow_mut().take();
        match rx {
            Some(rx) => match rx.await {
                Ok(Ok(meta)) => {
                    write_attachment_meta(out.init_meta(), &meta);
                }
                Ok(Err(err)) => {
                    let cf = match err.kind {
                        AttachmentErrorKind::TooLarge | AttachmentErrorKind::Sha256Mismatch => {
                            CallFailure::new(Kind::InvalidInput, err.message)
                        }
                        _ => CallFailure::new(Kind::Internal, "Failed to store attachment."),
                    };
                    write_call_failure(out.init_call_failure(), &cf);
                }
                Err(_) => {
                    write_call_failure(
                        out.init_call_failure(),
                        &CallFailure::new(Kind::Internal, "Attachment upload interrupted."),
                    );
                }
            },
            None => {
                write_call_failure(
                    out.init_call_failure(),
                    &CallFailure::new(Kind::Internal, "Attachment upload already finished."),
                );
            }
        }
        Ok(())
    }

    async fn abort(
        self: CapnpRc<Self>,
        _params: attachment_writer::AbortParams,
        _results: attachment_writer::AbortResults,
    ) -> Result<(), ::capnp::Error> {
        self.abort_inner();
        Ok(())
    }
}

struct AttachmentServer {
    meta: AttachmentMeta,
    body: Rc<tokio::sync::Mutex<Option<crate::attachments::AttachmentStream>>>,
    pending: Rc<tokio::sync::Mutex<Vec<u8>>>,
    default_chunk: usize,
}

impl attachment::Server for AttachmentServer {
    async fn meta(
        self: CapnpRc<Self>,
        _params: attachment::MetaParams,
        mut results: attachment::MetaResults,
    ) -> Result<(), ::capnp::Error> {
        write_attachment_meta(results.get().init_meta(), &self.meta);
        Ok(())
    }

    async fn read(
        self: CapnpRc<Self>,
        params: attachment::ReadParams,
        mut results: attachment::ReadResults,
    ) -> Result<(), ::capnp::Error> {
        let req = params.get()?.get_max_bytes() as usize;
        let limit = if req > 0 && req < self.default_chunk {
            req
        } else {
            self.default_chunk
        };

        let mut pending = self.pending.lock().await;
        let mut body_guard = self.body.lock().await;
        while pending.len() < limit {
            let Some(stream) = body_guard.as_mut() else {
                break;
            };
            match stream.next().await {
                Some(Ok(chunk)) => pending.extend_from_slice(&chunk),
                Some(Err(err)) => {
                    *body_guard = None;
                    return Err(::capnp::Error::failed(err.message));
                }
                None => {
                    *body_guard = None;
                    break;
                }
            }
        }
        let take = pending.len().min(limit);
        let out_bytes: Vec<u8> = pending.drain(..take).collect();
        let done = body_guard.is_none() && pending.is_empty();
        let mut r = results.get();
        r.set_chunk(&out_bytes);
        r.set_done(done);
        Ok(())
    }
}

impl ActiveCallServer {
    async fn outcome(&self) -> Outcome {
        let mut rx = self.outcome_rx.clone();
        loop {
            if let Some(outcome) = rx.borrow().clone() {
                return outcome;
            }
            if rx.changed().await.is_err() {
                return Outcome::CallFailure(CallFailure::cancelled());
            }
        }
    }
    fn typed(self, b: Bindings, m: Method) -> RpcClient {
        let call = Rc::new(self);
        capnp_rpc::new_client(Endpoint {
            fallback: None,
            id: m.iface,
            stream: false,
            handler: Box::new(move |method, _, mut res| {
                let call = call.clone();
                let b = b.clone();
                let m = m.clone();
                Promise::from_future(async move {
                    match method {
                        0 => b.write_outcome(&m, res.get(), &call.outcome().await),
                        1 => {
                            call.cancel.cancel();
                            Ok(())
                        }
                        _ => Err(capnp::Error::unimplemented("Unknown call method.".into())),
                    }
                })
            }),
        })
    }
}

impl<C: Send + Sync + 'static> SessionServer<C> {
    fn service(self, bindings: &Option<Bindings>) -> session::Client {
        use capnp::capability::{FromServer, Server};
        let Some(bindings) = bindings.clone() else {
            return capnp_rpc::new_client(self);
        };
        let server = Rc::new(self);
        let session = session::Client::from_server(server.clone());
        let client = capnp_rpc::new_client(Endpoint {
            fallback: Some(Box::new(move |id, method, params, results| {
                session.clone().dispatch_call(id, method, params, results)
            })),
            id: bindings.service.id,
            stream: false,
            handler: Box::new(move |ordinal, params, mut results| {
                let server = server.clone();
                let b = bindings.clone();
                Promise::from_future(async move {
                    let m = b
                        .service
                        .methods
                        .iter()
                        .find(|m| m.ordinal == ordinal)
                        .ok_or_else(|| {
                            capnp::Error::unimplemented("Unknown service method.".into())
                        })?;
                    let p = root(params.get()?)?;
                    match m.kind.as_str() {
                        "call" => {
                            let call = server.start(m.id.clone(), b.input(m, p));
                            results
                                .get()
                                .init_as::<session::start_call_results::Builder>()
                                .set_call(active_call::Client {
                                    client: call.typed(b.clone(), m.clone()),
                                });
                            Ok(())
                        }
                        "invoke" => {
                            let call = server.start(m.id.clone(), b.input(m, p));
                            let outcome = call.outcome().await;
                            b.write_outcome(m, results.get(), &outcome)
                        }
                        "state" => {
                            let outcome = match server.read_state(&m.id).await {
                                Ok(v) => Outcome::Value(v),
                                Err(cf) => Outcome::CallFailure(cf),
                            };
                            b.write_outcome(m, results.get(), &outcome)
                        }
                        "event" | "batch" => {
                            let base = usize::from(m.input.is_some());
                            let cursor = p.get_pointer_field(base).get_text(None)?.to_str()?;
                            let sink = event_sink::Client {
                                client: RpcClient::new(
                                    p.get_pointer_field(base + 1).get_capability()?,
                                ),
                            };
                            server
                                .open(
                                    m.id.clone(),
                                    b.input(m, p),
                                    (!cursor.is_empty()).then(|| cursor.to_owned()),
                                    p.get_bool_field(0),
                                    p.get_data_field(1),
                                    sink,
                                    Some((b.clone(), m.clone())),
                                    internal_get_typed_results(results),
                                )
                                .await
                        }
                        _ => Err(capnp::Error::unimplemented(
                            "Unknown service operation.".into(),
                        )),
                    }
                })
            }),
        });
        session::Client { client }
    }
    fn start(&self, id: String, input: Result<Value, CallFailure>) -> ActiveCallServer {
        let cancel = self.state.active_calls.child_token();
        let (outcome_tx, outcome_rx) = tokio::sync::watch::channel::<Option<Outcome>>(None);
        let done = Arc::new(AtomicBool::new(false));

        if self.state.closing.load(Ordering::SeqCst) {
            done.store(true, Ordering::SeqCst);
            let _ = outcome_tx.send(Some(Outcome::CallFailure(CallFailure::new(
                Kind::Cancelled,
                "Session is closing.",
            ))));
        } else {
            let sess = self.state.session.clone();
            let cancel_for_task = cancel.clone();
            let done_for_task = done.clone();
            tokio::spawn(async move {
                let outcome = match input {
                    Ok(input) => sess.invoke(&id, input, &cancel_for_task).await,
                    Err(cf) => Outcome::CallFailure(cf),
                };
                done_for_task.store(true, Ordering::SeqCst);
                let _ = outcome_tx.send(Some(outcome));
            });
        }

        ActiveCallServer {
            cancel,
            outcome_rx,
            done,
        }
    }
    async fn read_state(&self, id: &str) -> Result<Value, CallFailure> {
        if self.state.closing.load(Ordering::SeqCst) {
            return Err(CallFailure::new(Kind::Cancelled, "Session is closing."));
        }
        self.state
            .session
            .state_value(id, &CancellationToken::new())
            .await
    }
    async fn open(
        &self,
        id: String,
        input: Result<Value, CallFailure>,
        cursor: Option<String>,
        has_max_age: bool,
        raw_max_age: i64,
        sink: event_sink::Client,
        typed: Option<(Bindings, Method)>,
        mut results: session::SubscribeResults,
    ) -> capnp::Result<()> {
        if self.state.closing.load(Ordering::SeqCst) {
            write_call_failure(
                results.get().init_result().init_call_failure(),
                &CallFailure::new(Kind::Cancelled, "Session is closing."),
            );
            return Ok(());
        }
        let input = match input {
            Ok(v) => v,
            Err(cf) => {
                write_call_failure(results.get().init_result().init_call_failure(), &cf);
                return Ok(());
            }
        };
        let mut opts = SubscribeOptions::default();
        opts.cursor = cursor;
        if has_max_age {
            if raw_max_age < 0 {
                write_call_failure(
                    results.get().init_result().init_call_failure(),
                    &CallFailure::new(
                        Kind::InvalidInput,
                        "maxAgeMs must be a non-negative integer.",
                    ),
                );
                return Ok(());
            }
            opts.max_age_ms = Some(raw_max_age as f64);
        }

        let sub_cancel = CancellationToken::new();
        opts.cancel = sub_cancel.clone();

        let mut occs = match self.state.session.open_subscription(&id, input, opts).await {
            Ok(o) => o,
            Err(cf) => {
                write_call_failure(results.get().init_result().init_call_failure(), &cf);
                return Ok(());
            }
        };

        let ring = RingBuffer::<Occurrence>::new(self.state.inner.options.buffer_limit);
        let ring_prod = ring.clone();
        let sub_cancel_prod = sub_cancel.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    _ = sub_cancel_prod.cancelled() => {
                        ring_prod.finish(None);
                        break;
                    }
                    item = occs.next() => {
                        match item {
                            Some(Ok(occ)) => ring_prod.push(occ),
                            Some(Err(cf)) => {
                                ring_prod.finish(Some(CallFailure::new(Kind::Internal, cf.message)));
                                break;
                            }
                            None => {
                                ring_prod.finish(None);
                                break;
                            }
                        }
                    }
                }
            }
            sub_cancel_prod.cancel();
        });

        let handle_id = typed.as_ref().map(|(b, _)| b.handle);
        let ring_drain = ring.clone();
        let batch_limit = match self.state.inner.options.batch_limit {
            1..=MAX_BATCH => self.state.inner.options.batch_limit,
            _ => MAX_BATCH,
        };
        let max_bytes = self.state.inner.options.limits.max_message_bytes;
        tokio::task::spawn_local(async move {
            let mut batch = Vec::new();
            loop {
                match ring_drain.next().await {
                    RingPop::Item(mut occ, was_truncated) => {
                        if was_truncated {
                            occ.truncated = true;
                        }
                        let sent = if let Some((bindings, m)) = &typed {
                            batch.clear();
                            batch.push(occ);
                            if m.kind == "batch" {
                                ring_drain.fill_batch(&mut batch, batch_limit);
                            }
                            send_occurrences(&sink.client, bindings, m, &batch, max_bytes).await
                        } else {
                            let mut req = sink.occurrence_request();
                            write_occurrence(req.get().init_occurrence(), &occ);
                            req.send().await
                        };
                        if sent.is_err() {
                            break;
                        }
                    }
                    RingPop::End(failure) => {
                        let mut req = if let Some((_, m)) = &typed {
                            sink.client.new_call(m.iface, 1, None)
                        } else {
                            sink.end_request()
                        };
                        let mut end = req.get().init_result();
                        match failure {
                            None => end.set_complete(()),
                            Some(cf) => write_call_failure(end.init_call_failure(), &cf),
                        }
                        let _ = req.send().promise.await;
                        break;
                    }
                    RingPop::Cancelled => break,
                }
            }
        });

        let cancel_tok_graceful = sub_cancel.clone();
        let ring_graceful = ring.clone();
        let cancel_tok_hard = sub_cancel.clone();
        let ring_hard = ring.clone();
        let entry = Arc::new(Mutex::new(Some(ActiveSubEntry {
            stop_graceful: Box::new(move || {
                cancel_tok_graceful.cancel();
                ring_graceful.finish(None);
            }),
            cancel: Box::new(move || {
                cancel_tok_hard.cancel();
                ring_hard.cancel();
            }),
        })));
        self.state.active_subs.lock().unwrap().push(entry.clone());

        let handle = SubscriptionHandleServer {
            cancel_fn: RefCell::new(Some(Box::new(move || {
                if let Some(e) = entry.lock().unwrap().take() {
                    (e.cancel)();
                }
            }))),
        };
        let handle_client = match handle_id {
            Some(id) => subscription_handle::Client {
                client: capnp_rpc::new_client(Endpoint {
                    fallback: None,
                    id,
                    stream: false,
                    handler: Box::new(move |method, _, _| {
                        if method != 0 {
                            return Promise::err(capnp::Error::unimplemented(
                                "Unknown subscription method.".into(),
                            ));
                        }
                        if let Some(f) = handle.cancel_fn.borrow_mut().take() {
                            f();
                        }
                        Promise::ok(())
                    }),
                }),
            },
            None => capnp_rpc::new_client(handle),
        };
        results.get().init_result().set_handle(handle_client);
        Ok(())
    }
}

impl<C: Send + Sync + 'static> session::Server for SessionServer<C> {
    async fn list_capabilities(
        self: CapnpRc<Self>,
        _params: session::ListCapabilitiesParams,
        mut results: session::ListCapabilitiesResults,
    ) -> Result<(), ::capnp::Error> {
        let cancel = CancellationToken::new();
        let caps = self.state.session.capabilities(&cancel).await;
        let catalog_caps = self
            .state
            .session
            .catalog()
            .get("capabilities")
            .and_then(|v| v.as_object());
        let mut list = results.get().init_capabilities(caps.len() as u32);
        for (idx, (id, avail)) in caps.iter().enumerate() {
            write_capability_info(list.reborrow().get(idx as u32), id, avail, catalog_caps);
        }
        Ok(())
    }

    async fn list_events(
        self: CapnpRc<Self>,
        _params: session::ListEventsParams,
        mut results: session::ListEventsResults,
    ) -> Result<(), ::capnp::Error> {
        let ids = self.state.session.event_ids();
        let mut list = results.get().init_events(ids.len() as u32);
        for (idx, id) in ids.iter().enumerate() {
            list.reborrow().get(idx as u32).set_id(id);
        }
        Ok(())
    }

    async fn start_call(
        self: CapnpRc<Self>,
        params: session::StartCallParams,
        mut results: session::StartCallResults,
    ) -> Result<(), ::capnp::Error> {
        let p = params.get()?;
        let id = p.get_id()?.to_str().unwrap_or_default().to_string();
        let call = self.start(id, decode_json_input(p.get_input()?));
        results.get().set_call(capnp_rpc::new_client(call));
        Ok(())
    }

    async fn subscribe(
        self: CapnpRc<Self>,
        params: session::SubscribeParams,
        mut results: session::SubscribeResults,
    ) -> Result<(), ::capnp::Error> {
        let p = params.get()?;
        let id = p.get_id()?.to_str().unwrap_or_default().to_string();
        let raw_input = p.get_input()?.to_vec();
        let cursor = if p.has_cursor() {
            let s = p.get_cursor()?.to_str().unwrap_or_default();
            if s.is_empty() {
                None
            } else {
                Some(s.to_string())
            }
        } else {
            None
        };
        let has_max_age = p.get_has_max_age_ms();
        let raw_max_age = p.get_max_age_ms();
        let sink: event_sink::Client = match p.get_sink() {
            Ok(s) => s,
            Err(_) => {
                write_call_failure(
                    results.get().init_result().init_call_failure(),
                    &CallFailure::new(Kind::InvalidInput, "Missing EventSink capability."),
                );
                return Ok(());
            }
        };

        self.open(
            id,
            decode_json_input(&raw_input),
            cursor,
            has_max_age,
            raw_max_age,
            sink,
            None,
            results,
        )
        .await
    }

    async fn get_state(
        self: CapnpRc<Self>,
        params: session::GetStateParams,
        mut results: session::GetStateResults,
    ) -> Result<(), ::capnp::Error> {
        let id = params
            .get()?
            .get_id()?
            .to_str()
            .unwrap_or_default()
            .to_string();
        let mut out = results.get().init_result();
        match self.read_state(&id).await {
            Ok(val) => match serde_json::to_vec(&val) {
                Ok(bytes) => out.set_value(&bytes),
                Err(_) => write_call_failure(
                    out.init_call_failure(),
                    &CallFailure::new(Kind::Internal, "Failed to encode state."),
                ),
            },
            Err(cf) => write_call_failure(out.init_call_failure(), &cf),
        }
        Ok(())
    }

    async fn watch_capabilities(
        self: CapnpRc<Self>,
        params: session::WatchCapabilitiesParams,
        mut results: session::WatchCapabilitiesResults,
    ) -> Result<(), ::capnp::Error> {
        let sink: capability_watch_sink::Client = match params.get()?.get_sink() {
            Ok(s) => s,
            Err(_) => {
                write_call_failure(
                    results.get().init_result().init_call_failure(),
                    &CallFailure::new(
                        Kind::InvalidInput,
                        "Missing CapabilityWatchSink capability.",
                    ),
                );
                return Ok(());
            }
        };
        if self.state.closing.load(Ordering::SeqCst) {
            write_call_failure(
                results.get().init_result().init_call_failure(),
                &CallFailure::new(Kind::Cancelled, "Session is closing."),
            );
            return Ok(());
        }

        let watch_cancel = CancellationToken::new();
        let mut updates = match self.state.session.observe(&watch_cancel).await {
            Ok(u) => u,
            Err(cf) => {
                write_call_failure(results.get().init_result().init_call_failure(), &cf);
                return Ok(());
            }
        };

        let catalog_caps = self
            .state
            .session
            .catalog()
            .get("capabilities")
            .and_then(|v| v.as_object())
            .cloned();

        let ring = RingBuffer::<CapabilityUpdate>::new(self.state.inner.options.buffer_limit);
        let ring_prod = ring.clone();
        let watch_cancel_prod = watch_cancel.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    _ = watch_cancel_prod.cancelled() => {
                        ring_prod.finish(None);
                        break;
                    }
                    item = updates.next() => {
                        match item {
                            Some(Ok(u)) => ring_prod.push(u),
                            Some(Err(_)) => {
                                ring_prod.finish(Some(CallFailure::new(
                                    Kind::Internal,
                                    "Capability watch failed.",
                                )));
                                watch_cancel_prod.cancel();
                                return;
                            }
                            None => {
                                ring_prod.finish(None);
                                break;
                            }
                        }
                    }
                }
            }
            watch_cancel_prod.cancel();
        });

        let ring_drain = ring.clone();
        tokio::task::spawn_local(async move {
            loop {
                match ring_drain.next().await {
                    RingPop::Item(update, _) => {
                        let mut req = sink.update_request();
                        let up = req.get().init_update();
                        match update {
                            CapabilityUpdate::Availability(list) => {
                                let mut dst = up.init_availability(list.len() as u32);
                                for (i, (id, avail)) in list.iter().enumerate() {
                                    write_capability_info(
                                        dst.reborrow().get(i as u32),
                                        id,
                                        avail,
                                        catalog_caps.as_ref(),
                                    );
                                }
                            }
                            CapabilityUpdate::State { id, value } => {
                                let mut st = up.init_state();
                                st.set_id(&id);
                                if let Ok(bytes) = serde_json::to_vec(&value) {
                                    st.set_value(&bytes);
                                }
                            }
                        }
                        if req.send().await.is_err() {
                            break;
                        }
                    }
                    RingPop::End(failure) => {
                        let mut req = sink.end_request();
                        let mut end = req.get().init_result();
                        match failure {
                            None => end.set_complete(()),
                            Some(cf) => write_call_failure(end.init_call_failure(), &cf),
                        }
                        let _ = req.send().promise.await;
                        break;
                    }
                    RingPop::Cancelled => break,
                }
            }
        });

        let cancel_g = watch_cancel.clone();
        let ring_g = ring.clone();
        let cancel_h = watch_cancel.clone();
        let ring_h = ring.clone();
        let entry = Arc::new(Mutex::new(Some(ActiveSubEntry {
            stop_graceful: Box::new(move || {
                cancel_g.cancel();
                ring_g.finish(None);
            }),
            cancel: Box::new(move || {
                cancel_h.cancel();
                ring_h.cancel();
            }),
        })));
        self.state.active_subs.lock().unwrap().push(entry.clone());

        let handle_client: subscription_handle::Client =
            capnp_rpc::new_client(SubscriptionHandleServer {
                cancel_fn: RefCell::new(Some(Box::new(move || {
                    if let Some(e) = entry.lock().unwrap().take() {
                        (e.cancel)();
                    }
                }))),
            });
        results.get().init_result().set_handle(handle_client);
        Ok(())
    }

    async fn register_attachment(
        self: CapnpRc<Self>,
        params: session::RegisterAttachmentParams,
        mut results: session::RegisterAttachmentResults,
    ) -> Result<(), ::capnp::Error> {
        let p = params.get()?;
        let raw_name = p.get_name()?.to_str().unwrap_or_default();
        let raw_media = p.get_media_type()?.to_str().unwrap_or_default();
        let raw_sha = if p.has_sha256() {
            p.get_sha256()?
                .to_str()
                .unwrap_or_default()
                .trim()
                .to_lowercase()
        } else {
            String::new()
        };

        if self.state.closing.load(Ordering::SeqCst) {
            write_call_failure(
                results.get().init_result().init_call_failure(),
                &CallFailure::new(Kind::Cancelled, "Session is closing."),
            );
            return Ok(());
        }
        if self.state.inner.store.is_none() {
            write_call_failure(
                results.get().init_result().init_call_failure(),
                &CallFailure::new(Kind::Unavailable, "Attachments are not enabled."),
            );
            return Ok(());
        }
        let expected_sha = if raw_sha.is_empty() {
            None
        } else if !is_sha256_hex(&raw_sha) {
            write_call_failure(
                results.get().init_result().init_call_failure(),
                &CallFailure::new(Kind::InvalidInput, "sha256 must be 64 hexadecimal digits."),
            );
            return Ok(());
        } else {
            Some(raw_sha)
        };

        let name = sanitize_attachment_name(if raw_name.is_empty() {
            None
        } else {
            Some(raw_name)
        });
        let media_type = normalize_attachment_media_type(if raw_media.is_empty() {
            None
        } else {
            Some(raw_media)
        });
        let max_bytes = self
            .state
            .inner
            .options
            .attachments
            .as_ref()
            .map(|a| a.maximum_bytes)
            .unwrap_or(crate::facts_generated::ATTACHMENT_MAX_BYTES_DEFAULT);

        let (tx, mut rx) = mpsc::channel::<Result<Bytes, AttachmentError>>(16);
        let stream: crate::attachments::AttachmentStream =
            Box::pin(futures::stream::poll_fn(move |cx| rx.poll_recv(cx)));
        let mut put_in = AttachmentPutInput::from_stream(stream)
            .name(name)
            .media_type(media_type)
            .max_bytes(max_bytes);
        if let Some(sha) = expected_sha {
            put_in = put_in.expected_sha256(sha);
        }

        let (done_tx, done_rx) = oneshot::channel();
        let att_api = self.state.session.attachments();
        tokio::spawn(async move {
            let res = att_api.put(put_in).await;
            let _ = done_tx.send(res);
        });

        let writer_client: attachment_writer::Client =
            capnp_rpc::new_client(AttachmentWriterServer {
                tx: RefCell::new(Some(tx)),
                done_rx: RefCell::new(Some(done_rx)),
                max_bytes,
                total_bytes: RefCell::new(0),
                exceeded: RefCell::new(false),
                finished: RefCell::new(false),
                aborted: RefCell::new(false),
            });
        results.get().init_result().set_writer(writer_client);
        Ok(())
    }

    async fn open_attachment(
        self: CapnpRc<Self>,
        params: session::OpenAttachmentParams,
        mut results: session::OpenAttachmentResults,
    ) -> Result<(), ::capnp::Error> {
        let handle = params
            .get()?
            .get_handle()?
            .to_str()
            .unwrap_or_default()
            .to_string();
        let mut out = results.get().init_result();
        if self.state.closing.load(Ordering::SeqCst) {
            write_call_failure(
                out.init_call_failure(),
                &CallFailure::new(Kind::Cancelled, "Session is closing."),
            );
            return Ok(());
        }
        if self.state.inner.store.is_none() {
            write_call_failure(
                out.init_call_failure(),
                &CallFailure::new(Kind::Unavailable, "Attachments are not enabled."),
            );
            return Ok(());
        }
        match self.state.session.attachments().get(&handle).await {
            Ok(Some(Attachment { meta, body })) => {
                let att_client: attachment::Client = capnp_rpc::new_client(AttachmentServer {
                    meta,
                    body: Rc::new(tokio::sync::Mutex::new(Some(body))),
                    pending: Rc::new(tokio::sync::Mutex::new(Vec::new())),
                    default_chunk: self.state.inner.options.chunk_bytes,
                });
                out.set_attachment(att_client);
            }
            _ => {
                write_call_failure(
                    out.init_call_failure(),
                    &CallFailure::new(Kind::UnknownCapability, "Attachment not found."),
                );
            }
        }
        Ok(())
    }

    async fn release_attachment(
        self: CapnpRc<Self>,
        params: session::ReleaseAttachmentParams,
        _results: session::ReleaseAttachmentResults,
    ) -> Result<(), ::capnp::Error> {
        let handle = params
            .get()?
            .get_handle()?
            .to_str()
            .unwrap_or_default()
            .to_string();
        if self.state.inner.store.is_some() {
            let _ = self.state.session.attachments().release(&handle).await;
        }
        Ok(())
    }

    async fn close(
        self: CapnpRc<Self>,
        _params: session::CloseParams,
        _results: session::CloseResults,
    ) -> Result<(), ::capnp::Error> {
        self.state.close_gracefully().await;
        Ok(())
    }
}

pub(crate) fn decode_json_input(raw: &[u8]) -> Result<Value, CallFailure> {
    if raw.is_empty() {
        return Ok(Value::Object(serde_json::Map::new()));
    }
    serde_json::from_slice::<Value>(raw).map_err(|err| {
        CallFailure::new(
            Kind::InvalidInput,
            format!("Input is not valid UTF-8 JSON: {err}"),
        )
    })
}

pub(crate) fn kind_to_proto(kind: Kind) -> proto::CallFailureKind {
    match kind {
        Kind::Cancelled => proto::CallFailureKind::Cancelled,
        Kind::UnknownCapability => proto::CallFailureKind::UnknownCapability,
        Kind::Unavailable => proto::CallFailureKind::Unavailable,
        Kind::InvalidInput => proto::CallFailureKind::InvalidInput,
        Kind::Unauthenticated => proto::CallFailureKind::Unauthenticated,
        Kind::Forbidden => proto::CallFailureKind::Forbidden,
        Kind::RateLimited => proto::CallFailureKind::RateLimited,
        Kind::Internal => proto::CallFailureKind::Internal,
    }
}

pub(crate) fn proto_to_kind(kind: proto::CallFailureKind) -> Kind {
    match kind {
        proto::CallFailureKind::Cancelled => Kind::Cancelled,
        proto::CallFailureKind::UnknownCapability => Kind::UnknownCapability,
        proto::CallFailureKind::Unavailable => Kind::Unavailable,
        proto::CallFailureKind::InvalidInput => Kind::InvalidInput,
        proto::CallFailureKind::Unauthenticated => Kind::Unauthenticated,
        proto::CallFailureKind::Forbidden => Kind::Forbidden,
        proto::CallFailureKind::RateLimited => Kind::RateLimited,
        proto::CallFailureKind::Internal => Kind::Internal,
    }
}

pub(crate) fn write_call_failure(mut dst: proto::call_failure::Builder<'_>, cf: &CallFailure) {
    dst.set_kind(kind_to_proto(cf.kind));
    dst.set_message(&cf.message);
    if let Some(secs) = cf.effective_retry_after_seconds() {
        dst.set_has_retry_after_seconds(true);
        dst.set_retry_after_seconds(secs);
    } else {
        dst.set_has_retry_after_seconds(false);
        dst.set_retry_after_seconds(0);
    }
}

pub(crate) fn read_call_failure(src: proto::call_failure::Reader<'_>) -> CallFailure {
    let kind = src.get_kind().map(proto_to_kind).unwrap_or(Kind::Internal);
    let msg = src
        .get_message()
        .ok()
        .and_then(|t| t.to_str().ok())
        .unwrap_or("Internal error.")
        .to_string();
    let cf = CallFailure::new(kind, msg);
    if src.get_has_retry_after_seconds() {
        cf.with_retry_after_seconds(src.get_retry_after_seconds())
    } else {
        cf
    }
}

pub(crate) fn write_outcome(mut dst: proto::outcome::Builder<'_>, outcome: &Outcome) {
    match outcome {
        Outcome::Value(v) | Outcome::Negative(v) => match serde_json::to_vec(v) {
            Ok(bytes) => dst.set_value(&bytes),
            Err(_) => write_call_failure(
                dst.init_call_failure(),
                &CallFailure::new(Kind::Internal, "Failed to encode value."),
            ),
        },
        Outcome::Failure(v) => match serde_json::to_vec(v) {
            Ok(bytes) => dst.set_failure(&bytes),
            Err(_) => write_call_failure(
                dst.init_call_failure(),
                &CallFailure::new(Kind::Internal, "Failed to encode failure."),
            ),
        },
        Outcome::CallFailure(cf) => write_call_failure(dst.init_call_failure(), cf),
    }
}

pub(crate) fn write_capability_info(
    mut dst: proto::capability_info::Builder<'_>,
    id: &str,
    avail: &Availability,
    catalog_caps: Option<&serde_json::Map<String, Value>>,
) {
    dst.set_id(id);
    {
        let mut a = dst.reborrow().init_availability();
        match avail {
            Availability::Available => {
                a.set_available(true);
                a.set_reason("");
            }
            Availability::Unavailable { reason } => {
                a.set_available(false);
                a.set_reason(reason);
            }
        }
    }
    if let Some(decl) = catalog_caps
        .and_then(|m| m.get(id))
        .and_then(|v| v.as_object())
    {
        dst.set_has_state(decl.contains_key("state"));
        if let Some(ro) = decl.get("readOnly").and_then(|v| v.as_bool()) {
            dst.set_has_read_only(true);
            dst.set_read_only(ro);
        }
        if let Some(d) = decl.get("destructive").and_then(|v| v.as_bool()) {
            dst.set_has_destructive(true);
            dst.set_destructive(d);
        }
        if let Some(idem) = decl.get("idempotent").and_then(|v| v.as_bool()) {
            dst.set_has_idempotent(true);
            dst.set_idempotent(idem);
        }
    }
}

pub(crate) fn write_occurrence(mut dst: proto::occurrence::Builder<'_>, occ: &Occurrence) {
    dst.set_event_id(&occ.event_id);
    dst.set_name(&occ.name);
    dst.set_timestamp(&occ.timestamp);
    if let Ok(bytes) = serde_json::to_vec(&occ.data) {
        dst.set_data(&bytes);
    }
    if let Some(ref cur) = occ.cursor {
        if !cur.is_empty() {
            dst.set_cursor(cur);
        }
    }
    dst.set_truncated(occ.truncated);
}

pub(crate) fn write_attachment_meta(
    mut dst: proto::attachment_meta::Builder<'_>,
    meta: &AttachmentMeta,
) {
    dst.set_handle(&meta.handle);
    dst.set_name(&meta.name);
    dst.set_media_type(&meta.media_type);
    dst.set_size(meta.size);
    if let Some(ref etag) = meta.etag {
        if !etag.is_empty() {
            dst.set_etag(etag);
        }
    }
    if let Some(ref sha) = meta.sha256 {
        if !sha.is_empty() {
            dst.set_sha256(sha);
        }
    }
}

pub(crate) fn read_attachment_meta(src: proto::attachment_meta::Reader<'_>) -> AttachmentMeta {
    let handle = src
        .get_handle()
        .ok()
        .and_then(|t| t.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let name = src
        .get_name()
        .ok()
        .and_then(|t| t.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let media_type = src
        .get_media_type()
        .ok()
        .and_then(|t| t.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let size = src.get_size();
    let etag = if src.has_etag() {
        src.get_etag()
            .ok()
            .and_then(|t| t.to_str().ok())
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
    } else {
        None
    };
    let sha256 = if src.has_sha256() {
        src.get_sha256()
            .ok()
            .and_then(|t| t.to_str().ok())
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
    } else {
        None
    };
    AttachmentMeta {
        handle,
        name,
        media_type,
        size,
        etag,
        sha256,
    }
}
