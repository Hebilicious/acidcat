package capnpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	capnp "capnproto.org/go/capnp/v3"
	"capnproto.org/go/capnp/v3/server"
	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/proto"
)

func rebind(id uint64, methods []server.Method, handler server.Shutdowner) capnp.Client {
	for i := range methods {
		methods[i].InterfaceID = id
	}
	return capnp.NewClient(server.New(methods, handler, handler))
}

func (h *sessionHandler[C]) typedService(b *Bindings) capnp.Client {
	methods := make([]server.Method, 0, len(b.methods))
	for i := range b.methods {
		m := &b.methods[i]
		methods = append(methods, server.Method{Method: m.method, Impl: func(ctx context.Context, c *server.Call) error {
			switch m.Kind {
			case "state":
				result, err := c.AllocResults(capnp.ObjectSize{PointerCount: 1})
				if err != nil {
					return err
				}
				value, cf := h.session.StateValue(ctx, m.ID)
				if cf != nil {
					return m.writeOutcome(result, acidcat.CallFailureOutcome(cf))
				}
				return m.writeOutcome(result, acidcat.ValueOutcome(value))
			case "call":
				input, cf := m.input(c.Args())
				return h.startCall(proto.Session_startCall{Call: c}, m.ID, input, cf, m)
			case "event":
				args := c.Args()
				input, cf := m.input(args)
				cursor, err := args.Ptr(m.inputs())
				if err != nil {
					return err
				}
				sink, err := args.Ptr(m.inputs() + 1)
				if err != nil {
					return err
				}
				return h.subscribe(proto.Session_subscribe{Call: c}, m.ID, input, cf, cursor.Text(), args.Bit(0), int64(args.Uint64(8)), proto.EventSink(sink.Interface().Client().AddRef()), m)
			}
			return errors.New("unknown service method")
		}})
	}
	return capnp.NewClient(server.New(methods, h, h))
}

func (m *boundMethod) inputs() uint16 {
	if m.Input == "" {
		return 0
	}
	return 1
}

func (m *boundMethod) input(s capnp.Struct) (any, *acidcat.CallFailure) {
	if m.Input == "" {
		return map[string]any{}, nil
	}
	v, err := m.readField(s, field{Type: m.Input, Key: "input"})
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, err.Error())
	}
	return v, nil
}

func (m *boundMethod) writeOutcome(result capnp.Struct, o acidcat.Outcome) error {
	var obj map[string]any
	switch o.Kind {
	case acidcat.OutcomeValue:
		obj = map[string]any{"value": o.Value}
	case acidcat.OutcomeFailure:
		obj = map[string]any{"failure": o.Failure}
	default:
		obj = map[string]any{"callFailure": o.CallFailure}
	}
	f := field{Type: m.Result}
	if err := m.writeField(result, f, obj); err != nil {
		return m.writeField(result, f, map[string]any{"callFailure": acidcat.NewCallFailure(acidcat.KindInternal, "Invalid typed outcome.")})
	}
	return nil
}

func (m *boundMethod) readOutcome(result capnp.Struct) acidcat.Outcome {
	v, err := m.readField(result, field{Type: m.Result})
	if err == nil {
		obj, _ := v.(map[string]any)
		if value, ok := obj["value"]; ok {
			return acidcat.ValueOutcome(value)
		}
		if fail, ok := obj["failure"]; ok {
			return acidcat.FailureOutcome(fail)
		}
		if cf, ok := obj["callFailure"].(*acidcat.CallFailure); ok {
			return acidcat.CallFailureOutcome(cf)
		}
	}
	return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, "Invalid typed outcome."))
}

func (m *boundMethod) send(ctx context.Context, client capnp.Client, input any, extra func(capnp.Struct) error) (*capnp.Answer, capnp.ReleaseFunc, error) {
	if input == nil {
		input = map[string]any{}
	}
	if _, ok := input.(map[string]any); !ok {
		raw, err := json.Marshal(input)
		if err != nil {
			return nil, nil, err
		}
		input = nil
		if err := json.Unmarshal(raw, &input); err != nil {
			return nil, nil, err
		}
	}
	size := capnp.ObjectSize{PointerCount: m.inputs()}
	if m.Kind == "event" {
		size.DataSize = 16
		size.PointerCount += 2
	}
	var encodeErr error
	ans, release := client.SendCall(ctx, capnp.Send{Method: m.method, ArgsSize: size, PlaceArgs: func(s capnp.Struct) error {
		if m.Input != "" {
			encodeErr = m.writeField(s, field{Type: m.Input, Key: "input"}, input)
			if encodeErr != nil {
				return encodeErr
			}
		}
		if extra != nil {
			return extra(s)
		}
		return nil
	}})
	if encodeErr != nil {
		release()
		return nil, nil, encodeErr
	}
	return ans, release, nil
}

func (c *Client) startTyped(id string, input any) (*ActiveCall, error) {
	m := c.bindings.find("call", id)
	if m == nil {
		return nil, acidcat.NewCallFailure(acidcat.KindUnknownCapability, fmt.Sprintf("Unknown capability %s.", id))
	}
	ctx := context.Background()
	start, startRel, err := m.send(ctx, c.bootstrap, input, nil)
	if err != nil {
		return nil, err
	}

	ac := start.Field(0, nil).Client().AddRef()
	wait, waitRel := ac.SendCall(ctx, capnp.Send{Method: capnp.Method{InterfaceID: m.ifaceID, MethodID: 0}})
	return &ActiveCall{call: proto.ActiveCall(ac), waitFut: proto.ActiveCall_wait_Results_Future{Future: wait.Future()}, waitRel: waitRel, startRel: startRel, typed: m}, nil
}

func (c *Client) subscribeTyped(ctx context.Context, id string, input any, opts acidcat.SubscribeOptions, sink *clientEventSink) (*Subscription, *acidcat.CallFailure) {
	m := c.bindings.find("event", id)
	if m == nil {
		return nil, acidcat.NewCallFailure(acidcat.KindUnknownCapability, "Unknown event.")
	}
	sink.typed = m
	ans, release, err := m.send(ctx, c.bootstrap, input, func(s capnp.Struct) error {
		if err := s.SetText(m.inputs(), opts.Cursor); err != nil {
			return err
		}
		if opts.MaxAgeMs != nil {
			s.SetBit(0, true)
			s.SetUint64(8, uint64(int64(*opts.MaxAgeMs)))
		}
		client := rebind(m.ifaceID, proto.EventSink_Methods(nil, sink), sink)
		ref := capnp.NewInterface(s.Segment(), s.Message().CapTable().Add(client))
		return s.SetPtr(m.inputs()+1, ref.ToPtr())
	})
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, err.Error())
	}
	defer release()
	return sink.subscription(proto.Session_subscribe_Results_Future{Future: ans.Future()})
}

func (c *Client) typedState(ctx context.Context, id string) (any, *acidcat.CallFailure) {
	m := c.bindings.find("state", id)
	if m == nil {
		return nil, acidcat.NewCallFailure(acidcat.KindUnknownCapability, "Unknown state.")
	}
	ans, release := c.bootstrap.SendCall(ctx, capnp.Send{Method: m.method})
	defer release()
	res, err := ans.Struct()
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindUnavailable, err.Error())
	}
	out := m.readOutcome(res)
	return out.Value, out.CallFailure
}
