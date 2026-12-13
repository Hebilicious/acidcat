package capnp

import (
	"bytes"
	"fmt"
	"testing"
)

func FuzzReadTextBytes(f *testing.F) {
	for _, ptr := range []rawPointer{0, rawStructPointer(0, ObjectSize{DataSize: 8}), rawStructPointer(1, ObjectSize{PointerCount: 3}), rawListPointer(0, byte1List, 0), rawListPointer(0, byte1List, 4), rawListPointer(-2, byte1List, 8), rawListPointer(1, byte1List, 10), rawListPointer(0, byte2List, 2), rawFarPointer(1, 0)} {
		for _, limit := range []uint64{3, 4, 100} {
			for _, depth := range []uint8{0, 3} {
				f.Add(uint64(ptr), limit, depth, []byte("abc\x00"))
				f.Add(uint64(ptr), limit, depth, []byte("abcd"))
			}
		}
	}
	f.Fuzz(func(t *testing.T, raw, limit uint64, depth uint8, data []byte) {
		msg, seg := NewSingleSegmentMessage(nil)
		defer msg.Release()
		s, err := NewRootStruct(seg, ObjectSize{PointerCount: 1})
		if err != nil {
			t.Fatal(err)
		}
		s.depthLimit = uint(depth)
		if _, err := NewData(seg, data); err != nil {
			t.Fatal(err)
		}
		seg.writeRawPointer(s.pointerAddress(0), rawPointer(raw))
		msg.ResetReadLimit(limit)
		ptr, wantErr := s.Ptr(0)
		want := ptr.TextBytes()
		remaining := msg.rlimit.Load()
		msg.ResetReadLimit(limit)
		child, childErr := s.ReadStruct(0)
		if fmt.Sprint(childErr) != fmt.Sprint(wantErr) || child != ptr.Struct() || msg.rlimit.Load() != remaining {
			t.Fatalf("structure mismatch for pointer %x", raw)
		}
		msg.ResetReadLimit(limit)
		got, gotErr := s.ReadTextBytes(0)
		if fmt.Sprint(gotErr) != fmt.Sprint(wantErr) || !bytes.Equal(got, want) || (got == nil) != (want == nil) || cap(got) != cap(want) || msg.rlimit.Load() != remaining {
			t.Fatalf("pointer %x returned %q, %v, limit %d; want %q, %v, limit %d", raw, got, gotErr, msg.rlimit.Load(), want, wantErr, remaining)
		}
	})
}
