package capnpapi

import (
	"encoding/binary"
	"errors"
	"math"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"
	"unsafe"

	capnp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/record"
)

type codecKey struct {
	name string
	typ  reflect.Type
}

type fieldKind uint8

const (
	kindStruct fieldKind = iota
	kindSlice
	kindString
	kindEnum
	kindBool
	kindInt
	kindInt64
	kindFloat64
)

type recordCodec struct {
	typ         reflect.Type
	goSize      uintptr
	size        capnp.ObjectSize
	dataWords   uint16
	ptrCount    uint16
	structBytes int
	fields      []recordField
	textOffsets []textFieldOffset
	optInt64s   int
	optInts     int
	optFloat64s int
	optBools    int
	optStrings  int
	hasOptPtrs  bool
}

type textFieldOffset struct {
	byteOffset  uintptr
	validOffset uintptr
	isPointer   bool
	isNullable  bool
}

type recordField struct {
	index       int
	byteOffset  uintptr
	validOffset uintptr
	sliceType   reflect.Type
	offset      uint16
	kind        fieldKind
	isPointer   bool
	isNullable  bool
	variants    []string
	presence    *capnp.BitOffset
	child       *recordCodec
}

func (b *Bindings) codec(name string, t reflect.Type) *recordCodec {
	if t == nil || t.Kind() != reflect.Struct {
		return nil
	}
	key := codecKey{name, t}
	if v, ok := b.codecs.Load(key); ok {
		return v.(*recordCodec)
	}
	c := b.compileRecord(name, t, make(map[reflect.Type]bool))
	b.codecs.Store(key, c)
	return c
}

func (b *Bindings) compileRecord(name string, t reflect.Type, seen map[reflect.Type]bool) *recordCodec {
	l, ok := b.types[name]
	if !ok || l.Mode != "" || l.Tag != nil || seen[t] {
		return nil
	}
	index := record.Fields(t)
	if len(index) == 0 || len(index) != len(l.Fields) {
		return nil
	}
	seen[t] = true
	defer delete(seen, t)
	sz := l.size()
	c := &recordCodec{
		typ:         t,
		goSize:      t.Size(),
		size:        sz,
		dataWords:   l.Words,
		ptrCount:    l.Pointers,
		structBytes: int(sz.DataSize) + int(sz.PointerCount)*8,
	}
	for _, f := range l.Fields {
		i, ok := index[f.Key]
		if !ok || f.Extra || !(f.Optional || f.Nullable) && f.Presence != nil || f.Offset > math.MaxUint16 {
			return nil
		}
		sf := t.Field(i)
		ft := sf.Type
		x := recordField{
			index:      i,
			byteOffset: sf.Offset,
			offset:     uint16(f.Offset),
			variants:   b.enums[f.Type],
			presence:   f.Presence,
		}
		if elem, valOff, validOff, isNull := record.NullableLayout(ft); isNull {
			if !f.Nullable {
				return nil
			}
			x.isNullable = true
			x.byteOffset = sf.Offset + valOff
			x.validOffset = sf.Offset + validOff
			ft = elem
			if ft.Kind() == reflect.Pointer || ft.Kind() == reflect.Slice {
				return nil
			}
		} else if f.Optional {
			if ft.Kind() != reflect.Pointer || (f.Presence == nil) != (f.Type == "Text") {
				return nil
			}
			x.isPointer = true
			ft = ft.Elem()
			if ft.Kind() == reflect.Struct || ft.Kind() == reflect.Slice {
				return nil
			}
		} else if f.Nullable {
			return nil
		}
		if ft.Kind() != reflect.Struct && reflect.PointerTo(ft).NumMethod() != 0 {
			return nil
		}
		switch ft.Kind() {
		case reflect.Slice:
			x.kind = kindSlice
			x.sliceType = ft
			x.child = b.compileRecord(listElement(f.Type), ft.Elem(), seen)
			if x.child == nil {
				return nil
			}
		case reflect.Struct:
			if x.isNullable && f.Presence != nil {
				return nil
			}
			x.kind = kindStruct
			x.child = b.compileRecord(f.Type, ft, seen)
			if x.child == nil {
				return nil
			}
			c.optInt64s += x.child.optInt64s
			c.optInts += x.child.optInts
			c.optFloat64s += x.child.optFloat64s
			c.optBools += x.child.optBools
			c.optStrings += x.child.optStrings
		case reflect.String:
			if f.Type == "Text" {
				if x.isNullable && f.Presence != nil {
					return nil
				}
				x.kind = kindString
				c.textOffsets = append(c.textOffsets, textFieldOffset{byteOffset: x.byteOffset, validOffset: x.validOffset, isPointer: x.isPointer, isNullable: x.isNullable})
				if x.isPointer {
					c.optStrings++
				}
			} else if x.variants != nil {
				if x.isNullable && f.Presence == nil {
					return nil
				}
				x.kind = kindEnum
				if x.isPointer {
					c.optStrings++
				}
			} else {
				return nil
			}
		case reflect.Bool:
			if f.Type != "Bool" || (x.isNullable && f.Presence == nil) {
				return nil
			}
			x.kind = kindBool
			if x.isPointer {
				c.optBools++
			}
		case reflect.Int:
			if f.Type != "Int64" || (x.isNullable && f.Presence == nil) {
				return nil
			}
			x.kind = kindInt
			if x.isPointer {
				c.optInts++
			}
		case reflect.Int64:
			if f.Type != "Int64" || (x.isNullable && f.Presence == nil) {
				return nil
			}
			x.kind = kindInt64
			if x.isPointer {
				c.optInt64s++
			}
		case reflect.Float64:
			if f.Type != "Float64" || (x.isNullable && f.Presence == nil) {
				return nil
			}
			x.kind = kindFloat64
			if x.isPointer {
				c.optFloat64s++
			}
		default:
			return nil
		}
		c.fields = append(c.fields, x)
	}
	c.hasOptPtrs = c.optInt64s > 0 || c.optInts > 0 || c.optFloat64s > 0 || c.optBools > 0 || c.optStrings > 0
	return c
}

