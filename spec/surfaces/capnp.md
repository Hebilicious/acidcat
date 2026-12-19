# Cap'n Proto surface

A protocol surface that serves the catalog of a target through Cap'n Proto Level 1 two-party RPC. Any Cap'n Proto RPC client can use it. It follows the rules for [remote surfaces](README.md#remote-surfaces).

## Two-tier model

The Cap'n Proto surface has two layers, and neither layer reads the catalog file at run time:

- **Layer 1 (generic protocol).** [`schemas/acidcat.capnp`](../../schemas/acidcat.capnp) defines a fixed Cap'n Proto RPC protocol that works for every catalog. Inputs, outputs, failures, states and event payloads travel as UTF-8 JSON bytes in `Data` fields inside Cap'n Proto messages.
- **Layer 2 (typed schema codegen).** A build-time generator (`acid-cat generate --capnp`) writes a catalog-specific `.capnp` schema and a deterministic ordinal lockfile (`*.capnp.lock.json`) from the catalog. Layer 2 schemas can embed shared protocol types or import [`schemas/acidcat.capnp`](../../schemas/acidcat.capnp) for `CallFailure`, `CallFailureKind`, `Availability`, `SubscriptionEnd`, `SubscriptionHandle`, `Attachment`, `AttachmentMeta`, `AttachmentWriter`, `JsonValue` and `JsonEntry`. Pass `--messages-only` to omit RPC `interface` blocks (`AcidCatSubscriptionHandle`, `AcidCatSubscribeResult`, per-capability call handles, per-event sinks and target service interfaces) and emit only pure data structs, unions and enums while preserving the same type IDs and `@N` ordinals from a shared lockfile.

Every implementation of the `capnp` surface MUST implement Layer 1. An application MAY also generate and serve Layer 2 typed bindings at build time.

### Generated service

A server with bindings for a target accepts the generated interface on the same capability as `Session`. This capability comes from `Gate.authenticate` or the direct bootstrap. The interface id selects the protocol. Both interfaces share one identity, scope cache and lifetime. A refused authentication gives neither interface.

Each method identifies one capability, state read or event of the target. A call with a handle returns a capability with `wait` and `cancel`. An event method accepts a typed sink. The rules for validation, cancellation and slow clients apply to both layers. Typed methods carry the declared values in Cap'n Proto fields. A failure union arm identifies the failure tag.

A generated service can add two methods without changing existing ordinals.

- `invoke` takes the same input as the call and returns the same outcome as `wait` in one RPC. Use it when the caller does not need graceful cancellation. A hard drop cancels the operation. A caller that needs the final outcome after cancellation uses the call handle.
- `batch` takes the same subscription parameters as the event method. It permits the server to send either `occurrence @0` or `occurrences @2 (items :List(…)) -> stream` on the typed sink. The server takes up to 128 queued occurrences without waiting for more. A server MAY set a lower limit from 1 to 127. The default is 128. The server MUST also keep each delivery within the message limit. The client MUST accept lists of 1 to 128 occurrences and reject empty lists and lists with more than 128 occurrences. It preserves order, cursors and truncation flags. The ring limit counts occurrences. The server sends `end @1` after the last delivery. The original event method delivers one occurrence at a time.

On successful authentication, Gate MAY return `cancellableInvokes`, a list of capability ids for this session. Each id MUST have a generated `invoke` method in the target. The server MUST omit forwarded capabilities and capabilities with `finishAfterCancel`. The list does not grant access. The server checks access and validates each call as usual.

For a listed id, a client with a deadline or cancellation signal MAY use `invoke`. To cancel a pending `invoke`, it sends RPC `Finish` and reports `cancelled`. The server cancels the work. For other ids the client uses a call handle, sends `cancel` and waits for the final outcome. This includes calls before the authentication reply, direct sessions and peers that omit the list. A caller that explicitly requests a handle always gets one.

The client selects these methods only if the bindings declare them. A generator can write codec bindings with the schema. The bindings map catalog ids to interface ids and method ordinals, and catalog properties to field offsets. Use the bindings for the same schema and target on both peers. Use Layer 1 for the Gate, listings, capability watches and attachment transfers.

## Names

- In Layer 1, each capability id and event id is unchanged in `id` fields, for example `"aircon.power.set"`.
- In Layer 2, a generator derives deterministic Cap'n Proto struct, enum and interface names from catalog ids and `$defs` type names. The ordinal lockfile (`*.capnp.lock.json`) pins file IDs, type IDs and field ordinals (`@0`, `@1`, …) across builds so reordering properties does not change wire layout. Incompatible field type changes fail generation.

## Bootstrap and sessions

Each Gate session has its own [scope cache](../invocation.md#access-checks), including an anonymous session. Direct sessions follow the same rules. Generic and typed calls and subscriptions use the session context. Closing the session discards its decisions.

Each Cap'n Proto RPC connection opens at most one AcidCat [session](../invocation.md#sessions) for one target. A Layer 1 server exposes one of two bootstrap capabilities.

- **`Gate` (token or metadata authentication).** The bootstrap capability is `Gate`. The client calls `Gate.authenticate(bearerToken, metadata)` to obtain a `Session` capability. Because `session` is a top-level capability field in the return struct, the client MAY pipeline `Session` calls onto the promised `session` in the same round trip.
  - When the deployment accepts the caller, the server opens one session, sets `refused` to `false`, and returns the `Session` capability.
  - When the deployment refuses the caller, the server opens no session, sets `refused` to `true`, sets `refusal` to `{ status, message }` (with no internal data in `message`), and leaves `session` null. Any pipelined call on the null capability fails without running any capability or starting any subscription.
  - On a target with both public and protected capabilities, `Gate.authenticate` with an empty `bearerToken` opens an anonymous session. Public capabilities and listing stay accessible, and protected capabilities return `unauthenticated`, `forbidden` or `rate-limited`.
  - When the deployment sets an authentication timeout (5000 ms by default; 0 disables the timeout) and the client does not call `Gate.authenticate` within that time, the server closes the connection.
- **Direct `Session` (mTLS or Unix domain socket).** When transport peer identity authenticates the connection (such as mutual TLS client certificates or Unix domain socket peer credentials) or the deployment requires no authentication, the bootstrap capability MAY be `Session` directly. The server opens the session when the connection is accepted.

When a client calls `Session.close()`, drops the `Session` capability, or closes the connection, the server closes the session.

## Listing

- **`Session.listCapabilities()`** returns `List(CapabilityInfo)` for every capability in the catalog of the target, and no capability outside the target. Each `CapabilityInfo` gives:
  - `id`: the capability id;
  - `availability`: `{ available: true }` or `{ available: false, reason }`;
  - `hasState`: `true` if the capability declares `state`;
  - `hasReadOnly` / `readOnly`, `hasDestructive` / `destructive`, `hasIdempotent` / `idempotent`: the capability hints when declared in the catalog.
- **`Session.listEvents()`** returns `List(EventInfo)` for every event in the catalog of the target, and no event outside the target. Each `EventInfo` gives `id`.

## Input

- In Layer 1, the client passes `input :Data` as UTF-8 JSON bytes representing a JSON object. An empty `Data` value represents `{}`.
- If `input` is not empty and is not valid UTF-8 or valid JSON, or does not agree with the input schema, the call or subscription fails with `invalid-input`.
- The server MUST run full JSON Schema 2020-12 validation (including constraints such as `minimum`, `maximum`, `pattern`, `multipleOf`, `required`, and the rule that `2.0` is an integer while IEEE 754 `NaN` and `Infinity` are not valid numbers) before invoking the handler. This rule applies to both Layer 1 and Layer 2.

## Outcomes

Each invocation returns an `Outcome` union:

| Arm | Meaning | Value |
| --- | --- | --- |
| `value` | The capability returned a value | UTF-8 JSON bytes of the output value (`null` when the capability has no output schema) |
| `failure` | The capability returned a declared failure | UTF-8 JSON bytes of the failure object (with `_tag`) |
| `callFailure` | The call did not produce a result | A `CallFailure` struct |

A declared failure MUST use the `failure` arm and MUST NOT use `callFailure` or a Cap'n Proto RPC exception.

`CallFailure` carries:

- `kind :CallFailureKind`: all eight [call failure kinds](../invocation.md#call-failures) in specification precedence order:
  - `0` = `cancelled`
  - `1` = `unknownCapability` (`unknown-capability`)
  - `2` = `unavailable`
  - `3` = `invalidInput` (`invalid-input`)
  - `4` = `unauthenticated`
  - `5` = `forbidden`
  - `6` = `rateLimited` (`rate-limited`)
  - `7` = `internal`
- `message :Text`: human-readable message (with no internal data for `internal`).
- `hasRetryAfterSeconds :Bool` and `retryAfterSeconds :UInt64`: when `kind` is `rateLimited` or `unavailable` and the failure carries `retryAfterSeconds`, `hasRetryAfterSeconds` is `true` and `retryAfterSeconds` holds that non-negative integer. For all other kinds, `hasRetryAfterSeconds` MUST be `false`.

## Invocation and cancellation

The client invokes a capability with `Session.startCall(id, input)`, which returns an `ActiveCall` capability. Because `call` is a top-level capability field, the client pipelines `call.wait()` onto the promised `ActiveCall` in one round trip.

- **`ActiveCall.wait()`** resolves once with the `Outcome` of the call. The result of `wait()` also has a `negative` bit on both layers. Set it only for a value with a [negative verdict](../invocation.md#verdicts). Calling `wait()` again returns the same outcome and verdict.
- **Immediate call failures.** If `id` is unknown, the input is invalid, the capability is unavailable, the caller is not authorized, or the session is closing, `startCall` still returns an `ActiveCall` whose `wait()` resolves to `Outcome.callFailure` with the corresponding `CallFailure`.
- **Graceful cancellation (`ActiveCall.cancel()`).** Calling `ActiveCall.cancel()` signals server-side cancellation for only that call without sending a Cap'n Proto RPC `Finish` on `wait()`.
  - If the capability allows finishing after cancellation (`finishAfterCancel: true`) or has already finished, the handler finishes cleanly and `wait()` resolves with the handler's final `value`, `failure` or `callFailure`.
  - If the capability does not finish after cancellation (`finishAfterCancel: false`), `wait()` resolves with `Outcome.callFailure` of kind `cancelled`.
- **Hard client drop.** If the client sends a Cap'n Proto RPC `Finish` on `wait()`, releases `ActiveCall` before completion, or drops the connection, the server cancels the handler cleanly and releases resources. No other call or subscription on the session stops.

## Events

### Subscribing

The client subscribes with:

```capnp
Session.subscribe(id, input, cursor, hasMaxAgeMs, maxAgeMs, sink) -> (result :SubscribeResult)
```

- `id` is the event id unchanged.
- `input` follows the rules of [Input](#input).
- When `cursor` is non-empty, it gives the resume cursor. An unset or empty `cursor` starts without a cursor.
- When `hasMaxAgeMs` is `true`, `maxAgeMs` MUST be `0` or more; a negative value fails with `invalid-input`. When `hasMaxAgeMs` is `false`, `maxAgeMs` is ignored.
- `sink` is an `EventSink` capability hosted by the client.

`SubscribeResult` is a union:

- **`handle :SubscriptionHandle`:** the subscription started.
- **`callFailure :CallFailure`:** the subscription failed before the first occurrence. The server MUST NOT call `sink`.

### Occurrences and slow clients

In Layer 1, the server delivers each occurrence with `EventSink.occurrence(occurrence) -> stream`. Each `Occurrence` carries:

- `eventId :Text`
- `name :Text` (the event id)
- `timestamp :Text` (RFC 3339 UTC)
- `data :Data` (UTF-8 JSON object bytes matching the event's payload schema)
- `cursor :Text` (absent or empty when the occurrence carries no cursor)
- `truncated :Bool`

Cap'n Proto `-> stream` applies wire flow control between the server drainer and the client sink. To keep slow clients from stalling event producers ([Slow clients](../events.md#slow-clients)), the server MUST place a bounded ring buffer (`BufferLimit`, 256 occurrences by default) between the provider and the `EventSink.occurrence` stream drainer. When the ring buffer is full, the server MUST drop the oldest unread occurrence and set `truncated = true` on the next occurrence it delivers.

### Typed occurrences

In Layer 2, a single occurrence and each item of a batch use the same generated struct. The struct carries `eventId :Text`, the typed `data` and `truncated :Bool`. The receiver MUST use the event id of the subscribed method for `name`. The generator omits `name` and reserves its ordinal if the lockfile has one. With earlier bindings that declare `name`, the sender writes the event id, the timestamp text and the cursor text.

The other fields preserve the exact timestamp and cursor.

- For a valid Gregorian date in the exact 24-byte ASCII form `YYYY-MM-DDTHH:MM:SS.sssZ`, the sender MUST set `hasTimestampMs :Bool` and write the signed number of milliseconds since `1970-01-01T00:00:00.000Z` in `timestampMs :Int64`. It MUST leave the `timestamp :Text` pointer null. Years run from 0000 through 9999, hours from 00 through 23, minutes and seconds from 00 through 59 and milliseconds from 000 through 999.
- For every other form, the sender MUST clear `hasTimestampMs`, set `timestampMs` to zero and write the original text in `timestamp`. For example, `2026-11-10T09:30:00Z` and `2026-11-10T09:30:00.123456Z` keep their precision.
- When `hasTimestampMs` is set, the receiver MUST reject values below `-62167219200000` or above `253402300799999`. It MUST restore a value in this range to the exact UTC form above. Otherwise it MUST read `timestamp` and reject empty text.
- The sender MUST set `cursorIsEventId :Bool` if and only if the cursor is non-empty and equals `eventId`. The sender MUST leave the `cursor :Text` pointer null when the bit is set or the cursor is absent or empty. Otherwise it MUST write the cursor text.
- When `cursorIsEventId` is set, the receiver MUST use `eventId` as the cursor and reject an empty `eventId`. Otherwise it MUST read `cursor` and treat empty text as no cursor.

### Ending and cancellation

The server ends a started subscription once by calling `EventSink.end(result)` after all prior `EventSink.occurrence` calls (Cap'n Proto E-order guarantees delivery order):

- **`SubscriptionEnd.complete`:** the provider has no more occurrences, or the session is closing gracefully.
- **`SubscriptionEnd.callFailure`:** the provider failed during the subscription or produced an occurrence that violated the payload schema. `kind` MUST be `internal` and `message` MUST show no internal data.

The client cancels a subscription by calling `SubscriptionHandle.cancel()` or by releasing `SubscriptionHandle`. Cancelling one subscription stops only that subscription and does not affect other subscriptions or calls on the session.

## Availability and state

- **`Session.getState(id)`** returns `StateResult`:
  - `value :Data`: UTF-8 JSON bytes of the capability's current state (even when the capability is unavailable).
  - `callFailure :CallFailure`: `unknown-capability` if `id` is not in the target or has no state, or `internal` if reading state fails.
- **`Session.watchCapabilities(sink)`** registers a `CapabilityWatchSink` and returns `SubscribeResult` (`handle :SubscriptionHandle` or `callFailure`).
  - On start, the server MUST send one `CapabilityUpdate.availability` carrying `CapabilityInfo` for every capability in the target, followed by one `CapabilityUpdate.state` for each capability in the target that has state.
  - On subsequent changes, the server sends `availability` or `state` updates through `CapabilityWatchSink.update(...) -> stream` and MAY coalesce rapid updates.
  - On graceful session close, the server calls `CapabilityWatchSink.end(complete)`. On read failure, the server calls `CapabilityWatchSink.end(callFailure)` with `kind = internal`.
  - Calling `SubscriptionHandle.cancel()` or releasing the handle stops the watch.

## Attachments

When a deployment enables [attachments](../extensions/attachments.md) on the Cap'n Proto surface, the session serves three attachment methods:

- **`Session.registerAttachment(name, mediaType, sha256)`** returns `AttachmentWriteResult` (`writer :AttachmentWriter` or `callFailure`):
  - `name` defaults to `"attachment"` when empty; control characters and path separators are stripped.
  - `mediaType` defaults to `"application/octet-stream"` when empty.
  - When `sha256` is non-empty, it MUST be 64 hexadecimal digits; otherwise the server returns `invalid-input`.
  - The client streams binary bytes in chunks through `AttachmentWriter.write(chunk) -> stream` (default chunk size 64 KiB, always below the deployment's maximum message size). The server streams chunks to the attachment store without buffering the full payload in memory.
  - If total bytes exceed the attachment size limit (100 MiB by default), the server aborts and discards the upload and returns `invalid-input` on `finish()`.
  - `AttachmentWriter.finish()` verifies the optional SHA-256 digest (discarding the upload and returning `invalid-input` on mismatch) and returns `AttachmentMeta` with the registered `handle`, `name`, `mediaType`, `size`, optional `etag` and optional `sha256`.
  - Calling `AttachmentWriter.abort()` or releasing `AttachmentWriter` before `finish()` discards the partial upload.
- **`Session.openAttachment(handle)`** returns `AttachmentOpenResult` (`attachment :Attachment` or `callFailure`):
  - If `handle` is unknown, released, malformed, or owned by a different session or principal, the server returns `unknown-capability`.
  - `Attachment.meta()` returns `AttachmentMeta`.
  - `Attachment.read(maxBytes)` reads the next chunk up to `min(maxBytes, serverChunkLimit)` bytes (using the server default chunk size of 64 KiB when `maxBytes` is `0`) and sets `done = true` at end of stream.
- **`Session.releaseAttachment(handle)`** releases a client-registered handle owned by the session or principal. Unknown, already released, other-owner, or provider-retained handles have no effect.

When attachments are disabled, `registerAttachment` and `openAttachment` return `CallFailure(unavailable)` and `releaseAttachment` has no effect. Because Cap'n Proto sessions are stateful, unretained attachments registered by a session are released when that session closes.

## Transports and screening

The Cap'n Proto surface runs standard Cap'n Proto stream framing (unpacked segment framing by default) over three transports:

1. **TCP with TLS 1.3.** Primary network transport. Deployments SHOULD require TLS 1.3 in production; plaintext TCP MAY be used on loopback for local development and tests.
   - The TLS ALPN protocol identifier is `acidcat-capnp`. TLS clients SHOULD offer `acidcat-capnp` in ALPN.
   - A deployment MAY share one TLS 1.3 port between the Cap'n Proto surface and HTTP surfaces (HTTP, SSE, WebSocket, and MCP over HTTP) by negotiating ALPN. The server MUST route `acidcat-capnp` to the Cap'n Proto surface and MUST route `h2`, `http/1.1`, and empty ALPN (`""`) to the HTTP server. Cap'n Proto clients that omit ALPN negotiate an empty protocol and therefore require a dedicated Cap'n Proto port.
   - A shared TLS 1.3 listener MUST run TLS handshakes concurrently with a bounded timeout (5000 ms by default) so a slow or stalled peer does not block other connections.
2. **Unix domain sockets.** Primary local IPC transport with optional peer-credential authentication.
3. **WebSocket binary framing (optional).** For browser and edge runtimes that cannot open raw TCP sockets.
   - The HTTP upgrade follows the HTTP screening and `Origin` rules of [Remote surfaces](README.md#remote-surfaces).
   - The WebSocket subprotocol name is `acidcat.capnp.v1`. If the client offers `acidcat.capnp.v1` in `Sec-WebSocket-Protocol`, the server MUST select `acidcat.capnp.v1`.
   - Each WebSocket binary frame carries exactly one complete Cap'n Proto RPC message (unpacked segment-framed bytes by default, or one standard packed Cap'n Proto message when packed framing is enabled).
   - If a client sends a text frame, the server MUST close the WebSocket with code `1003`.
   - If a client sends a frame larger than the deployment's maximum message size, the server MUST close the WebSocket with code `1009`.
   - If a client sends a malformed Cap'n Proto frame, the server MUST close the WebSocket with code `1002`.

Deployments MAY enable **packed Cap'n Proto framing** (`packed: true`) on any of the three transports to compress zero-heavy messages on the wire with the standard Cap'n Proto packing algorithm. Both server and client MUST agree on the framing mode for a connection. Packed framing MUST still enforce the deployment's maximum unpacked message size before allocating the full message buffer.

### Zstandard framing

Peers MAY agree before connection setup to use Zstandard on TCP (including TLS) or Unix sockets. Both peers MUST use the same mode. A peer MUST reject a configuration that combines Zstandard with packed framing or WebSocket. The default remains unpacked. There is no negotiation on the connection.

Compression can expose secrets through message lengths, even with TLS. Leave compression off when a message can combine secrets with text that an untrusted caller controls. Streaming compression increases this risk because later messages can refer to secrets in earlier messages on the same connection.

#### Stateless Zstandard

Each message starts with two unsigned 32-bit little-endian integers. The first gives the body length in bytes. Bit zero of the second integer is the word delta flag. Clear the flag to get the length of the complete unpacked Cap'n Proto stream message, including its segment table. Neither includes the eight-byte prefix.

- Before allocating the body, the receiver MUST check that the unpacked length is a multiple of eight, at least 16 and at most the configured message limit. The body length MUST be positive and at most the unpacked length.
- Equal lengths indicate an unpacked message. The receiver MUST reject the flag on an unpacked message. Otherwise the body MUST contain exactly one [Zstandard frame](https://www.rfc-editor.org/rfc/rfc8878.html#section-3.1.1) with no dictionary or history from other messages. The window MUST fit the configured message limit or the 1 KiB minimum window, whichever is larger.
- The receiver MUST bound decompression by the declared unpacked length. The result MUST have exactly that length. If the flag is set, the receiver MUST reverse the word deltas. The result MUST contain one complete Cap'n Proto message. The receiver MUST close the connection on invalid framing.
- The sender MAY send any message uncompressed. The cores send small messages uncompressed and use compressed bytes only when they reduce the body size.

A sender MAY apply word deltas before Zstandard. The cores use this filter for messages of at least 4,096 bytes. The filter includes the segment table. The sender MUST set the flag only when it sends compressed deltas.

1. Start each message with 64 empty slots and a stride of zero. Read unsigned 64-bit little-endian words in order.
2. If the stride is zero, predict zero. Otherwise predict the original word one stride back. Subtract the prediction to encode. Add it to decode. Keep the low 64 bits of the result.
3. Take the exclusive OR of the two 32-bit halves of the original word. Multiply by 2654435769 and keep the low 32 bits. Use the high six bits as the slot index.
4. If the original word is nonzero and matches the original word at the position in the slot, set the stride to the distance between the positions. Otherwise keep the stride. Store the current position in the slot in both cases.

#### Connection-scoped streaming Zstandard

Peers MAY select streaming Zstandard before they open a TCP connection (with or without TLS) or a Unix socket. The option is `zstdStream`, `zstd_stream` in Rust and `ZstdStream` in Go. Both peers MUST select the same mode. There is no negotiation on the wire. A peer MUST reject a configuration that combines streaming Zstandard with stateless Zstandard, packed framing or WebSocket.

Each direction carries one continuous [RFC 8878 frame](https://www.rfc-editor.org/rfc/rfc8878.html#section-3.1.1). Its window MUST be at most 65,536 bytes (`windowLog` at most 16). The sender MUST NOT use a dictionary. The uncompressed bytes are consecutive unpacked Cap'n Proto messages, each with its segment table. There is no length prefix outside the messages and no word prediction. The sender MUST flush the compressor after each message or group of queued writes so the receiver can read the complete messages immediately. A flush keeps the history of that direction.

The receiver MUST check the header before it decompresses the frame. It MUST reject a window larger than 65,536 bytes, a nonzero dictionary id, a skippable frame and any bytes after the end of the frame, including another frame. For a single-segment Zstandard frame, the content size gives the window size. The receiver MUST decompress incrementally and check each segment table against the message limit before it allocates the message body. The limit includes the table and applies to each unpacked message. The receiver MUST close the connection on invalid framing.

### Message limits

All transports MUST enforce the binary stream screening limits of [Remote surfaces](README.md#remote-surfaces):

- **Maximum message size:** 8 MiB (8,388,608 bytes) by default. Messages exceeding the limit MUST be rejected before allocation and the connection closed.
- **Traversal limit:** 8,388,608 words (64 MiB) by default on every decoded Cap'n Proto message reader.
- **Nesting limit:** 64 levels by default on every decoded Cap'n Proto message reader.

## Graceful close

When the deployment stops a Cap'n Proto server:

1. The server stops accepting new connections and rejects new `startCall` and `subscribe` calls on open sessions with `CallFailure(cancelled)`.
2. For each active event subscription and capability watch, the server sends `end(complete)` and waits for delivery before closing the connection.
3. The server SHOULD let in-flight calls settle and deliver their `Outcome` on `ActiveCall.wait()` before closing the transport (with WebSocket close code `1000` on WebSocket transports).

## Design notes

*This section is not normative.*

- **Why `ActiveCall` instead of a single unary `call` method.** In Cap'n Proto RPC, client-side cancellation sends a `Finish` message and discards the question, so the server cannot deliver a return value after cancellation. AcidCat allows capabilities with `finishAfterCancel: true` (such as a server capability) to stop cleanly and return a final `Value` or `Failure`. Returning an `ActiveCall` capability lets the client pipeline `wait()` in 1 RTT and signal `cancel()` out of band while keeping `wait()` open for the final `Outcome`.
- **Why a ring buffer in front of `EventSink.occurrence(...) -> stream`.** Cap'n Proto `-> stream` provides transport backpressure, which would stall an event producer if a single subscriber reads slowly. Buffering occurrences in AcidCat's bounded ring buffer before handing them to the Cap'n Proto stream drainer preserves AcidCat's non-blocking slow-client truncation semantics (`truncated = true`) while still respecting wire flow control.
- **Why `Gate.authenticate` returns `(session, refused, refusal)` instead of a union.** Cap'n Proto RPC generates promise-pipelining accessors for top-level non-union capability fields. Returning `session` at top level allows clients in Go, Rust and TypeScript to pipeline `session.startCall(...)` and `call.wait()` in the same first round trip as authentication, while still delivering structured refusal status and message without parsing exception text.
- **Why concrete Layer 1 types and concrete Layer 2 types.** Cap'n Proto generic type parameters accept only pointer types (never `Void` or primitives such as `Float64` or `Bool`), and several language code generators do not generate native generics for uninstantiated schema templates. Concrete Layer 1 types carrying UTF-8 JSON `Data` plus concrete generated Layer 2 types compile cleanly across all Cap'n Proto toolchains.
