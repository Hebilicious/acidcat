package mcp

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
)

func TestHeaderDecodingAndMatching(t *testing.T) {
	cases := [][2]string{
		{"us-west1", "us-west1"},
		{"=?base64?SGVsbG8sIOS4lueVjA==?=", "Hello, 世界"},
		{"=?base64?IHBhZGRlZCA=?=", " padded "},
		{"=?base64?bGluZTEKbGluZTI=?=", "line1\nline2"},
		{"=?base64?PT9iYXNlNjQ/bGl0ZXJhbD89?=", "=?base64?literal?="},
		{"=?base64?77u/aw==?=", "\ufeffk"},
	}
	for _, tc := range cases {
		got, ok := decodeHeaderValue(tc[0])
		if !ok || got != tc[1] {
			t.Fatalf("decodeHeaderValue(%q) = (%q, %v), want (%q, true)", tc[0], got, ok, tc[1])
		}
	}
	for _, invalid := range []string{"=?base64?not base64?=", "=?base64?/w==?="} {
		if _, ok := decodeHeaderValue(invalid); ok {
			t.Fatalf("expected %q to fail decoding", invalid)
		}
	}

	schema := map[string]any{
		"type": "object",
		"properties": map[string]any{
			"region": map[string]any{"type": "string", "x-mcp-header": "Region"},
			"nested": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"on": map[string]any{"type": "boolean", "x-mcp-header": "On"},
				},
			},
			"count": map[string]any{"type": "integer", "x-mcp-header": "Count"},
		},
	}

	h := http.Header{}
	h.Set("Mcp-Method", "tools/call")
	h.Set("Mcp-Name", "db.query")
	h.Set("Mcp-Param-Region", "eu")
	h.Set("Mcp-Param-Count", "42")
	h.Set("Mcp-Param-On", "true")
	params := map[string]any{
		"name": "db.query",
		"arguments": map[string]any{
			"region": "eu",
			"count":  float64(42),
			"nested": map[string]any{"on": true},
		},
	}
	if reason := headerMismatch(h, "tools/call", params, schema); reason != "" {
		t.Fatalf("unexpected mismatch: %s", reason)
	}
	h.Set("Mcp-Param-Count", "4x")
	if reason := headerMismatch(h, "tools/call", params, schema); !strings.Contains(reason, "Mcp-Param-Count") {
		t.Fatalf("expected Mcp-Param-Count mismatch, got %q", reason)
	}
}

func TestServerCardDefaultsAndETagAndSigningKeys(t *testing.T) {
	if host, ok := httpHost("https://bücher.example/mcp"); !ok || host != "xn--bcher-kva.example" {
		t.Fatalf("expected xn--bcher-kva.example, got %q %v", host, ok)
	}
	if host, ok := httpHost("http://0x7f.1/mcp"); !ok || host != "127.0.0.1" {
		t.Fatalf("expected 127.0.0.1, got %q %v", host, ok)
	}
	rawNames, err := os.ReadFile("../../../test-support/server-card-names.json")
	if err != nil {
		t.Fatal(err)
	}
	var nameCases []struct {
		Host     string `json:"host"`
		Name     string `json:"name"`
		Expected string `json:"expected"`
	}
	if err := json.Unmarshal(rawNames, &nameCases); err != nil {
		t.Fatal(err)
	}
	if len(nameCases) == 0 {
		t.Fatal("server-card-names.json is empty")
	}
	for _, tc := range nameCases {
		if got := defaultCardName(tc.Host, tc.Name); got != tc.Expected {
			t.Fatalf("defaultCardName(%q, %q) = %q, want %q", tc.Host, tc.Name, got, tc.Expected)
		}
	}
	if !isVersionRange("^1.2.3") || !isVersionRange("1.x") || isVersionRange("1.2.3") {
		t.Fatal("version range detection failed")
	}

	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	jwk := map[string]any{
		"kty": "OKP",
		"crv": "Ed25519",
		"kid": "k1",
		"d":   base64.RawURLEncoding.EncodeToString(priv.Seed()),
	}

	app, err := acidcat.NewApp[struct{}]().
		Title("Card").
		Description("Card test app.").
		Target("mcp", "mcp").
		Build()
	if err != nil {
		t.Fatal(err)
	}

	opts := NewOptions("aircon", "1.0.0")
	wh := DefaultWebhookOptions()
	wh.SigningKeys = []map[string]any{jwk}
	wh.EgressIPRanges = []string{"203.0.113.0/24"}
	opts.Webhooks = &wh
	surface := NewSurface(app, struct{}{}, opts)
	defer surface.Close()

	req := httptest.NewRequest(http.MethodGet, "http://aircon.example.com/mcp/server-card", nil)
	rec := httptest.NewRecorder()
	surface.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	etag := rec.Header().Get("ETag")
	if etag == "" {
		t.Fatal("expected ETag header")
	}
	var cardDoc map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &cardDoc); err != nil {
		t.Fatal(err)
	}
	if cardDoc["name"] != "com.example.aircon/aircon" {
		t.Fatalf("unexpected card name: %v", cardDoc["name"])
	}

	req304 := httptest.NewRequest(http.MethodGet, "http://aircon.example.com/mcp/server-card", nil)
	req304.Header.Set("If-None-Match", etag)
	rec304 := httptest.NewRecorder()
	surface.ServeHTTP(rec304, req304)
	if rec304.Code != http.StatusNotModified {
		t.Fatalf("expected 304, got %d", rec304.Code)
	}

	secret := "whsec_" + base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32))
	hdrs := webhookHeaders("sub_1", []string{secret}, surface.webhooks.signers, "msg_1", "{}")
	var sig string
	for _, h := range hdrs {
		if h.Name == "webhook-signature" {
			sig = h.Value
		}
	}
	if !strings.Contains(sig, "v1,") || !strings.Contains(sig, "v1a,") {
		t.Fatalf("expected both v1, and v1a, signatures, got %q", sig)
	}
}