func (m *boundMethod) resultCodec(t reflect.Type) *recordCodec {
	l := m.types[m.Result]
	if l.Tag == nil || *l.Tag != 0 || len(l.Fields) == 0 {
		return nil
	}
	f := l.Fields[0]
	if f.Key != "value" || f.Arm == nil || *f.Arm != 0 || f.Offset != 0 {
		return nil
	}
	return m.codec(f.Type, t)
}

func (m *boundMethod) supportsResult(t reflect.Type) bool { return m.resultCodec(t) != nil }

func valuePtr(v reflect.Value) unsafe.Pointer {
	if v.CanAddr() {
		return v.Addr().UnsafePointer()
	}
	cp := reflect.New(v.Type())
	cp.Elem().Set(v)
	return cp.UnsafePointer()
}

func alignedTextSize(n int) int {
	return (n + 8) &^ 7
}

func (c *recordCodec) measure(base unsafe.Pointer) (int, error) {
	extra, err := c.measureExtra(base)
	if err != nil {
		return 0, err
	}
	return c.structBytes + extra, nil
}

func (c *recordCodec) measureExtra(base unsafe.Pointer) (int, error) {
	total := 0
	for j := range c.fields {
		f := &c.fields[j]
		if f.isNullable && !*(*bool)(unsafe.Add(base, f.validOffset)) {
			continue
		}
		p := unsafe.Add(base, f.byteOffset)
		if f.isPointer {
			p = *(*unsafe.Pointer)(p)
			if p == nil {
				continue
			}
		}
		switch f.kind {
		case kindString:
			s := *(*string)(p)
			if len(s) >= (1<<29)-1 {
				return 0, errors.New("text too large")
			}
			total += alignedTextSize(len(s))
		case kindStruct:
			n, err := f.child.measure(p)
			if err != nil {
				return 0, err
			}
			total += n
		case kindSlice:
			s := reflect.NewAt(f.sliceType, p).Elem()
			if s.IsNil() || s.Len() > math.MaxInt32 {
				return 0, errors.New("invalid list")
			}
			count := s.Len()
			total += 8 + count*f.child.structBytes
			if count > 0 {
				elemBase := s.UnsafePointer()
				stride := f.child.goSize
				for i := range count {
					n, err := f.child.measureExtra(unsafe.Add(elemBase, uintptr(i)*stride))
					if err != nil {
						return 0, err
					}
					total += n
				}
			}
		}
	}
	return total, nil
}

func putStructPtr(buf []byte, ptrOff, targetOff int, dataWords, ptrCount uint16) {
	offsetWords := (targetOff-ptrOff)/8 - 1
	binary.LittleEndian.PutUint64(buf[ptrOff:], uint64(uint32(int32(offsetWords))<<2)|uint64(dataWords)<<32|uint64(ptrCount)<<48)
}

func putTextPtr(buf []byte, ptrOff, targetOff, textLen int) {
	const byteList = 1 | 2<<32
	offsetWords := (targetOff-ptrOff)/8 - 1
	binary.LittleEndian.PutUint64(buf[ptrOff:], byteList|uint64(uint32(int32(offsetWords))<<2)|uint64(textLen+1)<<35)
}

func putCompositeListPtr(buf []byte, ptrOff, tagOff, wordCount int) {
	const compList = 1 | 7<<32
	offsetWords := (tagOff-ptrOff)/8 - 1
	binary.LittleEndian.PutUint64(buf[ptrOff:], compList|uint64(uint32(int32(offsetWords))<<2)|uint64(wordCount)<<35)
}

func putCompositeTag(buf []byte, tagOff, count int, dataWords, ptrCount uint16) {
	binary.LittleEndian.PutUint64(buf[tagOff:], uint64(uint32(int32(count))<<2)|uint64(dataWords)<<32|uint64(ptrCount)<<48)
}

