package main

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/cli"
	"github.com/Hebilicious/acidcat/packages/core-go/cmd/fixture/formatter"
	"github.com/Hebilicious/acidcat/packages/core-go/httpapi"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
	"github.com/Hebilicious/acidcat/packages/core-go/mcp"
	"github.com/Hebilicious/acidcat/packages/core-go/remote"
	"github.com/Hebilicious/acidcat/packages/core-go/verdict"
)

const (
	pollBuffer              = 5
	pollLeaseMs             = 1000
	webhookMinTTLMs         = 1000
	webhookMaxSubscriptions = 3
)

type contextCounts struct {
	acquired atomic.Int64
	released atomic.Int64
}

type requestContext struct {
	caller    string
	counts    *contextCounts
	closeOnce sync.Once
}

func (r *requestContext) Close() error {
	r.closeOnce.Do(func() {
		r.counts.released.Add(1)
	})
	return nil
}

type Fixture struct {
	switchWatch *acidcat.Watch[acidcat.Availability]
	switchState *acidcat.Watch[switchState]
	holds       *holds
	watchers    *watchers
	startsEcho  atomic.Int64
	startsTicks atomic.Int64
}

func newFixture(blocks bool) *Fixture {
	return &Fixture{
		switchWatch: acidcat.NewWatch(acidcat.Available()),
		switchState: acidcat.NewWatch(switchState{On: true}),
		holds:       newHolds(blocks),
		watchers:    newWatchers(),
	}
}

type holdEntry struct {
	id       uint64
	key      string
	released chan struct{}
}

type holds struct {
	next   atomic.Uint64
	mu     sync.Mutex
	items  map[uint64]*holdEntry
	blocks bool
}

func newHolds(blocks bool) *holds {
	return &holds{
		items:  map[uint64]*holdEntry{},
		blocks: blocks,
	}
}

func (h *holds) hold(ctx context.Context, key string, marker *string) {
	id := h.next.Add(1)
	released := make(chan struct{}, 1)
	h.mu.Lock()
	h.items[id] = &holdEntry{id: id, key: key, released: released}
	h.mu.Unlock()
	defer func() {
		h.mu.Lock()
		delete(h.items, id)
		h.mu.Unlock()
	}()
	if h.blocks {
		blockIgnoringCancellation(ctx, marker)
		return
	}
	if marker != nil && *marker != "" {
		_ = os.WriteFile(*marker, nil, 0o600)
		defer func() { _ = os.Remove(*marker) }()
	}
	select {
	case <-ctx.Done():
	case <-released:
	}
}

func (h *holds) held() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	entries := make([]*holdEntry, 0, len(h.items))
	for _, e := range h.items {
		entries = append(entries, e)
	}
	slices.SortFunc(entries, func(a, b *holdEntry) int {
		if a.id < b.id {
			return -1
		}
		if a.id > b.id {
			return 1
		}
		return 0
	})
	keys := make([]string, len(entries))
	for i, e := range entries {
		keys[i] = e.key
	}
	return keys
}

func (h *holds) release(key string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, e := range h.items {
		if e.key == key {
			select {
			case e.released <- struct{}{}:
			default:
			}
		}
	}
}

type watcherEntry struct {
	id  uint64
	key string
	ch  chan string
}

type watchers struct {
	next  atomic.Uint64
	mu    sync.Mutex
	items map[uint64]*watcherEntry
}

func newWatchers() *watchers {
	return &watchers{items: map[uint64]*watcherEntry{}}
}

func (w *watchers) add(key string) (uint64, chan string) {
	id := w.next.Add(1)
	ch := make(chan string, facts.CapnpEventBufferLimitDefault)
	w.mu.Lock()
	w.items[id] = &watcherEntry{id: id, key: key, ch: ch}
	w.mu.Unlock()
	return id, ch
}

func (w *watchers) remove(id uint64) {
	w.mu.Lock()
	delete(w.items, id)
	w.mu.Unlock()
}

func (w *watchers) watching() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	entries := make([]*watcherEntry, 0, len(w.items))
	for _, e := range w.items {
		entries = append(entries, e)
	}
	slices.SortFunc(entries, func(a, b *watcherEntry) int {
		if a.id < b.id {
			return -1
		}
		if a.id > b.id {
			return 1
		}
		return 0
	})
	keys := make([]string, len(entries))
	for i, e := range entries {
		keys[i] = e.key
	}
	return keys
}

func (w *watchers) signal(key, value string) int {
	w.mu.Lock()
	defer w.mu.Unlock()
	delivered := 0
	for _, e := range w.items {
		if e.key == key {
			select {
			case e.ch <- value:
				delivered++
			default:
			}
		}
	}
	return delivered
}

func blockIgnoringCancellation(ctx context.Context, marker *string) {
	if marker != nil && *marker != "" {
		path := *marker
		go func() {
			<-ctx.Done()
			_ = os.WriteFile(path+".cancelled", nil, 0o600)
		}()
		_ = os.WriteFile(path, nil, 0o600)
	}
	select {}
}

type checkInput struct {
	Path   string `json:"path"`
	Strict bool   `json:"strict,omitempty"`
}

type checkReport struct {
	Passed bool   `json:"passed"`
	Path   string `json:"path"`
	Line   int    `json:"line"`
}

type guardKind string

func (guardKind) AcidCatSchema() map[string]any {
	return map[string]any{"type": "string", "enum": []any{"unauthenticated", "forbidden", "rate-limited"}}
}

type guardInput struct {
	Kind              guardKind `json:"kind"`
	RetryAfterSeconds *uint64   `json:"retryAfterSeconds,omitempty"`
}

type attachmentInspectInput struct {
	File string `json:"file"`
	Keep bool   `json:"keep,omitempty"`
}

type attachmentInspectOutput struct {
	Name      string `json:"name"`
	MediaType string `json:"mediaType"`
	Size      int64  `json:"size"`
	SHA256    string `json:"sha256"`
}

type attachmentUnavailableFailure struct{}

func (attachmentUnavailableFailure) FailureTag() string { return acidcat.AttachmentFailureTag }

type attachmentProduceInput struct {
	Text      string `json:"text"`
	MediaType string `json:"mediaType,omitempty"`
}

type attachmentProduceOutput struct {
	File string `json:"file"`
}

type textPayload struct {
	Text string `json:"text"`
}

type formatInput struct {
	Text  string  `json:"text" acidcat:"contentMediaType=text/plain"`
	Path  *string `json:"path,omitempty"`
	Check bool    `json:"check,omitempty"`
}

type formatOutput struct {
	Changed []string `json:"changed"`
	Text    *string  `json:"text,omitempty"`
}

func format(_ context.Context, in formatInput, call *acidcat.Call[*Fixture, refusedFailure]) (formatOutput, error) {
	changed, text, refused := formatter.Format(in.Text, in.Path, in.Check)
	if refused {
		return formatOutput{}, call.Fail(refusedFailure{Reason: "Refused."})
	}
	return formatOutput{Changed: changed, Text: text}, nil
}

type readingPayload struct {
	Text string         `json:"text" acidcat:"contentMediaType=text/plain"`
	Data map[string]any `json:"data,omitzero"`
}

type keyPayload struct {
	Key string `json:"key"`
}

type holdInput struct {
	Key    string  `json:"key"`
	Marker *string `json:"marker,omitempty"`
}

type keysOutput struct {
	Keys []string `json:"keys"`
}

type tickPayload struct {
	N int64 `json:"n"`
}

type parity string

const (
	parityEven parity = "even"
	parityOdd  parity = "odd"
)

func (parity) AcidCatSchema() map[string]any {
	return map[string]any{"type": "string", "enum": []any{"even", "odd"}}
}

type tagValue string

const (
	tagThree tagValue = "three"
	tagFive  tagValue = "five"
)

func (tagValue) AcidCatSchema() map[string]any {
	return map[string]any{"type": "string", "enum": []any{"three", "five"}}
}

type numbered struct {
	N      int64                    `json:"n" acidcat:"min=1,max=100"`
	Note   acidcat.Nullable[string] `json:"note"`
	Parity parity                   `json:"parity"`
	Tags   []tagValue               `json:"tags"`
}

func makeNumbered(n int64) numbered {
	note := acidcat.Null[string]()
	if n%4 == 0 {
		note = acidcat.Some("four")
	}
	p := parityOdd
	if n%2 == 0 {
		p = parityEven
	}
	tags := []tagValue{}
	if n%3 == 0 {
		tags = append(tags, tagThree)
	}
	if n%5 == 0 {
		tags = append(tags, tagFive)
	}
	return numbered{N: n, Note: note, Parity: p, Tags: tags}
}

type pageFilter struct {
	Field      string                     `json:"field"`
	Op         acidcat.FilterOp           `json:"op"`
	RawValues  []json.RawMessage          `json:"values"`
	NValues    []int64                    `json:"-"`
	NoteValues []acidcat.Nullable[string] `json:"-"`
	PValues    []parity                   `json:"-"`
	TValues    []tagValue                 `json:"-"`
}

