use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

use capnp::any_pointer::{self, Owned};
use capnp::capability::{Client, DispatchCallResult, FromServer, Params, Promise, Results, Server};
use capnp::private::layout::{
    PointerBuilder, PointerReader, StructBuilder, StructReader, StructSize,
};
use capnp::traits::{FromPointerBuilder, FromPointerReader};
use capnp::{Error, Result};
use serde::Deserialize;
use serde_json::{Value, json};

use super::CapnpLimits;
use super::acidcat_capnp as proto;
use super::server::{read_call_failure, write_call_failure};
use crate::{CallFailure, Kind, Outcome};

mod codec;
mod timestamp;

pub(super) use crate::facts_generated::capnp_facts::MAX_BATCH_SIZE as MAX_BATCH;

#[derive(Clone, Deserialize)]
struct CapabilityBinding {
    id: String,
    input: Option<String>,
    result: String,
}

#[derive(Clone)]
pub struct Bindings {
    pub(super) target: String,
    pub(super) service: Arc<Service>,
    pub(super) handle: u64,
    caps: Arc<HashMap<String, CapabilityBinding>>,
    codec: Arc<Codec>,
}

impl std::fmt::Debug for Bindings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Bindings")
            .field("target", &self.target)
            .field("capabilities", &self.caps.len())
            .finish_non_exhaustive()
    }
}

#[derive(Deserialize)]
struct Descriptor {
    #[serde(default)]
    services: HashMap<String, Service>,
    #[serde(default)]
    capabilities: HashMap<String, Vec<CapabilityBinding>>,
    #[serde(default)]
    handle: Option<String>,
    #[serde(flatten)]
    codec: Codec,
}

#[derive(Deserialize)]
struct Codec {
    types: HashMap<String, Layout>,
    enums: HashMap<String, Vec<String>>,
}

#[derive(Deserialize)]
pub(super) struct Service {
    #[serde(deserialize_with = "read_id")]
    pub id: u64,
    pub methods: Vec<Method>,
}

fn parse_id(id: &str) -> Result<u64> {
    u64::from_str_radix(id.trim_start_matches("0x"), 16).map_err(|_| invalid())
}

fn read_id<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<u64, D::Error> {
    parse_id(&String::deserialize(d)?).map_err(serde::de::Error::custom)
}

#[derive(Deserialize, Clone)]
pub(super) struct Method {
    pub id: String,
    pub kind: String,
    pub ordinal: u16,
    pub input: Option<String>,
    pub result: String,
    #[serde(default, deserialize_with = "read_id")]
    pub iface: u64,
}

#[derive(Deserialize)]
struct Layout {
    words: u16,
    pointers: u16,
    tag: Option<usize>,
    fields: Vec<Field>,
    mode: Option<String>,
}

#[derive(Deserialize)]
struct Field {
    name: String,
    key: String,
    #[serde(rename = "type")]
    ty: String,
    offset: usize,
    arm: Option<u16>,
    presence: Option<usize>,
    #[serde(default)]
    optional: bool,
    #[serde(default)]
    nullable: bool,
    #[serde(default)]
    extra: bool,
}

impl Layout {
    fn size(&self) -> StructSize {
        StructSize {
            data: self.words,
            pointers: self.pointers,
        }
    }
    fn selected(&self, src: StructReader<'_>) -> Result<&Field> {
        let tag = src.get_data_field::<u16>(self.tag.ok_or_else(invalid)?);
        self.fields
            .iter()
            .find(|f| f.arm == Some(tag))
            .ok_or_else(invalid)
    }
    fn select(&self, dst: &StructBuilder<'_>, name: &str) -> Result<&Field> {
        let f = self
            .fields
            .iter()
            .find(|f| f.name == name)
            .ok_or_else(invalid)?;
        dst.set_data_field(self.tag.ok_or_else(invalid)?, f.arm.ok_or_else(invalid)?);
        Ok(f)
    }
}

fn invalid() -> Error {
    Error::failed("Invalid typed Cap'n Proto value.".into())
}

