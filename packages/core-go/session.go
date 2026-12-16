package acidcat

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"slices"
	"strings"
	"sync"
	"unsafe"

	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/record"
)

const capabilityFailedMessage = "The capability failed."

type SessionOption func(*sessionConfig)

type sessionConfig struct {
	bufferLimit            int
	attachmentStore        AttachmentStore
	attachmentOwner        string
	releaseAttachmentsSet  bool
	releaseAttachmentsFlag bool
}

func WithBufferLimit(limit int) SessionOption {
	return func(cfg *sessionConfig) {
		cfg.bufferLimit = limit
	}
}

func WithAttachmentStore(store AttachmentStore) SessionOption {
	return func(cfg *sessionConfig) {
		cfg.attachmentStore = store
	}
}

func WithAttachmentOwner(owner string) SessionOption {
	return func(cfg *sessionConfig) {
		cfg.attachmentOwner = owner
	}
}

func WithReleaseAttachmentsOnClose(release bool) SessionOption {
	return func(cfg *sessionConfig) {
		cfg.releaseAttachmentsSet = true
		cfg.releaseAttachmentsFlag = release
	}
}

type servedInSession[C any] struct {
	capability   *servedCapability[C]
	hiddenFields []string
	availability *Watcher[Availability]
}

type Session[C any] struct {
	scopeCache      sync.Map
	app             *Application[C]
	target          string
	context         C
	lifetime        context.Context
	shutdown        context.CancelFunc
	closeOnce       sync.Once
	capabilities    map[string]*servedInSession[C]
	events          map[string]*servedEvent[C]
	capabilityIDs   []string
	eventIDs        []string
	bufferLimit     int
	attachments     attachmentRegistry
	callAttachments CallAttachments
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

	var (
		capabilities  map[string]*servedInSession[C]
		events        map[string]*servedEvent[C]
		capabilityIDs []string
		eventIDs      []string
	)
	if tmpl, ok := app.sessionTemplates[target]; ok && !tmpl.dynamicAvail {
		capabilities = tmpl.capabilities
		events = tmpl.events
		capabilityIDs = tmpl.capabilityIDs
		eventIDs = tmpl.eventIDs
	} else {
		capabilities = map[string]*servedInSession[C]{}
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
				hiddenFields: hiddenInputFields(cap.definition.inputPropertyAudience, target),
				availability: avail,
			}
		}

		events = map[string]*servedEvent[C]{}
		for _, ev := range app.events {
			if !audienceContains(ev.definition.audience, target) {
				continue
			}
			eventIDs = append(eventIDs, ev.definition.id)
			events[ev.definition.id] = ev
		}
	}

	releaseOnClose := true
	if cfg.releaseAttachmentsSet {
		releaseOnClose = cfg.releaseAttachmentsFlag
	}

	lifetime, shutdown := context.WithCancel(context.Background())
	sess := &Session[C]{
		app:           app,
		target:        target,
		context:       appCtx,
		lifetime:      lifetime,
		shutdown:      shutdown,
		capabilities:  capabilities,
		events:        events,
		capabilityIDs: capabilityIDs,
		eventIDs:      eventIDs,
		bufferLimit:   cfg.bufferLimit,
		attachments: attachmentRegistry{
			store:          cfg.attachmentStore,
			owner:          cfg.attachmentOwner,
			releaseOnClose: releaseOnClose,
		},
	}
	sess.callAttachments.registry = &sess.attachments
	return sess
}

func (s *Session[C]) Target() string {
	return s.target
}

