package capnpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	capnp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp/flowcontrol"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp/rpc"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/proto"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/record"
)

type Mode string

const (
	ModeGate   Mode = "gate"
	ModeDirect Mode = "direct"
)

type Header struct {
	Name  string
	Value string
}

type AuthRequest struct {
	BearerToken string
	Metadata    []Header
}

type AuthRefusal struct {
	Status  uint16
	Message string
}

type AttachmentsOptions struct {
	Store        acidcat.AttachmentStore
	MaximumBytes int64
	Owner        func(auth *AuthRequest) string
}

type ServerOptions[C any] struct {
	Bindings        *Bindings
	Target          string
	Mode            Mode
	Context         C
	Authenticate    func(ctx context.Context, req AuthRequest) (C, *AuthRefusal, error)
	ReleaseContext  func(C)
	Limits          Limits
	BufferLimit     int
	AuthTimeout     time.Duration
	DisableAuthTime bool
	ChunkBytes      int
	Attachments     *AttachmentsOptions
}

type Server[C any] struct {
	app                *acidcat.Application[C]
	options            ServerOptions[C]
	store              acidcat.AttachmentStore
	cancellableInvokes []string
	sessionOpts        []acidcat.SessionOption

	mu       sync.Mutex
	closing  bool
	sessions map[*sessionHandler[C]]struct{}
	conns    map[*rpc.Conn]struct{}
}

func NewServer[C any](app *acidcat.Application[C], options ServerOptions[C]) *Server[C] {
	if options.Target == "" {
		options.Target = "api"
	}
	if options.Mode == "" {
		options.Mode = ModeGate
	}
	if options.BufferLimit <= 0 {
		options.BufferLimit = facts.CapnpEventBufferLimitDefault
	}
	if options.ChunkBytes <= 0 {
		options.ChunkBytes = facts.CapnpAttachmentChunkBytesDefault
	}
	if !options.DisableAuthTime && options.AuthTimeout == 0 {
		options.AuthTimeout = time.Duration(facts.CapnpAuthTimeoutMsDefault) * time.Millisecond
	}
	var store acidcat.AttachmentStore
	if options.Attachments != nil {
		if options.Attachments.Store != nil {
			store = options.Attachments.Store
		} else {
			store = acidcat.NewMemoryAttachmentStore()
		}
	}
	var cancellable []string
	if b := options.Bindings; b != nil {
		for i := range b.methods {
			m := &b.methods[i]
			if m.Kind == "invoke" && app.CanDropResult(options.Target, m.ID) {
				cancellable = append(cancellable, m.ID)
			}
		}
	}
	sessionOpts := []acidcat.SessionOption{acidcat.WithBufferLimit(options.BufferLimit)}
	if store != nil {
		sessionOpts = append(sessionOpts, acidcat.WithAttachmentStore(store), acidcat.WithReleaseAttachmentsOnClose(true))
	}
	return &Server[C]{
		app:                app,
		options:            options,
		store:              store,
		cancellableInvokes: cancellable,
		sessionOpts:        sessionOpts,
		sessions:           map[*sessionHandler[C]]struct{}{},
		conns:              map[*rpc.Conn]struct{}{},
	}
}

func (s *Server[C]) CloseGracefully(ctx context.Context) {
	s.mu.Lock()
	s.closing = true
	sessions := make([]*sessionHandler[C], 0, len(s.sessions))
	for sh := range s.sessions {
		sessions = append(sessions, sh)
	}
	conns := make([]*rpc.Conn, 0, len(s.conns))
	for c := range s.conns {
		conns = append(conns, c)
	}
	s.mu.Unlock()

	var wg sync.WaitGroup
	for _, sh := range sessions {
		wg.Add(1)
		go func(h *sessionHandler[C]) {
			defer wg.Done()
			h.closeGracefully(ctx)
		}(sh)
	}
	wg.Wait()

	for _, c := range conns {
		_ = c.Close()
	}
}

func (s *Server[C]) serveTransport(tr rpc.Transport) {
	s.mu.Lock()
	if s.closing {
		s.mu.Unlock()
		_ = tr.Close()
		return
	}
	s.mu.Unlock()

	var bootstrap capnp.Client
	var gate *gateHandler[C]
	if s.options.Mode == ModeDirect {
		sh := s.openSession(s.options.Context, nil)
		bootstrap = capnp.Client(sh.service(s.options.Bindings))
	} else {
		gate = &gateHandler[C]{server: s}
		bootstrap = capnp.Client(proto.Gate_ServerToClient(gate))
	}

	conn := rpc.NewConn(tr, &rpc.Options{BootstrapClient: bootstrap})
	s.mu.Lock()
	s.conns[conn] = struct{}{}
	s.mu.Unlock()

	var authTimer *time.Timer
	if gate != nil && !s.options.DisableAuthTime && s.options.AuthTimeout > 0 {
		authTimer = time.AfterFunc(s.options.AuthTimeout, func() {
			if !gate.isAuthenticated() {
				_ = conn.Close()
			}
		})
	}

	<-conn.Done()
	if authTimer != nil {
		authTimer.Stop()
	}
	s.mu.Lock()
	delete(s.conns, conn)
	s.mu.Unlock()
}

func (s *Server[C]) openSession(appCtx C, auth *AuthRequest) *sessionHandler[C] {
	opts := s.sessionOpts
	if s.store != nil && s.options.Attachments != nil && s.options.Attachments.Owner != nil {
		if owner := s.options.Attachments.Owner(auth); owner != "" {
			opts = append(append([]acidcat.SessionOption(nil), opts...), acidcat.WithAttachmentOwner(owner))
		}
	}
	sess := acidcat.OpenSession(s.app, s.options.Target, appCtx, opts...)
	sh := &sessionHandler[C]{
		server:  s,
		session: sess,
		appCtx:  appCtx,
	}
	s.mu.Lock()
	s.sessions[sh] = struct{}{}
	s.mu.Unlock()
	return sh
}

