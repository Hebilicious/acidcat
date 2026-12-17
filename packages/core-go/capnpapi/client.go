package capnpapi

import (
	"context"
	"encoding/json"
	"io"
	"reflect"
	"sync"
	"sync/atomic"

	capnp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp/rpc"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/proto"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

type AuthStatus struct {
	Refused bool
	Refusal AuthRefusal
}

type Client struct {
	bindings           *Bindings
	conn               *rpc.Conn
	bootstrap          capnp.Client
	session            proto.Session
	authRel            capnp.ReleaseFunc
	authDone           chan struct{}
	cancellableInvokes map[string]bool
	authStatus         AuthStatus
	authErr            error
	chunkBytes         int

	closeOnce sync.Once
	handles   atomic.Bool
	invoking  atomic.Int64
}

func NewClient(conn io.ReadWriteCloser, opts DialOptions) *Client {
	if opts.invalidFraming() {
		panic("select one Zstandard mode on an unpacked TCP or Unix stream")
	}
	return newClient(newStreamTransport(conn, opts.Limits, opts.Packed, opts.Zstd, opts.ZstdStream), opts)
}

func newClient(tr rpc.Transport, opts DialOptions) *Client {
	chunkBytes := opts.ChunkBytes
	if chunkBytes <= 0 {
		chunkBytes = facts.CapnpAttachmentChunkBytesDefault
	}
	conn := rpc.NewConn(tr, nil)
	boot := conn.Bootstrap(context.Background())

	c := &Client{
		conn:       conn,
		bootstrap:  boot,
		authDone:   make(chan struct{}),
		chunkBytes: chunkBytes,
	}

	mode := opts.Mode
	if mode == "" {
		mode = ModeGate
	}
	c.bindings = opts.Bindings
	if mode == ModeDirect {
		c.session = proto.Session(boot.AddRef())
		close(c.authDone)
		return c
	}

	gate := proto.Gate(boot.AddRef())
	fut, rel := gate.Authenticate(context.Background(), func(p proto.Gate_authenticate_Params) error {
		if err := p.SetBearerToken(opts.BearerToken); err != nil {
			return err
		}
		if len(opts.Metadata) > 0 {
			list, err := p.NewMetadata(int32(len(opts.Metadata)))
			if err != nil {
				return err
			}
			for i, h := range opts.Metadata {
				_ = list.At(i).SetName(h.Name)
				_ = list.At(i).SetValue(h.Value)
			}
		}
		return nil
	})
	c.session = fut.Session().AddRef()
	// Pipelined session calls can still read the authentication result after it resolves.
	c.authRel = rel

	go func() {
		defer close(c.authDone)
		defer gate.Release()
		res, err := fut.Struct()
		if err != nil {
			c.authErr = err
			return
		}
		if res.Refused() {
			ref, _ := res.Refusal()
			msg, _ := ref.Message_()
			c.authStatus = AuthStatus{
				Refused: true,
				Refusal: AuthRefusal{Status: ref.Status(), Message: msg},
			}
			return
		}
		if c.bindings != nil {
			ids, err := res.CancellableInvokes()
			if err != nil {
				return
			}
			if ids.Len() > 0 {
				c.cancellableInvokes = make(map[string]bool, ids.Len())
				for i := range ids.Len() {
					id, err := ids.At(i)
					if err != nil {
						c.cancellableInvokes = nil
						return
					}
					c.cancellableInvokes[id] = true
				}
			}
		}
	}()
	return c
}

func (c *Client) Authenticate(ctx context.Context) (AuthStatus, error) {
	select {
	case <-c.authDone:
		return c.authStatus, c.authErr
	case <-ctx.Done():
		return AuthStatus{}, ctx.Err()
	}
}

func (c *Client) Capabilities(ctx context.Context) ([]acidcat.CapabilityAvailability, *acidcat.CallFailure) {
	fut, rel := c.session.ListCapabilities(ctx, nil)
	defer rel()
	res, err := fut.Struct()
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindUnavailable, err.Error())
	}
	list, err := res.Capabilities()
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindInternal, err.Error())
	}
	out := make([]acidcat.CapabilityAvailability, 0, list.Len())
	for i := 0; i < list.Len(); i++ {
		item := list.At(i)
		id, _ := item.Id()
		avail, _ := item.Availability()
		reason, _ := avail.Reason()
		out = append(out, acidcat.CapabilityAvailability{
			ID: id,
			Availability: acidcat.Availability{
				Available: avail.Available(),
				Reason:    reason,
			},
		})
	}
	return out, nil
}

