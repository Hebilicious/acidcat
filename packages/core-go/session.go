package acidcat

import (
	"context"
	"fmt"
	"math"
	"sync"
)

const capabilityFailedMessage = "The capability failed."

type SessionOption func(*sessionConfig)

type sessionConfig struct {
	bufferLimit int
}

func WithBufferLimit(limit int) SessionOption {
	return func(cfg *sessionConfig) {
		cfg.bufferLimit = limit
	}
}

type servedInSession[C any] struct {
	capability   *servedCapability[C]
	availability *Watcher[Availability]
}

type Session[C any] struct {
	app           *Application[C]
	target        string
	context       C
	catalog       map[string]any
	closing       chan struct{}
	closeOnce     sync.Once
	capabilities  map[string]*servedInSession[C]
	events        map[string]*servedEvent[C]
	capabilityIDs []string
	eventIDs      []string
	bufferLimit   int
}

func OpenSession[C any](app *Application[C], target string, appCtx C, options ...SessionOption) *Session[C] {
	cfg := sessionConfig{bufferLimit: DefaultBufferLimit}
	for _, opt := range options {
		if opt != nil {
			opt(&cfg)
		}
	}
	if cfg.bufferLimit < 1 {
		cfg.bufferLimit = 1
	}

	capabilities := map[string]*servedInSession[C]{}
	var capabilityIDs []string
	for _, cap := range app.capabilities {
		if !audienceContains(cap.definition.audience, target) {
			continue
		}
		var avail *Watcher[Availability]
		if cap.definition.availability != nil {
			avail = cap.definition.availability(appCtx)
		}
		capabilityIDs = append(capabilityIDs, cap.definition.id)
		capabilities[cap.definition.id] = &servedInSession[C]{
			capability:   cap,
			availability: avail,
		}
	}

	events := map[string]*servedEvent[C]{}
	var eventIDs []string
	for _, ev := range app.events {
		if !audienceContains(ev.definition.audience, target) {
			continue
		}
		eventIDs = append(eventIDs, ev.definition.id)
		events[ev.definition.id] = ev
	}

	return &Session[C]{
		app:           app,
		target:        target,
		context:       appCtx,
		catalog:       app.TargetCatalog(target),
		closing:       make(chan struct{}),
		capabilities:  capabilities,
		events:        events,
		capabilityIDs: capabilityIDs,
		eventIDs:      eventIDs,
		bufferLimit:   cfg.bufferLimit,
	}
}

func (s *Session[C]) Target() string {
	return s.target
}

func (s *Session[C]) Catalog() map[string]any {
	return DeepCopyMap(s.catalog)
}

func (s *Session[C]) Application() *Application[C] {
	return s.app
}

func (s *Session[C]) CapabilityIDs() []string {
	out := make([]string, len(s.capabilityIDs))
	copy(out, s.capabilityIDs)
	return out
}

func (s *Session[C]) EventIDs() []string {
	out := make([]string, len(s.eventIDs))
	copy(out, s.eventIDs)
	return out
}

func (s *Session[C]) HasEvent(id string) bool {
	_, ok := s.events[id]
	return ok
}

func (s *Session[C]) Availability(id string) (Availability, bool) {
	served, ok := s.capabilities[id]
	if !ok {
		return Availability{}, false
	}
	if served.availability == nil {
		return Available(), true
	}
	return served.availability.Snapshot(), true
}

func (s *Session[C]) State(id string) *StateWatch {
	served, ok := s.capabilities[id]
	if !ok {
		return nil
	}
	if served.capability.definition.forward != nil {
		return nil
	}
	if served.capability.definition.stateSource == nil {
		return nil
	}
	return &StateWatch{source: served.capability.definition.stateSource(s.context), closing: s.closing}
}

func (s *Session[C]) Closing() <-chan struct{} {
	return s.closing
}

func (s *Session[C]) isClosing() bool {
	select {
	case <-s.closing:
		return true
	default:
		return false
	}
}

func (s *Session[C]) Close() {
	s.closeOnce.Do(func() {
		close(s.closing)
	})
}

func (s *Session[C]) AvailabilityChanges() <-chan struct{} {
	ch := make(chan struct{}, 1)
	var watchers []*Watcher[Availability]
	for _, served := range s.capabilities {
		if served.availability != nil {
			watchers = append(watchers, served.availability.watch.Subscribe())
		}
	}
	if len(watchers) == 0 || s.isClosing() {
		close(ch)
		return ch
	}

	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		<-s.closing
		cancel()
	}()

	var wg sync.WaitGroup
	for _, w := range watchers {
		watcher := w
		wg.Add(1)
		go func() {
			defer wg.Done()
			for watcher.Changed(ctx) {
				select {
				case ch <- struct{}{}:
				default:
				}
			}
		}()
	}
	go func() {
		wg.Wait()
		cancel()
		close(ch)
	}()
	return ch
}