type gateHandler[C any] struct {
	server *Server[C]
	mu     sync.Mutex
	authed bool
}

func (g *gateHandler[C]) isAuthenticated() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.authed
}

func (g *gateHandler[C]) Authenticate(ctx context.Context, call proto.Gate_authenticate) error {
	g.mu.Lock()
	if g.authed {
		g.mu.Unlock()
		return errors.New("session already authenticated on this connection")
	}
	g.authed = true
	g.mu.Unlock()

	token, err := call.Args().BearerToken()
	if err != nil {
		return err
	}
	metaList, err := call.Args().Metadata()
	if err != nil {
		return err
	}
	var headers []Header
	if metaList.Len() > 0 {
		headers = make([]Header, 0, metaList.Len())
		for i := 0; i < metaList.Len(); i++ {
			h := metaList.At(i)
			name, _ := h.Name()
			val, _ := h.Value()
			headers = append(headers, Header{Name: name, Value: val})
		}
	}
	req := AuthRequest{BearerToken: token, Metadata: headers}

	appCtx := g.server.options.Context
	var refusal *AuthRefusal
	if g.server.options.Authenticate != nil {
		appCtx, refusal, err = g.server.options.Authenticate(ctx, req)
		if err != nil {
			return err
		}
	}

	res, err := call.AllocResults()
	if err != nil {
		return err
	}
	if refusal != nil {
		res.SetRefused(true)
		ref, err := res.NewRefusal()
		if err != nil {
			return err
		}
		ref.SetStatus(refusal.Status)
		_ = ref.SetMessage_(refusal.Message)
		return nil
	}

	sh := g.server.openSession(appCtx, &req)
	res.SetRefused(false)
	if ids := g.server.cancellableInvokes; len(ids) > 0 {
		list, err := res.NewCancellableInvokes(int32(len(ids)))
		if err != nil {
			sh.closeImmediate()
			return err
		}
		for i, id := range ids {
			if err := list.Set(i, id); err != nil {
				sh.closeImmediate()
				return err
			}
		}
	}
	if err := res.SetSession(sh.service(g.server.options.Bindings)); err != nil {
		sh.closeImmediate()
		return err
	}
	return nil
}

type activeSub struct {
	stopGracefully func()
	cancel         func()
}

type sessionHandler[C any] struct {
	server  *Server[C]
	session *acidcat.Session[C]
	appCtx  C

	mu          sync.Mutex
	closing     bool
	closed      bool
	activeSubs  map[*activeSub]struct{}
	activeCalls map[*activeCallHandler]struct{}
	closeWG     sync.WaitGroup
}

func (h *sessionHandler[C]) Shutdown() {
	h.closeImmediate()
}

func (h *sessionHandler[C]) closeGracefully(ctx context.Context) {
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return
	}
	h.closing = true
	subs := make([]*activeSub, 0, len(h.activeSubs))
	for sub := range h.activeSubs {
		subs = append(subs, sub)
	}
	calls := make([]*activeCallHandler, 0, len(h.activeCalls))
	for c := range h.activeCalls {
		calls = append(calls, c)
	}
	h.mu.Unlock()

	for _, sub := range subs {
		sub.stopGracefully()
	}
	for _, c := range calls {
		c.cancel()
	}
	done := make(chan struct{})
	go func() {
		h.closeWG.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-ctx.Done():
	}

	h.finishClose()
}

func (h *sessionHandler[C]) closeImmediate() {
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return
	}
	h.closing = true
	subs := make([]*activeSub, 0, len(h.activeSubs))
	for sub := range h.activeSubs {
		subs = append(subs, sub)
	}
	calls := make([]*activeCallHandler, 0, len(h.activeCalls))
	for c := range h.activeCalls {
		calls = append(calls, c)
	}
	h.mu.Unlock()

	for _, sub := range subs {
		sub.cancel()
	}
	for _, c := range calls {
		c.cancel()
	}
	h.finishClose()
}

func (h *sessionHandler[C]) finishClose() {
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return
	}
	h.closed = true
	h.mu.Unlock()

	h.session.Close()
	if h.server.options.ReleaseContext != nil {
		h.server.options.ReleaseContext(h.appCtx)
	}
	h.server.mu.Lock()
	delete(h.server.sessions, h)
	h.server.mu.Unlock()
}

func (h *sessionHandler[C]) ListCapabilities(ctx context.Context, call proto.Session_listCapabilities) error {
	caps, cf := h.session.Capabilities(ctx)
	if cf != nil {
		return errors.New(cf.Message)
	}
	res, err := call.AllocResults()
	if err != nil {
		return err
	}
	list, err := res.NewCapabilities(int32(len(caps)))
	if err != nil {
		return err
	}
	catalogCaps, _ := h.session.Catalog()["capabilities"].(map[string]any)
	for i, item := range caps {
		writeCapabilityInfo(list.At(i), item, catalogCaps)
	}
	return nil
}

func (h *sessionHandler[C]) ListEvents(_ context.Context, call proto.Session_listEvents) error {
	ids := h.session.EventIDs()
	res, err := call.AllocResults()
	if err != nil {
		return err
	}
	list, err := res.NewEvents(int32(len(ids)))
	if err != nil {
		return err
	}
	for i, id := range ids {
		_ = list.At(i).SetId(id)
	}
	return nil
}

type activeCallHandler struct {
	typed   *boundMethod
	cancel  context.CancelFunc
	done    chan struct{}
	outcome acidcat.Outcome
}

func (a *activeCallHandler) Wait(ctx context.Context, call proto.ActiveCall_wait) error {
	call.Go()
	select {
	case <-a.done:
	case <-ctx.Done():
		a.cancel()
		return ctx.Err()
	}
	res, err := call.AllocResults()
	if err != nil {
		return err
	}
	res.SetNegative(a.outcome.Negative)
	if a.typed != nil {
		return a.typed.writeOutcome(capnp.Struct(res), a.outcome)
	}
	out, err := res.NewOutcome()
	if err != nil {
		return err
	}
	return writeOutcome(out, a.outcome)
}

