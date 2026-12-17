package capnpapi

import (
	"strings"
	"testing"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	capnp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp"
)

func TestFlatBatchBudget(t *testing.T) {
	payload := layout{Words: 1, Pointers: 1, keys: map[string]struct{}{"name": {}, "index": {}}, Fields: []field{
		{Type: "Text", Key: "name"}, {Type: "Int64", Key: "index"},
	}}
	m := boundMethod{Bindings: &Bindings{types: map[string]layout{"Update": payload}}, data: field{Type: "Update", Offset: 3}}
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
