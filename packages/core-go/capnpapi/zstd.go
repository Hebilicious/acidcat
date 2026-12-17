package capnpapi

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"math"
	"sync"
	"unsafe"

	capnp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp"
	"github.com/klauspost/compress/zstd"

	"github.com/Hebilicious/acidcat/packages/core-go/internal/facts"
)

const zstdHeader = facts.CapnpZstdHeaderBytes

var (
	zstdEncoderPool = sync.Pool{New: func() any {
		e, err := zstd.NewWriter(nil, zstd.WithEncoderLevel(zstd.SpeedDefault), zstd.WithEncoderConcurrency(1), zstd.WithSingleSegment(true), zstd.WithNoEntropyCompression(false))
		if err != nil {
			return err
		}
		return e
	}}
	zstdShortEncoderPool = sync.Pool{New: func() any {
		e, err := zstd.NewWriter(nil, zstd.WithEncoderLevel(zstd.SpeedDefault), zstd.WithEncoderConcurrency(1), zstd.WithSingleSegment(true), zstd.WithNoEntropyCompression(true))
		if err != nil {
			return err
		}
		return e
	}}
)

func getZstdEncoder(short bool) (*zstd.Encoder, error) {
	var v any
	if short {
		v = zstdShortEncoderPool.Get()
	} else {
		v = zstdEncoderPool.Get()
	}
	if err, ok := v.(error); ok {
		return nil, err
	}
	return v.(*zstd.Encoder), nil
}

type zstdCodec struct {
	io.ReadWriteCloser
	limits         Limits
	r              *bufio.Reader
	group          *bufio.Writer
	decoder        *zstd.Decoder
	enc            *zstd.Encoder
	shortEnc       *zstd.Encoder
	input, decoded []byte
	writer         sync.Mutex
	reader         sync.Mutex
	closed         bool
	encoder        *capnp.Encoder
	frame          bytes.Reader
	messages       *capnp.Decoder
	header         [zstdHeader]byte
	plain          bytes.Buffer
	body, deltas   []byte
}

func (c *zstdCodec) writeWire(wire []byte) error {
	if c.group != nil {
		n, err := c.group.Write(wire)
		if err == nil && n != len(wire) {
			return io.ErrShortWrite
		}
		return err
	}
	n, err := c.Write(wire)
	if err == nil && n != len(wire) {
		return io.ErrShortWrite
	}
	return err
}

func (c *zstdCodec) getEncoder(short bool) (*zstd.Encoder, error) {
	if short {
		if c.shortEnc == nil {
			e, err := getZstdEncoder(true)
			if err != nil {
				return nil, err
			}
			c.shortEnc = e
		}
		return c.shortEnc, nil
	}
	if c.enc == nil {
		e, err := getZstdEncoder(false)
		if err != nil {
			return nil, err
		}
		c.enc = e
	}
	return c.enc, nil
}

