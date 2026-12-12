use std::cell::OnceCell;
use std::collections::HashSet;
use std::rc::Rc;
use std::sync::Arc;

use super::bindings::{Bindings, Endpoint, Method};
use bytes::Bytes;
use capnp::any_pointer::Owned;
use capnp::capability::{Client as RpcClient, Promise, Rc as CapnpRc};
use capnp_rpc::{RpcSystem, rpc_twoparty_capnp, twoparty};
use futures::future::BoxFuture;
use futures::{FutureExt, StreamExt};
use serde_json::Value;
use tokio::sync::{mpsc, oneshot, watch};
use tokio::task::LocalSet;
use tokio_util::sync::CancellationToken;

use crate::attachments::{
    Attachment, AttachmentError, AttachmentMeta, AttachmentStore, AttachmentStream, StorePutInput,
};
use crate::outcome::{Availability, CallFailure, Kind, Outcome};
use crate::provider::{CapabilityUpdate, CapabilityUpdateStream, OccurrenceStream, Provider};
use crate::session::SubscribeOptions;
use crate::subscription::Occurrence;

use super::acidcat_capnp::{self as proto, capability_watch_sink, event_sink, gate, session};
use super::server::{read_attachment_meta, read_call_failure};
use super::transport::{BoxedRead, BoxedWrite, DialOptions};
use super::{AuthRefusal, AuthStatus, CapnpMode};

enum ClientCmd {
    Capabilities {
        reply: oneshot::Sender<Result<Vec<(String, Availability)>, CallFailure>>,
    },
    ListEvents {
        reply: oneshot::Sender<Result<Vec<String>, CallFailure>>,
    },
    StartCall {
        allow_invoke: bool,
        id: String,
        input: Value,
        cancel_rx: oneshot::Receiver<()>,
        drop_rx: oneshot::Receiver<()>,
        reply: oneshot::Sender<Outcome>,
    },
    Subscribe {
        id: String,
        input: Value,
        cursor: Option<String>,
        max_age_ms: Option<i64>,
        cancel_rx: oneshot::Receiver<()>,
        occ_tx: mpsc::UnboundedSender<Result<Occurrence, CallFailure>>,
        reply: oneshot::Sender<Result<(), CallFailure>>,
    },
    GetState {
        id: String,
        reply: oneshot::Sender<Result<Value, CallFailure>>,
    },
    WatchCapabilities {
        cancel_rx: oneshot::Receiver<()>,
        update_tx: mpsc::UnboundedSender<Result<CapabilityUpdate, CallFailure>>,
        reply: oneshot::Sender<Result<(), CallFailure>>,
    },
    RegisterAttachment {
        name: String,
        media_type: String,
        sha256: Option<String>,
        body: AttachmentStream,
        chunk_bytes: usize,
        reply: oneshot::Sender<Result<AttachmentMeta, CallFailure>>,
    },
    OpenAttachment {
        handle: String,
        chunk_bytes: usize,
        reply: oneshot::Sender<Result<Attachment, CallFailure>>,
    },
    ReleaseAttachment {
        handle: String,
        reply: oneshot::Sender<Result<(), CallFailure>>,
    },
    Close {
        reply: oneshot::Sender<()>,
    },
}

#[derive(Clone)]
pub struct Client {
    cmd_tx: mpsc::UnboundedSender<ClientCmd>,
    auth_rx: watch::Receiver<Option<Result<AuthStatus, String>>>,
    chunk_bytes: usize,
}

pub struct ActiveCall {
    cancel_tx: Option<oneshot::Sender<()>>,
    drop_tx: Option<oneshot::Sender<()>>,
    outcome_rx: oneshot::Receiver<Outcome>,
}

impl ActiveCall {
    pub fn cancel(&mut self) {
        if let Some(tx) = self.cancel_tx.take() {
            let _ = tx.send(());
        }
    }

    pub async fn wait(mut self) -> Outcome {
        let _keep_drop = self.drop_tx.take();
        match (&mut self.outcome_rx).await {
            Ok(outcome) => outcome,
            Err(_) => Outcome::CallFailure(CallFailure::new(
                Kind::Unavailable,
                "Connection closed before call completed.",
            )),
        }
    }
}

impl Drop for ActiveCall {
    fn drop(&mut self) {
        if let Some(tx) = self.drop_tx.take() {
            let _ = tx.send(());
        }
    }
}

pub struct Subscription {
    rx: mpsc::UnboundedReceiver<Result<Occurrence, CallFailure>>,
    cancel_tx: Option<oneshot::Sender<()>>,
}

impl Subscription {
    pub async fn next(&mut self) -> Option<Result<Occurrence, CallFailure>> {
        self.rx.recv().await
    }

    pub fn cancel(&mut self) {
        if let Some(tx) = self.cancel_tx.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        self.cancel();
    }
}

struct ClientEventSink {
    tx: mpsc::UnboundedSender<Result<Occurrence, CallFailure>>,
}

fn rpc_failure(e: capnp::Error) -> CallFailure {
    CallFailure::new(Kind::Unavailable, e.to_string())
}

impl ClientEventSink {
    fn typed(self, b: Bindings, m: Method) -> RpcClient {
        capnp_rpc::new_client(Endpoint {
            fallback: None,
            id: m.iface,
            stream: true,
            handler: Box::new(move |method, params, _| {
                let result = (|| {
                    match method {
                        0 | 2 if method == 0 || m.kind == "batch" => {
                            for occ in b.occurrences(&m, params.get()?, method == 2)? {
                                let _ = self.tx.send(Ok(occ));
                            }
                        }
                        1 => {
                            self.finish(
                                params
                                    .get()?
                                    .get_as::<event_sink::end_params::Reader>()?
                                    .get_result()?,
                            );
                        }
                        _ => {
                            return Err(capnp::Error::unimplemented("Unknown sink method.".into()));
                        }
                    }
                    Ok(())
                })();
                Promise::from(result)
            }),
        })
    }

