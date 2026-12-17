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
