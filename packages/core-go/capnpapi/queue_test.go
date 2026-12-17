package capnpapi

import (
	"context"
	"testing"
	"testing/synctest"

	capnp "capnproto.org/go/capnp/v3"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/proto"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

func BenchmarkReadyEventQueue(b *testing.B) {
	msg, seg := capnp.NewSingleSegmentMessage(nil)
	defer msg.Release()
	occ, err := proto.NewOccurrence(seg)
	if err != nil {
		b.Fatal(err)
	}
	sink := newEventSink(nil)
	sub := Subscription{sink: sink}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	b.ReportAllocs()
	for b.Loop() {
		if err := sink.deliver(occ, nil); err != nil {
			b.Fatal(err)
		}
		if _, ok := sub.Next(ctx); !ok {
			b.Fatal("missing event")
		}
	}
}

func TestBatchQueue(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const limit = facts.CapnpEventBufferLimitDefault
		sink := newEventSink(nil)
		sub := Subscription{sink: sink}
		ctx := t.Context()
		items := make([]acidcat.Occurrence, limit+3)
		for i := range items {
			items[i].Data = i
		}
		sink.publish(items[:limit-1])
		for i := 0; i < 2; i++ {
			if item, ok := sub.Next(ctx); !ok || item.Data != i {
				t.Fatalf("missing item %d", i)
			}
		}
		done := make(chan struct{})
		go func() { sink.publish(items[limit-1:]); close(done) }()
		synctest.Wait()
		select {
		case <-done:
			t.Fatal("publisher passed the queue limit")
		default:
		}
		sink.finish(context.Canceled)
		<-done
		for i := 2; i < limit+2; i++ {
			if item, ok := sub.Next(ctx); !ok || item.Data != i {
				t.Fatalf("missing item %d", i)
			}
		}
		if _, ok := sub.Next(ctx); ok || sub.Err() != context.Canceled || sink.items != nil {
			t.Fatal("queue retained storage or lost terminal error")
		}
	})
}
