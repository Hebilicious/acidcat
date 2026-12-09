package mcp

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
)

type seqPayload struct {
	N int64 `json:"n"`
}

func testWebhookSecret() string {
	raw := make([]byte, 32)
	for i := range raw {
		raw[i] = 7
	}
	return "whsec_" + base64.StdEncoding.EncodeToString(raw)
}

func webhookSubscribeParams(eventName, targetURL string) map[string]any {
	return map[string]any{
		"name": eventName,
		"delivery": map[string]any{
			"mode":   "webhook",
			"url":    targetURL,
			"secret": testWebhookSecret(),
		},
	}
}

func quietWebhookOpener(t *testing.T) func() (pollSession, func()) {
	t.Helper()
	app, err := acidcat.NewApp[struct{}]().
		Title("Webhook Test").
		Target("mcp", "mcp").
		Event(
			acidcat.NewEvent[struct{}, acidcat.NoInput, acidcat.NoPayload]("test.quiet", "Never emit.").
				Audience("mcp").
				Subscribe(func(ctx context.Context, _ acidcat.NoInput, _ *acidcat.Subscription[struct{}], _ func(acidcat.Emitted[acidcat.NoPayload]) error) error {
					<-ctx.Done()
					return nil
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	return func() (pollSession, func()) {
		sess := acidcat.OpenSession(app, "mcp", struct{}{})
		return sess, sess.Close
	}
}

func twoOccurrenceOpener(t *testing.T) func() (pollSession, func()) {
	t.Helper()
	app, err := acidcat.NewApp[struct{}]().
		Title("Webhook Retry Test").
		Target("mcp", "mcp").
		Event(
			acidcat.NewEvent[struct{}, acidcat.NoInput, seqPayload]("test.seq", "Emit two occurrences.").
				Audience("mcp").
				Subscribe(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Subscription[struct{}], emit func(acidcat.Emitted[seqPayload]) error) error {
					for _, n := range []int64{1, 2} {
						if err := emit(acidcat.Emit(seqPayload{N: n})); err != nil {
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
	return func() (pollSession, func()) {
		sess := acidcat.OpenSession(app, "mcp", struct{}{})
		return sess, sess.Close
	}
}

func serverCertPEM(srv *httptest.Server) string {
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw}))
}

func TestWebhookDefaultOptions(t *testing.T) {
	defaults := DefaultWebhookOptions()
	if defaults.AllowPrivateNetworks {
		t.Fatal("default AllowPrivateNetworks should be false")
	}
	if defaults.Attempts != 5 {
		t.Fatalf("default Attempts = %d, want 5", defaults.Attempts)
	}
	if defaults.RetryWindow != 900*time.Second {
		t.Fatalf("default RetryWindow = %v, want 900s", defaults.RetryWindow)
	}
}

func TestWebhookPrivateNetworkPolicyRejectsLoopback(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	wh := newWebhooks(DefaultWebhookOptions())
	defer wh.close()

	_, rpcErr := wh.subscribe(context.Background(), "principal", webhookSubscribeParams("test.quiet", srv.URL+"/hook"), quietWebhookOpener(t))
	if rpcErr == nil {
		t.Fatal("expected loopback webhook subscription to be rejected by default")
	}
	if rpcErr.code != codeCallbackEndpoint {
		t.Fatalf("code = %d, want %d", rpcErr.code, codeCallbackEndpoint)
	}
	data, ok := rpcErr.data.(map[string]any)
	if !ok || data["reason"] != "connection_refused" {
		t.Fatalf("data = %#v, want reason=connection_refused", rpcErr.data)
	}
	if got := hits.Load(); got != 0 {
		t.Fatalf("receiver got %d requests, want 0", got)
	}
}

func TestWebhookVerificationTLS(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var parsed map[string]any
		_ = json.Unmarshal(body, &parsed)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"challenge": parsed["challenge"]})
	}))
	defer srv.Close()

	open := quietWebhookOpener(t)

	untrustedOpts := DefaultWebhookOptions()
	untrustedOpts.AllowPrivateNetworks = true
	untrusted := newWebhooks(untrustedOpts)
	defer untrusted.close()

	_, rpcErr := untrusted.subscribe(context.Background(), "principal", webhookSubscribeParams("test.quiet", srv.URL+"/hook"), open)
	if rpcErr == nil {
		t.Fatal("expected untrusted TLS webhook verification to fail")
	}
	if rpcErr.code != codeCallbackEndpoint {
		t.Fatalf("code = %d, want %d", rpcErr.code, codeCallbackEndpoint)
	}
	data, ok := rpcErr.data.(map[string]any)
	if !ok || data["reason"] != "tls_error" {
		t.Fatalf("data = %#v, want reason=tls_error", rpcErr.data)
	}

	trustedOpts := DefaultWebhookOptions()
	trustedOpts.AllowPrivateNetworks = true
	trustedOpts.TrustedCertificates = []string{serverCertPEM(srv)}
	trusted := newWebhooks(trustedOpts)
	defer trusted.close()

	res, rpcErr := trusted.subscribe(context.Background(), "principal", webhookSubscribeParams("test.quiet", srv.URL+"/hook"), open)
	if rpcErr != nil || res == nil {
		t.Fatalf("expected trusted TLS webhook verification to succeed, got res=%v err=%+v", res, rpcErr)
	}
}

