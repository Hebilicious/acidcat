# HTTP surface

A protocol surface that serves the catalog of a target through HTTP. JSON is the default payload format, and deployments with generated Cap'n Proto bindings MAY also negotiate binary Cap'n Proto payloads on unary capability calls. Any HTTP client can use it. It follows the rules for [remote surfaces](README.md#remote-surfaces).

## Requests

The deployment chooses a base URL. All paths are relative to it.

| Request | Answer |
| --- | --- |
| `GET {base}/capabilities` | A JSON array. Each item has the `id` of a capability in the target, `available`, and `reason` if the capability is unavailable |
| `GET {base}/capabilities/stream` | A stream of [server-sent events](#availability-and-state) with availability and state snapshots and updates |
| `GET {base}/capabilities/{id}/state` | The JSON value of the current [state](../invocation.md#state) of the capability |
| `POST {base}/capabilities/{id}` with the input as the body | The outcome |
| `GET {base}/catalog` | The catalog of the target. A deployment MAY serve this request |
| `GET {base}/events` | A JSON array. Each item has the `id` of an event in the target. With `Upgrade: websocket`, a [WebSocket](#websocket-events) for event subscriptions |
| `POST {base}/events/{id}` with the input as the body | A stream of [server-sent events](#events) |

- **Names.** The id is in the path without change.
- **Outcomes.** A result has the status 200. Its `ok` member tells if it is a value or a failure. A value with a [negative verdict](../invocation.md#verdicts) has `"verdict": "negative"` beside `value`. A call failure has the body `{ "kind", "message" }` (plus `"retryAfterSeconds"` if present on `rate-limited` or `unavailable`) and one of these statuses:

  | Kind | Status |
  | --- | --- |
  | `unknown-capability` | 404 |
  | `invalid-input` | 422 |
  | `unauthenticated` | 401 |
  | `forbidden` | 403 |
  | `rate-limited` | 429 |
  | `unavailable` | 503 |
  | `cancelled` | 409, if the client still waits |
  | `internal` | 500 |

  When a `rate-limited` or `unavailable` call failure carries `retryAfterSeconds`, the surface MUST include `retryAfterSeconds` in the JSON body and MUST set the `Retry-After` response header to that decimal integer before any response decoration hook runs. When an HTTP client reads a `rate-limited` or `unavailable` response whose body omits `retryAfterSeconds`, it SHOULD parse a non-negative decimal integer `Retry-After` header into `retryAfterSeconds`. On a `401` (`unauthenticated`) response, a deployment SHOULD send a `WWW-Authenticate` header. On a target with both public and protected capabilities, each capability or event returns `unauthenticated`, `forbidden` or `rate-limited` for callers that do not pass its checks, while `GET {base}/capabilities`, `GET {base}/events` and public capabilities stay accessible.

- **Cancellation.** When the client closes the request, the call is cancelled.
- **Rejected requests.** The surface uses 405, 403, 415, 406, 413 and 400 for the problems in [Remote surfaces](README.md#remote-surfaces) and `Accept` negotiation, in that order. The default media type is `application/json`; on `POST {base}/capabilities/{id}`, deployments configured with Cap'n Proto bindings also negotiate `application/capnp` (see [Binary Cap'n Proto payloads](#binary-capn-proto-payloads)). The surface accepts requests that have no `Origin` header.
- **CORS.** The surface follows the CORS rules of [Remote surfaces](README.md#remote-surfaces). On an `OPTIONS` preflight from an allowed origin, `Access-Control-Allow-Methods` is `GET, POST` (or `GET, POST, HEAD, DELETE` when [attachments](#attachments) are enabled), the default `Access-Control-Allow-Headers` when `Access-Control-Request-Headers` is absent is `Content-Type, Authorization, Last-Event-ID` (plus `X-Attachment-Name, X-Attachment-SHA256` when attachments are enabled), and `Access-Control-Expose-Headers` defaults to `*` without credentials. Normal responses from an allowed origin include `Access-Control-Allow-Origin`, `Access-Control-Expose-Headers`, and `Vary: Origin`.

## Binary Cap'n Proto payloads

A deployment MAY configure generated Cap'n Proto codec bindings (`acid-cat generate --capnp --bindings`, with or without `--messages-only`) on the HTTP surface to negotiate stateless binary Cap'n Proto payloads on `POST {base}/capabilities/{id}` over HTTP/1.1 or HTTP/2 without Cap'n Proto RPC or Gate sessions.

- **Media type.** The media type is `application/capnp`. Parameters after `;` are ignored when matching `Content-Type` and `Accept`. All other HTTP routes (including `POST {base}/events/{id}`, `GET {base}/capabilities`, `GET {base}/capabilities/{id}/state`, `GET {base}/capabilities/stream`, `GET {base}/events`, and `GET {base}/catalog`) keep their JSON or SSE media types.
- **Negotiation (`Content-Type` and `Accept`).** Request and response formats negotiate independently on `POST {base}/capabilities/{id}` (both `application/capnp` and mixed JSON/Cap'n Proto requests and responses are allowed):
  - **Request (`Content-Type`).** The surface accepts `application/json` always, and accepts `application/capnp` only when bindings are configured. Without bindings, a request with `Content-Type: application/capnp` MUST be rejected with `415 Unsupported Media Type` and `Cache-Control: no-store`. If bindings are configured and `{id}` is in the target but has no typed binding, a request with `Content-Type: application/capnp` MUST be rejected with `415 Unsupported Media Type` and `Cache-Control: no-store`.
  - **Response (`Accept`).** When `Accept` is absent or empty, the response media type is `application/json`. When `Accept` is present, the surface selects between `application/json` and `application/capnp` (offering `application/capnp` only when bindings are configured and the target capability has a typed binding, or for a call failure when bindings are configured) using RFC 9110 quality values (`q`) and media-range specificity (exact type over `application/*` over `*/*`), preferring `application/json` on an exact tie (so `*/*` and `application/*` preserve JSON backwards compatibility). If no offered media type has `q > 0` (for example `Accept: application/capnp` when bindings are not configured, or `Accept: text/plain`), the surface MUST reject the request with `406 Not Acceptable`, `Cache-Control: no-store` and an empty body.
- **Request framing.** An `application/capnp` request body carries one unpacked Cap'n Proto stream message with no trailing bytes:
  - When the capability has a generated struct input type (`<Cap>Input`), the message root is that struct.
  - When the capability has a free-form object input schema (`List(AcidCatJsonEntry)`), the message root is `AcidCatJsonValue` (`object` arm).
  - When the capability has no input schema, an empty body (`0` bytes) or an empty root struct (`0` data words, `0` pointers) represents `{}`; any non-empty struct fails as `invalid-input` (`422`).
  - An empty body (`0` bytes) on a capability with an input schema represents `{}` and runs normal JSON Schema validation.
  - Binary request bodies are NOT checked for UTF-8 at transport screening (no `400` UTF-8 rejection). A truncated, malformed, trailing-byte, limit-exceeding, or schema-invalid Cap'n Proto input fails with `422` (`invalid-input`) after checking `cancelled`, `unknown-capability` and `unavailable` in specification precedence order, without running the handler.
- **Response framing.** When `application/capnp` is negotiated for the response:
  - **Result (`200 OK`).** The response has `Content-Type: application/capnp` and one unpacked Cap'n Proto stream message whose root is the capability's generated `<Cap>Outcome` union (`value` or `failure` arm). For a [negative verdict](../invocation.md#verdicts), the response MUST also include the header `X-AcidCat-Verdict: negative`.
  - **Call failure (`4xx` / `5xx`).** The response uses the status code and `Retry-After` rules of [Requests](#requests), `Content-Type: application/capnp`, and one unpacked Cap'n Proto stream message whose root is `AcidCatCallFailure`.
- **Limits.** Incoming `application/capnp` request bodies enforce both the HTTP surface's `MaximumBytes` limit and the Cap'n Proto `maxMessageBytes` limit (using the smaller of the two, returning `413 Payload Too Large` before decoding) and decode with the configured Cap'n Proto traversal limit (8,388,608 words by default) and nesting limit (64 levels by default).

## Credential refresh

An HTTP client can accept a hook for a 401 response to `POST {base}/capabilities/{id}`. Pass the capability id to the hook so that it can skip the call that renews credentials. If the hook returns true, the client MUST send the same input once more with fresh request headers, unless the call was cancelled. Return the outcome of that attempt. Do not call the hook on the second response or on other status codes. If the hook is absent or returns false, process the original response. A response hook sees each attempt. When an HTTP client is configured with Cap'n Proto bindings, it MAY send `Content-Type: application/capnp` and `Accept: application/capnp` for bound capabilities and decode `application/capnp` responses (including `X-AcidCat-Verdict: negative` and `AcidCatCallFailure`), falling back to JSON when a capability has no binding or when the server answers `application/json`.

## Attachments

When a deployment enables [attachments](../extensions/attachments.md) on the HTTP surface, it serves these routes relative to `{base}`:

| Request | Answer |
| --- | --- |
| `POST {base}/attachments` with raw binary body | `201 Created`, JSON `{ "handle", "name", "mediaType", "size", "etag"?, "sha256"? }` |
| `GET {base}/attachments/{handle}` | `200 OK`, raw binary stream with attachment headers |
| `HEAD {base}/attachments/{handle}` | `200 OK`, the same headers as `GET`, no body |
| `DELETE {base}/attachments/{handle}` | `204 No Content`, no body |

- **Screening.** Attachment routes follow the `Origin` and deployment refusal rules of [Remote surfaces](README.md#remote-surfaces). `/attachments` accepts `POST` (else 405 with `Allow: POST`). `/attachments/{handle}` accepts `GET`, `HEAD` and `DELETE` (else 405 with `Allow: GET, HEAD, DELETE`). `POST {base}/attachments` accepts any `Content-Type` and arbitrary binary bytes (no JSON or UTF-8 requirement).
- **Upload (`POST {base}/attachments`).**
  - `Content-Type` gives `mediaType` (the media type before `;`, trimmed and lowercased). When absent or empty, `mediaType` defaults to `application/octet-stream`.
  - `X-Attachment-Name` gives `name`. When absent, the surface reads `filename` from `Content-Disposition` if present, or defaults to `"attachment"`. Control characters and path separators are stripped.
  - `X-Attachment-SHA256`, when present, MUST be 64 hexadecimal digits; otherwise the surface rejects the request with `400` and `{ "kind": "invalid-input", "message" }`. If the SHA-256 digest of the streamed bytes does not match, the surface discards the uploaded object and answers `400` with `{ "kind": "invalid-input", "message" }`.
  - **Size limit.** The deployment sets the attachment size limit (100 MiB by default), separate from the JSON body limit. The surface counts bytes as they stream without buffering the full body in memory. If `Content-Length` exceeds the limit, or the streamed bytes exceed the limit, the surface aborts and discards the upload and answers `413` with `Cache-Control: no-store`.
  - The response has status `201`, `Content-Type: application/json` and `Cache-Control: no-store`.
- **Download (`GET` and `HEAD {base}/attachments/{handle}`).**
  - `{handle}` is percent-decoded. If the handle is unknown, released, malformed, or owned by a different principal, the surface answers `404` with `Cache-Control: no-store` and, for `GET`, `{ "kind": "unknown-capability", "message" }`.
  - Otherwise, the surface answers `200` with `Content-Type: <mediaType>`, `Content-Length: <size>`, `Content-Disposition: attachment; filename="<name>"`, `Cache-Control: no-store`, `ETag: <etag>` when the store gives one, and `X-Attachment-SHA256: <sha256>` when the store gives one. `GET` streams the bytes directly from the store; `HEAD` sends no body.
- **Release (`DELETE {base}/attachments/{handle}`).**
  - Releases a client-registered handle owned by the caller. A handle that is unknown, already released, owned by another principal, or retained by the provider has no effect. The surface always answers `204` with `Cache-Control: no-store`.
- **Disabled.** When a deployment does not enable attachments, `/attachments` and `/attachments/*` are unknown routes.

## Availability and state

`GET {base}/capabilities/{id}/state` reads the current [state](../invocation.md#state) of one capability.

- **Answer.** If `{id}` is in the target and has state, the answer has the status 200, the media type `application/json`, and the current state in its JSON form. A capability that is currently unavailable still gives its state.
- **Missing state.** If `{id}` is not in the target, or has no state, the surface MUST answer with the status 404 and the call failure `unknown-capability`.

`GET {base}/capabilities/stream` follows the [availability](../invocation.md#availability) and the [state](../invocation.md#state) of every capability in the target on one stream.

- **Stream.** The answer has the status 200, the media type `text/event-stream`, and the header `Cache-Control: no-store`. It uses the server-sent events framing of [Events](#events): `event: next` with one JSON object on one line, `event: complete` with an empty `data:` field when the session closes (such as when the server stops), and `event: error` with `{ "kind": "internal", "message" }` when reading state fails.
- **Messages.** Each `event: next` message carries a JSON object with a string `type` member:

  | Type | JSON |
  | --- | --- |
  | `availability` | `{ "type": "availability", "capabilities": [ ... ] }`. Each item has the form of `GET {base}/capabilities`: `id`, `available`, and `reason` if the capability is unavailable |
  | `state` | `{ "type": "state", "id": "<id>", "value": <state> }`. `value` is the state of capability `<id>` in its JSON form |

- **Initial snapshots.** When the stream opens, the surface MUST send one `availability` message for every capability in the target, followed by one `state` message for each capability in the target that has state.
- **Updates.** After the initial snapshots, the surface sends an `availability` message after the availability of a capability changes, and a `state` message after the state of a capability changes. The surface MAY coalesce rapid changes and MAY omit an update whose value equals the last sent value.
- **Keepalive.** The surface SHOULD send a comment line (`:`) when it has sent nothing for 15 seconds. The client ignores comment lines.
- **Cancellation.** When the client closes the stream, the surface closes the session and stops following availability and state.
- **Rejected requests.** The rules of [Requests](#requests) apply.

## Events

`POST {base}/events/{id}` subscribes to an event. The body is the input.

- **Cursor.** The `Last-Event-ID` header gives the cursor. The `maxAgeMs` query parameter gives `maxAgeMs`, for example `?maxAgeMs=60000`.
- **Failures before the start.** If the subscription cannot start, the answer is a call failure, with the body `{ "kind", "message" }` and the status of the table above. The surface sends it before the stream starts.
- **Stream.** If the subscription starts, the answer has the status 200, the media type `text/event-stream`, and the header `Cache-Control: no-store`. The stream uses the framing of the "distinct connections" mode of the GraphQL over server-sent events protocol:

  | Message | Fields |
  | --- | --- |
  | An occurrence | `event: next`, `id: <cursor>` if the occurrence has a cursor, and `data:` with the JSON of the occurrence on one line |
  | Complete | `event: complete` and an empty `data:` field. Then the surface closes the stream |
  | `internal` | `event: error` and `data:` with `{ "kind": "internal", "message" }`. Then the surface closes the stream |

- **Keepalive.** The surface SHOULD send a comment line (`:`) when it has sent nothing for 15 seconds. The client ignores comment lines.
- **Cancellation.** When the client closes the stream, the subscription is cancelled.
- **Rejected requests.** The rules of [Requests](#requests) apply. The media type of the request is `application/json`.

## WebSocket events

`GET {base}/events` with `Upgrade: websocket` upgrades the connection to a WebSocket (RFC 6455) that carries any number of concurrent subscriptions on one connection.

- **Screening.** Before it upgrades the connection, the surface checks the method (`GET`, else 405), the `Origin` header (403 if the deployment does not allow it; requests with no `Origin` header are accepted), and the WebSocket upgrade headers (`Sec-WebSocket-Key` and `Sec-WebSocket-Version: 13`, else 400). A WebSocket upgrade request to another path gets 404.
- **Subprotocol.** The subprotocol name is `acidcat.events.v1`. If the client offers `acidcat.events.v1` in `Sec-WebSocket-Protocol`, the surface MUST select `acidcat.events.v1` in the upgrade response. If the client offers no subprotocol, the surface MAY accept the upgrade with no `Sec-WebSocket-Protocol` header.
- **Messages.** Every message is a UTF-8 JSON object in a WebSocket text frame with a string `type` member. If a client sends a frame larger than the deployment's size limit, the surface MUST close the connection with code `1009`. If a client sends a binary frame, invalid JSON, or a message whose shape breaks these rules, the surface MUST close the connection with code `4400`.
- **Initialisation and authentication.** After the upgrade, the client MUST send one `connection_init` message before it subscribes:

  ```json
  { "type": "connection_init", "headers": { "Authorization": "Bearer …" } }
  ```

  `headers` is optional. When present, it MUST be a JSON object whose keys are valid HTTP header names and whose values are valid HTTP header values; otherwise the surface MUST close the connection with code `4400`. The surface builds the request head for the connection's session from the HTTP upgrade request, and adds each header from `connection_init.headers` that is not already present on the upgrade request and whose name (without regard to case) is not `host`, `origin`, `cookie`, `upgrade`, `connection`, and does not start with `sec-websocket-`. The deployment then authenticates the connection and opens one session for it.

  - If the deployment refuses the connection with status `S` (400 to 599) and a message, the surface MUST open no session and MUST close the connection with code `4000 + S` (for example `4401` for 401, `4403` for 403) and the refusal message as the close reason (truncated to at most 123 UTF-8 bytes).
  - If authentication succeeds, the surface sends `{ "type": "connection_ack" }`.
  - If the client does not send `connection_init` within the deployment's initialisation timeout (5000 ms by default; 0 disables the timeout), the surface MUST close the connection with code `4408`.
  - If the client sends `subscribe` or `complete` before `connection_ack`, the surface MUST close the connection with code `4401`.
  - If the client sends a second `connection_init`, the surface MUST close the connection with code `4429`.

- **Subscribing.** After `connection_ack`, the client starts a subscription with:

  ```json
  { "type": "subscribe", "id": "sub-1", "event": "aircon.status.changed", "input": {}, "cursor": "1", "maxAgeMs": 60000 }
  ```

  - `id` MUST be a non-empty string that is not the id of an active subscription on this connection. If an active subscription already has `id`, the surface MUST close the connection with code `4409`. Once a subscription ends, the client MAY reuse its `id`.
  - `event` MUST be a string: the id of the event.
  - `input` is optional and defaults to `{}`.
  - `cursor` is optional. When present, it MUST be a string; another value fails that subscription as `invalid-input`.
  - `maxAgeMs` is optional. When present, it MUST be an integer that is 0 or more; another value fails that subscription as `invalid-input`.
  - A failure to start a subscription sends an `error` message for that `id` and does not close the connection or affect other subscriptions.

- **Server messages.**

  | Message | JSON |
  | --- | --- |
  | Started | `{ "type": "subscribed", "id": "<id>" }` |
  | An occurrence | `{ "type": "next", "id": "<id>", "payload": <occurrence> }` |
  | Complete | `{ "type": "complete", "id": "<id>" }` |
  | Call failure | `{ "type": "error", "id": "<id>", "payload": { "kind", "message", "retryAfterSeconds"? } }` |

  When a subscription starts, the surface MUST send `subscribed` for its `id` before any `next`, `complete` or `error` for that `id`. If the subscription fails before it starts, the surface sends `error` with no `subscribed`. After the surface sends `complete` or `error` for an `id`, that subscription has ended and the surface sends no more messages for that `id`.

- **Cancellation.** The client cancels one subscription by sending `{ "type": "complete", "id": "<id>" }`. The surface cancels only that subscription and sends no reply for it. If `id` is not active, the surface ignores the message. When the client closes the connection, the surface closes the session and cancels every active subscription on it.
- **Keepalive.** Either peer MAY send `{"type":"ping"}` at any time (including before `connection_ack`). On receiving a `ping`, a peer MUST reply with `{"type":"pong"}`. A peer ignores `pong`. When the deployment's keepalive interval is greater than 0 (15 000 ms by default), the surface SHOULD send `{"type":"ping"}` when it has sent nothing on the connection for that interval. A deployment MAY set the keepalive interval to 0 to send no unsolicited pings, for example on a server that hibernates idle WebSockets.
- **Server close.** When the server stops, the surface closes the connection's session, sends `{ "type": "complete", "id": "<id>" }` for each active subscription, and closes the WebSocket with code `1000`.

A deployment MAY add routes that come from the ids. For example, `GET` with the input in the query string for a `readOnly` capability. These routes give the same answers as the `POST` route.

## Design notes

*This section is not normative.*

- **Why `connection_init` for authentication.** Browser `WebSocket` clients cannot set custom `Authorization` headers on the HTTP upgrade request. Passing credentials in the query string leaks them into URL logs, and encoding them in `Sec-WebSocket-Protocol` leaks them into HTTP header logs and breaks proxies. Sending headers in `connection_init` keeps credentials out of URLs and upgrade headers, lets deployments reuse their existing HTTP authentication hooks, and still accepts cookies or headers sent on the upgrade request.
- **Why compact `ping` and `pong` text messages.** Hibernating WebSocket runtimes can register an exact static request-response pair (`{"type":"ping"}` -> `{"type":"pong"}`) so the runtime answers client keepalives without waking application code, while setting the server keepalive interval to `0` avoids timer wakeups.
- **Why `/capabilities/stream` instead of `Accept` negotiation or one stream per capability.** HTTP clients send `Accept: application/json, text/event-stream` on requests, so negotiating server-sent events on `GET {base}/capabilities` through `Accept` conflicts with clients that ask for the JSON array. Carrying availability and every capability's state on one stream avoids opening one HTTP/1.1 connection per capability in browsers, where each origin allows only six concurrent connections. `GET {base}/capabilities/{id}/state` serves one-shot reads without opening a stream.