    fn finish(&self, res: proto::subscription_end::Reader<'_>) {
        if let Ok(proto::subscription_end::Which::CallFailure(Ok(cf))) = res.which() {
            let _ = self.tx.send(Err(read_call_failure(cf)));
        }
    }
}

impl event_sink::Server for ClientEventSink {
    async fn occurrence(
        self: CapnpRc<Self>,
        params: event_sink::OccurrenceParams,
    ) -> Result<(), ::capnp::Error> {
        let occ = params.get()?.get_occurrence()?;
        let event_id = occ.get_event_id()?.to_str().unwrap_or_default().to_string();
        let name = occ.get_name()?.to_str().unwrap_or_default().to_string();
        let timestamp = occ
            .get_timestamp()?
            .to_str()
            .unwrap_or_default()
            .to_string();
        let raw_data = occ.get_data()?;
        let data = if raw_data.is_empty() {
            Value::Object(serde_json::Map::new())
        } else {
            serde_json::from_slice::<Value>(raw_data)
                .unwrap_or_else(|_| Value::Object(serde_json::Map::new()))
        };
        let cursor = if occ.has_cursor() {
            occ.get_cursor()
                .ok()
                .and_then(|t| t.to_str().ok())
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
        } else {
            None
        };
        let truncated = occ.get_truncated();
        let _ = self.tx.send(Ok(Occurrence {
            event_id,
            name,
            timestamp,
            data,
            cursor,
            truncated,
        }));
        Ok(())
    }

    async fn end(
        self: CapnpRc<Self>,
        params: event_sink::EndParams,
        _results: event_sink::EndResults,
    ) -> Result<(), ::capnp::Error> {
        self.finish(params.get()?.get_result()?);
        Ok(())
    }
}

struct ClientWatchSink {
    tx: mpsc::UnboundedSender<Result<CapabilityUpdate, CallFailure>>,
}

impl capability_watch_sink::Server for ClientWatchSink {
    async fn update(
        self: CapnpRc<Self>,
        params: capability_watch_sink::UpdateParams,
    ) -> Result<(), ::capnp::Error> {
        let up = params.get()?.get_update()?;
        match up.which() {
            Ok(proto::capability_update::Which::Availability(Ok(list))) => {
                let mut caps = Vec::with_capacity(list.len() as usize);
                for item in list.iter() {
                    let id = item.get_id()?.to_str().unwrap_or_default().to_string();
                    let a = item.get_availability()?;
                    let avail = if a.get_available() {
                        Availability::Available
                    } else {
                        Availability::Unavailable {
                            reason: a.get_reason()?.to_str().unwrap_or_default().to_string(),
                        }
                    };
                    caps.push((id, avail));
                }
                let _ = self.tx.send(Ok(CapabilityUpdate::Availability(caps)));
            }
            Ok(proto::capability_update::Which::State(Ok(st))) => {
                let id = st.get_id()?.to_str().unwrap_or_default().to_string();
                let raw = st.get_value()?;
                let value = serde_json::from_slice::<Value>(raw).unwrap_or(Value::Null);
                let _ = self.tx.send(Ok(CapabilityUpdate::State { id, value }));
            }
            _ => {}
        }
        Ok(())
    }

    async fn end(
        self: CapnpRc<Self>,
        params: capability_watch_sink::EndParams,
        _results: capability_watch_sink::EndResults,
    ) -> Result<(), ::capnp::Error> {
        let res = params.get()?.get_result()?;
        if let Ok(proto::subscription_end::Which::CallFailure(Ok(cf))) = res.which() {
            let _ = self.tx.send(Err(read_call_failure(cf)));
        }
        Ok(())
    }
}