func (a *activeCallHandler) Cancel(_ context.Context, _ proto.ActiveCall_cancel) error {
	a.cancel()
	return nil
}

func (a *activeCallHandler) Shutdown() {
	select {
	case <-a.done:
	default:
		a.cancel()
	}
}

func (h *sessionHandler[C]) StartCall(_ context.Context, call proto.Session_startCall) error {
	id, err := call.Args().Id()
	if err != nil {
		return err
	}
	rawInput, err := call.Args().Input()
	if err != nil {
		return err
	}
	input, cf := decodeJSONInput(rawInput)
	return h.startCall(call, id, input, cf, nil)
}

func (h *sessionHandler[C]) beginCall(ctx context.Context, m *boundMethod) (*activeCallHandler, context.Context, bool) {
	callCtx, cancelFn := context.WithCancel(ctx)
	ac := &activeCallHandler{
		typed:  m,
		cancel: cancelFn,
		done:   make(chan struct{}),
	}

	h.mu.Lock()
	closing := h.closing
	if !closing {
		if h.activeCalls == nil {
			h.activeCalls = map[*activeCallHandler]struct{}{}
		}
		h.activeCalls[ac] = struct{}{}
		h.closeWG.Add(1)
	}
	h.mu.Unlock()

	if closing {
		ac.outcome = acidcat.CallFailureOutcome(acidcat.NewCallFailure(acidcat.KindCancelled, "Session is closing."))
		cancelFn()
		close(ac.done)
	}
	return ac, callCtx, !closing
}

func (h *sessionHandler[C]) endCall(ac *activeCallHandler) {
	ac.cancel()
	close(ac.done)
	h.mu.Lock()
	delete(h.activeCalls, ac)
	h.mu.Unlock()
	h.closeWG.Done()
}

func (h *sessionHandler[C]) runCall(ctx context.Context, id string, input any, cf *acidcat.CallFailure) acidcat.Outcome {
	if cf != nil {
		return acidcat.CallFailureOutcome(cf)
	}
	return h.session.Invoke(ctx, id, input)
}

func (h *sessionHandler[C]) startCall(call proto.Session_startCall, id string, input any, cf *acidcat.CallFailure, m *boundMethod) error {
	ac, callCtx, running := h.beginCall(context.Background(), m)
	if running {
		go func() {
			defer h.endCall(ac)
			ac.outcome = h.runCall(callCtx, id, input, cf)
		}()
	}
	res, err := call.AllocResults()
	if err != nil {
		ac.cancel()
		return err
	}
	if m != nil {
		return res.SetCall(proto.ActiveCall(rebind(m.ifaceID, proto.ActiveCall_Methods(nil, ac), ac)))
	}
	return res.SetCall(proto.ActiveCall_ServerToClient(ac))
}

type subHandleServer struct {
	cancelFn func()
}

func (s *subHandleServer) Cancel(_ context.Context, _ proto.SubscriptionHandle_cancel) error {
	s.cancelFn()
	return nil
}

func (s *subHandleServer) Shutdown() {
	s.cancelFn()
}

type ringPool[T any] struct{ buffers sync.Pool }

var occurrencePool ringPool[acidcat.Occurrence]
var updatePool ringPool[acidcat.CapabilityUpdate]

type ringPump[T any] struct {
	batch       int
	pool        *ringPool[T]
	mu          sync.Mutex
	cond        *sync.Cond
	limit       int
	items       []T
	head, count int
	truncated   bool
	ended       bool
	endFailure  *acidcat.CallFailure
	cancelled   bool
	done        chan struct{}
}

func newRingPump[T any](pool *ringPool[T], limit, batch int, sendItem func([]T, bool) error, sendEnd func(*acidcat.CallFailure) error) *ringPump[T] {
	if limit < 1 {
		limit = 1
	}
	p := &ringPump[T]{
		batch: batch,
		pool:  pool,
		limit: limit,
		done:  make(chan struct{}),
	}
	p.cond = sync.NewCond(&p.mu)
	go func() {
		defer close(p.done)
		var stackBuf [facts.CapnpMaxBatchSize]T
		var items []T
		if batch <= len(stackBuf) {
			items = stackBuf[:]
		}
		for {
			p.mu.Lock()
			for !p.cancelled && p.count == 0 && !p.ended {
				p.cond.Wait()
			}
			if !p.cancelled && p.batch > 1 && p.count > 0 && p.count < p.batch && !p.ended {
				p.mu.Unlock()
				runtime.Gosched()
				p.mu.Lock()
			}
			if p.cancelled {
				p.mu.Unlock()
				return
			}
			if p.count > 0 {
				if items == nil {
					items = make([]T, min(batch, p.limit))
				}
				items = items[:min(p.count, batch)]
				p.take(items)
				trunc := p.truncated
				p.truncated = false
				p.mu.Unlock()
				if err := sendItem(items, trunc); err != nil {
					p.cancel()
					return
				}
				clear(items)
				if len(items) > 1 {
					runtime.Gosched()
				}
				continue
			}
			p.releaseItems()
			endFail := p.endFailure
			p.mu.Unlock()
			_ = sendEnd(endFail)
			return
		}
	}()
	return p
}

func (p *ringPump[T]) take(dst []T) {
	n := copy(dst, p.items[p.head:])
	clear(p.items[p.head : p.head+n])
	tail := copy(dst[n:], p.items)
	clear(p.items[:tail])
	p.head = (p.head + len(dst)) % len(p.items)
	p.count -= len(dst)
}

func (p *ringPump[T]) releaseItems() {
	if cap(p.items) == facts.CapnpEventBufferLimitDefault {
		clear(p.items)
		p.pool.buffers.Put((*[facts.CapnpEventBufferLimitDefault]T)(p.items[:cap(p.items)]))
	}
	p.items = nil
}

