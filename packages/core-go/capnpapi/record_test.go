package capnpapi

import (
	"bytes"
	"encoding/binary"
	"io"
	"math"
	"reflect"
	"strings"
	"testing"
	"unsafe"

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
