# Invocation

An **invocation** is one call to one capability. The client gives the id of the capability and an input. The client can cancel the call. Each call ends exactly one time, with one **outcome**.

## Outcomes

| Outcome | Meaning | JSON form |
| --- | --- | --- |
| Value | The capability did the operation | `{ "ok": true, "value": <output> }` |
| Failure | The capability did not do the operation, for a reason in its `failures` | `{ "ok": false, "error": <failure> }` |
| Call failure | The call did not give a result | `{ "kind": <kind>, "message": <text> }` |

A value and a failure are both **results**. A failure is data. A surface MUST send a failure to the client as a result. It MUST NOT send a failure as a call failure.

A surface MAY show outcomes in its own form, for example as exit codes, HTTP status codes or exceptions. A client MUST be able to identify each outcome and each kind of call failure. If a surface has no form of its own, it uses the JSON forms above. [`schemas/outcome.schema.json`](../schemas/outcome.schema.json) defines them.

## Verdicts

A check can complete and find a problem. The handler gives the complete report as a value. For a negative verdict, it adds `"verdict": "negative"` to the value outcome. For a positive verdict or an ordinary value, it omits `verdict`.

```json
{ "ok": true, "value": { "diagnostics": [{ "line": 3, "message": "Unknown component" }] }, "verdict": "negative" }
```

The core MUST validate the report against the output schema before it uses the verdict. An invalid report gives the call failure `internal`. The properties of the report have no effect on the verdict. Failures and call failures MUST omit `verdict`.