func (c *zstdCodec) Encode(msg *capnp.Message) error {
	c.writer.Lock()
	defer c.writer.Unlock()
	if msg.NumSegments() == 1 {
		seg, err := msg.Segment(0)
		if err != nil {
			return err
		}
		segData := seg.Data()
		if len(segData)%8 == 0 {
			size := uint64(8 + len(segData))
			if size > uint64(c.limits.MaxMessageBytes) || size > math.MaxUint32 {
				return errors.New("Cap'n Proto message exceeds limit")
			}
			segHdr := uint64(len(segData)/8) << 32
			plain := uint32(size)
			if size < 512 {
				need := zstdHeader + int(size)
				if cap(c.body) < need {
					c.body = make([]byte, need)
				}
				wire := c.body[:need]
				binary.LittleEndian.PutUint32(wire, plain)
				binary.LittleEndian.PutUint32(wire[4:], plain)
				binary.LittleEndian.PutUint64(wire[zstdHeader:], segHdr)
				copy(wire[zstdHeader+8:], segData)
				return c.writeWire(wire)
			}
			if cap(c.deltas) < int(size) {
				c.deltas = make([]byte, int(size))
			}
			src := c.deltas[:int(size)]
			delta := size >= facts.CapnpZstdDeltaMinBytes
			if delta {
				encodeDeltaWordsSeg(src, segHdr, segData)
			} else {
				binary.LittleEndian.PutUint64(src, segHdr)
				copy(src[8:], segData)
			}
			enc, err := c.getEncoder(size <= 16<<10)
			if err != nil {
				return err
			}
			if cap(c.body) < zstdHeader {
				c.body = make([]byte, zstdHeader)
			}
			c.body = enc.EncodeAll(src, c.body[:zstdHeader])
			if len(c.body)-zstdHeader < int(size) {
				if delta {
					plain |= facts.CapnpZstdDeltaFlag
				}
				binary.LittleEndian.PutUint32(c.body, uint32(len(c.body)-zstdHeader))
				binary.LittleEndian.PutUint32(c.body[4:], plain)
				return c.writeWire(c.body)
			}
			need := zstdHeader + int(size)
			if cap(c.body) < need {
				c.body = make([]byte, need)
			}
			wire := c.body[:need]
			binary.LittleEndian.PutUint32(wire, plain)
			binary.LittleEndian.PutUint32(wire[4:], plain)
			binary.LittleEndian.PutUint64(wire[zstdHeader:], segHdr)
			copy(wire[zstdHeader+8:], segData)
			return c.writeWire(wire)
		}
	}

	size, err := msg.TotalSize()
	if err != nil {
		return err
	}
	if size > uint64(c.limits.MaxMessageBytes) || size > math.MaxUint32 {
		return errors.New("Cap'n Proto message exceeds limit")
	}
	c.plain.Reset()
	c.plain.Grow(int(size) + zstdHeader)
	var zeroHdr [zstdHeader]byte
	c.plain.Write(zeroHdr[:])
	if c.encoder == nil {
		c.encoder = capnp.NewEncoder(&c.plain)
	}
	if err := c.encoder.Encode(msg); err != nil {
		return err
	}
	wire := c.plain.Bytes()
	plain := uint32(size)
	if size >= 512 {
		enc, err := c.getEncoder(size <= 16<<10)
		if err != nil {
			return err
		}
		src := wire[zstdHeader:]
		delta := size >= facts.CapnpZstdDeltaMinBytes
		if delta {
			if cap(c.deltas) < len(src) {
				c.deltas = make([]byte, len(src))
			}
			encodeDeltaWords(c.deltas[:len(src)], src)
			src = c.deltas[:len(src)]
		}
		if cap(c.body) < zstdHeader {
			c.body = make([]byte, zstdHeader)
		}
		c.body = enc.EncodeAll(src, c.body[:zstdHeader])
		if len(c.body) < len(wire) {
			wire = c.body
			if delta {
				plain |= facts.CapnpZstdDeltaFlag
			}
		}
	}
	binary.LittleEndian.PutUint32(wire, uint32(len(wire)-zstdHeader))
	binary.LittleEndian.PutUint32(wire[4:], plain)
	return c.writeWire(wire)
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
	delta := size&facts.CapnpZstdDeltaFlag != 0
	size &^= facts.CapnpZstdDeltaFlag
	if delta && n == size || n == 0 || n > size || size < 16 || size%8 != 0 || uint64(size) > uint64(c.limits.MaxMessageBytes) {
		return nil, errors.New("invalid Zstandard message lengths")
	}
	if n == size {
		var capHdr [8]byte
		if _, err := io.ReadFull(c.r, capHdr[:]); err != nil {
			return nil, err
		}
		seg0Words := binary.LittleEndian.Uint32(capHdr[4:8])
		if binary.LittleEndian.Uint32(capHdr[0:4]) == 0 && seg0Words > 0 && uint64(8)+uint64(seg0Words)*8 == uint64(size) {
			msg, seg := capnp.NewSingleSegmentMessage(nil)
			arena := msg.Arena.(*capnp.SingleSegmentArena)
			if _, _, err := arena.Allocate(capnp.Size(seg0Words)*8, msg, seg); err != nil {
				msg.Release()
				return nil, err
			}
			if _, err := io.ReadFull(c.r, seg.Data()); err != nil {
				msg.Release()
				return nil, err
			}
			c.limits.apply(msg)
			return msg, nil
		}
		if cap(c.decoded) < int(size) {
			c.decoded = make([]byte, size)
		}
		data := c.decoded[:size]
		copy(data, capHdr[:])
		if _, err := io.ReadFull(c.r, data[8:]); err != nil {
			return nil, err
		}
		return c.decodeMultiSegment(data, size)
	}
	if cap(c.input) < int(n) {
		c.input = make([]byte, n)
	}
	compressed := c.input[:n]
	if _, err := io.ReadFull(c.r, compressed); err != nil {
		return nil, err
	}
	if !singleZstdFrame(compressed, size, c.limits.MaxMessageBytes) {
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
	data, err := c.decoder.DecodeAll(compressed, c.decoded[:0:size])
	if err != nil {
		return nil, err
	}
	if len(data) != int(size) {
		return nil, errors.New("wrong decoded Zstandard message length")
	}
	if binary.LittleEndian.Uint32(data[0:4]) == 0 {
		seg0Words := binary.LittleEndian.Uint32(data[4:8])
		if seg0Words > 0 && uint64(8)+uint64(seg0Words)*8 == uint64(size) {
			msg, seg := capnp.NewSingleSegmentMessage(nil)
			arena := msg.Arena.(*capnp.SingleSegmentArena)
			if _, _, err := arena.Allocate(capnp.Size(seg0Words)*8, msg, seg); err != nil {
				msg.Release()
				return nil, err
			}
			if delta {
				decodeDeltaWordsToSeg(seg.Data(), binary.LittleEndian.Uint64(data[0:8]), data[8:])
			} else {
				copy(seg.Data(), data[8:])
			}
			c.limits.apply(msg)
			return msg, nil
		}
	}
	if delta {
		decodeDeltaWords(data)
	}
	return c.decodeMultiSegment(data, size)
}

func (c *zstdCodec) decodeMultiSegment(data []byte, size uint32) (*capnp.Message, error) {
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
	c.limits.apply(msg)
	return msg, nil
}

func (c *zstdCodec) Close() error {
	err := c.ReadWriteCloser.Close()
	c.reader.Lock()
	c.closed = true
	if c.decoder != nil {
		c.decoder.Close()
		c.decoder = nil
	}
	if c.r != nil {
		putBufioReader(c.r)
		c.r = nil
	}
	c.reader.Unlock()
	c.writer.Lock()
	if c.enc != nil {
		zstdEncoderPool.Put(c.enc)
		c.enc = nil
	}
	if c.shortEnc != nil {
		zstdShortEncoderPool.Put(c.shortEnc)
		c.shortEnc = nil
	}
	c.writer.Unlock()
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
		n, last := zstdBlockSize(data)
		if n < 0 || len(data) < 3+n {
			return false
		}
		data = data[3+n:]
		if last {
			if h.HasCheckSum {
				return len(data) == 4
			}
			return len(data) == 0
		}
	}
	return false
}