func TestTextOnlyAndSkillsAndConcurrentPollLease(t *testing.T) {
	var subscribes atomic.Int32
	skill := acidcat.NewSkill("guide").File("SKILL.md", []byte("---\nname: guide\ndescription: The guide.\n---\n# Guide\n"))
	app, err := acidcat.NewApp[struct{}]().
		Title("MCP Test").
		TargetWith("mcp", acidcat.Target{
			Surfaces: []string{"mcp"},
			Options:  map[string]any{"mcp": map[string]any{"skills": []string{"guide"}}},
		}).
		Skill(skill).
		Capability(
			acidcat.NewCapability[struct{}, acidcat.NoInput, map[string]any, acidcat.NoFailure]("test.info", "Info.").
				Audience("mcp").
				ReadOnly().
				Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (map[string]any, error) {
					return map[string]any{"ok": true}, nil
				}),
		).
		Event(
			acidcat.NewEvent[struct{}, acidcat.NoInput, acidcat.NoPayload]("test.quiet", "Quiet.").
				Audience("mcp").
				TrySubscribe(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Subscription[struct{}]) (func(context.Context, func(acidcat.Emitted[acidcat.NoPayload]) error) error, error) {
					subscribes.Add(1)
					time.Sleep(30 * time.Millisecond)
					return func(ctx context.Context, _ func(acidcat.Emitted[acidcat.NoPayload]) error) error {
						<-ctx.Done()
						return nil
					}, nil
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build: %v", err)
	}

	opts := NewOptions("test", "1.0.0")
	opts.TextOnly = true
	surface := NewSurface(app, struct{}{}, opts)
	defer surface.Close()

	postMCP := func(method string, params map[string]any) map[string]any {
		if params == nil {
			params = map[string]any{}
		}
		params["_meta"] = map[string]any{protocolVerKey: ProtocolVersion}
		body, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
		req := httptest.NewRequest(http.MethodPost, "http://localhost/mcp", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("MCP-Protocol-Version", ProtocolVersion)
		req.Header.Set("Mcp-Method", method)
		if name, ok := params["name"].(string); ok {
			req.Header.Set("Mcp-Name", name)
		}
		if uri, ok := params["uri"].(string); ok && method == "resources/read" {
			req.Header.Set("Mcp-Name", uri)
		}
		rec := httptest.NewRecorder()
		surface.ServeHTTP(rec, req)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return out
	}

	listed := postMCP("tools/list", nil)["result"].(map[string]any)["tools"].([]any)
	tool := listed[0].(map[string]any)
	if _, hasOut := tool["outputSchema"]; hasOut {
		t.Fatalf("expected no outputSchema with TextOnly, got %v", tool)
	}
	called := postMCP("tools/call", map[string]any{"name": "test.info", "arguments": map[string]any{}})["result"].(map[string]any)
	if _, hasSC := called["structuredContent"]; hasSC {
		t.Fatalf("expected no structuredContent with TextOnly, got %v", called)
	}

	skillsResp := postMCP("skills/list", nil)["result"].(map[string]any)["skills"].([]any)
	if len(skillsResp) != 1 {
		t.Fatalf("expected 1 skill, got %v", skillsResp)
	}

	var wg sync.WaitGroup
	cursors := make([]string, 4)
	for i := range 4 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			res := postMCP("events/poll", map[string]any{"name": "test.quiet"})["result"].(map[string]any)
			cursors[idx] = res["cursor"].(string)
		}(i)
	}
	wg.Wait()
	if subscribes.Load() != 1 {
		t.Fatalf("expected 1 underlying subscription, got %d", subscribes.Load())
	}
	id0, _, _, ok := decodePollCursor(cursors[0])
	if !ok {
		t.Fatalf("bad cursor %q", cursors[0])
	}
	for i := 1; i < 4; i++ {
		idI, _, _, ok := decodePollCursor(cursors[i])
		if !ok || idI != id0 {
			t.Fatalf("expected shared lease id %q, got %q", id0, idI)
		}
	}
}

