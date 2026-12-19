package capnpapi_test

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"math/big"
	"net"
	"net/http"
	"os"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/httpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

type muxAppState struct {
	mu    sync.Mutex
	subs  []chan string
	token string
}

func newMuxAppState() *muxAppState {
	return &muxAppState{}
}

func (s *muxAppState) subscribe() chan string {
	ch := make(chan string, 16)
	s.mu.Lock()
	s.subs = append(s.subs, ch)
	s.mu.Unlock()
	return ch
}

func (s *muxAppState) emit(msg string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, ch := range s.subs {
		select {
		case ch <- msg:
		default:
		}
	}
}

type tickPayload struct {
	Message string `json:"message"`
}

func muxTestApp(t *testing.T) (*acidcat.Application[*muxAppState], *muxAppState) {
	t.Helper()
	state := newMuxAppState()
	app, err := acidcat.NewApp[*muxAppState]().
		Title("ALPN Mux Test").
		Target("api", "http", "capnp").
		Capability(
			acidcat.NewCapability[*muxAppState, addInput, addOutput, acidcat.NoFailure]("math.add", "Add two numbers.").
				Audience("api").
				Run(func(_ context.Context, in addInput, _ *acidcat.Call[*muxAppState, acidcat.NoFailure]) (addOutput, error) {
					return addOutput{Sum: in.A + in.B}, nil
				}),
		).
		Event(
			acidcat.NewEvent[*muxAppState, acidcat.NoInput, tickPayload]("ticks.emitted", "Emit tick messages.").
				Audience("api").
				TrySubscribe(func(_ context.Context, _ acidcat.NoInput, sub *acidcat.Subscription[*muxAppState]) (func(context.Context, func(acidcat.Emitted[tickPayload]) error) error, error) {
					ch := sub.Context().subscribe()
					return func(ctx context.Context, emit func(acidcat.Emitted[tickPayload]) error) error {
						for {
							select {
							case <-ctx.Done():
								return nil
							case msg := <-ch:
								if err := emit(acidcat.Emit(tickPayload{Message: msg})); err != nil {
									return nil
								}
							}
						}
					}, nil
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build app: %v", err)
	}
	return app, state
}

func muxTypedBindings(t *testing.T) *capnpapi.Bindings {
	t.Helper()
	const raw = `{
		"handle": "0xa1b2c3d4e5f60720",
		"services": {
			"api": {
				"id": "0xa1b2c3d4e5f60718",
				"methods": [
					{
						"name": "mathAdd",
						"id": "math.add",
						"kind": "call",
						"input": "MathAddInput",
						"result": "MathAddOutcome",
						"iface": "0xa1b2c3d4e5f60719",
						"ordinal": 0
					},
					{
						"name": "mathAddInvoke",
						"id": "math.add",
						"kind": "invoke",
						"input": "MathAddInput",
						"result": "MathAddOutcome",
						"ordinal": 1
					}
				]
			}
		},
		"types": {
			"MathAddInput": {
				"words": 2,
				"pointers": 0,
				"fields": [
					{"key": "a", "name": "a", "type": "Float64", "offset": 0},
					{"key": "b", "name": "b", "type": "Float64", "offset": 1}
				]
			},
			"MathAddOutput": {
				"words": 1,
				"pointers": 0,
				"fields": [
					{"key": "sum", "name": "sum", "type": "Float64", "offset": 0}
				]
			},
			"MathAddOutcome": {
				"words": 1,
				"pointers": 1,
				"tag": 0,
				"fields": [
					{"name": "value", "key": "value", "type": "MathAddOutput", "offset": 0, "arm": 0},
					{"name": "callFailure", "key": "callFailure", "type": "AcidCatCallFailure", "offset": 0, "arm": 1}
				]
			}
		}
	}`
	b, err := capnpapi.ParseBindings([]byte(raw), "api")
	if err != nil {
		t.Fatalf("parse bindings: %v", err)
	}
	return b
}

func selfSignedTLSWithPEM(t *testing.T) (*tls.Config, *tls.Config, string) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("keygen: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		DNSNames:     []string{"localhost"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatalf("cert: %v", err)
	}
	certPEM := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
	cert := tls.Certificate{Certificate: [][]byte{der}, PrivateKey: priv}
	parsed, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatalf("parse cert: %v", err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(parsed)
	return &tls.Config{
		MinVersion:   tls.VersionTLS13,
		Certificates: []tls.Certificate{cert},
	}, &tls.Config{
		MinVersion: tls.VersionTLS13,
		RootCAs:    pool,
	}, certPEM
}

func TestServeTLSALPNConcurrentCapnpAndHTTPS(t *testing.T) {
	app, state := muxTestApp(t)
	bindings := muxTypedBindings(t)
	serverTLS, clientTLS, certPEM := selfSignedTLSWithPEM(t)

	httpOpts := httpapi.DefaultOptions()
	httpOpts.Target = "api"
	httpOpts.Base = "/acidcat"
	httpSurf := httpapi.NewSurface(app, state, httpOpts)

	capnpSrv := capnpapi.NewServer(app, capnpapi.ServerOptions[*muxAppState]{
		Target:   "api",
		Bindings: bindings,
		Mode:     capnpapi.ModeGate,
		Authenticate: func(_ context.Context, req capnpapi.AuthRequest) (*muxAppState, *capnpapi.AuthRefusal, error) {
			if req.BearerToken != "secret-token" {
				return nil, &capnpapi.AuthRefusal{Status: 401, Message: "Unauthorized."}, nil
			}
			return state, nil, nil
		},
	})

	served, err := capnpapi.ServeTLSALPN(capnpSrv, []remote.Route{
		{Prefix: "/acidcat", Handler: httpSurf},
	}, capnpapi.MuxOptions{
		Address:   "127.0.0.1:0",
		TLSConfig: serverTLS,
	})
	if err != nil {
		t.Fatalf("ServeTLSALPN: %v", err)
	}
	defer served.Close(context.Background())

	if !strings.HasPrefix(served.URL, "https://") {
		t.Fatalf("expected https URL, got %q", served.URL)
	}

	callerTLS := clientTLS.Clone()
	callerTLS.ServerName = "localhost"
	callerTLS.NextProtos = []string{"h2", "http/1.1"}

	var wg sync.WaitGroup
	errs := make(chan error, 8)

	wg.Add(1)
	go func() {
		defer wg.Done()
		client, dialErr := capnpapi.Dial(context.Background(), capnpapi.DialOptions{
			Address:     served.Address,
			TLSConfig:   callerTLS,
			Bindings:    bindings,
			Mode:        capnpapi.ModeGate,
			BearerToken: "secret-token",
		})
		if dialErr != nil {
			errs <- dialErr
			return
		}
		defer client.Close(context.Background())
		var result addOutput
		out := client.InvokeInto(context.Background(), "math.add", addInput{A: 11, B: 31}, &result)
		if out.Kind != acidcat.OutcomeValue || result.Sum != 42 {
			errs <- context.DeadlineExceeded
			t.Errorf("typed Cap'n Proto invoke failed: %+v result=%+v", out, result)
		}
	}()

	wg.Add(1)
	go func() {
		defer wg.Done()
		h2Client := &http.Client{
			Transport: &http.Transport{
				TLSClientConfig:   remote.TLSConfig([]string{certPEM}),
				ForceAttemptHTTP2: true,
			},
		}
		defer h2Client.CloseIdleConnections()

		body := bytes.NewBufferString(`{"a":20,"b":22}`)
		resp, reqErr := h2Client.Post(served.URL+"/acidcat/capabilities/math.add", "application/json", body)
		if reqErr != nil {
			errs <- reqErr
			return
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Errorf("expected 200, got %d", resp.StatusCode)
		}
		if resp.TLS == nil || resp.TLS.Version != tls.VersionTLS13 {
			t.Errorf("expected TLS 1.3, got %+v", resp.TLS)
		}
		if resp.ProtoMajor != 2 {
			t.Errorf("expected HTTP/2 (ProtoMajor==2), got %s", resp.Proto)
		}
		var payload map[string]any
		if decErr := json.NewDecoder(resp.Body).Decode(&payload); decErr != nil {
			errs <- decErr
			return
		}
		val, _ := payload["value"].(map[string]any)
		if val["sum"] != float64(42) {
			t.Errorf("unexpected HTTP response: %+v", payload)
		}
	}()

	wg.Add(1)
	go func() {
		defer wg.Done()
		emptyALPN := remote.TLSConfig([]string{certPEM})
		emptyALPN.MinVersion = tls.VersionTLS13
		emptyALPN.NextProtos = nil
		h1Client := &http.Client{
			Transport: &http.Transport{
				TLSClientConfig:   emptyALPN,
				ForceAttemptHTTP2: false,
				TLSNextProto:      map[string]func(string, *tls.Conn) http.RoundTripper{},
			},
		}
		defer h1Client.CloseIdleConnections()
		resp, reqErr := h1Client.Get(served.URL + "/acidcat/capabilities")
		if reqErr != nil {
			errs <- reqErr
			return
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK || resp.ProtoMajor != 1 {
			t.Errorf("expected HTTP/1.1 200 for empty ALPN, got status=%d proto=%s", resp.StatusCode, resp.Proto)
		}
	}()

	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent request failed: %v", err)
	}

	if len(callerTLS.NextProtos) != 2 || callerTLS.NextProtos[0] != "h2" || callerTLS.NextProtos[1] != "http/1.1" {
		t.Fatalf("capnpapi.Dial mutated caller TLSConfig.NextProtos: %v", callerTLS.NextProtos)
	}

	httpClient, err := httpapi.NewClient(served.URL + "/acidcat")
	if err != nil {
		t.Fatalf("httpapi.NewClient: %v", err)
	}
	httpClient = httpClient.TrustCertificate(certPEM)
	sseCtx, sseCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer sseCancel()
	sseSub, cf := httpClient.Subscribe(sseCtx, "ticks.emitted", map[string]any{}, acidcat.SubscribeOptions{})
	if cf != nil {
		t.Fatalf("SSE subscribe failed: %+v", cf)
	}
	state.emit("hello-sse")
	occ, ok, err := sseSub.Next(sseCtx)
	if !ok || err != nil {
		t.Fatalf("SSE Next: ok=%v err=%v", ok, err)
	}
	if occ.Data.(map[string]any)["message"] != "hello-sse" {
		t.Fatalf("unexpected SSE payload: %+v", occ.Data)
	}
	sseSub.Cancel()

	wsClient, err := httpapi.NewClient(served.URL + "/acidcat")
	if err != nil {
		t.Fatalf("httpapi.NewClient ws: %v", err)
	}
	wsClient = wsClient.TrustCertificate(certPEM).Events(httpapi.EventTransportWebSocket)
	wsCtx, wsCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer wsCancel()
	wsSub, cf := wsClient.Subscribe(wsCtx, "ticks.emitted", map[string]any{}, acidcat.SubscribeOptions{})
	if cf != nil {
		t.Fatalf("WS subscribe failed: %+v", cf)
	}
	state.emit("hello-ws")
	occ, ok, err = wsSub.Next(wsCtx)
	if !ok || err != nil {
		t.Fatalf("WS Next: ok=%v err=%v", ok, err)
	}
	if occ.Data.(map[string]any)["message"] != "hello-ws" {
		t.Fatalf("unexpected WS payload: %+v", occ.Data)
	}
	wsSub.Cancel()

	tls12Cfg := remote.TLSConfig([]string{certPEM})
	tls12Cfg.MaxVersion = tls.VersionTLS12
	tls12Client := &http.Client{Transport: &http.Transport{TLSClientConfig: tls12Cfg}}
	defer tls12Client.CloseIdleConnections()
	if _, err := tls12Client.Get(served.URL + "/acidcat/capabilities"); err == nil {
		t.Fatal("expected TLS 1.2 client to be rejected")
	}
}

func TestServeTLSALPNSlowHandshakeDoesNotBlock(t *testing.T) {
	app, state := muxTestApp(t)
	serverTLS, clientTLS, certPEM := selfSignedTLSWithPEM(t)

	httpOpts := httpapi.DefaultOptions()
	httpOpts.Target = "api"
	httpOpts.Base = "/acidcat"
	httpSurf := httpapi.NewSurface(app, state, httpOpts)

	capnpSrv := capnpapi.NewServer(app, capnpapi.ServerOptions[*muxAppState]{
		Target:  "api",
		Mode:    capnpapi.ModeDirect,
		Context: state,
	})

	served, err := capnpapi.ServeTLSALPN(capnpSrv, []remote.Route{
		{Prefix: "/acidcat", Handler: httpSurf},
	}, capnpapi.MuxOptions{
		Address:   "127.0.0.1:0",
		TLSConfig: serverTLS,
	})
	if err != nil {
		t.Fatalf("ServeTLSALPN: %v", err)
	}
	defer served.Close(context.Background())

	stalled, err := net.DialTimeout("tcp", served.Address, time.Second)
	if err != nil {
		t.Fatalf("raw tcp dial: %v", err)
	}
	defer stalled.Close()

	capnpClient, err := capnpapi.Dial(context.Background(), capnpapi.DialOptions{
		Address:   served.Address,
		TLSConfig: clientTLS,
		Mode:      capnpapi.ModeDirect,
	})
	if err != nil {
		t.Fatalf("capnp dial while stalled peer connected: %v", err)
	}
	defer capnpClient.Close(context.Background())
	out := capnpClient.Invoke(context.Background(), "math.add", map[string]any{"a": 2, "b": 3})
	if out.Kind != acidcat.OutcomeValue || out.Value.(map[string]any)["sum"] != float64(5) {
		t.Fatalf("capnp invoke failed: %+v", out)
	}

	h2Client := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig:   remote.TLSConfig([]string{certPEM}),
			ForceAttemptHTTP2: true,
		},
	}
	defer h2Client.CloseIdleConnections()
	resp, err := h2Client.Get(served.URL + "/acidcat/capabilities")
	if err != nil {
		t.Fatalf("HTTPS GET while stalled peer connected: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.ProtoMajor != 2 {
		t.Fatalf("unexpected HTTPS response: status=%d proto=%s", resp.StatusCode, resp.Proto)
	}

	timeoutCapnpSrv := capnpapi.NewServer(app, capnpapi.ServerOptions[*muxAppState]{
		Target:  "api",
		Mode:    capnpapi.ModeDirect,
		Context: state,
	})
	timeoutServed, err := capnpapi.ServeTLSALPN(timeoutCapnpSrv, []remote.Route{
		{Prefix: "/acidcat", Handler: httpSurf},
	}, capnpapi.MuxOptions{
		Address:          "127.0.0.1:0",
		TLSConfig:        serverTLS,
		HandshakeTimeout: 150 * time.Millisecond,
	})
	if err != nil {
		t.Fatalf("ServeTLSALPN (short handshake timeout): %v", err)
	}
	defer timeoutServed.Close(context.Background())

	stalledTimeout, err := net.DialTimeout("tcp", timeoutServed.Address, time.Second)
	if err != nil {
		t.Fatalf("raw tcp dial (timeout check): %v", err)
	}
	defer stalledTimeout.Close()

	_ = stalledTimeout.SetReadDeadline(time.Now().Add(2 * time.Second))
	buf := make([]byte, 1)
	if _, readErr := stalledTimeout.Read(buf); readErr == nil || errors.Is(readErr, os.ErrDeadlineExceeded) {
		t.Fatalf("expected stalled TCP connection to be closed after handshake timeout, got err=%v", readErr)
	}
}

func TestServeTLSALPNGracefulCloseTerminatesStreams(t *testing.T) {
	beforeGoroutines := runtime.NumGoroutine()
	app, state := muxTestApp(t)
	serverTLS, clientTLS, certPEM := selfSignedTLSWithPEM(t)

	httpOpts := httpapi.DefaultOptions()
	httpOpts.Target = "api"
	httpOpts.Base = "/acidcat"
	httpSurf := httpapi.NewSurface(app, state, httpOpts)

	capnpSrv := capnpapi.NewServer(app, capnpapi.ServerOptions[*muxAppState]{
		Target:  "api",
		Mode:    capnpapi.ModeDirect,
		Context: state,
	})

	served, err := capnpapi.ServeTLSALPN(capnpSrv, []remote.Route{
		{Prefix: "/acidcat", Handler: httpSurf},
	}, capnpapi.MuxOptions{
		Address:          "127.0.0.1:0",
		TLSConfig:        serverTLS,
		HandshakeTimeout: 5 * time.Second,
	})
	if err != nil {
		t.Fatalf("ServeTLSALPN: %v", err)
	}

	stalled, err := net.DialTimeout("tcp", served.Address, time.Second)
	if err != nil {
		t.Fatalf("stalled dial: %v", err)
	}
	defer stalled.Close()

	h2Client := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig:   remote.TLSConfig([]string{certPEM}),
			ForceAttemptHTTP2: true,
		},
	}
	defer h2Client.CloseIdleConnections()
	sseResp, err := h2Client.Post(served.URL+"/acidcat/events/ticks.emitted", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatalf("SSE POST: %v", err)
	}
	defer sseResp.Body.Close()
	if sseResp.StatusCode != http.StatusOK || sseResp.ProtoMajor != 2 {
		t.Fatalf("expected HTTP/2 200 SSE stream, got status=%d proto=%s", sseResp.StatusCode, sseResp.Proto)
	}

	wsClient, err := httpapi.NewClient(served.URL + "/acidcat")
	if err != nil {
		t.Fatalf("ws NewClient: %v", err)
	}
	wsClient = wsClient.TrustCertificate(certPEM).Events(httpapi.EventTransportWebSocket)
	wsSub, cf := wsClient.Subscribe(context.Background(), "ticks.emitted", map[string]any{}, acidcat.SubscribeOptions{})
	if cf != nil {
		t.Fatalf("WS subscribe: %+v", cf)
	}

	capnpClient, err := capnpapi.Dial(context.Background(), capnpapi.DialOptions{
		Address:   served.Address,
		TLSConfig: clientTLS,
		Mode:      capnpapi.ModeDirect,
	})
	if err != nil {
		t.Fatalf("capnp Dial: %v", err)
	}
	defer capnpClient.Close(context.Background())
	capnpSub, cf := capnpClient.Subscribe(context.Background(), "ticks.emitted", map[string]any{}, acidcat.SubscribeOptions{})
	if cf != nil {
		t.Fatalf("capnp Subscribe: %+v", cf)
	}

	state.emit("before-close")
	if occ, ok := capnpSub.Next(context.Background()); !ok || occ.Data.(map[string]any)["message"] != "before-close" {
		t.Fatalf("expected capnp tick before close, ok=%v occ=%+v", ok, occ)
	}
	if occ, ok, err := wsSub.Next(context.Background()); !ok || err != nil || occ.Data.(map[string]any)["message"] != "before-close" {
		t.Fatalf("expected ws tick before close, ok=%v err=%v occ=%+v", ok, err, occ)
	}

	sseDone := make(chan string, 1)
	go func() {
		var buf strings.Builder
		scanner := bufio.NewScanner(sseResp.Body)
		for scanner.Scan() {
			buf.WriteString(scanner.Text())
			buf.WriteByte('\n')
		}
		sseDone <- buf.String()
	}()

	capnpDone := make(chan error, 1)
	go func() {
		for {
			if _, ok := capnpSub.Next(context.Background()); !ok {
				capnpDone <- capnpSub.Err()
				return
			}
		}
	}()

	wsDone := make(chan error, 1)
	go func() {
		for {
			_, ok, nextErr := wsSub.Next(context.Background())
			if !ok {
				wsDone <- nextErr
				return
			}
		}
	}()

	closeCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := served.Close(closeCtx); err != nil {
		t.Fatalf("served.Close: %v", err)
	}
	if err := served.Close(closeCtx); err != nil {
		t.Fatalf("second served.Close: %v", err)
	}

	select {
	case sseText := <-sseDone:
		if !strings.Contains(sseText, "event: complete") {
			t.Fatalf("expected SSE complete end event, got:\n%s", sseText)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("SSE subscription did not terminate on Close")
	}

	select {
	case err := <-wsDone:
		if err != nil {
			t.Fatalf("WS subscription ended with error: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("WS subscription did not terminate on Close")
	}

	select {
	case err := <-capnpDone:
		if err != nil {
			t.Fatalf("Cap'n Proto subscription ended with error: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Cap'n Proto subscription did not terminate on Close")
	}

	_ = capnpClient.Close(context.Background())
	_ = sseResp.Body.Close()
	h2Client.CloseIdleConnections()
	_ = stalled.Close()

	deadline := time.Now().Add(2 * time.Second)
	for runtime.NumGoroutine() > beforeGoroutines+2 && time.Now().Before(deadline) {
		runtime.Gosched()
		time.Sleep(10 * time.Millisecond)
	}
	if after := runtime.NumGoroutine(); after > beforeGoroutines+2 {
		t.Fatalf("goroutine count did not settle after Close: before=%d after=%d", beforeGoroutines, after)
	}
}

func TestServeListenerAndServeConn(t *testing.T) {
	app, state := muxTestApp(t)
	serverTLS, clientTLS, _ := selfSignedTLSWithPEM(t)

	srv := capnpapi.NewServer(app, capnpapi.ServerOptions[*muxAppState]{
		Target:  "api",
		Mode:    capnpapi.ModeDirect,
		Context: state,
	})

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen: %v", err)
	}
	served, err := capnpapi.ServeListener(srv, ln, capnpapi.ServeOptions{
		TLSConfig: serverTLS,
	})
	if err != nil {
		t.Fatalf("ServeListener: %v", err)
	}
	defer served.Close(context.Background())

	rawConn, err := tls.Dial("tcp", served.Address, &tls.Config{
		MinVersion: tls.VersionTLS13,
		RootCAs:    clientTLS.RootCAs,
		NextProtos: []string{capnpapi.ALPNProtocol},
	})
	if err != nil {
		t.Fatalf("tls.Dial: %v", err)
	}
	if got := rawConn.ConnectionState().NegotiatedProtocol; got != capnpapi.ALPNProtocol {
		_ = rawConn.Close()
		t.Fatalf("expected negotiated ALPN %q, got %q", capnpapi.ALPNProtocol, got)
	}
	client := capnpapi.NewClient(rawConn, capnpapi.DialOptions{Mode: capnpapi.ModeDirect})
	defer client.Close(context.Background())
	out := client.Invoke(context.Background(), "math.add", map[string]any{"a": 4, "b": 6})
	if out.Kind != acidcat.OutcomeValue || out.Value.(map[string]any)["sum"] != float64(10) {
		t.Fatalf("ServeListener invoke failed: %+v", out)
	}

	serverConn, clientConn := net.Pipe()
	connDone := make(chan error, 1)
	go func() {
		connDone <- srv.ServeConn(serverConn)
	}()
	pipeClient := capnpapi.NewClient(clientConn, capnpapi.DialOptions{Mode: capnpapi.ModeDirect})
	out = pipeClient.Invoke(context.Background(), "math.add", map[string]any{"a": 9, "b": 1})
	if out.Kind != acidcat.OutcomeValue || out.Value.(map[string]any)["sum"] != float64(10) {
		t.Fatalf("ServeConn invoke failed: %+v", out)
	}
	_ = pipeClient.Close(context.Background())
	select {
	case err := <-connDone:
		if err != nil {
			t.Fatalf("ServeConn returned error: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("ServeConn did not return after client closed")
	}

	if err := srv.ServeConn(nil); err == nil {
		t.Fatal("expected ServeConn(nil) to fail")
	}
	if _, err := capnpapi.ServeListener(srv, nil, capnpapi.ServeOptions{}); err == nil {
		t.Fatal("expected ServeListener(nil) to fail")
	}
	if _, err := capnpapi.ServeTLSALPN(srv, nil, capnpapi.MuxOptions{}); err == nil {
		t.Fatal("expected ServeTLSALPN without TLSConfig to fail")
	}
}
