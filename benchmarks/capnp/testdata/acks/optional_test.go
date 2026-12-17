package rpc_test

import (
	"context"
	"testing"

	"capnproto.org/go/capnp/v3/rpc"
	"capnproto.org/go/capnp/v3/rpc/transport"
	"capnproto.org/go/capnp/v3/server"
	rpccp "capnproto.org/go/capnp/v3/std/capnp/rpc"
)

type optionalTransport struct{ transport.Transport }

func (optionalTransport) OptionalFinish() {}

func TestOptionalFinishReuse(t *testing.T) {
	left, right := transport.NewPipe(4)
	peer := transport.New(right)
	defer peer.Close()
	srv := newServer(func(context.Context, *server.Call) error { return nil }, nil)
	conn := rpc.NewConn(optionalTransport{transport.New(left)}, &rpc.Options{BootstrapClient: srv})
	defer conn.Close()
	send := func(m *rpcMessage) {
		t.Helper()
		if err := sendMessage(context.Background(), peer, m); err != nil {
			t.Fatal(err)
		}
	}
	check := func(id uint32, optional bool) {
		t.Helper()
		in, err := peer.RecvMessage()
		if err != nil {
			t.Fatal(err)
		}
		defer in.Release()
		if in.Message().Which() != rpccp.Message_Which_return {
			t.Fatal(in.Message().Which())
		}
		r, err := in.Message().Return()
		if err != nil || r.AnswerId() != id || r.Which() != rpccp.Return_Which_results || r.NoFinishNeeded() != optional {
			t.Fatalf("return %v, %v", r, err)
		}
	}
	send(&rpcMessage{Which: rpccp.Message_Which_bootstrap, Bootstrap: &rpcBootstrap{QuestionID: 1}})
	check(1, false)
	for i := 0; i < 3; i++ {
		send(&rpcMessage{Which: rpccp.Message_Which_call, Call: &rpcCall{QuestionID: 2, InterfaceID: interfaceID, MethodID: methodID, Target: rpcMessageTarget{Which: rpccp.MessageTarget_Which_promisedAnswer, PromisedAnswer: &rpcPromisedAnswer{QuestionID: 1}}}})
		check(2, true)
		if i == 1 {
			send(&rpcMessage{Which: rpccp.Message_Which_finish, Finish: &rpcFinish{QuestionID: 2, ReleaseResultCaps: true}})
		}
	}
}