var nativeLittleEndian = func() bool {
	var v uint16 = 1
	return *(*byte)(unsafe.Pointer(&v)) == 1
}()

type deltaEntry struct {
	word uint64
	pos  uintptr
}

func deltaWords(dst, src []byte, decode bool) {
	if decode {
		if len(src) == 0 {
			return
		}
		if &dst[0] != &src[0] {
			copy(dst, src)
		}
		decodeDeltaWords(dst[:len(src)])
		return
	}
	encodeDeltaWords(dst, src)
}

func encodeDeltaWords(dst, src []byte) {
	n := len(src)
	if n == 0 {
		return
	}
	_ = dst[n-1]
	_ = src[n-1]
	var table [1 << facts.CapnpZstdDeltaBits]deltaEntry
	var stride uintptr
	if nativeLittleEndian {
		srcBase := unsafe.Pointer(&src[0])
		dstBase := unsafe.Pointer(&dst[0])
		end := uintptr(n)
		var off uintptr
		for ; off < end; off += 8 {
			word := *(*uint64)(unsafe.Add(srcBase, off))
			*(*uint64)(unsafe.Add(dstBase, off)) = word
			e := &table[(uint32(word^word>>32)*facts.CapnpZstdDeltaHash)>>(32-facts.CapnpZstdDeltaBits)]
			if e.word == word && word != 0 {
				stride = off - e.pos
				e.pos = off
				off += 8
				break
			}
			e.word = word
			e.pos = off
		}
		for ; off < end; off += 8 {
			word := *(*uint64)(unsafe.Add(srcBase, off))
			*(*uint64)(unsafe.Add(dstBase, off)) = word - *(*uint64)(unsafe.Add(srcBase, off-stride))
			e := &table[(uint32(word^word>>32)*facts.CapnpZstdDeltaHash)>>(32-facts.CapnpZstdDeltaBits)]
			if e.word == word && word != 0 {
				stride = off - e.pos
			} else {
				e.word = word
			}
			e.pos = off
		}
		return
	}
	for i := 0; i < n; i += 8 {
		word := binary.LittleEndian.Uint64(src[i:])
		var prediction uint64
		if stride != 0 {
			prediction = binary.LittleEndian.Uint64(src[i-int(stride):])
		}
		binary.LittleEndian.PutUint64(dst[i:], word-prediction)
		e := &table[(uint32(word^word>>32)*facts.CapnpZstdDeltaHash)>>(32-facts.CapnpZstdDeltaBits)]
		if e.word == word && word != 0 {
			stride = uintptr(i) - e.pos
		}
		e.word = word
		e.pos = uintptr(i)
	}
}

