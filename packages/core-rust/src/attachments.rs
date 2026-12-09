use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard};

fn lock_unpoison<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

use bytes::{Bytes, BytesMut};
use futures::FutureExt;
use futures::future::BoxFuture;
use futures::stream::{self, BoxStream, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

pub const ATTACHMENT_FAILURE_TAG: &str = crate::facts_generated::ATTACHMENT_FAILURE_TAG;
use crate::facts_generated::{
    ATTACHMENT_DEFAULT_MEDIA_TYPE, ATTACHMENT_DEFAULT_NAME, ATTACHMENT_FORMAT,
    ATTACHMENT_HANDLE_MAX_LENGTH, ATTACHMENT_HANDLE_MIN_LENGTH, MCP_ATTACHMENT_SCHEME,
};

pub type AttachmentStream = BoxStream<'static, Result<Bytes, AttachmentError>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AttachmentErrorKind {
    TooLarge,
    Sha256Mismatch,
    StoreError,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AttachmentError {
    pub kind: AttachmentErrorKind,
    pub message: String,
}

impl AttachmentError {
    fn new(kind: AttachmentErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
        }
    }

    pub fn too_large(message: impl Into<String>) -> Self {
        Self::new(AttachmentErrorKind::TooLarge, message)
    }

    pub fn sha256_mismatch(message: impl Into<String>) -> Self {
        Self::new(AttachmentErrorKind::Sha256Mismatch, message)
    }

    pub fn store_error(message: impl Into<String>) -> Self {
        Self::new(AttachmentErrorKind::StoreError, message)
    }
}

impl fmt::Display for AttachmentError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AttachmentError {}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentMeta {
    pub handle: String,
    pub name: String,
    pub media_type: String,
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub etag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
}

pub struct Attachment {
    pub meta: AttachmentMeta,
    pub body: AttachmentStream,
}

impl Attachment {
    pub async fn read_all(self) -> Result<Bytes, AttachmentError> {
        read_all_bytes(self.body).await
    }
}

pub struct AttachmentPutInput {
    pub name: Option<String>,
    pub media_type: Option<String>,
    pub body: AttachmentStream,
    pub size: Option<u64>,
    pub max_bytes: Option<u64>,
    pub expected_sha256: Option<String>,
}

impl AttachmentPutInput {
    pub fn from_bytes(bytes: impl Into<Bytes>) -> Self {
        let bytes = bytes.into();
        let size = bytes.len() as u64;
        Self::from_stream(bytes_stream(bytes)).size(size)
    }

    pub fn from_stream(body: AttachmentStream) -> Self {
        Self {
            name: None,
            media_type: None,
            body,
            size: None,
            max_bytes: None,
            expected_sha256: None,
        }
    }

    pub fn name(mut self, name: impl Into<String>) -> Self {
        self.name = Some(name.into());
        self
    }

    pub fn media_type(mut self, media_type: impl Into<String>) -> Self {
        self.media_type = Some(media_type.into());
        self
    }

    pub fn size(mut self, size: u64) -> Self {
        self.size = Some(size);
        self
    }

    pub fn max_bytes(mut self, max_bytes: u64) -> Self {
        self.max_bytes = Some(max_bytes);
        self
    }

    pub fn expected_sha256(mut self, sha256: impl Into<String>) -> Self {
        self.expected_sha256 = Some(sha256.into());
        self
    }
}

pub struct StorePutInput {
    pub owner: String,
    pub retained: bool,
    pub name: String,
    pub media_type: String,
    pub body: AttachmentStream,
    pub size: Option<u64>,
    pub max_bytes: Option<u64>,
    pub expected_sha256: Option<String>,
}

pub trait AttachmentStore: Send + Sync {
    fn put<'a>(
        &'a self,
        input: StorePutInput,
    ) -> BoxFuture<'a, Result<AttachmentMeta, AttachmentError>>;

    fn get<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
    ) -> BoxFuture<'a, Result<Option<Attachment>, AttachmentError>>;

    fn head<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
    ) -> BoxFuture<'a, Result<Option<AttachmentMeta>, AttachmentError>>;

    fn keep<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
    ) -> BoxFuture<'a, Result<bool, AttachmentError>>;

    fn delete<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
        force: bool,
    ) -> BoxFuture<'a, Result<(), AttachmentError>>;

    fn delete_now(&self, _handle: &str, _owner: &str, _force: bool) -> bool {
        false
    }
}

pub fn bytes_stream(bytes: impl Into<Bytes>) -> AttachmentStream {
    let bytes = bytes.into();
    if bytes.is_empty() {
        stream::empty().boxed()
    } else {
        stream::once(async move { Ok(bytes) }).boxed()
    }
}