impl Bindings {
    /// Use the application’s generated codec file and select the service for one target.
    pub fn parse(source: &str, target: &str) -> Result<Self> {
        let mut data: Descriptor =
            serde_json::from_str(source).map_err(|e| Error::failed(e.to_string()))?;
        data.codec.check_layouts()?;
        if let Some(service) = data.services.remove(target) {
            let handle = parse_id(
                data.handle
                    .as_deref()
                    .ok_or_else(|| Error::failed("Missing handle in RPC bindings.".into()))?,
            )?;
            let mut caps = HashMap::new();
            for m in &service.methods {
                if m.kind == "invoke" {
                    caps.insert(
                        m.id.clone(),
                        CapabilityBinding {
                            id: m.id.clone(),
                            input: m.input.clone(),
                            result: m.result.clone(),
                        },
                    );
                } else if m.kind == "call" {
                    caps.entry(m.id.clone())
                        .or_insert_with(|| CapabilityBinding {
                            id: m.id.clone(),
                            input: m.input.clone(),
                            result: m.result.clone(),
                        });
                }
            }
            return Ok(Self {
                target: target.into(),
                service: Arc::new(service),
                handle,
                caps: Arc::new(caps),
                codec: Arc::new(data.codec),
            });
        }
        if let Some(entries) = data.capabilities.remove(target) {
            let mut caps = HashMap::with_capacity(entries.len());
            for entry in entries {
                data.codec.layout(&entry.result)?;
                caps.insert(entry.id.clone(), entry);
            }
            return Ok(Self {
                target: target.into(),
                service: Arc::new(Service {
                    id: 0,
                    methods: Vec::new(),
                }),
                handle: 0,
                caps: Arc::new(caps),
                codec: Arc::new(data.codec),
            });
        }
        Err(Error::failed(format!("No generated service for {target}.")))
    }

    pub fn has_capability(&self, id: &str) -> bool {
        self.caps.contains_key(id)
    }

    pub(super) fn has_rpc(&self) -> bool {
        self.service.id != 0
    }

    fn input_layout(&self, cap: &CapabilityBinding) -> Result<Option<&Layout>> {
        let Some(ty) = cap.input.as_deref() else {
            return Ok(None);
        };
        if let Ok(layout) = self.codec.layout(ty) {
            return Ok(Some(layout));
        }
        self.codec.layout("AcidCatJsonValue").map(Some)
    }

    fn read_http_message(
        bytes: &[u8],
        limits: CapnpLimits,
    ) -> Result<capnp::message::Reader<capnp::serialize::OwnedSegments>> {
        if bytes.len() > limits.max_message_bytes {
            return Err(invalid());
        }
        let mut cursor = bytes;
        let reader = capnp::serialize::read_message(&mut cursor, limits.reader_options())?;
        if !cursor.is_empty() {
            return Err(invalid());
        }
        Ok(reader)
    }

    fn write_outcome_struct(
        &self,
        layout: &Layout,
        out: &mut StructBuilder<'_>,
        outcome: &Outcome,
    ) -> Result<bool> {
        match outcome {
            Outcome::CallFailure(cf) => {
                let f = layout.select(out, "callFailure")?;
                write_call_failure(
                    FromPointerBuilder::init_pointer(out.reborrow().get_pointer_field(f.offset), 0),
                    cf,
                );
                Ok(false)
            }
            Outcome::Value(value) | Outcome::Negative(value) | Outcome::Failure(value) => {
                let arm = if matches!(outcome, Outcome::Failure(_)) {
                    "failure"
                } else {
                    "value"
                };
                let f = layout.select(out, arm)?;
                self.codec.write_field(f, out, value)?;
                Ok(outcome.is_negative())
            }
        }
    }

    fn read_outcome_struct(
        &self,
        layout: &Layout,
        out: StructReader<'_>,
        negative: bool,
    ) -> Result<Outcome> {
        let f = layout.selected(out)?;
        Ok(match f.name.as_str() {
            "value" => Outcome::reported(self.codec.read_field(f, out)?, negative),
            "failure" => Outcome::Failure(self.codec.read_field(f, out)?),
            "callFailure" => Outcome::CallFailure(read_call_failure(
                proto::call_failure::Reader::get_from_pointer(
                    &out.get_pointer_field(f.offset),
                    None,
                )?,
            )),
            _ => return Err(invalid()),
        })
    }

