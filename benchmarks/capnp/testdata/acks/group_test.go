package rpc

import (
	"context"
	"errors"
	"io"
	"testing"

	"capnproto.org/go/capnp/v3/exp/spsc"
)

type failedGroup struct{ flushed bool }

func (*failedGroup) BeginGroup()       {}
func (g *failedGroup) EndGroup() error { g.flushed = true; return io.ErrClosedPipe }

func TestWriteGroupFailure(t *testing.T) {
	q := spsc.New[asyncSend]()
	c := &Conn{sendRx: &q.Rx}
	g := new(failedGroup)
	sent, done, released := 0, 0, 0
	item := func(i int, want error) asyncSend {
		return asyncSend{
			send: func() error {
				if sent != i || g.flushed {
					t.Fatal("send order", i)
				}
				sent++
				if want == context.Canceled {
					return want
				}
				return nil
			},
			onSent: func(err error) {
				if !g.flushed || done != i || !errors.Is(err, want) {
					t.Fatalf("callback %d: %v", i, err)
				}
				done++
			},
			release: func() {
				if done != i+1 || released != i {
					t.Fatal("release order", i)
				}
				released++
			},
		}
	}
	q.Tx.Send(item(2, io.ErrClosedPipe))
	err := c.sendGroup(g, item(0, io.ErrClosedPipe), item(1, context.Canceled))
	if err != io.ErrClosedPipe || released != 3 {
		t.Fatalf("flush %v, released %d", err, released)
	}
}