pub async fn read_all_bytes(mut body: AttachmentStream) -> Result<Bytes, AttachmentError> {
    let mut out = BytesMut::new();
    while let Some(chunk) = body.next().await {
        out.extend_from_slice(&chunk?);
    }
    Ok(out.freeze())
}

struct MemoryRecord {
    owner: String,
    retained: bool,
    meta: AttachmentMeta,
    bytes: Bytes,
}

#[derive(Default)]
pub struct MemoryAttachmentStore {
    records: Mutex<HashMap<String, MemoryRecord>>,
}

impl MemoryAttachmentStore {
    pub fn new() -> Self {
        Self::default()
    }
}

impl AttachmentStore for MemoryAttachmentStore {
    fn put<'a>(
        &'a self,
        input: StorePutInput,
    ) -> BoxFuture<'a, Result<AttachmentMeta, AttachmentError>> {
        async move {
            if let Some(max) = input.max_bytes
                && let Some(size) = input.size
                && size > max
            {
                return Err(AttachmentError::too_large(format!(
                    "Attachment exceeds maximum size of {max} bytes."
                )));
            }
            let expected = match input.expected_sha256 {
                Some(raw) if !raw.trim().is_empty() => {
                    let trimmed = raw.trim();
                    if !is_sha256_hex(trimmed) {
                        return Err(AttachmentError::sha256_mismatch(
                            "Expected SHA-256 must be 64 hexadecimal digits.",
                        ));
                    }
                    Some(trimmed.to_ascii_lowercase())
                }
                _ => None,
            };
            let mut hasher = Sha256::new();
            let mut buffer = BytesMut::new();
            let mut total: u64 = 0;
            let mut body = input.body;
            while let Some(chunk) = body.next().await {
                let chunk = chunk?;
                total = total.saturating_add(chunk.len() as u64);
                if let Some(max) = input.max_bytes
                    && total > max
                {
                    return Err(AttachmentError::too_large(format!(
                        "Attachment exceeds maximum size of {max} bytes."
                    )));
                }
                hasher.update(&chunk);
                buffer.extend_from_slice(&chunk);
            }
            let sha256 = hex_lower(&hasher.finalize());
            if let Some(expected) = expected
                && sha256 != expected
            {
                return Err(AttachmentError::sha256_mismatch(
                    "Attachment SHA-256 digest does not match X-Attachment-SHA256.",
                ));
            }
            let handle = uuid::Uuid::new_v4().to_string();
            let meta = AttachmentMeta {
                handle: handle.clone(),
                name: sanitize_attachment_name(Some(&input.name)),
                media_type: normalize_attachment_media_type(Some(&input.media_type)),
                size: total,
                etag: Some(format!("\"{sha256}\"")),
                sha256: Some(sha256),
            };
            let record = MemoryRecord {
                owner: input.owner,
                retained: input.retained,
                meta: meta.clone(),
                bytes: buffer.freeze(),
            };
            lock_unpoison(&self.records).insert(handle, record);
            Ok(meta)
        }
        .boxed()
    }

    fn get<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
    ) -> BoxFuture<'a, Result<Option<Attachment>, AttachmentError>> {
        let found = lock_unpoison(&self.records)
            .get(handle)
            .filter(|r| r.owner == owner)
            .map(|r| Attachment {
                meta: r.meta.clone(),
                body: bytes_stream(r.bytes.clone()),
            });
        async move { Ok(found) }.boxed()
    }

    fn head<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
    ) -> BoxFuture<'a, Result<Option<AttachmentMeta>, AttachmentError>> {
        let found = lock_unpoison(&self.records)
            .get(handle)
            .filter(|r| r.owner == owner)
            .map(|r| r.meta.clone());
        async move { Ok(found) }.boxed()
    }

    fn keep<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
    ) -> BoxFuture<'a, Result<bool, AttachmentError>> {
        let kept = lock_unpoison(&self.records)
            .get_mut(handle)
            .filter(|r| r.owner == owner)
            .map(|r| {
                r.retained = true;
            })
            .is_some();
        async move { Ok(kept) }.boxed()
    }

    fn delete<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
        force: bool,
    ) -> BoxFuture<'a, Result<(), AttachmentError>> {
        self.delete_now(handle, owner, force);
        async { Ok(()) }.boxed()
    }

    fn delete_now(&self, handle: &str, owner: &str, force: bool) -> bool {
        let mut records = lock_unpoison(&self.records);
        if records
            .get(handle)
            .is_some_and(|r| r.owner == owner && (force || !r.retained))
        {
            records.remove(handle);
        }
        true
    }
}

struct RegistryInner {
    store: Arc<dyn AttachmentStore>,
    owner: String,
    release_on_close: bool,
    unretained: Mutex<HashSet<String>>,
}

#[derive(Clone)]
pub(crate) struct AttachmentRegistry {
    inner: Arc<RegistryInner>,
}

