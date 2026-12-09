package acidcat

import (
	"context"
	"fmt"
	"sync"
)

type CapabilityAvailability struct {
	ID           string
	Availability Availability
}

type CapabilityUpdate struct {
	Type         string
	Capabilities []CapabilityAvailability
	ID           string
	Value        any
}

type CapabilityUpdates struct {
	mu      sync.Mutex
	cond    *sync.Cond
	queue   []CapabilityUpdate
	closed  bool
	failure *CallFailure
	cancel  func()
}

func NewCapabilityUpdates(cancel func()) (*CapabilityUpdates, func(CapabilityUpdate), func(*CallFailure)) {
	u := &CapabilityUpdates{cancel: cancel}
	u.cond = sync.NewCond(&u.mu)
	push := func(update CapabilityUpdate) {
		u.mu.Lock()
		if !u.closed {
			u.queue = append(u.queue, update)
			u.cond.Broadcast()
		}
		u.mu.Unlock()
	}
	end := func(cf *CallFailure) {
		u.mu.Lock()
		if !u.closed {
			u.closed = true
			u.failure = cf
			u.cond.Broadcast()
		}
		u.mu.Unlock()
	}
	return u, push, end
}

func (u *CapabilityUpdates) Cancel() {
	u.mu.Lock()
	already := u.closed
	u.closed = true
	u.cond.Broadcast()
	cancel := u.cancel
	u.mu.Unlock()
	if !already && cancel != nil {
		cancel()
	}
}

func (u *CapabilityUpdates) Next(ctx context.Context) (CapabilityUpdate, bool, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	stop := context.AfterFunc(ctx, func() {
		u.mu.Lock()
		u.cond.Broadcast()
		u.mu.Unlock()
	})
	defer stop()

	u.mu.Lock()
	defer u.mu.Unlock()
	for len(u.queue) == 0 && !u.closed && ctx.Err() == nil {
		u.cond.Wait()
	}
	if len(u.queue) > 0 {
		next := u.queue[0]
		u.queue = u.queue[1:]
		return next, true, nil
	}
	if ctx.Err() != nil {
		return CapabilityUpdate{}, false, nil
	}
	if u.failure != nil {
		cf := u.failure
		u.failure = nil
		return CapabilityUpdate{}, false, cf
	}
	return CapabilityUpdate{}, false, nil
}

type Provider interface {
	Capabilities(ctx context.Context) ([]CapabilityAvailability, *CallFailure)
	Invoke(ctx context.Context, id string, input any) Outcome
	Subscribe(ctx context.Context, id string, input any, options SubscribeOptions) (*Occurrences, *CallFailure)
}

type ObservableProvider interface {
	Provider
	StateValue(ctx context.Context, id string) (any, *CallFailure)
	Observe(ctx context.Context) (*CapabilityUpdates, *CallFailure)
}

type AttachmentProvider interface {
	AttachmentStore() AttachmentStore
}

type ProviderCallKind int

const (
	ProviderCallCapabilities ProviderCallKind = iota
	ProviderCallInvoke
	ProviderCallSubscribe
	ProviderCallState
	ProviderCallObserve
)

type ProviderCall struct {
	Kind  ProviderCallKind
	ID    string
	Input any
}

type lazyProvider[E any] struct {
	once     sync.Once
	done     chan struct{}
	connect  func() (Provider, *E)
	refuse   func(E, ProviderCall) *CallFailure
	provider Provider
	errVal   *E
	panicked bool
}

func LazyProvider(connect func() (Provider, *CallFailure)) Provider {
	return LazyProviderWith(connect, func(failure CallFailure, _ ProviderCall) *CallFailure {
		copied := failure
		return &copied
	})
}

func LazyProviderWith[E any](connect func() (Provider, *E), refuse func(E, ProviderCall) *CallFailure) Provider {
	return &lazyProvider[E]{
		done:    make(chan struct{}),
		connect: connect,
		refuse:  refuse,
	}
}

func (l *lazyProvider[E]) start() {
	l.once.Do(func() {
		go func() {
			defer close(l.done)
			defer func() {
				if recover() != nil {
					l.panicked = true
				}
			}()
			l.provider, l.errVal = l.connect()
		}()
	})
}

func (l *lazyProvider[E]) connected(ctx context.Context, call ProviderCall) (Provider, *CallFailure, bool) {
	select {
	case <-ctx.Done():
		return nil, nil, true
	default:
	}
	l.start()
	select {
	case <-ctx.Done():
		return nil, nil, true
	case <-l.done:
	}
	if l.panicked {
		return nil, NewCallFailure(KindInternal, "The connection to the provider panicked."), false
	}
	if l.errVal != nil {
		return nil, l.refuse(*l.errVal, call), false
	}
	return l.provider, nil, false
}

func (l *lazyProvider[E]) Capabilities(ctx context.Context) ([]CapabilityAvailability, *CallFailure) {
	provider, cf, cancelled := l.connected(ctx, ProviderCall{Kind: ProviderCallCapabilities})
	if cancelled {
		return nil, CancelledCallFailure()
	}
	if cf != nil {
		return nil, cf
	}
	return provider.Capabilities(ctx)
}

