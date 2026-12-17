package capnpapi

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"sync"
	"unsafe"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	capnp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp/server"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/proto"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/record"
)

func rebind(id uint64, methods []server.Method, handler server.Shutdowner) capnp.Client {
	for i := range methods {
		methods[i].InterfaceID = id
	}
	return capnp.NewClient(server.New(methods, handler, handler))
}

func (h *sessionHandler[C]) service(b *Bindings) proto.Session {
	if b == nil {
		return proto.Session_ServerToClient(h)
	}
	methods := proto.Session_Methods(make([]server.Method, 0, 10+len(b.methods)), h)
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
				input, cf := m.callInput(c.Args(), h.session.InputType(m.ID))
				return h.startCall(proto.Session_startCall{Call: c}, m.ID, input, cf, m)
			case "invoke":
				input, cf := m.callInput(c.Args(), h.session.InputType(m.ID))
				c.Go()
				result, err := c.AllocResults(capnp.ObjectSize{DataSize: 8, PointerCount: 1})
				if err != nil {
					return err
				}
				ac, callCtx, running := h.beginCall(ctx, m)
				if running {
					defer h.endCall(ac)
					ac.outcome = h.runCall(callCtx, m.ID, input, cf)
				}
				result.SetBit(0, ac.outcome.Negative)
				return m.writeOutcome(result, ac.outcome)
			case "event", "batch":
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
	return proto.Session(capnp.NewClient(server.New(methods, h, h)))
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

func (m *boundMethod) callInput(s capnp.Struct, t reflect.Type) (any, *acidcat.CallFailure) {
	if c := m.codec(m.Input, t); c != nil {
		v := reflect.New(t)
		if buf, off, dw, pc, depth, limit, ok := resolveRPCStruct(s, 2); ok && pc >= 1 {
			inOff, inDW, inPC, fb, err := rawReadStructPtr(buf, off+dw*8, depth, &limit)
			if err != nil {
				return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, err.Error())
			}
			if !fb {
				if inOff < 0 {
					return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, "missing record")
				}
				fb, err = c.readDirect(buf, inOff, inDW, inPC, depth-1, &limit, v.UnsafePointer(), nil, nil)
				if err != nil {
					return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, err.Error())
				}
				if !fb {
					return record.Call{Input: v.Elem().Interface(), Typed: true, Supports: m.supportsResult}, nil
				}
				v = reflect.New(t)
			}
		}
		if err := c.readPointer(s, v.Elem()); err != nil {
			return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, err.Error())
		}
		return record.Call{Input: v.Elem().Interface(), Typed: true, Supports: m.supportsResult}, nil
	}
	v, cf := m.input(s)
	return record.Call{Input: v, Supports: m.supportsResult}, cf
}