impl AttachmentRegistry {
    pub(crate) fn new(
        store: Arc<dyn AttachmentStore>,
        owner: String,
        release_on_close: bool,
    ) -> Self {
        Self {
            inner: Arc::new(RegistryInner {
                store,
                owner,
                release_on_close,
                unretained: Mutex::new(HashSet::new()),
            }),
        }
    }

    pub(crate) fn store(&self) -> &Arc<dyn AttachmentStore> {
        &self.inner.store
    }

    pub(crate) fn owner(&self) -> &str {
        &self.inner.owner
    }

    pub(crate) fn session_view(&self) -> SessionAttachments {
        SessionAttachments {
            registry: self.clone(),
        }
    }

    pub(crate) fn call_view(&self) -> CallAttachments {
        CallAttachments {
            registry: self.clone(),
        }
    }

    pub(crate) fn drain_unretained(&self) -> Vec<String> {
        if !self.inner.release_on_close {
            return Vec::new();
        }
        lock_unpoison(&self.inner.unretained).drain().collect()
    }

    pub(crate) fn close_sync(&self) {
        let remaining: Vec<String> = self
            .drain_unretained()
            .into_iter()
            .filter(|h| !self.inner.store.delete_now(h, &self.inner.owner, false))
            .collect();
        if remaining.is_empty() {
            return;
        }
        #[cfg(feature = "native")]
        if let Ok(rt) = tokio::runtime::Handle::try_current() {
            let store = self.inner.store.clone();
            let owner = self.inner.owner.clone();
            rt.spawn(async move {
                for handle in remaining {
                    let _ = store.delete(&handle, &owner, false).await;
                }
            });
        }
    }

    pub(crate) async fn close_async(&self) {
        for handle in self.drain_unretained() {
            let _ = self
                .inner
                .store
                .delete(&handle, &self.inner.owner, false)
                .await;
        }
    }

    async fn put_with_retention(
        &self,
        input: AttachmentPutInput,
        retained: bool,
    ) -> Result<AttachmentMeta, AttachmentError> {
        let meta = self
            .inner
            .store
            .put(StorePutInput {
                owner: self.inner.owner.clone(),
                retained,
                name: sanitize_attachment_name(input.name.as_deref()),
                media_type: normalize_attachment_media_type(input.media_type.as_deref()),
                body: input.body,
                size: input.size,
                max_bytes: input.max_bytes,
                expected_sha256: input.expected_sha256,
            })
            .await?;
        if !retained && self.inner.release_on_close {
            lock_unpoison(&self.inner.unretained).insert(meta.handle.clone());
        }
        Ok(meta)
    }

    async fn get(&self, handle: &str) -> Result<Option<Attachment>, AttachmentError> {
        if !is_attachment_handle(handle) {
            return Ok(None);
        }
        self.inner.store.get(handle, &self.inner.owner).await
    }

    async fn head(&self, handle: &str) -> Result<Option<AttachmentMeta>, AttachmentError> {
        if !is_attachment_handle(handle) {
            return Ok(None);
        }
        self.inner.store.head(handle, &self.inner.owner).await
    }

    async fn keep(&self, handle: &str) -> Result<bool, AttachmentError> {
        if !is_attachment_handle(handle) {
            return Ok(false);
        }
        let kept = self.inner.store.keep(handle, &self.inner.owner).await?;
        if kept {
            lock_unpoison(&self.inner.unretained).remove(handle);
        }
        Ok(kept)
    }

    async fn release(&self, handle: &str, force: bool) -> Result<(), AttachmentError> {
        if !is_attachment_handle(handle) {
            return Ok(());
        }
        self.inner
            .store
            .delete(handle, &self.inner.owner, force)
            .await?;
        lock_unpoison(&self.inner.unretained).remove(handle);
        Ok(())
    }
}

#[derive(Clone)]
pub struct SessionAttachments {
    registry: AttachmentRegistry,
}

impl SessionAttachments {
    pub async fn put(&self, input: AttachmentPutInput) -> Result<AttachmentMeta, AttachmentError> {
        self.registry.put_with_retention(input, false).await
    }

    pub async fn get(&self, handle: &str) -> Result<Option<Attachment>, AttachmentError> {
        self.registry.get(handle).await
    }

    pub async fn head(&self, handle: &str) -> Result<Option<AttachmentMeta>, AttachmentError> {
        self.registry.head(handle).await
    }

    pub async fn release(&self, handle: &str) -> Result<(), AttachmentError> {
        self.registry.release(handle, false).await
    }
}

#[derive(Clone)]
pub struct CallAttachments {
    registry: AttachmentRegistry,
}

impl CallAttachments {
    pub async fn put(&self, input: AttachmentPutInput) -> Result<AttachmentMeta, AttachmentError> {
        self.registry.put_with_retention(input, true).await
    }