func runWebhookRetryScenario(t *testing.T, opts WebhookOptions, expectedFirstAttempts int) {
	t.Helper()

	type delivery struct {
		n         int64
		webhookID string
	}
	var mu sync.Mutex
	var log []delivery
	done := make(chan struct{}, 1)

	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var parsed map[string]any
		_ = json.Unmarshal(body, &parsed)
		if parsed["type"] == "verification" {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"challenge": parsed["challenge"]})
			return
		}
		data, _ := parsed["data"].(map[string]any)
		nFloat, _ := data["n"].(float64)
		n := int64(nFloat)
		mu.Lock()
		log = append(log, delivery{n: n, webhookID: r.Header.Get("webhook-id")})
		mu.Unlock()
		if n == 1 {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		w.WriteHeader(http.StatusOK)
		select {
		case done <- struct{}{}:
		default:
		}
	}))
	defer srv.Close()

	opts.AllowPrivateNetworks = true
	opts.TrustedCertificates = []string{serverCertPEM(srv)}
	wh := newWebhooks(opts)
	defer wh.close()

	if _, rpcErr := wh.subscribe(context.Background(), "principal", webhookSubscribeParams("test.seq", srv.URL+"/hook"), twoOccurrenceOpener(t)); rpcErr != nil {
		t.Fatalf("subscribe failed: %+v", rpcErr)
	}

	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for second occurrence")
	}
	wh.close()

	mu.Lock()
	defer mu.Unlock()
	var first, second []string
	for _, d := range log {
		switch d.n {
		case 1:
			first = append(first, d.webhookID)
		case 2:
			second = append(second, d.webhookID)
		}
	}
	if len(first) != expectedFirstAttempts {
		t.Fatalf("first occurrence attempts = %d, want %d (log=%+v)", len(first), expectedFirstAttempts, log)
	}
	for _, id := range first {
		if id == "" || id != first[0] {
			t.Fatalf("expected identical non-empty webhook-id across retries, got %v", first)
		}
	}
	if len(second) != 1 {
		t.Fatalf("second occurrence attempts = %d, want 1 (log=%+v)", len(second), log)
	}
	if second[0] == first[0] {
		t.Fatalf("expected distinct webhook-id for second occurrence, got %q", second[0])
	}
}

func TestWebhookRetryLimit(t *testing.T) {
	opts := DefaultWebhookOptions()
	opts.Attempts = 3
	opts.RetryDelay = func(uint32) time.Duration { return 5 * time.Millisecond }
	runWebhookRetryScenario(t, opts, 3)
}

func TestWebhookRetryWindow(t *testing.T) {
	opts := DefaultWebhookOptions()
	opts.Attempts = 5
	opts.RetryWindow = 50 * time.Millisecond
	opts.RetryDelay = func(uint32) time.Duration { return 200 * time.Millisecond }
	runWebhookRetryScenario(t, opts, 1)
}
