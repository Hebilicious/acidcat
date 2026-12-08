package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/coder/websocket"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

const httpWSAck = `{"type":"connection_ack"}`

func isWSUpgrade(r *http.Request) bool {
	return r.Method == http.MethodGet &&
		strings.EqualFold(strings.TrimSpace(r.Header.Get("Upgrade")), "websocket")
}

func isProtectedHeader(name string) bool {
	lower := strings.ToLower(name)
	return slices.Contains(facts.HTTPWSProtectedHeaders, lower) ||
		strings.HasPrefix(lower, facts.HTTPWSProtectedHeaderPrefix)
}

func isValidHeaderName(name string) bool {
	if name == "" {
		return false
	}
	for i := 0; i < len(name); i++ {
		b := name[i]
		valid := (b >= '0' && b <= '9') ||
			(b >= 'a' && b <= 'z') ||
			(b >= 'A' && b <= 'Z') ||
			strings.IndexByte("!#$%&'*+-.^_`|~", b) >= 0
		if !valid {
			return false
		}
	}
	return true
}

func isValidHeaderValue(value string) bool {
	for i := 0; i < len(value); i++ {
		b := value[i]
		if !(b == '\t' || (b >= 0x20 && b <= 0x7e)) {
			return false
		}
	}
	return true
}

func mergeInitHeaders(upgrade http.Header, initHeaders map[string]any) (http.Header, bool) {
	merged := upgrade.Clone()
	for name, rawVal := range initHeaders {
		if !isValidHeaderName(name) {
			return nil, false
		}
		text, ok := rawVal.(string)
		if !ok || !isValidHeaderValue(text) {
			return nil, false
		}
		if !isProtectedHeader(name) && merged.Get(name) == "" {
			merged.Set(name, text)
		}
	}
	return merged, true
}

func closeReason(message string) string {
	if len(message) <= facts.HTTPWSCloseReasonMaxBytes {
		return message
	}
	end := 0
	for i, r := range message {
		next := i + utf8.RuneLen(r)
		if next > facts.HTTPWSCloseReasonMaxBytes {
			break
		}
		end = next
	}
	return message[:end]
}

type wsClientMessage struct {
	Type        string
	InitHeaders map[string]any
	SubID       string
	Event       string
	Input       any
	HasCursor   bool
	CursorRaw   any
	HasMaxAge   bool
	MaxAgeRaw   any
}

func parseWSClientMessage(text string) (*wsClientMessage, bool) {
	var raw map[string]any
	if err := json.Unmarshal([]byte(text), &raw); err != nil || raw == nil {
		return nil, false
	}
	msgType, ok := raw["type"].(string)
	if !ok {
		return nil, false
	}
	msg := &wsClientMessage{Type: msgType}
	switch msgType {
	case "connection_init":
		if rawHeaders, exists := raw["headers"]; exists {
			headerMap, ok := rawHeaders.(map[string]any)
			if !ok {
				return nil, false
			}
			for name, val := range headerMap {
				if !isValidHeaderName(name) {
					return nil, false
				}
				str, ok := val.(string)
				if !ok || !isValidHeaderValue(str) {
					return nil, false
				}
			}
			msg.InitHeaders = headerMap
		}
		return msg, true
	case "ping", "pong":
		return msg, true
	case "subscribe":
		id, ok := raw["id"].(string)
		if !ok || id == "" {
			return nil, false
		}
		event, ok := raw["event"].(string)
		if !ok {
			return nil, false
		}
		msg.SubID = id
		msg.Event = event
		if input, exists := raw["input"]; exists {
			msg.Input = input
		} else {
			msg.Input = map[string]any{}
		}
		if cursor, exists := raw["cursor"]; exists {
			msg.HasCursor = true
			msg.CursorRaw = cursor
		}
		if maxAge, exists := raw["maxAgeMs"]; exists {
			msg.HasMaxAge = true
			msg.MaxAgeRaw = maxAge
		}
		return msg, true
	case "complete":
		id, ok := raw["id"].(string)
		if !ok || id == "" {
			return nil, false
		}
		msg.SubID = id
		return msg, true
	default:
		return nil, false
	}
}

func subscribedFrame(id string) string {
	b, _ := json.Marshal(map[string]any{"type": "subscribed", "id": id})
	return string(b)
}

func nextFrame(id string, occ acidcat.Occurrence) string {
	b, _ := json.Marshal(map[string]any{"type": "next", "id": id, "payload": occ.ToJSON()})
	return string(b)
}

func completeFrame(id string) string {
	b, _ := json.Marshal(map[string]any{"type": "complete", "id": id})
	return string(b)
}

