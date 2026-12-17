package capnpapi

import (
	"context"
	"net"
	"reflect"
	"testing"
	"testing/synctest"

	capnp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp"
	rpccp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp/std/capnp/rpc"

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

func TestQueuedDeliveryKeepsTerminalOrder(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		type payload struct {
			Value int64 `json:"value"`
		}
		m := batchMethod(t, layout{Words: 1, Fields: []field{{Key: "value", Type: "Int64"}}})
		sink := newEventSink(reflect.TypeFor[payload]())
		sink.typed, sink.codec = m, m.codec(m.data.Type, sink.payload)
		h := &eventReceiver{sink: sink}
		defer h.Shutdown()
		sub := Subscription{sink: sink}
		recv := func(id uint16, args capnp.Struct) {
			t.Helper()
			ret := new(capnp.StructReturner)
			method := capnp.Method{InterfaceID: m.ifaceID, MethodID: id}
			pc := h.Recv(t.Context(), capnp.Recv{Method: method, Args: args, ReleaseArgs: args.Message().Release, Returner: ret})
			ans, release := ret.Answer(method, pc)
			t.Cleanup(release)
			t.Cleanup(func() {
				if _, err := ans.Struct(); err != nil {
					t.Error(err)
				}
			})
		}
		_, seg := capnp.NewSingleSegmentMessage(nil)
		root, err := rpccp.NewRootMessage(seg)
		if err != nil {
			t.Fatal(err)
		}
		call, err := root.NewCall()
		if err != nil {
			t.Fatal(err)
		}
		params, err := call.NewParams()
		if err != nil {
			t.Fatal(err)
		}
		args, err := capnp.NewStruct(seg, capnp.ObjectSize{PointerCount: 1})
		if err != nil {
			t.Fatal(err)
		}
		if err := params.SetContent(args.ToPtr()); err != nil {
			t.Fatal(err)
		}
		items := []acidcat.Occurrence{{Timestamp: "1970-01-01T00:00:00.000Z", Data: payload{1}}, {Timestamp: "2026-11-10T09:30:00Z", Data: payload{2}}}
		codec, n, ok := m.measureTypedBatch(items)
		if !ok {
			t.Fatal("not a typed batch")
		}
		if err := m.writeTypedBatchDirect(args, codec, items, n); err != nil {
			t.Fatal(err)
		}
		sink.publish(make([]acidcat.Occurrence, facts.CapnpEventBufferLimitDefault-len(items)))
		if handled, err := h.TryRecvDelivery(capnp.Method{InterfaceID: m.ifaceID, MethodID: 2}, args); !handled || err != nil {
			t.Fatalf("batch with exactly enough room needs a queue: %v", err)
		}
		recv(2, args)
		_, seg = capnp.NewSingleSegmentMessage(nil)
		end, err := proto.NewRootEventSink_end_Params(seg)
		if err != nil {
			t.Fatal(err)
		}
		result, err := end.NewResult()
		if err != nil {
			t.Fatal(err)
		}
		failure, err := result.NewCallFailure()
		if err != nil {
			t.Fatal(err)
		}
		writeCallFailure(failure, acidcat.NewCallFailure(acidcat.KindInternal, "terminal"))
		recv(1, capnp.Struct(end))
		synctest.Wait()
		select {
		case <-sink.doneCh:
			t.Fatal("end passed a blocked batch")
		default:
		}
		for range facts.CapnpEventBufferLimitDefault {
			sub.Next(t.Context())
		}
		for _, want := range items {
			item, ok := sub.Next(t.Context())
			if !ok || *item.Data.(*payload) != want.Data {
				t.Fatalf("delivery out of order: %v", item)
			}
		}
		if err, ok := sub.Err().(*acidcat.CallFailure); !ok || err.Message != "terminal" {
			t.Fatalf("lost terminal failure: %v", err)
		}
	})
}

func TestNewClientReadWriteCloser(t *testing.T) {
	app, err := acidcat.NewApp[struct{}]().Title("Pipe").Target("api", "capnp").Capability(
		acidcat.NewCapability[struct{}, acidcat.NoInput, map[string]any, acidcat.NoFailure]("pipe.ping", "Ping the pipe.").Audience("api").Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (map[string]any, error) {
			return map[string]any{"ok": true}, nil
		}),
	).Build()
	if err != nil {
		t.Fatal(err)
	}
	srv := NewServer(app, ServerOptions[struct{}]{Mode: ModeDirect})
	a, b := net.Pipe()
	done := make(chan struct{})
	go func() {
		defer close(done)
		srv.serveTransport(newStreamTransport(b, srv.options.Limits, false, false, false))
	}()
	client := NewClient(a, DialOptions{Mode: ModeDirect})
	out := client.Invoke(t.Context(), "pipe.ping", map[string]any{})
	if out.Kind != acidcat.OutcomeValue {
		t.Fatalf("unexpected outcome: %+v", out)
	}
	if err := client.Close(t.Context()); err != nil {
		t.Fatal(err)
	}
	<-done
}
