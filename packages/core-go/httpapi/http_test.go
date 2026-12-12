package httpapi_test

import (
	"context"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"os"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/httpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

type tickInput struct {
	Count int64 `json:"count"`
}

type tickPayload struct {
	N int64 `json:"n"`
}

func httpTestApp(t *testing.T) *acidcat.Application[string] {
	t.Helper()
	app, err := acidcat.NewApp[string]().
		Title("HTTP Test").
		Target("api", "http").
		Event(
			acidcat.NewEvent[string, tickInput, tickPayload]("test.ticks", "Emit ticks.").
				Audience("api").
				Subscribe(func(_ context.Context, in tickInput, _ *acidcat.Subscription[string], emit func(acidcat.Emitted[tickPayload]) error) error {
					for i := int64(1); i <= in.Count; i++ {
						if err := emit(acidcat.Emit(tickPayload{N: i}).Cursor(fmt.Sprintf("%d", i))); err != nil {
							return err
						}
					}
					return nil
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	return app
}

func TestHTTPClientSSEAndWebSocket(t *testing.T) {
	app := httpTestApp(t)
	surface := httpapi.WithRequestContext(app, func(r *http.Request) (string, *remote.Refusal) {
		token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if token != "valid-token" {
			return "", remote.NewRefusal(http.StatusUnauthorized, "Give a valid token.").Header("WWW-Authenticate", "Bearer")
		}
		return "alice", nil
	}, httpapi.Options{Target: "api", Base: "/api"})

	srv, err := remote.Serve("127.0.0.1:0", []remote.Route{{Prefix: "/api", Handler: surface}})
	if err != nil {
		t.Fatalf("Serve: %v", err)
	}
	defer srv.Close()

	unauth, _ := httpapi.NewClient(srv.URL() + "/api")
	authed, err := unauth.Header("Authorization", "Bearer valid-token")
	if err != nil {
		t.Fatalf("Header: %v", err)
	}

	for _, transport := range []httpapi.EventTransport{httpapi.EventTransportSSE, httpapi.EventTransportWebSocket} {
		c := authed.Events(transport)
		occ, cf := c.Subscribe(context.Background(), "test.ticks", map[string]any{"count": 3}, acidcat.SubscribeOptions{})
		if cf != nil {
			t.Fatalf("transport %d subscribe failed: %v", transport, cf)
		}
		var nums []float64
		for {
			item, ok, err := occ.Next(context.Background())
			if err != nil {
				t.Fatalf("transport %d next err: %v", transport, err)
			}
			if !ok {
				break
			}
			nums = append(nums, item.Data.(map[string]any)["n"].(float64))
		}
		if len(nums) != 3 || nums[0] != 1 || nums[1] != 2 || nums[2] != 3 {
			t.Fatalf("transport %d expected [1 2 3], got %v", transport, nums)
		}
	}

	wsUnauth := unauth.Events(httpapi.EventTransportWebSocket)
	if _, cf := wsUnauth.Subscribe(context.Background(), "test.ticks", map[string]any{"count": 1}, acidcat.SubscribeOptions{}); cf == nil || !strings.Contains(cf.Message, "Give a valid token.") {
		t.Fatalf("expected WS refusal message, got %+v", cf)
	}
}

func TestClientURLValidationAndSSELineEndings(t *testing.T) {
	if _, err := httpapi.NewClient("http://user:secret-token@host/api"); err == nil || strings.Contains(err.Error(), "secret-token") {
		t.Fatalf("expected credentials rejected without leaking secret, got %v", err)
	}
	if _, err := httpapi.NewClient("http://host/api?k=v"); err == nil {
		t.Fatal("expected query rejected")
	}
	if _, err := httpapi.NewClient("ftp://host/api"); err == nil {
		t.Fatal("expected ftp rejected")
	}

	for _, body := range []string{
		"event: next\r\ndata: {\"eventId\":\"1\",\"name\":\"e\",\"timestamp\":\"t\",\"data\":{}}\r\n\r\nevent: complete\r\ndata:\r\n\r\n",
		"event: next\ndata: {\"eventId\":\"1\",\"name\":\"e\",\"timestamp\":\"t\",\"data\":{}}\n\nevent: complete\ndata:\n\n",
		"event: next\rdata: {\"eventId\":\"1\",\"name\":\"e\",\"timestamp\":\"t\",\"data\":{}}\r\revent: complete\rdata:\r\r",
	} {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		rawResp := fmt.Sprintf("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: %d\r\nConnection: close\r\n\r\n%s", len(body), body)
		go func() {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			defer conn.Close()
			buf := make([]byte, 4096)
			_, _ = conn.Read(buf)
			_, _ = conn.Write([]byte(rawResp))
		}()
		client, _ := httpapi.NewClient("http://" + ln.Addr().String() + "/cli")
		occ, cf := client.Subscribe(context.Background(), "e", map[string]any{}, acidcat.SubscribeOptions{})
		if cf != nil {
			t.Fatalf("subscribe failed for %q: %v", body, cf)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		item, ok, err := occ.Next(ctx)
		cancel()
		if !ok || err != nil || item.EventID != "1" {
			t.Fatalf("expected eventId 1 for %q, got %+v %v %v", body, item, ok, err)
		}
		_ = ln.Close()
	}
}

func TestHTTPClientCancellation(t *testing.T) {
	startRawHTTP := func(t *testing.T, response string, hold <-chan struct{}) string {
		t.Helper()
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = ln.Close() })
		go func() {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			defer conn.Close()
			buf := make([]byte, 4096)
			_, _ = conn.Read(buf)
			_, _ = conn.Write([]byte(response))
			if hold != nil {
				<-hold
			}
		}()
		return "http://" + ln.Addr().String() + "/cli"
	}

	t.Run("cancelling an SSE subscription ends cleanly instead of broken connection", func(t *testing.T) {
		hold := make(chan struct{})
		defer close(hold)
		base := startRawHTTP(t, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\nevent: next\ndata: {\"eventId\":\"1\",\"name\":\"e\",\"timestamp\":\"t\",\"data\":{}}\n\n", hold)

		client, _ := httpapi.NewClient(base)
		subCtx, cancel := context.WithCancel(context.Background())
		occ, cf := client.Subscribe(subCtx, "e", map[string]any{}, acidcat.SubscribeOptions{})
		if cf != nil {
			t.Fatalf("subscribe failed: %v", cf)
		}
		item, ok, err := occ.Next(subCtx)
		if !ok || err != nil || item.EventID != "1" {
			t.Fatalf("expected first event, got %+v %v %v", item, ok, err)
		}
		cancel()
		<-occ.Ended()
		_, ok, err = occ.Next(context.Background())
		if ok || err != nil {
			t.Fatalf("expected clean end after cancellation, got ok=%v err=%v", ok, err)
		}
	})

	t.Run("closing an SSE stream without cancellation still reports internal error", func(t *testing.T) {
		base := startRawHTTP(t, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n", nil)

		client, _ := httpapi.NewClient(base)
		occ, cf := client.Subscribe(context.Background(), "e", map[string]any{}, acidcat.SubscribeOptions{})
		if cf != nil {
			t.Fatalf("subscribe failed: %v", cf)
		}
		_, ok, err := occ.Next(context.Background())
		if ok {
			t.Fatal("expected stream to end")
		}
		callFail, isCF := err.(*acidcat.CallFailure)
		if !isCF || callFail.Kind != acidcat.KindInternal {
			t.Fatalf("expected KindInternal on uncancelled drop, got %v", err)
		}
	})

	t.Run("cancelling while waiting for WebSocket connection_ack returns cancelled", func(t *testing.T) {
		initReceived := make(chan struct{})
		hold := make(chan struct{})
		defer close(hold)

		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
				Subprotocols: []string{"acid-cat.v1"},
			})
			if err != nil {
				return
			}
			defer conn.CloseNow()
			if _, _, err := conn.Read(r.Context()); err != nil {
				return
			}
			close(initReceived)
			<-hold
		}))
		defer srv.Close()

		client, err := httpapi.NewClient(srv.URL)
		if err != nil {
			t.Fatal(err)
		}
		wsClient := client.Events(httpapi.EventTransportWebSocket)
		subCtx, cancel := context.WithCancel(context.Background())
		go func() {
			<-initReceived
			cancel()
		}()
		_, cf := wsClient.Subscribe(subCtx, "e", map[string]any{}, acidcat.SubscribeOptions{})
		if cf == nil || cf.Kind != acidcat.KindCancelled {
			t.Fatalf("expected cancelled failure during WS handshake, got %+v", cf)
		}
	})
}