func (m *boundMethod) writeOutcome(result capnp.Struct, o acidcat.Outcome) error {
	var obj map[string]any
	switch o.Kind {
	case acidcat.OutcomeValue:
		if codec := m.resultCodec(reflect.TypeOf(o.Value)); codec != nil {
			if err := codec.writeResult(result, m.types[m.Result].size(), reflect.ValueOf(o.Value)); err == nil {
				return nil
			}
			obj = map[string]any{"callFailure": acidcat.NewCallFailure(acidcat.KindInternal, "Invalid typed outcome.")}
			break
		}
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

func (m *boundMethod) readOutcome(result capnp.Struct, dst any) acidcat.Outcome {
	if dst != nil {
		target := reflect.ValueOf(dst).Elem()
		if c := m.resultCodec(target.Type()); c != nil {
			if buf, off, dw, pc, depth, limit, ok := resolveRPCStruct(result, 3); ok && pc >= 1 {
				outOff, outDW, outPC, fb, err := rawReadStructPtr(buf, off+dw*8, depth, &limit)
				if err == nil && !fb && outOff >= 0 && outDW >= 1 && outPC >= 1 && binary.LittleEndian.Uint16(buf[outOff:]) == 0 {
					valOff, valDW, valPC, fb, err := rawReadStructPtr(buf, outOff+outDW*8, depth-1, &limit)
					if err != nil {
						return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, err.Error()))
					}
					if !fb {
						if valOff < 0 {
							return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, "missing record"))
						}
						value := reflect.New(target.Type())
						fb, err = c.readDirect(buf, valOff, valDW, valPC, depth-2, &limit, value.UnsafePointer(), nil, nil)
						if err != nil {
							return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, err.Error()))
						}
						if !fb {
							target.Set(value.Elem())
							return acidcat.Outcome{Kind: acidcat.OutcomeValue, Value: dst, Negative: dw >= 1 && buf[off]&1 != 0}
						}
					}
				}
			}
			p, err := result.Ptr(0)
			if err == nil && p.Struct().IsValid() && p.Struct().Uint16(0) == 0 {
				value := reflect.New(target.Type()).Elem()
				if err = c.readPointer(p.Struct(), value); err != nil {
					return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, err.Error()))
				}
				target.Set(value)
				return acidcat.Outcome{Kind: acidcat.OutcomeValue, Value: dst, Negative: result.Bit(0)}
			}
		}
	}
	v, err := m.readField(result, field{Type: m.Result})
	if err == nil {
		obj, _ := v.(map[string]any)
		if value, ok := obj["value"]; ok {
			return acidcat.Outcome{Kind: acidcat.OutcomeValue, Value: value, Negative: result.Bit(0)}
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
	codec := m.codec(m.Input, reflect.TypeOf(input))
	if _, ok := input.(map[string]any); !ok && codec == nil {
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
	if m.Kind == "event" || m.Kind == "batch" {
		size.DataSize = 16
		size.PointerCount += 2
	}
	var encodeErr error
	ans, release := client.SendCall(ctx, capnp.Send{Method: m.method, ArgsSize: size, PlaceArgs: func(s capnp.Struct) error {
		if m.Input != "" {
			if codec != nil {
				encodeErr = codec.writePointer(s, 0, reflect.ValueOf(input))
			} else {
				encodeErr = m.writeField(s, field{Type: m.Input, Key: "input"}, input)
			}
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
	start, startRel, err := m.send(ctx, capnp.Client(c.session), input, nil)
	if err != nil {
		return nil, err
	}

	ac := start.Field(0, nil).Client().AddRef()
	wait, waitRel := ac.SendCall(ctx, capnp.Send{Method: capnp.Method{InterfaceID: m.ifaceID, MethodID: 0}})
	return &ActiveCall{call: proto.ActiveCall(ac), waitFut: proto.ActiveCall_wait_Results_Future{Future: wait.Future()}, waitRel: waitRel, startRel: startRel, typed: m}, nil
}

func (c *Client) subscribeTyped(ctx context.Context, id string, input any, opts acidcat.SubscribeOptions, sink *clientEventSink) (*Subscription, *acidcat.CallFailure) {
	m := c.bindings.find("batch", id)
	if m == nil {
		m = c.bindings.find("event", id)
	}
	if m == nil {
		return nil, acidcat.NewCallFailure(acidcat.KindUnknownCapability, "Unknown event.")
	}
	sink.typed = m
	if sink.payload != nil {
		sink.codec = m.codec(m.data.Type, sink.payload)
		if sink.codec == nil {
			return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, "Go payload type does not match the event binding.")
		}
	}
	ans, release, err := m.send(ctx, capnp.Client(c.session), input, func(s capnp.Struct) error {
		if err := s.SetText(m.inputs(), opts.Cursor); err != nil {
			return err
		}
		if opts.MaxAgeMs != nil {
			s.SetBit(0, true)
			s.SetUint64(8, uint64(int64(*opts.MaxAgeMs)))
		}
		client := capnp.NewClient(&eventReceiver{sink: sink})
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
	out := c.invokeTyped(ctx, m, nil, nil)
	return out.Value, out.CallFailure
}

func (c *Client) invokeTyped(ctx context.Context, m *boundMethod, input, dst any) acidcat.Outcome {
	c.invoking.Add(1)
	defer c.invoking.Add(-1)
	ans, release, err := m.send(ctx, capnp.Client(c.session), input, nil)
	if err != nil {
		return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInvalidInput, err.Error()))
	}
	defer release()
	res, err := ans.Struct()
	if err != nil {
		if ctx.Err() != nil {
			return acidcat.CallFailureOutcome(acidcat.CancelledCallFailure())
		}
		return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindUnavailable, err.Error()))
	}
	return m.readOutcome(res, dst)
}

func (s *clientEventSink) decodeDirectOccurrence(buf []byte, off, dw, pc, depth int, limit *int64, block *listText, slabs *scalarSlabs, elemPtr unsafe.Pointer, elemData any, item *acidcat.Occurrence) (bool, error) {
	ptrBase := off + dw*8
	var eventID, name, ts, cursor []byte
	var fb bool
	var err error
	if pc > 0 {
		eventID, fb, err = rawReadTextBytes(buf, ptrBase, depth, limit)
		if err != nil || fb {
			return fb, err
		}
	}
	if pc > 1 {
		name, fb, err = rawReadTextBytes(buf, ptrBase+8, depth, limit)
		if err != nil || fb {
			return fb, err
		}
	}
	if pc > 2 {
		ts, fb, err = rawReadTextBytes(buf, ptrBase+16, depth, limit)
		if err != nil || fb {
			return fb, err
		}
	}
	dataIdx := int(s.typed.data.Offset)
	if dataIdx >= pc {
		return false, errors.New("missing record")
	}
	dOff, dDW, dPC, fb, err := rawReadStructPtr(buf, ptrBase+dataIdx*8, depth, limit)
	if err != nil || fb {
		return fb, err
	}
	if dOff < 0 {
		return false, errors.New("missing record")
	}
	if fb, err := s.codec.readDirect(buf, dOff, dDW, dPC, depth-1, limit, elemPtr, block, slabs); err != nil || fb {
		return fb, err
	}
	if pc > 4 {
		cursor, fb, err = rawReadTextBytes(buf, ptrBase+32, depth, limit)
		if err != nil || fb {
			return fb, err
		}
	}
	evID := block.copy(eventID)
	curStr := evID
	if !bytes.Equal(cursor, eventID) {
		curStr = block.copy(cursor)
	}
	*item = acidcat.Occurrence{
		EventID:   evID,
		Name:      block.copy(name),
		Timestamp: block.copy(ts),
		Data:      elemData,
		Cursor:    curStr,
		Truncated: dw >= 1 && buf[off]&1 != 0,
	}
	return false, nil
}

type eventReceiver struct {
	sink  *clientEventSink
	mu    sync.Mutex
	queue *server.Server
}

func (h *eventReceiver) queued() *server.Server {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.queue == nil {
		s := h.sink
		methods := proto.EventSink_Methods(make([]server.Method, 0, 3), s)
		if s.typed.Kind == "batch" {
			methods = append(methods, server.Method{Method: capnp.Method{MethodID: 2}, Impl: s.occurrences})
		}
		for i := range methods {
			methods[i].InterfaceID = s.typed.ifaceID
		}
		h.queue = server.New(methods, s, s)
	}
	return h.queue
}

func (h *eventReceiver) Send(ctx context.Context, send capnp.Send) (*capnp.Answer, capnp.ReleaseFunc) {
	return h.queued().Send(ctx, send)
}

func (h *eventReceiver) Brand() capnp.Brand { return capnp.Brand{} }
func (h *eventReceiver) String() string     { return "EventSink" }
func (h *eventReceiver) Shutdown() {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.queue != nil {
		h.queue.Shutdown()
	} else {
		h.sink.Shutdown()
	}
}

func (h *eventReceiver) TryRecvDelivery(m capnp.Method, args capnp.Struct) (bool, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	s := h.sink
	if h.queue != nil || m.InterfaceID != s.typed.ifaceID || s.codec == nil {
		return false, nil
	}
	if m.MethodID == 1 {
		return true, s.receiveEnd(proto.EventSink_end_Params(args))
	}
	s.mu.Lock()
	room := facts.CapnpEventBufferLimitDefault - s.count
	s.mu.Unlock()
	if m.MethodID == 0 && room > 0 {
		return true, s.receiveOccurrence(proto.EventSink_occurrence_Params(args))
	}
	if m.MethodID == 2 && s.typed.Kind == "batch" && room >= facts.CapnpMaxBatchSize {
		return true, s.receiveBatch(args)
	}
	return false, nil
}

func (h *eventReceiver) Recv(ctx context.Context, r capnp.Recv) capnp.PipelineCaller {
	if ok, err := h.TryRecvDelivery(r.Method, r.Args); ok {
		if err != nil {
			r.Reject(err)
		} else {
			r.Return()
		}
		r.Returner.ReleaseResults()
		return nil
	}
	return h.queued().Recv(ctx, r)
}

func (s *clientEventSink) occurrences(_ context.Context, c *server.Call) error {
	return s.receiveBatch(c.Args())
}

func (s *clientEventSink) receiveBatch(args capnp.Struct) error {
	if s.codec != nil && s.typed != nil {
		if buf, off, dw, pc, depth, limit, ok := resolveRPCStruct(args, 2); ok && pc >= 1 {
			elemAddr, count, elemDW, elemPC, fb, err := rawReadCompositeList(buf, off+dw*8, depth, &limit)
			if err != nil {
				return err
			}
			if !fb {
				if count < 1 || count > facts.CapnpMaxBatchSize {
					return errors.New("invalid occurrence batch size")
				}
				var recent [32]string
				block := listText{size: count * 64, recent: &recent}
				var slabs *scalarSlabs
				var localSlabs scalarSlabs
				if s.codec.hasOptPtrs {
					localSlabs.init(count, s.codec)
					slabs = &localSlabs
				}
				batch := reflect.MakeSlice(reflect.SliceOf(s.payload), count, count)
				batchPtr := batch.UnsafePointer()
				goStride := s.codec.goSize
				capStride := (elemDW + elemPC) * 8
				var decoded [facts.CapnpMaxBatchSize]acidcat.Occurrence
				fellBack := false
				for i := range count {
					elemPtr := unsafe.Add(batchPtr, uintptr(i)*goStride)
					fb, err := s.decodeDirectOccurrence(buf, elemAddr+i*capStride, elemDW, elemPC, depth-1, &limit, &block, slabs, elemPtr, batch.Index(i).Addr().Interface(), &decoded[i])
					if err != nil {
						s.publish(decoded[:i])
						s.finish(err)
						return err
					}
					if fb {
						fellBack = true
						break
					}
				}
				if !fellBack {
					s.publish(decoded[:count])
					return nil
				}
			}
		}
	}
	ptr, err := args.Ptr(0)
	if err != nil {
		return err
	}
	items := ptr.List()
	if items.Len() < 1 || items.Len() > facts.CapnpMaxBatchSize {
		return errors.New("invalid occurrence batch size")
	}
	var recent [32]string
	block := listText{size: items.Len() * 64, recent: &recent}
	var batch reflect.Value
	if s.codec != nil {
		batch = reflect.MakeSlice(reflect.SliceOf(s.payload), items.Len(), items.Len())
	}
	var decoded [facts.CapnpMaxBatchSize]acidcat.Occurrence
	for i := range items.Len() {
		if err := s.decode(proto.Occurrence(items.Struct(i)), &block, batch, i, &decoded[i]); err != nil {
			s.publish(decoded[:i])
			s.finish(err)
			return err
		}
	}
	s.publish(decoded[:items.Len()])
	return nil
}

type anyHeader struct {
	typ  unsafe.Pointer
	data unsafe.Pointer
}

func (m *boundMethod) measureTypedBatch(items []acidcat.Occurrence) (*recordCodec, int, bool) {
	if len(items) == 0 || items[0].Data == nil {
		return nil, 0, false
	}
	firstHdr := *(*anyHeader)(unsafe.Pointer(&items[0].Data))
	firstV := reflect.ValueOf(items[0].Data)
	if !firstV.IsValid() {
		return nil, 0, false
	}
	var elemType reflect.Type
	isPtr := firstV.Kind() == reflect.Pointer
	if isPtr {
		if firstV.IsNil() {
			return nil, 0, false
		}
		elemType = firstV.Type().Elem()
	} else {
		elemType = firstV.Type()
	}
	codec := m.codec(m.data.Type, elemType)
	if codec == nil {
		return nil, 0, false
	}
	const occurrenceBytes = 48
	total := len(items) * occurrenceBytes
	if len(items) > 1 {
		total += 8
	}
	for i := range items {
		occ := &items[i]
		if occ.EventID != "" {
			if len(occ.EventID) >= (1<<29)-1 {
				return nil, 0, false
			}
			total += alignedTextSize(len(occ.EventID))
		}
		if occ.Name != "" {
			if len(occ.Name) >= (1<<29)-1 {
				return nil, 0, false
			}
			total += alignedTextSize(len(occ.Name))
		}
		if occ.Timestamp != "" {
			if len(occ.Timestamp) >= (1<<29)-1 {
				return nil, 0, false
			}
			total += alignedTextSize(len(occ.Timestamp))
		}
		if occ.Cursor != "" {
			if len(occ.Cursor) >= (1<<29)-1 {
				return nil, 0, false
			}
			total += alignedTextSize(len(occ.Cursor))
		}
		if occ.Data == nil {
			return nil, 0, false
		}
		hdr := *(*anyHeader)(unsafe.Pointer(&occ.Data))
		if hdr.typ != firstHdr.typ {
			return nil, 0, false
		}
		var base unsafe.Pointer
		if isPtr {
			if hdr.data == nil {
				return nil, 0, false
			}
			base = hdr.data
		} else {
			base = valuePtr(reflect.ValueOf(occ.Data))
		}
		n, err := codec.measure(base)
		if err != nil {
			return nil, 0, false
		}
		total += n
	}
	return codec, total, true
}

func (m *boundMethod) writeTypedBatchDirect(s capnp.Struct, codec *recordCodec, items []acidcat.Occurrence, totalBytes int) error {
	seg := s.Segment()
	arena, ok := seg.Message().Arena.(*capnp.SingleSegmentArena)
	if !ok {
		if len(items) == 1 {
			o, err := proto.EventSink_occurrence_Params(s).NewOccurrence()
			if err != nil {
				return err
			}
			return writeOccurrence(o, items[0], m, structPointers(capnp.Struct(o)))
		}
		list, err := m.occurrenceList(seg, items)
		if err != nil {
			return err
		}
		return s.SetPtr(0, list.ToPtr())
	}
	ptrOff := structPointers(s)
	_, addr, err := arena.Allocate(capnp.Size(totalBytes), seg.Message(), seg)
	if err != nil {
		return err
	}
	buf := seg.Data()
	const occurrenceBytes = 48
	var elemStart, cur int
	if len(items) == 1 {
		elemStart = int(addr)
		cur = elemStart + occurrenceBytes
		clear(buf[elemStart:cur])
		putStructPtr(buf, ptrOff, elemStart, 1, 5)
	} else {
		tagOff := int(addr)
		elemStart = tagOff + 8
		cur = elemStart + len(items)*occurrenceBytes
		putCompositeTag(buf, tagOff, len(items), 1, 5)
		clear(buf[elemStart:cur])
		putCompositeListPtr(buf, ptrOff, tagOff, len(items)*6)
	}
	dataOffset := int(m.data.Offset) * 8
	for i := range items {
		if name := items[i].Name; name != "" {
			cur = writeTextInto(buf, elemStart+i*occurrenceBytes+16, cur, name)
		}
	}
	for i := range items {
		occ := &items[i]
		ptr := elemStart + i*occurrenceBytes + 8
		if occ.Timestamp != "" {
			cur = writeTextInto(buf, ptr+16, cur, occ.Timestamp)
		}
		if occ.EventID != "" {
			cur = writeTextInto(buf, ptr, cur, occ.EventID)
		}
		if occ.Cursor != "" {
			cur = writeTextInto(buf, ptr+32, cur, occ.Cursor)
		}
	}
	isPtr := reflect.ValueOf(items[0].Data).Kind() == reflect.Pointer
	for i := range items {
		occ := &items[i]
		occOff := elemStart + i*occurrenceBytes
		occPtrBase := occOff + 8
		if occ.Truncated {
			buf[occOff] |= 1
		}
		var base unsafe.Pointer
		if isPtr {
			base = (*anyHeader)(unsafe.Pointer(&occ.Data)).data
		} else {
			base = valuePtr(reflect.ValueOf(occ.Data))
		}
		dataOff := cur
		cur += codec.structBytes
		clear(buf[dataOff:cur])
		cur, err = codec.writeInto(buf, dataOff, cur, base)
		if err != nil {
			return err
		}
		putStructPtr(buf, occPtrBase+dataOffset, dataOff, codec.dataWords, codec.ptrCount)
	}
	return nil
}

func (m *boundMethod) sendOccurrences(sink capnp.Client, items []acidcat.Occurrence, limit int) error {
	method := capnp.Method{InterfaceID: m.ifaceID}
	codec, totalBytes, direct := m.measureTypedBatch(items)
	if len(items) == 1 {
		if direct {
			return sink.SendStreamCall(context.Background(), capnp.Send{Method: method, ArgsSize: capnp.ObjectSize{PointerCount: 1}, PlaceArgs: func(s capnp.Struct) error {
				return m.writeTypedBatchDirect(s, codec, items, totalBytes)
			}})
		}
		return sink.SendStreamCall(context.Background(), capnp.Send{Method: method, ArgsSize: capnp.ObjectSize{PointerCount: 1}, PlaceArgs: func(s capnp.Struct) error {
			o, err := proto.EventSink_occurrence_Params(s).NewOccurrence()
			if err != nil {
				return err
			}
			return writeOccurrence(o, items[0], m, structPointers(capnp.Struct(o)))
		}})
	}
	method.MethodID = 2
	maxBytes := uint64(min(limit, eventWindow))
	if direct {
		if uint64(totalBytes+envelopeBytes) <= maxBytes {
			return sink.SendStreamCall(context.Background(), capnp.Send{Method: method, ArgsSize: capnp.ObjectSize{PointerCount: 1}, PlaceArgs: func(s capnp.Struct) error {
				return m.writeTypedBatchDirect(s, codec, items, totalBytes)
			}})
		}
		mid := len(items) / 2
		if err := m.sendOccurrences(sink, items[:mid], limit); err != nil {
			return err
		}
		return m.sendOccurrences(sink, items[mid:], limit)
	}
	if m.flatBatchFits(items, maxBytes) {
		return sink.SendStreamCall(context.Background(), capnp.Send{Method: method, ArgsSize: capnp.ObjectSize{PointerCount: 1}, PlaceArgs: func(s capnp.Struct) error {
			list, err := m.occurrenceList(s.Segment(), items)
			if err != nil {
				return err
			}
			return s.SetPtr(0, list.ToPtr())
		}})
	}
	msg, seg := capnp.NewSingleSegmentMessage(nil)
	defer msg.Release()
	list, err := m.occurrenceList(seg, items)
	if err != nil {
		return err
	}
	n, err := msg.TotalSize()
	if err != nil {
		return err
	}
	if n+envelopeBytes > maxBytes {
		mid := len(items) / 2
		if err := m.sendOccurrences(sink, items[:mid], limit); err != nil {
			return err
		}
		return m.sendOccurrences(sink, items[mid:], limit)
	}
	return sink.SendStreamCall(context.Background(), capnp.Send{Method: method, ArgsSize: capnp.ObjectSize{PointerCount: 1}, PlaceArgs: func(s capnp.Struct) error {
		return s.SetPtr(0, list.ToPtr())
	}})
}

const envelopeBytes = 256

func (m *boundMethod) occurrenceList(seg *capnp.Segment, items []acidcat.Occurrence) (proto.Occurrence_List, error) {
	list, err := proto.NewOccurrence_List(seg, int32(len(items)))
	if err != nil {
		return list, err
	}
	if len(items) == 0 {
		return list, nil
	}
	start, stride := listPointers(capnp.List(list), capnp.Struct(list.At(0)).Size())
	for i, occ := range items {
		if err := writeOccurrence(list.At(i), occ, m, start+i*stride); err != nil {
			return list, err
		}
	}
	return list, nil
}

func (m *boundMethod) payloadCodec(data any) (*recordCodec, reflect.Value) {
	v := reflect.Indirect(reflect.ValueOf(data))
	if !v.IsValid() {
		return nil, v
	}
	return m.codec(m.data.Type, v.Type()), v
}

func (m *boundMethod) supportsPayload(t reflect.Type) bool {
	codec := m.codec(m.data.Type, t)
	if codec == nil {
		return false
	}
	for _, f := range codec.fields {
		if f.child != nil {
			return false
		}
	}
	return true
}

func (m *boundMethod) flatBatchFits(items []acidcat.Occurrence, limit uint64) bool {
	l, ok := m.types[m.data.Type]
	if !ok || l.Mode != "" || l.Tag != nil {
		return false
	}
	for _, f := range l.Fields {
		if f.Extra {
			return false
		}
		switch f.Type {
		case "Text", "Bool", "Int64", "Float64", "Void":
		default:
			if m.enums[f.Type] == nil {
				return false
			}
		}
	}
	const listHeader = 24
	const occurrenceBytes = 48
	size := uint64(envelopeBytes+listHeader) + uint64(len(items))*(occurrenceBytes+8*(uint64(l.Words)+uint64(l.Pointers)))
	textBytes := func(s string) uint64 { return (uint64(len(s)) + 8) &^ 7 }
	for _, occ := range items {
		obj, ok := occ.Data.(map[string]any)
		size += textBytes(occ.EventID) + textBytes(occ.Timestamp) + textBytes(occ.Cursor) + textBytes(occ.Name)
		if ok {
			for _, f := range l.Fields {
				if f.Type == "Text" {
					s, _ := obj[f.Key].(string)
					size += textBytes(s)
				}
			}
		} else {
			codec, v := m.payloadCodec(occ.Data)
			if codec == nil {
				return false
			}
			var base unsafe.Pointer
			if v.CanAddr() {
				base = v.Addr().UnsafePointer()
			} else {
				base = valuePtr(v)
			}
			for _, tf := range codec.textOffsets {
				if tf.isNullable && !*(*bool)(unsafe.Add(base, tf.validOffset)) {
					continue
				}
				p := unsafe.Add(base, tf.byteOffset)
				if tf.isPointer {
					p = *(*unsafe.Pointer)(p)
					if p == nil {
						continue
					}
				}
				size += textBytes(*(*string)(p))
			}
		}
		if size > limit {
			return false
		}
	}
	return true
}
