package capnpapi

import (
	"bytes"
	"encoding/binary"
	"math/rand/v2"
	"testing"
)

func BenchmarkWordPrediction(b *testing.B) {
	for _, name := range []string{"repeated", "random"} {
		b.Run(name, func(b *testing.B) {
			data := make([]byte, 128<<10)
			random := rand.New(rand.NewPCG(1, 2))
			for i := 0; i < len(data); i += 8 {
				word := random.Uint64()
				if name == "repeated" && i%64 != 0 {
					word = uint64(i % 64)
				}
				binary.LittleEndian.PutUint64(data[i:], word)
			}
			out := make([]byte, len(data))
			b.SetBytes(int64(len(data)))
			b.ReportAllocs()
			for b.Loop() {
				deltaWords(out, data, false)
				deltaWords(out, out, true)
			}
			if !bytes.Equal(data, out) {
				b.Fatal("word prediction changed the message")
			}
		})
	}
}

func TestEncodeDeltaWordsSegMatchesDeltaWords(t *testing.T) {
	segData := make([]byte, 4096)
	random := rand.New(rand.NewPCG(7, 9))
	for i := 0; i < len(segData); i += 8 {
		w := random.Uint64()
		if i%32 != 0 {
			w = uint64(i % 64)
		}
		binary.LittleEndian.PutUint64(segData[i:], w)
	}
	segHdr := uint64(len(segData)/8) << 32
	full := make([]byte, 8+len(segData))
	binary.LittleEndian.PutUint64(full, segHdr)
	copy(full[8:], segData)
	want := make([]byte, len(full))
	deltaWords(want, full, false)
	got := make([]byte, len(full))
	encodeDeltaWordsSeg(got, segHdr, segData)
	if !bytes.Equal(got, want) {
		t.Fatal("encodeDeltaWordsSeg differed from deltaWords")
	}
	decodeDeltaWords(got)
	if !bytes.Equal(got, full) {
		t.Fatal("decodeDeltaWords did not restore original bytes")
	}
	for _, hdrAt := range []int{-1, 0, 8, 16, 64} {
		data := append([]byte(nil), segData...)
		if hdrAt >= 0 {
			binary.LittleEndian.PutUint64(data[hdrAt:], segHdr)
		}
		frame := make([]byte, 8+len(data))
		binary.LittleEndian.PutUint64(frame, segHdr)
		copy(frame[8:], data)
		encRef := make([]byte, len(frame))
		deltaWords(encRef, frame, false)
		encSeg := make([]byte, len(frame))
		encodeDeltaWordsSeg(encSeg, segHdr, data)
		if !bytes.Equal(encSeg, encRef) {
			t.Fatalf("hdrAt=%d: encodeDeltaWordsSeg differed from deltaWords", hdrAt)
		}
		decSeg := make([]byte, len(data))
		decodeDeltaWordsToSeg(decSeg, segHdr, encSeg[8:])
		if !bytes.Equal(decSeg, data) {
			t.Fatalf("hdrAt=%d: decodeDeltaWordsToSeg did not restore segment", hdrAt)
		}
	}
}