func TestCORSPreflightSkipsAuthAndRefusalMergesVary(t *testing.T) {
	app, err := acidcat.NewApp[struct{}]().
		Target("api", "http").
		Capability(
			acidcat.NewCapability[struct{}, acidcat.NoInput, map[string]any, acidcat.NoFailure]("test.ok", "OK.").
				Audience("api").
				Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (map[string]any, error) {
					return map[string]any{"ok": true}, nil
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	origin := "https://app.example.com"
	calls := 0
	opts := httpapi.DefaultOptions()
	opts.AllowedOrigins = []string{origin}
	surface := httpapi.WithRequestContext(app, func(_ *http.Request) (struct{}, *remote.Refusal) {
		calls++
		return struct{}{}, remote.NewRefusal(http.StatusUnauthorized, "Give a token.").
			Header("WWW-Authenticate", "Bearer").
			Header("Vary", "Accept-Encoding")
	}, opts)

	req := httptest.NewRequest(http.MethodOptions, "http://localhost/capabilities", nil)
	req.Header.Set("Origin", origin)
	req.Header.Set("Access-Control-Request-Headers", "Authorization, bad header, x-d1-bookmark")
	rec := httptest.NewRecorder()
	surface.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected 204, got %d", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Headers"); got != "Authorization, x-d1-bookmark" {
		t.Fatalf("expected filtered headers, got %q", got)
	}
	if calls != 0 {
		t.Fatalf("preflight should not invoke request context, got %d calls", calls)
	}

	refusedReq := httptest.NewRequest(http.MethodGet, "http://localhost/capabilities", nil)
	refusedReq.Header.Set("Origin", origin)
	refusedRec := httptest.NewRecorder()
	surface.ServeHTTP(refusedRec, refusedReq)
	if refusedRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", refusedRec.Code)
	}
	if got := refusedRec.Header().Get("Access-Control-Allow-Origin"); got != origin {
		t.Fatalf("expected ACAO %q, got %q", origin, got)
	}
	if got := refusedRec.Header().Get("Access-Control-Expose-Headers"); got != "*" {
		t.Fatalf("expected ACEH *, got %q", got)
	}
	vary := strings.ToLower(refusedRec.Header().Get("Vary"))
	if !strings.Contains(vary, "origin") || !strings.Contains(vary, "accept-encoding") {
		t.Fatalf("expected Vary to contain Origin and Accept-Encoding, got %q", refusedRec.Header().Get("Vary"))
	}
	if calls != 1 {
		t.Fatalf("expected 1 context call, got %d", calls)
	}
}

