use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use acid_cat_core::{
    App, Application, Attachment, AttachmentError, AttachmentMeta, AttachmentPutInput,
    AttachmentStore, MemoryAttachmentStore, Outcome, Session, StorePutInput, bytes_stream, fail,
};
use bytes::Bytes;
use futures::FutureExt;
use futures::future::BoxFuture;
use futures::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;

#[derive(Deserialize)]
struct InspectInput {
    file: String,
    #[serde(default)]
    keep: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InspectOutput {
    name: String,
    media_type: String,
    size: u64,
    sha256: Option<String>,
}

#[derive(Serialize)]
#[serde(tag = "_tag")]
enum AttachmentFailure {
    AttachmentUnavailable {},
}

#[derive(Deserialize)]
struct ProduceInput {
    text: String,
    media_type: Option<String>,
}

#[derive(Serialize)]
struct ProduceOutput {
    file: String,
}

fn build_app() -> Arc<Application<()>> {
    let attachment_schema = json!({
        "type": "string",
        "minLength": 1,
        "maxLength": 128,
        "format": "acidcat-attachment"
    });
    let inspect = acid_cat_core::Capability::<()>::new("files.inspect", "Inspect an attachment.")
        .audience(["app", "api", "cli", "mcp"])
        .input_schema::<InspectInput>(json!({
            "type": "object",
            "properties": {
                "file": attachment_schema,
                "keep": { "type": "boolean" }
            },
            "required": ["file"],
            "additionalProperties": false
        }))
        .output_schema::<InspectOutput>(json!({
            "type": "object",
            "properties": {
                "name": { "type": "string" },
                "mediaType": { "type": "string" },
                "size": { "type": "integer", "minimum": 0 },
                "sha256": { "type": ["string", "null"] }
            },
            "required": ["name", "mediaType", "size"],
            "additionalProperties": false
        }))
        .failure_schemas::<AttachmentFailure, _>([(
            "AttachmentUnavailable",
            json!({
                "type": "object",
                "properties": { "_tag": { "const": "AttachmentUnavailable" } },
                "required": ["_tag"],
                "additionalProperties": false
            }),
        )])
        .run(|input, call| async move {
            let Some(attachment) = call.attachments().get(&input.file).await? else {
                return fail(AttachmentFailure::AttachmentUnavailable {});
            };
            let meta = attachment.meta.clone();
            let bytes = attachment.read_all().await?;
            if input.keep {
                call.attachments().keep(&input.file).await?;
            }
            Ok(InspectOutput {
                name: meta.name,
                media_type: meta.media_type,
                size: bytes.len() as u64,
                sha256: meta.sha256,
            })
        });

    let produce = acid_cat_core::Capability::<()>::new("files.produce", "Produce an attachment.")
        .audience(["app", "api", "cli", "mcp"])
        .input_schema::<ProduceInput>(json!({
            "type": "object",
            "properties": {
                "text": { "type": "string" },
                "mediaType": { "type": "string" }
            },
            "required": ["text"],
            "additionalProperties": false
        }))
        .output_schema::<ProduceOutput>(json!({
            "type": "object",
            "properties": {
                "file": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 128,
                    "format": "acidcat-attachment"
                }
            },
            "required": ["file"],
            "additionalProperties": false
        }))
        .run(|input, call| async move {
            let media_type = input.media_type.unwrap_or_else(|| "text/plain".to_owned());
            let meta = call
                .attachments()
                .put(
                    AttachmentPutInput::from_bytes(input.text.into_bytes())
                        .name("out.txt")
                        .media_type(media_type),
                )
                .await?;
            Ok(ProduceOutput { file: meta.handle })
        });

    App::new()
        .title("Files")
        .target("app", ["rust"])
        .target("api", ["http"])
        .target("cli", ["cli"])
        .target("mcp", ["mcp"])
        .capability(inspect)
        .capability(produce)
        .build()
        .expect("app builds")
}

struct StreamingAuditStore {
    chunks_seen: AtomicUsize,
    records: Mutex<HashMap<String, (String, AttachmentMeta, Bytes)>>,
}

impl StreamingAuditStore {
    fn new() -> Self {
        Self {
            chunks_seen: AtomicUsize::new(0),
            records: Mutex::new(HashMap::new()),
        }
    }
}