impl Client {
    pub(crate) fn from_transport(reader: BoxedRead, writer: BoxedWrite, opts: DialOptions) -> Self {
        let (cmd_tx, mut cmd_rx) = mpsc::unbounded_channel::<ClientCmd>();
        let (auth_tx, auth_rx) = watch::channel::<Option<Result<AuthStatus, String>>>(None);
        let chunk_bytes = opts.chunk_bytes.max(1);

        std::thread::Builder::new()
            .name("acidcat-capnp-client".to_string())
            .spawn(move || {
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .expect("capnp client runtime");
                let local = LocalSet::new();
                rt.block_on(local.run_until(async move {
                    let network = twoparty::VatNetwork::new(
                        reader,
                        writer,
                        rpc_twoparty_capnp::Side::Client,
                        opts.limits.reader_options(),
                    );
                    let mut rpc_system = RpcSystem::new(Box::new(network), None);
                    let disconnector = rpc_system.get_disconnector();

                    let cancellable = Rc::new(OnceCell::<HashSet<String>>::new());
                    let session: session::Client = if opts.mode == CapnpMode::Direct {
                        let s: session::Client =
                            rpc_system.bootstrap(rpc_twoparty_capnp::Side::Server);
                        let _ = auth_tx.send(Some(Ok(AuthStatus {
                            refused: false,
                            refusal: None,
                        })));
                        s
                    } else {
                        let gate: gate::Client =
                            rpc_system.bootstrap(rpc_twoparty_capnp::Side::Server);
                        let mut req = gate.authenticate_request();
                        {
                            let mut p = req.get();
                            p.set_bearer_token(&opts.bearer_token);
                            if !opts.metadata.is_empty() {
                                let mut list = p.init_metadata(opts.metadata.len() as u32);
                                for (i, h) in opts.metadata.iter().enumerate() {
                                    let mut item = list.reborrow().get(i as u32);
                                    item.set_name(&h.name);
                                    item.set_value(&h.value);
                                }
                            }
                        }
                        let resp = req.send();
                        let promised_session = resp.pipeline.get_session();
                        let auth_tx_clone = auth_tx.clone();
                        let cancellable = cancellable.clone();
                        tokio::task::spawn_local(async move {
                            match resp.promise.await {
                                Ok(r) => match r.get() {
                                    Ok(gr) => {
                                        if gr.get_refused() {
                                            let refusal = gr.get_refusal().ok().map(|rf| {
                                                AuthRefusal {
                                                    status: rf.get_status(),
                                                    message: rf
                                                        .get_message()
                                                        .ok()
                                                        .and_then(|t| t.to_str().ok())
                                                        .unwrap_or("Authentication refused.")
                                                        .to_string(),
                                                }
                                            });
                                            let _ = auth_tx_clone.send(Some(Ok(AuthStatus {
                                                refused: true,
                                                refusal,
                                            })));
                                        } else {
                                            if let Ok(ids) = gr.get_cancellable_invokes() {
                                                let ids = ids.iter().filter_map(|id| {
                                                    id.ok()?.to_str().ok().map(str::to_owned)
                                                });
                                                let _ = cancellable.set(ids.collect());
                                            }
                                            let _ = auth_tx_clone.send(Some(Ok(AuthStatus {
                                                refused: false,
                                                refusal: None,
                                            })));
                                        }
                                    }
                                    Err(err) => {
                                        let _ = auth_tx_clone.send(Some(Err(err.to_string())));
                                    }
                                },
                                Err(err) => {
                                    let _ = auth_tx_clone.send(Some(Err(err.to_string())));
                                }
                            }
                        });
                        promised_session
                    };

                    tokio::task::spawn_local(async move {
                        let _ = rpc_system.await;
                    });

                    while let Some(cmd) = cmd_rx.recv().await {
                        match cmd {
                            ClientCmd::Capabilities { reply } => {
                                let sess = session.clone();
                                tokio::task::spawn_local(async move {
                                    let res = async {
                                        let r = sess
                                            .list_capabilities_request()
                                            .send()
                                            .promise
                                            .await
                                            .map_err(|e| {
                                                CallFailure::new(Kind::Unavailable, e.to_string())
                                            })?;
                                        let list = r
                                            .get()
                                            .and_then(|g| g.get_capabilities())
                                            .map_err(|e| {
                                                CallFailure::new(Kind::Internal, e.to_string())
                                            })?;
                                        let mut out = Vec::with_capacity(list.len() as usize);
                                        for item in list.iter() {
                                            let id = item
                                                .get_id()
                                                .ok()
                                                .and_then(|t| t.to_str().ok())
                                                .unwrap_or_default()
                                                .to_string();
                                            let a = item.get_availability().map_err(|e| {
                                                CallFailure::new(Kind::Internal, e.to_string())
                                            })?;
                                            let avail = if a.get_available() {
                                                Availability::Available
                                            } else {
                                                Availability::Unavailable {
                                                    reason: a
                                                        .get_reason()
                                                        .ok()
                                                        .and_then(|t| t.to_str().ok())
                                                        .unwrap_or_default()
                                                        .to_string(),
                                                }
                                            };
                                            out.push((id, avail));
                                        }
                                        Ok(out)
                                    }
                                    .await;
                                    let _ = reply.send(res);
                                });
                            }
                            ClientCmd::ListEvents { reply } => {
                                let sess = session.clone();
                                tokio::task::spawn_local(async move {
                                    let res = async {
                                        let r = sess
                                            .list_events_request()
                                            .send()
                                            .promise
                                            .await
                                            .map_err(|e| {
                                                CallFailure::new(Kind::Unavailable, e.to_string())
                                            })?;
                                        let list = r
                                            .get()
                                            .and_then(|g| g.get_events())
                                            .map_err(|e| {
                                                CallFailure::new(Kind::Internal, e.to_string())
                                            })?;
                                        let mut out = Vec::with_capacity(list.len() as usize);
                                        for item in list.iter() {
                                            out.push(
                                                item.get_id()
                                                    .ok()
                                                    .and_then(|t| t.to_str().ok())
                                                    .unwrap_or_default()
                                                    .to_string(),
                                            );
                                        }
                                        Ok(out)
                                    }
                                    .await;
                                    let _ = reply.send(res);
                                });
                            }
                            ClientCmd::StartCall {
                                allow_invoke,
                                id,
                                input,
                                cancel_rx,
                                drop_rx,
                                reply,
                            } => {
                                let sess = session.clone();
                                let bindings = opts.bindings.clone();
                                let single = allow_invoke
                                    && cancellable.get().is_some_and(|ids| ids.contains(&id));
                                tokio::task::spawn_local(async move {
                                    let call = invoke_remote(&sess, bindings.as_ref(), &id, input, cancel_rx, single);
                                    tokio::select!{
                                        _=drop_rx=>{},
                                        res=call=>{let _=reply.send(res.unwrap_or_else(Outcome::CallFailure));}
                                    }
                                });
                            }
                            ClientCmd::Subscribe {
                                id,
                                input,
                                cursor,
                                max_age_ms,
                                cancel_rx,
                                occ_tx,
                                reply,
                            } => {
                                let sess = session.clone();
                                let bindings=opts.bindings.clone();
                                tokio::task::spawn_local(async move {
                                    let sink=ClientEventSink{tx:occ_tx};
                                    match subscribe_remote(&sess,bindings.as_ref(),&id,input,cursor,max_age_ms,sink).await{
                                        Err(cf)=>{let _=reply.send(Err(cf));}
                                        Ok(handle)=>{
                                            let _=reply.send(Ok(()));
                                            let _=cancel_rx.await;
                                            let req=match bindings{
                                                Some(b)=>handle.client.new_call(b.handle,0,None),
                                                None=>handle.cancel_request()
                                            };
                                            let _=req.send().promise.await;
                                        }
                                    }
                                });
                            }
                            ClientCmd::GetState { id, reply } => {
                                let sess = session.clone();
                                if let Some(bindings)=opts.bindings.clone(){
                                    tokio::task::spawn_local(async move{
                                        let _=reply.send(typed_state(&sess,&bindings,&id).await);
                                    });
                                    continue;
                                }
                                tokio::task::spawn_local(async move {
                                    let mut req = sess.get_state_request();
                                    req.get().set_id(&id);
                                    let res = match req.send().promise.await {
                                        Ok(r) => match r.get().and_then(|g| g.get_result()) {
                                            Ok(sr) => match sr.which() {
                                                Ok(proto::state_result::Which::Value(Ok(raw))) => {
                                                    serde_json::from_slice::<Value>(raw).map_err(|e| {
                                                        CallFailure::new(Kind::Internal, e.to_string())
                                                    })
                                                }
                                                Ok(proto::state_result::Which::CallFailure(Ok(cf))) => {
                                                    Err(read_call_failure(cf))
                                                }
                                                _ => Err(CallFailure::new(
                                                    Kind::Internal,
                                                    "Malformed StateResult.",
                                                )),
                                            },
                                            Err(err) => {
                                                Err(CallFailure::new(Kind::Internal, err.to_string()))
                                            }
                                        },
                                        Err(err) => {
                                            Err(CallFailure::new(Kind::Unavailable, err.to_string()))
                                        }
                                    };
                                    let _ = reply.send(res);
                                });
                            }
                            ClientCmd::WatchCapabilities {
                                cancel_rx,
                                update_tx,
                                reply,
                            } => {
                                let sess = session.clone();
                                tokio::task::spawn_local(async move {
                                    let sink_client: capability_watch_sink::Client =
                                        capnp_rpc::new_client(ClientWatchSink { tx: update_tx });
                                    let mut req = sess.watch_capabilities_request();
                                    req.get().set_sink(sink_client);
                                    match req.send().promise.await {
                                        Ok(r) => match r.get().and_then(|g| g.get_result()) {
                                            Ok(sr) => match sr.which() {
                                                Ok(proto::subscribe_result::Which::Handle(Ok(handle))) => {
                                                    let _ = reply.send(Ok(()));
                                                    tokio::task::spawn_local(async move {
                                                        let _ = cancel_rx.await;
                                                        let _ = handle.cancel_request().send().promise.await;
                                                    });
                                                }
                                                Ok(proto::subscribe_result::Which::CallFailure(Ok(cf))) => {
                                                    let _ = reply.send(Err(read_call_failure(cf)));
                                                }
                                                _ => {
                                                    let _ = reply.send(Err(CallFailure::new(
                                                        Kind::Internal,
                                                        "Malformed SubscribeResult.",
                                                    )));
                                                }
                                            },
                                            Err(err) => {
                                                let _ = reply.send(Err(CallFailure::new(
                                                    Kind::Internal,
                                                    err.to_string(),
                                                )));
                                            }
                                        },
                                        Err(err) => {
                                            let _ = reply.send(Err(CallFailure::new(
                                                Kind::Unavailable,
                                                err.to_string(),
                                            )));
                                        }
                                    }
                                });
                            }
                            ClientCmd::RegisterAttachment {
                                name,
                                media_type,
                                sha256,
                                mut body,
                                chunk_bytes,
                                reply,
                            } => {
                                let sess = session.clone();
                                tokio::task::spawn_local(async move {
                                    let res = async {
                                        let mut req = sess.register_attachment_request();
                                        {
                                            let mut p = req.get();
                                            p.set_name(&name);
                                            p.set_media_type(&media_type);
                                            if let Some(ref sha) = sha256 {
                                                if !sha.is_empty() {
                                                    p.set_sha256(sha);
                                                }
                                            }
                                        }
                                        let r = req.send().promise.await.map_err(|e| {
                                            CallFailure::new(Kind::Unavailable, e.to_string())
                                        })?;
                                        let wr = r.get().and_then(|g| g.get_result()).map_err(|e| {
                                            CallFailure::new(Kind::Internal, e.to_string())
                                        })?;
                                        let writer = match wr.which() {
                                            Ok(proto::attachment_write_result::Which::Writer(Ok(w))) => w,
                                            Ok(proto::attachment_write_result::Which::CallFailure(Ok(cf))) => {
                                                return Err(read_call_failure(cf));
                                            }
                                            _ => {
                                                return Err(CallFailure::new(
                                                    Kind::Internal,
                                                    "Malformed AttachmentWriteResult.",
                                                ));
                                            }
                                        };
                                        while let Some(chunk_res) = body.next().await {
                                            match chunk_res {
                                                Ok(bytes) => {
                                                    for slice in bytes.chunks(chunk_bytes.max(1)) {
                                                        let mut wreq = writer.write_request();
                                                        wreq.get().set_chunk(slice);
                                                        wreq.send().await.map_err(|e| {
                                                            CallFailure::new(Kind::Unavailable, e.to_string())
                                                        })?;
                                                    }
                                                }
                                                Err(err) => {
                                                    let _ = writer.abort_request().send().promise.await;
                                                    return Err(CallFailure::new(Kind::Internal, err.message));
                                                }
                                            }
                                        }
                                        let fin = writer.finish_request().send().promise.await.map_err(|e| {
                                            CallFailure::new(Kind::Unavailable, e.to_string())
                                        })?;
                                        let mr = fin.get().and_then(|g| g.get_result()).map_err(|e| {
                                            CallFailure::new(Kind::Internal, e.to_string())
                                        })?;
                                        match mr.which() {
                                            Ok(proto::attachment_meta_result::Which::Meta(Ok(m))) => {
                                                Ok(read_attachment_meta(m))
                                            }
                                            Ok(proto::attachment_meta_result::Which::CallFailure(Ok(cf))) => {
                                                Err(read_call_failure(cf))
                                            }
                                            _ => Err(CallFailure::new(
                                                Kind::Internal,
                                                "Malformed AttachmentMetaResult.",
                                            )),
                                        }
                                    }
                                    .await;
                                    let _ = reply.send(res);
                                });
                            }
                            ClientCmd::OpenAttachment {
                                handle,
                                chunk_bytes,
                                reply,
                            } => {
                                let sess = session.clone();
                                tokio::task::spawn_local(async move {
                                    let mut req = sess.open_attachment_request();
                                    req.get().set_handle(&handle);
                                    let res = match req.send().promise.await {
                                        Ok(r) => match r.get().and_then(|g| g.get_result()) {
                                            Ok(or) => match or.which() {
                                                Ok(proto::attachment_open_result::Which::Attachment(Ok(att_cap))) => {
                                                    match att_cap.meta_request().send().promise.await {
                                                        Ok(mr) => match mr.get().and_then(|g| g.get_meta()) {
                                                            Ok(m) => {
                                                                let meta = read_attachment_meta(m);
                                                                let (tx, mut rx) = mpsc::channel::<Result<Bytes, AttachmentError>>(8);
                                                                tokio::task::spawn_local(async move {
                                                                    loop {
                                                                        let mut rreq = att_cap.read_request();
                                                                        rreq.get().set_max_bytes(chunk_bytes as u32);
                                                                        match rreq.send().promise.await {
                                                                            Ok(rr) => match rr.get() {
                                                                                Ok(g) => {
                                                                                    let chunk = g.get_chunk().unwrap_or(&[]);
                                                                                    let done = g.get_done();
                                                                                    if !chunk.is_empty()
                                                                                        && tx.send(Ok(Bytes::copy_from_slice(chunk))).await.is_err()
                                                                                    {
                                                                                        break;
                                                                                    }
                                                                                    if done {
                                                                                        break;
                                                                                    }
                                                                                }
                                                                                Err(err) => {
                                                                                    let _ = tx.send(Err(AttachmentError::store_error(err.to_string()))).await;
                                                                                    break;
                                                                                }
                                                                            },
                                                                            Err(err) => {
                                                                                let _ = tx.send(Err(AttachmentError::store_error(err.to_string()))).await;
                                                                                break;
                                                                            }
                                                                        }
                                                                    }
                                                                });
                                                                let stream: AttachmentStream = Box::pin(futures::stream::poll_fn(move |cx| rx.poll_recv(cx)));
                                                                Ok(Attachment { meta, body: stream })
                                                            }
                                                            Err(err) => Err(CallFailure::new(Kind::Internal, err.to_string())),
                                                        },
                                                        Err(err) => Err(CallFailure::new(Kind::Unavailable, err.to_string())),
                                                    }
                                                }
                                                Ok(proto::attachment_open_result::Which::CallFailure(Ok(cf))) => {
                                                    Err(read_call_failure(cf))
                                                }
                                                _ => Err(CallFailure::new(Kind::Internal, "Malformed AttachmentOpenResult.")),
                                            },
                                            Err(err) => Err(CallFailure::new(Kind::Internal, err.to_string())),
                                        },
                                        Err(err) => Err(CallFailure::new(Kind::Unavailable, err.to_string())),
                                    };
                                    let _ = reply.send(res);
                                });
                            }
                            ClientCmd::ReleaseAttachment { handle, reply } => {
                                let sess = session.clone();
                                tokio::task::spawn_local(async move {
                                    let mut req = sess.release_attachment_request();
                                    req.get().set_handle(&handle);
                                    let res = req
                                        .send()
                                        .promise
                                        .await
                                        .map(|_| ())
                                        .map_err(|e| CallFailure::new(Kind::Unavailable, e.to_string()));
                                    let _ = reply.send(res);
                                });
                            }
                            ClientCmd::Close { reply } => {
                                let _ = session.close_request().send().promise.await;
                                let _ = disconnector.await;
                                let _ = reply.send(());
                                break;
                            }
                        }
                    }
                }));
            })
            .expect("spawn capnp client worker");

        Self {
            cmd_tx,
            auth_rx,
            chunk_bytes,
        }
    }

