package capnpapi

import (
	"bytes"
	"reflect"
	"strings"
	"testing"

	capnp "capnproto.org/go/capnp/v3"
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
