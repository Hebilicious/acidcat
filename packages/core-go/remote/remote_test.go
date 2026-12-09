package remote_test

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/httpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

func testApp(t *testing.T) *acidcat.Application[struct{}] {
	t.Helper()
	app, err := acidcat.NewApp[struct{}]().
		Title("Remote Test").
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
	return app
}

func TestServeUnixAndCleanup(t *testing.T) {
	app := testApp(t)
	surface := httpapi.NewSurface(app, struct{}{}, httpapi.Options{Target: "api", Base: "/api"})
	socketPath := filepath.Join(t.TempDir(), "test.sock")

	srv, err := remote.ServeUnix(socketPath, []remote.Route{{Prefix: "/api", Handler: surface}})
	if err != nil {
		t.Fatalf("ServeUnix: %v", err)
	}
	client, err := httpapi.NewClient(srv.URL() + "/api")
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	client = client.UnixSocket(socketPath)
	out := client.Invoke(context.Background(), "test.ping", map[string]any{})
	if out.Kind != acidcat.OutcomeValue || out.Value.(map[string]any)["pong"] != true {
		t.Fatalf("expected pong=true, got %+v", out)
	}
	srv.Close()
	if _, err := os.Stat(socketPath); !os.IsNotExist(err) {
		t.Fatalf("expected socket file removed after Close, stat err=%v", err)
	}
}

func TestServeUntilCancelledPortInUse(t *testing.T) {
	app := testApp(t)
	surface := httpapi.NewSurface(app, struct{}{}, httpapi.Options{Target: "api", Base: "/api"})
	first, err := remote.Serve("127.0.0.1:0", []remote.Route{{Prefix: "/api", Handler: surface}})
	if err != nil {
		t.Fatalf("Serve: %v", err)
	}
	defer first.Close()

	err = remote.ServeUntilCancelled(context.Background(), remote.Listen{Address: first.Addr}, []remote.Route{{Prefix: "/api", Handler: surface}}, nil)
	cf, ok := err.(*acidcat.CallFailure)
	if !ok || cf.Kind != acidcat.KindUnavailable || !strings.Contains(cf.Message, "is in use") {
		t.Fatalf("expected unavailable port in use, got %v", err)
	}
}

func TestRefusalPanicsOutside400To599(t *testing.T) {
	defer func() {
		if recover() == nil {
			t.Fatal("expected panic for status 200")
		}
	}()
	remote.NewRefusal(http.StatusOK, "ok")
}

func selfSignedTLS(t *testing.T) (*tls.Config, string) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "localhost"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		DNSNames:     []string{"localhost"},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatalf("create cert: %v", err)
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyDER, err := x509.MarshalECPrivateKey(priv)
	if err != nil {
		t.Fatalf("marshal key: %v", err)
	}
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	pair, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		t.Fatalf("key pair: %v", err)
	}
	return &tls.Config{
		Certificates: []tls.Certificate{pair},
		MinVersion:   tls.VersionTLS13,
	}, string(certPEM)
}

