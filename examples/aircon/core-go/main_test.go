package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Hebilicious/acidcat/examples/aircon/core-go/acidcatgen"
	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/cli"
	"github.com/Hebilicious/acidcat/packages/core-go/httpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/mcp"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

func airconDir(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate test file")
	}
	return filepath.Clean(filepath.Join(filepath.Dir(file), ".."))
}

func TestCatalogMatchesPklByteForByte(t *testing.T) {
	app, _ := buildAircon()
	want, err := os.ReadFile(filepath.Join(airconDir(t), "acidcatgen", "aircon.acidcat.json"))
	if err != nil {
		t.Fatalf("read catalog: %v", err)
	}
	if app.RenderCatalog() != string(want) {
		t.Fatalf("rendered catalog does not match acidcatgen/aircon.acidcat.json")
	}
}

func TestMCPSkillChecks(t *testing.T) {
	app, _ := buildAircon()
	unit := newUnit(false)
	surf := mcp.WithRequestContext(app, func(r *http.Request) (*Unit, *remote.Refusal) {
		return unit.withRequest("admin-secret", true, 0, strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")), nil
	}, mcp.NewOptions("aircon", "0.1.0"))
	served, err := remote.Serve("127.0.0.1:0", []remote.Route{{Prefix: "/mcp", Handler: surf}})
	if err != nil {
		t.Fatalf("serve mcp: %v", err)
	}
	defer served.Close()

	catalogBytes, err := os.ReadFile(filepath.Join(airconDir(t), "acidcatgen", "aircon.acidcat.json"))
	if err != nil {
		t.Fatalf("read catalog: %v", err)
	}
	repoRoot := filepath.Clean(filepath.Join(airconDir(t), "..", ".."))
	cmd := exec.Command("node", "test-support/check-mcp-skills.ts", served.URL()+"/mcp", string(catalogBytes), "mcp", "aircon")
	cmd.Dir = repoRoot
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("check-mcp-skills failed (%v):\n%s", err, out)
	}
	var checks []map[string]any
	if err := json.Unmarshal(out, &checks); err != nil {
		t.Fatalf("parse checks (%v):\n%s", err, out)
	}
	foundDigest := false
	for _, c := range checks {
		if c["passed"] != true {
			t.Fatalf("failed skill check: %#v", c)
		}
		if name, _ := c["name"].(string); strings.HasPrefix(name, "the size and the digest") {
			foundDigest = true
		}
	}
	if !foundDigest {
		t.Fatalf("missing digest check in %#v", checks)
	}
}

func TestUnitThroughSession(t *testing.T) {
	app, _ := buildAircon()
	unit := newUnit(false)
	session := acidcat.OpenSession(app, "mcp", unit)
	defer session.Close()
	ctx := context.Background()

	out := session.Invoke(ctx, "aircon.mode.set", map[string]any{"mode": "heat"})
	if out.Kind != acidcat.OutcomeFailure || !acidcat.JSONEqual(out.Failure, map[string]any{"_tag": "PoweredOff"}) {
		t.Fatalf("expected PoweredOff, got %#v", out)
	}
	out = session.Invoke(ctx, "aircon.power.set", map[string]any{"on": true})
	if out.Kind != acidcat.OutcomeValue || out.Value != nil {
		t.Fatalf("expected nil value, got %#v", out)
	}
	out = session.Invoke(ctx, "aircon.temperature.set", map[string]any{"celsius": 40})
	if out.Kind != acidcat.OutcomeCallFailure || out.CallFailure.Kind != acidcat.KindInvalidInput {
		t.Fatalf("expected invalid-input, got %#v", out)
	}
	out = session.Invoke(ctx, "aircon.schedule.set", map[string]any{"days": []any{"sat"}})
	if out.Kind != acidcat.OutcomeValue || !acidcat.JSONEqual(out.Value, map[string]any{"days": []any{"sat"}, "hours": []any{7}}) {
		t.Fatalf("expected default hour 7, got %#v", out)
	}
	for _, bad := range []map[string]any{
		{"days": []any{"noon"}},
		{"days": []any{"mon"}, "hours": []any{24}},
	} {
		out = session.Invoke(ctx, "aircon.schedule.set", bad)
		if out.Kind != acidcat.OutcomeCallFailure || out.CallFailure.Kind != acidcat.KindInvalidInput {
			t.Fatalf("expected invalid-input for %v, got %#v", bad, out)
		}
	}
	unit.setOnline(false)
	out = session.Invoke(ctx, "aircon.fan.set", map[string]any{"speed": "high"})
	if out.Kind != acidcat.OutcomeFailure || !acidcat.JSONEqual(out.Failure, map[string]any{"_tag": "Offline"}) {
		t.Fatalf("expected Offline, got %#v", out)
	}
}

