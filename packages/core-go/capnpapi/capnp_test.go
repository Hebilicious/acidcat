package capnpapi_test

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"math/big"
	"net"
	"testing"
	"time"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi"
)

type addInput struct {
	A float64 `json:"a"`
	B float64 `json:"b"`
}

type addOutput struct {
	Sum float64 `json:"sum"`
}

func TestCapnpTLS13(t *testing.T) {
	app, err := acidcat.NewApp[struct{}]().
		Title("Capnp Go Test").
		Target("api", "capnp").
		Capability(
			acidcat.NewCapability[struct{}, addInput, addOutput, acidcat.NoFailure]("math.add", "Add two numbers.").
				Audience("api").
				Run(func(_ context.Context, in addInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (addOutput, error) {
					return addOutput{Sum: in.A + in.B}, nil
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build app: %v", err)
	}

	serverTLS, clientTLS := selfSignedTLSConfigs(t)
	srv := capnpapi.NewServer(app, capnpapi.ServerOptions[struct{}]{
		Target:  "api",
		Mode:    capnpapi.ModeDirect,
		Context: struct{}{},
	})
	served, err := capnpapi.Serve(srv, capnpapi.ServeOptions{
		Address:   "127.0.0.1:0",
		TLSConfig: serverTLS,
	})
	if err != nil {
		t.Fatalf("serve tls: %v", err)
	}
	defer served.Close(context.Background())

	client, err := capnpapi.Dial(context.Background(), capnpapi.DialOptions{
		Address:   served.Address,
		TLSConfig: clientTLS,
		Mode:      capnpapi.ModeDirect,
	})
	if err != nil {
		t.Fatalf("dial tls: %v", err)
	}
	defer client.Close(context.Background())

	out := client.Invoke(context.Background(), "math.add", map[string]any{"a": 7, "b": 8})
	if out.Kind != acidcat.OutcomeValue || out.Value.(map[string]any)["sum"] != float64(15) {
		t.Fatalf("tls invoke failed: %+v", out)
	}
}

func selfSignedTLSConfigs(t *testing.T) (*tls.Config, *tls.Config) {
	t.Helper()
	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("keygen: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "127.0.0.1"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatalf("cert: %v", err)
	}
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
	}
}
