package capnpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"
	"sync"

	acidcat "github.com/Hebilicious/acidcat/packages/core-go"
	capnp "github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/capnp"
	"github.com/Hebilicious/acidcat/packages/core-go/capnpapi/internal/proto"
)

type capabilityBinding struct {
	ID     string `json:"id"`
	Input  string `json:"input"`
	Result string `json:"result"`
}

type Bindings struct {
	codecs  sync.Map
	target  string
	handle  uint64
	hasRPC  bool
	methods []boundMethod
	caps    map[string]capabilityBinding
	types   map[string]layout
	enums   map[string][]string
}

type boundMethod struct {
	ID, Kind, Name, Input, Result, Iface string
	Ordinal                              uint16
	data                                 field
	occLayout                            occurrenceLayout
	method                               capnp.Method
	ifaceID                              uint64
	*Bindings
}

type layout struct {
	Words, Pointers uint16
	Tag             *uint16
	Mode            string
	Fields          []field
	keys            map[string]struct{}
	required        int
}

type field struct {
	Name, Key, Type           string
	Offset                    uint32
	Arm                       *uint16
	Presence                  *capnp.BitOffset
	Optional, Nullable, Extra bool
}

func (l layout) declares(key string) bool {
	_, ok := l.keys[key]
	return ok
}

func (l layout) size() capnp.ObjectSize {
	return capnp.ObjectSize{DataSize: capnp.Size(l.Words) * 8, PointerCount: l.Pointers}
}

// ParseBindings selects one target from the build artifact written by acid-cat generate --capnp --bindings.
func ParseBindings(data []byte, target string) (*Bindings, error) {
	var file struct {
		Services map[string]struct {
			ID      string
			Methods []boundMethod
		}
		Capabilities map[string][]capabilityBinding
		Handle       string
		Types        map[string]layout
		Enums        map[string][]string
	}
	if err := json.Unmarshal(data, &file); err != nil {
		return nil, err
	}
	b := &Bindings{target: target, caps: make(map[string]capabilityBinding), types: file.Types, enums: file.Enums}
	for name, l := range b.types {
		l.keys = make(map[string]struct{}, len(l.Fields))
		for _, f := range l.Fields {
			if !f.Extra {
				l.keys[f.Key] = struct{}{}
				if !f.Optional && f.Arm == nil {
					l.required++
				}
			}
		}
		b.types[name] = l
	}
	if svc, ok := file.Services[target]; ok {
		serviceID, err := strconv.ParseUint(svc.ID, 0, 64)
		if err != nil {
			return nil, err
		}
		handle, err := strconv.ParseUint(file.Handle, 0, 64)
		if err != nil {
			return nil, err
		}
		b.handle = handle
		b.hasRPC = true
		b.methods = svc.Methods
		for i := range b.methods {
			m := &b.methods[i]
			m.Bindings = b
			m.method = capnp.Method{InterfaceID: serviceID, MethodID: m.Ordinal, MethodName: m.Name}
			if m.Kind != "state" && m.Kind != "invoke" {
				m.ifaceID, err = strconv.ParseUint(m.Iface, 0, 64)
				if err != nil {
					return nil, err
				}
			}
			if m.Kind == "event" || m.Kind == "batch" {
				if err := m.bindOccurrence(b.types[m.Result]); err != nil {
					return nil, fmt.Errorf("%s: %w", m.Result, err)
				}
			}
			if _, ok := b.types[m.Result]; !ok {
				return nil, fmt.Errorf("missing layout for %s", m.Result)
			}
			if m.Kind == "invoke" {
				b.caps[m.ID] = capabilityBinding{ID: m.ID, Input: m.Input, Result: m.Result}
			} else if m.Kind == "call" {
				if _, exists := b.caps[m.ID]; !exists {
					b.caps[m.ID] = capabilityBinding{ID: m.ID, Input: m.Input, Result: m.Result}
				}
			}
		}
		return b, nil
	}
	if caps, ok := file.Capabilities[target]; ok {
		for _, capEntry := range caps {
			if _, ok := b.types[capEntry.Result]; !ok {
				return nil, fmt.Errorf("missing layout for %s", capEntry.Result)
			}
			b.caps[capEntry.ID] = capEntry
		}
		return b, nil
	}
	return nil, fmt.Errorf("no Cap'n Proto service for %q", target)
}