type switchInput struct {
	On bool `json:"on"`
}

type switchState struct {
	On bool `json:"on"`
}

func TestHTTPAvailabilityAndCapabilityStateStream(t *testing.T) {
	type appCtx struct {
		avail *acidcat.Watch[acidcat.Availability]
		state *acidcat.Watch[switchState]
	}
	availWatch := acidcat.NewWatch(acidcat.Available())
	stateWatch := acidcat.NewWatch(switchState{On: true})
	set := func(on bool) {
		if on {
			availWatch.Set(acidcat.Available())
		} else {
			availWatch.Set(acidcat.Unavailable("The switch is off."))
		}
		stateWatch.Set(switchState{On: on})
	}

	app, err := acidcat.NewApp[appCtx]().
		Title("Switch").
		Target("api", "http").
		Capability(
			acidcat.WithState(
				acidcat.NewCapability[appCtx, switchInput, map[string]any, acidcat.NoFailure]("switch.set", "Set the switch.").
					Audience("api"),
				func(ctx appCtx) *acidcat.Watcher[switchState] { return ctx.state.Subscribe() },
			).Run(func(_ context.Context, in switchInput, _ *acidcat.Call[appCtx, acidcat.NoFailure]) (map[string]any, error) {
				set(in.On)
				return map[string]any{"on": in.On}, nil
			}),
		).
		Capability(
			acidcat.WithState(
				acidcat.NewCapability[appCtx, acidcat.NoInput, map[string]any, acidcat.NoFailure]("switch.action", "Run while on.").
					Audience("api").
					Availability(func(ctx appCtx) *acidcat.Watcher[acidcat.Availability] { return ctx.avail.Subscribe() }),
				func(ctx appCtx) *acidcat.Watcher[switchState] { return ctx.state.Subscribe() },
			).Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[appCtx, acidcat.NoFailure]) (map[string]any, error) {
				return map[string]any{"ok": true}, nil
			}),
		).
		Capability(
			acidcat.NewCapability[appCtx, acidcat.NoInput, map[string]any, acidcat.NoFailure]("switch.ping", "Stateless.").
				Audience("api").
				Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[appCtx, acidcat.NoFailure]) (map[string]any, error) {
					return map[string]any{}, nil
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build: %v", err)
	}

	surface := httpapi.NewSurface(app, appCtx{avail: availWatch, state: stateWatch}, httpapi.Options{
		AllowedOrigins: []string{"https://allowed.example"},
		Target:         "api",
		Keepalive:      40 * time.Millisecond,
	})
	srv, err := remote.Serve("127.0.0.1:0", []remote.Route{{Prefix: "/", Handler: surface}})
	if err != nil {
		t.Fatalf("Serve: %v", err)
	}
	closed := false
	closeOnce := func() {
		if !closed {
			closed = true
			srv.Close()
		}
	}
	defer closeOnce()

	req, _ := http.NewRequest(http.MethodGet, srv.URL()+"/capabilities/stream", nil)
	req.Header.Set("Origin", "https://evil.example")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("forbidden origin request: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", resp.StatusCode)
	}

	client, err := httpapi.NewClient(srv.URL())
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	val, cf := client.StateValue(context.Background(), "switch.set")
	if cf != nil || val.(map[string]any)["on"] != true {
		t.Fatalf("expected state {on:true}, got val=%+v cf=%+v", val, cf)
	}
	if _, cf := client.StateValue(context.Background(), "switch.ping"); cf == nil || cf.Kind != acidcat.KindUnknownCapability {
		t.Fatalf("expected unknown-capability for stateless capability, got %+v", cf)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	updates, cf := client.Observe(ctx)
	if cf != nil {
		t.Fatalf("Observe: %+v", cf)
	}
	defer updates.Cancel()

	first, ok, err := updates.Next(ctx)
	if err != nil || !ok || first.Type != "availability" || len(first.Capabilities) != 3 {
		t.Fatalf("expected initial availability update, got %+v ok=%v err=%v", first, ok, err)
	}
	second, ok, err := updates.Next(ctx)
	if err != nil || !ok || second.Type != "state" || second.ID != "switch.set" {
		t.Fatalf("expected initial state for switch.set, got %+v ok=%v err=%v", second, ok, err)
	}
	third, ok, err := updates.Next(ctx)
	if err != nil || !ok || third.Type != "state" || third.ID != "switch.action" {
		t.Fatalf("expected initial state for switch.action, got %+v ok=%v err=%v", third, ok, err)
	}

	set(false)
	set(false)
	seenUnavailable := false
	seenFalseState := false
	for !seenUnavailable || !seenFalseState {
		u, ok, err := updates.Next(ctx)
		if err != nil || !ok {
			t.Fatalf("expected live update, got ok=%v err=%v", ok, err)
		}
		if u.Type == "availability" {
			for _, item := range u.Capabilities {
				if item.ID == "switch.action" && !item.Availability.Available {
					seenUnavailable = true
				}
			}
		} else if u.Type == "state" && u.ID == "switch.set" {
			if m, ok := u.Value.(map[string]any); ok && m["on"] == false {
				seenFalseState = true
			}
		}
	}

	val, cf = client.StateValue(context.Background(), "switch.action")
	if cf != nil || val.(map[string]any)["on"] != false {
		t.Fatalf("expected unavailable capability state {on:false}, got val=%+v cf=%+v", val, cf)
	}

	go closeOnce()
	for {
		_, ok, err := updates.Next(ctx)
		if err != nil {
			t.Fatalf("expected clean complete on server close, got err=%v", err)
		}
		if !ok {
			break
		}
	}
}

