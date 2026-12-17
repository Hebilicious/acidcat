package capnpapi

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"math"
	"sync"

	capnp "capnproto.org/go/capnp/v3"
	"github.com/klauspost/compress/zstd"

	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

const zstdHeader = facts.CapnpZstdHeaderBytes

var frameCompressor = sync.OnceValues(func() (*zstd.Encoder, error) {
	return zstd.NewWriter(nil, zstd.WithEncoderLevel(zstd.SpeedDefault), zstd.WithEncoderConcurrency(4), zstd.WithSingleSegment(true))
})

type zstdCodec struct {
	io.ReadWriteCloser
	limits         Limits
	r              *bufio.Reader
	decoder        *zstd.Decoder
	input, decoded []byte
	writer         sync.Mutex
	reader         sync.Mutex
	closed         bool
	encoder        *capnp.Encoder
	frame          bytes.Reader
	messages       *capnp.Decoder
	header         [zstdHeader]byte
	plain          bytes.Buffer
	body           []byte
}

func (c *zstdCodec) Encode(msg *capnp.Message) error {
	c.writer.Lock()
	defer c.writer.Unlock()
	size, err := msg.TotalSize()
	if err != nil {
		return err
	}
	if size > uint64(c.limits.MaxMessageBytes) || size > math.MaxUint32 {
		return errors.New("Cap'n Proto message exceeds limit")
	}
	c.plain.Reset()
	c.plain.Grow(int(size) + zstdHeader)
	c.plain.Write(make([]byte, zstdHeader))
	if c.encoder == nil {
		c.encoder = capnp.NewEncoder(&c.plain)
	}
	if err := c.encoder.Encode(msg); err != nil {
		return err
	}
	wire := c.plain.Bytes()
	if size >= 512 {
		encoder, err := frameCompressor()
		if err != nil {
			return err
		}
		c.body = encoder.EncodeAll(wire[zstdHeader:], append(c.body[:0], make([]byte, zstdHeader)...))
		if len(c.body) < len(wire) {
			wire = c.body
		}
	}
	binary.LittleEndian.PutUint32(wire, uint32(len(wire)-zstdHeader))
	binary.LittleEndian.PutUint32(wire[4:], uint32(size))
	n, err := c.Write(wire)
	if err == nil && n != len(wire) {
		return io.ErrShortWrite
	}
	return err
}

func (c *zstdCodec) Decode() (*capnp.Message, error) {
	c.reader.Lock()
	defer c.reader.Unlock()
	if c.closed {
		return nil, io.ErrClosedPipe
	}
	header := c.header[:]
	if _, err := io.ReadFull(c.r, header[:]); err != nil {
		return nil, err
	}
	n := binary.LittleEndian.Uint32(header[:])
	size := binary.LittleEndian.Uint32(header[4:])
	if n == 0 || n > size || size < 16 || size%8 != 0 || uint64(size) > uint64(c.limits.MaxMessageBytes) {
		return nil, errors.New("invalid Zstandard message lengths")
	}
	if cap(c.input) < int(n) {
		c.input = make([]byte, n)
	}
	data := c.input[:n]
	if _, err := io.ReadFull(c.r, data); err != nil {
		return nil, err
	}
	if n < size {
		if !singleZstdFrame(data, size, c.limits.MaxMessageBytes) {
			return nil, errors.New("invalid Zstandard frame")
		}
		if c.decoder == nil {
			d, err := zstd.NewReader(nil, zstd.WithDecoderConcurrency(1), zstd.WithDecoderMaxMemory(uint64(max(1024, c.limits.MaxMessageBytes))), zstd.WithDecodeAllCapLimit(true))
			if err != nil {
				return nil, err
			}
			c.decoder = d
		}
		if cap(c.decoded) < int(size) {
			c.decoded = make([]byte, size)
		}
		var err error
		data, err = c.decoder.DecodeAll(data, c.decoded[:0:size])
		if err != nil {
			return nil, err
		}
		if len(data) != int(size) {
			return nil, errors.New("wrong decoded Zstandard message length")
		}
	}
	c.frame.Reset(data)
	if c.messages == nil {
		c.messages = capnp.NewDecoder(&c.frame)
	}
	c.messages.MaxMessageSize = uint64(size)
	msg, err := c.messages.Decode()
	if err != nil {
		return nil, err
	}
	if c.frame.Len() != 0 {
		msg.Release()
		return nil, errors.New("trailing bytes after Cap'n Proto message")
	}
	msg.ResetReadLimit(uint64(c.limits.TraversalLimitWords) * 8)
	return msg, nil
}

func (c *zstdCodec) Close() error {
	err := c.ReadWriteCloser.Close()
	c.reader.Lock()
	defer c.reader.Unlock()
	c.closed = true
	if c.decoder != nil {
		c.decoder.Close()
		c.decoder = nil
	}
	return err
}

// DecodeAll accepts concatenated frames. RFC 8878 section 3.1.1.2 defines each block's three-byte header.
func singleZstdFrame(data []byte, size uint32, limit int) bool {
	var h zstd.Header
	if h.Decode(data) != nil || h.Skippable || h.DictionaryID != 0 || h.HasFCS && h.FrameContentSize != uint64(size) || h.WindowSize > uint64(max(limit, 1024)) {
		return false
	}
	data = data[h.HeaderSize:]
	for len(data) >= 3 {
		header := uint32(data[0]) | uint32(data[1])<<8 | uint32(data[2])<<16
		n := int(header >> 3)
		switch (header >> 1) & 3 {
		case 1:
			n = 1
		case 3:
			return false
		}
		if len(data) < 3+n {
			return false
		}
		data = data[3+n:]
		if header&1 != 0 {
			if h.HasCheckSum {
				return len(data) == 4
			}
			return len(data) == 0
		}
	}
	return false
}
