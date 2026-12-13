package capnpapi

import (
	"slices"
	"sync"
	"testing"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

func TestRingPumpWrap(t *testing.T) {
	started, resume := make(chan struct{}), make(chan struct{})
	var got []int
	var truncated []bool
	ended := false
	p := newRingPump(&ringPool[*int]{}, 13, 4, func(items []*int, dropped bool) error {
		if len(got) == 0 {
			close(started)
			<-resume
		}
		for _, item := range items {
			got = append(got, *item)
		}
		truncated = append(truncated, dropped)
		return nil
	}, func(*acidcat.CallFailure) error { ended = true; return nil })
	first := 0
	p.push(&first)
	<-started
	for i := 1; i <= 16; i++ {
		p.push(&i)
	}
	p.mu.Lock()
	storage := p.items
	p.mu.Unlock()
	p.finish(nil)
	close(resume)
	p.wait()
	if !ended || !slices.Equal(got, []int{0, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16}) || !slices.Equal(truncated, []bool{false, true, false, false, false}) {
		t.Fatalf("ended=%v items=%v truncated=%v", ended, got, truncated)
	}
	for _, item := range storage {
		if item != nil {
			t.Fatal("retained an event after delivery")
		}
	}
}

func TestRingPumpCancelStorage(t *testing.T) {
	const size = facts.CapnpEventBufferLimitDefault
	var buf [size]*int
	p := ringPump[*int]{pool: &ringPool[*int]{}, limit: size, items: buf[:]}
	p.cond = sync.NewCond(&p.mu)
	p.push(new(int))
	p.cancel()
	if buf[0] != nil || p.items != nil {
		t.Fatal("cancel retained queued data")
	}
}