func writeTextInto(buf []byte, ptrOff, cur int, text string) int {
	n := alignedTextSize(len(text))
	putTextPtr(buf, ptrOff, cur, len(text))
	copy(buf[cur:], text)
	clear(buf[cur+len(text) : cur+n])
	return cur + n
}

func (c *recordCodec) writeInto(buf []byte, structOff, cur int, base unsafe.Pointer) (int, error) {
	ptrBase := structOff + int(c.dataWords)*8
	for j := range c.fields {
		f := &c.fields[j]
		if f.isNullable {
			if !*(*bool)(unsafe.Add(base, f.validOffset)) {
				continue
			}
			if f.presence != nil {
				bit := int(*f.presence)
				buf[structOff+bit/8] |= 1 << (uint(bit) & 7)
			}
		}
		p := unsafe.Add(base, f.byteOffset)
		if f.isPointer {
			p = *(*unsafe.Pointer)(p)
			if p == nil {
				continue
			}
			if f.presence != nil {
				bit := int(*f.presence)
				buf[structOff+bit/8] |= 1 << (uint(bit) & 7)
			}
		}
		switch f.kind {
		case kindInt64:
			binary.LittleEndian.PutUint64(buf[structOff+int(f.offset)*8:], uint64(*(*int64)(p)))
		case kindInt:
			binary.LittleEndian.PutUint64(buf[structOff+int(f.offset)*8:], uint64(*(*int)(p)))
		case kindFloat64:
			n := *(*float64)(p)
			if math.IsNaN(n) || math.IsInf(n, 0) {
				return 0, errors.New("nonfinite number")
			}
			binary.LittleEndian.PutUint64(buf[structOff+int(f.offset)*8:], math.Float64bits(n))
		case kindBool:
			if *(*bool)(p) {
				bit := int(f.offset)
				buf[structOff+bit/8] |= 1 << (uint(bit) & 7)
			}
		case kindEnum:
			str := *(*string)(p)
			n := slices.Index(f.variants, str)
			if n < 0 {
				return 0, errors.New("unknown enum value")
			}
			binary.LittleEndian.PutUint16(buf[structOff+int(f.offset)*2:], uint16(n))
		case kindString:
			str := *(*string)(p)
			if !utf8.ValidString(str) {
				return 0, errors.New("invalid text")
			}
			cur = writeTextInto(buf, ptrBase+int(f.offset)*8, cur, str)
		case kindStruct:
			childOff := cur
			cur += f.child.structBytes
			clear(buf[childOff:cur])
			var err error
			cur, err = f.child.writeInto(buf, childOff, cur, p)
			if err != nil {
				return 0, err
			}
			putStructPtr(buf, ptrBase+int(f.offset)*8, childOff, f.child.dataWords, f.child.ptrCount)
		case kindSlice:
			s := reflect.NewAt(f.sliceType, p).Elem()
			if s.IsNil() || s.Len() > math.MaxInt32 {
				return 0, errors.New("invalid list")
			}
			count := s.Len()
			tagOff := cur
			elemStart := tagOff + 8
			elemBytes := count * f.child.structBytes
			cur = elemStart + elemBytes
			putCompositeTag(buf, tagOff, count, f.child.dataWords, f.child.ptrCount)
			clear(buf[elemStart:cur])
			if count > 0 {
				elemBase := s.UnsafePointer()
				goStride := f.child.goSize
				capStride := f.child.structBytes
				for i := range count {
					var err error
					cur, err = f.child.writeInto(buf, elemStart+i*capStride, cur, unsafe.Add(elemBase, uintptr(i)*goStride))
					if err != nil {
						return 0, err
					}
				}
			}
			putCompositeListPtr(buf, ptrBase+int(f.offset)*8, tagOff, elemBytes/8)
		}
	}
	return cur, nil
}

func (c *recordCodec) writeResult(dst capnp.Struct, size capnp.ObjectSize, v reflect.Value) error {
	seg := dst.Segment()
	if arena, ok := seg.Message().Arena.(*capnp.SingleSegmentArena); ok {
		ptrOff := structPointers(dst)
		base := valuePtr(v)
		payloadBytes, err := c.measure(base)
		if err != nil {
			return err
		}
		outcomeBytes := int(size.DataSize) + int(size.PointerCount)*8
		total := outcomeBytes + payloadBytes
		_, addr, err := arena.Allocate(capnp.Size(total), seg.Message(), seg)
		if err != nil {
			return err
		}
		buf := seg.Data()
		outcomeOff := int(addr)
		valOff := outcomeOff + outcomeBytes
		cur := valOff + c.structBytes
		clear(buf[outcomeOff:cur])
		if _, err := c.writeInto(buf, valOff, cur, base); err != nil {
			return err
		}
		putStructPtr(buf, outcomeOff+int(size.DataSize), valOff, c.dataWords, c.ptrCount)
		putStructPtr(buf, ptrOff, outcomeOff, uint16(size.DataSize/8), size.PointerCount)
		return nil
	}
	outcome, err := capnp.NewStruct(seg, size)
	if err != nil {
		return err
	}
	if err = c.writePointer(outcome, 0, v); err != nil {
		return err
	}
	return dst.SetPtr(0, outcome.ToPtr())
}