func (c *Client) ListEvents(ctx context.Context) ([]string, *acidcat.CallFailure) {
	fut, rel := c.session.ListEvents(ctx, nil)
	defer rel()
	res, err := fut.Struct()
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindUnavailable, err.Error())
	}
	list, err := res.Events()
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindInternal, err.Error())
	}
	out := make([]string, 0, list.Len())
	for i := 0; i < list.Len(); i++ {
		id, _ := list.At(i).Id()
		out = append(out, id)
	}
	return out, nil
}

type ActiveCall struct {
	typed    *boundMethod
	call     proto.ActiveCall
	waitFut  proto.ActiveCall_wait_Results_Future
	waitRel  capnp.ReleaseFunc
	startRel capnp.ReleaseFunc
	relOnce  sync.Once
}

func (a *ActiveCall) release() {
	a.relOnce.Do(func() {
		a.waitRel()
		a.call.Release()
		a.startRel()
	})
}

func (a *ActiveCall) Wait(ctx context.Context) acidcat.Outcome {
	return a.waitInto(nil)
}

func (a *ActiveCall) waitInto(dst any) acidcat.Outcome {
	defer a.release()
	res, err := a.waitFut.Struct()
	if err != nil {
		return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, err.Error()))
	}
	if a.typed != nil {
		return a.typed.readOutcome(capnp.Struct(res), dst)
	}
	out, err := res.Outcome()
	if err != nil {
		return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, err.Error()))
	}
	switch out.Which() {
	case proto.Outcome_Which_value:
		raw, err := out.Value()
		if err != nil {
			return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, err.Error()))
		}
		var val any
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &val); err != nil {
				return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, err.Error()))
			}
		}
		return acidcat.Outcome{Kind: acidcat.OutcomeValue, Value: val, Negative: res.Negative()}
	case proto.Outcome_Which_failure:
		raw, err := out.Failure()
		if err != nil {
			return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, err.Error()))
		}
		var val any
		if len(raw) > 0 {
			if err := json.Unmarshal(raw, &val); err != nil {
				return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, err.Error()))
			}
		}
		return acidcat.FailureOutcome(val)
	case proto.Outcome_Which_callFailure:
		cf, err := out.CallFailure()
		if err != nil {
			return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, err.Error()))
		}
		return acidcat.CallFailureOutcome(readCallFailure(cf))
	default:
		return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, "Unknown Outcome arm."))
	}
}

func (a *ActiveCall) Cancel(ctx context.Context) error {
	if m := a.typed; m != nil {
		fut, rel := capnp.Client(a.call).SendCall(ctx, capnp.Send{Method: capnp.Method{InterfaceID: m.ifaceID, MethodID: 1}})
		defer rel()
		_, err := fut.Struct()
		return err
	}
	fut, rel := a.call.Cancel(ctx, nil)
	defer rel()
	_, err := fut.Struct()
	return err
}

func (a *ActiveCall) Drop() {
	a.release()
}

func (c *Client) StartCall(id string, input any) (*ActiveCall, error) {
	c.handles.Store(true)
	if c.bindings != nil {
		return c.startTyped(id, input)
	}
	var encoded []byte
	var err error
	if input != nil {
		encoded, err = json.Marshal(input)
		if err != nil {
			return nil, err
		}
	}
	startFut, startRel := c.session.StartCall(context.Background(), func(p proto.Session_startCall_Params) error {
		if err := p.SetId(id); err != nil {
			return err
		}
		return p.SetInput(encoded)
	})
	callCap := startFut.Call().AddRef()
	waitFut, waitRel := callCap.Wait(context.Background(), nil)
	return &ActiveCall{
		call:     callCap,
		waitFut:  waitFut,
		waitRel:  waitRel,
		startRel: startRel,
	}, nil
}

func (c *Client) Invoke(ctx context.Context, id string, input any) acidcat.Outcome {
	return c.invoke(ctx, id, input, nil)
}

func (c *Client) InvokeInto(ctx context.Context, id string, input, dst any) acidcat.Outcome {
	if v := reflect.ValueOf(dst); v.Kind() != reflect.Pointer || v.IsNil() {
		return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInvalidInput, "Expected an output pointer."))
	}
	out := c.invoke(ctx, id, input, dst)
	if out.Kind == acidcat.OutcomeValue && out.Value != dst {
		target := reflect.ValueOf(dst).Elem()
		decoded := reflect.New(target.Type())
		if err := acidcat.Decode(out.Value, decoded.Interface()); err != nil {
			return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInternal, err.Error()))
		}
		target.Set(decoded.Elem())
		out.Value = dst
	}
	return out
}

