package capnpapi

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	capnp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp"
)

func batchMethod(t *testing.T, payload layout) *boundMethod {
	t.Helper()
	m := &boundMethod{Bindings: &Bindings{types: map[string]layout{"Payload": payload}}, Kind: "batch", ID: "updated", ifaceID: 42}
	presence := capnp.BitOffset(1)
	if err := m.bindOccurrence(layout{Words: 2, Pointers: 4, Fields: []field{
		{Name: "eventId"}, {Name: "timestamp", Offset: 1}, {Name: "data", Type: "Payload", Offset: 2},
		{Name: "cursor", Offset: 3}, {Name: "truncated"}, {Name: "timestampMs", Offset: 1, Presence: &presence},
		{Name: "cursorIsEventId", Offset: 2},
	}}); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestFlatBatchBudget(t *testing.T) {
	payload := layout{Words: 1, Pointers: 1, keys: map[string]struct{}{"name": {}, "index": {}}, Fields: []field{
		{Type: "Text", Key: "name"}, {Type: "Int64", Key: "index"},
	}}
	m := batchMethod(t, payload)
	for _, size := range []int{0, 1, 7, 8, 9, 1024, 8192} {
		occ := acidcat.Occurrence{
			EventID: "id", Name: "updated", Timestamp: "2026-01-01T00:00:00.000Z", Cursor: "next",
			Data: map[string]any{"name": strings.Repeat("x", size), "index": 1},
		}
		type update struct {
			Name  string `json:"name"`
			Index int    `json:"index"`
		}
		typed := occ
		typed.Data = update{strings.Repeat("x", size), 1}
		items := []acidcat.Occurrence{occ, typed}
		msg, seg := capnp.NewSingleSegmentMessage(nil)
		if _, err := m.occurrenceList(seg, items); err != nil {
			t.Fatal(err)
		}
		n, err := msg.TotalSize()
		msg.Release()
		if err != nil {
			t.Fatal(err)
		}
		budget := n + envelopeBytes
		if !m.flatBatchFits(items, budget) || m.flatBatchFits(items, budget-1) {
			t.Fatalf("payload length %d, actual budget %d", size, budget)
		}
	}
	payload.Fields[0].Type = "List(Text)"
	if m.flatBatchFits([]acidcat.Occurrence{{Data: map[string]any{}}}, eventWindow) {
		t.Fatal("a nested list needs an exact size check")
	}
}

func TestTypedTimestamps(t *testing.T) {
	raw, err := os.ReadFile("../../../test-support/capnp-timestamps.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases struct {
		Milliseconds map[string]int64
		Text         []string
		Invalid      []int64
	}
	if err = json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	block := listText{size: 24 * len(cases.Milliseconds)}
	for text, ms := range cases.Milliseconds {
		if n, ok := timestampMs(text); !ok || n != ms {
			t.Errorf("encoded %q as %d (%t)", text, n, ok)
		}
		if got, err := block.timestamp(ms); err != nil || got != text {
			t.Errorf("decoded %d as %q (%v)", ms, got, err)
		}
	}
	for _, text := range cases.Text {
		if _, ok := timestampMs(text); ok {
			t.Errorf("expected text for %q", text)
		}
	}
	for _, ms := range cases.Invalid {
		if _, err := block.timestamp(ms); err == nil {
			t.Errorf("accepted %d", ms)
		}
	}
}
