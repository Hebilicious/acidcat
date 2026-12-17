package capnpapi

import (
	"encoding/binary"
	"errors"
	"math"
	"reflect"
	"slices"
	"strings"
	"unicode/utf8"

	capnp "capnproto.org/go/capnp/v3"
	"github.com/Hebilicious/acidcat/packages/core-go/internal/record"
)

type codecKey struct {
	name string
	typ  reflect.Type
}

type recordCodec struct {
	size   capnp.ObjectSize
	fields []recordField
	text   []int
}

type recordField struct {
	index    int
	offset   uint16
	variants []string
	presence *capnp.BitOffset
	child    *recordCodec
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
	c := &recordCodec{size: l.size()}
	for _, f := range l.Fields {
		i, ok := index[f.Key]
		if !ok || f.Extra || f.Nullable || !f.Optional && f.Presence != nil || f.Offset > math.MaxUint16 {
			return nil
		}
		ft := t.Field(i).Type
		x := recordField{index: i, offset: uint16(f.Offset), variants: b.enums[f.Type], presence: f.Presence}
		if f.Optional {
			if ft.Kind() != reflect.Pointer || (f.Presence == nil) != (f.Type == "Text") {
				return nil
			}
			ft = ft.Elem()
			if ft.Kind() == reflect.Struct || ft.Kind() == reflect.Slice {
				return nil
			}
		}
		if ft.Kind() != reflect.Struct && reflect.PointerTo(ft).NumMethod() != 0 {
			return nil
		}
		switch ft.Kind() {
		case reflect.Slice:
			x.child = b.compileRecord(listElement(f.Type), ft.Elem(), seen)
			if x.child == nil {
				return nil
			}
		case reflect.Struct:
			x.child = b.compileRecord(f.Type, ft, seen)
			if x.child == nil {
				return nil
			}
		case reflect.String:
			if f.Type != "Text" && x.variants == nil {
				return nil
			}
		case reflect.Bool:
			if f.Type != "Bool" {
				return nil
			}
		case reflect.Int, reflect.Int64:
			if f.Type != "Int64" {
				return nil
			}
		case reflect.Float64:
			if f.Type != "Float64" {
				return nil
			}
		default:
			return nil
		}
		if f.Type == "Text" {
			c.text = append(c.text, i)
		}
		c.fields = append(c.fields, x)
	}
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

func (c *recordCodec) writeResult(dst capnp.Struct, size capnp.ObjectSize, v reflect.Value) error {
	outcome, err := capnp.NewStruct(dst.Segment(), size)
	if err != nil {
		return err
	}
	if err = c.writePointer(outcome, 0, v); err != nil {
		return err
	}
	return dst.SetPtr(0, outcome.ToPtr())
}

func (c *recordCodec) writePointer(dst capnp.Struct, i uint16, v reflect.Value) error {
	s, err := capnp.NewStruct(dst.Segment(), c.size)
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
		if x.Kind() == reflect.Pointer {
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
	if b == nil || len(src) < 2 || len(src) > b.size {
		return string(src)
	}
	slot := (len(src) ^ int(src[0]) ^ int(src[len(src)-1])) & 31
	if b.recent != nil {
		if text := b.recent[slot]; text == string(src) {
			return text
		}
	}
	if b.buf.Cap()-b.buf.Len() < len(src) {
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
		if x.Kind() == reflect.Pointer {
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
	n := (len(text) + 8) &^ 7
	_, addr, err := arena.Allocate(capnp.Size(n), seg.Message(), seg)
	if err != nil {
		return err
	}
	p := pointerBase + int(i)*8
	buf := seg.Data()
	// https://capnproto.org/encoding.html#lists encodes Text as a byte list including the NUL.
	const byteList = 1 | 2<<32
	offsetWords := (int(addr)-p)/8 - 1
	binary.LittleEndian.PutUint64(buf[p:], byteList|uint64(offsetWords)<<2|uint64(len(text)+1)<<35)
	copy(buf[addr:], text)
	clear(buf[int(addr)+len(text) : int(addr)+n])
	return nil
}