func (c *recordCodec) writePointer(dst capnp.Struct, i uint16, v reflect.Value) error {
	seg := dst.Segment()
	if arena, ok := seg.Message().Arena.(*capnp.SingleSegmentArena); ok && i < dst.Size().PointerCount {
		ptrOff := structPointers(dst) + int(i)*8
		base := valuePtr(v)
		total, err := c.measure(base)
		if err != nil {
			return err
		}
		_, addr, err := arena.Allocate(capnp.Size(total), seg.Message(), seg)
		if err != nil {
			return err
		}
		buf := seg.Data()
		childOff := int(addr)
		cur := childOff + c.structBytes
		clear(buf[childOff:cur])
		if _, err := c.writeInto(buf, childOff, cur, base); err != nil {
			return err
		}
		putStructPtr(buf, ptrOff, childOff, c.dataWords, c.ptrCount)
		return nil
	}
	s, err := capnp.NewStruct(seg, c.size)
	if err != nil {
		return err
	}
	if err = c.write(s, v, structPointers(s)); err != nil {
		return err
	}
	return dst.SetPtr(i, s.ToPtr())
}

func (c *recordCodec) write(s capnp.Struct, v reflect.Value, pointerBase int) error {
	for j := range c.fields {
		f := &c.fields[j]
		x := v.Field(f.index)
		i := f.offset
		if f.isNullable {
			if !x.Field(1).Bool() {
				continue
			}
			if f.presence != nil {
				s.SetBit(*f.presence, true)
			}
			x = x.Field(0)
		} else if x.Kind() == reflect.Pointer {
			if x.IsNil() {
				continue
			}
			if f.presence != nil {
				s.SetBit(*f.presence, true)
			}
			x = x.Elem()
		}
		switch x.Kind() {
		case reflect.Struct:
			if err := f.child.writePointer(s, i, x); err != nil {
				return err
			}
		case reflect.Slice:
			if x.IsNil() || x.Len() > math.MaxInt32 {
				return errors.New("invalid list")
			}
			list, err := capnp.NewCompositeList(s.Segment(), f.child.size, int32(x.Len()))
			if err != nil {
				return err
			}
			start, stride := listPointers(list, f.child.size)
			for j := range x.Len() {
				if err = f.child.write(list.Struct(j), x.Index(j), start+j*stride); err != nil {
					return err
				}
			}
			if err = s.SetPtr(i, list.ToPtr()); err != nil {
				return err
			}
		case reflect.String:
			str := x.String()
			if !utf8.ValidString(str) {
				return errors.New("invalid text")
			}
			if f.variants != nil {
				n := slices.Index(f.variants, str)
				if n < 0 {
					return errors.New("unknown enum value")
				}
				s.SetUint16(capnp.DataOffset(i)*2, uint16(n))
			} else if err := writeRecordText(s, pointerBase, i, str); err != nil {
				return err
			}
		case reflect.Int, reflect.Int64:
			s.SetUint64(capnp.DataOffset(i)*8, uint64(x.Int()))
		case reflect.Float64:
			n := x.Float()
			if math.IsNaN(n) || math.IsInf(n, 0) {
				return errors.New("nonfinite number")
			}
			s.SetUint64(capnp.DataOffset(i)*8, math.Float64bits(n))
		case reflect.Bool:
			s.SetBit(capnp.BitOffset(i), x.Bool())
		}
	}
	return nil
}

type scalarSlabs struct {
	capInt64s   int
	capInts     int
	capFloat64s int
	capBools    int
	capStrings  int
	int64s      []int64
	ints        []int
	float64s    []float64
	bools       []bool
	strings     []string
}

func (s *scalarSlabs) init(n int, c *recordCodec) {
	s.capInt64s = n * c.optInt64s
	s.capInts = n * c.optInts
	s.capFloat64s = n * c.optFloat64s
	s.capBools = n * c.optBools
	s.capStrings = n * c.optStrings
}

func (s *scalarSlabs) allocInt64(v int64) *int64 {
	if s != nil && s.capInt64s > 0 {
		if s.int64s == nil {
			s.int64s = make([]int64, 0, s.capInt64s)
		}
		if len(s.int64s) < cap(s.int64s) {
			i := len(s.int64s)
			s.int64s = append(s.int64s, v)
			return &s.int64s[i]
		}
	}
	p := new(int64)
	*p = v
	return p
}

func (s *scalarSlabs) allocInt(v int) *int {
	if s != nil && s.capInts > 0 {
		if s.ints == nil {
			s.ints = make([]int, 0, s.capInts)
		}
		if len(s.ints) < cap(s.ints) {
			i := len(s.ints)
			s.ints = append(s.ints, v)
			return &s.ints[i]
		}
	}
	p := new(int)
	*p = v
	return p
}