func (f *pageFilter) UnmarshalJSON(data []byte) error {
	var raw struct {
		Field  string            `json:"field"`
		Op     acidcat.FilterOp  `json:"op"`
		Values []json.RawMessage `json:"values"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return err
	}
	f.Field = raw.Field
	f.Op = raw.Op
	f.RawValues = raw.Values
	switch raw.Field {
	case "n":
		f.NValues = make([]int64, len(raw.Values))
		for i, v := range raw.Values {
			if err := json.Unmarshal(v, &f.NValues[i]); err != nil {
				return err
			}
		}
	case "note":
		f.NoteValues = make([]acidcat.Nullable[string], len(raw.Values))
		for i, v := range raw.Values {
			if err := json.Unmarshal(v, &f.NoteValues[i]); err != nil {
				return err
			}
		}
	case "parity":
		f.PValues = make([]parity, len(raw.Values))
		for i, v := range raw.Values {
			if err := json.Unmarshal(v, &f.PValues[i]); err != nil {
				return err
			}
		}
	case "tags":
		f.TValues = make([]tagValue, len(raw.Values))
		for i, v := range raw.Values {
			if err := json.Unmarshal(v, &f.TValues[i]); err != nil {
				return err
			}
		}
	}
	return nil
}

func (f pageFilter) keeps(item numbered) bool {
	switch f.Field {
	case "n":
		return acidcat.Keeps(f.Op, f.NValues, item.N)
	case "note":
		return acidcat.Keeps(f.Op, f.NoteValues, item.Note)
	case "parity":
		return acidcat.Keeps(f.Op, f.PValues, item.Parity)
	case "tags":
		return acidcat.KeepsList(f.Op, f.TValues, item.Tags)
	default:
		return false
	}
}

type pagesInput struct {
	Count   int64        `json:"count"`
	Limit   *int64       `json:"limit,omitempty"`
	Cursor  *string      `json:"cursor,omitempty"`
	Filters []pageFilter `json:"where,omitempty"`
}

type pageOutput struct {
	Items      []numbered               `json:"items" acidcat:"maxItems=10"`
	NextCursor acidcat.Nullable[string] `json:"nextCursor"`
}

type startsOutput struct {
	Echo  int64 `json:"echo"`
	Ticks int64 `json:"ticks"`
}

type repeatPayload struct {
	Items []string `json:"items"`
}

type contextOutput struct {
	Caller   string `json:"caller"`
	Target   string `json:"target"`
	Acquired int64  `json:"acquired"`
	Released int64  `json:"released"`
}

type contextPayload struct {
	Caller string `json:"caller"`
	Target string `json:"target"`
}

func afterCursor(cursor string, has bool) int64 {
	if !has {
		return 1
	}
	n, err := strconv.ParseInt(cursor, 10, 64)
	if err != nil || n < 0 {
		return 1
	}
	return n + 1
}

func computePage(in pagesInput) pageOutput {
	start := int64(1)
	if in.Cursor != nil {
		start = afterCursor(*in.Cursor, true)
	}
	limit := 10
	if in.Limit != nil {
		limit = int(*in.Limit)
	}
	items := []numbered{}
	more := false
	for n := start; n <= in.Count; n++ {
		item := makeNumbered(n)
		keep := true
		for _, f := range in.Filters {
			if !f.keeps(item) {
				keep = false
				break
			}
		}
		if !keep {
			continue
		}
		if len(items) < limit {
			items = append(items, item)
		} else {
			more = true
			break
		}
	}
	next := acidcat.Null[string]()
	if more && len(items) > 0 {
		next = acidcat.Some(strconv.FormatInt(items[len(items)-1].N, 10))
	}
	return pageOutput{Items: items, NextCursor: next}
}

type watchedPayload struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

type switchInput struct {
	On bool `json:"on" acidcat:"x-mcp-header=On"`
}

type switchState struct {
	On bool `json:"on"`
}

type nothingInput struct{}

type deliveredOutput struct {
	Delivered int `json:"delivered"`
}

type refusedFailure struct {
	Reason string `json:"reason"`
}

func (refusedFailure) FailureTag() string { return "Refused" }

type modeValue string

func (modeValue) AcidCatSchema() map[string]any {
	return map[string]any{"type": "string", "enum": []any{"fast", "slow"}}
}

type flagsPayload struct {
	Mode    modeValue      `json:"mode"`
	Count   *int64         `json:"count,omitempty"`
	Ratio   *float64       `json:"ratio,omitempty"`
	Label   *string        `json:"label,omitempty"`
	Verbose *bool          `json:"verbose,omitempty"`
	Extra   map[string]any `json:"extra,omitzero"`
	Steps   []int64        `json:"steps,omitzero"`
	Tags    []string       `json:"tags,omitzero"`
}

type flagsetsEndpoint struct {
	Address string  `json:"address"`
	Mode    *string `json:"mode,omitempty"`
}

type flagsetsWebhook struct {
	Cert     string   `json:"cert"`
	Key      string   `json:"key"`
	MinTTLMs *int64   `json:"minTtlMs,omitempty"`
	Tags     []string `json:"tags,omitzero"`
}

type flagsetsPayload struct {
	Label    *string          `json:"label,omitempty"`
	Note     *string          `json:"note,omitempty"`
	Endpoint flagsetsEndpoint `json:"endpoint"`
	Webhook  *flagsetsWebhook `json:"webhook,omitempty"`
}

type notePayload struct {
	Text string `json:"text"`
	Loud *bool  `json:"loud,omitempty"`
}

type ticksInput struct {
	Count int64   `json:"count" acidcat:"min=0,max=100"`
	Gap   *int64  `json:"gap,omitempty" acidcat:"min=1,max=100"`
	Key   *string `json:"key,omitempty" acidcat:"x-mcp-header=Key"`
}

type watchInput struct {
	Key    string  `json:"key"`
	Marker *string `json:"marker,omitempty"`
}

var everywhere = []string{"app", "mcp", "cli", "api"}

var genericTargets = []string{"cli-renamed", "cli-hidden", "cli-bare"}

func cliTarget(settings map[string]any) acidcat.Target {
	return acidcat.Target{Surfaces: []string{"cli"}, Options: map[string]any{"cli": settings}}
}

func mcpTarget(skill string) acidcat.Target {
	return acidcat.Target{
		Surfaces: []string{"mcp"},
		Options: map[string]any{
			"mcp": map[string]any{
				"skills": []any{skill},
			},
		},
	}
}

func fixtureSkill(name string) acidcat.Skill {
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		panic("cannot determine fixture path")
	}
	dir := filepath.Join(filepath.Dir(file), "..", "..", "..", "cli", "conformance", "mcp-skills", name)
	skill, err := acidcat.ReadSkillDir(name, dir)
	if err != nil {
		panic(fmt.Sprintf("the files of the skill %s can be read: %v", name, err))
	}
	return skill
}

func wrapCap(provider acidcat.Provider, def *acidcat.CapabilityDefinition[*Fixture]) *acidcat.CapabilityDefinition[*Fixture] {
	if provider != nil {
		return def.Forward(func(*Fixture) acidcat.Provider { return provider })
	}
	return def
}

func wrapEvent(provider acidcat.Provider, def *acidcat.EventDefinition[*Fixture]) *acidcat.EventDefinition[*Fixture] {
	if provider != nil {
		return def.Forward(func(*Fixture) acidcat.Provider { return provider })
	}
	return def
}

func buildFixture(provider acidcat.Provider) *acidcat.Application[*Fixture] {
	noteSchema := map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"required":             []any{"text"},
		"properties": map[string]any{
			"text": map[string]any{"type": "string"},
			"loud": map[string]any{"type": "boolean"},
		},
	}
	filterOpSchema := map[string]any{
		"type": "string",
		"enum": []any{"=", "!="},
	}
	pagesInputSchema := map[string]any{
		"type":                 "object",
		"additionalProperties": false,
		"required":             []any{"count"},
		"properties": map[string]any{
			"count":  map[string]any{"type": "integer", "minimum": float64(0), "maximum": float64(100), "x-mcp-header": "Count"},
			"limit":  map[string]any{"type": "integer", "minimum": float64(1), "maximum": float64(10)},
			"cursor": map[string]any{"type": "string"},
			"where": map[string]any{
				"description": "Each filter keeps the items whose field is or contains one of the values (op =), or none of the values (op !=).",
				"type":        "array",
				"items": map[string]any{
					"anyOf": []any{
						map[string]any{
							"type":                 "object",
							"additionalProperties": false,
							"required":             []any{"field", "op", "values"},
							"properties": map[string]any{
								"field": map[string]any{"const": "n"},
								"op":    filterOpSchema,
								"values": map[string]any{
									"type":     "array",
									"minItems": float64(1),
									"items":    map[string]any{"type": "integer", "minimum": float64(1), "maximum": float64(100)},
								},
							},
						},
						map[string]any{
							"type":                 "object",
							"additionalProperties": false,
							"required":             []any{"field", "op", "values"},
							"properties": map[string]any{
								"field": map[string]any{"const": "note"},
								"op":    filterOpSchema,
								"values": map[string]any{
									"type":     "array",
									"minItems": float64(1),
									"items":    map[string]any{"type": []any{"string", "null"}},
								},
							},
						},
						map[string]any{
							"type":                 "object",
							"additionalProperties": false,
							"required":             []any{"field", "op", "values"},
							"properties": map[string]any{
								"field": map[string]any{"const": "parity"},
								"op":    filterOpSchema,
								"values": map[string]any{
									"type":     "array",
									"minItems": float64(1),
									"items":    map[string]any{"type": "string", "enum": []any{"even", "odd"}},
								},
							},
						},
						map[string]any{
							"type":                 "object",
							"additionalProperties": false,
							"required":             []any{"field", "op", "values"},
							"properties": map[string]any{
								"field": map[string]any{"const": "tags"},
								"op":    filterOpSchema,
								"values": map[string]any{
									"type":     "array",
									"minItems": float64(1),
									"items":    map[string]any{"type": "string", "enum": []any{"three", "five"}},
								},
							},
						},
					},
				},
			},
		},
	}

	app := acidcat.NewApp[*Fixture]().
		Title("Fixture").
		Description("One capability or event for each behavior that acid-cat conform tests.").
		Target("app", "typescript", "webmcp").
		TargetWith("mcp", mcpTarget("fixture-guide")).
		TargetWith("mcp-other", mcpTarget("fixture-other")).
		Skill(fixtureSkill("fixture-guide")).
		Skill(fixtureSkill("fixture-other")).
		TargetWith("cli-renamed", cliTarget(map[string]any{"generic": map[string]any{"callCapability": "call", "listCatalog": "ls", "watchEvent": "follow"}})).
		TargetWith("cli-hidden", cliTarget(map[string]any{
			"aliases": map[string]any{"ticks": map[string]any{"event": "fixture.ticks"}},
			"generic": map[string]any{"watchEvent": false, "help": false},
		})).
		TargetWith("cli-bare", cliTarget(map[string]any{
			"aliases": map[string]any{"raw": map[string]any{"capability": "fixture.raw"}, "ticks": map[string]any{"event": "fixture.ticks"}},
			"generic": false,
		})).
		TargetWith("cli", acidcat.Target{
			Surfaces: []string{"cli"},
			Options: map[string]any{
				"cli": map[string]any{
					"aliases": map[string]any{
						"check":          map[string]any{"capability": "fixture.check", "arguments": []any{"path"}},
						"say":            map[string]any{"capability": "fixture.echo"},
						"raw":            map[string]any{"capability": "fixture.raw"},
						"release":        map[string]any{"capability": "fixture.release"},
						"held-keys":      map[string]any{"capability": "fixture.held"},
						"--hello":        map[string]any{"capability": "fixture.echo", "input": map[string]any{"text": "hello"}},
						"quick":          map[string]any{"capability": "fixture.flags", "input": map[string]any{"mode": "fast"}},
						"fixture":        map[string]any{"capability": "fixture.flags", "input": map[string]any{"mode": "slow"}},
						"fixed-note":     map[string]any{"capability": "fixture.note", "input": map[string]any{"text": "fixed"}},
						"ticks":          map[string]any{"event": "fixture.ticks", "input": map[string]any{"count": 2}},
						"broken-ticks":   map[string]any{"event": "fixture.broken"},
						"echoes":         map[string]any{"event": "fixture.echoes"},
						"notes":          map[string]any{"capability": "fixture.raw"},
						"notes add":      map[string]any{"capability": "fixture.note"},
						"notes loud":     map[string]any{"capability": "fixture.note", "input": map[string]any{"loud": true}},
						"shout hello":    map[string]any{"capability": "fixture.echo", "input": map[string]any{"text": "HELLO"}},
						"pick":           map[string]any{"capability": "fixture.flags", "arguments": []any{"mode", "label"}},
						"steps":          map[string]any{"capability": "fixture.flags", "input": map[string]any{"mode": "fast"}, "arguments": []any{"steps"}},
						"review":         map[string]any{"capability": "fixture.flags", "input": map[string]any{"mode": "fast"}, "arguments": []any{"label"}},
						"review record":  map[string]any{"capability": "fixture.echo", "arguments": []any{"text"}},
						"format":         map[string]any{"capability": "fixture.format", "arguments": []any{"text"}},
						"fmt":            map[string]any{"capability": "fixture.repeat", "arguments": []any{"items"}},
						"ticks-to":       map[string]any{"event": "fixture.ticks", "arguments": []any{"count"}},
						"page":           map[string]any{"capability": "fixture.document", "arguments": []any{"text"}},
						"read":           map[string]any{"capability": "fixture.read", "arguments": []any{"text"}},
						"pages":          map[string]any{"capability": "fixture.pages"},
						"list":           map[string]any{"capability": "fixture.pages"},
						"flagsets":       map[string]any{"capability": "fixture.flagsets"},
						"flagsets-fixed": map[string]any{"capability": "fixture.flagsets", "input": map[string]any{"label": "fixed", "note": "fixed", "endpoint": map[string]any{"address": "tcp://fixed"}}},
					},
					"flagSets": map[string]any{
						"fixture.flagsets": map[string]any{
							"endpoint": map[string]any{"primary": "address"},
							"webhook":  map[string]any{},
						},
					},
					"flagCase":       "any",
					"preferredViews": map[string]any{"fixture.format": []string{"source", "quoted"}},
					"default":        "quick",
				},
			},
		}).
		Target("api", "http", "capnp").
		Type("Note", noteSchema).
		OnDefect(func(string, acidcat.Defect) {}).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, checkInput, checkReport, acidcat.NoFailure](
				"fixture.check", "Check a file and report the line of the finding.",
			).Audience(everywhere...).InputPropertyAudience("strict", "cli").
				Views(map[string]acidcat.OutputView{"line": {Select: "/line", ContentMediaType: "application/json"}}).
				OutputSchema(map[string]any{
					"type":     "object",
					"required": []any{"passed", "path", "line"},
					"properties": map[string]any{
						"passed": map[string]any{"type": "boolean"},
						"path":   map[string]any{"type": "string"},
						"line":   map[string]any{"type": "integer", "minimum": 1},
					},
				}).
				Run(func(_ context.Context, in checkInput, _ *acidcat.Call[*Fixture, acidcat.NoFailure]) (checkReport, error) {
					line := 1
					if in.Path == "invalid" {
						line = 0
					}
					report := checkReport{Path: in.Path, Passed: in.Path == "good" || in.Path == "warning" && !in.Strict, Line: line}
					if !report.Passed && in.Path != "ordinary" {
						return verdict.Negative(report)
					}
					return verdict.Positive(report)
				}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, textPayload, textPayload, acidcat.NoFailure](
				"fixture.echo", "Return the input text.",
			).Audience(everywhere...).ReadOnly().Run(func(_ context.Context, in textPayload, call *acidcat.Call[*Fixture, acidcat.NoFailure]) (textPayload, error) {
				call.Context().startsEcho.Add(1)
				return in, nil
			}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, acidcat.NoInput, acidcat.NoOutput, refusedFailure](
				"fixture.refuse", "Always return the failure Refused.",
			).Audience(everywhere...).Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*Fixture, refusedFailure]) (acidcat.NoOutput, error) {
				return acidcat.NoOutput{}, call.Fail(refusedFailure{Reason: "No."})
			}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, acidcat.NoInput, acidcat.NoOutput, acidcat.NoFailure](
				"fixture.crash", "Always fail with a defect.",
			).Audience(everywhere...).Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[*Fixture, acidcat.NoFailure]) (acidcat.NoOutput, error) {
				return acidcat.NoOutput{}, acidcat.NewDefect("secret internal detail")
			}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, guardInput, acidcat.NoOutput, acidcat.NoFailure](
				"fixture.guard", "End with the requested call failure kind: unauthenticated, forbidden or rate-limited.",
			).Audience(everywhere...).Run(func(_ context.Context, in guardInput, _ *acidcat.Call[*Fixture, acidcat.NoFailure]) (acidcat.NoOutput, error) {
				kind := acidcat.Kind(in.Kind)
				cf := acidcat.NewCallFailure(kind, fmt.Sprintf("Guard rejected with %s.", kind))
				if in.RetryAfterSeconds != nil {
					cf.WithRetryAfterSeconds(*in.RetryAfterSeconds)
				}
				return acidcat.NoOutput{}, cf
			}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, holdInput, keyPayload, acidcat.NoFailure](
				"fixture.hold",
				"Hold until fixture.release releases the key, then return the key. While the call holds, fixture.held gives the key. With a marker, the call writes a file at that path when it starts to hold, and deletes the file when it ends.",
			).Audience(everywhere...).Run(func(ctx context.Context, in holdInput, call *acidcat.Call[*Fixture, acidcat.NoFailure]) (keyPayload, error) {
				call.Context().holds.hold(ctx, in.Key, in.Marker)
				return keyPayload{Key: in.Key}, nil
			}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, keyPayload, keyPayload, acidcat.NoFailure](
				"fixture.finish",
				"Hold until cancelled or fixture.release releases the key, then return the key cleanly.",
			).Audience("api").FinishAfterCancel().Run(func(ctx context.Context, in keyPayload, call *acidcat.Call[*Fixture, acidcat.NoFailure]) (keyPayload, error) {
				call.Context().holds.hold(ctx, in.Key, nil)
				return keyPayload{Key: in.Key}, nil
			}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, acidcat.NoInput, keysOutput, acidcat.NoFailure](
				"fixture.held", "Return the keys of the calls to fixture.hold that hold now.",
			).Audience(everywhere...).ReadOnly().Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*Fixture, acidcat.NoFailure]) (keysOutput, error) {
				return keysOutput{Keys: call.Context().holds.held()}, nil
			}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, notePayload, notePayload, acidcat.NoFailure](
				"fixture.note", "Return the input. The input schema is a $ref with a description beside it.",
			).Audience("cli", "mcp").InputPropertyAudience("loud", "cli").
				InputSchema(map[string]any{"$ref": "#/$defs/Note", "description": "The note."}).
				OutputSchema(map[string]any{"$ref": "#/$defs/Note"}).
				Run(func(_ context.Context, in notePayload, _ *acidcat.Call[*Fixture, acidcat.NoFailure]) (notePayload, error) {
					return in, nil
				}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, map[string]any, map[string]any, acidcat.NoFailure](
				"fixture.raw", "Return the input. The input schema has no top-level properties member.",
			).Audience(append([]string{"cli"}, genericTargets...)...).
				InputSchema(map[string]any{"type": "object"}).
				OutputSchema(map[string]any{"type": "object"}).
				Run(func(_ context.Context, in map[string]any, _ *acidcat.Call[*Fixture, acidcat.NoFailure]) (map[string]any, error) {
					return in, nil
				}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, textPayload, string, acidcat.NoFailure](
				"fixture.document", "Return the input text as a plain-text document.",
			).Audience("cli").ReadOnly().
				OutputSchema(map[string]any{"type": "string", "contentMediaType": "text/plain"}).
				Run(func(_ context.Context, in textPayload, _ *acidcat.Call[*Fixture, acidcat.NoFailure]) (string, error) {
					return in.Text, nil
				}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, formatInput, formatOutput, refusedFailure](
				"fixture.format", "Replace tabs with two spaces in source text.",
			).Audience("cli", "mcp", "api").Views(map[string]acidcat.OutputView{
				"source": {Select: "/text", ContentMediaType: "text/plain"},
				"quoted": {Select: "/text", ContentMediaType: "application/json"},
				"paths":  {Select: "/changed", ContentMediaType: "application/json"},
				"first":  {Select: "/changed/0", ContentMediaType: "text/plain"},
			}).Run(format),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, readingPayload, readingPayload, acidcat.NoFailure](
				"fixture.read", "Return the input. The text is a plain-text document.",
			).Audience("cli").ReadOnly().
				Run(func(_ context.Context, in readingPayload, _ *acidcat.Call[*Fixture, acidcat.NoFailure]) (readingPayload, error) {
					return in, nil
				}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, pagesInput, pageOutput, acidcat.NoFailure](
				"fixture.pages",
				"Return the page of the items n = 1 to count that match where, after the cursor. A page has limit items, 10 by default. Its nextCursor is String(n) of its last item, or null on the last page.",
			).Audience("mcp", "cli", "api").ReadOnly().
				InputSchema(pagesInputSchema).
				Run(func(_ context.Context, in pagesInput, _ *acidcat.Call[*Fixture, acidcat.NoFailure]) (pageOutput, error) {
					return computePage(in), nil
				}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, keyPayload, acidcat.NoOutput, acidcat.NoFailure](
				"fixture.release", "Release the calls to fixture.hold that hold the key.",
			).Audience(everywhere...).Run(func(_ context.Context, in keyPayload, call *acidcat.Call[*Fixture, acidcat.NoFailure]) (acidcat.NoOutput, error) {
				call.Context().holds.release(in.Key)
				return acidcat.NoOutput{}, nil
			}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, acidcat.NoInput, acidcat.NoOutput, acidcat.NoFailure](
				"fixture.hidden", "Only the app target can use this capability.",
			).Audience("app").Run(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Call[*Fixture, acidcat.NoFailure]) (acidcat.NoOutput, error) {
				return acidcat.NoOutput{}, nil
			}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, nothingInput, acidcat.NoOutput, acidcat.NoFailure](
				"fixture.toggle", "Available only while the switch is on.",
			).Audience(everywhere...).
				InputSchema(map[string]any{"type": "object", "properties": map[string]any{}, "additionalProperties": false}).
				Availability(func(f *Fixture) *acidcat.Watcher[acidcat.Availability] {
					return f.switchWatch.Subscribe()
				}).
				Run(func(_ context.Context, _ nothingInput, _ *acidcat.Call[*Fixture, acidcat.NoFailure]) (acidcat.NoOutput, error) {
					return acidcat.NoOutput{}, nil
				}),
		)).
		Capability(wrapCap(provider,
			acidcat.WithState(
				acidcat.NewCapability[*Fixture, switchInput, acidcat.NoOutput, acidcat.NoFailure](
					"fixture.switch.set", "Turn the switch on or off. The switch controls the availability of fixture.toggle.",
				).Audience(everywhere...).Destructive(true).Idempotent(true),
				func(f *Fixture) *acidcat.Watcher[switchState] {
					return f.switchState.Subscribe()
				},
			).Run(func(_ context.Context, in switchInput, call *acidcat.Call[*Fixture, acidcat.NoFailure]) (acidcat.NoOutput, error) {
				if in.On {
					call.Context().switchWatch.Set(acidcat.Available())
				} else {
					call.Context().switchWatch.Set(acidcat.Unavailable("The switch is off."))
				}
				call.Context().switchState.Set(switchState{On: in.On})
				return acidcat.NoOutput{}, nil
			}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, flagsPayload, flagsPayload, acidcat.NoFailure](
				"fixture.flags", "Return the input. The input has one property for each kind of command-line flag.",
			).Audience("cli").
				InputSchema(map[string]any{
					"type":     "object",
					"required": []any{"mode"},
					"properties": map[string]any{
						"mode":    map[string]any{"type": "string", "enum": []any{"fast", "slow"}},
						"count":   map[string]any{"type": "integer", "description": "Number of items.", "default": float64(1048576)},
						"ratio":   map[string]any{"type": "number"},
						"label":   map[string]any{"type": "string", "description": "Display label."},
						"verbose": map[string]any{"type": "boolean", "default": false},
						"extra":   map[string]any{"type": "object"},
						"steps":   map[string]any{"type": "array", "items": map[string]any{"type": "integer"}, "description": "Step numbers.", "default": []any{}},
						"tags":    map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
					},
				}).
				Run(func(_ context.Context, in flagsPayload, _ *acidcat.Call[*Fixture, acidcat.NoFailure]) (flagsPayload, error) {
					return in, nil
				}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, flagsetsPayload, flagsetsPayload, acidcat.NoFailure](
				"fixture.flagsets", "Return the input. The endpoint and webhook properties are command-line flag sets.",
			).Audience("cli").
				InputSchema(map[string]any{
					"type":     "object",
					"required": []any{"endpoint"},
					"properties": map[string]any{
						"label": map[string]any{"type": "string", "description": "Display label."},
						"note":  map[string]any{"type": "string", "contentMediaType": "text/plain", "description": "Plain-text note."},
						"endpoint": map[string]any{
							"type":     "object",
							"title":    "Endpoint",
							"required": []any{"address"},
							"properties": map[string]any{
								"address": map[string]any{"type": "string", "description": "Target endpoint address."},
								"mode":    map[string]any{"type": "string", "enum": []any{"direct", "gate"}, "description": "Connection mode.", "default": "direct"},
							},
						},
						"webhook": map[string]any{
							"type":     "object",
							"required": []any{"cert", "key"},
							"properties": map[string]any{
								"cert":     map[string]any{"type": "string", "contentMediaType": "text/plain", "description": "Client certificate path."},
								"key":      map[string]any{"type": "string", "description": "Client key path."},
								"minTtlMs": map[string]any{"type": "integer", "description": "Minimum lease duration in milliseconds."},
								"tags":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Webhook tags."},
							},
						},
					},
				}).
				OutputSchema(map[string]any{
					"type":     "object",
					"required": []any{"endpoint"},
					"properties": map[string]any{
						"label": map[string]any{"type": "string", "description": "Display label."},
						"note":  map[string]any{"type": "string", "contentMediaType": "text/plain", "description": "Plain-text note."},
						"endpoint": map[string]any{
							"type":     "object",
							"title":    "Endpoint",
							"required": []any{"address"},
							"properties": map[string]any{
								"address": map[string]any{"type": "string", "description": "Target endpoint address."},
								"mode":    map[string]any{"type": "string", "enum": []any{"direct", "gate"}, "description": "Connection mode.", "default": "direct"},
							},
						},
						"webhook": map[string]any{
							"type":     "object",
							"required": []any{"cert", "key"},
							"properties": map[string]any{
								"cert":     map[string]any{"type": "string", "contentMediaType": "text/plain", "description": "Client certificate path."},
								"key":      map[string]any{"type": "string", "description": "Client key path."},
								"minTtlMs": map[string]any{"type": "integer", "description": "Minimum lease duration in milliseconds."},
								"tags":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Webhook tags."},
							},
						},
					},
				}).
				Run(func(_ context.Context, in flagsetsPayload, _ *acidcat.Call[*Fixture, acidcat.NoFailure]) (flagsetsPayload, error) {
					return in, nil
				}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, watchedPayload, deliveredOutput, acidcat.NoFailure](
				"fixture.signal",
				"Give an occurrence of fixture.watch to each subscription that watches the key. Return the number of these subscriptions.",
			).Audience(everywhere...).Destructive(false).Idempotent(false).
				Run(func(_ context.Context, in watchedPayload, call *acidcat.Call[*Fixture, acidcat.NoFailure]) (deliveredOutput, error) {
					return deliveredOutput{Delivered: call.Context().watchers.signal(in.Key, in.Value)}, nil
				}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, acidcat.NoInput, keysOutput, acidcat.NoFailure](
				"fixture.watching", "Return the keys of the subscriptions to fixture.watch that are active now.",
			).Audience(everywhere...).ReadOnly().
				Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*Fixture, acidcat.NoFailure]) (keysOutput, error) {
					return keysOutput{Keys: call.Context().watchers.watching()}, nil
				}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, attachmentInspectInput, attachmentInspectOutput, attachmentUnavailableFailure](
				"fixture.attachment.inspect", "Read an attachment and return its metadata and SHA-256 digest.",
			).Audience(everywhere...).ReadOnly().
				InputSchema(map[string]any{
					"type":     "object",
					"required": []any{"file"},
					"properties": map[string]any{
						"file": map[string]any{"type": "string", "minLength": 1, "maxLength": 128, "format": "acidcat-attachment"},
						"keep": map[string]any{"type": "boolean"},
					},
				}).
				OutputSchema(map[string]any{
					"type":     "object",
					"required": []any{"name", "mediaType", "size", "sha256"},
					"properties": map[string]any{
						"name":      map[string]any{"type": "string"},
						"mediaType": map[string]any{"type": "string"},
						"size":      map[string]any{"type": "integer", "minimum": 0},
						"sha256":    map[string]any{"type": "string"},
					},
				}).
				FailureSchemas(map[string]map[string]any{
					"AttachmentUnavailable": {
						"type":       "object",
						"required":   []any{"_tag"},
						"properties": map[string]any{"_tag": map[string]any{"type": "string", "const": "AttachmentUnavailable"}},
					},
				}).
				Run(func(ctx context.Context, in attachmentInspectInput, call *acidcat.Call[*Fixture, attachmentUnavailableFailure]) (attachmentInspectOutput, error) {
					att, err := call.Attachments().Get(ctx, in.File)
					if err != nil {
						return attachmentInspectOutput{}, err
					}
					if att == nil {
						return attachmentInspectOutput{}, call.Fail(attachmentUnavailableFailure{})
					}
					data, err := att.ReadAll()
					if err != nil {
						return attachmentInspectOutput{}, err
					}
					if in.Keep {
						if _, err := call.Attachments().Keep(ctx, in.File); err != nil {
							return attachmentInspectOutput{}, err
						}
					}
					return attachmentInspectOutput{
						Name:      att.Name,
						MediaType: att.MediaType,
						Size:      int64(len(data)),
						SHA256:    att.SHA256,
					}, nil
				}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, attachmentProduceInput, attachmentProduceOutput, acidcat.NoFailure](
				"fixture.attachment.produce", "Store text as a retained attachment and return its handle.",
			).Audience(everywhere...).
				InputSchema(map[string]any{
					"type":     "object",
					"required": []any{"text"},
					"properties": map[string]any{
						"text":      map[string]any{"type": "string"},
						"mediaType": map[string]any{"type": "string"},
					},
				}).
				OutputSchema(map[string]any{
					"type":     "object",
					"required": []any{"file"},
					"properties": map[string]any{
						"file": map[string]any{"type": "string", "minLength": 1, "maxLength": 128, "format": "acidcat-attachment"},
					},
				}).
				Run(func(ctx context.Context, in attachmentProduceInput, call *acidcat.Call[*Fixture, acidcat.NoFailure]) (attachmentProduceOutput, error) {
					mediaType := in.MediaType
					if mediaType == "" {
						mediaType = "text/plain"
					}
					meta, err := call.Attachments().Put(ctx, acidcat.AttachmentPutInput{
						Name:      "output.txt",
						MediaType: mediaType,
						Body:      strings.NewReader(in.Text),
					})
					if err != nil {
						return attachmentProduceOutput{}, err
					}
					return attachmentProduceOutput{File: meta.Handle}, nil
				}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, acidcat.NoInput, startsOutput, acidcat.NoFailure](
				"fixture.starts", "Return how many times fixture.echo and fixture.ticks have started.",
			).Audience(everywhere...).ReadOnly().
				Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*Fixture, acidcat.NoFailure]) (startsOutput, error) {
					return startsOutput{
						Echo:  call.Context().startsEcho.Load(),
						Ticks: call.Context().startsTicks.Load(),
					}, nil
				}),
		)).
		Capability(wrapCap(provider,
			acidcat.NewCapability[*Fixture, repeatPayload, repeatPayload, acidcat.NoFailure](
				"fixture.repeat", "Return the input. The items property is a required repeated flag.",
			).Audience("cli").
				Run(func(_ context.Context, in repeatPayload, _ *acidcat.Call[*Fixture, acidcat.NoFailure]) (repeatPayload, error) {
					return in, nil
				}),
		)).
		Event(wrapEvent(provider,
			acidcat.NewEvent[*Fixture, ticksInput, tickPayload](
				"fixture.ticks",
				"Give the occurrences n = 1 to count, with the eventId and the cursor String(n), then end. With a cursor c, start at c + 1. With a gap g, the occurrence n = g has truncated: true, as if the source skipped occurrences before it. The key changes nothing: it gives the subscriptions of each test their own input.",
			).Audience(slices.Concat(everywhere, genericTargets)...).Subscribe(func(ctx context.Context, in ticksInput, sub *acidcat.Subscription[*Fixture], emit func(acidcat.Emitted[tickPayload]) error) error {
				sub.Context().startsTicks.Add(1)
				cursor, hasCursor := sub.Cursor()
				first := afterCursor(cursor, hasCursor)
				for n := first; n <= in.Count; n++ {
					id := strconv.FormatInt(n, 10)
					ev := acidcat.Emit(tickPayload{N: n}).EventID(id).Cursor(id)
					if in.Gap != nil && *in.Gap == n {
						ev = ev.Truncated()
					}
					if err := emit(ev); err != nil {
						return err
					}
				}
				return nil
			}),
		)).
		Event(wrapEvent(provider,
			acidcat.NewEvent[*Fixture, watchInput, watchedPayload](
				"fixture.watch",
				"Give an occurrence each time that fixture.signal gets the key. Never end. With a marker, write a file at that path when the subscription starts, and delete the file when it ends.",
			).Audience(everywhere...).Subscribe(func(ctx context.Context, in watchInput, sub *acidcat.Subscription[*Fixture], emit func(acidcat.Emitted[watchedPayload]) error) error {
				f := sub.Context()
				if f.holds.blocks {
					blockIgnoringCancellation(ctx, in.Marker)
					return nil
				}
				id, ch := f.watchers.add(in.Key)
				defer f.watchers.remove(id)
				if in.Marker != nil && *in.Marker != "" {
					_ = os.WriteFile(*in.Marker, nil, 0o600)
					defer func() { _ = os.Remove(*in.Marker) }()
				}
				for {
					select {
					case <-ctx.Done():
						return nil
					case val := <-ch:
						if err := emit(acidcat.Emit(watchedPayload{Key: in.Key, Value: val})); err != nil {
							return err
						}
					}
				}
			}),
		)).
		Event(wrapEvent(provider,
			acidcat.NewEvent[*Fixture, acidcat.NoInput, tickPayload](
				"fixture.broken", "Give the occurrence n = 1, then fail with a defect.",
			).Audience(everywhere...).Subscribe(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Subscription[*Fixture], emit func(acidcat.Emitted[tickPayload]) error) error {
				if err := emit(acidcat.Emit(tickPayload{N: 1})); err != nil {
					return err
				}
				return acidcat.NewDefect("secret internal detail")
			}),
		)).
		Event(wrapEvent(provider,
			acidcat.NewEvent[*Fixture, guardInput, acidcat.NoPayload](
				"fixture.guarded", "Refuse to start with the requested call failure kind: unauthenticated, forbidden or rate-limited.",
			).Audience(everywhere...).TrySubscribe(func(_ context.Context, in guardInput, _ *acidcat.Subscription[*Fixture]) (func(context.Context, func(acidcat.Emitted[acidcat.NoPayload]) error) error, error) {
				kind := acidcat.Kind(in.Kind)
				cf := acidcat.NewCallFailure(kind, fmt.Sprintf("Guard rejected event with %s.", kind))
				if in.RetryAfterSeconds != nil {
					cf.WithRetryAfterSeconds(*in.RetryAfterSeconds)
				}
				return nil, cf
			}),
		)).
		Event(wrapEvent(provider,
			acidcat.NewEvent[*Fixture, map[string]any, map[string]any](
				"fixture.echoes", "Give one occurrence whose data is the input, then end.",
			).Audience("cli").
				InputSchema(map[string]any{"type": "object"}).
				PayloadSchema(map[string]any{"type": "object"}).
				Subscribe(func(_ context.Context, in map[string]any, _ *acidcat.Subscription[*Fixture], emit func(acidcat.Emitted[map[string]any]) error) error {
					return emit(acidcat.Emit(in))
				}),
		)).
		Event(wrapEvent(provider,
			acidcat.NewEvent[*Fixture, acidcat.NoInput, acidcat.NoPayload](
				"fixture.secret", "Only the app target can follow this event. It never gives an occurrence.",
			).Audience("app").Subscribe(func(ctx context.Context, _ acidcat.NoInput, _ *acidcat.Subscription[*Fixture], _ func(acidcat.Emitted[acidcat.NoPayload]) error) error {
				<-ctx.Done()
				return nil
			}),
		))

	built, err := app.Build()
	if err != nil {
		panic(fmt.Sprintf("the fixture does not conform: %v", err))
	}
	return built
}

func buildContextFixture() *acidcat.Application[*requestContext] {
	built, err := acidcat.NewApp[*requestContext]().
		Title("AcidCat per-request context fixture").
		Scopes("context:read", "unused").Scope("context:read", func(*requestContext) *acidcat.CallFailure { return nil }).
		Target("mcp", "mcp").
		Target("api", "http", "capnp").
		Capability(
			acidcat.NewCapability[*requestContext, acidcat.NoInput, contextOutput, acidcat.NoFailure](
				"fixture.context", "Return the caller, target, and per-request context counts.",
			).Audience("mcp", "api").Access(map[string]any{"all": []any{"public", "context:read"}}).ReadOnly().
				Run(func(_ context.Context, _ acidcat.NoInput, call *acidcat.Call[*requestContext, acidcat.NoFailure]) (contextOutput, error) {
					ctx := call.Context()
					return contextOutput{
						Caller:   ctx.caller,
						Target:   call.Target(),
						Acquired: ctx.counts.acquired.Load(),
						Released: ctx.counts.released.Load(),
					}, nil
				}),
		).
		Event(
			acidcat.NewEvent[*requestContext, acidcat.NoInput, contextPayload](
				"fixture.context.stream", "Give one occurrence with the caller and the target of the subscription, then end.",
			).Audience("mcp", "api").Access("public").Subscribe(func(_ context.Context, _ acidcat.NoInput, sub *acidcat.Subscription[*requestContext], emit func(acidcat.Emitted[contextPayload]) error) error {
				return emit(acidcat.Emit(contextPayload{
					Caller: sub.Context().caller,
					Target: sub.Target(),
				}))
			}),
		).
		Build()
	if err != nil {
		panic(fmt.Sprintf("the context fixture does not conform: %v", err))
	}
	return built
}

type serveInput struct {
	Marker string `json:"marker"`
	Stuck  bool   `json:"stuck,omitempty"`
}

type closedOutput struct {
	Closed bool `json:"closed"`
}

func buildServingUntilCancelled() *acidcat.Application[struct{}] {
	built, err := acidcat.NewApp[struct{}]().
		Target("cli", "cli").
		Capability(
			acidcat.NewCapability[struct{}, serveInput, closedOutput, acidcat.NoFailure](
				"fixture.serve",
				"Write a file at the marker path, and serve until the call is cancelled. Then write a file at the marker path with .closed after it, and return closed. With stuck, never end.",
			).Audience("cli").FinishAfterCancel().Run(func(ctx context.Context, in serveInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (closedOutput, error) {
				_ = os.WriteFile(in.Marker, nil, 0o600)
				<-ctx.Done()
				if in.Stuck {
					select {}
				}
				_ = os.WriteFile(in.Marker+".closed", nil, 0o600)
				return closedOutput{Closed: true}, nil
			}),
		).Build()
	if err != nil {
		panic(fmt.Sprintf("the serving fixture does not conform: %v", err))
	}
	return built
}

func signingKey(kid string) map[string]any {
	seed := make([]byte, 32)
	if _, err := rand.Read(seed); err != nil {
		panic(err)
	}
	return map[string]any{
		"kty": "OKP",
		"crv": "Ed25519",
		"kid": kid,
		"d":   base64.RawURLEncoding.EncodeToString(seed),
	}
}

func requestContextFactory() remote.RequestContextFunc[*requestContext] {
	counts := &contextCounts{}
	return func(r *http.Request) (*requestContext, *remote.Refusal) {
		if r.Header.Get("Authorization") != "Bearer conform-token" {
			return nil, remote.NewRefusal(http.StatusUnauthorized, "Give a valid token.").Header("WWW-Authenticate", "Bearer")
		}
		counts.acquired.Add(1)
		return &requestContext{caller: "conform-caller", counts: counts}, nil
	}
}

func pollOptions() mcp.PollOptions {
	opts := mcp.DefaultPollOptions()
	opts.BufferLimit = pollBuffer
	return opts
}

func capnpBindings() *capnpapi.Bindings {
	i := slices.Index(os.Args, "--bindings")
	if i < 0 {
		return nil
	}
	data, err := os.ReadFile(os.Args[i+1])
	if err != nil {
		panic(err)
	}
	bindings, err := capnpapi.ParseBindings(data, "api")
	if err != nil {
		panic(err)
	}
	return bindings
}

func main() {
	args := os.Args[1:]
	if len(args) == 0 {
		usageExit()
	}
	app := buildFixture(nil)
	appCtx := newFixture(false)

	switch args[0] {
	case "catalog":
		_, _ = io.WriteString(os.Stdout, app.RenderCatalog())

	case "serve":
		var allowedOrigins []string
		var webhooks *mcp.WebhookOptions
		var capnpLimits capnpapi.Limits
		for i := 1; i < len(args); i++ {
			if args[i] == "--allowed-origin" && i+1 < len(args) {
				allowedOrigins = append(allowedOrigins, args[i+1])
				i++
			} else if args[i] == "--capnp-max-bytes" && i+1 < len(args) {
				if n, err := strconv.Atoi(args[i+1]); err == nil && n > 0 {
					capnpLimits.MaxMessageBytes = n
				}
				i++
			} else if args[i] == "--capnp-traversal-words" && i+1 < len(args) {
				if n, err := strconv.Atoi(args[i+1]); err == nil && n > 0 {
					capnpLimits.TraversalLimitWords = n
				}
				i++
			} else if args[i] == "--webhook-ca" && i+1 < len(args) {
				pemBytes, err := os.ReadFile(args[i+1])
				if err != nil {
					panic(err)
				}
				wh := mcp.DefaultWebhookOptions()
				wh.AllowPrivateNetworks = true
				wh.TrustedCertificates = []string{string(pemBytes)}
				wh.RetryDelay = func(uint32) time.Duration { return 50 * time.Millisecond }
				wh.MinTTL = webhookMinTTLMs * time.Millisecond
				wh.MaxSubscriptions = webhookMaxSubscriptions
				wh.SigningKeys = []map[string]any{signingKey("fixture-1"), signingKey("fixture-2")}
				wh.EgressIPRanges = []string{"203.0.113.0/24", "2001:db8::/32"}
				webhooks = &wh
				i++
			}
		}

		httpOpts := httpapi.DefaultOptions()
		httpOpts.AllowedOrigins = allowedOrigins
		httpOpts.Base = "/api"
		httpOpts.Attachments = &httpapi.AttachmentsOptions{
			Store:        acidcat.NewMemoryAttachmentStore(),
			MaximumBytes: 1_048_576,
		}
		httpOpts.CapnpBindings = capnpBindings()
		httpOpts.CapnpLimits = capnpLimits
		apiSurf := httpapi.NewSurface(app, appCtx, httpOpts)

		cliOpts := httpapi.DefaultOptions()
		cliOpts.Target = "cli"
		cliOpts.Base = "/cli"
		cliOpts.Attachments = &httpapi.AttachmentsOptions{
			Store: acidcat.NewMemoryAttachmentStore(),
		}
		cliSurf := httpapi.NewSurface(app, appCtx, cliOpts)

		mcpOpts := mcp.NewOptions("fixture", "0.0.0")
		mcpOpts.AllowedOrigins = allowedOrigins
		mcpOpts.Poll = pollOptions()
		mcpOpts.Principal = func(h http.Header) (string, bool) {
			auth := h.Get("Authorization")
			if token, ok := strings.CutPrefix(auth, "Bearer "); ok && token != "" {
				return token, true
			}
			return "", false
		}
		mcpOpts.Webhooks = webhooks
		mcpOpts.Attachments = &mcp.AttachmentsOptions{Store: acidcat.NewMemoryAttachmentStore()}
		mcpSurf := mcp.NewSurface(app, appCtx, mcpOpts)

		leaseOpts := mcp.NewOptions("fixture", "0.0.0")
		leaseOpts.Poll = mcp.DefaultPollOptions()
		leaseOpts.Poll.Lease = pollLeaseMs * time.Millisecond
		mcpLeaseSurf := mcp.NewSurface(app, newFixture(false), leaseOpts)

		textOnlyOpts := mcp.NewOptions("fixture", "0.0.0")
		textOnlyOpts.TextOnly = true
		mcpTextOnlySurf := mcp.NewSurface(app, appCtx, textOnlyOpts)

		contextApp := buildContextFixture()
		contextAPIOpts := httpapi.DefaultOptions()
		contextAPIOpts.Base = "/context-api"
		contextAPIOpts.AllowedOrigins = allowedOrigins
		contextAPIOpts.CORS.Credentials = true
		contextAPISurf := httpapi.WithRequestContext(contextApp, requestContextFactory(), contextAPIOpts)

		oauthOpts := mcp.NewOptions("fixture", "0.0.0")
		oauthOpts.OAuth = &mcp.OAuth{Resource: "https://mcp.example.org/oauth-mcp", AuthorizationServers: []string{"https://auth.example.org"}}
		oauthSurf := mcp.WithRequestContext(contextApp, requestContextFactory(), oauthOpts)
		contextMCPOpts := mcp.NewOptions("fixture", "0.0.0")
		contextMCPOpts.AllowedOrigins = allowedOrigins
		contextMCPOpts.CORS = remote.CORS{Credentials: true, ExposeHeaders: []string{"WWW-Authenticate", "X-Request-Id"}}
		contextMCPSurf := mcp.WithRequestContext(contextApp, requestContextFactory(), contextMCPOpts)

		routes := []remote.Route{
			{Prefix: "/api", Handler: apiSurf},
			{Prefix: "/cli", Handler: cliSurf},
			{Prefix: "/context-api", Handler: contextAPISurf},
			{Prefix: "/context-mcp", Handler: contextMCPSurf},
			{Prefix: "/oauth-mcp", Handler: oauthSurf},
			{Prefix: "/.well-known/oauth-protected-resource", Handler: oauthSurf},
			{Prefix: "/mcp", Handler: mcpSurf},
			{Prefix: "/mcp-lease", Handler: mcpLeaseSurf},
			{Prefix: "/mcp-text-only", Handler: mcpTextOnlySurf},
		}
		served, err := remote.Serve("127.0.0.1:0", routes)
		if err != nil {
			panic(err)
		}
		fmt.Println(served.URL())
		select {}

	case "serve-capnp":
		unixPath := ""
		wsMode := false
		compressed := slices.Contains(os.Args, "--zstd")
		streaming := slices.Contains(os.Args, "--zstd-stream")
		packed := false
		bufferLimit, batchLimit := 0, 0
		for i := 2; i < len(os.Args); i++ {
			if os.Args[i] == "--unix" && i+1 < len(os.Args) {
				unixPath = os.Args[i+1]
				i++
			} else if (os.Args[i] == "--buffer-limit" || os.Args[i] == "--batch-limit") && i+1 < len(os.Args) {
				n, err := strconv.Atoi(os.Args[i+1])
				if err != nil {
					panic(err)
				}
				if os.Args[i] == "--batch-limit" {
					batchLimit = n
				} else {
					bufferLimit = n
				}
				i++
			} else if os.Args[i] == "--ws" {
				wsMode = true
			} else if os.Args[i] == "--packed" {
				packed = true
			}
		}
		mode := capnpapi.ModeGate
		bindings := capnpBindings()
		if unixPath != "" || wsMode || slices.Contains(os.Args, "--direct") {
			mode = capnpapi.ModeDirect
		}
		capnpSrv := capnpapi.NewServer(app, capnpapi.ServerOptions[*Fixture]{
			Bindings:    bindings,
			Target:      "api",
			Mode:        mode,
			Context:     appCtx,
			BufferLimit: bufferLimit, BatchLimit: batchLimit,
			Authenticate: func(_ context.Context, req capnpapi.AuthRequest) (*Fixture, *capnpapi.AuthRefusal, error) {
				if req.BearerToken != "conform-token" {
					return nil, &capnpapi.AuthRefusal{Status: http.StatusUnauthorized, Message: "Invalid token."}, nil
				}
				return appCtx, nil, nil
			},
			Attachments: &capnpapi.AttachmentsOptions{
				Store: acidcat.NewMemoryAttachmentStore(),
			},
		})
		capnpServed, err := capnpapi.Serve(capnpSrv, capnpapi.ServeOptions{
			Address:   "127.0.0.1:0",
			UnixPath:  unixPath,
			WebSocket: wsMode,
			Packed:    packed, Zstd: compressed, ZstdStream: streaming,
		})
		if err != nil {
			panic(err)
		}
		if unixPath != "" {
			fmt.Printf("unix://%s\n", unixPath)
		} else if wsMode {
			fmt.Println(capnpServed.URL)
		} else {
			fmt.Printf("capnp://%s\n", capnpServed.Address)
		}
		select {}

	case "http-capnp-probe":
		if len(os.Args) < 3 {
			panic("usage: fixture http-capnp-probe <url> --bindings <file>")
		}
		baseURL := os.Args[2]
		bindings := capnpBindings()
		if bindings == nil {
			panic("http-capnp-probe requires --bindings")
		}
		client, err := httpapi.NewClient(baseURL)
		if err != nil {
			panic(err)
		}
		client = client.CapnpBindings(bindings)
		ctx := context.Background()
		echo := client.Invoke(ctx, "fixture.echo", map[string]any{"text": "from-go-http"})
		if echo.Kind != acidcat.OutcomeValue || echo.Negative || echo.Value.(map[string]any)["text"] != "from-go-http" {
			panic(fmt.Sprintf("http-capnp echo failed: %+v", echo))
		}
		neg := client.Invoke(ctx, "fixture.check", map[string]any{"path": "bad"})
		if neg.Kind != acidcat.OutcomeValue || !neg.Negative {
			panic(fmt.Sprintf("http-capnp negative verdict failed: %+v", neg))
		}
		ref := client.Invoke(ctx, "fixture.refuse", map[string]any{})
		if ref.Kind != acidcat.OutcomeFailure || ref.Failure.(map[string]any)["_tag"] != "Refused" {
			panic(fmt.Sprintf("http-capnp failure failed: %+v", ref))
		}
		rl := client.Invoke(ctx, "fixture.guard", map[string]any{"kind": "rate-limited", "retryAfterSeconds": float64(60)})
		if rl.Kind != acidcat.OutcomeCallFailure || rl.CallFailure.Kind != acidcat.KindRateLimited || rl.CallFailure.RetryAfterSeconds == nil || *rl.CallFailure.RetryAfterSeconds != 60 {
			panic(fmt.Sprintf("http-capnp rate-limited failed: %+v", rl))
		}
		hidden := client.Invoke(ctx, "fixture.hidden", map[string]any{})
		if hidden.Kind != acidcat.OutcomeCallFailure || hidden.CallFailure.Kind != acidcat.KindUnknownCapability {
			panic(fmt.Sprintf("http-capnp hidden failed: %+v", hidden))
		}
		fmt.Println("OK")

	case "capnp-probe":
		if len(os.Args) < 3 {
			panic("usage: fixture capnp-probe <endpoint> [mode] [token]")
		}
		endpoint := os.Args[2]
		mode := capnpapi.ModeDirect
		token := ""
		if len(os.Args) >= 4 && os.Args[3] == "gate" {
			mode = capnpapi.ModeGate
		}
		if len(os.Args) >= 5 {
			token = os.Args[4]
		}
		compressed := slices.Contains(os.Args, "--zstd")
		streaming := slices.Contains(os.Args, "--zstd-stream")
		packed := false
		for i := 3; i < len(os.Args); i++ {
			if os.Args[i] == "--packed" {
				packed = true
			}
		}
		dialOpts := capnpapi.DialOptions{Bindings: capnpBindings(), Mode: mode, BearerToken: token, Packed: packed, Zstd: compressed, ZstdStream: streaming}
		if strings.HasPrefix(endpoint, "ws://") || strings.HasPrefix(endpoint, "wss://") {
			dialOpts.WebSocketURL = endpoint
		} else if strings.HasPrefix(endpoint, "unix://") {
			dialOpts.UnixPath = strings.TrimPrefix(endpoint, "unix://")
		} else {
			dialOpts.Address = strings.TrimPrefix(endpoint, "capnp://")
		}
		client, err := capnpapi.Dial(context.Background(), dialOpts)
		if err != nil {
			panic(fmt.Errorf("dial %s: %w", endpoint, err))
		}
		defer client.Close(context.Background())
		text := "from-go"
		if compressed || streaming {
			text = strings.Repeat(text, 650)
		}
		out := client.Invoke(context.Background(), "fixture.echo", map[string]any{"text": text})
		if out.Kind != acidcat.OutcomeValue || out.Value.(map[string]any)["text"] != text {
			panic(fmt.Sprintf("echo failed: %+v", out))
		}
		if mode == capnpapi.ModeGate && !packed && dialOpts.Address != "" {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			waitHeld := func(key string, present bool) {
				for {
					held := client.Invoke(ctx, "fixture.held", nil)
					if held.Kind != acidcat.OutcomeValue {
						panic(fmt.Sprintf("inspect held calls: %+v", held))
					}
					if slices.Contains(held.Value.(map[string]any)["keys"].([]any), any(key)) == present {
						break
					}
				}
			}
			if dialOpts.Bindings != nil {
				if status, err := client.Authenticate(ctx); err != nil || status.Refused {
					panic("typed Gate authentication failed")
				}
				for _, id := range []string{"fixture.hold", "fixture.finish"} {
					key := "go-into-" + id
					var result keyPayload
					callCtx, stop := context.WithCancel(ctx)
					done := make(chan acidcat.Outcome, 1)
					go func() { done <- client.InvokeInto(callCtx, id, keyPayload{Key: key}, &result) }()
					waitHeld(key, true)
					stop()
					select {
					case out := <-done:
						if id == "fixture.hold" {
							if out.CallFailure == nil || out.CallFailure.Kind != acidcat.KindCancelled {
								panic(fmt.Sprintf("expected cancelled: %+v", out))
							}
						} else if out.Kind != acidcat.OutcomeValue || result.Key != key {
							panic(fmt.Sprintf("lost final result: %+v", out))
						}
					case <-ctx.Done():
						panic(ctx.Err())
					}
					waitHeld(key, false)
				}
			}
			key := "go-client-finish"
			active, err := client.StartCall("fixture.finish", map[string]any{"key": key})
			if err != nil {
				panic(fmt.Errorf("start finish: %w", err))
			}
			waitHeld(key, true)
			if err := active.Cancel(ctx); err != nil {
				panic(fmt.Errorf("cancel finish: %w", err))
			}
			final := active.Wait(ctx)
			if final.Kind != acidcat.OutcomeValue {
				panic(fmt.Sprintf("expected clean final value: %+v", final))
			}
			if value, ok := final.Value.(map[string]any); !ok || value["key"] != key {
				panic(fmt.Sprintf("unexpected final value: %#v", final.Value))
			}
		}
		ticks := 3
		if streaming {
			ticks = 100
		}
		sub, cf := client.Subscribe(context.Background(), "fixture.ticks", map[string]any{"count": ticks}, acidcat.SubscribeOptions{})
		if cf != nil {
			panic(fmt.Sprintf("subscribe failed: %+v", cf))
		}
		count := 0
		for {
			_, ok := sub.Next(context.Background())
			if !ok {
				break
			}
			count++
		}
		if count != ticks {
			panic(fmt.Sprintf("expected %d ticks, got %d", ticks, count))
		}
		if dialOpts.Bindings != nil {
			fmt.Println("OK")
			return
		}
		payload := []byte("go-client-interop-attachment-payload")
		meta, cf := client.RegisterAttachment(context.Background(), "probe.txt", "text/plain", "", strings.NewReader(string(payload)))
		if cf != nil {
			panic(fmt.Sprintf("register attachment failed: %+v", cf))
		}
		att, cf := client.OpenAttachment(context.Background(), meta.Handle)
		if cf != nil {
			panic(fmt.Sprintf("open attachment failed: %+v", cf))
		}
		gotBytes, err := io.ReadAll(att.Body)
		_ = att.Body.Close()
		if err != nil || string(gotBytes) != string(payload) {
			panic(fmt.Sprintf("attachment mismatch: %q err=%v", string(gotBytes), err))
		}
		_ = client.ReleaseAttachment(context.Background(), meta.Handle)
		fmt.Println("OK")

	case "serve-stop":
		httpOpts := httpapi.DefaultOptions()
		httpOpts.Base = "/api"
		apiSurf := httpapi.NewSurface(app, appCtx, httpOpts)

		mcpOpts := mcp.NewOptions("fixture", "0.0.0")
		mcpOpts.Poll = pollOptions()
		mcpSurf := mcp.NewSurface(app, appCtx, mcpOpts)

		routes := []remote.Route{
			{Prefix: "/api", Handler: apiSurf},
			{Prefix: "/mcp", Handler: mcpSurf},
		}
		served, err := remote.Serve("127.0.0.1:0", routes)
		if err != nil {
			panic(err)
		}
		out, err := json.Marshal(map[string]string{
			"http": served.URL() + "/api",
			"mcp":  served.URL() + "/mcp",
		})
		if err != nil {
			panic(err)
		}
		fmt.Println(string(out))
		sigCh := make(chan os.Signal, 2)
		signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
		<-sigCh
		served.Close()

	case "mcp-stdio":
		opts := mcp.NewStdioOptions("fixture", "0.0.0")
		opts.Poll = pollOptions()
		opts.Attachments = &mcp.AttachmentsOptions{Store: acidcat.NewMemoryAttachmentStore()}
		if slices.Contains(args[1:], "--text-only") {
			opts.TextOnly = true
		}
		mcp.ServeStdio(app, appCtx, opts)

	case "language":
		runLanguageAdapter(app, appCtx)

	case "cli":
		code := cli.RunCLIProcess(app, appCtx, cli.NewCLIOptions("fixture", "0.0.0"), args[1:])
		os.Exit(code)

	case "cli-target":
		opts := cli.NewCLIOptions("fixture", "0.0.0")
		opts.Target = args[1]
		code := cli.RunCLIProcess(app, appCtx, opts, args[2:])
		os.Exit(code)

	case "cli-then-host", "host-then-cli", "cli-then-host-with-no-handler":
		mode := args[0]
		var sigCh chan os.Signal
		if mode == "host-then-cli" {
			sigCh = make(chan os.Signal, 4)
			signal.Notify(sigCh, os.Interrupt, syscall.SIGINT)
		}
		cli.RunCLIProcess(app, appCtx, cli.NewCLIOptions("fixture", "0.0.0"), args[1:])
		if mode == "cli-then-host-with-no-handler" {
			fmt.Fprintln(os.Stderr, "returned")
			_, _ = io.Copy(io.Discard, os.Stdin)
			fmt.Fprintln(os.Stderr, "still running")
			os.Exit(0)
		}
		if sigCh == nil {
			sigCh = make(chan os.Signal, 4)
			signal.Notify(sigCh, os.Interrupt, syscall.SIGINT)
		}
		fmt.Fprintln(os.Stderr, "returned")
		<-sigCh
		fmt.Fprintln(os.Stderr, "interrupt 1")
		<-sigCh
		fmt.Fprintln(os.Stderr, "interrupt 2")
		_, _ = io.Copy(io.Discard, os.Stdin)
		fmt.Fprintln(os.Stderr, "still running")
		os.Exit(0)

	case "cli-forwarded":
		if len(args) < 2 {
			panic("missing server URL")
		}
		client, err := httpapi.NewClient(args[1])
		if err != nil {
			panic(err)
		}
		if auth := os.Getenv("FIXTURE_AUTHORIZATION"); auth != "" {
			client, err = client.Header("Authorization", auth)
			if err != nil {
				panic(err)
			}
		}
		forwarded := buildFixture(client)
		code := cli.RunCLIProcess(forwarded, appCtx, cli.NewCLIOptions("fixture", "0.0.0"), args[2:])
		os.Exit(code)

	case "cli-blocking":
		opts := cli.NewCLIOptions("fixture", "0.0.0")
		if msText := os.Getenv("FIXTURE_INTERRUPT_GRACE_MS"); msText != "" {
			ms, err := strconv.Atoi(msText)
			if err != nil {
				panic(err)
			}
			opts = opts.WithInterruptGrace(time.Duration(ms) * time.Millisecond)
		}
		code := cli.RunCLIProcess(app, newFixture(true), opts, args[1:])
		os.Exit(code)

	case "cli-finishing":
		msText := os.Getenv("FIXTURE_INTERRUPT_GRACE_MS")
		ms, err := strconv.Atoi(msText)
		if err != nil {
			panic(errors.New("FIXTURE_INTERRUPT_GRACE_MS must be an integer"))
		}
		code := cli.RunCLIProcess(
			buildServingUntilCancelled(),
			struct{}{},
			cli.NewCLIOptions("fixture", "0.0.0").WithInterruptGrace(time.Duration(ms)*time.Millisecond),
			args[1:],
		)
		os.Exit(code)

	default:
		usageExit()
	}
}

func usageExit() {
	fmt.Fprintln(os.Stderr, "Usage: fixture <catalog|serve|mcp-stdio|language|cli|cli-blocking|cli-finishing|cli-then-host|host-then-cli|cli-then-host-with-no-handler|cli-forwarded> [args]")
	os.Exit(2)
}

type subCmd struct {
	req    string
	cancel bool
}

type nextRes struct {
	occ acidcat.Occurrence
	ok  bool
	err error
}

func runLanguageAdapter(app *acidcat.Application[*Fixture], appCtx *Fixture) {
	var writeMu sync.Mutex
	enc := json.NewEncoder(os.Stdout)
	write := func(msg map[string]any) {
		writeMu.Lock()
		defer writeMu.Unlock()
		_ = enc.Encode(msg)
	}

	sessions := map[string]*acidcat.Session[*Fixture]{}
	var callsMu sync.Mutex
	calls := map[string]context.CancelFunc{}
	subscriptions := map[string]chan subCmd{}
	watches := map[string]func(){}
	nextSession := 0

	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var msg map[string]any
		if err := json.Unmarshal([]byte(line), &msg); err != nil {
			continue
		}
		idNum, ok := msg["id"].(float64)
		if !ok {
			continue
		}
		id := int64(idNum)
		op, _ := msg["op"].(string)

		switch op {
		case "hello":
			write(map[string]any{"id": id, "language": "go"})

		case "open":
			target, _ := msg["target"].(string)
			var opts []acidcat.SessionOption
			if bl, ok := msg["bufferLimit"].(float64); ok {
				opts = append(opts, acidcat.WithBufferLimit(int(bl)))
			}
			session := acidcat.OpenSession(app, target, appCtx, opts...)
			nextSession++
			sid := fmt.Sprintf("s%d", nextSession)
			sessions[sid] = session
			go func(s *acidcat.Session[*Fixture], sessionID string) {
				<-s.Closing()
				write(map[string]any{"event": "session_closing", "session": sessionID})
			}(session, sid)
			caps := session.CapabilityIDs()
			if caps == nil {
				caps = []string{}
			}
			evs := session.EventIDs()
			if evs == nil {
				evs = []string{}
			}
			isClosing := false
			select {
			case <-session.Closing():
				isClosing = true
			default:
			}
			write(map[string]any{
				"id":           id,
				"session":      sid,
				"catalog":      session.Catalog(),
				"capabilities": caps,
				"events":       evs,
				"closing":      isClosing,
			})

		case "close":
			sid, _ := msg["session"].(string)
			session := sessions[sid]
			if session != nil {
				session.Close()
			}
			isClosing := true
			if session != nil {
				select {
				case <-session.Closing():
					isClosing = true
				default:
					isClosing = false
				}
			}
			write(map[string]any{"id": id, "closing": isClosing})

		case "call":
			sid, _ := msg["session"].(string)
			capability, _ := msg["capability"].(string)
			work, _ := msg["work"].(string)
			input := msg["input"]
			preCancelled, _ := msg["preCancelled"].(bool)
			ctx, cancel := context.WithCancel(context.Background())
			if preCancelled {
				cancel()
			}
			callsMu.Lock()
			calls[work] = cancel
			callsMu.Unlock()
			session := sessions[sid]
			write(map[string]any{"id": id, "started": true})
			go func() {
				defer func() {
					cancel()
					callsMu.Lock()
					delete(calls, work)
					callsMu.Unlock()
				}()
				var outcome map[string]any
				if session == nil {
					outcome = map[string]any{"kind": "cancelled", "message": "Unknown session."}
				} else {
					outcome = session.Invoke(ctx, capability, input).ToJSON()
				}
				write(map[string]any{"event": "call_end", "work": work, "outcome": outcome})
			}()

		case "cancel":
			work, _ := msg["work"].(string)
			callsMu.Lock()
			cancelCall := calls[work]
			callsMu.Unlock()
			if cancelCall != nil {
				cancelCall()
			} else if ch := subscriptions[work]; ch != nil {
				select {
				case ch <- subCmd{cancel: true}:
				default:
				}
			}
			write(map[string]any{"id": id, "ok": true})

		case "availability":
			sid, _ := msg["session"].(string)
			capability, _ := msg["capability"].(string)
			session := sessions[sid]
			var avail any
			if session != nil {
				if a, ok := session.Availability(capability); ok {
					avail = a.Members()
				}
			}
			write(map[string]any{"id": id, "availability": avail})

		case "watch_availability":
			sid, _ := msg["session"].(string)
			watchID, _ := msg["watch"].(string)
			capability, _ := msg["capability"].(string)
			session := sessions[sid]
			stopCh := make(chan struct{})
			var stopOnce sync.Once
			watches[watchID] = func() { stopOnce.Do(func() { close(stopCh) }) }
			write(map[string]any{"id": id, "ok": true})
			if session != nil {
				changes := session.AvailabilityChanges()
				go func() {
					for {
						select {
						case <-stopCh:
							return
						case _, ok := <-changes:
							if !ok {
								write(map[string]any{"event": "watch_end", "watch": watchID})
								return
							}
							ev := map[string]any{"event": "availability_changed", "watch": watchID}
							if capability != "" {
								if a, ok := session.Availability(capability); ok {
									ev["availability"] = a.Members()
								}
							}
							write(ev)
						}
					}
				}()
			}

		case "state":
			sid, _ := msg["session"].(string)
			capability, _ := msg["capability"].(string)
			session := sessions[sid]
			var sw *acidcat.StateWatch
			if session != nil {
				sw = session.State(capability)
			}
			if sw == nil {
				write(map[string]any{"id": id, "hasState": false})
			} else {
				write(map[string]any{"id": id, "hasState": true, "snapshot": sw.Snapshot()})
			}

		case "watch_state":
			sid, _ := msg["session"].(string)
			capability, _ := msg["capability"].(string)
			watchID, _ := msg["watch"].(string)
			session := sessions[sid]
			var sw *acidcat.StateWatch
			if session != nil {
				sw = session.State(capability)
			}
			watchCtx, watchCancel := context.WithCancel(context.Background())
			watches[watchID] = watchCancel
			write(map[string]any{"id": id, "ok": true})
			if sw != nil {
				go func() {
					for sw.Changed(watchCtx) {
						write(map[string]any{"event": "state_changed", "watch": watchID, "snapshot": sw.Snapshot()})
					}
					if watchCtx.Err() == nil {
						write(map[string]any{"event": "watch_end", "watch": watchID})
					}
				}()
			}

		case "unwatch":
			watchID, _ := msg["watch"].(string)
			if stop, ok := watches[watchID]; ok {
				stop()
				delete(watches, watchID)
			}
			write(map[string]any{"id": id, "ok": true})

		case "subscribe":
			sid, _ := msg["session"].(string)
			event, _ := msg["event"].(string)
			work, _ := msg["work"].(string)
			input := msg["input"]
			cursor, _ := msg["cursor"].(string)
			preCancelled, _ := msg["preCancelled"].(bool)
			var subOpts acidcat.SubscribeOptions
			subOpts.Cursor = cursor
			if ma, ok := msg["maxAgeMs"].(float64); ok {
				subOpts.MaxAgeMs = &ma
			}
			session := sessions[sid]
			if session == nil {
				write(map[string]any{
					"id":      id,
					"started": false,
					"failure": map[string]any{"kind": "cancelled", "message": "Unknown session."},
				})
				continue
			}
			ctx, cancel := context.WithCancel(context.Background())
			if preCancelled {
				cancel()
			}
			occ, cf := session.Subscribe(ctx, event, input, subOpts)
			cancel()
			if cf != nil {
				write(map[string]any{
					"id":      id,
					"started": false,
					"failure": cf.ToJSON(),
				})
				continue
			}
			cmdCh := make(chan subCmd, 16)
			subscriptions[work] = cmdCh
			write(map[string]any{"id": id, "started": true})
			go func(occurrences *acidcat.Occurrences, workID string, cmds chan subCmd) {
				for cmd := range cmds {
					if cmd.cancel {
						occurrences.Cancel()
						return
					}
					nextCtx, nextCancel := context.WithCancel(context.Background())
					resCh := make(chan nextRes, 1)
					go func() {
						item, ok, err := occurrences.Next(nextCtx)
						resCh <- nextRes{occ: item, ok: ok, err: err}
					}()
					select {
					case res := <-resCh:
						nextCancel()
						if res.err != nil {
							var callFail *acidcat.CallFailure
							var failure map[string]any
							if errors.As(res.err, &callFail) {
								failure = callFail.ToJSON()
							} else {
								failure = map[string]any{"kind": "internal", "message": res.err.Error()}
							}
							write(map[string]any{
								"event":   "next_result",
								"work":    workID,
								"req":     cmd.req,
								"status":  "error",
								"failure": failure,
							})
						} else if res.ok {
							write(map[string]any{
								"event":      "next_result",
								"work":       workID,
								"req":        cmd.req,
								"status":     "value",
								"occurrence": res.occ.ToJSON(),
							})
						} else {
							write(map[string]any{
								"event":  "next_result",
								"work":   workID,
								"req":    cmd.req,
								"status": "done",
							})
						}
					case nextCmd, ok := <-cmds:
						nextCancel()
						if !ok || nextCmd.cancel {
							occurrences.Cancel()
							<-resCh
							write(map[string]any{
								"event":  "next_result",
								"work":   workID,
								"req":    cmd.req,
								"status": "abandoned",
							})
							return
						}
						<-resCh
					}
				}
			}(occ, work, cmdCh)

		case "next":
			work, _ := msg["work"].(string)
			req, _ := msg["req"].(string)
			write(map[string]any{"id": id, "pending": true})
			if ch := subscriptions[work]; ch != nil {
				ch <- subCmd{req: req}
			} else {
				write(map[string]any{"event": "next_result", "work": work, "req": req, "status": "done"})
			}
		}
	}

	for _, stop := range watches {
		stop()
	}
	for _, session := range sessions {
		session.Close()
	}
}