func (c *Client) canDropResult(id string) bool {
	select {
	case <-c.authDone:
		return c.cancellableInvokes[id]
	default:
		return false
	}
}

func (c *Client) invoke(ctx context.Context, id string, input, dst any) acidcat.Outcome {
	if ctx.Err() != nil {
		return acidcat.CallFailureOutcome(acidcat.CancelledCallFailure())
	}
	if c.bindings != nil && (ctx.Done() == nil || c.canDropResult(id)) {
		if m := c.bindings.find("invoke", id); m != nil {
			return c.invokeTyped(ctx, m, input, dst)
		}
	}
	active, err := c.StartCall(id, input)
	if err != nil {
		if cf, ok := err.(*acidcat.CallFailure); ok {
			return acidcat.CallFailureOutcome(cf)
		}
		return acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindInvalidInput, err.Error()))
	}
	stop := context.AfterFunc(ctx, func() {
		_ = active.Cancel(context.Background())
	})
	defer stop()
	return active.waitInto(dst)
}

type clientEventSink struct {
	typed        *boundMethod
	payload      reflect.Type
	codec        *recordCodec
	mu           sync.Mutex
	items        *[facts.CapnpEventBufferLimitDefault]acidcat.Occurrence
	head, count  int
	waiters      int
	spaceWaiters int
	ready, space chan struct{}
	closed       bool

	endErr error
	doneCh chan struct{}
}

func newEventSink(payload reflect.Type) *clientEventSink {
	return &clientEventSink{payload: payload, ready: make(chan struct{}, 1), space: make(chan struct{}, 1), doneCh: make(chan struct{})}
}

func (s *clientEventSink) Occurrence(_ context.Context, call proto.EventSink_occurrence) error {
	return s.receiveOccurrence(call.Args())
}

func (s *clientEventSink) receiveOccurrence(args proto.EventSink_occurrence_Params) error {
	if s.codec != nil && s.typed != nil {
		if buf, off, dw, pc, depth, limit, ok := resolveRPCStruct(capnp.Struct(args), 2); ok && pc >= 1 {
			oOff, oDW, oPC, fb, err := rawReadStructPtr(buf, off+dw*8, depth, &limit)
			if err != nil {
				s.finish(err)
				return err
			}
			if !fb && oOff >= 0 {
				v := reflect.New(s.payload)
				var item acidcat.Occurrence
				fb, err = s.decodeDirectOccurrence(buf, oOff, oDW, oPC, depth-1, &limit, nil, nil, v.UnsafePointer(), v.Interface(), &item)
				if err != nil {
					s.finish(err)
					return err
				}
				if !fb {
					s.publish([]acidcat.Occurrence{item})
					return nil
				}
			}
		}
	}
	occ, err := args.Occurrence()
	if err != nil {
		return err
	}
	return s.deliver(occ, nil)
}

func (s *clientEventSink) deliver(occ proto.Occurrence, block *listText) error {
	var item acidcat.Occurrence
	if err := s.decode(occ, block, reflect.Value{}, 0, &item); err != nil {
		s.finish(err)
		return err
	}
	s.publish([]acidcat.Occurrence{item})
	return nil
}

