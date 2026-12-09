package acidcat

import (
	"context"
	"sync"
)

type Watch[T any] struct {
	mu      sync.Mutex
	value   T
	version uint64
	notify  chan struct{}
	closed  bool
}

func NewWatch[T any](initial T) *Watch[T] {
	return &Watch[T]{
		value:  initial,
		notify: make(chan struct{}),
	}
}

func (w *Watch[T]) Get() T {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.value
}

func (w *Watch[T]) Set(value T) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return
	}
	w.value = value
	w.version++
	close(w.notify)
	w.notify = make(chan struct{})
}

func (w *Watch[T]) Update(fn func(T) (T, bool)) bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return false
	}
	next, changed := fn(w.value)
	if !changed {
		return false
	}
	w.value = next
	w.version++
	close(w.notify)
	w.notify = make(chan struct{})
	return true
}

func (w *Watch[T]) Close() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return
	}
	w.closed = true
	close(w.notify)
}

func (w *Watch[T]) Subscribe() *Watcher[T] {
	w.mu.Lock()
	defer w.mu.Unlock()
	return &Watcher[T]{
		watch: w,
		seen:  w.version,
	}
}

type Watcher[T any] struct {
	watch *Watch[T]
	mu    sync.Mutex
	seen  uint64
}

func (r *Watcher[T]) Snapshot() T {
	r.watch.mu.Lock()
	defer r.watch.mu.Unlock()
	r.mu.Lock()
	r.seen = r.watch.version
	r.mu.Unlock()
	return r.watch.value
}

func (r *Watcher[T]) Changed(ctx context.Context) bool {
	return r.changedUntil(ctx, nil)
}

func (r *Watcher[T]) changedUntil(ctx context.Context, closing <-chan struct{}) bool {
	for {
		select {
		case <-closing:
			return false
		default:
		}
		r.watch.mu.Lock()
		r.mu.Lock()
		if r.watch.version != r.seen {
			r.seen = r.watch.version
			r.mu.Unlock()
			r.watch.mu.Unlock()
			return true
		}
		if r.watch.closed {
			r.mu.Unlock()
			r.watch.mu.Unlock()
			return false
		}
		ch := r.watch.notify
		r.mu.Unlock()
		r.watch.mu.Unlock()

		select {
		case <-ctx.Done():
			return false
		case <-closing:
			return false
		case <-ch:
		}
	}
}

type stateSource interface {
	snapshot() any
	changed(ctx context.Context, closing <-chan struct{}) bool
}

type watchStateSource[T any] struct {
	watcher *Watcher[T]
}

func (s *watchStateSource[T]) snapshot() any {
	return mustToJSONValue(s.watcher.Snapshot())
}

func (s *watchStateSource[T]) changed(ctx context.Context, closing <-chan struct{}) bool {
	return s.watcher.changedUntil(ctx, closing)
}

type StateWatch struct {
	source  stateSource
	closing <-chan struct{}
}

func (s *StateWatch) Snapshot() any {
	return DeepCopy(s.source.snapshot())
}

func (s *StateWatch) Changed(ctx context.Context) bool {
	return s.source.changed(ctx, s.closing)
}