func TestServeTLS13AndHTTP2(t *testing.T) {
	app := testApp(t)
	surface := httpapi.NewSurface(app, struct{}{}, httpapi.Options{Target: "api", Base: "/api"})
	tlsCfg, certPEM := selfSignedTLS(t)

	srv, err := remote.ServeTLS("127.0.0.1:0", tlsCfg, []remote.Route{{Prefix: "/api", Handler: surface}})
	if err != nil {
		t.Fatalf("ServeTLS: %v", err)
	}
	defer srv.Close()

	if !strings.HasPrefix(srv.URL(), "https://") {
		t.Fatalf("expected https URL, got %q", srv.URL())
	}

	client, err := httpapi.NewClient(srv.URL() + "/api")
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	client = client.TrustCertificate(certPEM)
	out := client.Invoke(context.Background(), "test.ping", map[string]any{})
	if out.Kind != acidcat.OutcomeValue || out.Value.(map[string]any)["pong"] != true {
		t.Fatalf("expected pong=true over TLS 1.3, got %+v", out)
	}

	h2Client := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig:   remote.TLSConfig([]string{certPEM}),
			ForceAttemptHTTP2: true,
		},
	}
	resp, err := h2Client.Get(srv.URL() + "/api/capabilities")
	if err != nil {
		t.Fatalf("HTTPS GET: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}
	if resp.TLS == nil || resp.TLS.Version != tls.VersionTLS13 {
		t.Fatalf("expected TLS 1.3, got %+v", resp.TLS)
	}
	if resp.ProtoMajor != 2 {
		t.Fatalf("expected HTTP/2 over TLS 1.3, got %s", resp.Proto)
	}

	tls12Cfg := remote.TLSConfig([]string{certPEM})
	tls12Cfg.MaxVersion = tls.VersionTLS12
	tls12Client := &http.Client{Transport: &http.Transport{TLSClientConfig: tls12Cfg}}
	if _, err := tls12Client.Get(srv.URL() + "/api/capabilities"); err == nil {
		t.Fatal("expected TLS 1.2 client to be rejected by TLS 1.3 server")
	}
}

func TestServeUntilCancelledCustomListenerWithTLS(t *testing.T) {
	app := testApp(t)
	surface := httpapi.NewSurface(app, struct{}{}, httpapi.Options{Target: "api", Base: "/api"})
	tlsCfg, certPEM := selfSignedTLS(t)

	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("net.Listen: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	urlCh := make(chan string, 1)
	done := make(chan error, 1)
	go func() {
		done <- remote.ServeUntilCancelled(
			ctx,
			remote.Listen{Listener: ln, TLSConfig: tlsCfg},
			[]remote.Route{{Prefix: "/api", Handler: surface}},
			func(url string) { urlCh <- url },
		)
	}()

	url := <-urlCh
	if !strings.HasPrefix(url, "https://") {
		t.Fatalf("expected https URL from custom listener with TLS, got %q", url)
	}
	client, err := httpapi.NewClient(url + "/api")
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	client = client.TrustCertificate(certPEM)
	out := client.Invoke(context.Background(), "test.ping", map[string]any{})
	if out.Kind != acidcat.OutcomeValue || out.Value.(map[string]any)["pong"] != true {
		t.Fatalf("expected pong=true, got %+v", out)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatalf("ServeUntilCancelled: %v", err)
	}
}

func TestTLSConfigMinVersion(t *testing.T) {
	if cfg := remote.TLSConfig(nil); cfg.MinVersion < tls.VersionTLS12 {
		t.Fatalf("default TLSConfig MinVersion = %#x, want >= %#x", cfg.MinVersion, tls.VersionTLS12)
	}
	srv := httptest.NewTLSServer(http.NewServeMux())
	defer srv.Close()
	certPEM := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw}))
	if cfg := remote.TLSConfig([]string{certPEM}); cfg.MinVersion < tls.VersionTLS12 {
		t.Fatalf("trusted TLSConfig MinVersion = %#x, want >= %#x", cfg.MinVersion, tls.VersionTLS12)
	}
}

func TestIsGloballyRoutable(t *testing.T) {
	cases := []struct {
		addr string
		want bool
	}{
		{"127.0.0.1", false},
		{"::1", false},
		{"10.0.0.1", false},
		{"172.16.0.1", false},
		{"192.168.1.1", false},
		{"169.254.169.254", false},
		{"fe80::1", false},
		{"100.64.0.1", false},
		{"fc00::1", false},
		{"::ffff:127.0.0.1", false},
		{"::ffff:10.0.0.1", false},
		{"93.184.216.34", true},
		{"2606:2800:220:1:248:1893:25c8:1946", true},
		{"::ffff:93.184.216.34", true},
	}
	for _, tc := range cases {
		got := remote.IsGloballyRoutable(netip.MustParseAddr(tc.addr))
		if got != tc.want {
			t.Errorf("IsGloballyRoutable(%q) = %v, want %v", tc.addr, got, tc.want)
		}
	}
}