func encodeDeltaWordsSeg(dst []byte, segHdr uint64, segData []byte) {
	n := 8 + len(segData)
	_ = dst[n-1]
	var table [1 << facts.CapnpZstdDeltaBits]deltaEntry
	binary.LittleEndian.PutUint64(dst[0:], segHdr)
	slot0 := (uint32(segHdr^segHdr>>32) * facts.CapnpZstdDeltaHash) >> (32 - facts.CapnpZstdDeltaBits)
	table[slot0] = deltaEntry{word: segHdr, pos: 0}
	if len(segData) == 0 {
		return
	}
	_ = segData[len(segData)-1]
	var stride uintptr
	if nativeLittleEndian {
		srcBase := unsafe.Pointer(&segData[0])
		dstBase := unsafe.Pointer(&dst[8])
		end := uintptr(len(segData))
		var off uintptr
		for ; off < end; off += 8 {
			word := *(*uint64)(unsafe.Add(srcBase, off))
			*(*uint64)(unsafe.Add(dstBase, off)) = word
			e := &table[(uint32(word^word>>32)*facts.CapnpZstdDeltaHash)>>(32-facts.CapnpZstdDeltaBits)]
			pos := off + 8
			if e.word == word && word != 0 {
				stride = pos - e.pos
				e.pos = pos
				off += 8
				break
			}
			e.word = word
			e.pos = pos
		}
		for ; off < end; off += 8 {
			word := *(*uint64)(unsafe.Add(srcBase, off))
			*(*uint64)(unsafe.Add(dstBase, off)) = word - *(*uint64)(unsafe.Add(srcBase, off-stride))
			e := &table[(uint32(word^word>>32)*facts.CapnpZstdDeltaHash)>>(32-facts.CapnpZstdDeltaBits)]
			pos := off + 8
			if e.word == word && word != 0 {
				stride = pos - e.pos
			} else {
				e.word = word
			}
			e.pos = pos
		}
		return
	}
	for off := 0; off < len(segData); off += 8 {
		i := off + 8
		word := binary.LittleEndian.Uint64(segData[off:])
		var prediction uint64
		if stride != 0 {
			prediction = binary.LittleEndian.Uint64(segData[off-int(stride):])
		}
		binary.LittleEndian.PutUint64(dst[i:], word-prediction)
		e := &table[(uint32(word^word>>32)*facts.CapnpZstdDeltaHash)>>(32-facts.CapnpZstdDeltaBits)]
		if e.word == word && word != 0 {
			stride = uintptr(i) - e.pos
		}
		e.word = word
		e.pos = uintptr(i)
	}
}