func (s *clientEventSink) decode(occ proto.Occurrence, block *listText, batch reflect.Value, i int, item *acidcat.Occurrence) error {
	var data any
	var err error
	if m := s.typed; m != nil {
		src := capnp.Struct(occ)
		l := &m.occLayout
		read := func(i int) ([]byte, bool, error) {
			p, err := src.Ptr(uint16(i))
			return p.TextBytes(), false, err
		}
		hasMS := l.hasTimestampMsBit >= 0 && src.Bit(capnp.BitOffset(l.hasTimestampMsBit))
		var ms int64
		if hasMS {
			ms = int64(src.Uint64(capnp.DataOffset(l.timestampMsOff)))
		}
		cursorIsID := l.cursorIsEventIDBit >= 0 && src.Bit(capnp.BitOffset(l.cursorIsEventIDBit))
		if _, err = m.readMetadata(item, block, read, hasMS, ms, cursorIsID); err != nil {
			return err
		}
		item.Truncated = src.Bit(capnp.BitOffset(l.truncatedBit))
		if s.codec != nil {
			p, err := src.Ptr(uint16(l.dataPtr))
			if err != nil {
				return err
			}
			var v reflect.Value
			if batch.IsValid() {
				v = batch.Index(i).Addr()
			} else {
				v = reflect.New(s.payload)
			}
			if err := s.codec.read(p.Struct(), v.Elem(), block); err != nil {
				return err
			}
			data = v.Interface()
		} else {
			data, err = m.readField(src, m.data)
			if err != nil {
				return err
			}
		}
		item.Data = data
		return nil
	}
	eventID, _ := occ.EventIdBytes()
	name, _ := occ.NameBytes()
	ts, _ := occ.TimestampBytes()
	raw, _ := occ.Data()
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &data)
	}
	cursor, _ := occ.CursorBytes()
	*item = acidcat.Occurrence{
		EventID:   block.copy(eventID),
		Name:      block.copy(name),
		Timestamp: block.copy(ts),
		Data:      data,
		Cursor:    block.copy(cursor),
		Truncated: occ.Truncated(),
	}
	return nil
}

func notifyEvent(ch chan struct{}) {
	select {
	case ch <- struct{}{}:
	default:
	}
}

func (s *clientEventSink) publish(items []acidcat.Occurrence) {
	for len(items) > 0 {
		s.mu.Lock()
		if s.closed {
			s.mu.Unlock()
			return
		}
		if s.items == nil {
			s.items, _ = occurrencePool.buffers.Get().(*[facts.CapnpEventBufferLimitDefault]acidcat.Occurrence)
			if s.items == nil {
				s.items = new([facts.CapnpEventBufferLimitDefault]acidcat.Occurrence)
			}
		}
		if s.count == len(s.items) {
			s.spaceWaiters++
			s.mu.Unlock()
			select {
			case <-s.space:
				s.mu.Lock()
				s.spaceWaiters--
				s.mu.Unlock()
				continue
			case <-s.doneCh:
				s.mu.Lock()
				s.spaceWaiters--
				s.mu.Unlock()
				return
			}
		}
		n := min(len(items), len(s.items)-s.count)
		tail := (s.head + s.count) % len(s.items)
		first := copy(s.items[tail:], items[:n])
		copy(s.items[:], items[first:n])
		s.count += n
		if s.waiters > 0 {
			notifyEvent(s.ready)
		}
		s.mu.Unlock()
		items = items[n:]
	}
}

func (s *clientEventSink) releaseEmpty() {
	if s.closed && s.count == 0 && s.items != nil {
		occurrencePool.buffers.Put(s.items)
		s.items = nil
	}
}

func (s *clientEventSink) End(_ context.Context, call proto.EventSink_end) error {
	return s.receiveEnd(call.Args())
}

func (s *clientEventSink) receiveEnd(args proto.EventSink_end_Params) error {
	res, err := args.Result()
	if err != nil {
		return err
	}
	var endErr error
	if res.Which() == proto.SubscriptionEnd_Which_callFailure {
		cf, _ := res.CallFailure()
		endErr = readCallFailure(cf)
	}
	s.finish(endErr)
	return nil
}

func (s *clientEventSink) Shutdown() {
	s.finish(nil)
}

func (s *clientEventSink) finish(err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.closed {
		s.closed = true
		s.releaseEmpty()
		s.endErr = err
		close(s.doneCh)
	}
}

type Subscription struct {
	sink   *clientEventSink
	handle proto.SubscriptionHandle
	once   sync.Once
}

func (s *Subscription) Next(ctx context.Context) (acidcat.Occurrence, bool) {
	q := s.sink
	for {
		q.mu.Lock()
		if q.count > 0 {
			item := q.items[q.head]
			q.items[q.head] = acidcat.Occurrence{}
			q.head++
			if q.head == len(q.items) {
				q.head = 0
			}
			if q.spaceWaiters > 0 {
				notifyEvent(q.space)
			}
			q.count--
			if q.count > 0 && q.waiters > 0 {
				notifyEvent(q.ready)
			} else if q.count == 0 && q.closed {
				q.releaseEmpty()
			}
			q.mu.Unlock()
			return item, true
		}
		closed := q.closed
		if closed {
			q.mu.Unlock()
			return acidcat.Occurrence{}, false
		}
		q.waiters++
		q.mu.Unlock()
		select {
		case <-q.ready:
			q.mu.Lock()
			q.waiters--
			q.mu.Unlock()
		case <-q.doneCh:
			q.mu.Lock()
			q.waiters--
			q.mu.Unlock()
		case <-ctx.Done():
			q.mu.Lock()
			q.waiters--
			q.mu.Unlock()
			return acidcat.Occurrence{}, false
		}
	}
}