    pub async fn authenticate(&self) -> Result<AuthStatus, String> {
        let mut rx = self.auth_rx.clone();
        loop {
            if let Some(res) = rx.borrow().clone() {
                return res;
            }
            if rx.changed().await.is_err() {
                return Err("Connection closed during authentication.".to_string());
            }
        }
    }

    pub async fn capabilities(&self) -> Result<Vec<(String, Availability)>, CallFailure> {
        let (tx, rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ClientCmd::Capabilities { reply: tx })
            .is_err()
        {
            return Err(CallFailure::new(Kind::Unavailable, "Client is closed."));
        }
        rx.await
            .unwrap_or_else(|_| Err(CallFailure::new(Kind::Unavailable, "Client closed.")))
    }

    pub async fn list_events(&self) -> Result<Vec<String>, CallFailure> {
        let (tx, rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ClientCmd::ListEvents { reply: tx })
            .is_err()
        {
            return Err(CallFailure::new(Kind::Unavailable, "Client is closed."));
        }
        rx.await
            .unwrap_or_else(|_| Err(CallFailure::new(Kind::Unavailable, "Client closed.")))
    }

    pub fn start_call(&self, id: &str, input: Value) -> Result<ActiveCall, CallFailure> {
        self.start(id, input, false)
    }

    fn start(&self, id: &str, input: Value, allow_invoke: bool) -> Result<ActiveCall, CallFailure> {
        let (cancel_tx, cancel_rx) = oneshot::channel();
        let (drop_tx, drop_rx) = oneshot::channel();
        let (reply_tx, reply_rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ClientCmd::StartCall {
                allow_invoke,
                id: id.to_string(),
                input,
                cancel_rx,
                drop_rx,
                reply: reply_tx,
            })
            .is_err()
        {
            return Err(CallFailure::new(Kind::Unavailable, "Client is closed."));
        }
        Ok(ActiveCall {
            cancel_tx: Some(cancel_tx),
            drop_tx: Some(drop_tx),
            outcome_rx: reply_rx,
        })
    }