impl AttachmentStore for StreamingAuditStore {
    fn put<'a>(
        &'a self,
        input: StorePutInput,
    ) -> BoxFuture<'a, Result<AttachmentMeta, AttachmentError>> {
        async move {
            let mut body = input.body;
            let mut hasher = Sha256::new();
            let mut total = 0_u64;
            let mut collected = Vec::new();
            while let Some(chunk) = body.next().await {
                let chunk = chunk?;
                self.chunks_seen.fetch_add(1, Ordering::SeqCst);
                total += chunk.len() as u64;
                hasher.update(&chunk);
                collected.extend_from_slice(&chunk);
            }
            let digest = format!("{:x}", hasher.finalize());
            let handle = format!("custom-{}", self.chunks_seen.load(Ordering::SeqCst));
            let meta = AttachmentMeta {
                handle: handle.clone(),
                name: input.name,
                media_type: input.media_type,
                size: total,
                etag: Some(format!("\"{digest}\"")),
                sha256: Some(digest),
            };
            self.records
                .lock()
                .unwrap()
                .insert(handle, (input.owner, meta.clone(), Bytes::from(collected)));
            Ok(meta)
        }
        .boxed()
    }

    fn get<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
    ) -> BoxFuture<'a, Result<Option<Attachment>, AttachmentError>> {
        let found = self
            .records
            .lock()
            .unwrap()
            .get(handle)
            .filter(|(o, _, _)| o == owner)
            .map(|(_, m, b)| (m.clone(), b.clone()));
        async move {
            Ok(found.map(|(meta, bytes)| Attachment {
                meta,
                body: bytes_stream(bytes),
            }))
        }
        .boxed()
    }

    fn head<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
    ) -> BoxFuture<'a, Result<Option<AttachmentMeta>, AttachmentError>> {
        let found = self
            .records
            .lock()
            .unwrap()
            .get(handle)
            .filter(|(o, _, _)| o == owner)
            .map(|(_, m, _)| m.clone());
        async move { Ok(found) }.boxed()
    }

    fn keep<'a>(
        &'a self,
        _handle: &'a str,
        _owner: &'a str,
    ) -> BoxFuture<'a, Result<bool, AttachmentError>> {
        async { Ok(true) }.boxed()
    }

    fn delete<'a>(
        &'a self,
        handle: &'a str,
        owner: &'a str,
        _force: bool,
    ) -> BoxFuture<'a, Result<(), AttachmentError>> {
        let mut records = self.records.lock().unwrap();
        if records.get(handle).is_some_and(|(o, _, _)| o == owner) {
            records.remove(handle);
        }
        async { Ok(()) }.boxed()
    }
}

#[tokio::test]
async fn streaming_store_and_session_lifecycle() {
    let app = build_app();
    let custom = Arc::new(StreamingAuditStore::new());
    let session = Session::with_attachments(&app, "app", Arc::new(()), custom.clone(), None);

    let chunks = stream::iter(vec![
        Ok(Bytes::from_static(b"FITS-")),
        Ok(Bytes::from_static(b"HEADER-")),
        Ok(Bytes::from_static(b"DATA")),
    ])
    .boxed();
    let meta = session
        .attachments()
        .put(
            AttachmentPutInput::from_stream(chunks)
                .name("m31.fits")
                .media_type("application/fits"),
        )
        .await
        .unwrap();
    assert_eq!(custom.chunks_seen.load(Ordering::SeqCst), 3);
    assert_eq!(meta.size, 16);

    let other = Session::with_attachments(&app, "app", Arc::new(()), custom.clone(), None);
    let denied = other
        .invoke(
            "files.inspect",
            json!({ "file": meta.handle }),
            &CancellationToken::new(),
        )
        .await;
    assert_eq!(
        denied,
        Outcome::Failure(json!({ "_tag": "AttachmentUnavailable" }))
    );

    let store = Arc::new(MemoryAttachmentStore::new());
    let s1 = Session::with_attachments(&app, "app", Arc::new(()), store.clone(), None);
    let unkept = s1
        .attachments()
        .put(AttachmentPutInput::from_bytes(b"temp".as_slice()).name("temp.bin"))
        .await
        .unwrap();
    let kept = s1
        .attachments()
        .put(AttachmentPutInput::from_bytes(b"stay".as_slice()).name("stay.bin"))
        .await
        .unwrap();
    let Outcome::Value(inspected) = s1
        .invoke(
            "files.inspect",
            json!({ "file": kept.handle, "keep": true }),
            &CancellationToken::new(),
        )
        .await
    else {
        panic!("expected value");
    };
    assert_eq!(inspected["size"], json!(4));

    let Outcome::Value(produced) = s1
        .invoke(
            "files.produce",
            json!({ "text": "output-data" }),
            &CancellationToken::new(),
        )
        .await
    else {
        panic!("expected produced");
    };
    let out_handle = produced["file"].as_str().unwrap().to_owned();
    s1.attachments().release(&out_handle).await.unwrap();
    assert!(s1.attachments().head(&out_handle).await.unwrap().is_some());

    s1.close();
    assert!(
        s1.attachments()
            .head(&unkept.handle)
            .await
            .unwrap()
            .is_none()
    );
    assert!(s1.attachments().head(&kept.handle).await.unwrap().is_some());
    assert!(s1.attachments().head(&out_handle).await.unwrap().is_some());
}