    pub async fn get(&self, handle: &str) -> Result<Option<Attachment>, AttachmentError> {
        self.registry.get(handle).await
    }

    pub async fn head(&self, handle: &str) -> Result<Option<AttachmentMeta>, AttachmentError> {
        self.registry.head(handle).await
    }

    pub async fn keep(&self, handle: &str) -> Result<bool, AttachmentError> {
        self.registry.keep(handle).await
    }

    pub async fn release(&self, handle: &str) -> Result<(), AttachmentError> {
        self.registry.release(handle, true).await
    }
}

pub fn is_attachment_handle(handle: &str) -> bool {
    let len = handle.chars().count();
    (ATTACHMENT_HANDLE_MIN_LENGTH..=ATTACHMENT_HANDLE_MAX_LENGTH).contains(&len)
}

pub fn is_attachment_schema(schema: &Value) -> bool {
    schema.get("type").and_then(Value::as_str) == Some("string")
        && schema.get("format").and_then(Value::as_str) == Some(ATTACHMENT_FORMAT)
}

pub fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub fn sanitize_attachment_name(raw: Option<&str>) -> String {
    let Some(raw) = raw else {
        return ATTACHMENT_DEFAULT_NAME.to_owned();
    };
    let mut cleaned = String::with_capacity(raw.len());
    for ch in raw.chars() {
        let code = ch as u32;
        if code <= 0x1f || code == 0x7f || matches!(ch, '/' | '\\' | '"' | '\'') {
            cleaned.push('_');
        } else {
            cleaned.push(ch);
        }
    }
    let trimmed = cleaned.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        ATTACHMENT_DEFAULT_NAME.to_owned()
    } else {
        trimmed.to_owned()
    }
}

pub fn normalize_attachment_media_type(raw: Option<&str>) -> String {
    let Some(raw) = raw else {
        return ATTACHMENT_DEFAULT_MEDIA_TYPE.to_owned();
    };
    let base = raw.split(';').next().unwrap_or_default().trim();
    if base.is_empty() {
        ATTACHMENT_DEFAULT_MEDIA_TYPE.to_owned()
    } else {
        base.to_ascii_lowercase()
    }
}

pub fn parse_content_disposition_filename(header: Option<&str>) -> Option<String> {
    let header = header?;
    for part in header.split(';').skip(1) {
        let trimmed = part.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("filename*=") {
            let value = trimmed[10..].trim().trim_matches('"');
            let encoded = value.split_once("''").map_or(value, |(_, rest)| rest);
            if let Some(decoded) = percent_decode(encoded)
                && !decoded.is_empty()
            {
                return Some(decoded);
            }
        }
        if lower.starts_with("filename=") {
            let value = trimmed[9..].trim().trim_matches('"');
            if !value.is_empty() {
                return Some(value.to_owned());
            }
        }
    }
    None
}

pub fn attachment_content_disposition(name: &str) -> String {
    let safe = sanitize_attachment_name(Some(name));
    format!("attachment; filename=\"{safe}\"")
}

pub fn parse_attachment_uri(uri: &str) -> Option<&str> {
    let prefix = format!("{MCP_ATTACHMENT_SCHEME}://");
    let handle = uri.strip_prefix(&prefix)?;
    if handle.contains('/') || !is_attachment_handle(handle) {
        return None;
    }
    Some(handle)
}

#[cfg(feature = "native")]
pub fn is_text_attachment_media_type(media_type: &str) -> bool {
    let base = normalize_attachment_media_type(Some(media_type));
    base.starts_with("text/") || base == "application/json" || base.ends_with("+json")
}

#[cfg(feature = "native")]
pub(crate) fn media_type_for_extension(name: &str) -> &'static str {
    let ext = name
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase());
    match ext.as_deref() {
        Some("txt" | "log") => "text/plain",
        Some("md") => "text/markdown",
        Some("json") => "application/json",
        Some("csv") => "text/csv",
        Some("xml") => "application/xml",
        Some("html" | "htm") => "text/html",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("svg") => "image/svg+xml",
        Some("pdf") => "application/pdf",
        Some("fits" | "fit" | "fts") => "application/fits",
        Some("gz") => "application/gzip",
        Some("zip") => "application/zip",
        _ => ATTACHMENT_DEFAULT_MEDIA_TYPE,
    }
}

pub(crate) fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = std::str::from_utf8(bytes.get(index + 1..index + 3)?).ok()?;
            decoded.push(u8::from_str_radix(hex, 16).ok()?);
            index += 3;
        } else {
            decoded.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(decoded).ok()
}

pub(crate) fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        out.push(HEX[(byte >> 4) as usize] as char);
        out.push(HEX[(byte & 0x0f) as usize] as char);
    }
    out
}