A negative verdict changes the [CLI exit code](surfaces/cli.md#outcomes) and the [MCP tool result](surfaces/mcp.md#tools). HTTP returns status 200. A provider that forwards a call MUST preserve both the report and the verdict.

## Call failures

| Kind | When |
| --- | --- |
| `cancelled` | The call stopped before it ended. The client, the session or the provider stopped it |
| `unknown-capability` | The id is not in the catalog of the target |
| `unavailable` | The capability is in the target, but it cannot run now. The message gives the reason |
| `invalid-input` | The input does not agree with the input schema |
| `unauthenticated` | The caller is not authenticated for this capability |
| `forbidden` | The caller is not allowed to call this capability |
| `rate-limited` | The caller made too many requests |
| `internal` | All other problems, for example a defect in the provider |

If more than one kind applies, use the first kind in the table.

- The provider MUST validate the input before it starts the operation.
- An `unknown-capability` failure MUST NOT show if the id exists for a different target.
- The message of an `internal` failure MUST NOT show internal data. The provider SHOULD record the full cause for operators.
- Messages are for people. Clients identify call failures by `kind`.
- A provider can end a call with a call failure, for example `unavailable` when the operation cannot run now, `unauthenticated` when the caller must authenticate, `forbidden` when the caller lacks permission, or `rate-limited` when the caller exceeds a rate limit. The surface MUST give the client that call failure with its kind, its message, and its `retryAfterSeconds` if present.
- A `rate-limited` or `unavailable` call failure MAY carry `retryAfterSeconds`, a non-negative integer giving the number of seconds the client can wait before retrying. Other kinds MUST omit `retryAfterSeconds`.
- On a target that serves both public and protected capabilities, the session resolves the identity of the caller without refusing anonymous requests at the target boundary, and each protected or rate-limited capability ends calls with `unauthenticated`, `forbidden` or `rate-limited`. Public capabilities and capability listing stay accessible.

## Forwarding

A provider can **forward** a capability or an event to a second provider, for example to the HTTP surface of the application on a server.

- The first provider validates the input, as for each call. The second provider gets the input without change, and validates it again. If there is no input schema, the second provider gets an empty object.
- The outcome of the second provider MUST reach the client without change: the value, the failure, or the call failure with its kind, its message, and its `retryAfterSeconds` if present.
- For an event, the second provider gets the input, the cursor and `maxAgeMs`. If the second provider refuses the subscription, the subscription fails with that call failure, with its kind, its message, and its `retryAfterSeconds` if present. The client gets the occurrences of the second provider without change, with their cursors. The subscription ends when the subscription of the second provider ends, as [Ending](events.md#ending) tells.
- When the client cancels the call or the subscription, the first provider cancels the forwarded call or subscription.
- A surface can show the availability that the second provider gives for a forwarded capability, or show the capability as available. If the second provider refuses a call as `unavailable`, the call fails as `unavailable`. When the second provider exposes live availability and state updates, the first provider can forward them to its sessions.

## Access checks

The session MUST check [access](catalog.md#access) before a call or subscription. It resolves each scope at first use and keeps the result, including denial, for this session only. A new HTTP request or a new connection session gets a new cache. Missing access in a catalog with scopes and missing resolvers deny access.

Evaluate expressions in order. Stop `all` at the first failure. Stop `any` at the first success. If all alternatives fail, return an `unauthenticated` failure if present, otherwise the first failure. A denied capability is unavailable. The session MUST withhold its state.

After access succeeds, run the guards for the id in order on each call or subscription. The first call failure stops the operation before the provider runs. Guards do not change availability. Use guards for checks that can change during a session, such as a rate limit.

## Availability

In a session, each capability in the target is available or unavailable:

- `{ "available": true }`
- `{ "available": false, "reason": <text> }`

Availability can change at any time. A session MUST decide each call on the availability at the moment that the call comes in. A surface that lists capabilities lists only the available capabilities, or it shows the availability of each one.

## Sessions

A **session** is one period in which one client calls the capabilities of one target, and follows its [events](events.md). Each surface decides when its sessions open and close. For example, the MCP surface through HTTP opens one session for each request, and the MCP surface through stdio opens one session for each process.

- A session serves one client. A provider MUST NOT give the calls of two clients the same session. When a session closes, it cancels all its calls, and each client must keep its calls when a different client goes away.
- An input MUST NOT contain the caller's identity data, credentials or tokens, except the credentials that a sign-in or refresh operation needs to issue credentials. The session holds the identity of its client.
- A session is **open**, then **closing**, then **closed**. When a session starts to close, it accepts no new calls and cancels its work. A call after this time fails as `cancelled`. Its subscriptions end as [Events](events.md#sessions-and-concurrency) tells.
- A provider MAY give sessions the services that it needs, for example authentication or storage. This specification does not define these services.
- A provider SHOULD let the work of a capability and the provider of an event read the target of their session.
- A provider SHOULD let the work of a capability and the provider of an event serve the application of their session through a surface, for example a capability that serves another target as a server.

## Cancellation and concurrency

- Each call ends exactly one time. A call never gets the outcome of a different call.
- When a client cancels a call, only that call stops. Work that other calls wait for continues.
- A cancellation asks the work of the call to stop. The provider can end the call as `cancelled` at once. It can also let the work stop cleanly, for example a server that closes its connections. Then the call ends when the work ends, with the outcome of the work: a value, a failure or a call failure. A client that cancels a call can thus get an outcome other than `cancelled`.
- When a session closes, it cancels its calls in the same way. When the client of a call goes away, for example when it closes an HTTP request, the call is cancelled, and no client gets the outcome. In both cases, the provider can still let the work stop cleanly.
- When a call arrives during other work, the provider decides what to do. It can run the two at the same time, join them, reject the new call, replace the old work, or stop the old work.
- If the provider uses a failure to reject or replace a call, that failure MUST be in `failures`.
- A `cancelled` outcome does not tell if the work had an effect. If the effects of a capability can stay after a cancellation, its description MUST say so.

## Long work

A call ends when its work is complete. There is no polling and no time limit.

- A surface MAY send progress messages.
- A surface MAY stop waiting after a time limit. Then the call ends as `cancelled`.
- A capability MAY start work and return immediately. Then a different capability, or the state, shows the progress.

## State

A capability with `state` has a value that a client can read and follow. A discrete thing that happens is an [event](events.md), not state. Examples are the status of a device, or the progress of long work. Each language surface gives state as the [programmatic surface](surfaces/programmatic.md#handles) tells. The [HTTP surface](surfaces/http.md#availability-and-state) gives state through `GET {base}/capabilities/{id}/state` and `GET {base}/capabilities/stream`. Other protocol surfaces MAY omit state.

## Design notes

*This section is not normative.*

- **Why three outcomes.** A client must know the difference between "the capability said no" and "the call did not run". Failures are data that the client can act on. Call failures are problems with the call.
- **Why a cancelled call can end with a value.** Some work runs until a client stops it, for example a server. A cancellation is the normal end of this work. When the work stops cleanly, the client must know that it did, so the call ends with the value of the work, not with `cancelled`.
- **Why the provider controls concurrency.** Different operations need different rules. The specification gives guarantees to each caller, and lets the provider choose the rules.