func TestHTTPOnResponseAndDynamicClientHeaders(t *testing.T) {
	type bmCtx struct {
		mu       sync.Mutex
		bookmark string
	}
	type advanceOut struct {
		Seen string `json:"seen"`
		Next string `json:"next"`
	}
	type pingPayload struct {
		Bookmark string `json:"bookmark"`
	}

	app, err := acidcat.NewApp[*bmCtx]().
		Title("Bookmark").
		Target("api", "http").
		Capability(
			acidcat.NewCapability[*bmCtx, acidcat.NoInput, advanceOut, acidcat.NoFailure]("bookmark.advance", "Advance the request bookmark.").
				Audience("api").
				Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*bmCtx, acidcat.NoFailure]) (advanceOut, error) {
					ctx := call.Context()
					ctx.mu.Lock()
					seen := ctx.bookmark
					next := seen + "-next"
					ctx.bookmark = next
					ctx.mu.Unlock()
					return advanceOut{Seen: seen, Next: next}, nil
				}),
		).
		Event(
			acidcat.NewEvent[*bmCtx, acidcat.NoInput, pingPayload]("bookmark.ping", "Emit the current bookmark once.").
				Audience("api").
				Subscribe(func(_ context.Context, _ acidcat.NoInput, sub *acidcat.Subscription[*bmCtx], emit func(acidcat.Emitted[pingPayload]) error) error {
					ctx := sub.Context()
					ctx.mu.Lock()
					bm := ctx.bookmark
					ctx.mu.Unlock()
					return emit(acidcat.Emit(pingPayload{Bookmark: bm}))
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build: %v", err)
	}

	origin := "https://app.example.com"
	var hookCalls atomic.Int32
	opts := httpapi.DefaultOptions()
	opts.AllowedOrigins = []string{origin}
	opts.Base = "/api"
	surface := httpapi.WithRequestContext(app, func(r *http.Request) (*bmCtx, *remote.Refusal) {
		if r.Header.Get("X-Deny") == "1" {
			return nil, remote.NewRefusal(http.StatusTooManyRequests, "Slow down.").Header("Retry-After", "8")
		}
		bm := r.Header.Get("x-d1-bookmark")
		if bm == "" {
			bm = "g0"
		}
		return &bmCtx{bookmark: bm}, nil
	}, opts).OnResponse(func(h http.Header, r *http.Request, status int, ctx *bmCtx) {
		hookCalls.Add(1)
		ctx.mu.Lock()
		bm := ctx.bookmark
		ctx.mu.Unlock()
		h.Set("x-d1-bookmark", bm)
		h.Set("X-Status-Seen", fmt.Sprintf("%d", status))
		h.Set("Content-Type", "text/plain")
		h.Set("Vary", "X-Tenant")
		if reqID := r.Header.Get("X-Request-Id"); reqID != "" {
			h.Set("X-Request-Id", reqID)
		}
	})

	preReq := httptest.NewRequest(http.MethodOptions, "http://localhost/api/capabilities", nil)
	preReq.Header.Set("Origin", origin)
	preRec := httptest.NewRecorder()
	surface.ServeHTTP(preRec, preReq)
	if preRec.Code != http.StatusNoContent {
		t.Fatalf("expected 204, got %d", preRec.Code)
	}
	denyReq := httptest.NewRequest(http.MethodGet, "http://localhost/api/capabilities", nil)
	denyReq.Header.Set("Origin", origin)
	denyReq.Header.Set("X-Deny", "1")
	denyRec := httptest.NewRecorder()
	surface.ServeHTTP(denyRec, denyReq)
	if denyRec.Code != http.StatusTooManyRequests || denyRec.Header().Get("Retry-After") != "8" {
		t.Fatalf("expected 429 Retry-After 8, got %d %q", denyRec.Code, denyRec.Header().Get("Retry-After"))
	}
	if hookCalls.Load() != 0 {
		t.Fatalf("expected 0 hook calls on preflight/refusal, got %d", hookCalls.Load())
	}

	srv, err := remote.Serve("127.0.0.1:0", []remote.Route{{Prefix: "/api", Handler: surface}})
	if err != nil {
		t.Fatalf("Serve: %v", err)
	}
	defer srv.Close()

	var bmMu sync.Mutex
	clientBookmark := "g1"
	var denyNext atomic.Bool
	var lastStatus int
	var lastRetryAfter string

	baseClient, err := httpapi.NewClient(srv.URL() + "/api")
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	client := baseClient.
		DynamicHeaders(func(_ context.Context) http.Header {
			bmMu.Lock()
			bm := clientBookmark
			bmMu.Unlock()
			h := http.Header{"X-D1-Bookmark": {bm}}
			if denyNext.Load() {
				h.Set("X-Deny", "1")
			}
			return h
		}).
		OnResponse(func(_ context.Context, status int, h http.Header) {
			bmMu.Lock()
			lastStatus = status
			lastRetryAfter = h.Get("Retry-After")
			if next := h.Get("X-D1-Bookmark"); next != "" {
				clientBookmark = next
			}
			bmMu.Unlock()
		})

	out1 := client.Invoke(context.Background(), "bookmark.advance", map[string]any{})
	if out1.Kind != acidcat.OutcomeValue || out1.Value.(map[string]any)["next"] != "g1-next" {
		t.Fatalf("expected g1-next, got %+v", out1)
	}
	out2 := client.Invoke(context.Background(), "bookmark.advance", map[string]any{})
	if out2.Kind != acidcat.OutcomeValue || out2.Value.(map[string]any)["seen"] != "g1-next" || out2.Value.(map[string]any)["next"] != "g1-next-next" {
		t.Fatalf("expected g1-next -> g1-next-next, got %+v", out2)
	}

	denyNext.Store(true)
	limited := client.Invoke(context.Background(), "bookmark.advance", map[string]any{})
	if limited.Kind != acidcat.OutcomeCallFailure {
		t.Fatalf("expected call failure on 429, got %+v", limited)
	}
	if lastStatus != http.StatusTooManyRequests || lastRetryAfter != "8" {
		t.Fatalf("expected client OnResponse to observe 429 Retry-After 8, got %d %q", lastStatus, lastRetryAfter)
	}
	denyNext.Store(false)

	sse, cf := client.Subscribe(context.Background(), "bookmark.ping", map[string]any{}, acidcat.SubscribeOptions{})
	if cf != nil {
		t.Fatalf("SSE subscribe failed: %v", cf)
	}
	item, ok, err := sse.Next(context.Background())
	if err != nil || !ok || item.Data.(map[string]any)["bookmark"] != "g1-next-next" {
		t.Fatalf("unexpected SSE item: %+v %v %v", item, ok, err)
	}
	sse.Cancel()

	wsClient := baseClient.Events(httpapi.EventTransportWebSocket).DynamicHeaders(func(_ context.Context) http.Header {
		return http.Header{"X-D1-Bookmark": {"ws-g9"}}
	})
	ws, cf := wsClient.Subscribe(context.Background(), "bookmark.ping", map[string]any{}, acidcat.SubscribeOptions{})
	if cf != nil {
		t.Fatalf("WS subscribe failed: %v", cf)
	}
	wsItem, ok, err := ws.Next(context.Background())
	if err != nil || !ok || wsItem.Data.(map[string]any)["bookmark"] != "ws-g9" {
		t.Fatalf("unexpected WS item: %+v %v %v", wsItem, ok, err)
	}
	ws.Cancel()

	corsReq := httptest.NewRequest(http.MethodPost, "http://localhost/api/capabilities/bookmark.advance", strings.NewReader("{}"))
	corsReq.Header.Set("Origin", origin)
	corsReq.Header.Set("Content-Type", "application/json")
	corsReq.Header.Set("x-d1-bookmark", "c1")
	corsReq.Header.Set("X-Request-Id", "req-go")
	corsRec := httptest.NewRecorder()
	surface.ServeHTTP(corsRec, corsReq)
	if corsRec.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("expected Content-Type application/json, got %q", corsRec.Header().Get("Content-Type"))
	}
	if corsRec.Header().Get("x-d1-bookmark") != "c1-next" || corsRec.Header().Get("X-Request-Id") != "req-go" {
		t.Fatalf("unexpected decorated headers: bm=%q reqId=%q", corsRec.Header().Get("x-d1-bookmark"), corsRec.Header().Get("X-Request-Id"))
	}
	vary := strings.ToLower(corsRec.Header().Get("Vary"))
	if !strings.Contains(vary, "origin") || !strings.Contains(vary, "x-tenant") {
		t.Fatalf("expected Vary to contain X-Tenant and Origin, got %q", corsRec.Header().Get("Vary"))
	}

	badClient := baseClient.DynamicHeaders(func(_ context.Context) http.Header {
		return http.Header{"Authorization": {"Bearer secret\nnewline"}}
	})
	badOut := badClient.Invoke(context.Background(), "bookmark.advance", map[string]any{})
	if badOut.Kind != acidcat.OutcomeCallFailure || badOut.CallFailure.Kind != acidcat.KindInvalidInput || strings.Contains(badOut.CallFailure.Message, "secret") {
		t.Fatalf("expected invalid-input without secret leak, got %+v", badOut)
	}
}