func errorFrame(id string, failure *acidcat.CallFailure) string {
	b, _ := json.Marshal(map[string]any{"type": "error", "id": id, "payload": failure.ToJSON()})
	return string(b)
}

type wsOutbound struct {
	text      string
	close     bool
	closeCode websocket.StatusCode
	reason    string
}

type wsReadResult struct {
	msgType websocket.MessageType
	data    []byte
	err     error
}

func (s *Surface[C]) handleWSUpgrade(w http.ResponseWriter, r *http.Request) {
	key := strings.TrimSpace(r.Header.Get("Sec-WebSocket-Key"))
	version := strings.TrimSpace(r.Header.Get("Sec-WebSocket-Version"))
	if key == "" || version != "13" {
		w.Header().Set("Cache-Control", "no-store")
		remote.WriteEmpty(w, http.StatusBadRequest)
		return
	}

	acceptOpts := &websocket.AcceptOptions{
		InsecureSkipVerify: true, // Origin was already screened by remote.Screen
	}
	for proto := range strings.SplitSeq(r.Header.Get("Sec-WebSocket-Protocol"), ",") {
		if strings.TrimSpace(proto) == facts.HTTPWSSubprotocol {
			acceptOpts.Subprotocols = []string{facts.HTTPWSSubprotocol}
			break
		}
	}

	conn, err := websocket.Accept(w, r, acceptOpts)
	if err != nil {
		return
	}
	conn.SetReadLimit(int64(s.options.MaximumBytes))

	upgradeReq := r.Clone(context.Background())
	serverClosing := remote.ServerClosing(r.Context())
	tasks := remote.ServerTasks(r.Context())

	run := func() {
		if tasks != nil {
			defer tasks.Done()
		}
		s.serveWS(conn, upgradeReq, serverClosing)
	}
	if tasks != nil {
		tasks.Add(1)
	}
	go run()
}

func (s *Surface[C]) serveWS(conn *websocket.Conn, upgradeReq *http.Request, serverClosing <-chan struct{}) {
	outCh := make(chan wsOutbound, 128)
	writerDone := make(chan struct{})
	writeCtx, writeCancel := context.WithCancel(context.Background())
	defer writeCancel()

	go func() {
		defer close(writerDone)
		keepalive := s.options.Keepalive
		var timer *time.Timer
		var timerCh <-chan time.Time
		if !s.options.DisableKeepalive && keepalive > 0 {
			timer = time.NewTimer(keepalive)
			defer timer.Stop()
			timerCh = timer.C
		}
		for {
			select {
			case <-timerCh:
				if err := conn.Write(writeCtx, websocket.MessageText, []byte(facts.HTTPWSPing)); err != nil {
					return
				}
				timer.Reset(keepalive)
			case msg, ok := <-outCh:
				if !ok {
					return
				}
				if timer != nil {
					if !timer.Stop() {
						select {
						case <-timer.C:
						default:
						}
					}
					timer.Reset(keepalive)
				}
				if msg.close {
					_ = conn.Close(msg.closeCode, closeReason(msg.reason))
					return
				}
				if err := conn.Write(writeCtx, websocket.MessageText, []byte(msg.text)); err != nil {
					return
				}
			}
		}
	}()

	sendText := func(text string) {
		select {
		case outCh <- wsOutbound{text: text}:
		case <-writerDone:
		}
	}

	readCtx, readCancel := context.WithCancel(context.Background())
	defer readCancel()
	readCh := make(chan wsReadResult, 1)
	go func() {
		for {
			mt, data, err := conn.Read(readCtx)
			select {
			case readCh <- wsReadResult{msgType: mt, data: data, err: err}:
			case <-readCtx.Done():
				return
			}
			if err != nil {
				return
			}
		}
	}()

	closeCode, closeMsg, hasClose := s.runWSConnection(upgradeReq, serverClosing, readCh, sendText)
	if hasClose {
		select {
		case outCh <- wsOutbound{close: true, closeCode: websocket.StatusCode(closeCode), reason: closeMsg}:
		case <-writerDone:
		}
	}
	close(outCh)
	<-writerDone
	readCancel()
	_ = conn.CloseNow()
}

type wsIncomingResult struct {
	msg        *wsClientMessage
	ignore     bool
	closeCode  int
	closeMsg   string
	shouldSend bool
}