    pub async fn invoke(&self, id: &str, input: Value, cancel: &CancellationToken) -> Outcome {
        if cancel.is_cancelled() {
            return Outcome::CallFailure(CallFailure::new(
                Kind::Cancelled,
                "The call was cancelled.",
            ));
        }
        let mut active = match self.start(id, input, true) {
            Ok(a) => a,
            Err(cf) => return Outcome::CallFailure(cf),
        };
        let _keep_drop = active.drop_tx.take();
        tokio::select! {
            _ = cancel.cancelled() => {
                active.cancel();
                match (&mut active.outcome_rx).await {
                    Ok(outcome) => outcome,
                    Err(_) => Outcome::CallFailure(CallFailure::new(
                        Kind::Unavailable,
                        "Connection closed before call completed.",
                    )),
                }
            }
            res = &mut active.outcome_rx => {
                match res {
                    Ok(outcome) => outcome,
                    Err(_) => Outcome::CallFailure(CallFailure::new(
                        Kind::Unavailable,
                        "Connection closed before call completed.",
                    )),
                }
            }
        }
    }

    pub async fn subscribe(
        &self,
        id: &str,
        input: Value,
        options: SubscribeOptions,
    ) -> Result<Subscription, CallFailure> {
        let (occ_tx, occ_rx) = mpsc::unbounded_channel();
        let (cancel_tx, cancel_rx) = oneshot::channel();
        let (reply_tx, reply_rx) = oneshot::channel();
        let max_age_ms = options.max_age_ms.map(|v| v as i64);
        if self
            .cmd_tx
            .send(ClientCmd::Subscribe {
                id: id.to_string(),
                input,
                cursor: options.cursor,
                max_age_ms,
                cancel_rx,
                occ_tx,
                reply: reply_tx,
            })
            .is_err()
        {
            return Err(CallFailure::new(Kind::Unavailable, "Client is closed."));
        }
        reply_rx
            .await
            .unwrap_or_else(|_| Err(CallFailure::new(Kind::Unavailable, "Client closed.")))?;
        Ok(Subscription {
            rx: occ_rx,
            cancel_tx: Some(cancel_tx),
        })
    }