func (s *Subscription) Err() error {
	<-s.sink.doneCh
	return s.sink.endErr
}

func (s *Subscription) Cancel(ctx context.Context) error {
	var err error
	s.once.Do(func() {
		if s.handle.IsValid() {
			select {
			case <-s.sink.doneCh:
				s.handle.Release()
				return
			default:
			}
			iface := uint64(proto.SubscriptionHandle_TypeID)
			if s.sink.typed != nil {
				iface = s.sink.typed.handle
			}
			fut, rel := capnp.Client(s.handle).SendCall(ctx, capnp.Send{Method: capnp.Method{InterfaceID: iface}})
			_, err = fut.Struct()
			rel()
			s.handle.Release()
		}
		s.sink.finish(nil)
	})
	return err
}

func SubscribeAs[P any](ctx context.Context, c *Client, id string, input any, opts acidcat.SubscribeOptions) (*Subscription, *acidcat.CallFailure) {
	if c.bindings == nil {
		return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, "Typed subscriptions require generated bindings.")
	}
	return c.subscribe(ctx, id, input, opts, reflect.TypeFor[P]())
}

func (c *Client) Subscribe(ctx context.Context, id string, input any, opts acidcat.SubscribeOptions) (*Subscription, *acidcat.CallFailure) {
	return c.subscribe(ctx, id, input, opts, nil)
}

func (c *Client) subscribe(ctx context.Context, id string, input any, opts acidcat.SubscribeOptions, payload reflect.Type) (*Subscription, *acidcat.CallFailure) {
	c.handles.Store(true)
	sink := newEventSink(payload)
	if c.bindings != nil {
		return c.subscribeTyped(ctx, id, input, opts, sink)
	}
	var encoded []byte
	var err error
	if input != nil {
		encoded, err = json.Marshal(input)
		if err != nil {
			return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, err.Error())
		}
	}
	fut, rel := c.session.Subscribe(ctx, func(p proto.Session_subscribe_Params) error {
		if err := p.SetId(id); err != nil {
			return err
		}
		if err := p.SetInput(encoded); err != nil {
			return err
		}
		if opts.Cursor != "" {
			if err := p.SetCursor(opts.Cursor); err != nil {
				return err
			}
		}
		if opts.MaxAgeMs != nil {
			p.SetHasMaxAgeMs(true)
			p.SetMaxAgeMs(int64(*opts.MaxAgeMs))
		}
		return p.SetSink(proto.EventSink_ServerToClient(sink))
	})
	defer rel()
	return sink.subscription(fut)
}

func (sink *clientEventSink) subscription(fut proto.Session_subscribe_Results_Future) (*Subscription, *acidcat.CallFailure) {
	res, err := fut.Struct()
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindUnavailable, err.Error())
	}
	sr, err := res.Result()
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindInternal, err.Error())
	}
	if sr.Which() == proto.SubscribeResult_Which_callFailure {
		cf, _ := sr.CallFailure()
		return nil, readCallFailure(cf)
	}
	handle := sr.Handle().AddRef()
	return &Subscription{sink: sink, handle: handle}, nil
}

func (c *Client) StateValue(ctx context.Context, id string) (any, *acidcat.CallFailure) {
	if c.bindings != nil {
		return c.typedState(ctx, id)
	}
	fut, rel := c.session.GetState(ctx, func(p proto.Session_getState_Params) error {
		return p.SetId(id)
	})
	defer rel()
	res, err := fut.Struct()
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindUnavailable, err.Error())
	}
	sr, err := res.Result()
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindInternal, err.Error())
	}
	if sr.Which() == proto.StateResult_Which_callFailure {
		cf, _ := sr.CallFailure()
		return nil, readCallFailure(cf)
	}
	raw, err := sr.Value()
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindInternal, err.Error())
	}
	var val any
	if err := json.Unmarshal(raw, &val); err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindInternal, err.Error())
	}
	return val, nil
}