func (b *Bindings) find(kind, id string) *boundMethod {
	for i := range b.methods {
		m := &b.methods[i]
		if m.Kind == kind && m.ID == id {
			return m
		}
	}
	return nil
}

func listElement(t string) string {
	if strings.HasPrefix(t, "List(") && strings.HasSuffix(t, ")") {
		return t[5 : len(t)-1]
	}
	return ""
}

func (b *Bindings) writeField(dst capnp.Struct, f field, v any) error {
	i := uint16(f.Offset)
	switch f.Type {
	case "Void":
		if v != nil {
			return errors.New("expected null")
		}
		return nil
	case "Bool":
		if x, ok := v.(bool); ok {
			dst.SetBit(capnp.BitOffset(f.Offset), x)
			return nil
		}
	case "Text":
		if x, ok := v.(string); ok {
			return dst.SetNewText(i, x)
		}
	case "Float64", "Int64":
		if n, ok := v.(int); ok {
			v = float64(n)
		}
		if x, ok := v.(float64); ok && !math.IsInf(x, 0) && !math.IsNaN(x) {
			bits := math.Float64bits(x)
			if f.Type == "Int64" {
				if float64(int64(x)) != x {
					return fmt.Errorf("invalid Int64 for %s", f.Key)
				}
				bits = uint64(int64(x))
			}
			dst.SetUint64(capnp.DataOffset(f.Offset*8), bits)
			return nil
		}
	case "AcidCatCallFailure":
		cf, err := proto.NewCallFailure(dst.Segment())
		if err != nil {
			return err
		}
		failure, _ := v.(*acidcat.CallFailure)
		writeCallFailure(cf, failure)
		return dst.SetPtr(i, cf.ToPtr())
	default:
		if variants, ok := b.enums[f.Type]; ok {
			if x, ok := v.(string); ok {
				if n := slices.Index(variants, x); n >= 0 {
					dst.SetUint16(capnp.DataOffset(f.Offset*2), uint16(n))
					return nil
				}
			}
		} else if t := listElement(f.Type); t != "" {
			l, err := b.writeList(dst.Segment(), t, v)
			if err != nil {
				return err
			}
			return dst.SetPtr(i, l.ToPtr())
		} else if l, ok := b.types[f.Type]; ok {
			child, err := capnp.NewStruct(dst.Segment(), l.size())
			if err != nil {
				return err
			}
			if err := b.writeStruct(child, l, v); err != nil {
				return err
			}
			return dst.SetPtr(i, child.ToPtr())
		}
	}
	return fmt.Errorf("invalid %s for %s", f.Type, f.Key)
}

func jsonArm(v any) string {
	switch v.(type) {
	case nil:
		return "isNull"
	case bool:
		return "boolean"
	case float64:
		return "number"
	case string:
		return "text"
	case []any:
		return "array"
	default:
		return "object"
	}
}

