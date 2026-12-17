package rpc_test

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"

	"capnproto.org/go/capnp/v3"
	"capnproto.org/go/capnp/v3/rpc"
	"capnproto.org/go/capnp/v3/rpc/internal/testcapnp"
	"capnproto.org/go/capnp/v3/rpc/transport"
)

type deliveryLimit struct{ outstanding atomic.Int32 }

func (*deliveryLimit) DeliveryWindow() {}
func (*deliveryLimit) Release()        {}
func (l *deliveryLimit) StartMessage(ctx context.Context, size uint64) (func(), error) {
	if size == 0 || ctx.Done() == nil {
		return nil, errors.New("missing length or connection lifetime")
	}
	l.outstanding.Add(1)
	return func() { l.outstanding.Add(-1) }, nil
}

type controlledSink struct {
	entered chan struct{}
	end     chan error
}

func (s controlledSink) Push(ctx context.Context, _ testcapnp.StreamTest_push) error {
	s.entered <- struct{}{}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case e := <-s.end:
		return e
	}
}

func TestDeliveryReturn(t *testing.T) {
	for _, mode := range []string{"legacy", "optional", "error", "disconnect"} {
		t.Run(mode, func(t *testing.T) {
			a, b := transport.NewPipe(16)
			var tr transport.Transport = transport.New(b)
			if mode != "legacy" {
				tr = optionalTransport{tr}
			}
			sink := controlledSink{make(chan struct{}, 1), make(chan error, 1)}
			server := rpc.NewConn(tr, &rpc.Options{BootstrapClient: capnp.Client(testcapnp.StreamTest_ServerToClient(sink))})
			defer server.Close()
			conn := rpc.NewConn(transport.New(a), nil)
			defer conn.Close()
			ctx := context.Background()
			client := conn.Bootstrap(ctx)
			defer client.Release()
			if err := client.Resolve(ctx); err != nil {
				t.Fatal(err)
			}
			lim := new(deliveryLimit)
			client.SetFlowLimiter(lim)
			for i := 0; i < 3; i++ {
				if err := testcapnp.StreamTest(client).Push(ctx, nil); err != nil {
					t.Fatal(err)
				}
				<-sink.entered
				if n := lim.outstanding.Load(); n != 1 {
					t.Fatal("missing reservation", n)
				}
				switch mode {
				case "disconnect":
					conn.Close()
				case "error":
					sink.end <- errors.New("stop")
				default:
					sink.end <- nil
				}
				err := client.WaitStreaming()
				if lim.outstanding.Load() != 0 {
					t.Fatal("reservation retained")
				}
				if mode == "error" || mode == "disconnect" {
					if err == nil {
						t.Fatal("missing stream failure")
					}
					if testcapnp.StreamTest(client).Push(ctx, nil) == nil {
						t.Fatal("stream accepted a call after failure")
					}
					return
				}
				if err != nil {
					t.Fatal(err)
				}
			}
		})
	}
}

type deliveryHook struct {
	capnp.ClientHook
	calls atomic.Int32
}

func (h *deliveryHook) TryRecvDelivery(m capnp.Method, args capnp.Struct) (bool, error) {
	if m.InterfaceID != testcapnp.StreamTest_TypeID || m.MethodID != 0 {
		return false, nil
	}
	switch h.calls.Add(1) {
	case 1:
		return true, nil
	case 2:
		return false, nil
	default:
		return true, errors.New("rejected delivery")
	}
}

func TestInlineDelivery(t *testing.T) {
	a, b := transport.NewPipe(16)
	fallback := controlledSink{make(chan struct{}, 1), make(chan error, 1)}
	fallback.end <- nil
	h := &deliveryHook{ClientHook: testcapnp.StreamTest_NewServer(fallback)}
	server := rpc.NewConn(optionalTransport{transport.New(b)}, &rpc.Options{BootstrapClient: capnp.NewClient(h)})
	defer server.Close()
	conn := rpc.NewConn(transport.New(a), nil)
	defer conn.Close()
	ctx := context.Background()
	client := conn.Bootstrap(ctx)
	defer client.Release()
	if err := client.Resolve(ctx); err != nil {
		t.Fatal(err)
	}
	lim := new(deliveryLimit)
	client.SetFlowLimiter(lim)
	for i := 1; i <= 3; i++ {
		if err := testcapnp.StreamTest(client).Push(ctx, nil); err != nil {
			t.Fatal(err)
		}
		err := client.WaitStreaming()
		if (err != nil) != (i == 3) || h.calls.Load() != int32(i) || lim.outstanding.Load() != 0 {
			t.Fatalf("call %d, dispatches %d, outstanding %d, error %v", i, h.calls.Load(), lim.outstanding.Load(), err)
		}
		if got := len(fallback.entered); got != []int{0, 1, 1}[i-1] {
			t.Fatalf("call %d, unexpected fallback count %d", i, got)
		}
	}
}