func TestMCPCORSPreflightSkipsAuthAndRefusalMergesVary(t *testing.T) {
	app, err := acidcat.NewApp[struct{}]().
		Target("mcp", "mcp").
		Capability(
			acidcat.NewCapability[struct{}, acidcat.NoInput, map[string]any, acidcat.NoFailure]("test.ok", "OK.").
				Audience("mcp").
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
	opts := NewOptions("test", "1.0.0")
	opts.AllowedOrigins = []string{origin}
	surface := WithRequestContext(app, func(_ *http.Request) (struct{}, *remote.Refusal) {
		calls++
		return struct{}{}, remote.NewRefusal(http.StatusUnauthorized, "Give a token.").
			Header("WWW-Authenticate", "Bearer").
			Header("Vary", "Accept-Encoding")
	}, opts)
	defer surface.Close()

	req := httptest.NewRequest(http.MethodOptions, "http://localhost/mcp", nil)
	req.Header.Set("Origin", origin)
	req.Header.Set("Access-Control-Request-Headers", "Authorization, bad header, Mcp-Param-On")
	rec := httptest.NewRecorder()
	surface.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected 204, got %d", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Headers"); got != "Authorization, Mcp-Param-On" {
		t.Fatalf("expected filtered headers, got %q", got)
	}
	if calls != 0 {
		t.Fatalf("preflight should not invoke request context, got %d calls", calls)
	}

	refusedReq := httptest.NewRequest(http.MethodPost, "http://localhost/mcp", strings.NewReader("{}"))
	refusedReq.Header.Set("Origin", origin)
	refusedReq.Header.Set("Content-Type", "application/json")
	refusedRec := httptest.NewRecorder()
	surface.ServeHTTP(refusedRec, refusedReq)
	if refusedRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", refusedRec.Code)
	}
	if got := refusedRec.Header().Get("Access-Control-Allow-Origin"); got != origin {
		t.Fatalf("expected ACAO %q, got %q", origin, got)
	}
	vary := strings.ToLower(refusedRec.Header().Get("Vary"))
	if !strings.Contains(vary, "origin") || !strings.Contains(vary, "accept-encoding") {
		t.Fatalf("expected Vary to contain Origin and Accept-Encoding, got %q", refusedRec.Header().Get("Vary"))
	}
	if calls != 1 {
		t.Fatalf("expected 1 context call, got %d", calls)
	}
}