func (s *Session[C]) Capabilities(ctx context.Context) ([]CapabilityAvailability, *CallFailure) {
	type askedEntry struct {
		provider Provider
		list     []CapabilityAvailability
		failure  *CallFailure
	}
	var asked []askedEntry
	var listed []CapabilityAvailability

	for _, id := range s.capabilityIDs {
		served := s.capabilities[id]
		if served.capability.definition.forward == nil {
			avail, _ := s.Availability(id)
			listed = append(listed, CapabilityAvailability{ID: id, Availability: avail})
			continue
		}
		provider := served.capability.definition.forward(s.context)
		idx := -1
		for i := range asked {
			if asked[i].provider == provider {
				idx = i
				break
			}
		}
		if idx == -1 {
			list, cf := provider.Capabilities(ctx)
			asked = append(asked, askedEntry{provider: provider, list: list, failure: cf})
			idx = len(asked) - 1
		}
		entry := asked[idx]
		if entry.failure != nil {
			listed = append(listed, CapabilityAvailability{
				ID:           id,
				Availability: Unavailable(entry.failure.Message),
			})
		} else {
			for _, item := range entry.list {
				if item.ID == id {
					listed = append(listed, CapabilityAvailability{
						ID:           id,
						Availability: item.Availability,
					})
					break
				}
			}
		}
	}
	return listed, nil
}

func (s *Session[C]) internal(id string, defect Defect, message string) *CallFailure {
	s.app.defect(id, defect)
	return NewCallFailure(KindInternal, message)
}

func isJSONObjectInput(input any) bool {
	if m, ok := input.(map[string]any); ok {
		return m != nil
	}
	raw, err := toJSONValue(input)
	if err != nil {
		return false
	}
	m, ok := raw.(map[string]any)
	return ok && m != nil
}

func (s *Session[C]) Invoke(ctx context.Context, id string, input any) Outcome {
	if ctx == nil {
		ctx = context.Background()
	}
	if s.isClosing() || ctx.Err() != nil {
		return CallFailureOutcome(CancelledCallFailure())
	}
	served, ok := s.capabilities[id]
	if !ok {
		return CallFailureOutcome(NewCallFailure(KindUnknownCapability, fmt.Sprintf("There is no capability %s.", id)))
	}
	if avail, ok := s.Availability(id); ok && !avail.Available {
		return CallFailureOutcome(NewCallFailure(KindUnavailable, avail.Reason))
	}
	cap := served.capability
	if cap.input != nil {
		if issues := cap.input.Issues(input); issues != "" {
			return CallFailureOutcome(NewCallFailure(KindInvalidInput, issues))
		}
	} else if !isJSONObjectInput(input) {
		return CallFailureOutcome(NewCallFailure(KindInvalidInput, "input: Expected an object."))
	}

	callCtx, cancelCall := context.WithCancel(context.Background())
	stopBridge := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			cancelCall()
		case <-s.closing:
			cancelCall()
		case <-stopBridge:
		}
	}()
	defer func() {
		close(stopBridge)
		cancelCall()
	}()

	type workResult struct {
		outcome   Outcome
		decodeErr string
		defect    *Defect
	}

	runWork := func() (res workResult) {
		defer func() {
			if r := recover(); r != nil {
				d := DefectFromPanic(r)
				res = workResult{defect: &d}
			}
		}()
		if cap.definition.forward != nil {
			provider := cap.definition.forward(s.context)
			fwdInput := input
			if cap.input == nil {
				fwdInput = map[string]any{}
			}
			res.outcome = provider.Invoke(callCtx, id, fwdInput)
			return res
		}
		res.outcome, res.decodeErr, res.defect = cap.definition.run(callCtx, input, s.context, s.target, s.app)
		return res
	}

	res := runWork()
	if !cap.definition.finishAfterCancel && callCtx.Err() != nil {
		return CallFailureOutcome(CancelledCallFailure())
	}

	if res.decodeErr != "" {
		return CallFailureOutcome(NewCallFailure(KindInvalidInput, res.decodeErr))
	}
	if res.defect != nil {
		return CallFailureOutcome(s.internal(id, *res.defect, capabilityFailedMessage))
	}
	if cap.definition.forward != nil {
		return res.outcome
	}
	switch res.outcome.Kind {
	case OutcomeCallFailure:
		return res.outcome
	case OutcomeValue:
		if cap.output != nil {
			if issues := cap.output.Issues(res.outcome.Value); issues != "" {
				return CallFailureOutcome(s.internal(id, NewDefect("The output does not agree with its schema: "+issues), capabilityFailedMessage))
			}
		}
		return res.outcome
	case OutcomeFailure:
		obj, _ := res.outcome.Failure.(map[string]any)
		tag, _ := obj["_tag"].(string)
		validator, exists := cap.failures[tag]
		if !exists {
			return CallFailureOutcome(s.internal(id, NewDefect(fmt.Sprintf("The failure %s is not in failures.", tag)), capabilityFailedMessage))
		}
		if issues := validator.Issues(res.outcome.Failure); issues != "" {
			return CallFailureOutcome(s.internal(id, NewDefect(fmt.Sprintf("The failure %s does not agree with its schema: %s", tag, issues)), capabilityFailedMessage))
		}
		return res.outcome
	default:
		return CallFailureOutcome(s.internal(id, NewDefect("unknown outcome"), capabilityFailedMessage))
	}
}

