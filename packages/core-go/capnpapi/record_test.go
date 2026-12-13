package capnpapi

import (
	"reflect"
	"testing"
)

func TestListTextOwnsDecodedStrings(t *testing.T) {
	block := listText{size: 8}
	want := []string{"hub", "港", "", "12345678", "long shipment name", "x", "last"}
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