func (s *scalarSlabs) allocFloat64(v float64) *float64 {
	if s != nil && s.capFloat64s > 0 {
		if s.float64s == nil {
			s.float64s = make([]float64, 0, s.capFloat64s)
		}
		if len(s.float64s) < cap(s.float64s) {
			i := len(s.float64s)
			s.float64s = append(s.float64s, v)
			return &s.float64s[i]
		}
	}
	p := new(float64)
	*p = v
	return p
}

func (s *scalarSlabs) allocBool(v bool) *bool {
	if s != nil && s.capBools > 0 {
		if s.bools == nil {
			s.bools = make([]bool, 0, s.capBools)
		}
		if len(s.bools) < cap(s.bools) {
			i := len(s.bools)
			s.bools = append(s.bools, v)
			return &s.bools[i]
		}
	}
	p := new(bool)
	*p = v
	return p
}

func (s *scalarSlabs) allocString(v string) *string {
	if s != nil && s.capStrings > 0 {
		if s.strings == nil {
			s.strings = make([]string, 0, s.capStrings)
		}
		if len(s.strings) < cap(s.strings) {
			i := len(s.strings)
			s.strings = append(s.strings, v)
			return &s.strings[i]
		}
	}
	p := new(string)
	*p = v
	return p
}

var (
	errRawBounds    = errors.New("read pointer: address out of bounds")
	errRawDepth     = errors.New("read pointer: depth limit reached")
	errRawReadLimit = errors.New("read pointer: read traversal limit reached")
)

func rawReadStructPtr(buf []byte, paddr, depth int, limit *int64) (off, dw, pc int, fallback bool, err error) {
	if paddr < 0 || paddr+8 > len(buf) {
		return 0, 0, 0, false, errRawBounds
	}
	val := binary.LittleEndian.Uint64(buf[paddr:])
	if val == 0 {
		return -1, 0, 0, false, nil
	}
	if val&3 != 0 {
		return 0, 0, 0, true, nil
	}
	if depth <= 0 {
		return 0, 0, 0, false, errRawDepth
	}
	offWords := int64(int32(val) >> 2)
	target := int64(paddr) + 8 + offWords*8
	dw = int(uint16(val >> 32))
	pc = int(uint16(val >> 48))
	total := int64(dw+pc) * 8
	if target < 0 || target+total > int64(len(buf)) {
		return 0, 0, 0, false, errRawBounds
	}
	charge := max(total, 8)
	*limit -= charge
	if *limit < 0 {
		return 0, 0, 0, false, errRawReadLimit
	}
	return int(target), dw, pc, false, nil
}

func rawReadTextBytes(buf []byte, paddr, depth int, limit *int64) (text []byte, fallback bool, err error) {
	if uint(paddr)+8 > uint(len(buf)) {
		return nil, false, errRawBounds
	}
	val := binary.LittleEndian.Uint64(buf[paddr:])
	if val == 0 {
		return nil, false, nil
	}
	if val&3 != 1 || (val>>32)&7 != 2 {
		return nil, true, nil
	}
	if depth <= 0 {
		return nil, false, errRawDepth
	}
	target := int64(paddr) + 8 + int64(int32(val)>>2)*8
	n := int64(val >> 35)
	if target < 0 || target+n > int64(len(buf)) {
		return nil, false, errRawBounds
	}
	*limit -= n
	if *limit < 0 {
		return nil, false, errRawReadLimit
	}
	if n == 0 || buf[target+n-1] != 0 {
		return nil, false, nil
	}
	return buf[target : target+n-1], false, nil
}

func rawReadCompositeList(buf []byte, paddr, depth int, limit *int64) (elemAddr, count, elemDW, elemPC int, fallback bool, err error) {
	if paddr < 0 || paddr+8 > len(buf) {
		return 0, 0, 0, 0, false, errRawBounds
	}
	val := binary.LittleEndian.Uint64(buf[paddr:])
	if val == 0 {
		return 0, 0, 0, 0, false, nil
	}
	if val&3 != 1 || (val>>32)&7 != 7 {
		return 0, 0, 0, 0, true, nil
	}
	if depth <= 0 {
		return 0, 0, 0, 0, false, errRawDepth
	}
	offWords := int64(int32(val) >> 2)
	tagAddr := int64(paddr) + 8 + offWords*8
	wordCount := int64(val >> 35)
	totalBytes := (wordCount + 1) * 8
	if tagAddr < 0 || tagAddr+totalBytes > int64(len(buf)) {
		return 0, 0, 0, 0, false, errRawBounds
	}
	tag := binary.LittleEndian.Uint64(buf[tagAddr:])
	if tag&3 != 0 {
		return 0, 0, 0, 0, true, nil
	}
	count = int(int32(tag) >> 2)
	elemDW = int(uint16(tag >> 32))
	elemPC = int(uint16(tag >> 48))
	stride := int64(elemDW+elemPC) * 8
	contentAddr := tagAddr + 8
	if count < 0 || int64(count)*int64(elemDW+elemPC) > wordCount || contentAddr+int64(count)*stride > int64(len(buf)) {
		return 0, 0, 0, 0, false, errRawBounds
	}
	charge := max(int64(count)*max(stride, 8), 8)
	*limit -= charge
	if *limit < 0 {
		return 0, 0, 0, 0, false, errRawReadLimit
	}
	return int(contentAddr), count, elemDW, elemPC, false, nil
}