func isValidMaxAgeMs(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0) && value >= 0 && math.Trunc(value) == value && value <= 9007199254740991.0
}

func (s *Session[C]) Subscribe(ctx context.Context, id string, input any, options SubscribeOptions) (*Occurrences, *CallFailure) {
	return s.OpenSubscription(ctx, id, input, options)
}

func (s *Session[C]) OpenSubscription(ctx context.Context, id string, input any, options SubscribeOptions) (*Occurrences, *CallFailure) {
	if ctx == nil {
		ctx = context.Background()
	}
	source, start, cf := s.prepareSubscription(ctx, id, input, options)
	if cf != nil {
		return nil, cf
	}
	if source.forwarded != nil {
		type openRes struct {
			stream *Occurrences
			fail   *CallFailure
			panic  *Defect
		}
		openCh := make(chan openRes, 1)
		go func() {
			defer func() {
				if r := recover(); r != nil {
					d := DefectFromPanic(r)
					openCh <- openRes{panic: &d}
				}
			}()
			stream, fail := source.forwarded(ctx)
			openCh <- openRes{stream: stream, fail: fail}
		}()

		select {
		case <-ctx.Done():
			return nil, CancelledCallFailure()
		case <-s.closing:
			return nil, CancelledCallFailure()
		case res := <-openCh:
			if res.panic != nil {
				return nil, s.internal(id, *res.panic, eventInternalMessage)
			}
			if res.fail != nil {
				return nil, res.fail
			}
			stream := res.stream
			return start(eventSource{
				forwarded: func(_ context.Context) (*Occurrences, *CallFailure) {
					return stream, nil
				},
			}), nil
		}
	}
	return start(source), nil
}

func (s *Session[C]) prepareSubscription(ctx context.Context, id string, input any, options SubscribeOptions) (eventSource, func(eventSource) *Occurrences, *CallFailure) {
	if ctx == nil {
		ctx = context.Background()
	}
	cancelled := func() *CallFailure {
		return NewCallFailure(KindCancelled, "The subscription was cancelled.")
	}
	if s.isClosing() || ctx.Err() != nil {
		return eventSource{}, nil, cancelled()
	}
	ev, ok := s.events[id]
	if !ok {
		return eventSource{}, nil, NewCallFailure(KindUnknownCapability, fmt.Sprintf("There is no event %s.", id))
	}
	var maxAgeMs *uint64
	if options.MaxAgeMs != nil {
		if !isValidMaxAgeMs(*options.MaxAgeMs) {
			return eventSource{}, nil, NewCallFailure(KindInvalidInput, "maxAgeMs must be an integer that is 0 or more.")
		}
		v := uint64(*options.MaxAgeMs)
		maxAgeMs = &v
	}
	if ev.input != nil {
		if issues := ev.input.Issues(input); issues != "" {
			return eventSource{}, nil, NewCallFailure(KindInvalidInput, issues)
		}
	} else if !isJSONObjectInput(input) {
		return eventSource{}, nil, NewCallFailure(KindInvalidInput, "input: Expected an object.")
	}

	subCtx, subCancel := context.WithCancel(context.Background())
	sub := &Subscription[C]{
		context:     s.context,
		target:      s.target,
		application: s.app,
		cursor:      options.Cursor,
		hasCursor:   options.Cursor != "",
		maxAgeMs:    maxAgeMs,
	}

	var (
		source   eventSource
		cf       *CallFailure
		panicked *Defect
	)
	func() {
		defer func() {
			if r := recover(); r != nil {
				d := DefectFromPanic(r)
				panicked = &d
			}
		}()
		source, cf = ev.definition.subscribe(subCtx, input, sub)
	}()
	if panicked != nil {
		subCancel()
		return eventSource{}, nil, s.internal(id, *panicked, eventInternalMessage)
	}
	if cf != nil {
		subCancel()
		return eventSource{}, nil, cf
	}

	isForwarded := source.forwarded != nil
	start := func(src eventSource) *Occurrences {
		return startOccurrences(subscriptionParts{
			name:   id,
			source: src,
			check: func(data any) string {
				if isForwarded {
					return ""
				}
				if ev.payload != nil {
					return ev.payload.Issues(data)
				}
				if obj, ok := data.(map[string]any); ok && len(obj) == 0 {
					return ""
				}
				return "the event has no payload schema, so the data must be an empty object"
			},
			limit:   s.bufferLimit,
			closing: s.closing,
			onDefect: func(defect Defect) {
				s.app.defect(id, defect)
			},
			ctx:    subCtx,
			cancel: subCancel,
		})
	}
	return source, start, nil
}