    pub async fn state_value(&self, id: &str) -> Result<Value, CallFailure> {
        let (tx, rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ClientCmd::GetState {
                id: id.to_string(),
                reply: tx,
            })
            .is_err()
        {
            return Err(CallFailure::new(Kind::Unavailable, "Client is closed."));
        }
        rx.await
            .unwrap_or_else(|_| Err(CallFailure::new(Kind::Unavailable, "Client closed.")))
    }

    pub async fn observe(
        &self,
        cancel: &CancellationToken,
    ) -> Result<CapabilityUpdateStream, CallFailure> {
        let (update_tx, mut update_rx) = mpsc::unbounded_channel();
        let (cancel_tx, cancel_rx) = oneshot::channel();
        let (reply_tx, reply_rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ClientCmd::WatchCapabilities {
                cancel_rx,
                update_tx,
                reply: reply_tx,
            })
            .is_err()
        {
            return Err(CallFailure::new(Kind::Unavailable, "Client is closed."));
        }
        reply_rx
            .await
            .unwrap_or_else(|_| Err(CallFailure::new(Kind::Unavailable, "Client closed.")))?;

        let tok = cancel.clone();
        tokio::spawn(async move {
            tok.cancelled().await;
            let _ = cancel_tx.send(());
        });
        Ok(Box::pin(futures::stream::poll_fn(move |cx| {
            update_rx.poll_recv(cx)
        })))
    }

    pub async fn register_attachment(
        &self,
        name: &str,
        media_type: &str,
        sha256: Option<&str>,
        body: AttachmentStream,
    ) -> Result<AttachmentMeta, CallFailure> {
        let (tx, rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ClientCmd::RegisterAttachment {
                name: name.to_string(),
                media_type: media_type.to_string(),
                sha256: sha256.map(ToOwned::to_owned),
                body,
                chunk_bytes: self.chunk_bytes,
                reply: tx,
            })
            .is_err()
        {
            return Err(CallFailure::new(Kind::Unavailable, "Client is closed."));
        }
        rx.await
            .unwrap_or_else(|_| Err(CallFailure::new(Kind::Unavailable, "Client closed.")))
    }

    pub async fn open_attachment(&self, handle: &str) -> Result<Attachment, CallFailure> {
        let (tx, rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ClientCmd::OpenAttachment {
                handle: handle.to_string(),
                chunk_bytes: self.chunk_bytes,
                reply: tx,
            })
            .is_err()
        {
            return Err(CallFailure::new(Kind::Unavailable, "Client is closed."));
        }
        rx.await
            .unwrap_or_else(|_| Err(CallFailure::new(Kind::Unavailable, "Client closed.")))
    }