    pub(crate) fn decode_http_input(
        &self,
        id: &str,
        bytes: &[u8],
        limits: CapnpLimits,
    ) -> std::result::Result<Value, CallFailure> {
        let cap = self
            .caps
            .get(id)
            .ok_or_else(|| CallFailure::new(Kind::UnknownCapability, "Unknown binding."))?;
        if bytes.is_empty() {
            return Ok(json!({}));
        }
        let decode = || -> Result<Value> {
            let reader = Self::read_http_message(bytes, limits)?;
            let root_struct = root(reader.get_root::<any_pointer::Reader>()?)?;
            match self.input_layout(cap)? {
                Some(layout) => self.codec.read_struct(layout, root_struct),
                None if root_struct.total_size().is_ok_and(|sz| sz.word_count == 0) => {
                    Ok(json!({}))
                }
                None => Err(invalid()),
            }
        };
        decode().map_err(|_| {
            CallFailure::new(
                Kind::InvalidInput,
                "The request body is not valid Cap'n Proto.",
            )
        })
    }

    pub(crate) fn encode_http_input(&self, id: &str, input: &Value) -> Result<Vec<u8>> {
        let cap = self.caps.get(id).ok_or_else(invalid)?;
        let mut message = capnp::message::Builder::new_default();
        let root_any = message.init_root::<any_pointer::Builder>();
        if let Some(layout) = self.input_layout(cap)? {
            let root_struct = root_any
                .init_as::<RawBuilder>()
                .0
                .init_struct(layout.size());
            self.codec.write_struct(layout, root_struct, input)?;
        } else {
            if !input.as_object().is_some_and(|o| o.is_empty()) {
                return Err(invalid());
            }
            init(root_any, 0, 0);
        }
        let mut out = Vec::new();
        capnp::serialize::write_message(&mut out, &message)?;
        Ok(out)
    }

    pub(crate) fn encode_http_outcome(
        &self,
        id: &str,
        outcome: &Outcome,
    ) -> Result<(Vec<u8>, bool)> {
        let cap = self.caps.get(id).ok_or_else(invalid)?;
        let layout = self.codec.layout(&cap.result)?;
        let mut message = capnp::message::Builder::new_default();
        let mut out = message
            .init_root::<any_pointer::Builder>()
            .init_as::<RawBuilder>()
            .0
            .init_struct(layout.size());
        let negative = self.write_outcome_struct(layout, &mut out, outcome)?;
        let mut buf = Vec::new();
        capnp::serialize::write_message(&mut buf, &message)?;
        Ok((buf, negative))
    }

    pub(crate) fn decode_http_outcome(
        &self,
        id: &str,
        bytes: &[u8],
        negative: bool,
        limits: CapnpLimits,
    ) -> Outcome {
        let decode = || -> Result<Outcome> {
            let cap = self.caps.get(id).ok_or_else(invalid)?;
            let layout = self.codec.layout(&cap.result)?;
            let reader = Self::read_http_message(bytes, limits)?;
            let out = root(reader.get_root::<any_pointer::Reader>()?)?;
            self.read_outcome_struct(layout, out, negative)
        };
        decode().unwrap_or_else(|_| {
            Outcome::CallFailure(CallFailure::new(
                Kind::Internal,
                "The server gave an invalid Cap'n Proto outcome.",
            ))
        })
    }

    pub(crate) fn encode_http_call_failure(failure: &CallFailure) -> Result<Vec<u8>> {
        let mut message = capnp::message::Builder::new_default();
        let dst = message.init_root::<proto::call_failure::Builder>();
        write_call_failure(dst, failure);
        let mut buf = Vec::new();
        capnp::serialize::write_message(&mut buf, &message)?;
        Ok(buf)
    }

    pub(crate) fn decode_http_call_failure(
        bytes: &[u8],
        limits: CapnpLimits,
    ) -> Result<CallFailure> {
        let reader = Self::read_http_message(bytes, limits)?;
        Ok(read_call_failure(
            reader.get_root::<proto::call_failure::Reader>()?,
        ))
    }