func decodeDeltaWordsToSeg(dst []byte, segHdr uint64, src []byte) {
	if len(src) == 0 {
		return
	}
	_ = dst[len(src)-1]
	_ = src[len(src)-1]
	var table [1 << facts.CapnpZstdDeltaBits]deltaEntry
	slot0 := (uint32(segHdr^segHdr>>32) * facts.CapnpZstdDeltaHash) >> (32 - facts.CapnpZstdDeltaBits)
	table[slot0] = deltaEntry{word: segHdr, pos: 0}
	var stride uintptr
	if nativeLittleEndian {
		srcBase := unsafe.Pointer(&src[0])
		dstBase := unsafe.Pointer(&dst[0])
		end := uintptr(len(src))
		var off uintptr
		for ; off < end; off += 8 {
			word := *(*uint64)(unsafe.Add(srcBase, off))
			*(*uint64)(unsafe.Add(dstBase, off)) = word
			e := &table[(uint32(word^word>>32)*facts.CapnpZstdDeltaHash)>>(32-facts.CapnpZstdDeltaBits)]
			pos := off + 8
			if e.word == word && word != 0 {
				stride = pos - e.pos
				e.pos = pos
				off += 8
				break
			}
			e.word = word
			e.pos = pos
		}
		for ; off < end; off += 8 {
			word := *(*uint64)(unsafe.Add(srcBase, off)) + *(*uint64)(unsafe.Add(dstBase, off-stride))
			*(*uint64)(unsafe.Add(dstBase, off)) = word
			e := &table[(uint32(word^word>>32)*facts.CapnpZstdDeltaHash)>>(32-facts.CapnpZstdDeltaBits)]
			pos := off + 8
			if e.word == word && word != 0 {
				stride = pos - e.pos
			} else {
				e.word = word
			}
			e.pos = pos
		}
		return
	}
	for off := 0; off < len(src); off += 8 {
		i := off + 8
		word := binary.LittleEndian.Uint64(src[off:])
		if stride != 0 {
			word += binary.LittleEndian.Uint64(dst[off-int(stride):])
		}
		binary.LittleEndian.PutUint64(dst[off:], word)
		e := &table[(uint32(word^word>>32)*facts.CapnpZstdDeltaHash)>>(32-facts.CapnpZstdDeltaBits)]
		if e.word == word && word != 0 {
			stride = uintptr(i) - e.pos
		}
		e.word = word
		e.pos = uintptr(i)
	}
}

func decodeDeltaWords(data []byte) {
	n := len(data)
	if n == 0 {
		return
	}
	_ = data[n-1]
	var table [1 << facts.CapnpZstdDeltaBits]deltaEntry
	var stride uintptr
	if nativeLittleEndian {
		base := unsafe.Pointer(&data[0])
		end := uintptr(n)
		var off uintptr
		for ; off < end; off += 8 {
			word := *(*uint64)(unsafe.Add(base, off))
			e := &table[(uint32(word^word>>32)*facts.CapnpZstdDeltaHash)>>(32-facts.CapnpZstdDeltaBits)]
			if e.word == word && word != 0 {
				stride = off - e.pos
				e.pos = off
				off += 8
				break
			}
			e.word = word
			e.pos = off
		}
		for ; off < end; off += 8 {
			word := *(*uint64)(unsafe.Add(base, off)) + *(*uint64)(unsafe.Add(base, off-stride))
			*(*uint64)(unsafe.Add(base, off)) = word
			e := &table[(uint32(word^word>>32)*facts.CapnpZstdDeltaHash)>>(32-facts.CapnpZstdDeltaBits)]
			if e.word == word && word != 0 {
				stride = off - e.pos
			} else {
				e.word = word
			}
			e.pos = off
		}
		return
	}
	for i := 0; i < n; i += 8 {
		word := binary.LittleEndian.Uint64(data[i:])
		if stride != 0 {
			word += binary.LittleEndian.Uint64(data[i-int(stride):])
		}
		binary.LittleEndian.PutUint64(data[i:], word)
		e := &table[(uint32(word^word>>32)*facts.CapnpZstdDeltaHash)>>(32-facts.CapnpZstdDeltaBits)]
		if e.word == word && word != 0 {
			stride = uintptr(i) - e.pos
		}
		e.word = word
		e.pos = uintptr(i)
	}
}

var (
	zstdStreamEncoderPool = sync.Pool{New: func() any {
		e, err := zstd.NewWriter(nil, zstd.WithEncoderLevel(zstd.SpeedDefault), zstd.WithEncoderConcurrency(1), zstd.WithWindowSize(facts.CapnpZstdStreamWindowBytes))
		if err != nil {
			return err
		}
		return e
	}}
	zstdStreamDecoderPool = sync.Pool{New: func() any {
		d, err := zstd.NewReader(nil, zstd.WithDecoderConcurrency(1), zstd.WithDecoderMaxWindow(facts.CapnpZstdStreamWindowBytes))
		if err != nil {
			return err
		}
		return d
	}}
	zstdStreamWriterPool = sync.Pool{New: func() any {
		return bufio.NewWriterSize(nil, 16<<10)
	}}
)

type zstdStream struct {
	input    *bufio.Reader
	output   *bufio.Writer
	decoder  *zstd.Decoder
	encoder  *zstd.Encoder
	messages *capnp.Encoder
	group    bool
	closed   bool
}