func TestSkillPreParsedFrontmatter(t *testing.T) {
	skill := acidcat.NewSkill("guide").
		File("SKILL.md", []byte("# Guide without YAML frontmatter\n")).
		Frontmatter(map[string]any{"name": "guide", "description": "How to use the tools."})
	app, err := acidcat.NewApp[struct{}]().
		Title("Preparsed Skills").
		TargetWith("mcp", acidcat.Target{
			Surfaces: []string{"mcp"},
			Options:  map[string]any{"mcp": map[string]any{"skills": []string{"guide"}}},
		}).
		Skill(skill).
		Build()
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	surface := NewSurface(app, struct{}{}, NewOptions("test", "1.0.0"))
	defer surface.Close()

	body, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "skills/list",
		"params":  map[string]any{"_meta": map[string]any{protocolVerKey: ProtocolVersion}},
	})
	req := httptest.NewRequest(http.MethodPost, "http://localhost/mcp", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("MCP-Protocol-Version", ProtocolVersion)
	req.Header.Set("Mcp-Method", "skills/list")
	rec := httptest.NewRecorder()
	surface.ServeHTTP(rec, req)
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	skills := out["result"].(map[string]any)["skills"].([]any)
	fm := skills[0].(map[string]any)["frontmatter"].(map[string]any)
	if fm["name"] != "guide" || fm["description"] != "How to use the tools." {
		t.Fatalf("unexpected frontmatter: %#v", fm)
	}

	badSkill := acidcat.NewSkill("guide").
		File("SKILL.md", []byte("# Guide\n")).
		Frontmatter(map[string]any{"name": "guide"})
	badApp, err := acidcat.NewApp[struct{}]().
		TargetWith("mcp", acidcat.Target{
			Surfaces: []string{"mcp"},
			Options:  map[string]any{"mcp": map[string]any{"skills": []string{"guide"}}},
		}).
		Skill(badSkill).
		Build()
	if err != nil {
		t.Fatalf("build with invalid mcp skill should defer validation to MCP startup: %v", err)
	}
	if _, err := badApp.ResolveSkills("mcp"); err == nil {
		t.Fatalf("expected error for missing description in pre-parsed frontmatter")
	}

	for _, method := range []string{"skills/get", "resources/read"} {
		_, rpcErr, handled := answerSkill(surface.skills, method, map[string]any{})
		if !handled || rpcErr == nil {
			t.Fatalf("%s without uri: expected handled error, got handled=%v err=%v", method, handled, rpcErr)
		}
		if rpcErr.code != -32602 || rpcErr.message != "Missing required string parameter uri" {
			t.Fatalf("%s without uri: unexpected error %#v", method, rpcErr)
		}
	}
}