    pub(super) fn method(&self, id: &str, kind: &str) -> std::result::Result<&Method, CallFailure> {
        self.service
            .methods
            .iter()
            .find(|m| m.id == id && m.kind == kind)
            .ok_or_else(|| CallFailure::new(Kind::UnknownCapability, "Unknown method."))
    }

    pub(super) fn input(
        &self,
        m: &Method,
        params: StructReader<'_>,
    ) -> std::result::Result<Value, CallFailure> {
        match &m.input {
            Some(ty) => self
                .codec
                .read_pointer(ty, params.get_pointer_field(0))
                .map_err(|_| CallFailure::new(Kind::InvalidInput, "Malformed input.")),
            None => Ok(json!({})),
        }
    }

    pub(super) fn params<'a>(
        &self,
        m: &Method,
        dst: any_pointer::Builder<'a>,
        input: &Value,
    ) -> std::result::Result<StructBuilder<'a>, CallFailure> {
        let event = matches!(m.kind.as_str(), "event" | "batch");
        let mut p = init(
            dst,
            if event { 2 } else { 0 },
            u16::from(m.input.is_some()) + if event { 2 } else { 0 },
        );
        let invalid_input = || {
            CallFailure::new(
                Kind::InvalidInput,
                "Input does not match the generated method.",
            )
        };
        if let Some(ty) = &m.input {
            self.codec
                .write_pointer(ty, p.reborrow().get_pointer_field(0), input)
                .map_err(|_| invalid_input())?;
        } else if !input.as_object().is_some_and(|o| o.is_empty()) {
            return Err(invalid_input());
        }
        Ok(p)
    }

    pub(super) fn write_outcome(
        &self,
        m: &Method,
        dst: any_pointer::Builder<'_>,
        outcome: &Outcome,
    ) -> Result<()> {
        let layout = self.codec.layout(&m.result)?;
        let mut result = init(dst, u16::from(m.kind == "call" || m.kind == "invoke"), 1);
        let mut out = result
            .reborrow()
            .get_pointer_field(0)
            .init_struct(layout.size());
        match self.write_outcome_struct(layout, &mut out, outcome) {
            Ok(true) => result.set_bool_field(0, true),
            Ok(false) => {}
            Err(_) => {
                let invalid_outcome = Outcome::CallFailure(CallFailure::new(
                    Kind::Internal,
                    "Invalid typed outcome.",
                ));
                self.write_outcome_struct(layout, &mut out, &invalid_outcome)?;
            }
        }
        Ok(())
    }

    pub(super) fn outcome(&self, m: &Method, src: any_pointer::Reader<'_>) -> Result<Outcome> {
        let result = root(src)?;
        let out = result.get_pointer_field(0).get_struct(None)?;
        self.read_outcome_struct(self.codec.layout(&m.result)?, out, result.get_bool_field(0))
    }

    pub(super) fn write_occurrences(
        &self,
        m: &Method,
        dst: any_pointer::Builder<'_>,
        items: &[crate::Occurrence],
    ) -> Result<()> {
        let compact = self
            .codec
            .layout(&m.result)?
            .fields
            .iter()
            .any(|f| f.name == "timestampMs");
        let encode = |occ: &crate::Occurrence| {
            if !compact {
                let mut data = occ.to_json();
                data["truncated"] = occ.truncated.into();
                data["cursor"] = occ.cursor.as_deref().unwrap_or_default().into();
                return data;
            }
            let cursor = occ.cursor.as_deref().filter(|s| !s.is_empty());
            let same = cursor == Some(occ.event_id.as_str());
            let mut data = json!({
                "eventId": occ.event_id, "data": occ.data, "truncated": occ.truncated,
                "cursorIsEventId": same,
            });
            if let Some(ms) = timestamp::parse(&occ.timestamp) {
                data["timestampMs"] = ms.into();
            } else {
                data["timestamp"] = occ.timestamp.as_str().into();
            }
            if let Some(text) = cursor.filter(|_| !same) {
                data["cursor"] = text.into();
            }
            data
        };
        let p = init(dst, 0, 1).get_pointer_field(0);
        if let [item] = items {
            self.codec.write_pointer(&m.result, p, &encode(item))
        } else {
            self.codec.write_pointer(
                &format!("List({})", m.result),
                p,
                &Value::Array(items.iter().map(encode).collect()),
            )
        }
    }

    pub(super) fn occurrences(
        &self,
        m: &Method,
        src: any_pointer::Reader<'_>,
        batch: bool,
    ) -> Result<Vec<crate::Occurrence>> {
        let p = root(src)?.get_pointer_field(0);
        let values = if batch {
            self.codec.read_struct_list(&m.result, p, 1..=MAX_BATCH)?
        } else {
            vec![self.codec.read_pointer(&m.result, p)?]
        };
        values
            .into_iter()
            .map(|mut value| {
                value["name"] = m.id.as_str().into();
                if let Some(ms) = value["timestampMs"].as_i64() {
                    value["timestamp"] = timestamp::format(ms).ok_or_else(invalid)?.into();
                }
                if value["cursorIsEventId"] == true {
                    let id = value["eventId"]
                        .as_str()
                        .filter(|s| !s.is_empty())
                        .ok_or_else(invalid)?;
                    value["cursor"] = id.into();
                }
                let mut occ: crate::Occurrence =
                    serde_json::from_value(value).map_err(|_| invalid())?;
                if occ.timestamp.is_empty() {
                    return Err(invalid());
                }
                occ.cursor = occ.cursor.filter(|s| !s.is_empty());
                Ok(occ)
            })
            .collect()
    }
}