func TestHTTPMixedVisibilityAuthAndRateLimit(t *testing.T) {
	type authCtx struct {
		role string
	}
	type okOut struct {
		OK bool `json:"ok"`
	}

	app, err := acidcat.NewApp[*authCtx]().
		Title("Mixed").
		Target("api", "http").
		Capability(
			acidcat.NewCapability[*authCtx, acidcat.NoInput, okOut, acidcat.NoFailure]("mixed.public", "Public.").
				Audience("api").
				Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[*authCtx, acidcat.NoFailure]) (okOut, error) {
					return okOut{OK: true}, nil
				}),
		).
		Capability(
			acidcat.NewCapability[*authCtx, acidcat.NoInput, okOut, acidcat.NoFailure]("mixed.me", "Authenticated.").
				Audience("api").
				Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*authCtx, acidcat.NoFailure]) (okOut, error) {
					if call.Context().role == "" {
						return okOut{}, call.FailCall(acidcat.KindUnauthenticated, "Authentication required.")
					}
					return okOut{OK: true}, nil
				}),
		).
		Capability(
			acidcat.NewCapability[*authCtx, acidcat.NoInput, okOut, acidcat.NoFailure]("mixed.admin", "Admin only.").
				Audience("api").
				Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*authCtx, acidcat.NoFailure]) (okOut, error) {
					if call.Context().role == "" {
						return okOut{}, call.FailCall(acidcat.KindUnauthenticated, "Authentication required.")
					}
					if call.Context().role != "admin" {
						return okOut{}, call.FailCall(acidcat.KindForbidden, "Admin role required.")
					}
					return okOut{OK: true}, nil
				}),
		).
		Capability(
			acidcat.NewCapability[*authCtx, acidcat.NoInput, okOut, acidcat.NoFailure]("mixed.limited", "Rate limited.").
				Audience("api").
				Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[*authCtx, acidcat.NoFailure]) (okOut, error) {
					return okOut{}, acidcat.NewCallFailure(acidcat.KindRateLimited, "Too many requests.").WithRetryAfterSeconds(30)
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build: %v", err)
	}

	opts := httpapi.DefaultOptions()
	opts.Base = "/api"
	surface := httpapi.WithRequestContext(app, func(r *http.Request) (*authCtx, *remote.Refusal) {
		role := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		if role == r.Header.Get("Authorization") {
			role = ""
		}
		return &authCtx{role: role}, nil
	}, opts).OnResponse(func(h http.Header, _ *http.Request, status int, _ *authCtx) {
		if status == http.StatusUnauthorized {
			h.Set("WWW-Authenticate", `Bearer realm="api"`)
		}
	})

	srv, err := remote.Serve("127.0.0.1:0", []remote.Route{{Prefix: "/api", Handler: surface}})
	if err != nil {
		t.Fatalf("Serve: %v", err)
	}
	defer srv.Close()

	var mu sync.Mutex
	role := ""
	var lastStatus int
	var lastHeaders http.Header

	baseClient, err := httpapi.NewClient(srv.URL() + "/api")
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	client := baseClient.
		DynamicHeaders(func(_ context.Context) http.Header {
			mu.Lock()
			r := role
			mu.Unlock()
			if r == "" {
				return nil
			}
			return http.Header{"Authorization": {"Bearer " + r}}
		}).
		OnResponse(func(_ context.Context, status int, h http.Header) {
			mu.Lock()
			lastStatus = status
			lastHeaders = h
			mu.Unlock()
		})

	listed, cf := client.Capabilities(context.Background())
	if cf != nil || len(listed) != 4 {
		t.Fatalf("expected 4 listed capabilities, got %d cf=%v", len(listed), cf)
	}
	if out := client.Invoke(context.Background(), "mixed.public", map[string]any{}); out.Kind != acidcat.OutcomeValue {
		t.Fatalf("expected public ok, got %+v", out)
	}

	if out := client.Invoke(context.Background(), "mixed.me", map[string]any{}); out.Kind != acidcat.OutcomeCallFailure || out.CallFailure.Kind != acidcat.KindUnauthenticated {
		t.Fatalf("expected unauthenticated, got %+v", out)
	}
	if lastStatus != http.StatusUnauthorized || lastHeaders.Get("WWW-Authenticate") != `Bearer realm="api"` {
		t.Fatalf("expected 401 with WWW-Authenticate, got %d %q", lastStatus, lastHeaders.Get("WWW-Authenticate"))
	}

	data, err := os.ReadFile("../../../test-support/http-refresh.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		ID, Initial, Refreshed string
		Retry                  bool
		Hooks                  int
		Statuses               []int
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for _, test := range cases {
		role = test.Initial
		var statuses []int
		hooks := 0
		refreshing := client.OnResponse(func(_ context.Context, status int, _ http.Header) {
			statuses = append(statuses, status)
		}).OnUnauthorized(func(_ context.Context, id string) bool {
			if id != test.ID {
				t.Fatalf("refresh for %s, expected %s", id, test.ID)
			}
			hooks++
			role = test.Refreshed
			return test.Retry
		})
		out := refreshing.Invoke(context.Background(), test.ID, map[string]any{})
		status := http.StatusOK
		if out.CallFailure != nil {
			status = out.CallFailure.Kind.HTTPStatus()
		}
		if hooks != test.Hooks || !slices.Equal(statuses, test.Statuses) || status != statuses[len(statuses)-1] {
			t.Fatalf("%+v: hooks=%d statuses=%v outcome=%+v", test, hooks, statuses, out)
		}
	}

	mu.Lock()
	role = "user"
	mu.Unlock()
	if out := client.Invoke(context.Background(), "mixed.me", map[string]any{}); out.Kind != acidcat.OutcomeValue {
		t.Fatalf("expected authenticated ok, got %+v", out)
	}
	if out := client.Invoke(context.Background(), "mixed.admin", map[string]any{}); out.Kind != acidcat.OutcomeCallFailure || out.CallFailure.Kind != acidcat.KindForbidden {
		t.Fatalf("expected forbidden, got %+v", out)
	}
	if lastStatus != http.StatusForbidden {
		t.Fatalf("expected 403, got %d", lastStatus)
	}

	mu.Lock()
	role = "admin"
	mu.Unlock()
	if out := client.Invoke(context.Background(), "mixed.admin", map[string]any{}); out.Kind != acidcat.OutcomeValue {
		t.Fatalf("expected admin ok, got %+v", out)
	}

	if out := client.Invoke(context.Background(), "mixed.limited", map[string]any{}); out.Kind != acidcat.OutcomeCallFailure || out.CallFailure.Kind != acidcat.KindRateLimited || out.CallFailure.RetryAfterSeconds == nil || *out.CallFailure.RetryAfterSeconds != 30 {
		t.Fatalf("expected rate-limited with retryAfterSeconds 30, got %+v", out)
	}
	if lastStatus != http.StatusTooManyRequests || lastHeaders.Get("Retry-After") != "30" {
		t.Fatalf("expected 429 with Retry-After 30, got %d %q", lastStatus, lastHeaders.Get("Retry-After"))
	}
}