func TestStatusChangedEventAndStateAndAvailability(t *testing.T) {
	app, _ := buildAircon()
	unit := newUnit(false)
	session := acidcat.OpenSession(app, "app", unit)
	defer session.Close()
	ctx := context.Background()

	stream, cf := session.Subscribe(ctx, "aircon.status.changed", map[string]any{}, acidcat.SubscribeOptions{})
	if cf != nil {
		t.Fatalf("subscribe: %v", cf)
	}
	state := session.State("aircon.status.get")
	if state == nil || state.Snapshot().(map[string]any)["power"] != false {
		t.Fatalf("expected initial state power=false")
	}
	if session.State("aircon.power.set") != nil {
		t.Fatal("expected nil state for aircon.power.set")
	}

	session.Invoke(ctx, "aircon.power.set", map[string]any{"on": true})
	session.Invoke(ctx, "aircon.power.set", map[string]any{"on": true})
	session.Invoke(ctx, "aircon.fan.set", map[string]any{"speed": "high"})

	occ1, ok, err := stream.Next(ctx)
	if !ok || err != nil || occ1.Name != "aircon.status.changed" {
		t.Fatalf("first occ: %#v ok=%v err=%v", occ1, ok, err)
	}
	if !acidcat.JSONEqual(occ1.Data, map[string]any{"power": true, "mode": "cool", "fan": "auto", "targetCelsius": 22, "roomCelsius": 25}) {
		t.Fatalf("unexpected first occ data: %#v", occ1.Data)
	}
	occ2, ok, err := stream.Next(ctx)
	if !ok || err != nil {
		t.Fatalf("second occ: %#v ok=%v err=%v", occ2, ok, err)
	}
	data2 := occ2.Data.(map[string]any)
	if data2["fan"] != "high" || data2["power"] != true {
		t.Fatalf("unexpected second occ data: %#v", occ2.Data)
	}
	if !state.Changed(ctx) || state.Snapshot().(map[string]any)["power"] != true {
		t.Fatalf("state did not update")
	}

	stream.Cancel()
	select {
	case <-stream.Ended():
	case <-time.After(5 * time.Second):
		t.Fatal("subscription did not end")
	}
	if unit.subscriberCount() != 0 {
		t.Fatalf("subscriber still registered after cancel")
	}

	fw := session.Invoke(ctx, "aircon.firmware.update", map[string]any{})
	if fw.Kind != acidcat.OutcomeFailure || !acidcat.JSONEqual(fw.Failure, map[string]any{"_tag": "UpToDate", "version": "1.0.0"}) {
		t.Fatalf("expected UpToDate, got %#v", fw)
	}
	unit.setOnline(false)
	fw = session.Invoke(ctx, "aircon.firmware.update", map[string]any{})
	if fw.Kind != acidcat.OutcomeCallFailure || fw.CallFailure.Kind != acidcat.KindUnavailable {
		t.Fatalf("expected unavailable when offline, got %#v", fw)
	}
}

func humanConstant(t *testing.T, name string) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(airconDir(t), "test", "human.ts"))
	if err != nil {
		t.Fatalf("read test/human.ts: %v", err)
	}
	prefix := "export const " + name + " = \""
	for _, line := range strings.Split(string(raw), "\n") {
		if strings.HasPrefix(line, prefix) && strings.HasSuffix(line, "\";") {
			return strings.TrimSuffix(strings.TrimPrefix(line, prefix), "\";")
		}
	}
	t.Fatalf("constant %s not found in test/human.ts", name)
	return ""
}