func TestSkillsValidatedOnlyForServedMCPTarget(t *testing.T) {
	app, err := acidcat.NewApp[struct{}]().
		Target("cli", "cli").
		Target("mcp-plain", "mcp").
		TargetWith("mcp", acidcat.Target{
			Surfaces: []string{"mcp"},
			Options:  map[string]any{"mcp": map[string]any{"skills": []string{"guide"}}},
		}).
		Capability(
			acidcat.NewCapability[struct{}, acidcat.NoInput, map[string]any, acidcat.NoFailure]("test.ping", "Ping.").
				Audience("cli", "mcp-plain", "mcp").
				Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (map[string]any, error) {
					return map[string]any{"ok": true}, nil
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("multi-target app with unserved mcp skills must build: %v", err)
	}

	session := acidcat.OpenSession(app, "cli", struct{}{})
	defer session.Close()
	outcome := session.Invoke(context.Background(), "test.ping", map[string]any{})
	if outcome.Kind != acidcat.OutcomeValue {
		t.Fatalf("expected value on cli target, got %+v", outcome)
	}

	plainOpts := NewOptions("test", "1.0.0")
	plainOpts.Target = "mcp-plain"
	plainSurface := NewSurface(app, struct{}{}, plainOpts)
	plainSurface.Close()

	assertPanicsWith := func(name string, fn func(), want string) {
		t.Helper()
		defer func() {
			r := recover()
			if r == nil {
				t.Fatalf("%s: expected panic %q, got none", name, want)
			}
			got := fmt.Sprint(r)
			if got != want {
				t.Fatalf("%s: expected panic %q, got %q", name, want, got)
			}
		}()
		fn()
	}

	want := "the skill guide of the target mcp: the application gives no files for it"
	assertPanicsWith("NewSurface(mcp)", func() {
		NewSurface(app, struct{}{}, NewOptions("test", "1.0.0"))
	}, want)
	assertPanicsWith("RunStdio(mcp)", func() {
		RunStdio(app, struct{}{}, NewStdioOptions("test", "1.0.0"), strings.NewReader(""), &bytes.Buffer{})
	}, want)
}

func TestMCPOnResponseDecoratesHeaders(t *testing.T) {
	type bmCtx struct {
		mu       sync.Mutex
		bookmark string
	}
	type advanceOut struct {
		Next string `json:"next"`
	}

	app, err := acidcat.NewApp[*bmCtx]().
		Title("Bookmark").
		Target("mcp", "mcp").
		Capability(
			acidcat.NewCapability[*bmCtx, acidcat.NoInput, advanceOut, acidcat.NoFailure]("bookmark.advance", "Advance the request bookmark.").
				Audience("mcp").
				Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*bmCtx, acidcat.NoFailure]) (advanceOut, error) {
					ctx := call.Context()
					ctx.mu.Lock()
					ctx.bookmark += "-next"
					next := ctx.bookmark
					ctx.mu.Unlock()
					return advanceOut{Next: next}, nil
				}),
		).
		Build()
	if err != nil {
		t.Fatal(err)
	}

	origin := "https://app.example.com"
	opts := NewOptions("bm", "0.0.0")
	opts.AllowedOrigins = []string{origin}
	surface := WithRequestContext(app, func(r *http.Request) (*bmCtx, *remote.Refusal) {
		bm := r.Header.Get("x-d1-bookmark")
		if bm == "" {
			bm = "m0"
		}
		return &bmCtx{bookmark: bm}, nil
	}, opts).OnResponse(func(h http.Header, r *http.Request, _ int, ctx *bmCtx) {
		ctx.mu.Lock()
		bm := ctx.bookmark
		ctx.mu.Unlock()
		h.Set("x-d1-bookmark", bm)
		h.Set("Content-Type", "text/plain")
		h.Set("Vary", "X-Tenant")
		if reqID := r.Header.Get("X-Request-Id"); reqID != "" {
			h.Set("X-Request-Id", reqID)
		}
	})
	defer surface.Close()

	body, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "bookmark.advance",
			"arguments": map[string]any{},
			"_meta":     map[string]any{protocolVerKey: ProtocolVersion},
		},
	})
	req := httptest.NewRequest(http.MethodPost, "http://localhost/mcp", bytes.NewReader(body))
	req.Header.Set("Origin", origin)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("MCP-Protocol-Version", ProtocolVersion)
	req.Header.Set("Mcp-Method", "tools/call")
	req.Header.Set("Mcp-Name", "bookmark.advance")
	req.Header.Set("x-d1-bookmark", "m1")
	req.Header.Set("X-Request-Id", "req-mcp-go")
	rec := httptest.NewRecorder()
	surface.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("expected Content-Type application/json, got %q", rec.Header().Get("Content-Type"))
	}
	if rec.Header().Get("x-d1-bookmark") != "m1-next" || rec.Header().Get("X-Request-Id") != "req-mcp-go" {
		t.Fatalf("unexpected headers: bm=%q reqId=%q", rec.Header().Get("x-d1-bookmark"), rec.Header().Get("X-Request-Id"))
	}
	vary := strings.ToLower(rec.Header().Get("Vary"))
	if !strings.Contains(vary, "origin") || !strings.Contains(vary, "x-tenant") {
		t.Fatalf("expected Vary to merge Origin and X-Tenant, got %q", rec.Header().Get("Vary"))
	}

	hsBody, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/call",
		"params":  map[string]any{"name": "bookmark.advance", "arguments": map[string]any{}},
	})
	hsReq := httptest.NewRequest(http.MethodPost, "http://localhost/mcp", bytes.NewReader(hsBody))
	hsReq.Header.Set("Origin", origin)
	hsReq.Header.Set("Content-Type", "application/json")
	hsReq.Header.Set("MCP-Protocol-Version", "2025-11-25")
	hsReq.Header.Set("x-d1-bookmark", "h1")
	hsReq.Header.Set("X-Request-Id", "req-hs-go")
	hsRec := httptest.NewRecorder()
	surface.ServeHTTP(hsRec, hsReq)
	if hsRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", hsRec.Code)
	}
	if hsRec.Header().Get("x-d1-bookmark") != "h1-next" || hsRec.Header().Get("X-Request-Id") != "req-hs-go" {
		t.Fatalf("unexpected handshake headers: bm=%q reqId=%q", hsRec.Header().Get("x-d1-bookmark"), hsRec.Header().Get("X-Request-Id"))
	}
}
