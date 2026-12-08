package acidcat

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type testServices struct {
	online *Watch[Availability]
	state  *Watch[testStatus]
}

type testStatus struct {
	Power bool    `json:"power"`
	Temp  float64 `json:"temp"`
}

type testTempInput struct {
	Celsius float64 `json:"celsius" acidcat:"min=16,max=31"`
	Count   *int64  `json:"count,omitempty"`
}

type testOffline struct {
	Since *string `json:"since,omitempty"`
}

func (testOffline) FailureTag() string { return "Offline" }

type testTickInput struct {
	Count int64 `json:"count" acidcat:"min=0,max=100"`
}

type testTick struct {
	N int64 `json:"n"`
}

func newTestServices() *testServices {
	return &testServices{
		online: NewWatch(Available()),
		state:  NewWatch(testStatus{Power: false, Temp: 22}),
	}
}

func TestSessionInvokeOutcomesAndValidation(t *testing.T) {
	var defects []string
	app, err := NewApp[*testServices]().
		Title("Test").
		Description("Test application.").
		Target("app", "go").
		OnDefect(func(id string, d Defect) {
			defects = append(defects, id+": "+d.Error())
		}).
		Capability(
			WithState(
				NewCapability[*testServices, NoInput, testStatus, testOffline]("unit.status.get", "Read status.").
					Audience("app").
					ReadOnly(),
				func(s *testServices) *Watcher[testStatus] { return s.state.Subscribe() },
			).Run(func(_ context.Context, _ NoInput, call *Call[*testServices, testOffline]) (testStatus, error) {
				if !call.Context().online.Get().Available {
					return testStatus{}, call.Fail(testOffline{})
				}
				return call.Context().state.Get(), nil
			}),
		).
		Capability(
			NewCapability[*testServices, testTempInput, NoOutput, testOffline]("unit.temp.set", "Set temp.").
				Audience("app").
				Availability(func(s *testServices) *Watcher[Availability] { return s.online.Subscribe() }).
				Run(func(_ context.Context, in testTempInput, call *Call[*testServices, testOffline]) (NoOutput, error) {
					call.Context().state.Update(func(cur testStatus) (testStatus, bool) {
						cur.Temp = in.Celsius
						return cur, true
					})
					return NoOutput{}, nil
				}),
		).
		Capability(
			NewCapability[*testServices, NoInput, NoOutput, NoFailure]("unit.panic", "Panic.").
				Audience("app").
				Run(func(_ context.Context, _ NoInput, _ *Call[*testServices, NoFailure]) (NoOutput, error) {
					panic("secret boom")
				}),
		).
		Capability(
			NewCapability[*testServices, NoInput, NoOutput, NoFailure]("unit.callfail", "Call fail.").
				Audience("app").
				Run(func(_ context.Context, _ NoInput, call *Call[*testServices, NoFailure]) (NoOutput, error) {
					return NoOutput{}, call.FailCall(KindUnavailable, "pump starting")
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build failed: %v", err)
	}

	svc := newTestServices()
	session := OpenSession(app, "app", svc)
	defer session.Close()

	out := session.Invoke(context.Background(), "unit.temp.set", map[string]any{"celsius": 24.5, "count": 2.0})
	if out.Kind != OutcomeValue || out.Value != nil {
		t.Fatalf("expected nil value outcome, got %+v", out)
	}

	sw := session.State("unit.status.get")
	if sw == nil {
		t.Fatal("expected state watch")
	}
	snap, _ := sw.Snapshot().(map[string]any)
	if snap["temp"] != 24.5 {
		t.Fatalf("expected temp 24.5, got %v", snap["temp"])
	}

	invalid := session.Invoke(context.Background(), "unit.temp.set", map[string]any{"celsius": 40})
	if invalid.Kind != OutcomeCallFailure || invalid.CallFailure.Kind != KindInvalidInput {
		t.Fatalf("expected invalid-input, got %+v", invalid)
	}

	unknown := session.Invoke(context.Background(), "unit.nope", map[string]any{})
	if unknown.Kind != OutcomeCallFailure || unknown.CallFailure.Kind != KindUnknownCapability {
		t.Fatalf("expected unknown-capability, got %+v", unknown)
	}

	cfOut := session.Invoke(context.Background(), "unit.callfail", map[string]any{})
	if cfOut.Kind != OutcomeCallFailure || cfOut.CallFailure.Kind != KindUnavailable || cfOut.CallFailure.Message != "pump starting" {
		t.Fatalf("expected unavailable pump starting, got %+v", cfOut)
	}

	panicOut := session.Invoke(context.Background(), "unit.panic", map[string]any{})
	if panicOut.Kind != OutcomeCallFailure || panicOut.CallFailure.Kind != KindInternal {
		t.Fatalf("expected internal, got %+v", panicOut)
	}
	if strings.Contains(panicOut.CallFailure.Message, "secret boom") {
		t.Fatalf("internal message leaked panic: %s", panicOut.CallFailure.Message)
	}
	if len(defects) != 1 || !strings.Contains(defects[0], "secret boom") {
		t.Fatalf("expected defect recorded, got %v", defects)
	}

	changes := session.AvailabilityChanges()
	svc.online.Set(Unavailable("unit offline"))
	select {
	case <-changes:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for availability change")
	}
	unavail := session.Invoke(context.Background(), "unit.temp.set", map[string]any{"celsius": 22})
	if unavail.Kind != OutcomeCallFailure || unavail.CallFailure.Kind != KindUnavailable || unavail.CallFailure.Message != "unit offline" {
		t.Fatalf("expected unavailable, got %+v", unavail)
	}

	failOut := session.Invoke(context.Background(), "unit.status.get", map[string]any{})
	if failOut.Kind != OutcomeFailure {
		t.Fatalf("expected failure outcome, got %+v", failOut)
	}
	failObj, _ := failOut.Failure.(map[string]any)
	if failObj["_tag"] != "Offline" {
		t.Fatalf("expected _tag Offline, got %v", failObj)
	}
}

func TestFinishAfterCancel(t *testing.T) {
	started := make(chan struct{})
	app, err := NewApp[struct{}]().
		Target("cli", "cli").
		Capability(
			NewCapability[struct{}, NoInput, map[string]any, NoFailure]("srv.run", "Serve.").
				Audience("cli").
				FinishAfterCancel().
				Run(func(ctx context.Context, _ NoInput, _ *Call[struct{}, NoFailure]) (map[string]any, error) {
					close(started)
					<-ctx.Done()
					return map[string]any{"closed": true}, nil
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	session := OpenSession(app, "cli", struct{}{})
	defer session.Close()

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan Outcome, 1)
	go func() {
		done <- session.Invoke(ctx, "srv.run", map[string]any{})
	}()
	<-started
	cancel()

	out := <-done
	if out.Kind != OutcomeValue {
		t.Fatalf("expected value outcome after cancel, got %+v", out)
	}
	m, _ := out.Value.(map[string]any)
	if m["closed"] != true {
		t.Fatalf("expected closed=true, got %v", m)
	}
}

func TestSubscriptionsBufferTruncationAndErrors(t *testing.T) {
	app, err := NewApp[struct{}]().
		Target("app", "go").
		OnDefect(func(string, Defect) {}).
		Event(
			NewEvent[struct{}, testTickInput, testTick]("unit.ticks", "Ticks.").
				Audience("app").
				Subscribe(func(_ context.Context, in testTickInput, sub *Subscription[struct{}], emit func(Emitted[testTick]) error) error {
					var start int64 = 1
					if cursor, ok := sub.Cursor(); ok && cursor == "2" {
						start = 3
					}
					for i := start; i <= in.Count; i++ {
						if err := emit(Emit(testTick{N: i}).Cursor(string(rune('0' + i)))); err != nil {
							return err
						}
					}
					return nil
				}),
		).
		Event(
			NewEvent[struct{}, NoInput, testTick]("unit.broken", "Broken.").
				Audience("app").
				Subscribe(func(_ context.Context, _ NoInput, _ *Subscription[struct{}], emit func(Emitted[testTick]) error) error {
					_ = emit(Emit(testTick{N: 1}))
					return errors.New("secret error")
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build: %v", err)
	}

	session := OpenSession(app, "app", struct{}{}, WithBufferLimit(2))
	defer session.Close()

	nan := math.NaN()
	if _, cf := session.Subscribe(context.Background(), "unit.ticks", map[string]any{"count": 1}, SubscribeOptions{MaxAgeMs: &nan}); cf == nil || cf.Kind != KindInvalidInput {
		t.Fatalf("expected invalid-input for NaN maxAgeMs, got %+v", cf)
	}

	occ, cf := session.Subscribe(context.Background(), "unit.ticks", map[string]any{"count": 4}, SubscribeOptions{Cursor: "2"})
	if cf != nil {
		t.Fatalf("subscribe failed: %v", cf)
	}
	var got []float64
	for {
		item, ok, err := occ.Next(context.Background())
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if !ok {
			break
		}
		got = append(got, item.Data.(map[string]any)["n"].(float64))
	}
	if !slices.Equal(got, []float64{3, 4}) {
		t.Fatalf("expected [3 4], got %v", got)
	}

	broken, cf := session.Subscribe(context.Background(), "unit.broken", map[string]any{}, SubscribeOptions{})
	if cf != nil {
		t.Fatalf("subscribe broken: %v", cf)
	}
	first, ok, err := broken.Next(context.Background())
	if !ok || err != nil || first.Data.(map[string]any)["n"].(float64) != 1 {
		t.Fatalf("expected first occurrence n=1, got %+v %v %v", first, ok, err)
	}
	_, ok, err = broken.Next(context.Background())
	if ok || err == nil {
		t.Fatalf("expected internal error, got ok=%v err=%v", ok, err)
	}
	var callFail *CallFailure
	if !errors.As(err, &callFail) || callFail.Kind != KindInternal || strings.Contains(callFail.Message, "secret error") {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestSkillYAML12CoreSchemaAndValidation(t *testing.T) {
	dir := t.TempDir()
	skillMD := "---\nname: guide\ndescription: The guide.\nyes: yes\noctal: 0o17\nquoted: \"true\"\nlist: [1, 2.5, ~]\n---\n# Guide\n"
	if err := os.WriteFile(filepath.Join(dir, "SKILL.md"), []byte(skillMD), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "notes"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "notes", "raw.bin"), []byte{0xff, 0xfe, 0x00}, 0o600); err != nil {
		t.Fatal(err)
	}
	skill, err := ReadSkillDir("guide", dir)
	if err != nil {
		t.Fatalf("ReadSkillDir: %v", err)
	}
	served, problem := buildServedSkill("guide", &skill)
	if problem != "" {
		t.Fatalf("unexpected problem: %s", problem)
	}
	expected := map[string]any{
		"name":        "guide",
		"description": "The guide.",
		"yes":         "yes",
		"octal":       float64(15),
		"quoted":      "true",
		"list":        []any{float64(1), 2.5, nil},
	}
	if !JSONEqual(served.Frontmatter, expected) {
		gotJSON, _ := json.Marshal(served.Frontmatter)
		expJSON, _ := json.Marshal(expected)
		t.Fatalf("frontmatter mismatch:\ngot:  %s\nwant: %s", gotJSON, expJSON)
	}
	if len(served.Files) != 2 {
		t.Fatalf("expected 2 files, got %d", len(served.Files))
	}
	if served.Files[0].MIMEType != "text/markdown" || !served.Files[0].IsText {
		t.Fatalf("expected SKILL.md markdown text, got %+v", served.Files[0])
	}
	if served.Files[1].MIMEType != "application/octet-stream" || served.Files[1].IsText {
		t.Fatalf("expected raw.bin binary blob, got %+v", served.Files[1])
	}
}

func TestLazyProviderAndForwardRest(t *testing.T) {
	backend, err := NewApp[struct{}]().
		Target("api", "http").
		Capability(
			NewCapability[struct{}, NoInput, map[string]any, NoFailure]("svc.ping", "Ping.").
				Audience("api").
				Run(func(_ context.Context, _ NoInput, _ *Call[struct{}, NoFailure]) (map[string]any, error) {
					return map[string]any{"pong": true}, nil
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("backend build: %v", err)
	}
	backendSession := OpenSession(backend, "api", struct{}{})
	defer backendSession.Close()

	var connects atomic.Int32
	lazy := LazyProvider(func() (Provider, *CallFailure) {
		connects.Add(1)
		return backendSession, nil
	})

	decls := AddCapabilityDeclaration(
		NewDeclarations[struct{}](),
		NewCapability[struct{}, NoInput, map[string]any, NoFailure]("svc.ping", "Ping.").Audience("cli"),
	)

	front, err := NewApp[struct{}]().
		Target("cli", "cli").
		ForwardRest(decls, func(struct{}) Provider { return lazy }).
		Build()
	if err != nil {
		t.Fatalf("front build: %v", err)
	}
	frontSession := OpenSession(front, "cli", struct{}{})
	defer frontSession.Close()

	if connects.Load() != 0 {
		t.Fatalf("lazy provider connected before first call")
	}
	out := frontSession.Invoke(context.Background(), "svc.ping", map[string]any{})
	if out.Kind != OutcomeValue || out.Value.(map[string]any)["pong"] != true {
		t.Fatalf("expected pong=true, got %+v", out)
	}
	if connects.Load() != 1 {
		t.Fatalf("expected 1 connect, got %d", connects.Load())
	}
	_ = frontSession.Invoke(context.Background(), "svc.ping", map[string]any{})
	if connects.Load() != 1 {
		t.Fatalf("expected still 1 connect, got %d", connects.Load())
	}

	customLazy := LazyProviderWith(
		func() (Provider, *string) {
			reason := "offline"
			return nil, &reason
		},
		func(reason string, call ProviderCall) *CallFailure {
			if call.Kind == ProviderCallInvoke {
				return NewCallFailure(KindUnavailable, "cannot reach "+call.ID+": "+reason)
			}
			return NewCallFailure(KindUnavailable, reason)
		},
	)
	refused := customLazy.Invoke(context.Background(), "svc.ping", map[string]any{})
	if refused.Kind != OutcomeCallFailure || refused.CallFailure.Message != "cannot reach svc.ping: offline" {
		t.Fatalf("unexpected custom refusal: %+v", refused)
	}
}

type dynamicFailure struct {
	tag  string
	body map[string]any
}

func (f dynamicFailure) FailureTag() string           { return f.tag }
func (f dynamicFailure) MarshalJSON() ([]byte, error) { return json.Marshal(f.body) }

func TestClosedFailureSchemasWithAndWithoutDeclaredTag(t *testing.T) {
	app, err := NewApp[struct{}]().
		Target("app", "go").
		OnDefect(func(string, Defect) {}).
		Type("Denied", map[string]any{
			"type":                 "object",
			"properties":           map[string]any{"_tag": map[string]any{"const": "Denied"}, "reason": map[string]any{"type": "string"}},
			"required":             []string{"_tag", "reason"},
			"additionalProperties": false,
		}).
		Capability(
			NewCapability[struct{}, map[string]any, NoOutput, dynamicFailure]("items.check", "Return the given failure payload.").
				Audience("app").
				InputSchema(map[string]any{"type": "object"}).
				FailureSchemas(map[string]map[string]any{
					"Denied": {"$ref": "#/$defs/Denied"},
					"Busy": {
						"type":                 "object",
						"properties":           map[string]any{"retryAfter": map[string]any{"type": "integer"}},
						"required":             []string{"retryAfter"},
						"additionalProperties": false,
					},
				}).
				Run(func(_ context.Context, in map[string]any, call *Call[struct{}, dynamicFailure]) (NoOutput, error) {
					tag, _ := in["_tag"].(string)
					body := map[string]any{}
					for k, v := range in {
						if k != "_tag" {
							body[k] = v
						}
					}
					return NoOutput{}, call.Fail(dynamicFailure{tag: tag, body: body})
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build: %v", err)
	}
	session := OpenSession(app, "app", struct{}{})
	defer session.Close()

	for _, valid := range []map[string]any{{"_tag": "Denied", "reason": "no"}, {"_tag": "Busy", "retryAfter": 3}} {
		if out := session.Invoke(context.Background(), "items.check", valid); out.Kind != OutcomeFailure || !JSONEqual(out.Failure, valid) {
			t.Fatalf("expected failure %v, got %+v", valid, out)
		}
	}
	for _, invalid := range []map[string]any{{"_tag": "Denied", "reason": "no", "extra": true}, {"_tag": "Busy", "retryAfter": 3, "extra": true}} {
		if out := session.Invoke(context.Background(), "items.check", invalid); out.Kind != OutcomeCallFailure || out.CallFailure.Kind != KindInternal {
			t.Fatalf("expected internal failure for %v, got %+v", invalid, out)
		}
	}
}