func decodeWSIncoming(res wsReadResult, maximumBytes int, sendText func(string)) wsIncomingResult {
	if res.err != nil {
		if strings.Contains(res.err.Error(), "read limited at") {
			return wsIncomingResult{closeCode: facts.HTTPWSCloseMessageTooBig, closeMsg: "The message is too large.", shouldSend: true}
		}
		return wsIncomingResult{}
	}
	if res.msgType == websocket.MessageBinary {
		return wsIncomingResult{closeCode: facts.HTTPWSCloseBadRequest, closeMsg: "Expected a text frame.", shouldSend: true}
	}
	if len(res.data) > maximumBytes {
		return wsIncomingResult{closeCode: facts.HTTPWSCloseMessageTooBig, closeMsg: "The message is too large.", shouldSend: true}
	}
	msg, ok := parseWSClientMessage(string(res.data))
	if !ok {
		return wsIncomingResult{closeCode: facts.HTTPWSCloseBadRequest, closeMsg: "Invalid message.", shouldSend: true}
	}
	if msg.Type == "ping" {
		sendText(facts.HTTPWSPong)
		return wsIncomingResult{ignore: true}
	}
	if msg.Type == "pong" {
		return wsIncomingResult{ignore: true}
	}
	return wsIncomingResult{msg: msg}
}

func (s *Surface[C]) runWSConnection(
	upgradeReq *http.Request,
	serverClosing <-chan struct{},
	readCh <-chan wsReadResult,
	sendText func(string),
) (int, string, bool) {
	if isClosed(serverClosing) {
		return facts.HTTPWSCloseNormal, "", true
	}

	var initTimer *time.Timer
	var initTimerCh <-chan time.Time
	if !s.options.DisableInitTimeout && s.options.ConnectionInitTimeout > 0 {
		initTimer = time.NewTimer(s.options.ConnectionInitTimeout)
		defer initTimer.Stop()
		initTimerCh = initTimer.C
	}

	var initHeaders map[string]any
	for {
		select {
		case <-serverClosing:
			return facts.HTTPWSCloseNormal, "", true
		case <-initTimerCh:
			return facts.HTTPWSCloseInitTimeout, "Connection initialisation timeout.", true
		case res := <-readCh:
			incoming := decodeWSIncoming(res, s.options.MaximumBytes, sendText)
			if incoming.ignore {
				continue
			}
			if incoming.msg == nil {
				return incoming.closeCode, incoming.closeMsg, incoming.shouldSend
			}
			msg := incoming.msg
			if msg.Type != "connection_init" {
				return facts.HTTPWSCloseUnauthorized, "Unauthorized.", true
			}
			initHeaders = msg.InitHeaders
			goto gotInit
		}
	}

gotInit:
	if initTimer != nil {
		initTimer.Stop()
	}
	merged, ok := mergeInitHeaders(upgradeReq.Header, initHeaders)
	if !ok {
		return facts.HTTPWSCloseBadRequest, "Invalid headers.", true
	}
	upgradeReq.Header = merged

	type openResult struct {
		ctx     C
		release func()
		refusal *remote.Refusal
	}
	openCh := make(chan openResult)
	abandoned := make(chan struct{})
	go func() {
		appCtx, release, refusal := s.context.Open(upgradeReq)
		select {
		case openCh <- openResult{ctx: appCtx, release: release, refusal: refusal}:
		case <-abandoned:
			if release != nil {
				release()
			}
		}
	}()

	var (
		appCtx     C
		releaseCtx func()
	)
	for {
		select {
		case <-serverClosing:
			close(abandoned)
			return facts.HTTPWSCloseNormal, "", true
		case opened := <-openCh:
			if opened.refusal != nil {
				return facts.HTTPWSRefusalCodeOffset + opened.refusal.Status, opened.refusal.Message, true
			}
			appCtx = opened.ctx
			releaseCtx = opened.release
			goto gotCtx
		case res := <-readCh:
			incoming := decodeWSIncoming(res, s.options.MaximumBytes, sendText)
			if incoming.ignore {
				continue
			}
			if incoming.msg == nil {
				close(abandoned)
				return incoming.closeCode, incoming.closeMsg, incoming.shouldSend
			}
			msg := incoming.msg
			if msg.Type == "connection_init" {
				close(abandoned)
				return facts.HTTPWSCloseTooManyInits, "Too many initialisation requests.", true
			}
			close(abandoned)
			return facts.HTTPWSCloseUnauthorized, "Unauthorized.", true
		}
	}

gotCtx:
	defer releaseCtx()
	session := acidcat.OpenSession(s.app, s.options.Target, appCtx, acidcat.WithBufferLimit(s.options.BufferLimit))
	if isClosed(serverClosing) {
		session.Close()
		return facts.HTTPWSCloseNormal, "", true
	}
	sendText(httpWSAck)

	type activeSub struct {
		generation uint64
		cancel     context.CancelFunc
	}
	var (
		mu       sync.Mutex
		active   = map[string]activeSub{}
		nextGen  uint64
		subWG    sync.WaitGroup
		graceful bool
		endCode  int
		endMsg   string
		hasEnd   bool
	)

	finishSub := func(id string, gen uint64, frame string) {
		mu.Lock()
		cur, exists := active[id]
		if exists && cur.generation == gen {
			delete(active, id)
			mu.Unlock()
			if frame != "" {
				sendText(frame)
			}
			return
		}
		mu.Unlock()
	}

loop:
	for {
		select {
		case <-serverClosing:
			graceful = true
			endCode = facts.HTTPWSCloseNormal
			endMsg = ""
			hasEnd = true
			break loop
		case res := <-readCh:
			incoming := decodeWSIncoming(res, s.options.MaximumBytes, sendText)
			if incoming.ignore {
				continue
			}
			if incoming.msg == nil {
				endCode, endMsg, hasEnd = incoming.closeCode, incoming.closeMsg, incoming.shouldSend
				break loop
			}
			msg := incoming.msg
			switch msg.Type {
			case "connection_init":
				endCode, endMsg, hasEnd = facts.HTTPWSCloseTooManyInits, "Too many initialisation requests.", true
				break loop
			case "complete":
				mu.Lock()
				if cur, exists := active[msg.SubID]; exists {
					delete(active, msg.SubID)
					cur.cancel()
				}
				mu.Unlock()
			case "subscribe":
				nextGen++
				gen := nextGen
				subCtx, subCancel := context.WithCancel(context.Background())
				mu.Lock()
				if _, exists := active[msg.SubID]; exists {
					mu.Unlock()
					subCancel()
					endCode = facts.HTTPWSCloseSubscriberAlreadyExists
					endMsg = fmt.Sprintf("Subscriber for %s already exists.", msg.SubID)
					hasEnd = true
					break loop
				}
				active[msg.SubID] = activeSub{generation: gen, cancel: subCancel}
				mu.Unlock()

				reqMsg := msg
				subWG.Add(1)
				go func() {
					defer subWG.Done()
					defer subCancel()
					defer finishSub(reqMsg.SubID, gen, "")
					runWSSubscription(subCtx, session, reqMsg, func(frame string) {
						sendText(frame)
					}, func(frame string) {
						finishSub(reqMsg.SubID, gen, frame)
					})
				}()
			}
		}
	}

	if !graceful {
		mu.Lock()
		for id, cur := range active {
			delete(active, id)
			cur.cancel()
		}
		mu.Unlock()
	}
	session.Close()
	subWG.Wait()
	return endCode, endMsg, hasEnd
}

