# Attachments

Binary data, for example an image or a FITS frame, is not part of a JSON input. The session keeps the data in an attachment store. The input refers to the data with a **handle**.

## Handles

A handle is a string of 1 to 128 characters. A client MUST NOT use its structure. A field that contains a handle has this schema:

```json
{ "type": "string", "minLength": 1, "maxLength": 128, "format": "acidcat-attachment" }
```

The `format` tells surfaces that the field needs an attachment, so they can bind a file flag, an upload route or a file picker. It does not change JSON Schema validation.

Each attachment has metadata:

| Member | Type | Meaning |
| --- | --- | --- |
| `name` | string | File name. Defaults to `"attachment"` when not given |
| `mediaType` | string | Media type. Defaults to `"application/octet-stream"` when not given |
| `size` | integer | Size in bytes, 0 or more |
| `etag` | string (optional) | Entity tag from the store, when available |
| `sha256` | string (optional) | SHA-256 digest of the bytes as 64 lowercase hexadecimal digits, when available |

## Ownership and lifetime

Each attachment has an **owner**:

- On a stateful surface (language surfaces, CLI, MCP through stdio, WebMCP), the owner is the session.
- On a stateless remote surface (HTTP, MCP through HTTP), the owner is the caller identity (**principal**) that the deployment gives to the request. When the deployment gives no caller identity, requests share one default owner.

Rules:

- A handle is valid only for its owner. A different session or a different principal MUST NOT read, open or release it: it behaves as an unknown handle.
- When a stateful session closes, it releases every unretained attachment that it registered.
- When a capability no longer needs an attachment, the provider releases it. If the provider keeps the attachment in its data, it marks the attachment as retained so closing the session does not release it.
- An attachment that a provider registers for an output is retained and belongs to the provider. The client does not release it: a client release of a provider-owned handle has no effect.
- A second release of a handle, or the release of an unknown handle, has no effect.
- A capability that accepts a handle has the failure `AttachmentUnavailable`. It returns this failure for a handle that is released, unknown, or owned by a different session or principal.

## Storage

A core streams attachment bytes between a surface and a pluggable **attachment store** without buffering full binary payloads in memory. A core provides:

- a built-in in-memory store for simple applications and tests;
- an adapter interface so a deployment can stream bytes directly to external storage, such as object storage, while keeping handle ownership, size limits and optional SHA-256 verification.

## Surfaces

A surface that supports attachments tells how a client registers and reads an attachment. A target that cannot register attachments can still use handles from outputs.

| Surface | Registration and reading |
| --- | --- |
| [HTTP](../surfaces/http.md#attachments) | `POST {base}/attachments`, `GET`/`HEAD {base}/attachments/{handle}`, `DELETE {base}/attachments/{handle}` |
| [Cap'n Proto](../surfaces/capnp.md#attachments) | `Session.registerAttachment` (`AttachmentWriter`), `Session.openAttachment` (`Attachment`), `Session.releaseAttachment` |
| [CLI](../surfaces/cli.md#attachments) | File path or `-` on flags whose schema has `format: "acidcat-attachment"` |
| [MCP](../surfaces/mcp.md#attachments) | Handle strings in `tools/call`, and `resources/read` for `attachment://<handle>` |
| [Programmatic](../surfaces/programmatic.md#attachments) | Session and call attachment operations backed by an attachment store |