    pub async fn release_attachment(&self, handle: &str) -> Result<(), CallFailure> {
        let (tx, rx) = oneshot::channel();
        if self
            .cmd_tx
            .send(ClientCmd::ReleaseAttachment {
                handle: handle.to_string(),
                reply: tx,
            })
            .is_err()
        {
            return Err(CallFailure::new(Kind::Unavailable, "Client is closed."));
        }
        rx.await
            .unwrap_or_else(|_| Err(CallFailure::new(Kind::Unavailable, "Client closed.")))
    }

    pub async fn close(&self) {
        let (tx, rx) = oneshot::channel();
        if self.cmd_tx.send(ClientCmd::Close { reply: tx }).is_ok() {
            let _ = rx.await;
        }
    }
}

fn typed_outcome(
    b: &Bindings,
    m: &Method,
    response: &capnp::capability::Response<Owned>,
) -> Result<Outcome, CallFailure> {
    b.outcome(m, response.get().map_err(rpc_failure)?)
        .map_err(|_| CallFailure::new(Kind::Internal, "Invalid typed outcome."))
}

async fn invoke_remote(
    sess: &session::Client,
    bindings: Option<&Bindings>,
    id: &str,
    input: Value,
    cancel_rx: oneshot::Receiver<()>,
    single: bool,
) -> Result<Outcome, CallFailure> {
    if single
        && let Some(b) = bindings
        && let Ok(m) = b.method(id, "invoke")
    {
        let mut req = sess
            .client
            .new_call::<Owned, Owned>(b.service.id, m.ordinal, None);
        b.params(m, req.get(), &input)?;
        let response = tokio::select! {
            biased;
            result = req.send().promise => result.map_err(rpc_failure)?,
            _ = cancel_rx => return Err(CallFailure::cancelled()),
        };
        return typed_outcome(b, m, &response);
    }
    let (resp, typed) = if let Some(b) = bindings {
        let m = b.method(id, "call")?;
        let mut req = sess
            .client
            .new_call::<Owned, session::start_call_results::Owned>(b.service.id, m.ordinal, None);
        b.params(m, req.get(), &input)?;
        (req.send(), Some((b, m)))
    } else {
        let mut req = sess.start_call_request();
        req.get().set_id(id);
        req.get().set_input(
            &serde_json::to_vec(&input)
                .map_err(|e| CallFailure::new(Kind::InvalidInput, e.to_string()))?,
        );
        (req.send(), None)
    };
    let call = resp.pipeline.get_call();
    let iface = typed.map(|(_, m)| m.iface);
    let cancel = call.clone();
    tokio::task::spawn_local(async move {
        if cancel_rx.await.is_ok() {
            let req = match iface {
                Some(id) => cancel.client.new_call(id, 1, None),
                None => cancel.cancel_request(),
            };
            let _ = req.send().promise.await;
        }
    });
    if let Some((b, m)) = typed {
        let response = call
            .client
            .new_call::<Owned, Owned>(m.iface, 0, None)
            .send()
            .promise
            .await
            .map_err(rpc_failure)?;
        typed_outcome(b, m, &response)
    } else {
        let r = call
            .wait_request()
            .send()
            .promise
            .await
            .map_err(rpc_failure)?;
        Ok(decode_outcome_response(&r))
    }
}

async fn typed_state(sess: &session::Client, b: &Bindings, id: &str) -> Result<Value, CallFailure> {
    let m = b.method(id, "state")?;
    let response = sess
        .client
        .new_call::<Owned, Owned>(b.service.id, m.ordinal, None)
        .send()
        .promise
        .await
        .map_err(rpc_failure)?;
    match b
        .outcome(m, response.get().map_err(rpc_failure)?)
        .map_err(rpc_failure)?
    {
        Outcome::Value(v) => Ok(v),
        Outcome::CallFailure(cf) => Err(cf),
        Outcome::Failure(_) | Outcome::Negative(_) => {
            Err(CallFailure::new(Kind::Internal, "Invalid state."))
        }
    }
}

async fn subscribe_remote(
    sess: &session::Client,
    bindings: Option<&Bindings>,
    id: &str,
    input: Value,
    cursor: Option<String>,
    max_age_ms: Option<i64>,
    sink: ClientEventSink,
) -> Result<proto::subscription_handle::Client, CallFailure> {
    let resp = if let Some(b) = bindings {
        let m = b.method(id, "batch").or_else(|_| b.method(id, "event"))?;
        let mut req = sess
            .client
            .new_call::<Owned, session::subscribe_results::Owned>(b.service.id, m.ordinal, None);
        let mut p = b.params(m, req.get(), &input)?;
        let i = usize::from(m.input.is_some());
        if let Some(cur) = cursor {
            p.reborrow()
                .get_pointer_field(i)
                .set_text(cur.as_str().into());
        }
        if let Some(ms) = max_age_ms {
            p.set_bool_field(0, true);
            p.set_data_field(1, ms);
        }
        p.get_pointer_field(i + 1)
            .set_capability(sink.typed(b.clone(), m.clone()).hook);
        req.send()
    } else {
        let mut req = sess.subscribe_request();
        let mut p = req.get();
        p.set_id(id);
        p.set_input(
            &serde_json::to_vec(&input)
                .map_err(|e| CallFailure::new(Kind::InvalidInput, e.to_string()))?,
        );
        if let Some(cur) = cursor {
            p.set_cursor(cur.as_str());
        }
        if let Some(ms) = max_age_ms {
            p.set_has_max_age_ms(true);
            p.set_max_age_ms(ms);
        }
        p.set_sink(capnp_rpc::new_client(sink));
        req.send()
    };
    let r = resp.promise.await.map_err(rpc_failure)?;
    match r
        .get()
        .and_then(|g| g.get_result())
        .map_err(rpc_failure)?
        .which()
    {
        Ok(proto::subscribe_result::Which::Handle(Ok(handle))) => Ok(handle),
        Ok(proto::subscribe_result::Which::CallFailure(Ok(cf))) => Err(read_call_failure(cf)),
        _ => Err(CallFailure::new(
            Kind::Internal,
            "Malformed SubscribeResult.",
        )),
    }
}

