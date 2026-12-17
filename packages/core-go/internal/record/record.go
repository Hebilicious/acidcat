package record

import (
	"reflect"
	"strings"
	"sync"
)

type Stream[T any] struct {
	Input    any
	Push     func(T)
	OnEnd    func(error)
	Supports func(reflect.Type) bool
}

type Call struct {
	Typed    bool
	Input    any
	Supports func(reflect.Type) bool
}

var (
	fields      sync.Map
	corePkgPath = strings.TrimSuffix(reflect.TypeFor[Call]().PkgPath(), "/internal/record")
)

func NullableLayout(t reflect.Type) (elem reflect.Type, valueOffset, validOffset uintptr, ok bool) {
	if t == nil || t.Kind() != reflect.Struct || t.PkgPath() != corePkgPath || !strings.HasPrefix(t.Name(), "Nullable[") || t.NumField() != 2 {
		return nil, 0, 0, false
	}
	v := t.Field(0)
	valid := t.Field(1)
	if v.Name != "Value" || valid.Name != "Valid" || valid.Type.Kind() != reflect.Bool {
		return nil, 0, 0, false
	}
	return v.Type, v.Offset, valid.Offset, true
}

func Fields(t reflect.Type) map[string]int {
	if cached, ok := fields.Load(t); ok {
		return cached.(map[string]int)
	}
	index := inspect(t)
	fields.Store(t, index)
	return index
}

func inspect(t reflect.Type) map[string]int {
	if t.Kind() != reflect.Struct || reflect.PointerTo(t).NumMethod() != 0 {
		return nil
	}
	out := make(map[string]int, t.NumField())
	for i := range t.NumField() {
		f := t.Field(i)
		name := f.Tag.Get("json")
		if f.Type.Kind() == reflect.Pointer {
			var ok bool
			name, ok = strings.CutSuffix(name, ",omitempty")
			if !ok {
				return nil
			}
		} else if _, _, _, isNullable := NullableLayout(f.Type); isNullable {
			name = strings.TrimSuffix(name, ",omitempty")
		}
		if !f.IsExported() || f.Anonymous || name == "" || name == "-" || strings.Contains(name, ",") {
			return nil
		}
		if _, exists := out[name]; exists {
			return nil
		}
		out[name] = i
	}
	return out
}
