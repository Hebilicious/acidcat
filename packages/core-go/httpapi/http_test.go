package httpapi_test

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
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
		Capability(
			acidcat.NewCapability[string, acidcat.NoInput, map[string]any, acidcat.NoFailure]("test.who", "Return caller.").
				Audience("api").
				ReadOnly().
				Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[string, acidcat.NoFailure]) (map[string]any, error) {
					return map[string]any{"caller": call.Context()}, nil
				}),
		).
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

func TestHTTPClientSSEAndWebSocketAndAuth(t *testing.T) {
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
	if _, cf := unauth.Capabilities(context.Background()); cf == nil {
		t.Fatal("expected refusal for unauthenticated client")
	}

	authed, err := unauth.Header("Authorization", "Bearer valid-token")
	if err != nil {
		t.Fatalf("Header: %v", err)
	}
	out := authed.Invoke(context.Background(), "test.who", map[string]any{})
	if out.Kind != acidcat.OutcomeValue || out.Value.(map[string]any)["caller"] != "alice" {
		t.Fatalf("expected caller alice, got %+v", out)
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
