package httpapi_test

import (
	"context"
	"encoding/pem"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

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
}