func runWSSubscription[C any](
	ctx context.Context,
	session *acidcat.Session[C],
	msg *wsClientMessage,
	send func(string),
	finish func(string),
) {
	var cursor string
	if msg.HasCursor {
		str, ok := msg.CursorRaw.(string)
		if !ok {
			if ctx.Err() == nil {
				var cf *acidcat.CallFailure
				if isClosed(session.Closing()) {
					cf = acidcat.NewCallFailure(acidcat.KindCancelled, "The subscription was cancelled.")
				} else if !session.HasEvent(msg.Event) {
					cf = acidcat.NewCallFailure(acidcat.KindUnknownCapability, fmt.Sprintf("There is no event %s.", msg.Event))
				} else {
					cf = acidcat.NewCallFailure(acidcat.KindInvalidInput, "cursor must be a string.")
				}
				finish(errorFrame(msg.SubID, cf))
			}
			return
		}
		cursor = str
	}
	var maxAgeMs *float64
	if msg.HasMaxAge {
		v := math.NaN()
		if f, ok := msg.MaxAgeRaw.(float64); ok {
			v = f
		}
		maxAgeMs = &v
	}

	occurrences, cf := session.OpenSubscription(ctx, msg.Event, msg.Input, acidcat.SubscribeOptions{
		Cursor:   cursor,
		MaxAgeMs: maxAgeMs,
	})
	if cf != nil {
		if ctx.Err() == nil {
			finish(errorFrame(msg.SubID, cf))
		}
		return
	}
	defer occurrences.Cancel()

	if ctx.Err() != nil {
		return
	}
	send(subscribedFrame(msg.SubID))

	for {
		occ, ok, err := occurrences.Next(ctx)
		if ctx.Err() != nil {
			return
		}
		if err != nil {
			var failure *acidcat.CallFailure
			if !errors.As(err, &failure) {
				failure = acidcat.NewCallFailure(acidcat.KindInternal, err.Error())
			}
			finish(errorFrame(msg.SubID, failure))
			return
		}
		if !ok {
			finish(completeFrame(msg.SubID))
			return
		}
		send(nextFrame(msg.SubID, occ))
	}
}

func isClosed(ch <-chan struct{}) bool {
	if ch == nil {
		return false
	}
	select {
	case <-ch:
		return true
	default:
		return false
	}
}
