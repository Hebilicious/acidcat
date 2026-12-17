package capnpapi

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"math"
	"reflect"
	"strings"
	"testing"
	"unsafe"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	capnp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp"
)

func TestListTextOwnsDecodedStrings(t *testing.T) {
	block := listText{size: 8, recent: new([32]string)}
	want := []string{"hub", "港", "", "12345678", "long shipment name", "x", "last", "hub", "hub", "hxb", "hub"}
	var got []string
	for _, s := range want {
		src := []byte(s)
		got = append(got, block.copy(src))
		clear(src)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("decoded strings changed after buffer reuse: %q", got)
	}
}

func TestRecordTextEncoding(t *testing.T) {
	type item struct {
		Label string  `json:"label"`
		Index int64   `json:"index"`
		Extra *string `json:"extra,omitempty"`
	}
	type parcel struct {
		Items []item `json:"items"`
		Name  string `json:"name"`
	}
	b := Bindings{types: map[string]layout{
		"Parcel": {Pointers: 2, Fields: []field{{Key: "items", Type: "List(Item)"}, {Key: "name", Type: "Text", Offset: 1}}},
		"Item":   {Words: 1, Pointers: 2, Fields: []field{{Key: "extra", Type: "Text", Offset: 1, Optional: true}, {Key: "index", Type: "Int64"}, {Key: "label", Type: "Text"}}},
	}}
	codec := b.codec("Parcel", reflect.TypeFor[parcel]())
	empty := ""
	extra := "港"
	value := parcel{Items: []item{{"", 1, &empty}, {"1234567", 2, nil}, {"12345678", 3, &extra}, {strings.Repeat("a", 32769), 4, nil}}, Name: "final"}
	encode := func(arena capnp.Arena) []byte {
		msg, seg, err := capnp.NewMessage(arena)
		if err != nil {
			t.Fatal(err)
		}
		defer msg.Release()
		root, err := capnp.NewRootStruct(seg, capnp.ObjectSize{PointerCount: 1})
		if err != nil {
			t.Fatal(err)
		}
		if err := codec.writePointer(root, 0, reflect.ValueOf(value)); err != nil {
			t.Fatal(err)
		}
		data, err := msg.Marshal()
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	want := encode(capnp.MultiSegment([][]byte{make([]byte, 0, 65536)}))
	for _, buf := range [][]byte{nil, bytes.Repeat([]byte{0xff}, 65536)[:0]} {
		if got := encode(capnp.SingleSegment(buf)); !bytes.Equal(got, want) {
			t.Fatalf("record text differs from SetNewText with initial capacity %d", cap(buf))
		}
	}
}

func TestRecordDirectCodecRoundTripAndBounds(t *testing.T) {
	type child struct {
		Name string  `json:"name"`
		X    float64 `json:"x"`
	}
	type item struct {
		Child  child    `json:"child"`
		Kind   string   `json:"kind"`
		Count  int      `json:"count"`
		Active bool     `json:"active"`
		OptI64 *int64   `json:"optI64,omitempty"`
		OptInt *int     `json:"optInt,omitempty"`
		OptF64 *float64 `json:"optF64,omitempty"`
		OptB   *bool    `json:"optB,omitempty"`
		OptStr *string  `json:"optStr,omitempty"`
		OptEn  *string  `json:"optEn,omitempty"`
	}
	type box struct {
		Items []item `json:"items"`
	}
	bit := func(b capnp.BitOffset) *capnp.BitOffset { return &b }
	b := Bindings{
		enums: map[string][]string{"Kind": {"air", "rail"}},
		types: map[string]layout{
			"Child": {Words: 1, Pointers: 1, Fields: []field{
				{Key: "name", Type: "Text", Offset: 0},
				{Key: "x", Type: "Float64", Offset: 0},
			}},
			"Item": {Words: 5, Pointers: 2, Fields: []field{
				{Key: "child", Type: "Child", Offset: 0},
				{Key: "kind", Type: "Kind", Offset: 0},
				{Key: "count", Type: "Int64", Offset: 1},
				{Key: "active", Type: "Bool", Offset: 16},
				{Key: "optI64", Type: "Int64", Offset: 2, Optional: true, Presence: bit(17)},
				{Key: "optInt", Type: "Int64", Offset: 3, Optional: true, Presence: bit(18)},
				{Key: "optF64", Type: "Float64", Offset: 4, Optional: true, Presence: bit(19)},
				{Key: "optB", Type: "Bool", Offset: 20, Optional: true, Presence: bit(21)},
				{Key: "optStr", Type: "Text", Offset: 1, Optional: true},
				{Key: "optEn", Type: "Kind", Offset: 2, Optional: true, Presence: bit(22)},
			}},
			"Box": {Pointers: 1, Fields: []field{{Key: "items", Type: "List(Item)", Offset: 0}}},
		},
	}
	codec := b.codec("Box", reflect.TypeFor[box]())
	if codec == nil {
		t.Fatal("failed to compile codec")
	}
	i64 := int64(1<<54 + 7)
	iv := 42
	f64 := 3.5
	bv := true
	sv := "港-ok"
	ev := "rail"
	src := box{Items: []item{
		{Child: child{Name: "north", X: 1.25}, Kind: "air", Count: 1, Active: true, OptI64: &i64, OptInt: &iv, OptF64: &f64, OptB: &bv, OptStr: &sv, OptEn: &ev},
		{Child: child{Name: "", X: -2.5}, Kind: "rail", Count: 0, Active: false},
	}}

	encodeWith := func(arena capnp.Arena) []byte {
		msg, seg, err := capnp.NewMessage(arena)
		if err != nil {
			t.Fatal(err)
		}
		defer msg.Release()
		root, err := capnp.NewRootStruct(seg, capnp.ObjectSize{PointerCount: 1})
		if err != nil {
			t.Fatal(err)
		}
		if err := codec.writePointer(root, 0, reflect.ValueOf(src)); err != nil {
			t.Fatal(err)
		}
		out, err := msg.Marshal()
		if err != nil {
			t.Fatal(err)
		}
		return out
	}

	multi := encodeWith(capnp.MultiSegment([][]byte{make([]byte, 0, 4096)}))
	single := encodeWith(capnp.SingleSegment(bytes.Repeat([]byte{0xff}, 4096)[:0]))
	if !bytes.Equal(single, multi) {
		t.Fatal("single-segment direct encoding differed from multi-segment")
	}

	msg, err := capnp.Unmarshal(single)
	if err != nil {
		t.Fatal(err)
	}
	seg, err := msg.Segment(0)
	if err != nil {
		t.Fatal(err)
	}
	buf := seg.Data()
	limit := int64(64 << 20)
	rOff, rDW, _, fb, err := rawReadStructPtr(buf, 0, 64, &limit)
	if err != nil || fb || rOff < 0 {
		t.Fatalf("root decode failed: off=%d fb=%v err=%v", rOff, fb, err)
	}
	bOff, bDW, bPC, fb, err := rawReadStructPtr(buf, rOff+rDW*8, 63, &limit)
	if err != nil || fb || bOff < 0 {
		t.Fatalf("box decode failed: off=%d fb=%v err=%v", bOff, fb, err)
	}
	var got box
	fb, err = codec.readDirect(buf, bOff, bDW, bPC, 62, &limit, unsafe.Pointer(&got), nil, nil)
	if err != nil || fb {
		t.Fatalf("readDirect failed: fb=%v err=%v", fb, err)
	}
	if !reflect.DeepEqual(got, src) {
		t.Fatalf("readDirect mismatch:\ngot:  %+v\nwant: %+v", got, src)
	}

	lowLimit := int64(16)
	var lowGot box
	if _, err := codec.readDirect(buf, bOff, bDW, bPC, 62, &lowLimit, unsafe.Pointer(&lowGot), nil, nil); err == nil {
		t.Fatal("expected traversal limit error")
	}
	var shallowGot box
	if _, err := codec.readDirect(buf, bOff, bDW, bPC, 1, &limit, unsafe.Pointer(&shallowGot), nil, nil); err == nil {
		t.Fatal("expected depth limit error")
	}

	badFar := append([]byte(nil), buf...)
	binary.LittleEndian.PutUint64(badFar[bOff+bDW*8:], 2)
	var farGot box
	if fb, err := codec.readDirect(badFar, bOff, bDW, bPC, 62, &limit, unsafe.Pointer(&farGot), nil, nil); !fb || err != nil {
		t.Fatalf("expected far-pointer fallback, got fb=%v err=%v", fb, err)
	}

	nan := math.NaN()
	badSrc := box{Items: []item{{Child: child{Name: "a", X: nan}, Kind: "air"}}}
	msg2, seg2 := capnp.NewSingleSegmentMessage(nil)
	defer msg2.Release()
	root2, _ := capnp.NewRootStruct(seg2, capnp.ObjectSize{PointerCount: 1})
	if err := codec.writePointer(root2, 0, reflect.ValueOf(badSrc)); err == nil {
		t.Fatal("expected error for NaN float64")
	}
}

func TestStreamReaderLimits(t *testing.T) {
	for _, mode := range []string{"plain", "packed", "zstd"} {
		t.Run(mode, func(t *testing.T) {
			var buf bytes.Buffer
			wire := struct {
				*bytes.Buffer
				io.Closer
			}{&buf, io.NopCloser(&buf)}
			limits := Limits{NestingLimit: 7, TraversalLimitWords: 128}
			tr := newStreamTransport(wire, limits, mode == "packed", mode == "zstd")
			defer tr.Close()
			out, err := tr.NewMessage()
			if err != nil {
				t.Fatal(err)
			}
			defer out.Release()
			if _, err := out.Message().NewCall(); err != nil {
				t.Fatal(err)
			}
			if err := out.Send(); err != nil {
				t.Fatal(err)
			}
			in, err := tr.RecvMessage()
			if err != nil {
				t.Fatal(err)
			}
			defer in.Release()
			msg := in.Message().Message()
			if msg.DepthLimit != uint(limits.NestingLimit) || msg.TraverseLimit != 8*uint64(limits.TraversalLimitWords) {
				t.Fatalf("depth %d, traversal %d", msg.DepthLimit, msg.TraverseLimit)
			}
		})
	}
}

func TestRecordNullableCodecRoundTripAndParity(t *testing.T) {
	type stateEnum string
	type child struct {
		Name string  `json:"name"`
		Val  float64 `json:"val"`
	}
	type item struct {
		ID        string                      `json:"id"`
		Error     acidcat.Nullable[string]    `json:"error,omitempty"`
		ReqNote   acidcat.Nullable[string]    `json:"reqNote"`
		State     acidcat.Nullable[stateEnum] `json:"state,omitempty"`
		StartedAt acidcat.Nullable[int64]     `json:"startedAt,omitempty"`
		Attempt   acidcat.Nullable[int]       `json:"attempt"`
		Rate      acidcat.Nullable[float64]   `json:"rate,omitempty"`
		Active    acidcat.Nullable[bool]      `json:"active,omitempty"`
		Detail    acidcat.Nullable[child]     `json:"detail,omitempty"`
	}
	type envelope struct {
		Items []item `json:"items"`
	}
	bit := func(b capnp.BitOffset) *capnp.BitOffset { return &b }
	b := Bindings{
		enums: map[string][]string{"State": {"unknown", "ready", "faulted"}},
		types: map[string]layout{
			"Child": {Words: 1, Pointers: 1, Fields: []field{
				{Key: "name", Type: "Text", Offset: 0},
				{Key: "val", Type: "Float64", Offset: 0},
			}},
			"Item": {Words: 4, Pointers: 4, Fields: []field{
				{Key: "id", Type: "Text", Offset: 0},
				{Key: "error", Type: "Text", Offset: 1, Optional: true, Nullable: true},
				{Key: "reqNote", Type: "Text", Offset: 2, Nullable: true},
				{Key: "state", Type: "State", Offset: 0, Optional: true, Nullable: true, Presence: bit(16)},
				{Key: "startedAt", Type: "Int64", Offset: 1, Optional: true, Nullable: true, Presence: bit(17)},
				{Key: "attempt", Type: "Int64", Offset: 2, Nullable: true, Presence: bit(18)},
				{Key: "rate", Type: "Float64", Offset: 3, Optional: true, Nullable: true, Presence: bit(19)},
				{Key: "active", Type: "Bool", Offset: 20, Optional: true, Nullable: true, Presence: bit(21)},
				{Key: "detail", Type: "Child", Offset: 3, Optional: true, Nullable: true},
			}},
			"Envelope": {Pointers: 1, Fields: []field{{Key: "items", Type: "List(Item)", Offset: 0}}},
		},
	}
	for name, l := range b.types {
		l.keys = make(map[string]struct{}, len(l.Fields))
		for _, f := range l.Fields {
			l.keys[f.Key] = struct{}{}
		}
		b.types[name] = l
	}

	codec := b.codec("Envelope", reflect.TypeFor[envelope]())
	if codec == nil {
		t.Fatal("expected recordCodec to compile struct with Nullable[T] fields")
	}

	src := envelope{Items: []item{
		{
			ID:        "a",
			Error:     acidcat.Some("boom-港"),
			ReqNote:   acidcat.Some(""),
			State:     acidcat.Some(stateEnum("unknown")),
			StartedAt: acidcat.Some(int64(0)),
			Attempt:   acidcat.Some(0),
			Rate:      acidcat.Some(2.5),
			Active:    acidcat.Some(false),
			Detail:    acidcat.Some(child{Name: "sub", Val: -1.5}),
		},
		{
			ID:        "b",
			Error:     acidcat.Null[string](),
			ReqNote:   acidcat.Null[string](),
			State:     acidcat.Null[stateEnum](),
			StartedAt: acidcat.Null[int64](),
			Attempt:   acidcat.Null[int](),
			Rate:      acidcat.Null[float64](),
			Active:    acidcat.Null[bool](),
			Detail:    acidcat.Null[child](),
		},
		{
			ID:        "c",
			Error:     acidcat.Some(""),
			ReqNote:   acidcat.Some("ok"),
			State:     acidcat.Some(stateEnum("faulted")),
			StartedAt: acidcat.Some(int64(1<<54 + 3)),
			Attempt:   acidcat.Some(7),
			Rate:      acidcat.Some(-0.25),
			Active:    acidcat.Some(true),
			Detail:    acidcat.Null[child](),
		},
	}}

	encodeWith := func(arena capnp.Arena) []byte {
		msg, seg, err := capnp.NewMessage(arena)
		if err != nil {
			t.Fatal(err)
		}
		defer msg.Release()
		root, err := capnp.NewRootStruct(seg, capnp.ObjectSize{PointerCount: 1})
		if err != nil {
			t.Fatal(err)
		}
		if err := codec.writePointer(root, 0, reflect.ValueOf(src)); err != nil {
			t.Fatal(err)
		}
		out, err := msg.Marshal()
		if err != nil {
			t.Fatal(err)
		}
		return out
	}

	multi := encodeWith(capnp.MultiSegment([][]byte{make([]byte, 0, 4096)}))
	single := encodeWith(capnp.SingleSegment(bytes.Repeat([]byte{0xff}, 4096)[:0]))
	if !bytes.Equal(single, multi) {
		t.Fatal("single-segment direct encoding differed from multi-segment")
	}

	msg, err := capnp.Unmarshal(single)
	if err != nil {
		t.Fatal(err)
	}
	root, err := msg.Root()
	if err != nil {
		t.Fatal(err)
	}
	envPtr, err := root.Struct().Ptr(0)
	if err != nil {
		t.Fatal(err)
	}
	dynVal, err := b.readStruct(envPtr.Struct(), b.types["Envelope"])
	if err != nil {
		t.Fatalf("bindings.readStruct failed on direct-encoded nullable message: %v", err)
	}
	dynItems := dynVal.(map[string]any)["items"].([]any)
	item0 := dynItems[0].(map[string]any)
	item1 := dynItems[1].(map[string]any)
	if item0["reqNote"] != "" || item0["state"] != "unknown" || item0["startedAt"] != float64(0) || item0["active"] != false {
		t.Fatalf("unexpected item0 from bindings.readStruct: %#v", item0)
	}
	if _, hasErr := item1["error"]; hasErr {
		t.Fatalf("expected optional null error omitted by bindings.readStruct, got %#v", item1)
	}
	if v, hasNote := item1["reqNote"]; !hasNote || v != nil {
		t.Fatalf("expected required null reqNote=nil from bindings.readStruct, got %#v", item1)
	}
	if v, hasAttempt := item1["attempt"]; !hasAttempt || v != nil {
		t.Fatalf("expected required null attempt=nil from bindings.readStruct, got %#v", item1)
	}

	seg, err := msg.Segment(0)
	if err != nil {
		t.Fatal(err)
	}
	buf := seg.Data()
	limit := int64(64 << 20)
	rOff, rDW, _, fb, err := rawReadStructPtr(buf, 0, 64, &limit)
	if err != nil || fb || rOff < 0 {
		t.Fatalf("root decode failed: off=%d fb=%v err=%v", rOff, fb, err)
	}
	eOff, eDW, ePC, fb, err := rawReadStructPtr(buf, rOff+rDW*8, 63, &limit)
	if err != nil || fb || eOff < 0 {
		t.Fatalf("envelope decode failed: off=%d fb=%v err=%v", eOff, fb, err)
	}
	var gotDirect envelope
	fb, err = codec.readDirect(buf, eOff, eDW, ePC, 62, &limit, unsafe.Pointer(&gotDirect), nil, nil)
	if err != nil || fb {
		t.Fatalf("readDirect failed: fb=%v err=%v", fb, err)
	}
	if !reflect.DeepEqual(gotDirect, src) {
		t.Fatalf("readDirect mismatch:\ngot:  %+v\nwant: %+v", gotDirect, src)
	}
	var gotFallback envelope
	if err := codec.read(envPtr.Struct(), reflect.ValueOf(&gotFallback).Elem(), nil); err != nil {
		t.Fatalf("read fallback failed: %v", err)
	}
	if !reflect.DeepEqual(gotFallback, src) {
		t.Fatalf("read fallback mismatch:\ngot:  %+v\nwant: %+v", gotFallback, src)
	}

	rawJSON, err := json.Marshal(src)
	if err != nil {
		t.Fatal(err)
	}
	var dynSrc any
	if err := json.Unmarshal(rawJSON, &dynSrc); err != nil {
		t.Fatal(err)
	}
	// Replace large int64 that JSON float64 rounded for exact comparison.
	dynSrc.(map[string]any)["items"].([]any)[2].(map[string]any)["startedAt"] = float64(42)
	wantFromDyn := src
	wantFromDyn.Items = append([]item(nil), src.Items...)
	wantFromDyn.Items[2].StartedAt = acidcat.Some(int64(42))
	dMsg, dSeg := capnp.NewSingleSegmentMessage(nil)
	defer dMsg.Release()
	dRoot, _ := capnp.NewRootStruct(dSeg, capnp.ObjectSize{PointerCount: 1})
	if err := b.writeField(dRoot, field{Type: "Envelope", Key: "env"}, dynSrc); err != nil {
		t.Fatalf("bindings.writeField failed: %v", err)
	}
	var gotFromDyn envelope
	if err := codec.readPointer(dRoot, reflect.ValueOf(&gotFromDyn).Elem()); err != nil {
		t.Fatalf("codec.readPointer on bindings-written message failed: %v", err)
	}
	if !reflect.DeepEqual(gotFromDyn, wantFromDyn) {
		t.Fatalf("bindings->codec mismatch:\ngot:  %+v\nwant: %+v", gotFromDyn, wantFromDyn)
	}

	for _, bad := range []item{
		{ID: "x", State: acidcat.Some(stateEnum("bogus"))},
		{ID: "x", Error: acidcat.Some(string([]byte{0xff}))},
		{ID: "x", Rate: acidcat.Some(math.NaN())},
	} {
		m2, s2 := capnp.NewSingleSegmentMessage(nil)
		r2, _ := capnp.NewRootStruct(s2, capnp.ObjectSize{PointerCount: 1})
		if err := codec.writePointer(r2, 0, reflect.ValueOf(envelope{Items: []item{bad}})); err == nil {
			t.Fatalf("expected error encoding %+v", bad)
		}
		m2.Release()
	}

	elemAddr, _, elemDW, _, fb, err := rawReadCompositeList(buf, eOff+eDW*8, 62, &limit)
	if err != nil || fb {
		t.Fatalf("list decode failed: fb=%v err=%v", fb, err)
	}
	for _, ptrIdx := range []int{1, 3} {
		farBuf := append([]byte(nil), buf...)
		binary.LittleEndian.PutUint64(farBuf[elemAddr+elemDW*8+ptrIdx*8:], 2)
		var farGot envelope
		farLimit := int64(64 << 20)
		if fb, err := codec.readDirect(farBuf, eOff, eDW, ePC, 62, &farLimit, unsafe.Pointer(&farGot), nil, nil); !fb || err != nil {
			t.Fatalf("ptr %d: expected far-pointer fallback, got fb=%v err=%v", ptrIdx, fb, err)
		}
	}

	type badNonNullable struct {
		ID acidcat.Nullable[string] `json:"id"`
	}
	bStrict := Bindings{types: map[string]layout{
		"ReqText":  {Pointers: 1, Fields: []field{{Key: "id", Type: "Text"}}},
		"NullText": {Pointers: 1, Fields: []field{{Key: "id", Type: "Text", Nullable: true}}},
	}}
	if bStrict.codec("ReqText", reflect.TypeFor[badNonNullable]()) != nil {
		t.Fatal("must not compile Nullable[T] against non-nullable binding field")
	}
	type ptrForReqNull struct {
		ID *string `json:"id,omitempty"`
	}
	if bStrict.codec("NullText", reflect.TypeFor[ptrForReqNull]()) != nil {
		t.Fatal("must not compile *T against required nullable binding field")
	}
}

func TestCapnpFastPathsEndToEnd(t *testing.T) {
	type deviceState string
	type queryInput struct {
		DeviceID string `json:"deviceId"`
		Level    int64  `json:"level"`
	}
	type deviceOutput struct {
		DeviceID string                        `json:"deviceId"`
		State    acidcat.Nullable[deviceState] `json:"state,omitempty"`
		Error    acidcat.Nullable[string]      `json:"error"`
	}
	type deviceEvent struct {
		DeviceID string                        `json:"deviceId"`
		At       string                        `json:"at"`
		Level    int64                         `json:"level"`
		State    acidcat.Nullable[deviceState] `json:"state,omitempty"`
		Error    acidcat.Nullable[string]      `json:"error,omitempty"`
	}

	app, err := acidcat.NewApp[struct{}]().
		Title("Hardware").
		Description("Hardware test app.").
		Target("api", "capnp").
		OnDefect(func(string, acidcat.Defect) {}).
		Type("DeviceState", map[string]any{
			"enum": []any{"unknown", "ready", "faulted"},
		}).
		Capability(
			acidcat.NewCapability[struct{}, queryInput, deviceOutput, acidcat.NoFailure]("device.get", "Get device.").
				Audience("api").
				InputSchema(map[string]any{
					"type":                 "object",
					"additionalProperties": false,
					"properties": map[string]any{
						"deviceId": map[string]any{"type": "string", "minLength": 1, "x-mcp-header": "Device-Id"},
						"level":    map[string]any{"type": "integer", "minimum": 0, "maximum": 3},
					},
					"required": []any{"deviceId", "level"},
				}).
				OutputSchema(map[string]any{
					"type":                 "object",
					"additionalProperties": false,
					"properties": map[string]any{
						"deviceId": map[string]any{"type": "string", "minLength": 1},
						"state": map[string]any{
							"anyOf": []any{
								map[string]any{"$ref": "#/$defs/DeviceState"},
								map[string]any{"type": "null"},
							},
						},
						"error": map[string]any{"type": []any{"string", "null"}},
					},
					"required": []any{"deviceId", "error"},
				}).
				Run(func(_ context.Context, in queryInput, _ *acidcat.Call[struct{}, acidcat.NoFailure]) (deviceOutput, error) {
					if in.DeviceID == "null-case" {
						return deviceOutput{DeviceID: in.DeviceID, State: acidcat.Null[deviceState](), Error: acidcat.Null[string]()}, nil
					}
					if in.DeviceID == "bad-output" {
						return deviceOutput{DeviceID: in.DeviceID, State: acidcat.Some(deviceState("bogus")), Error: acidcat.Null[string]()}, nil
					}
					return deviceOutput{DeviceID: in.DeviceID, State: acidcat.Some(deviceState("ready")), Error: acidcat.Some("warn")}, nil
				}),
		).
		Event(
			acidcat.NewEvent[struct{}, acidcat.NoInput, deviceEvent]("device.events", "Stream device events.").
				Audience("api").
				PayloadSchema(map[string]any{
					"type":                 "object",
					"additionalProperties": false,
					"properties": map[string]any{
						"deviceId": map[string]any{"type": "string", "minLength": 1},
						"at":       map[string]any{"type": "string", "format": "date-time"},
						"level":    map[string]any{"type": "integer", "minimum": 0, "maximum": 3},
						"state": map[string]any{
							"anyOf": []any{
								map[string]any{"$ref": "#/$defs/DeviceState"},
								map[string]any{"type": "null"},
							},
						},
						"error": map[string]any{"type": []any{"string", "null"}},
					},
					"required": []any{"deviceId", "at", "level"},
				}).
				Subscribe(func(_ context.Context, _ acidcat.NoInput, _ *acidcat.Subscription[struct{}], emit func(acidcat.Emitted[deviceEvent]) error) error {
					if err := emit(acidcat.Emit(deviceEvent{
						DeviceID: "m1",
						At:       "2026-12-17T10:00:00Z",
						Level:    2,
						State:    acidcat.Some(deviceState("ready")),
						Error:    acidcat.Null[string](),
					})); err != nil {
						return err
					}
					return emit(acidcat.Emit(deviceEvent{
						DeviceID: "m1",
						At:       "2026-12-17T10:00:01Z",
						Level:    3,
						State:    acidcat.Null[deviceState](),
						Error:    acidcat.Some("overtemp"),
					}))
				}),
		).
		Build()
	if err != nil {
		t.Fatal(err)
	}

	bindingsJSON := `{
		"handle": "0x8000000000000001",
		"services": {
			"api": {
				"id": "0x8000000000000002",
				"methods": [
					{"id": "device.get", "kind": "call", "name": "deviceGetCall", "ordinal": 0, "input": "QueryInput", "result": "DeviceOutcome", "iface": "0x8000000000000004"},
					{"id": "device.get", "kind": "invoke", "name": "deviceGet", "ordinal": 1, "input": "QueryInput", "result": "DeviceOutcome"},
					{"id": "device.events", "kind": "batch", "name": "deviceEvents", "ordinal": 2, "result": "DeviceEventOccurrence", "iface": "0x8000000000000003"}
				]
			}
		},
		"enums": {
			"DeviceState": ["unknown", "ready", "faulted"]
		},
		"types": {
			"QueryInput": {
				"words": 1, "pointers": 1,
				"fields": [
					{"name": "deviceId", "key": "deviceId", "type": "Text", "offset": 0},
					{"name": "level", "key": "level", "type": "Int64", "offset": 0}
				]
			},
			"DeviceOutput": {
				"words": 1, "pointers": 2,
				"fields": [
					{"name": "deviceId", "key": "deviceId", "type": "Text", "offset": 0},
					{"name": "error", "key": "error", "type": "Text", "offset": 1, "nullable": true},
					{"name": "state", "key": "state", "type": "DeviceState", "offset": 0, "optional": true, "nullable": true, "presence": 16}
				]
			},
			"DeviceOutcome": {
				"words": 1, "pointers": 1, "tag": 0,
				"fields": [
					{"name": "value", "key": "value", "type": "DeviceOutput", "offset": 0, "arm": 0},
					{"name": "callFailure", "key": "callFailure", "type": "AcidCatCallFailure", "offset": 0, "arm": 1}
				]
			},
			"DeviceEvent": {
				"words": 2, "pointers": 3,
				"fields": [
					{"name": "deviceId", "key": "deviceId", "type": "Text", "offset": 0},
					{"name": "at", "key": "at", "type": "Text", "offset": 1},
					{"name": "level", "key": "level", "type": "Int64", "offset": 0},
					{"name": "state", "key": "state", "type": "DeviceState", "offset": 4, "optional": true, "nullable": true, "presence": 80},
					{"name": "error", "key": "error", "type": "Text", "offset": 2, "optional": true, "nullable": true}
				]
			},
			"DeviceEventOccurrence": {
				"words": 1, "pointers": 5,
				"fields": [
					{"name": "eventId", "key": "eventId", "type": "Text", "offset": 0},
					{"name": "name", "key": "name", "type": "Text", "offset": 1},
					{"name": "timestamp", "key": "timestamp", "type": "Text", "offset": 2},
					{"name": "data", "key": "data", "type": "DeviceEvent", "offset": 3},
					{"name": "cursor", "key": "cursor", "type": "Text", "offset": 4}
				]
			}
		}
	}`

	bindings, err := ParseBindings([]byte(bindingsJSON), "api")
	if err != nil {
		t.Fatal(err)
	}

	sess := acidcat.OpenSession(app, "api", struct{}{})
	if sess.InputType("device.get") != reflect.TypeFor[queryInput]() {
		t.Fatalf("expected Session.InputType fast path, got %v", sess.InputType("device.get"))
	}
	sess.Close()
	invokeMethod := bindings.find("invoke", "device.get")
	if !invokeMethod.supportsResult(reflect.TypeFor[deviceOutput]()) {
		t.Fatal("expected direct resultCodec for deviceOutput")
	}
	eventMethod := bindings.find("batch", "device.events")
	if !eventMethod.supportsPayload(reflect.TypeFor[deviceEvent]()) {
		t.Fatal("expected direct flat payload codec for deviceEvent")
	}
	if !eventMethod.flatBatchFits([]acidcat.Occurrence{
		{EventID: "1", Name: "device.events", Timestamp: "2026-12-17T10:00:00Z", Cursor: "1", Data: &deviceEvent{DeviceID: "m1", At: "2026-12-17T10:00:00Z", Level: 1, Error: acidcat.Null[string]()}},
		{EventID: "2", Name: "device.events", Timestamp: "2026-12-17T10:00:01Z", Cursor: "2", Data: &deviceEvent{DeviceID: "m1", At: "2026-12-17T10:00:01Z", Level: 2, Error: acidcat.Some("warn")}},
	}, 4096) {
		t.Fatal("expected flatBatchFits to accept nullable event payloads")
	}

	srv := NewServer(app, ServerOptions[struct{}]{
		Target:   "api",
		Mode:     ModeDirect,
		Context:  struct{}{},
		Bindings: bindings,
	})
	served, err := Serve(srv, ServeOptions{Address: "127.0.0.1:0"})
	if err != nil {
		t.Fatal(err)
	}
	defer served.Close(context.Background())

	ctx := t.Context()
	client, err := Dial(ctx, DialOptions{
		Address:  served.Address,
		Mode:     ModeDirect,
		Bindings: bindings,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close(context.Background())

	var got deviceOutput
	if out := client.InvokeInto(context.Background(), "device.get", queryInput{DeviceID: "m1", Level: 2}, &got); out.Kind != acidcat.OutcomeValue {
		t.Fatalf("expected value outcome, got %+v", out)
	}
	if got != (deviceOutput{DeviceID: "m1", State: acidcat.Some(deviceState("ready")), Error: acidcat.Some("warn")}) {
		t.Fatalf("unexpected invoke result: %+v", got)
	}

	var gotCall deviceOutput
	if out := client.InvokeInto(ctx, "device.get", queryInput{DeviceID: "m1", Level: 2}, &gotCall); out.Kind != acidcat.OutcomeValue {
		t.Fatalf("expected value outcome via cancellable call, got %+v", out)
	}
	if gotCall != got {
		t.Fatalf("cancellable call mismatch: got %+v, want %+v", gotCall, got)
	}

	var gotNull deviceOutput
	if out := client.InvokeInto(ctx, "device.get", queryInput{DeviceID: "null-case", Level: 0}, &gotNull); out.Kind != acidcat.OutcomeValue {
		t.Fatalf("expected value outcome for null-case, got %+v", out)
	}
	if gotNull != (deviceOutput{DeviceID: "null-case", State: acidcat.Null[deviceState](), Error: acidcat.Null[string]()}) {
		t.Fatalf("unexpected null-case result: %+v", gotNull)
	}

	if out := client.InvokeInto(ctx, "device.get", queryInput{DeviceID: "m1", Level: 4}, &got); out.Kind != acidcat.OutcomeCallFailure || out.CallFailure.Kind != acidcat.KindInvalidInput {
		t.Fatalf("expected invalid-input for level=4, got %+v", out)
	}
	if out := client.InvokeInto(ctx, "device.get", queryInput{DeviceID: "bad-output", Level: 1}, &got); out.Kind != acidcat.OutcomeCallFailure || out.CallFailure.Kind != acidcat.KindInternal {
		t.Fatalf("expected internal failure for invalid nullable enum output, got %+v", out)
	}

	sub, cf := SubscribeAs[deviceEvent](ctx, client, "device.events", map[string]any{}, acidcat.SubscribeOptions{})
	if cf != nil {
		t.Fatalf("SubscribeAs failed: %+v", cf)
	}
	defer sub.Cancel(context.Background())
	var events []deviceEvent
	for {
		occ, ok := sub.Next(ctx)
		if !ok {
			break
		}
		events = append(events, *occ.Data.(*deviceEvent))
	}
	if err := sub.Err(); err != nil {
		t.Fatalf("sub.Err: %v", err)
	}
	wantEvents := []deviceEvent{
		{DeviceID: "m1", At: "2026-12-17T10:00:00Z", Level: 2, State: acidcat.Some(deviceState("ready")), Error: acidcat.Null[string]()},
		{DeviceID: "m1", At: "2026-12-17T10:00:01Z", Level: 3, State: acidcat.Null[deviceState](), Error: acidcat.Some("overtemp")},
	}
	if !reflect.DeepEqual(events, wantEvents) {
		t.Fatalf("events mismatch:\ngot:  %+v\nwant: %+v", events, wantEvents)
	}
}