func newZstdStream(input *bufio.Reader, w io.Writer) *zstdStream {
	out := zstdStreamWriterPool.Get().(*bufio.Writer)
	out.Reset(w)
	return &zstdStream{input: input, output: out}
}

func (s *zstdStream) encode(msg *capnp.Message, limit int, final bool) error {
	if s.closed || s.output == nil {
		return io.ErrClosedPipe
	}
	size, err := msg.TotalSize()
	if err != nil {
		return err
	}
	if size > uint64(limit) {
		return errors.New("Cap'n Proto message exceeds limit")
	}
	if s.encoder == nil {
		v := zstdStreamEncoderPool.Get()
		if poolErr, ok := v.(error); ok {
			return poolErr
		}
		enc := v.(*zstd.Encoder)
		enc.Reset(s.output)
		s.encoder = enc
		s.messages = capnp.NewEncoder(s.encoder)
	}
	if err := s.messages.Encode(msg); err != nil || s.group {
		return err
	}
	if final {
		if err := s.encoder.Close(); err != nil {
			return err
		}
		return s.output.Flush()
	}
	return s.flush()
}

func (s *zstdStream) flush() error {
	if s.closed || s.encoder == nil || s.output == nil {
		return nil
	}
	if err := s.encoder.Flush(); err != nil {
		return err
	}
	return s.output.Flush()
}

func (s *zstdStream) closeWriter() {
	s.closed = true
	if s.encoder != nil {
		s.encoder.Reset(nil)
		zstdStreamEncoderPool.Put(s.encoder)
		s.encoder = nil
		s.messages = nil
	}
	if s.output != nil {
		s.output.Reset(nil)
		zstdStreamWriterPool.Put(s.output)
		s.output = nil
	}
}

func (s *zstdStream) closeReader() {
	if s.decoder != nil {
		if s.decoder.Reset(nil) == nil {
			zstdStreamDecoderPool.Put(s.decoder)
		} else {
			s.decoder.Close()
		}
		s.decoder = nil
	}
}

func (s *zstdStream) Read(p []byte) (int, error) {
	if s.decoder == nil {
		var h zstd.Header
		for n := 4; ; n++ {
			b, err := s.input.Peek(n)
			if err != nil {
				return 0, err
			}
			err = h.Decode(b)
			if err == io.ErrUnexpectedEOF {
				continue
			}
			if err != nil || h.Skippable || h.DictionaryID != 0 || h.WindowSize > facts.CapnpZstdStreamWindowBytes || h.SingleSegment && h.FrameContentSize > facts.CapnpZstdStreamWindowBytes {
				return 0, errors.New("invalid Zstandard stream header")
			}
			break
		}
		frame := &zstdFrameReader{input: s.input, remaining: h.HeaderSize, checksum: h.HasCheckSum}
		v := zstdStreamDecoderPool.Get()
		if poolErr, ok := v.(error); ok {
			return 0, poolErr
		}
		d := v.(*zstd.Decoder)
		if err := d.Reset(frame); err != nil {
			d.Close()
			return 0, err
		}
		s.decoder = d
	}
	return s.decoder.Read(p)
}

// The decoder accepts concatenated frames. Expose only the first RFC 8878 frame.
type zstdFrameReader struct {
	input          *bufio.Reader
	remaining      int
	last, checksum bool
}

func (r *zstdFrameReader) Read(p []byte) (int, error) {
	if r.remaining == 0 {
		if r.last {
			if _, err := r.input.Peek(1); err != nil {
				return 0, err
			}
			return 0, errors.New("data after Zstandard frame")
		}
		b, err := r.input.Peek(3)
		if err != nil {
			return 0, err
		}
		n, last := zstdBlockSize(b)
		if n < 0 {
			return 0, errors.New("invalid Zstandard block")
		}
		r.remaining = 3 + n
		r.last = last
		if last && r.checksum {
			r.remaining += 4
		}
	}
	n, err := r.input.Read(p[:min(len(p), r.remaining)])
	r.remaining -= n
	return n, err
}

func zstdBlockSize(data []byte) (int, bool) {
	header := uint32(data[0]) | uint32(data[1])<<8 | uint32(data[2])<<16
	n := int(header >> 3)
	switch (header >> 1) & 3 {
	case 1:
		n = 1
	case 3:
		n = -1
	}
	return n, header&1 != 0
}
