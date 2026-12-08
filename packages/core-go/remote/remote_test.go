package remote_test

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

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