func TestCLIAliasesAndHumanOutput(t *testing.T) {
	app, output := buildAircon()
	runCLI := func(unit *Unit, args []string, terminal bool) (int, string) {
		var out strings.Builder
		ioCfg := &cli.CLIIO{
			Stdout: func(s string) { out.WriteString(s) },
			Stderr: func(s string) { t.Fatalf("unexpected stderr: %s", s) },
			Write:  func(s string) { out.WriteString(s) },
			Ctx:    context.Background(),
		}
		opts := cli.NewCLIOptions("aircon", "0.1.0").WithOutput(output)
		if terminal {
			h := cli.OutputFormHuman
			opts.AutoForm = &h
		}
		code, problem := cli.RunCLI(app, unit, opts, args, ioCfg)
		if problem != "" {
			t.Fatalf("CLI problem: %s", problem)
		}
		return code, out.String()
	}

	unit := newUnit(false)
	if code, _ := runCLI(unit, []string{"--on"}, false); code != 0 || !unit.status.Get().Power {
		t.Fatalf("--on failed")
	}
	if code, _ := runCLI(unit, []string{"--off"}, false); code != 0 || unit.status.Get().Power {
		t.Fatalf("--off failed")
	}
	code, defaultOut := runCLI(unit, []string{}, false)
	if code != 0 || !strings.Contains(defaultOut, `"power":false`) {
		t.Fatalf("default alias failed: code=%d out=%q", code, defaultOut)
	}
	if code, report := runCLI(unit, []string{"export", "report"}, false); code != 0 || report == "" {
		t.Fatalf("export report failed: %d %q", code, report)
	}
	if code, _ := runCLI(unit, []string{"fan", "high"}, false); code != 0 || unit.status.Get().Fan != "high" {
		t.Fatalf("fan high failed")
	}
	if code, _ := runCLI(unit, []string{"fan", "auto"}, false); code != 0 || unit.status.Get().Fan != "auto" {
		t.Fatalf("fan auto failed")
	}
	if code, _ := runCLI(unit, []string{"fan", "--speed", "low"}, false); code != 0 || unit.status.Get().Fan != "low" {
		t.Fatalf("fan --speed low failed")
	}
	if code, _ := runCLI(unit, []string{"aircon", "power", "--on"}, false); code != 0 || !unit.status.Get().Power {
		t.Fatalf("aircon power --on failed")
	}

	code, text := runCLI(newUnit(false), []string{"status"}, true)
	if code != 0 || text != humanConstant(t, "STATUS_OFF") {
		t.Fatalf("terminal status: code=%d text=%q", code, text)
	}
	code, jsonText := runCLI(newUnit(false), []string{"status", "--json"}, true)
	if code != 0 || !strings.Contains(jsonText, `"power":false`) {
		t.Fatalf("terminal --json: code=%d text=%q", code, jsonText)
	}
	code, defaultJSON := runCLI(newUnit(false), []string{"--json"}, true)
	if code != 0 || defaultJSON != jsonText {
		t.Fatalf("terminal default --json: code=%d text=%q", code, defaultJSON)
	}
	offline := newUnit(false)
	offline.setOnline(false)
	code, offText := runCLI(offline, []string{"aircon", "status", "get"}, true)
	if code != 1 || offText != humanConstant(t, "OFFLINE") {
		t.Fatalf("terminal offline: code=%d text=%q", code, offText)
	}
}

