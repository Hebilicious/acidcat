package acidcat

import (
	"errors"
	"fmt"

	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

type Kind string

const (
	KindCancelled         Kind = "cancelled"
	KindUnknownCapability Kind = "unknown-capability"
	KindUnavailable       Kind = "unavailable"
	KindInvalidInput      Kind = "invalid-input"
	KindUnauthenticated   Kind = "unauthenticated"
	KindForbidden         Kind = "forbidden"
	KindRateLimited       Kind = "rate-limited"
	KindInternal          Kind = "internal"
)

func (k Kind) HTTPStatus() int {
	if status, ok := facts.HTTPStatus[string(k)]; ok {
		return status
	}
	return 500
}

func (k Kind) SupportsRetryAfter() bool {
	return k == KindRateLimited || k == KindUnavailable
}

type CallFailure struct {
	Kind              Kind    `json:"kind"`
	Message           string  `json:"message"`
	RetryAfterSeconds *uint64 `json:"retryAfterSeconds,omitempty"`
}

func NewCallFailure(kind Kind, message string) *CallFailure {
	return &CallFailure{Kind: kind, Message: message}
}

func (f *CallFailure) WithRetryAfterSeconds(seconds uint64) *CallFailure {
	if f.Kind.SupportsRetryAfter() {
		v := seconds
		f.RetryAfterSeconds = &v
	} else {
		f.RetryAfterSeconds = nil
	}
	return f
}

func (f *CallFailure) EffectiveRetryAfterSeconds() (uint64, bool) {
	if f == nil || f.RetryAfterSeconds == nil || !f.Kind.SupportsRetryAfter() {
		return 0, false
	}
	return *f.RetryAfterSeconds, true
}

func CancelledCallFailure() *CallFailure {
	return &CallFailure{Kind: KindCancelled, Message: "The call was cancelled."}
}

func (f *CallFailure) Error() string {
	return fmt.Sprintf("%s: %s", f.Kind, f.Message)
}

func (f *CallFailure) ToJSON() map[string]any {
	out := map[string]any{
		"kind":    string(f.Kind),
		"message": f.Message,
	}
	if seconds, ok := f.EffectiveRetryAfterSeconds(); ok {
		out["retryAfterSeconds"] = seconds
	}
	return out
}

type OutcomeKind int

const (
	OutcomeValue OutcomeKind = iota
	OutcomeFailure
	OutcomeCallFailure
)

type Outcome struct {
	Kind        OutcomeKind
	Value       any
	Negative    bool
	Failure     any
	CallFailure *CallFailure
}

var negativeVerdict = errors.New("negative verdict")

func Negative[O any](report O) (O, error) {
	return report, negativeVerdict
}

func ValueOutcome(value any) Outcome {
	return Outcome{Kind: OutcomeValue, Value: value}
}

func FailureOutcome(failure any) Outcome {
	return Outcome{Kind: OutcomeFailure, Failure: failure}
}

func CallFailureOutcome(failure *CallFailure) Outcome {
	return Outcome{Kind: OutcomeCallFailure, CallFailure: failure}
}

func (o Outcome) ToJSON() map[string]any {
	switch o.Kind {
	case OutcomeValue:
		result := map[string]any{"ok": true, "value": o.Value}
		if o.Negative {
			result["verdict"] = "negative"
		}
		return result
	case OutcomeFailure:
		return map[string]any{"ok": false, "error": o.Failure}
	case OutcomeCallFailure:
		if o.CallFailure != nil {
			return o.CallFailure.ToJSON()
		}
		return map[string]any{"kind": string(KindInternal), "message": "The capability failed."}
	default:
		return map[string]any{"kind": string(KindInternal), "message": "The capability failed."}
	}
}

type Availability struct {
	Available bool
	Reason    string
}

func Available() Availability {
	return Availability{Available: true}
}

func Unavailable(reason string) Availability {
	return Availability{Available: false, Reason: reason}
}

func (a Availability) Members() map[string]any {
	if a.Available {
		return map[string]any{"available": true}
	}
	return map[string]any{"available": false, "reason": a.Reason}
}

type Defect struct {
	Err error
}

func NewDefect(message string) Defect {
	return Defect{Err: errors.New(message)}
}

func DefectFromPanic(recovered any) Defect {
	switch v := recovered.(type) {
	case error:
		return Defect{Err: fmt.Errorf("panic: %w", v)}
	case string:
		return Defect{Err: fmt.Errorf("panic: %s", v)}
	default:
		return Defect{Err: fmt.Errorf("panic: %v", v)}
	}
}

func (d Defect) Error() string {
	if d.Err == nil {
		return ""
	}
	return d.Err.Error()
}

func (d Defect) Unwrap() error {
	return d.Err
}

type Failure interface {
	FailureTag() string
}

type noFailure struct{}

type NoFailure struct {
	_ noFailure
}

func (NoFailure) FailureTag() string { return "" }

type failureError struct {
	value any
}

func (e *failureError) Error() string {
	if tagged, ok := e.value.(Failure); ok {
		return "failure: " + tagged.FailureTag()
	}
	return fmt.Sprintf("failure: %v", e.value)
}

func Fail(failure any) error {
	return &failureError{value: failure}
}

func FailCall(kind Kind, message string) error {
	return &CallFailure{Kind: kind, Message: message}
}