func (p *ringPump[T]) grow() {
	if p.count == 0 && p.limit >= facts.CapnpEventBufferLimitDefault {
		if buf, ok := p.pool.buffers.Get().(*[facts.CapnpEventBufferLimitDefault]T); ok {
			p.items = buf[:]
			return
		}
	}
	size := min(p.limit, max(8, 2*p.count))
	items := make([]T, size)
	n := copy(items, p.items[p.head:])
	copy(items[n:], p.items[:p.head])
	p.releaseItems()
	p.items = items
	p.head = 0
}

func (p *ringPump[T]) push(item T) {
	p.mu.Lock()
	if !p.cancelled && !p.ended {
		if p.count == p.limit {
			p.items[p.head] = item
			p.head = (p.head + 1) % p.limit
			p.truncated = true
		} else {
			if p.count == len(p.items) {
				p.grow()
			}
			p.items[(p.head+p.count)%len(p.items)] = item
			p.count++
			if p.batch > 1 && p.count == p.batch {
				p.mu.Unlock()
				runtime.Gosched()
				return
			}
		}
		if p.count == 1 {
			p.cond.Signal()
		}
	}
	p.mu.Unlock()
}

func (p *ringPump[T]) finish(failure *acidcat.CallFailure) {
	p.mu.Lock()
	if !p.cancelled && !p.ended {
		p.ended = true
		p.endFailure = failure
		p.cond.Signal()
	}
	p.mu.Unlock()
}

func (p *ringPump[T]) cancel() {
	p.mu.Lock()
	if !p.cancelled {
		p.cancelled = true
		p.releaseItems()
		p.head, p.count = 0, 0
		p.cond.Signal()
	}
	p.mu.Unlock()
}

func (p *ringPump[T]) wait() {
	<-p.done
}

func (h *sessionHandler[C]) Subscribe(_ context.Context, call proto.Session_subscribe) error {
	args := call.Args()
	id, err := args.Id()
	if err != nil {
		return err
	}
	rawInput, err := args.Input()
	if err != nil {
		return err
	}

	cursor, _ := args.Cursor()
	hasMaxAge := args.HasMaxAgeMs()
	maxAge := args.MaxAgeMs()
	sink := args.Sink().AddRef()
	input, cf := decodeJSONInput(rawInput)
	return h.subscribe(call, id, input, cf, cursor, hasMaxAge, maxAge, sink, nil)
}

const eventWindow = 64 * 1024

type eventLimiter struct{ flowcontrol.FlowLimiter }

func (eventLimiter) DeliveryWindow() {}

func (l eventLimiter) StartMessage(ctx context.Context, size uint64) (func(), error) {
	return l.FlowLimiter.StartMessage(ctx, min(size, eventWindow))
}

func (h *sessionHandler[C]) subscribe(call proto.Session_subscribe, id string, input any, cf *acidcat.CallFailure, cursor string, hasMaxAge bool, maxAge int64, sink proto.EventSink, m *boundMethod) error {
	sinkClient := capnp.Client(sink)
	sinkClient.SetFlowLimiter(eventLimiter{flowcontrol.NewFixedLimiter(eventWindow)})

	failSub := func(cf *acidcat.CallFailure) error {
		sink.Release()
		res, err := call.AllocResults()
		if err != nil {
			return err
		}
		sr, err := res.NewResult()
		if err != nil {
			return err
		}
		outCF, err := sr.NewCallFailure()
		if err != nil {
			return err
		}
		writeCallFailure(outCF, cf)
		return nil
	}

	h.mu.Lock()
	closing := h.closing
	h.mu.Unlock()
	if closing {
		return failSub(acidcat.NewCallFailure(acidcat.KindCancelled, "Session is closing."))
	}
	if !sink.IsValid() {
		return failSub(acidcat.NewCallFailure(acidcat.KindInvalidInput, "Missing EventSink capability."))
	}

	if cf != nil {
		return failSub(cf)
	}

	subOpts := acidcat.SubscribeOptions{}
	if cursor != "" {
		subOpts.Cursor = cursor
	}
	if hasMaxAge {
		if maxAge < 0 {
			return failSub(acidcat.NewCallFailure(acidcat.KindInvalidInput, "maxAgeMs must be a non-negative integer."))
		}
		v := float64(maxAge)
		subOpts.MaxAgeMs = &v
	}

	subCtx, subCancel := context.WithCancel(context.Background())
	batch := 1
	if m != nil && m.Kind == "batch" {
		batch = facts.CapnpMaxBatchSize
	}
	pump := newRingPump(&occurrencePool,
		h.server.options.BufferLimit,
		batch, func(items []acidcat.Occurrence, wasTruncated bool) error {
			occ := &items[0]
			if wasTruncated {
				occ.Truncated = true
			}
			if m != nil {
				return m.sendOccurrences(sinkClient, items, h.server.options.Limits.resolved().MaxMessageBytes)
			}
			return sink.Occurrence(context.Background(), func(p proto.EventSink_occurrence_Params) error {
				o, err := p.NewOccurrence()
				if err != nil {
					return err
				}
				return writeOccurrence(o, *occ, nil, structPointers(capnp.Struct(o)))
			})
		},
		func(failure *acidcat.CallFailure) error {
			if err := sink.WaitStreaming(); err != nil {
				return err
			}
			iface := uint64(proto.EventSink_TypeID)
			if m != nil {
				iface = m.ifaceID
			}
			err := sinkClient.SendStreamCall(context.Background(), capnp.Send{Method: capnp.Method{InterfaceID: iface, MethodID: 1}, ArgsSize: capnp.ObjectSize{PointerCount: 1}, PlaceArgs: func(s capnp.Struct) error {
				p := proto.EventSink_end_Params(s)
				end, err := p.NewResult()
				if err != nil {
					return err
				}
				if failure == nil {
					end.SetComplete()
					return nil
				}
				cfOut, err := end.NewCallFailure()
				if err != nil {
					return err
				}
				writeCallFailure(cfOut, failure)
				return nil
			}})
			if err != nil {
				return err
			}
			return sinkClient.WaitStreaming()
		},
	)

	var once sync.Once
	var entry *activeSub
	var occsPtr atomic.Pointer[acidcat.Occurrences]
	cleanup := func() {
		once.Do(func() {
			subCancel()
			if o := occsPtr.Load(); o != nil {
				o.Cancel()
			}
			h.mu.Lock()
			delete(h.activeSubs, entry)
			h.mu.Unlock()
			sink.Release()
		})
	}

	entry = &activeSub{
		stopGracefully: func() {
			subCancel()
			if o := occsPtr.Load(); o != nil {
				o.Cancel()
			}
			pump.finish(nil)
			pump.wait()
			cleanup()
		},
		cancel: func() {
			pump.cancel()
			cleanup()
		},
	}

	h.mu.Lock()
	if h.activeSubs == nil {
		h.activeSubs = map[*activeSub]struct{}{}
	}
	h.activeSubs[entry] = struct{}{}
	h.mu.Unlock()

	stream := record.Stream[acidcat.Occurrence]{
		Input: input,
		Push:  pump.push,
		OnEnd: func(subErr error) {
			defer cleanup()
			if subErr != nil {
				var cfErr *acidcat.CallFailure
				if errors.As(subErr, &cfErr) {
					pump.finish(acidcat.NewCallFailure(acidcat.KindInternal, cfErr.Message))
				} else {
					pump.finish(acidcat.NewCallFailure(acidcat.KindInternal, "Subscription failed."))
				}
			} else {
				pump.finish(nil)
			}
			pump.wait()
		},
	}
	if m != nil {
		stream.Supports = m.supportsPayload
	}
	occs, startFail := h.session.Subscribe(subCtx, id, stream, subOpts)
	if startFail != nil {
		h.mu.Lock()
		delete(h.activeSubs, entry)
		h.mu.Unlock()
		pump.cancel()
		subCancel()
		return failSub(startFail)
	}
	occsPtr.Store(occs)

	res, err := call.AllocResults()
	if err != nil {
		entry.cancel()
		return err
	}
	sr, err := res.NewResult()
	if err != nil {
		entry.cancel()
		return err
	}
	handler := &subHandleServer{cancelFn: entry.cancel}
	if m != nil {
		return sr.SetHandle(proto.SubscriptionHandle(rebind(m.handle, proto.SubscriptionHandle_Methods(nil, handler), handler)))
	}
	return sr.SetHandle(proto.SubscriptionHandle_ServerToClient(handler))
}