func TestHTTPClientTLS(t *testing.T) {
	app, err := acidcat.NewApp[struct{}]().
		Title("TLS Test").
		Target("api", "http").
		Capability(
			acidcat.NewCapability[struct{}, acidcat.NoInput, map[string]any, acidcat.NoFailure]("test.ping", "Ping.").
				Audience("api").
				ReadOnly().
				Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (map[string]any, error) {
					return map[string]any{"pong": true}, nil
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	surface := httpapi.NewSurface(app, struct{}{}, httpapi.Options{Target: "api"})
	srv := httptest.NewTLSServer(surface)
	defer srv.Close()

	untrusted, err := httpapi.NewClient(srv.URL)
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	out := untrusted.Invoke(context.Background(), "test.ping", map[string]any{})
	if out.Kind != acidcat.OutcomeCallFailure || out.CallFailure.Kind != acidcat.KindUnavailable {
		t.Fatalf("expected unavailable without trusted CA, got %+v", out)
	}

	invalidPEM := untrusted.TrustCertificate("not a valid pem")
	out = invalidPEM.Invoke(context.Background(), "test.ping", map[string]any{})
	if out.Kind != acidcat.OutcomeCallFailure || out.CallFailure.Kind != acidcat.KindUnavailable {
		t.Fatalf("expected unavailable with invalid PEM, got %+v", out)
	}

	certPEM := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw}))
	trusted := untrusted.TrustCertificate(certPEM)
	out = trusted.Invoke(context.Background(), "test.ping", map[string]any{})
	if out.Kind != acidcat.OutcomeValue || out.Value.(map[string]any)["pong"] != true {
		t.Fatalf("expected pong=true with trusted CA, got %+v", out)
	}
	var reused atomic.Bool
	ctx := httptrace.WithClientTrace(t.Context(), &httptrace.ClientTrace{
		GotConn: func(info httptrace.GotConnInfo) { reused.Store(info.Reused) },
	})
	next, err := trusted.Header("X-Request", "second")
	if err != nil {
		t.Fatal(err)
	}
	if out := next.Invoke(ctx, "test.ping", map[string]any{}); out.Kind != acidcat.OutcomeValue || !reused.Load() {
		t.Fatalf("expected connection reuse across header changes, got %+v", out)
	}
	if out := trusted.UnixSocket("missing.sock").Invoke(t.Context(), "test.ping", map[string]any{}); out.Kind != acidcat.OutcomeCallFailure || out.CallFailure.Kind != acidcat.KindUnavailable {
		t.Fatalf("socket change reused the TCP connection: %+v", out)
	}
}