func resolveRPCStruct(s capnp.Struct, rpcKind uint16) (buf []byte, off, dw, pc, depth int, limit int64, ok bool) {
	msg := s.Message()
	if msg == nil || msg.NumSegments() != 1 {
		return nil, 0, 0, 0, 0, 0, false
	}
	seg, err := msg.Segment(0)
	if err != nil {
		return nil, 0, 0, 0, 0, 0, false
	}
	buf = seg.Data()
	depth = int(msg.DepthLimit)
	if depth == 0 {
		depth = 64
	}
	limit = int64(msg.TraverseLimit)
	if limit == 0 {
		limit = 64 << 20
	}
	mOff, mDW, mPC, fb, err := rawReadStructPtr(buf, 0, depth, &limit)
	if err != nil || fb || mOff < 0 || mDW < 1 || mPC < 1 {
		return nil, 0, 0, 0, 0, 0, false
	}
	if binary.LittleEndian.Uint16(buf[mOff:]) != rpcKind {
		return nil, 0, 0, 0, 0, 0, false
	}
	depth--
	innerOff, innerDW, innerPC, fb, err := rawReadStructPtr(buf, mOff+mDW*8, depth, &limit)
	if err != nil || fb || innerOff < 0 {
		return nil, 0, 0, 0, 0, 0, false
	}
	depth--
	var payloadPtrIdx int
	if rpcKind == 3 {
		if innerDW < 1 || innerPC < 1 || binary.LittleEndian.Uint16(buf[innerOff+6:]) != 0 {
			return nil, 0, 0, 0, 0, 0, false
		}
		payloadPtrIdx = 0
	} else {
		if innerPC < 2 {
			return nil, 0, 0, 0, 0, 0, false
		}
		payloadPtrIdx = 1
	}
	payOff, payDW, payPC, fb, err := rawReadStructPtr(buf, innerOff+innerDW*8+payloadPtrIdx*8, depth, &limit)
	if err != nil || fb || payOff < 0 || payPC < 1 {
		return nil, 0, 0, 0, 0, 0, false
	}
	depth--
	cOff, cDW, cPC, fb, err := rawReadStructPtr(buf, payOff+payDW*8, depth, &limit)
	if err != nil || fb || cOff < 0 {
		return nil, 0, 0, 0, 0, 0, false
	}
	if cDW*8 != int(s.Size().DataSize) || cPC != int(s.Size().PointerCount) {
		return nil, 0, 0, 0, 0, 0, false
	}
	return buf, cOff, cDW, cPC, depth - 1, limit, true
}