func (h *sessionHandler[C]) GetState(ctx context.Context, call proto.Session_getState) error {
	id, err := call.Args().Id()
	if err != nil {
		return err
	}
	res, err := call.AllocResults()
	if err != nil {
		return err
	}
	st, err := res.NewResult()
	if err != nil {
		return err
	}

	h.mu.Lock()
	closing := h.closing
	h.mu.Unlock()
	if closing {
		cf, err := st.NewCallFailure()
		if err != nil {
			return err
		}
		writeCallFailure(cf, acidcat.NewCallFailure(acidcat.KindCancelled, "Session is closing."))
		return nil
	}

	val, cf := h.session.StateValue(ctx, id)
	if cf != nil {
		outCF, err := st.NewCallFailure()
		if err != nil {
			return err
		}
		writeCallFailure(outCF, cf)
		return nil
	}
	encoded, err := json.Marshal(val)
	if err != nil {
		outCF, err := st.NewCallFailure()
		if err != nil {
			return err
		}
		writeCallFailure(outCF, acidcat.NewCallFailure(acidcat.KindInternal, "Failed to encode state."))
		return nil
	}
	return st.SetValue(encoded)
}

func (h *sessionHandler[C]) WatchCapabilities(_ context.Context, call proto.Session_watchCapabilities) error {
	sink := call.Args().Sink().AddRef()
	failWatch := func(cf *acidcat.CallFailure) error {
		sink.Release()
		res, err := call.AllocResults()
		if err != nil {
			return err
		}
		sr, err := res.NewResult()
		if err != nil {
			return err
		}
		outCF, err := sr.NewCallFailure()
		if err != nil {
			return err
		}
		writeCallFailure(outCF, cf)
		return nil
	}

	h.mu.Lock()
	closing := h.closing
	h.mu.Unlock()
	if closing {
		return failWatch(acidcat.NewCallFailure(acidcat.KindCancelled, "Session is closing."))
	}
	if !sink.IsValid() {
		return failWatch(acidcat.NewCallFailure(acidcat.KindInvalidInput, "Missing CapabilityWatchSink capability."))
	}

	watchCtx, watchCancel := context.WithCancel(context.Background())
	updates, cf := h.session.Observe(watchCtx)
	if cf != nil {
		watchCancel()
		return failWatch(cf)
	}
	catalogCaps, _ := h.session.Catalog()["capabilities"].(map[string]any)

	pump := newRingPump(&updatePool,
		h.server.options.BufferLimit,
		1, func(items []acidcat.CapabilityUpdate, _ bool) error {
			u := items[0]
			return sink.Update(context.Background(), func(p proto.CapabilityWatchSink_update_Params) error {
				up, err := p.NewUpdate()
				if err != nil {
					return err
				}
				if u.Type == facts.HTTPCapabilityUpdateTypes[0] {
					list, err := up.NewAvailability(int32(len(u.Capabilities)))
					if err != nil {
						return err
					}
					for i, item := range u.Capabilities {
						writeCapabilityInfo(list.At(i), item, catalogCaps)
					}
					return nil
				}
				st, err := up.NewState()
				if err != nil {
					return err
				}
				_ = st.SetId(u.ID)
				encoded, err := json.Marshal(u.Value)
				if err != nil {
					return err
				}
				return st.SetValue(encoded)
			})
		},
		func(failure *acidcat.CallFailure) error {
			_ = sink.WaitStreaming()
			fut, rel := sink.End(context.Background(), func(p proto.CapabilityWatchSink_end_Params) error {
				end, err := p.NewResult()
				if err != nil {
					return err
				}
				if failure == nil {
					end.SetComplete()
					return nil
				}
				cfOut, err := end.NewCallFailure()
				if err != nil {
					return err
				}
				writeCallFailure(cfOut, failure)
				return nil
			})
			defer rel()
			_, err := fut.Struct()
			return err
		},
	)

	var once sync.Once
	var entry *activeSub
	cleanup := func() {
		once.Do(func() {
			watchCancel()
			updates.Cancel()
			h.mu.Lock()
			delete(h.activeSubs, entry)
			h.mu.Unlock()
			sink.Release()
		})
	}
	entry = &activeSub{
		stopGracefully: func() {
			watchCancel()
			updates.Cancel()
			pump.finish(nil)
			pump.wait()
			cleanup()
		},
		cancel: func() {
			pump.cancel()
			cleanup()
		},
	}

	h.mu.Lock()
	if h.activeSubs == nil {
		h.activeSubs = map[*activeSub]struct{}{}
	}
	h.activeSubs[entry] = struct{}{}
	h.mu.Unlock()

	go func() {
		defer cleanup()
		var watchErr error
		for {
			u, ok, err := updates.Next(watchCtx)
			if err != nil {
				watchErr = err
				break
			}
			if !ok {
				break
			}
			pump.push(u)
		}
		if watchErr != nil {
			pump.finish(acidcat.NewCallFailure(acidcat.KindInternal, "Capability watch failed."))
		} else {
			pump.finish(nil)
		}
		pump.wait()
	}()

	res, err := call.AllocResults()
	if err != nil {
		entry.cancel()
		return err
	}
	sr, err := res.NewResult()
	if err != nil {
		entry.cancel()
		return err
	}
	return sr.SetHandle(proto.SubscriptionHandle_ServerToClient(&subHandleServer{cancelFn: entry.cancel}))
}

