package acidcat

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/Hebilicious/acidcat/packages/core-go/verdict"
)

type testTickInput struct {
	Count int64 `json:"count" acidcat:"min=0,max=100"`
}

type testTick struct {
	N int64 `json:"n"`
}

func TestInvokePanicRecoveryAndFailCall(t *testing.T) {
	var defects []string
	app, err := NewApp[struct{}]().
		Title("Test").
		Description("Test application.").
		Target("app", "go").
		OnDefect(func(id string, d Defect) {
			defects = append(defects, id+": "+d.Error())
		}).
		Capability(
			NewCapability[struct{}, NoInput, NoOutput, NoFailure]("unit.panic", "Panic.").
				Audience("app").
				Run(func(_ context.Context, _ NoInput, _ *Call[struct{}, NoFailure]) (NoOutput, error) {
					panic("secret boom")
				}),
		).
		Capability(
			NewCapability[struct{}, NoInput, NoOutput, NoFailure]("unit.callfail", "Call fail.").
				Audience("app").
				Run(func(_ context.Context, _ NoInput, call *Call[struct{}, NoFailure]) (NoOutput, error) {
					return NoOutput{}, call.FailCall(KindUnavailable, "pump starting")
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build failed: %v", err)
	}

	session := OpenSession(app, "app", struct{}{})
	defer session.Close()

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

func TestSubscribeRejectsNaNMaxAgeMs(t *testing.T) {
	app, err := NewApp[struct{}]().
		Target("app", "go").
		Event(
			NewEvent[struct{}, testTickInput, testTick]("unit.ticks", "Ticks.").
				Audience("app").
				Subscribe(func(_ context.Context, _ testTickInput, _ *Subscription[struct{}], _ func(Emitted[testTick]) error) error {
					return nil
				}),
		).
		Build()
	if err != nil {
		t.Fatalf("build: %v", err)
	}

	session := OpenSession(app, "app", struct{}{})
	defer session.Close()

	nan := math.NaN()
	if _, cf := session.Subscribe(context.Background(), "unit.ticks", map[string]any{"count": 1}, SubscribeOptions{MaxAgeMs: &nan}); cf == nil || cf.Kind != KindInvalidInput {
		t.Fatalf("expected invalid-input for NaN maxAgeMs, got %+v", cf)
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

func TestAccessModel(t *testing.T) {
	data, err := os.ReadFile("../shared-ts/test/fixtures/access-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		Access any
		Cases  []struct {
			Member, Editor, Owner, Result string
			Calls                         int
		}
	}
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	for _, item := range fixture.Cases {
		calls := 0
		resolve := func(value string) Guard[struct{}] {
			return func(struct{}) *CallFailure {
				calls++
				if value == "allow" {
					return nil
				}
				return NewCallFailure(Kind(value), value)
			}
		}
		app := NewApp[struct{}]().Scopes("member", "editor", "owner").Scope("member", resolve(item.Member)).Scope("editor", resolve(item.Editor)).Scope("owner", resolve(item.Owner)).
			Guard("change", func(struct{}) *CallFailure { return nil }, func(struct{}) *CallFailure { return NewCallFailure(KindRateLimited, "Slow down.") }, func(struct{}) *CallFailure { t.Fatal("guard after denial"); return nil })
		s := Session[struct{}]{app: &Application[struct{}]{auth: app.auth}}
		got := "allow"
		if failure := s.checkAccess(fixture.Access); failure != nil {
			got = string(failure.Kind)
		}
		if got != item.Result {
			t.Fatalf("%+v: got %s", item, got)
		}
		expected := Kind(item.Result)
		if got == "allow" {
			expected = KindRateLimited
		}
		if failure := s.authorize("change", fixture.Access); failure == nil || failure.Kind != expected || calls != item.Calls {
			t.Fatalf("%+v: failure %v, calls %d", item, failure, calls)
		}
	}
}

func TestStructResultConversion(t *testing.T) {
	type result struct {
		Detail testTick `json:"detail"`
		Label  *string  `json:"label,omitempty"`
		Rate   float64  `json:"rate"`
	}
	invalid := string([]byte{0xff})
	encode := jsonConverter[result]()
	for _, value := range []result{{Detail: testTick{N: 1<<54 + 1}}, {Label: &invalid}, {Rate: math.Inf(1)}} {
		got, err := encode(value)
		want, refErr := toJSONValue(value)
		if (err == nil) != (refErr == nil) || !reflect.DeepEqual(got, want) {
			t.Fatalf("got %v (%v), want %v (%v)", got, err, want, refErr)
		}
	}
}

func TestResultValidation(t *testing.T) {
	type result struct {
		Detail testTick `json:"detail"`
		Note   *string  `json:"note,omitempty"`
	}
	schema, defs := SchemaOf[result]()
	for _, constrained := range []bool{false, true} {
		if constrained {
			schema["maxProperties"] = 1
		}
		v, err := buildValidator(schema, defs, true)
		if err != nil {
			t.Fatal(err)
		}
		if (v.accept != nil) == constrained {
			t.Fatalf("wrong validator for %v", schema)
		}
		for _, raw := range []string{`{}`, `{"detail":{"n":2}}`, `{"detail":{"n":2.5}}`, `{"detail":{"n":1},"note":5}`, `{"detail":{"n":1},"note":"a"}`} {
			var value any
			if err := json.Unmarshal([]byte(raw), &value); err != nil {
				t.Fatal(err)
			}
			if (v.Issues(value) == "") != (v.compiled.Validate(value) == nil) {
				t.Fatalf("validation disagrees for %s against %v", raw, schema)
			}
		}
	}
}

func TestVerdictModel(t *testing.T) {
	data, err := os.ReadFile("../../test-support/verdict.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct{ Negative bool }
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for _, item := range cases {
		check := NewCapability[struct{}, NoInput, testTick, NoFailure]("unit.check", "Check the count.").
			Run(func(context.Context, NoInput, *Call[struct{}, NoFailure]) (testTick, error) {
				if item.Negative {
					return verdict.Negative(testTick{N: 1})
				}
				return verdict.Positive(testTick{N: 1})
			})
		out, _, defect := check.run(t.Context(), nil, struct{}{}, "app", nil, nil, nil)
		if defect != nil || out.Kind != OutcomeValue || out.Negative != item.Negative {
			t.Fatalf("unexpected outcome for %+v: %+v, %v", item, out, defect)
		}
	}
}

func TestInputPropertyAudienceModel(t *testing.T) {
	data, err := os.ReadFile("../../test-support/input-property-audience.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct{ Restricted, Listed, Visible bool }
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	type request struct {
		Strict bool `json:"strict,omitempty"`
	}
	for _, item := range cases {
		check := NewCapability[struct{}, request, bool, NoFailure]("unit.check", "Check the unit.").Audience("cli", "mcp")
		if item.Restricted {
			targets := []string{"cli"}
			if item.Listed {
				targets = append(targets, "mcp")
			}
			check.InputPropertyAudience("strict", targets...)
		}
		app, err := NewApp[struct{}]().Target("cli", "cli").Target("mcp", "mcp").
			Capability(check.Run(func(_ context.Context, in request, _ *Call[struct{}, NoFailure]) (bool, error) {
				return in.Strict, nil
			})).Build()
		if err != nil {
			t.Fatal(err)
		}
		session := OpenSession(app, "mcp", struct{}{})
		caps := session.Catalog()["capabilities"].(map[string]any)
		input := caps["unit.check"].(map[string]any)["input"].(map[string]any)
		_, visible := input["properties"].(map[string]any)["strict"]
		if visible != item.Visible {
			t.Fatalf("%+v: projected field visibility %v", item, visible)
		}
		for _, name := range []string{"strict", "STRICT"} {
			out := session.Invoke(t.Context(), "unit.check", map[string]any{name: true})
			if item.Visible {
				if out.Kind != OutcomeValue || out.Value != true {
					t.Fatalf("%+v: %s gave %+v", item, name, out)
				}
			} else if out.Kind != OutcomeCallFailure || out.CallFailure.Kind != KindInvalidInput {
				t.Fatalf("%+v: %s gave %+v", item, name, out)
			}
		}
		session.Close()
	}
}

func TestNestedResultValidation(t *testing.T) {
	type leg struct {
		Kind string   `json:"kind" acidcat:"enum=air|rail"`
		Stop testTick `json:"stop"`
	}
	type trip struct {
		Legs []leg `json:"legs"`
	}
	schema, defs := SchemaOf[trip]()
	schema["additionalProperties"] = false
	items := schema["properties"].(map[string]any)["legs"].(map[string]any)
	items["minItems"] = 1
	items["maxItems"] = 2
	for _, fallback := range []bool{false, true} {
		if fallback {
			items["uniqueItems"] = true
		}
		v, err := buildValidator(schema, defs, true)
		if err != nil {
			t.Fatal(err)
		}
		if (v.accept == nil) != fallback {
			t.Fatalf("wrong validation path: %v", schema)
		}
		if v.accept != nil {
			type reversed struct {
				Stop testTick `json:"stop"`
				Kind string   `json:"kind"`
			}
			for _, value := range []any{
				trip{Legs: []leg{{Kind: "air"}}},
				struct {
					Legs []reversed `json:"legs"`
				}{[]reversed{{Kind: "rail"}}},
				struct {
					Legs  []leg `json:"legs"`
					Extra int   `json:"extra"`
				}{Legs: []leg{{Kind: "air"}}},
				struct {
					Extra int `json:"extra"`
				}{},
				trip{Legs: []leg{{Kind: "air"}, {Kind: "bad"}}},
			} {
				raw, err := toJSONValue(value)
				if err != nil {
					t.Fatal(err)
				}
				if v.accept(reflect.ValueOf(value)) != (v.compiled.Validate(raw) == nil) {
					t.Fatalf("struct validation disagrees for %#v", value)
				}
			}
		}
		for _, raw := range []string{
			`{"legs":[{"kind":"air","stop":{"n":1}}]}`,
			`{"legs":[{"kind":"rail","stop":{"n":1}},{"kind":"rail","stop":{"n":1}}]}`,
			`{"legs":[{"kind":"rail","stop":{"n":1}},{"kind":"bad","stop":{"n":1}}]}`,
			`{"legs":[{"kind":"air","stop":{"n":0.5}}]}`,
			`{"legs":[{"kind":"air","stop":{}}]}`,
			`{"legs":[null]}`, `{"legs":null}`, `{"legs":[]}`, `{}`,
			`{"legs":[{"kind":"air","stop":{"n":1}}],"extra":true}`,
			`{"legs":[{"kind":"air","stop":{"n":1}},{"kind":"rail","stop":{"n":2}},{"kind":"air","stop":{"n":3}}]}`,
		} {
			var value any
			if err := json.Unmarshal([]byte(raw), &value); err != nil {
				t.Fatal(err)
			}
			want := v.compiled.Validate(value) == nil
			if (v.Issues(value) == "") != want || v.accept != nil && v.accept(reflect.ValueOf(value)) != want {
				t.Fatalf("validation disagrees for %s", raw)
			}
		}
	}
}

func TestFlatPayloadSnapshot(t *testing.T) {
	type update struct {
		Kind     *string `json:"kind,omitempty" acidcat:"enum=air|rail"`
		Position *int64  `json:"position,omitempty"`
	}
	schema, defs := SchemaOf[update]()
	validator, err := buildValidator(schema, defs, true)
	if err != nil {
		t.Fatal(err)
	}
	storage := snapshotStorage[update]{pool: new(sync.Pool)}
	defer storage.release()
	snapshot := storage.snapshotPayload()
	kind, pos := "rail", int64(1<<54+1)
	value, err := snapshot(update{Kind: &kind, Position: &pos})
	if err != nil {
		t.Fatal(err)
	}
	kind, pos = "bad", 0
	got := *value.(*update)
	if *got.Kind != "rail" || *got.Position != 1<<54+1 {
		t.Fatal("queued payload changed after emit")
	}
	for _, v := range []update{{}, got, {Kind: &kind, Position: &pos}} {
		raw, err := toJSONValue(v)
		if err != nil {
			t.Fatal(err)
		}
		if validator.accept == nil || validator.accept(reflect.ValueOf(v)) != (validator.compiled.Validate(raw) == nil) {
			t.Fatalf("optional field validation disagrees for %+v", raw)
		}
	}
}

func BenchmarkNestedResultValidation(b *testing.B) {
	type stop struct {
		Code     string   `json:"code"`
		Position testTick `json:"position"`
	}
	type route struct {
		Stops []stop `json:"stops"`
	}
	schema, defs := SchemaOf[route]()
	validator, err := buildValidator(schema, defs, true)
	if err != nil {
		b.Fatal(err)
	}
	value := route{Stops: make([]stop, 1024)}
	for i := range value.Stops {
		value.Stops[i] = stop{Code: "parcel", Position: testTick{N: int64(i)}}
	}
	result := reflect.ValueOf(value)
	b.ReportAllocs()
	for b.Loop() {
		if !validator.accept(result) {
			b.Fatal("valid route rejected")
		}
	}
}
