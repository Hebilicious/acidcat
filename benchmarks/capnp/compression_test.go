package capnpbench_test

import (
	"strings"

	"connectrpc.com/connect"
	"github.com/klauspost/compress/zstd"
)

type responseDecoder struct{ *zstd.Decoder }

func (d responseDecoder) Close() error { return d.Reset(nil) }

func responseCompression(client string) ([]connect.HandlerOption, []connect.ClientOption) {
	if strings.HasSuffix(client, "Gzip") {
		return nil, nil
	}
	options := []connect.ClientOption{connect.WithAcceptCompression("gzip", nil, nil)}
	if !strings.HasSuffix(client, "Zstd") {
		return nil, options
	}
	decode := func() connect.Decompressor {
		d, err := zstd.NewReader(nil, zstd.WithDecoderConcurrency(1), zstd.WithDecoderMaxMemory(8<<20))
		if err != nil {
			panic(err)
		}
		return responseDecoder{d}
	}
	encode := func() connect.Compressor {
		e, err := zstd.NewWriter(nil, zstd.WithEncoderConcurrency(1), zstd.WithEncoderLevel(zstd.SpeedDefault), zstd.WithNoEntropyCompression(strings.HasSuffix(client, "RawLitZstd")))
		if err != nil {
			panic(err)
		}
		return e
	}
	return []connect.HandlerOption{connect.WithCompression("zstd", decode, encode)}, append(options, connect.WithAcceptCompression("zstd", decode, encode))
}