func (b *Bindings) writeStruct(dst capnp.Struct, l layout, v any) error {
	obj, _ := v.(map[string]any)
	switch l.Mode {
	case "json":
		obj = map[string]any{jsonArm(v): v}
	case "map":
		if obj == nil {
			return errors.New("expected map")
		}
		obj = map[string]any{"entries": entries(obj)}
	case "wrapper":
		obj = map[string]any{"value": v}
	case "optional":
		if v == nil {
			obj = map[string]any{"none": nil}
		} else {
			obj = map[string]any{"some": v}
		}
	case "failure", "filter":
		tag := "_tag"
		if l.Mode == "filter" {
			tag = "field"
		}
		name, _ := obj[tag].(string)
		detail := obj
		for _, f := range l.Fields {
			if f.Key == name && !b.types[f.Type].declares(tag) {
				detail = maps.Clone(obj)
				delete(detail, tag)
			}
		}
		obj = map[string]any{name: detail}
	case "union":
		for _, f := range l.Fields {
			if err := b.writeField(dst, f, v); err == nil {
				dst.SetUint16(capnp.DataOffset(*l.Tag)*2, *f.Arm)
				return nil
			}
		}
		return errors.New("no matching union arm")
	}
	if obj == nil {
		return errors.New("expected an object")
	}
	var extras map[string]any
	if l.Tag == nil {
		for key, value := range obj {
			if !l.declares(key) {
				if extras == nil {
					extras = make(map[string]any)
				}
				extras[key] = value
			}
		}
	}
	for _, f := range l.Fields {
		x, ok := obj[f.Key]
		if f.Extra {
			x, ok = entries(extras), true
			extras = nil
		}
		if f.Arm != nil {
			if !ok {
				continue
			}
			dst.SetUint16(capnp.DataOffset(*l.Tag)*2, *f.Arm)
			return b.writeField(dst, f, x)
		}
		if (!ok && f.Optional) || (x == nil && f.Nullable) {
			continue
		}
		if !ok {
			return fmt.Errorf("missing %s", f.Key)
		}
		if f.Presence != nil {
			dst.SetBit(*f.Presence, true)
		}
		if err := b.writeField(dst, f, x); err != nil {
			return err
		}
	}
	if len(extras) > 0 {
		return errors.New("unknown field in typed object")
	}
	if l.Tag != nil {
		return errors.New("unknown union arm")
	}
	return nil
}

func entries(obj map[string]any) []any {
	items := make([]any, 0, len(obj))
	for k, v := range obj {
		items = append(items, map[string]any{"key": k, "value": v})
	}
	return items
}

func (b *Bindings) writeList(seg *capnp.Segment, t string, v any) (capnp.List, error) {
	items, ok := v.([]any)
	if t == "AcidCatJsonEntry" {
		if obj, isObject := v.(map[string]any); isObject {
			items = entries(obj)
			ok = true
		}
	}
	if !ok {
		return capnp.List{}, errors.New("expected a list")
	}
	n := int32(len(items))
	var l capnp.List
	var err error
	switch {
	case t == "Bool":
		bits, e := capnp.NewBitList(seg, n)
		if e != nil {
			return l, e
		}
		for i, v := range items {
			bit, ok := v.(bool)
			if !ok {
				return l, errors.New("expected boolean list")
			}
			bits.Set(i, bit)
		}
		return capnp.List(bits), nil
	case t == "Text" || listElement(t) != "":
		x, e := capnp.NewPointerList(seg, n)
		l, err = capnp.List(x), e
	case t == "Float64" || t == "Int64":
		x, e := capnp.NewUInt64List(seg, n)
		l, err = capnp.List(x), e
	case b.enums[t] != nil:
		x, e := capnp.NewUInt16List(seg, n)
		l, err = capnp.List(x), e
	default:
		l, err = capnp.NewCompositeList(seg, b.types[t].size(), n)
	}
	if err != nil {
		return l, err
	}
	for i, v := range items {
		if layout, ok := b.types[t]; ok {
			err = b.writeStruct(l.Struct(i), layout, v)
		} else {
			err = b.writeField(l.Struct(i), field{Type: t}, v)
		}
		if err != nil {
			return l, err
		}
	}
	return l, nil
}

