package capnpapi

import (
	"slices"
	"testing"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
)

func TestRingPumpWrap(t *testing.T) {
	started, resume := make(chan struct{}), make(chan struct{})
	var got []int
	var truncated []bool
	ended := false
	p := newRingPump(13, 4, func(items []*int, dropped bool) error {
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
	p.finish(nil)
	close(resume)
	p.wait()
	if !ended || !slices.Equal(got, []int{0, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16}) || !slices.Equal(truncated, []bool{false, true, false, false, false}) {
		t.Fatalf("ended=%v items=%v truncated=%v", ended, got, truncated)
	}
	for _, item := range p.items {
		if item != nil {
			t.Fatal("retained an event after delivery")
		}
	}
}