func TestAirconCapnpSurface(t *testing.T) {
	data, err := os.ReadFile(filepath.Join(airconDir(t), "acidcatgen", "aircon.bindings.json"))
	if err != nil {
		t.Fatal(err)
	}
	bindings, err := capnpapi.ParseBindings(data, "api")
	if err != nil {
		t.Fatal(err)
	}
	t.Run("session", func(t *testing.T) { testAirconCapnp(t, nil, false, false, false) })
	t.Run("typed", func(t *testing.T) { testAirconCapnp(t, bindings, false, false, false) })
	t.Run("typed zstd", func(t *testing.T) { testAirconCapnp(t, bindings, false, true, false) })
	t.Run("typed zstd stream", func(t *testing.T) { testAirconCapnp(t, bindings, false, false, true) })
	t.Run("typed denied", func(t *testing.T) { testAirconCapnp(t, bindings, true, false, false) })
}

func testAirconCapnp(t *testing.T, bindings *capnpapi.Bindings, denied, compressed, streaming bool) {
	builder, _ := airconApp()
	var resolutions, reached atomic.Int32
	probe := func(*Unit) *acidcat.CallFailure { reached.Add(1); return nil }
	app, err := builder.Scope("admin", func(u *Unit) *acidcat.CallFailure { resolutions.Add(1); return requireAdmin("")(u) }).Guard("aircon.schedule.set", probe).Guard("aircon.status.changed", probe).Build()
	if err != nil {
		t.Fatal(err)
	}
	unit := newUnit(false)
	token := "admin"
	if denied {
		token = ""
	}
	srv := capnpapi.NewServer(app, capnpapi.ServerOptions[*Unit]{
		Bindings: bindings,
		Target:   "api",
		Authenticate: func(_ context.Context, req capnpapi.AuthRequest) (*Unit, *capnpapi.AuthRefusal, error) {
			return unit.withRequest("admin", true, 0, req.BearerToken), nil, nil
		},
	})
	served, err := capnpapi.Serve(srv, capnpapi.ServeOptions{Zstd: compressed, ZstdStream: streaming, Address: "127.0.0.1:0"})
	if err != nil {
		t.Fatalf("serve capnp: %v", err)
	}
	defer served.Close(context.Background())

	client, err := capnpapi.Dial(context.Background(), capnpapi.DialOptions{Zstd: compressed, ZstdStream: streaming,
		Bindings:    bindings,
		Address:     served.Address,
		BearerToken: token,
	})
	if err != nil {
		t.Fatalf("dial capnp: %v", err)
	}
	defer client.Close(context.Background())

	if resolutions.Load() != 0 {
		t.Fatal("scope resolved before first use")
	}
	if denied {
		defer func() {
			if resolutions.Load() != 1 || reached.Load() != 0 {
				t.Fatalf("resolutions %d, guarded operations %d", resolutions.Load(), reached.Load())
			}
		}()
		out := client.Invoke(context.Background(), "aircon.schedule.set", map[string]any{"days": []any{}})
		if out.CallFailure == nil || out.CallFailure.Kind != acidcat.KindUnauthenticated {
			t.Fatalf("schedule outcome: %v", out)
		}
		_, cf := client.Subscribe(context.Background(), "aircon.status.changed", map[string]any{}, acidcat.SubscribeOptions{})
		if cf == nil || cf.Kind != acidcat.KindUnauthenticated {
			t.Fatalf("subscribe failure: %v", cf)
		}
		return
	}
	initial := client.Invoke(context.Background(), "aircon.status.get", map[string]any{})
	if initial.Kind != acidcat.OutcomeValue || initial.Value.(map[string]any)["power"] != false {
		t.Fatalf("expected initial power=false, got %+v", initial)
	}

	var sub *capnpapi.Subscription
	var cf *acidcat.CallFailure
	if bindings != nil {
		sub, cf = capnpapi.SubscribeAs[acidcatgen.Status](t.Context(), client, "aircon.status.changed", map[string]any{}, acidcat.SubscribeOptions{})
	} else {
		sub, cf = client.Subscribe(context.Background(), "aircon.status.changed", map[string]any{}, acidcat.SubscribeOptions{})
	}
	if cf != nil {
		t.Fatalf("subscribe status.changed: %v", cf)
	}
	defer sub.Cancel(context.Background())

	setOut := client.Invoke(context.Background(), "aircon.power.set", map[string]any{"on": true})
	if setOut.Kind != acidcat.OutcomeValue {
		t.Fatalf("power.set failed: %+v", setOut)
	}
	occ, ok := sub.Next(context.Background())
	if !ok {
		t.Fatal("missing status event")
	}
	if bindings != nil {
		status := occ.Data.(*acidcatgen.Status)
		if !status.Power || *status != unit.status.Get() {
			t.Fatalf("wrong typed status event: %+v", status)
		}
	} else if occ.Data.(map[string]any)["power"] != true {
		t.Fatalf("expected power=true occurrence, got ok=%v occ=%+v", ok, occ)
	}

	var status acidcatgen.Status
	read := client.InvokeInto(t.Context(), "aircon.status.get", nil, &status)
	if read.Kind != acidcat.OutcomeValue || status != unit.status.Get() {
		t.Fatalf("typed status: %+v (%+v)", status, read)
	}
	st, cf := client.StateValue(context.Background(), "aircon.status.get")
	if cf != nil || st.(map[string]any)["power"] != true {
		t.Fatalf("expected state power=true, got %+v (%v)", st, cf)
	}
}

