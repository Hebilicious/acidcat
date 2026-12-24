---
title: Events
description: An event is a thing that happens in the application. A client subscribes to it and gets an occurrence each time that the thing happens.
sidebar:
  order: 14
---

An **event** is a kind of thing that happens in the application, and that clients can follow, for example `aircon.status.changed`. A client **subscribes** to an event with an input. Then it gets an **occurrence** each time that the thing happens, until the subscription ends.

Use an event when clients must know about a change as it happens. Use a capability for a call that gives one result.

## Access

An event uses the same access expressions as a capability. The session checks access and runs the guards before it opens the source.

## Declare an event

<CatalogExample event="aircon.status.changed" />

| Member | Required | Value |
| --- | --- | --- |
| `description` | Yes | What happens, and when an occurrence comes |
| `audience` | No | The targets that can use the event |
| `input` | No | The schema of the input of a subscription, for example a filter. It is an object |
| `payload` | No | The schema of the `data` of each occurrence. It is an object |

The payload is always an object. An object can get new members, and old clients still read it. To keep old clients working, add members to a payload. Do not remove or change members.

## Occurrences

Each occurrence has the same members in every core and on every surface. The JSON tab shows the form on the network. The other tabs show how a client reads occurrences in the same process.

<EcosystemTabs of="cores">
<TabItem for="core-ts">

```ts
const status = session.eventHandle(statusChanged);
for await (const occurrence of await status.subscribe({})) {
  console.log(occurrence.eventId, occurrence.timestamp, occurrence.data, occurrence.cursor);
}
```

</TabItem>
<TabItem for="core-effect">

```ts
const program = Effect.scoped(
  Effect.gen(function* () {
    const session = yield* Session.make(aircon, { target: "app" });
    const changes = yield* session.follow(statusChanged, {});
    yield* Stream.runForEach(changes, (occurrence) => Console.log(occurrence.eventId, occurrence.data));
  }),
);
```

</TabItem>
<TabItem for="core-rust">

```rust
let session = Session::open(&app, "app", unit);
let mut occurrences = session
    .subscribe("aircon.status.changed", json!({}), SubscribeOptions::default())
    .expect("the subscription starts");
while let Some(Ok(occurrence)) = occurrences.next().await {
    println!("{} {} {}", occurrence.event_id, occurrence.timestamp, occurrence.data);
}
```

</TabItem>
<TabItem for="core-go">

```go
session := acidcat.OpenSession(app, "app", unit)
defer session.Close()
occurrences, err := session.Subscribe(ctx, "aircon.status.changed", map[string]any{}, acidcat.SubscribeOptions{})
if err != nil {
	panic(err)
}
defer occurrences.Cancel()
for {
	occurrence, ok, err := occurrences.Next(ctx)
	if err != nil || !ok {
		break
	}
	fmt.Println(occurrence.EventID, occurrence.Timestamp, occurrence.Data)
}
```

</TabItem>
<TabItem for="core-blood">

```blood
let cancel = acidcat.core.CancelToken.new()
let sess = acidcat.core.Session.open(app, "app", acidcat.core.SessionOptions {})
if sess.subscribe(cancel, "aircon.status.changed", acidcat.core.json_object([]), acidcat.core.SubscribeOptions {}) is .Ok(opened) {
    let (occurrences, _runner) = opened.into_parts()
    loop {
        match occurrences.next(cancel) {
            .Value { occurrence } => std.sys.Stdio.println(occurrence.event_id),
            .Done | .Error { .. } => break,
        }
    }
    occurrences.cancel()
    occurrences.release()
}
sess.close()
sess.release()
cancel.release()
```

</TabItem>
<TabItem label="JSON">

```json
{
  "eventId": "41",
  "name": "aircon.status.changed",
  "timestamp": "2026-11-10T09:30:00Z",
  "data": { "power": true, "mode": "cool", "fan": "auto", "targetCelsius": 22, "roomCelsius": 25 },
  "cursor": "41"
}
```

</TabItem>
</EcosystemTabs>

- `data` matches the payload schema.
- `eventId` identifies the occurrence, and `timestamp` gives its time. The Rust and Blood cores name the field `event_id`, and the Go core names it `EventID`.
- `cursor` is optional. It marks a position. A client gives it back to **resume** a subscription after that position.
- `truncated: true` tells the client that occurrences before this one are missing, for example because the client read too slowly.

## How a subscription ends

A subscription ends exactly one time:

| End | When |
| --- | --- |
| Complete | The provider has no more occurrences, or the session closes |
| Cancelled | The client stops the subscription |
| Call failure | The provider fails, ends the subscription with a call failure, or gives data that does not match the payload schema. The client gets `internal`. A provider that refuses to start the subscription gives its call failure, with its kind, in place of the stream |

A problem in the source of the event is not a call failure. Put it in the payload, for example as a union with a `_tag`.

## Events on each surface

| Surface | How a client follows an event |
| --- | --- |
| CLI | `watchEvent <id>` writes one line of JSON for each occurrence. In the air conditioner, the alias `follow` does the same |
| MCP | The MCP events extension: push, poll and webhook delivery |
| HTTP | `POST {base}/events/{id}` gives a stream of server-sent events; `GET {base}/events` with `Upgrade: websocket` multiplexes subscriptions on one WebSocket connection |
| Cap'n Proto | `Session.subscribe` pushes occurrences to a client `EventSink` capability with a bounded slow-client ring buffer |
| TypeScript | An event handle gives an async iterable |
| WebMCP | None. The page follows events through the TypeScript surface |

## Read more

- [Events](/spec/events/) in the specification: subscribing, ending, slow clients and resuming.
- The events section of each surface: [CLI](/spec/surfaces/cli/#events), [MCP](/spec/surfaces/mcp/#events), [HTTP](/spec/surfaces/http/#events), [Cap'n Proto](/spec/surfaces/capnp/#events), [programmatic](/spec/surfaces/programmatic/#event-handles), [TypeScript](/spec/surfaces/typescript/#event-handles), [Rust](/spec/surfaces/rust/#event-handles), [Go](/spec/surfaces/go/#event-handles), [Blood](/spec/surfaces/blood/#event-handles).