func (c *Client) RegisterAttachment(ctx context.Context, name, mediaType, sha256 string, body io.Reader) (acidcat.AttachmentMeta, *acidcat.CallFailure) {
	c.handles.Store(true)
	fut, rel := c.session.RegisterAttachment(ctx, func(p proto.Session_registerAttachment_Params) error {
		_ = p.SetName(name)
		_ = p.SetMediaType(mediaType)
		if sha256 != "" {
			_ = p.SetSha256(sha256)
		}
		return nil
	})
	res, err := fut.Struct()
	if err != nil {
		rel()
		return acidcat.AttachmentMeta{}, acidcat.NewCallFailure(acidcat.KindUnavailable, err.Error())
	}
	wr, err := res.Result()
	if err != nil {
		rel()
		return acidcat.AttachmentMeta{}, acidcat.NewCallFailure(acidcat.KindInternal, err.Error())
	}
	if wr.Which() == proto.AttachmentWriteResult_Which_callFailure {
		cf, _ := wr.CallFailure()
		out := readCallFailure(cf)
		rel()
		return acidcat.AttachmentMeta{}, out
	}
	writer := wr.Writer().AddRef()
	rel()
	defer writer.Release()

	buf := make([]byte, c.chunkBytes)
	for {
		n, readErr := body.Read(buf)
		if n > 0 {
			chunk := append([]byte(nil), buf[:n]...)
			if err := writer.Write(ctx, func(p proto.AttachmentWriter_write_Params) error {
				return p.SetChunk(chunk)
			}); err != nil {
				return acidcat.AttachmentMeta{}, acidcat.NewCallFailure(acidcat.KindUnavailable, err.Error())
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			_, abortRel := writer.Abort(context.Background(), nil)
			abortRel()
			return acidcat.AttachmentMeta{}, acidcat.NewCallFailure(acidcat.KindInternal, readErr.Error())
		}
	}
	if err := writer.WaitStreaming(); err != nil {
		return acidcat.AttachmentMeta{}, acidcat.NewCallFailure(acidcat.KindUnavailable, err.Error())
	}
	finFut, finRel := writer.Finish(ctx, nil)
	defer finRel()
	finRes, err := finFut.Struct()
	if err != nil {
		return acidcat.AttachmentMeta{}, acidcat.NewCallFailure(acidcat.KindUnavailable, err.Error())
	}
	mr, err := finRes.Result()
	if err != nil {
		return acidcat.AttachmentMeta{}, acidcat.NewCallFailure(acidcat.KindInternal, err.Error())
	}
	if mr.Which() == proto.AttachmentMetaResult_Which_callFailure {
		cf, _ := mr.CallFailure()
		return acidcat.AttachmentMeta{}, readCallFailure(cf)
	}
	m, _ := mr.Meta()
	return readAttachmentMeta(m), nil
}

type capnpAttachmentReader struct {
	att        proto.Attachment
	chunkBytes uint32
	pending    []byte
	eof        bool
	closed     bool
}

func (r *capnpAttachmentReader) Read(p []byte) (int, error) {
	if len(r.pending) == 0 {
		if r.eof {
			return 0, io.EOF
		}
		fut, rel := r.att.Read(context.Background(), func(params proto.Attachment_read_Params) error {
			params.SetMaxBytes(r.chunkBytes)
			return nil
		})
		res, err := fut.Struct()
		if err != nil {
			rel()
			return 0, err
		}
		chunk, err := res.Chunk()
		done := res.Done()
		if err != nil {
			rel()
			return 0, err
		}
		r.pending = append([]byte(nil), chunk...)
		r.eof = done
		rel()
		if len(r.pending) == 0 && r.eof {
			return 0, io.EOF
		}
	}
	n := copy(p, r.pending)
	r.pending = r.pending[n:]
	return n, nil
}

func (r *capnpAttachmentReader) Close() error {
	if !r.closed {
		r.closed = true
		r.att.Release()
	}
	return nil
}

func (c *Client) OpenAttachment(ctx context.Context, handle string) (*acidcat.Attachment, *acidcat.CallFailure) {
	c.handles.Store(true)
	fut, rel := c.session.OpenAttachment(ctx, func(p proto.Session_openAttachment_Params) error {
		return p.SetHandle(handle)
	})
	res, err := fut.Struct()
	if err != nil {
		rel()
		return nil, acidcat.NewCallFailure(acidcat.KindUnavailable, err.Error())
	}
	or, err := res.Result()
	if err != nil {
		rel()
		return nil, acidcat.NewCallFailure(acidcat.KindInternal, err.Error())
	}
	if or.Which() == proto.AttachmentOpenResult_Which_callFailure {
		cf, _ := or.CallFailure()
		out := readCallFailure(cf)
		rel()
		return nil, out
	}
	attCap := or.Attachment().AddRef()
	rel()

	metaFut, metaRel := attCap.Meta(ctx, nil)
	metaRes, err := metaFut.Struct()
	if err != nil {
		metaRel()
		attCap.Release()
		return nil, acidcat.NewCallFailure(acidcat.KindUnavailable, err.Error())
	}
	m, _ := metaRes.Meta()
	meta := readAttachmentMeta(m)
	metaRel()

	return &acidcat.Attachment{
		AttachmentMeta: meta,
		Body: &capnpAttachmentReader{
			att:        attCap,
			chunkBytes: uint32(c.chunkBytes),
		},
	}, nil
}

func (c *Client) ReleaseAttachment(ctx context.Context, handle string) error {
	fut, rel := c.session.ReleaseAttachment(ctx, func(p proto.Session_releaseAttachment_Params) error {
		return p.SetHandle(handle)
	})
	defer rel()
	_, err := fut.Struct()
	return err
}

func (c *Client) Close(ctx context.Context) error {
	var err error
	c.closeOnce.Do(func() {
		if c.session.IsValid() {
			if c.handles.Load() || c.invoking.Load() != 0 {
				fut, rel := c.session.Close(ctx, nil)
				_, _ = fut.Struct()
				rel()
			}
			c.session.Release()
		}
		if c.bootstrap.IsValid() {
			c.bootstrap.Release()
		}
		if c.conn != nil {
			err = c.conn.Close()
		}
		if c.authRel != nil {
			<-c.authDone
			c.authRel()
		}
	})
	return err
}

func (c *Client) Observe(ctx context.Context) (*acidcat.CapabilityUpdates, *acidcat.CallFailure) {
	c.handles.Store(true)
	var cancelHandle func()
	updates, push, end := acidcat.NewCapabilityUpdates(func() {
		if cancelHandle != nil {
			cancelHandle()
		}
	})
	sink := &clientWatchSink{push: push, end: end}
	fut, rel := c.session.WatchCapabilities(ctx, func(p proto.Session_watchCapabilities_Params) error {
		return p.SetSink(proto.CapabilityWatchSink_ServerToClient(sink))
	})
	defer rel()
	res, err := fut.Struct()
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindUnavailable, err.Error())
	}
	sr, err := res.Result()
	if err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindInternal, err.Error())
	}
	if sr.Which() == proto.SubscribeResult_Which_callFailure {
		cf, _ := sr.CallFailure()
		return nil, readCallFailure(cf)
	}
	handle := sr.Handle().AddRef()
	var once sync.Once
	cancelHandle = func() {
		once.Do(func() {
			if handle.IsValid() {
				cfut, crel := handle.Cancel(context.Background(), nil)
				_, _ = cfut.Struct()
				crel()
				handle.Release()
			}
		})
	}
	return updates, nil
}