var sha256HexRe = regexp.MustCompile(`^[0-9a-fA-F]{64}$`)

type attachmentWriterServer struct {
	pw         *io.PipeWriter
	doneCh     chan putResult
	maxBytes   int64
	mu         sync.Mutex
	totalBytes int64
	exceeded   bool
	finished   bool
	aborted    bool
}

type putResult struct {
	meta acidcat.AttachmentMeta
	err  error
}

func (w *attachmentWriterServer) Write(_ context.Context, call proto.AttachmentWriter_write) error {
	chunk, err := call.Args().Chunk()
	if err != nil {
		return err
	}
	w.mu.Lock()
	if w.finished || w.aborted || w.exceeded {
		w.mu.Unlock()
		return nil
	}
	w.totalBytes += int64(len(chunk))
	if w.totalBytes > w.maxBytes {
		w.exceeded = true
		pw := w.pw
		w.mu.Unlock()
		_ = pw.CloseWithError(acidcat.NewAttachmentError(acidcat.AttachmentErrorTooLarge, fmt.Sprintf("Attachment exceeds %d bytes.", w.maxBytes)))
		return nil
	}
	pw := w.pw
	w.mu.Unlock()
	if len(chunk) > 0 {
		_, _ = pw.Write(chunk)
	}
	return nil
}

func (w *attachmentWriterServer) Finish(_ context.Context, call proto.AttachmentWriter_finish) error {
	w.mu.Lock()
	if !w.finished && !w.aborted {
		w.finished = true
		if !w.exceeded {
			_ = w.pw.Close()
		}
	}
	exceeded := w.exceeded
	aborted := w.aborted
	w.mu.Unlock()

	res, err := call.AllocResults()
	if err != nil {
		return err
	}
	mr, err := res.NewResult()
	if err != nil {
		return err
	}
	if exceeded {
		cf, err := mr.NewCallFailure()
		if err != nil {
			return err
		}
		writeCallFailure(cf, acidcat.NewCallFailure(acidcat.KindInvalidInput, fmt.Sprintf("Attachment exceeds %d bytes.", w.maxBytes)))
		return nil
	}
	if aborted {
		cf, err := mr.NewCallFailure()
		if err != nil {
			return err
		}
		writeCallFailure(cf, acidcat.NewCallFailure(acidcat.KindCancelled, "Attachment upload aborted."))
		return nil
	}
	pr := <-w.doneCh
	if pr.err != nil {
		cf, err := mr.NewCallFailure()
		if err != nil {
			return err
		}
		var attErr *acidcat.AttachmentError
		if errors.As(pr.err, &attErr) && (attErr.Kind == acidcat.AttachmentErrorTooLarge || attErr.Kind == acidcat.AttachmentErrorSHA256Mismatch) {
			writeCallFailure(cf, acidcat.NewCallFailure(acidcat.KindInvalidInput, attErr.Message))
		} else {
			writeCallFailure(cf, acidcat.NewCallFailure(acidcat.KindInternal, "Failed to store attachment."))
		}
		return nil
	}
	meta, err := mr.NewMeta()
	if err != nil {
		return err
	}
	writeAttachmentMeta(meta, pr.meta)
	return nil
}

func (w *attachmentWriterServer) Abort(_ context.Context, _ proto.AttachmentWriter_abort) error {
	w.abort()
	return nil
}

func (w *attachmentWriterServer) Shutdown() {
	w.abort()
}

func (w *attachmentWriterServer) abort() {
	w.mu.Lock()
	if w.finished || w.aborted {
		w.mu.Unlock()
		return
	}
	w.aborted = true
	pw := w.pw
	w.mu.Unlock()
	_ = pw.CloseWithError(errors.New("attachment upload aborted"))
}

