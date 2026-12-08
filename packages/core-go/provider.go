package acidcat

import (
	"context"
	"sync"
)

type CapabilityAvailability struct {
	ID           string
	Availability Availability
}

type Provider interface {
	Capabilities(ctx context.Context) ([]CapabilityAvailability, *CallFailure)
	Invoke(ctx context.Context, id string, input any) Outcome
	Subscribe(ctx context.Context, id string, input any, options SubscribeOptions) (*Occurrences, *CallFailure)
}

type ProviderCallKind int

const (
	ProviderCallCapabilities ProviderCallKind = iota
	ProviderCallInvoke
	ProviderCallSubscribe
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