func (b *Bindings) readField(s capnp.Struct, f field) (any, error) {
	switch f.Type {
	case "Void":
		return nil, nil
	case "Bool":
		return s.Bit(capnp.BitOffset(f.Offset)), nil
	case "Int64":
		return float64(int64(s.Uint64(capnp.DataOffset(f.Offset * 8)))), nil
	case "Float64":
		n := math.Float64frombits(s.Uint64(capnp.DataOffset(f.Offset * 8)))
		if math.IsNaN(n) || math.IsInf(n, 0) {
			return nil, errors.New("nonfinite number")
		}
		return n, nil
	}
	if variants, ok := b.enums[f.Type]; ok {
		n := s.Uint16(capnp.DataOffset(f.Offset * 2))
		if int(n) >= len(variants) {
			return nil, errors.New("invalid enum ordinal")
		}
		return variants[n], nil
	}
	p, err := s.Ptr(uint16(f.Offset))
	if err != nil {
		return nil, err
	}
	if f.Type == "Text" {
		return p.Text(), nil
	}
	if f.Type == "AcidCatCallFailure" {
		return readCallFailure(proto.CallFailure(p.Struct())), nil
	}
	if t := listElement(f.Type); t != "" {
		list := p.List()
		items := make([]any, 0)
		for i := 0; i < list.Len(); i++ {
			var item any
			if t == "Bool" {
				item = capnp.BitList(list).At(i)
			} else if l, ok := b.types[t]; ok {
				item, err = b.readStruct(list.Struct(i), l)
			} else {
				item, err = b.readField(list.Struct(i), field{Type: t})
			}
			if err != nil {
				return nil, err
			}
			items = append(items, item)
		}
		if t == "AcidCatJsonEntry" {
			return objectOf(items)
		}
		return items, nil
	}
	l, ok := b.types[f.Type]
	if !ok {
		return nil, fmt.Errorf("missing layout for %s", f.Type)
	}
	if !p.IsValid() && len(l.Fields) > 0 {
		return nil, fmt.Errorf("missing %s", f.Key)
	}
	return b.readStruct(p.Struct(), l)
}

func objectOf(items []any) (map[string]any, error) {
	obj := make(map[string]any, len(items))
	for _, item := range items {
		pair, _ := item.(map[string]any)
		k, ok := pair["key"].(string)
		if !ok {
			return nil, errors.New("invalid map key")
		}
		if _, exists := obj[k]; exists {
			return nil, errors.New("duplicate map key")
		}
		obj[k] = pair["value"]
	}
	return obj, nil
}

func (b *Bindings) readStruct(s capnp.Struct, l layout) (any, error) {
	obj := make(map[string]any, l.required)
	for _, f := range l.Fields {
		if f.Arm != nil {
			if l.Tag == nil {
				return nil, errors.New("missing union tag")
			}
			if s.Uint16(capnp.DataOffset(*l.Tag)*2) != *f.Arm {
				continue
			}
		}
		if f.Optional || f.Nullable {
			present := s.HasPtr(uint16(f.Offset))
			if f.Presence != nil {
				present = s.Bit(*f.Presence)
			}
			if !present {
				if !f.Optional {
					obj[f.Key] = nil
				}
				continue
			}
		}
		x, err := b.readField(s, f)
		if err != nil {
			return nil, err
		}
		switch l.Mode {
		case "map":
			if items, ok := x.([]any); ok {
				return objectOf(items)
			}
			return x, nil
		case "json", "union", "optional", "wrapper":
			return x, nil
		case "failure", "filter":
			detail, ok := x.(map[string]any)
			if !ok {
				return nil, errors.New("expected a tagged object")
			}
			if l.Mode == "failure" {
				detail["_tag"] = f.Key
			} else {
				detail["field"] = f.Key
			}
			return detail, nil
		}
		if f.Extra {
			items, _ := x.([]any)
			extra, err := objectOf(items)
			if err != nil {
				return nil, err
			}
			for k, value := range extra {
				if l.declares(k) {
					return nil, errors.New("duplicate field in typed object")
				}
				obj[k] = value
			}
		} else {
			obj[f.Key] = x
		}
	}
	if l.Tag != nil && len(obj) == 0 {
		return nil, errors.New("invalid discriminant")
	}
	return obj, nil
}
