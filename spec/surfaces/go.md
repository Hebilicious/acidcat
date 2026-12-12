# Go surface

The language surface for Go. It maps the [programmatic surface](programmatic.md) to Go with `context.Context`. The rules of the programmatic surface apply. This document tells only the Go forms.

## Sessions

```go
func OpenSession[C any](app *Application[C], target string, context C, options ...SessionOption) *Session[C]
func WithBufferLimit(limit int) SessionOption

func (s *Session[C]) Catalog() map[string]any
func (s *Session[C]) CapabilityIDs() []string
func (s *Session[C]) EventIDs() []string
func (s *Session[C]) Availability(id string) (Availability, bool)
func (s *Session[C]) AvailabilityChanges() <-chan struct{}
func (s *Session[C]) State(id string) *StateWatch
func (s *Session[C]) Invoke(ctx context.Context, id string, input any) Outcome
func (s *Session[C]) Subscribe(ctx context.Context, id string, input any, options SubscribeOptions) (*Occurrences, *CallFailure)
func (s *Session[C]) Closing() <-chan struct{}
func (s *Session[C]) Close()
```

`C` is the type of the context that the application gives to its providers.

- **Opening.** `OpenSession` opens a session for one target of the application. `WithBufferLimit` sets the number of occurrences that each subscription keeps for a client that reads slowly.
- **Handles.** A handle is the methods of the session that take the id. `CapabilityIDs` lists the handles, and `EventIDs` lists the event handles, in the order of the catalog.
- **Closing.** `Close` closes the session. `Closing` returns a channel that closes when the session starts to close.

## Handles

```go
type Outcome struct {
	Kind        OutcomeKind
	Value       any
	Negative    bool
	Failure     any
	CallFailure *CallFailure
}

type CallFailure struct {
	Kind    Kind
	Message string
}

type Kind string

const (
	KindCancelled         Kind = "cancelled"
	KindUnknownCapability Kind = "unknown-capability"
	KindUnavailable       Kind = "unavailable"
	KindInvalidInput      Kind = "invalid-input"
	KindInternal          Kind = "internal"
)

type Availability struct {
	Available bool
	Reason    string
}
```

- **Input.** `Invoke` is the external call. The surface gives no typed call. A provider that panics fails as `internal`.
- **Outcomes.** `Invoke` returns an `Outcome`. `OutcomeValue` and `OutcomeFailure` hold the result in its JSON form (`Value` or `Failure`). `OutcomeCallFailure` holds `CallFailure`, which also implements `error`. Each `Kind` constant is one kind of call failure, in the order of [Call failures](../invocation.md#call-failures).
- **Verdicts.** A handler returns `verdict.Positive(report)` for a positive verdict or `verdict.Negative(report)` for a [negative verdict](../invocation.md#verdicts). The caller receives an `OutcomeValue` with the validated report in `Value` and `Negative` set to `true`.
- **Availability.** `Availability` returns the latest availability and `true`, or `false` for an id that is not in the target. After the availability of a capability of the session changes, the channel of `AvailabilityChanges` receives a value. One value can stand for more than one change, so read `Availability` again. The channel closes when no more changes can come: the session closes, or no availability of the session can change.
- **State.** `State` returns a `*StateWatch`, or `nil` when the capability has no state or is not in the target. `StateWatch.Snapshot` returns the snapshot in its JSON form. `StateWatch.Changed(ctx)` waits until the value changes, and returns `false` when no more values come or `ctx` is cancelled. Then `Snapshot` returns the latest value. Values between two reads can be lost.
- **Cancellation.** Cancelling `ctx` cancels the call.

## Event handles

```go
type SubscribeOptions struct {
	Cursor   string
	MaxAgeMs *float64
}

type Occurrence struct {
	EventID   string `json:"eventId"`
	Name      string `json:"name"`
	Timestamp string `json:"timestamp"`
	Data      any    `json:"data"`
	Cursor    string `json:"cursor,omitempty"`
	Truncated bool   `json:"truncated,omitempty"`
}

func (o *Occurrences) Next(ctx context.Context) (Occurrence, bool, error)
func (o *Occurrences) Cancel()
```

- **Subscribing.** `Subscribe` is the external subscription. The surface gives no typed subscription. It returns `(*Occurrences, nil)` when the subscription has started, or `(nil, *CallFailure)` for a call failure before the first occurrence. A provider that panics before it starts fails as `internal`. A cancelled `ctx` cancels the subscription before it starts.
- **Occurrences.** Each `(occurrence, true, nil)` of `Next` is an occurrence. Its `Data` is in its JSON form.
- **Ending.**

  | End | `Next` |
  | --- | --- |
  | Complete | Returns `(Occurrence{}, false, nil)` |
  | Cancelled | Returns `(Occurrence{}, false, nil)` |
  | `internal` | Returns `(Occurrence{}, false, *CallFailure)` whose `Kind` is `KindInternal`. After that, it returns `(Occurrence{}, false, nil)` |

- **Cancellation.** `Cancel` cancels the subscription. Cancelling the `ctx` passed to `Next` stops waiting and returns `(Occurrence{}, false, nil)`; call `Cancel` to end the subscription and release its resources.

## Attachments

- **Store seam.** `AttachmentStore` is an interface with streaming `Put`, `Get`, `Head`, `Keep` and `Delete` using `io.Reader` and `io.ReadCloser`. `NewMemoryAttachmentStore()` provides the built-in default store.
- **Session.** `WithAttachmentStore` and `WithAttachmentOwner` configure attachments on `OpenSession`. `session.Attachments()` exposes `Put`, `Get`, `Head` and `Release`. `session.Close()` releases unretained handles registered in the session.
- **Call.** `call.Attachments()` exposes `Put`, `Get`, `Head`, `Keep` and `Release` inside capability handlers.