func (l *lazyProvider[E]) Invoke(ctx context.Context, id string, input any) Outcome {
	provider, cf, cancelled := l.connected(ctx, ProviderCall{Kind: ProviderCallInvoke, ID: id, Input: input})
	if cancelled {
		return CallFailureOutcome(CancelledCallFailure())
	}
	if cf != nil {
		return CallFailureOutcome(cf)
	}
	return provider.Invoke(ctx, id, input)
}

func (l *lazyProvider[E]) Subscribe(ctx context.Context, id string, input any, options SubscribeOptions) (*Occurrences, *CallFailure) {
	provider, cf, cancelled := l.connected(ctx, ProviderCall{Kind: ProviderCallSubscribe, ID: id, Input: input})
	if cancelled {
		return nil, NewCallFailure(KindCancelled, "The subscription was cancelled.")
	}
	if cf != nil {
		return nil, cf
	}
	return provider.Subscribe(ctx, id, input, options)
}

func (l *lazyProvider[E]) StateValue(ctx context.Context, id string) (any, *CallFailure) {
	provider, cf, cancelled := l.connected(ctx, ProviderCall{Kind: ProviderCallState, ID: id})
	if cancelled {
		return nil, CancelledCallFailure()
	}
	if cf != nil {
		return nil, cf
	}
	obs, ok := provider.(ObservableProvider)
	if !ok {
		return nil, NewCallFailure(KindUnknownCapability, fmt.Sprintf("There is no state for capability %s.", id))
	}
	return obs.StateValue(ctx, id)
}

func (l *lazyProvider[E]) Observe(ctx context.Context) (*CapabilityUpdates, *CallFailure) {
	provider, cf, cancelled := l.connected(ctx, ProviderCall{Kind: ProviderCallObserve})
	if cancelled {
		return nil, CancelledCallFailure()
	}
	if cf != nil {
		return nil, cf
	}
	obs, ok := provider.(ObservableProvider)
	if !ok {
		return nil, NewCallFailure(KindUnknownCapability, "The provider does not stream capability updates.")
	}
	return obs.Observe(ctx)
}

func (l *lazyProvider[E]) AttachmentStore() AttachmentStore {
	return &lazyAttachmentStore[E]{lazy: l}
}

type lazyAttachmentStore[E any] struct {
	lazy *lazyProvider[E]
}

func (s *lazyAttachmentStore[E]) resolve(ctx context.Context) (AttachmentStore, error) {
	provider, cf, cancelled := s.lazy.connected(ctx, ProviderCall{Kind: ProviderCallCapabilities})
	if cancelled {
		return nil, NewAttachmentError(AttachmentErrorStore, "The operation was cancelled.")
	}
	if cf != nil {
		return nil, NewAttachmentError(AttachmentErrorStore, cf.Message)
	}
	ap, ok := provider.(AttachmentProvider)
	if !ok || ap.AttachmentStore() == nil {
		return nil, NewAttachmentError(AttachmentErrorStore, "Provider does not support attachments.")
	}
	return ap.AttachmentStore(), nil
}

func (s *lazyAttachmentStore[E]) Put(ctx context.Context, input StorePutInput) (AttachmentMeta, error) {
	store, err := s.resolve(ctx)
	if err != nil {
		return AttachmentMeta{}, err
	}
	return store.Put(ctx, input)
}

func (s *lazyAttachmentStore[E]) Get(ctx context.Context, handle, owner string) (*Attachment, error) {
	store, err := s.resolve(ctx)
	if err != nil {
		return nil, err
	}
	return store.Get(ctx, handle, owner)
}

func (s *lazyAttachmentStore[E]) Head(ctx context.Context, handle, owner string) (*AttachmentMeta, error) {
	store, err := s.resolve(ctx)
	if err != nil {
		return nil, err
	}
	return store.Head(ctx, handle, owner)
}

func (s *lazyAttachmentStore[E]) Keep(ctx context.Context, handle, owner string) (bool, error) {
	store, err := s.resolve(ctx)
	if err != nil {
		return false, err
	}
	return store.Keep(ctx, handle, owner)
}

func (s *lazyAttachmentStore[E]) Delete(ctx context.Context, handle, owner string, force bool) error {
	store, err := s.resolve(ctx)
	if err != nil {
		return err
	}
	return store.Delete(ctx, handle, owner, force)
}

type ownedAttachmentStore struct {
	store AttachmentStore
	owner string
}

func (s *ownedAttachmentStore) Put(ctx context.Context, input StorePutInput) (AttachmentMeta, error) {
	input.Owner = s.owner
	return s.store.Put(ctx, input)
}

func (s *ownedAttachmentStore) Get(ctx context.Context, handle, _ string) (*Attachment, error) {
	return s.store.Get(ctx, handle, s.owner)
}

func (s *ownedAttachmentStore) Head(ctx context.Context, handle, _ string) (*AttachmentMeta, error) {
	return s.store.Head(ctx, handle, s.owner)
}

func (s *ownedAttachmentStore) Keep(ctx context.Context, handle, _ string) (bool, error) {
	return s.store.Keep(ctx, handle, s.owner)
}

func (s *ownedAttachmentStore) Delete(ctx context.Context, handle, _ string, force bool) error {
	return s.store.Delete(ctx, handle, s.owner, force)
}