func (c *recordCodec) readDirect(buf []byte, off, dataWords, ptrCount, depth int, limit *int64, base unsafe.Pointer, block *listText, slabs *scalarSlabs) (bool, error) {
	dataBytes := dataWords * 8
	ptrBase := off + dataBytes
	for j := range c.fields {
		f := &c.fields[j]
		dst := unsafe.Add(base, f.byteOffset)
		if f.isPointer {
			if f.presence != nil {
				bit := int(*f.presence)
				if bit/8 >= dataBytes || buf[off+bit/8]&(1<<(uint(bit)&7)) == 0 {
					continue
				}
			} else if int(f.offset) >= ptrCount || binary.LittleEndian.Uint64(buf[ptrBase+int(f.offset)*8:]) == 0 {
				continue
			}
			switch f.kind {
			case kindInt64:
				var n int64
				if int(f.offset)*8+8 <= dataBytes {
					n = int64(binary.LittleEndian.Uint64(buf[off+int(f.offset)*8:]))
				}
				*(**int64)(dst) = slabs.allocInt64(n)
			case kindInt:
				var n int64
				if int(f.offset)*8+8 <= dataBytes {
					n = int64(binary.LittleEndian.Uint64(buf[off+int(f.offset)*8:]))
				}
				if strconv.IntSize == 32 && (n < math.MinInt32 || n > math.MaxInt32) {
					return false, errors.New("integer overflow")
				}
				*(**int)(dst) = slabs.allocInt(int(n))
			case kindFloat64:
				var n float64
				if int(f.offset)*8+8 <= dataBytes {
					n = math.Float64frombits(binary.LittleEndian.Uint64(buf[off+int(f.offset)*8:]))
					if math.IsNaN(n) || math.IsInf(n, 0) {
						return false, errors.New("nonfinite number")
					}
				}
				*(**float64)(dst) = slabs.allocFloat64(n)
			case kindBool:
				bit := int(f.offset)
				v := bit/8 < dataBytes && buf[off+bit/8]&(1<<(uint(bit)&7)) != 0
				*(**bool)(dst) = slabs.allocBool(v)
			case kindEnum:
				var n uint16
				if int(f.offset)*2+2 <= dataBytes {
					n = binary.LittleEndian.Uint16(buf[off+int(f.offset)*2:])
				}
				if int(n) >= len(f.variants) {
					return false, errors.New("invalid enum ordinal")
				}
				*(**string)(dst) = slabs.allocString(f.variants[n])
			case kindString:
				text, fb, err := rawReadTextBytes(buf, ptrBase+int(f.offset)*8, depth, limit)
				if err != nil || fb {
					return fb, err
				}
				if !utf8.Valid(text) {
					return false, errors.New("invalid text")
				}
				*(**string)(dst) = slabs.allocString(block.copy(text))
			}
			continue
		}
		if f.isNullable {
			if f.presence != nil {
				bit := int(*f.presence)
				if bit/8 >= dataBytes || buf[off+bit/8]&(1<<(uint(bit)&7)) == 0 {
					continue
				}
			} else if int(f.offset) >= ptrCount || binary.LittleEndian.Uint64(buf[ptrBase+int(f.offset)*8:]) == 0 {
				continue
			}
			*(*bool)(unsafe.Add(base, f.validOffset)) = true
		}
		switch f.kind {
		case kindInt64:
			if int(f.offset)*8+8 <= dataBytes {
				*(*int64)(dst) = int64(binary.LittleEndian.Uint64(buf[off+int(f.offset)*8:]))
			}
		case kindInt:
			if int(f.offset)*8+8 <= dataBytes {
				n := int64(binary.LittleEndian.Uint64(buf[off+int(f.offset)*8:]))
				if strconv.IntSize == 32 && (n < math.MinInt32 || n > math.MaxInt32) {
					return false, errors.New("integer overflow")
				}
				*(*int)(dst) = int(n)
			}
		case kindFloat64:
			if int(f.offset)*8+8 <= dataBytes {
				n := math.Float64frombits(binary.LittleEndian.Uint64(buf[off+int(f.offset)*8:]))
				if math.IsNaN(n) || math.IsInf(n, 0) {
					return false, errors.New("nonfinite number")
				}
				*(*float64)(dst) = n
			}
		case kindBool:
			bit := int(f.offset)
			*(*bool)(dst) = bit/8 < dataBytes && buf[off+bit/8]&(1<<(uint(bit)&7)) != 0
		case kindEnum:
			var n uint16
			if int(f.offset)*2+2 <= dataBytes {
				n = binary.LittleEndian.Uint16(buf[off+int(f.offset)*2:])
			}
			if int(n) >= len(f.variants) {
				return false, errors.New("invalid enum ordinal")
			}
			*(*string)(dst) = f.variants[n]
		case kindString:
			if int(f.offset) >= ptrCount {
				*(*string)(dst) = ""
				continue
			}
			text, fb, err := rawReadTextBytes(buf, ptrBase+int(f.offset)*8, depth, limit)
			if err != nil || fb {
				return fb, err
			}
			if !utf8.Valid(text) {
				return false, errors.New("invalid text")
			}
			*(*string)(dst) = block.copy(text)
		case kindStruct:
			if int(f.offset) >= ptrCount {
				return false, errors.New("missing record")
			}
			cOff, cDW, cPC, fb, err := rawReadStructPtr(buf, ptrBase+int(f.offset)*8, depth, limit)
			if err != nil || fb {
				return fb, err
			}
			if cOff < 0 {
				return false, errors.New("missing record")
			}
			if fb, err := f.child.readDirect(buf, cOff, cDW, cPC, depth-1, limit, dst, block, slabs); err != nil || fb {
				return fb, err
			}
		case kindSlice:
			if int(f.offset) >= ptrCount {
				reflect.NewAt(f.sliceType, dst).Elem().Set(reflect.MakeSlice(f.sliceType, 0, 0))
				continue
			}
			elemAddr, count, elemDW, elemPC, fb, err := rawReadCompositeList(buf, ptrBase+int(f.offset)*8, depth, limit)
			if err != nil || fb {
				return fb, err
			}
			if count > 0 && elemDW == 0 && elemPC == 0 && len(f.child.fields) > 0 {
				return false, errors.New("missing list record")
			}
			items := reflect.MakeSlice(f.sliceType, count, count)
			if count > 0 {
				itemsPtr := items.UnsafePointer()
				goStride := f.child.goSize
				capStride := (elemDW + elemPC) * 8
				text := block
				var localText listText
				if count > 1 {
					localText.size = min(512, count) * 32
					text = &localText
				}
				var childSlabs *scalarSlabs
				var localSlabs scalarSlabs
				if count > 1 && f.child.hasOptPtrs {
					localSlabs.init(count, f.child)
					childSlabs = &localSlabs
				}
				for idx := range count {
					if fb, err := f.child.readDirect(buf, elemAddr+idx*capStride, elemDW, elemPC, depth-1, limit, unsafe.Add(itemsPtr, uintptr(idx)*goStride), text, childSlabs); err != nil || fb {
						return fb, err
					}
				}
			}
			reflect.NewAt(f.sliceType, dst).Elem().Set(items)
		}
	}
	return false, nil
}