func TestAirconSinglePortTLSALPN(t *testing.T) {
	data, err := os.ReadFile(filepath.Join(airconDir(t), "acidcatgen", "aircon.bindings.json"))
	if err != nil {
		t.Fatal(err)
	}
	bindings, err := capnpapi.ParseBindings(data, "api")
	if err != nil {
		t.Fatal(err)
	}
	app, _ := buildAircon()
	unit := newUnit(false)

	priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "localhost"},
		DNSNames:     []string{"localhost"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &priv.PublicKey, priv)
	if err != nil {
		t.Fatal(err)
	}
	certPEM := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
	parsed, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	pool.AddCert(parsed)

	httpOpts := httpapi.DefaultOptions()
	httpOpts.Target = "api"
	httpOpts.Base = "/api"
	httpSurf := httpapi.NewSurface(app, unit, httpOpts)

	capnpSrv := capnpapi.NewServer(app, capnpapi.ServerOptions[*Unit]{
		Bindings: bindings,
		Target:   "api",
		Context:  unit,
	})
	served, err := capnpapi.ServeTLSALPN(capnpSrv, []remote.Route{{Prefix: "/api", Handler: httpSurf}}, capnpapi.MuxOptions{
		Address: "127.0.0.1:0",
		TLSConfig: &tls.Config{
			MinVersion:   tls.VersionTLS13,
			Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: priv}},
		},
	})
	if err != nil {
		t.Fatalf("ServeTLSALPN: %v", err)
	}
	defer served.Close(context.Background())

	client, err := capnpapi.Dial(context.Background(), capnpapi.DialOptions{
		Address:   served.Address,
		TLSConfig: &tls.Config{MinVersion: tls.VersionTLS13, RootCAs: pool},
		Bindings:  bindings,
	})
	if err != nil {
		t.Fatalf("capnpapi.Dial: %v", err)
	}
	defer client.Close(context.Background())
	if out := client.Invoke(context.Background(), "aircon.power.set", map[string]any{"on": true}); out.Kind != acidcat.OutcomeValue {
		t.Fatalf("power.set over ALPN Cap'n Proto: %+v", out)
	}

	h2 := &http.Client{
		Transport: &http.Transport{
			TLSClientConfig:   remote.TLSConfig([]string{certPEM}),
			ForceAttemptHTTP2: true,
		},
	}
	defer h2.CloseIdleConnections()
	resp, err := h2.Post(served.URL+"/api/capabilities/aircon.status.get", "application/json", strings.NewReader(`{}`))
	if err != nil {
		t.Fatalf("HTTP/2 status.get: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || resp.ProtoMajor != 2 {
		t.Fatalf("expected HTTP/2 200, got %d %s", resp.StatusCode, resp.Proto)
	}
	var body struct {
		Value acidcatgen.Status `json:"value"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		t.Fatalf("decode HTTP/2 body: %v", err)
	}
	if !body.Value.Power {
		t.Fatalf("expected power=true over shared TLS ALPN port, got %+v", body.Value)
	}
}