func (h *sessionHandler[C]) RegisterAttachment(_ context.Context, call proto.Session_registerAttachment) error {
	args := call.Args()
	rawName, _ := args.Name()
	rawMedia, _ := args.MediaType()
	hasSha := args.HasSha256()
	rawSha, _ := args.Sha256()

	failWrite := func(cf *acidcat.CallFailure) error {
		res, err := call.AllocResults()
		if err != nil {
			return err
		}
		out, err := res.NewResult()
		if err != nil {
			return err
		}
		outCF, err := out.NewCallFailure()
		if err != nil {
			return err
		}
		writeCallFailure(outCF, cf)
		return nil
	}

	h.mu.Lock()
	closing := h.closing
	h.mu.Unlock()
	if closing {
		return failWrite(acidcat.NewCallFailure(acidcat.KindCancelled, "Session is closing."))
	}
	att := h.session.Attachments()
	if att == nil {
		return failWrite(acidcat.NewCallFailure(acidcat.KindUnavailable, "Attachments are not enabled."))
	}

	sha := ""
	if hasSha {
		sha = strings.ToLower(strings.TrimSpace(rawSha))
		if sha != "" && !sha256HexRe.MatchString(sha) {
			return failWrite(acidcat.NewCallFailure(acidcat.KindInvalidInput, "sha256 must be 64 hexadecimal digits."))
		}
	}

	maxBytes := int64(facts.AttachmentMaxBytesDefault)
	if h.server.options.Attachments != nil && h.server.options.Attachments.MaximumBytes > 0 {
		maxBytes = h.server.options.Attachments.MaximumBytes
	}

	pr, pw := io.Pipe()
	doneCh := make(chan putResult, 1)
	go func() {
		maxCopy := maxBytes
		meta, err := att.Put(context.Background(), acidcat.AttachmentPutInput{
			Name:           rawName,
			MediaType:      rawMedia,
			Body:           pr,
			MaxBytes:       &maxCopy,
			ExpectedSHA256: sha,
		})
		_ = pr.Close()
		doneCh <- putResult{meta: meta, err: err}
	}()

	writer := &attachmentWriterServer{
		pw:       pw,
		doneCh:   doneCh,
		maxBytes: maxBytes,
	}
	res, err := call.AllocResults()
	if err != nil {
		writer.abort()
		return err
	}
	out, err := res.NewResult()
	if err != nil {
		writer.abort()
		return err
	}
	return out.SetWriter(proto.AttachmentWriter_ServerToClient(writer))
}

type attachmentReaderServer struct {
	att          *acidcat.Attachment
	defaultChunk int
	mu           sync.Mutex
	closed       bool
}

func (r *attachmentReaderServer) Meta(_ context.Context, call proto.Attachment_meta) error {
	res, err := call.AllocResults()
	if err != nil {
		return err
	}
	meta, err := res.NewMeta()
	if err != nil {
		return err
	}
	writeAttachmentMeta(meta, r.att.AttachmentMeta)
	return nil
}