func (c *recordCodec) readPointer(s capnp.Struct, v reflect.Value) error {
	p, err := s.Ptr(0)
	if err != nil {
		return err
	}
	return c.read(p.Struct(), v, nil)
}

type listText struct {
	recent *[32]string
	buf    strings.Builder
	size   int
}

func (b *listText) copy(src []byte) string {
	n := len(src)
	if b == nil || n < 2 || n > b.size {
		return string(src)
	}
	slot := (n ^ int(src[0]) ^ int(src[n-1])) & 31
	if b.recent != nil {
		if text := b.recent[slot]; len(text) == n && text[n-2] == src[n-2] && text == string(src) {
			return text
		}
	}
	if b.buf.Cap()-b.buf.Len() < n {
		b.buf.Reset()
		b.buf.Grow(b.size)
	}
	start := b.buf.Len()
	b.buf.Write(src)
	text := b.buf.String()[start:]
	if b.recent != nil {
		b.recent[slot] = text
	}
	return text
}

func (c *recordCodec) read(s capnp.Struct, v reflect.Value, block *listText) error {
	if !s.IsValid() {
		return errors.New("missing record")
	}
	for j := range c.fields {
		f := &c.fields[j]
		x := v.Field(f.index)
		i := f.offset
		if f.isNullable {
			if f.presence != nil {
				if !s.Bit(*f.presence) {
					continue
				}
			} else if !s.HasPtr(i) {
				continue
			}
			x.Field(1).SetBool(true)
			x = x.Field(0)
		} else if x.Kind() == reflect.Pointer {
			if f.presence != nil {
				if !s.Bit(*f.presence) {
					continue
				}
			} else if !s.HasPtr(i) {
				continue
			}
			x.Set(reflect.New(x.Type().Elem()))
			x = x.Elem()
		}
		switch x.Kind() {
		case reflect.Int, reflect.Int64:
			n := int64(s.Uint64(capnp.DataOffset(i) * 8))
			if x.OverflowInt(n) {
				return errors.New("integer overflow")
			}
			x.SetInt(n)
		case reflect.Float64:
			n := math.Float64frombits(s.Uint64(capnp.DataOffset(i) * 8))
			if math.IsNaN(n) || math.IsInf(n, 0) {
				return errors.New("nonfinite number")
			}
			x.SetFloat(n)
		case reflect.Bool:
			x.SetBool(s.Bit(capnp.BitOffset(i)))
		default:
			if f.variants != nil {
				n := s.Uint16(capnp.DataOffset(i) * 2)
				if int(n) >= len(f.variants) {
					return errors.New("invalid enum ordinal")
				}
				x.SetString(f.variants[n])
				continue
			}
			p, err := s.Ptr(i)
			if err != nil {
				return err
			}
			switch x.Kind() {
			case reflect.String:
				text := p.TextBytes()
				if !utf8.Valid(text) {
					return errors.New("invalid text")
				}
				x.SetString(block.copy(text))
			case reflect.Struct:
				if err = f.child.read(p.Struct(), x, block); err != nil {
					return err
				}
			case reflect.Slice:
				list := p.List()
				if list.Len() > 0 && list.Struct(0).Size() == (capnp.ObjectSize{}) && len(f.child.fields) > 0 {
					return errors.New("missing list record")
				}
				items := reflect.MakeSlice(x.Type(), list.Len(), list.Len())
				text := block
				if list.Len() > 1 {
					text = &listText{size: min(512, list.Len()) * 32}
				}
				for j := range list.Len() {
					if err = f.child.read(list.Struct(j), items.Index(j), text); err != nil {
						return err
					}
				}
				x.Set(items)
			}
		}
	}
	return nil
}

func structPointers(s capnp.Struct) int {
	return len(s.Segment().Data()) - int(s.Size().PointerCount)*8
}

func listPointers(list capnp.List, size capnp.ObjectSize) (int, int) {
	stride := int(size.DataSize) + int(size.PointerCount)*8
	return len(list.Segment().Data()) - stride*list.Len() + int(size.DataSize), stride
}

func writeRecordText(s capnp.Struct, pointerBase int, i uint16, text string) error {
	if len(text) >= (1<<29)-1 {
		return errors.New("text too large")
	}
	if i >= s.Size().PointerCount {
		return errors.New("invalid pointer field")
	}
	seg := s.Segment()
	arena, ok := seg.Message().Arena.(*capnp.SingleSegmentArena)
	if !ok {
		return s.SetNewText(i, text)
	}
	n := alignedTextSize(len(text))
	_, addr, err := arena.Allocate(capnp.Size(n), seg.Message(), seg)
	if err != nil {
		return err
	}
	p := pointerBase + int(i)*8
	buf := seg.Data()
	putTextPtr(buf, p, int(addr), len(text))
	copy(buf[addr:], text)
	clear(buf[int(addr)+len(text) : int(addr)+n])
	return nil
}
