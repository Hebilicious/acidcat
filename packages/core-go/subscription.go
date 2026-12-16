package acidcat

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"time"
)

const DefaultBufferLimit = 256

const eventInternalMessage = "The event failed."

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

func (o Occurrence) ToJSON() map[string]any {
	out := map[string]any{
		"eventId":   o.EventID,
		"name":      o.Name,
		"timestamp": o.Timestamp,
		"data":      o.Data,
	}
	if o.Cursor != "" {
		out["cursor"] = o.Cursor
	}
	if o.Truncated {
		out["truncated"] = true
	}
	return out
}

func (o Occurrence) ToJSONWithoutTruncated() map[string]any {
	out := o.ToJSON()
	delete(out, "truncated")
	return out
}

type Emitted[P any] struct {
	Data         P
	EventIDVal   *string
	TimestampVal *string
	CursorVal    *string
	TruncatedVal bool
}

func Emit[P any](data P) Emitted[P] {
	return Emitted[P]{Data: data}
}

func (e Emitted[P]) EventID(id string) Emitted[P] {
	e.EventIDVal = &id
	return e
}

func (e Emitted[P]) Timestamp(ts string) Emitted[P] {
	e.TimestampVal = &ts
	return e
}

func (e Emitted[P]) Cursor(cursor string) Emitted[P] {
	e.CursorVal = &cursor
	return e
}

func (e Emitted[P]) Truncated() Emitted[P] {
	e.TruncatedVal = true
	return e
}

type erasedEmitted struct {
	data      any
	eventID   *string
	timestamp *string
	cursor    *string
	truncated bool
}

type eventEnding struct {
	set     bool
	failure *CallFailure
}

type Occurrences struct {
	mu      sync.Mutex
	buffer  []Occurrence
	dropped bool
	ending  eventEnding
	closed  bool
	notify  chan struct{}
	cancel  context.CancelFunc
	ended   chan struct{}
}

func newOccurrences(cancel context.CancelFunc) *Occurrences {
	return &Occurrences{
		cancel: cancel,
		ended:  make(chan struct{}),
	}
}

func (o *Occurrences) signalLocked() {
	if o.notify != nil {
		close(o.notify)
		o.notify = nil
	}
}

func (o *Occurrences) push(occ Occurrence, limit int) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.closed || o.ending.set {
		return
	}
	o.buffer = append(o.buffer, occ)
	if len(o.buffer) > limit {
		o.buffer = o.buffer[1:]
		o.dropped = true
	}
	o.signalLocked()
}

func (o *Occurrences) end(failure *CallFailure) {
	o.mu.Lock()
	if !o.ending.set && !o.closed {
		o.ending = eventEnding{set: true, failure: failure}
		o.signalLocked()
	}
	o.mu.Unlock()
	if o.cancel != nil {
		o.cancel()
	}
}

func (o *Occurrences) Cancel() {
	o.mu.Lock()
	if !o.closed {
		o.closed = true
		o.buffer = nil
		o.signalLocked()
	}
	o.mu.Unlock()
	if o.cancel != nil {
		o.cancel()
	}
}

func (o *Occurrences) Ended() <-chan struct{} {
	return o.ended
}

func (o *Occurrences) Next(ctx context.Context) (Occurrence, bool, error) {
	for {
		o.mu.Lock()
		if o.closed {
			o.mu.Unlock()
			return Occurrence{}, false, nil
		}
		if len(o.buffer) > 0 {
			occ := o.buffer[0]
			o.buffer = o.buffer[1:]
			if o.dropped {
				o.dropped = false
				occ.Truncated = true
			}
			o.mu.Unlock()
			return occ, true, nil
		}
		if o.ending.set {
			failure := o.ending.failure
			o.ending = eventEnding{}
			o.closed = true
			o.mu.Unlock()
			if failure != nil {
				return Occurrence{}, false, failure
			}
			return Occurrence{}, false, nil
		}
		if o.notify == nil {
			o.notify = make(chan struct{})
		}
		ch := o.notify
		o.mu.Unlock()

		select {
		case <-ctx.Done():
			return Occurrence{}, false, nil
		case <-ch:
		}
	}
}

type eventRunner func(ctx context.Context, emit func(erasedEmitted) error) error

type eventSource struct {
	release   func()
	ready     eventRunner
	forwarded func(ctx context.Context) (*Occurrences, *CallFailure)
}

type subscriptionParts struct {
	push       func(Occurrence)
	onEnd      func(error)
	name       string
	source     eventSource
	check      func(any) string
	limit      int
	closingCtx context.Context
	closing    <-chan struct{}
	onDefect   func(Defect)
	ctx        context.Context
	cancel     context.CancelFunc
}

func startOccurrences(parts subscriptionParts) *Occurrences {
	occ := newOccurrences(parts.cancel)
	go func() {
		defer close(occ.ended)
		produceOccurrences(occ, parts)
	}()
	return occ
}