func (r *attachmentReaderServer) Read(_ context.Context, call proto.Attachment_read) error {
	requested := int(call.Args().MaxBytes())
	limit := r.defaultChunk
	if requested > 0 && requested < limit {
		limit = requested
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	res, err := call.AllocResults()
	if err != nil {
		return err
	}
	if r.closed {
		_ = res.SetChunk(nil)
		res.SetDone(true)
		return nil
	}
	buf := make([]byte, limit)
	n, readErr := r.att.Body.Read(buf)
	done := false
	if readErr == io.EOF {
		done = true
		r.closed = true
		_ = r.att.Body.Close()
	} else if readErr != nil {
		return readErr
	}
	if err := res.SetChunk(buf[:n]); err != nil {
		return err
	}
	res.SetDone(done)
	return nil
}

func (r *attachmentReaderServer) Shutdown() {
	r.mu.Lock()
	if !r.closed {
		r.closed = true
		_ = r.att.Body.Close()
	}
	r.mu.Unlock()
}

func (h *sessionHandler[C]) OpenAttachment(ctx context.Context, call proto.Session_openAttachment) error {
	handle, err := call.Args().Handle()
	if err != nil {
		return err
	}
	failOpen := func(cf *acidcat.CallFailure) error {
		res, err := call.AllocResults()
		if err != nil {
			return err
		}
		out, err := res.NewResult()
		if err != nil {
			return err
		}
		outCF, err := out.NewCallFailure()
		if err != nil {
			return err
		}
		writeCallFailure(outCF, cf)
		return nil
	}

	h.mu.Lock()
	closing := h.closing
	h.mu.Unlock()
	if closing {
		return failOpen(acidcat.NewCallFailure(acidcat.KindCancelled, "Session is closing."))
	}
	att := h.session.Attachments()
	if att == nil {
		return failOpen(acidcat.NewCallFailure(acidcat.KindUnavailable, "Attachments are not enabled."))
	}
	found, err := att.Get(ctx, handle)
	if err != nil || found == nil {
		return failOpen(acidcat.NewCallFailure(acidcat.KindUnknownCapability, "Attachment not found."))
	}
	res, err := call.AllocResults()
	if err != nil {
		_ = found.Body.Close()
		return err
	}
	out, err := res.NewResult()
	if err != nil {
		_ = found.Body.Close()
		return err
	}
	return out.SetAttachment(proto.Attachment_ServerToClient(&attachmentReaderServer{
		att:          found,
		defaultChunk: h.server.options.ChunkBytes,
	}))
}

func (h *sessionHandler[C]) ReleaseAttachment(ctx context.Context, call proto.Session_releaseAttachment) error {
	handle, err := call.Args().Handle()
	if err != nil {
		return err
	}
	if att := h.session.Attachments(); att != nil {
		_ = att.Release(ctx, handle)
	}
	return nil
}

func (h *sessionHandler[C]) Close(ctx context.Context, _ proto.Session_close) error {
	h.closeGracefully(ctx)
	return nil
}

func decodeJSONInput(raw []byte) (any, *acidcat.CallFailure) {
	if len(raw) == 0 {
		return map[string]any{}, nil
	}
	var value any
	if err := json.Unmarshal(raw, &value); err != nil {
		return nil, acidcat.NewCallFailure(acidcat.KindInvalidInput, fmt.Sprintf("Input is not valid UTF-8 JSON: %v", err))
	}
	return value, nil
}

func kindToProto(k acidcat.Kind) proto.CallFailureKind {
	switch k {
	case acidcat.KindCancelled:
		return proto.CallFailureKind_cancelled
	case acidcat.KindUnknownCapability:
		return proto.CallFailureKind_unknownCapability
	case acidcat.KindUnavailable:
		return proto.CallFailureKind_unavailable
	case acidcat.KindInvalidInput:
		return proto.CallFailureKind_invalidInput
	case acidcat.KindUnauthenticated:
		return proto.CallFailureKind_unauthenticated
	case acidcat.KindForbidden:
		return proto.CallFailureKind_forbidden
	case acidcat.KindRateLimited:
		return proto.CallFailureKind_rateLimited
	default:
		return proto.CallFailureKind_internal
	}
}

func protoToKind(k proto.CallFailureKind) acidcat.Kind {
	switch k {
	case proto.CallFailureKind_cancelled:
		return acidcat.KindCancelled
	case proto.CallFailureKind_unknownCapability:
		return acidcat.KindUnknownCapability
	case proto.CallFailureKind_unavailable:
		return acidcat.KindUnavailable
	case proto.CallFailureKind_invalidInput:
		return acidcat.KindInvalidInput
	case proto.CallFailureKind_unauthenticated:
		return acidcat.KindUnauthenticated
	case proto.CallFailureKind_forbidden:
		return acidcat.KindForbidden
	case proto.CallFailureKind_rateLimited:
		return acidcat.KindRateLimited
	default:
		return acidcat.KindInternal
	}
}

func writeCallFailure(dst proto.CallFailure, cf *acidcat.CallFailure) {
	if cf == nil {
		dst.SetKind(proto.CallFailureKind_internal)
		_ = dst.SetMessage_("Internal error.")
		return
	}
	dst.SetKind(kindToProto(cf.Kind))
	_ = dst.SetMessage_(cf.Message)
	if sec, ok := cf.EffectiveRetryAfterSeconds(); ok {
		dst.SetHasRetryAfterSeconds(true)
		dst.SetRetryAfterSeconds(sec)
	}
}

func readCallFailure(src proto.CallFailure) *acidcat.CallFailure {
	msg, _ := src.Message_()
	cf := acidcat.NewCallFailure(protoToKind(src.Kind()), msg)
	if src.HasRetryAfterSeconds() {
		cf.WithRetryAfterSeconds(src.RetryAfterSeconds())
	}
	return cf
}

func writeOutcome(dst proto.Outcome, outcome acidcat.Outcome) error {
	switch outcome.Kind {
	case acidcat.OutcomeValue:
		b, err := json.Marshal(outcome.Value)
		if err != nil {
			cf, err := dst.NewCallFailure()
			if err != nil {
				return err
			}
			writeCallFailure(cf, acidcat.NewCallFailure(acidcat.KindInternal, "Failed to encode value."))
			return nil
		}
		return dst.SetValue(b)
	case acidcat.OutcomeFailure:
		b, err := json.Marshal(outcome.Failure)
		if err != nil {
			cf, err := dst.NewCallFailure()
			if err != nil {
				return err
			}
			writeCallFailure(cf, acidcat.NewCallFailure(acidcat.KindInternal, "Failed to encode failure."))
			return nil
		}
		return dst.SetFailure(b)
	default:
		cf, err := dst.NewCallFailure()
		if err != nil {
			return err
		}
		writeCallFailure(cf, outcome.CallFailure)
		return nil
	}
}

func writeCapabilityInfo(dst proto.CapabilityInfo, item acidcat.CapabilityAvailability, catalogCaps map[string]any) {
	_ = dst.SetId(item.ID)
	avail, err := dst.NewAvailability()
	if err == nil {
		avail.SetAvailable(item.Availability.Available)
		_ = avail.SetReason(item.Availability.Reason)
	}
	if decl, ok := catalogCaps[item.ID].(map[string]any); ok {
		if _, hasState := decl["state"]; hasState {
			dst.SetHasState(true)
		}
		if ro, ok := decl["readOnly"].(bool); ok {
			dst.SetHasReadOnly(true)
			dst.SetReadOnly(ro)
		}
		if d, ok := decl["destructive"].(bool); ok {
			dst.SetHasDestructive(true)
			dst.SetDestructive(d)
		}
		if idem, ok := decl["idempotent"].(bool); ok {
			dst.SetHasIdempotent(true)
			dst.SetIdempotent(idem)
		}
	}
}

func writeOccurrence(dst proto.Occurrence, occ acidcat.Occurrence, m *boundMethod, pointerBase int) error {
	for i, text := range [...]string{occ.EventID, occ.Name, occ.Timestamp, "", occ.Cursor} {
		if text != "" {
			if err := writeRecordText(capnp.Struct(dst), pointerBase, uint16(i), text); err != nil {
				return err
			}
		}
	}
	dst.SetTruncated(occ.Truncated)
	if m != nil {
		if codec, v := m.payloadCodec(occ.Data); codec != nil {
			return codec.writePointer(capnp.Struct(dst), uint16(m.data.Offset), v)
		}
		return m.writeField(capnp.Struct(dst), m.data, occ.Data)
	}
	b, err := json.Marshal(occ.Data)
	if err != nil {
		return err
	}
	if err := dst.SetData(b); err != nil {
		return err
	}
	return nil
}

func writeAttachmentMeta(dst proto.AttachmentMeta, meta acidcat.AttachmentMeta) {
	_ = dst.SetHandle(meta.Handle)
	_ = dst.SetName(meta.Name)
	_ = dst.SetMediaType(meta.MediaType)
	dst.SetSize(uint64(meta.Size))
	if meta.ETag != "" {
		_ = dst.SetEtag(meta.ETag)
	}
	if meta.SHA256 != "" {
		_ = dst.SetSha256(meta.SHA256)
	}
}
