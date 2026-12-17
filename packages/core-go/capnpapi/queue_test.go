package capnpapi

import (
	"context"
	"testing"

	capnp "capnproto.org/go/capnp/v3"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/proto"
)

func BenchmarkReadyEventQueue(b *testing.B) {
	msg, seg := capnp.NewSingleSegmentMessage(nil)
	defer msg.Release()
	occ, err := proto.NewOccurrence(seg)
	if err != nil {
		b.Fatal(err)
	}
	sink := &clientEventSink{ch: make(chan acidcat.Occurrence, 256), doneCh: make(chan struct{})}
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