type clientWatchSink struct {
	push func(acidcat.CapabilityUpdate)
	end  func(*acidcat.CallFailure)
}

func (s *clientWatchSink) Update(_ context.Context, call proto.CapabilityWatchSink_update) error {
	up, err := call.Args().Update()
	if err != nil {
		return err
	}
	switch up.Which() {
	case proto.CapabilityUpdate_Which_availability:
		list, err := up.Availability()
		if err != nil {
			return err
		}
		caps := make([]acidcat.CapabilityAvailability, 0, list.Len())
		for i := 0; i < list.Len(); i++ {
			item := list.At(i)
			id, _ := item.Id()
			avail, _ := item.Availability()
			reason, _ := avail.Reason()
			caps = append(caps, acidcat.CapabilityAvailability{
				ID: id,
				Availability: acidcat.Availability{
					Available: avail.Available(),
					Reason:    reason,
				},
			})
		}
		s.push(acidcat.CapabilityUpdate{
			Type:         facts.HTTPCapabilityUpdateTypes[0],
			Capabilities: caps,
		})
	case proto.CapabilityUpdate_Which_state:
		st, err := up.State()
		if err != nil {
			return err
		}
		id, _ := st.Id()
		raw, _ := st.Value()
		var val any
		if len(raw) > 0 {
			_ = json.Unmarshal(raw, &val)
		}
		s.push(acidcat.CapabilityUpdate{
			Type:  facts.HTTPCapabilityUpdateTypes[1],
			ID:    id,
			Value: val,
		})
	}
	return nil
}