fn decode_outcome_response(
    r: &::capnp::capability::Response<proto::active_call::wait_results::Owned>,
) -> Outcome {
    let Ok(g) = r.get() else {
        return Outcome::CallFailure(CallFailure::new(Kind::Internal, "Malformed wait result."));
    };
    let Ok(out) = g.get_outcome() else {
        return Outcome::CallFailure(CallFailure::new(Kind::Internal, "Malformed outcome."));
    };
    match out.which() {
        Ok(proto::outcome::Which::Value(Ok(raw))) => {
            if raw.is_empty() {
                Outcome::reported(Value::Null, g.get_negative())
            } else {
                match serde_json::from_slice::<Value>(raw) {
                    Ok(v) => Outcome::reported(v, g.get_negative()),
                    Err(e) => Outcome::CallFailure(CallFailure::new(Kind::Internal, e.to_string())),
                }
            }
        }
        Ok(proto::outcome::Which::Failure(Ok(raw))) => {
            if raw.is_empty() {
                Outcome::Failure(Value::Null)
            } else {
                match serde_json::from_slice::<Value>(raw) {
                    Ok(v) => Outcome::Failure(v),
                    Err(e) => Outcome::CallFailure(CallFailure::new(Kind::Internal, e.to_string())),
                }
            }
        }
        Ok(proto::outcome::Which::CallFailure(Ok(cf))) => {
            Outcome::CallFailure(read_call_failure(cf))
        }
        _ => Outcome::CallFailure(CallFailure::new(Kind::Internal, "Unknown Outcome arm.")),
    }
}

impl Provider for Client {
    fn capabilities<'a>(
        &'a self,
        _cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<Vec<(String, Availability)>, CallFailure>> {
        self.capabilities().boxed()
    }

    fn invoke<'a>(
        &'a self,
        id: &'a str,
        input: Value,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Outcome> {
        self.invoke(id, input, cancel).boxed()
    }

    fn subscribe<'a>(
        &'a self,
        id: &'a str,
        input: Value,
        options: SubscribeOptions,
    ) -> BoxFuture<'a, Result<OccurrenceStream, CallFailure>> {
        let cancel_tok = options.cancel.clone();
        async move {
            let mut sub = self.subscribe(id, input, options).await?;
            let cancel_tx = sub.cancel_tx.take();
            if let Some(tx) = cancel_tx {
                tokio::spawn(async move {
                    cancel_tok.cancelled().await;
                    let _ = tx.send(());
                });
            }
            Ok(
                Box::pin(futures::stream::poll_fn(move |cx| sub.rx.poll_recv(cx)))
                    as OccurrenceStream,
            )
        }
        .boxed()
    }

    fn state<'a>(
        &'a self,
        id: &'a str,
        _cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<Value, CallFailure>> {
        self.state_value(id).boxed()
    }

    fn observe<'a>(
        &'a self,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<CapabilityUpdateStream, CallFailure>> {
        self.observe(cancel).boxed()
    }

    fn supports_observe(&self) -> bool {
        true
    }

    fn attachment_store(&self) -> Option<Arc<dyn AttachmentStore>> {
        Some(Arc::new(CapnpAttachmentStore {
            client: self.clone(),
        }))
    }
}

struct CapnpAttachmentStore {
    client: Client,
}

impl AttachmentStore for CapnpAttachmentStore {
    fn put<'a>(
        &'a self,
        input: StorePutInput,
    ) -> BoxFuture<'a, Result<AttachmentMeta, AttachmentError>> {
        async move {
            self.client
                .register_attachment(
                    &input.name,
                    &input.media_type,
                    input.expected_sha256.as_deref(),
                    input.body,
                )
                .await
                .map_err(|cf| AttachmentError::store_error(cf.message))
        }
        .boxed()
    }

    fn get<'a>(
        &'a self,
        handle: &'a str,
        _owner: &'a str,
    ) -> BoxFuture<'a, Result<Option<Attachment>, AttachmentError>> {
        async move {
            match self.client.open_attachment(handle).await {
                Ok(att) => Ok(Some(att)),
                Err(cf) if cf.kind == Kind::UnknownCapability => Ok(None),
                Err(cf) => Err(AttachmentError::store_error(cf.message)),
            }
        }
        .boxed()
    }

    fn head<'a>(
        &'a self,
        handle: &'a str,
        _owner: &'a str,
    ) -> BoxFuture<'a, Result<Option<AttachmentMeta>, AttachmentError>> {
        async move {
            match self.client.open_attachment(handle).await {
                Ok(att) => Ok(Some(att.meta)),
                Err(cf) if cf.kind == Kind::UnknownCapability => Ok(None),
                Err(cf) => Err(AttachmentError::store_error(cf.message)),
            }
        }
        .boxed()
    }

    fn keep<'a>(
        &'a self,
        _handle: &'a str,
        _owner: &'a str,
    ) -> BoxFuture<'a, Result<bool, AttachmentError>> {
        async { Ok(false) }.boxed()
    }

    fn delete<'a>(
        &'a self,
        handle: &'a str,
        _owner: &'a str,
        _force: bool,
    ) -> BoxFuture<'a, Result<(), AttachmentError>> {
        async move {
            self.client
                .release_attachment(handle)
                .await
                .map_err(|cf| AttachmentError::store_error(cf.message))
        }
        .boxed()
    }
}