pub(super) struct RawReader<'a>(PointerReader<'a>);
impl<'a> FromPointerReader<'a> for RawReader<'a> {
    fn get_from_pointer(reader: &PointerReader<'a>, _: Option<&'a [capnp::Word]>) -> Result<Self> {
        Ok(Self(*reader))
    }
}
struct RawBuilder<'a>(PointerBuilder<'a>);
impl<'a> FromPointerBuilder<'a> for RawBuilder<'a> {
    fn init_pointer(builder: PointerBuilder<'a>, _: u32) -> Self {
        Self(builder)
    }
    fn get_from_pointer(builder: PointerBuilder<'a>, _: Option<&'a [capnp::Word]>) -> Result<Self> {
        Ok(Self(builder))
    }
}

pub(super) fn root(src: any_pointer::Reader<'_>) -> Result<StructReader<'_>> {
    src.get_as::<RawReader>()?.0.get_struct(None)
}
fn init(dst: any_pointer::Builder<'_>, data: u16, pointers: u16) -> StructBuilder<'_> {
    dst.init_as::<RawBuilder>()
        .0
        .init_struct(StructSize { data, pointers })
}

type Handler = dyn Fn(u16, Params<Owned>, Results<Owned>) -> Promise<(), Error>;
type Fallback = dyn Fn(u64, u16, Params<Owned>, Results<Owned>) -> DispatchCallResult;
pub(super) struct Endpoint {
    pub fallback: Option<Box<Fallback>>,
    pub id: u64,
    pub stream: bool,
    pub handler: Box<Handler>,
}

#[derive(Clone)]
pub(super) struct Dispatch(Rc<Endpoint>);
impl std::ops::Deref for Dispatch {
    type Target = Endpoint;
    fn deref(&self) -> &Endpoint {
        &self.0
    }
}
impl FromServer<Endpoint> for Client {
    type Dispatch = Dispatch;
    fn from_server(s: Rc<Endpoint>) -> Dispatch {
        Dispatch(s)
    }
}
impl Server for Dispatch {
    fn dispatch_call(
        self,
        iface: u64,
        method: u16,
        params: Params<Owned>,
        results: Results<Owned>,
    ) -> DispatchCallResult {
        if iface != self.id {
            if let Some(dispatch) = &self.fallback {
                return dispatch(iface, method, params, results);
            }
            return DispatchCallResult::new(
                Promise::err(Error::unimplemented("Unknown interface.".into())),
                false,
            );
        }
        DispatchCallResult::new(
            (self.handler)(method, params, results),
            self.stream && matches!(method, 0 | 2),
        )
    }
    fn as_ptr(&self) -> usize {
        Rc::as_ptr(&self.0) as usize
    }
}