func (s *clientWatchSink) End(_ context.Context, call proto.CapabilityWatchSink_end) error {
	res, err := call.Args().Result()
	if err != nil {
		return err
	}
	var cf *acidcat.CallFailure
	if res.Which() == proto.SubscriptionEnd_Which_callFailure {
		rawCF, _ := res.CallFailure()
		cf = readCallFailure(rawCF)
	}
	s.end(cf)
	return nil
}

func (s *clientWatchSink) Shutdown() {
	s.end(nil)
}

// Provider adapts a Cap'n Proto client to acidcat.ObservableProvider and acidcat.AttachmentProvider.
func (c *Client) Provider() acidcat.ObservableProvider {
	return &clientProvider{client: c}
}

type clientProvider struct {
	client *Client
}

func (p *clientProvider) Capabilities(ctx context.Context) ([]acidcat.CapabilityAvailability, *acidcat.CallFailure) {
	return p.client.Capabilities(ctx)
}

func (p *clientProvider) Invoke(ctx context.Context, id string, input any) acidcat.Outcome {
	return p.client.Invoke(ctx, id, input)
}

func (p *clientProvider) Subscribe(ctx context.Context, id string, input any, opts acidcat.SubscribeOptions) (*acidcat.Occurrences, *acidcat.CallFailure) {
	sub, cf := p.client.Subscribe(ctx, id, input, opts)
	if cf != nil {
		return nil, cf
	}
	subCtx, cancel := context.WithCancel(context.Background())
	occs, push, end, markEnded := acidcat.NewOccurrencesFromForward(func() {
		cancel()
		_ = sub.Cancel(context.Background())
	})
	go func() {
		defer markEnded()
		for {
			occ, ok := sub.Next(subCtx)
			if !ok {
				break
			}
			push(occ, facts.CapnpEventBufferLimitDefault)
		}
		if err := sub.Err(); err != nil {
			if cfErr, ok := err.(*acidcat.CallFailure); ok {
				end(cfErr)
				return
			}
			end(acidcat.NewCallFailure(acidcat.KindInternal, err.Error()))
			return
		}
		end(nil)
	}()
	return occs, nil
}

func (p *clientProvider) StateValue(ctx context.Context, id string) (any, *acidcat.CallFailure) {
	return p.client.StateValue(ctx, id)
}

func (p *clientProvider) Observe(ctx context.Context) (*acidcat.CapabilityUpdates, *acidcat.CallFailure) {
	return p.client.Observe(ctx)
}

func (p *clientProvider) AttachmentStore() acidcat.AttachmentStore {
	return &clientAttachmentStore{client: p.client}
}

type clientAttachmentStore struct {
	client *Client
}

func (s *clientAttachmentStore) Put(ctx context.Context, input acidcat.StorePutInput) (acidcat.AttachmentMeta, error) {
	meta, cf := s.client.RegisterAttachment(ctx, input.Name, input.MediaType, input.ExpectedSHA256, input.Body)
	if cf != nil {
		return acidcat.AttachmentMeta{}, cf
	}
	return meta, nil
}

func (s *clientAttachmentStore) Get(ctx context.Context, handle, _ string) (*acidcat.Attachment, error) {
	att, cf := s.client.OpenAttachment(ctx, handle)
	if cf != nil {
		return nil, cf
	}
	return att, nil
}

func (s *clientAttachmentStore) Head(ctx context.Context, handle, _ string) (*acidcat.AttachmentMeta, error) {
	att, cf := s.client.OpenAttachment(ctx, handle)
	if cf != nil {
		return nil, cf
	}
	meta := att.AttachmentMeta
	_ = att.Body.Close()
	return &meta, nil
}

func (s *clientAttachmentStore) Keep(_ context.Context, _, _ string) (bool, error) {
	return false, nil
}

func (s *clientAttachmentStore) Delete(ctx context.Context, handle, _ string, _ bool) error {
	return s.client.ReleaseAttachment(ctx, handle)
}

func readAttachmentMeta(m proto.AttachmentMeta) acidcat.AttachmentMeta {
	handle, _ := m.Handle()
	name, _ := m.Name()
	media, _ := m.MediaType()
	out := acidcat.AttachmentMeta{
		Handle:    handle,
		Name:      name,
		MediaType: media,
		Size:      int64(m.Size()),
	}
	if m.HasEtag() {
		out.ETag, _ = m.Etag()
	}
	if m.HasSha256() {
		out.SHA256, _ = m.Sha256()
	}
	return out
}