func (s *Session[C]) Catalog() map[string]any {
	return s.app.TargetCatalog(s.target)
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
	if denied := s.checkAccess(served.capability.definition.access); denied != nil {
		return Unavailable(denied.Message), true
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
	if served.capability.definition.stateSource == nil || s.checkAccess(served.capability.definition.access) != nil {
		return nil
	}
	return &StateWatch{source: served.capability.definition.stateSource(s.context), closing: s.lifetime.Done()}
}

func (s *Session[C]) StateValue(ctx context.Context, id string) (any, *CallFailure) {
	if ctx == nil {
		ctx = context.Background()
	}
	if s.isClosing() || ctx.Err() != nil {
		return nil, CancelledCallFailure()
	}
	served, ok := s.capabilities[id]
	if !ok {
		return nil, NewCallFailure(KindUnknownCapability, fmt.Sprintf("There is no capability %s.", id))
	}
	if denied := s.checkAccess(served.capability.definition.access); denied != nil {
		return nil, denied
	}
	if served.capability.definition.forward != nil {
		if served.capability.definition.stateSchema == nil && served.capability.definition.stateSource == nil {
			return nil, NewCallFailure(KindUnknownCapability, fmt.Sprintf("There is no state for capability %s.", id))
		}
		provider := served.capability.definition.forward(s.context)
		obs, ok := provider.(ObservableProvider)
		if !ok {
			return nil, NewCallFailure(KindUnknownCapability, fmt.Sprintf("There is no state for capability %s.", id))
		}
		callCtx, cancel := context.WithCancel(ctx)
		go func() {
			select {
			case <-s.lifetime.Done():
				cancel()
			case <-callCtx.Done():
			}
		}()
		defer cancel()
		return obs.StateValue(callCtx, id)
	}
	watch := s.State(id)
	if watch == nil {
		return nil, NewCallFailure(KindUnknownCapability, fmt.Sprintf("There is no state for capability %s.", id))
	}
	return watch.Snapshot(), nil
}

func (s *Session[C]) Observe(ctx context.Context) (*CapabilityUpdates, *CallFailure) {
	if ctx == nil {
		ctx = context.Background()
	}
	if s.isClosing() || ctx.Err() != nil {
		return nil, CancelledCallFailure()
	}
	streamCtx, streamCancel := context.WithCancel(ctx)
	updates, push, end := NewCapabilityUpdates(streamCancel)

	type localState struct {
		id    string
		watch *StateWatch
		init  any
	}
	type forwardedGroup struct {
		provider ObservableProvider
		ids      []string
		stateIDs map[string]bool
	}

	var availWatchers []*Watcher[Availability]
	var stateWatchers []localState
	var forwardedGroups []*forwardedGroup

	for _, id := range s.capabilityIDs {
		served := s.capabilities[id]
		if s.checkAccess(served.capability.definition.access) != nil {
			continue
		}
		if served.capability.definition.forward == nil {
			if served.availability != nil {
				availWatchers = append(availWatchers, served.availability.watch.Subscribe())
			}
			if watch := s.State(id); watch != nil {
				stateWatchers = append(stateWatchers, localState{id: id, watch: watch, init: watch.Snapshot()})
			}
			continue
		}
		provider := served.capability.definition.forward(s.context)
		obs, ok := provider.(ObservableProvider)
		if !ok {
			continue
		}
		hasState := served.capability.definition.stateSchema != nil || served.capability.definition.stateSource != nil
		var found *forwardedGroup
		for _, g := range forwardedGroups {
			if g.provider == obs {
				found = g
				break
			}
		}
		if found == nil {
			found = &forwardedGroup{provider: obs, stateIDs: map[string]bool{}}
			forwardedGroups = append(forwardedGroups, found)
		}
		found.ids = append(found.ids, id)
		if hasState {
			found.stateIDs[id] = true
		}
	}

	var mu sync.Mutex
	forwardedAvail := map[string]Availability{}
	var lastAvail []CapabilityAvailability
	hasLastAvail := false
	lastStateKey := map[string]string{}

	snapshotCapabilities := func() []CapabilityAvailability {
		list := make([]CapabilityAvailability, 0, len(s.capabilityIDs))
		for _, id := range s.capabilityIDs {
			avail, ok := forwardedAvail[id]
			if !ok {
				avail, _ = s.Availability(id)
			}
			list = append(list, CapabilityAvailability{ID: id, Availability: avail})
		}
		return list
	}
	emitAvailability := func() {
		mu.Lock()
		list := snapshotCapabilities()
		changed := !hasLastAvail || !slices.Equal(list, lastAvail)
		if changed {
			lastAvail = list
			hasLastAvail = true
		}
		mu.Unlock()
		if changed {
			push(CapabilityUpdate{Type: facts.HTTPCapabilityUpdateTypes[0], Capabilities: list})
		}
	}
	emitState := func(id string, value any) {
		raw, err := json.Marshal(value)
		if err != nil {
			return
		}
		key := string(raw)
		mu.Lock()
		changed := lastStateKey[id] != key
		if changed {
			lastStateKey[id] = key
		}
		mu.Unlock()
		if changed {
			push(CapabilityUpdate{Type: facts.HTTPCapabilityUpdateTypes[1], ID: id, Value: value})
		}
	}

	emitAvailability()
	for _, st := range stateWatchers {
		emitState(st.id, st.init)
	}

	go func() {
		select {
		case <-s.lifetime.Done():
			streamCancel()
			end(nil)
		case <-streamCtx.Done():
			end(nil)
		}
	}()

	for _, w := range availWatchers {
		watcher := w
		go func() {
			for watcher.Changed(streamCtx) {
				emitAvailability()
			}
		}()
	}
	for _, st := range stateWatchers {
		local := st
		go func() {
			for local.watch.Changed(streamCtx) {
				emitState(local.id, local.watch.Snapshot())
			}
		}()
	}
	for _, g := range forwardedGroups {
		group := g
		go func() {
			upstream, cf := group.provider.Observe(streamCtx)
			if cf != nil {
				return
			}
			defer upstream.Cancel()
			for {
				update, ok, err := upstream.Next(streamCtx)
				if !ok || err != nil {
					return
				}
				if update.Type == facts.HTTPCapabilityUpdateTypes[0] {
					byID := map[string]Availability{}
					for _, item := range update.Capabilities {
						byID[item.ID] = item.Availability
					}
					mu.Lock()
					for _, id := range group.ids {
						if avail, found := byID[id]; found {
							forwardedAvail[id] = avail
						} else {
							forwardedAvail[id] = Unavailable(facts.MissingCapabilityMessage)
						}
					}
					mu.Unlock()
					emitAvailability()
				} else if update.Type == facts.HTTPCapabilityUpdateTypes[1] && group.stateIDs[update.ID] {
					emitState(update.ID, update.Value)
				}
			}
		}()
	}

	return updates, nil
}

func (s *Session[C]) Closing() <-chan struct{} {
	return s.lifetime.Done()
}

func (s *Session[C]) isClosing() bool {
	select {
	case <-s.lifetime.Done():
		return true
	default:
		return false
	}
}

func (s *Session[C]) Attachments() *SessionAttachments {
	return &SessionAttachments{registry: &s.attachments}
}

func (s *Session[C]) AttachmentStore() AttachmentStore {
	store, owner := s.attachments.ensure()
	return &ownedAttachmentStore{
		store: store,
		owner: owner,
	}
}

func (s *Session[C]) AttachmentOwner() string {
	_, owner := s.attachments.ensure()
	return owner
}

func (s *Session[C]) ForwardedAttachmentStore(id string) AttachmentStore {
	served, ok := s.capabilities[id]
	if !ok || served.capability.definition.forward == nil {
		return nil
	}
	provider := served.capability.definition.forward(s.context)
	if ap, ok := provider.(AttachmentProvider); ok {
		return ap.AttachmentStore()
	}
	return nil
}

func (s *Session[C]) Close() {
	s.closeOnce.Do(func() {
		s.shutdown()
		s.attachments.close()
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

	var wg sync.WaitGroup
	for _, w := range watchers {
		watcher := w
		wg.Add(1)
		go func() {
			defer wg.Done()
			for watcher.Changed(s.lifetime) {
				select {
				case ch <- struct{}{}:
				default:
				}
			}
		}()
	}
	go func() {
		wg.Wait()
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
		if served.capability.definition.forward == nil || s.checkAccess(served.capability.definition.access) != nil {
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

func (served *servedInSession[C]) hasHiddenInput(input any) bool {
	object, _ := input.(map[string]any)
	for _, field := range served.hiddenFields {
		for key := range object {
			_, declared := served.capability.inputProperties[key]
			if key == field || (!declared && strings.EqualFold(key, field)) {
				return true
			}
		}
	}
	return false
}

func (s *Session[C]) CanDropResult(id string) bool {
	served := s.capabilities[id]
	return served != nil && served.capability.definition.forward == nil && !served.capability.definition.finishAfterCancel
}

func (s *Session[C]) InputType(id string) reflect.Type {
	served := s.capabilities[id]
	if served == nil || len(served.hiddenFields) > 0 || served.capability.definition.forward != nil || served.capability.input == nil || served.capability.input.accept == nil {
		return nil
	}
	return served.capability.definition.inputType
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
	if denied := s.authorize(id, served.capability.definition.access); denied != nil {
		return CallFailureOutcome(denied)
	}
	if served.capability.definition.forward == nil {
		if avail, ok := s.Availability(id); ok && !avail.Available {
			return CallFailureOutcome(NewCallFailure(KindUnavailable, avail.Reason))
		}
	}
	cap := served.capability
	var keep func(any) bool
	validated := false
	inputChecked := false
	if request, ok := input.(record.Call); ok {
		input = request.Input
		inputChecked = request.Typed && cap.input.accept(reflect.ValueOf(input))
		if request.Typed && !inputChecked {
			raw, err := toJSONValue(input)
			if err != nil {
				return CallFailureOutcome(NewCallFailure(KindInvalidInput, err.Error()))
			}
			input = raw
		}
		if cap.output != nil && cap.output.accept != nil {
			keep = func(value any) bool {
				validated = request.Supports(reflect.TypeOf(value)) && cap.output.accept(reflect.ValueOf(value))
				return validated
			}
		}
	}
	if cap.input != nil {
		if served.hasHiddenInput(input) {
			return CallFailureOutcome(NewCallFailure(KindInvalidInput, "Unexpected input property."))
		}
		if !inputChecked {
			if issues := cap.input.validate(input); issues != "" {
				return CallFailureOutcome(NewCallFailure(KindInvalidInput, issues))
			}
		}
	} else if !isJSONObjectInput(input) {
		return CallFailureOutcome(NewCallFailure(KindInvalidInput, "input: Expected an object."))
	}

	callCtx, cancelCall := context.WithCancel(s.lifetime)
	defer cancelCall()
	if ctx.Done() != nil {
		stop := context.AfterFunc(ctx, cancelCall)
		defer stop()
	}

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
		res.outcome, res.decodeErr, res.defect = cap.definition.run(callCtx, input, s.context, s.target, s.app, &s.callAttachments, keep)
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
		if cap.output != nil && !validated {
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
		case <-s.lifetime.Done():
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
	if denied := s.authorize(id, ev.definition.access); denied != nil {
		return eventSource{}, nil, denied
	}
	var maxAgeMs *uint64
	if options.MaxAgeMs != nil {
		if !isValidMaxAgeMs(*options.MaxAgeMs) {
			return eventSource{}, nil, NewCallFailure(KindInvalidInput, "maxAgeMs must be an integer that is 0 or more.")
		}
		v := uint64(*options.MaxAgeMs)
		maxAgeMs = &v
	}
	var supports func(reflect.Type) bool
	var push func(Occurrence)
	var onEnd func(error)
	if stream, ok := input.(record.Stream[Occurrence]); ok {
		input, push, onEnd = stream.Input, stream.Push, stream.OnEnd
		if ev.payload != nil && ev.payload.accept != nil {
			supports = stream.Supports
		}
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
		supports:    supports,
		pooled:      push != nil && onEnd != nil,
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
	type eface struct {
		typ  unsafe.Pointer
		data unsafe.Pointer
	}
	var cachedTyp unsafe.Pointer
	var cachedFields []ptrField
	start := func(src eventSource) *Occurrences {
		return startOccurrences(subscriptionParts{
			push:   push,
			onEnd:  onEnd,
			name:   id,
			source: src,
			check: func(data any) string {
				if isForwarded {
					return ""
				}
				if ev.payload != nil {
					if supports != nil && data != nil {
						ef := *(*eface)(unsafe.Pointer(&data))
						if ef.typ == cachedTyp && ef.data != nil {
							if runPtrFields(cachedFields, ef.data) {
								return ""
							}
							return ev.payload.validate(reflect.ValueOf(data).Elem().Interface())
						}
						if rv := reflect.ValueOf(data); rv.Kind() == reflect.Pointer && !rv.IsNil() {
							if cachedTyp == nil {
								if fields, ok := ev.payload.compilePtrFields(rv.Type().Elem()); ok {
									cachedTyp = ef.typ
									cachedFields = fields
									if runPtrFields(fields, ef.data) {
										return ""
									}
									return ev.payload.validate(rv.Elem().Interface())
								}
							}
							value := rv.Elem()
							if ev.payload.accept(value) {
								return ""
							}
							return ev.payload.validate(value.Interface())
						}
					}
					return ev.payload.Issues(data)
				}
				if obj, ok := data.(map[string]any); ok && len(obj) == 0 {
					return ""
				}
				return "the event has no payload schema, so the data must be an empty object"
			},
			limit:      s.bufferLimit,
			closingCtx: s.lifetime,
			closing:    s.lifetime.Done(),
			onDefect: func(defect Defect) {
				s.app.defect(id, defect)
			},
			ctx:    subCtx,
			cancel: subCancel,
		})
	}
	return source, start, nil
}