func produceOccurrences(occ *Occurrences, parts subscriptionParts) {
	if parts.source.release != nil {
		defer parts.source.release()
	}
	push := parts.push
	if push == nil {
		push = func(item Occurrence) { occ.push(item, parts.limit) }
	}
	finish := func(failure *CallFailure) {
		if parts.onEnd != nil {
			if failure != nil {
				parts.onEnd(failure)
			} else {
				parts.onEnd(nil)
			}
			return
		}
		occ.end(failure)
	}
	fail := func(defect Defect) {
		if parts.onDefect != nil {
			parts.onDefect(defect)
		}
		finish(NewCallFailure(KindInternal, eventInternalMessage))
	}

	if parts.source.forwarded != nil {
		type openResult struct {
			stream *Occurrences
			fail   *CallFailure
			panic  *Defect
		}
		resCh := make(chan openResult, 1)
		go func() {
			defer func() {
				if r := recover(); r != nil {
					d := DefectFromPanic(r)
					resCh <- openResult{panic: &d}
				}
			}()
			stream, cf := parts.source.forwarded(parts.ctx)
			resCh <- openResult{stream: stream, fail: cf}
		}()

		var upstream *Occurrences
		select {
		case <-parts.ctx.Done():
			return
		case <-parts.closing:
			finish(NewCallFailure(KindCancelled, "The call was cancelled."))
			return
		case res := <-resCh:
			if res.panic != nil {
				fail(*res.panic)
				return
			}
			if res.fail != nil {
				finish(res.fail)
				return
			}
			upstream = res.stream
		}
		defer upstream.Cancel()

		forwardCtx, forwardCancel := context.WithCancel(parts.ctx)
		defer forwardCancel()
		if parts.closingCtx != nil {
			stopClose := context.AfterFunc(parts.closingCtx, forwardCancel)
			defer stopClose()
		} else {
			go func() {
				select {
				case <-parts.closing:
					forwardCancel()
				case <-forwardCtx.Done():
				}
			}()
		}

		for {
			item, ok, err := upstream.Next(forwardCtx)
			if err != nil {
				var cf *CallFailure
				if errors.As(err, &cf) {
					finish(NewCallFailure(KindInternal, cf.Message))
				} else {
					fail(Defect{Err: err})
				}
				return
			}
			if !ok {
				select {
				case <-parts.ctx.Done():
					if parts.onEnd != nil {
						parts.onEnd(nil)
					}
					return
				default:
					finish(nil)
					return
				}
			}
			push(item)
		}
	}

	runCtx, runCancel := context.WithCancel(parts.ctx)
	defer runCancel()
	if parts.closingCtx != nil {
		stopClose := context.AfterFunc(parts.closingCtx, runCancel)
		defer stopClose()
	} else {
		go func() {
			select {
			case <-parts.closing:
				runCancel()
			case <-runCtx.Done():
			}
		}()
	}

	runSource := func() (err error) {
		defer func() {
			if r := recover(); r != nil {
				err = DefectFromPanic(r)
			}
		}()
		return parts.source.ready(runCtx, func(em erasedEmitted) error {
			select {
			case <-runCtx.Done():
				return runCtx.Err()
			default:
			}
			if em.eventID != nil && *em.eventID == "" {
				return NewDefect("The eventId of an occurrence is empty.")
			}
			if parts.check != nil {
				if problem := parts.check(em.data); problem != "" {
					return NewDefect(fmt.Sprintf("The data of an occurrence does not agree with the payload schema: %s", problem))
				}
			}
			var eventID, ts string
			if em.eventID != nil {
				eventID = *em.eventID
			} else {
				eventID = newUUIDv4()
			}
			if em.timestamp != nil {
				ts = *em.timestamp
			} else {
				ts = time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
			}
			cursor := ""
			if em.cursor != nil {
				cursor = *em.cursor
			}
			push(Occurrence{
				EventID:   eventID,
				Name:      parts.name,
				Timestamp: ts,
				Data:      em.data,
				Cursor:    cursor,
				Truncated: em.truncated,
			})
			return nil
		})
	}

	err := runSource()
	if parts.ctx.Err() != nil {
		if parts.onEnd != nil {
			parts.onEnd(nil)
		}
		return
	}
	select {
	case <-parts.closing:
		finish(nil)
		return
	default:
	}
	if err == nil {
		finish(nil)
		return
	}
	var cf *CallFailure
	if errors.As(err, &cf) {
		finish(NewCallFailure(KindInternal, cf.Message))
		return
	}
	var defect Defect
	if errors.As(err, &defect) {
		fail(defect)
		return
	}
	fail(Defect{Err: err})
}

func newUUIDv4() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	var dst [36]byte
	hex.Encode(dst[:8], b[:4])
	dst[8], dst[13], dst[18], dst[23] = '-', '-', '-', '-'
	hex.Encode(dst[9:13], b[4:6])
	hex.Encode(dst[14:18], b[6:8])
	hex.Encode(dst[19:23], b[8:10])
	hex.Encode(dst[24:], b[10:])
	return string(dst[:])
}

func NewOccurrencesFromForward(cancel context.CancelFunc) (*Occurrences, func(Occurrence, int), func(*CallFailure), func()) {
	occ := newOccurrences(cancel)
	return occ, occ.push, occ.end, func() { close(occ.ended) }
}

func MarshalOccurrenceJSON(o Occurrence) ([]byte, error) {
	return json.Marshal(o)
}
